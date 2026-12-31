import { useCallback, useEffect, useRef, useState } from 'react';
import { BarcodeDetector as PonyfillBarcodeDetector } from 'barcode-detector/ponyfill';
import { normalizeIsbn } from '../lib/isbn';

interface UseCameraScannerOptions {
  active: boolean;
  onDetect: (isbn: string) => void;
}

interface CameraScannerState {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  status: 'idle' | 'starting' | 'scanning' | 'error';
  errorMessage: string | null;
  torchSupported: boolean;
  torchOn: boolean;
  toggleTorch: () => Promise<void>;
}

type DetectorInstance = {
  detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue: string }>>;
};

async function createEan13Detector(): Promise<DetectorInstance> {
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
      if (supported.includes('ean_13')) {
        return new NativeDetector({ formats: ['ean_13'] });
      }
    } catch {
      // Fallback to WASM ponyfill
    }
  }

  return new PonyfillBarcodeDetector({ formats: ['ean_13'] });
}

const SCAN_INTERVAL_MS = 120;
const CONFIRM_WINDOW_MS = 700;
const DUPLICATE_COOLDOWN_MS = 2500;

export function useCameraScanner({ active, onDetect }: UseCameraScannerOptions): CameraScannerState {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const onDetectRef = useRef(onDetect);
  onDetectRef.current = onDetect;

  const [status, setStatus] = useState<'idle' | 'starting' | 'scanning' | 'error'>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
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
      setTorchSupported(false);
      setTorchOn(false);
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let timerId: number | null = null;

    // 2-frame confirmation & per-ISBN cooldown
    let candidateIsbn = '';
    let candidateAt = 0;
    let lastEmittedIsbn = '';
    let lastEmittedAt = 0;

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setStatus('error');
        setErrorMessage('此瀏覽器不支援相機存取，請改用 HTTPS 連線（如 GitHub Pages）或手動輸入 ISBN。');
        return;
      }

      setStatus('starting');
      setErrorMessage(null);

      try {
        const detector = await createEan13Detector();
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });

        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        const videoTrack = stream.getVideoTracks()[0];
        trackRef.current = videoTrack ?? null;

        if (videoTrack) {
          const caps = (
            videoTrack.getCapabilities ? videoTrack.getCapabilities() : {}
          ) as MediaTrackCapabilities & { torch?: boolean; focusMode?: string[] };

          if (caps.torch) {
            setTorchSupported(true);
          }

          if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
            videoTrack
              .applyConstraints({
                advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
              })
              .catch(() => {});
          }
        }

        const video = videoRef.current;
        if (!video) return;

        video.srcObject = stream;
        await video.play();

        if (cancelled) return;
        setStatus('scanning');

        const tick = async () => {
          if (cancelled) return;

          if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0) {
            try {
              const results = await detector.detect(video);
              const now = performance.now();

              for (const item of results) {
                const isbn = normalizeIsbn(item.rawValue);
                if (!isbn) continue;

                // Cooldown so holding the book doesn't fire repeatedly
                if (isbn === lastEmittedIsbn && now - lastEmittedAt < DUPLICATE_COOLDOWN_MS) {
                  continue;
                }

                // Require 2 consecutive confirmations within window
                if (isbn === candidateIsbn && now - candidateAt <= CONFIRM_WINDOW_MS) {
                  candidateIsbn = '';
                  lastEmittedIsbn = isbn;
                  lastEmittedAt = now;
                  onDetectRef.current(isbn);
                  break;
                } else {
                  candidateIsbn = isbn;
                  candidateAt = now;
                }
              }
            } catch {
              // Ignore single-frame decode errors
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
            ? '相機權限被拒絕，請在瀏覽器設定開啟相機權限後再試。'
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
    torchSupported,
    torchOn,
    toggleTorch,
  };
}
