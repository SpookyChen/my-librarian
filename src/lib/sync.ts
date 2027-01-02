import type { BookRecord, BooksExportPayload, GitHubSyncConfig } from '../types/book';
import {
  applySyncedState,
  getAllBooks,
  getAllCoverRecords,
  getAllTombstones,
  mergeLibraryStates,
  putBook,
  putCoverDataUrl,
} from './db';
export { mergeLibraryStates };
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

function blobEndpoint(config: GitHubSyncConfig, sha: string): string {
  return `https://api.github.com/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/git/blobs/${encodeURIComponent(sha)}`;
}

function treeEndpoint(config: GitHubSyncConfig): string {
  return `https://api.github.com/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}/git/trees/${encodeURIComponent(config.branch)}`;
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
  size?: number;
  content?: string;
  encoding?: string;
}

function parseRemoteBooksJson(raw: string): { books: BookRecord[]; deleted: Record<string, string> } {
  const parsed = JSON.parse(raw) as BooksExportPayload | BookRecord[];
  const books = Array.isArray(parsed) ? parsed : (parsed.books ?? []);
  const deleted = Array.isArray(parsed) ? {} : (parsed.deleted ?? {});
  return { books, deleted };
}

async function fetchLargeFileText(config: GitHubSyncConfig, sha: string): Promise<string> {
  // Git Blobs API supports files up to 100 MB (Contents API omits `content` above 1 MB).
  const blobRes = await fetch(blobEndpoint(config, sha), {
    headers: githubHeaders(config.token),
    cache: 'no-store',
  });
  if (blobRes.ok) {
    const blob = (await blobRes.json()) as { content?: string; encoding?: string };
    if (blob.content && blob.content.trim().length > 0) {
      return blob.encoding === 'utf-8' ? blob.content : base64ToUtf8(blob.content);
    }
  }

  // Fallback: raw media type on Contents API (also supports up to 100 MB)
  const rawRes = await fetch(
    `${contentEndpoint(config, config.filePath)}?ref=${encodeURIComponent(config.branch)}`,
    {
      headers: githubHeaders(config.token, 'application/vnd.github.raw+json'),
      cache: 'no-store',
    },
  );
  if (rawRes.ok) {
    const text = await rawRes.text();
    if (text.trim().length > 0) {
      return text;
    }
  }

  throw new Error(
    `GitHub 大檔讀取失敗 (blob=${blobRes.status}, raw=${rawRes.status})，已中止同步以避免覆蓋遠端資料`,
  );
}

async function resolveFileShaFromTree(config: GitHubSyncConfig): Promise<string | null> {
  const res = await fetch(`${treeEndpoint(config)}?recursive=1`, {
    headers: githubHeaders(config.token),
    cache: 'no-store',
  });
  if (!res.ok) return null;
  const data = (await res.json()) as { tree?: Array<{ path?: string; sha?: string }> };
  const normalizedTarget = config.filePath.replace(/^\/+/, '');
  const entry = data.tree?.find((item) => item.path === normalizedTarget);
  return entry?.sha ?? null;
}

export async function fetchRemoteBooksFile(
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

  // Handle GitHub 403 `too_large` for files > 1 MB by resolving SHA via Git Trees + Git Blobs API
  if (res.status === 403) {
    const errText = await res.text().catch(() => '');
    if (errText.includes('too_large')) {
      const sha = await resolveFileShaFromTree(config);
      if (!sha) {
        throw new Error('GitHub 檔案超過 1 MB 且無法取得檔案 SHA，已中止同步');
      }
      const decoded = await fetchLargeFileText(config, sha);
      return { sha, ...parseRemoteBooksJson(decoded) };
    }
    throw new Error(`GitHub 讀取失敗 (403)：${errText.slice(0, 120) || res.statusText}`);
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`GitHub 讀取失敗 (${res.status})：${text.slice(0, 120) || res.statusText}`);
  }

  const data = (await res.json()) as RemoteFileResponse;
  if (data.content && data.content.trim().length > 0) {
    const decoded = base64ToUtf8(data.content);
    return { sha: data.sha, ...parseRemoteBooksJson(decoded) };
  }

  // Truly empty 0-byte file
  if (data.size === 0) {
    return { sha: data.sha, books: [], deleted: {} };
  }

  // Files > 1 MB return `content: ""` and `encoding: "none"` on Contents API — read via Git Blobs API
  // Never fall back to `books: []` when size > 0, or sync would overwrite remote with stale local data!
  const decoded = await fetchLargeFileText(config, data.sha);
  return { sha: data.sha, ...parseRemoteBooksJson(decoded) };
}

const MAX_COVERS_PER_SYNC = 20;

/**
 * Upload a locally-captured coverDataUrl to covers/{isbn}.{ext} in the Data Repo.
 * Uses a single PUT directly (instead of GET+PUT) and treats HTTP 422 ("sha wasn't supplied")
 * as already uploaded from a previous interrupted sync — UNLESS `overwrite` is true (user
 * manually replaced a cover from Photos/Camera), in which case we fetch the existing file's SHA
 * and overwrite it cleanly on GitHub.
 */
async function uploadLocalCover(
  config: GitHubSyncConfig,
  isbn: string,
  coverDataUrl: string,
  overwrite = false,
): Promise<string | null> {
  const match = /^data:image\/(webp|jpeg|png);base64,(.+)$/.exec(coverDataUrl);
  if (!match) return null;

  const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
  const base64Body = match[2];
  const coverPath = `covers/${isbn}.${ext}`;

  const doPut = (existingSha?: string) =>
    fetch(contentEndpoint(config, coverPath), {
      method: 'PUT',
      headers: {
        ...githubHeaders(config.token),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: `chore(cover): ${existingSha ? 'replace' : 'upload'} ${coverPath} [skip ci]`,
        content: base64Body,
        branch: config.branch,
        ...(existingSha ? { sha: existingSha } : {}),
      }),
    });

  let putRes = await doPut();
  // Brief single retry on transient branch-head 409 race
  if (putRes.status === 409) {
    await new Promise((r) => setTimeout(r, 350));
    putRes = await doPut();
  }

  if (putRes.ok) {
    return coverPath;
  }

  if (putRes.status === 422) {
    if (!overwrite) {
      return coverPath;
    }
    // User explicitly replaced an existing cover — fetch current file SHA and overwrite it
    const metaRes = await fetch(
      `${contentEndpoint(config, coverPath)}?ref=${encodeURIComponent(config.branch)}`,
      { headers: githubHeaders(config.token), cache: 'no-store' },
    );
    if (!metaRes.ok) return null;
    const meta = (await metaRes.json()) as { sha?: string };
    if (!meta.sha) return null;

    let replaceRes = await doPut(meta.sha);
    if (replaceRes.status === 409) {
      await new Promise((r) => setTimeout(r, 350));
      replaceRes = await doPut(meta.sha);
    }
    return replaceRes.ok ? coverPath : null;
  }

  return null;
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
      cache: 'no-cache',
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
  hasUnpushedLocalChanges: boolean;
}

// Serialize concurrent syncWithGitHub callers (e.g. autoSync + pollEnrichmentResults)
let activeSyncChain: Promise<unknown> = Promise.resolve();

/**
 * Full two-way GitHub Repo sync with 409 Conflict auto-retry and private cover syncing.
 */
export function syncWithGitHub(config: GitHubSyncConfig, attempt = 0): Promise<SyncResult> {
  const run = async (): Promise<SyncResult> => syncWithGitHubInternal(config, attempt);
  const next = activeSyncChain.then(run, run);
  activeSyncChain = next.catch(() => {});
  return next;
}

async function syncWithGitHubInternal(
  config: GitHubSyncConfig,
  attempt = 0,
): Promise<SyncResult> {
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

  // Persist remote updates into local IndexedDB IMMEDIATELY so the user sees remote enrichments
  // even if a large cover upload batch gets interrupted on mobile Safari.
  await applySyncedState(mergedBooks, mergedDeleted);

  let coversSynced = 0;
  let hasMoreCoversToUpload = false;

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

  // 1. Upload locally-compressed covers in bounded chunks (MAX_COVERS_PER_SYNC) so books.json is
  // never starved by a 60-book series import, and persist each book's coverPath immediately so a
  // 409 retry or interrupted mobile session never re-uploads already-committed covers.
  // Also upload manually-replaced covers flagged with `cached.dirty === true`.
  for (const book of mergedBooks) {
    const cached = localCoverMap.get(book.isbn);
    if (cached?.dataUrl && (!book.coverPath || cached.dirty)) {
      if (coversSynced >= MAX_COVERS_PER_SYNC) {
        hasMoreCoversToUpload = true;
        break;
      }
      const uploadedPath = await uploadLocalCover(
        config,
        book.isbn,
        cached.dataUrl,
        Boolean(cached.dirty),
      );
      if (uploadedPath) {
        book.coverPath = uploadedPath;
        book.updatedAt = new Date().toISOString();
        await putCoverDataUrl(book.isbn, cached.dataUrl, uploadedPath, false);
        await putBook(book);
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
      // Another device or GitHub Actions pushed simultaneously — retry cleanly (already-uploaded covers are persisted!)
      return syncWithGitHubInternal(config, attempt + 1);
    }

    if (!putRes.ok) {
      const text = await putRes.text().catch(() => '');
      throw new Error(`GitHub 寫入失敗 (${putRes.status})：${text.slice(0, 140) || putRes.statusText}`);
    }
    pushed = true;
  }

  const { hasUnpushedLocalChanges } = await applySyncedState(mergedBooks, mergedDeleted);
  const syncedAt = new Date().toISOString();
  localStorage.setItem(LAST_SYNC_STORAGE_KEY, syncedAt);

  return {
    totalBooks: mergedBooks.length,
    pushed,
    coversSynced,
    syncedAt,
    hasUnpushedLocalChanges: hasUnpushedLocalChanges || hasMoreCoversToUpload,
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
