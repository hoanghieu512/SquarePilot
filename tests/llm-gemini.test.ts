import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../src/database/migrations.js';
import { LlmClient, LlmError, type LlmOptions } from '../src/llm/client.js';
import { geminiCostUsd, geminiEffort, providerOf } from '../src/llm/providers.js';

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const okBody = {
  choices: [{ message: { content: 'online' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1600 },
};

interface Row {
  model: string;
  ok: number;
  error: string | null;
  output_tokens: number;
  cost_usd: number;
}

describe('Gemini provider', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    db.close();
  });

  function clientWith(over: Partial<LlmOptions> = {}): LlmClient {
    return new LlmClient({
      apiKey: 'sk-or-test',
      geminiApiKey: 'gm-test',
      modelFree: 'gemini-4-hydrogen',
      modelPaid: 'vendor/model-paid',
      db,
      maxAttempts: 1,
      sleep: async () => {},
      ...over,
    });
  }

  function stub(...responses: (() => Response | Promise<Response>)[]) {
    let i = 0;
    const mock = vi.fn(async (_url: string, _init: RequestInit) => responses[Math.min(i++, responses.length - 1)]!());
    vi.stubGlobal('fetch', mock);
    return mock;
  }

  const rows = (): Row[] => db.prepare('SELECT * FROM llm_calls ORDER BY id').all() as Row[];

  it('routes by model id', () => {
    expect(providerOf('gemini-4-hydrogen')).toBe('gemini');
    expect(providerOf('google/gemini-4-hydrogen')).toBe('openrouter');
    expect(providerOf('anthropic/claude-sonnet-5.5')).toBe('openrouter');
  });

  it('sends a gemini model to Google with the Gemini key only', async () => {
    const mock = stub(() => jsonResponse(okBody));
    await clientWith().complete({ purpose: 'draft', user: 'hi' });
    const [url, init] = mock.mock.calls[0]!;
    expect(url).toBe(GEMINI_URL);
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer gm-test');
    expect(JSON.stringify(init)).not.toContain('sk-or-test');
  });

  it('sends the paid model to OpenRouter with the OpenRouter key only', async () => {
    const mock = stub(() => jsonResponse(okBody));
    await clientWith().complete({ purpose: 'draft', user: 'hi', tier: 'paid' });
    const [url, init] = mock.mock.calls[0]!;
    expect(url).toBe(OPENROUTER_URL);
    expect(JSON.stringify(init)).not.toContain('gm-test');
  });

  it('uses reasoning_effort and leaves out the OpenRouter-only and sampling fields', async () => {
    const mock = stub(() => jsonResponse(okBody));
    await clientWith().complete({
      purpose: 'draft',
      user: 'hi',
      maxTokens: 6144,
      reasoning: { maxTokens: 2048 },
      temperature: 0.85,
    });
    expect(JSON.parse(String(mock.mock.calls[0]![1].body))).toEqual({
      model: 'gemini-4-hydrogen',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 12288,
      reasoning_effort: 'low',
    });
  });

  it('maps thinking budgets to effort levels every Gemini 4 model accepts', () => {
    expect(geminiEffort({ maxTokens: 2048 })).toBe('low');
    expect(geminiEffort({ maxTokens: 4096 })).toBe('medium');
    expect(geminiEffort({ effort: 'none' })).toBe('low');
    expect(geminiEffort({ effort: 'high' })).toBe('high');
    expect(geminiEffort(undefined)).toBeUndefined();
  });

  it('counts thinking tokens as output and prices the call', async () => {
    stub(() => jsonResponse(okBody));
    const result = await clientWith().complete({ purpose: 'draft', user: 'hi' });
    expect(result.outputTokens).toBe(600);
    expect(result.costUsd).toBeCloseTo((1000 * 1.5 + 600 * 7.5) / 1e6, 10);
    expect(rows()[0]!.cost_usd).toBeCloseTo(result.costUsd, 10);
  });

  it('prices a truncated call too', async () => {
    stub(() => jsonResponse({ ...okBody, choices: [{ message: { content: 'x' }, finish_reason: 'length' }] }));
    await expect(clientWith().complete({ purpose: 'draft', user: 'hi' })).rejects.toThrow(/truncated/);
    expect(rows()[0]).toMatchObject({ ok: 0, output_tokens: 600 });
    expect(rows()[0]!.cost_usd).toBeGreaterThan(0);
  });

  it('prices an unknown model at the highest known rate', () => {
    expect(geminiCostUsd('gemini-9-unknown', 1e6, 1e6)).toBe(geminiCostUsd('gemini-4-carbon', 1e6, 1e6));
  });

  it('reads an error wrapped in an array and redacts the Gemini key', async () => {
    stub(() => jsonResponse([{ error: { code: 400, message: 'bad key gm-test', status: 'INVALID_ARGUMENT' } }], 400));
    const err = (await clientWith().complete({ purpose: 'draft', user: 'hi' }).catch((e: unknown) => e)) as LlmError;
    expect(err.message).toContain('Gemini rejected the request (HTTP 400): bad key [redacted]');
    expect(err.status).toBe(400);
    expect(rows()[0]!.error).toContain('INVALID_ARGUMENT');
    expect(rows()[0]!.error).not.toContain('gm-test');
  });

  it('fails before any request when the Gemini key is missing', async () => {
    const mock = stub(() => jsonResponse(okBody));
    await expect(
      clientWith({ geminiApiKey: undefined }).complete({ purpose: 'draft', user: 'hi' }),
    ).rejects.toThrow(/GEMINI_API_KEY/);
    expect(mock).not.toHaveBeenCalled();
  });

  it('keeps the provider detail in llm_calls and out of the thrown message', async () => {
    stub(() =>
      jsonResponse(
        { error: { message: 'Provider returned error', code: 404, metadata: { raw: 'Not found for account acc-1' } } },
        404,
      ),
    );
    const err = (await clientWith({ modelFree: 'vendor/model:free' })
      .complete({ purpose: 'draft', user: 'hi' })
      .catch((e: unknown) => e)) as LlmError;
    expect(err.message).toBe('OpenRouter rejected the request (HTTP 404): Provider returned error');
    expect(rows()[0]!.error).toContain('HTTP 404: Provider returned error');
    expect(rows()[0]!.error).toContain('Not found for account acc-1');
  });

  it('never stores part of a key that sits on the length limit', async () => {
    const key = 'gm-secret-0123456789';
    for (let pad = 740; pad <= 800; pad++) {
      db.exec('DELETE FROM llm_calls');
      stub(() => jsonResponse({ error: { message: 'x'.repeat(pad) + key } }, 400));
      await clientWith({ geminiApiKey: key }).complete({ purpose: 'draft', user: 'hi' }).catch(() => {});
      expect(rows()[0]!.error).not.toContain('gm-s');
    }
  });

  it('retries a provider error reported inside an HTTP 200 body by its own code', async () => {
    const mock = stub(
      () => jsonResponse({ error: { message: 'overloaded', code: 503 } }),
      () => jsonResponse(okBody),
    );
    await clientWith({ maxAttempts: 3 }).complete({ purpose: 'draft', user: 'hi' });
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('stops a call that never answers', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal!.addEventListener('abort', () => reject(init.signal!.reason as Error));
          }),
      ),
    );
    const err = (await clientWith({ timeoutMs: 20 })
      .complete({ purpose: 'draft', user: 'hi' })
      .catch((e: unknown) => e)) as LlmError;
    expect(err).toBeInstanceOf(LlmError);
    expect(err.retryable).toBe(true);
  });

  const stopped = (reason: string) => () =>
    jsonResponse({ ...okBody, choices: [{ message: { content: 'Half a sen' }, finish_reason: reason }] });

  it('refuses a partial answer stopped by a content filter, without retrying the same prompt', async () => {
    const mock = stub(stopped('content_filter'));
    await expect(clientWith({ maxAttempts: 3 }).complete({ purpose: 'draft', user: 'hi' })).rejects.toThrow(
      /content_filter/,
    );
    expect(mock).toHaveBeenCalledTimes(1);
    expect(rows()[0]).toMatchObject({ ok: 0, output_tokens: 600 });
    expect(rows()[0]!.error).toContain('content_filter');
  });

  it('retries an answer the provider broke off with an error', async () => {
    const mock = stub(stopped('error'), () => jsonResponse(okBody));
    const result = await clientWith({ maxAttempts: 3 }).complete({ purpose: 'draft', user: 'hi' });
    expect(result.text).toBe('online');
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('names a body that breaks off instead of calling it empty', async () => {
    stub(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error('body stalled'));
            },
          }),
        ),
    );
    const err = (await clientWith().complete({ purpose: 'draft', user: 'hi' }).catch((e: unknown) => e)) as LlmError;
    expect(err.message).toBe('Request to Gemini failed: body stalled');
    expect(err.retryable).toBe(true);
    expect(rows()[0]!.error).toBe('body stalled');
  });

  it.each([
    [{ error: 'quota gone' }, 'quota gone'],
    [{ error: { message: { reason: 'odd' } } }, '{"reason":"odd"}'],
  ])('reads the odd error body %j', async (body, expected) => {
    stub(() => jsonResponse(body, 400));
    const err = (await clientWith().complete({ purpose: 'draft', user: 'hi' }).catch((e: unknown) => e)) as LlmError;
    expect(err).toBeInstanceOf(LlmError);
    expect(err.message).toContain(expected);
    expect(rows()).toHaveLength(1);
  });

  describe('fallback to the paid model', () => {
    const paidOk = () => jsonResponse(okBody);

    it('goes straight to the paid model once the free one has failed, and reports it', async () => {
      const mock = stub(rejected, paidOk);
      const client = clientWith({ fallbackBetweenTiers: true });
      expect(client.fallbackNote()).toBeNull();
      await client.complete({ purpose: 'draft', user: 'hi' });
      await client.complete({ purpose: 'tone-gate', user: 'hi' });
      expect(mock.mock.calls.map((c) => c[0])).toEqual([GEMINI_URL, OPENROUTER_URL, OPENROUTER_URL]);
      expect(client.fallbackNote()).toBe(
        'gemini-4-hydrogen failed (HTTP 404); vendor/model-paid answered 2 calls instead.',
      );
    });

    it('lets the free model stand in when the paid one is refused, and remembers it', async () => {
      const mock = stub(() => jsonResponse({ error: { message: 'not available in your region' } }, 403), paidOk);
      const client = clientWith({ fallbackBetweenTiers: true });
      const result = await client.complete({ purpose: 'draft', user: 'hi', tier: 'paid' });
      expect(result).toMatchObject({ tier: 'free', model: 'gemini-4-hydrogen' });
      await client.complete({ purpose: 'draft', user: 'hi', tier: 'paid' });
      expect(mock.mock.calls.map((c) => c[0])).toEqual([OPENROUTER_URL, GEMINI_URL, GEMINI_URL]);
      expect(client.fallbackNote()).toBe(
        'vendor/model-paid failed (HTTP 403); gemini-4-hydrogen answered 2 calls instead.',
      );
    });

    it('keeps using the free model after one filtered answer', async () => {
      const mock = stub(stopped('content_filter'), paidOk);
      const client = clientWith({ fallbackBetweenTiers: true });
      await client.complete({ purpose: 'draft', user: 'hi' });
      await client.complete({ purpose: 'tone-gate', user: 'hi' });
      expect(mock.mock.calls.map((c) => c[0])).toEqual([GEMINI_URL, OPENROUTER_URL, GEMINI_URL]);
    });

    it('falls back after the retries of a transient error run out', async () => {
      const overloaded = () => jsonResponse({ error: { message: 'busy' } }, 503);
      const mock = stub(overloaded, overloaded, overloaded, paidOk);
      const result = await clientWith({ fallbackBetweenTiers: true, maxAttempts: 3 }).complete({
        purpose: 'draft',
        user: 'hi',
      });
      expect(result.tier).toBe('paid');
      expect(mock).toHaveBeenCalledTimes(4);
    });

    it('waits for a hanging free model only once', async () => {
      const mock = vi.fn((url: string, init: RequestInit) =>
        url === OPENROUTER_URL
          ? Promise.resolve(paidOk())
          : new Promise<Response>((_resolve, reject) => {
              init.signal!.addEventListener('abort', () => reject(init.signal!.reason as Error));
            }),
      );
      vi.stubGlobal('fetch', mock);
      const client = clientWith({ fallbackBetweenTiers: true, maxAttempts: 3, timeoutMs: 20 });
      await client.complete({ purpose: 'draft', user: 'hi' });
      await client.complete({ purpose: 'tone-gate', user: 'hi' });
      expect(mock.mock.calls.filter((c) => c[0] === GEMINI_URL)).toHaveLength(1);
    });

    it('marks an error with the tier that caused it', async () => {
      stub(rejected, () => jsonResponse({ choices: [{ message: { content: 'x' }, finish_reason: 'length' }] }));
      const err = (await clientWith({ fallbackBetweenTiers: true })
        .complete({ purpose: 'draft', user: 'hi' })
        .catch((e: unknown) => e)) as LlmError;
      expect(err).toMatchObject({ truncated: true, tier: 'paid' });
    });

    const rejected = () => jsonResponse({ error: { message: 'gone' } }, 404);

    it('answers from the paid model and says so', async () => {
      const mock = stub(rejected, () => jsonResponse(okBody));
      const result = await clientWith({ fallbackBetweenTiers: true }).complete({ purpose: 'tone-gate', user: 'hi' });
      expect(result).toMatchObject({ tier: 'paid', model: 'vendor/model-paid' });
      expect(mock.mock.calls.map((c) => c[0])).toEqual([GEMINI_URL, OPENROUTER_URL]);
      expect(rows().map((r) => [r.model, r.ok])).toEqual([
        ['gemini-4-hydrogen', 0],
        ['vendor/model-paid', 1],
      ]);
    });

    it('is off unless asked for', async () => {
      const mock = stub(rejected);
      await expect(clientWith().complete({ purpose: 'draft', user: 'hi' })).rejects.toThrow(/gone/);
      expect(mock).toHaveBeenCalledTimes(1);
    });

    it('does not replace a truncated answer', async () => {
      const mock = stub(() => jsonResponse({ choices: [{ message: { content: 'x' }, finish_reason: 'length' }] }));
      await expect(
        clientWith({ fallbackBetweenTiers: true }).complete({ purpose: 'draft', user: 'hi' }),
      ).rejects.toThrow(/truncated/);
      expect(mock).toHaveBeenCalledTimes(1);
    });

    it('does not run when the caller aborted', async () => {
      const controller = new AbortController();
      const mock = stub(() => {
        controller.abort();
        throw new Error('aborted');
      });
      await expect(
        clientWith({ fallbackBetweenTiers: true, maxAttempts: 3 }).complete({
          purpose: 'draft',
          user: 'hi',
          signal: controller.signal,
        }),
      ).rejects.toThrow(/aborted/);
      expect(mock).toHaveBeenCalledTimes(1);
    });

    it('does not loop when the paid model fails', async () => {
      const mock = stub(rejected);
      await expect(
        clientWith({ fallbackBetweenTiers: true }).complete({ purpose: 'draft', user: 'hi' }),
      ).rejects.toThrow(/gone/);
      expect(mock).toHaveBeenCalledTimes(2);
    });
  });
});
