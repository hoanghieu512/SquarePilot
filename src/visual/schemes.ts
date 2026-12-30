import { PALETTE } from './palette.js';

export interface Patch {
  fill: string;
  text: string;
}

export interface Scheme {
  ground: Patch;
  panel: Patch;
  other: Patch;
  accent: Patch;
}

const DEEP_GREEN = '#36583f';
const { paper, paperShadow: sand, ink, risk: red, burntOrange: orange, brandPurple: purple } = PALETTE;

const patch = (fill: string, text: string): Patch => ({ fill, text });

export const SCHEMES: readonly Scheme[] = [
  { ground: patch(orange, ink), panel: patch(paper, ink), other: patch(ink, paper), accent: patch(paper, ink) },
  { ground: patch(purple, paper), panel: patch(paper, purple), other: patch(ink, paper), accent: patch(sand, ink) },
  { ground: patch(sand, ink), panel: patch(red, paper), other: patch(ink, paper), accent: patch(red, paper) },
  { ground: patch(DEEP_GREEN, paper), panel: patch(sand, ink), other: patch(ink, paper), accent: patch(sand, ink) },
  { ground: patch(paper, ink), panel: patch(red, paper), other: patch(DEEP_GREEN, paper), accent: patch(red, paper) },
  { ground: patch(ink, paper), panel: patch(orange, ink), other: patch(sand, ink), accent: patch(orange, ink) },
  { ground: patch(red, paper), panel: patch(paper, ink), other: patch(ink, paper), accent: patch(sand, ink) },
];
