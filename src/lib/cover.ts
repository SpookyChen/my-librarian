const MAX_WIDTH = 360;
const QUALITY = 0.82;

/**
 * Compress a user-captured or uploaded cover image File/Blob into a small WebP/JPEG data URL
 * (~15-30 KB) suitable for IndexedDB storage and offline rendering.
 */
export async function compressCoverFile(file: Blob): Promise<string> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = bitmap.width > MAX_WIDTH ? MAX_WIDTH / bitmap.width : 1;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    ctx.drawImage(bitmap, 0, 0, width, height);

    const webp = canvas.toDataURL('image/webp', QUALITY);
    if (webp.startsWith('data:image/webp')) {
      return webp;
    }
    return canvas.toDataURL('image/jpeg', QUALITY);
  } finally {
    bitmap.close();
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
