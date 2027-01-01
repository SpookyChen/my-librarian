export interface WorkerBookMetadata {
  isbn: string;
  title?: string;
  authors: string[];
  publisher?: string;
  publishedDate?: string;
  coverUrl?: string;
  source:
    | 'eslite'
    | 'books.com.tw'
    | 'kingstone'
    | 'taaze'
    | 'nbinet'
    | 'openbd'
    | 'google'
    | 'openlibrary';
}

export interface WorkerSeriesSearchItem {
  id: string;
  source: 'eslite' | 'books.com.tw' | 'kingstone' | 'taaze';
  sourceProductId?: string;
  isbn?: string;
  title: string;
  authors: string[];
  publisher?: string;
  publishedDate?: string;
  coverUrl?: string;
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
  'www.hanmoto.com',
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

export function isPlaceholderCoverUrl(rawUrl?: string): boolean {
  if (!rawUrl) return true;
  return /(?:\/images\/restricted\.|noimg|no_image|default_book)/i.test(rawUrl);
}

/**
 * Derive Kingstone's real product cover URL from its numeric product ID.
 * For 18+ restricted books, Kingstone replaces search/og:image thumbnails with
 * `/images/restricted.jpg`, while the actual cover remains accessible on S3 by product ID.
 */
export function kingstoneProductCoverFromId(prodId?: string): string | undefined {
  if (!prodId || !/^\d{10,}$/.test(prodId)) return undefined;
  const prefix = prodId.slice(0, 5);
  return `https://assets.kingstone.com.tw/book/images/product/${prefix}/${prodId}/${prodId}b.jpg`;
}

/**
 * Expand a cover URL into ordered fallback candidates.
 * Kingstone S3 often returns 403 on .webp while .jpg returns 200, and some older IDs only have m.jpg.
 */
export function expandCoverCandidates(rawUrl?: string): string[] {
  if (!rawUrl || isPlaceholderCoverUrl(rawUrl)) return [];
  if (rawUrl.includes('kingstone.com.tw')) {
    const out: string[] = [];
    if (/\.webp(\?|$)/i.test(rawUrl)) {
      out.push(rawUrl.replace(/\.webp(\?|$)/i, '.jpg$1'), rawUrl);
    } else if (/\.jpg(\?|$)/i.test(rawUrl)) {
      out.push(rawUrl, rawUrl.replace(/\.jpg(\?|$)/i, '.webp$1'));
    } else {
      out.push(rawUrl);
    }
    if (/b\.jpg(\?|$)/i.test(rawUrl)) {
      out.push(rawUrl.replace(/b\.jpg(\?|$)/i, 'm.jpg$1'));
    }
    return [...new Set(out)];
  }
  return [rawUrl];
}

/**
 * Detect WorldCat / Library of Congress Hanyu Pinyin romanized metadata returned by
 * Google Books or Open Library for Taiwan/HK ISBNs (e.g. "Wei xian xin ling", "Huang guan wen hua chu ban").
 */
export function isRomanizedChineseMetadata(
  isbn: string,
  title?: string,
  publisher?: string,
): boolean {
  if (!/^978(?:957|986|626|962)/.test(isbn)) return false;
  const hasCjk = (s?: string) => Boolean(s && /[\u4e00-\u9fff\u3040-\u30ff]/.test(s));
  if (publisher && !hasCjk(publisher) && /\b(?:chu ban|wen hua|shu ju|gong si|tu shu|shi ye|wen xue|za zhi)\b/i.test(publisher)) {
    return true;
  }
  if (title && !hasCjk(title)) {
    // Common Pinyin bigrams/syllables that rarely appear together in genuine English titles
    const pinyinSyllables = title.match(/\b(?:zhi|shi|de|yi|wen|hua|xin|ling|liu|lang|qing|cheng|zheng|ren|xiao|gei|shang|wai|xiu|lian|ying|wu|chi|xia|xiang|yue|hao|tai|po|an|shen|zhong|fan|zhui|ji|lu)\b/gi);
    if ((pinyinSyllables?.length ?? 0) >= 2) return true;
  }
  return false;
}

/**
 * Parse a Taiwan National Central Library (NBINet Primo VE) JSON response for an ISBN.
 */
export function parseNbinetResponse(data: unknown): Omit<WorkerBookMetadata, 'isbn'> | null {
  const docs = (
    data as {
      docs?: Array<{
        pnx?: {
          display?: {
            title?: string[];
            creator?: string[];
            contributor?: string[];
            publisher?: string[];
            creationdate?: string[];
          };
        };
      }>;
    }
  )?.docs;
  if (!Array.isArray(docs) || docs.length === 0) return null;

  const display = docs[0]?.pnx?.display;
  const rawTitle = display?.title?.[0];
  if (!rawTitle) return null;

  const title = rawTitle
    .split(/\s+\/\s+/)[0]
    .replace(/\s*:\s*/g, '：')
    .trim();
  if (!title) return null;

  const rawCreators = [...(display?.creator ?? []), ...(display?.contributor ?? [])];
  const authors = [
    ...new Set(
      rawCreators
        .map((c) => {
          const qMatch = /\$\$Q([^$]+)/.exec(c);
          const cleaned = (qMatch ? qMatch[1] : c)
            .replace(/,\s*\d{4}-.*$/, '')
            .replace(/\s*\([^)]*\)\s*/g, '')
            .trim();
          return cleaned;
        })
        .filter(Boolean),
    ),
  ].slice(0, 3);

  const rawPub = display?.publisher?.[0];
  const publisher = rawPub
    ? rawPub
        .replace(/^[^:：]+[:：]\s*/, '')
        .replace(/,\s*\d{4}.*$/, '')
        .trim()
    : undefined;

  const rawDate = display?.creationdate?.[0];
  let publishedDate: string | undefined;
  if (rawDate) {
    const full = /(\d{4})[./-](\d{1,2})[./-](\d{1,2})/.exec(rawDate);
    const ym = /(\d{4})[./-](\d{1,2})/.exec(rawDate);
    const y = /(\d{4})/.exec(rawDate);
    if (full) {
      publishedDate = `${full[1]}-${full[2].padStart(2, '0')}-${full[3].padStart(2, '0')}`;
    } else if (ym) {
      publishedDate = `${ym[1]}-${ym[2].padStart(2, '0')}`;
    } else if (y) {
      publishedDate = y[1];
    }
  }

  return {
    title,
    authors,
    publisher: publisher || undefined,
    publishedDate,
    source: 'nbinet',
  };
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
    const prodId = scope.match(/href="\/basic\/(\d+)/i)?.[1];
    const jpgMatch = scope.match(
      /(https?:\/\/(?:assets|cdn)\.kingstone\.com\.tw\/(?:prodassets|book\/images\/product)\/[^"'\s)]+\.jpg(?:\?[^"'\s)]*)?)/i,
    );
    const anyImgMatch = scope.match(
      /(https?:\/\/(?:assets|cdn)\.kingstone\.com\.tw\/(?:prodassets|book\/images\/product)\/[^"'\s)]+)/i,
    );
    const rawImg = jpgMatch?.[1] ?? anyImgMatch?.[1];
    let coverUrl = rawImg ? decodeHtmlEntities(rawImg) : undefined;
    if (!coverUrl || isPlaceholderCoverUrl(coverUrl)) {
      coverUrl = kingstoneProductCoverFromId(prodId);
    }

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

function normalizeBookCode(raw?: unknown): string | undefined {
  if (typeof raw !== 'string' && typeof raw !== 'number') return undefined;
  const cleaned = String(raw).replace(/[^0-9]/g, '');
  return /^(?:97[89]|471)\d{10}$/.test(cleaned) ? cleaned : undefined;
}

function isEbookTitle(title: string): boolean {
  return /(?:【電子書】|\[電子書\]|（電子書）|\(電子書\)|電子書\s*$)/i.test(title);
}

/**
 * Parse multiple books from Eslite v2 search API response for series selection.
 */
export function parseEsliteSearchList(data: unknown): {
  items: WorkerSeriesSearchItem[];
  total: number;
} {
  const hitsObj = (
    data as {
      hits?: {
        found?: number;
        hit?: Array<{ id?: string; fields?: Record<string, unknown> }>;
      };
    }
  )?.hits;
  const hits = Array.isArray(hitsObj?.hit) ? hitsObj.hit : [];
  const total = typeof hitsObj?.found === 'number' ? hitsObj.found : hits.length;

  const items: WorkerSeriesSearchItem[] = [];
  const seen = new Set<string>();

  for (const h of hits) {
    const f = h?.fields;
    if (!f || typeof f.name !== 'string') continue;
    const title = f.name.trim();
    if (!title || isEbookTitle(title)) continue;

    const isbn = normalizeBookCode(f.isbn) ?? normalizeBookCode(f.ean);
    if (!isbn) continue;
    if (seen.has(isbn)) continue;
    seen.add(isbn);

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

    items.push({
      id: `eslite:${isbn}`,
      source: 'eslite',
      isbn,
      title,
      authors,
      publisher,
      publishedDate: formatSlashDate(
        typeof f.manufacturer_date === 'string' ? f.manufacturer_date : undefined,
      ),
      coverUrl,
    });
  }

  return { items, total };
}

/**
 * Parse multiple book cards from Books.com.tw search HTML for series selection.
 */
export function parseBooksComSearchList(html: string): WorkerSeriesSearchItem[] {
  const items: WorkerSeriesSearchItem[] = [];
  const seenIds = new Set<string>();

  const cardRegex = /redirect\/move\/key\/[^"']+\/item\/([0-9A-Za-z]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = cardRegex.exec(html)) !== null) {
    const itemId = match[1];
    if (!itemId || seenIds.has(itemId)) continue;
    seenIds.add(itemId);

    const scope = html.slice(Math.max(0, match.index - 1000), match.index + 2600);
    const titleRegex = new RegExp(
      `href=["'][^"']*\\/item\\/${itemId}[^"']*["'][^>]*title=["']([^"']+)["']`,
      'i',
    );
    const titleRaw = scope.match(titleRegex)?.[1] ?? html.match(titleRegex)?.[1];
    const title = titleRaw ? decodeHtmlEntities(titleRaw).trim() : '';
    if (!title || isEbookTitle(title)) continue;

    let coverUrl: string | undefined;
    const imgMatch = scope.match(
      /(?:data-src|src)=["'](https?:\/\/im\d*\.book\.com\.tw\/image\/getImage\?[^"']+)["']/i,
    );
    if (imgMatch?.[1]) {
      coverUrl = decodeHtmlEntities(imgMatch[1])
        .replace(/([?&])w=\d+/i, '$1w=360')
        .replace(/&h=\d+/i, '');
    } else if (/^\d{10}$/.test(itemId)) {
      const direct = `https://www.books.com.tw/img/${itemId.slice(0, 3)}/${itemId.slice(3, 6)}/${itemId.slice(6, 8)}/${itemId}.jpg`;
      coverUrl = `https://im1.book.com.tw/image/getImage?i=${encodeURIComponent(direct)}&w=360`;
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

    items.push({
      id: `books:${itemId}`,
      source: 'books.com.tw',
      sourceProductId: itemId,
      title,
      authors: [...new Set(authors)],
      publisher,
      publishedDate: normalizeYmdDate(dateRaw),
      coverUrl,
    });
  }

  return items;
}

/**
 * Parse multiple physical book cards from Kingstone book-zone search HTML.
 */
export function parseKingstoneSearchList(html: string): WorkerSeriesSearchItem[] {
  if (html.includes('searchresultnofield resultno') || html.includes('找不到與')) {
    return [];
  }

  const cardMatches = [
    ...html.matchAll(/<li[^>]*class="[^"]*displayunit[^"]*"[^>]*>([\s\S]*?)<\/li>/gi),
  ];
  const items: WorkerSeriesSearchItem[] = [];
  const seenIds = new Set<string>();

  for (const match of cardMatches) {
    const scope = match[1];
    const titleRaw =
      scope.match(/class="pdnamebox"[^>]*>[\s\S]*?<a[^>]*>([^<]+)</i)?.[1] ??
      scope.match(/data-name="([^"]+)"/i)?.[1];
    if (!titleRaw) continue;
    const title = decodeHtmlEntities(titleRaw).trim();
    if (!title || isEbookTitle(title)) continue;

    const prodId = scope.match(/href="\/basic\/([0-9A-Za-z]+)/i)?.[1];
    if (!prodId || seenIds.has(prodId)) continue;
    seenIds.add(prodId);

    // Prefer .jpg over .webp because Kingstone S3 frequently 403s .webp
    const jpgMatch = scope.match(
      /(https?:\/\/(?:assets|cdn)\.kingstone\.com\.tw\/(?:prodassets|book\/images\/product)\/[^"'\s)]+\.jpg(?:\?[^"'\s)]*)?)/i,
    );
    const anyImgMatch = scope.match(
      /(https?:\/\/(?:assets|cdn)\.kingstone\.com\.tw\/(?:prodassets|book\/images\/product)\/[^"'\s)]+)/i,
    );
    let coverUrl = (jpgMatch?.[1] ?? anyImgMatch?.[1])
      ? decodeHtmlEntities((jpgMatch?.[1] ?? anyImgMatch?.[1])!)
      : undefined;
    if (coverUrl && /\.webp(\?|$)/i.test(coverUrl)) {
      coverUrl = coverUrl.replace(/\.webp(\?|$)/i, '.jpg$1');
    }
    if (!coverUrl || isPlaceholderCoverUrl(coverUrl)) {
      coverUrl = kingstoneProductCoverFromId(prodId);
    }

    const authorBlock = scope
      .match(/class="author"[^>]*>([\s\S]*?)<\/div>/i)?.[1]
      ?.replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const authorMatch = authorBlock?.match(/^(.+?)\s*著/);
    const pubMatch = authorBlock?.match(/著\s*(.+?)\s*出版/);

    items.push({
      id: `kingstone:${prodId}`,
      source: 'kingstone',
      sourceProductId: prodId,
      title,
      authors: authorMatch?.[1] ? [authorMatch[1].trim()] : [],
      publisher: pubMatch?.[1]?.trim(),
      coverUrl,
    });
  }

  return items;
}

/**
 * Parse multiple books from TAAZE search HTML (deduplicating new/used listings by product ID).
 */
export function parseTaazeSearchList(html: string): WorkerSeriesSearchItem[] {
  const matches = [...html.matchAll(/data-TITLE_MAIN=['"]([^'"]+)['"]/gi)];
  const items: WorkerSeriesSearchItem[] = [];
  const seenIds = new Set<string>();

  for (const m of matches) {
    const rawTitle = decodeHtmlEntities(m[1]).trim();
    if (!rawTitle || isEbookTitle(rawTitle)) continue;

    const title = rawTitle.replace(/\s*[\(（](?:二手書|電子書)[\)）]\s*$/u, '').trim();
    if (!title) continue;

    const startIdx = m.index ?? 0;
    const scope = html.slice(startIdx, startIdx + 2800);

    const scId =
      scope.match(/showLargeImage\.html\?sc=(\d+)/i)?.[1] ??
      scope.match(/hide_org_prod_Id\d*["'][^>]*value=["'](\d+)["']/i)?.[1];
    if (!scId || seenIds.has(scId)) continue;
    seenIds.add(scId);

    const pubMatch = scope.match(/data-PUBNM_MAIN=['"]([^'"]+)['"]/i);
    const publisher = pubMatch?.[1] ? decodeHtmlEntities(pubMatch[1]).trim() : undefined;

    const authorBlock = scope.match(/<div[^>]*class=['"]author['"][^>]*>([\s\S]*?)<\/div>/i)?.[1];
    const authors = authorBlock
      ? [...authorBlock.matchAll(/<a[^>]*>([^<]+)<\/a>/gi)]
          .map((a) => decodeHtmlEntities(a[1]).trim())
          .filter(Boolean)
      : [];

    const pubDateMatch = scope.match(
      /<div[^>]*class=['"]pubDate['"][^>]*>[^0-9]*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/i,
    );

    items.push({
      id: `taaze:${scId}`,
      source: 'taaze',
      sourceProductId: scId,
      title,
      authors,
      publisher: publisher && publisher !== 'N/A' ? publisher : undefined,
      publishedDate: normalizeYmdDate(pubDateMatch?.[1]),
      coverUrl: `https://media.taaze.tw/showLargeImage.html?sc=${scId}&width=400&height=540`,
    });
  }

  return items;
}

/**
 * Parse ISBN and metadata from a Books.com.tw, Kingstone, or TAAZE product detail page.
 */
export function parseProductDetailHtml(
  source: 'books.com.tw' | 'kingstone' | 'taaze',
  html: string,
  sourceProductId?: string,
): {
  isbn?: string;
  title?: string;
  authors?: string[];
  publisher?: string;
  publishedDate?: string;
  coverUrl?: string;
} {
  if (source === 'books.com.tw') {
    const base = parseBooksComProductHtml(html);
    const isbnRaw =
      html.match(/"isbn"\s*:\s*"([0-9-]{10,17})"/i)?.[1] ??
      html.match(/ISBN[：:\s]*(?:<[^>]+>\s*)*([0-9-]{10,17})/i)?.[1];
    return {
      ...base,
      isbn: normalizeBookCode(isbnRaw),
    };
  }

  if (source === 'kingstone') {
    const isbnRaw =
      html.match(/ISBN[：:\s]*(?:<[^>]+>\s*)*([0-9-]{10,17})/i)?.[1] ??
      html.match(/EAN[：:\s]*(?:<[^>]+>\s*)*([0-9-]{10,17})/i)?.[1];
    const dateRaw = html.match(
      /出版日[期]?[：:]\s*(?:<[^>]+>\s*)*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/i,
    )?.[1];
    const ogTitle = html.match(/property=["']og:title["'][^>]*content=["']([^"']+)["']/i)?.[1];
    const title = ogTitle
      ? decodeHtmlEntities(ogTitle)
          .replace(/[-－|｜]\s*金石堂.*$/, '')
          .trim()
      : undefined;
    const ogImage = html.match(/property=["']og:image["'][^>]*content=["']([^"']+)["']/i)?.[1];
    let coverUrl = ogImage ? decodeHtmlEntities(ogImage) : undefined;
    if (coverUrl && /\.webp(\?|$)/i.test(coverUrl)) {
      coverUrl = coverUrl.replace(/\.webp(\?|$)/i, '.jpg$1');
    }
    if (!coverUrl || isPlaceholderCoverUrl(coverUrl)) {
      coverUrl = kingstoneProductCoverFromId(sourceProductId);
    }

    return {
      isbn: normalizeBookCode(isbnRaw),
      title,
      publishedDate: normalizeYmdDate(dateRaw),
      coverUrl,
    };
  }

  // TAAZE product page
  const isbnRaw =
    html.match(/property=["']book:isbn["'][^>]*content=["']([0-9-]{10,17})["']/i)?.[1] ??
    html.match(/ISBN[^0-9]{0,20}((?:97[89]|471)\d{10})/i)?.[1];
  const dateRaw = html.match(
    /出版日期[：:]\s*(?:<[^>]+>\s*)*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/i,
  )?.[1];
  return {
    isbn: normalizeBookCode(isbnRaw),
    publishedDate: normalizeYmdDate(dateRaw),
  };
}
