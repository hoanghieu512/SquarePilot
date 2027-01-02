import type { LlmClient } from '../llm/client.js';
import { PLAN_BUDGET } from '../llm/budgets.js';
import { compactFigure } from '../utils/numbers.js';
import { createLogger } from '../utils/logger.js';
import { oneOf } from '../utils/nouns.js';
import { CAPS, type CardGraphic } from './data-gate.js';
import { extractFigures, isSupported, type Figure } from './fact-figures.js';

const logger = createLogger('card-plan');

const MAX_ASKS = 5;
const MAX_INVALID = 3;
const MAX_CONTRAST_WORDS = 3;
const MIN_DRAWN_RATIO = 3;
const MAX_COUNTED = 40;
const SHORTEST_QUOTE = 20;
const SHORT_QUOTE = 48;
const SMALLEST_SHARE = 1 / 1000;

export interface CardPlan {
  focal: string;
  label: string;
  takeaway?: string;
  claimed: boolean;
  graphic: CardGraphic;
  aboutFeed?: boolean;
}

export interface PlanOptions {
  currentYear: number;
  excludeFocal?: string[];
  allowQuote?: boolean;
}

export type PlanResult = { ok: true; plan: CardPlan } | { ok: false; reason: string };

export interface CardPlanInput {
  body: string;
  currentYear: number;
  excludeFocal: string[];
  recentKinds?: string[];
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

const LIST_ITEM = /^[-*•]\s/;

function listIntro(sentences: PostSentence[], at: number): string | null {
  if (!LIST_ITEM.test(sentences[at]!.text)) return null;
  const before = sentences.slice(0, at).reverse().find((s) => !LIST_ITEM.test(s.text));
  return before?.text.endsWith(':') ? before.text : null;
}

function withLeadIn(near: string[], sentences: PostSentence[]): string[] {
  const intros = sentences.flatMap((s, i) => (near.includes(s.text) ? (listIntro(sentences, i) ?? []) : []));
  return sentences.flatMap((s, i) => {
    if (near.includes(s.text) || intros.includes(s.text)) return [s.text];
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
  if (!(smaller < 1 && smaller >= SMALLEST_SHARE)) return 'the two numbers cannot be drawn to one scale';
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

function talksAboutFeed(verified: Verified): boolean {
  if (countsThePosts(verified)) return true;
  if (verified.graphic.kind !== 'number') return false;
  const escaped = verified.focal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const counted = new RegExp(`(?<![\\w$.,])${escaped} (?:[\\w-]+ ){0,3}(?:posts|views)\\b`, 'i');
  return verified.near.some((s) => counted.test(withDigits(s)));
}

const NEGATION =
  /\b(?:not|never|no|without|cannot|rather than|instead of|\p{L}+n['’]t|(?<!(?:not|never|cannot|n['’]t)\s)stop(?:s|ped|ping)? short of)(?![\p{L}'’])/giu;
const BREAKS_NEGATION = /[.;:!?]|\b(?:short of|whether|if|only|just|until|unless|but|tell|know|sure|yet|because)\b/i;
const CLAUSE_BREAK = /[,.;:!?()]|\b(?:but|and|while)\b/i;
const DENIED_AFTER = /^\s+(?:is|are|was|were|does|do|did|has|have)(?:n['’]t| not)\W*$/i;
const EMPTY_TERM = /^(?:it|this|that|these|those|they|them|one|something|anything|everything|nothing|what|which|who|you|we|i)$/i;

function termIn(text: string, term: string): { start: number; end: number }[] {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}$])${escaped}(?:e?s)?(?![\\p{L}\\p{N}'’])`, 'giu'))].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
  }));
}

function isDenied(text: string, term: string, stop: RegExp, other: string): boolean {
  return termIn(text, term).some(({ start, end }) => {
    if (DENIED_AFTER.test(text.slice(end))) return true;
    return [...text.slice(0, start).matchAll(NEGATION)].some((m) => {
      const between = text.slice(m.index + m[0].length, start);
      return !stop.test(between) && termIn(between, other).length === 0;
    });
  });
}

function contrastTerm(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const term = drawable(value).replace(/^(?:an?|the)\s+/i, '').replace(/[.,;:!?]+$/, '');
  const words = wordsOf(term);
  if (words.length === 0 || words.length > MAX_CONTRAST_WORDS || term.length > CAPS.contrast_term) return null;
  if (EMPTY_TERM.test(term) || HANGING_WORDS.has(words[0]!) || HANGING_WORDS.has(words.at(-1)!)) return null;
  return term;
}

const capitalised = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function verifyContrast(raw: Fields, sentences: PostSentence[], opts: PlanOptions): PlanResult {
  const [is, not] = [contrastTerm(raw.is), contrastTerm(raw.not)];
  if (!is || !not) {
    return {
      ok: false,
      reason: `is and not must each be 1 to ${MAX_CONTRAST_WORDS} telling words, at most ${CAPS.contrast_term} characters`,
    };
  }
  if (termIn(is, not).length > 0 || termIn(not, is).length > 0) return { ok: false, reason: 'is and not say the same' };
  const denials = sentences.flatMap((s, i) => (isDenied(s.text, not, BREAKS_NEGATION, is) ? [i] : []));
  if (denials.length === 0) return { ok: false, reason: `no sentence of the post says it is not "${not}"` };
  const near = denials
    .map((i) =>
      [i, i - 1, i + 1]
        .filter((n) => sentences[n]?.paragraph === sentences[i]!.paragraph)
        .filter((n) => termIn(sentences[n]!.text, is).length > 0 && !isDenied(sentences[n]!.text, is, CLAUSE_BREAK, not))
        .slice(0, 1)
        .flatMap((n) => [sentences[i]!.text, sentences[n]!.text]),
    )
    .find((found) => found.length > 0);
  if (!near) return { ok: false, reason: `the post does not set "${is}" against "${not}" in one place` };
  const graphic = { kind: 'contrast', is: capitalised(is), not: capitalised(not) } as const;
  if (opts.excludeFocal?.includes(graphic.is)) {
    return { ok: false, reason: `${graphic.is} was already on a card for this post` };
  }
  return { ok: true, plan: { focal: '', label: '', claimed: near.some((s) => REPORTED.test(s)), graphic } };
}

function verifyFocal(raw: unknown, body: string, opts: PlanOptions): PlanResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, reason: 'not a JSON object' };
  const fields = raw as Fields;
  if (fields.kind === 'contrast') return verifyContrast(fields, postSentences(body), opts);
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
      ...(talksAboutFeed(verified) ? { aboutFeed: true } : {}),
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
  if (quote.text.length > SHORT_QUOTE && hasShortOne && !opts.allowQuote) {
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
    if (toDraw.length > 0 && !opts.allowQuote) return { ok: false, reason: `the post has something to draw: ${toDraw.join(', ')}` };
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
sees the picture before the text, so it must carry the post's main point: what
the author says about the subject of the hashtag, in one drawing with very few
words, and one line of the author's own conclusion.

How often posts repeat a word, or how many views and posts a tag has, is
almost never the main point. It is how the author got there. Draw it only when
the post says nothing else.

Pick the number the author's argument rests on, not the biggest or the first.
A price level or percentage from the headline is rarely it when the post goes
on to argue about something else.

Kinds of drawing, use the first that truly fits the main point:
- "contrast": the author says it is one thing and not another ("I'd call this a
  markdown, I wouldn't call it an exit"). Two short terms, the second one
  giving way to the first. Many posts turn on such a line, so look for it first. The two
  terms must tell a stranger what the author thinks of the subject. "Warning"
  against "extra proof" fails: nobody can tell what is a warning about what.
- "compare": the point is how far apart two amounts of the same unit are, or
  how little they differ ($ against $, or % against %, as in "3.4% in November
  against 3.3% in October"). Drawn as two columns to one scale. Not for a price
  moving between two levels.
- "ratio": the post divides one total by another ("254 views per post"), or
  sets one total against another ("31,707 views on just 53 posts"), and argues
  from it. The focal number is the result, or one of the two totals. Drawn as
  one word per unit.
- "count": the post says some number out of a small total did something
  ("7 of 9 banks"). Drawn as one line per item.
- "number": none of the above. The number stands alone.
- "quote": the last resort, only when no count is listed and no number is worth
  a card. One sentence of at most ${SHORT_QUOTE} characters becomes the picture.
  People look at a card, they do not read it: a drawing always beats a quote.

Reply with one JSON object and nothing else:
{"kind": "contrast", "is": "markdown", "not": "exit", "takeaway": [5]}
{"kind": "count", "part": 9, "whole": 11, "label": "...", "takeaway": [12]}
{"kind": "compare", "focal": "$1.86B", "label": "...", "other": "$200B", "other_label": "...", "takeaway": [4, 5]}
{"kind": "ratio", "focal": "254", "label": "views per post", "total": "61,244 views", "base": "241 posts", "takeaway": [8, 9]}
{"kind": "number", "focal": "99%", "label": "...", "takeaway": [7]}
{"kind": "quote", "takeaway": [7]}

Rules:
- is and not: 1 to ${MAX_CONTRAST_WORDS} words each, at most ${CAPS.contrast_term} characters, copied exactly from the
  same sentence or two neighbouring ones. The post itself must deny the "not"
  term there. Nouns that weigh the same, no pronouns.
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
  conclusion, one that makes sense on its own and explains the picture: beside
  a contrast it says what the two terms are about. Not a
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
    ...(input.recentKinds?.length
      ? ['', `The last cards were drawn as: ${input.recentKinds.join(', ')}. When two kinds fit equally well, take another one.`]
      : []),
    ...(refusal ? ['', `Your last plan was refused: ${refusal}. Send a corrected one.`] : []),
  ].join('\n');
}

const ABOUT_FEED_REFUSAL =
  'it counts posts or views, which is not what the author says about the subject. Look for a contrast the author ' +
  'draws, or a figure of the subject itself. Only if the post truly has neither, send the same plan again';

function parsePlan(text: string): unknown {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

function pictureInWords({ graphic, focal, label }: CardPlan): string {
  switch (graphic.kind) {
    case 'contrast':
      return `Very large: "${graphic.is}". Fading away beside it: "${graphic.not}".`;
    case 'compare':
      return `Two columns to one scale: "${focal}" (${label}) and "${graphic.other}" (${graphic.otherLabel}).`;
    case 'ratio':
      return `Very large: "${focal}", under it "${label}", and one small "${graphic.unit}" drawn for each.`;
    case 'quote':
      return 'No drawing, only the line below in very large type.';
    default:
      return `Very large: "${focal}", under it "${label}".`;
  }
}

const COLD_READER_SYSTEM = `You are scrolling a phone and see a picture card. You know the news behind the
hashtag, but you have not read the post the card belongs to, and you will not.

Say what the author claims, using only what is on the card. Do not fill gaps:
if you have to guess what a large word refers to, the card is not clear.

The card is clear when one plain sentence says what the author claims and about
what, and the large words, the label and the line are about the same thing and
explain each other. It is not clear when the large words and the line are about
different things, when a label is a broken phrase or leaves open what the
number counts, or when a word like "it" has nothing to point to.
A card may leave out reasons and detail. Do not judge taste, tone or whether
the claim is right.

Reply with one JSON object and nothing else:
{"understood": "the author's claim in one sentence", "clear": true}
{"understood": "...", "clear": false, "problem": "what is unclear, in under 25 words"}`;

const SAME_POINT_SYSTEM = `Someone saw only the picture card of a post and wrote down what they think the
author claims. Compare that with the post.

It matches when the post really argues it, even if it is only one of the post's
arguments or leaves out reasons. It does not match when the post claims
something else, when the reader took it to be about the wrong thing (the news
itself instead of the posts about it, for example), or when it is a passing
remark or background figure the argument does not rest on.

Reply with one JSON object and nothing else:
{"clear": true}
{"clear": false, "problem": "how the reader was misled, in under 25 words"}`;

function problemIn(verdict: { clear?: unknown; problem?: unknown } | null): string | null {
  if (verdict?.clear !== false) return null;
  return typeof verdict.problem === 'string' && verdict.problem.trim() ? verdict.problem.trim() : 'its point is unclear';
}

async function problemForStranger(llm: LlmClient, plan: CardPlan, input: CardPlanInput): Promise<string | null> {
  const hashtag = input.body.match(/^#\S+/)?.[0] ?? '(none)';
  const ask = async (system: string, user: string[]) => {
    const { text } = await llm.complete({
      purpose: 'card-check',
      ...PLAN_BUDGET,
      tier: 'free',
      draftId: input.draftId,
      temperature: 0,
      system,
      user: user.join('\n'),
    });
    return parsePlan(text) as { understood?: unknown; clear?: unknown; problem?: unknown } | null;
  };
  try {
    const read = await ask(COLD_READER_SYSTEM, [
      `Small, at the top: ${hashtag}`,
      pictureInWords(plan),
      `Line: ${plan.takeaway ?? '(none)'}`,
    ]);
    const problem = problemIn(read);
    if (problem || typeof read?.understood !== 'string') return problem;
    return problemIn(
      await ask(SAME_POINT_SYSTEM, [
        `What the reader understood: ${read.understood}`,
        '',
        '## Post',
        postSentences(input.body).map((s) => s.text).join(' '),
      ]),
    );
  } catch (err) {
    logger.warn('Card not checked', { reason: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

const unclearRefusal = (problem: string): string =>
  `a stranger who saw only the card did not get the point: ${problem.replace(/[.\s]+$/, '')}. Pick other terms, another ` +
  'number or another line. If no drawing carries the point, send a "quote" whose sentence makes sense alone';

const LINE_SYSTEM = `Pick the one sentence of a post that will fill its picture card, in very large
type. People see the card without the post, so the sentence must make sense
alone and say what the author thinks: the claim the post argues for, not a
passing remark, a figure from the background or a line that needs the sentence
before it. Among those that do, take the shortest.

Reply with one JSON object and nothing else: {"sentence": 7}`;

async function lineForCard(llm: LlmClient, input: CardPlanInput, unclearQuotes: Set<string>): Promise<CardPlan | null> {
  const sentences = postSentences(input.body);
  const isTaken = (text: string): boolean => unclearQuotes.has(text) || input.excludeFocal.includes(text);
  const fits = (text: string): boolean =>
    isQuotable(text) && !LIST_ITEM.test(text) && drawable(text).length <= CAPS.takeaway && !isTaken(drawable(text));
  const options = sentences.flatMap((s, i) => (fits(s.text) ? [`${i + 1}. ${s.text}`] : []));
  if (options.length === 0) return null;
  try {
    const { text } = await llm.complete({
      purpose: 'card-plan',
      ...PLAN_BUDGET,
      tier: 'free',
      draftId: input.draftId,
      temperature: 0,
      system: LINE_SYSTEM,
      user: ['## Post', sentences.map((s) => s.text).join(' '), '', '## Sentences to pick from', ...options].join('\n'),
    });
    const picked = (parsePlan(text) as { sentence?: unknown } | null)?.sentence;
    const quote = quoteResult([picked], sentences, { ...input, allowQuote: true });
    return quote.ok && !(await problemForStranger(llm, quote.plan, input)) ? quote.plan : null;
  } catch (err) {
    logger.warn('No line for the card', { reason: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

const isQuote = (plan: CardPlan | null): boolean => plan?.graphic.kind === 'quote';

const drawingOf = ({ focal, label, takeaway, graphic }: CardPlan): string =>
  JSON.stringify([focal, label, takeaway, graphic]);

export function createCardPlanner(llm: LlmClient): CardPlanner {
  return async (input) => {
    let refusal: string | null = null;
    let raw: unknown = null;
    let invalid = 0;
    let unclear: CardPlan | null = null;
    let aboutFeed: CardPlan | null = null;
    const seen = new Set<string>();
    const unclearQuotes = new Set<string>();
    for (let ask = 1; ask <= MAX_ASKS && invalid < MAX_INVALID; ask++) {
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
        return aboutFeed ?? unclear;
      }
      raw = parsePlan(text);
      const verified = verifyPlan(raw, input.body, { ...input, allowQuote: ask > 1 });
      const trimmed = !verified.ok && ask > 1 ? planWithoutFullTakeaway(raw, input.body, input) : null;
      const plan = verified.ok ? verified.plan : trimmed?.takeaway ? trimmed : null;
      if (!plan) {
        invalid++;
        refusal = verified.ok ? null : verified.reason;
      } else {
        if (seen.has(drawingOf(plan))) {
          if (!aboutFeed && isQuote(plan)) break;
          return aboutFeed ?? plan;
        }
        seen.add(drawingOf(plan));
        const problem = await problemForStranger(llm, plan, input);
        if (!problem && (!plan.aboutFeed || aboutFeed)) return plan.aboutFeed ? aboutFeed : plan;
        if (problem) {
          if (isQuote(plan) && plan.takeaway) unclearQuotes.add(plan.takeaway);
          if (!unclear || (isQuote(unclear) && !isQuote(plan))) unclear = plan;
        } else aboutFeed = plan;
        refusal = problem ? unclearRefusal(problem) : ABOUT_FEED_REFUSAL;
      }
      logger.warn(`Card plan ${ask} refused`, { reason: refusal });
    }
    if (aboutFeed) return aboutFeed;
    const line = await lineForCard(llm, input, unclearQuotes);
    if (line) return line;
    if (unclear && !isQuote(unclear)) return unclear;
    const sound = planWithoutFullTakeaway(raw, input.body, input) ?? attentionPlan(input.body, input);
    if (sound ?? unclear) return sound ?? unclear;
    const quote = quoteResult((raw as Fields | null)?.takeaway, postSentences(input.body), input);
    return quote.ok ? quote.plan : quotePlan(input.body, input);
  };
}
