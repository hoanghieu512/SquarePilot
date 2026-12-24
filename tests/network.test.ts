import { describe, expect, it, vi } from 'vitest';
import { isReachable, waitForNetwork } from '../src/utils/network.js';
import { withNetworkRetry } from '../src/deliver/network-retry.js';
import { createZaloApi, ZaloError, type ZaloApi } from '../src/deliver/zalo-api.js';

describe('waitForNetwork', () => {
  it('returns at once when the network is up', async () => {
    const sleep = vi.fn(async () => {});
    expect(await waitForNetwork({ probe: async () => true, sleep })).toBe(true);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('keeps probing until the network comes back', async () => {
    const answers = [false, false, true];
    const sleep = vi.fn(async () => {});
    expect(await waitForNetwork({ probe: async () => answers.shift()!, sleep, intervalMs: 7 })).toBe(true);
    expect(sleep.mock.calls).toEqual([[7], [7]]);
  });

  it('gives up after its attempts, counted in probes and not in wall-clock time', async () => {
    const probe = vi.fn(async () => false);
    expect(await waitForNetwork({ probe, sleep: async () => {}, attempts: 4 })).toBe(false);
    expect(probe).toHaveBeenCalledTimes(4);
  });
});

describe('stopping a wait', () => {
  it('ends the wait between probes when the caller aborts', async () => {
    const controller = new AbortController();
    const probe = vi.fn(async () => false);
    setTimeout(() => controller.abort(), 10);
    const started = Date.now();
    expect(await waitForNetwork({ probe, intervalMs: 60_000, signal: controller.signal })).toBe(false);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(probe).toHaveBeenCalledTimes(1);
  });
});

describe('isReachable', () => {
  it('counts any HTTP answer as reachable', async () => {
    expect(await isReachable('https://x.test', vi.fn(async () => new Response(null, { status: 404 })))).toBe(true);
  });

  it('counts a connection failure as unreachable', async () => {
    const down = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await isReachable('https://x.test', down)).toBe(false);
  });
});

describe('withNetworkRetry', () => {
  const unreachable = () => Object.assign(new ZaloError('fetch failed'), { unreachable: true });
  const timedOut = () => Object.assign(new ZaloError('timed out'), { timedOut: true });

  it.each([
    ['a gateway page', () => new Response('<html>bad gateway</html>', { status: 502 })],
    ['a broken 200 body', () => new Response('{"ok":tr', { status: 200 })],
    ['a refusal without a code', () => new Response('{"ok":false,"description":"no"}', { status: 200 })],
  ])('does not repeat a send that got an answer: %s', async (_name, answer) => {
    const fetchImpl = vi.fn(async () => answer());
    const api = withNetworkRetry(createZaloApi({ token: 't', fetchImpl }), async () => true);
    await expect(api.sendMessage('chat', 'x')).rejects.toThrow();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('repeats a send whose connection failed in the real client', async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(new Response('{"ok":true,"result":{}}'));
    const api = withNetworkRetry(createZaloApi({ token: 't', fetchImpl }), async () => true);
    await api.sendMessage('chat', 'x');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('repeats a send that timed out only once', async () => {
    const send = vi.fn().mockImplementation(async () => {
      throw timedOut();
    });
    await expect(withNetworkRetry(apiWith(send), async () => true).sendMessage('chat', 'x')).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('offers a send that never waits', async () => {
    const send = vi.fn().mockRejectedValue(unreachable());
    const wait = vi.fn(async () => true);
    await expect(withNetworkRetry(apiWith(send), wait).sendOnce!('chat', 'x')).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
  });

  function apiWith(sendMessage: () => Promise<unknown>): ZaloApi {
    return { sendMessage, sendPhoto: sendMessage, getUpdates: async () => [] } as unknown as ZaloApi;
  }

  it.each(['sendMessage', 'sendPhoto'] as const)('sends a %s again once the network is back', async (method) => {
    const send = vi.fn().mockRejectedValueOnce(unreachable()).mockResolvedValueOnce('sent');
    const wait = vi.fn(async () => true);
    expect(await withNetworkRetry(apiWith(send), wait)[method]('chat', 'x')).toBe('sent');
    expect(wait).toHaveBeenCalledTimes(1);
  });

  it('does not repeat a message Zalo refused', async () => {
    const send = vi.fn().mockRejectedValue(new ZaloError('bad chat', 400));
    await expect(withNetworkRetry(apiWith(send), async () => true).sendMessage('chat', 'x')).rejects.toThrow('bad chat');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('gives up when the network never returns', async () => {
    const send = vi.fn().mockRejectedValue(unreachable());
    await expect(withNetworkRetry(apiWith(send), async () => false).sendMessage('chat', 'x')).rejects.toThrow(
      'fetch failed',
    );
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('stops after three failed sends on a network that looks up', async () => {
    const send = vi.fn().mockRejectedValue(unreachable());
    await expect(withNetworkRetry(apiWith(send), async () => true).sendMessage('chat', 'x')).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(3);
  });
});
