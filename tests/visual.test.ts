import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import satori from 'satori';
import { LayoutError, LOOKS, VISUAL_TYPES, assertCaps, buildCard } from '../src/visual/layout.js';
import { MAX_BYTES, loadIcon, renderVisual } from '../src/visual/render.js';
import { CANVAS, MOOD_STYLES, PALETTE, THEMES } from '../src/visual/palette.js';
import { fontDir, loadFonts } from '../src/visual/fonts.js';
import { CAPS, type VisualSchema } from '../src/compose/data-gate.js';

function schema(over: Partial<VisualSchema> = {}): VisualSchema {
  return {
    visual_type: 'macro_card',
    mood_variant: 'neutral',
    top_label: 'MACRO CARD',
    headline_1: 'US JOBLESS CLAIMS',
    headline_2: 'FALL TO 206,000',
    focal_number: '206,000',
    focal_subline: 'LOWEST SINCE MARCH',
    stat_tiles: [
      { label: 'views', value: '137.3K' },
      { label: 'posts', value: '1.9K' },
    ],
    risk_bar: 'THE DATE IS FIXED.',
    footer_source: 'DATA: Binance Square · 2026-09-30',
    brand_mark: '@lavopavden · exploits / tokenomics',
    ...over,
  };
}

const CONTRAST_LOOKS = Array.from({ length: LOOKS.contrast }, (_, i) => i);

describe('fonts', () => {
  it('loads a serif and a mono that satori can actually parse', () => {
    // Measured 2026-09-30: every font in /System/Library/Fonts proper throws
    // during parsing, including the SFNSMono the notes recommend for PIL.
    const fonts = loadFonts();
    expect(fonts.map((f) => f.name)).toContain('Display');
    expect(fonts.map((f) => f.name)).toContain('Label');
    for (const f of fonts) expect(f.data.byteLength).toBeGreaterThan(10_000);
  });

  it('falls back to the system faces when a named set is not downloaded', () => {
    // The Fontshare files live outside the repository (their licence forbids
    // redistribution), so a machine without them must still draw a card.
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-fonts-'));
    const fallback = loadFonts({ set: 'zodiak-azeret', dir: empty });
    const system = loadFonts({ set: 'system' });
    expect(fallback.map((f) => f.data.byteLength)).toEqual(system.map((f) => f.data.byteLength));
  });

  it('loads a downloaded set with the system faces behind it for missing glyphs', () => {
    // Stand-in files under the set's paths; the real ones may not be copied
    // anywhere public, so no test depends on them.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-fonts-'));
    const georgia = '/System/Library/Fonts/Supplemental/Georgia.ttf';
    if (!fs.existsSync(georgia)) return;
    for (const rel of [
      'zodiak/Zodiak_Complete/Fonts/OTF/Zodiak-Black.otf',
      'zodiak/Zodiak_Complete/Fonts/OTF/Zodiak-Bold.otf',
      'azeret-mono/AzeretMono_Complete/Fonts/OTF/AzeretMono-Bold.otf',
      'azeret-mono/AzeretMono_Complete/Fonts/OTF/AzeretMono-Regular.otf',
    ]) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.copyFileSync(georgia, path.join(dir, rel));
    }
    const names = loadFonts({ set: 'zodiak-azeret', dir }).map((f) => `${f.name}${f.weight}`);
    expect(names).toEqual([
      'Display900', 'Display700', 'Label700', 'Label400',
      'DisplayFallback900', 'DisplayFallback700', 'LabelFallback700', 'LabelFallback400',
    ]);
  });

  it('refuses a set name it does not know', () => {
    expect(() => loadFonts({ set: 'comic-sans' })).toThrow(/Unknown font set "comic-sans"/);
  });

  it('reads the set and folder from the environment', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-fonts-'));
    expect(fontDir({ SQUAREPILOT_FONT_DIR: empty })).toBe(empty);
    expect(() => loadFonts({}, { SQUAREPILOT_FONT_SET: 'nope', SQUAREPILOT_FONT_DIR: empty })).toThrow(/Unknown font set/);
  });
});

describe('assertCaps', () => {
  it('accepts content within the §5 caps', () => {
    expect(() => assertCaps(schema())).not.toThrow();
  });

  it('refuses an over-long headline instead of shrinking the type', () => {
    const long = 'A'.repeat(CAPS.headline_line + 1);
    expect(() => assertCaps(schema({ headline_1: long }))).toThrow(LayoutError);
    expect(() => assertCaps(schema({ headline_1: long }))).toThrow(/do not shrink the type/i);
  });

  it('refuses an over-long focal number', () => {
    expect(() => assertCaps(schema({ focal_number: '1'.repeat(CAPS.focal_number + 1) }))).toThrow(
      /focal_number/,
    );
  });

  it('refuses an over-long subline', () => {
    expect(() => assertCaps(schema({ focal_subline: 'X'.repeat(CAPS.focal_subline + 1) }))).toThrow(
      /focal_subline/,
    );
  });

  it('refuses a stat value that will not fit its tile', () => {
    expect(() =>
      assertCaps(schema({ stat_tiles: [{ label: 'views', value: '9'.repeat(CAPS.stat_value + 1) }] })),
    ).toThrow(/stat_tiles\[0\]/);
  });

  it('refuses more tiles than the row holds', () => {
    const five = Array.from({ length: 5 }, (_, i) => ({ label: `l${i}`, value: '1' }));
    expect(() => assertCaps(schema({ stat_tiles: five }))).toThrow(/layout holds 4/);
  });

  it('reports every violation at once, not just the first', () => {
    try {
      assertCaps(
        schema({
          headline_1: 'A'.repeat(40),
          focal_number: '1'.repeat(20),
        }),
      );
      expect.unreachable('should have thrown');
    } catch (err) {
      const msg = (err as Error).message;
      expect(msg).toContain('headline_1');
      expect(msg).toContain('focal_number');
    }
  });
});

describe('buildCard', () => {
  it('uses the palette from the guidelines, not invented colours', () => {
    const json = JSON.stringify(buildCard(schema()));
    expect(json).toContain(PALETTE.paper);
    expect(json).toContain(PALETTE.ink);
  });

  it('stamps a warning in risk mode and not in neutral', () => {
    expect(JSON.stringify(buildCard(schema({ mood_variant: 'risk' })))).toContain('WARNING');
    expect(JSON.stringify(buildCard(schema({ mood_variant: 'neutral' })))).not.toContain('WARNING');
  });

  it('colours the focal number by mood', () => {
    expect(JSON.stringify(buildCard(schema({ mood_variant: 'risk' })))).toContain(MOOD_STYLES.risk.focal);
    expect(JSON.stringify(buildCard(schema({ mood_variant: 'neutral' })))).toContain(
      MOOD_STYLES.neutral.focal,
    );
  });

  it('keeps the two moods otherwise identical, so they read as one style', () => {
    // §6.5: only the label wording, the stamp and the bar mood may differ.
    const risk = JSON.stringify(buildCard(schema({ mood_variant: 'risk' })));
    const neutral = JSON.stringify(buildCard(schema({ mood_variant: 'neutral' })));
    expect(risk).toContain(PALETTE.paper);
    expect(neutral).toContain(PALETTE.paper);
    expect(Math.abs(risk.length - neutral.length)).toBeLessThan(900);
  });

  it('puts the source left and the brand right in the footer', () => {
    const json = JSON.stringify(buildCard(schema()));
    expect(json.indexOf('DATA: Binance Square')).toBeLessThan(json.indexOf('@lavopavden'));
  });

  it('omits the bottom bar when there is no line for it', () => {
    expect(JSON.stringify(buildCard(schema({ risk_bar: undefined })))).not.toContain('THE DATE IS FIXED');
  });
});

describe('the focal panel', () => {
  type N = { type: string; props: { children?: unknown; src?: string } };
  function nodes(root: unknown): N[] {
    const out: N[] = [];
    const walk = (n: unknown): void => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) return n.forEach(walk);
      const node = n as N;
      out.push(node);
      walk(node.props?.children);
    };
    walk(root);
    return out;
  }
  const ICON = 'data:image/png;base64,AAAA';

  it('draws the lens icon when the number stands alone', () => {
    const imgs = nodes(buildCard(schema(), { icon: ICON })).filter((n) => n.type === 'img');
    expect(imgs.map((n) => n.props.src)).toEqual([ICON]);
  });

  it('leaves the icon out when a drawing takes its place, or when there is none', () => {
    const counted = schema({ focal_number: '9 of 11', graphic: { kind: 'count', part: 9, whole: 11 } });
    expect(nodes(buildCard(counted, { icon: ICON })).some((n) => n.type === 'img')).toBe(false);
    expect(nodes(buildCard(schema())).some((n) => n.type === 'img')).toBe(false);
  });

  it('lays the paper texture under everything, out of the flow, only when there is one', () => {
    const TEX = 'data:image/jpeg;base64,BBBB';
    const card = buildCard(schema(), { texture: TEX }) as unknown as { props: { children: N[] } };
    const first = card.props.children[0] as unknown as { type: string; props: { src: string; style: Record<string, unknown> } };
    expect(first.type).toBe('img');
    expect(first.props.src).toBe(TEX);
    expect(first.props.style.position).toBe('absolute');
    expect(nodes(buildCard(schema())).some((n) => n.type === 'img')).toBe(false);
  });

  it('puts the line that says what the number is under it', () => {
    const texts = nodes(buildCard(schema({ focal_subline: 'views across 2,344 posts' }))).map((n) => n.props.children);
    expect(texts).toContain('views across 2,344 posts');
  });

  it('accepts a 40-character line and refuses a longer one', () => {
    expect(() => buildCard(schema({ focal_subline: 'x'.repeat(40) }))).not.toThrow();
    expect(() => buildCard(schema({ focal_subline: 'x'.repeat(41) }))).toThrow(/focal_subline is 41 chars, cap is 40/);
  });

  it('renders a card with an icon and a two-line caption within the upload limit', async () => {
    // A real 1x1 PNG, so satori decodes an actual image.
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const out = await renderVisual(
      schema({ focal_subline: 'wallets holding through the drawdown', icon: undefined }),
    );
    expect(out.bytes).toBeLessThan(MAX_BYTES);
    expect(loadIcon(undefined)).toBeUndefined();
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sp-icon-')), 'icon.png');
    fs.writeFileSync(file, Buffer.from(png, 'base64'));
    expect(loadIcon(file)).toBe(`data:image/png;base64,${png}`);
    expect(loadIcon('/nope/missing.png')).toBeUndefined();
    const jpg = file.replace(/\.png$/, '.jpg');
    fs.copyFileSync(file, jpg);
    expect(loadIcon(jpg)!.startsWith('data:image/jpeg;base64,')).toBe(true);
    const withIcon = await renderVisual(schema({ focal_subline: 'views across 2,344 posts', icon: file }));
    expect(withIcon.bytes).toBeLessThan(MAX_BYTES);
  });
});

describe('the drawing', () => {
  type N = { props: { children?: unknown; style?: Record<string, unknown> } };
  function filled(root: unknown, color: string): N[] {
    const out: N[] = [];
    const walk = (n: unknown): void => {
      if (Array.isArray(n)) return n.forEach(walk);
      if (!n || typeof n !== 'object') return;
      const node = n as N;
      if (node.props?.style?.backgroundColor === color && node.props.style.width) out.push(node);
      walk(node.props?.children);
    };
    walk(root);
    return out;
  }
  const ratio = (many: number, unit = 'views') =>
    schema({
      risk_bar: undefined,
      graphic: { kind: 'ratio', many, total: '61,244 views', base: '241 posts', one: '1 post', unit },
    });

  it('draws one dot per unit of a ratio, and one for the base', () => {
    const card = buildCard(ratio(254));
    expect(filled(card, PALETTE.ink)).toHaveLength(254);
    expect(JSON.stringify(card)).toContain('61,244 views / 241 posts');
    expect(JSON.stringify(card)).toContain('1 post');
    expect(JSON.stringify(card)).not.toContain('1 dot =');
  });

  it('lets a dot stand for more when the ratio is large, and says so', () => {
    const card = buildCard(ratio(1200));
    expect(filled(card, PALETTE.ink)).toHaveLength(240);
    expect(JSON.stringify(card)).toContain('1 dot = 5 views');
  });

  it.each(CONTRAST_LOOKS)('sets the two terms of a contrast against each other, with no number, in look %i', (look) => {
    const card = JSON.stringify(buildCard(schema({ graphic: { kind: 'contrast', is: 'Markdown', not: 'Exit' }, style: { theme: 0, frame: 0, look } })));
    expect(card).toContain('"Markdown"');
    expect(card).toContain('"Exit"');
    expect(card).not.toContain(`"${schema().focal_number}"`);
  });

  it('refuses a contrast term too long for its line', () => {
    const graphic = { kind: 'contrast', is: 'M'.repeat(19), not: 'Exit' } as const;
    expect(() => buildCard(schema({ graphic }))).toThrow(LayoutError);
  });

  it('fills as many squares as the count says', () => {
    const card = buildCard(schema({ risk_bar: undefined, graphic: { kind: 'count', part: 9, whole: 11 } }));
    expect(filled(card, PALETTE.burntOrange)).toHaveLength(9);
    expect(filled(card, PALETTE.ink)).toHaveLength(2);
  });

  type Box = { text: string; top: number; bottom: number; left: number; right: number; width: number };
  async function laidOut(card: unknown): Promise<Box[]> {
    const boxes: Box[] = [];
    await satori(card as never, {
      width: CANVAS.width,
      height: CANVAS.height,
      fonts: loadFonts(),
      onNodeDetected: (n) =>
        boxes.push({
          text: String(n.textContent ?? ''),
          top: n.top,
          bottom: n.top + n.height,
          left: n.left,
          right: n.left + n.width,
          width: n.width,
        }),
    });
    return boxes;
  }

  it.each([
    [10, [5, 5]],
    [11, [6, 5]],
    [12, [6, 6]],
    [8, [4, 4]],
    [9, [3, 3, 3]],
    [7, [7]],
    [5, [5]],
  ])('sets %i squares in even rows', async (whole, rows) => {
    const card = buildCard(schema({ risk_bar: undefined, takeaway: 'Loud.', graphic: { kind: 'count', part: whole - 1, whole } }));
    const side = Number(filled(card, PALETTE.ink)[0]!.props.style!.width);
    const squares = (await laidOut(card)).filter((b) => b.width === side && b.bottom - b.top === side);
    const tops = [...new Set(squares.map((b) => b.top))].sort((a, b) => a - b);
    expect(tops.map((top) => squares.filter((b) => b.top === top).length)).toEqual(rows);
  });

  it.each([
    ['#CubaToRespondMilitarilyToUSStrikes', 2],
    ['#WarrenBuffettDiesAt96', 1],
    ['#CanadaAndUSLaunchOperationNiagaraAgainstApprovalPhishing', 3],
    ['#SaudiLedCoalitionSaysHouthisAttackedTransformerAtJeddahSubstation', 4],
    ['#MMMMMMMMWWWWWWWWMMMMMMMMWWWWWWWW', 3],
  ])('titles the card with the whole hashtag %s, inside the card', async (hashtag, count) => {
    const card = buildCard(
      schema({ hashtag, risk_bar: undefined, takeaway: 'x '.repeat(44).trim(), focal_number: '9 of 10', graphic: { kind: 'count', part: 9, whole: 10 } }),
    );
    expect(JSON.stringify(card)).not.toContain('US JOBLESS CLAIMS');
    const boxes = await laidOut(card);
    const titles = boxes.filter((b) => b.text !== '' && hashtag.includes(b.text) && b.bottom <= 64 + count * 63 + 1);
    const byTop = [...new Map(titles.map((b) => [b.top, b])).values()];
    expect(byTop.map((b) => b.text).join('')).toBe(hashtag);
    expect(byTop).toHaveLength(count);
    for (const b of boxes) expect(b.right).toBeLessThanOrEqual(CANVAS.width);
    for (const b of byTop) expect(b.right).toBeLessThanOrEqual(CANVAS.width - 64 + 1);
    expect(boxes.find((b) => b.text.startsWith('DATA:'))!.bottom).toBeLessThanOrEqual(CANVAS.height - 64 + 1);
  }, 60_000);

  it.each([0.0093, 0.5, 3, 200])('draws two amounts to one scale by area (share %s)', (share) => {
    const card = buildCard(
      schema({ risk_bar: undefined, graphic: { kind: 'compare', other: '$200B', otherLabel: 'disappeared', share } }),
    );
    const side = (color: string) => Number(filled(card, color)[0]!.props.style!.width);
    expect((side(PALETTE.burntOrange) / side(PALETTE.ink)) ** 2).toBeCloseTo(share, share > 1 ? 0 : 2);
  });

  it('shows the takeaway in the bar', () => {
    expect(JSON.stringify(buildCard(schema({ risk_bar: undefined, takeaway: 'Dates are not.' })))).toContain('Dates are not.');
    expect(() => assertCaps(schema({ takeaway: 'x'.repeat(CAPS.takeaway + 1) }))).toThrow(/takeaway/);
  });

  const quoted = (takeaway: string) =>
    schema({ risk_bar: undefined, focal_number: '', focal_subline: undefined, takeaway, graphic: { kind: 'quote' } });

  it('puts a quote in the panel, once, with no empty number above it', () => {
    const card = buildCard(quoted('A target is not a plan.'));
    expect(JSON.stringify(card).split('A target is not a plan.')).toHaveLength(2);
    expect(JSON.stringify(card)).not.toContain('"children":""');
    expect(JSON.stringify(card)).toContain('137.3K views');
  });

  it('draws the views per post of the tag under a quote, or the lens icon when there is one', () => {
    const plain = buildCard(quoted('A target is not a plan.'));
    expect(filled(plain, PALETTE.ink)).toHaveLength(72);
    expect(JSON.stringify(plain)).toContain('1 post');
    const withIcon = buildCard(quoted('A target is not a plan.'), { icon: 'data:image/png;base64,AAAA' });
    expect(filled(withIcon, PALETTE.ink)).toHaveLength(0);
    expect(JSON.stringify(withIcon)).toContain('base64,AAAA');
  });

  it.each([
    ['a two-line headline', 'HOW HIGH CAN BTC GO IN 2027?', undefined, false],
    ['a full headline and an icon', 'MICRON SECOND QUARTER GUIDES', 'AND MEMORY DEMAND IN DECEMBE', true],
  ])('keeps the longest quotes clear of the rest of the card, under %s', async (_name, headline_1, headline_2, icon) => {
    const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    for (const quote of [
      "I wouldn't accept any 2027 call, high or low, until it says what would prove it wrong.",
      'Institutional decentralization misunderstandings overwhelmingly mischaracterize markets.',
      'Whale money moved, women who mine watched memes, markets went mum: who knows what we own.',
    ]) {
      const boxes: { text: string; top: number; bottom: number; right: number }[] = [];
      const card = buildCard({ ...quoted(quote), headline_1, headline_2 }, icon ? { icon: PIXEL } : {});
      await satori(card as never, {
        width: CANVAS.width,
        height: CANVAS.height,
        fonts: loadFonts(),
        onNodeDetected: (n) =>
          boxes.push({ text: String(n.textContent ?? ''), top: n.top, bottom: n.top + n.height, right: n.left + n.width }),
      });
      const box = (text: string) => boxes.find((b) => b.text === text)!;
      const headline = box([headline_1, headline_2].filter(Boolean).join(' '));
      expect(headline.bottom - headline.top).toBeGreaterThan(120);
      expect(box(quote).top).toBeGreaterThan(headline.bottom);
      expect(box(quote).bottom).toBeLessThan(box('137.3K views / 1.9K posts').top);
      expect(box('DATA: Binance Square · 2026-09-30').bottom).toBeLessThanOrEqual(CANVAS.height);
    }
  }, 60_000);

  it('keeps a long quote clear of a hashtag over four lines', async () => {
    const quote = "I wouldn't accept any 2027 call, high or low, until it says what would prove it wrong.";
    const hashtag = '#SaudiLedCoalitionSaysHouthisAttackedTransformerAtJeddahSubstation';
    const boxes = await laidOut(buildCard({ ...quoted(quote), hashtag }));
    const box = (text: string) => boxes.find((b) => b.text === text)!;
    expect(box(quote).top).toBeGreaterThan(64 + 4 * 63);
    expect(box(quote).bottom).toBeLessThan(box('137.3K views / 1.9K posts').top);
    expect(box('DATA: Binance Square · 2026-09-30').bottom).toBeLessThanOrEqual(CANVAS.height - 64 + 1);
  }, 60_000);

  it.each(CONTRAST_LOOKS)('keeps the longest contrast clear of the bar and the footer, in look %i', async (look) => {
    const takeaway = 'Still, a price move that draws many eyes but not opinions is not one confident market.';
    const hashtag = '#SaudiLedCoalitionSaysHouthisAttackedTransformerAtJeddahSubstation';
    const graphic = { kind: 'contrast', is: 'Settlement mammoth', not: 'What people commit' } as const;
    const boxes = await laidOut(buildCard(schema({ hashtag, takeaway, graphic, style: { theme: 0, frame: 0, look }, risk_bar: undefined })));
    const box = (text: string) => boxes.find((b) => b.text === text)!;
    const [bar, footer] = [box(takeaway), box('DATA: Binance Square · 2026-09-30')];
    expect(bar.bottom - bar.top).toBeGreaterThan(210);
    const terms = boxes.filter((b) => ['mammoth', 'commit', 'Settlement mammoth', 'What people commit'].includes(b.text));
    expect(terms.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(...terms.map((b) => b.bottom))).toBeLessThan(bar.top);
    expect(bar.bottom).toBeLessThan(footer.top);
    expect(footer.bottom).toBeLessThanOrEqual(CANVAS.height - 64 + 1);
  }, 60_000);

  it('keeps the attention figures in sight when the number stands alone', () => {
    expect(JSON.stringify(buildCard(schema()))).toContain('137.3K views');
  });

  it('renders every kind of drawing within the upload limit', async () => {
    for (const s of [
      ratio(254),
      schema({ graphic: { kind: 'count', part: 9, whole: 11 } }),
      schema({ graphic: { kind: 'compare', other: '$200B', otherLabel: 'disappeared', share: 0.0093 } }),
      schema({ graphic: { kind: 'number' } }),
      quoted('A target is not a plan.'),
      ...CONTRAST_LOOKS.map((look) =>
        schema({ graphic: { kind: 'contrast', is: 'Settled framing', not: 'Debate' }, style: { theme: look % 7, frame: 0, look } }),
      ),
    ]) {
      expect((await renderVisual(s)).bytes).toBeLessThan(MAX_BYTES);
    }
  }, 60_000);
});

describe('the variety of the cards', () => {
  const luminance = (hex: string): number => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const contrast = (a: string, b: string): number => {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light! + 0.05) / (dark! + 0.05);
  };

  it('keeps every theme readable', () => {
    for (const t of THEMES) {
      for (const [front, back] of [[t.title, t.page], [t.text, t.panel], [t.barText, t.barBg], [t.source, t.page], [t.brand, t.page]]) {
        expect(contrast(front!, back!)).toBeGreaterThan(4);
      }
      expect(contrast(t.onHot, t.hot)).toBeGreaterThan(2.8);
    }
  });

  it('never gives two neighbouring themes the same page and panel', () => {
    THEMES.forEach((t, i) => {
      const next = THEMES[(i + 1) % THEMES.length]!;
      expect(next.page).not.toBe(t.page);
      expect(next.panel === t.panel && next.hot === t.hot).toBe(false);
    });
  });

  it('moves the parts of the card around, and keeps a warning on paper', () => {
    const order = (frame: number, over = {}) =>
      JSON.stringify(buildCard(schema({ hashtag: '#Tag', takeaway: 'The line.', style: { theme: 2, frame, look: 0 }, ...over })));
    expect(order(0).indexOf('#Tag')).toBeLessThan(order(0).indexOf('The line.'));
    expect(order(2).indexOf('137.3K views')).toBeLessThan(order(2).indexOf('#Tag'));
    expect(order(0, { mood_variant: 'risk' })).toContain(`"backgroundColor":"${PALETTE.paper}"`);
  });

  it('renders every look of every drawing within the upload limit', async () => {
    const drawings: Partial<VisualSchema>[] = [
      { graphic: { kind: 'count', part: 9, whole: 11 } },
      { graphic: { kind: 'ratio', many: 254, total: '61,244 views', base: '241 posts', one: '1 post', unit: 'views' } },
      { graphic: { kind: 'ratio', many: 9000, total: '9,000 views', base: '1 post', one: '1 post', unit: 'views' } },
      { graphic: { kind: 'compare', other: '$200B', otherLabel: 'disappeared', share: 0.0093 } },
      { graphic: { kind: 'number' } },
      { graphic: { kind: 'quote' }, takeaway: 'A target is not a plan.', focal_number: '' },
    ];
    const cards = drawings.flatMap((d) =>
      Array.from({ length: LOOKS[d.graphic!.kind] }, (_, look) => schema({ ...d, style: { theme: look + 1, frame: look, look } })),
    );
    for (const card of cards) expect((await renderVisual(card)).bytes).toBeLessThan(MAX_BYTES);
  }, 60_000);
});

describe('renderVisual', () => {
  it('renders at exactly 1080x1350', async () => {
    const r = await renderVisual(schema());
    expect(r.width).toBe(CANVAS.width);
    expect(r.height).toBe(CANVAS.height);
  }, 30_000);

  it('stays under the 1MB upload limit', async () => {
    const r = await renderVisual(schema());
    expect(r.bytes).toBeLessThan(MAX_BYTES);
  }, 30_000);

  it('produces a real PNG', async () => {
    const { png } = await renderVisual(schema());
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }, 30_000);

  it('renders every visual type without throwing', async () => {
    for (const type of VISUAL_TYPES) {
      const r = await renderVisual(schema({ visual_type: type }));
      expect(r.bytes).toBeGreaterThan(1000);
    }
  }, 120_000);

  it('renders Vietnamese diacritics, since the same renderer serves the VN pipeline', async () => {
    const r = await renderVisual(
      schema({
        headline_1: 'LỆNH MUA USDT',
        headline_2: 'HAI MỨC GIÁ',
        focal_subline: 'CHÊNH VÀI DÒNG',
        risk_bar: 'SO GIÁ TRƯỚC KHI BẤM.',
      }),
    );
    expect(r.bytes).toBeGreaterThan(1000);
  }, 30_000);
});
