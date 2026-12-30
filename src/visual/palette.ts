/**
 * Palette from §3 of visual-guidelines-retro-vintage.md, verbatim.
 *
 * Not re-picked, not "improved". The hand-written pipeline has been shipping
 * these exact values since May, so a post rendered here has to sit beside one
 * rendered there without looking like a different account.
 */
export const PALETTE = {
  paper: '#efe0b3',
  paperShadow: '#d6bd82',
  ink: '#2b2118',
  risk: '#a33a2e',
  burntOrange: '#c76b2a',
  brandPurple: '#6b3fa0',
  green: '#4f7c57',
  grayBrown: '#6f6254',
} as const;

export type Mood = 'risk' | 'neutral';

/**
 * §6.5: the two moods differ in exactly three things. Everything else - palette,
 * typography, layout - stays identical, which is what keeps the two variants
 * recognisably one style rather than two.
 */
export interface MoodStyle {
  /** Colour of the focal number. */
  focal: string;
  /** Background of the bottom bar. */
  barBg: string;
  /** Text colour inside the bottom bar. */
  barText: string;
  /** Risk mode stamps a tilted warning; neutral does not. */
  stamp: boolean;
}

export const MOOD_STYLES: Record<Mood, MoodStyle> = {
  risk: {
    focal: PALETTE.risk,
    barBg: PALETTE.ink,
    barText: PALETTE.paper,
    stamp: true,
  },
  neutral: {
    focal: PALETTE.burntOrange,
    barBg: PALETTE.paperShadow,
    barText: PALETTE.ink,
    stamp: false,
  },
};

export const CANVAS = { width: 1080, height: 1350 } as const;

/** §6: minimum 40px each side, and the two footer lines must not overlap. */
export const PADDING = 64;
export const FOOTER_PADDING = 48;

export interface Theme {
  page: string;
  title: string;
  panel: string;
  text: string;
  hot: string;
  onHot: string;
  barBg: string;
  barText: string;
  source: string;
  brand: string;
  texture: number;
}

const DEEP_GREEN = '#36583f';
const LIGHT_INK = '#3b2e22';

const ON_PAPER = { panel: PALETTE.paper, text: PALETTE.ink, onHot: PALETTE.paper } as const;
const INK_BAR = { barBg: PALETTE.ink, barText: PALETTE.paper } as const;

export const PAPER_THEME: Theme = {
  ...ON_PAPER,
  ...INK_BAR,
  page: PALETTE.paper,
  title: PALETTE.ink,
  panel: PALETTE.paperShadow,
  hot: PALETTE.burntOrange,
  source: PALETTE.grayBrown,
  brand: PALETTE.brandPurple,
  texture: 0.55,
};

export const THEMES: readonly Theme[] = [
  PAPER_THEME,
  {
    ...ON_PAPER,
    ...INK_BAR,
    page: PALETTE.burntOrange,
    title: PALETTE.ink,
    hot: PALETTE.burntOrange,
    source: PALETTE.ink,
    brand: PALETTE.ink,
    texture: 0.1,
  },
  {
    page: PALETTE.ink,
    title: PALETTE.paper,
    panel: LIGHT_INK,
    text: PALETTE.paper,
    hot: PALETTE.burntOrange,
    onHot: PALETTE.ink,
    barBg: PALETTE.paper,
    barText: PALETTE.ink,
    source: PALETTE.paperShadow,
    brand: PALETTE.paperShadow,
    texture: 0.05,
  },
  {
    ...PAPER_THEME,
    panel: PALETTE.burntOrange,
    hot: PALETTE.paper,
    onHot: PALETTE.ink,
  },
  {
    ...ON_PAPER,
    ...INK_BAR,
    page: DEEP_GREEN,
    title: PALETTE.paper,
    hot: DEEP_GREEN,
    source: PALETTE.paper,
    brand: PALETTE.paper,
    texture: 0.08,
  },
  {
    page: PALETTE.paperShadow,
    title: PALETTE.ink,
    panel: PALETTE.ink,
    text: PALETTE.paper,
    hot: PALETTE.burntOrange,
    onHot: PALETTE.ink,
    barBg: PALETTE.burntOrange,
    barText: PALETTE.ink,
    source: PALETTE.ink,
    brand: PALETTE.ink,
    texture: 0.2,
  },
  {
    ...ON_PAPER,
    ...INK_BAR,
    page: PALETTE.brandPurple,
    title: PALETTE.paper,
    hot: PALETTE.brandPurple,
    source: PALETTE.paper,
    brand: PALETTE.paper,
    texture: 0.08,
  },
];
