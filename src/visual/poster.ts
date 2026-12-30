import { hashtagWords, type VisualSchema } from '../compose/data-gate.js';
import { oneOf } from '../utils/nouns.js';
import {
  fitted,
  inkAt,
  letter,
  pathData,
  shifted,
  stretched,
  touches,
  turned,
  widthOf,
  type Box,
  type Face,
  type Lettering,
} from './lettering.js';
import { CANVAS } from './palette.js';
import { SCHEMES, type Patch, type Scheme } from './schemes.js';

export type Look = 'split' | 'fading' | 'leaning' | 'wall' | 'level' | 'figure' | 'rows' | 'grid' | 'columns';
export type Part = 'tag' | 'footer' | 'takeaway' | 'label' | 'main' | 'unit';

export type Mark =
  | { type: 'rect'; box: Box; fill: string }
  | { type: 'text'; part: Part; shape: Lettering; fill: string; clip?: Box };

const MARGIN = 56;
const INNER = CANVAS.width - 2 * MARGIN;
const RIGHT = CANVAS.width - MARGIN;
const TAG = { size: 26, lineHeight: 34, baseline: 72 } as const;
const FOOTER = { size: 20, lineHeight: 26, baseline: CANVAS.height - 40, clear: CANVAS.height - 84 } as const;
const LINE_HEIGHT = 1.16;
const ASCENT = 0.86;
const SMALLEST_TEXT = 30;
const LABEL_SIZE = 32;
const GAP = 34;

const SPLIT = { stretch: 2.4, band: 300, fill: 0.72, sentence: 150 } as const;
const FADING = { rows: 14, gap: 0.2, smallest: 14, slowest: 0.94, firstShare: 0.42 } as const;
const LEANING = { angle: 58, thickest: 250, tall: 200, long: 960, shortestIs: 900, shortestNot: 600, clearance: 26 } as const;
const WALL = { longest: 48, stretch: 1.4, gap: 26, uneven: 0.25 } as const;
const LEVEL = { smallest: 20 } as const;
const ROWS = { tight: 56, tallest: 130, line: 10 } as const;
const GRID = { words: 260, steps: [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 50_000, 100_000] } as const;
const ROW_STARTS = [0.12, 0.85, 0.35, 0.7, 0.04, 0.8, 0.5, 0, 0.6, 0.25];

const PART_OF_HUNDRED = /\b(?:odds|chance|chances|probability|likely|priced|share)\b/i;
const LEANS_ON_CONTEXT = /^["“']?(?:it|its|it's|that|that's|this|these|those|they|he|she|so|but|and|or|then|the same)\b/i;

const rect = (left: number, top: number, right: number, bottom: number, fill: string): Mark => ({
  type: 'rect',
  box: { left, top, right, bottom },
  fill,
});
const text = (part: Part, shape: Lettering, fill: string, clip?: Box): Mark => ({
  type: 'text',
  part,
  shape,
  fill,
  ...(clip ? { clip } : {}),
});
const page = (patch: Patch): Mark => rect(0, 0, CANVAS.width, CANVAS.height, patch.fill);
const heightOf = (shape: Lettering): number => shape.box.bottom - shape.box.top;
const lengthOf = (shape: Lettering): number => shape.box.right - shape.box.left;

function wrap(words: string[], fits: (line: string) => boolean, glue = ' '): string[] {
  const lines: string[] = [];
  for (const word of words) {
    const joined = lines.length > 0 ? `${lines.at(-1)}${glue}${word}` : word;
    if (lines.length > 0 && fits(joined)) lines[lines.length - 1] = joined;
    else lines.push(word);
  }
  return lines;
}

interface Block {
  height: number;
  at: (left: number, top: number, fill: string) => Mark[];
}

const NOTHING: Block = { height: 0, at: () => [] };

function lined(part: Part, lines: string[], face: Face, size: number): Block {
  return {
    height: lines.length * size * LINE_HEIGHT,
    at: (left, top, fill) =>
      lines.map((line, i) => text(part, shifted(letter(line, face, size), left, top + (i * LINE_HEIGHT + ASCENT) * size), fill)),
  };
}

function paragraph(part: Part, words: string, face: Face, room: { width: number; height: number; largest: number }): Block {
  if (!words) return NOTHING;
  let lines: string[] = [];
  let size = room.largest;
  for (; size >= SMALLEST_TEXT; size -= 2) {
    lines = wrap(words.split(' '), (line) => widthOf(line, face, size) <= room.width);
    const fits = lines.every((line) => widthOf(line, face, size) <= room.width);
    if (fits && lines.length * size * LINE_HEIGHT <= room.height) return lined(part, lines, face, size);
  }
  return lined(part, lines, face, SMALLEST_TEXT);
}

const note = (words: string, width = INNER): Block => paragraph('label', words, 'mono', { width, height: 160, largest: LABEL_SIZE });

const takeawayOf = (card: VisualSchema): string => card.takeaway ?? card.risk_bar ?? '';

function tagWithin(card: VisualSchema, width: number): Block {
  const wide = (line: string): boolean => widthOf(line, 'mono', TAG.size) <= width;
  const lines = card.hashtag
    ? wrap(
        hashtagWords(card.hashtag).flatMap((word) => (wide(word) ? [word] : wrap([...word], wide, ''))),
        wide,
        '',
      )
    : wrap([card.headline_1, card.headline_2].filter(Boolean).join(' ').split(' '), wide);
  return {
    height: TAG.baseline + (lines.length - 1) * TAG.lineHeight,
    at: (left, top, fill) =>
      lines.map((line, i) => text('tag', shifted(letter(line, 'mono', TAG.size), left, top + TAG.baseline + i * TAG.lineHeight), fill)),
  };
}

function footer(card: VisualSchema, fill: string, width = INNER): Mark[] {
  const source = letter(card.footer_source, 'mono', FOOTER.size);
  const brand = letter(card.brand_mark, 'mono', FOOTER.size);
  if (source.advance + brand.advance + GAP <= width) {
    return [
      text('footer', shifted(source, MARGIN, FOOTER.baseline), fill),
      text('footer', shifted(brand, MARGIN + width - brand.advance, FOOTER.baseline), fill),
    ];
  }
  const lines = [card.footer_source, ...wrap(card.brand_mark.split(' '), (line) => widthOf(line, 'mono', FOOTER.size) <= width)];
  return lines.map((line, i) =>
    text(
      'footer',
      shifted(letter(line, 'mono', FOOTER.size), MARGIN, FOOTER.baseline - (lines.length - 1 - i) * FOOTER.lineHeight),
      fill,
    ),
  );
}

function termBlock(term: string, width: number, height: number): Block {
  const words = term.split(' ');
  const options = [[term], ...words.slice(1).map((_, i) => [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')])];
  const gap = 18;
  const drawn = options.map((lines) => {
    const each = (height - gap * (lines.length - 1)) / lines.length;
    const scale = Math.min(...lines.map((line) => fittedSize(line, width, each)));
    const shapes = lines.map((line) => letter(line, 'black', scale));
    return { scale, shapes, height: shapes.reduce((sum, s) => sum + heightOf(s), gap * (lines.length - 1)) };
  });
  const best = drawn.reduce((a, b) => (b.scale > a.scale * 1.15 ? b : a));
  return {
    height: best.height,
    at: (left, top, fill) => {
      let y = top;
      return best.shapes.map((shape) => {
        const mark = text('main', inkAt(shape, left, y), fill);
        y += heightOf(shape) + gap;
        return mark;
      });
    },
  };
}

function fittedSize(line: string, width: number, height: number): number {
  const probe = letter(line, 'black', 1000);
  return 1000 * Math.min(width / lengthOf(probe), height / heightOf(probe));
}

const contrastOf = (card: VisualSchema): { is: string; not: string } => {
  if (card.graphic?.kind !== 'contrast') throw new Error('this look needs a contrast');
  return card.graphic;
};

function splitRoom(card: VisualSchema): { top: number; room: number; sentence: Block; word: Lettering } {
  const sentence = paragraph('takeaway', takeawayOf(card), 'bold', { width: INNER, height: SPLIT.sentence, largest: 60 });
  const top = tagWithin(card, INNER).height + GAP;
  return {
    top,
    sentence,
    room: FOOTER.clear - GAP - sentence.height - GAP - top - SPLIT.band,
    word: fitted(contrastOf(card).not.toUpperCase(), 'black', INNER),
  };
}

function split(card: VisualSchema, { ground, panel }: Scheme): Mark[] {
  const { top, room, sentence, word } = splitRoom(card);
  const height = Math.min(room, heightOf(word) * SPLIT.stretch);
  const band = SPLIT.band + room - height;
  const cut = top + height / 2;
  const upper = inkAt(stretched(word, height / heightOf(word)), MARGIN, top);
  const is = termBlock(contrastOf(card).is.toUpperCase(), INNER, SPLIT.band * 0.72);
  return [
    page(ground),
    text('main', upper, ground.text, { left: 0, right: CANVAS.width, top: 0, bottom: cut }),
    text('main', shifted(upper, 0, band), ground.text, { left: 0, right: CANVAS.width, top: cut + band, bottom: CANVAS.height }),
    rect(0, cut, CANVAS.width, cut + band, panel.fill),
    ...is.at(MARGIN, cut + (band - is.height) / 2, panel.text),
    ...tagWithin(card, INNER).at(MARGIN, 0, ground.text),
    ...sentence.at(MARGIN, top + height + band + GAP, ground.text),
    ...footer(card, ground.text),
  ];
}

function fading(card: VisualSchema, { ground, panel }: Scheme): Mark[] {
  const { is, not } = contrastOf(card);
  const sentence = paragraph('takeaway', takeawayOf(card), 'bold', { width: INNER, height: 150, largest: 46 });
  const term = termBlock(is, INNER, 260);
  const panelTop = FOOTER.clear - GAP - sentence.height - GAP - term.height - 60;
  const tag = tagWithin(card, INNER);
  const top = tag.height + GAP;
  const room = panelTop - 50 - top;
  const first = fitted(not, 'black', INNER, room * FADING.firstShare);
  const heights = (rate: number): number[] =>
    Array.from({ length: FADING.rows }, (_, i) => heightOf(first) * rate ** i).filter((h) => h >= FADING.smallest);
  const used = (rate: number): number => heights(rate).reduce((sum, h) => sum + h * (1 + FADING.gap), 0);
  let rate: number = FADING.slowest;
  while (rate > 0.4 && used(rate) > room) rate -= 0.01;
  let y = top;
  const echoes = heights(rate).map((h) => {
    const mark = text('main', inkAt(fitted(not, 'black', INNER, h), MARGIN, y), ground.text);
    y += h * (1 + FADING.gap);
    return mark;
  });
  return [
    page(ground),
    rect(0, panelTop, CANVAS.width, CANVAS.height, panel.fill),
    ...tag.at(MARGIN, 0, ground.text),
    ...echoes,
    ...term.at(MARGIN, panelTop + 60, panel.text),
    ...sentence.at(MARGIN, panelTop + 60 + term.height + GAP, panel.text),
    ...footer(card, panel.text),
  ];
}

const standing = (is: string): Lettering => fitted(is, 'black', CANVAS.height - 2 * MARGIN, LEANING.thickest);
const fallen = (not: string): Lettering => fitted(not, 'black', LEANING.long, LEANING.tall);

function leaning(card: VisualSchema, { ground, accent }: Scheme): Mark[] {
  const { is, not } = contrastOf(card);
  const post = turned(standing(is), 90);
  const column = RIGHT - lengthOf(post);
  const room = column - 2 * MARGIN;
  const tilted = turned(fallen(not), LEANING.angle);
  const prop = inkAt(tilted, column - LEANING.clearance - lengthOf(tilted), FOOTER.clear - 40 - heightOf(tilted));
  const tag = tagWithin(card, room);
  const top = tag.height + GAP;
  const widths = Array.from({ length: Math.floor((room - 300) / 40) + 1 }, (_, i) => room - i * 40);
  const clears = (block: Block, width: number): boolean =>
    !touches(prop, { left: 0, right: MARGIN + width + 20, top: 0, bottom: top + block.height + 20 });
  const sentence =
    [56, 50, 44, 38, 34, SMALLEST_TEXT]
      .flatMap((size) => widths.map((width) => ({ width, block: paragraph('takeaway', takeawayOf(card), 'bold', { width, height: 620, largest: size }) })))
      .find(({ block, width }) => clears(block, width))?.block ?? NOTHING;
  return [
    page(ground),
    text('main', inkAt(post, column, CANVAS.height - MARGIN - heightOf(post)), ground.text),
    text('main', prop, accent.fill),
    ...tag.at(MARGIN, 0, ground.text),
    ...sentence.at(MARGIN, top, ground.text),
    ...footer(card, ground.text, room),
  ];
}

function balanced(sentence: string, count: number): string[] | null {
  const words = sentence.split(' ');
  if (words.length < count) return null;
  const goal = widthOf(sentence, 'black', 100) / count;
  const best = new Map<string, { cost: number; lines: string[] }>();
  const from = (start: number, left: number): { cost: number; lines: string[] } => {
    const key = `${start}/${left}`;
    const known = best.get(key);
    if (known) return known;
    const ends = left === 1 ? [words.length] : words.slice(start, words.length - left + 1).map((_, i) => start + i + 1);
    const tried = ends.map((end) => {
      const line = words.slice(start, end).join(' ');
      const rest = left === 1 ? { cost: 0, lines: [] } : from(end, left - 1);
      return { cost: Math.log(widthOf(line, 'black', 100) / goal) ** 2 + rest.cost, lines: [line, ...rest.lines] };
    });
    const chosen = tried.reduce((x, y) => (y.cost < x.cost ? y : x));
    best.set(key, chosen);
    return chosen;
  };
  return from(0, count).lines;
}

function wall(card: VisualSchema, { ground, panel }: Scheme): Mark[] {
  const sentences = takeawayOf(card).split(/(?<=[.!?]["”')]*)\s+/);
  const tag = tagWithin(card, INNER);
  const top = tag.height + GAP + 6;
  const room = FOOTER.clear - 20 - top;
  const layouts = [1, 2, 3, 4, 5, 6].flatMap((perSentence) => {
    const lines = sentences.map((s) => {
      for (let count = perSentence; count > 1; count--) {
        const found = balanced(s, count);
        if (found) return found;
      }
      return [s];
    });
    const shapes = lines.map((group) => group.map((line) => fitted(line, 'black', INNER, room * 0.4)));
    const flat = shapes.flat();
    const natural = flat.reduce((sum, s) => sum + heightOf(s), 0);
    const space = room - WALL.gap * (flat.length - 1);
    const factor = Math.min(WALL.stretch, space / natural);
    const spare = Math.max(0, space - natural * factor);
    const heights = flat.map(heightOf);
    const uneven = Math.max(...heights) / Math.min(...heights) - 1;
    return [{ shapes, factor, count: flat.length, spare, score: Math.min(1, space / natural) - spare / room - uneven * WALL.uneven }];
  });
  const best = layouts.reduce((a, b) => (b.score > a.score ? b : a));
  const gap = WALL.gap + (best.count > 1 ? best.spare / (best.count - 1) : 0);
  const scaled = (shape: Lettering): Lettering =>
    best.factor >= 1 ? stretched(shape, best.factor) : fitted(shape.text, 'black', INNER, heightOf(shape) * best.factor);
  let y = top;
  let turn = CANVAS.height;
  const marks: Mark[] = [];
  best.shapes.forEach((group, i) => {
    const below = best.shapes.length > 1 && i === best.shapes.length - 1;
    if (below) turn = y - gap / 2;
    for (const shape of group) {
      const drawn = scaled(shape);
      marks.push(text('takeaway', inkAt(drawn, MARGIN, y), below ? panel.text : ground.text));
      y += heightOf(drawn) + gap;
    }
  });
  const split = turn < CANVAS.height;
  return [
    page(ground),
    ...(split ? [rect(0, turn, CANVAS.width, CANVAS.height, panel.fill)] : []),
    ...tag.at(MARGIN, 0, ground.text),
    ...marks,
    ...footer(card, split ? panel.text : ground.text),
  ];
}

function percentOf(card: VisualSchema): number | null {
  const m = card.focal_number.match(/^(\d{1,3}(?:\.\d+)?)%$/);
  const percent = m ? Number(m[1]) : NaN;
  return percent >= LEVEL.smallest && percent <= 100 && PART_OF_HUNDRED.test(card.focal_subline ?? '') ? percent : null;
}

function level(card: VisualSchema, { ground, panel }: Scheme): Mark[] {
  const percent = percentOf(card);
  if (percent === null) throw new Error('this look needs a share of a hundred');
  const line = CANVAS.height * (1 - percent / 100);
  const tag = tagWithin(card, INNER);
  const thin = line < tag.height + 24;
  const tagTop = thin ? line : 0;
  const low = percent < 50;
  const zone = low
    ? { top: tag.height + 50, bottom: line - 40, patch: ground }
    : { top: Math.max(line, tagTop + tag.height) + 56, bottom: FOOTER.clear - GAP, patch: panel };
  const figure = fitted(card.focal_number, 'black', INNER, (zone.bottom - zone.top) * 0.46);
  const label = note(card.focal_subline ?? '');
  const labelTop = zone.top + heightOf(figure) + GAP;
  const sentenceTop = labelTop + label.height + GAP;
  const sentence = paragraph('takeaway', takeawayOf(card), 'bold', { width: INNER, height: zone.bottom - sentenceTop, largest: 128 });
  return [
    page(ground),
    rect(0, line, CANVAS.width, CANVAS.height, panel.fill),
    ...tag.at(MARGIN, tagTop, thin ? panel.text : ground.text),
    text('main', inkAt(figure, MARGIN, zone.top), zone.patch.text),
    ...label.at(MARGIN, labelTop, zone.patch.text),
    ...sentence.at(MARGIN, zone.bottom - sentence.height, zone.patch.text),
    ...footer(card, panel.text),
  ];
}

function figure(card: VisualSchema, { ground, panel }: Scheme): Mark[] {
  const tag = tagWithin(card, INNER);
  const top = tag.height + GAP + 6;
  const plain = fitted(card.focal_number, 'black', INNER, 480);
  const number = stretched(plain, Math.min(1.9, Math.max(1, 480 / heightOf(plain))));
  const label = note(card.focal_subline ?? '');
  const labelTop = top + heightOf(number) + GAP;
  const turn = labelTop + label.height + 44;
  const sentence = paragraph('takeaway', takeawayOf(card), 'bold', { width: INNER, height: FOOTER.clear - 40 - turn - 50, largest: 120 });
  return [
    page(ground),
    rect(0, turn, CANVAS.width, CANVAS.height, panel.fill),
    ...tag.at(MARGIN, 0, ground.text),
    text('main', inkAt(number, MARGIN, top), ground.text),
    ...label.at(MARGIN, labelTop, ground.text),
    ...sentence.at(MARGIN, turn + 50, panel.text),
    ...footer(card, panel.text),
  ];
}

function rows(card: VisualSchema, { ground, accent }: Scheme): Mark[] {
  if (card.graphic?.kind !== 'count') throw new Error('this look needs a count');
  const { part, whole } = card.graphic;
  const tag = tagWithin(card, INNER);
  const top = tag.height + 24;
  const sentence = paragraph('takeaway', takeawayOf(card), 'bold', { width: INNER, height: 120, largest: 46 });
  const label = note(card.focal_subline ?? '');
  const number = letter(card.focal_number, 'black', 100);
  const sentenceTop = FOOTER.clear - GAP - sentence.height;
  const labelTop = sentenceTop - 14 - label.height;
  const numberTop = labelTop - 20 - heightOf(number);
  const room = numberTop - 30 - top;
  const columns = Math.ceil((whole * ROWS.tight) / room);
  const perColumn = Math.ceil(whole / columns);
  const step = Math.min(ROWS.tallest, room / perColumn);
  const start = top + (room - step * perColumn) / 2;
  const gutter = 36;
  const width = (INNER - gutter * (columns - 1)) / columns;
  const repeated = card.focal_subline?.match(/["“]([^"”]+)["”]/)?.[1];
  const word = repeated ? fitted(repeated, 'black', width * 0.72, step * 0.78) : null;
  const missing = whole - part;
  const marks = Array.from({ length: whole }, (_, i): Mark[] => {
    const left = MARGIN + Math.floor(i / perColumn) * (width + gutter);
    const right = left + width;
    const middle = start + ((i % perColumn) + 0.5) * step;
    const bar = (from: number, to: number, thick: number, fill: string): Mark[] =>
      to - from >= 30 ? [rect(from, middle - thick / 2, to, middle + thick / 2, fill)] : [];
    if (((i + 3) * missing) % whole < missing) return bar(left, right, ROWS.line, ground.text);
    if (!word) return bar(left, right, step * 0.62, accent.fill);
    const from = left + ROW_STARTS[i % ROW_STARTS.length]! * (width - lengthOf(word));
    return [
      ...bar(left, from - 20, ROWS.line, ground.text),
      text('unit', inkAt(word, from, middle - heightOf(word) / 2), accent.fill),
      ...bar(from + lengthOf(word) + 20, right, ROWS.line, ground.text),
    ];
  });
  return [
    page(ground),
    ...tag.at(MARGIN, 0, ground.text),
    ...marks.flat(),
    text('main', inkAt(number, MARGIN, numberTop), ground.text),
    ...label.at(MARGIN, labelTop, ground.text),
    ...sentence.at(MARGIN, sentenceTop, ground.text),
    ...footer(card, ground.text),
  ];
}

function grid(card: VisualSchema, { ground, accent }: Scheme): Mark[] {
  if (card.graphic?.kind !== 'ratio') throw new Error('this look needs a ratio');
  const { many, total, base, one, unit } = card.graphic;
  const each = GRID.steps.find((s) => many / s <= GRID.words) ?? GRID.steps.at(-1)!;
  const count = Math.min(GRID.words, Math.round(many / each));
  const [word, single] = [oneOf(unit), one.replace(/^1 /, '')];
  const tag = tagWithin(card, INNER);
  const top = tag.height + 30;
  const sentence = paragraph('takeaway', takeawayOf(card), 'bold', { width: INNER, height: 110, largest: 44 });
  const totals = note([`${total} / ${base}`, ...(each > 1 ? [`1 word = ${each.toLocaleString('en-US')} ${unit}`] : [])].join(', '));
  const headline = paragraph('main', `${card.focal_number} ${card.focal_subline ?? ''}`.trim(), 'black', { width: INNER, height: 150, largest: 86 });
  const sentenceTop = FOOTER.clear - 24 - sentence.height;
  const totalsTop = sentenceTop - 14 - totals.height;
  const headlineTop = totalsTop - 10 - headline.height;
  const room = headlineTop - 24 - top;
  const widest = Math.max(widthOf(word, 'bold', 100), widthOf(single, 'black', 100)) / 100;
  const cells = Array.from({ length: 14 }, (_, i) => {
    const columns = i + 1;
    const lines = Math.ceil((count + 1) / columns);
    return { columns, lines, size: Math.min((INNER / columns) * 0.86 / widest, (room / lines) * 0.78, 190) };
  });
  const { columns, lines, size } = cells.reduce((a, b) => (b.size > a.size ? b : a));
  const [across, down] = [INNER / columns, room / lines];
  const cell = (i: number): { left: number; baseline: number } => ({
    left: MARGIN + (i % columns) * across,
    baseline: top + Math.floor(i / columns) * down + down / 2 + size * 0.3,
  });
  const last = cell(count);
  const lone = shifted(letter(single, 'black', size), last.left, last.baseline);
  const pad = size * 0.14;
  return [
    page(ground),
    ...tag.at(MARGIN, 0, ground.text),
    ...Array.from({ length: count }, (_, i) => {
      const { left, baseline } = cell(i);
      return text('unit', shifted(letter(word, 'bold', size), left, baseline), ground.text);
    }),
    rect(last.left - pad, last.baseline - size * 0.8, last.left + lone.advance + pad, last.baseline + size * 0.28, accent.fill),
    text('unit', lone, accent.text),
    ...headline.at(MARGIN, headlineTop, ground.text),
    ...totals.at(MARGIN, totalsTop, ground.text),
    ...sentence.at(MARGIN, sentenceTop, ground.text),
    ...footer(card, ground.text),
  ];
}

function columns(card: VisualSchema, { ground, panel, other }: Scheme): Mark[] {
  if (card.graphic?.kind !== 'compare') throw new Error('this look needs two amounts');
  const { share, other: otherValue, otherLabel } = card.graphic;
  const tag = tagWithin(card, INNER);
  const sentence = paragraph('takeaway', takeawayOf(card), 'bold', { width: INNER, height: 190, largest: 72 });
  const sentenceTop = tag.height + GAP;
  const top = sentenceTop + sentence.height + GAP;
  const floor = FOOTER.clear;
  const half = CANVAS.width / 2;
  const width = half - 2 * 46;
  const largest = Math.max(1, share);
  const draw = (left: number, amount: number, value: string, label: string, patch: Patch): Mark[] => {
    const bar = floor - ((floor - top) * amount) / largest;
    const number = fitted(value, 'black', width, 170);
    const words = note(label, width);
    const height = heightOf(number) + 24 + words.height;
    const inside = floor - bar >= height + 90;
    const at = inside ? bar + 60 : bar - 40 - height;
    const fill = inside ? patch.text : ground.text;
    return [
      rect(left, bar, left + half, floor, patch.fill),
      text('main', inkAt(number, left + 46, at), fill),
      ...words.at(left + 46, at + heightOf(number) + 24, fill),
    ];
  };
  return [
    page(ground),
    ...tag.at(MARGIN, 0, ground.text),
    ...sentence.at(MARGIN, sentenceTop, ground.text),
    ...draw(0, 1, otherValue, otherLabel, other),
    ...draw(half, share, card.focal_number, card.focal_subline ?? '', panel),
    ...footer(card, ground.text),
  ];
}

const DRAW: Record<Look, (card: VisualSchema, scheme: Scheme) => Mark[]> = {
  split,
  fading,
  leaning,
  wall,
  level,
  figure,
  rows,
  grid,
  columns,
};

function standsAlone(words: string): boolean {
  return words.length >= 12 && words.length <= WALL.longest && !LEANS_ON_CONTEXT.test(words);
}

function contrastLooks(card: VisualSchema): Look[] {
  const { is, not } = contrastOf(card);
  const { word, room } = splitRoom(card);
  return [
    ...(heightOf(word) * SPLIT.stretch >= room * SPLIT.fill ? (['split'] as const) : []),
    'fading',
    ...(lengthOf(standing(is)) >= LEANING.shortestIs && lengthOf(fallen(not)) >= LEANING.shortestNot ? (['leaning'] as const) : []),
  ];
}

export function looksFor(card: VisualSchema): Look[] {
  const alone: Look[] = standsAlone(takeawayOf(card)) ? ['wall'] : [];
  switch (card.graphic?.kind) {
    case 'contrast':
      return [...contrastLooks(card), ...alone];
    case 'count':
      return ['rows'];
    case 'ratio':
      return ['grid'];
    case 'compare':
      return ['columns'];
    case 'quote':
      return ['wall'];
    default:
      return [percentOf(card) === null ? 'figure' : 'level', ...alone];
  }
}

export function lookAfter(card: VisualSchema, last: string | undefined): Look {
  const looks = looksFor(card);
  return looks[(looks.indexOf(last as Look) + 1) % looks.length]!;
}

export function posterMarks(card: VisualSchema): Mark[] {
  const looks = looksFor(card);
  const look = looks.find((l) => l === card.style?.look) ?? looks[0]!;
  return DRAW[look](card, SCHEMES[(card.style?.theme ?? 0) % SCHEMES.length]!);
}

const round = (n: number): number => Math.round(n * 10) / 10;

function rectSvg({ left, top, right, bottom }: Box, fill = ''): string {
  return `<rect x="${round(left)}" y="${round(top)}" width="${round(right - left)}" height="${round(bottom - top)}"${fill && ` fill="${fill}"`}/>`;
}

export function posterSvg(card: VisualSchema): string {
  const body = posterMarks(card).map((mark, i) => {
    if (mark.type === 'rect') return rectSvg(mark.box, mark.fill);
    const path = `<path d="${pathData(mark.shape)}" fill="${mark.fill}"`;
    return mark.clip ? `<clipPath id="c${i}">${rectSvg(mark.clip)}</clipPath>${path} clip-path="url(#c${i})"/>` : `${path}/>`;
  });
  const { width, height } = CANVAS;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body.join('')}</svg>`;
}
