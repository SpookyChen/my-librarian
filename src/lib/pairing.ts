import type { GitHubSyncConfig, WorkerConfig } from '../types/book';
import { base64ToUtf8, DEFAULT_SYNC_CONFIG, utf8ToBase64 } from './sync';

const PAIR_HASH_PREFIX = '#pair=';

export interface PairingBundle {
  sync?: GitHubSyncConfig;
  worker?: WorkerConfig;
}

function toBase64Url(base64: string): string {
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(b64url: string): string {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return `${padded}${'='.repeat(padLen)}`;
}

/**
 * Build a one-scan pairing URL encoding GitHub sync and/or Cloudflare Worker config in URL fragment.
 */
export function buildPairingUrl(
  config: GitHubSyncConfig | null,
  baseUrl?: string,
  worker?: WorkerConfig | null,
): string {
  const originAndPath = baseUrl ?? `${window.location.origin}${window.location.pathname}`;
  const compact: Record<string, string> = {};
  if (config?.owner && config?.repo && config?.token) {
    compact.o = config.owner;
    compact.r = config.repo;
    compact.b = config.branch;
    compact.f = config.filePath;
    compact.t = config.token;
  }
  if (worker?.url) {
    compact.wu = worker.url;
    if (worker.apiKey) compact.wk = worker.apiKey;
  }
  const encoded = toBase64Url(utf8ToBase64(JSON.stringify(compact)));
  return `${originAndPath}${PAIR_HASH_PREFIX}${encoded}`;
}

/**
 * Extract base64url payload from a full pairing URL, `#pair=...` hash, or raw payload string.
 */
function extractPairingPayload(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  const hashIdx = trimmed.indexOf(PAIR_HASH_PREFIX);
  if (hashIdx !== -1) {
    const rest = trimmed.slice(hashIdx + PAIR_HASH_PREFIX.length);
    // Stop at whitespace if user pasted extra text around the URL
    return rest.split(/\s/)[0] || null;
  }

  if (trimmed.startsWith('pair=')) {
    return trimmed.slice('pair='.length).split(/\s/)[0] || null;
  }

  // Raw base64url string pasted directly
  if (/^[A-Za-z0-9_-]{16,}$/.test(trimmed)) {
    return trimmed;
  }

  return null;
}

/**
 * Parse pairing bundle (GitHub sync + optional Cloudflare Worker) from:
 * - full URL (`https://.../#pair=...`)
 * - URL hash (`#pair=...`)
 * - raw base64url payload
 */
export function parsePairingBundle(input: string): PairingBundle | null {
  const raw = extractPairingPayload(input);
  if (!raw) return null;
  try {
    const json = base64ToUtf8(fromBase64Url(raw));
    const parsed = JSON.parse(json) as {
      o?: string;
      r?: string;
      b?: string;
      f?: string;
      t?: string;
      wu?: string;
      wk?: string;
    };

    const sync: GitHubSyncConfig | undefined =
      parsed.o && parsed.r && parsed.t
        ? {
            ...DEFAULT_SYNC_CONFIG,
            owner: parsed.o,
            repo: parsed.r,
            branch: parsed.b || 'main',
            filePath: parsed.f || 'books.json',
            token: parsed.t,
            autoSync: true,
          }
        : undefined;

    const worker: WorkerConfig | undefined = parsed.wu
      ? {
          url: parsed.wu,
          ...(parsed.wk ? { apiKey: parsed.wk } : {}),
        }
      : undefined;

    if (!sync && !worker) return null;
    return { sync, worker };
  } catch {
    return null;
  }
}

/** Backward-compatible helper returning only GitHubSyncConfig */
export function parsePairingHash(hash: string): GitHubSyncConfig | null {
  return parsePairingBundle(hash)?.sync ?? null;
}
