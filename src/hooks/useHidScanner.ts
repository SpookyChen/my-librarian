import { useEffect, useRef } from 'react';
import { normalizeIsbn } from '../lib/isbn';

interface UseHidScannerOptions {
  enabled?: boolean;
  onDetect: (isbn: string) => void;
  onInvalid?: (raw: string) => void;
}

const MAX_KEY_INTERVAL_MS = 65;

/**
 * Global keyboard-emulation (USB / Bluetooth HID) barcode scanner listener.
 * Reads `e.code` instead of `e.key` so active Chinese IME (注音/倉頡) does not swallow digits.
 */
export function useHidScanner({ enabled = true, onDetect, onInvalid }: UseHidScannerOptions): void {
  const onDetectRef = useRef(onDetect);
  const onInvalidRef = useRef(onInvalid);
  onDetectRef.current = onDetect;
  onInvalidRef.current = onInvalid;

  useEffect(() => {
    if (!enabled) return;

    let buffer = '';
    let lastTime = 0;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore if typing inside an editable field
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const now = performance.now();
      if (buffer.length > 0 && now - lastTime > MAX_KEY_INTERVAL_MS) {
        buffer = '';
      }

      if (e.key === 'Enter' || e.code === 'NumpadEnter') {
        if (buffer.length >= 10) {
          e.preventDefault();
          const isbn = normalizeIsbn(buffer);
          if (isbn) {
            onDetectRef.current(isbn);
          } else {
            onInvalidRef.current?.(buffer);
          }
        }
        buffer = '';
        lastTime = 0;
        return;
      }

      let char: string | null = null;
      const digitMatch = /^(?:Digit|Numpad)(\d)$/.exec(e.code);
      if (digitMatch) {
        char = digitMatch[1];
      } else if (e.code === 'KeyX' && buffer.length === 9) {
        char = 'X';
      } else if (e.key && /^[0-9xX]$/.test(e.key)) {
        char = e.key.toUpperCase();
      }

      if (char) {
        buffer += char;
        lastTime = now;
      }
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [enabled]);
}
