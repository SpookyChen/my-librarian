import type { BookRecord } from '../types/book';
import { getAllBooks, getBook, putBook } from './db';
import { lookupBookByIsbn } from './lookup';

export interface RetryQueueResult {
  checked: number;
  resolved: number;
}

/**
 * Retry metadata lookup for locally pending books (e.g., scanned offline or previously missing cover).
 * Skips books manually locked by the user.
 */
export async function retryPendingLookups(): Promise<RetryQueueResult> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { checked: 0, resolved: 0 };
  }

  const all = await getAllBooks();
  const pending = all.filter((b) => b.lookupStatus === 'pending');

  let resolved = 0;

  for (const book of pending) {
    const meta = await lookupBookByIsbn(book.isbn);
    const latest = await getBook(book.isbn);
    if (!latest || latest.lookupStatus === 'manual') continue;

    if (!meta.title && !meta.coverUrl) continue;

    const isPlaceholderTitle =
      latest.title.startsWith('查詢中…') ||
      latest.title.startsWith('待補件書籍') ||
      latest.title.startsWith('離線待查');

    const updated: BookRecord = {
      ...latest,
      title: isPlaceholderTitle && meta.title ? meta.title : latest.title,
      authors: latest.authors.length > 0 ? latest.authors : meta.authors,
      publisher: latest.publisher || meta.publisher,
      publishedDate: latest.publishedDate || meta.publishedDate,
      coverUrl: latest.coverUrl || meta.coverUrl,
      coverDataUrl: latest.coverDataUrl || meta.coverDataUrl,
      source: meta.title ? meta.source : latest.source,
      lookupStatus:
        (meta.title || !isPlaceholderTitle) &&
        (latest.coverUrl || latest.coverDataUrl || meta.coverDataUrl || meta.coverUrl)
          ? 'resolved'
          : 'pending',
      updatedAt: new Date().toISOString(),
    };

    await putBook(updated);
    if (updated.lookupStatus === 'resolved') {
      resolved++;
    }
  }

  return { checked: pending.length, resolved };
}
