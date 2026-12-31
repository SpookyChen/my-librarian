import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  CheckCircle2,
  ClipboardPaste,
  Cloud,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  QrCode,
  RefreshCw,
  ScanLine,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type { GitHubSyncConfig, WorkerConfig } from '../types/book';
import {
  clearSyncConfig,
  DEFAULT_SYNC_CONFIG,
  getLastSyncAt,
  saveSyncConfig,
  testGitHubConnection,
} from '../lib/sync';
import {
  normalizeWorkerUrl,
  saveWorkerConfig,
  testWorkerConnection,
} from '../lib/workerConfig';
import { buildPairingUrl, parsePairingBundle, type PairingBundle } from '../lib/pairing';

interface SyncSettingsModalProps {
  open: boolean;
  config: GitHubSyncConfig | null;
  workerConfig: WorkerConfig | null;
  syncing: boolean;
  onClose: () => void;
  onConfigChange: (config: GitHubSyncConfig | null) => void;
  onWorkerConfigChange: (config: WorkerConfig | null) => void;
  onSyncNow: (config: GitHubSyncConfig) => Promise<void>;
  onOpenPairScanner: () => void;
  onImportPairBundle: (bundle: PairingBundle) => void;
}

export function SyncSettingsModal({
  open,
  config,
  workerConfig,
  syncing,
  onClose,
  onConfigChange,
  onWorkerConfigChange,
  onSyncNow,
  onOpenPairScanner,
  onImportPairBundle,
}: SyncSettingsModalProps) {
  const [owner, setOwner] = useState('');
  const [repo, setRepo] = useState(DEFAULT_SYNC_CONFIG.repo);
  const [branch, setBranch] = useState(DEFAULT_SYNC_CONFIG.branch);
  const [filePath, setFilePath] = useState(DEFAULT_SYNC_CONFIG.filePath);
  const [token, setToken] = useState('');
  const [autoSync, setAutoSync] = useState(true);
  const [showToken, setShowToken] = useState(false);

  const [workerUrl, setWorkerUrl] = useState('');
  const [workerKey, setWorkerKey] = useState('');
  const [showWorkerKey, setShowWorkerKey] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testFeedback, setTestFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [testingWorker, setTestingWorker] = useState(false);
  const [workerFeedback, setWorkerFeedback] = useState<{ ok: boolean; message: string } | null>(
    null,
  );

  const [showQr, setShowQr] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [showPastePair, setShowPastePair] = useState(false);
  const [pairInput, setPairInput] = useState('');
  const [pairError, setPairError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const base = config ?? DEFAULT_SYNC_CONFIG;
    setOwner(base.owner || 'SpookyChen');
    setRepo(base.repo);
    setBranch(base.branch);
    setFilePath(base.filePath);
    setToken(base.token);
    setAutoSync(base.autoSync);
    setShowToken(false);

    setWorkerUrl(workerConfig?.url ?? '');
    setWorkerKey(workerConfig?.apiKey ?? '');
    setShowWorkerKey(false);

    setTestFeedback(null);
    setWorkerFeedback(null);
    setShowQr(false);
    setQrDataUrl(null);
    setCopiedLink(false);
    setShowPastePair(false);
    setPairInput('');
    setPairError(null);
  }, [open, config, workerConfig]);

  const draftSync: GitHubSyncConfig = {
    owner: owner.trim(),
    repo: repo.trim(),
    branch: branch.trim() || 'main',
    filePath: filePath.trim() || 'books.json',
    token: token.trim(),
    autoSync,
  };

  const draftWorker: WorkerConfig | null = normalizeWorkerUrl(workerUrl)
    ? {
        url: normalizeWorkerUrl(workerUrl),
        ...(workerKey.trim() ? { apiKey: workerKey.trim() } : {}),
      }
    : null;

  const hasSyncReady = Boolean(draftSync.owner && draftSync.repo && draftSync.token);
  const canPair = hasSyncReady || Boolean(draftWorker);

  useEffect(() => {
    if (!showQr || !canPair) {
      setQrDataUrl(null);
      return;
    }
    const url = buildPairingUrl(hasSyncReady ? draftSync : null, undefined, draftWorker);
    QRCode.toDataURL(url, {
      width: 220,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(null));
  }, [
    showQr,
    hasSyncReady,
    canPair,
    draftSync.owner,
    draftSync.repo,
    draftSync.branch,
    draftSync.filePath,
    draftSync.token,
    draftWorker?.url,
    draftWorker?.apiKey,
  ]);

  if (!open) return null;

  const lastSyncAt = getLastSyncAt();

  const handleTestGitHub = async () => {
    if (!hasSyncReady) return;
    setTesting(true);
    setTestFeedback(null);
    try {
      const res = await testGitHubConnection(draftSync);
      setTestFeedback({ ok: res.ok, message: res.message });
    } catch (err) {
      setTestFeedback({
        ok: false,
        message: err instanceof Error ? err.message : '網路連線失敗',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleTestWorker = async () => {
    if (!draftWorker) return;
    setTestingWorker(true);
    setWorkerFeedback(null);
    try {
      const res = await testWorkerConnection(draftWorker);
      setWorkerFeedback(res);
    } finally {
      setTestingWorker(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    saveWorkerConfig(draftWorker);
    onWorkerConfigChange(draftWorker);

    if (hasSyncReady) {
      saveSyncConfig(draftSync);
      onConfigChange(draftSync);
      await onSyncNow(draftSync);
    } else {
      onClose();
    }
  };

  const handleCopyPairUrl = async () => {
    if (!canPair) return;
    await navigator.clipboard.writeText(
      buildPairingUrl(hasSyncReady ? draftSync : null, undefined, draftWorker),
    );
    setCopiedLink(true);
    window.setTimeout(() => setCopiedLink(false), 2500);
  };

  const handleDisconnect = () => {
    if (!window.confirm('確定解除此裝置的 GitHub 同步設定？（不會刪除本機或遠端書單）')) return;
    clearSyncConfig();
    onConfigChange(null);
  };

  const handleApplyPairInput = () => {
    const bundle = parsePairingBundle(pairInput);
    if (!bundle) {
      setPairError('配對連結或配對碼無效，請確認完整貼上 #pair=... 連結。');
      return;
    }
    setPairError(null);
    setPairInput('');
    setShowPastePair(false);
    onImportPairBundle(bundle);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/80 p-0 backdrop-blur-sm sm:items-center sm:p-4">
      <div className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border border-slate-800 bg-slate-900 shadow-2xl sm:rounded-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Cloud className="h-5 w-5 text-amber-400" />
            <h2 className="text-base font-semibold text-slate-100">雲端同步與即時書局查詢</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSave} className="flex-1 space-y-5 overflow-y-auto p-5">
          {/* Quick Receive Pairing: Scan QR or Paste Link (essential for iOS Home Screen PWA) */}
          <section className="space-y-2.5 rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
                <QrCode className="h-4 w-4" />
                從已設定裝置快速匯入（配對）
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={onOpenPairScanner}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-400 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-300"
                >
                  <ScanLine className="h-3.5 w-3.5" />
                  掃描配對 QR
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowPastePair((v) => !v);
                    setPairError(null);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                >
                  <ClipboardPaste className="h-3.5 w-3.5" />
                  貼上連結
                </button>
              </div>
            </div>

            {showPastePair && (
              <div className="space-y-2 border-t border-emerald-500/20 pt-2.5">
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={pairInput}
                    onChange={(e) => {
                      setPairInput(e.target.value);
                      setPairError(null);
                    }}
                    placeholder="貼上配對連結（https://.../#pair=...）或配對碼"
                    className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-base text-slate-100 placeholder:text-slate-500 focus:border-emerald-400 focus:outline-none sm:text-xs"
                  />
                  <button
                    type="button"
                    disabled={!pairInput.trim()}
                    onClick={handleApplyPairInput}
                    className="shrink-0 rounded-lg bg-emerald-400 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-300 disabled:opacity-40"
                  >
                    匯入
                  </button>
                </div>
                {pairError && <p className="text-[11px] text-rose-300">{pairError}</p>}
              </div>
            )}
          </section>

          {/* Section 1: Cloudflare Worker Instant Lookup */}
          <section className="space-y-3 rounded-xl border border-amber-400/25 bg-slate-950/60 p-3.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                <Zap className="h-4 w-4" />
                Cloudflare Worker 即時查詢（誠品／博客來／金石堂）
              </div>
              {draftWorker && (
                <button
                  type="button"
                  disabled={testingWorker}
                  onClick={handleTestWorker}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                >
                  {testingWorker && <Loader2 className="h-3 w-3 animate-spin" />}
                  測試 Worker
                </button>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-400">Worker 網址</label>
              <input
                type="url"
                value={workerUrl}
                onChange={(e) => setWorkerUrl(e.target.value)}
                placeholder="https://librarian-proxy.<subdomain>.workers.dev"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-base text-slate-100 focus:border-amber-400 focus:outline-none sm:text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-400">
                API Key（選填，對應 wrangler secret put API_KEY）
              </label>
              <div className="relative mt-1">
                <input
                  type={showWorkerKey ? 'text' : 'password'}
                  value={workerKey}
                  onChange={(e) => setWorkerKey(e.target.value)}
                  placeholder="若有設定 API_KEY 再填"
                  autoComplete="off"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-3 pr-10 font-mono text-base text-slate-100 focus:border-amber-400 focus:outline-none sm:text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowWorkerKey((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                >
                  {showWorkerKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            {workerFeedback && (
              <div
                className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                  workerFeedback.ok
                    ? 'border-emerald-500/30 bg-emerald-950/50 text-emerald-200'
                    : 'border-rose-500/30 bg-rose-950/50 text-rose-200'
                }`}
              >
                {workerFeedback.ok && <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />}
                <span>{workerFeedback.message}</span>
              </div>
            )}
          </section>

          {/* Section 2: GitHub Private Data Repo Sync */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-200">
                GitHub 私有書單同步（librarian-data）
              </span>
              <a
                href="https://github.com/settings/personal-access-tokens/new"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-xs text-amber-300 hover:underline"
              >
                建立 Fine-grained PAT
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-400">GitHub Owner</label>
                <input
                  type="text"
                  value={owner}
                  onChange={(e) => setOwner(e.target.value)}
                  placeholder="SpookyChen"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 focus:border-amber-400 focus:outline-none sm:text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-400">Data Repo 名稱</label>
                <input
                  type="text"
                  value={repo}
                  onChange={(e) => setRepo(e.target.value)}
                  placeholder="librarian-data"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-base text-slate-100 focus:border-amber-400 focus:outline-none sm:text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-400">Branch</label>
                <input
                  type="text"
                  value={branch}
                  onChange={(e) => setBranch(e.target.value)}
                  placeholder="main"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-base text-slate-100 focus:border-amber-400 focus:outline-none sm:text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-400">書單路徑</label>
                <input
                  type="text"
                  value={filePath}
                  onChange={(e) => setFilePath(e.target.value)}
                  placeholder="books.json"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-base text-slate-100 focus:border-amber-400 focus:outline-none sm:text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-400">
                Fine-grained PAT（Contents: Read and write）
              </label>
              <div className="relative mt-1">
                <input
                  type={showToken ? 'text' : 'password'}
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="github_pat_..."
                  autoComplete="off"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-3 pr-10 font-mono text-base text-slate-100 focus:border-amber-400 focus:outline-none sm:text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  aria-label="顯示或隱藏 Token"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200"
                >
                  {showToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={autoSync}
                onChange={(e) => setAutoSync(e.target.checked)}
                className="h-4 w-4 rounded border-slate-700 bg-slate-950 accent-amber-400"
              />
              掃描、修改或刪除書籍後自動同步至 GitHub
            </label>

            {testFeedback && (
              <div
                className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs ${
                  testFeedback.ok
                    ? 'border-emerald-500/30 bg-emerald-950/50 text-emerald-200'
                    : 'border-rose-500/30 bg-rose-950/50 text-rose-200'
                }`}
              >
                {testFeedback.ok && <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />}
                <span>{testFeedback.message}</span>
              </div>
            )}
          </section>

          {/* QR Device Pairing (bundles both GitHub Sync + Cloudflare Worker) */}
          {canPair && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
                  <QrCode className="h-4 w-4 text-amber-400" />
                  手機一掃配對（含同步與 Worker）
                </div>
                <button
                  type="button"
                  onClick={() => setShowQr((v) => !v)}
                  className="rounded-lg bg-slate-800 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700"
                >
                  {showQr ? '隱藏 QR' : '顯示配對 QR'}
                </button>
              </div>

              {showQr && (
                <div className="mt-3 flex flex-col items-center gap-2.5 border-t border-slate-800 pt-3">
                  {qrDataUrl && (
                    <img
                      src={qrDataUrl}
                      alt="裝置配對 QR Code"
                      className="h-48 w-48 rounded-xl bg-white p-1.5"
                    />
                  )}
                  <p className="text-center text-[11px] text-amber-300/90">
                    在另一台裝置開啟「雲端同步 → 掃描配對 QR」即可匯入（iPhone 主畫面 PWA 請用 App
                    內掃碼，勿用系統相機）。QR 含金鑰，切勿分享給他人。
                  </p>
                  <button
                    type="button"
                    onClick={handleCopyPairUrl}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    {copiedLink ? '已複製配對連結' : '複製配對連結'}
                  </button>
                </div>
              )}
            </div>
          )}

          {lastSyncAt && (
            <p className="text-[11px] text-slate-500">
              上次同步時間：{new Date(lastSyncAt).toLocaleString('zh-TW')}
            </p>
          )}

          {/* Footer */}
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-4"
            style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
          >
            <div className="flex gap-2">
              {config && (
                <button
                  type="button"
                  onClick={handleDisconnect}
                  className="inline-flex items-center gap-1 rounded-xl border border-rose-500/30 px-3 py-2 text-xs text-rose-300 hover:bg-rose-500/10"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  解除同步
                </button>
              )}
              {hasSyncReady && (
                <button
                  type="button"
                  disabled={testing}
                  onClick={handleTestGitHub}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                >
                  {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  測試 GitHub
                </button>
              )}
            </div>

            <button
              type="submit"
              disabled={syncing}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-40"
            >
              {syncing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              {hasSyncReady ? '儲存並同步' : '儲存設定'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
