import type Database from 'better-sqlite3';
import { createLogger } from '../utils/logger.js';
import { watchForSleep } from '../utils/sleep-watch.js';
import { GEMINI_OUTPUT_HEADROOM, PROVIDERS, geminiCostUsd, geminiEffort, providerOf } from './providers.js';

const logger = createLogger('llm');

export type Tier = 'free' | 'paid';

function otherTier(tier: Tier): Tier {
  return tier === 'free' ? 'paid' : 'free';
}

export interface LlmOptions {
  apiKey: string;
  geminiApiKey?: string;
  modelFree: string;
  modelPaid: string;
  db?: Database.Database;
  /** Attempts per call, including the first. Set to 1 in tests that assert on a single fetch. */
  maxAttempts?: number;
  /** Injectable so retry tests do not actually wait. */
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  fallbackBetweenTiers?: boolean;
  waitForNetwork?: () => Promise<boolean>;
  now?: () => number;
}

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_TIMEOUT_MS = 5 * 60_000;
const MAX_ERROR_LENGTH = 800;

/**
 * Reasoning models spend output tokens thinking before they answer. When the
 * budget runs out mid-thought the provider hands back the *reasoning* as
 * content — measured: max_tokens=32 yields "The user asks: ..." instead of the
 * answer, with finish_reason "length". That text looks like prose, so nothing
 * downstream would catch it. Budget generously and reject truncation outright.
 */
const DEFAULT_MAX_TOKENS = 4096;
const BACKOFF_MS = [1000, 3000];

/**
 * Free-tier models are shared capacity and refuse requests under load —
 * measured 2 failures in 4 calls on first contact, all "temporarily
 * overloaded". Those clear on their own within seconds.
 *
 * Retryability is decided at each throw site rather than sniffed from the
 * message, because the two failure families look alike but behave oppositely:
 * an overload resolves by waiting, a truncated response repeats forever.
 */
function isTransientStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export interface CompleteArgs {
  /** What this call is for — recorded in llm_calls so cost can be attributed. */
  purpose: string;
  system?: string;
  user: string;
  tier?: Tier;
  maxTokens?: number;
  /**
   * Cap on the model's thinking, which counts against `maxTokens`. Omit to
   * leave the provider default, which for reasoning models can spend the
   * whole budget before the answer starts. A cap must stay below `maxTokens`.
   */
  reasoning?: { maxTokens: number } | { effort: 'none' | 'medium' | 'high' };
  temperature?: number;
  draftId?: number;
  signal?: AbortSignal;
}

export interface CompleteResult {
  text: string;
  model: string;
  tier: Tier;
  promptTokens: number;
  outputTokens: number;
  costUsd: number;
}

interface OpenRouterResponse {
  choices?: { message?: { content?: string; reasoning?: string }; finish_reason?: string }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cost?: number;
  };
  error?: ProviderError | string;
}

interface ProviderError {
  message?: unknown;
  code?: number | string;
  status?: string;
  metadata?: unknown;
}

function parseBody(body: string): OpenRouterResponse | OpenRouterResponse[] | null {
  try {
    return JSON.parse(body) as OpenRouterResponse | OpenRouterResponse[] | null;
  } catch {
    return {};
  }
}

function errorMessage(error: ProviderError | string | undefined): string {
  const message = typeof error === 'string' ? error : error?.message;
  if (message === undefined || message === null || message === '') return 'no error message';
  return typeof message === 'string' ? message : JSON.stringify(message);
}

function errorDetail(error: ProviderError | string | undefined): string {
  if (!error || typeof error === 'string') return '';
  const { code, status, metadata } = error;
  const known = Object.entries({ code, status, metadata }).filter(([, value]) => value !== undefined);
  return known.length > 0 ? ` | ${JSON.stringify(Object.fromEntries(known))}` : '';
}

export class LlmError extends Error {
  tier?: Tier;
  timedOut = false;
  unreachable = false;
  offline = false;
  filtered = false;

  constructor(
    message: string,
    readonly retryable: boolean,
    readonly status?: number,
    /** True when the provider stopped at the token limit (finish_reason "length"). */
    readonly truncated: boolean = false,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

/**
 * OpenRouter wrapper.
 *
 * Tiering is a model name, not a code path: `free` and `paid` run through the
 * same request so an escalation can never behave differently from the original
 * attempt. Every call is recorded, including failures — a call that produced
 * nothing still cost a rate-limit slot, and on the free tier that is the
 * scarce resource.
 */
export class LlmClient {
  private readonly failures: Record<Tier, string | null> = { free: null, paid: null };
  private readonly standInCalls: Record<Tier, number> = { free: 0, paid: 0 };

  constructor(private readonly opts: LlmOptions) {}

  fallbackNote(): string | null {
    const notes = (['free', 'paid'] as const)
      .filter((tier) => this.failures[tier] !== null && this.standInCalls[tier] > 0)
      .map((tier) => {
        const count = this.standInCalls[tier];
        const calls = count === 1 ? '1 call' : `${count} calls`;
        return `${this.modelFor(tier)} failed (${this.failures[tier]}); ${this.modelFor(otherTier(tier))} answered ${calls} instead.`;
      });
    return notes.length > 0 ? notes.join(' ') : null;
  }

  private hasFallback(): boolean {
    return this.opts.fallbackBetweenTiers === true && this.opts.modelPaid !== this.opts.modelFree;
  }

  private async completeOnOtherTier(args: CompleteArgs, tier: Tier): Promise<CompleteResult> {
    const result = await this.completeWithRetries({ ...args, tier: otherTier(tier) });
    this.standInCalls[tier] += 1;
    return result;
  }

  modelFor(tier: Tier): string {
    return tier === 'paid' ? this.opts.modelPaid : this.opts.modelFree;
  }

  async complete(args: CompleteArgs): Promise<CompleteResult> {
    const tier = args.tier ?? 'free';
    const other = otherTier(tier);
    const hasFallback = this.hasFallback();
    if (hasFallback && this.failures[tier] !== null && this.failures[other] === null) {
      return await this.completeOnOtherTier(args, tier);
    }
    try {
      return await this.completeWithRetries(args);
    } catch (err) {
      if (!hasFallback || !(err instanceof LlmError) || err.truncated || err.offline || args.signal?.aborted) throw err;
      if (!err.filtered) {
        this.failures[tier] = err.timedOut ? 'timeout' : err.status ? `HTTP ${err.status}` : 'no usable answer';
      }
      if (this.failures[other] !== null) throw err;
      logger.warn(`${args.purpose}: ${this.modelFor(tier)} failed, using ${this.modelFor(other)}`, {
        reason: err.message,
      });
      return await this.completeOnOtherTier(args, tier);
    }
  }

  private async completeWithRetries(args: CompleteArgs): Promise<CompleteResult> {
    const maxAttempts = this.opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

    let lastError: LlmError | undefined;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await this.attempt(args);
      } catch (err) {
        if (!(err instanceof LlmError)) throw err;
        err.tier = args.tier ?? 'free';
        lastError = err;

        if (!err.retryable || attempt >= maxAttempts || args.signal?.aborted) break;
        if (err.timedOut && this.hasFallback()) break;

        const delay = BACKOFF_MS[attempt - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1]!;
        logger.warn(`Attempt ${attempt}/${maxAttempts} failed, retrying in ${delay}ms`, {
          reason: err.message,
        });
        await sleep(delay);
        if (err.unreachable && this.opts.waitForNetwork && !(await this.opts.waitForNetwork())) {
          err.offline = true;
          break;
        }
      }
    }

    throw lastError!;
  }

  private redact(text: string): string {
    return [this.opts.apiKey, this.opts.geminiApiKey]
      .filter((key): key is string => Boolean(key))
      .reduce((clean, key) => clean.split(key).join('[redacted]'), text);
  }

  private async attempt(args: CompleteArgs): Promise<CompleteResult> {
    const tier = args.tier ?? 'free';
    const model = this.modelFor(tier);
    const provider = providerOf(model);
    const { label, url } = PROVIDERS[provider];
    const apiKey = provider === 'gemini' ? this.opts.geminiApiKey : this.opts.apiKey;
    if (!apiKey && provider === 'gemini') {
      throw new LlmError(`Model ${model} needs GEMINI_API_KEY`, false);
    }

    const maxTokens = args.maxTokens ?? DEFAULT_MAX_TOKENS;
    let reasoning: { max_tokens: number } | { effort: string } | undefined;
    if (args.reasoning && 'maxTokens' in args.reasoning) {
      // Anthropic requires the thinking budget strictly below max_tokens and
      // at least 1024; anything else is a caller bug, not a model failure.
      if (args.reasoning.maxTokens < 1024 || args.reasoning.maxTokens >= maxTokens) {
        throw new LlmError(
          `Reasoning budget ${args.reasoning.maxTokens} must be at least 1024 and below max tokens ${maxTokens}`,
          false,
        );
      }
      reasoning = { max_tokens: args.reasoning.maxTokens };
    } else if (args.reasoning) {
      reasoning = { effort: args.reasoning.effort };
    }

    const messages: { role: string; content: string }[] = [];
    if (args.system) messages.push({ role: 'system', content: args.system });
    messages.push({ role: 'user', content: args.user });

    const effort = geminiEffort(args.reasoning);
    const providerFields =
      provider === 'gemini'
        ? { ...(effort ? { reasoning_effort: effort } : {}) }
        : {
            ...(reasoning ? { reasoning } : {}),
            temperature: args.temperature ?? 0.8,
            usage: { include: true },
          };
    const timeout = AbortSignal.timeout(this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);

    const sleepWatch = watchForSleep({ now: this.opts.now });

    let response: Response;
    let body: string;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages,
          max_tokens: provider === 'gemini' ? maxTokens * GEMINI_OUTPUT_HEADROOM : maxTokens,
          ...providerFields,
        }),
        signal: args.signal ? AbortSignal.any([args.signal, timeout]) : timeout,
      });
      body = await response.text();
    } catch (err) {
      const message = this.redact(err instanceof Error ? err.message : String(err));
      this.record({ draftId: args.draftId, purpose: args.purpose, model, ok: false, error: message });
      // Connection-level failure: nothing reached the model, always worth another try.
      const failure = new LlmError(`Request to ${label} failed: ${message}`, true);
      failure.unreachable = !timeout.aborted || sleepWatch.slept();
      failure.timedOut = !failure.unreachable;
      throw failure;
    } finally {
      sleepWatch.stop();
    }

    const parsed = parseBody(body);
    const raw = (Array.isArray(parsed) ? parsed[0] : parsed) ?? {};
    const promptTokens = raw.usage?.prompt_tokens ?? 0;
    const visibleTokens = raw.usage?.completion_tokens ?? 0;
    const outputTokens =
      provider === 'gemini'
        ? Math.max(visibleTokens, (raw.usage?.total_tokens ?? 0) - promptTokens)
        : visibleTokens;
    const costUsd =
      provider === 'gemini' ? geminiCostUsd(model, promptTokens, outputTokens) : (raw.usage?.cost ?? 0);

    if (!response.ok || raw.error) {
      // Provider error text is stored and can reach the approval chat; a
      // provider that echoes the key must not put it there.
      const status = response.ok ? Number(typeof raw.error === 'object' ? raw.error.code : undefined) || response.status : response.status;
      const message = this.redact(errorMessage(raw.error));
      this.record({
        draftId: args.draftId,
        purpose: args.purpose,
        model,
        ok: false,
        error: this.redact(`HTTP ${status}: ${message}${errorDetail(raw.error)}`).slice(0, MAX_ERROR_LENGTH),
      });
      throw new LlmError(
        `${label} rejected the request (HTTP ${status}): ${message}`,
        isTransientStatus(status),
        status,
      );
    }

    const choice = raw.choices?.[0];

    if (choice?.finish_reason === 'length') {
      const message = `Model ${model} hit the token limit before finishing — output is truncated and may be leaked reasoning`;
      const collapse = (s: string) => (s.trim() === '' ? '' : s.replace(/\s+/g, ' ').slice(0, 400));
      const content = collapse(
        typeof choice.message?.content === 'string' ? choice.message.content : '',
      );
      const reasoning = collapse(
        typeof choice.message?.reasoning === 'string' ? choice.message.reasoning : '',
      );
      const suffix = content
        ? ` | excerpt: ${content}`
        : reasoning
          ? ` | reasoning excerpt: ${reasoning}`
          : '';
      this.record({
        draftId: args.draftId,
        purpose: args.purpose,
        model,
        ok: false,
        promptTokens,
        outputTokens,
        costUsd,
        error: message + suffix,
      });
      // Deterministic: the same prompt will truncate again. Retrying only
      // burns free-tier slots. The caller handles it as a failed attempt.
      throw new LlmError(message, false, undefined, true);
    }

    const finishReason = choice?.finish_reason;
    if (finishReason && finishReason !== 'stop') {
      const message = `Model ${model} stopped early (${finishReason})`;
      this.record({
        draftId: args.draftId,
        purpose: args.purpose,
        model,
        ok: false,
        promptTokens,
        outputTokens,
        costUsd,
        error: message,
      });
      const failure = new LlmError(message, finishReason === 'error');
      failure.filtered = finishReason === 'content_filter';
      throw failure;
    }

    const text = choice?.message?.content;
    if (typeof text !== 'string' || text.trim() === '') {
      this.record({
        draftId: args.draftId,
        purpose: args.purpose,
        model,
        ok: false,
        promptTokens,
        outputTokens,
        costUsd,
        error: 'empty completion',
      });
      // Seen under load alongside overload errors — worth one more attempt.
      throw new LlmError(`Model ${model} returned an empty completion`, true);
    }

    const result: CompleteResult = {
      text,
      model,
      tier,
      promptTokens,
      outputTokens,
      costUsd,
    };

    this.record({
      draftId: args.draftId,
      purpose: args.purpose,
      model,
      ok: true,
      promptTokens: result.promptTokens,
      outputTokens: result.outputTokens,
      costUsd: result.costUsd,
    });

    logger.debug(`${args.purpose} via ${model}`, {
      promptTokens: result.promptTokens,
      outputTokens: result.outputTokens,
      costUsd: result.costUsd,
    });

    return result;
  }

  private record(row: {
    draftId?: number;
    purpose: string;
    model: string;
    ok: boolean;
    promptTokens?: number;
    outputTokens?: number;
    costUsd?: number;
    error?: string;
  }): void {
    if (!this.opts.db) return;
    this.opts.db
      .prepare(
        `INSERT INTO llm_calls
           (draft_id, purpose, model, prompt_tokens, output_tokens, cost_usd, ok, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.draftId ?? null,
        row.purpose,
        row.model,
        row.promptTokens ?? 0,
        row.outputTokens ?? 0,
        row.costUsd ?? 0,
        row.ok ? 1 : 0,
        row.error ?? null,
        new Date().toISOString(),
      );
  }
}
