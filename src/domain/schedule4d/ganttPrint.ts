import { en, es, gl, type I18nCatalogue, intlTag } from '../../shared/i18n';
import { calendarOf, enumerateNonWorkingRanges, sameWorkingDays, type NonWorkingSpan } from './calendar';
import { addDaysIso, diffDaysIso, resolveScheduleDates } from './schedule';
import { lastDayOf } from './tracking';
import {
  isValidIsoDate,
  type BaselineDates,
  type ConstructionSchedule,
  type ScheduleStep
} from './types';
import { buildWbsTree, type WbsGroup, type WbsNode } from './wbs';

export interface GanttPrintOptions {
  paper: 'A4' | 'A3';
  title?: string;
  locale: string;
  showCritical?: boolean;
  showBaseline?: boolean;
  /** Only tasks overlapping this inclusive date range (short-term look-ahead). */
  from?: string;
  to?: string;
}

/** Printable area in mm matching `printableAreaMm(paper)` in `src/ui/viewer/svgToPdf.ts`. */
const PRINTABLE_MM: Readonly<Record<'A4' | 'A3', { widthMm: number; heightMm: number }>> = {
  A4: { widthMm: 277, heightMm: 182 },
  A3: { widthMm: 400, heightMm: 269 }
};

const PALETTE = {
  bg: '#ffffff',
  ink: '#0f172a',
  inkMuted: '#475569',
  border: '#94a3b8',
  grid: '#cbd5e1',
  gridLight: '#e2e8f0',
  headerBg: '#f1f5f9',
  groupBg: '#e2e8f0',
  zebraBg: '#f8fafc',
  weekendBg: '#f1f5f9',
  holidayBg: '#e2e8f0',
  holidayStroke: '#94a3b8',
  barFill: '#3b82f6',
  barStroke: '#1d4ed8',
  critFill: '#ef4444',
  critStroke: '#7f1d1d',
  critHatch: '#7f1d1d',
  progressFill: '#0f172a',
  baselineStroke: '#334155',
  summaryFill: '#334155',
  statusLine: '#0f766e',
  milestoneStroke: '#0f172a'
} as const;

type PrintStrings = I18nCatalogue['planning']['print'];

function printStringsFor(locale: string): PrintStrings {
  const norm = (locale || 'es').trim().toLowerCase();
  if (norm.startsWith('gl')) return gl.planning.print;
  if (norm.startsWith('en')) return en.planning.print;
  return es.planning.print;
}

function fmt(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const clean = Math.abs(n) < 1e-6 ? 0 : n;
  return Number(clean.toFixed(2)).toString();
}

function escapeXml(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Advance widths of Helvetica, the font of the PDF, for the characters from space to `~`, in 1/1000 em. */
const HELVETICA_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
  556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
  611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
  667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
  222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584
];

function textWidthMm(text: string, fontSizeMm: number): number {
  let units = 0;
  // An accented letter is as wide as its base letter; what is not in the table counts as a whole em.
  for (const char of text) units += HELVETICA_WIDTHS[char.normalize('NFD').charCodeAt(0) - 32] ?? 1000;
  return (units * fontSizeMm) / 1000;
}

function truncateText(text: string, maxWidthMm: number, fontSizeMm: number): string {
  if (textWidthMm(text, fontSizeMm) <= maxWidthMm) return text;
  const chars = [...text];
  while (chars.length > 1 && textWidthMm(`${chars.join('')}…`, fontSizeMm) > maxWidthMm) chars.pop();
  return `${chars.join('').trimEnd()}…`;
}

/** Emits a rectangle as a `<polygon>` because `svgToPdf.ts` does not support `<rect>`. */
function boxPoly(
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
  stroke = 'none',
  strokeWidth = 0.2,
  dashArray?: string
): string {
  const x2 = x + w;
  const y2 = y + h;
  const pts = `${fmt(x)},${fmt(y)} ${fmt(x2)},${fmt(y)} ${fmt(x2)},${fmt(y2)} ${fmt(x)},${fmt(y2)}`;
  const dash = dashArray ? ` stroke-dasharray="${dashArray}"` : '';
  const sw = stroke !== 'none' ? ` stroke-width="${fmt(strokeWidth)}"` : '';
  return `<polygon points="${pts}" fill="${fill}" stroke="${stroke}"${sw}${dash}/>`;
}

function lineEl(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  stroke: string,
  strokeWidth = 0.2,
  dashArray?: string
): string {
  const dash = dashArray ? ` stroke-dasharray="${dashArray}"` : '';
  return `<line x1="${fmt(x1)}" y1="${fmt(y1)}" x2="${fmt(x2)}" y2="${fmt(y2)}" stroke="${stroke}" stroke-width="${fmt(strokeWidth)}"${dash}/>`;
}

function textEl(x: number, y: number, content: string, fontSizeMm: number, fill: string = PALETTE.ink): string {
  return `<text x="${fmt(x)}" y="${fmt(y)}" font-size="${fmt(fontSizeMm)}" fill="${fill}">${escapeXml(content)}</text>`;
}

/** Diagonal hatch lines clipped cleanly to `[x, x + w] × [y, y + h]`. */
function hatchPath(
  x: number,
  y: number,
  w: number,
  h: number,
  stepMm: number,
  stroke: string,
  strokeWidth = 0.22
): string {
  if (w <= 0.3 || h <= 0.3) return '';
  const segments: string[] = [];
  for (let offset = -h; offset < w; offset += stepMm) {
    const x1 = Math.max(x, x + offset);
    const y1 = y + Math.max(0, -offset);
    const x2 = Math.min(x + w, x + offset + h);
    const y2 = y + Math.min(h, w - offset);
    if (x2 > x1 + 0.05 && y2 > y1 + 0.05) {
      segments.push(`M ${fmt(x1)} ${fmt(y1)} L ${fmt(x2)} ${fmt(y2)}`);
    }
  }
  if (segments.length === 0) return '';
  return `<path d="${segments.join(' ')}" fill="none" stroke="${stroke}" stroke-width="${fmt(strokeWidth)}"/>`;
}

interface PrintGroupRow {
  kind: 'group';
  code: string;
  level: number;
  name: string;
  start_date: string;
  end_date: string;
}

interface PrintStepRow {
  kind: 'step';
  code: string;
  level: number;
  step: ScheduleStep;
  critical: boolean;
  baseline?: BaselineDates;
}

type PrintRow = PrintGroupRow | PrintStepRow;

function flattenWbs(
  groups: readonly WbsGroup[],
  criticalIds: ReadonlySet<string>,
  baselineSteps: Readonly<Record<string, BaselineDates>> | undefined,
  shown: ReadonlySet<string>
): PrintRow[] {
  const rows: PrintRow[] = [];
  const visit = (node: WbsNode, depth: number) => {
    if (node.kind === 'group') {
      if (!node.steps.some((s) => shown.has(s.id))) return;
      let start = node.steps[0].start_date;
      let end = node.steps[0].end_date;
      for (const s of node.steps) {
        if (s.start_date < start) start = s.start_date;
        if (s.end_date > end) end = s.end_date;
      }
      if (node.name) {
        rows.push({ kind: 'group', code: node.code, level: depth, name: node.name, start_date: start, end_date: end });
      }
      for (const child of node.children) visit(child, node.name ? depth + 1 : depth);
    } else if (shown.has(node.step.id)) {
      rows.push({
        kind: 'step',
        code: node.code,
        level: depth,
        step: node.step,
        critical: criticalIds.has(node.step.id),
        baseline: baselineSteps?.[node.step.id]
      });
    }
  };
  for (const g of groups) visit(g, 0);
  return rows;
}

function stepOverlapsWindow(step: ScheduleStep, windowStart?: string, windowEndExcl?: string): boolean {
  if (step.duration_days === 0 || step.end_date <= step.start_date) {
    if (windowStart && step.start_date < windowStart) return false;
    if (windowEndExcl && step.start_date >= windowEndExcl) return false;
    return true;
  }
  if (windowStart && step.end_date <= windowStart) return false;
  if (windowEndExcl && step.start_date >= windowEndExcl) return false;
  return true;
}

function utcDateFromIso(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function startOfNextMonthIso(iso: string): string {
  const [y, m] = iso.split('-').map(Number);
  const nextY = m === 12 ? y + 1 : y;
  const nextM = m === 12 ? 1 : m + 1;
  return `${nextY}-${String(nextM).padStart(2, '0')}-01`;
}

function formatMonthLabel(iso: string, locale: string): string {
  try {
    return new Intl.DateTimeFormat(intlTag(locale || 'es'), {
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC'
    }).format(utcDateFromIso(iso));
  } catch {
    return iso.slice(0, 7);
  }
}

function formatDayTick(iso: string, locale: string, includeMonth: boolean): string {
  if (!includeMonth) return iso.slice(8, 10);
  try {
    return new Intl.DateTimeFormat(intlTag(locale || 'es'), {
      day: '2-digit',
      month: 'short',
      timeZone: 'UTC'
    }).format(utcDateFromIso(iso));
  } catch {
    return iso.slice(5, 10);
  }
}

interface TimelineTick {
  date: string;
  label: string;
}

function buildTicks(minDate: string, maxDate: string, timelineW: number, locale: string): {
  months: Array<{ start: string; end: string; label: string }>;
  subTicks: TimelineTick[];
} {
  const totalDays = Math.max(1, diffDaysIso(minDate, maxDate));
  const mmPerDay = timelineW / totalDays;

  const months: Array<{ start: string; end: string; label: string }> = [];
  let mCur = minDate;
  while (mCur < maxDate) {
    const next = startOfNextMonthIso(mCur);
    const segEnd = next < maxDate ? next : maxDate;
    months.push({ start: mCur, end: segEnd, label: formatMonthLabel(mCur, locale) });
    mCur = segEnd;
  }

  const subTicks: TimelineTick[] = [];
  if (mmPerDay >= 4.5) {
    for (let d = 0; d < totalDays; d++) {
      const iso = addDaysIso(minDate, d);
      subTicks.push({ date: iso, label: formatDayTick(iso, locale, false) });
    }
  } else if (mmPerDay >= 1.1) {
    // Weekly ticks aligned to Mondays (or minDate for the first tick).
    let cur = minDate;
    while (cur < maxDate) {
      subTicks.push({ date: cur, label: formatDayTick(cur, locale, false) });
      const dow = utcDateFromIso(cur).getUTCDay();
      const step = dow === 1 ? 7 : ((8 - dow) % 7) || 7;
      cur = addDaysIso(cur, step);
    }
  } else if (mmPerDay >= 0.35) {
    // Biweekly ticks.
    let cur = minDate;
    while (cur < maxDate) {
      subTicks.push({ date: cur, label: formatDayTick(cur, locale, false) });
      cur = addDaysIso(cur, 14);
    }
  } else {
    // Monthly ticks for long multi-year schedules.
    for (const m of months) {
      subTicks.push({ date: m.start, label: m.start.slice(5, 7) });
    }
  }

  return { months, subTicks };
}

/**
 * Renders the schedule into one or more landscape SVG pages sized in paper millimetres
 * (`viewBox = printableAreaMm(paper)`), using only the SVG subset accepted by `svgToPdf.ts`.
 */
export function ganttToSvgPages(schedule: ConstructionSchedule, options: GanttPrintOptions): string[] {
  const { widthMm, heightMm } = PRINTABLE_MM[options.paper];
  const strings = printStringsFor(options.locale);
  const showCritical = options.showCritical !== false;
  const showBaseline = Boolean(options.showBaseline && schedule.baseline);

  const resolved = resolveScheduleDates(schedule);
  const resolvedSchedule = resolved.schedule;
  const criticalIds = new Set(resolved.criticalStepIds ?? []);

  const windowStart = options.from && isValidIsoDate(options.from) ? options.from : undefined;
  const windowEndExcl =
    options.to && isValidIsoDate(options.to) ? addDaysIso(options.to, 1) : undefined;

  const filteredSteps =
    windowStart || windowEndExcl
      ? resolvedSchedule.steps.filter((s) => stepOverlapsWindow(s, windowStart, windowEndExcl))
      : resolvedSchedule.steps;

  let chartMin = windowStart ?? resolved.minDate;
  let chartMax = windowEndExcl ?? resolved.maxDate;
  if (filteredSteps.length > 0 && !windowStart && !windowEndExcl) {
    // A milestone after the last task needs its own day, or half of it falls outside the frame.
    for (const s of filteredSteps) {
      const dayAfter = addDaysIso(s.start_date, 1);
      if (dayAfter > chartMax) chartMax = dayAfter;
    }
    // Include baseline extents when baseline bars are shown so they stay visible.
    if (showBaseline && resolvedSchedule.baseline) {
      for (const s of filteredSteps) {
        const b = resolvedSchedule.baseline.steps[s.id];
        if (!b) continue;
        if (b.start_date < chartMin) chartMin = b.start_date;
        if (b.end_date > chartMax) chartMax = b.end_date;
      }
    }
  }
  if (chartMax <= chartMin) chartMax = addDaysIso(chartMin, 1);

  const totalDays = Math.max(1, diffDaysIso(chartMin, chartMax));

  // Layout geometry in millimetres.
  const pad = 1.5;
  const headerTop = 0;
  const titleY = 4.6;
  const legendY = 9.8;
  const tableHeaderTop = 12.2;
  const tableHeaderH = 9.0;
  const bodyTop = tableHeaderTop + tableHeaderH;
  const bodyBottom = heightMm - pad;

  const colCodeNameW = options.paper === 'A3' ? 76 : 54;
  const colStartW = 19;
  const colFinishW = 19;
  const colDaysW = 11;
  const tableW = colCodeNameW + colStartW + colFinishW + colDaysW;
  const timelineX = tableW;
  const timelineW = widthMm - timelineX - pad;

  const rowH = showBaseline ? 6.8 : 5.6;
  const rowsPerPage = Math.max(1, Math.floor((bodyBottom - bodyTop) / rowH));

  // Numbers and group dates are those of the whole plan, whatever period is printed.
  const allRows = flattenWbs(
    buildWbsTree(resolvedSchedule.steps),
    criticalIds,
    resolvedSchedule.baseline?.steps,
    new Set(filteredSteps.map((s) => s.id))
  );
  const pageCount = Math.max(1, Math.ceil(allRows.length / rowsPerPage));

  const dateToX = (iso: string): number => {
    const frac = diffDaysIso(chartMin, iso) / totalDays;
    return timelineX + frac * timelineW;
  };
  const clampX = (x: number): number => Math.max(timelineX, Math.min(timelineX + timelineW, x));

  const { months, subTicks } = buildTicks(chartMin, chartMax, timelineW, options.locale);
  const nonWorking = enumerateNonWorkingRanges(chartMin, chartMax, resolvedSchedule.calendar);
  /** Non-working days of a task whose calendar is not that of the project. */
  const ownNonWorking = (step: ScheduleStep): NonWorkingSpan[] | null => {
    const own = calendarOf(resolvedSchedule, step);
    return sameWorkingDays(own, resolvedSchedule.calendar) ? null : enumerateNonWorkingRanges(chartMin, chartMax, own);
  };
  const title = (options.title ?? resolvedSchedule.project_name).trim() || resolvedSchedule.project_name;
  const rangeLabel = `${chartMin} .. ${addDaysIso(chartMax, -1)}`;

  const pages: string[] = [];

  for (let pageIdx = 0; pageIdx < pageCount; pageIdx++) {
    const pageRows = allRows.slice(pageIdx * rowsPerPage, (pageIdx + 1) * rowsPerPage);
    const bodyUsedH = Math.max(rowH, pageRows.length * rowH);
    const gridBottom = Math.min(bodyBottom, bodyTop + bodyUsedH);
    const el: string[] = [];

    // White sheet background.
    el.push(boxPoly(0, 0, widthMm, heightMm, PALETTE.bg));

    // --- Page header (repeated on every page) ------------------------------
    el.push(textEl(pad, titleY, truncateText(title, widthMm - 72, 4.0), 4.0, PALETTE.ink));

    const pageLabel = strings.pageOf
      .replace('{page}', String(pageIdx + 1))
      .replace('{total}', String(pageCount));
    const rightInfo = `${rangeLabel}  |  ${pageLabel}`;
    const rightW = textWidthMm(rightInfo, 2.5);
    el.push(textEl(Math.max(widthMm * 0.55, widthMm - pad - rightW), titleY, rightInfo, 2.5, PALETTE.inkMuted));

    // Compact visual legend (pattern + shape + color, never color alone).
    let lx = pad;
    const ly = legendY;
    // Task bar sample
    el.push(boxPoly(lx, ly - 2.3, 4.5, 2.2, PALETTE.barFill, PALETTE.barStroke, 0.25));
    lx += 5.5;
    el.push(textEl(lx, ly - 0.4, strings.legendTask, 2.2, PALETTE.inkMuted));
    lx += strings.legendTask.length * 1.3 + 4.5;

    if (showCritical) {
      el.push(boxPoly(lx, ly - 2.3, 4.5, 2.2, PALETTE.critFill, PALETTE.critStroke, 0.45));
      el.push(hatchPath(lx, ly - 2.3, 4.5, 2.2, 1.4, PALETTE.critHatch, 0.22));
      lx += 5.5;
      el.push(textEl(lx, ly - 0.4, strings.legendCritical, 2.2, PALETTE.inkMuted));
      lx += strings.legendCritical.length * 1.3 + 4.5;
    }

    // Progress sample
    el.push(boxPoly(lx, ly - 2.3, 4.5, 2.2, PALETTE.barFill, PALETTE.barStroke, 0.2));
    el.push(boxPoly(lx + 0.2, ly - 1.5, 2.4, 1.1, PALETTE.progressFill));
    lx += 5.5;
    el.push(textEl(lx, ly - 0.4, strings.legendProgress, 2.2, PALETTE.inkMuted));
    lx += strings.legendProgress.length * 1.3 + 4.5;

    // Milestone diamond sample
    const mdx = lx + 1.5;
    const mdy = ly - 1.2;
    el.push(
      `<polygon points="${fmt(mdx)},${fmt(mdy - 1.3)} ${fmt(mdx + 1.3)},${fmt(mdy)} ${fmt(mdx)},${fmt(mdy + 1.3)} ${fmt(mdx - 1.3)},${fmt(mdy)}" fill="${PALETTE.bg}" stroke="${PALETTE.milestoneStroke}" stroke-width="0.35"/>`
    );
    lx += 4.2;
    el.push(textEl(lx, ly - 0.4, strings.legendMilestone, 2.2, PALETTE.inkMuted));
    lx += strings.legendMilestone.length * 1.3 + 4.5;

    if (showBaseline) {
      el.push(boxPoly(lx, ly - 1.9, 4.5, 1.5, 'none', PALETTE.baselineStroke, 0.3, '1.2 0.8'));
      lx += 5.5;
      el.push(textEl(lx, ly - 0.4, strings.legendBaseline, 2.2, PALETTE.inkMuted));
      lx += strings.legendBaseline.length * 1.3 + 4.5;
    }

    if (resolvedSchedule.status_date) {
      el.push(lineEl(lx + 1, ly - 2.6, lx + 1, ly + 0.2, PALETTE.statusLine, 0.35, '1.2 0.8'));
      lx += 3.0;
      el.push(
        textEl(lx, ly - 0.4, `${strings.legendStatusDate}: ${resolvedSchedule.status_date}`, 2.2, PALETTE.inkMuted)
      );
    }

    el.push(lineEl(pad, headerTop + 11.4, widthMm - pad, headerTop + 11.4, PALETTE.border, 0.25));

    // --- Table & timeline header (repeated on every page) ------------------
    el.push(boxPoly(pad, tableHeaderTop, widthMm - 2 * pad, tableHeaderH, PALETTE.headerBg, PALETTE.border, 0.25));

    const c1 = pad;
    const c2 = colCodeNameW;
    const c3 = c2 + colStartW;
    const c4 = c3 + colFinishW;
    const headerTextY = tableHeaderTop + tableHeaderH - 2.8;

    el.push(textEl(c1 + 1.2, headerTextY, strings.colTask, 2.5, PALETTE.ink));
    el.push(textEl(c2 + 1.0, headerTextY, strings.colStart, 2.5, PALETTE.ink));
    el.push(textEl(c3 + 1.0, headerTextY, strings.colFinish, 2.5, PALETTE.ink));
    el.push(textEl(c4 + 1.0, headerTextY, strings.colDays, 2.5, PALETTE.ink));

    // Month tier (top half of timeline header).
    const tierMidY = tableHeaderTop + 4.5;
    el.push(lineEl(timelineX, tierMidY, timelineX + timelineW, tierMidY, PALETTE.border, 0.2));

    for (const m of months) {
      const mx1 = clampX(dateToX(m.start));
      const mx2 = clampX(dateToX(m.end));
      const mw = mx2 - mx1;
      el.push(lineEl(mx1, tableHeaderTop, mx1, tierMidY, PALETTE.border, 0.2));
      if (mw >= 7) {
        el.push(textEl(mx1 + 1.0, tableHeaderTop + 3.3, truncateText(m.label, mw - 1.6, 2.3), 2.3, PALETTE.ink));
      }
    }

    // Sub-tick tier (bottom half of timeline header).
    let lastLabelRight = -Infinity;
    for (const tick of subTicks) {
      const tx = clampX(dateToX(tick.date));
      el.push(lineEl(tx, tierMidY, tx, bodyTop, PALETTE.grid, 0.18));
      const labelW = tick.label.length * 2.0 * 0.56;
      if (tx >= lastLabelRight + 1.0 && tx + labelW <= timelineX + timelineW) {
        el.push(textEl(tx + 0.6, bodyTop - 1.2, tick.label, 2.0, PALETTE.inkMuted));
        lastLabelRight = tx + labelW;
      }
    }

    // --- Body background, non-working shading, and vertical grid -----------
    if (pageRows.length === 0) {
      el.push(boxPoly(pad, bodyTop, widthMm - 2 * pad, 16, PALETTE.bg, PALETTE.border, 0.2));
      el.push(textEl(pad + 4, bodyTop + 9.5, strings.emptySchedule, 3.0, PALETTE.inkMuted));
    } else {
      const shade = (spans: readonly NonWorkingSpan[], top: number, bottom: number) => {
        for (const span of spans) {
          const sx1 = clampX(dateToX(span.startDate));
          const sx2 = clampX(dateToX(span.endDate));
          const sw = sx2 - sx1;
          if (sw <= 0.05) continue;
          el.push(boxPoly(sx1, top, sw, bottom - top, span.isHoliday ? PALETTE.holidayBg : PALETTE.weekendBg));
          if (span.isHoliday && sw >= 0.6) {
            el.push(lineEl(sx1 + sw / 2, top, sx1 + sw / 2, bottom, PALETTE.holidayStroke, 0.12, '0.8 1.2'));
          }
        }
      };
      // Non-working day shading across the body height, and over it that of the tasks with their own calendar.
      shade(nonWorking, bodyTop, gridBottom);
      pageRows.forEach((row, i) => {
        const own = row.kind === 'group' ? null : ownNonWorking(row.step);
        if (!own) return;
        const top = bodyTop + i * rowH;
        el.push(boxPoly(timelineX, top, timelineW, rowH, PALETTE.bg));
        shade(own, top, top + rowH);
      });

      // Vertical tick grid lines.
      for (const tick of subTicks) {
        const tx = clampX(dateToX(tick.date));
        el.push(lineEl(tx, bodyTop, tx, gridBottom, PALETTE.gridLight, 0.15));
      }

      // Rows.
      for (let i = 0; i < pageRows.length; i++) {
        const row = pageRows[i];
        const ry = bodyTop + i * rowH;

        if (row.kind === 'group') {
          el.push(boxPoly(pad, ry, tableW - pad, rowH, PALETTE.groupBg));
        } else if (i % 2 === 1) {
          el.push(boxPoly(pad, ry, tableW - pad, rowH, PALETTE.zebraBg));
        }

        el.push(lineEl(pad, ry + rowH, widthMm - pad, ry + rowH, PALETTE.gridLight, 0.15));

        const textBaseline = ry + (showBaseline ? 3.9 : 3.8);
        const indent = Math.min(row.level * 2.4, 14);

        if (row.kind === 'group') {
          const label = `${row.code} ${row.name}`;
          el.push(
            textEl(
              c1 + 1.2 + indent,
              textBaseline,
              truncateText(label, colCodeNameW - pad - indent - 2, 2.3),
              2.3,
              PALETTE.ink
            )
          );
          el.push(textEl(c2 + 1.0, textBaseline, row.start_date, 2.1, PALETTE.inkMuted));
          el.push(textEl(c3 + 1.0, textBaseline, lastDayOf(row), 2.1, PALETTE.inkMuted));

          // Summary bracket bar with downward end ticks.
          const gx1 = clampX(dateToX(row.start_date));
          const gx2 = clampX(dateToX(row.end_date));
          if (gx2 > gx1 + 0.2) {
            const by = ry + 1.6;
            const d =
              `M ${fmt(gx1)} ${fmt(by + 2.2)} L ${fmt(gx1)} ${fmt(by)} ` +
              `L ${fmt(gx2)} ${fmt(by)} L ${fmt(gx2)} ${fmt(by + 2.2)} ` +
              `L ${fmt(Math.max(gx1, gx2 - 0.9))} ${fmt(by + 1.0)} ` +
              `L ${fmt(Math.min(gx2, gx1 + 0.9))} ${fmt(by + 1.0)} Z`;
            el.push(`<path d="${d}" fill="${PALETTE.summaryFill}" stroke="none"/>`);
          }
          continue;
        }

        const { step, critical, baseline } = row;
        const isCrit = showCritical && critical;
        const label = `${row.code} ${step.name}`;
        el.push(
          textEl(
            c1 + 1.2 + indent,
            textBaseline,
            truncateText(label, colCodeNameW - pad - indent - 2, 2.2),
            2.2,
            PALETTE.ink
          )
        );
        el.push(textEl(c2 + 1.0, textBaseline, step.start_date, 2.0, PALETTE.inkMuted));
        el.push(textEl(c3 + 1.0, textBaseline, lastDayOf(step), 2.0, PALETTE.inkMuted));
        el.push(textEl(c4 + 1.0, textBaseline, `${step.duration_days}${strings.daysSuffix}`, 2.0, PALETTE.inkMuted));

        const barTop = ry + (showBaseline ? 0.9 : 1.1);
        const barH = showBaseline ? 3.2 : 3.4;

        if (step.duration_days === 0 || step.end_date <= step.start_date) {
          // Milestone diamond.
          const rawX = dateToX(step.start_date);
          if (rawX >= timelineX - 0.5 && rawX <= timelineX + timelineW + 0.5) {
            const mx = clampX(rawX);
            const my = barTop + barH / 2;
            const r = 1.6;
            const finished = Boolean(step.actual_finish || (step.percent_complete ?? 0) >= 100);
            const fill = finished ? PALETTE.progressFill : isCrit ? PALETTE.critFill : PALETTE.bg;
            const stroke = isCrit ? PALETTE.critStroke : PALETTE.milestoneStroke;
            const sw = isCrit ? 0.5 : 0.32;
            el.push(
              `<polygon points="${fmt(mx)},${fmt(my - r)} ${fmt(mx + r)},${fmt(my)} ${fmt(mx)},${fmt(my + r)} ${fmt(mx - r)},${fmt(my)}" fill="${fill}" stroke="${stroke}" stroke-width="${fmt(sw)}"/>`
            );
            if (isCrit) {
              el.push(`<circle cx="${fmt(mx)}" cy="${fmt(my)}" r="0.55" fill="${PALETTE.bg}" stroke="${PALETTE.critStroke}" stroke-width="0.2"/>`);
            }
          }
        } else {
          // Task bar.
          const rawX1 = dateToX(step.start_date);
          const rawX2 = dateToX(step.end_date);
          const bx1 = clampX(rawX1);
          const bx2 = clampX(rawX2);
          const bw = bx2 - bx1;
          if (bw > 0.1) {
            const fill = isCrit ? PALETTE.critFill : PALETTE.barFill;
            const stroke = isCrit ? PALETTE.critStroke : PALETTE.barStroke;
            const sw = isCrit ? 0.5 : 0.22;
            el.push(boxPoly(bx1, barTop, bw, barH, fill, stroke, sw));

            // Critical bars get diagonal hatching so they remain distinct in monochrome print.
            if (isCrit) {
              const hatch = hatchPath(bx1, barTop, bw, barH, 1.8, PALETTE.critHatch, 0.2);
              if (hatch) el.push(hatch);
            }

            // Progress inset dark bar.
            const pct = Math.min(100, Math.max(0, step.percent_complete ?? 0));
            if (pct > 0) {
              const rawProgEnd = rawX1 + ((rawX2 - rawX1) * pct) / 100;
              const px2 = clampX(rawProgEnd);
              const pw = px2 - bx1;
              if (pw > 0.15) {
                el.push(boxPoly(bx1, barTop + barH * 0.58, pw, barH * 0.34, PALETTE.progressFill));
              }
            }
          }
        }

        // Baseline bar beneath the task bar (dashed hollow polygon, distinct from solid task bars).
        if (showBaseline && baseline) {
          const baseY = barTop + barH + 0.55;
          const baseH = 1.45;
          if (baseline.duration_days === 0 || baseline.end_date <= baseline.start_date) {
            const rawBx = dateToX(baseline.start_date);
            if (rawBx >= timelineX - 0.5 && rawBx <= timelineX + timelineW + 0.5) {
              const bx = clampX(rawBx);
              el.push(
                `<polygon points="${fmt(bx)},${fmt(baseY)} ${fmt(bx + 1.1)},${fmt(baseY + baseH)} ${fmt(bx - 1.1)},${fmt(baseY + baseH)}" fill="none" stroke="${PALETTE.baselineStroke}" stroke-width="0.28"/>`
              );
            }
          } else {
            const bx1 = clampX(dateToX(baseline.start_date));
            const bx2 = clampX(dateToX(baseline.end_date));
            if (bx2 - bx1 > 0.15) {
              el.push(boxPoly(bx1, baseY, bx2 - bx1, baseH, 'none', PALETTE.baselineStroke, 0.28, '1.4 0.9'));
            }
          }
        }
      }

      // Status date vertical dashed line (drawn at the end of the inclusive status day).
      if (resolvedSchedule.status_date) {
        const statusBoundary = addDaysIso(resolvedSchedule.status_date, 1);
        const sx = dateToX(statusBoundary);
        if (sx >= timelineX && sx <= timelineX + timelineW) {
          el.push(lineEl(sx, bodyTop, sx, gridBottom, PALETTE.statusLine, 0.38, '1.8 1.0'));
        }
      }

      // Column dividers & outer table/timeline frame.
      el.push(lineEl(c2, tableHeaderTop, c2, gridBottom, PALETTE.grid, 0.2));
      el.push(lineEl(c3, tableHeaderTop, c3, gridBottom, PALETTE.grid, 0.2));
      el.push(lineEl(c4, tableHeaderTop, c4, gridBottom, PALETTE.grid, 0.2));
      el.push(lineEl(timelineX, tableHeaderTop, timelineX, gridBottom, PALETTE.border, 0.3));
      el.push(boxPoly(pad, tableHeaderTop, widthMm - 2 * pad, gridBottom - tableHeaderTop, 'none', PALETTE.border, 0.28));
    }

    pages.push(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fmt(widthMm)} ${fmt(heightMm)}" width="${fmt(widthMm)}mm" height="${fmt(heightMm)}mm">` +
        el.join('') +
        '</svg>'
    );
  }

  return pages;
}
