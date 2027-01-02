import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipelineFactsFor } from '../src/compose/anchor.js';
import { buildPrompt, type DraftRequest } from '../src/compose/drafter.js';
import { factSourcesFrom, runFactGate } from '../src/compose/fact-gate.js';
import { MODE_SPECS } from '../src/compose/modes.js';
import type { Trend } from '../src/collect/parse-trends.js';
import { loadDraftCard } from '../src/deliver/draft-card.js';
import { explainStop } from '../src/deliver/run-report.js';
import { writeUnpublishedDraft, writePublishedPost } from '../src/deliver/vault-writer.js';
import { sendForApproval, type ApproverDeps, type DraftCard } from '../src/deliver/zalo-approver.js';
import type { LlmClient } from '../src/llm/client.js';
import type { Angle } from '../src/perspective/angle-store.js';
import type { Lens } from '../src/perspective/lens-store.js';
import type { NewsPerspective } from '../src/perspective/news-finder.js';
import { recentNewsStories, recordSelection, selectPerspective } from '../src/perspective/selector.js';
import type { Perspective } from '../src/perspective/types.js';
import { chooseCandidate, cardSource, type Candidate } from '../src/pipeline.js';
import { memoryDb, seedDraft, seedVisual } from './helpers/approval-db.js';

const NOW = new Date('2027-01-01T00:00:00Z');
const trend: Trend = {
  hashtag: '#FedHoldsRates',
  hashtagId: 1,
  rank: 1,
  viewCount: 137_290,
  contentCount: 1856,
  tradingPairs: [],
};
const sources = [
  { outlet: 'Alpha', title: 'Fed holds', url: 'https://a.example/x', date: '2026-12-31T09:00:00.000Z' },
  { outlet: 'Beta', title: 'Rates unchanged', url: 'https://b.example/y', date: '2026-12-31T10:00:00.000Z' },
];
const news: NewsPerspective = {
  take: 'Holding still is itself the signal that the bank wants more patience from markets.',
  evidence: ['Alpha reported on Dec 31: "Fed holds."', 'Beta reported on Dec 31: "Rates unchanged."'],
  sources,
};
const angle: Angle = {
  path: '/vault/angles/a.md',
  articleId: 'a',
  title: 'Fed holds and the rates calendar',
  date: new Date('2026-12-30T00:00:00Z'),
  score: 8,
  status: 'unused',
  tags: ['holds', 'rates'],
  guardrails: [],
  body: '',
};
const lens: Lens = {
  id: 'desk',
  path: '/vault/lenses/desk.md',
  name: 'Desk',
  appliesWhen: ['macro'],
  evidenceRequired: 'one detail',
  evidenceSource: 'author',
  cooldownDays: 4,
  lastUsed: null,
  useCount: 0,
  questions: [],
};

const base = { trend, allTrends: [trend], angles: [], lenses: [lens], now: NOW };

describe('selector news rung', () => {
  it('comes after an angle and before a lens', () => {
    const lensEvidence = { desk: ['Order state moves to settled only after the depository confirms, T+2.'] };
    expect(selectPerspective({ ...base, angles: [angle], lensEvidence, news }).outcome).toBe('angle');
    const result = selectPerspective({ ...base, lensEvidence, news });
    expect(result.outcome === 'stop' ? null : result.perspective).toEqual({
      kind: 'tension',
      ref: 'news',
      summary: news.take,
      evidence: news.evidence,
      guardrails: [],
      sources,
    });
  });

  it('records why there was no news and says so in the report', () => {
    const result = selectPerspective({
      ...base,
      trend: { ...trend, viewCount: 5000, contentCount: 100 },
      newsReason: 'not a news event',
    });
    expect(result.rejected).toContainEqual({ rung: 'tension', candidate: 'news', reason: 'not a news event' });
    expect(explainStop(result.rejected)).toContain('no matching news');
    expect(explainStop(result.rejected)).not.toContain('no tension about it');
  });
});

describe('news selections in the database', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = memoryDb();
  });
  afterEach(() => db.close());

  const newsDraft = (status: 'pending' | 'approved' = 'pending') => {
    const id = seedDraft(db, { outcome: 'tension', sourceRef: 'news', summary: news.take, status });
    db.prepare('UPDATE selections SET news_sources = ?, created_at = ?').run(JSON.stringify(sources), '2026-12-31T00:00:00.000Z');
    return id;
  };

  it('stores the sources with the selection', () => {
    db.prepare(
      `INSERT INTO trends (hashtag, rank, view_count, content_count, collected_at) VALUES ('#X', 1, 1, 1, 'x')`,
    ).run();
    recordSelection(db, 1, selectPerspective({ ...base, news }), null);
    recordSelection(db, 1, selectPerspective({ ...base, lenses: [] }), null);
    const rows = db.prepare('SELECT news_sources FROM selections ORDER BY id').all() as { news_sources: string | null }[];
    expect(JSON.parse(rows[0]!.news_sources!)).toEqual(sources);
    expect(rows[1]!.news_sources).toBeNull();
  });

  it('lists a story only once it was offered and for seven days', () => {
    const id = newsDraft();
    expect(recentNewsStories(db, NOW)).toEqual([]);
    seedVisual(db, id);
    expect(recentNewsStories(db, NOW)).toEqual([news.take]);
    expect(recentNewsStories(db, new Date('2027-01-08T00:00:00Z'))).toEqual([]);
  });

  it('shows sources on the card and in vault notes', () => {
    const vaultDir = mkdtempSync(join(tmpdir(), 'sp-news-'));
    const id = newsDraft('approved');
    seedVisual(db, id);
    const modelFor = () => 'model-x';
    expect(loadDraftCard(db, id, { modelFor }).sources).toEqual(sources);

    const unpublished = readFileSync(writeUnpublishedDraft(db, id, { vaultDir, now: NOW, modelFor }), 'utf8');
    db.prepare(
      `INSERT INTO posts (draft_id, content_snapshot, hashtag, published_at) VALUES (?, 'body', '#X', ?)`,
    ).run(id, NOW.toISOString());
    const published = readFileSync(writePublishedPost(db, id, { vaultDir, modelFor }).mdPath, 'utf8');
    for (const md of [unpublished, published]) {
      expect(md).toContain('- Alpha: "Fed holds" https://a.example/x (2026-12-31)');
      expect(md).toContain('- Beta: "Rates unchanged" https://b.example/y');
      expect(md).toContain('via GDELT (https://www.gdeltproject.org/)');
    }
  });
});

describe('Zalo sources section', () => {
  async function send(over: Partial<DraftCard>) {
    const db = memoryDb();
    const draftId = seedDraft(db);
    const sent: string[] = [];
    const api = {
      sendMessage: async (_chat: string, text: string) => void sent.push(text),
      sendPhoto: async (_chat: string, _url: string, caption: string) => void sent.push(caption),
    };
    await sendForApproval({ api, db, chatId: 'c' } as unknown as ApproverDeps, {
      draftId,
      hashtag: '#X',
      body: 'Body text.',
      nfc: 10,
      nfd: 10,
      perspective: { kind: 'tension', summary: 'A take' },
      mode: 'observe',
      model: 'm',
      escalated: false,
      gates: {},
      anchor: { tier: null, ref: null },
      photoUrl: 'https://img.example/1.png',
      ...over,
    });
    db.close();
    return sent;
  }

  it('lists outlet and URL', async () => {
    const [header, body] = await send({ sources });
    expect(header).toContain('sources:\nAlpha: https://a.example/x\nBeta: https://b.example/y');
    expect(body).toBe('Body text.');
  });

  it('drops sources rather than growing past the limit', async () => {
    const long = [sources[0]!, { ...sources[1]!, url: `https://b.example/${'y'.repeat(1900)}` }];
    const [header, body] = await send({ sources: long });
    expect(header).toContain('Alpha: https://a.example/x');
    expect(header).not.toContain('Beta');
    expect(header!.length).toBeLessThanOrEqual(1900);
    expect(body).toBe('Body text.');
  });
});

describe('prompts', () => {
  const request = (perspective: Perspective): DraftRequest => ({
    trend,
    perspective,
    mode: MODE_SPECS.observation,
    topPosts: [],
    assets: { aboutMe: 'about', toneGuidelines: 'tone', antiAiRules: 'rules' },
    anchor: { tier: 'stance', ref: null, material: [], mayNameJob: false },
  });
  const newsPerspective: Perspective = {
    kind: 'tension',
    ref: 'news',
    summary: news.take,
    evidence: news.evidence,
    guardrails: [],
    sources,
  };
  const other: Perspective = { ...newsPerspective, ref: 'scale', sources: undefined };

  async function judged(perspective: Perspective) {
    let seen = { system: '', user: '' };
    const llm = {
      complete: async (args: { system: string; user: string }) => {
        seen = args;
        return { text: '{"pass":true,"violations":[]}' };
      },
    } as unknown as LlmClient;
    await runFactGate('Plain text.', factSourcesFrom(request(perspective)), { llm, currentYear: 2027 });
    return seen;
  }

  it('keeps popularity out of a news post', async () => {
    const prompt = buildPrompt(request(newsPerspective));
    expect(prompt).not.toContain('Attention:');
    expect(prompt).toContain('Name one outlet for the main fact.');
    expect(factSourcesFrom(request(newsPerspective)).trendLine).toBe('');
    const { user, system } = await judged(newsPerspective);
    expect(user).not.toContain('Attention:');
    expect(user).toContain('still needs an evidence line');
    expect(system).toContain('<outlet> reported on <date>');
    expect(system).toContain('alleged, accused, charged or suspected');
    expect(prompt).toContain('alleged, accused, charged or suspected');
    expect(prompt).toContain('figure or quote that only one outlet reports');
    expect(system).toContain('missing outlet name for any other claim');
  });

  it('allows the report date but not its number alone', async () => {
    const llm = { complete: async () => ({ text: '{"pass":true,"violations":[]}' }) } as unknown as LlmClient;
    const check = (text: string, perspective: Perspective) =>
      runFactGate(text, factSourcesFrom(request(perspective)), { llm, currentYear: 2027 });

    expect((await check('Some 31 exchanges were hit.', newsPerspective)).unsupportedFigures).toEqual(['31']);
    for (const date of ['Dec 31', 'December 31', '31 December', 'Dec. 31', '31 Dec']) {
      expect((await check(`Alpha reported on ${date} that the Fed held.`, newsPerspective)).ok).toBe(true);
    }
    const dated = { ...newsPerspective, summary: 'The Dec 31 hold matters.' };
    expect((await check('Some 31 exchanges were hit.', dated)).ok).toBe(false);
    expect((await check('Some 31 exchanges were hit.', other)).ok).toBe(true);
  });

  it('refuses times counted from the day of a report', async () => {
    const llm = { complete: async () => ({ text: '{"pass":true,"violations":[]}' }) } as unknown as LlmClient;
    const check = (text: string, perspective: Perspective) =>
      runFactGate(text, factSourcesFrom(request(perspective)), { llm, currentYear: 2027 });

    for (const time of ['earlier this month', 'over the past 24 hours', 'in the last few days', 'yesterday', 'last week']) {
      const verdict = await check(`Prices fell ${time}.`, newsPerspective);
      expect(verdict.ok).toBe(false);
      expect(verdict.corrections.join(' ')).toContain('not from today');
      expect((await check(`Prices fell ${time}.`.replace('24', 'few'), other)).ok).toBe(true);
    }
    for (const text of ['I read the reports on this today.', 'Prices fell in December.', 'It will not end overnight.', 'The last day of December.']) {
      expect((await check(text, newsPerspective)).ok).toBe(true);
    }
    expect(buildPrompt(request(newsPerspective))).toContain('not from today');
  });

  it('leaves other prompts as they were', async () => {
    const prompt = buildPrompt(request(other));
    expect(prompt).toContain('Attention: 137,290 views across 1,856 posts.\n\n### The point of view');
    expect(prompt).not.toContain('news event');
    const { user } = await judged(other);
    expect(user).toContain('Attention: 137,290 views');
    expect(user).toContain('Point of view (not a claim to check)');
  });

  it('states the reports as the derived anchor', () => {
    expect(pipelineFactsFor(trend, [], sources)).toEqual([
      'Read the headlines and summaries of 2 news reports on this story today.',
    ]);
  });
});

describe('cardSource', () => {
  const perspective: Perspective = { kind: 'tension', ref: 'news', summary: 's', evidence: ['e'], guardrails: [] };

  it('credits the news data on a news card only', () => {
    const now = new Date('2027-01-01T04:00:00Z');
    expect(cardSource(perspective, now)).toBe('DATA: news reports via GDELT · 2027-01-01');
    expect(cardSource({ ...perspective, ref: 'scale' }, now)).toBeNull();
  });
});

describe('chooseCandidate', () => {
  function candidate(ref: string, outcome: 'angle' | 'lens' | 'tension', ok = true, covered = false): Candidate {
    return {
      covered,
      selection: { outcome, perspective: { kind: outcome, ref }, rejected: [] },
      dataGate: { ok },
      mode: ok ? {} : null,
    } as unknown as Candidate;
  }

  it('prefers a draftable angle or news, else the first draftable', () => {
    const lensOne = candidate('desk', 'lens');
    const newsOne = candidate('news', 'tension');
    expect(chooseCandidate([lensOne, candidate('news', 'tension', false), newsOne])).toBe(newsOne);
    const angleOne = candidate('a.md', 'angle');
    expect(chooseCandidate([lensOne, angleOne, newsOne])).toBe(angleOne);
    expect(chooseCandidate([candidate('news', 'tension', false), lensOne])).toBe(lensOne);
    expect(chooseCandidate([])).toBeNull();
  });

  it('takes a covered story only when nothing else can be drafted', () => {
    const covered = candidate('scale', 'tension', true, true);
    const lensOne = candidate('desk', 'lens');
    const newsOne = candidate('news', 'tension');
    expect(chooseCandidate([covered, lensOne, newsOne])).toBe(newsOne);
    expect(chooseCandidate([covered, lensOne])).toBe(lensOne);
    expect(chooseCandidate([covered, candidate('desk', 'lens', false)])).toBe(covered);
  });
});
