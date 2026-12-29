import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  getNodeAt,
  getPlainText,
  isElementNode,
  MAIN_ROOT_KEY,
  type RootKey,
} from '../../core';
import { decideInterchangeUrl as decideUrl } from '../../interchange/url-policy';
import { isValidBookmarkSlug } from '../../page-chrome';
import type {
  DocxBlock,
  DocxDecodeContext,
  DocxEncodeContext,
  DocxImportBlockProps,
  DocxMarkDecodeContext,
  DocxMarkEncodeContext,
  DocxPropertyDecodeContext,
  DocxPropertyEncodeContext,
  DocxTableCell,
  DocxTableRow,
  DocxTabStop,
  PluginFormatRegistry,
  PluginFormatSchemaView,
} from './docxMappingTypes.internal';
import { isRecord, readNamedRootChildren } from './plateAdapter.internal';
import { fromDocxCellBorders, toDocxCellBorders } from './tableBorders';
import { defined } from './units';

export type StandardDocxMappingEntry = Readonly<{
  decode?: (ctx: never) => unknown;
  dropped?: string;
  encode?: (ctx: never) => unknown;
  mark?: string;
  node?: string;
  property?: string;
}>;

const BOOL_MARKS = new Set([
  'bold',
  'code',
  'highlight',
  'italic',
  'kbd',
  'strikethrough',
  'underline',
]);
const STR_MARKS = new Set(['backgroundColor', 'color']);
const MEDIA_LINKS = new Set(['audio', 'file', 'mediaEmbed', 'video']);
const ROW_TYPES = new Set(['table-row', 'tableRow', 'tr']);
const ALIGNS = new Set(['center', 'end', 'justify', 'left', 'right', 'start']);
const FONT_SCALE: Record<string, number> = { em: 12, pt: 1, px: 0.75, rem: 12 };
const OFF_SCALE: Record<string, number> = {
  cm: 96 / 2.54,
  in: 96,
  mm: 96 / 25.4,
  pt: 1 / 0.75,
};
const LIST_KEYS = [
  'listType',
  'listStyle',
  'listId',
  'listRestart',
  'listLevels',
  'checked',
] as const;

const isPosNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;
const isPosInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const isNonBlank = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0;
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isNonZero = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v !== 0;
const isTabStop = (i: unknown): i is DocxTabStop =>
  isRecord(i) &&
  (i.alignment === 'left' ||
    i.alignment === 'center' ||
    i.alignment === 'right') &&
  isPosNum(i.positionPx);
const nonBlankStr = (v: unknown) => (isNonBlank(v) ? v : undefined);
const strOrEmpty = (v: unknown) => (typeof v === 'string' ? v : '');
const clampHeadingLevel = (v: unknown, fallback?: number) => {
  const n = Number(v);
  if (Number.isFinite(n) && n >= 1 && n <= 6) return Math.floor(n);
  return fallback !== undefined && Number.isFinite(n)
    ? Math.min(6, Math.max(1, Math.floor(n)))
    : fallback;
};

const parseFontSizePt = (raw: string): number | undefined => {
  const m = /^(\d+(?:\.\d+)?)\s*(pt|px|rem|em)?$/.exec(
    raw.trim().toLowerCase()
  );
  const num = m ? Number.parseFloat(m[1]) : Number.NaN;
  if (!Number.isFinite(num) || num <= 0) return undefined;
  const scale = m?.[2] ? FONT_SCALE[m[2]] : 1;
  return scale === 1 ? num : Math.round(num * scale * 100) / 100;
};
const resolveOffsetPx = (offset: unknown, unit: unknown) =>
  (isPosNum(offset) ? offset : 24) *
  (typeof unit === 'string' && unit in OFF_SCALE ? OFF_SCALE[unit] : 1);
const isExactStep = (px: number, off: number) =>
  off > 0 &&
  Math.round(px / off) >= 1 &&
  Math.abs(px / off - Math.round(px / off)) <= 0.02;
const clampLevel = (level: number, max: unknown) =>
  isPosInt(level) ? (isPosInt(max) ? Math.min(level, max) : level) : undefined;

const propMap = <K extends keyof DocxImportBlockProps>(
  property: string,
  docxKey: K,
  decodeGuard: (v: unknown) => boolean,
  encodeGuard: (v: unknown) => boolean = decodeGuard
): StandardDocxMappingEntry => ({
  decode: ({ props }: DocxPropertyDecodeContext) =>
    decodeGuard(props[docxKey]) ? props[docxKey] : undefined,
  encode: ({ value }: DocxPropertyEncodeContext) =>
    encodeGuard(value) ? { [docxKey]: value } : null,
  property,
});

let staticMappingsCache:
  | Record<string, readonly StandardDocxMappingEntry[]>
  | undefined;

const getStaticMappings = (): Record<
  string,
  readonly StandardDocxMappingEntry[]
> =>
  (staticMappingsCache ??= {
    board: [{ encode: () => null }],
    bookmark: [propMap('bookmark', 'bookmark', isValidBookmarkSlug)],
    date: [
      {
        encode: ({ node }: DocxEncodeContext) => ({
          kind: 'text',
          text: strOrEmpty(node.value),
        }),
      },
    ],
    details: [
      {
        encode: ({ encodeBlocks }: DocxEncodeContext) => ({
          children: encodeBlocks(),
          kind: 'group',
        }),
      },
    ],
    fontFamily: [
      {
        encode: ({ value }: DocxMarkEncodeContext) =>
          isNonBlank(value) ? { fontFamily: value } : null,
      },
    ],
    fontSize: [
      {
        encode: ({ value }: DocxMarkEncodeContext) => {
          const pt =
            typeof value === 'string' ? parseFontSizePt(value) : undefined;
          return pt === undefined ? null : { fontSizePt: pt };
        },
      },
    ],
    indent: [
      {
        decode: ({
          pluginState,
          props,
        }: DocxPropertyDecodeContext<'indent'>) => {
          if (props.list) {
            return clampLevel(props.list.indent, pluginState.indentMax);
          }
          if (!isPosNum(props.indentPx)) return undefined;
          const off = resolveOffsetPx(pluginState.offset, pluginState.unit);
          return isExactStep(props.indentPx, off)
            ? clampLevel(
                Math.round(props.indentPx / off),
                pluginState.indentMax
              )
            : undefined;
        },
        encode: ({
          node,
          pluginState,
          value,
        }: DocxPropertyEncodeContext<'indent'>) => {
          if (!isPosInt(value) || isPosNum(node.indentStart)) return null;
          const off = resolveOffsetPx(pluginState.offset, pluginState.unit);
          return off > 0 ? { indentPx: value * off } : null;
        },
        property: 'indent',
      },
      {
        decode: ({
          pluginState,
          props,
        }: DocxPropertyDecodeContext<'indentStart'>) => {
          if (props.list || !isPosNum(props.indentPx)) return undefined;
          const off = resolveOffsetPx(pluginState.offset, pluginState.unit);
          if (isExactStep(props.indentPx, off)) return undefined;
          return isPosInt(pluginState.indentMax) && off > 0
            ? Math.min(props.indentPx, pluginState.indentMax * off)
            : props.indentPx;
        },
        encode: ({ value }: DocxPropertyEncodeContext<'indentStart'>) =>
          isPosNum(value) ? { indentPx: value } : null,
        property: 'indentStart',
      },
      propMap('indentEnd', 'indentEndPx', isPosNum),
      {
        decode: ({ props }: DocxPropertyDecodeContext<'firstLineIndent'>) =>
          !props.list && isNonZero(props.firstLineIndentPx)
            ? props.firstLineIndentPx
            : undefined,
        encode: ({
          node,
          value,
        }: DocxPropertyEncodeContext<'firstLineIndent'>) =>
          !node.listType && isNonZero(value)
            ? { firstLineIndentPx: value }
            : null,
        property: 'firstLineIndent',
      },
      {
        decode: ({ props }: DocxPropertyDecodeContext<'tabStops'>) => {
          const stops = Array.isArray(props.tabStops)
            ? props.tabStops
                .filter(isTabStop)
                .map(({ alignment, positionPx }) => ({ alignment, positionPx }))
                .sort((a, b) => a.positionPx - b.positionPx)
            : [];
          return stops.length > 0 ? stops : undefined;
        },
        encode: ({ value }: DocxPropertyEncodeContext<'tabStops'>) =>
          Array.isArray(value) && value.length > 0 && value.every(isTabStop)
            ? { tabStops: value }
            : null,
        property: 'tabStops',
      },
    ],
    lineHeight: [
      propMap('lineHeight', 'lineHeight', (v) => isPosNum(v) && v <= 10),
      propMap(
        'spaceBefore',
        'spaceBeforePx',
        (v) =>
          typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000
      ),
      propMap(
        'spaceAfter',
        'spaceAfterPx',
        (v) =>
          typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000
      ),
    ],
    list: LIST_KEYS.map((property) => ({
      decode: ({ props }: { props: DocxImportBlockProps }) =>
        props.list?.[property],
      property,
    })),
    lock: [
      {
        dropped: 'Block lock settings are not exported to Word documents.',
        property: 'locked',
      },
    ],
    pageFlow: [
      propMap('keepWithNext', 'keepNext', isBool),
      propMap('keepLinesTogether', 'keepLines', isBool),
      propMap('pageBreakBefore', 'pageBreakBefore', isBool, (v) => v === true),
      propMap('pageBreakAfter', 'pageBreakAfter', isBool, (v) => v === true),
      propMap('widowControl', 'widowControl', (v) => v === false, isBool),
    ],
    reference: [
      {
        encode: ({ node }: DocxEncodeContext) => ({
          kind: 'text',
          text:
            strOrEmpty(node.alias) ||
            strOrEmpty(node.label) ||
            strOrEmpty(node.ref),
        }),
      },
    ],
    script: [
      {
        decode: ({ value }: DocxMarkDecodeContext<'script'>) => value,
        encode: ({ value }: DocxMarkEncodeContext) =>
          value === 'sub' || value === 'sup' ? { script: value } : null,
        mark: 'script',
      },
    ],
    textAlign: [
      propMap(
        'textAlign',
        'align',
        (v) => typeof v === 'string' && ALIGNS.has(v)
      ),
    ],
    upload: [{ encode: () => null }],
  });

const textCell = (text: string, bold = false): DocxTableCell => ({
  children: [
    {
      children: [
        defined({
          kind: 'text',
          marks: bold ? { bold: true } : undefined,
          text,
        }),
      ],
      kind: 'paragraph',
    },
  ],
});
const footnoteRefOf = (node: Record<string, unknown>) =>
  strOrEmpty(node.ref) || strOrEmpty(node.footnoteId);

const decodeTable = (
  { decodeBlocks, node, registry }: DocxDecodeContext<'table'>,
  type: string
) => {
  if (node.rows.length === 0) return undefined;
  const rowType = registry.type('tableRow') ?? 'tableRow';
  const cellType = registry.type('tableCell') ?? 'tableCell';
  return defined({
    children: node.rows.map((row) =>
      defined({
        children: row.cells.map((cell) =>
          defined({
            backgroundColor: isNonBlank(cell.backgroundColor)
              ? cell.backgroundColor.trim()
              : undefined,
            borders: fromDocxCellBorders(cell.borders),
            children: decodeBlocks(cell.children),
            colSpan:
              cell.colSpan && cell.colSpan > 1 ? cell.colSpan : undefined,
            header: row.header || cell.header ? true : undefined,
            rowSpan:
              cell.rowSpan && cell.rowSpan > 1 ? cell.rowSpan : undefined,
            type: cellType,
            verticalAlign:
              cell.verticalAlign === 'center'
                ? 'middle'
                : cell.verticalAlign === 'bottom'
                  ? 'bottom'
                  : undefined,
          })
        ),
        height: isPosNum(row.minHeightPx) ? row.minHeightPx : undefined,
        keepLinesTogether: row.cantSplit ? true : undefined,
        type: rowType,
      })
    ),
    columnWidths:
      node.columnWidthsPx?.length && node.columnWidthsPx.every(isPosNum)
        ? [...node.columnWidthsPx]
        : undefined,
    marginLeft: isPosNum(node.marginLeftPx) ? node.marginLeftPx : undefined,
    stickyHeader: node.rows[0]?.header === true ? true : undefined,
    type,
  });
};

const encodeTable = ({ encodeBlocks, node }: DocxEncodeContext) => {
  const encodedRows: Array<{
    cantSplit?: boolean;
    cells: DocxTableCell[];
    minHeightPx?: number;
  }> = [];
  for (const rowChild of node.children) {
    if (!isElementNode(rowChild) || !ROW_TYPES.has(rowChild.type)) continue;
    const r = rowChild as Record<string, unknown>;
    const cells: DocxTableCell[] = [];
    for (const cellChild of rowChild.children) {
      if (!isElementNode(cellChild)) continue;
      const c = cellChild as Record<string, unknown>;
      const verticalAlign: DocxTableCell['verticalAlign'] =
        c.verticalAlign === 'middle'
          ? 'center'
          : c.verticalAlign === 'bottom' || c.verticalAlign === 'top'
            ? c.verticalAlign
            : undefined;
      cells.push(
        defined({
          backgroundColor: nonBlankStr(c.backgroundColor),
          borders: toDocxCellBorders(c.borders),
          children: encodeBlocks(cellChild.children),
          colSpan: isPosInt(c.colSpan) && c.colSpan > 1 ? c.colSpan : undefined,
          header:
            c.header === true || cellChild.type === 'th' ? true : undefined,
          rowSpan: isPosInt(c.rowSpan) && c.rowSpan > 1 ? c.rowSpan : undefined,
          verticalAlign,
        })
      );
    }
    encodedRows.push(
      defined({
        cantSplit:
          r.keepLinesTogether === true || r.cantSplit === true
            ? true
            : undefined,
        cells,
        minHeightPx: isPosNum(r.height) ? r.height : undefined,
      })
    );
  }
  if (encodedRows.length === 0) return null;
  let headerCount = 0;
  if (node.stickyHeader === true) {
    while (
      headerCount < encodedRows.length &&
      encodedRows[headerCount].cells.length > 0 &&
      encodedRows[headerCount].cells.every((c) => c.header)
    ) {
      headerCount += 1;
    }
    while (
      headerCount > 0 &&
      encodedRows
        .slice(0, headerCount)
        .some((row, ri) =>
          row.cells.some(
            (c) =>
              ri +
                (typeof c.rowSpan === 'number' && c.rowSpan > 1
                  ? Math.floor(c.rowSpan)
                  : 1) >
              headerCount
          )
        )
    ) {
      headerCount -= 1;
    }
  }
  const rawSizes = Array.isArray(node.columnWidths)
    ? (node.columnWidths as unknown[])
    : Array.isArray(node.colSizes)
      ? (node.colSizes as unknown[])
      : undefined;
  return defined({
    columnWidthsPx:
      rawSizes?.length && rawSizes.every(isPosNum) ? rawSizes : undefined,
    kind: 'table' as const,
    marginLeftPx: isPosNum(node.marginLeft) ? node.marginLeft : undefined,
    rows: encodedRows.map<DocxTableRow>((row, i) =>
      i < headerCount ? { ...row, header: true } : row
    ),
  });
};

const resolveTocHeadings = ({
  document,
  key,
  pluginState,
  readPlugin,
  registry,
  root,
}: {
  document: DocumentValue;
  key: (node?: Descendant) => string | undefined;
  pluginState: Readonly<Record<string, unknown>>;
  readPlugin: () => Readonly<Record<string, unknown>> | undefined;
  registry: PluginFormatRegistry;
  root: RootKey;
  schema: PluginFormatSchemaView;
}) => {
  type LiveHeading = {
    key: string;
    level: number;
    path?: readonly number[];
    title: string;
  };
  const rawLive =
    root === MAIN_ROOT_KEY
      ? (
          readPlugin() as { headings?: () => LiveHeading[] } | undefined
        )?.headings?.()
      : undefined;
  if (rawLive !== undefined) {
    return rawLive.map((h) => {
      const target =
        Array.isArray(h.path) && h.path.length > 0
          ? getNodeAt(document.children, h.path)
          : null;
      const rk = target && isElementNode(target) ? key(target) : undefined;
      return rk ? { ...h, key: rk } : h;
    });
  }
  const hType = registry.type('heading') ?? 'heading';
  const sType = registry.type('detailsSummary') ?? 'detailsSummary';
  const headings: Array<{ key: string; level: number; title: string }> = [];
  const visit = (list: readonly Descendant[]) => {
    for (const node of list) {
      if (!isElementNode(node)) continue;
      if (node.type === hType || node.type === sType) {
        const level = clampHeadingLevel(
          (node as Record<string, unknown>).level,
          node.type === hType ? 1 : undefined
        );
        const title = level ? getPlainText(node.children).trim() : '';
        const hKey = title ? key(node) : undefined;
        if (level && title && hKey) headings.push({ key: hKey, level, title });
      }
      if (node.children.length > 0) visit(node.children);
    }
  };
  visit(readNamedRootChildren(document, root) ?? []);
  const filter =
    root === MAIN_ROOT_KEY && typeof pluginState.filterHeadings === 'function'
      ? (pluginState.filterHeadings as (h: typeof headings) => typeof headings)
      : undefined;
  return filter ? filter(headings) : headings;
};

const buildDbTable = (snapshot: unknown) => {
  if (!isRecord(snapshot)) {
    return { columns: [] as string[], rows: [] as string[][] };
  }
  type PropDef = {
    id: string;
    name?: string;
    options?: ReadonlyArray<{ id?: string; name?: string }>;
    type?: string;
  };
  const props = (
    Array.isArray(snapshot.properties) ? snapshot.properties : []
  ).filter(
    (p): p is PropDef =>
      isRecord(p) && typeof p.id === 'string' && p.type !== 'title'
  );
  const fmt = (raw: unknown, prop?: PropDef): string =>
    raw == null
      ? ''
      : typeof raw === 'string'
        ? (prop?.options?.find((o) => o.id === raw)?.name ?? raw)
        : typeof raw === 'number' || typeof raw === 'boolean'
          ? String(raw)
          : Array.isArray(raw)
            ? raw.map((x) => fmt(x, prop)).join(', ')
            : isRecord(raw) && typeof raw.label === 'string'
              ? raw.label
              : JSON.stringify(raw);
  const rawRows = Array.isArray(snapshot.rows)
    ? (snapshot.rows as ReadonlyArray<{
        cells?: Readonly<Record<string, unknown>>;
        title?: string | null;
      }>)
    : [];
  return {
    columns: ['Title', ...props.map((p) => p.name || p.id)],
    rows: rawRows.map((row) => [
      row.title ?? '',
      ...props.map((p) => fmt(row.cells?.[p.id], p)),
    ]),
  };
};

type NodeHandler = (
  type: string,
  elementType: string | null
) => StandardDocxMappingEntry;

const NODE_HANDLERS: Record<string, NodeHandler> = {
  blockquote: (type) => ({
    decode: ({ decodeBlocks, node }: DocxDecodeContext<'blockquote'>) => ({
      children: decodeBlocks(node.children),
      type,
    }),
    encode: ({ encodeBlocks }: DocxEncodeContext) => ({
      children: encodeBlocks(),
      kind: 'blockquote',
    }),
    node: 'blockquote',
  }),
  callout: () => ({
    encode: ({ encodeBlocks, node, report }: DocxEncodeContext) => {
      const children = encodeBlocks();
      const actions = Array.isArray(node.actions)
        ? (node.actions as Array<{ label?: string }>)
        : undefined;
      if (actions?.length) {
        report({
          action: 'replaced',
          code: 'lossy-content',
          feature: 'callout.actions',
          impact: 'lossy',
          message:
            'Word export renders workflow callout actions as plain labels and drops interactive handlers.',
        });
      }
      return defined({
        backgroundColor: strOrEmpty(node.backgroundColor) || undefined,
        children: actions?.length
          ? [
              ...children,
              {
                children: [
                  {
                    kind: 'text',
                    text: `Actions: ${actions.map((a) => `[${a.label ?? ''}]`).join(' ')}`,
                  },
                ],
                kind: 'paragraph',
              },
            ]
          : children,
        icon: strOrEmpty(node.icon) || undefined,
        kind: 'callout',
        variant: strOrEmpty(node.variant) || undefined,
      });
    },
  }),
  codeBlock: (type) => ({
    decode: ({ decodeInlines, node }: DocxDecodeContext<'codeBlock'>) => {
      const ch = decodeInlines(node.children);
      return { children: ch.length > 0 ? ch : [{ text: '' }], type };
    },
    encode: ({ encodeInlines, node }: DocxEncodeContext) =>
      defined({
        children: encodeInlines(),
        codeLanguage: strOrEmpty(node.language) || undefined,
        isCodeBlock: true,
        kind: 'paragraph',
      }),
    node: 'codeBlock',
  }),
  columnGroup: () => ({
    encode: ({ encodeBlocks, node }: DocxEncodeContext) => {
      const cols = node.children.filter((c): c is ElementNode =>
        isElementNode(c)
      );
      if (cols.length === 0) return null;
      const weights = cols.map((c) =>
        isPosNum((c as Record<string, unknown>).width)
          ? ((c as Record<string, unknown>).width as number)
          : 1
      );
      const total = weights.reduce((s, w) => s + w, 0);
      return {
        borders: 'none',
        columnWidthsPx: weights.map((w) =>
          total > 0 ? (w / total) * 624 : 624 / cols.length
        ),
        kind: 'table',
        rows: [
          {
            cells: cols.map((col, i) => ({
              children: encodeBlocks(col.children),
              widthPct:
                total > 0 ? (weights[i] / total) * 100 : 100 / cols.length,
            })),
          },
        ],
      };
    },
  }),
  database: () => ({
    encode: ({ node, pluginState }: DocxEncodeContext) => {
      const dbId = strOrEmpty(node.databaseId);
      const snapshot = dbId
        ? (
            pluginState.exportSnapshots as Record<string, unknown> | undefined
          )?.[dbId]
        : undefined;
      if (!snapshot) {
        return {
          children: [
            {
              children: [{ kind: 'text', text: 'Database' }],
              kind: 'link',
              url: `${strOrEmpty(pluginState.exportBaseUrl)}/${encodeURIComponent(dbId)}`,
            },
          ],
          kind: 'paragraph',
        };
      }
      const t = buildDbTable(snapshot);
      return [
        {
          kind: 'table' as const,
          rows: [
            { cells: t.columns.map((c) => textCell(c, true)), header: true },
            ...t.rows.map((cells) => ({
              cells: cells.map((c) => textCell(c)),
            })),
          ],
        },
      ];
    },
  }),
  detailsSummary: () => ({
    encode: ({ encodeInlines, key, node }: DocxEncodeContext) => {
      const level = clampHeadingLevel(node.level);
      return defined({
        bookmark: level ? key() : undefined,
        children: encodeInlines(),
        kind: 'paragraph',
        style: level ? `Heading${level}` : undefined,
      });
    },
  }),
  footnote: (_, elementType) => ({
    decode: ({ node }: DocxDecodeContext<'footnoteReference'>) => ({
      children: [{ text: '' }],
      ref: node.ref,
      type: elementType ?? 'footnoteReference',
    }),
    encode: ({ node }: DocxEncodeContext) => ({
      kind: 'footnoteReference',
      ref: footnoteRefOf(node),
    }),
    node: 'footnoteReference',
  }),
  footnoteDefinition: (type) => ({
    decode: ({
      decodeBlocks,
      node,
    }: DocxDecodeContext<'footnoteDefinition'>) => ({
      children: decodeBlocks(node.children),
      ref: node.ref,
      type,
    }),
    encode: ({ encodeBlocks, node }: DocxEncodeContext) => ({
      children: encodeBlocks(),
      kind: 'footnoteDefinition',
      ref: footnoteRefOf(node),
    }),
    node: 'footnoteDefinition',
  }),
  heading: (type) => ({
    decode: ({ decodeInlines, node }: DocxDecodeContext<'heading'>) => ({
      children: decodeInlines(node.children),
      level: node.level,
      type,
    }),
    encode: ({ encodeInlines, key, node }: DocxEncodeContext) => {
      const level = clampHeadingLevel(node.level, 1) ?? 1;
      return defined({
        bookmark: key(),
        bookmarkAliases:
          isNonBlank(node.id) && !node.id.startsWith('r')
            ? [`heading-${node.id}`]
            : undefined,
        children: encodeInlines(),
        kind: 'paragraph',
        style: `Heading${level}`,
      });
    },
    node: 'heading',
  }),
  horizontalRule: (type) => ({
    decode: () => ({ children: [{ text: '' }], type }),
    encode: () => ({ kind: 'horizontalRule' }),
    node: 'horizontalRule',
  }),
  image: (type) => ({
    decode: ({ node }: DocxDecodeContext<'blockImage'>) =>
      defined({
        alt: node.alt || undefined,
        children: [{ text: '' }],
        naturalHeight: isPosInt(node.heightPx) ? node.heightPx : undefined,
        naturalWidth: isPosInt(node.widthPx) ? node.widthPx : undefined,
        type,
        url: node.url,
        width: isPosInt(node.widthPx) ? node.widthPx : undefined,
      }),
    encode: ({ encodeInlines, node }: DocxEncodeContext) => {
      const parsedW =
        typeof node.width === 'string' &&
        /^\d+(?:\.\d+)?px$/i.test(node.width.trim())
          ? Number.parseFloat(node.width)
          : undefined;
      const natW = isPosNum(node.naturalWidth) ? node.naturalWidth : undefined;
      const natH = isPosNum(node.naturalHeight)
        ? node.naturalHeight
        : undefined;
      const widthPx = isPosNum(node.width)
        ? node.width
        : parsedW && parsedW > 0
          ? parsedW
          : natW;
      return defined({
        alt: strOrEmpty(node.alt) || undefined,
        caption:
          getPlainText(node.children).length > 0 ? encodeInlines() : undefined,
        heightPx:
          widthPx !== undefined && natW && natH
            ? Math.max(1, Math.round((widthPx / natW) * natH))
            : natH,
        kind: 'blockImage',
        url: strOrEmpty(node.url),
        widthPx,
      });
    },
    node: 'blockImage',
  }),
  link: (type) => ({
    decode: ({
      decodeInlines,
      node,
      pluginState,
      report,
    }: DocxDecodeContext<'link'>) => {
      const children = decodeInlines(node.children);
      if (!node.url) return children;
      const allowed = Array.isArray(pluginState.allowedSchemes)
        ? (pluginState.allowedSchemes as readonly string[])
        : undefined;
      const decision = decideUrl(
        'navigation',
        node.url,
        allowed ? { allowedSchemes: allowed } : undefined
      );
      if (!decision.ok) {
        report({
          action: 'unwrapped',
          code: 'property-dropped',
          feature: 'href',
          impact: 'lossy',
          message: `Refused unsafe DOCX link URL "${node.url}".`,
        });
        return children;
      }
      return { children, type, url: decision.url };
    },
    encode: ({ encodeInlines, node }: DocxEncodeContext) =>
      typeof node.url === 'string' && node.url
        ? { children: encodeInlines(), kind: 'link', url: node.url }
        : { children: encodeInlines(), kind: 'inlineGroup' },
    node: 'link',
  }),
  mention: (type) => ({
    decode: ({ node }: DocxDecodeContext<'mention'>) =>
      node.kind === 'mention' && isNonBlank(node.ref)
        ? defined({
            children: [{ text: '' }],
            label: nonBlankStr(node.label),
            ref: node.ref,
            type,
          })
        : undefined,
    encode: ({ node }: DocxEncodeContext) =>
      defined({
        kind: 'mention',
        label: nonBlankStr(node.label) ?? nonBlankStr(node.value),
        ref: strOrEmpty(node.ref),
      }),
    node: 'mention',
  }),
  page_break: (type) => ({
    decode: () => ({ children: [{ text: '' }], type }),
    encode: () => ({ kind: 'pageBreak' }),
    node: 'pageBreak',
  }),
  paragraph: (type) => ({
    decode: ({ decodeInlines, node }: DocxDecodeContext<'paragraph'>) => ({
      children: decodeInlines(node.children),
      type,
    }),
    encode: ({ encodeInlines }: DocxEncodeContext) => ({
      children: encodeInlines(),
      kind: 'paragraph',
    }),
    node: 'paragraph',
  }),
  table: (type) => ({
    decode: (ctx: DocxDecodeContext<'table'>) => decodeTable(ctx, type),
    encode: encodeTable,
    node: 'table',
  }),
  toc: (type) => ({
    decode: ({ node }: DocxDecodeContext<'toc'>) =>
      node.captionCategory ? undefined : { children: [{ text: '' }], type },
    encode: (ctx: DocxEncodeContext): DocxBlock => {
      const headings = resolveTocHeadings(ctx);
      return {
        children:
          headings.length === 0
            ? [
                {
                  children: [
                    {
                      kind: 'text',
                      placeholder: 'toc',
                      text: 'Create a heading to display the table of contents.',
                    },
                  ],
                  kind: 'paragraph',
                },
              ]
            : headings.map((h) => ({
                children: [
                  {
                    children: [{ kind: 'text', text: h.title }],
                    kind: 'link',
                    url: `#${h.key}`,
                  },
                ],
                indentPx: (h.level - 1) * 24,
                kind: 'paragraph',
              })),
        kind: 'toc',
      };
    },
    node: 'toc',
  }),
};
NODE_HANDLERS.footnoteReference = NODE_HANDLERS.footnote;

export const getStandardDocxMappingsForPlugin = (
  pluginName: string,
  elementType: string | null
): readonly StandardDocxMappingEntry[] => {
  if (BOOL_MARKS.has(pluginName)) {
    return [
      {
        decode: ({ value }: DocxMarkDecodeContext<'bold'>) =>
          value ? true : undefined,
        encode: ({ value }: DocxMarkEncodeContext) =>
          value ? { [pluginName]: true } : null,
        mark: pluginName,
      },
    ];
  }
  if (STR_MARKS.has(pluginName)) {
    return [
      {
        decode: ({ value }: DocxMarkDecodeContext<'color'>) => value,
        encode: ({ value }: DocxMarkEncodeContext) =>
          isNonBlank(value) ? { [pluginName]: value } : null,
        mark: pluginName,
      },
    ];
  }
  const staticMappings = getStaticMappings();
  if (Object.hasOwn(staticMappings, pluginName)) {
    return staticMappings[pluginName];
  }
  if (MEDIA_LINKS.has(pluginName)) {
    return [
      {
        encode: ({ encodeInlines, node }: DocxEncodeContext) => {
          const dest = strOrEmpty(node.sourceUrl) || strOrEmpty(node.url);
          if (!dest) return null;
          const label =
            pluginName === 'file' ? strOrEmpty(node.name) || dest : dest;
          const linkP: DocxBlock = {
            children: [
              {
                children: [{ kind: 'text', text: label }],
                kind: 'link',
                url: dest,
              },
            ],
            kind: 'paragraph',
          };
          return getPlainText(node.children).length > 0
            ? [linkP, { children: encodeInlines(), kind: 'paragraph' }]
            : linkP;
        },
      },
    ];
  }
  const handler = Object.hasOwn(NODE_HANDLERS, pluginName)
    ? NODE_HANDLERS[pluginName]
    : undefined;
  return handler ? [handler(elementType ?? pluginName, elementType)] : [];
};
