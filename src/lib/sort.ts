import type { BookRecord } from '../types/book';

export type SortField = 'scannedAt' | 'title' | 'publishedDate';
export type SortDirection = 'asc' | 'desc';

export interface SortConfig {
  field: SortField;
  direction: SortDirection;
}

export const DEFAULT_SORT_CONFIG: SortConfig = {
  field: 'scannedAt',
  direction: 'desc',
};

export const DEFAULT_DIRECTION_BY_FIELD: Record<SortField, SortDirection> = {
  scannedAt: 'desc',
  publishedDate: 'desc',
  title: 'asc',
};

const zhCollator = new Intl.Collator('zh-Hant-TW', {
  numeric: true,
  sensitivity: 'base',
});

/**
 * Normalize heterogeneous publishedDate formats ("2024-05-27", "202302", "2025-5", "2020")
 * into a comparable YYYYMMDD integer, or null if absent/unparseable.
 */
export function normalizePublishedDateKey(raw?: string): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Compact YYYYMMDD or YYYYMM (e.g., OpenBD "202302")
  const compact = /^(\d{4})(\d{2})?(\d{2})?$/.exec(trimmed);
  if (compact) {
    const y = Number(compact[1]);
    const m = compact[2] ? Number(compact[2]) : 0;
    const d = compact[3] ? Number(compact[3]) : 0;
    return y * 10000 + m * 100 + d;
  }

  // Separated YYYY-MM-DD / YYYY/MM/DD / YYYY-MM
  const separated = /(\d{4})(?:[-/.](\d{1,2}))?(?:[-/.](\d{1,2}))?/.exec(trimmed);
  if (separated) {
    const y = Number(separated[1]);
    const m = separated[2] ? Number(separated[2]) : 0;
    const d = separated[3] ? Number(separated[3]) : 0;
    return y * 10000 + m * 100 + d;
  }

  return null;
}

export function sortBooks(books: BookRecord[], config: SortConfig): BookRecord[] {
  const factor = config.direction === 'asc' ? 1 : -1;

  return [...books].sort((a, b) => {
    const titleA = a.title ?? '';
    const titleB = b.title ?? '';
    const isbnA = a.isbn ?? '';
    const isbnB = b.isbn ?? '';
    const scannedA = a.scannedAt ?? '';
    const scannedB = b.scannedAt ?? '';

    if (config.field === 'title') {
      const cmp = zhCollator.compare(titleA, titleB);
      return cmp !== 0 ? cmp * factor : isbnA.localeCompare(isbnB);
    }

    if (config.field === 'publishedDate') {
      const ka = normalizePublishedDateKey(a.publishedDate);
      const kb = normalizePublishedDateKey(b.publishedDate);
      // Always place books without publishedDate at the bottom regardless of asc/desc
      if (ka === null && kb === null) return scannedB.localeCompare(scannedA);
      if (ka === null) return 1;
      if (kb === null) return -1;
      if (ka !== kb) return (ka - kb) * factor;
      return zhCollator.compare(titleA, titleB);
    }

    // Default: scannedAt (建檔日期)
    const cmp = scannedA.localeCompare(scannedB);
    return cmp !== 0 ? cmp * factor : isbnA.localeCompare(isbnB);
  });
}
