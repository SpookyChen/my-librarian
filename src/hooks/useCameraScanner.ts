import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarcodeDetector as PonyfillBarcodeDetector,
  prepareZXingModule,
} from 'barcode-detector/ponyfill';
import zxingWasmUrl from '../wasm/zxing_reader.wasm?url';
import { normalizeIsbn } from '../lib/isbn';

interface UseCameraScannerOptions {
  active: boolean;
  onDetect: (isbn: string) => void;
}

interface CameraScannerState {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  status: 'idle' | 'starting' | 'scanning' | 'error';
  errorMessage: string | null;
  engineLabel: string | null;
  torchSupported: boolean;
  torchOn: boolean;
  toggleTorch: () => Promise<void>;
}

type DetectorInstance = {
  detect: (source: ImageData | HTMLCanvasElement | ImageBitmap) => Promise<Array<{ rawValue: string }>>;
};

let zxingPreparedPromise: Promise<unknown> | null = null;

function ensureZxingWasmReady(): Promise<unknown> {
  if (!zxingPreparedPromise) {
    zxingPreparedPromise = prepareZXingModule({
      overrides: {
        locateFile: (file: string, prefix: string) =>
          file.endsWith('.wasm') ? zxingWasmUrl : prefix + file,
      },
      fireImmediately: true,
    });
  }
  return zxingPreparedPromise;
}

async function createDetectorForFormat(
  format: 'ean_13' | 'qr_code',
): Promise<{
  detector: DetectorInstance;
  engineLabel: string;
}> {
  const NativeDetector = (
    window as unknown as {
      BarcodeDetector?: {
        new (opts?: { formats?: string[] }): DetectorInstance;
        getSupportedFormats?: () => Promise<string[]>;
      };
    }
  ).BarcodeDetector;

  if (NativeDetector && typeof NativeDetector.getSupportedFormats === 'function') {
    try {
      const supported = await NativeDetector.getSupportedFormats();
      if (supported.includes(format)) {
        return {
          detector: new NativeDetector({ formats: [format] }),
          engineLabel: '原生引擎',
        };
      }
    } catch {
      // Fallback to local WASM ponyfill
    }
  }

  await ensureZxingWasmReady();
  return {
    detector: new PonyfillBarcodeDetector({ formats: [format] }),
    engineLabel: 'WASM 引擎',
  };
}

export async function createEan13Detector(): Promise<{
  detector: DetectorInstance;
  engineLabel: string;
}> {
  return createDetectorForFormat('ean_13');
}

export async function createQrDetector(): Promise<{
  detector: DetectorInstance;
  engineLabel: string;
}> {
  return createDetectorForFormat('qr_code');
}

/**
 * Decode a QR code payload from a still photo or screenshot image.
 */
export async function detectQrFromImageFile(file: Blob): Promise<string | null> {
  const { detector } = await createQrDetector();
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    const maxDim = Math.max(bitmap.width, bitmap.height);
    const scales = maxDim > 1400 ? [1400 / maxDim, 1] : [1];

    for (const scale of scales) {
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      canvas.width = w;
      canvas.height = h;
      ctx.drawImage(bitmap, 0, 0, w, h);
      const imageData = ctx.getImageData(0, 0, w, h);
      const results = await detector.detect(imageData);
      for (const item of results) {
        const value = item.rawValue?.trim();
        if (value) return value;
      }
    }
    return null;
  } finally {
    bitmap.close();
  }
}

/**
 * Decode an ISBN barcode from a still photo (e.g., iPhone native Camera capture fallback).
 */
export async function detectIsbnFromImageFile(file: Blob): Promise<string | null> {
  const { detector } = await createEan13Detector();
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    // Try scaled (1400px) first for fast sharp 1D decoding, then original if smaller/failed
    const maxDim = Math.max(bitmap.width, bitmap.height);
    const scales = maxDim > 1400 ? [1400 / maxDim, 1] : [1];

    for (const scale of scales) {
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      canvas.width = w;
      canvas.height = h;
      ctx.drawImage(bitmap, 0, 0, w, h);
      const imageData = ctx.getImageData(0, 0, w, h);
      const results = await detector.detect(imageData);
      for (const item of results) {
        const isbn = normalizeIsbn(item.rawValue);
        if (isbn) return isbn;
      }
    }
    return null;
  } finally {
    bitmap.close();
  }
}

const SCAN_INTERVAL_MS = 140;
const DUPLICATE_COOLDOWN_MS = 2500;
const MAX_DECODE_WIDTH = 960;

export function useCameraScanner({ active, onDetect }: UseCameraScannerOptions): CameraScannerState {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const onDetectRef = useRef(onDetect);
  onDetectRef.current = onDetect;

  const [status, setStatus] = useState<'idle' | 'starting' | 'scanning' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [engineLabel, setEngineLabel] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  const toggleTorch = useCallback(async () => {
    const track = trackRef.current;
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      // Ignore unsupported runtime constraint errors
    }
  }, [torchOn, torchSupported]);

  useEffect(() => {
    if (!active) {
      setStatus('idle');
      setErrorMessage(null);
      setEngineLabel(null);
      setTorchSupported(false);
      setTorchOn(false);
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let timerId: number | null = null;

    let lastEmittedIsbn = '';
    let lastEmittedAt = 0;
    let frameIndex = 0;

    // Reusable 2D canvas avoids iOS OffscreenCanvas quirks and per-frame allocations
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setStatus('error');
        setErrorMessage('此瀏覽器不支援相機存取，請改用 HTTPS 連線或下方「拍照辨識」。');
        return;
      }

      setStatus('starting');
      setErrorMessage(null);

      try {
        const [{ detector, engineLabel: label }, mediaStream] = await Promise.all([
          createEan13Detector(),
          navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1920, min: 1280 },
              height: { ideal: 1080, min: 720 },
            },
            audio: false,
          }),
        ]);

        stream = mediaStream;

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        setEngineLabel(label);

        const videoTrack = stream.getVideoTracks()[0];
        trackRef.current = videoTrack ?? null;

        if (videoTrack) {
          const caps = (
            videoTrack.getCapabilities ? videoTrack.getCapabilities() : {}
          ) as MediaTrackCapabilities & {
            torch?: boolean;
            focusMode?: string[];
            zoom?: { min: number; max: number };
          };

          if (caps.torch) {
            setTorchSupported(true);
          }

          const advanced: MediaTrackConstraintSet[] = [];
          if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
            advanced.push({ focusMode: 'continuous' } as MediaTrackConstraintSet);
          }
          // Slight digital zoom (~1.5x) helps iPhone stay within comfortable focus distance
          if (caps.zoom && caps.zoom.max >= 1.5 && caps.zoom.min <= 1.5) {
            advanced.push({ zoom: 1.5 } as MediaTrackConstraintSet);
          }
          if (advanced.length > 0) {
            videoTrack.applyConstraints({ advanced }).catch(() => {});
          }
        }

        const video = videoRef.current;
        if (!video) return;

        video.setAttribute('playsinline', 'true');
        video.setAttribute('webkit-playsinline', 'true');
        video.srcObject = stream;
        await video.play();

        if (cancelled) return;
        setStatus('scanning');

        const tick = async () => {
          if (cancelled) return;

          if (ctx && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0) {
            try {
              const vw = video.videoWidth;
              const vh = video.videoHeight;

              // Alternate: 2 ticks on crisp center ROI strip, 1 tick on full frame (for vertical/off-center barcodes)
              const useFullFrame = frameIndex % 3 === 2;
              frameIndex++;

              let sx = 0;
              let sy = 0;
              let sw = vw;
              let sh = vh;

              if (!useFullFrame) {
                sw = Math.round(vw * 0.92);
                sh = Math.round(vh * 0.5);
                sx = Math.round((vw - sw) / 2);
                sy = Math.round((vh - sh) / 2);
              }

              const scale = sw > MAX_DECODE_WIDTH ? MAX_DECODE_WIDTH / sw : 1;
              const dw = Math.max(1, Math.round(sw * scale));
              const dh = Math.max(1, Math.round(sh * scale));

              if (canvas.width !== dw || canvas.height !== dh) {
                canvas.width = dw;
                canvas.height = dh;
              }

              ctx.drawImage(video, sx, sy, sw, sh, 0, 0, dw, dh);
              const imageData = ctx.getImageData(0, 0, dw, dh);
              const results = await detector.detect(imageData);
              const now = performance.now();

              for (const item of results) {
                const isbn = normalizeIsbn(item.rawValue);
                if (!isbn) continue;

                // ZXing-C++ already enforces minLineCount >= 2 internally + EAN-13 check digit
                if (isbn === lastEmittedIsbn && now - lastEmittedAt < DUPLICATE_COOLDOWN_MS) {
                  continue;
                }

                lastEmittedIsbn = isbn;
                lastEmittedAt = now;
                onDetectRef.current(isbn);
                break;
              }
            } catch (err) {
              // Surface fatal WASM/detector failures rather than failing silently
              if (err instanceof Error && /wasm|fetch|network/i.test(err.message)) {
                setStatus('error');
                setErrorMessage(`條碼引擎載入失敗：${err.message}`);
                return;
              }
            }
          }

          if (!cancelled) {
            timerId = window.setTimeout(tick, SCAN_INTERVAL_MS);
          }
        };

        timerId = window.setTimeout(tick, SCAN_INTERVAL_MS);
      } catch (err) {
        if (cancelled) return;
        setStatus('error');
        const message =
          err instanceof DOMException && err.name === 'NotAllowedError'
            ? '相機權限被拒絕，請在 Safari / iOS 設定開啟相機權限後再試。'
            : err instanceof Error
              ? `無法啟動掃描器：${err.message}`
              : '無法開啟相機，請確認裝置有後置鏡頭且未被其他程式佔用。';
        setErrorMessage(message);
      }
    }

    start();

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
      trackRef.current = null;
    };
  }, [active]);

  return {
    videoRef,
    status,
    errorMessage,
    engineLabel,
    torchSupported,
    torchOn,
    toggleTorch,
  };
}

interface UseQrScannerOptions {
  active: boolean;
  onDetect: (rawValue: string) => void;
}

export function useQrScanner({ active, onDetect }: UseQrScannerOptions): {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  status: 'idle' | 'starting' | 'scanning' | 'error';
  errorMessage: string | null;
  engineLabel: string | null;
} {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onDetectRef = useRef(onDetect);
  onDetectRef.current = onDetect;

  const [status, setStatus] = useState<'idle' | 'starting' | 'scanning' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [engineLabel, setEngineLabel] = useState<string | null>(null);

  useEffect(() => {
    if (!active) {
      setStatus('idle');
      setErrorMessage(null);
      setEngineLabel(null);
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let timerId: number | null = null;
    let lastRaw = '';
    let lastAt = 0;

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setStatus('error');
        setErrorMessage('此瀏覽器不支援相機存取，請改用下方「拍照／選圖辨識」或貼上配對連結。');
        return;
      }

      setStatus('starting');
      setErrorMessage(null);

      try {
        const [{ detector, engineLabel: label }, mediaStream] = await Promise.all([
          createQrDetector(),
          navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 1280 },
            },
            audio: false,
          }),
        ]);

        stream = mediaStream;
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        setEngineLabel(label);

        const video = videoRef.current;
        if (!video) return;

        video.setAttribute('playsinline', 'true');
        video.setAttribute('webkit-playsinline', 'true');
        video.srcObject = stream;
        await video.play();

        if (cancelled) return;
        setStatus('scanning');

        const tick = async () => {
          if (cancelled) return;

          if (ctx && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0) {
            try {
              const vw = video.videoWidth;
              const vh = video.videoHeight;
              const scale = Math.max(vw, vh) > MAX_DECODE_WIDTH ? MAX_DECODE_WIDTH / Math.max(vw, vh) : 1;
              const dw = Math.max(1, Math.round(vw * scale));
              const dh = Math.max(1, Math.round(vh * scale));

              if (canvas.width !== dw || canvas.height !== dh) {
                canvas.width = dw;
                canvas.height = dh;
              }

              ctx.drawImage(video, 0, 0, dw, dh);
              const imageData = ctx.getImageData(0, 0, dw, dh);
              const results = await detector.detect(imageData);
              const now = performance.now();

              for (const item of results) {
                const raw = item.rawValue?.trim();
                if (!raw) continue;
                if (raw === lastRaw && now - lastAt < DUPLICATE_COOLDOWN_MS) continue;
                lastRaw = raw;
                lastAt = now;
                onDetectRef.current(raw);
                break;
              }
            } catch (err) {
              if (err instanceof Error && /wasm|fetch|network/i.test(err.message)) {
                setStatus('error');
                setErrorMessage(`QR 引擎載入失敗：${err.message}`);
                return;
              }
            }
          }

          if (!cancelled) {
            timerId = window.setTimeout(tick, 180);
          }
        };

        timerId = window.setTimeout(tick, 180);
      } catch (err) {
        if (cancelled) return;
        setStatus('error');
        const message =
          err instanceof DOMException && err.name === 'NotAllowedError'
            ? '相機權限被拒絕，請在 Safari / iOS 設定開啟相機權限，或改用「選圖辨識」。'
            : err instanceof Error
              ? `無法啟動相機：${err.message}`
              : '無法開啟相機，請改用「選圖辨識」或貼上配對連結。';
        setErrorMessage(message);
      }
    }

    void start();

    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
    };
  }, [active]);

  return { videoRef, status, errorMessage, engineLabel };
}
