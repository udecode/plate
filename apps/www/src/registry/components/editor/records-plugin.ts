import {
  definePlugin,
  type DocumentJSON,
  docxRule,
  htmlRule,
  markdownRule,
  plainTextRule,
  pluginStoreFacet,
  provide,
  schemaContribution,
} from 'platejs';
import {
  type BasesChartConfig,
  type BasesEvalOptions,
  type BasesEvaluatedRow,
  type BasesPivotConfig,
  type BasesQueryResult,
  type BasesViewSpec,
  type ChartProjection,
  evaluateBasesQuery,
  formatFormulaScalar,
  type FormulaScalar,
  isDecimalValue,
  type LedgerSummaryKind,
  parseBasesQuerySpec,
  parseFrontmatterRecord,
  type PivotProjection,
  projectChartView,
  projectPivotView,
  projectTimelineView,
  type WorkspaceFileMeta,
  type WorkspaceRecord,
  type WorkspaceRecordResult,
} from 'platejs/database/records';
import { getMarkdownFrontmatter } from 'platejs/markdown';

type DocxTableRow = Readonly<{
  cells: readonly unknown[];
  header?: boolean;
}>;

export const RECORDS_QUERY_TYPE = 'recordsQuery' as const;

export type RecordsQueryPluginState = Readonly<{
  currentRecord: WorkspaceRecord | null;
  highlightedRecordId?: string | null;
  onRecordsChange?: ((records: readonly WorkspaceRecord[]) => void) | null;
  records: readonly WorkspaceRecord[];
}>;

/**
 * Extracts a typed `WorkspaceRecord` from a Plate `EditorDocumentValue` using
 * Plate's `getMarkdownFrontmatter(document)` and the zero-dep frontmatter parser.
 */
export function parseDocumentFrontmatterRecord(
  document: DocumentJSON,
  options?: Readonly<{
    file?: Partial<WorkspaceFileMeta>;
    id?: string;
  }>
): WorkspaceRecordResult {
  const frontmatter = getMarkdownFrontmatter(document);
  return parseFrontmatterRecord({
    file: options?.file,
    frontmatter: frontmatter ?? null,
    id: options?.id,
  });
}

/**
 * One rendered grid for a records view: what HTML, DOCX, plain text and the
 * static renderer all emit, so every export of a Pivot or Chart shows the
 * same numbers.
 */
export type RecordsExportTable = Readonly<{
  caption: string;
  footer: readonly string[] | null;
  header: readonly string[];
  numeric: readonly boolean[];
  rowHeaderCount: number;
  rows: ReadonlyArray<readonly string[]>;
}>;

const AGG_LABEL: Record<LedgerSummaryKind, string> = {
  avg: 'Avg',
  count: 'Count',
  max: 'Max',
  min: 'Min',
  sum: 'Sum',
};

export function formatRecordsAggLabel(agg: LedgerSummaryKind): string {
  return AGG_LABEL[agg];
}

/** Display label for a view field: its `displayName`, else the bare key. */
export function readRecordsFieldLabel(
  columnLabels: Readonly<Record<string, string>>,
  key: string
): string {
  if (Object.hasOwn(columnLabels, key)) return columnLabels[key] ?? key;
  return key.replace(/^(formula|note)\./, '');
}

function isNumericScalar(value: FormulaScalar): boolean {
  return typeof value === 'number' || isDecimalValue(value);
}

/** Every field the rows carry, in first-seen order, split by value kind. */
export function listRecordsFields(rows: readonly BasesEvaluatedRow[]) {
  const all: string[] = [];
  const numeric = new Set<string>();
  const distinct = new Map<string, Set<string>>();
  for (const row of rows) {
    for (const [key, value] of Object.entries(row.values)) {
      if (!distinct.has(key)) {
        all.push(key);
        distinct.set(key, new Set());
      }
      if (value === null || value === '') continue;
      if (isNumericScalar(value)) numeric.add(key);
      distinct.get(key)?.add(formatFormulaScalar(value));
    }
  }
  const categorical = all.filter((key) => !numeric.has(key));
  // A field that repeats groups rows; a unique title only makes one bar per row.
  const grouping =
    categorical.find(
      (key) => (distinct.get(key)?.size ?? 0) < Math.max(2, rows.length)
    ) ?? categorical[0];
  return {
    all,
    categorical,
    grouping: grouping ?? null,
    numeric: all.filter((key) => numeric.has(key)),
  };
}

/** The view's pivot config, or a grouping inferred from its rows. */
export function resolveRecordsPivotConfig(
  view: BasesViewSpec,
  rows: readonly BasesEvaluatedRow[]
): BasesPivotConfig | null {
  if (view.pivot) return view.pivot;
  const fields = listRecordsFields(rows);
  if (!fields.grouping) return null;
  const valueField = fields.numeric[0];
  return {
    agg: valueField ? 'sum' : 'count',
    rowFields: [fields.grouping],
    ...(valueField ? { valueField } : {}),
  };
}

/** The view's chart config, or a bar chart inferred from its rows. */
export function resolveRecordsChartConfig(
  view: BasesViewSpec,
  rows: readonly BasesEvaluatedRow[]
): BasesChartConfig | null {
  if (view.chart) return view.chart;
  const fields = listRecordsFields(rows);
  if (!fields.grouping) return null;
  const yField = fields.numeric[0];
  return {
    agg: yField ? 'sum' : 'count',
    chartType: 'bar',
    xField: fields.grouping,
    ...(yField ? { yField } : {}),
  };
}

export function pivotProjectionToTable(
  projection: PivotProjection,
  columnLabels: Readonly<Record<string, string>>,
  caption: string
): RecordsExportTable {
  const rowHeaders = projection.rowFields.map((field) =>
    readRecordsFieldLabel(columnLabels, field)
  );
  const valueLabel = projection.valueField
    ? `${AGG_LABEL[projection.agg]} of ${readRecordsFieldLabel(columnLabels, projection.valueField)}`
    : 'Count';
  const colHeaders =
    projection.colFields.length === 0
      ? [valueLabel]
      : projection.colHeaders.map((col) => col.labels.join(' / '));
  const showRowTotals =
    projection.colFields.length > 0 &&
    projection.rows.some((row) => row.total !== null);
  const header = [
    ...rowHeaders,
    ...colHeaders,
    ...(showRowTotals ? ['Total'] : []),
  ];
  const rows = projection.rows.map((row) => [
    ...row.labels,
    ...row.cells.map((cell) => cell?.display ?? ''),
    ...(showRowTotals ? [row.total?.display ?? ''] : []),
  ]);
  const hasColTotals = projection.colTotals.some((total) => total !== null);
  const hasFooter =
    hasColTotals ||
    (projection.grandTotal !== null &&
      (showRowTotals || projection.colFields.length === 0));
  const footer = hasFooter
    ? [
        ...rowHeaders.map((_, idx) => (idx === 0 ? 'Total' : '')),
        ...(projection.colFields.length === 0
          ? [
              projection.colTotals[0]?.display ??
                projection.grandTotal?.display ??
                '',
            ]
          : projection.colHeaders.map(
              (_, idx) => projection.colTotals[idx]?.display ?? ''
            )),
        ...(showRowTotals ? [projection.grandTotal?.display ?? ''] : []),
      ]
    : null;
  return {
    caption: projection.budgetExceeded
      ? `${caption} (pivot exceeds its cell budget)`
      : caption,
    footer,
    header,
    numeric: header.map((_, idx) => idx >= rowHeaders.length),
    rowHeaderCount: rowHeaders.length,
    rows,
  };
}

export function chartProjectionToTable(
  projection: ChartProjection,
  columnLabels: Readonly<Record<string, string>>,
  caption: string
): RecordsExportTable {
  const valueLabel = projection.yField
    ? `${AGG_LABEL[projection.agg]} of ${readRecordsFieldLabel(columnLabels, projection.yField)}`
    : 'Count';
  const header = [
    readRecordsFieldLabel(columnLabels, projection.xField),
    projection.cumulative ? `Running ${valueLabel}` : valueLabel,
    'Share',
  ];
  return {
    caption,
    footer: projection.totalValue
      ? ['Total', projection.totalValue.value, '']
      : null,
    header,
    numeric: [false, true, true],
    rowHeaderCount: 1,
    rows: projection.buckets.map((bucket) => [
      bucket.label,
      bucket.display,
      bucket.sharePercent === null ? '' : `${bucket.sharePercent}%`,
    ]),
  };
}

/**
 * Projects an evaluated query into the grid its view exports: the Pivot
 * matrix with totals, the Chart's buckets, the Timeline's schedule, or the
 * view's columns for every other view type.
 */
export function projectRecordsExportTable(
  result: BasesQueryResult
): RecordsExportTable {
  const { columnLabels, view } = result;
  const rows = result.projectionRows ?? result.rows;
  if (view.type === 'pivot') {
    const config = resolveRecordsPivotConfig(view, rows);
    if (config) {
      return pivotProjectionToTable(
        projectPivotView(rows, config),
        columnLabels,
        view.name
      );
    }
  }
  if (view.type === 'chart') {
    const config = resolveRecordsChartConfig(view, rows);
    if (config) {
      return chartProjectionToTable(
        projectChartView(rows, config),
        columnLabels,
        view.name
      );
    }
  }
  if (view.type === 'timeline') {
    const timeline = projectTimelineView(rows, view.timeline);
    const labelById = new Map(
      timeline.items.map((item) => [item.id, item.label])
    );
    return {
      caption: view.name,
      footer: null,
      header: ['Task', 'Start', 'End', 'Days', 'Depends on', 'Critical'],
      numeric: [false, false, false, true, false, false],
      rowHeaderCount: 1,
      rows: [
        ...timeline.items.map((item) => [
          item.label,
          item.startDate,
          item.endDate,
          item.isMilestone ? 'Milestone' : String(item.durationDays),
          item.dependencies
            .map(
              (dep) =>
                `${labelById.get(dep.targetId) ?? dep.targetId} (${dep.type})`
            )
            .join(', '),
          item.isCritical ? 'Yes' : '',
        ]),
        ...timeline.unscheduled.map((row) => [
          formatFormulaScalar(row.values['file.name'] ?? null) || row.file.name,
          'Unscheduled',
          '',
          '',
          '',
          '',
        ]),
      ],
    };
  }
  return {
    caption: view.name,
    footer: null,
    header: result.columns.map((col) =>
      readRecordsFieldLabel(columnLabels, col)
    ),
    numeric: result.columns.map((col) =>
      result.rows.some((row) => isNumericScalar(row.values[col] ?? null))
    ),
    rowHeaderCount: 0,
    rows: result.rows.map((row) =>
      result.columns.map((col) => formatFormulaScalar(row.values[col] ?? null))
    ),
  };
}

const docxCell = (text: string, header?: boolean) => ({
  children: [
    {
      children: [
        header
          ? { bold: true, kind: 'text' as const, text }
          : { kind: 'text' as const, text },
      ],
      kind: 'paragraph' as const,
    },
  ],
  ...(header ? { header: true } : {}),
});

function evaluateQueryForExport(
  source: string,
  pluginState: RecordsQueryPluginState,
  options?: Pick<BasesEvalOptions, 'viewName'>
) {
  const parsed = parseBasesQuerySpec(source);
  return evaluateBasesQuery(parsed.spec, pluginState.records, {
    currentRecord: pluginState.currentRecord,
    viewName: options?.viewName,
  });
}

/**
 * Server-safe `recordsQuery` void block plugin supporting Obsidian-Bases
 * ```` ```base ```` Markdown round-trip (at priority 10 above `BaseCodeBlockPlugin`)
 * and real-table HTML, DOCX, and plain-text export from `pluginState.records`.
 *
 * Note: Installing this plugin registers a second `code` Markdown decoder, which
 * disables Markdown streaming's single-decoder fast path and falls back to normal parse.
 */
export const BaseRecordsQueryPlugin = definePlugin({
  key: RECORDS_QUERY_TYPE,
  options: {},
  build: ({ options }) => {
    const fallbackState: RecordsQueryPluginState = {
      currentRecord: null,
      highlightedRecordId: null,
      onRecordsChange: null,
      records: [],
      ...(typeof options.initialState === 'object' &&
      options.initialState !== null
        ? options.initialState
        : {}),
    };
    return [
      schemaContribution(
        {
          element: {
            properties: {
              source: { kind: 'string' },
            },
            group: 'block',
            void: true,
          },
        },
        RECORDS_QUERY_TYPE
      ),
      provide(pluginStoreFacet, {
        initialState: (
          opts: Readonly<{ initialState?: Partial<RecordsQueryPluginState> }>
        ): RecordsQueryPluginState => ({
          currentRecord: null as WorkspaceRecord | null,
          highlightedRecordId: null as string | null,
          onRecordsChange: null as
            | ((records: readonly WorkspaceRecord[]) => void)
            | null,
          records: [] as readonly WorkspaceRecord[],
          ...opts?.initialState,
        }),
        key: RECORDS_QUERY_TYPE,
      }),
      docxRule(RECORDS_QUERY_TYPE, {
        encode: ({
          node,
          pluginState,
        }: Readonly<{
          node: Readonly<{ source?: string }>;
          pluginState?: RecordsQueryPluginState;
        }>) => {
          const table = projectRecordsExportTable(
            evaluateQueryForExport(
              node.source ?? '',
              pluginState ?? fallbackState
            )
          );
          if (table.header.length === 0) {
            return {
              children: [{ kind: 'text' as const, text: table.caption }],
              kind: 'paragraph' as const,
            };
          }
          const rows: DocxTableRow[] = [
            { cells: table.header.map((text) => docxCell(text, true)) },
            ...table.rows.map((row) => ({
              cells: row.map((text) => docxCell(text)),
            })),
            ...(table.footer
              ? [{ cells: table.footer.map((text) => docxCell(text, true)) }]
              : []),
          ];
          return { kind: 'table' as const, rows };
        },
      }),
      htmlRule(RECORDS_QUERY_TYPE, {
        decode: ({
          element,
          preserve,
        }: Readonly<{
          element: Readonly<{ getAttribute: (name: string) => string | null }>;
          preserve: (...attrs: string[]) => void;
        }>) => {
          const source = element.getAttribute(
            'data-editor-html-records-query-source'
          );
          if (source === null) return undefined;
          preserve('data-editor-html-records-query-source');
          return {
            children: [{ text: '' }],
            source,
          };
        },
        encode: ({
          content,
          node,
          pluginState,
          preserve,
        }: Readonly<{
          content: unknown;
          node: Readonly<{ source?: unknown }>;
          pluginState: RecordsQueryPluginState;
          preserve: (...keys: string[]) => void;
        }>) => {
          const source = typeof node.source === 'string' ? node.source : '';
          const result = evaluateQueryForExport(source, pluginState);
          const table = projectRecordsExportTable(result);
          const textCells = (cells: readonly string[], tag: 'td' | 'th') =>
            cells.map((text) => ({ children: [{ text }], tag }));
          preserve('source');
          return {
            attributes: {
              'data-editor-html-records-query-source': source,
              'data-editor-records-query': 'true',
              'data-view': result.view.name,
              'data-view-type': result.view.type,
            },
            children: [
              {
                children: [
                  {
                    children: [{ text: table.caption }],
                    tag: 'caption',
                  },
                  {
                    children: [
                      { children: textCells(table.header, 'th'), tag: 'tr' },
                    ],
                    tag: 'thead',
                  },
                  {
                    children: table.rows.map((row) => ({
                      children: row.map((text, idx) => ({
                        children: [{ text }],
                        tag: idx < table.rowHeaderCount ? 'th' : 'td',
                      })),
                      tag: 'tr',
                    })),
                    tag: 'tbody',
                  },
                  ...(table.footer
                    ? [
                        {
                          children: [
                            {
                              children: textCells(table.footer, 'td'),
                              tag: 'tr',
                            },
                          ],
                          tag: 'tfoot',
                        },
                      ]
                    : []),
                ],
                tag: 'table',
              },
              content,
            ],
            tag: 'div',
          };
        },
        match: [
          {
            attributes: { 'data-editor-html-records-query-source': true },
            tag: 'div',
          },
        ],
      }),
      markdownRule(RECORDS_QUERY_TYPE, {
        decode: ({
          node,
        }: Readonly<{ node: Readonly<{ lang?: string; value?: string }> }>) => {
          if (node.lang !== 'base') return undefined;
          return {
            children: [{ text: '' }],
            source: node.value ?? '',
            type: RECORDS_QUERY_TYPE,
          };
        },
        encode: ({
          node,
          preserve,
        }: Readonly<{
          node: Readonly<{ source?: string }>;
          preserve: (...keys: string[]) => void;
        }>) => {
          preserve('source');
          return {
            lang: 'base',
            type: 'code',
            value: node.source ?? '',
          };
        },
        node: 'code',
        priority: 10,
      }),
      plainTextRule(RECORDS_QUERY_TYPE, {
        encode: ({ node }) => {
          const source = typeof node.source === 'string' ? node.source : '';
          const table = projectRecordsExportTable(
            evaluateQueryForExport(source, fallbackState)
          );
          return [
            table.header,
            ...table.rows,
            ...(table.footer ? [table.footer] : []),
          ]
            .map((cells) => cells.join('\t'))
            .join('\n');
        },
      }),
    ];
  },
});

export function createRecordsQueryNode(source: string) {
  return {
    children: [{ text: '' }],
    source,
    type: RECORDS_QUERY_TYPE,
  };
}
