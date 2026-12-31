import { describe, expect, it } from 'vitest';
import { findConsensusTension, validateClaim } from '../src/perspective/tension-finder.js';
import type { HashtagPost } from '../src/collect/hashtag-reader.js';

const WORDS = ['liquidity', 'treasury', 'inflation'];

const postsEachMissingOneWord = Array.from({ length: 10 }, (_, i) => ({
  text: WORDS.filter((_, w) => w !== i).join(' '),
})) as unknown as HashtagPost[];

describe('findConsensusTension', () => {
  it('counts each word on its own and never says the posts share all of them', () => {
    const tension = findConsensusTension('#FedMeeting', postsEachMissingOneWord);

    expect(tension?.claim).toBe(
      'Each of these words appears in at least 8 of the 10 top posts under #FedMeeting, ' +
        'not necessarily the same posts for every word: treasury, inflation, liquidity.',
    );
    expect(tension?.evidence).toContain('"liquidity" appears in 9 of 10 top posts');
    expect(validateClaim(tension?.claim ?? '').ok).toBe(true);
  });
});
