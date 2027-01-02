import { add, ZERO } from '../../decimal';
import { toDecimal } from '../../values';
import { aggregateCells, clampCount, pushTo } from './aggregation';
import type {
  BasesChartConfig,
  BasesChartType,
  BasesEvaluatedRow,
} from './bases-types';
import { bucketLabel, readProjectedRowField } from './projection';
import {
  formatFormulaScalar,
  formatScaledDecimal,
  isDecimalValue,
  isFormulaError,
  scalarToScaled,
  toValue,
  wireDecimal,
  type DecimalValue,
  type FormulaScalar,
  type LedgerSummaryKind,
} from './scalars';
import { element, escapeSvgText, image, label, titleOf } from './svg';

const MAX_BUCKETS = 50;

/** Structured payload carrying `count`, `display`, `key`, `label`, `numericCount`, and more for the records formula and workbook engine. */
export type ChartBucket = Readonly<{
  count: number;
  display: string;
  key: string;
  label: string;
  numericCount: number;
  sharePercent: number | null;
  value: FormulaScalar;
}>;

/** Structured payload carrying `agg`, `buckets`, `budgetExceeded`, `chartType`, `cumulative`, and more for the records formula and workbook engine. */
export type ChartProjection = Readonly<{
  agg: LedgerSummaryKind;
  buckets: readonly ChartBucket[];
  budgetExceeded: boolean;
  chartType: BasesChartType;
  cumulative: boolean;
  diagnostics: readonly string[];
  horizontal: boolean;
  maxValue: DecimalValue | null;
  minValue: DecimalValue | null;
  totalValue: DecimalValue | null;
  xField: string;
  yField: string | null;
}>;

/** Structured payload carrying `description`, `height`, `palette`, `title`, `width` for the records formula and workbook engine. */
export type ChartSvgOptions = Readonly<{
  description?: string;
  height?: number;
  palette?: readonly string[];
  title?: string;
  width?: number;
}>;

const DIGITS = /\d+/y;
function digitsAt(text: string, at: number): string | undefined {
  DIGITS.lastIndex = at;
  return DIGITS.exec(text)?.[0];
}
/** Orders `Week 2` before `Week 10`. */
function compareNatural(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const [x, y] = [digitsAt(a, i), digitsAt(b, j)];
    if (x && y) {
      const [p, q] = [BigInt(x), BigInt(y)];
      if (p !== q) return p < q ? -1 : 1;
      if (x.length !== y.length) return x.length - y.length;
    }
    const side = a.charCodeAt(i) - b.charCodeAt(j);
    if (side !== 0) return side;
    i += x?.length ?? 1;
    j += y?.length ?? 1;
  }
  return a.length - b.length;
}

/**
 * Projects rows into an exact-decimal 1D Bar, Line (with optional cumulative
 * running sum), or Donut chart model of at most 50 buckets.
 */
export function projectChartView(
  rows: readonly BasesEvaluatedRow[],
  config: BasesChartConfig
): ChartProjection {
  const { agg, chartType, xField, yField } = config;
  const diagnostics: string[] = [];
  const maxBuckets = clampCount(config.maxBuckets, 1, MAX_BUCKETS);
  const cumulative = chartType === 'line' && config.cumulative === true;
  const groups = new Map<string, FormulaScalar[]>();
  let budgetExceeded = false;
  for (const row of rows) {
    const key = bucketLabel(row, xField);
    if (groups.size >= maxBuckets && !groups.has(key)) budgetExceeded = true;
    else pushTo(groups, key, readProjectedRowField(row, yField));
  }
  if (budgetExceeded) {
    diagnostics.push(`Chart capped at ${maxBuckets} distinct buckets`);
  }

  let sum: typeof ZERO | null = ZERO;
  const shown: FormulaScalar[] = [];
  const bars: Array<Omit<ChartBucket, 'sharePercent'>> = [];
  for (const key of [...groups.keys()].sort(compareNatural)) {
    const values = groups.get(key) ?? [];
    const cell = aggregateCells(values, agg);
    let { value } = cell;
    const number = toDecimal(toValue(value));
    if (cumulative && number) {
      sum &&= add(sum, number);
      value = sum ? wireDecimal(sum) : { error: '#BUDGET!' };
    }
    if (chartType === 'donut' && Number(number?.m ?? 0) < 0) {
      diagnostics.push(
        `Excluded negative bucket "${key}" (${cell.display}) from donut chart`
      );
      continue;
    }
    for (const item of values) shown.push(item);
    const display = formatFormulaScalar(value);
    bars.push({ ...cell, display, key, label: key, value });
  }

  const heights = bars.map(({ value }) => value);
  const over = (
    values: readonly FormulaScalar[],
    kind: LedgerSummaryKind
  ): DecimalValue | null => {
    const { value } = aggregateCells(values, kind);
    return isDecimalValue(value) ? value : null;
  };
  const isAdditive = agg === 'sum' || agg === 'count';
  const maxValue = over(heights, 'max');
  const total = isAdditive ? over(heights, 'sum') : over(shown, agg);
  const totalValue = cumulative || !maxValue ? null : total;
  const whole = isAdditive ? scalarToScaled(totalValue) : null;
  return {
    agg,
    buckets: bars.map((bar) => {
      const part = scalarToScaled(bar.value);
      const hasShare = whole && whole > 0n && part !== null && part >= 0n;
      return {
        ...bar,
        // To a hundredth of a percent.
        sharePercent: hasShare ? Number((part * 10_000n) / whole) / 100 : null,
      };
    }),
    budgetExceeded,
    chartType,
    cumulative,
    diagnostics,
    horizontal: chartType === 'bar' && config.horizontal === true,
    maxValue,
    minValue: over(heights, 'min'),
    totalValue,
    xField,
    yField: yField ?? null,
  };
}

const PALETTE = [
  '#2563eb',
  '#0d9488',
  '#d97706',
  '#7c3aed',
  '#e11d48',
  '#0284c7',
  '#65a30d',
  '#ea580c',
];
const AXIS = { stroke: '#94a3b8', 'stroke-width': 1 };
const EDGE = { stroke: '#cbd5e1', 'stroke-width': 1 };
const TICK = { 'font-size': 10, fill: '#64748b' };
const NAME = { 'font-size': 10, fill: '#475569' };

interface Mark {
  readonly bucket: ChartBucket;
  readonly color: string;
  readonly scaled: bigint;
}
/** A share of the whole. It divides as integers, so that 10^25 and 10^25 + 1 stay apart. */
const ratio = (part: bigint, whole: bigint): number =>
  Number((part * 1_000_000n) / whole) / 1_000_000;
const describe = ({ bucket }: Mark) =>
  titleOf(`${bucket.label}: ${bucket.display}`);

function renderDonut(
  { totalValue }: ChartProjection,
  marks: readonly Mark[],
  width: number,
  height: number
): string {
  const cx = width * 0.36;
  const cy = height * 0.5;
  const outer = Math.min(cx, cy) - 24;
  const inner = outer * 0.58;
  const ring = (stroke: string, body?: string) =>
    element(
      'circle',
      {
        cx,
        cy,
        r: (outer + inner) / 2,
        fill: 'none',
        stroke,
        'stroke-width': outer - inner,
      },
      body
    );
  const point = (radius: number, angle: number) =>
    [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)] as const;
  const positive = marks.filter(({ scaled }) => scaled > 0n);
  const whole = positive.reduce((sum, { scaled }) => sum + scaled, 0n);
  let from = -Math.PI / 2;
  const slices = positive.map((mark) => {
    const share = ratio(mark.scaled, whole);
    const to = from + share * Math.PI * 2;
    const [a, b] = [point(outer, from), point(outer, to)];
    const [c, d] = [point(inner, to), point(inner, from)];
    from = to;
    // An arc that ends where it starts draws nothing.
    const isClosed =
      Math.abs(a[0] - b[0]) < 0.02 && Math.abs(a[1] - b[1]) < 0.02;
    if (share >= 0.9999 || (share > 0.5 && isClosed)) {
      return ring(mark.color, describe(mark));
    }
    if (isClosed) return '';
    const at = (place: readonly [number, number]) =>
      place.map((part) => part.toFixed(2)).join(' ');
    const arc = (radius: number, sweep: 0 | 1, end: typeof a) =>
      `A ${at([radius, radius])} 0 ${share > 0.5 ? 1 : 0} ${sweep} ${at(end)}`;
    const path = `M ${at(a)} ${arc(outer, 1, b)} L ${at(c)} ${arc(inner, 0, d)} Z`;
    return element('path', { d: path, fill: mark.color }, describe(mark));
  });
  const legendX = Math.max(cx + outer + 28, width * 0.64);
  const legend = marks.slice(0, 8).flatMap(({ bucket, color }, at) => {
    const y = 36 + at * 24;
    const { display, sharePercent } = bucket;
    const share = sharePercent === null ? '' : ` (${sharePercent}%)`;
    const text = `${bucket.label.slice(0, 18)}: ${display}${share}`;
    return [
      element('rect', {
        x: legendX,
        y: y - 9,
        width: 10,
        height: 10,
        rx: 2,
        fill: color,
      }),
      label(legendX + 16, y, text, { 'font-size': 11, fill: '#334155' }),
    ];
  });
  return [
    ...(positive.length > 0 ? slices : [ring('#cbd5e1')]),
    totalValue
      ? label(cx, cy + 4, totalValue.value, {
          'text-anchor': 'middle',
          'font-size': 14,
          'font-weight': 600,
          fill: '#0f172a',
        })
      : '',
    ...legend,
  ].join('');
}

/** Bars and lines. A horizontal chart swaps the two axes. */
function renderPlot(
  { chartType, horizontal }: ChartProjection,
  marks: readonly Mark[],
  palette: readonly string[],
  width: number,
  height: number
): string {
  const [left, right, top, bottom] = horizontal
    ? [96, 24, 20, 36]
    : [56, 20, 24, 46];
  const plotWidth = Math.max(100, width - left - right);
  const plotHeight = Math.max(80, height - top - bottom);
  const floor = top + plotHeight;
  const heights = marks.map(({ scaled }) => scaled);
  const low = heights.reduce((a, b) => (a < b ? a : b), 0n);
  const high = heights.reduce((a, b) => (a > b ? a : b), 0n);
  const shareOf = (part: bigint) =>
    high === low ? 0.5 : ratio(part, high - low);
  const valueAt = (scaled: bigint) =>
    horizontal
      ? left + shareOf(scaled - low) * plotWidth
      : top + shareOf(high - scaled) * plotHeight;
  const zero = valueAt(0n);
  const line = (
    [x1, y1, x2, y2]: readonly number[],
    style: Readonly<Record<string, number | string>>
  ) => element('line', { x1, y1, x2, y2, ...style });
  const end = { ...TICK, 'text-anchor': 'end' };
  const [lowText, highText] = [low, high].map((value) =>
    formatScaledDecimal(value)
  );
  const axes = horizontal
    ? [
        line([zero, top, zero, floor], AXIS),
        line([left, floor, left + plotWidth, floor], EDGE),
        label(left, floor + 16, lowText, { ...TICK, 'text-anchor': 'start' }),
        label(left + plotWidth, floor + 16, highText, end),
      ]
    : [
        line([left, zero, left + plotWidth, zero], AXIS),
        line([left, top, left, floor], EDGE),
        label(left - 6, top + 4, highText, end),
        label(left - 6, floor, lowText, end),
      ];

  const step = (horizontal ? plotHeight : plotWidth) / marks.length;
  const middleOf = (at: number) =>
    (horizontal ? top : left) + step * at + step / 2;
  const names = marks.map(({ bucket }, at) =>
    horizontal
      ? label(left - 8, middleOf(at) + 4, bucket.label.slice(0, 14), {
          ...NAME,
          'text-anchor': 'end',
        })
      : label(middleOf(at), floor + 18, bucket.label.slice(0, 12), {
          ...NAME,
          'text-anchor': 'middle',
        })
  );
  if (chartType === 'line') {
    const [color] = palette;
    const points = marks.map(({ scaled }, at) =>
      [middleOf(at), valueAt(scaled)].map((part) => part.toFixed(2)).join(',')
    );
    const dots = marks.map((mark, at) =>
      element(
        'circle',
        { cx: middleOf(at), cy: valueAt(mark.scaled), r: 4, fill: color },
        describe(mark)
      )
    );
    const path = element('polyline', {
      fill: 'none',
      stroke: color,
      'stroke-width': 2.5,
      points: points.join(' '),
    });
    return [...axes, path, ...dots, ...names].join('');
  }
  const thick = Math.max(8, Math.min(horizontal ? 32 : 48, step * 0.68));
  const bars = marks.map((mark, at) => {
    const value = valueAt(mark.scaled);
    const along = middleOf(at) - thick / 2;
    const from = Math.min(value, zero);
    const size = Math.max(1, Math.abs(value - zero));
    const box = horizontal
      ? { x: from, y: along, width: size, height: thick }
      : { x: along, y: from, width: thick, height: size };
    return element('rect', { ...box, rx: 3, fill: mark.color }, describe(mark));
  });
  return [...axes, ...bars, ...names].join('');
}

/**
 * Emits a deterministic, XSS-safe, responsive standalone SVG string using pure
 * SVG presentation attributes (compatible with `Content-Security-Policy:
 * default-src 'none'; sandbox` and zero `<script>` or `on*` handlers).
 */
export function renderChartSvg(
  projection: ChartProjection,
  options: ChartSvgOptions = {}
): string {
  const { agg, buckets, chartType, xField, yField } = projection;
  const width = clampCount(options.width, 240, 1600, 640);
  const height = clampCount(options.height, 180, 1200, 320);
  const palette = options.palette?.length ? options.palette : PALETTE;
  const {
    description = `${buckets.length} bucket(s) aggregated with ${agg}`,
    title = `${chartType.toUpperCase()} chart of ${yField ?? agg} by ${xField}`,
  } = options;
  const marks = buckets.flatMap((bucket, at): Mark[] => {
    const scaled = scalarToScaled(bucket.value) ?? 0n;
    const color = palette[at % palette.length];
    return isFormulaError(bucket.value) ? [] : [{ bucket, color, scaled }];
  });
  let body = label(width / 2, height / 2, 'No chart data', {
    ...TICK,
    'font-size': 13,
    'text-anchor': 'middle',
  });
  if (marks.length > 0) {
    body =
      chartType === 'donut'
        ? renderDonut(projection, marks, width, height)
        : renderPlot(projection, marks, palette, width, height);
  }
  const about = element('desc', {}, escapeSvgText(description));
  return image(width, height, title, about + body);
}
