import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { BookRecord, BooksExportPayload } from '../types/book';
import { normalizeIsbn } from './isbn';

export interface TombstoneRecord {
  isbn: string;
  deletedAt: string;
}

export interface CoverCacheRecord {
  isbn: string;
  dataUrl: string;
  coverPath?: string;
  dirty?: boolean;
  updatedAt: string;
}

interface LibrarianDbSchema extends DBSchema {
  books: {
    key: string;
    value: BookRecord;
    indexes: {
      'by-scannedAt': string;
      'by-lookupStatus': string;
    };
  };
  tombstones: {
    key: string;
    value: TombstoneRecord;
  };
  covers: {
    key: string;
    value: CoverCacheRecord;
  };
}

const DB_NAME = 'librarian-db';
const DB_VERSION = 3;

let dbPromise: Promise<IDBPDatabase<LibrarianDbSchema>> | null = null;

function getDb(): Promise<IDBPDatabase<LibrarianDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<LibrarianDbSchema>(DB_NAME, DB_VERSION, {
      async upgrade(db, oldVersion, _newVersion, tx) {
        if (!db.objectStoreNames.contains('books')) {
          const store = db.createObjectStore('books', { keyPath: 'isbn' });
          store.createIndex('by-scannedAt', 'scannedAt');
          store.createIndex('by-lookupStatus', 'lookupStatus');
        }
        if (!db.objectStoreNames.contains('tombstones')) {
          db.createObjectStore('tombstones', { keyPath: 'isbn' });
        }
        if (!db.objectStoreNames.contains('covers')) {
          db.createObjectStore('covers', { keyPath: 'isbn' });
        }

        // v3 migration: move heavy inline coverDataUrl blobs out of `books` into `covers`
        // Read via getAll() instead of holding an open cursor across cross-store puts (safer on WebKit)
        if (oldVersion > 0 && oldVersion < 3) {
          const bookStore = tx.objectStore('books');
          const coverStore = tx.objectStore('covers');
          const existingBooks = await bookStore.getAll();
          for (const book of existingBooks) {
            if (book.coverDataUrl) {
              await coverStore.put({
                isbn: book.isbn,
                dataUrl: book.coverDataUrl,
                coverPath: book.coverPath,
                updatedAt: book.updatedAt ?? new Date().toISOString(),
              });
              const slim = { ...book };
              delete slim.coverDataUrl;
              await bookStore.put(slim);
            }
          }
        }
      },
      blocking(_currentVersion, _blockedVersion, event) {
        // Release stale connection immediately so PWA SW reload / another tab can upgrade cleanly
        const target = event.target as IDBDatabase | null;
        target?.close();
        dbPromise = null;
      },
      terminated() {
        // Safari/iOS PWA may terminate IDB connections while backgrounded; reopen cleanly on next call
        dbPromise = null;
      },
    }).catch((err) => {
      // Never cache a rejected openDB promise permanently
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

function stripInlineCover(book: BookRecord): BookRecord {
  if (!book.coverDataUrl) return book;
  const slim = { ...book };
  delete slim.coverDataUrl;
  return slim;
}

/**
 * Returns lightweight book metadata records (without inline Base64 cover blobs) for fast startup & sorting.
 */
export async function getAllBooks(): Promise<BookRecord[]> {
  const db = await getDb();
  const rows = await db.getAll('books');
  return rows.sort((a, b) => (b.scannedAt ?? '').localeCompare(a.scannedAt ?? ''));
}

export async function getBook(isbn: string): Promise<BookRecord | undefined> {
  const db = await getDb();
  return db.get('books', isbn);
}

/**
 * Load a single book together with its cached local coverDataUrl (used when opening edit modal).
 */
export async function getBookWithCover(isbn: string): Promise<BookRecord | undefined> {
  const db = await getDb();
  const [book, cover] = await Promise.all([db.get('books', isbn), db.get('covers', isbn)]);
  if (!book) return undefined;
  const isFreshCover = cover && (!book.coverPath || cover.coverPath === book.coverPath);
  return isFreshCover ? { ...book, coverDataUrl: cover.dataUrl } : book;
}

export async function getCoverDataUrl(isbn: string): Promise<string | undefined> {
  const db = await getDb();
  const record = await db.get('covers', isbn);
  return record?.dataUrl;
}

/**
 * Batch-read cached covers ONLY for the currently visible page of books.
 * When a target provides an expected `coverPath`, stale cached entries from an older path
 * (e.g. a replaced `.jpg` placeholder upgraded to `.webp`) are skipped so the caller re-fetches.
 */
export async function getCoversBatch(
  targets: Array<string | { isbn: string; coverPath?: string }>,
): Promise<Record<string, string>> {
  if (targets.length === 0) return {};
  const normalized = targets.map((t) => (typeof t === 'string' ? { isbn: t } : t));
  const db = await getDb();
  const tx = db.transaction('covers', 'readonly');
  const results = await Promise.all(normalized.map((t) => tx.store.get(t.isbn)));
  await tx.done;

  const map: Record<string, string> = {};
  for (let i = 0; i < normalized.length; i++) {
    const row = results[i];
    const expectedPath = normalized[i].coverPath;
    if (!row?.dataUrl) continue;
    if (expectedPath && row.coverPath !== expectedPath) continue;
    map[row.isbn] = row.dataUrl;
  }
  return map;
}

export async function getAllCoverRecords(): Promise<CoverCacheRecord[]> {
  const db = await getDb();
  return db.getAll('covers');
}

export async function putCoverDataUrl(
  isbn: string,
  dataUrl: string,
  coverPath?: string,
  dirty = false,
): Promise<void> {
  const db = await getDb();
  await db.put('covers', {
    isbn,
    dataUrl,
    coverPath,
    ...(dirty ? { dirty: true } : {}),
    updatedAt: new Date().toISOString(),
  });
}

export async function deleteCoverDataUrl(isbn: string): Promise<void> {
  const db = await getDb();
  await db.delete('covers', isbn);
}

export async function putBook(book: BookRecord): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['books', 'tombstones', 'covers'], 'readwrite');
  await tx.objectStore('books').put(stripInlineCover(book));
  await tx.objectStore('tombstones').delete(book.isbn);
  if (book.coverDataUrl) {
    await tx.objectStore('covers').put({
      isbn: book.isbn,
      dataUrl: book.coverDataUrl,
      coverPath: book.coverPath,
      updatedAt: book.updatedAt,
    });
  }
  await tx.done;
}

export async function deleteBook(isbn: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction(['books', 'tombstones', 'covers'], 'readwrite');
  await tx.objectStore('books').delete(isbn);
  await tx.objectStore('covers').delete(isbn);
  await tx.objectStore('tombstones').put({ isbn, deletedAt: new Date().toISOString() });
  await tx.done;
}

export async function getAllTombstones(): Promise<Record<string, string>> {
  const db = await getDb();
  const rows = await db.getAll('tombstones');
  const map: Record<string, string> = {};
  for (const row of rows) {
    map[row.isbn] = row.deletedAt;
  }
  return map;
}

/**
 * Pure two-way merge of local and remote libraries respecting deletion tombstones and manual locks.
 */
export function mergeLibraryStates(
  localBooks: BookRecord[],
  localDeleted: Record<string, string>,
  remoteBooks: BookRecord[],
  remoteDeleted: Record<string, string>,
): { books: BookRecord[]; deleted: Record<string, string> } {
  const localMap = new Map(localBooks.map((b) => [b.isbn, b]));
  const remoteMap = new Map(remoteBooks.map((b) => [b.isbn, b]));

  const allIsbns = new Set([
    ...localMap.keys(),
    ...remoteMap.keys(),
    ...Object.keys(localDeleted),
    ...Object.keys(remoteDeleted),
  ]);

  const mergedBooks: BookRecord[] = [];
  const mergedDeleted: Record<string, string> = {};

  for (const isbn of allIsbns) {
    const localBook = localMap.get(isbn);
    const remoteBook = remoteMap.get(isbn);
    const delLocal = localDeleted[isbn];
    const delRemote = remoteDeleted[isbn];
    const latestDelete =
      delLocal && delRemote ? (delLocal > delRemote ? delLocal : delRemote) : (delLocal ?? delRemote);

    const candidate =
      localBook && remoteBook
        ? mergeBookRecords(localBook, remoteBook)
        : (localBook ?? remoteBook);

    if (latestDelete && (!candidate || latestDelete > candidate.updatedAt)) {
      mergedDeleted[isbn] = latestDelete;
    } else if (candidate) {
      mergedBooks.push(candidate);
    }
  }

  // Deterministic ISBN ordering keeps git diffs minimal & readable
  mergedBooks.sort((a, b) => a.isbn.localeCompare(b.isbn));
  return { books: mergedBooks, deleted: mergedDeleted };
}

/**
 * Atomically merge synced remote state into the CURRENT live IndexedDB inside one readwrite
 * transaction so books scanned or edited while network sync was in flight are NEVER wiped out.
 * Returns whether live IndexedDB contained newer local mutations that need a follow-up sync.
 */
export async function applySyncedState(
  books: BookRecord[],
  deleted: Record<string, string>,
): Promise<{ hasUnpushedLocalChanges: boolean }> {
  const db = await getDb();
  const tx = db.transaction(['books', 'tombstones', 'covers'], 'readwrite');
  const bookStore = tx.objectStore('books');
  const tombStore = tx.objectStore('tombstones');
  const coverStore = tx.objectStore('covers');

  // Read live DB state inside the same atomic transaction to preserve mid-sync scans/edits/deletes
  const [liveBooks, liveTombRows] = await Promise.all([bookStore.getAll(), tombStore.getAll()]);
  const liveDeleted: Record<string, string> = {};
  for (const row of liveTombRows) {
    liveDeleted[row.isbn] = row.deletedAt;
  }

  const { books: finalBooks, deleted: finalDeleted } = mergeLibraryStates(
    liveBooks,
    liveDeleted,
    books,
    deleted,
  );

  // Detect if live DB had any mid-sync addition, newer update, or deletion not yet in synced snapshot
  const syncedBookMap = new Map(books.map((b) => [b.isbn, b]));
  let hasUnpushedLocalChanges = finalBooks.length !== books.length;
  if (!hasUnpushedLocalChanges) {
    for (const fb of finalBooks) {
      const sb = syncedBookMap.get(fb.isbn);
      if (!sb || fb.updatedAt > sb.updatedAt) {
        hasUnpushedLocalChanges = true;
        break;
      }
    }
  }
  if (!hasUnpushedLocalChanges) {
    for (const [isbn, delAt] of Object.entries(finalDeleted)) {
      if (!deleted[isbn] || delAt > deleted[isbn]) {
        hasUnpushedLocalChanges = true;
        break;
      }
    }
  }

  const liveBookMap = new Map(liveBooks.map((b) => [b.isbn, b]));

  await bookStore.clear();
  for (const book of finalBooks) {
    await bookStore.put(stripInlineCover(book));
    if (book.coverDataUrl) {
      await coverStore.put({
        isbn: book.isbn,
        dataUrl: book.coverDataUrl,
        coverPath: book.coverPath,
        updatedAt: book.updatedAt,
      });
    } else {
      // Invalidate stale local cover cache if remote enrichment replaced coverPath or coverUrl
      // Never wipe a locally-replaced dirty cover waiting to be uploaded!
      const prev = liveBookMap.get(book.isbn);
      if (
        prev &&
        book.coverPath &&
        (prev.coverPath !== book.coverPath || prev.coverUrl !== book.coverUrl)
      ) {
        const existingCover = await coverStore.get(book.isbn);
        if (!existingCover?.dirty) {
          await coverStore.delete(book.isbn);
        }
      }
    }
  }

  // Clean up cached covers ONLY for books that remain deleted after merging live state
  for (const isbn of Object.keys(finalDeleted)) {
    await coverStore.delete(isbn);
  }

  await tombStore.clear();
  for (const [isbn, deletedAt] of Object.entries(finalDeleted)) {
    await tombStore.put({ isbn, deletedAt });
  }

  await tx.done;
  return { hasUnpushedLocalChanges };
}

/**
 * Merge a remote/imported book into an existing local record without clobbering manual edits.
 */
export function mergeBookRecords(local: BookRecord | undefined, incoming: BookRecord): BookRecord {
  if (!local) return incoming;

  // Respect manual lock unless incoming is also a newer manual edit
  if (local.lookupStatus === 'manual' && incoming.lookupStatus !== 'manual') {
    return {
      ...local,
      coverPath: local.coverPath || incoming.coverPath,
    };
  }
  if (incoming.lookupStatus === 'manual' && local.lookupStatus !== 'manual') {
    return {
      ...incoming,
      coverDataUrl: incoming.coverDataUrl || local.coverDataUrl,
      coverPath: incoming.coverPath || local.coverPath,
    };
  }

  const incomingIsNewer = incoming.updatedAt >= local.updatedAt;
  const primary = incomingIsNewer ? incoming : local;
  const secondary = incomingIsNewer ? local : incoming;

  return {
    ...secondary,
    ...primary,
    title: primary.title || secondary.title,
    authors: primary.authors.length > 0 ? primary.authors : secondary.authors,
    publisher: primary.publisher || secondary.publisher,
    publishedDate: primary.publishedDate || secondary.publishedDate,
    coverUrl: primary.coverUrl || secondary.coverUrl,
    coverPath: primary.coverPath || secondary.coverPath,
    coverDataUrl: primary.coverDataUrl || secondary.coverDataUrl,
    tags: primary.tags.length > 0 ? primary.tags : secondary.tags,
    notes: primary.notes ?? secondary.notes,
    scannedAt: local.scannedAt < incoming.scannedAt ? local.scannedAt : incoming.scannedAt,
  };
}

export async function exportBooksJson(): Promise<string> {
  const [books, deleted] = await Promise.all([getAllBooks(), getAllTombstones()]);
  const sorted = [...books].sort((a, b) => a.isbn.localeCompare(b.isbn));
  const payload: BooksExportPayload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    books: sorted,
    ...(Object.keys(deleted).length > 0 ? { deleted } : {}),
  };
  return JSON.stringify(payload, null, 2);
}

export async function importBooksJson(rawJson: string): Promise<{ added: number; updated: number }> {
  const parsed = JSON.parse(rawJson) as BooksExportPayload | BookRecord[];
  const list = Array.isArray(parsed) ? parsed : parsed?.books;

  if (!Array.isArray(list)) {
    throw new Error('JSON 格式無效：找不到 books 陣列');
  }

  const db = await getDb();
  let added = 0;
  let updated = 0;

  const tx = db.transaction(['books', 'tombstones', 'covers'], 'readwrite');
  const bookStore = tx.objectStore('books');
  const tombStore = tx.objectStore('tombstones');
  const coverStore = tx.objectStore('covers');

  for (const raw of list) {
    const isbn = normalizeIsbn(raw.isbn ?? '');
    if (!isbn) continue;

    const existing = await bookStore.get(isbn);
    const now = new Date().toISOString();
    const sanitized: BookRecord = {
      isbn,
      title: raw.title?.trim() || `未命名書籍 (${isbn})`,
      authors: Array.isArray(raw.authors) ? raw.authors.filter(Boolean) : [],
      publisher: raw.publisher || undefined,
      publishedDate: raw.publishedDate || undefined,
      coverUrl: raw.coverUrl || undefined,
      coverPath: raw.coverPath || undefined,
      coverDataUrl: raw.coverDataUrl || undefined,
      source: raw.source ?? 'manual',
      lookupStatus: raw.lookupStatus ?? 'pending',
      status: raw.status ?? 'unread',
      tags: Array.isArray(raw.tags) ? raw.tags.filter(Boolean) : [],
      notes: raw.notes || undefined,
      scannedAt: raw.scannedAt || now,
      updatedAt: raw.updatedAt || now,
    };

    const merged = mergeBookRecords(existing, sanitized);
    if (merged.coverDataUrl) {
      await coverStore.put({
        isbn,
        dataUrl: merged.coverDataUrl,
        coverPath: merged.coverPath,
        updatedAt: merged.updatedAt,
      });
    }
    await bookStore.put(stripInlineCover(merged));
    await tombStore.delete(isbn);
    if (existing) updated++;
    else added++;
  }
  await tx.done;

  return { added, updated };
}
