import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { Config } from './config/index.js';
import { collectTrends, type EligibleTrend } from './collect/trend-collector.js';
import { readHashtagPosts, type HashtagPost } from './collect/hashtag-reader.js';
import { readAngles, syncAngles } from './perspective/angle-store.js';
import { readLenses, syncLenses } from './perspective/lens-store.js';
import {
  consensusUsedRecently,
  recentNewsStories,
  recordSelection,
  selectPerspective,
  type SelectorInput,
} from './perspective/selector.js';
import { findNews } from './perspective/news-finder.js';
import { createNewsArchive, type NewsArchive } from './collect/news-archive.js';
import { gatherAll } from './perspective/evidence.js';
import { isNews, type Perspective, type SelectionResult } from './perspective/types.js';
import { recentModes, selectMode, type ModeChoice } from './compose/modes.js';
import { runDataGate, type DataGateResult, type VisualSchema } from './compose/data-gate.js';
import { loadVoiceAssets } from './compose/prompt-assets.js';
import type { DraftRequest } from './compose/drafter.js';
import {
  composeDraft,
  recentAnchorTiers,
  recordDraft,
  withdrawDraft,
  type ComposeOutcome,
} from './compose/compose-draft.js';
import { createCardPlanner } from './compose/card-plan.js';
import { readRecentPosts } from './compose/recent-posts.js';
import { personaCapInUse } from './compose/persona-guard.js';
import { pipelineFactsFor, resolveAnchor } from './compose/anchor.js';
import { readAnchorBank } from './perspective/anchor-bank.js';
import type { LlmClient } from './llm/client.js';
import type { RenderResult } from './visual/render.js';
import { renderDraftVisual } from './visual/draft-visual.js';
import { createLogger } from './utils/logger.js';

const logger = createLogger('pipeline');

export interface Candidate {
  trend: EligibleTrend;
  topPosts: HashtagPost[];
  selection: SelectionResult;
  dataGate: DataGateResult | null;
  mode: ModeChoice | null;
  selectionId: number;
  covered?: boolean;
}

/**
 * Everything a draft was written from. Kept in memory by the run that waits
 * for approval, so a rewrite drafts again from the same trend, posts,
 * perspective and anchor without collecting anything a second time.
 */
export interface DraftContext {
  request: DraftRequest;
  selectionId: number;
  /** What the data gate found, before alignment to any one draft. */
  baseSchema: Partial<VisualSchema>;
}

export interface DrawnDraft {
  draft: ComposeOutcome;
  draftId: number;
  /** Present when the draft passed and its card was drawn: only then is it pending. */
  visual?: RenderResult & { path: string };
  /** Why a passed draft has no card, when it has none. */
  visualSkipped?: string;
}

export interface PipelineResult {
  candidates: Candidate[];
  /** The one that will be drafted, or null on a quiet day. */
  chosen: Candidate | null;
  /** Present once a draft has been attempted for `chosen`. */
  draft?: ComposeOutcome;
  draftId?: number;
  /** Present once the visual has been rendered. */
  visual?: RenderResult & { path: string };
  /** Present once a draft has been attempted, for a rewrite. */
  context?: DraftContext;
  /** What the trends page gave this run, for the report when nothing is posted. */
  trends?: { all: number; eligible: number; rejected: { hashtag: string; reason: string }[] };
  /** Why a draft that passed its gates has no card, when it has none. */
  visualSkipped?: string;
}

/**
 * The paper texture under every card, kept in the vault with the other
 * visual assets: `outputs/visuals/assets/paper-texture.{png,jpg}`. None
 * there draws the flat paper colour, as before.
 */
export function paperTexture(vaultDir: string): string | undefined {
  const dir = path.join(vaultDir, 'outputs', 'visuals', 'assets');
  return ['paper-texture.png', 'paper-texture.jpg']
    .map((f) => path.join(dir, f))
    .find((f) => fs.existsSync(f));
}

/**
 * Write a draft from its context, record it, and draw its card.
 *
 * Shared by the first draft of a run and every rewrite, so both leave the
 * queue in the same state: a draft is pending only when it passed every gate
 * and has a card, because there is no post without an image.
 */
export async function draftAndDraw(
  db: Database.Database,
  config: Config,
  context: DraftContext,
  options: { llm: LlmClient; visualDir?: string; now?: () => Date },
): Promise<DrawnDraft> {
  const now = options.now ?? (() => new Date());

  // One account, two pipelines: the hand-written posts in the vault count
  // toward the persona cap and the shape comparison exactly like this bot's
  // own. Read per draft, so a rewrite sees a post published meanwhile.
  const history = readRecentPosts(db, path.join(config.vaultDir, 'outputs', 'square'));

  // The model calls of this compose are tied to the draft afterwards, since
  // its id only exists once it is recorded. Every call after the mark belongs
  // to this compose unless a dry run is drafting at the same moment, which
  // would only blur the cost figure.
  const { mark } = db.prepare('SELECT COALESCE(MAX(id), 0) AS mark FROM llm_calls').get() as { mark: number };
  const draft = await composeDraft(context.request, { llm: options.llm, recent: history, now });
  const draftId = recordDraft(db, context.selectionId, draft);
  db.prepare('UPDATE llm_calls SET draft_id = ? WHERE id > ? AND draft_id IS NULL').run(draftId, mark);
  logger.info(
    draft.ok
      ? `Draft ready: ${draft.lengths.nfc} NFC / ${draft.lengths.nfd} NFD via ${draft.tier}`
      : `Draft failed all ${draft.attempts.length} attempts`,
  );
  if (!draft.ok) return { draft, draftId };

  if (!options.visualDir) {
    withdrawDraft(db, draftId, 'no-visual');
    return { draft, draftId, visualSkipped: 'no visual directory given' };
  }

  const drawn = await renderDraftVisual(db, {
    draftId,
    body: draft.body,
    hashtag: context.request.trend.hashtag,
    baseSchema: context.baseSchema,
    visualDir: options.visualDir,
    now: now(),
    plan: createCardPlanner(options.llm),
  });
  if (!drawn.ok) {
    logger.warn(`Visual skipped: ${drawn.reason}`);
    withdrawDraft(db, draftId, 'no-visual');
    return { draft, draftId, visualSkipped: drawn.reason };
  }
  if (drawn.changed.length > 0) logger.info('Visual aligned to the draft', { changed: drawn.changed });

  return { draft, draftId, visual: { ...drawn.rendered, path: drawn.visual.pngPath! } };
}

function isDraftable(c: Candidate): boolean {
  return c.selection.outcome !== 'stop' && c.dataGate?.ok === true && c.mode !== null;
}

function storyCandidate(candidates: Candidate[]): Candidate | undefined {
  return candidates.find(
    (c) =>
      isDraftable(c) &&
      c.selection.outcome !== 'stop' &&
      (c.selection.outcome === 'angle' || isNews(c.selection.perspective)),
  );
}

export function cardSource(perspective: Perspective, now: Date): string | null {
  return isNews(perspective) ? `DATA: news reports via GDELT · ${now.toISOString().slice(0, 10)}` : null;
}

export function chooseCandidate(candidates: Candidate[]): Candidate | null {
  return (
    storyCandidate(candidates) ??
    candidates.find((c) => isDraftable(c) && !c.covered) ??
    candidates.find(isDraftable) ??
    null
  );
}

/**
 * Everything up to but not including the draft.
 *
 * Trends are tried in order for a perspective and enough data for a visual;
 * one with an angle or news is preferred. Trying more than one is deliberate: the day's slot should
 * not be lost because the highest-ranked trend happened to be unusable.
 */
export async function runUpToDraft(
  db: Database.Database,
  config: Config,
  options: {
    headed?: boolean;
    maxTrends?: number;
    /** Notes a person supplied for `author` lenses, keyed by lens id. */
    authorNotes?: Record<string, string[]>;
    /** Supply to draft the chosen candidate. Omit to stop before writing. */
    llm?: LlmClient;
    /** Where to write the rendered PNG. Omit to skip rendering. */
    visualDir?: string;
    newsArchive?: NewsArchive;
  } = {},
): Promise<PipelineResult> {
  const angles = readAngles(path.join(config.vaultDir, 'angles'));
  syncAngles(db, angles);

  const lenses = syncLenses(db, readLenses(path.join(config.vaultDir, 'lenses')));
  logger.info(`Vault: ${angles.length} angles, ${lenses.length} lenses`);

  const collected = await collectTrends(db, { headed: options.headed });
  const trends = { all: collected.all.length, eligible: collected.eligible.length, rejected: collected.rejected };
  const recent = recentModes(db);
  const consensusBlocked = consensusUsedRecently(db);
  if (consensusBlocked) logger.info('Shared-word posts are off this run: one was offered recently');

  const newsArchive = options.llm ? (options.newsArchive ?? createNewsArchive()) : undefined;
  const covered = recentNewsStories(db, new Date());

  const candidates: Candidate[] = [];

  for (const trend of collected.eligible.slice(0, options.maxTrends ?? 5)) {
    const topPosts = await readHashtagPosts(trend.hashtag, 10).catch((err) => {
      logger.warn(`Could not read posts under ${trend.hashtag}: ${(err as Error).message}`);
      return [] as HashtagPost[];
    });

    // Evidence is gathered before the ladder runs, so a lens is offered only
    // when the thing it demands actually exists. `author` lenses stay empty
    // until a person supplies a note, which drops them at the ladder.
    const lensEvidence = gatherAll(lenses, {
      trend,
      topPosts,
      authorNotes: options.authorNotes,
    });

    const input: SelectorInput = {
      trend,
      allTrends: collected.all,
      angles,
      lenses,
      topPosts,
      lensEvidence,
      consensusUsedRecently: consensusBlocked,
    };
    let selection = selectPerspective(input);
    const gate = runDataGate({ trend, topPosts });
    let isCovered = false;

    if (options.llm && newsArchive && selection.outcome !== 'angle' && gate.ok && !storyCandidate(candidates)) {
      const found = await findNews({
        llm: options.llm,
        archive: newsArchive,
        trend,
        topPosts,
        covered,
        now: new Date(),
      });
      isCovered = !found.ok && found.covered === true;
      selection = selectPerspective({
        ...input,
        ...(found.ok ? { news: found.news } : { newsReason: found.reason }),
      });
    }

    // The data gate only matters once there is something to say.
    const dataGate = selection.outcome === 'stop' ? null : gate;
    const mode = selection.outcome === 'stop' || !dataGate?.ok ? null : selectMode(recent);

    const selectionId = recordSelection(
      db,
      trend.trendId,
      selection,
      mode?.spec.mode ?? null,
      dataGate ? (dataGate.ok ? 'pass' : `fail: ${dataGate.reason}`) : null,
    );

    candidates.push({
      trend,
      topPosts,
      selection,
      dataGate,
      mode,
      selectionId,
      ...(isCovered ? { covered: true } : {}),
    });
  }

  const chosen = chooseCandidate(candidates);

  if (!chosen) {
    logger.info('Nothing to write today - no trend produced both a perspective and a visual');
    return { candidates, chosen: null, trends };
  }

  logger.info(
    `Chosen: ${chosen.trend.hashtag} via ${chosen.selection.outcome} in ${chosen.mode!.spec.mode} mode`,
  );

  const selection = chosen.selection;
  if (!options.llm || selection.outcome === 'stop') return { candidates, chosen, trends };

  // Voice files are read per run, so an edit in Content-Creator takes effect on
  // the next pass with no deploy.
  const assets = loadVoiceAssets(config.contentCreatorDir);

  // The persona cap counts the hand-written posts too, so the anchor ladder
  // reads the same history the gates will.
  const history = readRecentPosts(db, path.join(config.vaultDir, 'outputs', 'square'));

  // Rule E5's anchor is chosen here, not by the drafter. See `resolveAnchor`.
  const perspective = selection.perspective;
  const anchor = resolveAnchor({
    perspective,
    rawNotes: perspective.kind === 'lens' ? (options.authorNotes?.[perspective.ref] ?? []) : [],
    bank: readAnchorBank(config.vaultDir),
    pipelineFacts: pipelineFactsFor(chosen.trend, chosen.topPosts, perspective.sources),
    recentTiers: recentAnchorTiers(db),
    personaCapInUse: personaCapInUse(history.map((p) => p.personaText)),
    now: new Date(),
  });
  logger.info(
    `Anchor: ${anchor.tier}${anchor.ref ? ` (${anchor.ref})` : ''}` +
      (anchor.mayNameJob ? '' : ', job mention not allowed (cap in use)'),
  );

  const lensIcon = perspective.kind === 'lens' ? lenses.find((l) => l.id === perspective.ref)?.icon : undefined;
  const texture = paperTexture(config.vaultDir);
  const newsSource = cardSource(perspective, new Date());

  // The data gate passed for `chosen`, or it would not have been chosen.
  const context: DraftContext = {
    request: {
      trend: chosen.trend,
      perspective,
      mode: chosen.mode!.spec,
      topPosts: chosen.topPosts,
      assets,
      anchor,
    },
    selectionId: chosen.selectionId,
    baseSchema: {
      ...(chosen.dataGate?.ok ? chosen.dataGate.available : {}),
      // A post from a lens carries that lens's icon; angles and tensions have none.
      ...(lensIcon ? { icon: lensIcon } : {}),
      ...(texture ? { texture } : {}),
      ...(newsSource ? { footer_source: newsSource } : {}),
    },
  };

  const drawn = await draftAndDraw(db, config, context, {
    llm: options.llm,
    visualDir: options.visualDir,
  });
  return {
    candidates,
    chosen,
    draft: drawn.draft,
    draftId: drawn.draftId,
    visual: drawn.visual,
    visualSkipped: drawn.visualSkipped,
    context,
    trends,
  };
}
