import { CANVAS, PADDING, type Theme } from './palette.js';

export type Node = { type: string; props: Record<string, unknown> };

export const PANEL = { border: 5, padX: 48, padY: 40, gap: 24 } as const;
export const PANEL_WIDTH = CANVAS.width - 2 * (PADDING + PANEL.border + PANEL.padX);
const FAINT = 0.8;

export const el = (type: string, props: Record<string, unknown>): Node => ({ type, props });

export function shape(width: number, color: string, theme: Theme, round = false, height = width): Node {
  return el('div', {
    style: {
      display: 'flex',
      flexShrink: 0,
      width,
      height,
      borderRadius: round ? width : 0,
      backgroundColor: color,
      opacity: color === theme.text ? FAINT : 1,
    },
  });
}

export function titleEm(text: string): number {
  return [...text].reduce((sum, ch) => {
    if (/[MW]/.test(ch)) return sum + 1.08;
    if (/[mw%]/.test(ch)) return sum + 0.98;
    if (/[ijl.,'’!]/.test(ch)) return sum + 0.42;
    return sum + (/[\p{Ll}\d]/u.test(ch) ? 0.66 : 0.8);
  }, 0);
}
