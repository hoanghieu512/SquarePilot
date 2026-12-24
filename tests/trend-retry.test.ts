import { describe, expect, it, vi } from 'vitest';

const fetchRenderedHtml = vi.fn();
vi.mock('../src/collect/browser.js', () => ({ fetchRenderedHtml }));
vi.mock('../src/collect/parse-trends.js', () => ({ parseTrends: (html: string) => [html] }));

const { fetchTrends } = await import('../src/collect/trend-collector.js');

describe('fetchTrends', () => {
  it('waits for the network and loads the page once more after a failed load', async () => {
    fetchRenderedHtml.mockReset();
    fetchRenderedHtml
      .mockRejectedValueOnce(new Error('page.goto: net::ERR_NAME_NOT_RESOLVED'))
      .mockResolvedValueOnce('page');
    const wait = vi.fn(async () => true);
    expect(await fetchTrends(false, wait)).toEqual(['page']);
    expect(wait).toHaveBeenCalledTimes(1);
  });

  it('reports the second failure', async () => {
    fetchRenderedHtml.mockReset();
    fetchRenderedHtml.mockRejectedValue(new Error('page.goto: Timeout 60000ms exceeded.'));
    await expect(fetchTrends(false, async () => true)).rejects.toThrow(/Timeout/);
    expect(fetchRenderedHtml).toHaveBeenCalledTimes(2);
  });

  it('does not load again while the network stays down', async () => {
    fetchRenderedHtml.mockReset();
    fetchRenderedHtml.mockRejectedValue(new Error('page.goto: net::ERR_INTERNET_DISCONNECTED'));
    await expect(fetchTrends(false, async () => false)).rejects.toThrow(/DISCONNECTED/);
    expect(fetchRenderedHtml).toHaveBeenCalledTimes(1);
  });
});
