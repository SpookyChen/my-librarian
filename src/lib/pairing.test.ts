import { describe, expect, it } from 'vitest';
import { buildPairingUrl, parsePairingBundle } from './pairing';

describe('pairing URL & QR payload parsing', () => {
  const sampleSync = {
    owner: 'SpookyChen',
    repo: 'librarian-data',
    branch: 'main',
    filePath: 'books.json',
    token: 'github_pat_example_123456',
    autoSync: true,
  };
  const sampleWorker = {
    url: 'https://librarian-proxy.mylibrarian.workers.dev',
    apiKey: 'secret-key-xyz',
  };

  it('round-trips full pairing URL (what QR scanner returns)', () => {
    const url = buildPairingUrl(
      sampleSync,
      'https://spookychen.github.io/my-librarian/',
      sampleWorker,
    );
    const parsed = parsePairingBundle(url);
    expect(parsed?.sync).toEqual(sampleSync);
    expect(parsed?.worker).toEqual(sampleWorker);
  });

  it('parses #pair= hash, pair= prefix, and raw base64url payload', () => {
    const url = buildPairingUrl(
      sampleSync,
      'https://spookychen.github.io/my-librarian/',
      sampleWorker,
    );
    const hash = url.slice(url.indexOf('#pair='));
    const raw = hash.slice('#pair='.length);

    expect(parsePairingBundle(hash)?.sync?.token).toBe(sampleSync.token);
    expect(parsePairingBundle(`pair=${raw}`)?.worker?.url).toBe(sampleWorker.url);
    expect(parsePairingBundle(raw)?.sync?.repo).toBe(sampleSync.repo);
  });

  it('rejects unrelated URLs and random QR strings', () => {
    expect(parsePairingBundle('https://example.com/books/123')).toBeNull();
    expect(parsePairingBundle('9789861234567')).toBeNull();
    expect(parsePairingBundle('#pair=not-valid-base64!!!')).toBeNull();
  });
});
