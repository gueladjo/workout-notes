import { describe, expect, it } from 'vitest';
import {
  buildMonthOffsets,
  findOffsetIndex,
  fromMonthIndex,
  toMonthIndex,
  weekRowsInMonth,
} from '../../src/ui/components/MonthGrid';

describe('MonthList layout math', () => {
  it('round-trips ISO dates through linear month indices across year boundaries', () => {
    expect(fromMonthIndex(toMonthIndex('2026-01-15'))).toBe('2026-01-01');
    expect(fromMonthIndex(toMonthIndex('2026-12-31'))).toBe('2026-12-01');
    expect(fromMonthIndex(toMonthIndex('2026-01-01') - 1)).toBe('2025-12-01');
    expect(fromMonthIndex(toMonthIndex('2025-12-01') + 1)).toBe('2026-01-01');
    expect(toMonthIndex('2026-09-08') - toMonthIndex('2001-09-01')).toBe(25 * 12);
  });

  it('computes 4-, 5-, and 6-row months for Sunday, Monday, and Saturday week starts', () => {
    // February 2026: 28 days starting on Sunday.
    const feb2026 = toMonthIndex('2026-02-01');
    expect(weekRowsInMonth(feb2026, 1)).toBe(4); // Sunday start: exact 4 rows
    expect(weekRowsInMonth(feb2026, 2)).toBe(5); // Monday start: 6 leading blanks + 28 = 34 -> 5 rows
    expect(weekRowsInMonth(feb2026, 7)).toBe(5); // Saturday start: 1 leading blank + 28 = 29 -> 5 rows

    // August 2026: 31 days starting on Saturday.
    const aug2026 = toMonthIndex('2026-08-01');
    expect(weekRowsInMonth(aug2026, 1)).toBe(6); // Sunday start: 6 blanks + 31 = 37 -> 6 rows
    expect(weekRowsInMonth(aug2026, 2)).toBe(6); // Monday start: 5 blanks + 31 = 36 -> 6 rows
    expect(weekRowsInMonth(aug2026, 7)).toBe(5); // Saturday start: 0 blanks + 31 = 31 -> 5 rows
  });

  it('builds strictly increasing offsets and locates every scroll position accurately', () => {
    const startIdx = toMonthIndex('2001-09-01');
    const count = 50 * 12 + 1;
    const base = 80;
    const stride = 54;
    const offsets = buildMonthOffsets(startIdx, count, 1, base, stride);

    expect(offsets.length).toBe(count + 1);
    expect(offsets[0]).toBe(0);
    for (let i = 0; i < count; i++) {
      const expected = base + weekRowsInMonth(startIdx + i, 1) * stride;
      expect((offsets[i + 1] ?? 0) - (offsets[i] ?? 0)).toBeCloseTo(expected, 6);
    }

    // Boundary and interior queries.
    expect(findOffsetIndex(offsets, count, -100)).toBe(0);
    expect(findOffsetIndex(offsets, count, 0)).toBe(0);
    expect(findOffsetIndex(offsets, count, (offsets[1] ?? 0) - 0.1)).toBe(0);
    expect(findOffsetIndex(offsets, count, offsets[1] ?? 0)).toBe(1);
    const mid = 300;
    expect(findOffsetIndex(offsets, count, (offsets[mid] ?? 0) + 123)).toBe(mid);
    expect(findOffsetIndex(offsets, count, (offsets[count] ?? 0) + 500)).toBe(count - 1);
  });
});
