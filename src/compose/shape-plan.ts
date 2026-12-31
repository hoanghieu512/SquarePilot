import { SAME_SHAPE, nearestTo, type ShapeMetrics } from './shape-scorer.js';

export type Rhythm = 'even' | 'mixed' | 'uneven';

export interface ShapePlan {
  paragraphs: number;
  rhythm: Rhythm;
  questionParagraphs: number;
  endsWithQuestion: boolean;
}

export interface PlanLimits {
  paragraphs: [number, number];
  maxQuestionParagraphs: number;
}

export const DEFAULT_LIMITS: PlanLimits = { paragraphs: [4, 10], maxQuestionParagraphs: 2 };

const FEWEST_PARAGRAPHS = 3;
const PARAGRAPH_SLACK = 4;
const CLEARANCE = 0.03;
const TYPICAL_SHORT_SENTENCES = 0.5;

const RHYTHMS: Record<Rhythm, { cv: number; from: number; to: number; ask: string }> = {
  even: { cv: 0.35, from: 0, to: 0.48, ask: 'Keep the paragraphs close to each other in length.' },
  mixed: {
    cv: 0.6,
    from: 0.45,
    to: 0.75,
    ask: 'Make one paragraph a single short line and one clearly longer than the rest.',
  },
  uneven: {
    cv: 0.85,
    from: 0.7,
    to: Infinity,
    ask: 'Make the paragraph lengths very uneven: at least two are a single line of under 8 words, and one is by far the longest.',
  },
};

const RHYTHM_NAMES: Rhythm[] = ['mixed', 'uneven', 'even'];

function metricsOf(plan: ShapePlan, off: { paragraphs: number; cv: number; short: number }): ShapeMetrics {
  return {
    paragraphs: plan.paragraphs + off.paragraphs,
    meanWords: 0,
    cv: RHYTHMS[plan.rhythm].cv + off.cv,
    shortSentenceRatio: TYPICAL_SHORT_SENTENCES + off.short,
    takePosition: null,
    questionParagraphs: plan.questionParagraphs,
    endsWithQuestion: plan.endsWithQuestion,
    opening: 'WORD',
  };
}

function clearance(plan: ShapePlan, recent: ShapeMetrics[]): number {
  const drifts = [-1, 0, 1].flatMap((paragraphs) =>
    [-0.1, 0, 0.1].flatMap((cv) => [-0.1, 0, 0.1].map((short) => ({ paragraphs, cv, short }))),
  );
  return Math.min(...drifts.map((off) => nearestTo(metricsOf(plan, off), recent)));
}

function candidates([fewest, most]: [number, number], maxQuestions: number): ShapePlan[] {
  const middle = (fewest + most) / 2;
  const counts = Array.from({ length: most - fewest + 1 }, (_, i) => fewest + i).sort(
    (a, b) => Math.abs(a - middle) - Math.abs(b - middle),
  );
  const endings = Array.from({ length: maxQuestions + 1 }, (_, n) => n).flatMap((questionParagraphs) =>
    questionParagraphs === 0
      ? [{ questionParagraphs, endsWithQuestion: false }]
      : [
          { questionParagraphs, endsWithQuestion: false },
          { questionParagraphs, endsWithQuestion: true },
        ],
  );
  return RHYTHM_NAMES.flatMap((rhythm) =>
    endings.flatMap((ending) => counts.map((paragraphs) => ({ paragraphs, rhythm, ...ending }))),
  );
}

export function planShape(recent: ShapeMetrics[], limits: PlanLimits = DEFAULT_LIMITS): ShapePlan {
  const [fewest, most] = limits.paragraphs;
  const within = candidates([fewest, most], limits.maxQuestionParagraphs);
  const wider = candidates(
    [Math.max(FEWEST_PARAGRAPHS, fewest - PARAGRAPH_SLACK), most + PARAGRAPH_SLACK],
    limits.maxQuestionParagraphs,
  );
  const scored = [...within, ...wider].map((plan) => ({ plan, room: clearance(plan, recent) }));
  const roomy = scored.find(({ room }) => room >= SAME_SHAPE + CLEARANCE);
  return (roomy ?? scored.reduce((a, b) => (b.room > a.room ? b : a))).plan;
}

function questionInstruction({ questionParagraphs: n, endsWithQuestion }: ShapePlan): string {
  if (n === 0) return 'No question anywhere, and end on a statement.';
  const asked = `Put a question in exactly ${n} paragraph${n === 1 ? '' : 's'}`;
  if (!endsWithQuestion) return `${asked}, not the last one, and end on a statement.`;
  return n === 1 ? 'Ask one question only, as the very last sentence.' : `${asked}, and make a question the very last sentence.`;
}

const paragraphInstruction = (plan: ShapePlan): string => `Write exactly ${plan.paragraphs} paragraphs.`;

export function planInstructions(plan: ShapePlan): string[] {
  return [paragraphInstruction(plan), RHYTHMS[plan.rhythm].ask, questionInstruction(plan)];
}

export function planMisses(here: ShapeMetrics, plan: ShapePlan): string[] {
  const { from, to, ask } = RHYTHMS[plan.rhythm];
  return [
    ...(here.paragraphs === plan.paragraphs
      ? []
      : [`${paragraphInstruction(plan)} The last draft had ${here.paragraphs}.`]),
    ...(here.cv >= from && here.cv <= to ? [] : [ask]),
    ...(here.questionParagraphs === plan.questionParagraphs && here.endsWithQuestion === plan.endsWithQuestion
      ? []
      : [questionInstruction(plan)]),
  ];
}
