import path from 'node:path';
import { ConfigError, loadConfig, loadZaloConfig } from '../config/index.js';
import { closeDb, initDb } from '../database/index.js';
import { LlmClient } from '../llm/client.js';
import { draftAndDraw, runUpToDraft, type DraftContext } from '../pipeline.js';
import { withdrawDraft } from '../compose/compose-draft.js';
import { createCardPlanner } from '../compose/card-plan.js';
import { createSquareClient, resolveSquareKey, type SquareClient } from '../client/square-client.js';
import { createZaloApi, DEFAULT_API_BASE, type ZaloApi } from '../deliver/zalo-api.js';
import { noPostReport } from '../deliver/run-report.js';
import { dailyCapReason, vietnamTime } from '../deliver/daily-cap.js';
import { statusOf } from '../deliver/approval-store.js';
import { runApprovalSession } from '../deliver/approval-session.js';
import { createSessionHandlers } from '../deliver/session-handlers.js';
import { writeUnpublishedDraft } from '../deliver/vault-writer.js';
import { acquireSessionLock } from '../utils/session-lock.js';
import { createLogger } from '../utils/logger.js';
import { isReachable, waitForNetwork } from '../utils/network.js';
import { withNetworkRetry } from '../deliver/network-retry.js';

const logger = createLogger('run');

const STARTUP_NETWORK_PROBES = 240;

/** The approval chat, once the config has named it; used to say why a run posted nothing. */
let chat: { api: ZaloApi; chatId: string } | null = null;

async function tell(text: string): Promise<void> {
  if (!chat) return;
  try {
    await chat.api.sendMessage(chat.chatId, text);
  } catch (err) {
    logger.warn('Could not send the run report to Zalo', {
      reason: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * One full run: collect, pick, draft, draw, then wait in the approval chat
 * until the draft is published, rejected or expired.
 *
 * Publishing is off unless `--publish` is passed. Without it, "d" answers that
 * publishing is off and the draft stays pending, so the whole path can be
 * tried on real trends without anything reaching Binance Square.
 */
async function main(): Promise<void> {
  const publishEnabled = process.argv.includes('--publish');
  const headed = process.argv.includes('--headed');

  const config = loadConfig();
  const zalo = loadZaloConfig();
  if (!zalo.chatId) throw new ConfigError('Missing ZALO_CHAT_ID. Run `npm run zalo:setup` first.');
  const chatId = zalo.chatId;
  const controller = new AbortController();
  const waitOnline = (): Promise<boolean> => waitForNetwork({ signal: controller.signal });
  const waitForZalo = (): Promise<boolean> =>
    waitForNetwork({ signal: controller.signal, probe: () => isReachable(zalo.apiBase ?? DEFAULT_API_BASE) });
  const api = withNetworkRetry(createZaloApi({ token: zalo.token, apiBase: zalo.apiBase }), waitForZalo);
  chat = { api, chatId };

  let square: SquareClient | null = null;
  try {
    square = createSquareClient({ apiKey: resolveSquareKey() });
  } catch (err) {
    if (publishEnabled) throw err;
    logger.warn('No Square OpenAPI key: drafts go to Zalo without their card');
  }

  const db = initDb(config.dbPath);
  const lock = acquireSessionLock(path.join(path.dirname(config.dbPath), 'session.lock'));
  if (!lock.acquired) {
    logger.info(`Run ${lock.heldBy} is still waiting for approval; this run steps aside`);
    closeDb();
    return;
  }

  try {
    if (!(await waitForNetwork({ attempts: STARTUP_NETWORK_PROBES }))) {
      logger.error('No network, so this run collected nothing');
      process.exitCode = 1;
      return;
    }

    // Checked before collecting anything, so a capped run costs nothing.
    // A trial run cannot post, so the cap does not stop it.
    const capped = publishEnabled ? dailyCapReason(db, new Date()) : null;
    if (capped) {
      logger.info(`No run: ${capped}`);
      await tell(`SquarePilot ${vietnamTime(new Date())}: no run, ${capped}.`);
      return;
    }

    const llm = new LlmClient({
      apiKey: config.openRouterApiKey,
      geminiApiKey: config.geminiApiKey,
      modelFree: config.modelFree,
      modelPaid: config.modelPaid,
      fallbackBetweenTiers: true,
      waitForNetwork: waitOnline,
      db,
    });
    const visualDir = path.join(config.vaultDir, 'outputs', 'visuals', 'square-auto');
    const now = (): Date => new Date();

    const result = await runUpToDraft(db, config, { headed, llm, visualDir });
    const fallbackNote = llm.fallbackNote();
    if (fallbackNote) await tell(`SquarePilot: ${fallbackNote}`);
    const draftId = result.draftId;
    if (draftId === undefined || !result.context || statusOf(db, draftId) !== 'pending') {
      logger.info(
        !result.chosen
          ? 'No draft this run: no trend had both a perspective and a visual'
          : 'No draft this run: the draft failed its gates or has no card',
      );
      // A quiet run must not look like a run that never happened.
      await tell(noPostReport(result, now()));
      return;
    }

    const contexts = new Map<number, DraftContext>([[draftId, result.context]]);
    const modelFor = (tier: string): string =>
      tier === 'paid' ? config.modelPaid : tier === 'free' ? config.modelFree : tier;
    const handlers = createSessionHandlers({
      vaultDir: config.vaultDir,
      modelFor,
      db,
      square,
      publishEnabled,
      visualDir,
      now,
      contexts,
      planCard: createCardPlanner(llm),
      draw: (context) => draftAndDraw(db, config, context, { llm, visualDir, now }),
    });

    const stop = (): void => controller.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);

    try {
      const summary = await runApprovalSession(
        {
          db,
          api,
          chatId,
          now,
          square,
          modelFor,
          publishEnabled,
          handlers,
          signal: controller.signal,
          waitOnline,
        },
        [draftId],
      );
      logger.info(`Session over (${summary.reason}): ${summary.drafts.map((d) => `${d.code} ${d.status}`).join(', ')}`);
      // Offered and not published, including an approved draft whose publish
      // result was unclear: kept for the approval-rate stats.
      const hasPost = db.prepare('SELECT 1 FROM posts WHERE draft_id = ?');
      for (const d of summary.drafts.filter((x) => hasPost.get(x.id) === undefined)) {
        try {
          writeUnpublishedDraft(db, d.id, { vaultDir: config.vaultDir, now: now(), modelFor });
        } catch (err) {
          logger.warn(`Could not keep draft ${d.code} in the vault`, {
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      }
    } catch (err) {
      // The draft could not be put in front of the owner: it must not sit in
      // the queue where a later "d" could post it unseen.
      withdrawDraft(db, draftId, 'not-sent');
      throw err;
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
  } finally {
    lock.release();
    closeDb();
  }
}

main().catch(async (err) => {
  const message = err instanceof Error ? err.message : String(err);
  logger.error(message);
  await tell(`SquarePilot run failed: ${message.slice(0, 600)}`);
  process.exit(1);
});
