import {
  type CompiledPlugins,
  compilePlugins,
  type DocumentJSON,
  type Editor,
  type EditorSchema,
  type ElementNode,
  type FormatEntry,
  type Json,
  type NodeJSON,
  type Plugin,
  type TextNode,
  formatFacet,
  isElementNode,
  isTextNode,
  schemaFacet,
} from '../../core';
import { nanoid } from '../../core/nanoid';
import type { DocxListItem, NumberedListItem } from './numbering';
import { reviewSourceOf } from './review';
import type { DocxDiagnostic } from './types';
import { deepEqual, defined, fnv1a64Hex, isRecord } from './units';

const NAV_SCHEMES = new Set(['http', 'https', 'mailto', 'tel']);
const IMG_SCHEMES = new Set(['blob', 'data', 'http', 'https']);
const SCRIPT_SCHEMES = new Set(['javascript', 'vbscript']);

export const hasAsciiControl = (s: string): boolean => {
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c <= 0x1f || c === 0x7f) return true;
  }
  return false;
};

export const isCanonicalBlobUri = (url: string): boolean =>
  /^blob:(?:https?:\/\/[^\s/]+|null)\/[0-9a-f-]+$/i.test(url.trim());

const extractUrlScheme = (raw: string): string | null => {
  let cleaned = '';
  for (let i = 0; i < raw.length; i += 1) {
    if (raw.charCodeAt(i) > 0x20) cleaned += raw[i];
  }
  const m = /^([a-z][a-z\d+.-]*):/i.exec(cleaned);
  return m ? m[1].toLowerCase() : null;
};

export const isScriptUrl = (raw: string): boolean => {
  const s = extractUrlScheme(raw);
  return s !== null && SCRIPT_SCHEMES.has(s);
};

export const isScriptCapableUrl = (raw: string): boolean => {
  const s = extractUrlScheme(raw);
  return s !== null && (SCRIPT_SCHEMES.has(s) || s === 'data');
};

export const decideUrl = (
  kind: 'image' | 'navigation',
  rawUrl: string,
  options?: Readonly<{
    allowedSchemes?: readonly string[];
    allowRelative?: boolean;
  }>
):
  | Readonly<{ ok: true; url: string }>
  | Readonly<{ ok: false; reason: string }> => {
  const url = rawUrl.trim();
  if (!url) return { ok: false, reason: 'empty' };
  if (hasAsciiControl(url)) return { ok: false, reason: 'control' };
  const scheme = extractUrlScheme(url);
  if (scheme === null) {
    if (url.startsWith('//')) return { ok: false, reason: 'protocol-relative' };
    if (url.startsWith('#') || options?.allowRelative !== false) {
      return { ok: true, url };
    }
    return { ok: false, reason: 'relative' };
  }
  if (SCRIPT_SCHEMES.has(scheme)) return { ok: false, reason: 'script' };
  const allowed = options?.allowedSchemes
    ? new Set(options.allowedSchemes.map((s) => s.toLowerCase()))
    : kind === 'image'
      ? IMG_SCHEMES
      : NAV_SCHEMES;
  if (!allowed.has(scheme)) return { ok: false, reason: 'scheme' };
  return { ok: true, url };
};

export const isLiveEditor = (source: unknown): source is Editor =>
  isRecord(source) &&
  'doc' in source &&
  'plugins' in source &&
  'state' in source &&
  typeof source.update === 'function';

export type DocxBorder = Readonly<{
  color?: string;
  sizePt?: number;
  style?: 'dashed' | 'dotted' | 'double' | 'none' | 'single';
}>;

export type DocxTabStop = Readonly<{
  alignment: 'center' | 'left' | 'right';
  positionPx: number;
}>;

export type DocxRunMarks = Readonly<{
  backgroundColor?: string;
  bold?: boolean;
  code?: boolean;
  color?: string;
  fontFamily?: string;
  fontSizePt?: number;
  highlight?: boolean | string;
  italic?: boolean;
  kbd?: boolean;
  script?: 'sub' | 'sup';
  strikethrough?: boolean;
  underline?: boolean;
}>;

export type DocxBlockProps = Readonly<{
  align?: 'center' | 'end' | 'justify' | 'left' | 'right' | 'start';
  bookmark?: string;
  firstLineIndentPx?: number;
  indentEndPx?: number;
  indentPx?: number;
  keepLines?: boolean;
  keepNext?: boolean;
  lineHeight?: number;
  list?: DocxListItem;
  pageBreakAfter?: boolean;
  pageBreakBefore?: boolean;
  spaceAfterPx?: number;
  spaceBeforePx?: number;
  tabStops?: readonly DocxTabStop[];
  widowControl?: boolean;
}>;

export type DocxBorderSet = Readonly<{
  bottom?: DocxBorder;
  left?: DocxBorder;
  right?: DocxBorder;
  top?: DocxBorder;
}>;

export type DocxRevision = Readonly<{
  at: number;
  author: string;
  id: number;
  move?: string;
}>;

export type DocxReviewRun = Readonly<{
  deletion: DocxRevision | null;
  format: (DocxRevision & Readonly<{ previous: DocxRunMarks }>) | null;
  insertionsOuterFirst: readonly DocxRevision[];
}>;

export type DocxParagraphBreakRevision = Readonly<{
  kind: 'del' | 'ins';
  revision: DocxRevision;
}>;

export type DocxRowRevision = Readonly<{
  kind: 'del' | 'ins';
  revision: DocxRevision;
}>;

export type DocxCellRevision = Readonly<{
  kind: 'del' | 'ins';
  revision: DocxRevision;
}>;

export type DocxTableGridRevision = Readonly<{
  acceptedWidthsPx?: readonly number[];
  revision: DocxRevision;
}>;

export type DocxTablePropertyRevision = Readonly<{
  acceptedMarginLeftPx?: number;
  acceptedWidthsPx?: readonly number[];
  revision: DocxRevision;
}>;

export type DocxRowPropertyRevision = Readonly<{
  acceptedMinHeightPx?: number;
  revision: DocxRevision;
}>;

export type DocxCellPropertyRevision = Readonly<{
  acceptedBackgroundColor?: string;
  acceptedBorders?: DocxBorderSet;
  acceptedVerticalAlign?: 'bottom' | 'center' | 'top';
  revision: DocxRevision;
}>;

export type ResolvedDocxImage = Readonly<{
  bytes: Uint8Array;
  extension: string;
  height: number;
  mimeType: string;
  width: number;
}>;

export type DocxParagraphStyleName =
  | 'Heading1'
  | 'Heading2'
  | 'Heading3'
  | 'Heading4'
  | 'Heading5'
  | 'Heading6'
  | 'Normal'
  | 'Quote';

export type DocxInline =
  | Readonly<{
      kind: 'text';
      marks?: DocxRunMarks;
      previousMarks?: DocxRunMarks;
      reviewRun?: DocxReviewRun;
      text: string;
    }>
  | Readonly<{ kind: 'lineBreak'; reviewRun?: DocxReviewRun }>
  | Readonly<{
      instruction: string;
      kind: 'wordField';
      reviewRun?: DocxReviewRun;
      text: string;
    }>
  | Readonly<{
      kind: 'mention';
      label?: string;
      ref: string;
      reviewRun?: DocxReviewRun;
    }>
  | Readonly<{ id: number; kind: 'commentRangeEnd' | 'commentRangeStart' }>
  | Readonly<{
      children: readonly DocxInline[];
      kind: 'link';
      target: string;
      targetKind: 'bookmark' | 'external';
    }>
  | Readonly<{
      kind: 'inlineEquation';
      latex: string;
      omml: string;
      reviewRun?: DocxReviewRun;
    }>
  | Readonly<{
      alt?: string;
      heightPx?: number;
      image: ResolvedDocxImage;
      kind: 'inlineImage';
      reviewRun?: DocxReviewRun;
      widthPx?: number;
    }>
  | Readonly<{
      id: number;
      kind: 'footnoteReference';
      ref: string;
      reviewRun?: DocxReviewRun;
    }>;

export type DocxTableCell = Readonly<{
  backgroundColor?: string;
  borders?: DocxBorderSet;
  cellRevision?: DocxCellRevision;
  children: readonly DocxBlock[];
  colSpan?: number;
  header?: boolean;
  isCalloutIcon?: boolean;
  propertyRevision?: DocxCellPropertyRevision;
  rowSpan?: number;
  verticalAlign?: 'bottom' | 'center' | 'top';
  widthPct?: number;
  widthPx?: number;
}>;

export type DocxTableRow = Readonly<{
  cantSplit?: boolean;
  cells: readonly DocxTableCell[];
  header?: boolean;
  minHeightPx?: number;
  propertyRevision?: DocxRowPropertyRevision;
  rowRevision?: DocxRowRevision;
}>;

type DocxBlockBase = Readonly<{
  listItem?: NumberedListItem;
  mainBlockIndex?: number;
}>;

export type DocxParagraph = DocxBlockBase &
  DocxBlockProps &
  Readonly<{
    children: readonly DocxInline[];
    codeLanguage?: string;
    isCheckedTaskContinuation?: boolean;
    isCodeBlock?: boolean;
    kind: 'paragraph';
    namedBookmark?: string;
    paragraphBreakRevision?: DocxParagraphBreakRevision;
    previousAlign?: DocxBlockProps['align'];
    previousStyle?: 'HTMLPreformatted' | DocxParagraphStyleName;
    reviewRun?: DocxReviewRun;
    structureRevision?: DocxRevision;
    style?: DocxParagraphStyleName;
  }>;

export type DocxTable = DocxBlockBase &
  Readonly<{
    borders?: 'default' | 'none';
    calloutVariant?: string;
    columnWidthsPx?: readonly number[];
    gridRevision?: DocxTableGridRevision;
    isCallout?: boolean;
    kind: 'table';
    marginLeftPx?: number;
    propertyRevision?: DocxTablePropertyRevision;
    rows: readonly DocxTableRow[];
  }>;

export type DocxBlock =
  | DocxParagraph
  | DocxTable
  | (DocxBlockBase &
      Readonly<{
        alt?: string;
        caption?: readonly DocxInline[];
        heightPx?: number;
        image: ResolvedDocxImage;
        kind: 'blockImage';
        reviewRun?: DocxReviewRun;
        widthPx?: number;
      }>)
  | (DocxBlockBase &
      Readonly<{
        kind: 'blockEquation';
        latex: string;
        omml: string;
        reviewRun?: DocxReviewRun;
      }>)
  | (DocxBlockBase &
      Readonly<{
        kind: 'horizontalRule' | 'pageBreak';
        reviewRun?: DocxReviewRun;
      }>)
  | (DocxBlockBase &
      Readonly<{
        children: readonly DocxBlock[];
        kind: 'blockquote';
      }>)
  | (DocxBlockBase &
      Readonly<{
        captionCategory?: string;
        children: readonly DocxBlock[];
        kind: 'toc';
        reviewRun?: DocxReviewRun;
      }>);

export type DocxFootnote = Readonly<{
  blocks: readonly DocxBlock[];
  id: number;
  ref: string;
}>;

export type DocxCommentEntry = Readonly<{
  blocks: readonly DocxBlock[];
  comment: import('./types').DocxComment;
  id: number;
  paragraphId: string;
  parentId?: number;
}>;

export type DocxDoc = Readonly<{
  blocks: readonly DocxBlock[];
  comments: readonly DocxCommentEntry[];
  diagnostics: readonly DocxDiagnostic[];
  footnotes: readonly DocxFootnote[];
  renderedRoots: ReadonlySet<string>;
  reviewLayout?: Readonly<Record<string, string>>;
  reviewRecords?: NonNullable<DocumentJSON['records']>;
  storyBlocks: ReadonlyMap<string, readonly DocxBlock[]>;
}>;

export type ListType = 'bulleted' | 'numbered' | 'task';
export type ListStyle = string;
type ListLevel = Readonly<{
  label?: string;
  restartAfter?: number;
  start?: number;
  style?: ListStyle;
}>;
export type ListLevels = Readonly<Record<string, ListLevel>>;
export type ListStyleScheme = Readonly<{
  bulleted?: readonly ListStyle[];
  numbered?: readonly ListStyle[];
}>;
export type ListElement = ElementNode & {
  readonly checked?: boolean;
  readonly indent?: number;
  readonly listId?: string;
  readonly listLevels?: ListLevels;
  readonly listRestart?: number;
  readonly listStart?: number;
  readonly listStyle?: ListStyle;
  readonly listType?: ListType;
};

const BULLET_ONLY = new Set(['disc', 'circle', 'square']);
const NUMBERED_ONLY = new Set([
  'decimal',
  'decimal-leading-zero',
  'lower-alpha',
  'lower-alpha-bracket-end',
  'lower-roman',
  'upper-alpha',
  'upper-alpha-bracket-end',
  'upper-roman',
]);
const LEVEL_RE = /%[1-9]\d*/;

export const isCompatibleLevelStyle = (
  type: ListType,
  style: string | undefined
): style is ListStyle =>
  typeof style === 'string' &&
  style.length > 0 &&
  (type === 'numbered'
    ? !BULLET_ONLY.has(style)
    : type === 'bulleted' && !NUMBERED_ONLY.has(style));

export const isCompatibleLevelLabel = (
  type: ListType,
  label: string | undefined
): label is string =>
  typeof label === 'string' &&
  label.length > 0 &&
  (type === 'numbered' ? LEVEL_RE.test(label) : type === 'bulleted');

export const isListLevels = (v: unknown): v is ListLevels => {
  if (!isRecord(v)) return false;
  for (const [k, entry] of Object.entries(v)) {
    if (!/^[1-9]\d*$/.test(k) || !isRecord(entry)) return false;
    if (entry.style !== undefined && typeof entry.style !== 'string') {
      return false;
    }
    if (entry.label !== undefined && typeof entry.label !== 'string') {
      return false;
    }
    if (
      entry.start !== undefined &&
      (!Number.isSafeInteger(entry.start) || (entry.start as number) < 0)
    ) {
      return false;
    }
    if (
      entry.restartAfter !== undefined &&
      (!Number.isSafeInteger(entry.restartAfter) ||
        (entry.restartAfter as number) < 0)
    ) {
      return false;
    }
  }
  return Object.keys(v).length > 0;
};

export const resolveElementListStyle = (
  el: ListElement,
  scheme?: ListStyleScheme
): string | undefined => {
  if (el.listType === 'task') return 'task';
  const depth =
    typeof el.indent === 'number' &&
    Number.isSafeInteger(el.indent) &&
    el.indent >= 1
      ? el.indent
      : 1;
  const lvlStyle = el.listLevels?.[String(depth)]?.style;
  if (el.listType && isCompatibleLevelStyle(el.listType, lvlStyle)) {
    return lvlStyle;
  }
  if (el.listType && isCompatibleLevelStyle(el.listType, el.listStyle)) {
    return el.listStyle;
  }
  const palette =
    el.listType === 'numbered'
      ? (scheme?.numbered ?? ['decimal'])
      : (scheme?.bulleted ?? ['disc']);
  return palette[(depth - 1) % palette.length];
};

/** Width in kernel numeric positions matching `kernel/model/slice.ts`. */
export const nodeWidth = (schema: EditorSchema, node: NodeJSON): number => {
  if (!isElementNode(node)) return node.text.length;
  if (schema.nodes.get(node.type)?.void) return 1;
  return node.children.reduce(
    (sum, child) => sum + nodeWidth(schema, child),
    2
  );
};

export const plainTextOfNodes = (nodes: readonly NodeJSON[]): string =>
  nodes
    .map((n) => (isTextNode(n) ? n.text : plainTextOfNodes(n.children)))
    .join('');

const textMarksOf = (node: TextNode): Record<string, Json> => {
  const out: Record<string, Json> = {};
  for (const [k, v] of Object.entries(node)) {
    if (k !== 'text' && v !== undefined) out[k] = v;
  }
  return out;
};

/** Coalesce adjacent text nodes with identical marks. Preserves numeric positions identically. */
export const coalesceTextRuns = (nodes: readonly NodeJSON[]): NodeJSON[] => {
  const out: NodeJSON[] = [];
  for (const node of nodes) {
    if (isTextNode(node)) {
      const prev = out.at(-1);
      if (
        prev &&
        isTextNode(prev) &&
        deepEqual(textMarksOf(prev), textMarksOf(node))
      ) {
        out[out.length - 1] = { ...prev, text: prev.text + node.text };
      } else {
        out.push(node);
      }
    } else {
      out.push({ ...node, children: coalesceTextRuns(node.children) });
    }
  }
  return out;
};

const schemaFingerprint = (schema: EditorSchema): string => {
  const k = schema.kernel(schema);
  const stable = {
    marks: Object.keys(k.marks)
      .sort()
      .map((m) => [m, k.marks[m]]),
    nodes: Object.keys(k.nodes)
      .sort()
      .map((n) => [n, k.nodes[n]]),
    roots: k.roots,
  };
  return fnv1a64Hex(JSON.stringify(stable));
};

export type DocxTarget = Readonly<{
  compiled: CompiledPlugins;
  defaultBlockType: string;
  docxRules: ReadonlyMap<string, readonly FormatEntry[]>;
  fingerprint: string;
  hasReview: boolean;
  linkType: string | null;
  plugins: readonly Plugin[];
  schema: EditorSchema;
}>;

const resolveType = (
  compiled: CompiledPlugins,
  schema: EditorSchema,
  candidates: readonly string[]
): string | null => {
  for (const key of candidates) {
    if (schema.nodes.has(key)) return key;
    if (compiled.keys.has(key)) {
      const t = compiled.options.get(key)?.type;
      return typeof t === 'string' ? t : key;
    }
  }
  return null;
};

export const compileDocxTarget = (
  plugins: readonly Plugin[] | CompiledPlugins
): DocxTarget => {
  const compiled = 'getFacet' in plugins ? plugins : compilePlugins(plugins);
  const schema = compiled.getFacet(schemaFacet);
  const formatMap = compiled.getFacet(formatFacet);
  const rawDocxRules = formatMap.get('docx') ?? new Map();
  const docxRules = new Map<string, readonly FormatEntry[]>(rawDocxRules);
  for (const [key, entries] of rawDocxRules) {
    const typeOpt = compiled.options.get(key)?.type;
    if (typeof typeOpt === 'string' && typeOpt !== key) {
      const existing = docxRules.get(typeOpt) ?? [];
      docxRules.set(typeOpt, [...existing, ...entries]);
    }
  }
  const defaultBlockType = schema.nodes.has('paragraph')
    ? 'paragraph'
    : schema.nodes.has('p')
      ? 'p'
      : ([...schema.nodes.values()].find((n) => !n.inline && !n.void)?.type ??
        'paragraph');
  const linkType = resolveType(compiled, schema, ['a', 'link']);
  const hasReview = reviewSourceOf(compiled) !== undefined;
  return {
    compiled,
    defaultBlockType,
    docxRules,
    fingerprint: schemaFingerprint(schema),
    hasReview,
    linkType,
    plugins: compiled.input,
    schema,
  };
};

export const hasTypeOrPlugin = (
  target: DocxTarget,
  ...names: readonly string[]
): string | null => resolveType(target.compiled, target.schema, names);

export const hasMarkOrPlugin = (
  target: DocxTarget,
  ...names: readonly string[]
): string | null => {
  for (const name of names) {
    if (target.schema.marks.has(name) || target.compiled.keys.has(name)) {
      return name;
    }
  }
  return null;
};

export const hasPropOrPlugin = (
  target: DocxTarget,
  prop: string,
  pluginKey?: string
): boolean =>
  target.schema.properties.has(prop) ||
  (pluginKey !== undefined && target.compiled.keys.has(pluginKey)) ||
  target.compiled.keys.has(prop);

/** Fit a DocumentJSON tree to an EditorSchema without legacy core bridges. */
export const fitDocxDocument = (
  doc: DocumentJSON,
  target: DocxTarget,
  options?: Readonly<{ mintIds?: boolean }>
): DocumentJSON => {
  const { defaultBlockType, schema } = target;
  const mint = Boolean(options?.mintIds || target.compiled.keys.has('nodeId'));

  const makeDefault = (): ElementNode =>
    defined({
      children: [{ text: '' }],
      id: mint ? nanoid(10) : undefined,
      type: defaultBlockType,
    });

  const fitList = (nodes: readonly NodeJSON[], isRoot: boolean): NodeJSON[] => {
    const out: NodeJSON[] = [];
    for (const raw of nodes) {
      if (isTextNode(raw)) {
        out.push(raw);
        continue;
      }
      if (!isElementNode(raw)) continue;
      const spec = schema.nodes.get(raw.type);
      const isVoid = Boolean(spec?.void);
      const isInline = Boolean(spec?.inline);
      let children: NodeJSON[] = isVoid
        ? [{ text: '' }]
        : fitList(Array.isArray(raw.children) ? raw.children : [], false);
      if (children.length === 0) {
        const expectsBlocks =
          !isVoid &&
          !isInline &&
          spec?.content !== undefined &&
          !/\btext\b/.test(spec.content);
        children = expectsBlocks ? [makeDefault()] : [{ text: '' }];
      }
      const next: Record<string, unknown> = { ...raw, children };
      if (mint && (typeof next.id !== 'string' || next.id.length === 0)) {
        next.id = nanoid(10);
      }
      out.push(next as NodeJSON);
    }
    const coalesced = coalesceTextRuns(out);
    if (isRoot && coalesced.length === 0) coalesced.push(makeDefault());
    return coalesced;
  };

  const children = fitList(doc.children, true);
  const roots = doc.roots
    ? Object.fromEntries(
        Object.entries(doc.roots).map(([k, v]) => [k, fitList(v, true)])
      )
    : undefined;
  return defined({
    children,
    meta: doc.meta && Object.keys(doc.meta).length > 0 ? doc.meta : undefined,
    records:
      doc.records && Object.keys(doc.records).length > 0
        ? doc.records
        : undefined,
    roots: roots && Object.keys(roots).length > 0 ? roots : undefined,
  });
};

export const isQuoteParagraphBlock = (
  block: DocxBlock
): block is DocxParagraph =>
  block.kind === 'paragraph' &&
  !block.listItem &&
  !block.isCodeBlock &&
  (!block.style || block.style === 'Quote');

export const attachReviewRunToInlines = (
  inlines: readonly DocxInline[],
  reviewRun: DocxReviewRun | undefined
): readonly DocxInline[] => {
  if (!reviewRun) return inlines;
  return inlines.map((inline): DocxInline => {
    switch (inline.kind) {
      case 'commentRangeEnd':
      case 'commentRangeStart': {
        return inline;
      }
      case 'link': {
        return {
          ...inline,
          children: attachReviewRunToInlines(inline.children, reviewRun),
        };
      }
      default: {
        return inline.reviewRun ? inline : { ...inline, reviewRun };
      }
    }
  });
};
