'use no memo';

import { cn } from 'cn';
import {
  getPluginStore,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  span,
  valueOf,
} from 'platejs';
import {
  type ChartProjection,
  type DocumentWorkbookExtraction,
  evaluateBasesQuery,
  evaluateLedgerTable,
  evaluateRelationalWorkspace,
  evaluateWorkbook,
  extractDocumentWorkbook,
  formatFormulaScalar,
  formatRoundedDecimal,
  formatScaledDecimal,
  type FormulaScalar,
  isDecimalValue,
  isFormulaError,
  type LedgerEvaluation,
  type LedgerTableNodeLike,
  parseBasesQuerySpec,
  projectChartView,
  type RelationalWorkspaceInput,
  scalarToScaled,
  type WorkbookEvaluation,
} from 'platejs/database/records';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import {
  TableCellPlugin,
  TablePlugin,
  TableRowPlugin,
  tableCell,
} from 'platejs/table';
import * as React from 'react';

import {
  type RecordsExportTable,
  BaseRecordsQueryPlugin,
  chartProjectionToTable,
  projectRecordsExportTable,
  resolveRecordsChartConfig,
} from './records-plugin';
import {
  TableCellElementStatic,
  TableElementStatic,
  TableRowElementStatic,
} from './table-shell';

export type StaticDocumentWorkbook = Readonly<{
  evaluation: WorkbookEvaluation;
  extraction: DocumentWorkbookExtraction;
}>;

const STATIC_WORKBOOK_CACHE = new WeakMap<
  readonly unknown[],
  StaticDocumentWorkbook | null
>();

export function readStaticWorkbook(
  children: readonly unknown[]
): StaticDocumentWorkbook | null {
  const cached = STATIC_WORKBOOK_CACHE.get(children);
  if (cached !== undefined) return cached;
  const extraction = extractDocumentWorkbook(children);
  const workbook =
    extraction.sheets.length >= 1
      ? {
          evaluation: evaluateWorkbook({ sheets: extraction.sheets }),
          extraction,
        }
      : null;
  STATIC_WORKBOOK_CACHE.set(children, workbook);
  return workbook;
}

function readStaticLedger(
  children: readonly unknown[],
  table: LedgerTableNodeLike
): Readonly<{ evaluation: LedgerEvaluation; sheetName: string | null }> {
  const workbook = readStaticWorkbook(children);
  const sheetId = workbook?.extraction.sheetIdByTableNode.get(table);
  const sheetEvaluation = sheetId
    ? workbook?.evaluation.sheets[sheetId]
    : undefined;
  if (workbook && sheetId && sheetEvaluation) {
    return {
      evaluation: sheetEvaluation,
      sheetName:
        workbook.extraction.sheets.length > 1
          ? (workbook.extraction.sheetNameById[sheetId] ?? sheetId)
          : null,
    };
  }
  return { evaluation: evaluateLedgerTable(table), sheetName: null };
}

export function LedgerTableStatic(props: EditorElementProps) {
  let canonicalTable: NodeJSON = props.element;
  if (props.path && props.path.length > 0) {
    let children: readonly NodeJSON[] = valueOf(props.editor).children;
    let found: NodeJSON | undefined;
    for (const idx of props.path) {
      found = children[idx];
      if (!found) break;
      children = isElementNode(found) ? found.children : [];
    }
    if (found && isElementNode(found)) canonicalTable = found;
  }
  const { evaluation, sheetName } = readStaticLedger(
    valueOf(props.editor).children,
    canonicalTable
  );
  const hasSummaries =
    evaluation.formulaCount > 0 ||
    evaluation.summaries.some((s) => s.sum !== null);

  return (
    <TableElementStatic {...props}>
      {props.children}
      {(hasSummaries || sheetName) && evaluation.colCount > 0 && (
        <tr
          className="border-t border-border bg-muted/40 text-xs text-muted-foreground"
          data-ledger-summary-row="true"
        >
          {evaluation.summaries.map((summary, idx) => (
            <td
              key={summary.col}
              className="border-e border-border px-3 py-1.5 font-mono last:border-e-0"
            >
              {idx === 0 && sheetName && (
                <span
                  className="me-2 rounded bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground"
                  data-ledger-sheet={sheetName}
                >
                  {sheetName}
                </span>
              )}
              {summary.sum
                ? `SUM ${formatRoundedDecimal(summary.sum.value, 2)}`
                : idx === 0
                  ? 'Total'
                  : ''}
            </td>
          ))}
        </tr>
      )}
    </TableElementStatic>
  );
}

export function LedgerTableCellStatic(props: EditorElementProps) {
  const { editor, path } = props;
  let cellKey: NodeKey | undefined;
  for (const [key, at] of editor.doc.nodes(span(0, editor.doc.size()))) {
    const p = editor.doc.path(at)?.path;
    if (p && p.length === path.length && p.every((n, i) => n === path[i])) {
      cellKey = key;
      break;
    }
  }
  const info = cellKey ? tableCell(editor, cellKey) : null;
  let tableNode: NodeJSON | undefined;
  if (path.length >= 2) {
    let children: readonly NodeJSON[] = valueOf(editor).children;
    for (const idx of path.slice(0, -2)) {
      tableNode = children[idx];
      if (!tableNode) break;
      children = isElementNode(tableNode) ? tableNode.children : [];
    }
  }
  const evaluation =
    tableNode && isElementNode(tableNode) && tableNode.type === TablePlugin.key
      ? readStaticLedger(valueOf(editor).children, tableNode).evaluation
      : null;
  const cellResult =
    evaluation && info
      ? evaluation.cellByCoord.get(`${info.row}:${info.col}`)
      : undefined;

  if (!cellResult?.isFormula) {
    return <TableCellElementStatic {...props} />;
  }

  return (
    <TableCellElementStatic {...props}>
      <span
        className="font-mono font-medium"
        data-ledger-error={cellResult.error ?? undefined}
        data-ledger-result={cellResult.display}
        title={cellResult.formula}
      >
        {cellResult.display}
      </span>
    </TableCellElementStatic>
  );
}

// Mid-luminance hues that keep contrast on both light and dark surfaces.
export const RECORDS_CHART_PALETTE = [
  '#3b82f6',
  '#8b5cf6',
  '#10b981',
  '#f59e0b',
  '#f43f5e',
  '#06b6d4',
  '#84cc16',
  '#f97316',
] as const;

const MICRO = BigInt(1_000_000);
const DECIMAL_SCALE = 1_000_000_000_000;

// Exact BigInt ratio so values like 10^25 and 10^25 + 1 never collapse.
const ratioOf = (numerator: bigint, denominator: bigint) =>
  denominator === BigInt(0)
    ? 0
    : Number((numerator * MICRO) / denominator) / 1e6;

const coord = (n: number) => (Number.isFinite(n) ? Number(n.toFixed(2)) : 0);

const NICE_AXIS_STEPS: ReadonlyArray<readonly [number, number]> = [
  [1, 4],
  [1.2, 4],
  [1.5, 3],
  [1.6, 4],
  [2, 4],
  [2.5, 5],
  [3, 3],
  [4, 4],
  [5, 5],
  [6, 3],
  [8, 4],
  [10, 5],
];

const niceAxisScale = (
  value: number,
  headroomRatio = 0.96
): readonly [number, number] => {
  if (!Number.isFinite(value) || value <= 0) return [1, 4];
  const base = 10 ** Math.floor(Math.log10(value));
  const norm = value / base;
  const idx = NICE_AXIS_STEPS.findIndex(([step]) => norm <= step);
  const picked = idx === -1 ? NICE_AXIS_STEPS.length - 1 : idx;
  const [step, ticks] = NICE_AXIS_STEPS[picked];
  const ceiling = step * base;
  if (value > ceiling * headroomRatio) {
    const next = NICE_AXIS_STEPS[picked + 1];
    return next ? [next[0] * base, next[1]] : [12 * base, 4];
  }
  return [ceiling, ticks];
};

const trimDecimals = (value: number) => Number(value.toFixed(1)).toString();

const formatAxisTick = (
  scaled: bigint,
  format?: 'currency' | 'number'
): string => {
  const prefix = format === 'currency' ? '$' : '';
  const decimal = formatScaledDecimal(scaled);
  const num = Number(decimal);
  if (Number.isFinite(num)) {
    const sign = num < 0 ? '-' : '';
    const abs = Math.abs(num);
    if (abs >= 1_000_000) return `${sign}${prefix}${trimDecimals(abs / 1e6)}M`;
    if (abs >= 1000) return `${sign}${prefix}${trimDecimals(abs / 1e3)}k`;
  }
  const rounded = formatRoundedDecimal(decimal, 2);
  if (!prefix) return rounded;
  return rounded.startsWith('-')
    ? `-${prefix}${rounded.slice(1)}`
    : `${prefix}${rounded}`;
};

const formatCalloutValue = (
  scaled: bigint,
  format?: 'currency' | 'number'
): string => {
  const rounded = formatRoundedDecimal(formatScaledDecimal(scaled), 2);
  if (format !== 'currency') return rounded;
  const neg = rounded.startsWith('-');
  const raw = neg ? rounded.slice(1) : rounded;
  const [intPart, fracPart] = raw.split('.');
  const grouped = intPart.replaceAll(/\B(?=(\d{3})+(?!\d))/gu, ',');
  const sign = neg ? '-' : '';
  return fracPart !== undefined
    ? `${sign}$${grouped}.${fracPart}`
    : `${sign}$${grouped}`;
};

/**
 * Declarative, server-safe SVG for a chart projection. Pass `onSelectIndex`
 * to make each mark focusable and report hover or focus.
 */
export function RecordsChartSvg({
  activeIndex,
  className,
  format,
  height = 260,
  highlightLabel,
  onSelectIndex,
  projection,
  title,
  width = 640,
}: {
  projection: ChartProjection;
  activeIndex?: number | null;
  className?: string;
  format?: 'currency' | 'number';
  height?: number;
  highlightLabel?: string;
  title?: string;
  width?: number;
  onSelectIndex?: (index: number | null) => void;
}) {
  const label =
    title ??
    `${projection.chartType} chart of ${projection.yField ?? projection.agg} by ${projection.xField}`;
  const entries = projection.buckets
    .map((bucket, index) => ({
      bucket,
      index,
      scaled: scalarToScaled(bucket.value) ?? BigInt(0),
    }))
    .filter((entry) => !isFormulaError(entry.bucket.value));
  const hasActive = activeIndex !== undefined && activeIndex !== null;
  const interactive = onSelectIndex !== undefined;
  const primarySeriesColor = `var(--records-chart-accent, ${RECORDS_CHART_PALETTE[0]})`;
  const markProps = (index: number, text: string) => ({
    'aria-label': text,
    className: cn(
      'transition-opacity outline-none focus-visible:stroke-foreground focus-visible:stroke-2',
      interactive && 'cursor-pointer'
    ),
    'data-chart-index': index,
    opacity: hasActive && activeIndex !== index ? 0.45 : 1,
    ...(interactive
      ? {
          onBlur: () => onSelectIndex(null),
          onFocus: () => onSelectIndex(index),
          onMouseEnter: () => onSelectIndex(index),
          onMouseLeave: () => onSelectIndex(null),
          role: 'button',
          tabIndex: 0,
        }
      : {}),
  });

  const isStackedDonut = projection.chartType === 'donut' && width < 440;
  const donutLegendRows = Math.min(entries.length, 8);
  const svgHeight = isStackedDonut
    ? 176 + Math.max(1, donutLegendRows) * 20 + 12
    : height;

  let body: React.ReactNode;
  if (entries.length === 0) {
    body = (
      <text
        fill="currentColor"
        fontSize={13}
        textAnchor="middle"
        x={width / 2}
        y={height / 2}
      >
        No chart data
      </text>
    );
  } else if (projection.chartType === 'donut') {
    const positive = entries.filter((entry) => entry.scaled > BigInt(0));
    const total = positive.reduce(
      (acc, entry) => acc + entry.scaled,
      BigInt(0)
    );
    const donutDiameter = isStackedDonut ? 160 : height;
    const cx = coord(isStackedDonut ? width / 2 : donutDiameter / 2);
    const cy = coord(donutDiameter / 2);
    const outer = donutDiameter / 2 - 12;
    const inner = outer * 0.6;
    const ring = outer - inner;
    let angle = -Math.PI / 2;
    body = (
      <>
        {positive.length === 0 || total === BigInt(0) ? (
          <circle
            cx={cx}
            cy={cy}
            fill="none"
            r={coord((outer + inner) / 2)}
            stroke="currentColor"
            strokeOpacity={0.2}
            strokeWidth={coord(ring)}
          />
        ) : positive.length === 1 ? (
          <circle
            cx={cx}
            cy={cy}
            fill="none"
            r={coord((outer + inner) / 2)}
            stroke={RECORDS_CHART_PALETTE[positive[0].index % 8]}
            strokeWidth={coord(ring)}
            {...markProps(
              positive[0].index,
              `${positive[0].bucket.label}: ${positive[0].bucket.display}`
            )}
          />
        ) : (
          positive.map((entry) => {
            const frac = ratioOf(entry.scaled, total);
            const sweep = frac * Math.PI * 2;
            const end = angle + sweep;
            const x1 = coord(cx + outer * Math.cos(angle));
            const y1 = coord(cy + outer * Math.sin(angle));
            const x2 = coord(cx + outer * Math.cos(end));
            const y2 = coord(cy + outer * Math.sin(end));
            const collapsedArc =
              Math.abs(x1 - x2) < 0.02 && Math.abs(y1 - y2) < 0.02;
            const startAngle = angle;
            angle = end;
            if (frac >= 0.9999 || (sweep > Math.PI && collapsedArc)) {
              return (
                <circle
                  key={entry.bucket.key}
                  cx={cx}
                  cy={cy}
                  fill="none"
                  r={coord((outer + inner) / 2)}
                  stroke={RECORDS_CHART_PALETTE[entry.index % 8]}
                  strokeWidth={coord(ring)}
                  {...markProps(
                    entry.index,
                    `${entry.bucket.label}: ${entry.bucket.display}`
                  )}
                />
              );
            }
            if (collapsedArc) return null;
            const large = sweep > Math.PI ? 1 : 0;
            const p = (r: number, a: number) =>
              `${coord(cx + r * Math.cos(a))} ${coord(cy + r * Math.sin(a))}`;
            const d = `M ${p(outer, startAngle)} A ${coord(outer)} ${coord(outer)} 0 ${large} 1 ${p(outer, end)} L ${p(inner, end)} A ${coord(inner)} ${coord(inner)} 0 ${large} 0 ${p(inner, startAngle)} Z`;
            return (
              <path
                key={entry.bucket.key}
                d={d}
                fill={RECORDS_CHART_PALETTE[entry.index % 8]}
                stroke="var(--background, #fff)"
                strokeWidth={1.5}
                {...markProps(
                  entry.index,
                  `${entry.bucket.label}: ${entry.bucket.display}`
                )}
              />
            );
          })
        )}
        {projection.totalValue && (
          <text
            className="tabular-nums"
            fill="currentColor"
            fontSize={16}
            fontWeight={600}
            textAnchor="middle"
            x={cx}
            y={cy + 5}
          >
            {format
              ? formatCalloutValue(
                  scalarToScaled(projection.totalValue) ?? BigInt(0),
                  format
                )
              : formatRoundedDecimal(projection.totalValue.value, 2)}
          </text>
        )}
        <g fill="currentColor" fontSize={12}>
          {entries.slice(0, 8).map((entry, row) => (
            <g
              key={entry.bucket.key}
              transform={
                isStackedDonut
                  ? `translate(16 ${coord(184 + row * 20)})`
                  : `translate(${coord(height + 16)} ${coord(28 + row * 24)})`
              }
            >
              <rect
                fill={RECORDS_CHART_PALETTE[entry.index % 8]}
                height={10}
                rx={2}
                width={10}
                y={-9}
              />
              <text className="tabular-nums" x={16}>
                {entry.bucket.label.slice(0, 24)} ·{' '}
                {format
                  ? formatCalloutValue(entry.scaled, format)
                  : entry.bucket.display}
                {entry.bucket.sharePercent === null
                  ? ''
                  : ` (${entry.bucket.sharePercent}%)`}
              </text>
            </g>
          ))}
        </g>
      </>
    );
  } else if (projection.chartType === 'bar' && projection.horizontal) {
    const padLeft = 104;
    const padRight = 24;
    const padTop = 16;
    const padBottom = 32;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;
    let min = BigInt(0);
    let max = BigInt(0);
    for (const entry of entries) {
      if (entry.scaled < min) min = entry.scaled;
      if (entry.scaled > max) max = entry.scaled;
    }
    if (max === min) max = min + BigInt(1_000_000_000_000);
    const rangeSpan = max - min;
    const xOf = (scaled: bigint) =>
      padLeft + ratioOf(scaled - min, rangeSpan) * plotW;
    const zeroX = coord(xOf(BigInt(0)));
    const step = plotH / entries.length;
    const barH = coord(Math.max(8, Math.min(32, step * 0.62)));
    const axisLabel = (scaled: bigint) =>
      format
        ? formatAxisTick(scaled, format)
        : formatRoundedDecimal(formatScaledDecimal(scaled), 2);
    body = (
      <>
        <line
          stroke="currentColor"
          strokeOpacity={0.35}
          x1={zeroX}
          x2={zeroX}
          y1={padTop}
          y2={padTop + plotH}
        />
        <line
          stroke="currentColor"
          strokeOpacity={0.12}
          x1={padLeft}
          x2={padLeft + plotW}
          y1={padTop + plotH}
          y2={padTop + plotH}
        />
        <g fill="currentColor" fontSize={11} opacity={0.7}>
          <text
            className="tabular-nums"
            textAnchor="start"
            x={padLeft}
            y={height - 10}
          >
            {axisLabel(min)}
          </text>
          <text
            className="tabular-nums"
            textAnchor="end"
            x={padLeft + plotW}
            y={height - 10}
          >
            {axisLabel(max)}
          </text>
        </g>
        {entries.map((entry, i) => {
          const cy = coord(padTop + step * i + step / 2);
          const valueX = coord(xOf(entry.scaled));
          return (
            <React.Fragment key={entry.bucket.key}>
              <text
                fill="currentColor"
                fontSize={11}
                opacity={0.75}
                textAnchor="end"
                x={padLeft - 8}
                y={coord(cy + 4)}
              >
                {entry.bucket.label.length > 14
                  ? `${entry.bucket.label.slice(0, 13)}…`
                  : entry.bucket.label}
              </text>
              <rect
                fill={primarySeriesColor}
                height={barH}
                rx={3}
                width={Math.max(1, coord(Math.abs(valueX - zeroX)))}
                x={Math.min(valueX, zeroX)}
                y={coord(cy - barH / 2)}
                {...markProps(
                  entry.index,
                  `${entry.bucket.label}: ${entry.bucket.display}`
                )}
              />
            </React.Fragment>
          );
        })}
      </>
    );
  } else {
    const padLeft = 52;
    const padRight = 16;
    const padTop = highlightLabel ? 20 : 16;
    const padBottom = 36;
    const plotW = width - padLeft - padRight;
    const plotH = height - padTop - padBottom;
    let min = BigInt(0);
    let max = BigInt(0);
    for (const entry of entries) {
      if (entry.scaled < min) min = entry.scaled;
      if (entry.scaled > max) max = entry.scaled;
    }
    // All-zero data still gets a 0..1 domain instead of dividing by zero.
    if (max === min) max = min + BigInt(DECIMAL_SCALE);
    const maxNum = Number(max) / DECIMAL_SCALE;
    const minNum = Number(min) / DECIMAL_SCALE;
    let tickCount = 4;
    if (max > BigInt(0) && Number.isFinite(maxNum) && maxNum <= 1e14) {
      const [scaledMax, ticks] = niceAxisScale(
        maxNum,
        highlightLabel ? 0.88 : 0.96
      );
      max = BigInt(Math.round(scaledMax * DECIMAL_SCALE));
      tickCount = ticks;
    }
    if (
      min < BigInt(0) &&
      Number.isFinite(minNum) &&
      Math.abs(minNum) <= 1e14
    ) {
      const [scaledMin] = niceAxisScale(Math.abs(minNum));
      min = -BigInt(Math.round(scaledMin * DECIMAL_SCALE));
    }
    const rangeSpan = max - min;
    const yOf = (scaled: bigint) =>
      padTop + ratioOf(max - scaled, rangeSpan) * plotH;
    const zeroY = coord(yOf(BigInt(0)));
    const step = plotW / entries.length;
    const xOf = (i: number) => coord(padLeft + step * i + step / 2);
    const barW = coord(Math.max(6, Math.min(44, step * 0.62)));
    const axisLabels =
      min === BigInt(0) && max > BigInt(0)
        ? Array.from({ length: tickCount + 1 }, (_, i) => {
            const scaled = (max * BigInt(tickCount - i)) / BigInt(tickCount);
            return { scaled, y: coord(yOf(scaled)) };
          })
        : [
            { scaled: max, y: padTop },
            ...(min < BigInt(0) && max > BigInt(0)
              ? [{ scaled: BigInt(0), y: zeroY }]
              : []),
            { scaled: min, y: padTop + plotH },
          ];
    body = (
      <>
        {axisLabels.map((tick) => (
          <line
            key={`grid-${tick.y}`}
            stroke="currentColor"
            strokeOpacity={tick.scaled === BigInt(0) ? 0.3 : 0.1}
            x1={padLeft}
            x2={padLeft + plotW}
            y1={tick.y}
            y2={tick.y}
          />
        ))}
        <g fill="currentColor" fontSize={11} textAnchor="end">
          {axisLabels.map((tick) => (
            <text
              key={`tick-${tick.y}`}
              className="tabular-nums"
              opacity={0.7}
              x={padLeft - 8}
              y={coord(tick.y + 4)}
            >
              {formatAxisTick(tick.scaled, format)}
            </text>
          ))}
        </g>
        {projection.chartType === 'line' ? (
          <>
            <polyline
              fill="none"
              points={entries
                .map((entry, i) => `${xOf(i)},${coord(yOf(entry.scaled))}`)
                .join(' ')}
              stroke={primarySeriesColor}
              strokeLinejoin="round"
              strokeWidth={2.5}
            />
            {entries.map((entry, i) => (
              <circle
                key={entry.bucket.key}
                cx={xOf(i)}
                cy={coord(yOf(entry.scaled))}
                fill={primarySeriesColor}
                r={activeIndex === entry.index ? 6 : 4}
                stroke="var(--background, #fff)"
                strokeWidth={1.5}
                {...markProps(
                  entry.index,
                  `${entry.bucket.label}: ${entry.bucket.display}`
                )}
              />
            ))}
          </>
        ) : (
          entries.map((entry, i) => {
            const valueY = coord(yOf(entry.scaled));
            const isHighlightedBar =
              !highlightLabel || entry.bucket.label === highlightLabel;
            const showCallout =
              Boolean(highlightLabel) && entry.bucket.label === highlightLabel;
            return (
              <React.Fragment key={entry.bucket.key}>
                <rect
                  fill={isHighlightedBar ? primarySeriesColor : 'currentColor'}
                  fillOpacity={isHighlightedBar ? 1 : 0.16}
                  height={Math.max(1, coord(Math.abs(valueY - zeroY)))}
                  rx={3}
                  width={barW}
                  x={coord(xOf(i) - barW / 2)}
                  y={Math.min(valueY, zeroY)}
                  {...markProps(
                    entry.index,
                    `${entry.bucket.label}: ${entry.bucket.display}`
                  )}
                />
                {showCallout && (
                  <text
                    className="tabular-nums"
                    fill="currentColor"
                    fontSize={11}
                    fontWeight={600}
                    textAnchor="middle"
                    x={xOf(i)}
                    y={coord(Math.min(valueY, zeroY) - 6)}
                  >
                    {formatCalloutValue(entry.scaled, format)}
                  </text>
                )}
              </React.Fragment>
            );
          })
        )}
        <g fill="currentColor" fontSize={11} textAnchor="middle">
          {entries.map((entry, i) => {
            const isHighlightedLabel =
              Boolean(highlightLabel) && entry.bucket.label === highlightLabel;
            const maxChars = Math.max(6, Math.min(14, Math.floor(step / 6.5)));
            return (
              <text
                key={entry.bucket.key}
                fontWeight={isHighlightedLabel ? 600 : undefined}
                opacity={isHighlightedLabel ? 1 : 0.72}
                x={xOf(i)}
                y={height - 12}
              >
                {entry.bucket.label.length > maxChars
                  ? `${entry.bucket.label.slice(0, maxChars - 1)}…`
                  : entry.bucket.label}
              </text>
            );
          })}
        </g>
      </>
    );
  }

  return (
    <svg
      aria-label={label}
      className={cn('h-auto w-full text-foreground', className)}
      data-records-chart-svg={projection.chartType}
      fontFamily="ui-sans-serif, system-ui, sans-serif"
      role={interactive ? 'group' : 'img'}
      viewBox={`0 0 ${width} ${svgHeight}`}
    >
      <title>{label}</title>
      <desc>
        {projection.buckets.length} buckets aggregated with {projection.agg}
        {projection.cumulative ? ', cumulative' : ''}
      </desc>
      {body}
    </svg>
  );
}

/** Semantic table for a records export grid; numeric columns align end. */
export function RecordsDataTable({
  className,
  onScroll,
  scrollRef,
  table,
}: {
  table: RecordsExportTable;
  className?: string;
  onScroll?: React.UIEventHandler<HTMLDivElement>;
  scrollRef?: React.Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={scrollRef}
      className={cn('overflow-x-auto', className)}
      onScroll={onScroll}
    >
      <table
        className="w-full border-collapse text-left text-xs"
        data-records-data-table="true"
      >
        <caption className="sr-only">{table.caption}</caption>
        <thead>
          <tr className="border-b border-border bg-muted/40">
            {table.header.map((text, idx) => (
              <th
                // oxlint-disable-next-line react-doctor/no-array-index-as-key -- An export grid is rebuilt whole from its projection; a cell has no identity beyond its position.
                key={idx}
                className={cn(
                  'px-3 py-2 font-medium whitespace-nowrap text-muted-foreground',
                  table.numeric[idx] && 'text-right'
                )}
                scope="col"
              >
                {text}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, rowIdx) => (
            <tr key={rowIdx} className="border-b border-border last:border-b-0">
              {row.map((text, idx) =>
                idx < table.rowHeaderCount ? (
                  <th
                    // oxlint-disable-next-line react-doctor/no-array-index-as-key -- An export grid is rebuilt whole from its projection; a cell has no identity beyond its position.
                    key={idx}
                    className="px-3 py-1.5 font-medium text-foreground"
                    scope="row"
                  >
                    {text}
                  </th>
                ) : (
                  <td
                    // oxlint-disable-next-line react-doctor/no-array-index-as-key -- An export grid is rebuilt whole from its projection; a cell has no identity beyond its position.
                    key={idx}
                    className={cn(
                      'px-3 py-1.5 text-foreground',
                      table.numeric[idx] && 'text-right font-mono tabular-nums'
                    )}
                  >
                    {text}
                  </td>
                )
              )}
            </tr>
          ))}
        </tbody>
        {table.footer && (
          <tfoot>
            <tr
              className="border-t border-border bg-muted/40 font-medium"
              data-records-total-row="true"
            >
              {table.footer.map((text, idx) => (
                <td
                  // oxlint-disable-next-line react-doctor/no-array-index-as-key -- An export grid is rebuilt whole from its projection; a cell has no identity beyond its position.
                  key={idx}
                  className={cn(
                    'px-3 py-1.5 text-foreground',
                    table.numeric[idx] && 'text-right font-mono tabular-nums'
                  )}
                >
                  {text}
                </td>
              ))}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}

function formatStaticSummaryLabel(summaryRef: string): string {
  const upper = summaryRef.trim().toUpperCase();
  if (upper === 'AVERAGE' || upper === 'MEAN') return 'AVG';
  if (
    upper === 'SUM' ||
    upper === 'AVG' ||
    upper === 'MIN' ||
    upper === 'MAX' ||
    upper === 'COUNT'
  ) {
    return upper;
  }
  return summaryRef.trim();
}

export function RecordsQueryStatic(props: EditorElementProps) {
  const store = getPluginStore(props.editor, BaseRecordsQueryPlugin);
  const records = store.get('records') ?? [];
  const currentRecord = store.get('currentRecord') ?? null;
  const parsed = parseBasesQuerySpec(
    typeof props.element.source === 'string' ? props.element.source : ''
  );
  const result = evaluateBasesQuery(parsed.spec, records, {
    currentRecord,
  });
  const hasVisibleSummary = result.columns.some((col) =>
    Object.hasOwn(result.summaries, col)
  );
  const viewType = result.view.type;
  const chartConfig =
    viewType === 'chart'
      ? resolveRecordsChartConfig(
          result.view,
          result.projectionRows ?? result.rows
        )
      : null;
  const chartProjection = chartConfig
    ? projectChartView(result.projectionRows ?? result.rows, chartConfig)
    : null;
  const viewTable =
    viewType === 'pivot' ||
    viewType === 'timeline' ||
    viewType === 'calendar' ||
    viewType === 'gallery'
      ? projectRecordsExportTable(result)
      : null;

  return (
    <EditorElement
      {...props}
      data-editor-html-records-query-source={props.element.source ?? ''}
      data-editor-records-query="true"
      className="my-4 overflow-x-auto rounded-lg border border-border bg-card"
    >
      <div
        className="border-b border-border bg-muted/40 px-3 py-1.5 text-xs font-medium"
        data-records-query-view={viewType}
      >
        {result.view.name} ({result.rows.length})
      </div>
      {chartProjection ? (
        <div className="flex flex-col gap-3 p-3">
          <RecordsChartSvg
            projection={chartProjection}
            title={result.view.name}
          />
          <RecordsDataTable
            table={chartProjectionToTable(
              chartProjection,
              result.columnLabels,
              result.view.name
            )}
          />
        </div>
      ) : viewTable ? (
        <RecordsDataTable table={viewTable} />
      ) : (
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border bg-muted/20">
              {result.columns.map((col) => (
                <th key={col} className="px-3 py-2 font-medium">
                  {Object.hasOwn(result.columnLabels, col)
                    ? result.columnLabels[col]
                    : col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {result.rows.map((row) => (
              <tr
                key={row.id}
                className="border-b border-border last:border-b-0"
              >
                {result.columns.map((col) => (
                  <td key={col} className="px-3 py-2 font-mono">
                    {formatFormulaScalar(
                      Object.hasOwn(row.values, col)
                        ? (row.values[col] ?? null)
                        : null
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          {hasVisibleSummary && (
            <tfoot>
              <tr
                className="border-t border-border bg-muted/40 font-mono font-medium"
                data-records-summary-row="true"
              >
                {result.columns.map((col, idx) => {
                  const summaryVal = Object.hasOwn(result.summaries, col)
                    ? result.summaries[col]
                    : undefined;
                  const summaryRef =
                    result.view.summaries &&
                    Object.hasOwn(result.view.summaries, col)
                      ? result.view.summaries[col]
                      : undefined;
                  const formatted =
                    summaryVal !== undefined
                      ? (isDecimalValue(summaryVal)
                          ? formatRoundedDecimal(summaryVal.value, 2)
                          : formatFormulaScalar(summaryVal)) || '-'
                      : '';
                  return (
                    <td key={col} className="px-3 py-1.5">
                      {summaryVal !== undefined
                        ? `${summaryRef ? `${formatStaticSummaryLabel(summaryRef)} ` : ''}${formatted}`
                        : idx === 0
                          ? 'Summary'
                          : ''}
                    </td>
                  );
                })}
              </tr>
            </tfoot>
          )}
        </table>
      )}
      {props.children}
    </EditorElement>
  );
}

function formatStaticRelationalValue(value: FormulaScalar): string {
  if (isDecimalValue(value) && value.value.includes('.')) {
    return formatRoundedDecimal(value.value, 2);
  }
  return formatFormulaScalar(value);
}

export function RelationalWorkspaceStatic({
  activeTableId,
  className,
  workspace,
}: {
  activeTableId?: string;
  className?: string;
  workspace: RelationalWorkspaceInput;
}) {
  const evaluation = evaluateRelationalWorkspace(workspace);
  const labels = new Map(
    Object.values(evaluation.tables).map((table) => {
      const primary = table.primaryColumn ?? table.columns[0]?.id ?? '';
      return [
        table.id,
        new Map(
          table.rows.map((row) => [
            row.id,
            formatFormulaScalar(
              Object.hasOwn(row.values, primary)
                ? (row.values[primary] ?? null)
                : null
            ) || row.id,
          ])
        ),
      ] as const;
    })
  );
  const readLabels = (tableId: string, ids: readonly string[]) =>
    ids.map((id) => labels.get(tableId)?.get(id) ?? id).join(', ');
  const tables = Object.values(evaluation.tables).filter(
    (table) => !activeTableId || table.id === activeTableId
  );

  return (
    <div
      className={className}
      data-relational-issues={
        evaluation.cycles.length + evaluation.orphanLinks.length || undefined
      }
      data-relational-workspace-static="true"
    >
      {tables.map((table) => {
        const backlinkColumns = table.backlinkColumns.filter(
          (backlink) =>
            !table.columns.some((col) => col.id === backlink.columnId)
        );
        return (
          <table
            key={table.id}
            className="my-4 w-full border-collapse text-left text-xs"
            data-relational-table={table.id}
          >
            <caption className="px-3 py-1.5 text-left font-medium">
              {table.name} ({table.rows.length})
            </caption>
            <thead>
              <tr className="border-b border-border bg-muted/40">
                {table.columns.map((col) => (
                  <th key={col.id} className="px-3 py-2 font-medium">
                    {col.name}
                  </th>
                ))}
                {backlinkColumns.map((backlink) => (
                  <th key={backlink.columnId} className="px-3 py-2 font-medium">
                    {evaluation.tables[backlink.sourceTableId]?.name ??
                      backlink.columnId}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row) => (
                <tr key={row.id} className="border-b border-border">
                  {table.columns.map((col) => (
                    <td
                      key={col.id}
                      className="px-3 py-2"
                      data-relational-cell={col.id}
                    >
                      {col.kind === 'relation'
                        ? readLabels(col.targetTable, row.links[col.id] ?? [])
                        : formatStaticRelationalValue(
                            Object.hasOwn(row.values, col.id)
                              ? (row.values[col.id] ?? null)
                              : null
                          )}
                      {col.kind === 'rollup' && (
                        <span className="ms-1.5 text-[9px] text-muted-foreground uppercase">
                          {col.agg}
                        </span>
                      )}
                    </td>
                  ))}
                  {backlinkColumns.map((backlink) => (
                    <td
                      key={backlink.columnId}
                      className="px-3 py-2"
                      data-relational-cell={backlink.columnId}
                    >
                      {readLabels(
                        backlink.sourceTableId,
                        row.backlinks[backlink.columnId] ?? []
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );
      })}
    </div>
  );
}

export const RecordsStaticKit = [
  TablePlugin.configure({ component: LedgerTableStatic }),
  TableRowPlugin.configure({ component: TableRowElementStatic }),
  TableCellPlugin.configure({ component: LedgerTableCellStatic }),
  BaseRecordsQueryPlugin.configure({ component: RecordsQueryStatic }),
];
