export type LookupStatus = 'resolved' | 'pending' | 'needs_agent' | 'manual';

export type ReadingStatus = 'unread' | 'reading' | 'done';

export type BookSource = 'google' | 'openbd' | 'openlibrary' | 'actions' | 'agent' | 'manual';

export interface BookRecord {
  /** Normalized 13-digit ISBN (Primary Key) */
  isbn: string;
  title: string;
  authors: string[];
  publisher?: string;
  publishedDate?: string;
  /** Remote HTTPS cover URL */
  coverUrl?: string;
  /** Relative path in Data Repo (e.g., covers/9789861234567.webp) for Phase 2/3 */
  coverPath?: string;
  /** Local compressed WebP/JPEG data URL (from camera capture or local cache) */
  coverDataUrl?: string;
  source: BookSource;
  lookupStatus: LookupStatus;
  status: ReadingStatus;
  tags: string[];
  notes?: string;
  scannedAt: string;
  updatedAt: string;
}

export interface BooksExportPayload {
  version: 1;
  exportedAt: string;
  books: BookRecord[];
}
