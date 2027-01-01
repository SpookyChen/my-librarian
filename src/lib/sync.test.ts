import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BookRecord, GitHubSyncConfig } from '../types/book';
import { base64ToUtf8, fetchRemoteBooksFile, mergeLibraryStates, utf8ToBase64 } from './sync';
import { sanitizeCoverUrlForStorage } from './cover';
import { buildPairingUrl, parsePairingBundle, parsePairingHash } from './pairing';

function makeBook(overrides: Partial<BookRecord> & { isbn: string }): BookRecord {
  return {
    title: 'Sample',
    authors: [],
    source: 'google',
    lookupStatus: 'resolved',
    status: 'unread',
    tags: [],
    scannedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('sync utilities', () => {
  it('round-trips UTF-8 Traditional Chinese text through base64', () => {
    const text = JSON.stringify({ title: '設計資料密集型應用', author: '馬丁・克萊普曼' });
    expect(base64ToUtf8(utf8ToBase64(text))).toBe(text);
  });

  it('merges local and remote books while protecting manual lock and honoring tombstones', () => {
    const localBooks = [
      makeBook({
        isbn: '9780132350884',
        title: '人工修正書名',
        lookupStatus: 'manual',
        updatedAt: '2026-01-02T00:00:00.000Z',
      }),
      makeBook({
        isbn: '9789864779284',
        title: '待刪除的書',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }),
    ];

    const remoteBooks = [
      makeBook({
        isbn: '9780132350884',
        title: 'Actions 爬到的書名',
        coverPath: 'covers/9780132350884.webp',
        lookupStatus: 'resolved',
        updatedAt: '2026-01-05T00:00:00.000Z',
      }),
      makeBook({
        isbn: '9784873119045',
        title: '日文新書',
        updatedAt: '2026-01-03T00:00:00.000Z',
      }),
    ];

    const remoteDeleted = {
      '9789864779284': '2026-01-04T00:00:00.000Z',
    };

    const merged = mergeLibraryStates(localBooks, {}, remoteBooks, remoteDeleted);
    expect(merged.books.map((b) => b.isbn)).toEqual(['9780132350884', '9784873119045']);
    expect(merged.books[0].title).toBe('人工修正書名');
    expect(merged.books[0].coverPath).toBe('covers/9780132350884.webp');
    expect(merged.deleted['9789864779284']).toBe('2026-01-04T00:00:00.000Z');
  });

  it('allows re-scanning a previously deleted book when updatedAt is newer than tombstone', () => {
    const localBooks = [
      makeBook({
        isbn: '9789864779284',
        title: '重新掃入的書',
        updatedAt: '2026-01-10T00:00:00.000Z',
      }),
    ];
    const remoteDeleted = {
      '9789864779284': '2026-01-04T00:00:00.000Z',
    };

    const merged = mergeLibraryStates(localBooks, {}, [], remoteDeleted);
    expect(merged.books).toHaveLength(1);
    expect(merged.books[0].title).toBe('重新掃入的書');
    expect(merged.deleted['9789864779284']).toBeUndefined();
  });

  it('round-trips device pairing URL hash cleanly (including Worker config)', () => {
    const url = buildPairingUrl(
      {
        owner: 'SpookyChen',
        repo: 'librarian-data',
        branch: 'main',
        filePath: 'books.json',
        token: 'github_pat_test123',
        autoSync: true,
      },
      'https://spookychen.github.io/my-librarian/',
      {
        url: 'https://librarian-proxy.spooky.workers.dev',
        apiKey: 'wk_secret',
      },
    );
    const hash = new URL(url).hash;
    expect(parsePairingHash(hash)).toEqual({
      owner: 'SpookyChen',
      repo: 'librarian-data',
      branch: 'main',
      filePath: 'books.json',
      token: 'github_pat_test123',
      autoSync: true,
    });
    expect(parsePairingBundle(hash)?.worker).toEqual({
      url: 'https://librarian-proxy.spooky.workers.dev',
      apiKey: 'wk_secret',
    });
  });

  it('strips Worker /cover proxy wrapper and embedded key param before writing books.json', () => {
    expect(
      sanitizeCoverUrlForStorage(
        'https://librarian-proxy.mylibrarian.workers.dev/cover?url=https%3A%2F%2Fassets.kingstone.com.tw%2Fprodassets%2Fabc.jpg&key=secret123',
      ),
    ).toBe('https://assets.kingstone.com.tw/prodassets/abc.jpg');

    expect(sanitizeCoverUrlForStorage('https://books.google.com/books/content?id=1&key=abc')).toBe(
      'https://books.google.com/books/content?id=1',
    );
  });

  it('preserves books scanned or resolved locally while an earlier sync snapshot finishes', () => {
    // Sync snapshot taken at t=01s only knew about Book A (still pending)
    const syncedSnapshotBooks = [
      makeBook({
        isbn: '9780132350884',
        title: '查詢中… (9780132350884)',
        lookupStatus: 'pending',
        updatedAt: '2027-01-01T05:00:01.000Z',
      }),
    ];

    // By t=04s when sync finishes, Book A finished lookup AND user batch-scanned Book B
    const liveLocalBooks = [
      makeBook({
        isbn: '9780132350884',
        title: 'Clean Code',
        authors: ['Robert C. Martin'],
        lookupStatus: 'resolved',
        updatedAt: '2027-01-01T05:00:03.000Z',
      }),
      makeBook({
        isbn: '9789861339443',
        title: '山茶花情書',
        authors: ['小川糸'],
        lookupStatus: 'resolved',
        updatedAt: '2027-01-01T05:00:04.000Z',
      }),
    ];

    const finalState = mergeLibraryStates(liveLocalBooks, {}, syncedSnapshotBooks, {});
    expect(finalState.books.map((b) => b.isbn)).toEqual(['9780132350884', '9789861339443']);
    expect(finalState.books[0].title).toBe('Clean Code');
    expect(finalState.books[1].title).toBe('山茶花情書');
  });
});

describe('fetchRemoteBooksFile (>1MB GitHub Contents API handling)', () => {
  const config: GitHubSyncConfig = {
    owner: 'SpookyChen',
    repo: 'librarian-data',
    branch: 'main',
    filePath: 'books.json',
    token: 'ghp_test',
    autoSync: true,
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('fetches via Git Blobs API when Contents API omits content for files > 1 MB', async () => {
    const payload = {
      version: 1,
      exportedAt: '2027-01-01T14:00:00.000Z',
      books: [makeBook({ isbn: '9789572684207', title: '通靈王FLOWERS 新裝版 1' })],
    };
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            sha: 'blobsha123',
            size: 1_230_000,
            encoding: 'none',
            content: '',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            sha: 'blobsha123',
            encoding: 'base64',
            content: utf8ToBase64(JSON.stringify(payload)),
          }),
          { status: 200 },
        ),
      );

    const result = await fetchRemoteBooksFile(config);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain('/git/blobs/blobsha123');
    expect(result.sha).toBe('blobsha123');
    expect(result.books).toHaveLength(1);
    expect(result.books[0].title).toBe('通靈王FLOWERS 新裝版 1');
  });

  it('falls back to Git Trees + Git Blobs API on 403 too_large', async () => {
    const payload = {
      version: 1,
      exportedAt: '2027-01-01T14:00:00.000Z',
      books: [makeBook({ isbn: '9789573453611', title: 'MONSTER 怪物 1' })],
    };
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ errors: [{ code: 'too_large' }] }), { status: 403 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ tree: [{ path: 'books.json', sha: 'treesha999' }] }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            sha: 'treesha999',
            encoding: 'base64',
            content: utf8ToBase64(JSON.stringify(payload)),
          }),
          { status: 200 },
        ),
      );

    const result = await fetchRemoteBooksFile(config);
    expect(result.sha).toBe('treesha999');
    expect(result.books[0].title).toBe('MONSTER 怪物 1');
  });

  it('throws instead of returning empty books when >1MB blob & raw fallbacks fail', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ sha: 'blobsha123', size: 1_230_000, encoding: 'none', content: '' }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response('server error', { status: 500 }))
      .mockResolvedValueOnce(new Response('server error', { status: 500 }));

    await expect(fetchRemoteBooksFile(config)).rejects.toThrow(/大檔讀取失敗/);
  });
});
