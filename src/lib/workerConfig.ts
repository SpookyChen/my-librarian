import type { WorkerConfig } from '../types/book';

const WORKER_STORAGE_KEY = 'librarian.workerConfig.v1';

export function normalizeWorkerUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export function loadWorkerConfig(): WorkerConfig | null {
  try {
    const raw = localStorage.getItem(WORKER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WorkerConfig>;
    const url = normalizeWorkerUrl(parsed.url ?? '');
    if (!url) return null;
    return {
      url,
      apiKey: parsed.apiKey?.trim() || undefined,
    };
  } catch {
    return null;
  }
}

export function saveWorkerConfig(config: WorkerConfig | null): void {
  if (!config || !normalizeWorkerUrl(config.url)) {
    localStorage.removeItem(WORKER_STORAGE_KEY);
    return;
  }
  const normalized: WorkerConfig = {
    url: normalizeWorkerUrl(config.url),
    ...(config.apiKey?.trim() ? { apiKey: config.apiKey.trim() } : {}),
  };
  localStorage.setItem(WORKER_STORAGE_KEY, JSON.stringify(normalized));
}

export async function testWorkerConnection(
  config: WorkerConfig,
): Promise<{ ok: boolean; message: string }> {
  const baseUrl = normalizeWorkerUrl(config.url);
  if (!/^https?:\/\//i.test(baseUrl)) {
    return { ok: false, message: '請輸入以 https:// 開頭的 Worker 網址' };
  }

  const startedAt = performance.now();
  const headers: HeadersInit = config.apiKey?.trim()
    ? { 'X-Api-Key': config.apiKey.trim() }
    : {};

  try {
    const res = await fetch(`${baseUrl}/health`, {
      headers,
      signal: AbortSignal.timeout(8000),
      cache: 'no-store',
    });
    const elapsedMs = Math.round(performance.now() - startedAt);
    if (res.status === 401) {
      return { ok: false, message: 'API Key 驗證失敗 (401)' };
    }
    if (!res.ok) {
      return { ok: false, message: `Worker 回應異常 (HTTP ${res.status})` };
    }
    const data = (await res.json()) as { ok?: boolean; service?: string };
    if (!data.ok) {
      return { ok: false, message: '端點不是 Librarian Proxy Worker' };
    }
    return { ok: true, message: `Worker 連線成功（${elapsedMs}ms，支援誠品／博客來即時查詢）` };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? `無法連線至 Worker：${err.message}` : '無法連線至 Worker',
    };
  }
}
