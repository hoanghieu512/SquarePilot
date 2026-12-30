import { describe, expect, it } from 'vitest';
import type { CardGraphic, VisualSchema } from '../src/compose/data-gate.js';
import { CANVAS } from '../src/visual/palette.js';
import { looksFor, lookAfter, posterMarks, posterSvg, type Mark, type Part } from '../src/visual/poster.js';
import { MAX_BYTES, renderVisual } from '../src/visual/render.js';
import { SCHEMES } from '../src/visual/schemes.js';

const LONG_TAG = '#SaudiLedCoalitionSaysHouthisAttackedTransformerAtJeddahSubstation';
const LONG_LINE = 'Still, a price move that draws many eyes but not opinions is not one confident market.';

function card(graphic: CardGraphic, over: Partial<VisualSchema> = {}): VisualSchema {
  return {
    visual_type: 'macro_card',
    mood_variant: 'neutral',
    top_label: 'MACRO CARD',
    headline_1: 'US JOBLESS CLAIMS',
    hashtag: LONG_TAG,
    focal_number: '',
    takeaway: LONG_LINE,
    stat_tiles: [],
    footer_source: 'CLAIM: Binance Square · 2026-12-30',
    brand_mark: '@lavopavden · exploits / tokenomics',
    graphic,
    ...over,
  };
}

const contrast = (is: string, not: string, over: Partial<VisualSchema> = {}) => card({ kind: 'contrast', is, not }, over);
const count = (part: number, whole: number, focal_subline = 'top posts say "gold"') =>
  card({ kind: 'count', part, whole }, { focal_number: `${part} of ${whole}`, focal_subline });
const ratio = (many: number, over: Partial<VisualSchema> = {}) =>
  card(
    { kind: 'ratio', many, total: '61,244 views', base: '241 posts', one: '1 post', unit: 'views' },
    { focal_number: '254', focal_subline: 'views per post', ...over },
  );
const compare = (share: number) =>
  card(
    { kind: 'compare', other: '$200B', otherLabel: 'disappeared from the market in one day', share },
    { focal_number: '$1.86B', focal_subline: 'was liquidated across all the exchanges' },
  );
const number = (focal_number: string, focal_subline: string, over: Partial<VisualSchema> = {}) =>
  card({ kind: 'number' }, { focal_number, focal_subline, ...over });

type TextMark = Extract<Mark, { type: 'text' }>;
const texts = (marks: Mark[], part?: Part): TextMark[] =>
  marks.filter((m): m is TextMark => m.type === 'text' && (!part || m.part === part));
const rects = (marks: Mark[]) => marks.filter((m) => m.type === 'rect').slice(1);

const SAMPLES: [string, VisualSchema][] = [
  ['short terms', contrast('Markdown', 'Exit')],
  ['tiny terms', contrast('Mood', 'No')],
  ['long terms', contrast('Settlement mammoth', 'What people commit')],
  ['a ticker', contrast('$BTC', 'Real buyers', { takeaway: 'Loud is cheap.' })],
  ['tall terms', contrast('Hesitation', 'Strength')],
  ['no takeaway', contrast('Hesitation', 'Strength', { takeaway: undefined })],
  ['9 of 10', count(9, 10)],
  ['2 of 2', count(2, 2)],
  ['7 of 40 without a word', count(7, 40, 'banks raised the target for next year')],
  ['a ratio', ratio(254)],
  ['a small ratio', ratio(3)],
  ['a huge ratio', ratio(1_000_000)],
  ['a tiny share', compare(0.001)],
  ['a close share', compare(1.03)],
  ['a large share', compare(700)],
  ['20%', number('20%', 'odds of a rate hike in January')],
  ['49%', number('49%', 'odds of a rate hike in January')],
  ['50%', number('50%', 'odds of a rate hike in January')],
  ['85%', number('85%', 'odds of a rate hike in January')],
  ['100%', number('100%', 'priced in, one top post says')],
  ['a price', number('$45K', 'where BTC had already bled')],
  ['a long figure', number('4.00%-4.25%', 'the range of the Fed')],
  ['a quote', card({ kind: 'quote' })],
  ['a short quote', card({ kind: 'quote' }, { takeaway: 'A target is not a plan.' })],
  ['a two-part quote', card({ kind: 'quote' }, { takeaway: "Narrative is cheap. Dates aren't." })],
  ['no hashtag', number('$45K', 'the price', { hashtag: undefined })],
];
const EVERY_LOOK = SAMPLES.flatMap(([name, sample]) =>
  looksFor(sample).map((look) => [`${name}, ${look}`, { ...sample, style: { theme: 0, look } }] as const),
);

const joined = (marks: Mark[], part: Part): string =>
  texts(marks, part)
    .map((m) => m.shape.text)
    .join(' ');

describe('the poster cards', () => {
  it.each(EVERY_LOOK)('keeps every word whole, inside the card and clear of the others: %s', (_name, sample) => {
    const marks = posterMarks(sample);
    for (const { shape } of texts(marks)) {
      expect(shape.box.left).toBeGreaterThanOrEqual(24);
      expect(shape.box.right).toBeLessThanOrEqual(CANVAS.width - 24);
      expect(shape.box.top).toBeGreaterThanOrEqual(24);
      expect(shape.box.bottom).toBeLessThanOrEqual(CANVAS.height - 24);
    }
    const solid = texts(marks).filter((m) => !m.clip && !(sample.style!.look === 'leaning' && m.part === 'main'));
    solid.forEach((a, i) =>
      solid.slice(i + 1).forEach((b) => {
        const [x, y] = [a.shape.box, b.shape.box];
        const across = Math.min(x.right, y.right) - Math.max(x.left, y.left);
        const down = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top);
        expect(across > 1 && down > 1 && `${a.shape.text} | ${b.shape.text}`).toBe(false);
      }),
    );
    if (sample.takeaway) expect(joined(marks, 'takeaway')).toBe(sample.takeaway);
    if (sample.hashtag) expect(joined(marks, 'tag').replaceAll(' ', '')).toBe(sample.hashtag);
  });

  it.each(EVERY_LOOK)('stays under the upload limit: %s', async (_name, sample) => {
    expect((await renderVisual(sample)).bytes).toBeLessThan(MAX_BYTES);
  });

  it('shows both terms of a contrast in every look but the full-card line', () => {
    const sample = contrast('Hesitation', 'Strength');
    expect(looksFor(sample)).toEqual(['fading', 'leaning']);
    for (const look of looksFor(sample)) {
      const main = joined(posterMarks({ ...sample, style: { theme: 0, look } }), 'main').toLowerCase();
      expect(main).toContain('hesitation');
      expect(main).toContain('strength');
    }
  });

  it('tears only a word short enough to fill the card', () => {
    expect(looksFor(contrast('Markdown', 'Exit'))).toContain('split');
    expect(looksFor(contrast('Markdown', 'What people commit'))).not.toContain('split');
  });

  it.each([[9, 10], [7, 40], [2, 2], [1, 9], [8, 11]])('prints the repeated word in exactly %i of %i lines', (part, whole) => {
    expect(texts(posterMarks(count(part, whole)), 'unit')).toHaveLength(part);
  });

  it('fills as many bars as the count says when no word is repeated', () => {
    const marks = posterMarks(count(7, 40, 'banks raised the target'));
    const heights = rects(marks).map((m) => (m.type === 'rect' ? Math.round(m.box.bottom - m.box.top) : 0));
    expect(heights.filter((h) => h > 10)).toHaveLength(7);
    expect(heights).toHaveLength(40);
  });

  it('writes one word per view and one for the post', () => {
    const units = texts(posterMarks(ratio(254)), 'unit').map((m) => m.shape.text);
    expect(units.filter((t) => t === 'view')).toHaveLength(254);
    expect(units.filter((t) => t === 'post')).toHaveLength(1);
    expect(joined(posterMarks(ratio(254)), 'label')).toBe('61,244 views / 241 posts');
  });

  it('lets a word stand for more when the ratio is large, and says so', () => {
    const marks = posterMarks(ratio(1200));
    expect(texts(marks, 'unit').filter((m) => m.shape.text === 'view')).toHaveLength(240);
    expect(joined(marks, 'label')).toContain('1 word = 5 views');
  });

  it.each([0.0093, 0.5, 1.03, 3, 200])('draws two amounts as columns to one scale (share %s)', (share) => {
    const [other, focal] = rects(posterMarks(compare(share))).map((m) => (m.type === 'rect' ? m.box.bottom - m.box.top : 0));
    expect(focal! / other!).toBeCloseTo(share, 4);
  });

  it.each([20, 50, 85, 99])('fills the card to %i percent', (percent) => {
    const [fill] = rects(posterMarks(number(`${percent}%`, 'odds of a hike')));
    expect(fill!.type === 'rect' && (fill!.box.bottom - fill!.box.top) / CANVAS.height).toBeCloseTo(percent / 100, 4);
  });

  it('fills the card only for a share of a hundred, not for a growth rate', () => {
    expect(looksFor(number('85%', 'odds of a January rate hike'))).toEqual(['level']);
    expect(looksFor(number('70%', 'cloud revenue growth'))).toEqual(['figure']);
    expect(looksFor(number('4%', 'odds of a cut'))).toEqual(['figure']);
  });

  it('gives a line the whole card only when it is short and makes sense alone', () => {
    const looks = (takeaway: string) => looksFor(number('$45K', 'the price', { takeaway }));
    expect(looks('Loud is cheap.')).toEqual(['figure', 'wall']);
    expect(looks("It's a record of repricing.")).toEqual(['figure']);
    expect(looks(LONG_LINE)).toEqual(['figure']);
  });

  it('moves to the next look that suits the card', () => {
    const sample = contrast('Hesitation', 'Strength', { takeaway: 'Loud is cheap.' });
    expect(lookAfter(sample, undefined)).toBe('fading');
    expect(lookAfter(sample, 'fading')).toBe('leaning');
    expect(lookAfter(sample, 'leaning')).toBe('wall');
    expect(lookAfter(sample, 'wall')).toBe('fading');
    expect(lookAfter(sample, 'split')).toBe('fading');
  });

  it('draws a look that no longer suits the card as one that does', () => {
    const sample = count(9, 10);
    expect(posterSvg({ ...sample, style: { theme: 2, look: 'level' } })).toBe(posterSvg({ ...sample, style: { theme: 2, look: 'rows' } }));
  });
});

describe('the colour schemes', () => {
  const luminance = (hex: string): number => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const ratioOf = (a: string, b: string): number => {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light! + 0.05) / (dark! + 0.05);
  };

  it('keeps every text readable and every shape apart from its ground', () => {
    for (const { ground, panel, other, accent } of SCHEMES) {
      for (const p of [ground, panel, other, accent]) expect(ratioOf(p.fill, p.text)).toBeGreaterThan(4);
      expect(ratioOf(accent.fill, ground.fill)).toBeGreaterThan(2.5);
      expect(new Set([ground.fill, panel.fill, other.fill]).size).toBe(3);
    }
  });

  it('gives every scheme its own ground', () => {
    expect(new Set(SCHEMES.map((s) => s.ground.fill)).size).toBe(SCHEMES.length);
  });
});
