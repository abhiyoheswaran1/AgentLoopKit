import { describe, expect, test } from 'vitest';
import { formatDate, formatTimestamp } from '../src/core/dates.js';

describe('dates', () => {
  test('formats valid dates with zero padding', () => {
    const date = new Date(2026, 0, 5, 9, 4);

    expect(formatDate(date)).toBe('2026-01-05');
    expect(formatTimestamp(date)).toBe('2026-01-05-09-04');
  });

  test('throws RangeError for invalid Date values', () => {
    const invalid = new Date('invalid');
    const nanDate = new Date(NaN);

    expect(() => formatDate(invalid)).toThrow(RangeError);
    expect(() => formatTimestamp(invalid)).toThrow(RangeError);
    expect(() => formatDate(nanDate)).toThrow(RangeError);
    expect(() => formatTimestamp(nanDate)).toThrow(RangeError);
    expect(() => formatDate('2026-01-05' as unknown as Date)).toThrow(RangeError);
  });
});
