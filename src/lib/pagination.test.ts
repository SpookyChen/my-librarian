import { describe, expect, it } from 'vitest';
import { buildPageNumbers, paginateItems } from './pagination';

describe('pagination utilities', () => {
  it('slices pages accurately and clamps out-of-range page numbers', () => {
    const items = Array.from({ length: 55 }, (_, i) => i + 1);

    const p1 = paginateItems(items, 1, 24);
    expect(p1.page).toBe(1);
    expect(p1.totalPages).toBe(3);
    expect(p1.items).toHaveLength(24);
    expect(p1.items[0]).toBe(1);
    expect(p1.items[23]).toBe(24);

    const p3 = paginateItems(items, 99, 24);
    expect(p3.page).toBe(3);
    expect(p3.items).toEqual([49, 50, 51, 52, 53, 54, 55]);

    const empty = paginateItems([], 2, 24);
    expect(empty.page).toBe(1);
    expect(empty.totalPages).toBe(1);
    expect(empty.items).toEqual([]);
  });

  it('builds compact page numbers with ellipsis for large libraries', () => {
    expect(buildPageNumbers(1, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(buildPageNumbers(1, 20)).toEqual([1, 2, 'ellipsis', 20]);
    expect(buildPageNumbers(10, 20)).toEqual([1, 'ellipsis', 9, 10, 11, 'ellipsis', 20]);
    expect(buildPageNumbers(20, 20)).toEqual([1, 'ellipsis', 19, 20]);
  });
});
