import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../src/database/migrations.js';
import { consensusUsedRecently, selectPerspective } from '../src/perspective/selector.js';
import { explainStop } from '../src/deliver/run-report.js';
import type { Trend } from '../src/collect/parse-trends.js';

const AT = '2026-12-31T00:00:00Z';

describe('consensusUsedRecently', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    db.prepare(
      `INSERT INTO trends (hashtag, rank, view_count, content_count, collected_at) VALUES ('#X', 1, 1000, 10, ?)`,
    ).run(AT);
  });
  afterEach(() => db.close());

  function select(ref: string): number {
    const info = db
      .prepare(`INSERT INTO selections (trend_id, outcome, source_ref, created_at) VALUES (1, 'tension', ?, ?)`)
      .run(ref, AT);
    return Number(info.lastInsertRowid);
  }

  function draft(selectionId: number, status: string, offeredAt: string | null): void {
    const info = db
      .prepare(
        `INSERT INTO drafts (selection_id, body, nfc_len, nfd_len, model_used, status, created_at)
         VALUES (?, 'x', 1, 1, 'free', ?, ?)`,
      )
      .run(selectionId, status, AT);
    db.prepare(
      `INSERT INTO visuals (draft_id, visual_type, mood, schema_json, created_at, offered_at)
       VALUES (?, 'macro_card', 'neutral', '{}', ?, ?)`,
    ).run(info.lastInsertRowid, AT, offeredAt);
  }

  const offer = (ref: string, status = 'approved'): void => draft(select(ref), status, AT);

  it('is free when nothing was ever offered', () => {
    expect(consensusUsedRecently(db)).toBe(false);
  });

  it('blocks until four other posts were offered', () => {
    offer('consensus');
    for (let i = 0; i < 3; i++) offer('scale');
    expect(consensusUsedRecently(db)).toBe(true);
    offer('scale');
    expect(consensusUsedRecently(db)).toBe(false);
  });

  it.each(['pending', 'rejected', 'expired'])('counts a %s post too', (status) => {
    offer('consensus', status);
    expect(consensusUsedRecently(db)).toBe(true);
  });

  it('ignores a post that was never offered', () => {
    select('consensus');
    draft(select('consensus'), 'rejected', null);
    expect(consensusUsedRecently(db)).toBe(false);
  });

  it('counts rewrites of one post once', () => {
    offer('consensus');
    const rewritten = select('scale');
    for (let i = 0; i < 4; i++) draft(rewritten, 'rejected', AT);
    expect(consensusUsedRecently(db)).toBe(true);
  });
});

describe('selectPerspective with shared words used recently', () => {
  const posts = Array.from({ length: 10 }, (_, i) => ({
    id: String(i),
    authorName: 'a',
    text: 'liquidity treasury inflation',
    likeCount: 0,
    viewCount: 10,
  }));

  function pick(viewCount: number, blocked: boolean) {
    const trend: Trend = {
      hashtag: '#FedMeeting',
      hashtagId: 1,
      rank: 1,
      viewCount,
      contentCount: 100,
      tradingPairs: [],
    };
    return selectPerspective({
      trend,
      allTrends: [trend],
      angles: [],
      lenses: [],
      topPosts: posts,
      consensusUsedRecently: blocked,
    });
  }

  it('stops and says why when shared words are all there is', () => {
    expect(pick(5_000, false).outcome).toBe('tension');
    const result = pick(5_000, true);
    expect(result.outcome).toBe('stop');
    expect(explainStop(result.rejected)).toBe('only shared words, used recently');
  });

  it('still uses another tension on the same trend', () => {
    const result = pick(50_000, true);
    expect(result.outcome === 'stop' ? null : result.perspective.ref).toBe('scale');
  });
});
