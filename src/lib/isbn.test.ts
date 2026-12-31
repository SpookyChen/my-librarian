import { describe, expect, it } from 'vitest';
import {
  computeIsbn13CheckDigit,
  isValidIsbn10,
  isValidIsbn13,
  isValidTaiwanBookEan13,
  isbn10ToIsbn13,
  normalizeIsbn,
} from './isbn';

describe('isbn utilities', () => {
  it('validates real ISBN-13 numbers (TW, JP, EN)', () => {
    expect(isValidIsbn13('9789864779284')).toBe(true);
    expect(isValidIsbn13('9780132350884')).toBe(true); // Clean Code
    expect(isValidIsbn13('9784873119045')).toBe(true); // JP O'Reilly
  });

  it('rejects bad checksum and non-book EAN-13 (e.g., Japan 192 price code)', () => {
    expect(isValidIsbn13('9780132350885')).toBe(false);
    expect(isValidIsbn13('1920055032004')).toBe(false);
    expect(isValidIsbn13('4710088410139')).toBe(false);
  });

  it('validates ISBN-10 including X check digit and converts to ISBN-13', () => {
    expect(isValidIsbn10('0132350882')).toBe(true);
    expect(isValidIsbn10('0306406152')).toBe(true);
    expect(isValidIsbn10('080442957X')).toBe(true);
    expect(isbn10ToIsbn13('0132350882')).toBe('9780132350884');
    expect(isbn10ToIsbn13('080442957x')).toBe('9780804429573');
  });

  it('normalizes messy user input, Taiwan 471 special-edition EANs, and EAN-13+5 add-on codes', () => {
    expect(normalizeIsbn('ISBN 978-0-13-235088-4')).toBe('9780132350884');
    expect(normalizeIsbn('0-8044-2957-x')).toBe('9780804429573');
    expect(normalizeIsbn('978013235088454999')).toBe('9780132350884');
    expect(isValidTaiwanBookEan13('4717702121457')).toBe(true); // 巴別塔學院博客來獨家版
    expect(isValidTaiwanBookEan13('4717702121458')).toBe(false); // bad checksum
    expect(normalizeIsbn('4717702121457')).toBe('4717702121457');
    expect(normalizeIsbn('471-7702-12145-7')).toBe('4717702121457');
    expect(normalizeIsbn('4717702121458')).toBeNull();
    expect(normalizeIsbn('1920055032004')).toBeNull();
    expect(normalizeIsbn('12345')).toBeNull();
  });

  it('computes check digits accurately', () => {
    expect(computeIsbn13CheckDigit('978013235088')).toBe('4');
  });
});
