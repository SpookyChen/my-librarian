export type LookupStatus = 'resolved' | 'pending' | 'needs_agent' | 'manual';

export type ReadingStatus = 'unread' | 'reading' | 'done';

export type BookSource =
  | 'google'
  | 'openbd'
  | 'openlibrary'
  | 'worker'
  | 'actions'
  | 'agent'
  | 'manual';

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
  /** Local compressed WebP/JPEG data URL (kept local in IndexedDB, omitted from books.json) */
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
  /** Optional tombstones map (isbn -> deletedAt ISO timestamp) for cross-device delete sync */
  deleted?: Record<string, string>;
}

export interface GitHubSyncConfig {
  owner: string;
  repo: string;
  branch: string;
  filePath: string;
  token: string;
  autoSync: boolean;
}

export interface WorkerConfig {
  url: string;
  apiKey?: string;
}
