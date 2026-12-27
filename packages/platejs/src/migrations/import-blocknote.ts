import type { Descendant } from '../core/types';
import {
  IMPORT_META,
  acceptsIndent,
  fallbackBlocks,
  element,
  mention,
  dropProp,
  plainText,
  countNode,
  isElementNode,
  isRecord,
  isTextNode,
  readArray,
  readBool,
  readColumnWidths,
  firstString,
  optionalString,
  readWidth,
  readSpanOrStart,
  readString,
  diagnose,
  checkKeys,
  withDepth,
} from './import-core.internal';
import { customNodeFor, dispatchNode } from './import-custom-mappers.internal';
import { readTextMarks } from './import-marks.internal';
import { importDialect, type Dialect } from './import-pipeline.internal';
import type {
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  ImportState,
  Fields,
} from './import-types.internal';

type BlockNoteConvertInline = (
  raw: unknown,
  path: string,
  t?: string
) => Descendant[];

const applyBlockTextColor = (
  nodes: readonly Descendant[],
  color: unknown,
  path: string,
  t: string
): Descendant[] => {
  if (!color || color === 'default') return [...nodes];
  if (nodes.length === 0) {
    return [
      {
        [IMPORT_META]: [path, t],
        color,
        text: '',
      } as unknown as Descendant,
    ];
  }
  return nodes.map((node) => {
    if (isTextNode(node)) {
      return node.color === undefined ? { ...node, color } : node;
    }
    if (isElementNode(node)) {
      return {
        ...node,
        children: applyBlockTextColor(node.children, color, path, t),
      };
    }
    return node;
  });
};

const readBlockColor = (props: Fields, key: string): unknown => {
  const value = props[key];
  return value == null || value === '' || value === 'default'
    ? undefined
    : value;
};

const readBlockTextAlign = (props: Fields): unknown => {
  const value = props.textAlignment;
  return value == null || value === '' || value === 'left' ? undefined : value;
};

const readNonNegativeInt = (
  s: ImportState,
  value: unknown,
  path: string,
  t: string
): number => {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  if (value != null) dropProp(s, path, t);
  return 0;
};

const hasNonEmptyContent = (content: unknown): boolean =>
  (typeof content === 'string' && content.length > 0) ||
  (Array.isArray(content) && content.length > 0) ||
  isRecord(content);

const warnDroppedIndent = (
  s: ImportState,
  indentDepth: number,
  blockPath: string,
  t: string,
  plateType: string
): void => {
  if (indentDepth > 0 && !acceptsIndent(s, plateType)) {
    diagnose(s, 'dropped-property', blockPath, t, 'lossy', 'indent');
  }
};

const checkProps = (
  s: ImportState,
  props: Fields,
  blockPath: string,
  t: string,
  allowedKeys: string,
  opts?: Readonly<{
    dropBg?: boolean;
    dropTextAlign?: boolean;
    dropTextColor?: boolean;
    indentDepth?: number;
    plateType?: string;
  }>
): void => {
  checkKeys(s, props, `${blockPath}.props`, t, allowedKeys);
  if (opts?.dropBg && readBlockColor(props, 'backgroundColor') !== undefined) {
    dropProp(s, `${blockPath}.props.backgroundColor`, t);
  }
  if (opts?.dropTextColor && readBlockColor(props, 'textColor') !== undefined) {
    dropProp(s, `${blockPath}.props.textColor`, t);
  }
  if (opts?.dropTextAlign && readBlockTextAlign(props) !== undefined) {
    dropProp(s, `${blockPath}.props.textAlignment`, t);
  }
  if (opts?.indentDepth && opts.plateType) {
    warnDroppedIndent(s, opts.indentDepth, blockPath, t, opts.plateType);
  }
};

const blockNoteCell = (
  s: ImportState,
  rawCell: unknown,
  cellPath: string,
  isHeader: boolean,
  convertInlineContent: BlockNoteConvertInline
): Descendant[] => {
  countNode(s, cellPath, 'tableCell');
  if (isRecord(rawCell)) {
    const cellType =
      typeof rawCell.type === 'string' ? rawCell.type : 'tableCell';
    const customCell = customNodeFor(s, cellType, rawCell, cellPath, (nodes) =>
      withDepth(s, cellPath, cellType, () =>
        convertInlineContent(nodes, `${cellPath}.content`, cellType)
      )
    );
    if (customCell) return customCell;
    checkKeys(s, rawCell, cellPath, cellType, 'content props type');
  }
  const cellProps =
    isRecord(rawCell) && isRecord(rawCell.props) ? rawCell.props : {};
  if (isRecord(rawCell) && rawCell.props != null && !isRecord(rawCell.props)) {
    dropProp(s, `${cellPath}.props`, 'tableCell');
  }
  if (isRecord(rawCell) && isRecord(rawCell.props)) {
    checkKeys(
      s,
      cellProps,
      `${cellPath}.props`,
      'tableCell',
      'backgroundColor colspan rowspan textAlignment textColor'
    );
  }
  const cellInline = Array.isArray(rawCell)
    ? convertInlineContent(rawCell, cellPath, 'tableCell')
    : isRecord(rawCell)
      ? convertInlineContent(
          rawCell.content,
          `${cellPath}.content`,
          'tableCell'
        )
      : (diagnose(s, 'unsupported-node', cellPath, 'tableCell'),
        [{ text: '' }]);
  return [
    element(
      'tableCell',
      cellPath,
      'tableCell',
      {
        backgroundColor: readBlockColor(cellProps, 'backgroundColor'),
        colSpan: readSpanOrStart(
          s,
          cellProps.colspan,
          `${cellPath}.props.colspan`,
          'tableCell'
        ),
        header: isHeader ? true : undefined,
        rowSpan: readSpanOrStart(
          s,
          cellProps.rowspan,
          `${cellPath}.props.rowspan`,
          'tableCell'
        ),
      },
      [
        element(
          'paragraph',
          cellPath,
          'tableCell',
          { textAlign: readBlockTextAlign(cellProps) },
          applyBlockTextColor(
            cellInline,
            readBlockColor(cellProps, 'textColor'),
            `${cellPath}.props`,
            'tableCell'
          ),
          { textAlign: 'props.textAlignment' }
        ),
      ],
      { backgroundColor: 'props.backgroundColor' }
    ),
  ];
};

const blockNoteTable = (
  s: ImportState,
  block: Fields,
  props: Fields,
  blockPath: string,
  t: string,
  indentDepth: number,
  convertInlineContent: BlockNoteConvertInline
): Descendant => {
  checkProps(s, props, blockPath, t, 'backgroundColor textColor', {
    dropBg: true,
    dropTextColor: true,
    indentDepth,
    plateType: 'table',
  });
  const { id } = block;
  return withDepth(s, blockPath, t, () => {
    const { content } = block;
    if (!isRecord(content) || !Array.isArray(content.rows)) {
      diagnose(s, 'unsupported-node', `${blockPath}.content`, t);
      return element(t, blockPath, t, { id }, [
        element('tableRow', blockPath, 'tableRow', undefined, [
          element('tableCell', blockPath, 'tableCell'),
        ]),
      ]);
    }
    checkKeys(
      s,
      content,
      `${blockPath}.content`,
      t,
      'columnWidths headerCols headerRows rows type'
    );
    const headerRows = readNonNegativeInt(
      s,
      content.headerRows,
      `${blockPath}.content.headerRows`,
      t
    );
    const headerCols = readNonNegativeInt(
      s,
      content.headerCols,
      `${blockPath}.content.headerCols`,
      t
    );

    return element(
      t,
      blockPath,
      t,
      {
        columnWidths: readColumnWidths(
          s,
          content.columnWidths,
          `${blockPath}.content.columnWidths`,
          t
        ),
        id,
      },
      content.rows.flatMap((rawRowInput, rowIndex) => {
        const rowPath = `${blockPath}.content.rows[${rowIndex}]`;
        if (!isRecord(rawRowInput) || !Array.isArray(rawRowInput.cells)) {
          diagnose(s, 'unsupported-node', rowPath, 'tableRow');
          return [];
        }
        return dispatchNode(
          s,
          rawRowInput,
          rowPath,
          (nodes) =>
            withDepth(s, rowPath, 'tableRow', () =>
              convertInlineContent(nodes, `${rowPath}.cells`, 'tableRow')
            ),
          (rawRow) => {
            checkKeys(s, rawRow, rowPath, 'tableRow', 'cells');
            return [
              element(
                'tableRow',
                rowPath,
                'tableRow',
                undefined,
                (rawRow.cells as unknown[]).flatMap((cell, cellIndex) =>
                  blockNoteCell(
                    s,
                    cell,
                    `${rowPath}.cells[${cellIndex}]`,
                    rowIndex < headerRows || cellIndex < headerCols,
                    convertInlineContent
                  )
                )
              ),
            ];
          },
          { defaultType: 'tableRow', unknownType: 'tableRow' }
        );
      })
    );
  });
};
const BLOCKNOTE_CSS_MAP: Readonly<Record<string, string>> = {
  backgroundColor: 'backgroundColor',
  textColor: 'color',
};

const BLOCKNOTE_LIST_MAP: Readonly<
  Record<string, Readonly<{ extraKey: string; listType: string }>>
> = {
  bulletListItem: { extraKey: '', listType: 'bulleted' },
  checkListItem: { extraKey: ' checked', listType: 'task' },
  numberedListItem: { extraKey: ' start', listType: 'numbered' },
};

const TEXT_BLOCK_BASE_KEYS = 'backgroundColor textAlignment textColor';
const MEDIA_BLOCK_KEYS =
  'backgroundColor caption name previewWidth showPreview textAlignment url';
const MEDIA_BLOCK_RE = /^(?:audio|file|image|video)$/u;

const convertInlineItem = (
  s: ImportState,
  item: Fields,
  p: string,
  t: string,
  convertInline: BlockNoteConvertInline
): Descendant[] => {
  if (t === 'text') {
    checkKeys(s, item, p, t, 'styles text type');
    if (item.styles != null && !isRecord(item.styles)) {
      dropProp(s, `${p}.styles`, t);
    }
    return [
      {
        ...(isRecord(item.styles)
          ? readTextMarks(s, item.styles, `${p}.styles`, true)
          : undefined),
        text: readString(s, item.text, `${p}.text`, t),
      },
    ];
  }
  if (t === 'link') {
    checkKeys(s, item, p, t, 'content href type');
    return [
      element(
        t,
        p,
        t,
        { url: item.href },
        withDepth(s, p, t, () =>
          convertInline(item.content, `${p}.content`, t)
        ),
        { url: 'href' }
      ),
    ];
  }
  if (t === 'mention') {
    checkKeys(s, item, p, t, 'props type');
    if (item.props != null && !isRecord(item.props)) {
      dropProp(s, `${p}.props`, t);
    }

    const props = isRecord(item.props) ? item.props : {};
    checkKeys(s, props, `${p}.props`, t, 'id label user');
    const label = optionalString(s, props.label, `${p}.props.label`, t);
    const ref = firstString(s, props, `${p}.props`, t, 'user', 'id') ?? label;
    return mention(s, p, t, ref, label);
  }
  if (hasNonEmptyContent(item.content)) {
    const inner = withDepth(s, p, t, () =>
      convertInline(item.content, `${p}.content`, t)
    );
    diagnose(s, 'fallback-block', p, t);
    return inner;
  }
  diagnose(s, 'unsupported-node', p, t);
  return [];
};

const convertBuiltInBlock = (
  s: ImportState,
  raw: Fields,
  p: string,
  t: string,
  depth: number,
  convertInline: BlockNoteConvertInline,
  convertBlocks: (rawBlocks: unknown, path: string, d: number) => Descendant[]
): Descendant[] => {
  checkKeys(s, raw, p, t, 'children content id props type');
  const { id } = raw;
  if (raw.props != null && !isRecord(raw.props)) dropProp(s, `${p}.props`, t);
  const kids = readArray(s, raw.children, `${p}.children`, t);
  const props = isRecord(raw.props) ? raw.props : {};
  const convertNested = (d: number) =>
    kids.length > 0
      ? withDepth(s, p, t, () => convertBlocks(kids, `${p}.children`, d))
      : [];
  const optStr = (k: string) =>
    optionalString(s, props[k], `${p}.props.${k}`, t);
  const bool = (k: string) => readBool(s, props[k], `${p}.props.${k}`, t);
  const coloredInline = () =>
    applyBlockTextColor(
      convertInline(raw.content, `${p}.content`, t),
      readBlockColor(props, 'textColor'),
      `${p}.props`,
      t
    );

  const listSpec = Object.hasOwn(BLOCKNOTE_LIST_MAP, t)
    ? BLOCKNOTE_LIST_MAP[t]
    : undefined;

  if (t === 'paragraph' || t === 'heading' || listSpec !== undefined) {
    const extraKey =
      t === 'heading' ? ' isToggleable level' : (listSpec?.extraKey ?? '');
    checkProps(s, props, p, t, `${TEXT_BLOCK_BASE_KEYS}${extraKey}`, {
      dropBg: true,
    });
    const inlineChildren = coloredInline();

    if (t === 'heading') {
      const level = props.level ?? 1;
      if (bool('isToggleable') === true) {
        warnDroppedIndent(s, depth, p, t, 'details');
        if (readBlockTextAlign(props) !== undefined) {
          dropProp(s, `${p}.props.textAlignment`, t);
        }
        return [
          element('details', p, t, { id }, [
            element(
              'summary',
              p,
              t,
              {
                level:
                  typeof level === 'number' && level >= 1 && level <= 6
                    ? level
                    : 1,
              },
              inlineChildren
            ),
            ...convertNested(0),
          ]),
        ];
      }
      warnDroppedIndent(s, depth, p, t, 'heading');
      return [
        element(
          t,
          p,
          t,
          { id, level, textAlign: readBlockTextAlign(props) },
          inlineChildren,
          {
            level: 'props.level',
            textAlign: 'props.textAlignment',
          }
        ),
        ...convertNested(depth),
      ];
    }

    const checked =
      t === 'checkListItem' ? (bool('checked') ?? false) : undefined;
    const blockProps = listSpec
      ? {
          checked,
          id,
          indent: depth + 1,
          listStart:
            t === 'numberedListItem'
              ? readSpanOrStart(s, props.start, `${p}.props.start`, t)
              : undefined,
          listType: listSpec.listType,
          textAlign: readBlockTextAlign(props),
        }
      : {
          id,
          indent: depth || undefined,
          textAlign: readBlockTextAlign(props),
        };
    return [
      element('paragraph', p, t, blockProps, inlineChildren, {
        textAlign: 'props.textAlignment',
      }),
      ...convertNested(depth + 1),
    ];
  }

  if (t === 'toggleListItem' || t === 'quote') {
    const isQuote = t === 'quote';
    checkProps(s, props, p, t, TEXT_BLOCK_BASE_KEYS, {
      dropBg: true,
      dropTextAlign: !isQuote,
      indentDepth: depth,
      plateType: isQuote ? 'blockquote' : 'details',
    });
    return [
      element(isQuote ? 'blockquote' : 'details', p, t, { id }, [
        element(
          isQuote ? 'paragraph' : 'summary',
          p,
          t,
          isQuote ? { textAlign: readBlockTextAlign(props) } : undefined,
          coloredInline(),
          isQuote ? { textAlign: 'props.textAlignment' } : undefined
        ),
        ...convertNested(0),
      ]),
    ];
  }

  if (t === 'codeBlock') {
    checkProps(s, props, p, t, 'language', {
      indentDepth: depth,
      plateType: 'codeBlock',
    });
    const inline = convertInline(raw.content, `${p}.content`, t);
    if (inline.some((n) => isTextNode(n) && Object.keys(n).length > 1)) {
      diagnose(s, 'dropped-mark', `${p}.content`, t);
    }
    return [
      element(t, p, t, { id, language: optStr('language') }, [
        { text: plainText(inline, s) },
      ]),
      ...convertNested(depth),
    ];
  }

  if (t === 'divider') {
    checkProps(s, props, p, t, '', {
      indentDepth: depth,
      plateType: 'horizontalRule',
    });
    return [element('horizontalRule', p, t, { id }), ...convertNested(depth)];
  }

  if (t === 'table') {
    return [
      blockNoteTable(s, raw, props, p, t, depth, convertInline),
      ...convertNested(depth),
    ];
  }

  if (MEDIA_BLOCK_RE.test(t)) {
    checkProps(s, props, p, t, MEDIA_BLOCK_KEYS, {
      dropBg: true,
      dropTextAlign: true,
      indentDepth: depth,
      plateType: t,
    });
    if (props.showPreview != null && props.showPreview !== true) {
      dropProp(s, `${p}.props.showPreview`, t);
    }
    const name = optStr('name');
    if (name !== undefined && (t === 'video' || t === 'audio')) {
      dropProp(s, `${p}.props.name`, t);
    }
    const caption = readString(s, props.caption, `${p}.props.caption`, t);
    return [
      element(
        t,
        p,
        t,
        {
          alt: t === 'image' ? name : undefined,
          id,
          indent: depth > 0 && acceptsIndent(s, t) ? depth : undefined,
          name: t === 'file' ? name : undefined,
          url: props.url,
          width: readWidth(s, props.previewWidth, `${p}.props.previewWidth`, t),
        },
        [{ text: caption }],
        { url: 'props.url' }
      ),
      ...convertNested(depth),
    ];
  }

  return fallbackBlocks(
    s,
    t,
    p,
    [...convertInline(raw.content, `${p}.content`, t), ...convertNested(depth)],
    id
  );
};

const blocknote: Dialect = {
  markMap: BLOCKNOTE_CSS_MAP,
  childKey: 'children',
  root: (input) =>
    Array.isArray(input) ? { nodes: input, path: '$' } : undefined,
  leaf: (_s, node, _p, inline) =>
    inline && typeof node === 'string' ? [{ text: node }] : undefined,
  custom(_s, nodes, raw, p, _t, walk, depth, inline) {
    const content =
      inline ||
      nodes === raw.content ||
      nodes.some(
        (e) =>
          typeof e === 'string' || (isRecord(e) && !Array.isArray(e.children))
      );
    return content
      ? walk(nodes, `${p}.content`, 0, true)
      : walk(nodes, `${p}.children`, depth + 1);
  },
  convert({ s, raw, p, t, indent, inline, walk }) {
    const convertInline: BlockNoteConvertInline = (
      nodes,
      path,
      type = 'blocknote'
    ) => {
      if (typeof nodes === 'string') return [{ text: nodes }];
      if (nodes == null) return [];
      if (Array.isArray(nodes)) return walk(nodes, path, 0, true);
      dropProp(s, path, type);
      return [];
    };
    return inline
      ? convertInlineItem(s, raw, p, t, convertInline)
      : convertBuiltInBlock(s, raw, p, t, indent, convertInline, walk);
  },
};
/** Import a BlockNote JSON `Block[]` document into canonical Plate v54 format. */
export function importBlockNote(
  input: unknown,
  options?: ImportExternalDocumentOptions
): ImportExternalDocumentResult {
  return importDialect('blocknote', input, options, blocknote);
}
