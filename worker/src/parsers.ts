export interface WorkerBookMetadata {
  isbn: string;
  title?: string;
  authors: string[];
  publisher?: string;
  publishedDate?: string;
  coverUrl?: string;
  source: 'eslite' | 'books.com.tw' | 'kingstone' | 'openbd' | 'google' | 'openlibrary';
}

export const ALLOWED_COVER_HOSTS = new Set([
  'im1.book.com.tw',
  'im2.book.com.tw',
  'www.books.com.tw',
  's.eslite.com',
  'assets.kingstone.com.tw',
  'cdn.kingstone.com.tw',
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
      host.endsWith('kingstone.com.tw')
    );
  } catch {
    return false;
  }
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

export function parseBooksComSearchHtml(html: string): {
  itemId: string | null;
  title?: string;
  coverUrl?: string;
} | null {
  const itemMatch = html.match(/redirect\/move\/key\/[^"']+\/item\/([0-9A-Za-z]+)/);
  const itemId = itemMatch?.[1] ?? null;

  let coverUrl: string | undefined;
  const imgMatch = html.match(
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

  if (!itemId && !coverUrl) return null;
  return { itemId, title, coverUrl };
}

export function parseBooksComProductHtml(html: string): {
  title?: string;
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
  if (!title && !coverUrl) return null;
  return { title, coverUrl };
}

export function parseKingstoneSearchHtml(html: string): Omit<WorkerBookMetadata, 'isbn'> | null {
  // Reject "no results" pages so we never pick up the "熱銷榜" fallback recommendations
  if (html.includes('searchresultnofield resultno') || html.includes('找不到與')) {
    return null;
  }

  // Scope parsing strictly to the first actual search result card
  const cardMatch = html.match(/<li[^>]*class="[^"]*displayunit[^"]*"[^>]*>([\s\S]*?)<\/li>/i);
  const scope = cardMatch?.[1] ?? html;

  const titleRaw =
    scope.match(/class="pdnamebox"[^>]*>[\s\S]*?<a[^>]*>([^<]+)</i)?.[1] ??
    scope.match(/data-name="([^"]+)"/i)?.[1];
  if (!titleRaw) return null;

  const title = decodeHtmlEntities(titleRaw)
    .replace(/^【電子書】\s*/, '')
    .trim();

  const imgMatch = scope.match(
    /(https?:\/\/(?:assets|cdn)\.kingstone\.com\.tw\/(?:prodassets|book\/images\/product)\/[^"'\s)]+)/i,
  );
  const authorBlock = scope
    .match(/class="author"[^>]*>([\s\S]*?)<\/div>/i)?.[1]
    ?.replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const authorMatch = authorBlock?.match(/^(.+?)\s*著/);
  const pubMatch = authorBlock?.match(/著\s*(.+?)\s*出版/);

  return {
    title,
    authors: authorMatch?.[1] ? [authorMatch[1].trim()] : [],
    publisher: pubMatch?.[1]?.trim(),
    coverUrl: imgMatch?.[1] ? decodeHtmlEntities(imgMatch[1]) : undefined,
    source: 'kingstone',
  };
}
