import opentype, { type Font, type PathCommand } from '@shuding/opentype.js';
import { loadFonts, type LoadedFont } from './fonts.js';

export type Face = 'black' | 'bold' | 'mono';

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Lettering {
  text: string;
  commands: PathCommand[];
  box: Box;
  advance: number;
}

const FACES: Record<Face, { name: string; weight: number }> = {
  black: { name: 'Display', weight: 900 },
  bold: { name: 'Display', weight: 700 },
  mono: { name: 'Label', weight: 700 },
};
const REFERENCE_SIZE = 1000;
const CURVE_STEPS = 12;

const parsed = new WeakMap<Buffer, Font>();

function parse(font: LoadedFont): Font {
  const known = parsed.get(font.data);
  if (known) return known;
  const { buffer, byteOffset, byteLength } = font.data;
  const made = opentype.parse(buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer);
  parsed.set(font.data, made);
  return made;
}

function fontsFor(face: Face): Font[] {
  const { name, weight } = FACES[face];
  return loadFonts()
    .filter((f) => f.weight === weight && (f.name === name || f.name === `${name}Fallback`))
    .map(parse);
}

function runs(text: string, fonts: Font[]): { font: Font; text: string }[] {
  const out: { font: Font; text: string }[] = [];
  for (const ch of text) {
    const font = fonts.find((f) => f.charToGlyphIndex(ch) !== 0) ?? fonts[0]!;
    const last = out.at(-1);
    if (last?.font === font) last.text += ch;
    else out.push({ font, text: ch });
  }
  return out;
}

type Point = [number, number];

function pointsOf(commands: PathCommand[]): Point[] {
  const points: Point[] = [];
  let [x, y] = [0, 0];
  for (const c of commands) {
    if (c.type === 'Z') continue;
    for (let i = 1; i <= CURVE_STEPS && (c.type === 'C' || c.type === 'Q'); i++) {
      const u = i / CURVE_STEPS;
      const v = 1 - u;
      if (c.type === 'C') {
        points.push([
          v ** 3 * x + 3 * v * v * u * c.x1 + 3 * v * u * u * c.x2 + u ** 3 * c.x,
          v ** 3 * y + 3 * v * v * u * c.y1 + 3 * v * u * u * c.y2 + u ** 3 * c.y,
        ]);
      } else {
        points.push([v * v * x + 2 * v * u * c.x1 + u * u * c.x, v * v * y + 2 * v * u * c.y1 + u * u * c.y]);
      }
    }
    points.push([c.x, c.y]);
    [x, y] = [c.x, c.y];
  }
  return points;
}

function boxOf(commands: PathCommand[]): Box {
  const box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const [x, y] of pointsOf(commands)) {
    box.left = Math.min(box.left, x);
    box.right = Math.max(box.right, x);
    box.top = Math.min(box.top, y);
    box.bottom = Math.max(box.bottom, y);
  }
  return Number.isFinite(box.left) ? box : { left: 0, top: 0, right: 0, bottom: 0 };
}

export function letter(text: string, face: Face, size: number): Lettering {
  let advance = 0;
  const commands: PathCommand[] = [];
  for (const run of runs(text, fontsFor(face))) {
    for (const command of run.font.getPath(run.text, advance, 0, size).commands) commands.push(command);
    advance += run.font.getAdvanceWidth(run.text, size);
  }
  return { text, commands, box: boxOf(commands), advance };
}

export const widthOf = (text: string, face: Face, size: number): number =>
  runs(text, fontsFor(face)).reduce((sum, run) => sum + run.font.getAdvanceWidth(run.text, size), 0);

export function fitted(text: string, face: Face, width: number, height = Infinity): Lettering {
  const { box } = letter(text, face, REFERENCE_SIZE);
  const scale = Math.min(width / (box.right - box.left), height / (box.bottom - box.top));
  return letter(text, face, REFERENCE_SIZE * scale);
}

function mapped(shape: Lettering, move: (x: number, y: number) => Point): Lettering {
  const commands = shape.commands.map((c): PathCommand => {
    if (c.type === 'Z') return c;
    const [x, y] = move(c.x, c.y);
    if (c.type === 'M' || c.type === 'L') return { type: c.type, x, y };
    const [x1, y1] = move(c.x1, c.y1);
    if (c.type === 'Q') return { type: 'Q', x, y, x1, y1 };
    const [x2, y2] = move(c.x2, c.y2);
    return { type: 'C', x, y, x1, y1, x2, y2 };
  });
  return { ...shape, commands, box: boxOf(commands) };
}

export const shifted = (shape: Lettering, dx: number, dy: number): Lettering =>
  mapped(shape, (x, y) => [x + dx, y + dy]);

export const stretched = (shape: Lettering, factor: number): Lettering => mapped(shape, (x, y) => [x, y * factor]);

export function turned(shape: Lettering, degrees: number): Lettering {
  const angle = (-degrees * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return mapped(shape, (x, y) => [x * cos - y * sin, x * sin + y * cos]);
}

export const inkAt = (shape: Lettering, left: number, top: number): Lettering =>
  shifted(shape, left - shape.box.left, top - shape.box.top);

export const touches = (shape: Lettering, box: Box): boolean =>
  pointsOf(shape.commands).some(([x, y]) => x > box.left && x < box.right && y > box.top && y < box.bottom);

const at = (n: number): string => String(Math.round(n * 10) / 10);

export function pathData(shape: Lettering): string {
  return shape.commands
    .map((c) => {
      if (c.type === 'Z') return 'Z';
      const end = `${at(c.x)} ${at(c.y)}`;
      if (c.type === 'C') return `C${at(c.x1)} ${at(c.y1)} ${at(c.x2)} ${at(c.y2)} ${end}`;
      return c.type === 'Q' ? `Q${at(c.x1)} ${at(c.y1)} ${end}` : `${c.type}${end}`;
    })
    .join('');
}
