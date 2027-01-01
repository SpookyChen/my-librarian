import { useEffect, useState } from 'react';
import type { BookRecord, GitHubSyncConfig } from '../types/book';
import { getCoversBatch, putCoverDataUrl } from '../lib/db';
import { downloadPrivateCover } from '../lib/sync';

const MAX_CONCURRENT_DOWNLOADS = 4;

/**
 * Lazily loads cached covers from IndexedDB ONLY for the books on the currently visible page.
 * If a visible book has a private repo `coverPath` not yet cached locally, downloads it in bounded
 * parallel batches (concurrency=4) and caches it in IndexedDB for instant offline reuse.
 */
export function usePageCovers(
  visibleBooks: BookRecord[],
  enabled: boolean,
  syncConfig: GitHubSyncConfig | null,
  revision: number,
): Record<string, string> {
  const [covers, setCovers] = useState<Record<string, string>>({});

  // Compact key so effect only re-runs when the visible page's ISBNs/coverPaths or revision change
  const pageSignature = enabled
    ? visibleBooks.map((b) => `${b.isbn}:${b.coverPath ?? ''}`).join('|')
    : '';

  useEffect(() => {
    if (!enabled || visibleBooks.length === 0) {
      setCovers({});
      return;
    }

    let cancelled = false;

    async function load() {
      try {
        const targets = visibleBooks.map((b) => ({ isbn: b.isbn, coverPath: b.coverPath }));
        const cachedMap = await getCoversBatch(targets);
        if (cancelled) return;
        setCovers(cachedMap);

        // Lazily hydrate missing private repo covers ONLY for books on this page
        if (!syncConfig || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
          return;
        }

        const missing = visibleBooks.filter((b) => b.coverPath && !cachedMap[b.isbn]);
        if (missing.length === 0) return;

        let cursor = 0;
        const runWorker = async () => {
          while (!cancelled) {
            const idx = cursor++;
            if (idx >= missing.length) break;
            const book = missing[idx];
            if (!book.coverPath) continue;

            try {
              const dataUrl = await downloadPrivateCover(syncConfig, book.coverPath);
              if (cancelled || !dataUrl) continue;

              await putCoverDataUrl(book.isbn, dataUrl, book.coverPath);
              if (cancelled) return;
              setCovers((prev) => ({ ...prev, [book.isbn]: dataUrl }));
            } catch {
              // Ignore single-cover download/cache error so other covers still hydrate
            }
          }
        };

        const workers = Array.from(
          { length: Math.min(MAX_CONCURRENT_DOWNLOADS, missing.length) },
          () => runWorker(),
        );
        await Promise.all(workers);
      } catch {
        // Never break book list rendering if IndexedDB cover cache read fails
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [enabled, pageSignature, syncConfig, revision]); // eslint-disable-line react-hooks/exhaustive-deps

  return covers;
}
