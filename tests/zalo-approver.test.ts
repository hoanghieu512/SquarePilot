import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../src/database/migrations.js';
import type { ZaloApi, ZaloUpdate } from '../src/deliver/zalo-api.js';
import { draftCode, parseDraftCode } from '../src/deliver/draft-code.js';
import {
  expireStale,
  pendingDraftIds,
  resolve,
  revertRewriteToPending,
  revertToPending,
  statusOf,
} from '../src/deliver/approval-store.js';
import {
  REJECT_REASONS,
  handleUpdate,
  parseCommand,
  pollLoop,
  pollOnce,
  sendForApproval,
  splitMessage,
  type ApproverDeps,
  type DraftCard,
} from '../src/deliver/zalo-approver.js';

const CHAT = 'chat-allowed-1';
const USER = 'user-1';
const NOW = new Date('2026-11-14T12:00:00.000Z');

function hoursAgo(h: number): string {
  return new Date(NOW.getTime() - h * 3600_000).toISOString();
}

function makeCard(over: Partial<DraftCard> = {}): DraftCard {
  return {
    draftId: 1,
    hashtag: '#Test',
    body: 'Paragraph one line one.\nParagraph one line two.\n\nParagraph two.',
    nfc: 120,
    nfd: 125,
    perspective: { kind: 'lens', summary: 'Funding is a mood' },
    mode: 'observe',
    model: 'model-x',
    escalated: false,
    gates: { tone: 'pass', shape: 'pass', persona: 'pass' },
    anchor: { tier: 'bank', ref: 'A01' },
    photoUrl: 'https://img.example.com/draft-1.png',
    ...over,
  };
}

function fakeApi() {
  const calls: { type: 'photo' | 'message'; chatId: string; text: string; photoUrl?: string }[] = [];
  const api = {
    getMe: vi.fn(async () => ({ id: 'bot' })),
    sendPhoto: vi.fn(async (chatId: string, photoUrl: string, caption?: string) => {
      calls.push({ type: 'photo', chatId, photoUrl, text: caption ?? '' });
      return { message_id: 'p1' };
    }),
    sendMessage: vi.fn(async (chatId: string, text: string) => {
      calls.push({ type: 'message', chatId, text });
      return { message_id: 'm1' };
    }),
    getUpdates: vi.fn(async () => [] as ZaloUpdate[]),
    setWebhook: vi.fn(async () => ({})),
    deleteWebhook: vi.fn(async () => ({})),
    getWebhookInfo: vi.fn(async () => ({})),
  };
  return { api, calls };
}

let msgCounter = 0;
function textUpdate(
  text: string,
  over: { chatId?: string; userId?: string; isBot?: boolean; messageId?: string; eventName?: string } = {},
): ZaloUpdate {
  msgCounter += 1;
  return {
    event_name: over.eventName ?? 'message.text.received',
    message: {
      from: {
        id: over.userId ?? USER,
        display_name: 'Owner',
        is_bot: over.isBot ?? false,
      },
      chat: {
        id: over.chatId ?? CHAT,
        chat_type: 'PRIVATE',
      },
      text,
      message_id: over.messageId ?? `msg-${msgCounter}`,
      date: 1750316131602,
    },
  };
}

describe('draftCode and parseDraftCode', () => {
  it('round-trips every id from 1 to 100000 with uppercase output of at least 2 symbols', () => {
    const allowed = new Set('ACDEFGHJKMNPQRTUVWXY34679');
    for (let id = 1; id <= 100_000; id++) {
      const code = draftCode(id);
      if (id <= 50 || id % 997 === 0 || id === 100_000) {
        expect(code.length).toBeGreaterThanOrEqual(2);
        expect(code).toBe(code.toUpperCase());
        for (const ch of code) {
          expect(allowed.has(ch)).toBe(true);
        }
      }
      expect(parseDraftCode(code)).toBe(id);
    }
  });

  it('parses case-insensitively', () => {
    const id = parseDraftCode('K7');
    expect(id).not.toBeNull();
    expect(parseDraftCode('k7')).toBe(id);
    expect(draftCode(id!)).toBe('K7');
    expect(parseDraftCode('gnAA')).toBe(parseDraftCode('GNAA'));
  });

  it('rejects look-alike symbols, short strings, and invalid inputs', () => {
    for (const lookalike of ['0', 'O', '1', 'I', 'L', '2', 'Z', '5', 'S', '8', 'B']) {
      expect(parseDraftCode(`A${lookalike}`), `A${lookalike}`).toBeNull();
      expect(parseDraftCode(`${lookalike}A`), `${lookalike}A`).toBeNull();
    }
    for (const bad of ['', 'A', 'K', '7', 'AA', 'AAA', 'K7!', 'K 7', '-K7']) {
      expect(parseDraftCode(bad), bad).toBeNull();
    }
  });
});

describe('parseCommand', () => {
  it('parses all specified Vietnamese and shorthand examples', () => {
    expect(parseCommand('d K7')).toEqual({ action: 'publish', code: 'K7' });
    expect(parseCommand('Đăng K7')).toEqual({ action: 'publish', code: 'K7' });
    expect(parseCommand('dang k7')).toEqual({ action: 'publish', code: 'K7' });
    expect(parseCommand('  D   k7 ')).toEqual({ action: 'publish', code: 'K7' });
    expect(parseCommand('viết lại K7')).toEqual({ action: 'rewrite', code: 'K7' });
    expect(parseCommand('v K7')).toEqual({ action: 'rewrite', code: 'K7' });
    expect(parseCommand('viet K7')).toEqual({ action: 'rewrite', code: 'K7' });
    expect(parseCommand('a K7')).toEqual({ action: 'newVisual', code: 'K7' });
    expect(parseCommand('anh K7')).toEqual({ action: 'newVisual', code: 'K7' });
    expect(parseCommand('đổi ảnh K7')).toEqual({ action: 'newVisual', code: 'K7' });
    expect(parseCommand('b K7 3')).toEqual({ action: 'reject', code: 'K7', reason: 'facts' });
    expect(parseCommand('Bỏ k7')).toEqual({ action: 'reject', code: 'K7' });
    expect(parseCommand('Bỏ k7 3')).toEqual({ action: 'reject', code: 'K7', reason: 'facts' });
    expect(parseCommand('b 3')).toEqual({ action: 'reject', reason: 'facts' });
    expect(parseCommand('?')).toEqual({ action: 'help' });
    expect(parseCommand('help')).toEqual({ action: 'help' });
  });

  it('rejects accented words in the code position while keeping accented verbs', () => {
    expect(parseCommand('d dạ')).toBeNull();
    expect(parseCommand('d cả')).toBeNull();
    expect(parseCommand('ảnh đẹp')).toBeNull();
    expect(parseCommand('d nè')).toBeNull();
    expect(parseCommand('Đăng K7')).toEqual({ action: 'publish', code: 'K7' });
    expect(parseCommand('viết lại K7')).toEqual({ action: 'rewrite', code: 'K7' });
    expect(parseCommand('Bỏ k7 3')).toEqual({ action: 'reject', code: 'K7', reason: 'facts' });
    expect(parseCommand('b 3')).toEqual({ action: 'reject', reason: 'facts' });
  });

  it('accepts the footer label copied after a command, and nothing else after it', () => {
    // 2026-11-15: the owner copied "a AC new visual" from the first footer.
    expect(parseCommand('a AC new visual')).toEqual({ action: 'newVisual', code: 'AC' });
    expect(parseCommand('a K7 · new visual')).toEqual({ action: 'newVisual', code: 'K7' });
    expect(parseCommand('d K7 publish')).toEqual({ action: 'publish', code: 'K7' });
    expect(parseCommand('D K7 · Publish')).toEqual({ action: 'publish', code: 'K7' });
    expect(parseCommand('v K7 rewrite')).toEqual({ action: 'rewrite', code: 'K7' });
    expect(parseCommand('b K7 3 reject')).toEqual({ action: 'reject', code: 'K7', reason: 'facts' });
    for (const bad of [
      // Review 2026-11-15: a label with nothing before it, or with punctuation
      // or symbols around it, made questions and negations publish.
      'Đang publish?',
      'đang publish...',
      'd ? publish',
      'd ❌ publish',
      'd publish?',
      'd publish',
      'a new visual',
      'd K7 · publish?',
      'd K7 ❌ publish',
      'a K7 (new visual)',
      'd K7 đừng đăng',
      'd K7 rewrite',
      'a K7 visual',
      'a K7 new',
      'v K7 publish',
      'd K7 publish now',
      'd K7 3 publish',
      'b K7 reject 3',
      'd dạ publish',
    ]) {
      expect(parseCommand(bad), bad).toBeNull();
    }
  });

  it('parses code-less commands for single-draft shorthand', () => {
    expect(parseCommand('d')).toEqual({ action: 'publish' });
    expect(parseCommand('Đăng')).toEqual({ action: 'publish' });
    expect(parseCommand('v')).toEqual({ action: 'rewrite' });
    expect(parseCommand('viết lại')).toEqual({ action: 'rewrite' });
    expect(parseCommand('a')).toEqual({ action: 'newVisual' });
    expect(parseCommand('đổi ảnh')).toEqual({ action: 'newVisual' });
    expect(parseCommand('b')).toEqual({ action: 'reject' });
  });

  it('rejects unknown verbs, invalid codes, out-of-range reasons, and extra tokens', () => {
    for (const bad of [
      'hello',
      'd K7 9',
      'dK7',
      'd K7 3',
      'v K7 1',
      'a K7 2',
      'b K7 0',
      'b K7 7',
      'b 9',
      'd O1',
      'd B8',
      'd A',
      '? K7',
      'help me',
      '',
      '   ',
    ]) {
      expect(parseCommand(bad), bad).toBeNull();
    }
  });
});

describe('splitMessage', () => {
  it('packs whole paragraphs greedily and rejoins with \\n\\n when splits fall on paragraph boundaries', () => {
    const p1 = 'First paragraph with some text. '.repeat(25).trim();
    const p2 = 'Second paragraph with more text. '.repeat(25).trim();
    const p3 = 'Third paragraph ending the post. '.repeat(25).trim();
    const text = [p1, p2, p3].join('\n\n');

    const chunks = splitMessage(text, 1900);
    expect(chunks.length).toBe(2);
    for (const c of chunks) {
      expect(c.length).toBeLessThanOrEqual(1900);
    }
    expect(chunks.join('\n\n')).toBe(text);
  });

  it('preserves all non-whitespace characters in order and stays <= 1900 on a 4500-character body', () => {
    // Mix of normal paragraphs, an oversized multi-sentence paragraph, an oversized space-only paragraph, and a hard-cut block.
    const sentenceBlock = Array.from(
      { length: 45 },
      (_, i) => `Sentence number ${i + 1} explains the market structure in detail.`,
    ).join(' ');
    const wordBlock = Array.from({ length: 300 }, (_, i) => `word${i}`).join(' ');
    const body = `${sentenceBlock}\n\n${wordBlock}`;
    expect(body.length).toBeGreaterThanOrEqual(4500);

    const chunks = splitMessage(body, 1900);
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const c of chunks) {
      expect(c.length).toBeGreaterThan(0);
      expect(c.length).toBeLessThanOrEqual(1900);
    }
    expect(chunks.join('').replace(/\s+/g, '')).toBe(body.replace(/\s+/g, ''));

    // Also test a 4500-character contiguous string with no spaces (hard cut).
    const contiguous = Array.from({ length: 4500 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('');
    const hardChunks = splitMessage(contiguous, 1900);
    expect(hardChunks.map((c) => c.length)).toEqual([1900, 1900, 700]);
    expect(hardChunks.join('')).toBe(contiguous);
  });
});

describe('zalo-approver and approval-store', () => {
  let db: Database.Database;
  let published: ReturnType<typeof vi.fn>;
  let rewritten: ReturnType<typeof vi.fn>;
  let newVisual: ReturnType<typeof vi.fn>;
  let rejected: ReturnType<typeof vi.fn>;
  let fake: ReturnType<typeof fakeApi>;
  let deps: ApproverDeps;

  function insertDraft(createdAt = hoursAgo(1), status = 'pending'): number {
    const info = db
      .prepare(
        `INSERT INTO drafts (selection_id, body, nfc_len, nfd_len, model_used, status, created_at)
         VALUES (1, 'b', 1, 1, 'm', ?, ?)`,
      )
      .run(status, createdAt);
    return Number(info.lastInsertRowid);
  }

  const row = (id: number) =>
    db.prepare('SELECT status, reject_reason, resolved_at FROM drafts WHERE id = ?').get(id) as {
      status: string;
      reject_reason: string | null;
      resolved_at: string | null;
    };

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    db.prepare(
      `INSERT INTO trends (hashtag, rank, view_count, content_count, collected_at)
       VALUES ('#T', 1, 1, 1, '2026-11-14T00:00:00Z')`,
    ).run();
    db.prepare(
      `INSERT INTO selections (trend_id, outcome, created_at) VALUES (1, 'lens', '2026-11-14T00:00:00Z')`,
    ).run();
    published = vi.fn(async () => {});
    rewritten = vi.fn(async () => {});
    newVisual = vi.fn(async () => {});
    rejected = vi.fn(async () => {});
    fake = fakeApi();
    deps = {
      api: fake.api as unknown as ZaloApi,
      db,
      chatId: CHAT,
      now: () => NOW,
      seen: new Set<string>(),
      onPublish: published as unknown as ApproverDeps['onPublish'],
      onRewrite: rewritten as unknown as ApproverDeps['onRewrite'],
      onNewVisual: newVisual as unknown as ApproverDeps['onNewVisual'],
      onReject: rejected as unknown as NonNullable<ApproverDeps['onReject']>,
    };
  });

  afterEach(() => {
    db.close();
  });

  describe('approval-store helpers', () => {
    it('tracks status, pending ids, resolve, revertToPending, and expireStale', () => {
      const id1 = insertDraft(hoursAgo(7));
      const id2 = insertDraft(hoursAgo(2));
      expect(statusOf(db, id1)).toBe('pending');
      expect(statusOf(db, 9999)).toBeNull();
      expect(pendingDraftIds(db)).toEqual([id1, id2]);

      const expired = expireStale(db, NOW);
      expect(expired).toEqual([id1]);
      expect(statusOf(db, id1)).toBe('expired');
      expect(pendingDraftIds(db)).toEqual([id2]);

      expect(resolve(db, NOW, id2, 'approved', null)).toBe(true);
      expect(resolve(db, NOW, id2, 'approved', null)).toBe(false);
      expect(statusOf(db, id2)).toBe('approved');

      revertToPending(db, id2);
      expect(row(id2)).toEqual({ status: 'pending', reject_reason: null, resolved_at: null });

      expect(resolve(db, NOW, id2, 'rejected', 'rewrite-requested')).toBe(true);
      expect(revertToPending(db, id2)).toBe(false);
      expect(revertRewriteToPending(db, id2)).toBe(true);
      expect(row(id2)).toEqual({ status: 'pending', reject_reason: null, resolved_at: null });

      expect(resolve(db, NOW, id2, 'rejected', 'facts')).toBe(true);
      expect(revertRewriteToPending(db, id2)).toBe(false);
      expect(statusOf(db, id2)).toBe('rejected');
    });
  });

  describe('sendForApproval', () => {
    it('sends photo with header caption, then verbatim body chunks, then footer with real code', async () => {
      const id = insertDraft();
      const code = draftCode(id);
      const p1 = 'First paragraph of the draft.\nWith a second line.';
      const p2 = 'Second paragraph with *markdown* _chars_ #tag $100.';
      await sendForApproval(
        deps,
        makeCard({
          draftId: id,
          hashtag: '#Bitcoin',
          body: `${p1}\n\n${p2}`,
          escalated: true,
          gates: { tone: 'pass', shape: 'ok', persona: 'pass', data: 'pass' },
          anchor: { tier: 'bank', ref: 'A01' },
          photoUrl: 'https://img.example.com/1.png',
        }),
      );

      expect(fake.calls.map((c) => c.type)).toEqual(['photo', 'message', 'message']);
      expect(fake.calls[0]?.photoUrl).toBe('https://img.example.com/1.png');
      expect(fake.calls[0]?.text.split('\n')).toEqual([
        `[${code}] #Bitcoin`,
        'NFC 120 / NFD 125',
        'lens: Funding is a mood',
        'observe',
        'model-x (escalated)',
        'gates: tone pass · shape ok · persona pass · data pass',
        'anchor: bank A01',
      ]);

      // Body arrives verbatim in one chunk since it fits <= 1900.
      expect(fake.calls[1]?.text).toBe(`${p1}\n\n${p2}`);

      // Footer uses the real code and lists the six numbered reasons.
      const footerLines = fake.calls[2]!.text.split('\n');
      expect(footerLines.slice(0, 5)).toEqual([
        `[${code}] Reply with one of:`,
        `d ${code} · publish`,
        `v ${code} · rewrite`,
        `a ${code} · new visual`,
        `b ${code} 1-6 · reject, with a reason:`,
      ]);
      for (let i = 0; i < REJECT_REASONS.length; i++) {
        expect(footerLines[5]).toContain(`${i + 1}`);
        expect(footerLines[5]).toContain(REJECT_REASONS[i]!.label);
      }
      // Every footer line, copied back whole, is the command it describes.
      expect(parseCommand(footerLines[1]!)).toEqual({ action: 'publish', code });
      expect(parseCommand(footerLines[2]!)).toEqual({ action: 'rewrite', code });
      expect(parseCommand(footerLines[3]!)).toEqual({ action: 'newVisual', code });

      for (const c of fake.calls) {
        expect(c.text.length).toBeLessThanOrEqual(1900);
      }
      expect(published).not.toHaveBeenCalled();
    });

    it('sends header + (no image) as text when photoUrl is null and splits long body into chunks', async () => {
      const id = insertDraft();
      const code = draftCode(id);
      const longSummary = 'S'.repeat(2200);
      const chunk1 = 'Paragraph A. '.repeat(100).trim();
      const chunk2 = 'Paragraph B. '.repeat(100).trim();

      await sendForApproval(
        deps,
        makeCard({
          draftId: id,
          photoUrl: null,
          perspective: { kind: 'tension', summary: longSummary },
          anchor: { tier: null, ref: null },
          body: `${chunk1}\n\n${chunk2}`,
        }),
      );

      expect(fake.api.sendPhoto).not.toHaveBeenCalled();
      expect(fake.calls.map((c) => c.type)).toEqual(['message', 'message', 'message', 'message']);
      expect(fake.calls[0]!.text).toContain(`[${code}] #Test`);
      expect(fake.calls[0]!.text).toContain('…');
      expect(fake.calls[0]!.text).toContain('anchor: none');
      expect(fake.calls[0]!.text.endsWith('\n(no image)')).toBe(true);
      expect(fake.calls[1]!.text).toBe(chunk1);
      expect(fake.calls[2]!.text).toBe(chunk2);
      expect(fake.calls[3]!.text).toContain(`[${code}] Reply with one of:\nd ${code} · publish`);

      for (const c of fake.calls) {
        expect(c.text.length).toBeLessThanOrEqual(1900);
      }
    });

    it('refuses a draft that is not pending', async () => {
      const id = insertDraft(hoursAgo(1), 'approved');
      await expect(sendForApproval(deps, makeCard({ draftId: id }))).rejects.toThrow(/pending/);
      expect(fake.api.sendPhoto).not.toHaveBeenCalled();
      expect(fake.api.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('handleUpdate security and deduplication', () => {
    it('ignores foreign chats, bot messages, and non-text events with no reply and no state change', async () => {
      const id = insertDraft();
      const code = draftCode(id);

      await handleUpdate(deps, textUpdate(`d ${code}`, { chatId: 'foreign-chat' }));
      await handleUpdate(deps, textUpdate(`d ${code}`, { isBot: true }));
      await handleUpdate(
        deps,
        textUpdate(`d ${code}`, { eventName: 'message.image.received' }),
      );
      await handleUpdate(
        deps,
        textUpdate(`d ${code}`, { eventName: 'message.sticker.received' }),
      );
      await handleUpdate(
        deps,
        textUpdate(`d ${code}`, { eventName: 'message.voice.received' }),
      );
      await handleUpdate(
        deps,
        textUpdate(`d ${code}`, { eventName: 'message.unsupported.received' }),
      );

      expect(published).not.toHaveBeenCalled();
      expect(fake.api.sendMessage).not.toHaveBeenCalled();
      expect(row(id).status).toBe('pending');
    });

    it('acts on a command from the configured chat when the sender has no is_bot field', async () => {
      const id = insertDraft();
      const upd = textUpdate(`a ${draftCode(id)}`);
      delete (upd.message!.from as { is_bot?: boolean }).is_bot;

      await handleUpdate(deps, upd);

      expect(newVisual).toHaveBeenCalledTimes(1);
    });

    it('deduplicates message_id in deps.seen and caps seen at 1000 entries by evicting oldest', async () => {
      for (let i = 1; i <= 1000; i++) {
        deps.seen.add(`old-${i}`);
      }
      const id = insertDraft();
      const code = draftCode(id);
      const upd = textUpdate(`a ${code}`, { messageId: 'dup-msg-1' });

      await handleUpdate(deps, upd);
      await handleUpdate(deps, upd);

      expect(newVisual).toHaveBeenCalledTimes(1);
      expect(fake.api.sendMessage).toHaveBeenCalledTimes(1);
      expect(deps.seen.size).toBe(1000);
      expect(deps.seen.has('old-1')).toBe(false);
      expect(deps.seen.has('old-2')).toBe(true);
      expect(deps.seen.has('dup-msg-1')).toBe(true);
    });
  });

  describe('handleUpdate commands and state transitions', () => {
    it('replies to unknown commands and help commands without touching drafts', async () => {
      const id = insertDraft();

      await handleUpdate(deps, textUpdate('hello there'));
      expect(fake.calls.at(-1)?.text).toMatch(/^Unknown command\.\nCommands \(CODE is the draft code/);
      expect(fake.calls.at(-1)?.text).toContain('a CODE · new visual');

      await handleUpdate(deps, textUpdate('?'));
      const helpReply = fake.calls.at(-1)!.text;
      expect(helpReply).toContain('publish');
      expect(helpReply).toContain('rewrite');
      expect(helpReply).toContain('Off voice');
      expect(row(id).status).toBe('pending');
      expect(published).not.toHaveBeenCalled();
    });

    it('handles missing code with 0, 1, or 2+ pending drafts, and unknown explicit code', async () => {
      // 0 pending drafts
      await handleUpdate(deps, textUpdate('d'));
      expect(fake.calls.at(-1)?.text).toBe('No draft is pending');

      // Unknown explicit code
      await handleUpdate(deps, textUpdate('d K7'));
      expect(fake.calls.at(-1)?.text).toBe('No draft K7');

      // 1 pending draft -> targets that draft
      const id1 = insertDraft();
      const code1 = draftCode(id1);
      await handleUpdate(deps, textUpdate('a'));
      expect(newVisual).toHaveBeenCalledWith(id1);
      expect(fake.calls.at(-1)?.text).toBe(`New visual requested for ${code1}`);

      // 2 pending drafts -> prompts for code with a real pending code
      const id2 = insertDraft();
      const code2 = draftCode(id2);
      await handleUpdate(deps, textUpdate('d'));
      const multiReply = fake.calls.at(-1)!.text;
      expect(multiReply).toMatch(/^2 drafts are pending, add the code, for example: d /);
      expect(multiReply.endsWith(code1) || multiReply.endsWith(code2)).toBe(true);
      expect(published).not.toHaveBeenCalled();
    });

    it('expires stale drafts first and replies "CODE is expired"', async () => {
      const id = insertDraft(hoursAgo(7));
      const code = draftCode(id);

      await handleUpdate(deps, textUpdate(`d ${code}`));

      expect(published).not.toHaveBeenCalled();
      expect(row(id).status).toBe('expired');
      expect(fake.calls.at(-1)?.text).toBe(`${code} is expired`);
    });

    it('refuses a code-less shortcut when a draft expires during the call', async () => {
      const id1 = insertDraft(hoursAgo(6 + 1 / 60));
      const id2 = insertDraft(NOW.toISOString());
      const code2 = draftCode(id2);

      await handleUpdate(deps, textUpdate('d'));

      expect(published).not.toHaveBeenCalled();
      expect(row(id1).status).toBe('expired');
      expect(row(id2).status).toBe('pending');
      expect(fake.calls.at(-1)?.text).toBe(
        `Some drafts just expired. Send the command with a code, for example: d ${code2}`,
      );
    });

    it('publishes once, sends "Publishing CODE…" before onPublish, and answers "CODE is approved" on a second publish', async () => {
      const id = insertDraft();
      const code = draftCode(id);
      const order: string[] = [];

      fake.api.sendMessage.mockImplementation(async (_chatId: string, text: string) => {
        order.push(`reply:${text}`);
        return { message_id: 'm' };
      });
      published.mockImplementation(async (draftId: number) => {
        order.push(`onPublish:${draftId}`);
      });

      await handleUpdate(deps, textUpdate(`d ${code}`));
      expect(order).toEqual([
        `reply:Publishing ${code}…`,
        `onPublish:${id}`,
        `reply:Published ${code}`,
      ]);
      expect(row(id).status).toBe('approved');
      expect(row(id).resolved_at).toBe(NOW.toISOString());

      await handleUpdate(deps, textUpdate(`d ${code}`));
      expect(published).toHaveBeenCalledTimes(1);
      expect(order.at(-1)).toBe(`reply:${code} is approved`);
    });

    it('reverts to pending and reports failure when onPublish throws', async () => {
      const id = insertDraft();
      const code = draftCode(id);
      published.mockRejectedValueOnce(new Error('square is down'));

      await handleUpdate(deps, textUpdate(`d ${code}`));

      expect(row(id)).toEqual({ status: 'pending', reject_reason: null, resolved_at: null });
      expect(fake.calls.map((c) => c.text)).toEqual([
        `Publishing ${code}…`,
        `Publish failed for ${code}: square is down`,
      ]);
    });

    it('answers in one line, without touching the draft, while publishing is blocked', async () => {
      const id = insertDraft();
      const code = draftCode(id);
      deps.publishBlocked = () => 'publishing is off for this run';

      await handleUpdate(deps, textUpdate(`d ${code}`));

      expect(published).not.toHaveBeenCalled();
      expect(row(id)).toEqual({ status: 'pending', reject_reason: null, resolved_at: null });
      expect(fake.calls.map((c) => c.text)).toEqual([`${code}: publishing is off for this run`]);
    });

    describe('scoped to the drafts a session offered', () => {
      it('refuses a code from outside the scope, even when that draft is pending', async () => {
        const mine = insertDraft();
        const other = insertDraft();
        deps.scope = () => new Set([mine]);

        await handleUpdate(deps, textUpdate(`d ${draftCode(other)}`));

        expect(published).not.toHaveBeenCalled();
        expect(row(other).status).toBe('pending');
        expect(fake.calls.at(-1)?.text).toBe(`${draftCode(other)} is not part of this run`);
      });

      it('lets a bare command reach the one offered draft, ignoring a stray pending one', async () => {
        const stray = insertDraft();
        const mine = insertDraft();
        deps.scope = () => new Set([mine]);

        await handleUpdate(deps, textUpdate('d'));

        expect(published).toHaveBeenCalledWith(mine);
        expect(row(stray).status).toBe('pending');
      });

      it('asks for a code once the run has offered more than one draft', async () => {
        const original = insertDraft(hoursAgo(1), 'rejected');
        const replacement = insertDraft();
        deps.scope = () => new Set([original, replacement]);

        await handleUpdate(deps, textUpdate('d'));

        expect(published).not.toHaveBeenCalled();
        expect(fake.calls.at(-1)?.text).toBe(
          `This run has offered more than one draft. Add the code, for example: d ${draftCode(replacement)}`,
        );
      });
    });

    it('appends the note onPublish returns, such as the post link', async () => {
      const id = insertDraft();
      const code = draftCode(id);
      published.mockResolvedValueOnce('https://square.example/p/991');

      await handleUpdate(deps, textUpdate(`d ${code}`));

      expect(fake.calls.at(-1)?.text).toBe(`Published ${code}: https://square.example/p/991`);
    });

    it('keeps the draft approved, never back on the queue, when the publish result is uncertain', async () => {
      const id = insertDraft();
      const code = draftCode(id);
      published.mockRejectedValueOnce(Object.assign(new Error('Square did not answer clearly'), { uncertain: true }));

      await handleUpdate(deps, textUpdate(`d ${code}`));
      expect(row(id).status).toBe('approved');
      expect(fake.calls.at(-1)?.text).toBe(
        `${code} may or may not be posted: Square did not answer clearly. It will not be offered again.`,
      );

      await handleUpdate(deps, textUpdate(`d ${code}`));
      expect(published).toHaveBeenCalledTimes(1);
    });

    it('continues to run onPublish and keeps draft approved even if the reply helper throws', async () => {
      const id = insertDraft();
      const code = draftCode(id);
      fake.api.sendMessage.mockRejectedValue(new Error('zalo network glitch'));

      await handleUpdate(deps, textUpdate(`d ${code}`));

      expect(published).toHaveBeenCalledTimes(1);
      expect(published).toHaveBeenCalledWith(id);
      expect(row(id).status).toBe('approved');
    });

    it('rewrite marks rejected with rewrite-requested, replies before onRewrite, and calls onRewrite', async () => {
      const id = insertDraft();
      const code = draftCode(id);
      const order: string[] = [];
      fake.api.sendMessage.mockImplementation(async (_c: string, text: string) => {
        order.push(`reply:${text}`);
        return {};
      });
      rewritten.mockImplementation(async () => {
        order.push('onRewrite');
      });

      await handleUpdate(deps, textUpdate(`viết lại ${code}`));

      expect(order).toEqual([`reply:Rewriting ${code}`, 'onRewrite']);
      expect(row(id)).toEqual({
        status: 'rejected',
        reject_reason: 'rewrite-requested',
        resolved_at: NOW.toISOString(),
      });
      expect(published).not.toHaveBeenCalled();
    });

    it('reverts draft to pending when onRewrite throws and allows a later publish', async () => {
      const id = insertDraft();
      const code = draftCode(id);
      rewritten.mockRejectedValueOnce(new Error('llm rate limit'));

      await handleUpdate(deps, textUpdate(`v ${code}`));

      expect(row(id)).toEqual({
        status: 'pending',
        reject_reason: null,
        resolved_at: null,
      });
      expect(fake.calls.map((c) => c.text)).toEqual([
        `Rewriting ${code}`,
        `Rewrite failed for ${code}: llm rate limit`,
      ]);

      await handleUpdate(deps, textUpdate(`d ${code}`));
      expect(published).toHaveBeenCalledTimes(1);
      expect(published).toHaveBeenCalledWith(id);
      expect(row(id).status).toBe('approved');
    });

    it('newVisual keeps draft pending, replies before onNewVisual, and calls onNewVisual', async () => {
      const id = insertDraft();
      const code = draftCode(id);
      const order: string[] = [];
      fake.api.sendMessage.mockImplementation(async (_c: string, text: string) => {
        order.push(`reply:${text}`);
        return {};
      });
      newVisual.mockImplementation(async () => {
        order.push('onNewVisual');
      });

      await handleUpdate(deps, textUpdate(`a ${code}`));

      expect(order).toEqual([`reply:New visual requested for ${code}`, 'onNewVisual']);
      expect(row(id).status).toBe('pending');
      expect(published).not.toHaveBeenCalled();
    });

    it('reject without reason lists reasons and keeps status pending; reject with reason rejects and calls onReject', async () => {
      const id = insertDraft();
      const code = draftCode(id);

      await handleUpdate(deps, textUpdate(`Bỏ ${code}`));
      expect(row(id).status).toBe('pending');
      expect(rejected).not.toHaveBeenCalled();
      const promptReply = fake.calls.at(-1)!.text;
      expect(promptReply).toContain(`Reply b ${code} <n>`);
      for (const r of REJECT_REASONS) {
        expect(promptReply).toContain(r.label);
      }

      await handleUpdate(deps, textUpdate(`b ${code} 3`));
      expect(row(id)).toEqual({
        status: 'rejected',
        reject_reason: 'facts',
        resolved_at: NOW.toISOString(),
      });
      expect(fake.calls.at(-1)?.text).toBe(`Rejected ${code} (Wrong or unsupported facts)`);
      expect(rejected).toHaveBeenCalledWith(id, 'facts');
      expect(published).not.toHaveBeenCalled();
    });

    it('replies "Error: <message>" and rethrows when a handler throws', async () => {
      const id = insertDraft();
      const code = draftCode(id);
      newVisual.mockRejectedValueOnce(new Error('satori boom'));

      await expect(handleUpdate(deps, textUpdate(`a ${code}`))).rejects.toThrow('satori boom');
      expect(fake.calls.map((c) => c.text)).toEqual([
        `New visual requested for ${code}`,
        'Error: satori boom',
      ]);
    });
  });

  describe('pollOnce and pollLoop', () => {
    it('pollOnce processes all updates and swallows per-update handler errors', async () => {
      const id1 = insertDraft();
      const id2 = insertDraft();
      newVisual.mockRejectedValueOnce(new Error('visual failed'));
      fake.api.getUpdates.mockResolvedValueOnce([
        textUpdate(`a ${draftCode(id1)}`),
        textUpdate(`v ${draftCode(id2)}`),
      ]);

      await pollOnce(deps, 25);

      expect(fake.api.getUpdates).toHaveBeenCalledWith(25);
      expect(rewritten).toHaveBeenCalledWith(id2);
      expect(published).not.toHaveBeenCalled();
    });

    it('pollLoop backs off 5s, 10s, then 15s at most on getUpdates failures and resets after success', async () => {
      const controller = new AbortController();
      const sleeps: number[] = [];
      let callCount = 0;

      fake.api.getUpdates.mockImplementation(async () => {
        callCount += 1;
        if (callCount <= 6) {
          throw new Error('network down');
        }
        if (callCount === 7) {
          return [];
        }
        if (callCount === 8) {
          throw new Error('network down again');
        }
        controller.abort();
        return [];
      });

      const sleep = vi.fn(async (ms: number) => {
        sleeps.push(ms);
        if (sleeps.length === 7) {
          controller.abort();
        }
      });

      await pollLoop(deps, { signal: controller.signal, sleep, timeoutSec: 20 });

      expect(sleeps).toEqual([5_000, 10_000, 15_000, 15_000, 15_000, 15_000, 5_000]);
    });

    it('pollLoop runs onCycle after each poll, behind that poll\'s commands, and stops when it returns true', async () => {
      const id = insertDraft();
      const code = draftCode(id);
      const controller = new AbortController();
      const events: string[] = [];
      published.mockImplementation(async () => {
        events.push('publish:start');
        await new Promise((r) => setTimeout(r, 5));
        events.push('publish:end');
      });
      let polls = 0;
      fake.api.getUpdates.mockImplementation(async () => {
        polls += 1;
        // Safety net so a broken stop cannot hang the suite.
        if (polls > 50) controller.abort();
        await new Promise((r) => setTimeout(r, 1));
        return polls === 1 ? [textUpdate(`d ${code}`)] : [];
      });
      let cycles = 0;
      const onCycle = vi.fn(async () => {
        cycles += 1;
        events.push(`cycle:${row(id).status}`);
        // Say "go on" once, so the test shows the loop keeps polling after a
        // false and stops only on true.
        return cycles >= 2;
      });

      await pollLoop(deps, { signal: controller.signal, timeoutSec: 20, onCycle });

      expect(controller.signal.aborted).toBe(false);
      expect(events.slice(0, 4)).toEqual(['publish:start', 'publish:end', 'cycle:approved', 'cycle:approved']);
      expect(onCycle).toHaveBeenCalledTimes(2);
    });

    it('pollLoop cancels the poll in flight when it stops, instead of waiting it out', async () => {
      const controller = new AbortController();
      const seenSignals: (AbortSignal | undefined)[] = [];
      fake.api.getUpdates.mockImplementation(async (_t: number, signal?: AbortSignal) => {
        seenSignals.push(signal);
        if (seenSignals.length === 1) return [];
        // A real long poll: only an abort ends it early.
        return await new Promise<ZaloUpdate[]>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      });

      const started = Date.now();
      await pollLoop(deps, { signal: controller.signal, timeoutSec: 30, onCycle: async () => true });

      expect(Date.now() - started).toBeLessThan(1000);
      expect(seenSignals).toHaveLength(2);
      expect(seenSignals[1]?.aborted).toBe(true);
    });

    it('pollLoop cancels the poll in flight when the caller aborts', async () => {
      const controller = new AbortController();
      fake.api.getUpdates.mockImplementation(
        async (_t: number, signal?: AbortSignal) =>
          await new Promise<ZaloUpdate[]>((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          }),
      );

      const loop = pollLoop(deps, { signal: controller.signal, timeoutSec: 30 });
      setTimeout(() => controller.abort(), 5);
      await loop;

      expect(fake.api.getUpdates).toHaveBeenCalledTimes(1);
    });

    describe('after a gap in polling', () => {
      const at = (sec: number) => new Date(NOW.getTime() + sec * 1000);

      async function gapsFor(times: (number | 'fail')[]) {
        const controller = new AbortController();
        let clock = NOW;
        let i = 0;
        fake.api.getUpdates.mockImplementation(async () => {
          const t = times[i++];
          if (t === undefined) {
            controller.abort();
            return [];
          }
          if (t === 'fail') throw new Error('network down');
          clock = at(t);
          return [];
        });
        const gaps: { from: Date; to: Date }[] = [];
        await pollLoop(
          { ...deps, now: () => clock },
          {
            signal: controller.signal,
            sleep: async () => {},
            onReconnect: async (gap) => {
              gaps.push(gap);
            },
          },
        );
        return gaps;
      }

      it('reports the gap once polling has held for a second poll', async () => {
        expect(await gapsFor([30, 60, 'fail', 'fail', 1800, 1830, 1860])).toEqual([{ from: at(60), to: at(1800) }]);
      });

      it('stays quiet through normal polls and short failures', async () => {
        expect(await gapsFor([30, 60, 'fail', 100, 130])).toEqual([]);
      });

      it('folds the short wake-ups of a closed laptop into one gap', async () => {
        expect(await gapsFor([30, 900, 1800, 2700, 2730, 2760])).toEqual([{ from: at(30), to: at(2700) }]);
      });
    });

    it('drops a poll left over from before the machine slept, without backing off', async () => {
      const controller = new AbortController();
      let clock = NOW;
      let polls = 0;
      fake.api.getUpdates.mockImplementation(async (_t: number, signal?: AbortSignal) => {
        polls += 1;
        if (polls > 1) {
          controller.abort();
          return [];
        }
        clock = new Date(NOW.getTime() + 3600_000);
        return await new Promise<ZaloUpdate[]>((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      });
      const sleep = vi.fn(async () => {});
      await pollLoop({ ...deps, now: () => clock }, { signal: controller.signal, sleep, wakeCheckMs: 5, wakeGraceMs: 5 });
      expect(polls).toBe(2);
      expect(sleep).not.toHaveBeenCalled();
    });

    it('keeps a command that was already on its way when the machine woke, and still reports the nap', async () => {
      const id = insertDraft();
      const controller = new AbortController();
      let clock = NOW;
      let polls = 0;
      fake.api.getUpdates.mockImplementation(async (_t: number, signal?: AbortSignal) => {
        polls += 1;
        if (polls === 1) {
          clock = new Date(NOW.getTime() + 40_000);
          return await new Promise<ZaloUpdate[]>((resolvePoll, reject) => {
            setTimeout(() => resolvePoll([textUpdate(`b ${draftCode(id)} 2`)]), 40);
            signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          });
        }
        await new Promise((r) => setTimeout(r, 1));
        if (polls > 4) controller.abort();
        return [];
      });
      const onReconnect = vi.fn(async () => {});
      await pollLoop(
        { ...deps, now: () => clock },
        { signal: controller.signal, wakeCheckMs: 5, wakeGraceMs: 500, onReconnect },
      );
      expect(row(id).status).toBe('rejected');
      expect(onReconnect).toHaveBeenCalledTimes(1);
    });

    it('leaves an ordinary long poll alone', async () => {
      const controller = new AbortController();
      let aborted = false;
      let polls = 0;
      fake.api.getUpdates.mockImplementation(async (_t: number, signal?: AbortSignal) => {
        polls += 1;
        await new Promise((r) => setTimeout(r, 60));
        aborted ||= signal?.aborted === true;
        controller.abort();
        return [];
      });
      await pollLoop({ ...deps, now: () => new Date() }, { signal: controller.signal, wakeCheckMs: 5, wakeGraceMs: 1 });
      expect(polls).toBe(1);
      expect(aborted).toBe(false);
    });

    it('ends the reported gap when the next poll opened, not when it returned', async () => {
      const controller = new AbortController();
      let clock = NOW;
      let polls = 0;
      fake.api.getUpdates.mockImplementation(async () => {
        polls += 1;
        if (polls === 1) throw new Error('network down');
        if (polls > 4) controller.abort();
        clock = new Date(clock.getTime() + 30_000);
        return [];
      });
      const gaps: unknown[] = [];
      await pollLoop(
        { ...deps, now: () => clock },
        {
          signal: controller.signal,
          sleep: async () => {
            clock = new Date(clock.getTime() + 600_000);
          },
          onReconnect: async (gap) => {
            gaps.push(gap);
          },
        },
      );
      expect(gaps).toEqual([{ from: NOW, to: new Date(NOW.getTime() + 600_000) }]);
    });

    describe('publishing around a lost network', () => {
      it('does not post a draft that expired while the network was down', async () => {
        const id = insertDraft();
        let clock = NOW;
        await handleUpdate(
          {
            ...deps,
            now: () => clock,
            waitOnline: async () => {
              clock = new Date(NOW.getTime() + 13 * 3600_000);
              return true;
            },
          },
          textUpdate(`d ${draftCode(id)}`),
        );
        expect(published).not.toHaveBeenCalled();
        expect(row(id).status).toBe('expired');
      });

      it('does not post after the session was stopped', async () => {
        const id = insertDraft();
        let stopped = false;
        await handleUpdate(
          {
            ...deps,
            stopped: () => stopped,
            waitOnline: async () => {
              stopped = true;
              return true;
            },
          },
          textUpdate(`d ${draftCode(id)}`),
        );
        expect(published).not.toHaveBeenCalled();
        expect(row(id).status).toBe('pending');
      });

      it('checks again after the wait whether publishing is blocked', async () => {
        const id = insertDraft();
        let blocked: string | null = null;
        await handleUpdate(
          {
            ...deps,
            publishBlocked: () => blocked,
            waitOnline: async () => {
              blocked = 'blocked';
              return true;
            },
          },
          textUpdate(`d ${draftCode(id)}`),
        );
        expect(published).not.toHaveBeenCalled();
        expect(row(id).status).toBe('pending');
      });

      it('keeps the draft pending when the network does not return', async () => {
        const id = insertDraft();
        await handleUpdate({ ...deps, waitOnline: async () => false }, textUpdate(`d ${draftCode(id)}`));
        expect(published).not.toHaveBeenCalled();
        expect(row(id).status).toBe('pending');
      });

      it('approves only after the progress note, so a slow note cannot hold an approved draft', async () => {
        const id = insertDraft();
        const statuses: string[] = [];
        const sendOnce = vi.fn(async () => {
          statuses.push(row(id).status);
          return {};
        });
        await handleUpdate(
          { ...deps, api: { ...fake.api, sendOnce } as unknown as ApproverDeps['api'] },
          textUpdate(`d ${draftCode(id)}`),
        );
        expect(statuses).toEqual(['pending']);
        expect(published).toHaveBeenCalledWith(id);
      });
    });

    it('pollLoop still runs onCycle while getUpdates keeps failing', async () => {
      const controller = new AbortController();
      fake.api.getUpdates.mockRejectedValue(new Error('network down'));
      let cycles = 0;
      const onCycle = vi.fn(async () => {
        cycles += 1;
        return cycles === 3;
      });

      await pollLoop(deps, { signal: controller.signal, sleep: async () => {}, timeoutSec: 20, onCycle });

      expect(onCycle).toHaveBeenCalledTimes(3);
    });

    it('pollLoop starts the next getUpdates while a handler is running and runs queued commands serially in order', async () => {
      const id1 = insertDraft();
      const id2 = insertDraft();
      const code1 = draftCode(id1);
      const code2 = draftCode(id2);
      const controller = new AbortController();
      const events: string[] = [];

      let notifyPublishStarted!: () => void;
      const publishStarted = new Promise<void>((r) => {
        notifyPublishStarted = r;
      });
      let resolvePublish!: () => void;
      const publishGate = new Promise<void>((r) => {
        resolvePublish = r;
      });

      published.mockImplementation(async (draftId: number) => {
        events.push(`publish:start:${draftId}`);
        notifyPublishStarted();
        await publishGate;
        events.push(`publish:end:${draftId}`);
      });

      newVisual.mockImplementation(async (draftId: number) => {
        events.push(`newVisual:${draftId}`);
      });

      let pollCalls = 0;
      fake.api.getUpdates.mockImplementation(async () => {
        pollCalls += 1;
        if (pollCalls === 1) {
          return [textUpdate(`d ${code1}`)];
        }
        if (pollCalls === 2) {
          controller.abort();
          return [textUpdate(`a ${code2}`)];
        }
        return [];
      });

      const loopPromise = pollLoop(deps, { signal: controller.signal, timeoutSec: 20 });
      try {
        await publishStarted;
        expect(fake.api.getUpdates).toHaveBeenCalledTimes(2);
        expect(newVisual).not.toHaveBeenCalled();

        resolvePublish();
        await loopPromise;

        expect(published).toHaveBeenCalledTimes(1);
        expect(events).toEqual([
          `publish:start:${id1}`,
          `publish:end:${id1}`,
          `newVisual:${id2}`,
        ]);
      } finally {
        resolvePublish();
        controller.abort();
        await loopPromise.catch(() => {});
      }
    });
  });
});
