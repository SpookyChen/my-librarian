import { describe, expect, it } from 'vitest';
import type { BookRecord } from '../types/book';
import { base64ToUtf8, mergeLibraryStates, utf8ToBase64 } from './sync';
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
