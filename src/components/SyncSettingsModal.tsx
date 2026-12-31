import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  CheckCircle2,
  Cloud,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  QrCode,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { GitHubSyncConfig } from '../types/book';
import {
  clearSyncConfig,
  DEFAULT_SYNC_CONFIG,
  getLastSyncAt,
  saveSyncConfig,
  testGitHubConnection,
} from '../lib/sync';
import { buildPairingUrl } from '../lib/pairing';

interface SyncSettingsModalProps {
  open: boolean;
  config: GitHubSyncConfig | null;
  syncing: boolean;
  onClose: () => void;
  onConfigChange: (config: GitHubSyncConfig | null) => void;
  onSyncNow: (config: GitHubSyncConfig) => Promise<void>;
}

export function SyncSettingsModal({
  open,
  config,
  syncing,
  onClose,
  onConfigChange,
  onSyncNow,
}: SyncSettingsModalProps) {
  const [owner, setOwner] = useState('');
  const [repo, setRepo] = useState(DEFAULT_SYNC_CONFIG.repo);
  const [branch, setBranch] = useState(DEFAULT_SYNC_CONFIG.branch);
  const [filePath, setFilePath] = useState(DEFAULT_SYNC_CONFIG.filePath);
  const [token, setToken] = useState('');
  const [autoSync, setAutoSync] = useState(true);
  const [showToken, setShowToken] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testFeedback, setTestFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  const [showQr, setShowQr] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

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
    setTestFeedback(null);
    setShowQr(false);
    setQrDataUrl(null);
    setCopiedLink(false);
  }, [open, config]);

  const draftConfig: GitHubSyncConfig = {
    owner: owner.trim(),
    repo: repo.trim(),
    branch: branch.trim() || 'main',
    filePath: filePath.trim() || 'books.json',
    token: token.trim(),
    autoSync,
  };

  const canSubmit = Boolean(draftConfig.owner && draftConfig.repo && draftConfig.token);

  useEffect(() => {
    if (!showQr || !canSubmit) {
      setQrDataUrl(null);
      return;
    }
    const url = buildPairingUrl(draftConfig);
    QRCode.toDataURL(url, {
      width: 220,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(null));
  }, [showQr, draftConfig.owner, draftConfig.repo, draftConfig.branch, draftConfig.filePath, draftConfig.token, canSubmit]);

  if (!open) return null;

  const lastSyncAt = getLastSyncAt();

  const handleTest = async () => {
    if (!canSubmit) return;
    setTesting(true);
    setTestFeedback(null);
    try {
      const res = await testGitHubConnection(draftConfig);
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

  const handleSaveAndSync = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    saveSyncConfig(draftConfig);
    onConfigChange(draftConfig);
    await onSyncNow(draftConfig);
  };

  const handleCopyPairUrl = async () => {
    if (!canSubmit) return;
    await navigator.clipboard.writeText(buildPairingUrl(draftConfig));
    setCopiedLink(true);
    window.setTimeout(() => setCopiedLink(false), 2500);
  };

  const handleDisconnect = () => {
    if (!window.confirm('確定解除此裝置的 GitHub 同步設定？（不會刪除本機或遠端書單）')) return;
    clearSyncConfig();
    onConfigChange(null);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/80 p-0 backdrop-blur-sm sm:items-center sm:p-4">
      <div className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border border-slate-800 bg-slate-900 shadow-2xl sm:rounded-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Cloud className="h-5 w-5 text-amber-400" />
            <h2 className="text-base font-semibold text-slate-100">GitHub 跨裝置同步設定</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSaveAndSync} className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Quick Setup Guide */}
          <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 text-xs text-slate-300">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-100">1 分鐘設定 Fine-grained PAT</span>
              <a
                href="https://github.com/settings/personal-access-tokens/new"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-amber-300 hover:underline"
              >
                前往 GitHub 建立
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
            <ol className="mt-2 list-inside list-decimal space-y-1 text-slate-400">
              <li>建立一個私有資料 Repo（建議命名 <code className="text-slate-200">librarian-data</code>）。</li>
              <li>Repository access 選 <strong>Only select repositories</strong>，僅勾選該資料 Repo。</li>
              <li>Repository permissions 展開 <strong>Contents</strong> → 選 <strong>Read and write</strong>。</li>
            </ol>
          </div>

          {/* Repo Config */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-400">GitHub Owner</label>
              <input
                type="text"
                value={owner}
                onChange={(e) => setOwner(e.target.value)}
                placeholder="SpookyChen"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-amber-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400">Data Repo 名稱</label>
              <input
                type="text"
                value={repo}
                onChange={(e) => setRepo(e.target.value)}
                placeholder="librarian-data"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-amber-400 focus:outline-none"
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
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 focus:border-amber-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400">書單路徑</label>
              <input
                type="text"
                value={filePath}
                onChange={(e) => setFilePath(e.target.value)}
                placeholder="books.json"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-sm text-slate-100 focus:border-amber-400 focus:outline-none"
              />
            </div>
          </div>

          {/* Token */}
          <div>
            <label className="block text-xs font-medium text-slate-400">
              Fine-grained PAT（僅存於本機瀏覽器 localStorage）
            </label>
            <div className="relative mt-1">
              <input
                type={showToken ? 'text' : 'password'}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="github_pat_..."
                autoComplete="off"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-3 pr-10 font-mono text-sm text-slate-100 focus:border-amber-400 focus:outline-none"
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

          {/* Test Connection Result */}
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

          {/* QR Device Pairing */}
          {canSubmit && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-medium text-slate-200">
                  <QrCode className="h-4 w-4 text-amber-400" />
                  手機免打字快速配對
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
                    QR Code 內含你的 PAT，僅供自己另一台裝置掃描，切勿截圖分享。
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
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-4">
            <div className="flex gap-2">
              {config && (
                <button
                  type="button"
                  onClick={handleDisconnect}
                  className="inline-flex items-center gap-1 rounded-xl border border-rose-500/30 px-3 py-2 text-xs text-rose-300 hover:bg-rose-500/10"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  解除綁定
                </button>
              )}
              <button
                type="button"
                disabled={!canSubmit || testing}
                onClick={handleTest}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-2 text-xs text-slate-200 hover:bg-slate-700 disabled:opacity-40"
              >
                {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                測試連線
              </button>
            </div>

            <button
              type="submit"
              disabled={!canSubmit || syncing}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-40"
            >
              {syncing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              儲存並同步
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
