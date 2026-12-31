/**
 * Compute EAN-13 / ISBN-13 check digit for the first 12 digits.
 */
export function computeIsbn13CheckDigit(first12: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const digit = first12.charCodeAt(i) - 48;
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  const rem = sum % 10;
  return String(rem === 0 ? 0 : 10 - rem);
}

/**
 * Validate a 13-digit Taiwanese commercial book EAN-13 (471 prefix, used by TW publishers
 * for special/exclusive editions & slipcases, with valid EAN-13 checksum).
 */
export function isValidTaiwanBookEan13(digits: string): boolean {
  if (!/^471\d{10}$/.test(digits)) return false;
  return computeIsbn13CheckDigit(digits.slice(0, 12)) === digits[12];
}

/**
 * Validate a 13-digit ISBN-13 (must start with 978 or 979 and pass EAN-13 checksum).
 * Rejects Japanese 192... price barcodes and non-book EAN-13 codes.
 */
export function isValidIsbn13(digits: string): boolean {
  if (!/^97[89]\d{10}$/.test(digits)) return false;
  return computeIsbn13CheckDigit(digits.slice(0, 12)) === digits[12];
}

/**
 * Validate a 10-digit ISBN-10 (digits + trailing 0-9 or X).
 */
export function isValidIsbn10(code: string): boolean {
  if (!/^\d{9}[\dX]$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += (code.charCodeAt(i) - 48) * (10 - i);
  }
  const last = code[9] === 'X' ? 10 : code.charCodeAt(9) - 48;
  sum += last;
  return sum % 11 === 0;
}

/**
 * Convert a valid ISBN-10 to ISBN-13.
 */
export function isbn10ToIsbn13(isbn10: string): string | null {
  const clean = isbn10.toUpperCase();
  if (!isValidIsbn10(clean)) return null;
  const first12 = `978${clean.slice(0, 9)}`;
  return `${first12}${computeIsbn13CheckDigit(first12)}`;
}

/**
 * Normalize raw input (camera barcode, HID scanner output, or manual text with hyphens/spaces)
 * into a validated 13-digit ISBN-13 or Taiwanese 471 special-edition EAN-13 string.
 * Returns null if invalid or non-book barcode (e.g., Japanese 192 price code).
 */
export function normalizeIsbn(raw: string): string | null {
  const cleaned = raw.replace(/[^0-9xX]/g, '').toUpperCase();

  // Handle EAN-13 + EAN-5 add-on barcodes (18 digits) by taking first 13 digits
  if (cleaned.length === 18 && /^(?:97[89]|471)\d{15}$/.test(cleaned)) {
    const candidate = cleaned.slice(0, 13);
    return isValidIsbn13(candidate) || isValidTaiwanBookEan13(candidate) ? candidate : null;
  }

  if (cleaned.length === 13) {
    return isValidIsbn13(cleaned) || isValidTaiwanBookEan13(cleaned) ? cleaned : null;
  }

  if (cleaned.length === 10) {
    return isbn10ToIsbn13(cleaned);
  }

  return null;
}

/**
 * Format 13-digit ISBN / 471 EAN for readable UI display.
 */
export function formatIsbn(isbn13: string): string {
  if (isbn13.length !== 13) return isbn13;
  if (isbn13.startsWith('471')) {
    return `${isbn13.slice(0, 3)}-${isbn13.slice(3, 12)}-${isbn13.slice(12)}`;
  }
  return `${isbn13.slice(0, 3)}-${isbn13.slice(3, 6)}-${isbn13.slice(6, 12)}-${isbn13.slice(12)}`;
}
