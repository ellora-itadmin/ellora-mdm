import { describe, it, expect } from 'vitest';
import { parseServerDate, formatIST, daysSince } from './formatDate';

describe('parseServerDate', () => {
  it('treats SQLite timestamps as UTC', () => {
    expect(parseServerDate('2026-11-20 06:30:00')?.toISOString()).toBe('2026-11-20T06:30:00.000Z');
  });
  it('keeps timestamps that already carry a timezone', () => {
    expect(parseServerDate('2026-11-20T06:30:00Z')?.toISOString()).toBe('2026-11-20T06:30:00.000Z');
    expect(parseServerDate('2026-11-20T12:00:00+05:30')?.toISOString()).toBe('2026-11-20T06:30:00.000Z');
  });
  it('returns null for empty or invalid input', () => {
    expect(parseServerDate(null)).toBeNull();
    expect(parseServerDate('')).toBeNull();
    expect(parseServerDate('not a date')).toBeNull();
  });
});

describe('formatIST', () => {
  it('shows Indian Standard Time regardless of the browser zone', () => {
    expect(formatIST('2026-11-20 06:30:00')).toContain('12:00:00');
    expect(formatIST('2026-11-20 06:30:00')).toContain('IST');
  });
  it('uses the fallback for missing values', () => {
    expect(formatIST(null, 'Never')).toBe('Never');
  });
});

describe('daysSince', () => {
  it('counts whole days', () => {
    const threeDaysAgo = new Date(Date.now() - 3 * 86400000 - 60000).toISOString().replace('T', ' ').slice(0, 19);
    expect(daysSince(threeDaysAgo)).toBe(3);
  });
  it('is null when there is no timestamp', () => {
    expect(daysSince(undefined)).toBeNull();
  });
});
