import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { BookRecord, BooksExportPayload } from '../types/book';
import { normalizeIsbn } from './isbn';

interface LibrarianDbSchema extends DBSchema {
  books: {
    key: string;
    value: BookRecord;
    indexes: {
      'by-scannedAt': string;
      'by-lookupStatus': string;
    };
  };
}

const DB_NAME = 'librarian-db';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<LibrarianDbSchema>> | null = null;

function getDb(): Promise<IDBPDatabase<LibrarianDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<LibrarianDbSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('books')) {
          const store = db.createObjectStore('books', { keyPath: 'isbn' });
          store.createIndex('by-scannedAt', 'scannedAt');
          store.createIndex('by-lookupStatus', 'lookupStatus');
        }
      },
    });
  }
  return dbPromise;
}

export async function getAllBooks(): Promise<BookRecord[]> {
  const db = await getDb();
  const rows = await db.getAll('books');
  return rows.sort((a, b) => b.scannedAt.localeCompare(a.scannedAt));
}

export async function getBook(isbn: string): Promise<BookRecord | undefined> {
  const db = await getDb();
  return db.get('books', isbn);
}

export async function putBook(book: BookRecord): Promise<void> {
  const db = await getDb();
  await db.put('books', book);
}

export async function deleteBook(isbn: string): Promise<void> {
  const db = await getDb();
  await db.delete('books', isbn);
}

/**
 * Merge a remote/imported book into an existing local record without clobbering manual edits.
 */
export function mergeBookRecords(local: BookRecord | undefined, incoming: BookRecord): BookRecord {
  if (!local) return incoming;

  // Respect manual lock unless incoming is also a newer manual edit
  if (local.lookupStatus === 'manual' && incoming.lookupStatus !== 'manual') {
    return local;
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
  const books = await getAllBooks();
  // Sort deterministically by ISBN for clean git diffs in Phase 2/3
  const sorted = [...books].sort((a, b) => a.isbn.localeCompare(b.isbn));
  const payload: BooksExportPayload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    books: sorted,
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

  const tx = db.transaction('books', 'readwrite');
  for (const raw of list) {
    const isbn = normalizeIsbn(raw.isbn ?? '');
    if (!isbn) continue;

    const existing = await tx.store.get(isbn);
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
    await tx.store.put(merged);
    if (existing) updated++;
    else added++;
  }
  await tx.done;

  return { added, updated };
}
