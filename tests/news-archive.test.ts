import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { createNewsArchive } from '../src/collect/news-archive.js';

const NOW = new Date('2026-12-31T12:00:00Z');

function report(over: Record<string, unknown> = {}) {
  const url = `https://a.example/${Math.random()}`;
  return {
    date: '2026-12-31T11:30:00.000Z',
    url,
    domain: 'a.example',
    outletName: 'Alpha Wire',
    title: 'Fed holds interest rates steady in December',
    desc: 'The central bank left its target unchanged.',
    lang: 'en',
    ...over,
  };
}

function gz(items: object[]): Response {
  return new Response(gzipSync(items.map((i) => JSON.stringify(i)).join('\n') + '\nnot json\n'));
}

function archiveWith(items: object[]) {
  let served = false;
  const fetchImpl = vi.fn(async (_url: string | URL | Request) => {
    if (served) return new Response('', { status: 404 });
    served = true;
    return gz(items);
  });
  return { archive: createNewsArchive({ now: () => NOW, fetchImpl, hours: 1 }), fetchImpl };
}

describe('news archive', () => {
  it('asks only for minutes ending a quarter hour plus one or two', async () => {
    const { archive, fetchImpl } = archiveWith([report()]);
    await archive.search(['fed']);
    const urls = fetchImpl.mock.calls.map((c) => String(c[0]));
    expect(urls).toHaveLength(8);
    expect(urls[0]).toBe('https://data.gdeltproject.org/gdeltv3/gal/20261231114700.gal.json.gz');
    expect(urls.every((u) => /(01|02|16|17|31|32|46|47)00\.gal\.json\.gz$/.test(u))).toBe(true);
  });

  it('skips missing and broken files and uses the rest', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls++;
      if (calls === 1) return new Response('', { status: 404 });
      if (calls === 2) return new Response('not gzip');
      if (calls === 3) throw new Error('reset');
      return gz([report({ url: 'https://a.example/1' })]);
    });
    const archive = createNewsArchive({ now: () => NOW, fetchImpl, hours: 1 });
    expect(await archive.search(['fed'])).toHaveLength(1);
  });

  it('fails when no file can be read', async () => {
    const fetchImpl = vi.fn(async () => new Response('', { status: 404 }));
    const archive = createNewsArchive({ now: () => NOW, fetchImpl, hours: 1 });
    await expect(archive.search(['fed'])).rejects.toThrow(/no news file/);
  });

  it('loads once for any number of searches', async () => {
    const { archive, fetchImpl } = archiveWith([report()]);
    await Promise.all([archive.search(['fed']), archive.search(['rates'])]);
    await archive.search(['bank']);
    expect(fetchImpl).toHaveBeenCalledTimes(8);
  });

  it('keeps English reports inside the window from domains that allow it', async () => {
    const { archive } = archiveWith([
      report({ url: 'https://ok.example/1', domain: 'ok.example', title: 'Fed keeps it' }),
      report({ url: 'https://b.example/1', domain: 'b.example', lang: 'fr', title: 'Fed en francais' }),
      report({ url: 'https://c.example/1', domain: 'c.example', date: '2026-12-31T10:59:00.000Z', title: 'Fed old' }),
      report({ url: 'https://d.example/1', domain: 'd.example', date: '2026-12-31T14:00:00.000Z', title: 'Fed ahead' }),
      report({ url: 'https://cointelegraph.com/1', domain: 'cointelegraph.com', title: 'Fed blocked' }),
      report({ url: 'https://x.theblock.co/1', domain: 'x.theblock.co', title: 'Fed blocked too' }),
    ]);
    const found = await archive.search(['fed']);
    expect(found.map((a) => a.title)).toEqual(['Fed keeps it']);
  });

  it('matches every query word as the start of a word', async () => {
    const { archive } = archiveWith([
      report({ url: 'https://a.example/1', title: 'Bitcoin ETFs (US) see outflows', desc: '' }),
      report({ url: 'https://b.example/1', domain: 'b.example', title: 'Unfederated networks grow', desc: '' }),
    ]);
    expect(await archive.search(['etf outflow'])).toHaveLength(1);
    expect(await archive.search(['(us)'])).toHaveLength(1);
    expect(await archive.search(['fed'])).toHaveLength(0);
    expect(await archive.search(['bitcoin solana'])).toHaveLength(0);
    expect(await archive.search(['  '])).toHaveLength(0);
  });

  it('orders by query, then title words, then newest, and cleans the text', async () => {
    const { archive } = archiveWith([
      report({ url: 'https://a.example/1', domain: 'a.example', title: 'Old summary match', desc: 'fed', date: '2026-12-31T11:30:00.000Z' }),
      report({ url: 'https://b.example/1', domain: 'b.example', title: 'Fed older', date: '2026-12-31T11:10:00.000Z' }),
      report({ url: 'https://c.example/1', domain: 'c.example', title: 'Fed  newer &amp; louder | Alpha Wire', date: '2026-12-31T11:20:00.000Z' }),
      report({ url: 'https://d.example/1', domain: 'd.example', title: 'Gold climbs - a long view', desc: '' }),
    ]);
    const found = await archive.search(['fed', 'gold']);
    expect(found.map((a) => a.title)).toEqual([
      'Fed newer & louder',
      'Fed older',
      'Old summary match',
      'Gold climbs - a long view',
    ]);
  });

  it('drops repeated headlines and URLs and caps each domain', async () => {
    const title = 'Fed holds interest rates steady in December';
    const { archive } = archiveWith([
      report({ url: 'https://a.example/1', title: `${title} - A Site` }),
      report({ url: 'https://a.example/1', title: 'Fed duplicate url' }),
      report({ url: 'https://b.example/1', domain: 'b.example', title: `${title} | B Site` }),
      ...[1, 2, 3, 4].map((n) => report({ url: `https://c.example/${n}`, domain: 'c.example', title: `Fed story ${n}` })),
    ]);
    const found = await archive.search(['fed']);
    expect(found.filter((a) => a.title.includes('holds interest'))).toHaveLength(1);
    expect(found.filter((a) => a.domain === 'c.example')).toHaveLength(3);
    expect(found.map((a) => a.title)).not.toContain('Fed duplicate url');
  });

  it('folds apostrophes, possessives and dotted initials, and keeps the text shown', async () => {
    const title = 'The U.S. S.E.C.\u2019s case against Tether\u2019s user';
    const { archive } = archiveWith([report({ title, desc: 'Filed in the U.K. today.' })]);
    for (const query of ['us sec', 'U.S.', "tether's case", 'tether\u2019s', 'uk', 'sec\u2019s']) {
      expect((await archive.search([query])).map((a) => a.title)).toEqual([title]);
    }
  });

  it('matches short words whole', async () => {
    const { archive } = archiveWith([report({ title: 'A user sued an airline', desc: '' })]);
    expect(await archive.search(['us'])).toHaveLength(0);
    expect(await archive.search(['ai'])).toHaveLength(0);
    expect(await archive.search(['air'])).toHaveLength(1);
  });

  it('drops pages whose address is dated before the window', async () => {
    const paths = {
      'old day': '/2024/03/05/story',
      'old month': '/2026/11/story',
      'old dashed': '/news/story-2026-12-01',
      'old compact': '/20251231-story',
      'recent day': '/2026/12/29/story',
      'this month': '/2026/12/story',
      'article id': '/story/20269999',
      'future year': '/2090/01/01/story',
      'long id': '/a/123456789012',
    };
    const { archive } = archiveWith(
      Object.entries(paths).map(([name, path], i) =>
        report({ url: `https://s${i}.example${path}`, domain: `s${i}.example`, title: `Fed ${name}` }),
      ),
    );
    expect((await archive.search(['fed'])).map((a) => a.title).sort()).toEqual([
      'Fed article id',
      'Fed future year',
      'Fed long id',
      'Fed recent day',
      'Fed this month',
    ]);
  });

  it('accepts only web addresses', async () => {
    const { archive } = archiveWith(
      ['javascript:alert(1)', 'ftp://a.example/x', 'not a url', 'http://b.example/x'].map((url, i) =>
        report({ url, domain: `s${i}.example`, title: `Fed ${i}` }),
      ),
    );
    expect((await archive.search(['fed'])).map((a) => a.url)).toEqual(['http://b.example/x']);
  });
});
