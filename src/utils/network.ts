import { createLogger } from './logger.js';

const logger = createLogger('network');

const PROBE_URLS = ['https://bot-api.zaloplatforms.com', 'https://www.google.com/generate_204'];
const PROBE_TIMEOUT_MS = 5_000;
const PROBE_INTERVAL_MS = 10_000;
const PROBE_ATTEMPTS = 120;

export interface WaitForNetworkOptions {
  probe?: () => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  intervalMs?: number;
  attempts?: number;
  signal?: AbortSignal;
}

export async function isReachable(url: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try {
    await fetchImpl(url, { method: 'HEAD', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) });
    return true;
  } catch {
    return false;
  }
}

async function isOnline(): Promise<boolean> {
  const answers = await Promise.all(PROBE_URLS.map((url) => isReachable(url)));
  return answers.includes(true);
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const finish = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

export async function waitForNetwork(options: WaitForNetworkOptions = {}): Promise<boolean> {
  const { probe = isOnline, intervalMs = PROBE_INTERVAL_MS, attempts = PROBE_ATTEMPTS, signal } = options;
  const sleep = options.sleep ?? ((ms: number) => abortableSleep(ms, signal));
  for (let attempt = 1; attempt <= attempts && !signal?.aborted; attempt++) {
    if (await probe()) {
      if (attempt > 1) logger.info('Network is back');
      return true;
    }
    if (attempt === 1) logger.warn('No network, waiting for it');
    if (attempt < attempts) await sleep(intervalMs);
  }
  return false;
}
