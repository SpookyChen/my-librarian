import type { GitHubSyncConfig } from '../types/book';
import { base64ToUtf8, DEFAULT_SYNC_CONFIG, utf8ToBase64 } from './sync';

const PAIR_HASH_PREFIX = '#pair=';

function toBase64Url(base64: string): string {
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64url: string): string {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return `${padded}${'='.repeat(padLen)}`;
}

/**
 * Build a one-scan pairing URL encoding GitHub sync config in the URL fragment (never sent to server).
 */
export function buildPairingUrl(config: GitHubSyncConfig, baseUrl?: string): string {
  const originAndPath =
    baseUrl ?? `${window.location.origin}${window.location.pathname}`;
  const compact = {
    o: config.owner,
    r: config.repo,
    b: config.branch,
    f: config.filePath,
    t: config.token,
  };
  const encoded = toBase64Url(utf8ToBase64(JSON.stringify(compact)));
  return `${originAndPath}${PAIR_HASH_PREFIX}${encoded}`;
}

/**
 * Parse pairing config from URL hash if present.
 */
export function parsePairingHash(hash: string): GitHubSyncConfig | null {
  if (!hash.startsWith(PAIR_HASH_PREFIX)) return null;
  try {
    const raw = hash.slice(PAIR_HASH_PREFIX.length);
    const json = base64ToUtf8(fromBase64Url(raw));
    const parsed = JSON.parse(json) as {
      o?: string;
      r?: string;
      b?: string;
      f?: string;
      t?: string;
    };
    if (!parsed.o || !parsed.r || !parsed.t) return null;
    return {
      ...DEFAULT_SYNC_CONFIG,
      owner: parsed.o,
      repo: parsed.r,
      branch: parsed.b || 'main',
      filePath: parsed.f || 'books.json',
      token: parsed.t,
      autoSync: true,
    };
  } catch {
    return null;
  }
}
