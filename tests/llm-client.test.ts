import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../src/database/migrations.js';
import { LlmClient, LlmError } from '../src/llm/client.js';

function memoryDb(): Database.Database {
  const db = new Database(':memory:');
  runMigrations(db);
  return db;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const okBody = {
  choices: [{ message: { content: 'SquarePilot online.' } }],
  usage: { prompt_tokens: 12, completion_tokens: 4, cost: 0 },
};

describe('LlmClient', () => {
  let db: Database.Database;
  let client: LlmClient;

  beforeEach(() => {
    db = memoryDb();
    client = new LlmClient({
      apiKey: 'sk-or-test',
      modelFree: 'vendor/model:free',
      modelPaid: 'vendor/model-paid',
      db,
      maxAttempts: 1,
      sleep: async () => {},
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    db.close();
  });

  it('defaults to the free tier', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(okBody)));
    const result = await client.complete({ purpose: 'test', user: 'hi' });
    expect(result.model).toBe('vendor/model:free');
    expect(result.tier).toBe('free');
  });

  it('uses the paid model only when the tier says so', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(okBody)));
    const result = await client.complete({ purpose: 'test', user: 'hi', tier: 'paid' });
    expect(result.model).toBe('vendor/model-paid');
  });

  it('records a successful call with its usage', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(okBody)));
    await client.complete({ purpose: 'draft', user: 'hi' });

    const row = db.prepare('SELECT * FROM llm_calls').get() as {
      purpose: string;
      model: string;
      prompt_tokens: number;
      output_tokens: number;
      ok: number;
    };
    expect(row.purpose).toBe('draft');
    expect(row.model).toBe('vendor/model:free');
    expect(row.prompt_tokens).toBe(12);
    expect(row.output_tokens).toBe(4);
    expect(row.ok).toBe(1);
  });

  it('records failed calls too — a rejected call still consumed a rate-limit slot', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { message: 'rate limited' } }, 429)),
    );

    await expect(client.complete({ purpose: 'draft', user: 'hi' })).rejects.toThrow(LlmError);

    const row = db.prepare('SELECT ok, error FROM llm_calls').get() as { ok: number; error: string };
    expect(row.ok).toBe(0);
    expect(row.error).toContain('rate limited');
  });

  it('rejects truncated output — leaked reasoning reads like prose and would slip past every later gate', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          choices: [
            { message: { content: 'The user asks: "Reply with exactly..." So we must' }, finish_reason: 'length' },
          ],
        }),
      ),
    );

    await expect(client.complete({ purpose: 'draft', user: 'hi' })).rejects.toThrow(/truncated/);

    const row = db.prepare('SELECT ok FROM llm_calls').get() as { ok: number };
    expect(row.ok).toBe(0);
  });

  describe('truncation observability', () => {
    const usage = { prompt_tokens: 1200, completion_tokens: 4096, cost: 0.05 };
    const longContent = `Draft one...\n\n${'Self-check table | col   a | col\tb\n'.repeat(30)}`;

    function truncatedFetch(message: Record<string, unknown>) {
      const fetchMock = vi.fn(async () =>
        jsonResponse({ choices: [{ message, finish_reason: 'length' }], usage }),
      );
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    }

    function row() {
      return db.prepare('SELECT * FROM llm_calls').get() as {
        ok: number;
        prompt_tokens: number;
        output_tokens: number;
        cost_usd: number;
        error: string;
      };
    }

    it('keeps usage and a collapsed 400 char excerpt in the row, not in the message', async () => {
      const fetchMock = truncatedFetch({ content: longContent });
      const retrying = new LlmClient({
        apiKey: 'sk-or-test',
        modelFree: 'vendor/model:free',
        modelPaid: 'vendor/model-paid',
        db,
        maxAttempts: 3,
        sleep: async () => {},
      });

      const err = await retrying.complete({ purpose: 'draft', user: 'hi' }).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(LlmError);
      expect((err as LlmError).truncated).toBe(true);
      expect((err as LlmError).retryable).toBe(false);
      expect((err as LlmError).message).not.toContain('excerpt');
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const r = row();
      expect(r.ok).toBe(0);
      expect(r.prompt_tokens).toBe(1200);
      expect(r.output_tokens).toBe(4096);
      expect(r.cost_usd).toBe(0.05);
      const expected = longContent.replace(/\s+/g, ' ').slice(0, 400);
      expect(expected).toHaveLength(400);
      expect(r.error.endsWith(` | excerpt: ${expected}`)).toBe(true);
    });

    it('falls back to the reasoning excerpt when content is empty', async () => {
      truncatedFetch({ content: '', reasoning: 'Let me\n\nthink   about it' });
      await expect(client.complete({ purpose: 'draft', user: 'hi' })).rejects.toThrow(LlmError);
      expect(row().error.endsWith(' | reasoning excerpt: Let me think about it')).toBe(true);
    });

    it('adds no suffix when there is no text at all', async () => {
      truncatedFetch({});
      await expect(client.complete({ purpose: 'draft', user: 'hi' })).rejects.toThrow(LlmError);
      expect(row().error).not.toContain('excerpt');
    });

    it('leaves truncated false on other errors', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: { message: 'nope' } }, 404)));
      const err = await client.complete({ purpose: 'draft', user: 'hi' }).catch((e: unknown) => e);
      expect((err as LlmError).truncated).toBe(false);
    });
  });

  it('treats an empty completion as a failure rather than an empty draft', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ choices: [{ message: { content: '   ' } }] })),
    );

    await expect(client.complete({ purpose: 'draft', user: 'hi' })).rejects.toThrow(/empty completion/);

    const row = db.prepare('SELECT ok FROM llm_calls').get() as { ok: number };
    expect(row.ok).toBe(0);
  });

  it('records network failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNREFUSED');
      }),
    );

    await expect(client.complete({ purpose: 'draft', user: 'hi' })).rejects.toThrow(/ECONNREFUSED/);
    const row = db.prepare('SELECT ok, error FROM llm_calls').get() as { ok: number; error: string };
    expect(row.ok).toBe(0);
    expect(row.error).toContain('ECONNREFUSED');
  });

  describe('reasoning budget', () => {
    function sentBody(fetchMock: ReturnType<typeof vi.fn>): Record<string, unknown> {
      return JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body));
    }

    it('sends no reasoning field unless asked, leaving the provider default', async () => {
      const fetchMock = vi.fn(async () => jsonResponse(okBody));
      vi.stubGlobal('fetch', fetchMock);
      await client.complete({ purpose: 'test', user: 'hi' });
      expect(sentBody(fetchMock)).not.toHaveProperty('reasoning');
      expect(sentBody(fetchMock).max_tokens).toBe(4096);
    });

    it('sends a thinking cap as reasoning.max_tokens next to max_tokens', async () => {
      const fetchMock = vi.fn(async () => jsonResponse(okBody));
      vi.stubGlobal('fetch', fetchMock);
      await client.complete({ purpose: 'draft', user: 'hi', maxTokens: 6144, reasoning: { maxTokens: 2048 } });
      expect(sentBody(fetchMock)).toMatchObject({ max_tokens: 6144, reasoning: { max_tokens: 2048 } });
    });

    it('sends an effort level as reasoning.effort', async () => {
      const fetchMock = vi.fn(async () => jsonResponse(okBody));
      vi.stubGlobal('fetch', fetchMock);
      await client.complete({ purpose: 'test', user: 'hi', reasoning: { effort: 'none' } });
      expect(sentBody(fetchMock).reasoning).toEqual({ effort: 'none' });
    });

    it.each([
      [4096, 4096],
      [5000, 4096],
      [512, 4096],
    ])('refuses a thinking cap of %i with max tokens %i before any request', async (cap, max) => {
      const fetchMock = vi.fn(async () => jsonResponse(okBody));
      vi.stubGlobal('fetch', fetchMock);
      await expect(
        client.complete({ purpose: 'test', user: 'hi', maxTokens: max, reasoning: { maxTokens: cap } }),
      ).rejects.toThrow(/Reasoning budget/);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  it('never puts the api key anywhere but the Authorization header', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(okBody));
    vi.stubGlobal('fetch', fetchMock);

    await client.complete({ purpose: 'test', user: 'hi' });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).not.toContain('sk-or-test');
    expect(String(init.body)).not.toContain('sk-or-test');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-or-test');
  });

  it('redacts the api key from a provider error that echoes it, in the throw and in llm_calls', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { message: 'Invalid key sk-or-test for this route' } }, 401)),
    );

    const err = await client.complete({ purpose: 'draft', user: 'hi' }).catch((e: unknown) => e);
    expect((err as Error).message).not.toContain('sk-or-test');
    const row = db.prepare('SELECT error FROM llm_calls').get() as { error: string };
    expect(row.error).not.toContain('sk-or-test');
    expect(row.error).toContain('[redacted]');
  });

  describe('retry', () => {
    function retryingClient() {
      return new LlmClient({
        apiKey: 'sk-or-test',
        modelFree: 'vendor/model:free',
        modelPaid: 'vendor/model-paid',
        db,
        maxAttempts: 3,
        sleep: async () => {},
      });
    }

    it('retries a transient upstream overload and succeeds', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          jsonResponse({ error: { message: 'Upstream error from Nvidia: Service temporarily overloaded' } }, 502),
        )
        .mockResolvedValueOnce(jsonResponse(okBody));
      vi.stubGlobal('fetch', fetchMock);

      const result = await retryingClient().complete({ purpose: 'draft', user: 'hi' });

      expect(result.text).toBe('SquarePilot online.');
      expect(fetchMock).toHaveBeenCalledTimes(2);

      // Both the failure and the success are on the ledger: the failed attempt
      // still consumed a free-tier slot.
      const rows = db.prepare('SELECT ok FROM llm_calls ORDER BY id').all() as { ok: number }[];
      expect(rows.map((r) => r.ok)).toEqual([0, 1]);
    });

    it('does not call the other model when the network never returned', async () => {
      const fetchMock = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
      vi.stubGlobal('fetch', fetchMock);
      const llm = new LlmClient({
        apiKey: 'k',
        modelFree: 'vendor/model:free',
        modelPaid: 'vendor/model-paid',
        sleep: async () => {},
        fallbackBetweenTiers: true,
        waitForNetwork: async () => false,
      });
      await expect(llm.complete({ purpose: 'draft', user: 'hi' })).rejects.toThrow('fetch failed');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('repeats a call cut by sleep on the same model instead of blaming it', async () => {
      let clock = 0;
      const models: string[] = [];
      const fetchMock = vi.fn(async (_url: string, init: { body: string; signal: AbortSignal }) => {
        models.push((JSON.parse(init.body) as { model: string }).model);
        if (models.length > 1) return jsonResponse(okBody);
        clock = 3600_000;
        return await new Promise<Response>((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('timed out')), { once: true });
        });
      });
      vi.stubGlobal('fetch', fetchMock);
      const waitForNetwork = vi.fn(async () => true);
      const llm = new LlmClient({
        apiKey: 'k',
        modelFree: 'vendor/model:free',
        modelPaid: 'vendor/model-paid',
        sleep: async () => {},
        timeoutMs: 20,
        fallbackBetweenTiers: true,
        waitForNetwork,
        now: () => clock,
      });
      await llm.complete({ purpose: 'draft', user: 'hi' });
      expect(models).toEqual(['vendor/model:free', 'vendor/model:free']);
      expect(waitForNetwork).toHaveBeenCalledTimes(1);
      expect(llm.fallbackNote()).toBeNull();
    });

    it('waits for the network before repeating a call that never connected', async () => {
      const fetchMock = vi
        .fn()
        .mockRejectedValueOnce(new TypeError('fetch failed'))
        .mockResolvedValueOnce(jsonResponse(okBody));
      vi.stubGlobal('fetch', fetchMock);
      const waitForNetwork = vi.fn(async () => true);
      const llm = new LlmClient({
        apiKey: 'k',
        modelFree: 'vendor/model:free',
        modelPaid: 'vendor/model-paid',
        sleep: async () => {},
        waitForNetwork,
      });
      await llm.complete({ purpose: 'draft', user: 'hi' });
      expect(waitForNetwork).toHaveBeenCalledTimes(1);
    });

    it('retries rate limits', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ error: { message: 'rate limited' } }, 429))
        .mockResolvedValueOnce(jsonResponse(okBody));
      vi.stubGlobal('fetch', fetchMock);

      await retryingClient().complete({ purpose: 'draft', user: 'hi' });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('does not retry a real rejection', async () => {
      const fetchMock = vi.fn(async () =>
        jsonResponse({ error: { message: 'model not found' } }, 404),
      );
      vi.stubGlobal('fetch', fetchMock);

      await expect(retryingClient().complete({ purpose: 'draft', user: 'hi' })).rejects.toThrow(
        /model not found/,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('does not retry truncation — the same prompt truncates again, so retrying only burns free-tier slots', async () => {
      const fetchMock = vi.fn(async () =>
        jsonResponse({
          choices: [{ message: { content: 'The user asks:' }, finish_reason: 'length' }],
        }),
      );
      vi.stubGlobal('fetch', fetchMock);

      await expect(retryingClient().complete({ purpose: 'draft', user: 'hi' })).rejects.toThrow(
        /truncated/,
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('gives up after the attempt budget and reports the last error', async () => {
      const fetchMock = vi.fn(async () =>
        jsonResponse({ error: { message: 'Service temporarily overloaded' } }, 502),
      );
      vi.stubGlobal('fetch', fetchMock);

      await expect(retryingClient().complete({ purpose: 'draft', user: 'hi' })).rejects.toThrow(
        /overloaded/,
      );
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });
  });
});
