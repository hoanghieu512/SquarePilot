import fs from 'node:fs';
import path from 'node:path';
import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import { assertCaps, buildCard } from './layout.js';
import { posterSvg } from './poster.js';
import { CANVAS } from './palette.js';
import { loadFonts } from './fonts.js';
import type { VisualSchema } from '../compose/data-gate.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('visual');

/** Square rejects uploads over 1MB. */
export const MAX_BYTES = 1_000_000;

export interface RenderResult {
  png: Buffer;
  bytes: number;
  width: number;
  height: number;
}

export class RenderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RenderError';
  }
}

/**
 * An image asset (lens icon, paper texture) as a data URL, or nothing. A
 * missing file draws the card without it rather than failing: there is no
 * post without a card, and both are decoration.
 */
export function loadIcon(file: string | undefined): string | undefined {
  if (!file) return undefined;
  if (!fs.existsSync(file)) {
    logger.warn(`Image not found, drawing the card without it: ${file}`);
    return undefined;
  }
  const mime = /\.jpe?g$/i.test(file) ? 'image/jpeg' : 'image/png';
  return `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
}

function warningSvg(schema: VisualSchema): Promise<string> {
  const assets = { icon: loadIcon(schema.icon), texture: loadIcon(schema.texture) };
  return satori(buildCard(schema, assets) as never, {
    width: CANVAS.width,
    height: CANVAS.height,
    fonts: loadFonts(),
  });
}

/**
 * Schema to PNG, with no model in the loop.
 *
 * An image model cannot be trusted with the text: every number on the card has
 * to match the post exactly, and the Vietnamese diacritics on the sibling
 * pipeline would come out mangled. The model's only job upstream is to fill the
 * schema; the drawing is deterministic. Generated art enters only as assets
 * made once and kept in the vault: lens icons and the paper texture.
 */
export async function renderVisual(schema: VisualSchema): Promise<RenderResult> {
  assertCaps(schema);
  const svg = schema.mood_variant === 'risk' ? await warningSvg(schema) : posterSvg(schema);

  const png = new Resvg(svg, {
    fitTo: { mode: 'width', value: CANVAS.width },
    font: { loadSystemFonts: false },
  })
    .render()
    .asPng();

  if (png.byteLength > MAX_BYTES) {
    throw new RenderError(
      `Rendered PNG is ${(png.byteLength / 1024).toFixed(0)} KB, over the ${MAX_BYTES / 1024} KB upload limit`,
    );
  }

  logger.debug(`Rendered ${schema.visual_type}`, { bytes: png.byteLength });
  return { png, bytes: png.byteLength, width: CANVAS.width, height: CANVAS.height };
}

export async function renderToFile(schema: VisualSchema, filePath: string): Promise<RenderResult> {
  const result = await renderVisual(schema);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, result.png);
  logger.info(`Wrote ${filePath} (${(result.bytes / 1024).toFixed(0)} KB)`);
  return result;
}
