import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';
import type { CardPlan } from '../src/compose/card-plan.js';
import type { VisualSchema } from '../src/compose/data-gate.js';
import { renderDraftVisual, renderNewVisual } from '../src/visual/draft-visual.js';
import { memoryDb, seedDraft } from './helpers/approval-db.js';

const NOW = new Date('2026-12-26T00:00:00.000Z');
const BODY =
  '#Tag\n\nA top post says $BTC fell 13%. The tag has 61,244 views across 241 posts, or 254 views per post.\n\nNobody is reading.';
const PLAN: CardPlan = {
  focal: '13%',
  label: '$BTC fell',
  takeaway: 'Nobody is reading.',
  claimed: true,
  graphic: { kind: 'number' },
};

describe('the card of a draft', () => {
  let db: Database.Database;
  let drawn: VisualSchema[];
  let draftId: number;
  const render = async (schema: VisualSchema) => {
    drawn.push(schema);
    return { png: Buffer.from(''), bytes: 1, width: 1, height: 1 };
  };
  const input = () => ({
    draftId,
    body: BODY,
    hashtag: '#Tag',
    baseSchema: {
      headline_1: 'TAG',
      focal_number: '99%',
      stat_tiles: [
        { label: 'views', value: '61.2K' },
        { label: 'posts', value: '241' },
        { label: 'cited', value: '13%' },
      ],
      footer_source: 'DATA: Binance Square · 2026-12-26',
    },
    visualDir: '/v',
    now: NOW,
    render,
  });
  beforeEach(() => {
    db = memoryDb();
    drawn = [];
    draftId = seedDraft(db, { body: BODY });
  });
  afterEach(() => db.close());

  it('follows the plan, and names a reported figure as a claim', async () => {
    const plan = vi.fn(async () => PLAN);
    await renderDraftVisual(db, { ...input(), plan });
    expect(plan).toHaveBeenCalledWith({ recentKinds: [], body: BODY, currentYear: 2026, excludeFocal: [], draftId });
    expect(drawn[0]).toMatchObject({
      focal_number: '13%',
      focal_subline: '$BTC fell',
      takeaway: 'Nobody is reading.',
      graphic: { kind: 'number' },
      footer_source: 'CLAIM: Binance Square · 2026-12-26',
      stat_tiles: [{ label: 'views' }, { label: 'posts' }],
    });
  });

  it('draws two contrasts in a row differently, and tells the planner what came before', async () => {
    const contrast = { ...PLAN, focal: '', label: '', graphic: { kind: 'contrast', is: 'Markdown', not: 'Exit' } as const };
    const plan = vi.fn(async () => contrast);
    await renderDraftVisual(db, { ...input(), plan });
    db.prepare(`UPDATE visuals SET image_url = 'https://x', offered_at = ?`).run(NOW.toISOString());
    const next = seedDraft(db, { body: BODY });
    await renderDraftVisual(db, { ...input(), draftId: next, plan });
    expect(drawn.map((s) => s.style)).toEqual([
      { theme: 0, frame: 0, look: 0 },
      { theme: 1, frame: 1, look: 1 },
    ]);
    expect(plan).toHaveBeenLastCalledWith(expect.objectContaining({ recentKinds: ['contrast'] }));

    await renderNewVisual(db, draftId, { visualDir: '/v', now: NOW, render, plan });
    expect(plan).toHaveBeenLastCalledWith(expect.objectContaining({ excludeFocal: ['Markdown'] }));
  });

  it('carries the hashtag of the post, whichever way the card was planned', async () => {
    await renderDraftVisual(db, { ...input(), plan: async () => PLAN });
    await renderDraftVisual(db, { ...input(), plan: async () => null });
    await renderDraftVisual(db, { ...input(), excludeFocal: ['254'] });
    expect(drawn.map((s) => s.hashtag)).toEqual(['#Tag', '#Tag', '#Tag']);
  });

  it('draws the views per post when there is no plan', async () => {
    await renderDraftVisual(db, { ...input(), plan: async () => null });
    expect(drawn[0]).toMatchObject({ focal_number: '254', graphic: { kind: 'ratio' } });
    expect(drawn[0]!.footer_source).toMatch(/^DATA:/);
  });

  it('falls back to a figure of the draft once that one was shown', async () => {
    await renderDraftVisual(db, { ...input(), excludeFocal: ['254'] });
    expect(drawn[0]).toMatchObject({ focal_number: '13%', graphic: { kind: 'number' } });
  });

  it('starts a new card clean, carrying nothing over from the last one', async () => {
    await renderDraftVisual(db, { ...input(), plan: async () => PLAN });
    db.prepare(`UPDATE visuals SET image_url = 'https://x', offered_at = ?`).run(NOW.toISOString());
    const plan = vi.fn(async () => null);
    await renderNewVisual(db, draftId, { visualDir: '/v', now: NOW, render, plan });
    expect(plan).toHaveBeenCalledWith(expect.objectContaining({ excludeFocal: ['13%'] }));
    expect(drawn[1]).toMatchObject({ focal_number: '254', graphic: { kind: 'ratio' } });
    expect(drawn[1]!.takeaway).toBeUndefined();
    expect(drawn[1]!.footer_source).toMatch(/^DATA:/);
  });

  it('shows a sentence of the post, never a year, when the post has no number to show', async () => {
    const body = '#Tag\n\nDrafts are due by January 2027.\n\nA target is not a plan.';
    db.prepare('UPDATE drafts SET body = ? WHERE id = ?').run(body, draftId);
    await renderDraftVisual(db, { ...input(), body });
    expect(drawn[0]).toMatchObject({ focal_number: '', takeaway: 'A target is not a plan.', graphic: { kind: 'quote' } });
    expect(drawn[0]!.focal_subline).toBeUndefined();

    db.prepare(`UPDATE visuals SET image_url = 'https://x', offered_at = ?`).run(NOW.toISOString());
    await renderNewVisual(db, draftId, { visualDir: '/v', now: NOW, render });
    expect(drawn[1]).toMatchObject({ takeaway: 'Drafts are due by January 2027.', graphic: { kind: 'quote' } });

    db.prepare(`UPDATE visuals SET image_url = 'https://x', offered_at = ?`).run(NOW.toISOString());
    expect((await renderNewVisual(db, draftId, { visualDir: '/v', now: NOW, render })).ok).toBe(false);
  });
});
