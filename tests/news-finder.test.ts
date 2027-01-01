import { describe, expect, it, vi } from 'vitest';
import type { NewsArchive, NewsArticle } from '../src/collect/news-archive.js';
import type { Trend } from '../src/collect/parse-trends.js';
import { LlmError, type CompleteArgs, type LlmClient } from '../src/llm/client.js';
import { findNews } from '../src/perspective/news-finder.js';

const NOW = new Date('2027-01-01T02:00:00Z');
const trend: Trend = {
  hashtag: '#FedHoldsRates',
  hashtagId: 1,
  rank: 1,
  viewCount: 5000,
  contentCount: 50,
  tradingPairs: [],
};

function article(domain: string, outlet = domain, over: Partial<NewsArticle> = {}): NewsArticle {
  return {
    date: '2026-12-31T09:00:00.000Z',
    domain,
    outlet,
    title: 'Fed holds rates.',
    summary: 'The target stays at 4.5%.',
    url: `https://${domain}/x`,
    ...over,
  };
}

const ARTICLES = [article('a.example', 'Alpha'), article('b.example', ''), article('a.example', 'Alpha')];
const QUERIES = '{"queries":["fed rates","fed"]}';
const TAKE = 'The hold at 4.5% says patience matters more to the bank than market timing.';
const pick = (ids: number[], take = TAKE) => JSON.stringify({ ids, take });

function run(replies: (string | Error)[], options: { covered?: string[]; articles?: NewsArticle[]; archive?: NewsArchive } = {}) {
  let i = 0;
  const complete = vi.fn(async (_args: CompleteArgs) => {
    const reply = replies[i++]!;
    if (reply instanceof Error) throw reply;
    return { text: reply };
  });
  const search = vi.fn(async () => options.articles ?? ARTICLES);
  const result = findNews({
    llm: { complete } as unknown as LlmClient,
    archive: options.archive ?? { search },
    trend,
    topPosts: [],
    covered: options.covered ?? [],
    now: NOW,
  });
  return { result, complete, search };
}

describe('findNews', () => {
  it('returns a take with evidence and sources', async () => {
    const { result, complete, search } = run([`Sure: ${QUERIES}`, pick([1, 2])]);
    const out = await result;
    expect(search).toHaveBeenCalledWith(['fed rates', 'fed']);
    expect(out).toEqual({
      ok: true,
      news: {
        take: TAKE,
        evidence: [
          'Alpha reported on Dec 31: "Fed holds rates. The target stays at 4.5%."',
          'b.example reported on Dec 31: "Fed holds rates. The target stays at 4.5%."',
        ],
        sources: [
          { outlet: 'Alpha', title: 'Fed holds rates.', url: 'https://a.example/x', date: '2026-12-31T09:00:00.000Z' },
          { outlet: 'b.example', title: 'Fed holds rates.', url: 'https://b.example/x', date: '2026-12-31T09:00:00.000Z' },
        ],
      },
    });
    expect(complete.mock.calls[0]![0]).toMatchObject({ purpose: 'news-query', tier: 'free', temperature: 0 });
    expect(complete.mock.calls[1]![0]).toMatchObject({ purpose: 'news-pick', tier: 'free', temperature: 0.2 });
    expect(complete.mock.calls[1]![0].user).toContain('Already covered stories:\nnone');
    expect(complete.mock.calls[1]![0].user).toContain('1. [Alpha, Dec 31] Fed holds rates.');
  });

  it('uses the domain when an outlet name holds a long number', async () => {
    const articles = [article('radio.example', '1330 & 101.5 WHBL'), article('b.example', 'Beta')];
    const out = await run([QUERIES, pick([1, 2])], { articles }).result;
    expect(out.ok && out.news.sources.map((s) => s.outlet)).toEqual(['radio.example', 'Beta']);
  });

  it('puts covered stories in the pick prompt', async () => {
    const { result, complete } = run([QUERIES, pick([])], { covered: ['The bank stood still.'] });
    expect(await result).toEqual({ ok: false, reason: 'no report matches the hashtag' });
    expect(complete.mock.calls[1]![0].user).toContain('- The bank stood still.');
  });

  it('refuses ids out of range or one outlet twice', async () => {
    expect(await run([QUERIES, pick([1, 9])]).result).toEqual({ ok: false, reason: 'picked ids are invalid' });
    expect(await run([QUERIES, pick([1, 3])]).result).toEqual({ ok: false, reason: 'picked the same outlet twice' });
  });

  it('retries once on an unsupported figure', async () => {
    const bad = pick([1, 2], 'A cut of 75 bps is what the market still refuses to give up on.');
    const { result, complete } = run([QUERIES, bad, pick([1, 2])]);
    expect((await result).ok).toBe(true);
    expect(complete.mock.calls[2]![0].user).toContain('figures the reports do not');
  });

  it('retries once on a relative time', async () => {
    const bad = pick([1, 2], 'The bank moved earlier this month and the market still refuses to believe it.');
    const { result, complete } = run([QUERIES, bad, pick([1, 2])]);
    expect((await result).ok).toBe(true);
    expect(complete.mock.calls[2]![0].user).toContain('the take says this month');
  });

  it('gives up after a second bad take', async () => {
    const { result, complete } = run([QUERIES, pick([1, 2], 'Too short.'), pick([1, 2], 'Is the bank really waiting this time?')]);
    expect(await result).toEqual({ ok: false, reason: 'the take is a question' });
    expect(complete).toHaveBeenCalledTimes(3);
  });

  it('needs two outlets and a news event', async () => {
    const one = run([QUERIES], { articles: [article('a.example')] });
    expect(await one.result).toEqual({ ok: false, reason: 'fewer than 2 outlets report it' });
    const none = run(['{"queries":[]}']);
    expect(await none.result).toEqual({ ok: false, reason: 'not a news event' });
    expect(none.search).not.toHaveBeenCalled();
  });

  it('never throws on bad JSON, model errors or archive errors', async () => {
    expect(await run(['nope']).result).toEqual({ ok: false, reason: 'unreadable query reply' });
    expect(await run([QUERIES, '{broken']).result).toEqual({ ok: false, reason: 'unreadable pick reply' });
    expect(await run([new LlmError('down', true)]).result).toEqual({ ok: false, reason: 'model error: down' });
    const archive = { search: async () => Promise.reject(new Error('no news file could be read')) };
    expect(await run([QUERIES], { archive }).result).toEqual({
      ok: false,
      reason: 'search failed: no news file could be read',
    });
  });

  const longSummary = async (summary: string) => {
    const articles = [article('a.example', 'Alpha', { summary }), article('b.example', 'Beta')];
    const { result, complete } = run([QUERIES, pick([1, 2], 'The bank is asking markets to wait longer than they like.')], {
      articles,
    });
    const out = await result;
    if (!out.ok) throw new Error(out.reason);
    const line = out.news.evidence[0]!;
    const cut = line.slice(line.indexOf('Fed holds rates. ') + 'Fed holds rates. '.length, -1);
    expect(complete.mock.calls[1]![0].user).toContain(`Fed holds rates.. ${cut}\n`);
    return cut;
  };

  it('cuts a long summary at a full sentence', async () => {
    const sentence = 'The deal is worth $1.2 billion to the group.';
    expect(await longSummary(`${sentence} ${'word '.repeat(80)}`)).toBe(sentence);
  });

  it('never leaves a number without its unit', async () => {
    const lead = 'x'.repeat(288);
    expect(await longSummary(`${lead} $ 1.2 billion more`)).toBe(`${lead}\u2026`);
    expect(await longSummary(`${'x'.repeat(291)} $1.2 billion more`)).toBe(`${'x'.repeat(291)}\u2026`);
    expect(await longSummary('The firm raised $1.2...')).toBe('The firm raised\u2026');
    expect(await longSummary('The firm raised $1.2 billion\u2026')).toBe('The firm raised $1.2 billion\u2026');
  });

  it('does not let the report date support a figure', async () => {
    const bad = pick([1, 2], 'Some 31 exchanges were hit and that changes who carries the risk.');
    expect(await run([QUERIES, bad, bad]).result).toEqual({
      ok: false,
      reason: 'the take has figures the reports do not: 31',
    });
    const dated = pick([1, 2], 'The December 31 hold shows the bank will not be hurried by anyone.');
    expect((await run([QUERIES, dated]).result).ok).toBe(true);
  });

  it('says when the story is already covered', async () => {
    const reply = '{"ids":[],"take":"","covered":true}';
    const { result, complete } = run([QUERIES, reply], { covered: ['The bank stood still.'] });
    expect(await result).toEqual({ ok: false, reason: 'already covered', covered: true });
    const { system } = complete.mock.calls[1]![0];
    expect(system).toContain('"covered":true');
    expect(system).toContain('alleged, accused, charged or suspected');
    expect(system).toContain('older than the trend');
  });
});
