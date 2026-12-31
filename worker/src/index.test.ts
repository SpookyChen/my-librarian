import { describe, expect, it } from 'vitest';
import {
  isAllowedCoverUrl,
  parseBooksComSearchHtml,
  parseEsliteResponse,
  parseKingstoneSearchHtml,
} from './parsers';
import worker from './index';

describe('worker parsers & security', () => {
  it('enforces strict cover host allowlist (blocks SSRF / arbitrary URLs)', () => {
    expect(isAllowedCoverUrl('https://im1.book.com.tw/image/getImage?i=test')).toBe(true);
    expect(isAllowedCoverUrl('https://s.eslite.com/upload/book.jpg')).toBe(true);
    expect(isAllowedCoverUrl('https://cdn.kingstone.com.tw/book/images/product/1.jpg')).toBe(true);
    expect(isAllowedCoverUrl('https://evil.example.com/phish.jpg')).toBe(false);
    expect(isAllowedCoverUrl('http://127.0.0.1:8080/secret')).toBe(false);
    expect(isAllowedCoverUrl('file:///etc/passwd')).toBe(false);
  });

  it('parses Eslite, Books.com.tw, and Kingstone cleanly', () => {
    const eslite = parseEsliteResponse(
      {
        hits: {
          hit: [
            {
              fields: {
                isbn: '9786267834329',
                name: '青瓷',
                author: ['有吉佐和子'],
                manufacturer: ['圓神出版社有限公司'],
                manufacturer_date: '08/01/2026 00:00:00',
              },
            },
          ],
        },
      },
      '9786267834329',
    );
    expect(eslite?.title).toBe('青瓷');
    expect(eslite?.publishedDate).toBe('2026-08-01');

    const books = parseBooksComSearchHtml(
      `<a href="//search.books.com.tw/redirect/move/key/9789573273790/area/mid_name/item/0010633653/page/1" title="在全世界迷路"></a>`,
    );
    expect(books?.title).toBe('在全世界迷路');
    expect(books?.coverUrl).toContain('0010633653.jpg');

    const ks = parseKingstoneSearchHtml(`
      <div class="pdnamebox"><a href="#">【電子書】青瓷</a></div>
      <div class="author">有吉佐和子 &nbsp;著 圓神 &nbsp;出版</div>
    `);
    expect(ks?.title).toBe('青瓷');
    expect(ks?.authors).toEqual(['有吉佐和子']);
    expect(ks?.publisher).toBe('圓神');
  });

  it('handles CORS preflight and API_KEY protection', async () => {
    const preflight = await worker.fetch(
      new Request('https://worker.example.dev/lookup?isbn=9786267834329', { method: 'OPTIONS' }),
      {},
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const unauth = await worker.fetch(new Request('https://worker.example.dev/health'), {
      API_KEY: 'secret-123',
    });
    expect(unauth.status).toBe(401);

    const auth = await worker.fetch(
      new Request('https://worker.example.dev/health', {
        headers: { 'X-Api-Key': 'secret-123' },
      }),
      { API_KEY: 'secret-123' },
    );
    expect(auth.status).toBe(200);
    const body = (await auth.json()) as { ok: boolean; protected: boolean };
    expect(body.ok).toBe(true);
    expect(body.protected).toBe(true);
  });
});
