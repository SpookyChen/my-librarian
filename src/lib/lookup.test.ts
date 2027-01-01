import { afterEach, describe, expect, it, vi } from 'vitest';
import { lookupBookByIsbn } from './lookup';

describe('lookupBookByIsbn waterfall', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('upgrades Google Books cover URL to https zoom=2 without edge curl', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          items: [
            {
              volumeInfo: {
                title: '測試書籍',
                authors: ['作者 A'],
                publisher: '測試出版',
                publishedDate: '2025-01-01',
                imageLinks: {
                  thumbnail:
                    'http://books.google.com/books/content?id=abc&printsec=frontcover&img=1&zoom=1&edge=curl&source=gbs_api',
                },
              },
            },
          ],
        }),
      }),
    );

    const res = await lookupBookByIsbn('9789864779284');
    expect(res.title).toBe('測試書籍');
    expect(res.source).toBe('google');
    // TW ISBN resolved only via Google Books stays pending so Taiwan bookstores / NBINet can verify later
    expect(res.lookupStatus).toBe('pending');
    expect(res.coverUrl).toBe(
      'https://books.google.com/books/content?id=abc&printsec=frontcover&img=1&zoom=2&source=gbs_api',
    );
  });

  it('rejects non-CJK Pinyin titles from Open Library for Taiwan ISBNs while preserving cover', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({ ok: true, json: async () => ({}) }) // Google Books miss
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            'ISBN:9789573004998': {
              title: "Wo de Fu'ermosha: Island of my dreams",
              publishers: [{ name: 'Ren ren chu ban gu fen you xian gong si' }],
              cover: { large: 'https://covers.openlibrary.org/b/id/999-L.jpg' },
            },
          }),
        })
        .mockResolvedValueOnce({ ok: true, json: async () => [null] }), // OpenBD miss
    );

    const res = await lookupBookByIsbn('9789573004998');
    expect(res.title).toBeUndefined();
    expect(res.coverUrl).toBe('https://covers.openlibrary.org/b/id/999-L.jpg');
    expect(res.lookupStatus).toBe('pending');
  });

  it('backfills missing cover from Open Library when Google Books lacks imageLinks', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          items: [
            {
              volumeInfo: {
                title: '無圖書',
                authors: ['某作者'],
              },
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          'ISBN:9780132350884': {
            title: 'Clean Code',
            cover: { large: 'https://covers.openlibrary.org/b/id/123-L.jpg' },
          },
        }),
      });
    vi.stubGlobal('fetch', fetchMock);

    const res = await lookupBookByIsbn('9780132350884');
    expect(res.title).toBe('無圖書');
    expect(res.coverUrl).toBe('https://covers.openlibrary.org/b/id/123-L.jpg');
    expect(res.lookupStatus).toBe('resolved');
  });

  it('prioritizes OpenBD for Japanese 9784 ISBNs', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => [
        {
          summary: {
            title: '詳解システム・パフォーマンス',
            author: 'Brendan Gregg／西脇靖紘',
            publisher: 'オライリー・ジャパン',
            pubdate: '202302',
            cover: 'https://cover.openbd.jp/9784873119045.jpg',
          },
        },
      ],
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await lookupBookByIsbn('9784873119045');
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('api.openbd.jp'),
      expect.anything(),
    );
    expect(res.source).toBe('openbd');
    expect(res.authors).toEqual(['Brendan Gregg', '西脇靖紘']);
    expect(res.lookupStatus).toBe('resolved');
  });

  it('returns pending status when no provider finds the book', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    const res = await lookupBookByIsbn('9789860000002');
    expect(res.title).toBeUndefined();
    expect(res.lookupStatus).toBe('pending');
  });
});
