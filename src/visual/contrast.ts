import { el, PANEL, PANEL_WIDTH, titleEm, type Node } from './nodes.js';
import type { Theme } from './palette.js';

const TYPE = { max: 150, stackedMax: 92, longTerm: 10, lineHeight: 1.1 } as const;
const PAD = 8;
const STRIKE = { overhang: 14, share: 0.11, min: 6, max: 16, top: 0.58 } as const;

interface Terms {
  is: string;
  not: string;
}

function termLines(term: string): string[] {
  const words = term.split(' ');
  if (words.length === 1 || term.length <= TYPE.longTerm) return [term];
  const splits = words.slice(1).map((_, i) => [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')]);
  const widest = (pair: string[]): number => Math.max(...pair.map(titleEm));
  return splits.sort((a, b) => widest(a) - widest(b))[0]!;
}

function sizeWithin(lines: string[]): number {
  const max = lines.length > 1 ? TYPE.stackedMax : TYPE.max;
  const widest = Math.max(...lines.map(titleEm));
  return Math.floor(Math.min(max, (PANEL_WIDTH - 2 * PANEL.padX) / widest));
}

function textLine(text: string, size: number, color: string): Node {
  return el('div', {
    style: {
      display: 'flex',
      fontFamily: 'Display',
      fontSize: size,
      fontWeight: 900,
      lineHeight: TYPE.lineHeight,
      letterSpacing: -2,
      whiteSpace: 'nowrap',
      color,
    },
    children: text,
  });
}

function stacked(children: Node[]): Node {
  return el('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }, children });
}

function plain(lines: string[], size: number, color: string): Node {
  return stacked(lines.map((text) => textLine(text, size, color)));
}

function struck(lines: string[], size: number, color: string, strike: string): Node {
  const bar = el('div', {
    style: {
      position: 'absolute',
      left: -STRIKE.overhang,
      right: -STRIKE.overhang,
      top: Math.round(size * STRIKE.top),
      height: Math.max(STRIKE.min, Math.min(STRIKE.max, Math.round(size * STRIKE.share))),
      backgroundColor: strike,
    },
  });
  return stacked(
    lines.map((text) =>
      el('div', { style: { display: 'flex', position: 'relative' }, children: [textLine(text, size, color), bar] }),
    ),
  );
}

function block(child: Node, style: Record<string, unknown>): Node {
  return el('div', {
    style: { display: 'flex', flexGrow: 1, alignItems: 'center', padding: `${PAD}px ${PANEL.padX}px`, ...style },
    children: child,
  });
}

export function contrastDrawing(terms: Terms, theme: Theme): Node[] {
  const [is, not] = [termLines(terms.is), termLines(terms.not)];
  const size = Math.min(sizeWithin(is), sizeWithin(not));
  return [
    block(plain(is, size, theme.onHot), { backgroundColor: theme.hot }),
    block(struck(not, size, theme.text, theme.hot), { border: `${PANEL.border}px solid ${theme.text}` }),
  ];
}
