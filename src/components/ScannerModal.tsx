import { useEffect, useState } from 'react';
import { Camera, Flashlight, FlashlightOff, Layers, Loader2, X } from 'lucide-react';
import { detectIsbnFromImageFile, useCameraScanner } from '../hooks/useCameraScanner';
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
  const [photoDecoding, setPhotoDecoding] = useState(false);

  const { videoRef, status, errorMessage, engineLabel, torchSupported, torchOn, toggleTorch } =
    useCameraScanner({
      active: open,
      onDetect,
    });

  // Lock background scroll while scanner modal is open on iOS Safari / PWA
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open]);

  if (!open) return null;

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const isbn = normalizeIsbn(manualInput);
    if (!isbn) {
      setInputError('請輸入有效的 ISBN（978 / 979）或台灣特裝版 471 條碼');
      return;
    }
    setInputError(null);
    setManualInput('');
    onDetect(isbn);
  };

  const handlePhotoCapture = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setPhotoDecoding(true);
    setInputError(null);
    try {
      const isbn = await detectIsbnFromImageFile(file);
      if (!isbn) {
        setInputError('照片中未辨識到 978 / 979 / 471 書籍條碼，請對焦清晰後再拍一次。');
        return;
      }
      onDetect(isbn);
    } catch {
      setInputError('照片辨識失敗，請重試或改手動輸入 ISBN。');
    } finally {
      setPhotoDecoding(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex h-[100dvh] max-h-[100dvh] w-full flex-col overflow-hidden bg-slate-950">
      {/* Slim Top Status Bar — extra safe-area padding avoids Dynamic Island / iOS PWA status bar */}
      <div
        className="z-20 flex shrink-0 items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/95 px-4 pb-2.5"
        style={{
          paddingTop: 'calc(env(safe-area-inset-top, 0px) + 1rem)',
          paddingLeft: 'max(1rem, env(safe-area-inset-left))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))',
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-sm font-semibold text-slate-100">掃描書籍條碼</span>
          {engineLabel && status === 'scanning' && (
            <span className="truncate text-[11px] text-emerald-400">● {engineLabel}</span>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="關閉掃描器"
          className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl bg-slate-800 px-3 text-xs font-semibold text-slate-100 hover:bg-slate-700 active:bg-slate-600"
        >
          <X className="h-4 w-4" />
          關閉
        </button>
      </div>

      {/* Camera Viewport — min-h-0 + absolute video prevents iOS intrinsic video blow-up */}
      <div className="relative min-h-0 w-full flex-1 overflow-hidden bg-black">
        <video
          ref={videoRef}
          playsInline
          autoPlay
          muted
          className="absolute inset-0 h-full w-full object-cover"
        />

        {/* Viewfinder Frame */}
        {status === 'scanning' && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6">
            <div className="relative aspect-[2.2/1] w-full max-w-[300px] rounded-2xl border-2 border-amber-400/90 shadow-[0_0_0_9999px_rgba(2,6,23,0.55)]">
              <div className="absolute inset-x-4 top-1/2 h-0.5 -translate-y-1/2 bg-amber-400/90 shadow-[0_0_12px_rgba(251,191,36,0.9)]" />
            </div>
            <p className="mt-3 max-w-xs rounded-xl bg-slate-950/80 px-3 py-1.5 text-center text-[11px] leading-relaxed text-slate-200">
              手機距離條碼約 15–20 公分對焦最清晰（支援 978 / 979 與 471 條碼）
            </p>
          </div>
        )}

        {(status === 'starting' || photoDecoding) && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-slate-950/80 text-slate-200">
            <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
            <span className="text-sm">
              {photoDecoding ? '正在辨識照片條碼…' : '正在啟動鏡頭與條碼引擎…'}
            </span>
          </div>
        )}

        {status === 'error' && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-slate-950/90 p-5">
            <div className="max-w-sm rounded-2xl border border-rose-500/30 bg-rose-950/40 p-5 text-center">
              <p className="text-sm font-medium text-rose-200">{errorMessage}</p>
              <p className="mt-2 text-xs text-slate-400">
                可改點下方「拍照辨識」使用 iPhone 原生微距相機，或直接手動輸入 ISBN。
              </p>
            </div>
          </div>
        )}

        {/* Batch feedback pill */}
        {batchMode && (batchCount > 0 || lastScannedLabel) && (
          <div className="absolute bottom-3 left-1/2 z-10 max-w-[90%] -translate-x-1/2 truncate rounded-full border border-emerald-500/40 bg-slate-950/90 px-3.5 py-1.5 text-xs text-emerald-300 shadow-lg">
            本次已連掃 {batchCount} 本{lastScannedLabel ? ` · ${lastScannedLabel}` : ''}
          </div>
        )}
      </div>

      {/* Bottom Thumb Control Dock — all key controls reachable without touching iOS top notch area */}
      <div
        className="z-20 shrink-0 space-y-2.5 border-t border-slate-800 bg-slate-900 px-3 pt-2.5"
        style={{
          paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))',
          paddingLeft: 'max(0.75rem, env(safe-area-inset-left))',
          paddingRight: 'max(0.75rem, env(safe-area-inset-right))',
        }}
      >
        <div className="mx-auto flex max-w-lg items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleBatchMode}
              className={`inline-flex h-10 items-center gap-1.5 rounded-xl px-3 text-xs font-medium transition ${
                batchMode
                  ? 'bg-amber-400/20 text-amber-300 ring-1 ring-amber-400/50'
                  : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
              }`}
            >
              <Layers className="h-4 w-4" />
              連掃 {batchMode ? '開' : '關'}
            </button>

            <label
              title="使用 iPhone 原生相機拍照辨識條碼（近拍對焦更穩）"
              className="inline-flex h-10 cursor-pointer items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 text-xs font-medium text-slate-100 hover:bg-slate-700 active:bg-slate-600"
            >
              <Camera className="h-4 w-4 text-amber-400" />
              <span>拍照辨識</span>
              <input
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handlePhotoCapture}
                className="hidden"
              />
            </label>

            {torchSupported && (
              <button
                type="button"
                onClick={toggleTorch}
                aria-label="切換手電筒"
                className={`flex h-10 w-10 items-center justify-center rounded-xl transition ${
                  torchOn
                    ? 'bg-amber-400 text-slate-950'
                    : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
                }`}
              >
                {torchOn ? (
                  <Flashlight className="h-4 w-4" />
                ) : (
                  <FlashlightOff className="h-4 w-4" />
                )}
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-10 items-center gap-1 rounded-xl border border-slate-700 bg-slate-800 px-3.5 text-xs font-semibold text-slate-100 hover:bg-slate-700 active:bg-slate-600"
          >
            <X className="h-4 w-4" />
            關閉
          </button>
        </div>

        <form onSubmit={handleManualSubmit} className="mx-auto flex max-w-lg items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <input
              type="text"
              inputMode="numeric"
              value={manualInput}
              onChange={(e) => {
                setManualInput(e.target.value);
                if (inputError) setInputError(null);
              }}
              placeholder="手動輸入 ISBN-10 / ISBN-13 / 471"
              className="h-11 w-full rounded-xl border border-slate-700 bg-slate-950 pl-3 pr-11 text-base text-slate-100 placeholder:text-slate-500 focus:border-amber-400 focus:outline-none sm:text-sm"
            />
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setManualInput((prev) => (prev.toUpperCase().endsWith('X') ? prev : `${prev}X`));
                if (inputError) setInputError(null);
              }}
              title="補上 ISBN-10 檢查碼 X"
              aria-label="補上 ISBN-10 檢查碼 X"
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 font-mono text-xs font-semibold text-slate-300 hover:border-amber-400/50 hover:text-amber-300 active:bg-slate-700"
            >
              X
            </button>
          </div>

          <button
            type="submit"
            className="h-11 shrink-0 rounded-xl bg-amber-400 px-4 text-sm font-semibold text-slate-950 hover:bg-amber-300"
          >
            查詢
          </button>
        </form>

        {inputError && (
          <p className="mx-auto max-w-lg text-xs text-rose-400">{inputError}</p>
        )}
      </div>
    </div>
  );
}
