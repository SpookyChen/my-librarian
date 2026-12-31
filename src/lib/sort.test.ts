import { describe, expect, it } from 'vitest';
import type { BookRecord } from '../types/book';
import { normalizePublishedDateKey, sortBooks } from './sort';

function makeBook(overrides: Partial<BookRecord> & { isbn: string }): BookRecord {
  return {
    title: 'Sample',
    authors: [],
    source: 'worker',
    lookupStatus: 'resolved',
    status: 'unread',
    tags: [],
    scannedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('sortBooks', () => {
  it('normalizes varied publishedDate strings accurately', () => {
    expect(normalizePublishedDateKey('2024-05-27')).toBe(20240527);
    expect(normalizePublishedDateKey('202302')).toBe(20230200);
    expect(normalizePublishedDateKey('2021/3/5')).toBe(20210305);
    expect(normalizePublishedDateKey('2020')).toBe(20200000);
    expect(normalizePublishedDateKey(undefined)).toBeNull();
  });

  it('sorts by publishedDate and keeps missing dates at the bottom in both directions', () => {
    const books = [
      makeBook({ isbn: '1', title: '無日期', publishedDate: undefined }),
      makeBook({ isbn: '2', title: '舊書', publishedDate: '2014-04-25' }),
      makeBook({ isbn: '3', title: '新書', publishedDate: '2026-08-01' }),
    ];

    expect(
      sortBooks(books, { field: 'publishedDate', direction: 'desc' }).map((b) => b.isbn),
    ).toEqual(['3', '2', '1']);

    expect(
      sortBooks(books, { field: 'publishedDate', direction: 'asc' }).map((b) => b.isbn),
    ).toEqual(['2', '3', '1']);
  });

  it('sorts by scannedAt (建檔日期) asc and desc', () => {
    const books = [
      makeBook({ isbn: '1', scannedAt: '2026-01-01T00:00:00.000Z' }),
      makeBook({ isbn: '2', scannedAt: '2026-03-01T00:00:00.000Z' }),
      makeBook({ isbn: '3', scannedAt: '2026-02-01T00:00:00.000Z' }),
    ];

    expect(sortBooks(books, { field: 'scannedAt', direction: 'desc' }).map((b) => b.isbn)).toEqual([
      '2',
      '3',
      '1',
    ]);
    expect(sortBooks(books, { field: 'scannedAt', direction: 'asc' }).map((b) => b.isbn)).toEqual([
      '1',
      '3',
      '2',
    ]);
  });

  it('sorts by title with natural numeric order', () => {
    const books = [
      makeBook({ isbn: '1', title: 'Book 10' }),
      makeBook({ isbn: '2', title: 'Book 2' }),
      makeBook({ isbn: '3', title: 'Book 1' }),
    ];

    expect(sortBooks(books, { field: 'title', direction: 'asc' }).map((b) => b.isbn)).toEqual([
      '3',
      '2',
      '1',
    ]);
    expect(sortBooks(books, { field: 'title', direction: 'desc' }).map((b) => b.isbn)).toEqual([
      '1',
      '2',
      '3',
    ]);
  });
});
