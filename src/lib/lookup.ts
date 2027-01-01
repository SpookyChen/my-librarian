import type { BookSource, LookupStatus, WorkerConfig } from '../types/book';
import { fetchAndCompressCover, sanitizeCoverUrlForStorage } from './cover';
import { loadWorkerConfig, normalizeWorkerUrl } from './workerConfig';

export interface LookupBookMetadata {
  isbn: string;
  title?: string;
  authors: string[];
  publisher?: string;
  publishedDate?: string;
  coverUrl?: string;
  coverDataUrl?: string;
  source: BookSource;
  lookupStatus: LookupStatus;
}

interface ProviderResult {
  title?: string;
  authors?: string[];
  publisher?: string;
  publishedDate?: string;
  coverUrl?: string;
  coverDataUrl?: string;
  source: 'google' | 'openbd' | 'openlibrary' | 'worker';
}

const REQUEST_TIMEOUT_MS = 8000;

export function isTaiwanOrHkIsbn(isbn: string): boolean {
  return /^978(?:957|986|626|962)/.test(isbn);
}

export function hasCjkChars(text?: string): boolean {
  return Boolean(text && /[\u4e00-\u9fff\u3040-\u30ff]/.test(text));
}

export function isRomanizedChinesePublisher(publisher?: string): boolean {
  if (!publisher || hasCjkChars(publisher)) return false;
  return /\b(?:chu ban|wen hua|shu ju|gong si|tu shu|shi ye|wen xue|za zhi|wen ku|ji jin)\b/i.test(
    publisher,
  );
}

/**
 * Detect WorldCat / Library of Congress romanized Pinyin or machine-translated English metadata
 * returned by Google Books / Open Library for Taiwan/HK ISBNs.
 */
export function isUntrustedForeignMetadataForTwBook(
  isbn: string,
  title?: string,
  publisher?: string,
): boolean {
  if (!isTaiwanOrHkIsbn(isbn)) return false;
  if (title && !hasCjkChars(title)) return true;
  if (isRomanizedChinesePublisher(publisher)) return true;
  return false;
}

async function fetchJson<T>(url: string, headers?: HeadersInit): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal, headers });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

interface WorkerLookupResponse {
  found?: boolean;
  title?: string;
  authors?: string[];
  publisher?: string;
  publishedDate?: string;
  coverUrl?: string;
  rawCoverUrl?: string;
}

export async function queryWorkerProxy(
  isbn: string,
  overrideConfig?: WorkerConfig | null,
): Promise<ProviderResult | null> {
  const config = overrideConfig === undefined ? loadWorkerConfig() : overrideConfig;
  if (!config?.url) return null;

  const baseUrl = normalizeWorkerUrl(config.url);
  const headers: HeadersInit | undefined = config.apiKey
    ? { 'X-Api-Key': config.apiKey }
    : undefined;

  const data = await fetchJson<WorkerLookupResponse>(
    `${baseUrl}/lookup?isbn=${encodeURIComponent(isbn)}`,
    headers,
  );
  if (!data?.found || !data.title) return null;

  // Immediately fetch & compress cover via CORS-enabled Worker /cover into local WebP
  let coverDataUrl: string | undefined;
  if (data.coverUrl) {
    coverDataUrl = await fetchAndCompressCover(data.coverUrl, headers);
  }

  // Store only the clean upstream URL (never store Worker URL with embedded ?key= in books.json)
  const cleanCoverUrl =
    data.rawCoverUrl || sanitizeCoverUrlForStorage(data.coverUrl) || undefined;

  return {
    title: data.title,
    authors: Array.isArray(data.authors) ? data.authors : [],
    publisher: data.publisher,
    publishedDate: data.publishedDate,
    coverUrl: cleanCoverUrl,
    coverDataUrl,
    source: 'worker',
  };
}

function upgradeGoogleCoverUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  return raw
    .replace(/^http:\/\//i, 'https://')
    .replace(/&edge=curl/gi, '')
    .replace(/zoom=1\b/i, 'zoom=2');
}

interface GoogleBooksResponse {
  items?: Array<{
    volumeInfo?: {
      title?: string;
      subtitle?: string;
      authors?: string[];
      publisher?: string;
      publishedDate?: string;
      imageLinks?: {
        extraLarge?: string;
        large?: string;
        medium?: string;
        thumbnail?: string;
        smallThumbnail?: string;
      };
    };
  }>;
}

async function queryGoogleBooks(isbn: string): Promise<ProviderResult | null> {
  const data = await fetchJson<GoogleBooksResponse>(
    `https://www.googleapis.com/books/v1/volumes?q=isbn:${encodeURIComponent(isbn)}`,
  );
  const info = data?.items?.[0]?.volumeInfo;
  if (!info?.title) return null;

  const cover =
    info.imageLinks?.large ??
    info.imageLinks?.medium ??
    info.imageLinks?.thumbnail ??
    info.imageLinks?.smallThumbnail;

  return {
    title: info.subtitle ? `${info.title}：${info.subtitle}` : info.title,
    authors: info.authors ?? [],
    publisher: info.publisher,
    publishedDate: info.publishedDate,
    coverUrl: upgradeGoogleCoverUrl(cover),
    source: 'google',
  };
}

interface OpenBdItem {
  summary?: {
    title?: string;
    author?: string;
    publisher?: string;
    pubdate?: string;
    cover?: string;
  };
}

async function queryOpenBd(isbn: string): Promise<ProviderResult | null> {
  const data = await fetchJson<Array<OpenBdItem | null>>(
    `https://api.openbd.jp/v1/get?isbn=${encodeURIComponent(isbn)}`,
  );
  const summary = data?.[0]?.summary;
  if (!summary?.title) return null;

  const authors = summary.author
    ? summary.author
        .split(/[／/,、]/)
        .map((a) => a.trim())
        .filter(Boolean)
    : [];

  return {
    title: summary.title,
    authors,
    publisher: summary.publisher || undefined,
    publishedDate: summary.pubdate || undefined,
    coverUrl: summary.cover ? summary.cover.replace(/^http:\/\//i, 'https://') : undefined,
    source: 'openbd',
  };
}

interface OpenLibraryEntry {
  title?: string;
  subtitle?: string;
  authors?: Array<{ name?: string }>;
  publishers?: Array<{ name?: string }>;
  publish_date?: string;
  cover?: {
    large?: string;
    medium?: string;
    small?: string;
  };
}

async function queryOpenLibrary(isbn: string): Promise<ProviderResult | null> {
  const key = `ISBN:${isbn}`;
  const data = await fetchJson<Record<string, OpenLibraryEntry>>(
    `https://openlibrary.org/api/books?bibkeys=${encodeURIComponent(key)}&format=json&jscmd=data`,
  );
  const entry = data?.[key];
  if (!entry?.title) return null;

  const cover = entry.cover?.large ?? entry.cover?.medium ?? entry.cover?.small;

  return {
    title: entry.subtitle ? `${entry.title}: ${entry.subtitle}` : entry.title,
    authors: (entry.authors ?? []).map((a) => a.name ?? '').filter(Boolean),
    publisher: entry.publishers?.[0]?.name,
    publishedDate: entry.publish_date,
    coverUrl: cover?.replace(/^http:\/\//i, 'https://'),
    source: 'openlibrary',
  };
}

/**
 * Waterfall lookup across CORS-friendly book APIs.
 * - Japanese ISBNs (9784...) prioritize OpenBD first.
 * - If primary source finds title but lacks cover, continues waterfall to backfill cover.
 */
export async function lookupBookByIsbn(isbn: string): Promise<LookupBookMetadata> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      isbn,
      authors: [],
      source: 'manual',
      lookupStatus: 'pending',
    };
  }

  const workerConfig = typeof localStorage !== 'undefined' ? loadWorkerConfig() : null;
  const isTaiwanEan = isbn.startsWith('471');
  const isJapanese = isbn.startsWith('9784');
  // 471 commercial EANs are Taiwan bookstore SKUs not indexed by Google Books / OpenBD / Open Library
  const directProviders = isTaiwanEan
    ? []
    : isJapanese
      ? [queryOpenBd, queryGoogleBooks, queryOpenLibrary]
      : [queryGoogleBooks, queryOpenLibrary, queryOpenBd];

  // If user configured Cloudflare Worker, prioritize it first (covers Eslite, Books.com.tw, Kingstone, TAAZE)
  const providers = workerConfig
    ? [(code: string) => queryWorkerProxy(code, workerConfig), ...directProviders]
    : directProviders;

  const isTwHk = isTaiwanOrHkIsbn(isbn);
  let merged: ProviderResult | null = null;
  let needsChineseRecheck = false;

  for (const query of providers) {
    const result = await query(isbn);
    if (!result) continue;

    // Never accept non-CJK Pinyin/translated titles from Google Books / Open Library for TW/HK ISBNs;
    // keep only their cover image as a bonus and mark pending so delayed retry / Actions fetch Chinese metadata.
    const isForeignProvider = result.source === 'google' || result.source === 'openlibrary';
    const untrustedTwTitle =
      isForeignProvider && isTwHk && Boolean(result.title) && !hasCjkChars(result.title);
    const untrustedTwPub =
      isForeignProvider && isTwHk && isRomanizedChinesePublisher(result.publisher);

    if (untrustedTwTitle) {
      needsChineseRecheck = true;
      if (result.coverUrl) {
        if (merged === null) {
          merged = {
            authors: [],
            coverUrl: result.coverUrl,
            source: result.source,
          };
        } else if (!merged.coverUrl) {
          const current: ProviderResult = merged;
          merged = { ...current, coverUrl: result.coverUrl };
        }
      }
      continue;
    }

    const sanitizedResult: ProviderResult = untrustedTwPub
      ? { ...result, publisher: undefined }
      : result;
    if (untrustedTwPub || (isForeignProvider && isTwHk)) {
      needsChineseRecheck = true;
    }

    if (merged === null) {
      merged = sanitizedResult;
    } else {
      const current: ProviderResult = merged;
      // Backfill missing fields (especially coverUrl) from fallback providers
      merged = {
        ...current,
        title: current.title || sanitizedResult.title,
        authors: current.authors?.length ? current.authors : sanitizedResult.authors,
        publisher: current.publisher || sanitizedResult.publisher,
        publishedDate: current.publishedDate || sanitizedResult.publishedDate,
        coverUrl: current.coverUrl || sanitizedResult.coverUrl,
        coverDataUrl: current.coverDataUrl || sanitizedResult.coverDataUrl,
        source: current.title ? current.source : sanitizedResult.source,
      };
    }

    if (merged.title && (merged.coverDataUrl || merged.coverUrl)) {
      break;
    }
  }

  // Try compressing CORS-friendly direct covers (e.g. OpenBD / Open Library) locally as well
  let coverDataUrl = merged?.coverDataUrl;
  if (!coverDataUrl && merged?.coverUrl) {
    coverDataUrl = await fetchAndCompressCover(merged.coverUrl);
  }

  if (!merged?.title) {
    return {
      isbn,
      authors: [],
      coverUrl: sanitizeCoverUrlForStorage(merged?.coverUrl),
      coverDataUrl,
      source: 'manual',
      lookupStatus: 'pending',
    };
  }

  return {
    isbn,
    title: merged.title,
    authors: merged.authors ?? [],
    publisher: merged.publisher,
    publishedDate: merged.publishedDate,
    coverUrl: sanitizeCoverUrlForStorage(merged.coverUrl),
    coverDataUrl,
    source: merged.source,
    // Keep pending when cover is missing OR when a TW/HK book fell back to Google/OpenLibrary so
    // delayed retry / GitHub Actions can verify official Chinese bookstore / NBINet metadata.
    lookupStatus:
      !needsChineseRecheck && (coverDataUrl || merged.coverUrl) ? 'resolved' : 'pending',
  };
}
