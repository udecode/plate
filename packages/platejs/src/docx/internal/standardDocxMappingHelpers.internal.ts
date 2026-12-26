import {
  type Descendant,
  type DocumentValue,
  getNodeAt,
  getPlainText,
  isElementNode,
  MAIN_ROOT_KEY,
  type RootKey,
} from '../../core';
import type {
  DocxMarkDecodeContext,
  DocxMarkEncodeContext,
  DocxTabStop,
  PluginFormatRegistry,
  PluginFormatSchemaView,
} from './docxMappingTypes.internal';
import { isRecord, readNamedRootChildren } from './plateViewAdapter.internal';

export type StandardDocxMappingEntry = Readonly<{
  decode?: (ctx: never) => unknown;
  dropped?: string;
  encode?: (ctx: never) => unknown;
  mark?: string;
  node?: string;
  property?: string;
}>;

export type BooleanDocxMarkKey =
  | 'bold'
  | 'code'
  | 'highlight'
  | 'italic'
  | 'kbd'
  | 'strikethrough'
  | 'underline';

export type StringDocxMarkKey = 'backgroundColor' | 'color';

export const createBooleanMarkMapping = (
  key: BooleanDocxMarkKey,
  docxKey: BooleanDocxMarkKey = key
): readonly StandardDocxMappingEntry[] => [
  {
    decode: ({ value }: DocxMarkDecodeContext<typeof docxKey>) =>
      value ? true : undefined,
    encode: ({ value }: DocxMarkEncodeContext) =>
      value ? { [docxKey]: true } : null,
    mark: docxKey,
  },
];

export const createStringMarkMapping = (
  key: StringDocxMarkKey,
  docxKey: StringDocxMarkKey = key
): readonly StandardDocxMappingEntry[] => [
  {
    decode: ({ value }: DocxMarkDecodeContext<typeof docxKey>) => value,
    encode: ({ value }: DocxMarkEncodeContext) =>
      isNonBlankString(value) ? { [docxKey]: value } : null,
    mark: docxKey,
  },
];

export const isPositiveFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

export const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export const isNonBlankString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

export const isDurableHeadingId = (value: unknown): value is string =>
  isNonBlankString(value) && !value.startsWith('r');

const ALIGNMENTS = new Set([
  'center',
  'end',
  'justify',
  'left',
  'right',
  'start',
]);
export const isAlignment = (
  value: unknown
): value is 'center' | 'end' | 'justify' | 'left' | 'right' | 'start' =>
  typeof value === 'string' && ALIGNMENTS.has(value);

export const isLineHeight = (value: unknown): value is number =>
  isPositiveFiniteNumber(value) && value <= 10;

export const isParagraphSpacing = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 1000;

const FONT_SIZE_UNIT_SCALE: Readonly<Record<string, number>> = {
  em: 12,
  pt: 1,
  px: 0.75,
  rem: 12,
};

export const parseFontSizePt = (raw: string): number | undefined => {
  const match = /^(\d+(?:\.\d+)?)\s*(pt|px|rem|em)?$/.exec(
    raw.trim().toLowerCase()
  );
  if (!match) return undefined;
  const num = Number.parseFloat(match[1]);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  const scale = match[2] ? FONT_SIZE_UNIT_SCALE[match[2]] : 1;
  return scale === 1 ? num : Math.round(num * scale * 100) / 100;
};

export const isNonZeroIndentPx = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value !== 0;

const OFFSET_UNIT_SCALE: Readonly<Record<string, number>> = {
  cm: 96 / 2.54,
  in: 96,
  mm: 96 / 25.4,
  pt: 1 / 0.75,
};

export const resolveOffsetPx = (offset: unknown, unit: unknown): number => {
  const num = isPositiveFiniteNumber(offset) ? offset : 24;
  return typeof unit === 'string' && unit in OFFSET_UNIT_SCALE
    ? num * OFFSET_UNIT_SCALE[unit]
    : num;
};

export const isExactIndentStep = (px: number, offsetPx: number): boolean => {
  if (offsetPx <= 0) return false;
  const ratio = px / offsetPx;
  const rounded = Math.round(ratio);
  return rounded >= 1 && Math.abs(ratio - rounded) <= 0.02;
};

export const clampToIndentMax = (
  level: number,
  indentMax: unknown
): number | null => {
  if (!isPositiveSafeInteger(level)) return null;
  return isPositiveSafeInteger(indentMax) ? Math.min(level, indentMax) : level;
};

export const clampIndentPxToMax = (
  px: number,
  indentMax: unknown,
  offsetPx: number
): number | null => {
  if (!isPositiveFiniteNumber(px)) return null;
  return isPositiveSafeInteger(indentMax) && offsetPx > 0
    ? Math.min(px, indentMax * offsetPx)
    : px;
};

const isValidTabStop = (item: unknown): item is DocxTabStop =>
  isRecord(item) &&
  (item.alignment === 'left' ||
    item.alignment === 'center' ||
    item.alignment === 'right') &&
  isPositiveFiniteNumber(item.positionPx);

export const normalizeTabStops = (raw: unknown): DocxTabStop[] =>
  Array.isArray(raw)
    ? raw
        .filter(isValidTabStop)
        .map(({ alignment, positionPx }) => ({ alignment, positionPx }))
        .sort((a, b) => a.positionPx - b.positionPx)
    : [];

export const isParagraphTabStops = (
  value: unknown
): value is readonly DocxTabStop[] =>
  Array.isArray(value) && value.length > 0 && value.every(isValidTabStop);

export const resolveTocExportHeadings = ({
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
  const rawLive = tocRead?.headings?.();
  if (rawLive !== undefined) {
    return rawLive.map((h) => {
      const target =
        Array.isArray(h.path) && h.path.length > 0
          ? getNodeAt(document.children, h.path)
          : null;
      const resolvedKey =
        target && isElementNode(target) ? key(target) : undefined;
      return resolvedKey ? { ...h, key: resolvedKey } : h;
    });
  }

  const headingType = registry.type('heading') ?? 'heading';
  const detailsSummaryType =
    registry.type('detailsSummary') ?? 'detailsSummary';
  const headings: Array<{ key: string; level: number; title: string }> = [];
  const visit = (list: readonly Descendant[]) => {
    for (const node of list) {
      if (!isElementNode(node)) continue;
      const isHeading = node.type === headingType;
      if (isHeading || node.type === detailsSummaryType) {
        const rawLevel = Number((node as Record<string, unknown>).level);
        const level = isHeading
          ? Number.isFinite(rawLevel)
            ? Math.min(6, Math.max(1, Math.floor(rawLevel)))
            : 1
          : Number.isFinite(rawLevel) && rawLevel >= 1 && rawLevel <= 6
            ? Math.floor(rawLevel)
            : undefined;
        const title = level ? getPlainText(node.children).trim() : '';
        const headingKey = title ? key(node) : undefined;
        if (level && title && headingKey) {
          headings.push({ key: headingKey, level, title });
        }
      }
      if (node.children.length > 0) visit(node.children);
    }
  };
  visit(readNamedRootChildren(document, root) ?? []);

  const filterHeadings =
    root === MAIN_ROOT_KEY && typeof pluginState.filterHeadings === 'function'
      ? (pluginState.filterHeadings as (h: typeof headings) => typeof headings)
      : undefined;
  return filterHeadings ? filterHeadings(headings) : headings;
};

export const buildDatabaseExportTable = (
  snapshot: unknown
): { columns: string[]; rows: string[][] } => {
  if (!isRecord(snapshot)) return { columns: [], rows: [] };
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
  const formatVal = (raw: unknown, prop?: PropDef): string => {
    if (raw === null || raw === undefined) return '';
    if (typeof raw === 'string') {
      return prop?.options?.find((o) => o.id === raw)?.name ?? raw;
    }
    if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
    if (Array.isArray(raw)) {
      return raw.map((x) => formatVal(x, prop)).join(', ');
    }
    if (isRecord(raw) && typeof raw.label === 'string') return raw.label;
    return JSON.stringify(raw);
  };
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
      ...props.map((p) => formatVal(row.cells?.[p.id], p)),
    ]),
  };
};
