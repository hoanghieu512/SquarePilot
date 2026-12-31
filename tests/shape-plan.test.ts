import { describe, expect, it } from 'vitest';
import { planInstructions, planMisses, planShape, type ShapePlan } from '../src/compose/shape-plan.js';
import { SAME_SHAPE, nearestTo, type ShapeMetrics } from '../src/compose/shape-scorer.js';
import { MODE_SPECS, constraintsAsInstructions } from '../src/compose/modes.js';

const shape = (over: Partial<ShapeMetrics> = {}): ShapeMetrics => ({
  paragraphs: 5,
  meanWords: 40,
  cv: 0.6,
  shortSentenceRatio: 0.5,
  takePosition: null,
  questionParagraphs: 0,
  endsWithQuestion: false,
  opening: 'WORD',
  ...over,
});
const CV = { even: 0.35, mixed: 0.6, uneven: 0.85 };
const written = (plan: ShapePlan): ShapeMetrics =>
  shape({
    paragraphs: plan.paragraphs,
    cv: CV[plan.rhythm],
    questionParagraphs: plan.questionParagraphs,
    endsWithQuestion: plan.endsWithQuestion,
  });
const limits = MODE_SPECS.observation.constraints;

describe('planShape', () => {
  it('stays inside the form of the mode when nothing recent is close', () => {
    const plan = planShape([], limits);
    expect(plan.paragraphs).toBe(5);
    expect(plan.questionParagraphs).toBeLessThanOrEqual(limits.maxQuestionParagraphs);
  });

  it('is far from every recent post, those that end on a question and those that do not', () => {
    const recent = [
      shape(),
      shape({ questionParagraphs: 1, endsWithQuestion: true }),
      shape({ paragraphs: 7, cv: 0.4, questionParagraphs: 1 }),
      shape({ paragraphs: 12, cv: 0.5 }),
    ];
    const plan = planShape(recent, limits);
    expect(nearestTo(written(plan), recent)).toBeGreaterThanOrEqual(SAME_SHAPE);
  });

  it('keeps finding room when every post follows the plan', () => {
    let recent: ShapeMetrics[] = [];
    for (let i = 0; i < 30; i++) {
      const next = written(planShape(recent, limits));
      expect(nearestTo(next, recent)).toBeGreaterThanOrEqual(SAME_SHAPE);
      recent = [next, ...recent].slice(0, 10);
    }
  });
});

describe('planMisses', () => {
  const plan: ShapePlan = { paragraphs: 4, rhythm: 'uneven', questionParagraphs: 0, endsWithQuestion: false };

  it('has nothing to say about a draft that followed the plan', () => {
    expect(planMisses(written(plan), plan)).toEqual([]);
  });

  it('asks for the same shape whatever the last draft looked like', () => {
    const drafts = [
      shape({ paragraphs: 6, cv: 0.3, questionParagraphs: 1, endsWithQuestion: true }),
      shape({ paragraphs: 9, cv: 0.4, questionParagraphs: 2 }),
    ];
    const asked = drafts.map((d) => planMisses(d, plan).map((m) => m.replace(/ The last draft had \d+\./, '')));
    expect(asked[0]).toEqual(planInstructions(plan));
    expect(asked[1]).toEqual(planInstructions(plan));
  });

  it('names only what was missed', () => {
    expect(planMisses(shape({ paragraphs: 6, cv: 0.9 }), plan)).toEqual([
      'Write exactly 4 paragraphs. The last draft had 6.',
    ]);
  });
});

describe('the form in the prompt', () => {
  it('gives one paragraph count, the planned one', () => {
    const plan: ShapePlan = { paragraphs: 9, rhythm: 'even', questionParagraphs: 1, endsWithQuestion: true };
    const form = constraintsAsInstructions(MODE_SPECS.observation, plan).join('\n');
    expect(form).toContain('Write exactly 9 paragraphs.');
    expect(form).toContain('Ask one question only, as the very last sentence.');
    expect(form).not.toMatch(/between \d+ and \d+ paragraphs|may contain a question/);
  });
});
