import type { BookRecord } from '../types/book';
import { getAllBooks, getBook, putBook } from './db';
import {
  hasCjkChars,
  isTaiwanOrHkIsbn,
  isUntrustedForeignMetadataForTwBook,
  lookupBookByIsbn,
} from './lookup';

export interface RetryQueueResult {
  checked: number;
  resolved: number;
}

const RETRY_SPACING_MS = 350;

function needsRetryOrChineseVerification(book: BookRecord): boolean {
  if (book.lookupStatus === 'manual') return false;
  if (book.lookupStatus === 'pending') return true;
  if (
    isTaiwanOrHkIsbn(book.isbn) &&
    (book.source === 'google' || book.source === 'openlibrary') &&
    isUntrustedForeignMetadataForTwBook(book.isbn, book.title, book.publisher)
  ) {
    return true;
  }
  return false;
}

/**
 * Retry metadata lookup for locally pending books AND re-verify Taiwan/HK books that previously
 * fell back to Google Books / Open Library romanized metadata.
 * Spaces requests politely so bookstore rate limits recover cleanly, and skips manually locked books.
 */
export async function retryPendingLookups(): Promise<RetryQueueResult> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { checked: 0, resolved: 0 };
  }

  const all = await getAllBooks();
  const candidates = all.filter(needsRetryOrChineseVerification);

  let resolved = 0;

  for (let i = 0; i < candidates.length; i++) {
    if (i > 0) {
      await new Promise((r) => setTimeout(r, RETRY_SPACING_MS));
    }
    const book = candidates[i];
    const meta = await lookupBookByIsbn(book.isbn);
    const latest = await getBook(book.isbn);
    if (!latest || latest.lookupStatus === 'manual') continue;

    if (!meta.title && !meta.coverUrl && !meta.coverDataUrl) continue;

    const isPlaceholderTitle =
      latest.title.startsWith('查詢中…') ||
      latest.title.startsWith('待補件書籍') ||
      latest.title.startsWith('離線待查');

    // Allow a verified Chinese bookstore/NBINet result to replace an earlier Pinyin/Google/OpenLibrary title
    const canUpgradeTitle =
      Boolean(meta.title) &&
      (isPlaceholderTitle ||
        (isTaiwanOrHkIsbn(latest.isbn) &&
          hasCjkChars(meta.title) &&
          (!hasCjkChars(latest.title) ||
            latest.source === 'google' ||
            latest.source === 'openlibrary')));

    const canUpgradePublisher =
      Boolean(meta.publisher) &&
      (!latest.publisher ||
        isUntrustedForeignMetadataForTwBook(latest.isbn, undefined, latest.publisher));

    const updated: BookRecord = {
      ...latest,
      title: canUpgradeTitle && meta.title ? meta.title : latest.title,
      authors:
        canUpgradeTitle && meta.authors.length > 0
          ? meta.authors
          : latest.authors.length > 0
            ? latest.authors
            : meta.authors,
      publisher: canUpgradePublisher ? meta.publisher : latest.publisher || meta.publisher,
      publishedDate: latest.publishedDate || meta.publishedDate,
      coverUrl: latest.coverUrl || meta.coverUrl,
      coverDataUrl: latest.coverDataUrl || meta.coverDataUrl,
      source: canUpgradeTitle ? meta.source : latest.source,
      lookupStatus:
        meta.lookupStatus === 'resolved' &&
        (canUpgradeTitle || !isPlaceholderTitle) &&
        (latest.coverPath ||
          latest.coverUrl ||
          latest.coverDataUrl ||
          meta.coverDataUrl ||
          meta.coverUrl)
          ? 'resolved'
          : 'pending',
      updatedAt: new Date().toISOString(),
    };

    await putBook(updated);
    if (updated.lookupStatus === 'resolved') {
      resolved++;
    }
  }

  return { checked: candidates.length, resolved };
}
