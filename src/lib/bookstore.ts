/**
 * External Taiwanese bookstore lookup URLs by normalized ISBN-13.
 */
export function getBooksComSearchUrl(isbn: string): string {
  return `https://search.books.com.tw/search/query/key/${encodeURIComponent(isbn)}`;
}

export function getEsliteSearchUrl(isbn: string): string {
  return `https://www.eslite.com/Search?keyword=${encodeURIComponent(isbn)}`;
}

export function isTaiwanOrHkIsbn(isbn: string): boolean {
  return /^(?:978(?:957|986|626|962)|471)/.test(isbn);
}
