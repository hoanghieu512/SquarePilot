import path from 'node:path';
import type Database from 'better-sqlite3';
import { cardSubject, type CardGraphic, type CardStyle, type VisualSchema } from '../compose/data-gate.js';
import { alignVisualToDraft } from '../compose/visual-alignment.js';
import { attentionPlan, quotePlan, type CardPlan, type CardPlanner } from '../compose/card-plan.js';
import { FRAMES, LOOKS } from './layout.js';
import { THEMES } from './palette.js';
import { renderToFile, type RenderResult } from './render.js';

/**
 * The card for one draft: aligned to what the draft says, drawn, and recorded.
 *
 * A draft can have several visuals: the first from the pipeline, more when the
 * owner asks for a new one from the approval chat. The newest row is the one
 * shown and, if approved, the one posted.
 */

export interface VisualRow {
  id: number;
  draftId: number;
  schema: Partial<VisualSchema>;
  pngPath: string | null;
  imageUrl: string | null;
  /** When the card reached the approval chat as an image; null if it never did. */
  offeredAt: string | null;
}

export type DraftVisualResult =
  | { ok: true; visual: VisualRow; changed: string[]; rendered: RenderResult }
  | { ok: false; reason: string };

export type RenderFn = (schema: VisualSchema, filePath: string) => Promise<RenderResult>;

/**
 * A file-name-safe slug. Hashtags carry "?", curly quotes and "$", which end
 * up in the PNG name and in the image name sent to Square.
 */
export function visualSlug(hashtag: string): string {
  const slug = hashtag
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/, '');
  return slug || 'card';
}

interface RawVisual {
  id: number;
  draft_id: number;
  schema_json: string;
  png_path: string | null;
  image_url: string | null;
  offered_at: string | null;
}

const COLUMNS = 'id, draft_id, schema_json, png_path, image_url, offered_at';

function toRow(r: RawVisual): VisualRow {
  return {
    id: r.id,
    draftId: r.draft_id,
    schema: JSON.parse(r.schema_json) as Partial<VisualSchema>,
    pngPath: r.png_path,
    imageUrl: r.image_url,
    offeredAt: r.offered_at,
  };
}

/** The newest card drawn for a draft, shown or not: the one to offer next. */
export function latestVisual(db: Database.Database, draftId: number): VisualRow | undefined {
  const r = db
    .prepare(`SELECT ${COLUMNS} FROM visuals WHERE draft_id = ? ORDER BY id DESC LIMIT 1`)
    .get(draftId) as RawVisual | undefined;
  return r ? toRow(r) : undefined;
}

/**
 * The newest card the owner actually saw: the one an approval refers to, and
 * so the one posted. A newer card that failed to upload or to reach the chat
 * does not replace it.
 */
export function latestOfferedVisual(db: Database.Database, draftId: number): VisualRow | undefined {
  const r = db
    .prepare(
      `SELECT ${COLUMNS} FROM visuals
       WHERE draft_id = ? AND offered_at IS NOT NULL AND image_url IS NOT NULL
       ORDER BY id DESC LIMIT 1`,
    )
    .get(draftId) as RawVisual | undefined;
  return r ? toRow(r) : undefined;
}

export function markVisualOffered(db: Database.Database, visualId: number, at: Date): void {
  db.prepare('UPDATE visuals SET offered_at = ? WHERE id = ?').run(at.toISOString(), visualId);
}

/** Every focal number the owner has seen on this draft's cards, oldest first. */
export function shownFocals(db: Database.Database, draftId: number): string[] {
  const rows = db
    .prepare('SELECT schema_json FROM visuals WHERE draft_id = ? AND offered_at IS NOT NULL ORDER BY id ASC')
    .all(draftId) as { schema_json: string }[];
  return rows
    .map((r) => JSON.parse(r.schema_json) as Partial<VisualSchema>)
    .map(cardSubject)
    .filter((f): f is string => typeof f === 'string' && f.length > 0);
}

const RECENT_CARDS = 2;

function recentKinds(db: Database.Database, draftId: number): string[] {
  const rows = db
    .prepare(
      `SELECT schema_json FROM visuals
       WHERE id IN (SELECT MAX(id) FROM visuals WHERE draft_id < ? AND offered_at IS NOT NULL GROUP BY draft_id)
       ORDER BY draft_id DESC LIMIT ?`,
    )
    .all(draftId, RECENT_CARDS) as { schema_json: string }[];
  return rows.map((r) => (JSON.parse(r.schema_json) as Partial<VisualSchema>).graphic?.kind ?? 'number');
}

function nextStyle(db: Database.Database, kind: CardGraphic['kind']): CardStyle {
  const last = (where: string, ...args: string[]): Partial<CardStyle> | undefined => {
    const r = db
      .prepare(`SELECT json_extract(schema_json, '$.style') AS style FROM visuals ${where} ORDER BY id DESC LIMIT 1`)
      .get(...args) as { style: string | null } | undefined;
    return r && (JSON.parse(r.style ?? '{}') as Partial<CardStyle>);
  };
  const after = (used: number | undefined, size: number): number => ((used ?? 0) + 1) % size;
  const card = last('');
  const sameKind = last(`WHERE COALESCE(json_extract(schema_json, '$.graphic.kind'), 'number') = ?`, kind);
  return {
    theme: card ? after(card.theme, THEMES.length) : 0,
    frame: card ? after(card.frame, FRAMES.length) : 0,
    look: sameKind ? after(sameKind.look, LOOKS[kind]) : 0,
  };
}

export function setVisualImageUrl(db: Database.Database, visualId: number, url: string): void {
  db.prepare('UPDATE visuals SET image_url = ? WHERE id = ?').run(url, visualId);
}

export interface DraftVisualInput {
  draftId: number;
  body: string;
  hashtag: string;
  /** What the data gate found, or the last card when asking for a new one. */
  baseSchema: Partial<VisualSchema>;
  visualDir: string;
  now: Date;
  excludeFocal?: string[];
  render?: RenderFn;
  plan?: CardPlanner;
}

function applyPlan(base: Partial<VisualSchema>, plan: CardPlan): Partial<VisualSchema> {
  const { focal_subline: _oldLabel, ...rest } = base;
  return {
    ...rest,
    focal_number: plan.focal,
    ...(plan.label ? { focal_subline: plan.label } : {}),
    graphic: plan.graphic,
    ...(plan.takeaway ? { takeaway: plan.takeaway } : {}),
    stat_tiles: (base.stat_tiles ?? []).filter((t) => t.label !== 'cited'),
    footer_source: (base.footer_source ?? '').replace(/^DATA:/, plan.claimed ? 'CLAIM:' : 'DATA:'),
  };
}

export async function renderDraftVisual(
  db: Database.Database,
  input: DraftVisualInput,
): Promise<DraftVisualResult> {
  const { takeaway: _takeaway, graphic: _graphic, ...rest } = input.baseSchema;
  const base = { ...rest, hashtag: input.hashtag, footer_source: (rest.footer_source ?? '').replace(/^CLAIM:/, 'DATA:') };
  const currentYear = input.now.getUTCFullYear();
  const excludeFocal = input.excludeFocal ?? [];
  const plan =
    (await input.plan?.({ body: input.body, currentYear, excludeFocal, recentKinds: recentKinds(db, input.draftId), draftId: input.draftId })) ??
    attentionPlan(input.body, { currentYear, excludeFocal });

  const planned = (chosen: CardPlan) => {
    const schema = applyPlan(base, chosen);
    return {
      schema,
      changed: [`focal_number ${base.focal_number || '(none)'} -> ${cardSubject(schema) || '(none)'} (${chosen.graphic.kind})`],
    };
  };
  let drawn: { schema: Partial<VisualSchema>; changed: string[] };
  if (plan) {
    drawn = planned(plan);
  } else {
    const aligned = alignVisualToDraft(base, input.body, { currentYear, excludeFocal });
    if (aligned.ok) {
      drawn = { schema: { ...aligned.schema, graphic: { kind: 'number' } }, changed: aligned.changed };
    } else {
      const quote = quotePlan(input.body, { currentYear, excludeFocal });
      if (!quote) return { ok: false, reason: aligned.reason };
      drawn = planned(quote);
    }
  }
  const { changed } = drawn;
  const schema = { ...drawn.schema, style: nextStyle(db, drawn.schema.graphic?.kind ?? 'number') };

  // One file per card, so a new visual never overwrites the one already on
  // the owner's phone and a rewrite never overwrites the draft it replaces.
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM visuals WHERE draft_id = ?').get(input.draftId) as {
    n: number;
  };
  const variant = n > 0 ? `-v${n + 1}` : '';
  const pngPath = path.join(
    input.visualDir,
    `${input.now.toISOString().slice(0, 10)}-${visualSlug(input.hashtag)}-d${input.draftId}${variant}.png`,
  );

  // "No image, no post": a card that cannot be drawn (over a length cap, over
  // the upload size) is a refusal like any other, so the caller withdraws the
  // draft instead of leaving it pending with no card.
  let rendered: RenderResult;
  try {
    rendered = await (input.render ?? renderToFile)(schema as VisualSchema, pngPath);
  } catch (err) {
    return { ok: false, reason: `the card could not be drawn: ${err instanceof Error ? err.message : String(err)}` };
  }
  const info = db
    .prepare(
      `INSERT INTO visuals (draft_id, visual_type, mood, schema_json, png_path, bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.draftId,
      schema.visual_type ?? 'macro_card',
      schema.mood_variant ?? 'neutral',
      JSON.stringify(schema),
      pngPath,
      rendered.bytes,
      input.now.toISOString(),
    );

  return {
    ok: true,
    visual: {
      id: Number(info.lastInsertRowid),
      draftId: input.draftId,
      schema,
      pngPath,
      imageUrl: null,
      offeredAt: null,
    },
    changed,
    rendered,
  };
}

/**
 * A different card for a draft already in the approval chat, from the
 * database alone: it works for a draft written by an earlier run too.
 */
export async function renderNewVisual(
  db: Database.Database,
  draftId: number,
  opts: { visualDir: string; now: Date; render?: RenderFn; plan?: CardPlanner },
): Promise<DraftVisualResult> {
  const draft = db
    .prepare(
      `SELECT d.body, t.hashtag FROM drafts d
       JOIN selections s ON s.id = d.selection_id
       JOIN trends t ON t.id = s.trend_id
       WHERE d.id = ?`,
    )
    .get(draftId) as { body: string; hashtag: string } | undefined;
  if (!draft) return { ok: false, reason: `no draft ${draftId}` };

  const current = latestVisual(db, draftId);
  if (!current) return { ok: false, reason: 'the draft has no card to start from' };

  return renderDraftVisual(db, {
    draftId,
    body: draft.body,
    hashtag: draft.hashtag,
    baseSchema: current.schema,
    visualDir: opts.visualDir,
    now: opts.now,
    excludeFocal: shownFocals(db, draftId),
    render: opts.render,
    plan: opts.plan,
  });
}
