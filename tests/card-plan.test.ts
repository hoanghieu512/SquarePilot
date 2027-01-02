import { describe, expect, it, vi } from 'vitest';
import { attentionPlan, createCardPlanner, quotePlan, postSentences, verifyPlan } from '../src/compose/card-plan.js';
import { LlmError, type LlmClient } from '../src/llm/client.js';

const RATIO_BODY = [
  '#BTCNears$50K',
  '',
  'A lot of people are watching $BTC near $50K. The tag has 61,244 views across just 241 posts. That comes out to 254 views per post.',
  '',
  "The attention is already here. The confidence isn't. That's the whole signal.",
  '',
  '*Not financial advice.*',
].join('\n');
const COUNT_BODY = [
  '#Tag',
  '',
  'Ten of the 11 top posts under this hashtag say "berkshire". 3 of 5 say "value".',
  '',
  "That's one script running down the feed.",
].join('\n');
const COMPARE_BODY = [
  '#Tag',
  '',
  'Another top post says more than $200 BILLION has disappeared, with approximately $1.86 BILLION in positions liquidated. It joined in 2021. Volume rose 12% and then 13%.',
  '',
  'One is a scoreboard. The other is a mechanism.',
].join('\n');
const CONTRAST_BODY = [
  '#Tag',
  '',
  '8 of the 10 top posts say "capital".',
  '',
  "I'd call this a markdown first, and I wouldn't call it an exit until something shows those coins were sold. Shared words aren't shared understanding.",
].join('\n');
const opts = { currentYear: 2026 };
const at = (body: string, text: string) => postSentences(body).findIndex((s) => s.text === text) + 1;

describe('postSentences', () => {
  it('numbers the sentences of the post without its hashtag line and disclaimer', () => {
    const texts = postSentences(RATIO_BODY).map((s) => s.text);
    expect(texts[0]).toBe('A lot of people are watching $BTC near $50K.');
    expect(texts.at(-1)).toBe("That's the whole signal.");
    expect(texts).toHaveLength(6);
  });
});

describe('verifyPlan', () => {
  const ratio = {
    kind: 'ratio',
    focal: '254',
    label: 'views per post',
    total: '61,244 views',
    base: '241 posts',
    takeaway: [at(RATIO_BODY, 'The attention is already here.'), at(RATIO_BODY, "The confidence isn't.")],
  };

  it('accepts a ratio whose arithmetic holds, with the takeaway in the words of the post', () => {
    expect(verifyPlan(ratio, RATIO_BODY, opts)).toEqual({
      ok: true,
      plan: {
        focal: '254',
        label: 'views per post',
        takeaway: "The attention is already here. The confidence isn't.",
        claimed: false,
        aboutFeed: true,
        graphic: { kind: 'ratio', many: 61244 / 241, total: '61,244 views', base: '241 posts', one: '1 post', unit: 'views' },
      },
    });
  });

  it.each([
    ['a total the post does not state', { total: '71,244 views' }],
    ['a base the post does not state', { base: '240 posts' }],
    ['a focal that is not total divided by base', { focal: '$50K', label: 'people watching $BTC' }],
    ['a focal the post does not state', { focal: '255' }],
    ['a label with words from elsewhere', { label: 'traders per whale' }],
    ['a label with a number of its own', { label: 'views per post in 2025' }],
    ['a label left hanging', { label: 'views per' }],
    ['a label over the cap', { label: 'views per post '.repeat(4).trim() }],
    ['no takeaway', { takeaway: [] }],
    ['sentences that do not follow each other', { takeaway: [1, 3] }],
    ['a sentence that does not exist', { takeaway: [99] }],
    ['a takeaway over the cap', { takeaway: [1, 2, 3] }],
    ['a takeaway across two paragraphs', { takeaway: [3, 4] }],
    ['an unknown kind', { kind: 'pie' }],
  ])('refuses %s', (_name, over) => {
    expect(verifyPlan({ ...ratio, ...over }, RATIO_BODY, opts).ok).toBe(false);
  });

  it.each(['61,244', '241'])('draws two totals the post sets side by side, with %s as the big number', (focal) => {
    const label = focal === '241' ? 'posts across the tag' : 'views across just 241 posts';
    const r = verifyPlan({ ...ratio, focal, label }, RATIO_BODY, opts);
    expect(r).toMatchObject({ ok: true, plan: { focal, graphic: { kind: 'ratio', one: '1 post' } } });
    if (r.ok && r.plan.graphic.kind === 'ratio') expect(r.plan.graphic.many).toBeCloseTo(254.1, 1);
  });

  it('lets the label use the sentence just before the number, not one further back', () => {
    const body = '#T\n\nWhales sold. I read the 11 most-read posts. "Strong" shows up in 9 of 11.\n\nDates are not.';
    const plan = { kind: 'count', part: 9, whole: 11, takeaway: [4] };
    expect(verifyPlan({ ...plan, label: 'most-read posts say "strong"' }, body, opts).ok).toBe(true);
    expect(verifyPlan({ ...plan, label: '"strong" in the most-read posts' }, body, opts).ok).toBe(true);
    expect(verifyPlan({ ...plan, label: 'whales sold' }, body, opts).ok).toBe(false);
  });

  const CUBA =
    '#T\n\n"Military", "Havana" and "president" each appear in 9 of the 10 top posts. "Canel" shows up in 8 of 10.\n\nLoud is cheap.';
  const cubaLabel = (label: string) => {
    const r = verifyPlan({ kind: 'count', part: 9, whole: 10, label, takeaway: [3] }, CUBA, opts);
    return r.ok ? r.plan.label : r.reason;
  };

  it.each([
    ['top posts: "military" and "Havana"', 'top posts say "military" and "Havana"'],
    ['top posts: "military" shows up', 'top posts say "military"'],
    ['"military" in the top posts', 'top posts say "military"'],
    ['"Havana" appear in top posts', 'top posts say "Havana"'],
    ['top posts say "military"', 'top posts say "military"'],
    ['top posts mention president', 'top posts mention president'],
  ])('makes the label %s a sentence after the count', (label, shown) => {
    expect(cubaLabel(label)).toBe(shown);
  });

  it.each(['top posts', 'top posts "military"', 'top posts with "military"', 'military and president', 'top posts: president'])(
    'refuses the label %s, which says nothing about the posts counted',
    (label) => {
      expect(cubaLabel(label)).toMatch(/is not a sentence/);
    },
  );

  it('reads every place the post makes the count, not only the one that names both numbers', () => {
    const body =
      '#T\n\nI read the 11 most-read posts, and 9 of them use the same words: market, liquidated.\n\nNine of eleven sharing a vocabulary settles fast.\n\nLoud is cheap.';
    const plan = { kind: 'count', part: 9, whole: 11, takeaway: [3] };
    expect(verifyPlan({ ...plan, label: 'most-read posts use "liquidated"' }, body, opts).ok).toBe(true);
    expect(verifyPlan({ ...plan, label: 'sharing a vocabulary' }, body, opts).ok).toBe(false);
  });

  it('never takes a disclaimer for a sentence of the post', () => {
    const body = '#T\n\nLoud is cheap, proof is not.\n\nNot investment advice.\n\n*Not financial advice.*';
    expect(postSentences(body).map((s) => s.text)).toEqual(['Loud is cheap, proof is not.']);
    expect(quotePlan(body, opts)?.takeaway).toBe('Loud is cheap, proof is not.');
  });

  it('accepts a small whole number the post states', () => {
    const body = '#T\n\nThe Fear and Greed Index dropped to 5 points.\n\nDates are not.';
    const plan = { kind: 'number', label: 'points on the Fear and Greed Index', takeaway: [2] };
    expect(verifyPlan({ ...plan, focal: '5' }, body, opts)).toMatchObject({ ok: true, plan: { focal: '5' } });
    expect(verifyPlan({ ...plan, focal: '6' }, body, opts).ok).toBe(false);
  });

  it('refuses a ratio card whose number is not the result of the division', () => {
    const body = RATIO_BODY.replace('254 views per post', '300 views per post');
    expect(verifyPlan({ ...ratio, focal: '300' }, body, opts)).toEqual({
      ok: false,
      reason: '300 is neither of the two totals, nor 61,244 views divided by 241 posts',
    });
  });

  it('names the count the post does not make', () => {
    const plan = { kind: 'count', part: 9, whole: 11, label: 'top posts', takeaway: [3] };
    expect(verifyPlan(plan, COUNT_BODY, opts)).toEqual({ ok: false, reason: 'the post does not say 9 of 11' });
  });

  const post = (text: string) => `#T\n\n${text}\n\nDates are not.`;
  const check = (plan: Record<string, unknown>, text: string, extra = {}) =>
    verifyPlan({ takeaway: [postSentences(post(text)).length], ...plan }, post(text), { ...opts, ...extra });

  it.each([
    ['5', 'The team unlocked 5 million tokens.', 'tokens'],
    ['10', 'The team unlocked 10 million tokens.', 'tokens'],
    ['10', 'The supply cut is 10-12%.', 'supply cut'],
    ['10', 'The supply cut is 10 to 12%.', 'supply cut'],
    ['24', 'The trading is 24/7.', 'trading'],
    ['5', 'The trading took 5-day pauses.', 'trading pauses'],
  ])('refuses %s cut out of a bigger figure in "%s"', (focal, text, label) => {
    expect(check({ kind: 'number', focal, label }, text).ok).toBe(false);
  });

  const VIEWS = { kind: 'ratio', total: '31,707 views', base: '53 posts' };

  it('refuses a total under a label that calls it an average', () => {
    const text = '31,707 views on 53 posts, 598 views per post.';
    expect(check({ ...VIEWS, focal: '31,707', label: 'views per post' }, text).ok).toBe(false);
    expect(check({ ...VIEWS, focal: '31,707', label: 'views on 53 posts' }, text).ok).toBe(true);
  });

  it('refuses an average given as the total', () => {
    const text = 'That is 598 views per post. The tag has 31,707 views on 53 posts.';
    expect(check({ ...VIEWS, focal: '598', label: 'views', total: '598 views' }, text).ok).toBe(false);
  });

  it('refuses a scale word as the noun of a total', () => {
    const plan = { kind: 'ratio', focal: '20', label: 'posts', total: '500 million', base: '20 posts' };
    expect(check(plan, '500 million views on 20 posts.').ok).toBe(false);
  });

  it.each([
    ['12 addresses', '1 address'],
    ['12 companies', '1 company'],
    ['12 exchanges', '1 exchange'],
    ['12 people', '1 person'],
  ])('names one of %s as %s', (base, one) => {
    const plan = { kind: 'ratio', focal: '900', label: 'transfers', total: '900 transfers', base };
    expect(check(plan, `900 transfers came from ${base}.`)).toMatchObject({ ok: true, plan: { graphic: { one } } });
  });

  it.each(['million tokens moved', 'percent of holders moved'])('refuses a count out of 11 %s', (rest) => {
    expect(check({ kind: 'count', part: 9, whole: 11, label: 'moved' }, `9 of 11 ${rest}.`).ok).toBe(false);
  });

  it.each([
    ['45k', 'BTC price hit 45k.'],
    ['$2 billion', 'BTC price wiped $2 billion.'],
  ])('refuses %s again when an earlier card showed it as the post writes it', (focal, text) => {
    const plan = { kind: 'number', focal, label: 'btc price' };
    expect(check(plan, text).ok).toBe(true);
    expect(check(plan, text, { excludeFocal: [focal] }).ok).toBe(false);
  });

  it('marks a quoted count or ratio as a claim, but not a count of the posts themselves', () => {
    const count = { kind: 'count', part: 9, whole: 11 };
    expect(check({ ...count, label: 'banks cut rates' }, 'Another claims 9 of 11 banks cut rates.')).toMatchObject({
      plan: { claimed: true },
    });
    expect(check({ ...count, label: 'top posts claim a rally' }, '9 of 11 top posts claim a rally.')).toMatchObject({
      plan: { claimed: false },
    });
    const ratio = { kind: 'ratio', focal: '900', label: 'transfers', total: '900 transfers', base: '12 wallets' };
    expect(check(ratio, 'One post says 900 transfers came from 12 wallets.')).toMatchObject({ plan: { claimed: true } });
    expect(check({ ...VIEWS, focal: '31,707', label: 'views' }, 'Another day, 31,707 views on 53 posts.')).toMatchObject({
      plan: { claimed: false },
    });
  });

  it('refuses a label that stops on a word leading into the number', () => {
    const plan = { kind: 'number', focal: '$47,000', label: 'BTC bounced back toward' };
    expect(check(plan, 'BTC bounced back toward $47,000.').ok).toBe(false);
  });

  it('refuses to set a gain against a loss', () => {
    const plan = { kind: 'compare', focal: '+9%', label: 'gold', other: '-3%', other_label: 'btc' };
    expect(check(plan, 'Gold moved +9% and BTC moved -3%.').ok).toBe(false);
    expect(check({ ...plan, other: '+3%' }, 'Gold moved +9% and BTC moved +3%.').ok).toBe(true);
  });

  it('leaves out emoji, which the card fonts cannot draw', () => {
    const body = '#T\n\nBTC price hit $45K.\n\nNobody is reading \u{1F440}. \u{1F680}\u{FE0F} Still true.';
    const r = verifyPlan({ kind: 'number', focal: '$45K', label: 'btc price \u{1F680}', takeaway: [2] }, body, opts);
    expect(r).toMatchObject({ ok: true, plan: { label: 'btc price' } });
    expect(r.ok && r.plan.takeaway).toMatch(/^Nobody is reading\./);
    expect(r.ok && r.plan.takeaway).not.toMatch(/\p{Extended_Pictographic}|\u{FE0F}/u);
  });

  it('refuses a number already shown for this draft', () => {
    expect(verifyPlan(ratio, RATIO_BODY, { ...opts, excludeFocal: ['254'] }).ok).toBe(false);
  });

  it('reads a count written with a number word and writes it in digits', () => {
    const r = verifyPlan(
      { kind: 'count', part: 10, whole: 11, label: 'top posts say "berkshire"', takeaway: [3] },
      COUNT_BODY,
      opts,
    );
    expect(r).toMatchObject({ ok: true, plan: { focal: '10 of 11', graphic: { kind: 'count', part: 10, whole: 11 } } });
  });

  const SPLIT =
    'Among the 10 top posts here, "bitcoin" shows up in 9. "Recovery" shows up in 8, and so does "bernstein".';

  it.each([
    [9, 'top posts mention bitcoin'],
    [8, 'top posts mention recovery'],
  ])('accepts a count of %i whose total is given once, for the whole paragraph', (part, label) => {
    expect(check({ kind: 'count', part, whole: 10, label }, SPLIT)).toMatchObject({
      ok: true,
      plan: { focal: `${part} of 10`, claimed: false, graphic: { kind: 'count', part, whole: 10 } },
    });
  });

  it('keeps the word counted in one sentence off the number of the next', () => {
    expect(check({ kind: 'count', part: 8, whole: 10, label: 'top posts mention bitcoin' }, SPLIT).ok).toBe(false);
  });

  it.each([
    ['a part the post does not give', 7, 10, SPLIT],
    ['a total the post does not give', 9, 12, SPLIT],
    ['a part of a nearer total', 3, 10, 'Among the 10 top posts, few agree. I read 5 older posts, and "bitcoin" shows up in 3.'],
    ['a total named only after the part', 3, 10, 'It shows up in 3. Among the 10 top posts, few agree.'],
    ['a part that is an amount', 9, 10, 'Among the 10 top posts, one saw a gain in 9 million tokens.'],
    ['a part that is a percentage', 9, 10, 'Among the 10 top posts, one saw a rise in 9% of coins.'],
    ['a part that counts something else', 9, 10, 'Among the 10 top posts, one saw a rally in 9 days.'],
  ])('refuses %s', (_name, part, whole, text) => {
    expect(check({ kind: 'count', part, whole, label: 'top posts' }, text).ok).toBe(false);
  });

  it('refuses a total from another paragraph', () => {
    const body = '#T\n\nI read the 10 top posts.\n\n"Bitcoin" shows up in 9.\n\nDates are not.';
    expect(verifyPlan({ kind: 'count', part: 9, whole: 10, label: 'bitcoin shows', takeaway: [3] }, body, opts).ok).toBe(false);
  });

  it('takes a sentence of the post when no number is worth the card, and not the same one twice', () => {
    const plan = { kind: 'quote', takeaway: [2] };
    const text = 'Drafts are due by January 2027.';
    expect(check(plan, text)).toEqual({
      ok: true,
      plan: { focal: '', label: '', takeaway: 'Dates are not.', claimed: false, graphic: { kind: 'quote' } },
    });
    expect(check(plan, text, { excludeFocal: ['Dates are not.'] }).ok).toBe(false);
    expect(check({ ...plan, takeaway: [9] }, text).ok).toBe(false);
  });

  it('refuses a quote while the post has a count or views per post left to draw', () => {
    const quote = { kind: 'quote' };
    expect(check(quote, SPLIT)).toEqual({ ok: false, reason: 'the post has something to draw: 9 of 10, 8 of 10' });
    expect(check(quote, SPLIT, { excludeFocal: ['9 of 10', '8 of 10'] }).ok).toBe(true);
    expect(check(quote, 'The tag has 61,244 views across 241 posts, or 254 views per post.').ok).toBe(false);
  });

  it('refuses a long quote when the post has a short one, and takes it when there is none', () => {
    const long = 'A target with no failure condition cannot be checked until it is too late to act.';
    const quote = { kind: 'quote', takeaway: [1] };
    expect(verifyPlan(quote, `#T\n\n${long}\n\nWaiting is not analysis.`, opts).ok).toBe(false);
    expect(verifyPlan(quote, `#T\n\n${long}`, opts).ok).toBe(true);
  });

  it('refuses a count the post does not make', () => {
    const plan = { kind: 'count', part: 9, whole: 11, label: 'top posts say "berkshire"', takeaway: [3] };
    expect(verifyPlan(plan, COUNT_BODY, opts).ok).toBe(false);
  });

  const compare = {
    kind: 'compare',
    focal: '$1.86 BILLION',
    label: 'positions liquidated',
    other: '$200 BILLION',
    other_label: 'disappeared',
    takeaway: [4, 5],
  };

  it('accepts a comparison, shortens the units and marks a reported figure as a claim', () => {
    const r = verifyPlan(compare, COMPARE_BODY, opts);
    expect(r).toMatchObject({
      ok: true,
      plan: {
        focal: '$1.86B',
        claimed: true,
        takeaway: 'One is a scoreboard. The other is a mechanism.',
        graphic: { kind: 'compare', other: '$200B', otherLabel: 'disappeared' },
      },
    });
    if (r.ok && r.plan.graphic.kind === 'compare') expect(r.plan.graphic.share).toBeCloseTo(0.0093);
  });

  it.each([
    ['numbers of different units', { other: '12%', other_label: 'volume rose' }],
    ['a number with itself', { focal: '12%', label: 'volume', other: '12%', other_label: 'volume' }],
  ])('refuses a comparison of %s', (_name, over) => {
    expect(verifyPlan({ ...compare, ...over }, COMPARE_BODY, opts).ok).toBe(false);
  });

  it('accepts two numbers that barely differ, since columns show it', () => {
    const close = { ...compare, focal: '12%', label: 'volume', other: '13%', other_label: 'volume' };
    expect(verifyPlan(close, COMPARE_BODY, opts)).toMatchObject({ ok: true, plan: { graphic: { kind: 'compare', other: '13%' } } });
  });

  it('refuses a bare year as the big number', () => {
    expect(verifyPlan({ kind: 'number', focal: '2021', label: 'joined', takeaway: [4] }, COMPARE_BODY, opts).ok).toBe(false);
  });

  it('refuses anything that is not a plan', () => {
    for (const raw of [null, 'x', [], {}]) expect(verifyPlan(raw, RATIO_BODY, opts).ok).toBe(false);
  });
});

describe('a contrast', () => {
  const plan = (text: string, is: string, not: string) =>
    verifyPlan({ kind: 'contrast', is, not, takeaway: [1] }, `#T\n\nNumbers move.\n\n${text}`, opts);

  it.each([
    ["I'd call this a markdown first, and I wouldn't call it an exit until something changes.", 'markdown', 'an exit'],
    ["You aren't looking at a debate. You're looking at a settled framing.", 'settled framing', 'debate'],
    ["Agreement on vocabulary isn't agreement on evidence.", 'vocabulary', 'evidence'],
    ["The attention is already here. The confidence isn't.", 'attention', 'confidence'],
    ['It is a forecast rather than a decision.', 'forecast', 'decision'],
    ["It isn't a rally, it's a squeeze.", 'squeeze', 'rally'],
    ['The plan asks for government reviews of models and stops short of a full pause.', 'government reviews', 'full pause'],
    ['The bill offered a review. It stopped short of a ban.', 'review', 'ban'],
    ['The plan asks for government reviews of models and stops short of a full pause.', 'review', 'pause'],
    ["These are markdowns. They aren't exits.", 'markdown', 'exit'],
  ])('takes the two sides of: %s', (text, is, not) => {
    expect(plan(text, is, not)).toMatchObject({ ok: true, plan: { focal: '', graphic: { kind: 'contrast' } } });
  });

  it.each([
    ['the sides swapped', "I'd call this a markdown, and I wouldn't call it an exit.", 'exit', 'markdown'],
    ['a side the post never denies', 'It could be a markdown or an exit.', 'markdown', 'exit'],
    ['a side that is only doubted', "It is a markdown. I can't tell whether it is an exit.", 'markdown', 'exit'],
    ['a side the post says it does reach', "It starts as a review and doesn't stop short of a ban.", 'review', 'ban'],
    ['not only', 'It is a markdown and not only an exit.', 'markdown', 'exit'],
    ['two paragraphs', "It is a markdown.\n\nIt isn't an exit.", 'markdown', 'exit'],
    ['words from elsewhere', "It is a markdown, it isn't an exit.", 'discount', 'exit'],
    ['one word in two forms', "It is a review, it isn't reviews.", 'review', 'reviews'],
    ['a longer word that only starts the same', "It is a reviewer, it isn't an exit.", 'review', 'exit'],
    ['a pronoun', "It is a markdown, it isn't an exit.", 'it', 'exit'],
    ['a long term', "It is a very slow and steady markdown, it isn't an exit.", 'very slow and steady markdown', 'exit'],
  ])('refuses %s', (_name, text, is, not) => {
    expect(plan(text, is, not).ok).toBe(false);
  });

  it('marks a reported contrast as a claim, and is not drawn twice for a post', () => {
    const text = "One top post says it is a markdown, it isn't an exit.";
    expect(plan(text, 'markdown', 'exit')).toMatchObject({ ok: true, plan: { claimed: true } });
    const raw = { kind: 'contrast', is: 'markdown', not: 'exit', takeaway: [2] };
    expect(verifyPlan(raw, CONTRAST_BODY, { ...opts, excludeFocal: ['Markdown'] }).ok).toBe(false);
  });
});

describe('attentionPlan', () => {
  it('draws the views per post a draft works out, with no model', () => {
    expect(attentionPlan(RATIO_BODY, opts)).toMatchObject({ focal: '254', label: 'views per post', graphic: { kind: 'ratio' } });
  });
  it('gives nothing when the post has no such figure or it was shown', () => {
    expect(attentionPlan(COUNT_BODY, opts)).toBeNull();
    expect(attentionPlan(RATIO_BODY, { ...opts, excludeFocal: ['254'] })).toBeNull();
  });
});

describe('a list under its introduction', () => {
  const body = ['#Tag', '', 'I read the 11 most-read posts here:', '', '- "judge" shows up in 11 of 11', '- "single" in 10 of 11'].join('\n');

  it('labels an item with the words of the line that introduces the list', () => {
    const plan = { kind: 'count', part: 10, whole: 11, label: 'most-read posts say "single"', takeaway: [1] };
    expect(verifyPlan(plan, body, opts)).toMatchObject({ ok: true, plan: { focal: '10 of 11' } });
  });
});

describe('createCardPlanner', () => {
  const good = JSON.stringify({ kind: 'number', focal: '254', label: 'views per post', takeaway: [4, 5] });
  const contrast = JSON.stringify({ kind: 'contrast', is: 'markdown', not: 'exit', takeaway: [3] });
  const count = JSON.stringify({ kind: 'count', part: 8, whole: 10, label: 'top posts say "capital"', takeaway: [3] });
  type Call = { purpose: string; user: string; system: string };
  const planner = (complete: ReturnType<typeof vi.fn>) =>
    createCardPlanner({
      complete: async (call: Call) => (call.purpose === 'card-check' ? { text: '{"clear": true}' } : complete(call)),
    } as unknown as LlmClient);

  it('asks once when the first answer holds', async () => {
    const complete = vi.fn(async () => ({ text: `Here:\n${contrast}` }));
    const plan = await planner(complete)({ body: CONTRAST_BODY, currentYear: 2026, excludeFocal: [], draftId: 7 });
    expect(plan?.graphic).toEqual({ kind: 'contrast', is: 'Markdown', not: 'Exit' });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete.mock.calls[0]![0]).toMatchObject({ purpose: 'card-plan', tier: 'free', draftId: 7 });
  });

  it('asks for the main point when the plan only counts posts', async () => {
    const texts = [count, contrast];
    const complete = vi.fn(async () => ({ text: texts.shift()! }));
    const plan = await planner(complete)({ body: CONTRAST_BODY, currentYear: 2026, excludeFocal: [] });
    expect(plan?.graphic.kind).toBe('contrast');
    expect((complete.mock.calls[1]![0] as { user: string }).user).toContain('counts posts or views');
  });

  it('draws the count after all when the model has nothing better', async () => {
    const same = vi.fn(async () => ({ text: count }));
    expect((await planner(same)({ body: CONTRAST_BODY, currentYear: 2026, excludeFocal: [] }))?.focal).toBe('8 of 10');
    expect(same).toHaveBeenCalledTimes(2);

    const texts = [count];
    const worse = vi.fn(async () => ({ text: texts.shift() ?? '{}' }));
    expect((await planner(worse)({ body: CONTRAST_BODY, currentYear: 2026, excludeFocal: [] }))?.focal).toBe('8 of 10');
    expect(worse).toHaveBeenCalledTimes(4);
  });

  it('keeps the count when the second call fails', async () => {
    const complete = vi.fn().mockResolvedValueOnce({ text: count }).mockRejectedValueOnce(new LlmError('down', false));
    expect((await planner(complete)({ body: CONTRAST_BODY, currentYear: 2026, excludeFocal: [] }))?.focal).toBe('8 of 10');
  });

  it('tells the model how the last cards were drawn', async () => {
    const complete = vi.fn(async () => ({ text: contrast }));
    await planner(complete)({ body: CONTRAST_BODY, currentYear: 2026, excludeFocal: [], recentKinds: ['count', 'number'] });
    expect((complete.mock.calls[0]![0] as { user: string }).user).toContain('drawn as: count, number');
  });

  it('asks again with the reason, then draws the views per post', async () => {
    const complete = vi.fn(async () => ({ text: good.replace('254', '999') }));
    const plan = await planner(complete)({ body: RATIO_BODY, currentYear: 2026, excludeFocal: [] });
    expect(plan).toMatchObject({ focal: '254', graphic: { kind: 'ratio' } });
    expect(complete).toHaveBeenCalledTimes(4);
    expect((complete.mock.calls[1]![0] as { user: string }).user).toContain('999');
  });

  it('keeps a sound drawing when only the takeaway is wrong twice, with the first sentence that fits', async () => {
    const complete = vi.fn(async () => ({ text: good.replace('[4,5]', '[4,6]') }));
    const plan = await planner(complete)({ body: RATIO_BODY, currentYear: 2026, excludeFocal: [] });
    expect(complete).toHaveBeenCalledTimes(3);
    expect(plan).toMatchObject({ focal: '254', takeaway: 'The attention is already here.' });
  });

  const checked = (plans: string[], problemWith: (card: string) => string | null) => {
    const calls: Call[] = [];
    const complete = async (call: Call) => {
      calls.push(call);
      if (call.purpose === 'card-plan') return { text: plans.shift() ?? '{}' };
      if (call.user.includes('## Post')) return { text: '{"clear": true}' };
      const problem = problemWith(call.user);
      return { text: JSON.stringify({ understood: 'a claim', clear: !problem, ...(problem ? { problem } : {}) }) };
    };
    return { calls, plan: createCardPlanner({ complete } as unknown as LlmClient) };
  };
  const input = { body: CONTRAST_BODY, currentYear: 2026, excludeFocal: [] };

  it('plans again, with the reason, when a stranger does not get the card', async () => {
    const { calls, plan } = checked([contrast, count, count], (card) => (card.includes('Markdown') ? 'markdown of what' : null));
    expect((await plan(input))?.focal).toBe('8 of 10');
    expect(calls.filter((c) => c.purpose === 'card-plan')[1]!.user).toContain('markdown of what');
  });

  it('shows the first reader the card alone, and only then compares with the post', async () => {
    const { calls, plan } = checked([contrast], () => null);
    await plan(input);
    const checks = calls.filter((c) => c.purpose === 'card-check');
    expect(checks).toHaveLength(2);
    expect(checks[0]!.user).toContain('Very large: "Markdown"');
    expect(checks[0]!.user).not.toContain("I'd call this a markdown first");
    expect(checks[1]!.user).toContain("I'd call this a markdown first");
  });

  it('writes out one clear sentence when no drawing is understood', async () => {
    const line = "Shared words aren't shared understanding.";
    const sentence = JSON.stringify({ sentence: at(CONTRAST_BODY, line) });
    const { plan } = checked([contrast, contrast.replace('[3]', '[1]'), '{}', '{}', '{}', sentence], (card) =>
      card.includes('Very large') ? 'unclear' : null,
    );
    expect(await plan(input)).toMatchObject({ graphic: { kind: 'quote' }, takeaway: line });
  });

  it('still draws the plan when nothing at all is understood', async () => {
    const { plan } = checked([contrast], () => 'unclear');
    expect((await plan(input))?.graphic.kind).toBe('contrast');
  });

  describe('after a stranger did not get a quoted line', () => {
    const body = [
      '#Tag',
      '',
      'Reviews are not a brake on the work.',
      '',
      'Watch the verb they use. The review is the real story here. A pause would end the work and it is not a brake.',
    ].join('\n');
    const vague = 'Watch the verb they use.';
    const clearLine = 'The review is the real story here.';
    const quote = JSON.stringify({ kind: 'quote', takeaway: [at(body, vague)] });
    const drawing = JSON.stringify({ kind: 'contrast', is: 'pause', not: 'brake', takeaway: [1] });
    const pick = (line: string) => JSON.stringify({ sentence: at(body, line) });
    const quoteInput = { body, currentYear: 2026, excludeFocal: [] as string[] };
    const vagueOnly = (card: string) => (card.includes(vague) ? 'which verb' : null);
    const offered = (calls: Call[]) => calls.filter((c) => c.user.includes('## Sentences to pick from')).map((c) => c.user.split('## Sentences to pick from')[1]!);

    it('offers the other sentences only, and draws the one that is understood', async () => {
      const { calls, plan } = checked(['{}', quote, '{}', '{}', pick(clearLine)], vagueOnly);
      expect(await plan(quoteInput)).toMatchObject({ graphic: { kind: 'quote' }, takeaway: clearLine });
      expect(offered(calls)).toHaveLength(1);
      expect(offered(calls)[0]).toContain(clearLine);
      expect(offered(calls)[0]).not.toContain(vague);
    });

    it('does not draw it because the model sent it twice', async () => {
      const { plan } = checked(['{}', quote, quote, pick(clearLine)], vagueOnly);
      expect((await plan(quoteInput))?.takeaway).toBe(clearLine);
    });

    it('prefers a drawing that was not understood either', async () => {
      const { plan } = checked(['{}', quote, drawing, '{}', '{}', '{}'], () => 'unclear');
      expect((await plan(quoteInput))?.graphic.kind).toBe('contrast');
    });

    it('draws it after all when the post has nothing else', async () => {
      const { plan } = checked(['{}', quote, '{}', '{}', '{}'], () => 'unclear');
      expect((await plan(quoteInput))?.takeaway).toBe(vague);
    });

    it('leaves out a sentence already on a card for this post', async () => {
      const { calls, plan } = checked(['{}', '{}', '{}', pick(clearLine)], () => null);
      expect((await plan({ ...quoteInput, excludeFocal: [vague] }))?.takeaway).toBe(clearLine);
      expect(offered(calls)[0]).not.toContain(vague);
    });
  });

  it('draws an unchecked plan when the check itself fails', async () => {
    const complete = vi.fn().mockResolvedValueOnce({ text: contrast }).mockRejectedValue(new LlmError('down', false));
    const plan = await createCardPlanner({ complete } as unknown as LlmClient)(input);
    expect(plan?.graphic.kind).toBe('contrast');
  });

  it('keeps the drawing without a takeaway when no sentence fits', async () => {
    const complete = vi.fn(async () => ({ text: good.replace('[4,5]', '"none"') }));
    const plan = await planner(complete)({ body: RATIO_BODY, currentYear: 2026, excludeFocal: [] });
    expect(plan?.focal).toBe('254');
    expect(plan?.takeaway).toBeUndefined();
  });

  it('shows the sentence the model chose when both its numbers are refused', async () => {
    const body = '#T\n\nDrafts are due by January 2027.\n\nDates are not.';
    const text = JSON.stringify({ kind: 'number', focal: '2027', label: 'drafts', takeaway: [2] });
    const plan = await planner(vi.fn(async () => ({ text })))({ body, currentYear: 2026, excludeFocal: [] });
    expect(plan).toMatchObject({ takeaway: 'Dates are not.', graphic: { kind: 'quote' } });
  });

  it('tells the model which counts it can draw', async () => {
    const body = '#T\n\nAmong the 10 top posts, "bitcoin" shows up in 9.\n\nDates are not.';
    const complete = vi.fn(async () => ({ text: '{}' }));
    await planner(complete)({ body, currentYear: 2026, excludeFocal: [] });
    expect((complete.mock.calls[0]![0] as { user: string }).user).toContain('9 of 10');
  });

  it('never loses the post to a failed call', async () => {
    const complete = vi.fn(async () => {
      throw new LlmError('down', false);
    });
    expect(await planner(complete)({ body: RATIO_BODY, currentYear: 2026, excludeFocal: [] })).toBeNull();
    expect(complete).toHaveBeenCalledTimes(1);
  });
});

describe('quotePlan', () => {
  const body = '#T\n\nWho wins in 2027?\n\nA target is not a plan. No.\n\n*Not financial advice.*';
  it('takes the last full sentence that is not a question, with no model', () => {
    expect(quotePlan(body, opts)).toMatchObject({ takeaway: 'A target is not a plan.', graphic: { kind: 'quote' } });
  });
  it('prefers a short sentence to a later long one', () => {
    const long = 'A target with no failure condition cannot be checked until it is too late to act.';
    expect(quotePlan(`#T\n\nWaiting is not analysis.\n\n${long}`, opts)?.takeaway).toBe('Waiting is not analysis.');
  });
  it('gives nothing once every sentence was shown', () => {
    expect(quotePlan(body, { ...opts, excludeFocal: ['A target is not a plan.'] })).toBeNull();
  });
});

describe('attentionPlan totals', () => {
  it('takes the total of the tag, not the average stated before it', () => {
    const body = "#T\n\nThat's 598 views per post. The tag has 31,707 views on 53 posts.";
    expect(attentionPlan(body, opts)).toMatchObject({ focal: '598', graphic: { total: '31,707 views', base: '53 posts' } });
  });
});
