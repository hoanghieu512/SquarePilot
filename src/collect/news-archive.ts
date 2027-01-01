import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('news-archive');
const unzip = promisify(gunzip);

const BASE_URL = 'https://data.gdeltproject.org/gdeltv3/gal';
const BLOCKED_DOMAINS = ['cointelegraph.com', 'theblock.co'];
const FILE_TIMEOUT_MS = 30_000;
const MAX_RESULTS = 40;
const MAX_PER_DOMAIN = 3;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * HOUR_MS;
const URL_DATE_GRACE_MS = 2 * DAY_MS;
const EARLIEST_URL_YEAR = 1995;

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
};

export interface NewsArticle {
  date: string;
  domain: string;
  outlet: string;
  title: string;
  summary: string;
  url: string;
}

interface IndexedArticle {
  article: NewsArticle;
  title: string;
  text: string;
  time: number;
}

export interface NewsArchive {
  search(queries: string[]): Promise<NewsArticle[]>;
}

export interface NewsArchiveOptions {
  now?: () => Date;
  fetchImpl?: typeof fetch;
  hours?: number;
  concurrency?: number;
  deadlineMs?: number;
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole;
    const code = /^#x/i.test(name) ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

export function cleanText(text: string): string {
  return decodeEntities(text)
    .replace(/\u2014/g, ' - ')
    .replace(/\u2013/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalise(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

const SUFFIX_RE = /^(.*\S)\s+[|-]\s+([^|]+)$/;

function looksLikeDomain(suffix: string, domain: string): boolean {
  const labels = domain.split('.');
  return [domain, labels.slice(0, -1).join(''), labels.at(-2) ?? ''].some((name) => normalise(name) === suffix);
}

function cleanTitle(raw: string, outlet: string, domain: string): string {
  const title = cleanText(raw);
  const match = title.match(SUFFIX_RE);
  if (!match) return title;
  const suffix = normalise(match[2]!);
  if (!suffix) return title;
  return suffix === normalise(outlet) || looksLikeDomain(suffix, domain) ? match[1]! : title;
}

function titleKey(title: string): string {
  const match = title.match(SUFFIX_RE);
  const isOutletSuffix = match && match[1]!.length >= 25 && match[2]!.split(' ').length <= 5;
  return normalise(isOutletSuffix ? match[1]! : title);
}

function parseWebUrl(url: string): URL | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null;
  } catch {
    return null;
  }
}

const URL_DAY_PATTERNS = [
  /\/(\d{4})\/(\d{2})\/(\d{2})(?=\/|$)/g,
  /(?<!\d)(\d{4})-(\d{2})-(\d{2})(?!\d)/g,
  /\/(\d{4})(\d{2})(\d{2})(?!\d)/g,
];
const URL_MONTH_PATTERN = /\/(\d{4})\/(\d{2})(?=\/|$)/g;

function urlDateEnd(path: string, latestYear: number): number | null {
  const plausible = (year: number, month: number, day: number): boolean =>
    year >= EARLIEST_URL_YEAR && year <= latestYear && month >= 1 && month <= 12 && day >= 1 && day <= 31;

  const days = URL_DAY_PATTERNS.flatMap((pattern) => [...path.matchAll(pattern)])
    .map((m) => [Number(m[1]), Number(m[2]), Number(m[3])] as const)
    .filter(([year, month, day]) => plausible(year, month, day))
    .map(([year, month, day]) => Date.UTC(year, month - 1, day + 1));
  if (days.length > 0) return Math.max(...days);

  const months = [...path.matchAll(URL_MONTH_PATTERN)]
    .map((m) => [Number(m[1]), Number(m[2])] as const)
    .filter(([year, month]) => plausible(year, month, 1))
    .map(([year, month]) => Date.UTC(year, month, 1));
  return months.length > 0 ? Math.max(...months) : null;
}

function isBlocked(host: string): boolean {
  return BLOCKED_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
}

function toArticle(line: string, from: number, to: number): NewsArticle | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!raw || raw.lang !== 'en') return null;
  const { date, url, title } = raw;
  if (typeof date !== 'string' || typeof url !== 'string' || typeof title !== 'string') return null;
  const time = Date.parse(date);
  if (!(time >= from && time <= to)) return null;

  const parsed = parseWebUrl(url);
  if (!parsed) return null;
  const dated = urlDateEnd(parsed.pathname, new Date(to).getUTCFullYear());
  if (dated !== null && dated < from - URL_DATE_GRACE_MS) return null;

  const host = parsed.hostname.toLowerCase();
  const domain = (typeof raw.domain === 'string' && raw.domain ? raw.domain : host).toLowerCase().replace(/^www\./, '');
  if (isBlocked(domain) || isBlocked(host)) return null;

  const outlet = typeof raw.outletName === 'string' ? cleanText(raw.outletName) : '';
  const cleaned = cleanTitle(title, outlet, domain);
  if (!cleaned) return null;
  return {
    date,
    domain,
    outlet,
    title: cleaned,
    summary: typeof raw.desc === 'string' ? cleanText(raw.desc) : '',
    url,
  };
}

function fileUrls(now: Date, hours: number): string[] {
  const latest = Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS;
  const urls: string[] = [];
  for (let back = 0; back < hours * 60; back++) {
    const at = new Date(latest - back * MINUTE_MS);
    const slot = at.getUTCMinutes() % 15;
    if (slot !== 1 && slot !== 2) continue;
    const stamp = at.toISOString().replace(/[-:T]/g, '').slice(0, 12);
    urls.push(`${BASE_URL}/${stamp}00.gal.json.gz`);
  }
  return urls;
}

function foldForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc\u2032]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/'s(?![\p{L}\p{N}])/gu, '')
    .replace(/(?<![\p{L}\p{N}])\p{L}(?:\.\p{L}(?![\p{L}\p{N}]))+\.?/gu, (initials) => initials.replace(/\./g, ''));
}

function index(article: NewsArticle): IndexedArticle {
  const title = foldForMatch(article.title);
  return { article, title, text: `${title} ${foldForMatch(article.summary)}`, time: Date.parse(article.date) };
}

function wordPatterns(query: string): RegExp[] {
  return foldForMatch(query)
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(Boolean)
    .map((w) => {
      const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const end = [...w].length <= 2 ? '(?![\\p{L}\\p{N}])' : '';
      return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}${end}`, 'u');
    });
}

function rank(articles: IndexedArticle[], queries: string[]): NewsArticle[] {
  const picked: NewsArticle[] = [];
  const titles = new Set<string>();
  const perDomain = new Map<string, number>();

  for (const query of queries) {
    const patterns = wordPatterns(query);
    if (patterns.length === 0) continue;
    const matches = articles
      .filter((a) => patterns.every((p) => p.test(a.text)))
      .map(({ article, title, time }) => ({
        article,
        inTitle: patterns.filter((p) => p.test(title)).length,
        time,
      }))
      .sort((a, b) => b.inTitle - a.inTitle || b.time - a.time);

    for (const { article } of matches) {
      if (picked.length >= MAX_RESULTS) return picked;
      const key = titleKey(article.title);
      const count = perDomain.get(article.domain) ?? 0;
      if (titles.has(key) || count >= MAX_PER_DOMAIN) continue;
      titles.add(key);
      perDomain.set(article.domain, count + 1);
      picked.push(article);
    }
  }
  return picked;
}

export function createNewsArchive(options: NewsArchiveOptions = {}): NewsArchive {
  const { hours = 48, concurrency = 8, deadlineMs = 180_000 } = options;
  const clock = options.now ?? (() => new Date());
  let loading: Promise<IndexedArticle[]> | null = null;

  async function readFile(url: string): Promise<string | null> {
    try {
      const response = await (options.fetchImpl ?? fetch)(url, { signal: AbortSignal.timeout(FILE_TIMEOUT_MS) });
      if (!response.ok) return null;
      return (await unzip(Buffer.from(await response.arrayBuffer()))).toString('utf8');
    } catch {
      return null;
    }
  }

  async function load(): Promise<IndexedArticle[]> {
    const startedAt = Date.now();
    const now = clock();
    const from = now.getTime() - hours * HOUR_MS;
    const to = now.getTime() + HOUR_MS;
    const urls = fileUrls(now, hours);
    const byUrl = new Map<string, NewsArticle>();
    let next = 0;
    let files = 0;

    const worker = async (): Promise<void> => {
      while (next < urls.length && Date.now() - startedAt < deadlineMs) {
        const text = await readFile(urls[next++]!);
        if (text === null) continue;
        files++;
        for (const line of text.split('\n')) {
          if (!line) continue;
          const article = toArticle(line, from, to);
          if (article && !byUrl.has(article.url)) byUrl.set(article.url, article);
        }
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));

    const seconds = Math.round((Date.now() - startedAt) / 1000);
    logger.info(`News: ${files} files, ${byUrl.size} articles, ${seconds} s`);
    if (files === 0) throw new Error('no news file could be read');
    return Array.from(byUrl.values(), index);
  }

  return {
    async search(queries) {
      loading ??= load();
      return rank(await loading, queries);
    },
  };
}
