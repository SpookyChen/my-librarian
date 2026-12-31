import { useEffect, useRef, useState } from 'react';
import { Camera, Loader2, QrCode, X } from 'lucide-react';
import { detectQrFromImageFile, useQrScanner } from '../hooks/useCameraScanner';
import { parsePairingBundle, type PairingBundle } from '../lib/pairing';
import { playScanFeedback } from '../lib/sound';

interface QrPairScannerModalProps {
  open: boolean;
  onClose: () => void;
  onPaired: (bundle: PairingBundle) => void;
}

export function QrPairScannerModal({ open, onClose, onPaired }: QrPairScannerModalProps) {
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [decodingPhoto, setDecodingPhoto] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setFeedback(null);
      setDecodingPhoto(false);
    }
  }, [open]);

  const handleRawQr = (raw: string) => {
    const bundle = parsePairingBundle(raw);
    if (!bundle) {
      playScanFeedback('error');
      setFeedback('這不是有效的 Librarian 配對 QR Code，請對準另一台裝置顯示的配對 QR。');
      return;
    }
    playScanFeedback('success');
    onPaired(bundle);
  };

  const { videoRef, status, errorMessage, engineLabel } = useQrScanner({
    active: open,
    onDetect: handleRawQr,
  });

  const handlePhotoSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setDecodingPhoto(true);
    setFeedback(null);
    try {
      const raw = await detectQrFromImageFile(file);
      if (!raw) {
        playScanFeedback('error');
        setFeedback('照片中未辨識到 QR Code，請保持清晰完整再試一次。');
        return;
      }
      handleRawQr(raw);
    } catch {
      playScanFeedback('error');
      setFeedback('圖片解析失敗，請再試一次或改用貼上配對連結。');
    } finally {
      setDecodingPhoto(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[60] flex h-[100dvh] w-screen flex-col overflow-hidden bg-slate-950">
      {/* Top Bar */}
      <div
        className="flex shrink-0 items-center justify-between border-b border-slate-800 bg-slate-900/95 px-4 pb-3"
        style={{ paddingTop: 'calc(env(safe-area-inset-top, 0px) + 0.75rem)' }}
      >
        <div className="flex items-center gap-2 text-slate-100">
          <QrCode className="h-5 w-5 text-amber-400" />
          <span className="font-semibold">掃描配對 QR Code</span>
          {engineLabel && (
            <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] text-slate-400">
              {engineLabel}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="關閉掃描"
          className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-slate-800 text-slate-200 active:bg-slate-700"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Camera Viewport */}
      <div className="relative min-h-0 flex-1 bg-black">
        <video
          ref={videoRef}
          muted
          playsInline
          autoPlay
          className="h-full w-full object-cover"
        />

        {/* Square QR Targeting Frame */}
        {status === 'scanning' && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-6">
            <div className="relative aspect-square w-64 max-w-[76vw] rounded-2xl border-2 border-amber-400/90 shadow-[0_0_0_9999px_rgba(2,6,23,0.58)]">
              <span className="absolute -left-0.5 -top-0.5 h-6 w-6 rounded-tl-xl border-l-4 border-t-4 border-amber-300" />
              <span className="absolute -right-0.5 -top-0.5 h-6 w-6 rounded-tr-xl border-r-4 border-t-4 border-amber-300" />
              <span className="absolute -bottom-0.5 -left-0.5 h-6 w-6 rounded-bl-xl border-b-4 border-l-4 border-amber-300" />
              <span className="absolute -bottom-0.5 -right-0.5 h-6 w-6 rounded-br-xl border-b-4 border-r-4 border-amber-300" />
            </div>
            <p className="mt-4 rounded-full bg-slate-950/80 px-3.5 py-1.5 text-center text-xs text-slate-200">
              將另一台裝置的配對 QR Code 對準框內
            </p>
          </div>
        )}

        {status === 'starting' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950/85 text-slate-300">
            <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
            <p className="text-sm">正在啟動相機與 QR 辨識引擎…</p>
          </div>
        )}

        {status === 'error' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950/90 px-6 text-center">
            <p className="text-sm font-medium text-rose-300">{errorMessage}</p>
          </div>
        )}
      </div>

      {/* Bottom Thumb Dock */}
      <div
        className="shrink-0 space-y-2.5 border-t border-slate-800 bg-slate-900 px-4 pt-3"
        style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 0.85rem)' }}
      >
        {feedback && (
          <div className="rounded-xl border border-amber-400/30 bg-amber-950/50 px-3 py-2 text-xs text-amber-200">
            {feedback}
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={decodingPhoto}
            onClick={() => photoInputRef.current?.click()}
            className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-amber-400 px-4 py-3 text-sm font-semibold text-slate-950 hover:bg-amber-300 disabled:opacity-50"
          >
            {decodingPhoto ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Camera className="h-4 w-4" />
            )}
            {decodingPhoto ? '辨識圖片中…' : '拍照／選圖辨識 QR'}
          </button>

          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-3 text-sm font-medium text-slate-200 hover:bg-slate-700"
          >
            取消
          </button>
        </div>

        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          onChange={handlePhotoSelected}
          className="hidden"
        />
      </div>
    </div>
  );
}
