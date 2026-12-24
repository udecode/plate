import { nanoid } from 'nanoid';

import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  getPlainText,
  MAIN_ROOT_KEY,
  type RootKey,
  isElementNode,
} from '../../core';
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
import {
  decideUrl,
  fromDocxCellBorders,
  toDocxCellBorders,
} from './listAndTableHelpers.internal';

export type StandardDocxMappingEntry = Readonly<{
  decode?: (ctx: any) => any;
  dropped?: string;
  encode?: (ctx: any) => any;
  mark?: string;
  node?: string;
  property?: string;
}>;

const isPositiveFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

const isNonBlankString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const isDurableHeadingId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  !value.startsWith('r');

const isAlignment = (
  value: unknown
): value is 'center' | 'end' | 'justify' | 'left' | 'right' | 'start' =>
  value === 'left' ||
  value === 'center' ||
  value === 'right' ||
  value === 'justify' ||
  value === 'start' ||
  value === 'end';

const isLineHeight = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value > 0 &&
  value <= 10;

const isParagraphSpacing = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 1000;

const parseFontSizePt = (raw: string): number | undefined => {
  const trimmed = raw.trim().toLowerCase();
  const match = /^(\d+(?:\.\d+)?)\s*(pt|px|rem|em)?$/.exec(trimmed);
  if (!match) return undefined;
  const num = Number.parseFloat(match[1]);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  switch (match[2]) {
    case 'pt': {
      return num;
    }
    case 'px': {
      return Math.round(num * 0.75 * 100) / 100;
    }
    case 'rem':
    case 'em': {
      return Math.round(num * 12 * 100) / 100;
    }
    default: {
      return num;
    }
  }
};

const isPositiveIndentPx = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const isNonZeroIndentPx = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value !== 0;

const resolveOffsetPx = (offset: unknown, unit: unknown): number => {
  const num =
    typeof offset === 'number' && Number.isFinite(offset) && offset > 0
      ? offset
      : 24;
  if (unit === 'pt') return num / 0.75;
  if (unit === 'in') return num * 96;
  if (unit === 'cm') return (num * 96) / 2.54;
  if (unit === 'mm') return (num * 96) / 25.4;
  return num;
};

const isExactIndentStep = (px: number, offsetPx: number): boolean => {
  if (offsetPx <= 0) return false;
  const ratio = px / offsetPx;
  const rounded = Math.round(ratio);
  return rounded >= 1 && Math.abs(ratio - rounded) <= 0.02;
};

const clampToIndentMax = (level: number, indentMax: unknown): number | null => {
  if (!isPositiveSafeInteger(level)) return null;
  if (
    typeof indentMax === 'number' &&
    Number.isSafeInteger(indentMax) &&
    indentMax > 0
  ) {
    return Math.min(level, indentMax);
  }
  return level;
};

const clampIndentPxToMax = (
  px: number,
  indentMax: unknown,
  offsetPx: number
): number | null => {
  if (!isPositiveIndentPx(px)) return null;
  if (
    typeof indentMax === 'number' &&
    Number.isSafeInteger(indentMax) &&
    indentMax > 0 &&
    offsetPx > 0
  ) {
    return Math.min(px, indentMax * offsetPx);
  }
  return px;
};

const normalizeTabStops = (raw: unknown): DocxTabStop[] => {
  if (!Array.isArray(raw)) return [];
  const valid: DocxTabStop[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const { alignment } = rec;
    const pos = rec.positionPx;
    if (
      (alignment === 'left' ||
        alignment === 'center' ||
        alignment === 'right') &&
      typeof pos === 'number' &&
      Number.isFinite(pos) &&
      pos > 0
    ) {
      valid.push({ alignment, positionPx: pos });
    }
  }
  valid.sort((a, b) => a.positionPx - b.positionPx);
  return valid;
};

const isParagraphTabStops = (value: unknown): value is readonly DocxTabStop[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((item) => {
    if (!item || typeof item !== 'object') return false;
    const rec = item as Record<string, unknown>;
    return (
      (rec.alignment === 'left' ||
        rec.alignment === 'center' ||
        rec.alignment === 'right') &&
      typeof rec.positionPx === 'number' &&
      Number.isFinite(rec.positionPx) &&
      rec.positionPx > 0
    );
  });

const readDetachedTocHeadings = ({
  document,
  key,
  registry,
  root,
}: {
  document: DocumentValue;
  key: (node?: Descendant) => string | undefined;
  registry: PluginFormatRegistry;
  root: RootKey;
  schema: PluginFormatSchemaView;
}) => {
  const headingType = registry.type('heading') ?? 'heading';
  const detailsSummaryType =
    registry.type('detailsSummary') ?? 'detailsSummary';
  const nodes =
    root === MAIN_ROOT_KEY
      ? document.children
      : document.roots && Object.hasOwn(document.roots, root)
        ? (document.roots[root] ?? [])
        : [];
  const headings: Array<{ key: string; level: number; title: string }> = [];

  const visit = (list: readonly Descendant[]) => {
    for (const node of list) {
      if (!isElementNode(node)) continue;
      if (node.type === headingType) {
        const title = getPlainText(node.children).trim();
        const headingKey = key(node);
        const rawLevel = Number((node as Record<string, unknown>).level);
        const level = Number.isFinite(rawLevel)
          ? Math.min(6, Math.max(1, Math.floor(rawLevel)))
          : 1;
        if (title && headingKey) {
          headings.push({ key: headingKey, level, title });
        }
      } else if (node.type === detailsSummaryType) {
        const rawLevel = Number((node as Record<string, unknown>).level);
        if (Number.isFinite(rawLevel) && rawLevel >= 1 && rawLevel <= 6) {
          const title = getPlainText(node.children).trim();
          const headingKey = key(node);
          if (title && headingKey) {
            headings.push({
              key: headingKey,
              level: Math.floor(rawLevel),
              title,
            });
          }
        }
      }
      if (node.children.length > 0) visit(node.children);
    }
  };
  visit(nodes);
  return headings;
};

const fieldText = ({ node }: { node: Record<string, unknown> }): string => {
  if (typeof node.value === 'string' && node.value.length > 0) {
    return node.value;
  }
  if (typeof node.placeholder === 'string' && node.placeholder.length > 0) {
    return node.placeholder;
  }
  if (typeof node.label === 'string' && node.label.length > 0) {
    return node.label;
  }
  return '';
};

const buildDatabaseExportTable = (
  snapshot: unknown,
  _viewId?: unknown
): { columns: string[]; rows: string[][] } => {
  if (!snapshot || typeof snapshot !== 'object') {
    return { columns: [], rows: [] };
  }
  const snap = snapshot as {
    properties?: ReadonlyArray<{
      id?: string;
      name?: string;
      options?: ReadonlyArray<{ id?: string; name?: string }>;
      type?: string;
    }>;
    rows?: ReadonlyArray<{
      cells?: Readonly<Record<string, unknown>>;
      title?: string | null;
    }>;
  };
  const props = (Array.isArray(snap.properties) ? snap.properties : []).filter(
    (
      p
    ): p is {
      id: string;
      name?: string;
      options?: ReadonlyArray<{ id?: string; name?: string }>;
      type?: string;
    } => Boolean(p && typeof p.id === 'string' && p.type !== 'title')
  );
  const columns = ['Title', ...props.map((p) => p.name || p.id)];
  const formatVal = (raw: unknown, prop?: (typeof props)[number]): string => {
    if (raw === null || raw === undefined) return '';
    if (typeof raw === 'string') {
      const opt = prop?.options?.find((o) => o.id === raw);
      return opt?.name ?? raw;
    }
    if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
    if (Array.isArray(raw)) {
      return raw.map((x) => formatVal(x, prop)).join(', ');
    }
    if (
      typeof raw === 'object' &&
      'label' in raw &&
      typeof (raw as { label?: unknown }).label === 'string'
    ) {
      return (raw as { label: string }).label;
    }
    return JSON.stringify(raw);
  };
  const rows = (Array.isArray(snap.rows) ? snap.rows : []).map((row) => [
    row.title ?? '',
    ...props.map((p) => formatVal(row.cells?.[p.id], p)),
  ]);
  return { columns, rows };
};

/**
 * Returns built-in `formats.docx` mappings for a standard Plate plugin key
 * when that plugin is installed and does not supply its own `formats.docx`.
 */
export const getStandardDocxMappingsForPlugin = (
  pluginName: string,
  elementType: string | null
): readonly StandardDocxMappingEntry[] => {
  const type = elementType ?? pluginName;

  switch (pluginName) {
    case 'paragraph': {
      return [
        {
          decode: ({
            decodeInlines,
            node,
          }: DocxDecodeContext<'paragraph'>) => ({
            children: decodeInlines(node.children),
            type,
          }),
          encode: ({ encodeInlines }: DocxEncodeContext) => ({
            children: encodeInlines(),
            kind: 'paragraph',
          }),
          node: 'paragraph',
        },
      ];
    }

    case 'heading': {
      return [
        {
          decode: ({ decodeInlines, node }: DocxDecodeContext<'heading'>) => ({
            children: decodeInlines(node.children),
            level: node.level,
            type,
          }),
          encode: ({ encodeInlines, key, node }: DocxEncodeContext) => {
            const bookmark = key();
            const bookmarkAliases = isDurableHeadingId(node.id)
              ? [`heading-${node.id}`]
              : undefined;
            const rawLevel = Number(node.level);
            const level = Number.isFinite(rawLevel)
              ? Math.min(6, Math.max(1, Math.floor(rawLevel)))
              : 1;

            return {
              ...(bookmark === undefined ? {} : { bookmark }),
              ...(bookmarkAliases === undefined ? {} : { bookmarkAliases }),
              children: encodeInlines(),
              kind: 'paragraph',
              style: `Heading${level}`,
            };
          },
          node: 'heading',
        },
      ];
    }

    case 'blockquote': {
      return [
        {
          decode: ({
            decodeBlocks,
            node,
          }: DocxDecodeContext<'blockquote'>) => ({
            children: decodeBlocks(node.children),
            type,
          }),
          encode: ({ encodeBlocks }: DocxEncodeContext) => ({
            children: encodeBlocks(),
            kind: 'blockquote',
          }),
          node: 'blockquote',
        },
      ];
    }

    case 'horizontalRule': {
      return [
        {
          decode: () => ({ children: [{ text: '' }], type }),
          encode: () => ({ kind: 'horizontalRule' }),
          node: 'horizontalRule',
        },
      ];
    }

    case 'codeBlock': {
      return [
        {
          decode: ({ decodeInlines, node }: DocxDecodeContext<'codeBlock'>) => {
            const children = decodeInlines(node.children);
            return {
              children: children.length > 0 ? children : [{ text: '' }],
              type,
            };
          },
          encode: ({ encodeInlines, node }: DocxEncodeContext) => ({
            children: encodeInlines(),
            ...(typeof node.language === 'string' && node.language
              ? { codeLanguage: node.language }
              : {}),
            isCodeBlock: true,
            kind: 'paragraph',
            preserveWhitespace: true,
          }),
          node: 'codeBlock',
        },
      ];
    }

    case 'bold': {
      return [
        {
          decode: ({ value }: DocxMarkDecodeContext<'bold'>) =>
            value ? true : undefined,
          encode: ({ value }: DocxMarkEncodeContext) =>
            value ? { bold: true } : null,
          mark: 'bold',
        },
      ];
    }

    case 'italic': {
      return [
        {
          decode: ({ value }: DocxMarkDecodeContext<'italic'>) =>
            value ? true : undefined,
          encode: ({ value }: DocxMarkEncodeContext) =>
            value ? { italic: true } : null,
          mark: 'italic',
        },
      ];
    }

    case 'underline': {
      return [
        {
          decode: ({ value }: DocxMarkDecodeContext<'underline'>) =>
            value ? true : undefined,
          encode: ({ value }: DocxMarkEncodeContext) =>
            value ? { underline: true } : null,
          mark: 'underline',
        },
      ];
    }

    case 'strikethrough': {
      return [
        {
          decode: ({ value }: DocxMarkDecodeContext<'strikethrough'>) =>
            value ? true : undefined,
          encode: ({ value }: DocxMarkEncodeContext) =>
            value ? { strikethrough: true } : null,
          mark: 'strikethrough',
        },
      ];
    }

    case 'code': {
      return [
        {
          decode: ({ value }: DocxMarkDecodeContext<'code'>) =>
            value ? true : undefined,
          encode: ({ value }: DocxMarkEncodeContext) =>
            value ? { code: true } : null,
          mark: 'code',
        },
      ];
    }

    case 'kbd': {
      return [
        {
          decode: ({ value }: DocxMarkDecodeContext<'kbd'>) =>
            value ? true : undefined,
          encode: ({ value }: DocxMarkEncodeContext) =>
            value ? { kbd: true } : null,
          mark: 'kbd',
        },
      ];
    }

    case 'highlight': {
      return [
        {
          decode: ({ value }: DocxMarkDecodeContext<'highlight'>) =>
            value ? true : undefined,
          encode: ({ value }: DocxMarkEncodeContext) =>
            value ? { highlight: true } : null,
          mark: 'highlight',
        },
      ];
    }

    case 'script': {
      return [
        {
          decode: ({ value }: DocxMarkDecodeContext<'script'>) => value,
          encode: ({ value }: DocxMarkEncodeContext) =>
            value === 'sub' || value === 'sup' ? { script: value } : null,
          mark: 'script',
        },
      ];
    }

    case 'backgroundColor': {
      return [
        {
          decode: ({ value }: DocxMarkDecodeContext<'backgroundColor'>) =>
            value,
          encode: ({ value }: DocxMarkEncodeContext) =>
            isNonBlankString(value) ? { backgroundColor: value } : null,
          mark: 'backgroundColor',
        },
      ];
    }

    case 'color': {
      return [
        {
          decode: ({ value }: DocxMarkDecodeContext<'color'>) => value,
          encode: ({ value }: DocxMarkEncodeContext) =>
            isNonBlankString(value) ? { color: value } : null,
          mark: 'color',
        },
      ];
    }

    case 'fontFamily': {
      return [
        {
          encode: ({ value }: DocxMarkEncodeContext) =>
            isNonBlankString(value) ? { fontFamily: value } : null,
        },
      ];
    }

    case 'fontSize': {
      return [
        {
          encode: ({ value }: DocxMarkEncodeContext) => {
            const fontSizePt =
              typeof value === 'string' ? parseFontSizePt(value) : undefined;
            return fontSizePt === undefined ? null : { fontSizePt };
          },
        },
      ];
    }

    case 'lineHeight': {
      return [
        {
          decode: ({ props }: DocxPropertyDecodeContext<'lineHeight'>) =>
            isLineHeight(props.lineHeight) ? props.lineHeight : undefined,
          encode: ({ value }: DocxPropertyEncodeContext<'lineHeight'>) =>
            isLineHeight(value) ? { lineHeight: value } : null,
          property: 'lineHeight',
        },
        {
          decode: ({ props }: DocxPropertyDecodeContext<'spaceBefore'>) =>
            isParagraphSpacing(props.spaceBeforePx)
              ? props.spaceBeforePx
              : undefined,
          encode: ({ value }: DocxPropertyEncodeContext<'spaceBefore'>) =>
            isParagraphSpacing(value) ? { spaceBeforePx: value } : null,
          property: 'spaceBefore',
        },
        {
          decode: ({ props }: DocxPropertyDecodeContext<'spaceAfter'>) =>
            isParagraphSpacing(props.spaceAfterPx)
              ? props.spaceAfterPx
              : undefined,
          encode: ({ value }: DocxPropertyEncodeContext<'spaceAfter'>) =>
            isParagraphSpacing(value) ? { spaceAfterPx: value } : null,
          property: 'spaceAfter',
        },
      ];
    }

    case 'textAlign': {
      return [
        {
          decode: ({ props }: DocxPropertyDecodeContext<'textAlign'>) =>
            props.align && isAlignment(props.align) ? props.align : undefined,
          encode: ({ value }: DocxPropertyEncodeContext<'textAlign'>) =>
            isAlignment(value) ? { align: value } : null,
          property: 'textAlign',
        },
      ];
    }

    case 'bookmark': {
      return [
        {
          decode: ({ props }: DocxPropertyDecodeContext<'bookmark'>) =>
            isValidBookmarkSlug(props.bookmark) ? props.bookmark : undefined,
          encode: ({ value }: DocxPropertyEncodeContext<'bookmark'>) =>
            isValidBookmarkSlug(value) ? { bookmark: value } : null,
          property: 'bookmark',
        },
      ];
    }

    case 'pageFlow': {
      return [
        {
          decode: ({ props }: DocxPropertyDecodeContext<'keepWithNext'>) =>
            typeof props.keepNext === 'boolean' ? props.keepNext : undefined,
          encode: ({ value }: DocxPropertyEncodeContext<'keepWithNext'>) =>
            typeof value === 'boolean' ? { keepNext: value } : null,
          property: 'keepWithNext',
        },
        {
          decode: ({
            props,
          }: DocxPropertyDecodeContext<'keepLinesTogether'>) =>
            typeof props.keepLines === 'boolean' ? props.keepLines : undefined,
          encode: ({
            value,
          }: DocxPropertyEncodeContext<'keepLinesTogether'>) =>
            typeof value === 'boolean' ? { keepLines: value } : null,
          property: 'keepLinesTogether',
        },
        {
          decode: ({ props }: DocxPropertyDecodeContext<'pageBreakBefore'>) =>
            typeof props.pageBreakBefore === 'boolean'
              ? props.pageBreakBefore
              : undefined,
          encode: ({ value }: DocxPropertyEncodeContext<'pageBreakBefore'>) =>
            value === true ? { pageBreakBefore: true } : null,
          property: 'pageBreakBefore',
        },
        {
          decode: ({ props }: DocxPropertyDecodeContext<'widowControl'>) =>
            props.widowControl === false ? false : undefined,
          encode: ({ value }: DocxPropertyEncodeContext<'widowControl'>) =>
            typeof value === 'boolean' ? { widowControl: value } : null,
          property: 'widowControl',
        },
      ];
    }

    case 'indent': {
      return [
        {
          decode: ({
            pluginState,
            props,
          }: DocxPropertyDecodeContext<'indent'>) => {
            if (props.list) {
              return (
                clampToIndentMax(props.list.indent, pluginState.indentMax) ??
                undefined
              );
            }
            if (!isPositiveIndentPx(props.indentPx)) return undefined;
            const offsetPx = resolveOffsetPx(
              pluginState.offset,
              pluginState.unit
            );
            if (!isExactIndentStep(props.indentPx, offsetPx)) return undefined;
            const level = Math.round(props.indentPx / offsetPx);
            return clampToIndentMax(level, pluginState.indentMax) ?? undefined;
          },
          encode: ({
            node,
            pluginState,
            value,
          }: DocxPropertyEncodeContext<'indent'>) => {
            if (!isPositiveSafeInteger(value)) return null;
            if (isPositiveIndentPx(node.indentStart)) return null;
            const offsetPx = resolveOffsetPx(
              pluginState.offset,
              pluginState.unit
            );
            return offsetPx > 0 ? { indentPx: value * offsetPx } : null;
          },
          property: 'indent',
        },
        {
          decode: ({
            pluginState,
            props,
          }: DocxPropertyDecodeContext<'indentStart'>) => {
            if (props.list || !isPositiveIndentPx(props.indentPx)) {
              return undefined;
            }
            const offsetPx = resolveOffsetPx(
              pluginState.offset,
              pluginState.unit
            );
            if (isExactIndentStep(props.indentPx, offsetPx)) return undefined;
            return (
              clampIndentPxToMax(
                props.indentPx,
                pluginState.indentMax,
                offsetPx
              ) ?? undefined
            );
          },
          encode: ({ value }: DocxPropertyEncodeContext<'indentStart'>) =>
            isPositiveIndentPx(value) ? { indentPx: value } : null,
          property: 'indentStart',
        },
        {
          decode: ({ props }: DocxPropertyDecodeContext<'indentEnd'>) =>
            isPositiveIndentPx(props.indentEndPx)
              ? props.indentEndPx
              : undefined,
          encode: ({ value }: DocxPropertyEncodeContext<'indentEnd'>) =>
            isPositiveIndentPx(value) ? { indentEndPx: value } : null,
          property: 'indentEnd',
        },
        {
          decode: ({ props }: DocxPropertyDecodeContext<'firstLineIndent'>) =>
            !props.list && isNonZeroIndentPx(props.firstLineIndentPx)
              ? props.firstLineIndentPx
              : undefined,
          encode: ({
            node,
            value,
          }: DocxPropertyEncodeContext<'firstLineIndent'>) =>
            !node.listType && isNonZeroIndentPx(value)
              ? { firstLineIndentPx: value }
              : null,
          property: 'firstLineIndent',
        },
        {
          decode: ({ props }: DocxPropertyDecodeContext<'tabStops'>) => {
            const stops = normalizeTabStops(props.tabStops);
            return stops.length > 0 ? stops : undefined;
          },
          encode: ({ value }: DocxPropertyEncodeContext<'tabStops'>) =>
            isParagraphTabStops(value) ? { tabStops: value } : null,
          property: 'tabStops',
        },
      ];
    }

    case 'list': {
      return [
        {
          decode: ({ props }: { props: DocxImportBlockProps }) =>
            props.list?.listType,
          property: 'listType',
        },
        {
          decode: ({ props }: { props: DocxImportBlockProps }) =>
            props.list?.listStyle,
          property: 'listStyle',
        },
        {
          decode: ({ props }: { props: DocxImportBlockProps }) =>
            props.list?.listId,
          property: 'listId',
        },
        {
          decode: ({ props }: { props: DocxImportBlockProps }) =>
            props.list?.listRestart,
          property: 'listRestart',
        },
        {
          decode: ({ props }: { props: DocxImportBlockProps }) =>
            props.list?.listLevels,
          property: 'listLevels',
        },
        {
          decode: ({ props }: { props: DocxImportBlockProps }) =>
            props.list?.checked,
          property: 'checked',
        },
      ];
    }

    case 'link': {
      return [
        {
          decode: ({
            decodeInlines,
            node,
            pluginState,
            report,
          }: DocxDecodeContext<'link'>) => {
            const children = decodeInlines(node.children);
            if (!node.url) return children;
            const allowedSchemes = Array.isArray(pluginState.allowedSchemes)
              ? (pluginState.allowedSchemes as readonly string[])
              : undefined;
            const decision = decideUrl('navigation', node.url, {
              ...(allowedSchemes ? { allowedSchemes } : {}),
            });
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
              ? {
                  children: encodeInlines(),
                  kind: 'link',
                  url: node.url,
                }
              : {
                  children: encodeInlines(),
                  kind: 'inlineGroup',
                },
          node: 'link',
        },
      ];
    }

    case 'image': {
      return [
        {
          decode: ({ node }: DocxDecodeContext<'blockImage'>) => {
            const heightPx = isPositiveSafeInteger(node.heightPx)
              ? node.heightPx
              : undefined;
            const widthPx = isPositiveSafeInteger(node.widthPx)
              ? node.widthPx
              : undefined;
            return {
              ...(node.alt ? { alt: node.alt } : {}),
              children: [{ text: '' }],
              ...(heightPx === undefined ? {} : { naturalHeight: heightPx }),
              ...(widthPx === undefined
                ? {}
                : { naturalWidth: widthPx, width: widthPx }),
              type,
              url: node.url,
            };
          },
          encode: ({ encodeInlines, node }: DocxEncodeContext) => {
            const url = typeof node.url === 'string' ? node.url : '';
            const parsedWidthPx =
              typeof node.width === 'string' &&
              /^\d+(?:\.\d+)?px$/i.test(node.width.trim())
                ? Number.parseFloat(node.width)
                : undefined;
            const naturalWidth = isPositiveFiniteNumber(node.naturalWidth)
              ? node.naturalWidth
              : undefined;
            const naturalHeight = isPositiveFiniteNumber(node.naturalHeight)
              ? node.naturalHeight
              : undefined;
            const widthPx = isPositiveFiniteNumber(node.width)
              ? node.width
              : parsedWidthPx !== undefined && parsedWidthPx > 0
                ? parsedWidthPx
                : naturalWidth;
            const heightPx =
              widthPx !== undefined && naturalWidth && naturalHeight
                ? Math.max(
                    1,
                    Math.round((widthPx / naturalWidth) * naturalHeight)
                  )
                : naturalHeight;
            const caption =
              getPlainText(node.children).length > 0
                ? encodeInlines()
                : undefined;

            return {
              ...(typeof node.alt === 'string' && node.alt
                ? { alt: node.alt }
                : {}),
              ...(caption ? { caption } : {}),
              ...(heightPx === undefined ? {} : { heightPx }),
              kind: 'blockImage',
              url,
              ...(widthPx === undefined ? {} : { widthPx }),
            };
          },
          node: 'blockImage',
        },
      ];
    }

    case 'table': {
      return [
        {
          decode: ({
            decodeBlocks,
            node,
            registry,
          }: DocxDecodeContext<'table'>) => {
            const rowType = registry.type('tableRow') ?? 'tableRow';
            const cellType = registry.type('tableCell') ?? 'tableCell';
            if (node.rows.length === 0) return undefined;

            const columnWidths =
              node.columnWidthsPx &&
              node.columnWidthsPx.length > 0 &&
              node.columnWidthsPx.every(
                (width) => Number.isFinite(width) && width > 0
              )
                ? [...node.columnWidthsPx]
                : undefined;
            const marginLeft =
              typeof node.marginLeftPx === 'number' &&
              Number.isFinite(node.marginLeftPx) &&
              node.marginLeftPx > 0
                ? node.marginLeftPx
                : undefined;
            const stickyHeader = node.rows[0]?.header === true;

            return {
              ...(columnWidths ? { columnWidths } : {}),
              ...(marginLeft === undefined ? {} : { marginLeft }),
              ...(stickyHeader ? { stickyHeader: true } : {}),
              children: node.rows.map((row) => {
                const height =
                  typeof row.minHeightPx === 'number' &&
                  Number.isFinite(row.minHeightPx) &&
                  row.minHeightPx > 0
                    ? row.minHeightPx
                    : undefined;

                return {
                  children: row.cells.map((cell) => {
                    const borders = fromDocxCellBorders(cell.borders);
                    const backgroundColor =
                      typeof cell.backgroundColor === 'string' &&
                      cell.backgroundColor.trim()
                        ? cell.backgroundColor.trim()
                        : undefined;
                    const verticalAlign =
                      cell.verticalAlign === 'center'
                        ? ('middle' as const)
                        : cell.verticalAlign === 'bottom'
                          ? ('bottom' as const)
                          : undefined;

                    return {
                      ...(backgroundColor ? { backgroundColor } : {}),
                      ...(borders ? { borders } : {}),
                      ...(cell.colSpan && cell.colSpan > 1
                        ? { colSpan: cell.colSpan }
                        : {}),
                      ...(row.header || cell.header ? { header: true } : {}),
                      ...(cell.rowSpan && cell.rowSpan > 1
                        ? { rowSpan: cell.rowSpan }
                        : {}),
                      ...(verticalAlign ? { verticalAlign } : {}),
                      children: decodeBlocks(cell.children),
                      type: cellType,
                    };
                  }),
                  ...(height === undefined ? {} : { height }),
                  type: rowType,
                };
              }),
              type,
            };
          },
          encode: ({ encodeBlocks, node }: DocxEncodeContext) => {
            const encodedRows: Array<{
              cells: DocxTableCell[];
              minHeightPx?: number;
            }> = [];

            for (const rowChild of node.children) {
              if (!isElementNode(rowChild)) continue;
              if (
                rowChild.type !== 'tableRow' &&
                rowChild.type !== 'tr' &&
                rowChild.type !== 'table-row'
              ) {
                continue;
              }
              const rowRec = rowChild as Record<string, unknown>;
              const cells: DocxTableCell[] = [];

              for (const cellChild of rowChild.children) {
                if (!isElementNode(cellChild)) continue;
                const cellRec = cellChild as Record<string, unknown>;
                const colSpan =
                  typeof cellRec.colSpan === 'number' &&
                  Number.isSafeInteger(cellRec.colSpan) &&
                  cellRec.colSpan > 1
                    ? cellRec.colSpan
                    : 1;
                const rowSpan =
                  typeof cellRec.rowSpan === 'number' &&
                  Number.isSafeInteger(cellRec.rowSpan) &&
                  cellRec.rowSpan > 1
                    ? cellRec.rowSpan
                    : 1;
                const borders = toDocxCellBorders(cellRec.borders);
                const docxVerticalAlign =
                  cellRec.verticalAlign === 'middle'
                    ? ('center' as const)
                    : cellRec.verticalAlign === 'bottom' ||
                        cellRec.verticalAlign === 'top'
                      ? cellRec.verticalAlign
                      : undefined;

                cells.push({
                  ...(typeof cellRec.backgroundColor === 'string' &&
                  cellRec.backgroundColor.trim()
                    ? { backgroundColor: cellRec.backgroundColor }
                    : {}),
                  ...(borders ? { borders } : {}),
                  children: encodeBlocks(cellChild.children),
                  ...(colSpan > 1 ? { colSpan } : {}),
                  ...(cellRec.header === true || cellChild.type === 'th'
                    ? { header: true }
                    : {}),
                  ...(rowSpan > 1 ? { rowSpan } : {}),
                  ...(docxVerticalAlign
                    ? { verticalAlign: docxVerticalAlign }
                    : {}),
                });
              }

              const minHeightPx = isPositiveFiniteNumber(rowRec.height)
                ? rowRec.height
                : undefined;

              encodedRows.push({
                cells,
                ...(minHeightPx === undefined ? {} : { minHeightPx }),
              });
            }

            if (encodedRows.length === 0) return null;

            let leadingRepeatHeaderCount = 0;
            if (node.stickyHeader === true) {
              while (
                leadingRepeatHeaderCount < encodedRows.length &&
                encodedRows[leadingRepeatHeaderCount].cells.length > 0 &&
                encodedRows[leadingRepeatHeaderCount].cells.every(
                  (cell) => cell.header
                )
              ) {
                leadingRepeatHeaderCount += 1;
              }
              while (leadingRepeatHeaderCount > 0) {
                let crossesBoundary = false;
                for (let r = 0; r < leadingRepeatHeaderCount; r += 1) {
                  for (const cell of encodedRows[r].cells) {
                    const rs =
                      typeof cell.rowSpan === 'number' && cell.rowSpan > 1
                        ? Math.floor(cell.rowSpan)
                        : 1;
                    if (r + rs > leadingRepeatHeaderCount) {
                      crossesBoundary = true;
                      break;
                    }
                  }
                  if (crossesBoundary) break;
                }
                if (!crossesBoundary) break;
                leadingRepeatHeaderCount -= 1;
              }
            }

            const rows: DocxTableRow[] = encodedRows.map((row, rowIndex) => ({
              cells: row.cells,
              ...(rowIndex < leadingRepeatHeaderCount ? { header: true } : {}),
              ...(row.minHeightPx === undefined
                ? {}
                : { minHeightPx: row.minHeightPx }),
            }));

            const rawSizes = Array.isArray(node.columnWidths)
              ? (node.columnWidths as unknown[])
              : undefined;
            const columnWidthsPx =
              rawSizes &&
              rawSizes.length > 0 &&
              rawSizes.every((size) => isPositiveFiniteNumber(size))
                ? rawSizes
                : undefined;
            const marginLeftPx = isPositiveFiniteNumber(node.marginLeft)
              ? node.marginLeft
              : undefined;

            return {
              ...(columnWidthsPx ? { columnWidthsPx } : {}),
              kind: 'table',
              ...(marginLeftPx === undefined ? {} : { marginLeftPx }),
              rows,
            };
          },
          node: 'table',
        },
      ];
    }

    case 'toc': {
      return [
        {
          decode: ({ node }: DocxDecodeContext<'toc'>) =>
            node.captionCategory
              ? undefined
              : { children: [{ text: '' }], type },
          encode: ({
            document,
            key,
            pluginState,
            readPlugin,
            registry,
            root,
            schema,
          }: DocxEncodeContext): DocxBlock => {
            const tocRead =
              root === MAIN_ROOT_KEY
                ? (readPlugin() as
                    | {
                        headings?: () => Array<{
                          key: string;
                          level: number;
                          path?: readonly number[];
                          title: string;
                        }>;
                      }
                    | undefined)
                : undefined;
            const detachedHeadings = readDetachedTocHeadings({
              document,
              key,
              registry,
              root,
              schema,
            });
            const rawLiveHeadings = tocRead?.headings?.();
            const filterHeadings =
              root === MAIN_ROOT_KEY &&
              typeof pluginState.filterHeadings === 'function'
                ? (pluginState.filterHeadings as (
                    headings: typeof detachedHeadings
                  ) => typeof detachedHeadings)
                : undefined;
            const headings =
              rawLiveHeadings !== undefined
                ? rawLiveHeadings.map((h) => {
                    if (Array.isArray(h.path) && h.path.length > 0) {
                      let cur: unknown = document.children;
                      for (const idx of h.path) {
                        cur = Array.isArray(cur)
                          ? cur[idx]
                          : isElementNode(cur)
                            ? cur.children[idx]
                            : undefined;
                      }
                      const resolvedKey =
                        cur && isElementNode(cur) ? key(cur) : undefined;
                      if (resolvedKey) return { ...h, key: resolvedKey };
                    }
                    return h;
                  })
                : filterHeadings
                  ? filterHeadings(detachedHeadings)
                  : detachedHeadings;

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
                  : headings.map((heading) => ({
                      children: [
                        {
                          children: [{ kind: 'text', text: heading.title }],
                          kind: 'link',
                          url: `#${heading.key}`,
                        },
                      ],
                      indentPx: (heading.level - 1) * 24,
                      kind: 'paragraph',
                    })),
              kind: 'toc',
            };
          },
          node: 'toc',
        },
      ];
    }

    case 'equation': {
      return [
        {
          decode: ({ node }: DocxDecodeContext<'blockEquation'>) => ({
            children: [{ text: '' }],
            latex: node.latex,
            type,
          }),
          encode: ({ node }: DocxEncodeContext) =>
            typeof node.latex === 'string' && node.latex
              ? { kind: 'blockEquation', latex: node.latex }
              : {
                  children: [
                    {
                      kind: 'text',
                      placeholder: 'equation',
                      text: '[Empty equation]',
                    },
                  ],
                  kind: 'paragraph',
                },
          node: 'blockEquation',
        },
      ];
    }

    case 'inlineEquation': {
      return [
        {
          decode: ({ node }: DocxDecodeContext<'inlineEquation'>) => ({
            children: [{ text: '' }],
            latex: node.latex,
            type,
          }),
          encode: ({ node }: DocxEncodeContext) =>
            typeof node.latex === 'string' && node.latex
              ? { kind: 'inlineEquation', latex: node.latex }
              : {
                  kind: 'text',
                  placeholder: 'equation',
                  text: '[equation]',
                },
          node: 'inlineEquation',
        },
      ];
    }

    case 'footnoteDefinition': {
      return [
        {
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
            ref: typeof node.ref === 'string' ? node.ref : '',
          }),
          node: 'footnoteDefinition',
        },
      ];
    }

    case 'footnote':
    case 'footnoteReference': {
      return [
        {
          decode: ({ node }: DocxDecodeContext<'footnoteReference'>) => ({
            children: [{ text: '' }],
            ref: node.ref,
            type: elementType ?? 'footnoteReference',
          }),
          encode: ({ node }: DocxEncodeContext) => ({
            kind: 'footnoteReference',
            ref: typeof node.ref === 'string' ? node.ref : '',
          }),
          node: 'footnoteReference',
        },
      ];
    }

    case 'mention': {
      return [
        {
          decode: ({ node }: DocxDecodeContext<'mention'>) => {
            if (node.kind !== 'mention' || !isNonBlankString(node.ref)) {
              return undefined;
            }
            return {
              children: [{ text: '' }],
              ...(isNonBlankString(node.label) ? { label: node.label } : {}),
              ref: node.ref,
              type,
            };
          },
          encode: ({ node }: DocxEncodeContext) => ({
            kind: 'mention',
            ...(isNonBlankString(node.label) ? { label: node.label } : {}),
            ref: typeof node.ref === 'string' ? node.ref : '',
          }),
          node: 'mention',
        },
      ];
    }

    case 'field': {
      return [
        {
          decode: ({ node }: DocxDecodeContext<'wordField'>) => {
            const instruction = node.instruction.trim();
            if (!instruction) return undefined;
            const keyword =
              instruction.split(/\s+/, 1)[0]?.toUpperCase() ?? 'FIELD';
            return {
              children: [{ text: '' }],
              fieldId: nanoid(),
              kind: 'text' as const,
              label: keyword,
              role: 'word',
              type,
              ...(node.text ? { value: node.text } : {}),
              wordInstruction: instruction,
            };
          },
          encode: ({ node, report }: DocxEncodeContext) => {
            if (
              typeof node.wordInstruction === 'string' &&
              node.wordInstruction.trim()
            ) {
              return {
                instruction: node.wordInstruction.trim(),
                kind: 'wordField' as const,
                text: typeof node.value === 'string' ? node.value : '',
              };
            }
            report({
              code: 'property-dropped',
              feature: 'field',
              impact: 'lossy',
              message:
                'Word keeps each field answer and drops its name and settings.',
            });
            return {
              kind: 'text' as const,
              text: fieldText({ node }),
            };
          },
          node: 'wordField',
        },
      ];
    }

    case 'callout': {
      return [
        {
          encode: ({ encodeBlocks, node, report }: DocxEncodeContext) => {
            const encodedChildren = encodeBlocks();
            const actions = Array.isArray(node.actions)
              ? (node.actions as Array<{ label?: string }>)
              : undefined;
            if (actions && actions.length > 0) {
              report({
                action: 'replaced',
                code: 'lossy-content',
                feature: 'callout.actions',
                impact: 'lossy',
                message:
                  'Word export renders workflow callout actions as plain labels and drops interactive handlers.',
              });
            }
            return {
              ...(typeof node.backgroundColor === 'string' &&
              node.backgroundColor
                ? { backgroundColor: node.backgroundColor }
                : {}),
              ...(typeof node.icon === 'string' && node.icon
                ? { icon: node.icon }
                : {}),
              ...(typeof node.variant === 'string' && node.variant
                ? { variant: node.variant }
                : {}),
              children:
                actions && actions.length > 0
                  ? [
                      ...encodedChildren,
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
                  : encodedChildren,
              kind: 'callout',
            };
          },
        },
      ];
    }

    case 'columnGroup': {
      return [
        {
          encode: ({ encodeBlocks, node }: DocxEncodeContext) => {
            const columns = node.children.filter(
              (child): child is ElementNode => isElementNode(child)
            );
            if (columns.length === 0) return null;
            const weights = columns.map((column) =>
              isPositiveFiniteNumber((column as Record<string, unknown>).width)
                ? ((column as Record<string, unknown>).width as number)
                : 1
            );
            const totalWeight = weights.reduce((sum, w) => sum + w, 0);
            const basisWidthPx = 624;
            const columnWidthsPx = weights.map((w) =>
              totalWeight > 0
                ? (w / totalWeight) * basisWidthPx
                : basisWidthPx / columns.length
            );
            const columnWidthsPct = weights.map((w) =>
              totalWeight > 0 ? (w / totalWeight) * 100 : 100 / columns.length
            );
            return {
              borders: 'none',
              columnWidthsPx,
              kind: 'table',
              rows: [
                {
                  cells: columns.map((column, index) => ({
                    children: encodeBlocks(column.children),
                    widthPct: columnWidthsPct[index],
                  })),
                },
              ],
            };
          },
        },
      ];
    }

    case 'database': {
      return [
        {
          encode: ({ node, pluginState }: DocxEncodeContext) => {
            const snapshots = pluginState.exportSnapshots as
              | Record<string, unknown>
              | undefined;
            const dbId =
              typeof node.databaseId === 'string' ? node.databaseId : '';
            const snapshot = dbId ? snapshots?.[dbId] : undefined;
            if (!snapshot) {
              const baseUrl =
                typeof pluginState.exportBaseUrl === 'string'
                  ? pluginState.exportBaseUrl
                  : '';
              return {
                children: [
                  {
                    children: [{ kind: 'text', text: 'Database' }],
                    kind: 'link',
                    url: `${baseUrl}/${encodeURIComponent(dbId)}`,
                  },
                ],
                kind: 'paragraph',
              };
            }
            const table = buildDatabaseExportTable(snapshot, node.viewId);
            const rows: DocxTableRow[] = [
              {
                cells: table.columns.map((column) => ({
                  children: [
                    {
                      children: [
                        {
                          kind: 'text' as const,
                          marks: { bold: true },
                          text: column,
                        },
                      ],
                      kind: 'paragraph' as const,
                    },
                  ],
                })),
                header: true,
              },
              ...table.rows.map((cells) => ({
                cells: cells.map((cell) => ({
                  children: [
                    {
                      children: [{ kind: 'text' as const, text: cell }],
                      kind: 'paragraph' as const,
                    },
                  ],
                })),
              })),
            ];
            return [{ kind: 'table' as const, rows }];
          },
        },
      ];
    }

    case 'date': {
      return [
        {
          encode: ({ node }: DocxEncodeContext) => ({
            kind: 'text',
            text: typeof node.value === 'string' ? node.value : '',
          }),
        },
      ];
    }

    case 'detailsSummary': {
      return [
        {
          encode: ({ encodeInlines, key, node }: DocxEncodeContext) => {
            const rawLevel = Number(node.level);
            const level =
              Number.isFinite(rawLevel) && rawLevel >= 1 && rawLevel <= 6
                ? Math.floor(rawLevel)
                : undefined;
            const bookmark = level ? key() : undefined;
            return {
              ...(bookmark === undefined ? {} : { bookmark }),
              children: encodeInlines(),
              kind: 'paragraph',
              ...(level ? { style: `Heading${level}` } : {}),
            };
          },
        },
      ];
    }

    case 'details': {
      return [
        {
          encode: ({ encodeBlocks }: DocxEncodeContext) => ({
            children: encodeBlocks(),
            kind: 'group',
          }),
        },
      ];
    }

    case 'lock': {
      return [
        {
          dropped: 'Block lock settings are not exported to Word documents.',
          property: 'locked',
        },
      ];
    }

    case 'audio':
    case 'file':
    case 'video':
    case 'mediaEmbed': {
      return [
        {
          encode: ({ encodeInlines, node }: DocxEncodeContext) => {
            const destination =
              typeof node.sourceUrl === 'string' && node.sourceUrl
                ? node.sourceUrl
                : typeof node.url === 'string' && node.url
                  ? node.url
                  : '';
            if (!destination) return null;
            const label =
              pluginName === 'file' &&
              typeof node.name === 'string' &&
              node.name
                ? node.name
                : destination;
            const linkParagraph: DocxBlock = {
              children: [
                {
                  children: [{ kind: 'text', text: label }],
                  kind: 'link',
                  url: destination,
                },
              ],
              kind: 'paragraph',
            };
            return getPlainText(node.children).length > 0
              ? [
                  linkParagraph,
                  { children: encodeInlines(), kind: 'paragraph' },
                ]
              : linkParagraph;
          },
        },
      ];
    }

    case 'reference': {
      return [
        {
          encode: ({ node }: DocxEncodeContext) => ({
            kind: 'text',
            text:
              (typeof node.alias === 'string' && node.alias) ||
              (typeof node.label === 'string' && node.label) ||
              (typeof node.ref === 'string' && node.ref) ||
              '',
          }),
        },
      ];
    }

    case 'upload':
    case 'board': {
      return [{ encode: () => null }];
    }

    default: {
      return [];
    }
  }
};
