import type { WorkerConfig } from '../types/book';
import { normalizeWorkerUrl } from './workerConfig';

export type SeriesSearchSource = 'auto' | 'eslite' | 'books' | 'kingstone' | 'taaze';
export type ResolvedSeriesSource = 'eslite' | 'books.com.tw' | 'kingstone' | 'taaze';

export interface SeriesSearchItem {
  id: string;
  source: ResolvedSeriesSource;
  sourceProductId?: string;
  isbn?: string;
  title: string;
  authors: string[];
  publisher?: string;
  publishedDate?: string;
  coverUrl?: string;
  rawCoverUrl?: string;
}

export interface SeriesSearchResponse {
  query: string;
  source: ResolvedSeriesSource;
  triedSources: ResolvedSeriesSource[];
  page: number;
  hasMore: boolean;
  items: SeriesSearchItem[];
}

export interface SeriesProductDetail {
  found: boolean;
  source: ResolvedSeriesSource;
  id: string;
  isbn?: string;
  title?: string;
  authors?: string[];
  publisher?: string;
  publishedDate?: string;
  coverUrl?: string;
  rawCoverUrl?: string;
}

export const SOURCE_LABELS: Record<ResolvedSeriesSource, string> = {
  eslite: '誠品',
  'books.com.tw': '博客來',
  kingstone: '金石堂',
  taaze: '讀冊',
};

const REQUEST_TIMEOUT_MS = 12_000;

function workerHeaders(config: WorkerConfig): HeadersInit | undefined {
  return config.apiKey ? { 'X-Api-Key': config.apiKey } : undefined;
}

async function fetchWorkerJson<T>(url: string, config: WorkerConfig): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: workerHeaders(config),
    });
    if (!res.ok) {
      if (res.status === 401) throw new Error('Worker API Key 驗證失敗 (401)');
      throw new Error(`搜尋失敗 (HTTP ${res.status})`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function searchSeriesBooks(
  query: string,
  source: SeriesSearchSource,
  page: number,
  config: WorkerConfig,
): Promise<SeriesSearchResponse> {
  const baseUrl = normalizeWorkerUrl(config.url);
  const params = new URLSearchParams({
    q: query.trim(),
    source,
    page: String(page),
  });
  return fetchWorkerJson<SeriesSearchResponse>(`${baseUrl}/search?${params.toString()}`, config);
}

export async function fetchSeriesProductDetail(
  source: ResolvedSeriesSource,
  productId: string,
  config: WorkerConfig,
): Promise<SeriesProductDetail | null> {
  if (source === 'eslite') return null;
  const baseUrl = normalizeWorkerUrl(config.url);
  const params = new URLSearchParams({ source, id: productId });
  try {
    return await fetchWorkerJson<SeriesProductDetail>(
      `${baseUrl}/product?${params.toString()}`,
      config,
    );
  } catch {
    return null;
  }
}

/**
 * Convert full-width ASCII characters (digits/letters) to half-width for natural volume sorting
 * and fuzzy duplicate detection against already-owned books.
 */
export function toHalfWidth(str: string): string {
  return str.replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

export function normalizeTitleForCompare(title: string): string {
  return toHalfWidth(title)
    .toLowerCase()
    .replace(/[\s()（）【】\[\]「」『』:：\-－_.,，。!！?？~～/／]+/g, '')
    .replace(/0+(\d+)/g, '$1');
}

const volumeCollator = new Intl.Collator('zh-Hant-TW', {
  numeric: true,
  sensitivity: 'base',
});

/**
 * Sort series candidates naturally by volume number (e.g. (1), (2), ..., (10) instead of (1), (10), (2)).
 */
export function sortSeriesItems(items: SeriesSearchItem[]): SeriesSearchItem[] {
  return [...items].sort((a, b) =>
    volumeCollator.compare(toHalfWidth(a.title), toHalfWidth(b.title)),
  );
}
