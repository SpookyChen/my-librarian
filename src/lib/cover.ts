const MAX_WIDTH = 360;
const QUALITY = 0.82;

async function loadImageFallback(file: Blob): Promise<{ width: number; height: number; draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void; cleanup: () => void }> {
  const objectUrl = URL.createObjectURL(file);
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
        cleanup: () => URL.revokeObjectURL(objectUrl),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Image decode failed'));
    };
    img.src = objectUrl;
  });
}

/**
 * Compress a user-captured, uploaded, or fetched cover image Blob into a small WebP/JPEG data URL
 * (~15-30 KB) suitable for IndexedDB storage and uploading to covers/{isbn}.webp.
 */
export async function compressCoverFile(file: Blob): Promise<string> {
  let source: {
    width: number;
    height: number;
    draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
    cleanup: () => void;
  };

  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      source = {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
        cleanup: () => bitmap.close(),
      };
    } catch {
      source = await loadImageFallback(file);
    }
  } else {
    source = await loadImageFallback(file);
  }

  try {
    const scale = source.width > MAX_WIDTH ? MAX_WIDTH / source.width : 1;
    const width = Math.max(1, Math.round(source.width * scale));
    const height = Math.max(1, Math.round(source.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    source.draw(ctx, width, height);

    const webp = canvas.toDataURL('image/webp', QUALITY);
    if (webp.startsWith('data:image/webp')) {
      return webp;
    }
    return canvas.toDataURL('image/jpeg', QUALITY);
  } finally {
    source.cleanup();
  }
}

/**
 * Fetch a CORS-enabled cover image (such as our Cloudflare Worker /cover proxy)
 * and compress it immediately into a local WebP data URL.
 */
export async function fetchAndCompressCover(
  url: string,
  headers?: HeadersInit,
): Promise<string | undefined> {
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') {
    return undefined;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, {
      headers,
      signal: controller.signal,
    });
    if (!res.ok) return undefined;
    const ct = res.headers.get('content-type') ?? '';
    if (!ct.startsWith('image/')) return undefined;
    const blob = await res.blob();
    if (blob.size < 500) return undefined;
    return await compressCoverFile(blob);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Strip Worker proxy wrapper & any embedded API key query parameter before writing to books.json.
 * Example: https://xxx.workers.dev/cover?url=https%3A%2F%2F...&key=secret -> https://...
 */
export function sanitizeCoverUrlForStorage(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname === '/cover' && parsed.searchParams.has('url')) {
      const inner = parsed.searchParams.get('url');
      return inner || undefined;
    }
    if (parsed.searchParams.has('key')) {
      parsed.searchParams.delete('key');
      return parsed.toString();
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

/**
 * Resolve the best available cover image source for rendering.
 */
export function getDisplayCover(book: {
  coverDataUrl?: string;
  coverUrl?: string;
}): string | undefined {
  return book.coverDataUrl || book.coverUrl;
}
