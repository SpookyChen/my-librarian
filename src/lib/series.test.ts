import { describe, expect, it } from 'vitest';
import {
  normalizeTitleForCompare,
  sortSeriesItems,
  toHalfWidth,
  type SeriesSearchItem,
} from './series';

describe('series helpers', () => {
  it('normalizes full-width digits and punctuation for duplicate detection', () => {
    expect(toHalfWidth('偕雲前往北北西（７）')).toBe('偕雲前往北北西(7)');
    expect(normalizeTitleForCompare('偕雲前往北北西(０７)')).toBe(
      normalizeTitleForCompare('偕雲前往北北西（7）'),
    );
    expect(normalizeTitleForCompare('名偵探柯南 01')).toBe(
      normalizeTitleForCompare('名偵探柯南(1)'),
    );
  });

  it('sorts series volumes in natural numeric order including full-width digits', () => {
    const sample: SeriesSearchItem[] = [
      { id: '1', source: 'kingstone', title: '偕雲前往北北西(１０)', authors: [] },
      { id: '2', source: 'kingstone', title: '偕雲前往北北西(２)', authors: [] },
      { id: '3', source: 'kingstone', title: '偕雲前往北北西(１)', authors: [] },
      { id: '4', source: 'kingstone', title: '偕雲前往北北西(７)', authors: [] },
    ];
    expect(sortSeriesItems(sample).map((x) => x.title)).toEqual([
      '偕雲前往北北西(１)',
      '偕雲前往北北西(２)',
      '偕雲前往北北西(７)',
      '偕雲前往北北西(１０)',
    ]);
  });
});
