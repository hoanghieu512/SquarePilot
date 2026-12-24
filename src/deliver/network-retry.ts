import { waitForNetwork } from '../utils/network.js';
import { ZaloError, type ZaloApi } from './zalo-api.js';

const MAX_SENDS = 3;
const MAX_SENDS_AFTER_TIMEOUT = 2;

function sendsAllowed(err: unknown): number {
  if (!(err instanceof ZaloError)) return 1;
  if (err.timedOut) return MAX_SENDS_AFTER_TIMEOUT;
  return err.unreachable ? MAX_SENDS : 1;
}

export function withNetworkRetry(api: ZaloApi, wait: () => Promise<boolean> = waitForNetwork): ZaloApi {
  async function deliver(send: () => Promise<unknown>): Promise<unknown> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await send();
      } catch (err) {
        if (attempt >= sendsAllowed(err) || !(await wait())) throw err;
      }
    }
  }

  return {
    ...api,
    sendMessage: (chatId, text) => deliver(() => api.sendMessage(chatId, text)),
    sendOnce: (chatId, text) => api.sendMessage(chatId, text),
    sendPhoto: (chatId, photoUrl, caption) => deliver(() => api.sendPhoto(chatId, photoUrl, caption)),
  };
}
