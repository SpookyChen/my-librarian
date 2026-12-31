import type { BookRecord, BooksExportPayload, GitHubSyncConfig } from '../types/book';
import {
  applySyncedState,
  getAllBooks,
  getAllCoverRecords,
  getAllTombstones,
  mergeBookRecords,
  putCoverDataUrl,
} from './db';
import { fetchAndCompressCover, sanitizeCoverUrlForStorage } from './cover';

const CONFIG_STORAGE_KEY = 'librarian.syncConfig.v1';
const LAST_SYNC_STORAGE_KEY = 'librarian.lastSyncAt.v1';

export const DEFAULT_SYNC_CONFIG: GitHubSyncConfig = {
  owner: '',
  repo: 'librarian-data',
  branch: 'main',
  filePath: 'books.json',
  token: '',
  autoSync: true,
};

export function loadSyncConfig(): GitHubSyncConfig | null {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GitHubSyncConfig>;
    if (!parsed.owner || !parsed.repo || !parsed.token) return null;
    return {
      ...DEFAULT_SYNC_CONFIG,
      ...parsed,
    };
  } catch {
    return null;
  }
}

export function saveSyncConfig(config: GitHubSyncConfig): void {
  localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config));
}

export function clearSyncConfig(): void {
  localStorage.removeItem(CONFIG_STORAGE_KEY);
  localStorage.removeItem(LAST_SYNC_STORAGE_KEY);
}

export function getLastSyncAt(): string | null {
  return localStorage.getItem(LAST_SYNC_STORAGE_KEY);
}

/** UTF-8 safe Base64 encoding for GitHub Contents API */
export function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/** UTF-8 safe Base64 decoding for GitHub Contents API */
export function base64ToUtf8(base64: string): string {
  const cleaned = base64.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function githubHeaders(token: string, accept = 'application/vnd.github+json'): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    Accept: accept,
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

function contentEndpoint(config: GitHubSyncConfig, path: string): string {
  const encodedPath = path
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `https://api.github.com/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/contents/${encodedPath}`;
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

/** Strip local-only base64 coverDataUrl and scrub any Worker proxy API keys before writing books.json */
function stripForRemoteJson(books: BookRecord[]): BookRecord[] {
  return books.map((book) => {
    const copy = { ...book };
    delete copy.coverDataUrl;
    if (copy.coverUrl) {
      copy.coverUrl = sanitizeCoverUrlForStorage(copy.coverUrl);
      if (!copy.coverUrl) delete copy.coverUrl;
    }
    return copy;
  });
}

function stableBooksSignature(books: BookRecord[], deleted: Record<string, string>): string {
  const sortedDeleted = Object.fromEntries(
    Object.entries(deleted).sort(([a], [b]) => a.localeCompare(b)),
  );
  return JSON.stringify({ books: stripForRemoteJson(books), deleted: sortedDeleted });
}

interface RemoteFileResponse {
  sha: string;
  content?: string;
  encoding?: string;
}

async function fetchRemoteBooksFile(
  config: GitHubSyncConfig,
): Promise<{ sha: string | null; books: BookRecord[]; deleted: Record<string, string> }> {
  const url = `${contentEndpoint(config, config.filePath)}?ref=${encodeURIComponent(config.branch)}`;
  const res = await fetch(url, {
    headers: githubHeaders(config.token),
    cache: 'no-store',
  });

  if (res.status === 404) {
    return { sha: null, books: [], deleted: {} };
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`GitHub 讀取失敗 (${res.status})：${text.slice(0, 120) || res.statusText}`);
  }

  const data = (await res.json()) as RemoteFileResponse;
  if (!data.content) {
    return { sha: data.sha, books: [], deleted: {} };
  }

  const decoded = base64ToUtf8(data.content);
  const parsed = JSON.parse(decoded) as BooksExportPayload | BookRecord[];
  const books = Array.isArray(parsed) ? parsed : (parsed.books ?? []);
  const deleted = Array.isArray(parsed) ? {} : (parsed.deleted ?? {});

  return { sha: data.sha, books, deleted };
}

/** Upload a locally-captured coverDataUrl to covers/{isbn}.webp in the Data Repo */
async function uploadLocalCover(
  config: GitHubSyncConfig,
  isbn: string,
  coverDataUrl: string,
): Promise<string | null> {
  const match = /^data:image\/(webp|jpeg|png);base64,(.+)$/.exec(coverDataUrl);
  if (!match) return null;

  const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
  const base64Body = match[2];
  const coverPath = `covers/${isbn}.${ext}`;

  // Check if file already exists to get sha
  let existingSha: string | undefined;
  const checkRes = await fetch(
    `${contentEndpoint(config, coverPath)}?ref=${encodeURIComponent(config.branch)}`,
    { headers: githubHeaders(config.token), cache: 'no-store' },
  );
  if (checkRes.ok) {
    const existing = (await checkRes.json()) as { sha?: string };
    existingSha = existing.sha;
  }

  const putRes = await fetch(contentEndpoint(config, coverPath), {
    method: 'PUT',
    headers: {
      ...githubHeaders(config.token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: `chore(cover): upload ${coverPath} [skip ci]`,
      content: base64Body,
      branch: config.branch,
      ...(existingSha ? { sha: existingSha } : {}),
    }),
  });

  return putRes.ok ? coverPath : null;
}

/** Download a private repo cover file into a local data URL so <img> works without auth headers */
export async function downloadPrivateCover(
  config: GitHubSyncConfig,
  coverPath: string,
): Promise<string | null> {
  const res = await fetch(
    `${contentEndpoint(config, coverPath)}?ref=${encodeURIComponent(config.branch)}`,
    {
      headers: githubHeaders(config.token, 'application/vnd.github.raw+json'),
      cache: 'force-cache',
    },
  );
  if (!res.ok) return null;
  const blob = await res.blob();
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

export async function testGitHubConnection(
  config: GitHubSyncConfig,
): Promise<{ ok: boolean; message: string; isPrivate?: boolean }> {
  const res = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}`,
    { headers: githubHeaders(config.token), cache: 'no-store' },
  );
  if (!res.ok) {
    if (res.status === 401) return { ok: false, message: 'Token 無效或已過期 (401)' };
    if (res.status === 404) {
      return {
        ok: false,
        message: '找不到該 Repo，請確認名稱拼寫與 Fine-grained PAT 是否已授權此 Repo (404)',
      };
    }
    return { ok: false, message: `連線失敗 (HTTP ${res.status})` };
  }

  const info = (await res.json()) as {
    private?: boolean;
    permissions?: { push?: boolean };
  };
  if (info.permissions && !info.permissions.push) {
    return { ok: false, message: 'Token 缺少 Contents: Read and Write 寫入權限' };
  }

  return {
    ok: true,
    isPrivate: info.private,
    message: `連線成功（${info.private ? 'Private' : 'Public'} Repo，具讀寫權限）`,
  };
}

export interface SyncResult {
  totalBooks: number;
  pushed: boolean;
  coversSynced: number;
  syncedAt: string;
}

/**
 * Full two-way GitHub Repo sync with 409 Conflict auto-retry and private cover syncing.
 */
export async function syncWithGitHub(config: GitHubSyncConfig, attempt = 0): Promise<SyncResult> {
  const [localBooks, localDeleted, localCovers, remote] = await Promise.all([
    getAllBooks(),
    getAllTombstones(),
    getAllCoverRecords(),
    fetchRemoteBooksFile(config),
  ]);

  const localCoverMap = new Map(localCovers.map((c) => [c.isbn, c]));

  const { books: mergedBooks, deleted: mergedDeleted } = mergeLibraryStates(
    localBooks,
    localDeleted,
    remote.books,
    remote.deleted,
  );

  let coversSynced = 0;

  // 0. Migrate any legacy books that stored a Worker /cover?url=... URL without local WebP yet
  for (const book of mergedBooks) {
    const cached = localCoverMap.get(book.isbn);
    if (!cached && !book.coverPath && book.coverUrl?.includes('/cover?url=')) {
      const compressed = await fetchAndCompressCover(book.coverUrl);
      if (compressed) {
        await putCoverDataUrl(book.isbn, compressed);
        localCoverMap.set(book.isbn, {
          isbn: book.isbn,
          dataUrl: compressed,
          updatedAt: new Date().toISOString(),
        });
      }
    }
    if (book.coverUrl) {
      book.coverUrl = sanitizeCoverUrlForStorage(book.coverUrl);
    }
  }

  // 1. Upload locally-compressed covers (from Worker or camera capture) that aren't in Data Repo yet
  // Note: Remote covers (coverPath) are fetched LAZILY per visible page via usePageCovers so syncing
  // 1,000+ books on a new device completes in ~1-2 seconds instead of blocking on hundreds of images.
  for (const book of mergedBooks) {
    const cached = localCoverMap.get(book.isbn);
    if (cached?.dataUrl && !book.coverPath) {
      const uploadedPath = await uploadLocalCover(config, book.isbn, cached.dataUrl);
      if (uploadedPath) {
        book.coverPath = uploadedPath;
        book.updatedAt = new Date().toISOString();
        await putCoverDataUrl(book.isbn, cached.dataUrl, uploadedPath);
        coversSynced++;
      }
    }
  }

  const remoteSig = stableBooksSignature(remote.books, remote.deleted);
  const mergedSig = stableBooksSignature(mergedBooks, mergedDeleted);
  let pushed = false;

  if (remote.sha === null || remoteSig !== mergedSig) {
    const payload: BooksExportPayload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      books: stripForRemoteJson(mergedBooks),
      ...(Object.keys(mergedDeleted).length > 0 ? { deleted: mergedDeleted } : {}),
    };

    const jsonString = `${JSON.stringify(payload, null, 2)}\n`;
    const putRes = await fetch(contentEndpoint(config, config.filePath), {
      method: 'PUT',
      headers: {
        ...githubHeaders(config.token),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: `sync: update ${config.filePath} (${mergedBooks.length} books)`,
        content: utf8ToBase64(jsonString),
        branch: config.branch,
        ...(remote.sha ? { sha: remote.sha } : {}),
      }),
    });

    if (putRes.status === 409 && attempt < 2) {
      // Another device or GitHub Actions pushed simultaneously — retry cleanly
      return syncWithGitHub(config, attempt + 1);
    }

    if (!putRes.ok) {
      const text = await putRes.text().catch(() => '');
      throw new Error(`GitHub 寫入失敗 (${putRes.status})：${text.slice(0, 140) || putRes.statusText}`);
    }
    pushed = true;
  }

  await applySyncedState(mergedBooks, mergedDeleted);
  const syncedAt = new Date().toISOString();
  localStorage.setItem(LAST_SYNC_STORAGE_KEY, syncedAt);

  return {
    totalBooks: mergedBooks.length,
    pushed,
    coversSynced,
    syncedAt,
  };
}

/**
 * Poll GitHub Data Repo until Phase 3 GitHub Actions (Eslite + Books.com.tw) enriches target ISBNs.
 */
export async function pollEnrichmentResults(
  config: GitHubSyncConfig,
  targetIsbns: string[],
  options: {
    intervalMs?: number;
    maxAttempts?: number;
    onProgress?: (attempt: number, maxAttempts: number) => void;
    signal?: AbortSignal;
  } = {},
): Promise<{ resolvedIsbns: string[]; timedOut: boolean }> {
  const { intervalMs = 6000, maxAttempts = 12, onProgress, signal } = options;
  const remaining = new Set(targetIsbns);
  const resolved = new Set<string>();

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) break;

    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, intervalMs);
      signal?.addEventListener(
        'abort',
        () => {
          window.clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });

    if (signal?.aborted) break;
    onProgress?.(attempt, maxAttempts);

    await syncWithGitHub(config);
    const currentBooks = await getAllBooks();
    const map = new Map(currentBooks.map((b) => [b.isbn, b]));

    for (const isbn of [...remaining]) {
      const book = map.get(isbn);
      if (book && book.lookupStatus !== 'pending') {
        remaining.delete(isbn);
        if (book.lookupStatus === 'resolved') {
          resolved.add(isbn);
        }
      }
    }

    if (remaining.size === 0) {
      return { resolvedIsbns: [...resolved], timedOut: false };
    }
  }

  return { resolvedIsbns: [...resolved], timedOut: remaining.size > 0 };
}
