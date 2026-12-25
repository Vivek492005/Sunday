import { describe, expect, it } from 'vitest';
import { formatDownloads, formatRating, iconInitial } from './extensionsFormat';

describe('formatDownloads', () => {
  it('shortens like VS Code', () => {
    expect(formatDownloads(950)).toBe('950');
    expect(formatDownloads(1_500)).toBe('1.5K');
    expect(formatDownloads(193_864)).toBe('194K');
    expect(formatDownloads(10_236_998)).toBe('10M');
    expect(formatDownloads(2_460_000)).toBe('2.5M');
    expect(formatDownloads(1_200_000_000)).toBe('1.2B');
  });
  it('shows nothing for a missing count', () => {
    expect(formatDownloads(null)).toBeNull();
    expect(formatDownloads(undefined)).toBeNull();
    expect(formatDownloads(-1)).toBeNull();
  });
});

describe('formatRating', () => {
  it('one decimal, out of 5; nothing when unrated', () => {
    expect(formatRating(4.352941176470588)).toBe('4.4');
    expect(formatRating(5)).toBe('5.0');
    expect(formatRating(7)).toBe('5.0');
    expect(formatRating(0)).toBeNull();
    expect(formatRating(null)).toBeNull();
  });
});

describe('iconInitial', () => {
  it('the first letter or digit of the name', () => {
    expect(iconInitial('Prettier - Code formatter')).toBe('P');
    expect(iconInitial('  (beta) tool')).toBe('B');
    expect(iconInitial('---')).toBe('?');
  });
});
