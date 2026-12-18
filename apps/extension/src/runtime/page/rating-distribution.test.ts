import { describe, expect, it } from 'vitest';

import { extractRatingDistribution } from './rating-distribution.ts';

function htmlDocument(html: string): Document {
  const document = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  return document;
}

describe('extractRatingDistribution', () => {
  it('parses star rows from percentages and meter widths', () => {
    const document = htmlDocument(`
      <table id="histogramTable">
        <tr><td>5 star</td><td><div class="a-meter"><div class="a-meter-bar" style="width: 70%"></div></div></td><td>70%</td></tr>
        <tr><td>4 star</td><td><div class="a-meter"><div class="a-meter-bar" style="width: 20%"></div></div></td><td>20%</td></tr>
        <tr><td>3 star</td><td><div class="a-meter"><div class="a-meter-bar" style="width: 7%"></div></div></td><td>7%</td></tr>
        <tr><td>2 star</td><td><div class="a-meter"><div class="a-meter-bar" style="width: 2%"></div></div></td><td>2%</td></tr>
        <tr><td>1 star</td><td><div class="a-meter"><div class="a-meter-bar" style="width: 1.2%"></div></div></td><td>1%</td></tr>
      </table>
    `);

    const buckets = extractRatingDistribution(document, ['#histogramTable tr']);

    expect(buckets).toEqual([
      { rating: 5, ratio: 0.7 },
      { rating: 4, ratio: 0.2 },
      { rating: 3, ratio: 0.07 },
      { rating: 2, ratio: 0.02 },
      { rating: 1, ratio: 0.012 },
    ]);
  });

  it('supports data attributes, counts, localized labels and <1% text', () => {
    const document = htmlDocument(`
      <div data-testid="rating-distribution">
        <div data-rating-value="5" data-count="1,200">95%</div>
        <div data-rating-value="4">4%</div>
        <div data-rating-value="1"><span>&lt;1%</span></div>
      </div>
    `);

    expect(
      extractRatingDistribution(document, [
        '[data-testid="rating-distribution"] [data-rating-value]',
      ]),
    ).toEqual([
      { rating: 5, ratio: 0.95, count: 1200 },
      { rating: 4, ratio: 0.04 },
      { rating: 1, ratio: 0.01 },
    ]);
  });

  it('returns undefined when no valid histogram rows exist', () => {
    const document = htmlDocument('<div class="reviews"><span>4.9 out of 5</span></div>');
    expect(extractRatingDistribution(document, ['#histogramTable tr'])).toBeUndefined();
  });
});
