import type Database from 'better-sqlite3';
import { vietnamDate } from '../compose/recent-posts.js';
import { draftCode } from './draft-code.js';

/**
 * Posts the bot may publish per day, the day counted in Vietnam.
 *
 * Only the bot's own posts count. Posts the owner writes by hand on the same
 * account are not visible through the API, so they are not counted.
 */
export const DAILY_POST_CAP = 1;

export interface BotPost {
  id: number;
  code: string;
  at: Date;
}

/** `HH:MM` in Vietnam. */
export function vietnamTime(at: Date): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
  }).format(at);
}

/**
 * Drafts approved for posting on the Vietnam day of `now`, oldest first.
 *
 * An approved draft is a post that went out, or may have: a publish with an
 * unclear result stays approved rather than going back to the queue, and it
 * counts here so the cap cannot be passed by a post that has no Square id.
 */
export function botPostsToday(db: Database.Database, now: Date): BotPost[] {
  // The Vietnam day of `now` started less than 24 hours ago.
  const since = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const rows = db
    .prepare(
      `SELECT id, resolved_at FROM drafts
       WHERE status = 'approved' AND resolved_at >= ? AND resolved_at <= ?
       ORDER BY resolved_at ASC`,
    )
    .all(since, now.toISOString()) as { id: number; resolved_at: string }[];
  const today = vietnamDate(now);
  return rows
    .map((r) => ({ id: r.id, code: draftCode(r.id), at: new Date(r.resolved_at) }))
    .filter((p) => vietnamDate(p.at) === today);
}

/** Why the bot may not post again today, or null while it still may. */
export function dailyCapReason(db: Database.Database, now: Date, cap = DAILY_POST_CAP): string | null {
  const posts = botPostsToday(db, now);
  if (posts.length < cap) return null;
  const list = posts.map((p) => `${p.code} at ${vietnamTime(p.at)}`).join(', ');
  return `the bot already posted today (${list}); the cap is ${cap} a day`;
}
