import type { LlmClient } from '../llm/client.js';
import { PLAN_BUDGET } from '../llm/budgets.js';
import { compactFigure } from '../utils/numbers.js';
import { createLogger } from '../utils/logger.js';
import { CAPS, type CardGraphic } from './data-gate.js';
import { extractFigures, isSupported, type Figure } from './fact-figures.js';

const logger = createLogger('card-plan');

const MAX_ASKS = 2;
const MIN_DRAWN_RATIO = 3;
const MAX_COUNTED = 40;
const SHORTEST_QUOTE = 20;
const SHORT_QUOTE = 48;
const CLOSEST_SHARE = 1 / 1.5;
const SMALLEST_SHARE = 1 / 1000;

export interface CardPlan {
  focal: string;
  label: string;
  takeaway?: string;
  claimed: boolean;
  graphic: CardGraphic;
}

export interface PlanOptions {
  currentYear: number;
  excludeFocal?: string[];
}

export type PlanResult = { ok: true; plan: CardPlan } | { ok: false; reason: string };

export interface CardPlanInput {
  body: string;
  currentYear: number;
  excludeFocal: string[];
  draftId?: number;
}

export type CardPlanner = (input: CardPlanInput) => Promise<CardPlan | null>;

export interface PostSentence {
  text: string;
  paragraph: number;
}

const DISCLAIMER = /^(?:this is )?not (?:financial|investment) advice\W*$/i;

export function postSentences(body: string): PostSentence[] {
  return body
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#') && !/^\*.*\*$/.test(line) && !DISCLAIMER.test(line))
    .flatMap((line, paragraph) =>
      line
        .split(/(?<=[.!?]["”')]*)\s+(?=["“'($A-Z0-9])/)
        .map((text) => ({ text: text.trim(), paragraph }))
        .filter((s) => s.text !== ''),
    );
}

const NUMBER_WORDS = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');

function withDigits(text: string): string {
  return text.replace(new RegExp(`\\b(${NUMBER_WORDS.join('|')})\\b`, 'gi'), (w) =>
    String(NUMBER_WORDS.indexOf(w.toLowerCase())),
  );
}

const GLUE_WORDS = new Set(
  ('a an the of for per in on to by and or with across every each is are was were ' +
    'use uses used say says said mention mentions word words').split(' '),
);
const HANGING_WORDS = new Set(
  'a an the and or but of to at for from by with into across as than per every each that which is are was were toward towards near around about above below under over'.split(' '),
);

function wordsOf(text: string): string[] {
  return (text.toLowerCase().match(/[$\p{L}\p{N}][\p{L}\p{N}$%.,'’-]*/gu) ?? []).map((w) =>
    w.replace(/[.,'’-]+$/, ''),
  );
}

const singular = (word: string): string => word.replace(/s$/, '');

const IRREGULAR_NOUNS: Record<string, string> = { people: 'person', series: 'series', movies: 'movie' };

function oneOf(noun: string): string {
  const irregular = IRREGULAR_NOUNS[noun.toLowerCase()];
  if (irregular) return irregular;
  return noun
    .replace(/ies$/i, 'y')
    .replace(/(ss|sh|ch|x|z)es$/i, '$1')
    .replace(/(?<!s)s$/i, '');
}

const UNDRAWABLE = /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200D|\uFE0F|\u20E3/gu;

function drawable(text: string): string {
  return text.replace(UNDRAWABLE, '').replace(/\s+/g, ' ').replace(/ (?=[.,!?;:])/g, '').trim();
}

function labelProblem(label: unknown, sentences: string[]): string | null {
  if (typeof label !== 'string' || label.trim().length < 3) return 'the label is missing';
  if (label.length > CAPS.focal_subline) return `the label "${label}" is over ${CAPS.focal_subline} characters`;
  const words = wordsOf(label);
  if (words.length === 0) return 'the label has no words';
  if (HANGING_WORDS.has(words[words.length - 1]!)) return `the label "${label}" ends on "${words[words.length - 1]}"`;
  const available = new Set(sentences.flatMap(wordsOf).map(singular));
  const foreign = words.filter((w) => !GLUE_WORDS.has(w) && !available.has(singular(w)));
  return foreign.length > 0
    ? `the label "${label}" uses words that are not in the sentence with the number: ${foreign.join(', ')}`
    : null;
}

const TERMS = '["“][^"”]+["”](?:(?:,? and |, )["“][^"”]+["”])*';
const TERMS_AFTER_POSTS = new RegExp(`^(.*\\bposts): (${TERMS})(?: (?:shows? up|appears?))?$`, 'i');
const TERMS_BEFORE_POSTS = new RegExp(`^(${TERMS}) (?:(?:shows? up|appears?) )?in (?:the )?(.*\\bposts)$`, 'i');
const SAYS_SOMETHING =
  /\bposts (?:(?!(?:with|on|about|in|under|for|of|from|and|or|by|at|to|where)\b)\p{L}|.*\b(?:say|use|mention|repeat|share|name|show|claim)\b)/iu;

function asSentence(label: unknown): unknown {
  if (typeof label !== 'string') return label;
  return label
    .trim()
    .replace(TERMS_AFTER_POSTS, '$1 say $2')
    .replace(TERMS_BEFORE_POSTS, '$2 say $1');
}

function countLabelProblem(label: string, whole: number, sources: string[]): string | null {
  const counted = [...withDigits(sources.join(' ')).matchAll(POSTS_COUNTED)].some((m) => m[1] === String(whole));
  if (!counted || (SAYS_SOMETHING.test(label) && !/:\s/.test(label))) return null;
  return `the label "${label}" is not a sentence about the posts, write it like: top posts say "word"`;
}

const REPORTED = /\b(?:top post|another|one post|a third|widely shared|reported(?:ly)?|claims?|claimed|says|according to|citing)\b/i;
const BARE_YEAR = /^(?:19|20)\d{2}$/;
const SMALL_WHOLE_NUMBER = /^\d{1,2}$/;
const SCALE_OR_UNIT = '(?:thousand|million|billion|trillion|mn|bn|tn|percent|pct|bps|basis)';

function sentencesWith(figure: string, sentences: PostSentence[]): string[] {
  const escaped = figure.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const partOfMore = SMALL_WHOLE_NUMBER.test(figure) ? `|[/–-]\\w|\\s+(?:to\\s+\\$?\\d|${SCALE_OR_UNIT}\\b)` : '';
  const whole = new RegExp(`(?<![\\w$.,/–-])${escaped}(?![\\w%]|[.,]\\d${partOfMore})`, 'i');
  return sentences.filter((s) => whole.test(s.text)).map((s) => s.text);
}

const QUOTED_TERM = /["“][^"”]+["”]/g;

function withLeadIn(near: string[], sentences: PostSentence[]): string[] {
  return sentences.flatMap((s, i) => {
    if (near.includes(s.text)) return [s.text];
    const next = sentences[i + 1];
    if (next?.paragraph !== s.paragraph || !near.includes(next.text)) return [];
    return [next.text.match(QUOTED_TERM) ? s.text.replace(QUOTED_TERM, ' ') : s.text];
  });
}

function takeawayFrom(picked: unknown, sentences: PostSentence[]): { text: string } | { problem: string } {
  if (!Array.isArray(picked) || picked.length === 0 || !picked.every((n) => Number.isInteger(n))) {
    return { problem: 'takeaway must list sentence numbers' };
  }
  const numbers = picked as number[];
  const chosen = numbers.map((n) => sentences[n - 1]);
  if (chosen.some((s) => s === undefined)) return { problem: 'takeaway names a sentence that does not exist' };
  const inOrder = numbers.every((n, i) => i === 0 || n === numbers[i - 1]! + 1);
  if (!inOrder || chosen.some((s) => s!.paragraph !== chosen[0]!.paragraph)) {
    return { problem: 'takeaway sentences must follow each other in one paragraph' };
  }
  const text = drawable(chosen.map((s) => s!.text).join(' '));
  if (text === '') return { problem: 'the takeaway has no words' };
  if (text.length > CAPS.takeaway) {
    return { problem: `the takeaway is ${text.length} characters, the limit is ${CAPS.takeaway}` };
  }
  return { text };
}

type Fields = Record<string, unknown>;

interface Context {
  body: string;
  sentences: PostSentence[];
  figures: Figure[];
}

function figureNamed(raw: unknown, ctx: Context): Figure | undefined {
  if (typeof raw !== 'string') return undefined;
  const text = raw.trim();
  const found = ctx.figures.find((f) => f.raw === text);
  if (found || !SMALL_WHOLE_NUMBER.test(text) || sentencesWith(text, ctx.sentences).length === 0) return found;
  return { raw: text, value: Number(text), unit: 'plain', precision: 1, sign: 0, index: ctx.body.indexOf(text) };
}

const QUANTITY = new RegExp(`^(\\d[\\d,]*) (?!${SCALE_OR_UNIT}$)([a-z]+)$`, 'i');
const AVERAGED = /\b(?:per|each|every|average)\b/i;

const isAverage = (quantity: string, sentences: PostSentence[]): boolean =>
  !sentences.some((s) =>
    s.text.split(quantity).slice(1).some((after) => !/^\s+(?:per|each|every|an?)\b/i.test(after)),
  );

function ratioGraphic(raw: Fields, focal: Figure, ctx: Context): CardGraphic | string {
  const read = (value: unknown): { count: number; noun: string } | null => {
    if (typeof value !== 'string') return null;
    const stated = ctx.sentences.filter((s) => sentencesWith(value, [s]).length > 0);
    if (stated.length === 0 || isAverage(value, stated)) return null;
    const m = value.match(QUANTITY);
    return m ? { count: Number(m[1]!.replace(/,/g, '')), noun: m[2]! } : null;
  };
  const total = read(raw.total);
  const base = read(raw.base);
  if (!total || !base || base.count === 0) return 'total and base must be copied from the post, like "61,244 views"';
  const many = total.count / base.count;
  const isPart =
    !AVERAGED.test(String(raw.label)) && (focal.value === total.count || focal.value === base.count);
  if (focal.unit !== 'plain' || !(isPart || isSupported(focal, [{ ...focal, value: many, sign: 0 }]))) {
    return `${focal.raw} is neither of the two totals, nor ${String(raw.total)} divided by ${String(raw.base)}`;
  }
  if (many < MIN_DRAWN_RATIO) return 'the ratio is too small to draw';
  return {
    kind: 'ratio',
    many,
    total: raw.total as string,
    base: raw.base as string,
    one: `1 ${oneOf(base.noun)}`,
    unit: total.noun,
  };
}

function compareGraphic(raw: Fields, focal: Figure, ctx: Context): CardGraphic | string {
  const other = figureNamed(raw.other, ctx);
  if (!other) return 'the other number is not in the post';
  if (other.unit !== focal.unit || focal.unit === 'plain') return 'the two numbers do not share a unit';
  if (focal.sign * other.sign === -1) return 'a gain and a loss cannot be drawn to one scale';
  const problem = labelProblem(raw.other_label, withLeadIn(sentencesWith(other.raw, ctx.sentences), ctx.sentences));
  if (problem) return problem;
  const share = Math.abs(focal.value) / Math.abs(other.value);
  const smaller = Math.min(share, 1 / share);
  if (!(smaller <= CLOSEST_SHARE && smaller >= SMALLEST_SHARE)) return 'the two numbers cannot be drawn to one scale';
  return { kind: 'compare', other: compactFigure(other.raw), otherLabel: drawable(raw.other_label as string), share };
}

const POSTS_COUNTED = /(?<![\w$.,])(\d[\d,]*) (?:[\w-]+ ){0,3}posts\b/gi;

function countedOverParagraph(part: number, whole: number, sentences: PostSentence[]): string[] {
  const counted = new RegExp(
    `\\bin ${part}(?=\\s*(?:[.,;:!?)]|$)(?!\\d)|\\s+(?:and|but|while)\\b)|(?<![\\w$.,])${part} of (?:them|those|these)\\b`,
    'i',
  );
  return sentences
    .filter((s, i) => {
      const text = withDigits(s.text);
      const at = text.search(counted);
      if (at === -1) return false;
      const before = sentences.slice(0, i).filter((other) => other.paragraph === s.paragraph);
      const readSoFar = [...before.map((other) => withDigits(other.text)), text.slice(0, at)].join(' ');
      return [...readSoFar.matchAll(POSTS_COUNTED)].at(-1)?.[1] === String(whole);
    })
    .map((s) => s.text);
}

interface Verified {
  focal: string;
  graphic: CardGraphic;
  near: string[];
  countsPosts?: boolean;
}

function verifyCount(raw: Fields, ctx: Context): Verified | string {
  const { part, whole } = raw;
  if (!Number.isInteger(part) || !Number.isInteger(whole)) return 'part and whole must be whole numbers';
  const [p, w] = [part as number, whole as number];
  if (p < 1 || p > w || w < 2 || w > MAX_COUNTED) return 'the count cannot be drawn';
  const stated = new RegExp(`(?<![\\w$.,])${p} (?:out )?of (?:the |all )?${w}(?![\\w%]|[.,]\\d|\\s+${SCALE_OR_UNIT}\\b)`, 'i');
  const near = ctx.sentences.filter((s) => stated.test(withDigits(s.text))).map((s) => s.text);
  const spread = countedOverParagraph(p, w, ctx.sentences).filter((text) => !near.includes(text));
  if (near.length + spread.length === 0) return `the post does not say ${p} of ${w}`;
  return {
    focal: `${p} of ${w}`,
    graphic: { kind: 'count', part: p, whole: w },
    near: [...near, ...spread],
    countsPosts: spread.length > 0,
  };
}

function verifyFigure(raw: Fields, ctx: Context): Verified | string {
  const figure = figureNamed(raw.focal, ctx);
  if (!figure) return `the number "${String(raw.focal)}" is not in the post`;
  if (BARE_YEAR.test(figure.raw)) return 'a year is not a number worth the card';
  const focal = compactFigure(figure.raw);
  if (focal.length > CAPS.focal_number) return `the number "${focal}" is too long`;
  const graphic =
    raw.kind === 'ratio'
      ? ratioGraphic(raw, figure, ctx)
      : raw.kind === 'compare'
        ? compareGraphic(raw, figure, ctx)
        : ({ kind: 'number' } as const);
  if (typeof graphic === 'string') return graphic;
  return { focal, graphic, near: sentencesWith(figure.raw, ctx.sentences) };
}

function countsThePosts({ graphic, near, countsPosts }: Verified): boolean {
  if (countsPosts) return true;
  if (graphic.kind === 'ratio') return graphic.unit === 'views' && graphic.one === '1 post';
  return graphic.kind === 'count' && near.some((s) => /\bposts\b/i.test(s));
}

function verifyFocal(raw: unknown, body: string, opts: PlanOptions): PlanResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, reason: 'not a JSON object' };
  const fields = raw as Fields;
  if (!['ratio', 'count', 'compare', 'number'].includes(fields.kind as string)) {
    return { ok: false, reason: `unknown kind "${String(fields.kind)}"` };
  }
  const sentences = postSentences(body);
  const ctx: Context = { body, sentences, figures: extractFigures(body, { currentYear: opts.currentYear }) };
  const verified = fields.kind === 'count' ? verifyCount(fields, ctx) : verifyFigure(fields, ctx);
  if (typeof verified === 'string') return { ok: false, reason: verified };
  if (opts.excludeFocal?.map(compactFigure).includes(verified.focal)) {
    return { ok: false, reason: `${verified.focal} was already on a card for this post` };
  }
  const sources = withLeadIn(verified.near, sentences);
  const { graphic } = verified;
  const label = graphic.kind === 'count' ? asSentence(fields.label) : fields.label;
  const problem =
    labelProblem(label, sources) ??
    (graphic.kind === 'count' ? countLabelProblem(label as string, graphic.whole, sources) : null);
  if (problem) return { ok: false, reason: problem };
  return {
    ok: true,
    plan: {
      focal: verified.focal,
      label: drawable(label as string),
      claimed: !countsThePosts(verified) && verified.near.some((s) => REPORTED.test(s)),
      graphic: verified.graphic,
    },
  };
}

function drawableCounts(body: string, opts: PlanOptions): string[] {
  const sentences = postSentences(body);
  const ctx: Context = { body, sentences, figures: [] };
  const wholes = new Set<number>();
  const counts = new Set<string>();
  for (const s of sentences) {
    const text = withDigits(s.text);
    for (const m of text.matchAll(POSTS_COUNTED)) wholes.add(Number(m[1]!.replace(/,/g, '')));
    const pairs = [...text.matchAll(/(\d+) (?:out )?of (?:the |all )?(\d+)/gi)].map((m) => [Number(m[1]), Number(m[2])]);
    const parts = [...text.matchAll(/\bin (\d{1,2})\b|\b(\d{1,2}) of (?:them|those|these)\b/gi)].map((m) => Number(m[1] ?? m[2]));
    const spread = parts.flatMap((part) => [...wholes].map((whole) => [part, whole]));
    for (const [part, whole] of [...pairs, ...spread]) {
      const verified = verifyCount({ part, whole }, ctx);
      if (typeof verified !== 'string' && !opts.excludeFocal?.includes(verified.focal)) counts.add(verified.focal);
    }
  }
  return [...counts];
}

const isQuotable = (text: string): boolean => text.length >= SHORTEST_QUOTE && !/\?["”')]*$/.test(text);

function quoteResult(picked: unknown, sentences: PostSentence[], opts: PlanOptions): PlanResult {
  const quote = takeawayFrom(picked, sentences);
  if ('problem' in quote) return { ok: false, reason: quote.problem };
  const hasShortOne = sentences.some(
    (s) => isQuotable(s.text) && s.text.length <= SHORT_QUOTE && !opts.excludeFocal?.includes(drawable(s.text)),
  );
  if (quote.text.length > SHORT_QUOTE && hasShortOne) {
    return { ok: false, reason: `a quote is at most ${SHORT_QUOTE} characters, that one is ${quote.text.length}` };
  }
  if (opts.excludeFocal?.includes(quote.text)) return { ok: false, reason: 'that sentence was already on a card for this post' };
  return {
    ok: true,
    plan: { focal: '', label: '', takeaway: quote.text, claimed: false, graphic: { kind: 'quote' } },
  };
}

export function quotePlan(body: string, opts: PlanOptions): CardPlan | null {
  const sentences = postSentences(body);
  for (let n = sentences.length; n >= 1; n--) {
    if (!isQuotable(sentences[n - 1]!.text)) continue;
    const result = quoteResult([n], sentences, opts);
    if (result.ok) return result.plan;
  }
  return null;
}

export function verifyPlan(raw: unknown, body: string, opts: PlanOptions): PlanResult {
  if ((raw as Fields | null)?.kind === 'quote') {
    const attention = attentionPlan(body, opts);
    const toDraw = [...drawableCounts(body, opts), ...(attention ? [`${attention.focal} ${attention.label}`] : [])];
    if (toDraw.length > 0) return { ok: false, reason: `the post has something to draw: ${toDraw.join(', ')}` };
    return quoteResult((raw as Fields).takeaway, postSentences(body), opts);
  }
  const result = verifyFocal(raw, body, opts);
  if (!result.ok) return result;
  const takeaway = takeawayFrom((raw as Fields).takeaway, postSentences(body));
  if ('problem' in takeaway) return { ok: false, reason: takeaway.problem };
  return { ok: true, plan: { ...result.plan, takeaway: takeaway.text } };
}

function planWithoutFullTakeaway(raw: unknown, body: string, opts: PlanOptions): CardPlan | null {
  const result = verifyFocal(raw, body, opts);
  if (!result.ok) return null;
  const { takeaway } = raw as Fields;
  const sentences = postSentences(body);
  const fitting = (Array.isArray(takeaway) ? takeaway : [])
    .map((n) => takeawayFrom([n], sentences))
    .find((t) => 'text' in t);
  return fitting && 'text' in fitting ? { ...result.plan, takeaway: fitting.text } : result.plan;
}

export function attentionPlan(body: string, opts: PlanOptions): CardPlan | null {
  const focal = body.match(/(\d[\d,]*(?:\.\d+)?) views per post/)?.[1];
  const total = body.match(/(?<![\d.,])\d[\d,]* views\b(?! per\b)/)?.[0];
  const base = body.match(/(?<![\d.,])\d[\d,]* posts\b/)?.[0];
  if (!focal) return null;
  const result = verifyFocal({ kind: 'ratio', focal, label: 'views per post', total, base }, body, opts);
  return result.ok ? result.plan : null;
}

const SYSTEM = `You plan the picture that goes with a short post. A reader scrolling a phone
sees the picture before the text, so it must carry the post's main point: one
big number, a label saying what that number is, a simple drawing of it, and
one line of the author's own conclusion.

Pick the number the author's argument rests on, not the biggest or the first.
A price level or percentage from the headline is rarely it when the post goes
on to argue about something else.

Kinds of drawing, use the first that truly fits the main point:
- "count": the post says some number out of a small total did something
  ("9 of 11 top posts"). Drawn as squares.
- "compare": the point is how far apart two amounts of the same unit are
  ($ against $, or % against %). Not for a price moving between two levels.
- "ratio": the post divides one total by another ("254 views per post"), or
  sets one total against another ("31,707 views on just 53 posts"), and argues
  from it. The focal number is the result, or one of the two totals. Drawn as
  dots.
- "number": none of the above. The number stands alone.
- "quote": the last resort, only when no count is listed and no number is worth
  a card. One sentence of at most ${SHORT_QUOTE} characters becomes the picture.
  People look at a card, they do not read it: a drawing always beats a quote.

Reply with one JSON object and nothing else:
{"kind": "count", "part": 9, "whole": 11, "label": "...", "takeaway": [12]}
{"kind": "compare", "focal": "$1.86B", "label": "...", "other": "$200B", "other_label": "...", "takeaway": [4, 5]}
{"kind": "ratio", "focal": "254", "label": "views per post", "total": "61,244 views", "base": "241 posts", "takeaway": [8, 9]}
{"kind": "number", "focal": "99%", "label": "...", "takeaway": [7]}
{"kind": "quote", "takeaway": [7]}

Rules:
- focal and other: copied exactly from the list of numbers. Never a year or a date.
- total and base: copied exactly from the post, number and noun.
- label and other_label: at most ${CAPS.focal_subline} characters, a complete phrase that says what
  the number is to someone who has not read the post. It is read right after
  the number: "9 of 11 / top posts use the word strong" works, "9 of 11 /
  strong shows up" and "45K / BTC had already bled" do not. When posts are
  counted, say what the posts do, with a verb and no colon, and put a word they
  repeat in quotes: "9 of 10 / top posts say "gold"". Use only words
  from the sentence that holds the number and the sentence just before it.
  Do not repeat the number.
- takeaway: the numbers of one to three sentences that follow each other in
  one paragraph, at most ${CAPS.takeaway} characters together. Choose the author's sharpest
  conclusion, one that makes sense on its own beside the big number. Not a
  question, and not a sentence that opens on "That", "It" or "This" with
  nothing before it, unless the picture makes clear what it means.`;

function buildPrompt(input: CardPlanInput, refusal: string | null): string {
  const figures = extractFigures(input.body, { currentYear: input.currentYear });
  const counts = drawableCounts(input.body, input);
  const listed = [...new Set(figures.map((f) => f.raw))].filter((f) => !BARE_YEAR.test(f));
  return [
    '## Numbers in the post',
    listed.length > 0 ? listed.join('\n') : '(none)',
    '',
    '## Counts you can draw',
    counts.length > 0 ? counts.join('\n') : '(none)',
    '',
    '## Post, one numbered sentence per line',
    ...postSentences(input.body).map((s, i) => `${i + 1}. (${s.text.length} characters) ${s.text}`),
    ...(input.excludeFocal.length > 0
      ? ['', `Already used on a card for this post, pick another: ${input.excludeFocal.join(' | ')}`]
      : []),
    ...(refusal ? ['', `Your last plan was refused: ${refusal}. Send a corrected one.`] : []),
  ].join('\n');
}

function parsePlan(text: string): unknown {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

export function createCardPlanner(llm: LlmClient): CardPlanner {
  return async (input) => {
    let refusal: string | null = null;
    let raw: unknown = null;
    for (let ask = 1; ask <= MAX_ASKS; ask++) {
      let text: string;
      try {
        const result = await llm.complete({
          purpose: 'card-plan',
          ...PLAN_BUDGET,
          tier: 'free',
          draftId: input.draftId,
          temperature: 0,
          system: SYSTEM,
          user: buildPrompt(input, refusal),
        });
        text = result.text;
      } catch (err) {
        logger.warn('No card plan', { reason: err instanceof Error ? err.message : String(err) });
        return null;
      }
      raw = parsePlan(text);
      const verified = verifyPlan(raw, input.body, input);
      if (verified.ok) return verified.plan;
      refusal = verified.reason;
      logger.warn(`Card plan ${ask}/${MAX_ASKS} refused`, { reason: refusal });
    }
    const sound = planWithoutFullTakeaway(raw, input.body, input) ?? attentionPlan(input.body, input);
    if (sound) return sound;
    const quote = quoteResult((raw as Fields | null)?.takeaway, postSentences(input.body), input);
    return quote.ok ? quote.plan : quotePlan(input.body, input);
  };
}
