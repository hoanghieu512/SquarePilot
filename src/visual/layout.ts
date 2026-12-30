import { CANVAS, FOOTER_PADDING, MOOD_STYLES, PADDING, PALETTE, PAPER_THEME, THEMES, type Mood, type Theme } from './palette.js';
import { contrastDrawing } from './contrast.js';
import { el, PANEL, PANEL_WIDTH, shape, titleEm, type Node } from './nodes.js';
import { CAPS, hashtagWords, type CardGraphic, type VisualSchema } from '../compose/data-gate.js';

/** The eight types defined in §8 of the visual guidelines. */
export const VISUAL_TYPES = [
  'warning_card',
  'risk_stack',
  'timeline',
  'tokenomics_card',
  'airdrop_card',
  'exploit_card',
  'comparison_table',
  'macro_card',
] as const;

export type VisualType = (typeof VISUAL_TYPES)[number];

export class LayoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LayoutError';
  }
}

/**
 * §5 caps are hard rules: over the limit, the renderer refuses.
 *
 * The guidelines say it directly - when a field exceeds its cap, shorten it,
 * never shrink the font to fit. Auto-shrinking is how a card ends up with a
 * headline nobody can read on a phone, which is the only place it gets read.
 */
export function assertCaps(schema: VisualSchema): void {
  const problems: string[] = [];

  for (const [field, value, cap] of [
    ['headline_1', schema.headline_1, CAPS.headline_line],
    ['headline_2', schema.headline_2 ?? '', CAPS.headline_line],
    ['focal_number', schema.focal_number, CAPS.focal_number],
    ['focal_subline', schema.focal_subline ?? '', CAPS.focal_subline],
    ['risk_bar', schema.risk_bar ?? '', CAPS.bar],
    ['takeaway', schema.takeaway ?? '', CAPS.takeaway],
  ] as const) {
    if (value.length > cap) {
      problems.push(`${field} is ${value.length} chars, cap is ${cap}: "${value}"`);
    }
  }

  if (schema.graphic?.kind === 'contrast') {
    for (const term of [schema.graphic.is, schema.graphic.not]) {
      if (term.length > CAPS.contrast_term) {
        problems.push(`contrast term is ${term.length} chars, cap is ${CAPS.contrast_term}: "${term}"`);
      }
    }
  }

  schema.stat_tiles.forEach((tile, i) => {
    if (tile.value.length > CAPS.stat_value) {
      problems.push(`stat_tiles[${i}].value is ${tile.value.length} chars, cap is ${CAPS.stat_value}`);
    }
  });

  if (schema.stat_tiles.length > 4) {
    problems.push(`${schema.stat_tiles.length} stat tiles, layout holds 4`);
  }

  if (problems.length > 0) {
    throw new LayoutError(
      `Content exceeds the caps in §5. Shorten the text; do not shrink the type.\n- ${problems.join('\n- ')}`,
    );
  }
}

export const LOOKS: Record<CardGraphic['kind'], number> = { contrast: 8, count: 3, ratio: 3, quote: 3, number: 3, compare: 2 };

export const FRAMES = [
  ['headline', 'panel', 'bar'],
  ['headline', 'bar', 'panel'],
  ['panel', 'headline', 'bar'],
] as const;

/** Images the layout draws, already loaded: the layout itself reads no files. */
export interface CardAssets {
  /** The lens icon as a data URL. */
  icon?: string;
  /** The paper texture as a data URL. */
  texture?: string;
}

export const ICON_SIZE = 260;

const CARD_GAP = 30;
const HEADLINE = { size: 60, lineHeight: 1.05, charsPerLine: 21 } as const;
const TITLE_EM = (CANVAS.width - 2 * PADDING) / HEADLINE.size;
const EVEN_ROWS_SHARE = 0.7;
const BAR = { size: 44, lineHeight: 1.15, padY: 30, charsPerLine: 38 } as const;
const LABEL = { size: 34, lineHeight: 1.3, charsPerLine: 36, gap: 20 } as const;
const DETAIL_SIZE = 26;
const FOOTER_HEIGHT = 28;
const FOCAL_MAX_SIZE = { drawn: 250, alone: 340 } as const;
const COMPARE_TEXT = { caption: 270, focal: 160, gap: 24 } as const;
const QUOTE = { max: 104, min: 40, lineHeight: 1.12, glyphEm: 0.66, drawing: 260 } as const;
const TAG = { pad: 28, tilt: -3 } as const;
const STAMP_HEIGHT = 50;
const SMALLEST_AREA_UNIT = 8;
const DRAWING_HEIGHT = { min: 150, max: 330 } as const;
const DOT_BUDGET = 256;
const DOT_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000];

const GLYPH_EM: Record<string, number> = { '.': 0.3, ',': 0.3, ' ': 0.3, '1': 0.55, '%': 0.98, M: 1, K: 0.85 };

function focalSize(text: string, max: number, width: number = PANEL_WIDTH): number {
  const em = [...text].reduce((sum, ch) => sum + (GLYPH_EM[ch] ?? 0.68), 0);
  return Math.min(max, Math.floor(width / em));
}

function wrappedLines(text: string, charsPerLine: number): number {
  let count = 1;
  let used = 0;
  for (const word of text.split(' ')) {
    if (word.length > charsPerLine) return Infinity;
    const next = used === 0 ? word.length : used + 1 + word.length;
    if (next > charsPerLine) count++;
    used = next > charsPerLine ? word.length : next;
  }
  return count;
}

function quoteSize(text: string, height: number): number {
  for (let size = QUOTE.max; size > QUOTE.min; size -= 2) {
    const charsPerLine = Math.floor(PANEL_WIDTH / (size * QUOTE.glyphEm));
    if (wrappedLines(text, charsPerLine) * size * QUOTE.lineHeight <= height) return size;
  }
  return QUOTE.min;
}

function piecesThatFit(word: string): string[] {
  const pieces = [''];
  for (const ch of word) {
    const last = pieces.length - 1;
    if (titleEm(pieces[last]! + ch) > TITLE_EM) pieces.push(ch);
    else pieces[last] += ch;
  }
  return pieces;
}

function linesWithin(words: string[], limit: number): string[] {
  return words.reduce<string[]>((done, word) => {
    const joined = `${done.at(-1) ?? ''}${word}`;
    return done.length > 0 && titleEm(joined) <= limit ? [...done.slice(0, -1), joined] : [...done, word];
  }, []);
}

function hashtagLines(hashtag: string): string[] {
  const words = hashtagWords(hashtag).flatMap(piecesThatFit);
  let best = linesWithin(words, TITLE_EM);
  for (let limit = TITLE_EM; limit > 1; limit -= 0.25) {
    const tighter = linesWithin(words, limit);
    if (tighter.length > best.length) break;
    best = tighter;
  }
  return best;
}

function quoteHeight(headlineLines: number): number {
  const around = [
    headlineLines * HEADLINE.size * HEADLINE.lineHeight + CARD_GAP,
    FOOTER_HEIGHT + CARD_GAP,
    2 * (PADDING + PANEL.border + PANEL.padY + PANEL.gap),
    QUOTE.drawing + DETAIL_SIZE * LABEL.lineHeight,
  ];
  return CANVAS.height - around.reduce((sum, h) => sum + h, 0);
}

function lines(text: string, charsPerLine: number): number {
  return text === '' ? 0 : Math.ceil(text.length / charsPerLine);
}

function drawingHeight(texts: { headlineLines: number; bar: string; label: string }, focal: number): number {
  const bar = lines(texts.bar, BAR.charsPerLine);
  const blocks = [
    texts.headlineLines * HEADLINE.size * HEADLINE.lineHeight + CARD_GAP,
    bar > 0 ? bar * BAR.size * BAR.lineHeight + 2 * BAR.padY + CARD_GAP : 0,
    FOOTER_HEIGHT + CARD_GAP,
    2 * (PADDING + PANEL.border + PANEL.padY + PANEL.gap),
    focal + LABEL.gap + lines(texts.label, LABEL.charsPerLine) * LABEL.size * LABEL.lineHeight,
    DETAIL_SIZE * LABEL.lineHeight,
  ];
  const left = CANVAS.height - blocks.reduce((sum, h) => sum + h, 0);
  return Math.max(DRAWING_HEIGHT.min, Math.min(DRAWING_HEIGHT.max, Math.floor(left)));
}

function detail(text: string, color: string): Node {
  return el('div', {
    style: { display: 'flex', fontFamily: 'Label', fontSize: DETAIL_SIZE, fontWeight: 700, color },
    children: text,
  });
}

function row(children: Node[], style: Record<string, unknown> = {}): Node {
  return el('div', { style: { display: 'flex', alignItems: 'center', gap: 14, ...style }, children });
}

function largestCell(count: number, height: number, max: number): number {
  let cell = max;
  while (cell > 8 && Math.floor(PANEL_WIDTH / cell) * Math.floor(height / cell) < count) cell--;
  return cell;
}

function evenColumns(count: number, height: number, max: number): { columns: number; cell: number } {
  const options = Array.from({ length: count }, (_, i) => {
    const rows = Math.ceil(count / (i + 1));
    const cell = Math.floor(Math.min(max, PANEL_WIDTH / (i + 1), height / rows));
    return { columns: i + 1, cell, empty: rows * (i + 1) - count };
  });
  const largest = Math.max(...options.map((o) => o.cell));
  return options
    .filter((o) => o.cell >= largest * EVEN_ROWS_SHARE)
    .sort((a, b) => a.empty - b.empty || b.cell - a.cell || b.columns - a.columns)[0]!;
}

function shapeGrid(colors: string[], cell: number, fill: number, round: boolean, theme: Theme, width: number = PANEL_WIDTH): Node {
  const size = Math.round(cell * fill);
  return el('div', {
    style: { display: 'flex', flexWrap: 'wrap', gap: cell - size, width },
    children: colors.map((color) => shape(size, color, theme, round)),
  });
}

const TILE_SCALE: Record<string, number> = { K: 1e3, M: 1e6, B: 1e9 };

function tileCount(value: string): number {
  const m = value.match(/^([\d.,]+)([KMB]?)$/);
  return m ? Number(m[1]!.replace(/,/g, '')) * (TILE_SCALE[m[2]!] ?? 1) : NaN;
}

function attentionGraphic(schema: VisualSchema): CardGraphic | null {
  const tile = (label: string): string => schema.stat_tiles.find((t) => t.label === label)?.value ?? '';
  const [views, posts] = [tile('views'), tile('posts')];
  const many = tileCount(views) / tileCount(posts);
  if (!Number.isFinite(many) || many < 3) return null;
  return { kind: 'ratio', many, total: `${views} views`, base: `${posts} posts`, one: '1 post', unit: 'views' };
}

function areaOf(many: number, height: number, theme: Theme): Node | null {
  const unit = Math.sqrt((PANEL_WIDTH * height) / many);
  if (unit < SMALLEST_AREA_UNIT) return null;
  return el('div', {
    style: { display: 'flex', position: 'relative', width: PANEL_WIDTH, height },
    children: [
      shape(PANEL_WIDTH, theme.text, theme, false, height),
      el('div', {
        style: { position: 'absolute', right: 0, bottom: 0, width: unit, height: unit, backgroundColor: theme.hot },
      }),
    ],
  });
}

function drawing(schema: VisualSchema, theme: Theme, look: number, height: number, icon: string | undefined): Node[] {
  const { hot, text } = theme;
  const note = (words: string): Node => detail(words, text);
  const attention = schema.graphic?.kind === 'quote' && !icon ? attentionGraphic(schema) : null;
  const graphic = attention ?? schema.graphic ?? { kind: 'number' };
  switch (graphic.kind) {
    case 'ratio': {
      const step = DOT_STEPS.find((s) => graphic.many / s <= DOT_BUDGET) ?? DOT_STEPS[DOT_STEPS.length - 1]!;
      const dots = Math.min(DOT_BUDGET, Math.round(graphic.many / step));
      const area = look === 2 ? areaOf(graphic.many, height, theme) : null;
      const round = look !== 1 && !area;
      const legend = step > 1 && !area ? [note(`1 ${round ? 'dot' : 'square'} = ${step} ${graphic.unit}`)] : [];
      return [
        area ??
          shapeGrid([...Array<string>(dots).fill(text), hot], largestCell(dots + 1, height, 64), 0.73, round, theme),
        row(
          [note(`${graphic.total} / ${graphic.base}`), ...legend, row([shape(19, hot, theme, round), note(graphic.one)])],
          { justifyContent: 'space-between' },
        ),
      ];
    }
    case 'count': {
      const { part, whole } = graphic;
      const colors = [...Array<string>(part).fill(hot), ...Array<string>(whole - part).fill(text)];
      if (look === 2) {
        const slot = PANEL_WIDTH / whole;
        return [row(colors.map((c) => shape(slot * 0.72, c, theme, false, height)), { justifyContent: 'space-between', gap: 0 })];
      }
      const { columns, cell } = evenColumns(whole, height, 140);
      return [shapeGrid(colors, cell, 0.85, look === 1, theme, columns * cell)];
    }
    case 'contrast':
      return contrastDrawing(graphic, look, theme, height);
    case 'compare': {
      const smallerShare = Math.min(graphic.share, 1 / graphic.share);
      const room = PANEL_WIDTH - COMPARE_TEXT.caption - COMPARE_TEXT.focal - 3 * COMPARE_TEXT.gap;
      const larger = Math.min(height, room / (1 + Math.sqrt(smallerShare)));
      const focalSide = larger * Math.sqrt(Math.min(1, graphic.share));
      const otherSide = larger * Math.sqrt(Math.min(1, 1 / graphic.share));
      const round = look === 1;
      const caption = (value: string, words: string): Node =>
        el('div', {
          style: { display: 'flex', flexDirection: 'column', width: COMPARE_TEXT.caption, gap: 4 },
          children: [
            el('div', {
              style: { display: 'flex', fontFamily: 'Display', fontWeight: 900, fontSize: 44, color: text },
              children: value,
            }),
            note(words),
          ],
        });
      return [
        row(
          [
            row([shape(otherSide, text, theme, round), caption(graphic.other, graphic.otherLabel)]),
            row([shape(focalSide, hot, theme, round), note(schema.focal_number)]),
          ],
          { alignItems: 'flex-end', justifyContent: 'space-between', gap: COMPARE_TEXT.gap },
        ),
      ];
    }
    case 'quote':
    case 'number': {
      const figures = schema.stat_tiles.map((t) => `${t.value} ${t.label}`).join(' / ');
      const image = el('img', {
        src: icon,
        width: Math.min(ICON_SIZE, height),
        height: Math.min(ICON_SIZE, height),
        style: {
          objectFit: 'contain',
          ...(theme.text === PALETTE.ink ? {} : { backgroundColor: PALETTE.paper }),
        },
      });
      return [row([note(figures), ...(icon ? [image] : [])], { justifyContent: 'space-between', alignItems: 'flex-end' })];
    }
  }
}

export function buildCard(schema: VisualSchema, assets: CardAssets = {}): Node {
  assertCaps(schema);
  const mood = MOOD_STYLES[schema.mood_variant as Mood] ?? MOOD_STYLES.neutral;
  const kind = schema.graphic?.kind ?? 'number';
  const style = schema.style ?? { theme: 0, frame: 0, look: 0 };
  const theme: Theme =
    schema.mood_variant === 'risk'
      ? { ...PAPER_THEME, hot: mood.focal }
      : (THEMES[style.theme % THEMES.length] ?? PAPER_THEME);
  const look = style.look % LOOKS[kind];
  const onTag = kind === 'number' && look > 0;
  const headlineText = [schema.headline_1, schema.headline_2].filter(Boolean).join(' ');
  const titleLines = schema.hashtag ? hashtagLines(schema.hashtag) : [];
  const headlineLines = titleLines.length || lines(headlineText, HEADLINE.charsPerLine);
  const quote = schema.graphic?.kind === 'quote' ? (schema.takeaway ?? '') : '';
  const barText = quote ? '' : (schema.takeaway ?? schema.risk_bar ?? '');
  const label = schema.graphic?.kind === 'contrast' ? '' : (schema.focal_subline ?? '');
  const alone = (schema.graphic?.kind ?? 'number') === 'number' && !assets.icon;
  const quoteRoom = quoteHeight(headlineLines);
  const size = quote
    ? quoteSize(quote, quoteRoom)
    : focalSize(schema.focal_number, alone ? FOCAL_MAX_SIZE.alone : FOCAL_MAX_SIZE.drawn, PANEL_WIDTH - (onTag ? 4 * TAG.pad : 0));

  const headline = el('div', {
    style: {
      display: 'flex',
      fontFamily: 'Display',
      fontSize: HEADLINE.size,
      fontWeight: 900,
      color: theme.title,
      lineHeight: HEADLINE.lineHeight,
      ...(schema.hashtag ? { flexDirection: 'column' } : { textTransform: 'uppercase', textWrap: 'balance' }),
    },
    children: schema.hashtag
      ? titleLines.map((line) => el('div', { style: { display: 'flex', whiteSpace: 'nowrap' }, children: line }))
      : headlineText,
  });

  const stamp = el('div', {
    style: {
      display: 'flex',
      alignSelf: 'flex-start',
      padding: '6px 18px',
      border: `4px solid ${PALETTE.risk}`,
      color: PALETTE.risk,
      fontFamily: 'Label',
      fontSize: 24,
      fontWeight: 700,
      letterSpacing: 2,
      transform: 'rotate(-4deg)',
    },
    children: 'WARNING',
  });

  const focal = el('div', {
    style: {
      display: 'flex',
      fontFamily: 'Display',
      fontSize: size,
      fontWeight: 900,
      color: quote ? theme.text : !onTag ? theme.hot : look === 1 ? theme.onHot : theme.panel,
      lineHeight: quote ? QUOTE.lineHeight : 1,
      letterSpacing: quote ? -1 : -4,
      ...(onTag ? { padding: `${TAG.pad / 2}px ${TAG.pad}px`, backgroundColor: look === 1 ? theme.hot : theme.text } : {}),
      ...(onTag && look === 2 ? { alignSelf: 'flex-start', transform: `rotate(${TAG.tilt}deg)`, marginBottom: TAG.pad } : {}),
    },
    children: quote || schema.focal_number,
  });

  const subline = el('div', {
    style: {
      display: 'flex',
      fontFamily: 'Label',
      fontSize: LABEL.size,
      fontWeight: 700,
      color: theme.text,
      lineHeight: LABEL.lineHeight,
      textTransform: 'uppercase',
    },
    children: label,
  });

  const barLines = lines(barText, BAR.charsPerLine);
  const contrastRoom =
    CANVAS.height -
    2 * (PADDING + PANEL.border + PANEL.padY) -
    (headlineLines * HEADLINE.size * HEADLINE.lineHeight + CARD_GAP) -
    (barLines > 0 ? barLines * BAR.size * BAR.lineHeight + 2 * BAR.padY + CARD_GAP : 0) -
    (FOOTER_HEIGHT + CARD_GAP) -
    (mood.stamp ? STAMP_HEIGHT + PANEL.gap : 0);
  const height = quote
    ? QUOTE.drawing
    : kind === 'contrast'
      ? Math.floor(contrastRoom)
      : drawingHeight({ headlineLines, bar: barText, label }, size);
  const heading = [
    ...(mood.stamp ? [stamp] : []),
    ...(kind === 'contrast' ? [] : [focal]),
    ...(label ? [subline] : []),
  ];
  const panel = el('div', {
    style: {
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'space-between',
      flexGrow: 1,
      gap: PANEL.gap,
      padding: `${PANEL.padY}px ${PANEL.padX}px`,
      border: `${PANEL.border}px solid ${theme.text === PALETTE.ink ? PALETTE.ink : theme.title}`,
      backgroundColor: theme.panel,
      overflow: 'hidden',
    },
    children: [
      ...(heading.length > 0
        ? [el('div', { style: { display: 'flex', flexDirection: 'column', gap: LABEL.gap }, children: heading })]
        : []),
      ...drawing(schema, theme, look, height, assets.icon),
    ],
  });

  const bar = el('div', {
    style: {
      display: 'flex',
      padding: `${BAR.padY}px 36px`,
      backgroundColor: theme.barBg,
      color: theme.barText,
      fontFamily: 'Display',
      fontSize: BAR.size,
      fontWeight: 700,
      lineHeight: BAR.lineHeight,
      textWrap: 'balance',
    },
    children: barText,
  });

  // §6: DATA left, brand right, and the two must never overlap.
  const footer = el('div', {
    style: {
      display: 'flex',
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'flex-end',
      paddingLeft: FOOTER_PADDING - PADDING,
      paddingRight: FOOTER_PADDING - PADDING,
    },
    children: [
      el('div', {
        style: { fontFamily: 'Label', fontSize: 20, fontWeight: 400, color: theme.source },
        children: schema.footer_source,
      }),
      el('div', {
        style: { fontFamily: 'Label', fontSize: 20, fontWeight: 700, color: theme.brand },
        children: schema.brand_mark,
      }),
    ],
  });

  // Aged paper under everything, faint enough that the flat paper colour
  // still decides how the card reads. Drawn first and taken out of the flow.
  const texture = el('img', {
    src: assets.texture,
    width: CANVAS.width,
    height: CANVAS.height,
    style: {
      position: 'absolute',
      top: 0,
      left: 0,
      width: CANVAS.width,
      height: CANVAS.height,
      objectFit: 'cover',
      opacity: theme.texture,
    },
  });

  const parts = { headline: [headline], panel: [panel], bar: barText ? [bar] : [] };

  return el('div', {
    style: {
      width: CANVAS.width,
      height: CANVAS.height,
      display: 'flex',
      flexDirection: 'column',
      backgroundColor: theme.page,
      padding: PADDING,
      gap: CARD_GAP,
      position: 'relative',
    },
    children: [
      ...(assets.texture ? [texture] : []),
      ...(FRAMES[style.frame % FRAMES.length] ?? FRAMES[0]).flatMap((part) => parts[part]),
      footer,
    ],
  });
}
