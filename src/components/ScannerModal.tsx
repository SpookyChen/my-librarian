import { useState } from 'react';
import { Flashlight, FlashlightOff, Layers, Loader2, X } from 'lucide-react';
import { useCameraScanner } from '../hooks/useCameraScanner';
import { normalizeIsbn } from '../lib/isbn';

interface ScannerModalProps {
  open: boolean;
  batchMode: boolean;
  onToggleBatchMode: () => void;
  batchCount: number;
  lastScannedLabel: string | null;
  onClose: () => void;
  onDetect: (isbn: string) => void;
}

export function ScannerModal({
  open,
  batchMode,
  onToggleBatchMode,
  batchCount,
  lastScannedLabel,
  onClose,
  onDetect,
}: ScannerModalProps) {
  const [manualInput, setManualInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);

  const { videoRef, status, errorMessage, torchSupported, torchOn, toggleTorch } = useCameraScanner({
    active: open,
    onDetect,
  });

  if (!open) return null;

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const isbn = normalizeIsbn(manualInput);
    if (!isbn) {
      setInputError('請輸入有效的 10 碼或 13 碼 ISBN（978 / 979 開頭）');
      return;
    }
    setInputError(null);
    setManualInput('');
    onDetect(isbn);
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-slate-950/95 backdrop-blur-sm">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-slate-100">掃描書籍條碼</span>
          <button
            type="button"
            onClick={onToggleBatchMode}
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition ${
              batchMode
                ? 'bg-amber-400/20 text-amber-300 ring-1 ring-amber-400/50'
                : 'bg-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            <Layers className="h-3.5 w-3.5" />
            連掃模式 {batchMode ? '開' : '關'}
          </button>
        </div>

        <div className="flex items-center gap-2">
          {torchSupported && (
            <button
              type="button"
              onClick={toggleTorch}
              aria-label="切換手電筒"
              className={`rounded-lg p-2 transition ${
                torchOn
                  ? 'bg-amber-400 text-slate-950'
                  : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
              }`}
            >
              {torchOn ? <Flashlight className="h-4 w-4" /> : <FlashlightOff className="h-4 w-4" />}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label="關閉掃描器"
            className="rounded-lg bg-slate-800 p-2 text-slate-200 hover:bg-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Camera Viewport */}
      <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-black">
        <video
          ref={videoRef}
          playsInline
          muted
          className="h-full w-full object-cover"
        />

        {/* Viewfinder Frame */}
        {status === 'scanning' && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-6">
            <div className="relative h-44 w-full max-w-sm rounded-2xl border-2 border-amber-400/80 shadow-[0_0_0_9999px_rgba(2,6,23,0.58)]">
              <div className="absolute inset-x-4 top-1/2 h-0.5 -translate-y-1/2 bg-amber-400/90 shadow-[0_0_12px_rgba(251,191,36,0.9)]" />
            </div>
            <p className="mt-4 rounded-full bg-slate-950/75 px-3 py-1 text-xs text-slate-200">
              將書背 978 / 979 ISBN 條碼對準框線（日文書請避開 192 價格碼）
            </p>
          </div>
        )}

        {status === 'starting' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950/80 text-slate-200">
            <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
            <span className="text-sm">正在啟動鏡頭與條碼引擎…</span>
          </div>
        )}

        {status === 'error' && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-950/90 p-6">
            <div className="max-w-sm rounded-2xl border border-rose-500/30 bg-rose-950/40 p-5 text-center">
              <p className="text-sm font-medium text-rose-200">{errorMessage}</p>
              <p className="mt-2 text-xs text-slate-400">
                可直接使用下方手動輸入，或外接 USB / 藍牙條碼掃描器。
              </p>
            </div>
          </div>
        )}

        {/* Batch feedback pill */}
        {batchMode && (batchCount > 0 || lastScannedLabel) && (
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border border-emerald-500/40 bg-slate-950/90 px-4 py-1.5 text-xs text-emerald-300 shadow-lg">
            本次已連掃 {batchCount} 本{lastScannedLabel ? ` · ${lastScannedLabel}` : ''}
          </div>
        )}
      </div>

      {/* Fallback Manual ISBN Bar */}
      <form
        onSubmit={handleManualSubmit}
        className="border-t border-slate-800 bg-slate-900 px-4 py-3"
      >
        <div className="mx-auto flex max-w-lg gap-2">
          <input
            type="text"
            inputMode="numeric"
            value={manualInput}
            onChange={(e) => {
              setManualInput(e.target.value);
              if (inputError) setInputError(null);
            }}
            placeholder="條碼模糊？直接輸入 ISBN-10 / ISBN-13"
            className="flex-1 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-amber-400 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-xl bg-amber-400 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-amber-300"
          >
            查詢
          </button>
        </div>
        {inputError && <p className="mx-auto mt-1.5 max-w-lg text-xs text-rose-400">{inputError}</p>}
      </form>
    </div>
  );
}
