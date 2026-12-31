import {
  compareNaturalCodeUnits,
  createAccumulator,
  finalizeAccumulator,
  mergeAccumulator,
  pushToAccumulator,
  type AggregateAccumulator,
} from './aggregation';
import type {
  BasesChartConfig,
  BasesChartType,
  BasesEvaluatedRow,
} from './bases-types';
import { readProjectedRowField } from './projection';
import {
  addScaled,
  formatFormulaScalar,
  formatScaledDecimal,
  isDecimalValue,
  isFormulaError,
  scalarToScaled,
  type DecimalValue,
  type FormulaScalar,
  type LedgerSummaryKind,
} from './scalars';

const HARD_MAX_CHART_BUCKETS = 50;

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

/**
 * Projects rows into an exact-decimal 1D Bar, Line (with optional cumulative
 * running sum), or Donut chart model bounded by `HARD_MAX_CHART_BUCKETS`.
 */
export function projectChartView(
  rows: readonly BasesEvaluatedRow[],
  config: BasesChartConfig
): ChartProjection {
  const diagnostics: string[] = [];
  const rawMaxBuckets = config.maxBuckets;
  const maxBuckets = Math.max(
    1,
    Math.min(
      HARD_MAX_CHART_BUCKETS,
      typeof rawMaxBuckets === 'number' && Number.isFinite(rawMaxBuckets)
        ? Math.trunc(rawMaxBuckets)
        : HARD_MAX_CHART_BUCKETS
    )
  );
  const { agg } = config;
  const { chartType } = config;
  const { xField } = config;
  const yField = config.yField ?? null;
  const cumulative = chartType === 'line' && config.cumulative === true;
  const horizontal = chartType === 'bar' && config.horizontal === true;

  const bucketAcc = new Map<string, AggregateAccumulator>();
  let budgetExceeded = false;

  for (const row of rows) {
    const label =
      formatFormulaScalar(readProjectedRowField(row, xField)) ||
      'Uncategorized';
    let acc = bucketAcc.get(label);
    if (!acc) {
      if (bucketAcc.size >= maxBuckets) {
        if (!budgetExceeded) {
          budgetExceeded = true;
          diagnostics.push(`Chart capped at ${maxBuckets} distinct buckets`);
        }
        continue;
      }
      acc = createAccumulator();
      bucketAcc.set(label, acc);
    }
    const val = yField ? readProjectedRowField(row, yField) : null;
    pushToAccumulator(acc, val);
  }

  const sortedKeys = [...bucketAcc.keys()].sort(compareNaturalCodeUnits);
  const overallAcc = createAccumulator();
  const rawBuckets: Array<{
    count: number;
    key: string;
    label: string;
    numericCount: number;
    scaled: bigint | null;
    value: FormulaScalar;
  }> = [];

  let runningSum = 0n;
  let runningBudgetExceeded = false;

  for (const key of sortedKeys) {
    const acc = bucketAcc.get(key);
    if (!acc) continue;
    const finalized = finalizeAccumulator(acc, agg);
    let val = finalized.value;
    let scaled = scalarToScaled(val);

    if (cumulative && scaled !== null) {
      if (runningBudgetExceeded) {
        val = { error: '#BUDGET!' };
        scaled = null;
      } else {
        try {
          runningSum = addScaled(runningSum, scaled);
          scaled = runningSum;
          val = { kind: 'decimal', value: formatScaledDecimal(runningSum) };
        } catch {
          runningBudgetExceeded = true;
          val = { error: '#BUDGET!' };
          scaled = null;
        }
      }
    }

    if (chartType === 'donut' && scaled !== null && scaled < 0n) {
      diagnostics.push(
        `Excluded negative bucket "${key}" (${formatScaledDecimal(scaled)}) from donut chart`
      );
      continue;
    }

    mergeAccumulator(overallAcc, acc);
    rawBuckets.push({
      count: finalized.count,
      key,
      label: key,
      numericCount: finalized.numericCount,
      scaled,
      value: val,
    });
  }

  let minScaled: bigint | null = null;
  let maxScaled: bigint | null = null;
  let additiveSumScaled = 0n;
  let additiveSumValid = true;
  let numericBucketCount = 0;

  for (const b of rawBuckets) {
    if (b.scaled === null) continue;
    numericBucketCount += 1;
    if (minScaled === null || b.scaled < minScaled) minScaled = b.scaled;
    if (maxScaled === null || b.scaled > maxScaled) maxScaled = b.scaled;
    if (additiveSumValid) {
      try {
        additiveSumScaled = addScaled(additiveSumScaled, b.scaled);
      } catch {
        additiveSumValid = false;
      }
    }
  }

  const isAdditiveShare = !cumulative && (agg === 'sum' || agg === 'count');

  const buckets: ChartBucket[] = rawBuckets.map((b) => {
    let sharePercent: number | null = null;
    if (
      isAdditiveShare &&
      b.scaled !== null &&
      additiveSumValid &&
      additiveSumScaled > 0n &&
      b.scaled >= 0n
    ) {
      const bps = Number((b.scaled * 10_000n) / additiveSumScaled);
      sharePercent = Number((bps / 100).toFixed(2));
    }
    return {
      count: b.count,
      display: formatFormulaScalar(b.value),
      key: b.key,
      label: b.label,
      numericCount: b.numericCount,
      sharePercent,
      value: b.value,
    };
  });

  let totalValue: DecimalValue | null = null;
  if (!cumulative && numericBucketCount > 0) {
    if (agg === 'sum' || agg === 'count') {
      if (additiveSumValid) {
        totalValue = {
          kind: 'decimal',
          value: formatScaledDecimal(additiveSumScaled),
        };
      }
    } else {
      const overallFinal = finalizeAccumulator(overallAcc, agg);
      if (isDecimalValue(overallFinal.value)) {
        totalValue = overallFinal.value;
      }
    }
  }

  return {
    agg,
    buckets,
    budgetExceeded,
    chartType,
    cumulative,
    diagnostics,
    horizontal,
    maxValue:
      maxScaled !== null
        ? { kind: 'decimal', value: formatScaledDecimal(maxScaled) }
        : null,
    minValue:
      minScaled !== null
        ? { kind: 'decimal', value: formatScaledDecimal(minScaled) }
        : null,
    totalValue,
    xField,
    yField,
  };
}

const DEFAULT_SVG_PALETTE = [
  '#2563eb',
  '#0d9488',
  '#d97706',
  '#7c3aed',
  '#e11d48',
  '#0284c7',
  '#65a30d',
  '#ea580c',
] as const;

function sanitizeXmlText(input: string): string {
  let clean = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (
      code <= 0x08 ||
      code === 0x0b ||
      code === 0x0c ||
      (code >= 0x0e && code <= 0x1f) ||
      code === 0x7f
    ) {
      continue;
    }
    clean += input[i];
  }
  return clean
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function bigIntRatio(numerator: bigint, denominator: bigint): number {
  if (denominator === 0n) return 0;
  // Scale to 10^6 fixed precision in BigInt so huge values like 10^25 vs 10^25+1 stay exact.
  const MICRO = 1_000_000n;
  const scaled = (numerator * MICRO) / denominator;
  return Number(scaled) / 1_000_000;
}

function fmtCoord(n: number): string {
  if (!Number.isFinite(n)) return '0.00';
  return n.toFixed(2);
}

/**
 * Emits a deterministic, XSS-safe, responsive standalone SVG string using pure
 * SVG presentation attributes (compatible with `Content-Security-Policy:
 * default-src 'none'; sandbox` and zero `<script>` or `on*` handlers).
 */
export function renderChartSvg(
  projection: ChartProjection,
  options?: ChartSvgOptions
): string {
  const rawWidth =
    typeof options?.width === 'number' && Number.isFinite(options.width)
      ? Math.trunc(options.width)
      : 640;
  const rawHeight =
    typeof options?.height === 'number' && Number.isFinite(options.height)
      ? Math.trunc(options.height)
      : 320;
  const width = Math.max(240, Math.min(1600, rawWidth));
  const height = Math.max(180, Math.min(1200, rawHeight));
  const palette =
    options?.palette && options.palette.length > 0
      ? options.palette
      : DEFAULT_SVG_PALETTE;
  const title = sanitizeXmlText(
    options?.title ??
      `${projection.chartType.toUpperCase()} chart of ${projection.yField ?? projection.agg} by ${projection.xField}`
  );
  const description = sanitizeXmlText(
    options?.description ??
      `${projection.buckets.length} bucket(s) aggregated with ${projection.agg}`
  );

  const numericEntries = projection.buckets
    .map((b, idx) => ({
      bucket: b,
      color: palette[idx % palette.length],
      scaled: scalarToScaled(b.value) ?? 0n,
    }))
    .filter((entry) => !isFormulaError(entry.bucket.value));

  const header = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${title}"><title>${title}</title><desc>${description}</desc>`;

  if (numericEntries.length === 0) {
    return `${header}<rect x="0" y="0" width="${width}" height="${height}" fill="none" /><text x="${fmtCoord(width / 2)}" y="${fmtCoord(height / 2)}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="13" fill="#64748b">No chart data</text></svg>`;
  }

  if (projection.chartType === 'donut') {
    const positive = numericEntries.filter((e) => e.scaled > 0n);
    const total = positive.reduce((acc, e) => acc + e.scaled, 0n);
    const cx = width * 0.36;
    const cy = height * 0.5;
    const outerR = Math.min(cx - 24, cy - 24);
    const innerR = outerR * 0.58;
    const parts: string[] = [header];

    if (positive.length === 0 || total === 0n) {
      parts.push(
        `<circle cx="${fmtCoord(cx)}" cy="${fmtCoord(cy)}" r="${fmtCoord((outerR + innerR) / 2)}" fill="none" stroke="#cbd5e1" stroke-width="${fmtCoord(outerR - innerR)}" />`
      );
    } else if (positive.length === 1) {
      parts.push(
        `<circle cx="${fmtCoord(cx)}" cy="${fmtCoord(cy)}" r="${fmtCoord((outerR + innerR) / 2)}" fill="none" stroke="${sanitizeXmlText(positive[0].color)}" stroke-width="${fmtCoord(outerR - innerR)}" />`
      );
    } else {
      let angle = -Math.PI / 2;
      for (const entry of positive) {
        const frac = bigIntRatio(entry.scaled, total);
        const sweep = frac * Math.PI * 2;
        const endAngle = angle + sweep;
        const x1 = cx + outerR * Math.cos(angle);
        const y1 = cy + outerR * Math.sin(angle);
        const x2 = cx + outerR * Math.cos(endAngle);
        const y2 = cy + outerR * Math.sin(endAngle);
        const collapsedArc =
          Math.abs(x1 - x2) < 0.02 && Math.abs(y1 - y2) < 0.02;
        if (frac >= 0.9999 || (sweep > Math.PI && collapsedArc)) {
          parts.push(
            `<circle cx="${fmtCoord(cx)}" cy="${fmtCoord(cy)}" r="${fmtCoord((outerR + innerR) / 2)}" fill="none" stroke="${sanitizeXmlText(entry.color)}" stroke-width="${fmtCoord(outerR - innerR)}"><title>${sanitizeXmlText(entry.bucket.label)}: ${sanitizeXmlText(entry.bucket.display)}</title></circle>`
          );
        } else if (sweep > 0 && !collapsedArc) {
          const largeArc = sweep > Math.PI ? 1 : 0;
          const ix1 = cx + innerR * Math.cos(endAngle);
          const iy1 = cy + innerR * Math.sin(endAngle);
          const ix2 = cx + innerR * Math.cos(angle);
          const iy2 = cy + innerR * Math.sin(angle);
          const d = `M ${fmtCoord(x1)} ${fmtCoord(y1)} A ${fmtCoord(outerR)} ${fmtCoord(outerR)} 0 ${largeArc} 1 ${fmtCoord(x2)} ${fmtCoord(y2)} L ${fmtCoord(ix1)} ${fmtCoord(iy1)} A ${fmtCoord(innerR)} ${fmtCoord(innerR)} 0 ${largeArc} 0 ${fmtCoord(ix2)} ${fmtCoord(iy2)} Z`;
          parts.push(
            `<path d="${d}" fill="${sanitizeXmlText(entry.color)}"><title>${sanitizeXmlText(entry.bucket.label)}: ${sanitizeXmlText(entry.bucket.display)}</title></path>`
          );
        }
        angle = endAngle;
      }
    }

    if (projection.totalValue) {
      parts.push(
        `<text x="${fmtCoord(cx)}" y="${fmtCoord(cy + 4)}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="14" font-weight="600" fill="#0f172a">${sanitizeXmlText(projection.totalValue.value)}</text>`
      );
    }

    const legendX = Math.max(cx + outerR + 28, width * 0.64);
    const maxLegend = Math.min(numericEntries.length, 8);
    for (let i = 0; i < maxLegend; i += 1) {
      const entry = numericEntries[i];
      const ly = 36 + i * 24;
      const pct =
        entry.bucket.sharePercent !== null
          ? ` (${entry.bucket.sharePercent}%)`
          : '';
      parts.push(
        `<rect x="${fmtCoord(legendX)}" y="${fmtCoord(ly - 9)}" width="10" height="10" rx="2" fill="${sanitizeXmlText(entry.color)}" />`
      );
      parts.push(
        `<text x="${fmtCoord(legendX + 16)}" y="${fmtCoord(ly)}" font-family="system-ui, sans-serif" font-size="11" fill="#334155">${sanitizeXmlText(entry.bucket.label.slice(0, 18))}: ${sanitizeXmlText(entry.bucket.display)}${sanitizeXmlText(pct)}</text>`
      );
    }
    parts.push('</svg>');
    return parts.join('');
  }

  if (projection.chartType === 'bar' && projection.horizontal) {
    const hPadLeft = 96;
    const hPadRight = 24;
    const hPadTop = 20;
    const hPadBottom = 36;
    const hPlotW = Math.max(100, width - hPadLeft - hPadRight);
    const hPlotH = Math.max(80, height - hPadTop - hPadBottom);

    let hMin = 0n;
    let hMax = 0n;
    for (const e of numericEntries) {
      if (e.scaled < hMin) hMin = e.scaled;
      if (e.scaled > hMax) hMax = e.scaled;
    }
    const hSpan = hMax - hMin;
    const xForScaled = (s: bigint): number => {
      if (hSpan === 0n) return hPadLeft + hPlotW / 2;
      const ratio = bigIntRatio(s - hMin, hSpan);
      return hPadLeft + ratio * hPlotW;
    };
    const zeroX = xForScaled(0n);
    const hParts: string[] = [header];
    hParts.push(
      `<line x1="${fmtCoord(zeroX)}" y1="${hPadTop}" x2="${fmtCoord(zeroX)}" y2="${hPadTop + hPlotH}" stroke="#94a3b8" stroke-width="1" />`
    );
    hParts.push(
      `<line x1="${hPadLeft}" y1="${hPadTop + hPlotH}" x2="${hPadLeft + hPlotW}" y2="${hPadTop + hPlotH}" stroke="#cbd5e1" stroke-width="1" />`
    );
    hParts.push(
      `<text x="${hPadLeft}" y="${hPadTop + hPlotH + 16}" text-anchor="start" font-family="system-ui, sans-serif" font-size="10" fill="#64748b">${sanitizeXmlText(formatScaledDecimal(hMin))}</text>`
    );
    hParts.push(
      `<text x="${hPadLeft + hPlotW}" y="${hPadTop + hPlotH + 16}" text-anchor="end" font-family="system-ui, sans-serif" font-size="10" fill="#64748b">${sanitizeXmlText(formatScaledDecimal(hMax))}</text>`
    );
    const rowStep = hPlotH / numericEntries.length;
    const barH = Math.max(8, Math.min(32, rowStep * 0.68));
    for (let i = 0; i < numericEntries.length; i += 1) {
      const entry = numericEntries[i];
      const cy = hPadTop + rowStep * i + rowStep / 2;
      const valX = xForScaled(entry.scaled);
      const rectX = Math.min(valX, zeroX);
      const rectW = Math.max(1, Math.abs(valX - zeroX));
      hParts.push(
        `<rect x="${fmtCoord(rectX)}" y="${fmtCoord(cy - barH / 2)}" width="${fmtCoord(rectW)}" height="${fmtCoord(barH)}" rx="3" fill="${sanitizeXmlText(entry.color)}"><title>${sanitizeXmlText(entry.bucket.label)}: ${sanitizeXmlText(entry.bucket.display)}</title></rect>`
      );
      hParts.push(
        `<text x="${hPadLeft - 8}" y="${fmtCoord(cy + 4)}" text-anchor="end" font-family="system-ui, sans-serif" font-size="10" fill="#475569">${sanitizeXmlText(entry.bucket.label.slice(0, 14))}</text>`
      );
    }
    hParts.push('</svg>');
    return hParts.join('');
  }

  // Bar & Line chart layout with exact BigInt domain scaling.
  const padLeft = 56;
  const padRight = 20;
  const padTop = 24;
  const padBottom = 46;
  const plotW = Math.max(100, width - padLeft - padRight);
  const plotH = Math.max(80, height - padTop - padBottom);

  let domainMin = 0n;
  let domainMax = 0n;
  for (const e of numericEntries) {
    if (e.scaled < domainMin) domainMin = e.scaled;
    if (e.scaled > domainMax) domainMax = e.scaled;
  }
  const span = domainMax - domainMin;
  const yForScaled = (s: bigint): number => {
    if (span === 0n) return padTop + plotH / 2;
    const ratio = bigIntRatio(domainMax - s, span);
    return padTop + ratio * plotH;
  };
  const zeroY = yForScaled(0n);

  const parts: string[] = [header];
  // Baseline & gridlines
  parts.push(
    `<line x1="${padLeft}" y1="${fmtCoord(zeroY)}" x2="${padLeft + plotW}" y2="${fmtCoord(zeroY)}" stroke="#94a3b8" stroke-width="1" />`
  );
  parts.push(
    `<line x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${padTop + plotH}" stroke="#cbd5e1" stroke-width="1" />`
  );
  parts.push(
    `<text x="${padLeft - 6}" y="${padTop + 4}" text-anchor="end" font-family="system-ui, sans-serif" font-size="10" fill="#64748b">${sanitizeXmlText(formatScaledDecimal(domainMax))}</text>`
  );
  parts.push(
    `<text x="${padLeft - 6}" y="${padTop + plotH}" text-anchor="end" font-family="system-ui, sans-serif" font-size="10" fill="#64748b">${sanitizeXmlText(formatScaledDecimal(domainMin))}</text>`
  );

  const step = plotW / numericEntries.length;

  if (projection.chartType === 'line') {
    const coords = numericEntries.map((entry, i) => ({
      entry,
      x: padLeft + step * i + step / 2,
      y: yForScaled(entry.scaled),
    }));
    const pointStr = coords
      .map((pt) => `${fmtCoord(pt.x)},${fmtCoord(pt.y)}`)
      .join(' ');
    parts.push(
      `<polyline fill="none" stroke="${sanitizeXmlText(palette[0])}" stroke-width="2.5" points="${pointStr}" />`
    );
    for (const pt of coords) {
      parts.push(
        `<circle cx="${fmtCoord(pt.x)}" cy="${fmtCoord(pt.y)}" r="4" fill="${sanitizeXmlText(palette[0])}"><title>${sanitizeXmlText(pt.entry.bucket.label)}: ${sanitizeXmlText(pt.entry.bucket.display)}</title></circle>`
      );
      parts.push(
        `<text x="${fmtCoord(pt.x)}" y="${padTop + plotH + 18}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="10" fill="#475569">${sanitizeXmlText(pt.entry.bucket.label.slice(0, 12))}</text>`
      );
    }
  } else {
    const barW = Math.max(8, Math.min(48, step * 0.68));
    for (let i = 0; i < numericEntries.length; i += 1) {
      const entry = numericEntries[i];
      const cx = padLeft + step * i + step / 2;
      const valY = yForScaled(entry.scaled);
      const rectY = Math.min(valY, zeroY);
      const rectH = Math.max(1, Math.abs(valY - zeroY));
      parts.push(
        `<rect x="${fmtCoord(cx - barW / 2)}" y="${fmtCoord(rectY)}" width="${fmtCoord(barW)}" height="${fmtCoord(rectH)}" rx="3" fill="${sanitizeXmlText(entry.color)}"><title>${sanitizeXmlText(entry.bucket.label)}: ${sanitizeXmlText(entry.bucket.display)}</title></rect>`
      );
      parts.push(
        `<text x="${fmtCoord(cx)}" y="${padTop + plotH + 18}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="10" fill="#475569">${sanitizeXmlText(entry.bucket.label.slice(0, 12))}</text>`
      );
    }
  }

  parts.push('</svg>');
  return parts.join('');
}
