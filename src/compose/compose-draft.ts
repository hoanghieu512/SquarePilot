import type Database from 'better-sqlite3';
import { DRAFT_BUDGET } from '../llm/budgets.js';
import { LlmError, type LlmClient, type Tier } from '../llm/client.js';
import { DRAFTER_SYSTEM, buildPrompt, type DraftRequest } from './drafter.js';
import { runToneGate } from './tone-gate.js';
import { checkShape, measureShape } from './shape-scorer.js';
import { planMisses, planShape } from './shape-plan.js';
import { checkPersona } from './persona-guard.js';
import { shapePeers, type RecentPost } from './recent-posts.js';
import type { AnchorAssignment, AnchorTier } from './anchor.js';
import { DISCLAIMER_RESERVE, composePost, measure, withDisclaimer, type Lengths } from './text-validation.js';
import { normalizeCashtags } from './cashtags.js';
import { factSourcesFrom, runFactGate } from './fact-gate.js';
import { createLogger } from '../utils/logger.js';
import { dropModelDisclaimer, groupLongNumbers } from './post-format.js';

const logger = createLogger('compose');

export interface ComposeOptions {
  llm: LlmClient;
  /**
   * The account's recent posts, newest first, from the vault and the database
   * (see `readRecentPosts`). Used by the shape and persona gates.
   */
  recent?: RecentPost[];
  /** Attempts before giving up. Attempt 2 onward escalates to the paid model. */
  maxAttempts?: number;
  /** Clock for the fact gate's current-year allowance. */
  now?: () => Date;
}

export interface GateOutcome {
  attempt: number;
  tier: Tier;
  toneOk: boolean;
  shapeOk: boolean;
  personaOk: boolean;
  /** Figures and claims are backed by the sources (see `fact-gate.ts`). */
  factsOk: boolean;
  /** Per-gate reasons, so the gate columns hold their own gate's corrections. */
  toneCorrections?: string[];
  factCorrections?: string[];
  /** Set when the drafter call hit the token limit; no gate ran for this attempt. */
  truncated?: true;
  corrections: string[];
}

export const TRUNCATED_CORRECTION =
  'Your previous output ran past the length budget and was cut off. Output the post body only, with no analysis, no self-check, no alternatives and no commentary.';

export interface ComposeOutcome {
  ok: boolean;
  body: string;
  lengths: Lengths;
  tier: Tier;
  attempts: GateOutcome[];
  escalated: boolean;
  anchor: AnchorAssignment;
}

/**
 * Draft, then hold it against four gates, then rewrite with what failed.
 *
 * The gates answer different questions and none subsumes another. Tone asks
 * whether it sounds like the author; shape asks whether it is built like the
 * last few posts; persona asks whether it leans on the job title again; facts
 * asks whether every figure and claim comes from the sources. A draft can pass
 * any three and still be wrong.
 *
 * Corrections are fed back verbatim. Telling a model to "try again" reproduces
 * the same draft; telling it "seven paragraphs, move the judgement to the end,
 * drop the phrase X" changes something.
 */
export async function composeDraft(
  req: DraftRequest,
  opts: ComposeOptions,
): Promise<ComposeOutcome> {
  const maxAttempts = opts.maxAttempts ?? 3;
  const recent = opts.recent ?? [];
  const recentShapes = shapePeers(recent, opts.now?.() ?? new Date()).map(measureShape);
  let plan = planShape(recentShapes, req.mode.constraints);
  const recentPersona = recent.map((p) => p.personaText);

  const attempts: GateOutcome[] = [];
  let corrections: string[] = [];
  let lastBody = '';
  let lastLengths: Lengths = { nfc: 0, nfd: 0 };

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // Free first. The point of the project is to find out whether it suffices,
    // so paying on attempt one would destroy the measurement.
    let tier: Tier = attempt === 1 ? 'free' : 'paid';

    let result;
    try {
      result = await opts.llm.complete({
        purpose: 'draft',
        ...DRAFT_BUDGET,
        tier,
        temperature: 0.85,
        system: DRAFTER_SYSTEM,
        user: buildPrompt({ ...req, shape: plan, corrections }),
      });
      tier = result.tier;
    } catch (err) {
      if (!(err instanceof LlmError) || !err.truncated) throw err;
      tier = err.tier ?? tier;
      attempts.push({
        attempt,
        tier,
        toneOk: false,
        shapeOk: false,
        personaOk: false,
        factsOk: false,
        truncated: true,
        corrections: [TRUNCATED_CORRECTION],
      });
      logger.warn(`Attempt ${attempt} (${tier}) was truncated by the token limit`);
      corrections = [TRUNCATED_CORRECTION];
      continue;
    }

    const tagged = normalizeCashtags(result.text.trim(), {
      hashtag: req.trend.hashtag,
      // Guardrails are left out: they name what the post must NOT do.
      grounding: [req.perspective.summary, ...req.perspective.evidence],
    });
    if (tagged.removed.length > 0 || tagged.added.length > 0) {
      logger.info('Cashtags adjusted', { removed: tagged.removed, added: tagged.added });
    }

    // Fixes code can make with certainty, before any gate sees the text: digit
    // grouping, and no second disclaimer next to the appended one.
    const formatted = groupLongNumbers(dropModelDisclaimer(tagged.text));
    // The gates judge the post as written; the disclaimer is appended to what
    // is published, inside the length budget reserved for it here.
    const composed = composePost(formatted, req.trend.hashtag, undefined, { reserve: DISCLAIMER_RESERVE });
    const published = withDisclaimer(composed.body);
    lastBody = published;
    lastLengths = measure(published);

    const tone = await runToneGate(composed.body, {
      llm: opts.llm,
      assets: req.assets,
      tier: 'free',
      anchor: req.anchor,
    });
    const measured = measureShape(composed.body);
    const shape = checkShape(measured, recentShapes);
    const persona = checkPersona(composed.body, recentPersona);
    // The figure check is code and always runs. The claim judge costs a call,
    // so like the tone judge it is skipped when the draft is going back anyway.
    const facts = await runFactGate(composed.body, factSourcesFrom(req), {
      llm: opts.llm,
      tier: 'free',
      currentYear: (opts.now?.() ?? new Date()).getUTCFullYear(),
      judge: tone.ok && shape.ok && persona.ok,
    });

    let shapeCorrections: string[] = [];
    if (!shape.ok) {
      if (planMisses(measured, plan).length === 0) plan = planShape([...recentShapes, measured], req.mode.constraints);
      shapeCorrections = [shape.reason!, ...planMisses(measured, plan)];
    }

    const next = [
      ...tone.corrections,
      ...shapeCorrections,
      ...(persona.ok ? [] : [persona.reason!]),
      ...facts.corrections,
    ];

    attempts.push({
      attempt,
      tier,
      toneOk: tone.ok,
      shapeOk: shape.ok,
      personaOk: persona.ok,
      factsOk: facts.ok,
      toneCorrections: tone.corrections,
      factCorrections: facts.corrections,
      corrections: next,
    });

    if (tone.ok && shape.ok && persona.ok && facts.ok) {
      logger.info(`Draft passed on attempt ${attempt} (${tier})`);
      return {
        ok: true,
        body: published,
        lengths: measure(published),
        tier,
        attempts,
        escalated: attempt > 1,
        anchor: req.anchor,
      };
    }

    logger.warn(`Attempt ${attempt} (${tier}) failed ${next.length} check(s)`, {
      tone: tone.ok,
      shape: shape.ok,
      persona: persona.ok,
      facts: facts.ok,
    });
    corrections = next;
  }

  return {
    ok: false,
    body: lastBody,
    lengths: lastLengths,
    tier: 'paid',
    attempts,
    escalated: maxAttempts > 1,
    anchor: req.anchor,
  };
}

export function recordDraft(
  db: Database.Database,
  selectionId: number,
  outcome: ComposeOutcome,
  shapeVector: string | null = null,
): number {
  const last = outcome.attempts[outcome.attempts.length - 1];
  const info = db
    .prepare(
      `INSERT INTO drafts
         (selection_id, body, nfc_len, nfd_len, shape_vector, tone_gate, shape_gate, persona_gate,
          fact_gate, anchor_tier, anchor_ref, attempts_json, model_used, escalated, status,
          reject_reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      selectionId,
      outcome.body,
      outcome.lengths.nfc,
      outcome.lengths.nfd,
      shapeVector,
      gateColumn(last?.toneOk, last?.toneCorrections ?? last?.corrections),
      last?.shapeOk ? 'pass' : 'fail',
      last?.personaOk ? 'pass' : 'fail',
      gateColumn(last?.factsOk, last?.factCorrections),
      outcome.anchor.tier,
      outcome.anchor.ref,
      JSON.stringify(outcome.attempts),
      outcome.tier,
      outcome.escalated ? 1 : 0,
      // Only a draft that passed every gate waits for approval. The approver
      // treats 'pending' as "on the owner's phone", so a failed draft stored
      // as pending could be published by a bare "d" for six hours.
      outcome.ok ? 'pending' : 'rejected',
      outcome.ok ? null : 'gates-failed',
      new Date().toISOString(),
    );
  return Number(info.lastInsertRowid);
}

function gateColumn(ok: boolean | undefined, corrections: string[] | undefined): string {
  if (ok) return 'pass';
  return corrections && corrections.length > 0 ? `fail: ${corrections.join(' | ')}` : 'fail';
}

/**
 * Take a passed draft off the approval queue when it cannot be sent: no
 * visual means no post, so it must never sit in 'pending'.
 */
export function withdrawDraft(db: Database.Database, draftId: number, reason: string): void {
  db.prepare(
    `UPDATE drafts SET status = 'rejected', reject_reason = ?, resolved_at = ? WHERE id = ? AND status = 'pending'`,
  ).run(reason, new Date().toISOString(), draftId);
}

/** Anchor tiers of the most recently published posts, newest first. */
export function recentAnchorTiers(db: Database.Database, limit = 10): (AnchorTier | null)[] {
  const rows = db
    .prepare(
      `SELECT d.anchor_tier AS tier FROM posts p JOIN drafts d ON d.id = p.draft_id
       ORDER BY p.published_at DESC LIMIT ?`,
    )
    .all(limit) as { tier: AnchorTier | null }[];
  return rows.map((r) => r.tier);
}
