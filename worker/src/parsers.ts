export interface WorkerBookMetadata {
  isbn: string;
  title?: string;
  authors: string[];
  publisher?: string;
  publishedDate?: string;
  coverUrl?: string;
  source: 'eslite' | 'books.com.tw' | 'kingstone' | 'taaze' | 'openbd' | 'google' | 'openlibrary';
}

export const ALLOWED_COVER_HOSTS = new Set([
  'im1.book.com.tw',
  'im2.book.com.tw',
  'www.books.com.tw',
  's.eslite.com',
  'assets.kingstone.com.tw',
  'cdn.kingstone.com.tw',
  'media.taaze.tw',
  'books.google.com',
  'covers.openlibrary.org',
  'cover.openbd.jp',
]);

export function isAllowedCoverUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    return ALLOWED_COVER_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function needsCoverProxy(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return (
      host.endsWith('book.com.tw') ||
      host.endsWith('books.com.tw') ||
      host.endsWith('eslite.com') ||
      host.endsWith('kingstone.com.tw') ||
      host.endsWith('taaze.tw')
    );
  } catch {
    return false;
  }
}

export function sniffImageContentType(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  // GIF: GIF8
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif';
  }
  return null;
}

/**
 * Expand a cover URL into ordered fallback candidates.
 * Kingstone S3 often returns 403 on .webp while .jpg returns 200.
 */
export function expandCoverCandidates(rawUrl?: string): string[] {
  if (!rawUrl) return [];
  if (rawUrl.includes('kingstone.com.tw')) {
    if (/\.webp(\?|$)/i.test(rawUrl)) {
      const jpgVariant = rawUrl.replace(/\.webp(\?|$)/i, '.jpg$1');
      return [jpgVariant, rawUrl];
    }
    if (/\.jpg(\?|$)/i.test(rawUrl)) {
      const webpVariant = rawUrl.replace(/\.jpg(\?|$)/i, '.webp$1');
      return [rawUrl, webpVariant];
    }
  }
  return [rawUrl];
}

export function decodeHtmlEntities(str = ''): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)));
}

function formatSlashDate(raw?: string): string | undefined {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(raw ?? '');
  if (!m) return raw || undefined;
  return `${m[3]}-${m[1]}-${m[2]}`;
}

export function parseEsliteResponse(
  data: unknown,
  isbn: string,
): Omit<WorkerBookMetadata, 'isbn'> | null {
  const hits = (data as { hits?: { hit?: Array<{ fields?: Record<string, unknown> }> } })?.hits
    ?.hit;
  if (!Array.isArray(hits)) return null;

  const exact =
    hits.find((h) => h?.fields?.isbn === isbn || h?.fields?.ean === isbn) ??
    (hits.length === 1 ? hits[0] : null);
  const f = exact?.fields;
  if (!f || typeof f.name !== 'string' || !f.name.trim()) return null;

  const authors = Array.isArray(f.author)
    ? f.author.map((a) => String(a).trim()).filter(Boolean)
    : [];
  const publisher = Array.isArray(f.manufacturer)
    ? f.manufacturer.map((m) => String(m).trim()).find(Boolean)
    : undefined;

  const photo = typeof f.product_photo_url === 'string' ? f.product_photo_url : undefined;
  const coverUrl = photo
    ? photo.startsWith('http')
      ? photo
      : `https://s.eslite.com${photo}`
    : undefined;

  return {
    title: f.name.trim(),
    authors,
    publisher,
    publishedDate: formatSlashDate(
      typeof f.manufacturer_date === 'string' ? f.manufacturer_date : undefined,
    ),
    coverUrl,
    source: 'eslite',
  };
}

function normalizeYmdDate(raw?: string): string | undefined {
  if (!raw) return undefined;
  const m = /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(raw);
  if (!m) return undefined;
  return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
}

export function parseBooksComSearchHtml(html: string): {
  itemId: string | null;
  title?: string;
  authors?: string[];
  publisher?: string;
  publishedDate?: string;
  coverUrl?: string;
} | null {
  const itemMatch = html.match(/redirect\/move\/key\/[^"']+\/item\/([0-9A-Za-z]+)/);
  const itemId = itemMatch?.[1] ?? null;

  // Scope metadata extraction around the matched product card to avoid picking up unrelated sidebar items
  const scope =
    itemMatch?.index !== undefined
      ? html.slice(Math.max(0, itemMatch.index - 1200), itemMatch.index + 3200)
      : html;

  let coverUrl: string | undefined;
  const imgMatch =
    scope.match(
      /(?:data-src|src)=["'](https?:\/\/im\d*\.book\.com\.tw\/image\/getImage\?[^"']+)["']/i,
    ) ??
    html.match(
      /(?:data-src|src)=["'](https?:\/\/im\d*\.book\.com\.tw\/image\/getImage\?[^"']+)["']/i,
    );
  if (imgMatch?.[1]) {
    const raw = decodeHtmlEntities(imgMatch[1]);
    coverUrl = raw.replace(/([?&])w=\d+/i, '$1w=600').replace(/&h=\d+/i, '');
  } else if (itemId && /^\d{10}$/.test(itemId)) {
    const direct = `https://www.books.com.tw/img/${itemId.slice(0, 3)}/${itemId.slice(3, 6)}/${itemId.slice(6, 8)}/${itemId}.jpg`;
    coverUrl = `https://im1.book.com.tw/image/getImage?i=${encodeURIComponent(direct)}&w=600`;
  }

  let title: string | undefined;
  if (itemId) {
    const titleRegex = new RegExp(
      `href=["'][^"']*\\/item\\/${itemId}[^"']*["'][^>]*title=["']([^"']+)["']`,
      'i',
    );
    const titleMatch = html.match(titleRegex);
    if (titleMatch?.[1]) {
      title = decodeHtmlEntities(titleMatch[1]).trim();
    }
  }

  const authors = [
    ...scope.matchAll(/<a[^>]*rel=["']go_author["'][^>]*>([^<]+)<\/a>/gi),
  ]
    .map((m) => decodeHtmlEntities(m[1]).trim())
    .filter(Boolean);

  const publisherRaw =
    scope.match(/<a[^>]*rel=["']mid_publish["'][^>]*>([^<]+)<\/a>/i)?.[1] ??
    scope.match(/出版社[：:]\s*(?:<[^>]+>\s*)*([^<\s,，]+)/i)?.[1];
  const publisher = publisherRaw ? decodeHtmlEntities(publisherRaw).trim() : undefined;

  const dateRaw =
    scope.match(/出版日期[：:]\s*(?:<[^>]+>\s*)*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/i)?.[1] ??
    scope.match(/class=["'][^"']*list-date[^"']*["'][^>]*>[\s\S]*?(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/i)?.[1];
  const publishedDate = normalizeYmdDate(dateRaw);

  if (!itemId && !coverUrl) return null;
  return {
    itemId,
    title,
    ...(authors.length > 0 ? { authors: [...new Set(authors)] } : {}),
    ...(publisher ? { publisher } : {}),
    ...(publishedDate ? { publishedDate } : {}),
    coverUrl,
  };
}

export function parseBooksComProductHtml(html: string): {
  title?: string;
  authors?: string[];
  publisher?: string;
  publishedDate?: string;
  coverUrl?: string;
} | null {
  const ogTitle = html.match(/property=["']og:title["'][^>]*content=["']([^"']+)["']/i)?.[1];
  const ogImage = html.match(/property=["']og:image["'][^>]*content=["']([^"']+)["']/i)?.[1];
  const title = ogTitle
    ? decodeHtmlEntities(ogTitle)
        .replace(/\s*[|｜-]\s*博客來.*$/, '')
        .trim()
    : undefined;
  const coverUrl = ogImage ? decodeHtmlEntities(ogImage).replace(/^\/\//, 'https://') : undefined;

  const dateRaw =
    html.match(/"datePublished"\s*:\s*"(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/i)?.[1] ??
    html.match(/出版日期[：:]\s*(?:<[^>]+>\s*)*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/i)?.[1];
  const publishedDate = normalizeYmdDate(dateRaw);

  const authorBlock = html.match(/作者[：:]\s*([\s\S]{0,600}?)<\/li>/i)?.[1];
  const authors = authorBlock
    ? [...authorBlock.matchAll(/<a[^>]*>([^<]+)<\/a>/gi)]
        .map((m) => decodeHtmlEntities(m[1]).trim())
        .filter((name) => Boolean(name) && !/追蹤|新功能|確定|取消/.test(name))
    : [];

  const publisherRaw = html.match(
    /出版社[：:]\s*(?:<a[^>]*>)?\s*(?:<span[^>]*>)?\s*([^<]+)/i,
  )?.[1];
  const publisher = publisherRaw ? decodeHtmlEntities(publisherRaw).trim() : undefined;

  if (!title && !coverUrl && !publishedDate) return null;
  return {
    title,
    ...(authors.length > 0 ? { authors: [...new Set(authors)] } : {}),
    ...(publisher ? { publisher } : {}),
    ...(publishedDate ? { publishedDate } : {}),
    coverUrl,
  };
}

export function parseKingstoneSearchHtml(html: string): Omit<WorkerBookMetadata, 'isbn'> | null {
  // Reject "no results" pages so we never pick up the "熱銷榜" fallback recommendations
  if (html.includes('searchresultnofield resultno') || html.includes('找不到與')) {
    return null;
  }

  // Inspect all search result cards; prefer physical book cards that have a real cover over eBook cards with noimg
  const cardMatches = [...html.matchAll(/<li[^>]*class="[^"]*displayunit[^"]*"[^>]*>([\s\S]*?)<\/li>/gi)];
  const scopes = cardMatches.length > 0 ? cardMatches.map((m) => m[1]) : [html];

  let best: (Omit<WorkerBookMetadata, 'isbn'> & { score: number }) | null = null;

  for (const scope of scopes) {
    const titleRaw =
      scope.match(/class="pdnamebox"[^>]*>[\s\S]*?<a[^>]*>([^<]+)</i)?.[1] ??
      scope.match(/data-name="([^"]+)"/i)?.[1];
    if (!titleRaw) continue;

    const isEbook = titleRaw.includes('【電子書】');
    const title = decodeHtmlEntities(titleRaw)
      .replace(/^【電子書】\s*/, '')
      .trim();

    // Prefer .jpg img src over .webp source srcset because Kingstone S3 frequently 403s .webp
    const jpgMatch = scope.match(
      /(https?:\/\/(?:assets|cdn)\.kingstone\.com\.tw\/(?:prodassets|book\/images\/product)\/[^"'\s)]+\.jpg(?:\?[^"'\s)]*)?)/i,
    );
    const anyImgMatch = scope.match(
      /(https?:\/\/(?:assets|cdn)\.kingstone\.com\.tw\/(?:prodassets|book\/images\/product)\/[^"'\s)]+)/i,
    );
    const rawImg = jpgMatch?.[1] ?? anyImgMatch?.[1];
    const coverUrl = rawImg ? decodeHtmlEntities(rawImg) : undefined;

    const authorBlock = scope
      .match(/class="author"[^>]*>([\s\S]*?)<\/div>/i)?.[1]
      ?.replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const authorMatch = authorBlock?.match(/^(.+?)\s*著/);
    const pubMatch = authorBlock?.match(/著\s*(.+?)\s*出版/);

    const score = (coverUrl ? 10 : 0) + (isEbook ? 0 : 4) + (authorMatch ? 1 : 0);
    if (!best || score > best.score) {
      best = {
        title,
        authors: authorMatch?.[1] ? [authorMatch[1].trim()] : [],
        publisher: pubMatch?.[1]?.trim(),
        coverUrl,
        source: 'kingstone',
        score,
      };
    }
  }

  if (!best) return null;
  const { score: _ignored, ...result } = best;
  return result;
}

export function parseTaazeSearchHtml(html: string): Omit<WorkerBookMetadata, 'isbn'> | null {
  const titleMatch = html.match(/data-TITLE_MAIN=['"]([^'"]+)['"]/i);
  if (!titleMatch?.[1]) return null;

  const startIdx = titleMatch.index ?? 0;
  const scope = html.slice(startIdx, startIdx + 2500);

  const title = decodeHtmlEntities(titleMatch[1])
    .replace(/\s*[\(（](?:二手書|電子書)[\)）]\s*$/u, '')
    .trim();
  if (!title) return null;

  const pubMatch = scope.match(/data-PUBNM_MAIN=['"]([^'"]+)['"]/i);
  const publisher = pubMatch?.[1] ? decodeHtmlEntities(pubMatch[1]).trim() : undefined;

  const authorBlock = scope.match(/<div[^>]*class=['"]author['"][^>]*>([\s\S]*?)<\/div>/i)?.[1];
  const authors = authorBlock
    ? [...authorBlock.matchAll(/<a[^>]*>([^<]+)<\/a>/gi)]
        .map((m) => decodeHtmlEntities(m[1]).trim())
        .filter(Boolean)
    : [];

  const pubDateMatch = scope.match(/<div[^>]*class=['"]pubDate['"][^>]*>[^0-9]*(\d{4}-\d{2}-\d{2})/i);
  const publishedDate = pubDateMatch?.[1];

  const scMatch =
    scope.match(/showLargeImage\.html\?sc=(\d+)/i) ??
    scope.match(/hide_org_prod_Id\d*["'][^>]*value=["'](\d+)["']/i);
  const coverUrl = scMatch?.[1]
    ? `https://media.taaze.tw/showLargeImage.html?sc=${scMatch[1]}&width=400&height=540`
    : undefined;

  return {
    title,
    authors,
    publisher,
    publishedDate,
    coverUrl,
    source: 'taaze',
  };
}
