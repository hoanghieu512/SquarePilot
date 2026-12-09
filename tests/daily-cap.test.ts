import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import { draftCode } from '../src/deliver/draft-code.js';
import { botPostsToday, dailyCapReason } from '../src/deliver/daily-cap.js';
import { memoryDb, seedDraft } from './helpers/approval-db.js';

/** A draft the owner answered at `resolvedAt`, with the given status. */
function answered(db: Database.Database, status: 'approved' | 'rejected' | 'expired', resolvedAt: string): number {
  const id = seedDraft(db, { status, createdAt: resolvedAt });
  db.prepare('UPDATE drafts SET resolved_at = ? WHERE id = ?').run(resolvedAt, id);
  return id;
}

describe('daily cap', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = memoryDb();
  });
  afterEach(() => db.close());

  it('allows a post when the bot has posted nothing today', () => {
    expect(botPostsToday(db, new Date('2026-11-18T13:00:00Z'))).toEqual([]);
    expect(dailyCapReason(db, new Date('2026-11-18T13:00:00Z'))).toBeNull();
  });

  it('blocks a second post on the same Vietnam day and names the first one', () => {
    // 07:56 and 20:00 in Vietnam on 18/11: the day that saw two posts.
    const first = answered(db, 'approved', '2026-11-18T00:56:49.145Z');
    const now = new Date('2026-11-18T13:00:00Z');

    expect(botPostsToday(db, now).map((p) => p.id)).toEqual([first]);
    expect(dailyCapReason(db, now)).toBe(
      `the bot already posted today (${draftCode(first)} at 07:56); the cap is 1 a day`,
    );
  });

  it('counts the day in Vietnam, not in UTC', () => {
    // Posted 23:30 on 17/11 in Vietnam; at 00:30 on 18/11 that was yesterday,
    // though both times fall on 17/11 in UTC.
    answered(db, 'approved', '2026-11-17T16:30:00Z');
    expect(dailyCapReason(db, new Date('2026-11-17T17:30:00Z'))).toBeNull();

    // Posted 06:30 on 18/11 in Vietnam; at 13:00 that is today, though UTC
    // puts the post on 17/11 and the check on 18/11.
    answered(db, 'approved', '2026-11-17T23:30:00Z');
    expect(dailyCapReason(db, new Date('2026-11-18T06:00:00Z'))).not.toBeNull();
  });

  it('counts only drafts that went out, not rejected, expired or pending ones', () => {
    answered(db, 'rejected', '2026-11-18T01:00:00Z');
    answered(db, 'expired', '2026-11-18T02:00:00Z');
    seedDraft(db, { status: 'pending', createdAt: '2026-11-18T03:00:00Z' });
    expect(dailyCapReason(db, new Date('2026-11-18T13:00:00Z'))).toBeNull();
  });

  it('counts only posts made by `now`, so a check at 13:00 does not see the 20:28 post', () => {
    const first = answered(db, 'approved', '2026-11-18T00:56:00Z');
    answered(db, 'approved', '2026-11-18T13:28:00Z');
    expect(botPostsToday(db, new Date('2026-11-18T06:00:00Z')).map((p) => p.id)).toEqual([first]);
  });

  it('takes a larger cap', () => {
    answered(db, 'approved', '2026-11-18T00:56:00Z');
    const now = new Date('2026-11-18T13:00:00Z');
    expect(dailyCapReason(db, now, 2)).toBeNull();
    answered(db, 'approved', '2026-11-18T06:00:00Z');
    expect(dailyCapReason(db, now, 2)).toMatch(/at 07:56, .* at 13:00\); the cap is 2 a day$/);
  });
});
