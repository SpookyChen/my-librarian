import {
  expandCoverCandidates,
  isAllowedCoverUrl,
  needsCoverProxy,
  parseBooksComProductHtml,
  parseBooksComSearchHtml,
  parseEsliteResponse,
  parseKingstoneSearchHtml,
  parseTaazeSearchHtml,
  sniffImageContentType,
  type WorkerBookMetadata,
} from './parsers';

export interface Env {
  API_KEY?: string;
  ALLOWED_ORIGIN?: string;
}

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept-Language': 'zh-TW,zh;q=0.9,en;q=0.8',
};

const REQUEST_TIMEOUT_MS = 8000;

function corsHeaders(env: Env, extra: Record<string, string> = {}): HeadersInit {
  return {
    'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Api-Key',
    ...extra,
  };
}

function jsonResponse(body: unknown, env: Env, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: corsHeaders(env, {
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders,
    }),
  });
}

function isAuthorized(request: Request, url: URL, env: Env): boolean {
  if (!env.API_KEY) return true;
  const headerKey = request.headers.get('X-Api-Key');
  const queryKey = url.searchParams.get('key');
  return headerKey === env.API_KEY || queryKey === env.API_KEY;
}

async function fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

type ProviderPartial = Omit<WorkerBookMetadata, 'isbn'>;

async function queryEslite(isbn: string): Promise<ProviderPartial | null> {
  const res = await fetchWithTimeout(
    `https://athena.eslite.com/api/v2/search?q=${encodeURIComponent(isbn)}&size=5`,
    { headers: BROWSER_HEADERS },
  );
  if (!res?.ok) return null;
  try {
    return parseEsliteResponse(await res.json(), isbn);
  } catch {
    return null;
  }
}

async function queryBooksCom(isbn: string): Promise<ProviderPartial | null> {
  const res = await fetchWithTimeout(
    `https://search.books.com.tw/search/query/key/${encodeURIComponent(isbn)}/cat/all`,
    { headers: BROWSER_HEADERS },
  );
  if (!res?.ok) return null;
  const html = await res.text();
  const parsed = parseBooksComSearchHtml(html);
  if (!parsed) return null;

  let { title, coverUrl, publisher, publishedDate } = parsed;
  let authors = parsed.authors ?? [];
  if (parsed.itemId && (!title || !publishedDate || authors.length === 0 || !publisher)) {
    const prodRes = await fetchWithTimeout(`https://www.books.com.tw/products/${parsed.itemId}`, {
      headers: { ...BROWSER_HEADERS, Referer: 'https://search.books.com.tw/' },
    });
    if (prodRes?.ok) {
      const prod = parseBooksComProductHtml(await prodRes.text());
      title = title || prod?.title;
      coverUrl = coverUrl || prod?.coverUrl;
      if (authors.length === 0 && prod?.authors?.length) authors = prod.authors;
      publisher = publisher || prod?.publisher;
      publishedDate = publishedDate || prod?.publishedDate;
    }
  }

  if (!title && !coverUrl) return null;
  return {
    title,
    authors,
    publisher,
    publishedDate,
    coverUrl,
    source: 'books.com.tw',
  };
}

async function queryKingstone(isbn: string): Promise<ProviderPartial | null> {
  const res = await fetchWithTimeout(
    `https://www.kingstone.com.tw/search/key/${encodeURIComponent(isbn)}`,
    { headers: BROWSER_HEADERS },
  );
  if (!res?.ok) return null;
  const html = await res.text();
  return parseKingstoneSearchHtml(html);
}

async function queryTaaze(isbn: string): Promise<ProviderPartial | null> {
  const res = await fetchWithTimeout(
    `https://www.taaze.tw/rwd_searchResult.html?keyType%5B%5D=0&keyword%5B%5D=${encodeURIComponent(isbn)}`,
    { headers: BROWSER_HEADERS },
  );
  if (!res?.ok) return null;
  const html = await res.text();
  return parseTaazeSearchHtml(html);
}

async function queryOpenBd(isbn: string): Promise<ProviderPartial | null> {
  const res = await fetchWithTimeout(
    `https://api.openbd.jp/v1/get?isbn=${encodeURIComponent(isbn)}`,
  );
  if (!res?.ok) return null;
  try {
    const data = (await res.json()) as Array<{
      summary?: {
        title?: string;
        author?: string;
        publisher?: string;
        pubdate?: string;
        cover?: string;
      };
    } | null>;
    const s = data?.[0]?.summary;
    if (!s?.title) return null;
    return {
      title: s.title,
      authors: s.author
        ? s.author
            .split(/[／/,、]/)
            .map((a) => a.trim())
            .filter(Boolean)
        : [],
      publisher: s.publisher || undefined,
      publishedDate: s.pubdate || undefined,
      coverUrl: s.cover ? s.cover.replace(/^http:\/\//i, 'https://') : undefined,
      source: 'openbd',
    };
  } catch {
    return null;
  }
}

async function queryGoogleBooks(isbn: string): Promise<ProviderPartial | null> {
  const res = await fetchWithTimeout(
    `https://www.googleapis.com/books/v1/volumes?q=isbn:${encodeURIComponent(isbn)}`,
  );
  if (!res?.ok) return null;
  try {
    const data = (await res.json()) as {
      items?: Array<{
        volumeInfo?: {
          title?: string;
          subtitle?: string;
          authors?: string[];
          publisher?: string;
          publishedDate?: string;
          imageLinks?: {
            large?: string;
            medium?: string;
            thumbnail?: string;
            smallThumbnail?: string;
          };
        };
      }>;
    };
    const info = data?.items?.[0]?.volumeInfo;
    if (!info?.title) return null;
    const rawCover =
      info.imageLinks?.large ??
      info.imageLinks?.medium ??
      info.imageLinks?.thumbnail ??
      info.imageLinks?.smallThumbnail;
    const coverUrl = rawCover
      ? rawCover
          .replace(/^http:\/\//i, 'https://')
          .replace(/&edge=curl/gi, '')
          .replace(/zoom=1\b/i, 'zoom=2')
      : undefined;
    return {
      title: info.subtitle ? `${info.title}：${info.subtitle}` : info.title,
      authors: info.authors ?? [],
      publisher: info.publisher,
      publishedDate: info.publishedDate,
      coverUrl,
      source: 'google',
    };
  } catch {
    return null;
  }
}

async function queryOpenLibrary(isbn: string): Promise<ProviderPartial | null> {
  const key = `ISBN:${isbn}`;
  const res = await fetchWithTimeout(
    `https://openlibrary.org/api/books?bibkeys=${encodeURIComponent(key)}&format=json&jscmd=data`,
  );
  if (!res?.ok) return null;
  try {
    const data = (await res.json()) as Record<
      string,
      {
        title?: string;
        subtitle?: string;
        authors?: Array<{ name?: string }>;
        publishers?: Array<{ name?: string }>;
        publish_date?: string;
        cover?: { large?: string; medium?: string; small?: string };
      }
    >;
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
  } catch {
    return null;
  }
}

function refererForUrl(targetUrl: string): string | undefined {
  const host = new URL(targetUrl).hostname.toLowerCase();
  if (host.includes('book.com.tw') || host.includes('books.com.tw')) {
    return 'https://www.books.com.tw/';
  }
  if (host.includes('eslite.com')) {
    return 'https://www.eslite.com/';
  }
  if (host.includes('kingstone.com.tw')) {
    return 'https://www.kingstone.com.tw/';
  }
  if (host.includes('taaze.tw')) {
    return 'https://www.taaze.tw/';
  }
  return undefined;
}

/**
 * Verify that a single cover URL actually returns HTTP 200 with valid image magic bytes
 * (handles S3 buckets like Kingstone that serve valid JPEGs with application/octet-stream).
 */
async function verifyCoverUrl(url: string): Promise<boolean> {
  if (!isAllowedCoverUrl(url)) return false;
  const referer = refererForUrl(url);
  const res = await fetchWithTimeout(url, {
    method: 'GET',
    headers: {
      ...BROWSER_HEADERS,
      Accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
      ...(referer ? { Referer: referer } : {}),
    },
  });
  if (!res?.ok || !res.body) return false;

  const ct = (res.headers.get('content-type') || '').toLowerCase();
  const plausibleCt =
    ct.startsWith('image/') || ct.startsWith('application/octet-stream') || ct === '';
  if (!plausibleCt) {
    res.body.cancel().catch(() => {});
    return false;
  }

  const reader = res.body.getReader();
  try {
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (total < 16) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      total += value.byteLength;
    }
    const head = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      head.set(c, offset);
      offset += c.byteLength;
    }
    return sniffImageContentType(head) !== null;
  } catch {
    return false;
  } finally {
    reader.cancel().catch(() => {});
  }
}

async function pickFirstWorkingCover(
  candidates: string[],
  tried: Set<string>,
): Promise<string | undefined> {
  for (const url of candidates) {
    if (!url || tried.has(url)) continue;
    tried.add(url);
    if (await verifyCoverUrl(url)) {
      return url;
    }
  }
  return undefined;
}

async function handleLookup(isbn: string, workerOrigin: string, env: Env): Promise<Response> {
  if (!/^(?:97[89]|471)\d{10}$/.test(isbn)) {
    return jsonResponse({ error: 'Invalid ISBN-13 or Taiwan 471 EAN-13' }, env, 400);
  }

  const isTwEan = isbn.startsWith('471');
  const isTwHk = isTwEan || /^978(?:957|986|626|962)/.test(isbn);
  const isJp = isbn.startsWith('9784');

  const providers = isTwEan
    ? [queryEslite, queryBooksCom, queryKingstone, queryTaaze]
    : isTwHk
      ? [queryEslite, queryBooksCom, queryKingstone, queryTaaze, queryGoogleBooks, queryOpenLibrary]
      : isJp
        ? [queryOpenBd, queryGoogleBooks, queryEslite, queryBooksCom, queryTaaze, queryOpenLibrary]
        : [queryGoogleBooks, queryOpenLibrary, queryEslite, queryBooksCom, queryTaaze];

  let merged: ProviderPartial | null = null;
  let verifiedRawCover: string | undefined;
  const triedCovers = new Set<string>();

  for (const query of providers) {
    const res = await query(isbn);
    if (!res) continue;

    if (merged === null) {
      merged = res;
    } else {
      const current: ProviderPartial = merged;
      merged = {
        ...current,
        title: current.title || res.title,
        authors: current.authors.length > 0 ? current.authors : res.authors,
        publisher: current.publisher || res.publisher,
        publishedDate: current.publishedDate || res.publishedDate,
        coverUrl: current.coverUrl || res.coverUrl,
      };
    }

    // Verify cover candidates BEFORE deciding to break early (so a 403 Kingstone .webp never blocks TAAZE fallback)
    if (!verifiedRawCover && res.coverUrl) {
      verifiedRawCover = await pickFirstWorkingCover(
        expandCoverCandidates(res.coverUrl),
        triedCovers,
      );
    }

    if (merged.title && merged.authors.length > 0 && merged.publishedDate && verifiedRawCover) {
      break;
    }
  }

  if (!merged?.title) {
    return jsonResponse({ found: false, isbn }, env, 200, {
      'Cache-Control': 'public, max-age=300',
    });
  }

  if (!verifiedRawCover && !isTwEan) {
    verifiedRawCover = await pickFirstWorkingCover(
      [`https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false`],
      triedCovers,
    );
  }

  // Proxy bookstore cover URLs through /cover so Referer / hotlink / octet-stream MIME rules never break <img>
  let coverUrl = verifiedRawCover;
  if (coverUrl && needsCoverProxy(coverUrl)) {
    const keyParam = env.API_KEY ? `&key=${encodeURIComponent(env.API_KEY)}` : '';
    coverUrl = `${workerOrigin}/cover?url=${encodeURIComponent(coverUrl)}${keyParam}`;
  }

  return jsonResponse(
    {
      found: true,
      isbn,
      title: merged.title,
      authors: merged.authors,
      publisher: merged.publisher,
      publishedDate: merged.publishedDate,
      coverUrl,
      rawCoverUrl: verifiedRawCover,
      source: merged.source,
    },
    env,
    200,
    { 'Cache-Control': 'public, max-age=86400' },
  );
}

async function handleCoverProxy(targetUrl: string, env: Env): Promise<Response> {
  if (!isAllowedCoverUrl(targetUrl)) {
    return jsonResponse({ error: 'Cover host not allowed' }, env, 403);
  }

  const referer = refererForUrl(targetUrl);

  const upstream = await fetchWithTimeout(targetUrl, {
    headers: {
      ...BROWSER_HEADERS,
      Accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
      ...(referer ? { Referer: referer } : {}),
    },
  });

  if (!upstream?.ok) {
    return new Response('Upstream cover unavailable', {
      status: upstream?.status || 502,
      headers: corsHeaders(env),
    });
  }

  const buf = new Uint8Array(await upstream.arrayBuffer());
  const sniffed = sniffImageContentType(buf);
  const rawCt = (upstream.headers.get('content-type') || '').toLowerCase();
  const finalCt = sniffed ?? (rawCt.startsWith('image/') ? rawCt : null);

  if (!finalCt) {
    return new Response('Upstream did not return a valid image', {
      status: 502,
      headers: corsHeaders(env),
    });
  }

  return new Response(buf, {
    status: 200,
    headers: corsHeaders(env, {
      'Content-Type': finalCt,
      'Cache-Control': 'public, max-age=2592000',
    }),
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env) });
    }

    if (request.method !== 'GET') {
      return jsonResponse({ error: 'Method not allowed' }, env, 405);
    }

    const url = new URL(request.url);

    if (!isAuthorized(request, url, env)) {
      return jsonResponse({ error: 'Unauthorized' }, env, 401);
    }

    if (url.pathname === '/health' || url.pathname === '/') {
      return jsonResponse(
        {
          ok: true,
          service: 'librarian-proxy',
          protected: Boolean(env.API_KEY),
        },
        env,
      );
    }

    if (url.pathname === '/lookup') {
      const isbn = (url.searchParams.get('isbn') || '').replace(/[^0-9]/g, '');
      return handleLookup(isbn, url.origin, env);
    }

    if (url.pathname === '/cover') {
      const target = url.searchParams.get('url') || '';
      return handleCoverProxy(target, env);
    }

    return jsonResponse({ error: 'Not found' }, env, 404);
  },
};
