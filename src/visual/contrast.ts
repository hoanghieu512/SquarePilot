import { el, PANEL, PANEL_WIDTH, titleEm, type Node } from './nodes.js';
import type { Theme } from './palette.js';

const TYPE = { max: 150, stackedMax: 92, longTerm: 10, lineHeight: 1.1 } as const;
const PAD = { roomy: 34, tight: 8 } as const;
const TIGHT_BELOW = 600;
const STRIKE = { overhang: 14, share: 0.11, min: 6, max: 16, top: 0.58 } as const;
const STAMP = { scale: 0.88, lift: 50 } as const;
const CIRCLE = { share: 0.8, textShare: 0.88 } as const;
const CHECKBOX = { size: 120, gap: 36 } as const;
const REPEATED = ['not', 'not', 'not', 'is', 'not'] as const;
const SEESAW = { boxShare: 0.47, beam: 16, pivot: 110, tilt: 6 } as const;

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

function sizeWithin(lines: string[], width: number, height = Infinity): number {
  const max = lines.length > 1 ? TYPE.stackedMax : TYPE.max;
  const widest = Math.max(...lines.map(titleEm));
  return Math.floor(Math.min(max, width / widest, height / (lines.length * TYPE.lineHeight)));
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

function stacked(children: Node[], alignItems = 'flex-start'): Node {
  return el('div', { style: { display: 'flex', flexDirection: 'column', alignItems }, children });
}

function plain(lines: string[], size: number, color: string, align?: string): Node {
  return stacked(lines.map((text) => textLine(text, size, color)), align);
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

function box(style: Record<string, unknown>, children: Node[]): Node {
  return el('div', { style: { display: 'flex', ...style }, children });
}

function checkbox(checked: boolean, theme: Theme): Node {
  const path = checked ? 'M24 52 L44 72 L78 30' : 'M28 28 L72 72 M72 28 L28 72';
  return box(
    {
      flexShrink: 0,
      width: CHECKBOX.size,
      height: CHECKBOX.size,
      border: `8px solid ${checked ? theme.hot : theme.text}`,
      backgroundColor: checked ? theme.hot : 'transparent',
    },
    [
      el('svg', {
        width: CHECKBOX.size - 16,
        height: CHECKBOX.size - 16,
        viewBox: '0 0 100 100',
        children: el('path', {
          d: path,
          fill: 'none',
          stroke: checked ? theme.onHot : theme.text,
          'stroke-width': 13,
        }),
      }),
    ],
  );
}

export function contrastDrawing(terms: Terms, look: number, theme: Theme, height: number): Node[] {
  const [is, not] = [termLines(terms.is), termLines(terms.not)];
  const tight = height < TIGHT_BELOW;
  const padding = `${tight ? PAD.tight : PAD.roomy}px ${PANEL.padX}px`;
  const room = PANEL_WIDTH - 2 * PANEL.padX;
  const block = (child: Node, style: Record<string, unknown>): Node =>
    box({ alignItems: 'center', padding, ...style }, [child]);
  const stage = (children: Node[]): Node[] => [
    box({ position: 'relative', flexGrow: 1, width: PANEL_WIDTH, height, flexDirection: 'column' }, children),
  ];

  switch (look) {
    case 1:
      return [
        block(struck(not, sizeWithin(not, room), theme.panel, theme.hot), { flexGrow: 1, backgroundColor: theme.text }),
        block(plain(is, sizeWithin(is, room), theme.hot), { flexGrow: 1 }),
      ];
    case 2:
      return [
        block(struck(not, sizeWithin(not, room), theme.text, theme.hot), { flexGrow: 1 }),
        block(plain(is, Math.floor(sizeWithin(is, room) * STAMP.scale), theme.onHot), {
          alignSelf: 'flex-end',
          marginBottom: tight ? PAD.tight : STAMP.lift,
          backgroundColor: theme.hot,
          border: `${PANEL.border}px solid ${theme.text}`,
          transform: 'rotate(-5deg)',
        }),
      ];
    case 3:
      return stage([
        box(
          {
            position: 'absolute',
            left: -200,
            top: Math.round(height * 0.5),
            width: PANEL_WIDTH + 400,
            height,
            backgroundColor: theme.hot,
            transform: 'rotate(-5deg)',
          },
          [],
        ),
        box({ height: Math.round(height * 0.46), alignItems: 'flex-start' }, [
          struck(not, sizeWithin(not, room, height * 0.38), theme.text, theme.hot),
        ]),
        box({ flexGrow: 1, alignItems: 'flex-end', justifyContent: 'flex-end' }, [
          plain(is, sizeWithin(is, room, height * 0.36), theme.onHot, 'flex-end'),
        ]),
      ]);
    case 4: {
      const side = Math.round(height * CIRCLE.share);
      return stage([
        box({ height: height - side }, [
          struck(not, sizeWithin(not, room, (height - side) * 0.95), theme.text, theme.hot),
        ]),
        box(
          {
            alignSelf: 'flex-end',
            alignItems: 'center',
            justifyContent: 'center',
            width: side,
            height: side,
            borderRadius: side,
            backgroundColor: theme.hot,
          },
          [plain(is, sizeWithin(is, side * CIRCLE.textShare), theme.onHot, 'center')],
        ),
      ]);
    }
    case 5: {
      const width = PANEL_WIDTH - CHECKBOX.size - CHECKBOX.gap;
      const line = (checked: boolean, term: string[]): Node =>
        box({ flexGrow: 1, alignItems: 'center', gap: CHECKBOX.gap }, [
          checkbox(checked, theme),
          checked
            ? plain(term, sizeWithin(term, width), theme.hot)
            : struck(term, sizeWithin(term, width), theme.text, theme.hot),
        ]);
      return [
        line(false, not),
        box({ height: PANEL.border, width: PANEL_WIDTH, backgroundColor: theme.text }, []),
        line(true, is),
      ];
    }
    case 6: {
      const rowHeight = height / REPEATED.length;
      const size = Math.min(sizeWithin([terms.is], room), sizeWithin([terms.not], room), Math.floor(rowHeight * 0.72));
      return stage(
        REPEATED.map((side) =>
          side === 'is'
            ? box({ height: rowHeight, alignItems: 'center', paddingLeft: PANEL.padX, backgroundColor: theme.hot }, [
                plain([terms.is], size, theme.onHot),
              ])
            : box({ height: rowHeight, alignItems: 'center', paddingLeft: PANEL.padX, opacity: 0.5 }, [
                struck([terms.not], size, theme.text, theme.text),
              ]),
        ),
      );
    }
    case 7: {
      const width = Math.round(PANEL_WIDTH * SEESAW.boxShare);
      const inner = width - 48;
      const weight = (child: Node, style: Record<string, unknown>): Node =>
        box({ width, alignItems: 'center', justifyContent: 'center', border: `${PANEL.border}px solid ${theme.text}`, ...style }, [
          child,
        ]);
      const boxHeight = height - SEESAW.pivot - SEESAW.beam - 110;
      return stage([
        box({ flexDirection: 'column', marginTop: 60, transform: `rotate(${SEESAW.tilt}deg)` }, [
          box({ height: boxHeight, justifyContent: 'space-between', alignItems: 'flex-end' }, [
            weight(struck(not, sizeWithin(not, inner), theme.text, theme.hot), { height: Math.round(boxHeight * 0.6) }),
            weight(plain(is, sizeWithin(is, inner), theme.onHot, 'center'), { height: boxHeight, backgroundColor: theme.hot }),
          ]),
          box({ height: SEESAW.beam, width: PANEL_WIDTH, backgroundColor: theme.text }, []),
        ]),
        el('svg', {
          width: SEESAW.pivot * 1.4,
          height: SEESAW.pivot,
          viewBox: '0 0 140 100',
          style: { marginLeft: PANEL_WIDTH / 2 - SEESAW.pivot * 0.7 },
          children: el('path', { d: 'M70 0 L140 100 L0 100 Z', fill: theme.text }),
        }),
      ]);
    }
    default: {
      const size = Math.min(sizeWithin(is, room), sizeWithin(not, room));
      return [
        block(plain(is, size, theme.onHot), { flexGrow: 1, backgroundColor: theme.hot }),
        block(struck(not, size, theme.text, theme.hot), { flexGrow: 1, border: `${PANEL.border}px solid ${theme.text}` }),
      ];
    }
  }
}
