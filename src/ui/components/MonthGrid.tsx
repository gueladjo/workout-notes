import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { daysInMonth, monthName, parseIsoDate, todayIso } from '@/domain/dates';
import { androidColourToHex } from '@/domain/colour';

export interface DayMarker {
  /** Category colours (Android ints) to show as dots; empty array = plain highlight. */
  colours: number[];
}

interface MonthProps {
  selected?: string;
  onSelect: (iso: string) => void;
  markers: Map<string, DayMarker>;
  /** 1 = Sunday, 2 = Monday, 7 = Saturday (Java Calendar convention used by FitNotes). */
  weekStart: number;
  showDots?: boolean;
  compact?: boolean;
}

/** Convert an ISO date (`YYYY-MM-DD`) to a linear month number (`year * 12 + monthIndex`). */
export function toMonthIndex(iso: string): number {
  const d = parseIsoDate(iso);
  return d.getFullYear() * 12 + d.getMonth();
}

/** Convert a linear month number back to its first-of-month ISO date (`YYYY-MM-01`). */
export function fromMonthIndex(idx: number): string {
  const year = Math.floor(idx / 12);
  const mi = ((idx % 12) + 12) % 12;
  return `${String(year).padStart(4, '0')}-${String(mi + 1).padStart(2, '0')}-01`;
}

/** Number of week rows (4, 5, or 6) a month occupies under `weekStart` (1 = Sun .. 7 = Sat). */
export function weekRowsInMonth(idx: number, weekStart: number): number {
  const year = Math.floor(idx / 12);
  const mi = ((idx % 12) + 12) % 12;
  const first = new Date(year, mi, 1).getDay(); // 0 = Sunday
  const startDow = (((weekStart - 1) % 7) + 7) % 7; // 0 = Sunday
  const lead = (first - startDow + 7) % 7;
  return Math.ceil((lead + daysInMonth(year, mi)) / 7);
}

/**
 * Cumulative vertical top offsets for `count` consecutive months starting at `startIdx`.
 * Entry `i` is the top of month `startIdx + i`; entry `count` is the total height.
 */
export function buildMonthOffsets(
  startIdx: number,
  count: number,
  weekStart: number,
  baseHeight: number,
  rowStride: number,
): Float64Array {
  const out = new Float64Array(count + 1);
  let y = 0;
  for (let i = 0; i < count; i++) {
    out[i] = y;
    y += baseHeight + weekRowsInMonth(startIdx + i, weekStart) * rowStride;
  }
  out[count] = y;
  return out;
}

/** Return the index `i` in `0..count-1` whose vertical span `[offsets[i], offsets[i+1])` contains `y`. */
export function findOffsetIndex(offsets: Float64Array, count: number, y: number): number {
  if (count <= 1 || y <= 0) return 0;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((offsets[mid] ?? 0) <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** One month: centred "SEPTEMBER 2026" title, weekday headers and the day cells. */
export const MonthGrid = memo(function MonthGrid({
  month,
  selected,
  onSelect,
  markers,
  weekStart,
  showDots = true,
  compact,
}: MonthProps & { month: string }) {
  const d = parseIsoDate(month);
  const year = d.getFullYear();
  const mi = d.getMonth();
  const first = new Date(year, mi, 1).getDay(); // 0 = Sunday
  const startDow = (((weekStart - 1) % 7) + 7) % 7; // 0 = Sunday
  const lead = (first - startDow + 7) % 7;
  const total = daysInMonth(year, mi);
  const today = todayIso();
  const cells: (string | null)[] = [];
  for (let i = 0; i < lead; i++) cells.push(null);
  for (let day = 1; day <= total; day++)
    cells.push(`${year}-${String(mi + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
  while (cells.length % 7 !== 0) cells.push(null);
  const dows = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const headers = Array.from({ length: 7 }, (_, i) => dows[(startDow + i) % 7]);

  return (
    <section
      className={`month${compact ? ' month--compact' : ''}`}
      data-month={month.slice(0, 7)}
      data-rows={cells.length / 7}
    >
      <h2 className="month__title">
        {monthName(mi)} {year}
      </h2>
      <div className="month__grid">
        {headers.map((h, i) => (
          <div key={i} className="month__dow">
            {h}
          </div>
        ))}
        {cells.map((iso, i) => {
          if (!iso) return <div key={i} className="month__cell month__cell--empty" />;
          const marker = markers.get(iso);
          const cls = [
            'month__cell',
            iso === selected ? 'month__cell--selected' : '',
            iso === today ? 'month__cell--today' : '',
            marker ? 'month__cell--workout' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <button key={iso} className={cls} onClick={() => onSelect(iso)} aria-label={iso}>
              <span className="month__day">{Number(iso.slice(8))}</span>
              {marker && (
                <span className="month__dots">
                  {showDots && marker.colours.length > 0 ? (
                    marker.colours
                      .slice(0, 4)
                      .map((c, j) => (
                        <span key={j} className="dot" style={{ background: androidColourToHex(c) }} />
                      ))
                  ) : (
                    <span className="dot dot--plain" />
                  )}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
});

/** A request to bring a month to the top of the list; bump `nonce` to repeat the same month. */
export interface ScrollRequest {
  month: string;
  nonce: number;
}

const SPAN_MONTHS = 25 * 12; // 25 years on either side of the anchor month (50+ years without shifting scrollTop)
const EXTEND_MONTHS = 10 * 12; // 10 years added once scrolling settles if the user ever reaches a boundary
const OVERSCAN_MONTHS = 4; // extra months rendered above and below the viewport
const EDGE = 600; // px from a range boundary at which a settled scroll extends the range
const SETTLE_MS = 200; // idle wait after scroll/touch before extending a boundary

/**
 * Vertically scrolling list of months, as FitNotes' calendar: virtualises a wide coordinate space
 * (±25 years around the starting month, extending only once scrolling settles at a boundary) so
 * normal scrolling never prepends DOM above the viewport or mutates `scrollTop` mid-momentum (which
 * fights iOS WebKit's native `UIScrollView` and can cascade backwards by multiple years).
 */
export function MonthList({
  initialMonth,
  scrollTo,
  className,
  ...monthProps
}: MonthProps & {
  initialMonth: string;
  scrollTo?: ScrollRequest;
  className?: string;
}) {
  const el = useRef<HTMLDivElement>(null);
  const targetIdx = toMonthIndex(scrollTo?.month ?? initialMonth);
  const targetNonce = scrollTo?.nonce ?? 0;
  const targetKey = `${targetIdx}:${targetNonce}`;

  const [range, setRange] = useState(() => ({
    startIdx: targetIdx - SPAN_MONTHS,
    endIdx: targetIdx + SPAN_MONTHS,
  }));

  // Visible slice in absolute month indices. Starts centred on the target month so it is in the DOM
  // immediately (for layout measurement and interaction).
  const [win, setWin] = useState(() => ({
    firstIdx: targetIdx - OVERSCAN_MONTHS,
    lastIdx: targetIdx + OVERSCAN_MONTHS + 2,
  }));

  // Grow the range and centre the rendered slice during render when an explicit scroll target arrives.
  const [seenTarget, setSeenTarget] = useState(targetKey);
  if (seenTarget !== targetKey) {
    setSeenTarget(targetKey);
    let nextStart = range.startIdx;
    let nextEnd = range.endIdx;
    if (targetIdx < nextStart + 12) nextStart = targetIdx - SPAN_MONTHS;
    if (targetIdx > nextEnd - 12) nextEnd = targetIdx + SPAN_MONTHS;
    if (nextStart !== range.startIdx || nextEnd !== range.endIdx) {
      setRange({ startIdx: nextStart, endIdx: nextEnd });
    }
    setWin({
      firstIdx: Math.max(nextStart, targetIdx - OVERSCAN_MONTHS),
      lastIdx: Math.min(nextEnd, targetIdx + OVERSCAN_MONTHS + 2),
    });
  }

  const [metrics, setMetrics] = useState(() => ({
    baseHeight: 80,
    rowStride: monthProps.compact ? 44 : 54,
    viewportHeight: monthProps.compact ? 480 : 800,
    measured: false,
  }));

  const count = range.endIdx - range.startIdx + 1;
  const offsets = useMemo(
    () =>
      buildMonthOffsets(range.startIdx, count, monthProps.weekStart, metrics.baseHeight, metrics.rowStride),
    [range.startIdx, count, monthProps.weekStart, metrics.baseHeight, metrics.rowStride],
  );
  const totalHeight = offsets[count] ?? 0;

  // Top-most visible month and how far (0..1) into it the viewport sits. Preserved across container
  // width changes (e.g. phone rotation) and settled boundary extensions.
  const anchorRef = useRef<{ idx: number; frac: number }>({ idx: targetIdx, frac: 0 });
  const appliedTargetRef = useRef<string | null>(null);
  const prevGeomRef = useRef<{
    startIdx: number;
    baseHeight: number;
    rowStride: number;
    weekStart: number;
  } | null>(null);
  const touchingRef = useRef(false);
  const settleTimerRef = useRef<number | null>(null);

  // Measure the real rendered height of a month (base chrome + row stride) via ResizeObserver.
  // Because Dialog opens its <dialog> in its own useLayoutEffect (after children's layout effects),
  // measuring in ResizeObserver works for both full-screen Calendar and DatePickerDialog.
  useEffect(() => {
    const c = el.current;
    if (!c) return;
    const measure = () => {
      const vh = c.clientHeight;
      if (vh <= 0) return;
      const section = c.querySelector<HTMLElement>('section.month[data-rows]');
      if (!section) return;
      const rows = Number(section.dataset.rows);
      const cell = section.querySelector<HTMLElement>('button.month__cell');
      const grid = section.querySelector<HTMLElement>('.month__grid');
      if (!rows || !cell || !grid) return;
      const sectionH = section.getBoundingClientRect().height;
      const cellH = cell.getBoundingClientRect().height;
      const rowGap = parseFloat(getComputedStyle(grid).rowGap) || 0;
      const rowStride = cellH + rowGap;
      const baseHeight = sectionH - rows * rowStride;
      if (sectionH <= 0 || rowStride <= 0 || baseHeight <= 0) return;
      setMetrics((prev) =>
        prev.measured &&
        Math.abs(prev.baseHeight - baseHeight) < 0.05 &&
        Math.abs(prev.rowStride - rowStride) < 0.05 &&
        Math.abs(prev.viewportHeight - vh) < 0.5
          ? prev
          : { baseHeight, rowStride, viewportHeight: vh, measured: true },
      );
    };
    const ro = new ResizeObserver(measure);
    ro.observe(c);
    return () => ro.disconnect();
  }, [monthProps.compact]);

  // Apply initial/explicit scrollTo positions and keep the anchor month steady when layout geometry
  // changes (width resize or settled boundary extension). Never runs during normal scrolling.
  useLayoutEffect(() => {
    const c = el.current;
    if (!c || !metrics.measured) return;

    const prev = prevGeomRef.current;
    const targetChanged = appliedTargetRef.current !== targetKey;
    const geomChanged =
      prev !== null &&
      (prev.startIdx !== range.startIdx ||
        prev.baseHeight !== metrics.baseHeight ||
        prev.rowStride !== metrics.rowStride ||
        prev.weekStart !== monthProps.weekStart);

    if (targetChanged) {
      const rel = Math.max(0, Math.min(count - 1, targetIdx - range.startIdx));
      c.scrollTop = offsets[rel] ?? 0;
      anchorRef.current = { idx: range.startIdx + rel, frac: 0 };
      appliedTargetRef.current = targetKey;
    } else if (geomChanged) {
      const { idx, frac } = anchorRef.current;
      const rel = Math.max(0, Math.min(count - 1, idx - range.startIdx));
      const top = offsets[rel] ?? 0;
      const h = (offsets[rel + 1] ?? top) - top;
      c.scrollTop = top + frac * h;
    }

    prevGeomRef.current = {
      startIdx: range.startIdx,
      baseHeight: metrics.baseHeight,
      rowStride: metrics.rowStride,
      weekStart: monthProps.weekStart,
    };
  }, [
    metrics.measured,
    metrics.baseHeight,
    metrics.rowStride,
    targetKey,
    targetIdx,
    range.startIdx,
    count,
    monthProps.weekStart,
    offsets,
  ]);

  // Only extend the coordinate space if the user ever reaches the 25-year boundary AND scrolling
  // has completely settled (finger lifted, no active momentum or rubber-band overscroll).
  const extendIfAtEdge = useCallback(() => {
    const c = el.current;
    if (!c || touchingRef.current || appliedTargetRef.current === null) return;
    if (c.scrollTop >= 0 && c.scrollTop < EDGE) {
      setRange((r) => ({ ...r, startIdx: r.startIdx - EXTEND_MONTHS }));
    } else if (c.scrollHeight - c.scrollTop - c.clientHeight < EDGE) {
      setRange((r) => ({ ...r, endIdx: r.endIdx + EXTEND_MONTHS }));
    }
  }, []);

  const scheduleExtend = useCallback(() => {
    if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = window.setTimeout(() => {
      settleTimerRef.current = null;
      extendIfAtEdge();
    }, SETTLE_MS);
  }, [extendIfAtEdge]);

  useEffect(
    () => () => {
      if (settleTimerRef.current !== null) {
        window.clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
    },
    [],
  );

  const onScroll = () => {
    const c = el.current;
    if (!c || !metrics.measured) return;
    const top = Math.max(0, c.scrollTop);
    const topRel = findOffsetIndex(offsets, count, top);
    const topStart = offsets[topRel] ?? 0;
    const topHeight = (offsets[topRel + 1] ?? topStart) - topStart;
    anchorRef.current = {
      idx: range.startIdx + topRel,
      frac: topHeight > 0 ? Math.max(0, Math.min(1, (top - topStart) / topHeight)) : 0,
    };

    const botRel = findOffsetIndex(offsets, count, top + (c.clientHeight || metrics.viewportHeight));
    const firstIdx = Math.max(range.startIdx, range.startIdx + topRel - OVERSCAN_MONTHS);
    const lastIdx = Math.min(range.endIdx, range.startIdx + botRel + OVERSCAN_MONTHS);
    setWin((prev) => (prev.firstIdx === firstIdx && prev.lastIdx === lastIdx ? prev : { firstIdx, lastIdx }));

    if (
      !touchingRef.current &&
      (c.scrollTop < EDGE || c.scrollHeight - c.scrollTop - c.clientHeight < EDGE)
    ) {
      scheduleExtend();
    } else if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  };

  const onTouchStart = () => {
    touchingRef.current = true;
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  };

  const onTouchEnd = () => {
    touchingRef.current = false;
    const c = el.current;
    if (c && (c.scrollTop < EDGE || c.scrollHeight - c.scrollTop - c.clientHeight < EDGE)) {
      scheduleExtend();
    }
  };

  const visibleIndices = useMemo(() => {
    const first = Math.max(range.startIdx, win.firstIdx);
    const last = Math.min(range.endIdx, win.lastIdx);
    const out: number[] = [];
    for (let idx = first; idx <= last; idx++) out.push(idx);
    return out;
  }, [range.startIdx, range.endIdx, win.firstIdx, win.lastIdx]);

  const { selected, ...restMonthProps } = monthProps;

  return (
    <div
      ref={el}
      className={`month-list${className ? ` ${className}` : ''}`}
      onScroll={onScroll}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      onTouchCancel={onTouchEnd}
    >
      <div className="month-list__canvas" style={{ height: totalHeight }}>
        {visibleIndices.map((idx) => {
          const m = fromMonthIndex(idx);
          const ym = m.slice(0, 7);
          return (
            <div key={idx} className="month-list__item" style={{ top: offsets[idx - range.startIdx] ?? 0 }}>
              <MonthGrid
                month={m}
                selected={selected?.startsWith(ym) ? selected : undefined}
                {...restMonthProps}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
