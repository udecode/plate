import type { Editor, ElementNode, Path } from '../../../core';
import { docxLossyContent } from '../../internal/diagnostics';
import type * as M from '../../internal/docxMappingTypes.internal';
import type { NumberedListItem as DocxListItem } from '../../internal/numbering';
import * as A from '../../internal/plateAdapter.internal';
import { filterAuthoredReviewRecords } from '../../internal/reviewPart';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import {
  anchorCommentsOnAst,
  attachReviewBindings,
  buildScopedReviewRecords,
  collectChangeIdsDeep,
  stripDroppedReviewRecords,
} from './compileReview.internal';
import { compileStorySync } from './compileStory.internal';
import type { ResolvedDocxImage } from './outputSafety';
import type * as R from './reviewProjection';
import type { DocxExportStyles, DocxRunStyle } from './wordStyles';

export type { DocxListItem };

type Mut<T> = { -readonly [K in keyof T]: T[K] };
type ParagraphStyleName =
  | 'Heading1'
  | 'Heading2'
  | 'Heading3'
  | 'Heading4'
  | 'Heading5'
  | 'Heading6'
  | 'Normal'
  | 'Quote';

export type CompiledLinkRevision =
  | { readonly kind: 'unwrap' | 'wrap'; readonly revision: R.DocxRevision }
  | {
      readonly kind: 'urlChange';
      readonly previousTarget: string;
      readonly previousTargetKind: 'bookmark' | 'external';
      readonly revision: R.DocxRevision;
    };

type TextProps = Readonly<{
  kind: 'text';
  lookMarks?: DocxRunStyle;
  marks?: M.DocxRunMarks;
  placeholder?: 'equation' | 'toc' | true;
  previousMarks?: M.DocxRunMarks;
  reviewRun?: R.ReviewRun;
  text: string;
}>;
type ImgProps = Readonly<{
  alt?: string;
  heightPx?: number;
  kind: 'inlineImage';
  reviewRun?: R.ReviewRun;
  widthPx?: number;
}>;
type LeafInline =
  | Readonly<{ kind: 'lineBreak'; reviewRun?: R.ReviewRun }>
  | Readonly<{
      instruction: string;
      kind: 'wordField';
      reviewRun?: R.ReviewRun;
      text: string;
    }>
  | Readonly<{
      kind: 'mention';
      label?: string;
      ref: string;
      reviewRun?: R.ReviewRun;
    }>
  | Readonly<{ id: number; kind: 'commentRangeEnd' | 'commentRangeStart' }>
  | Readonly<{ kind: 'bookmarkEnd' | 'bookmarkStart'; name: string }>;

type CellProps = {
  backgroundColor?: string;
  borders?: Readonly<{
    bottom?: M.DocxBorder;
    left?: M.DocxBorder;
    right?: M.DocxBorder;
    top?: M.DocxBorder;
  }>;
  cellRevision?: R.CellRevision;
  colSpan?: number;
  header?: boolean;
  isCalloutIcon?: boolean;
  propertyRevision?: R.CellPropertyRevision;
  rowSpan?: number;
  verticalAlign?: 'bottom' | 'center' | 'top';
  widthPct?: number;
  widthPx?: number;
};
type RowProps = {
  cantSplit?: boolean;
  header?: boolean;
  minHeightPx?: number;
  propertyRevision?: R.RowPropertyRevision;
  rowRevision?: R.RowRevision;
};
type BlockMeta = {
  isCheckedTaskContinuation?: boolean;
  listItem?: DocxListItem;
  mainBlockIndex?: number;
  reviewBlockEnd?: readonly string[];
  reviewBlockStart?: readonly string[];
};
type ParaProps = Mut<M.DocxBlockProps> & {
  bookmarkAliases?: readonly string[];
  codeLanguage?: string;
  isCodeBlock?: boolean;
  kind: 'paragraph';
  namedBookmark?: string;
  paragraphBreakRevision?: R.ParagraphBreakRevision;
  previousAlign?: M.DocxBlockProps['align'];
  previousFirstLineIndentPx?: number;
  previousIndentEndPx?: number;
  previousIndentPx?: number;
  previousLineHeight?: number;
  previousListItem?: DocxListItem;
  previousSpaceAfterPx?: number;
  previousSpaceBeforePx?: number;
  previousStyle?: 'HTMLPreformatted' | ParagraphStyleName;
  reviewRun?: R.ReviewRun;
  structureRevision?: R.DocxRevision;
  style?: ParagraphStyleName;
};
type TblProps = {
  borders?: 'default' | 'none';
  calloutVariant?: string;
  columnWidthsPx?: readonly number[];
  gridRevision?: R.TableGridRevision;
  isCallout?: boolean;
  kind: 'table';
  marginLeftPx?: number;
  propertyRevision?: R.TablePropertyRevision;
};
type BlkImgProps = {
  alt?: string;
  heightPx?: number;
  kind: 'blockImage';
  previousHeightPx?: number;
  previousWidthPx?: number;
  reviewRun?: R.ReviewRun;
  structureRevision?: R.DocxRevision;
  widthPx?: number;
};
type BlockUnion<B, Blk, Inl, Row, ImgX, EqX> =
  | (B & ParaProps & { children: Inl })
  | (B & TblProps & { rows: Row })
  | (B & BlkImgProps & ImgX)
  | (B & {
      kind: 'blockEquation';
      latex: string;
      reviewRun?: R.ReviewRun;
      structureRevision?: R.DocxRevision;
    } & EqX)
  | (B & { kind: 'horizontalRule' | 'pageBreak'; reviewRun?: R.ReviewRun })
  | (B & { children: Blk; kind: 'blockquote' })
  | (B & {
      captionCategory?: string;
      children: Blk;
      kind: 'toc';
      reviewRun?: R.ReviewRun;
    });

export type TextProvenance = Readonly<{
  length: number;
  occurrence: number;
  order: number;
  path: Path;
  pathKey: string;
  root: string;
}>;
export type PendingInline =
  | (Mut<TextProps> & {
      provenance?: TextProvenance;
      sliceEnd?: number;
      sliceStart?: number;
    })
  | LeafInline
  | {
      children: PendingInline[];
      kind: 'link';
      linkRevision?:
        | { kind: 'unwrap' | 'wrap'; revision: R.DocxRevision }
        | { kind: 'urlChange'; previousUrl: string; revision: R.DocxRevision };
      url: string;
    }
  | {
      kind: 'inlineEquation';
      latex: string;
      previousLatex?: string;
      reviewRun?: R.ReviewRun;
    }
  | (Mut<ImgProps> & { url: string })
  | {
      id?: number;
      kind: 'footnoteReference';
      ref: string;
      reviewRun?: R.ReviewRun;
    }
  | { kind: 'voidAnchor'; provenance: TextProvenance };

type PendingTableRow = RowProps & {
  cells: Array<CellProps & { children: PendingBlock[] }>;
};
export type PendingBlockBase = Omit<
  BlockMeta,
  'reviewBlockEnd' | 'reviewBlockStart'
> & {
  reviewBlockEnd?: string[];
  reviewBlockStart?: string[];
  roots: Set<string>;
  sourcePath?: Path;
  sourceRoot?: string;
  voidAnchors?: PendingInline[];
};
export type PendingBlock =
  | BlockUnion<
      PendingBlockBase,
      PendingBlock[],
      PendingInline[],
      PendingTableRow[],
      { caption?: PendingInline[]; previousUrl?: string; url: string },
      { previousLatex?: string }
    >
  | (PendingBlockBase & {
      children: PendingBlock[];
      kind: 'footnoteDefinition';
      ref: string;
    });

export type CompiledInline =
  | TextProps
  | LeafInline
  | Readonly<{
      children: readonly CompiledInline[];
      kind: 'link';
      linkRevision?: CompiledLinkRevision;
      target: string;
      targetKind: 'bookmark' | 'external';
    }>
  | Readonly<{
      kind: 'inlineEquation';
      latex: string;
      omml: string;
      previousOmml?: string;
      reviewRun?: R.ReviewRun;
    }>
  | (ImgProps & Readonly<{ image: ResolvedDocxImage }>)
  | Readonly<{
      id: number;
      kind: 'footnoteReference';
      ref: string;
      reviewRun?: R.ReviewRun;
    }>;

type CompiledTableCell = Readonly<
  CellProps & { children: readonly CompiledBlock[] }
>;
export type CompiledTableRow = Readonly<
  RowProps & { cells: readonly CompiledTableCell[] }
>;
export type CompiledCommentMarker = Extract<
  CompiledInline,
  { kind: 'commentRangeEnd' | 'commentRangeStart' }
>;
export type CompiledBlockCommon = Readonly<
  BlockMeta & { commentMarkers?: readonly CompiledCommentMarker[] }
>;
export type CompiledBlock = Readonly<
  BlockUnion<
    CompiledBlockCommon,
    readonly CompiledBlock[],
    readonly CompiledInline[],
    readonly CompiledTableRow[],
    {
      caption?: readonly CompiledInline[];
      image: ResolvedDocxImage;
      previousImage?: ResolvedDocxImage;
    },
    { omml: string; previousOmml?: string }
  >
>;
export type CompiledParagraph = Extract<CompiledBlock, { kind: 'paragraph' }>;
export type CompiledTable = Extract<CompiledBlock, { kind: 'table' }>;
export type CompiledComment = Readonly<{
  blocks: readonly CompiledBlock[];
  comment: DocxComment;
  id: number;
  paragraphId: string;
}>;
export type CompiledFootnote = Readonly<{
  blocks: readonly CompiledBlock[];
  id: number;
  ref: string;
}>;
export type CompiledDocxDocument = Readonly<{
  blocks: readonly CompiledBlock[];
  comments: readonly CompiledComment[];
  diagnostics: readonly DocxDiagnostic[];
  footnotes: readonly CompiledFootnote[];
  renderedRoots: ReadonlySet<string>;
  reviewBindings: readonly R.PreparedDocxReviewBinding[];
  reviewRecords: A.EditorDocumentRecords | undefined;
  storyBlocks?: ReadonlyMap<string, readonly CompiledBlock[]>;
}>;

type FragmentPayload =
  | { blocks: PendingBlock[]; kind: 'blocks'; rootsUsed: ReadonlySet<string> }
  | {
      inlines: PendingInline[];
      kind: 'inlines';
      rootsUsed: ReadonlySet<string>;
    };

const FRAGMENT_PAYLOADS = new WeakMap<object, FragmentPayload>();
export const createFragment = (
  payload: FragmentPayload
): M.DocxEncodedFragment => {
  const handle = {} as M.DocxEncodedFragment;
  FRAGMENT_PAYLOADS.set(handle, payload);
  return handle;
};
export const readFragment = (v: unknown) =>
  typeof v === 'object' && v !== null ? FRAGMENT_PAYLOADS.get(v) : undefined;

export type NodeLocation = Readonly<{ path: Path; root: string }>;
export type ChildrenLocation = Readonly<{ parentPath: Path; root: string }>;
export type TextSpanRecord = TextProvenance &
  Readonly<{ containerRoots: ReadonlySet<string> }>;
export type MainBlockRenderRecord = {
  count: number;
  duplicateTextPath: boolean;
  firstBlock?: PendingBlock;
  hasForeignRoot: boolean;
  hasSiblingMainBlock: boolean;
  lastBlock?: PendingBlock;
  seenTextPaths: Set<string>;
};
export type PendingFootnote = Readonly<{
  blocks: readonly PendingBlock[];
  id: number;
  ref: string;
}>;
export type StoryCompileResult = Readonly<{
  blocks: PendingBlock[];
  diagnostics: DocxDiagnostic[];
  footnotes: readonly PendingFootnote[];
  hasAsyncAssets: boolean;
  mainBlockRecords: ReadonlyMap<number, MainBlockRenderRecord>;
  renderedRoots: ReadonlySet<string>;
  textSpans: readonly TextSpanRecord[];
}>;
export type PendingCompiledDocx = ReturnType<typeof compileDocxAstSync>;

export const isQuoteParagraphBlock = <
  T extends {
    isCodeBlock?: boolean;
    kind: string;
    listItem?: unknown;
    style?: string;
  },
>(
  b: T
): b is Extract<T, { kind: 'paragraph' }> =>
  b.kind === 'paragraph' &&
  !b.listItem &&
  !b.isCodeBlock &&
  (!b.style || b.style === 'Normal' || b.style === 'Quote');

const REVIEWABLE_INLINES = new Set(
  'footnoteReference inlineEquation inlineImage lineBreak mention text wordField'.split(
    ' '
  )
);
type ReviewableLike =
  | { children: readonly ReviewableLike[]; kind: 'link' }
  | { kind: string; reviewRun?: R.ReviewRun };
export function attachReviewRunToInlines<T extends ReviewableLike>(
  inlines: T[],
  run: R.ReviewRun | undefined
): T[];
export function attachReviewRunToInlines<T extends ReviewableLike>(
  inlines: readonly T[],
  run: R.ReviewRun | undefined
): readonly T[];
export function attachReviewRunToInlines<T extends ReviewableLike>(
  inlines: readonly T[],
  run: R.ReviewRun | undefined
): readonly T[] {
  if (!run) return inlines;
  return inlines.map((i) =>
    i.kind === 'link' && 'children' in i
      ? { ...i, children: attachReviewRunToInlines(i.children, run) }
      : REVIEWABLE_INLINES.has(i.kind) && !('reviewRun' in i && i.reviewRun)
        ? { ...i, reviewRun: run }
        : i
  );
}

export type ElementEncoderEntry = {
  encode: (c: M.DocxEncodeContext) => unknown;
  owner: string;
  plugin: string;
  schema: unknown;
};
type ElementTextEntry = {
  dropped: string;
  plugin: string;
  text: (c: { node: ElementNode }) => string;
  type: string;
};
type MarkEncoderEntry = {
  encode: (c: M.DocxMarkEncodeContext) => M.DocxRunMarks | null;
  key: string;
  owner: string;
  plugin: string;
  schema: unknown;
};
type MarkDroppedEntry = { dropped: string; key: string; plugin: string };
type PropEncoderEntry = {
  encode: (c: M.DocxPropertyEncodeContext) => M.DocxBlockProps | null;
  owner: string;
  plugin: string;
  property: string;
  schema: unknown;
};
type PropDroppedEntry = { dropped: string; plugin: string; property: string };
export type CollectedDocxFormats = {
  elementEncoders: Map<string, ElementEncoderEntry>;
  elementTextFormats: Map<string, ElementTextEntry>;
  markDropped: Map<string, MarkDroppedEntry>;
  markEncoders: Map<string, MarkEncoderEntry>;
  propertyDropped: PropDroppedEntry[];
  propertyEncoders: Map<string, PropEncoderEntry[]>;
  schemaMarks: Map<string, string>;
};

const ALLOWED: Record<string, ReadonlySet<string>> = {
  elementDropped: new Set(['dropped', 'text']),
  elementEncode: new Set(['decode', 'encode', 'node']),
  markDropped: new Set(['dropped']),
  markEncode: new Set(['decode', 'encode', 'mark']),
  propertyDropped: new Set(['dropped', 'property']),
  propertyEncode: new Set(['decode', 'encode', 'property']),
};
const failMap = (owner: string, msg: string): never => {
  throw new Error(`DOCX node mapping "${owner}" ${msg}`);
};
const assertFields = (
  owner: string,
  kind: string,
  decl: Readonly<Record<string, unknown>>,
  key: string
) => {
  for (const f of Object.keys(decl)) {
    if (!ALLOWED[key].has(f)) {
      failMap(owner, `has unknown ${kind} field "${f}".`);
    }
  }
};

const FORMATS_CACHE = new WeakMap<object, CollectedDocxFormats>();
const collectDocxFormats = (editor: Editor) => {
  const owner = A.getEditorRuntimeOwner(editor);
  const model = A.getCompiledPlateModel(owner);
  const cached = FORMATS_CACHE.get(model.revision);
  if (cached) return cached;

  const elementEncoders = new Map<string, ElementEncoderEntry>();
  const elementTextFormats = new Map<string, ElementTextEntry>();
  const markEncoders = new Map<string, MarkEncoderEntry>();
  const markDropped = new Map<string, MarkDroppedEntry>();
  const propertyEncoders = new Map<string, PropEncoderEntry[]>();
  const propertyDropped: PropDroppedEntry[] = [];
  const seen = {
    el: new Map<string, string>(),
    mark: new Map<string, string>(),
    prop: new Map<string, string>(),
  };
  const claim = (
    m: Map<string, string>,
    k: string,
    who: string,
    label: string
  ) => {
    const prior = m.get(k);
    if (prior && prior !== who) {
      throw new Error(
        `DOCX node mappings "${prior}" and "${who}" both target ${label}.`
      );
    }
    m.set(k, who);
  };

  for (const c of A.getPlateNodeMappingContributions(owner, 'docx')) {
    const d = c.declaration;
    const [hasEnc, hasDec, hasDrop] = [
      d.encode !== undefined,
      d.decode !== undefined,
      d.dropped !== undefined,
    ];
    if (hasEnc && hasDrop) {
      failMap(c.owner, 'cannot define both encode and dropped.');
    }
    if (!hasEnc && !hasDrop && !hasDec) {
      failMap(c.owner, 'must define encode, decode, or dropped.');
    }
    if (hasEnc && typeof d.encode !== 'function') {
      failMap(c.owner, 'encode must be a function.');
    }
    if (hasDec && typeof d.decode !== 'function') {
      failMap(c.owner, 'decode must be a function.');
    }
    if (hasDrop && typeof d.dropped !== 'string') {
      failMap(c.owner, 'must define a dropped warning message.');
    }
    if (!hasEnc && !hasDrop) continue;

    if (c.targetType !== null) {
      claim(seen.el, c.targetType, c.owner, `element "${c.targetPlugin}"`);
      elementEncoders.delete(c.targetType);
      elementTextFormats.delete(c.targetType);
      if (hasEnc) {
        assertFields(c.owner, 'element', d, 'elementEncode');
        elementEncoders.set(c.targetType, {
          encode: d.encode as ElementEncoderEntry['encode'],
          owner: c.owner,
          plugin: c.targetPlugin,
          schema: c.schema,
        });
      } else {
        assertFields(c.owner, 'element', d, 'elementDropped');
        if (typeof d.text !== 'function') {
          failMap(c.owner, 'must define dropped and text for an element.');
        }
        elementTextFormats.set(c.targetType, {
          dropped: d.dropped as string,
          plugin: c.targetPlugin,
          text: d.text as ElementTextEntry['text'],
          type: c.targetType,
        });
      }
      continue;
    }

    const hasTextProp =
      c.targetKind === 'mark' ||
      Object.values(
        (c.schema as { properties?: Record<string, { placement?: string }> })
          .properties ?? {}
      ).some((h) => h?.placement === 'text');
    const isElProp =
      c.ownedPropertyKeys.length > 0 &&
      (!hasTextProp || d.property !== undefined);
    if (!isElProp && hasTextProp && c.targetKey) {
      claim(seen.mark, c.targetPlugin, c.owner, `mark "${c.targetPlugin}"`);
      markEncoders.delete(c.targetKey);
      markDropped.delete(c.targetKey);
      if (hasEnc) {
        assertFields(c.owner, 'mark', d, 'markEncode');
        markEncoders.set(c.targetKey, {
          encode: d.encode as MarkEncoderEntry['encode'],
          key: c.targetKey,
          owner: c.owner,
          plugin: c.targetPlugin,
          schema: c.schema,
        });
      } else {
        assertFields(c.owner, 'mark', d, 'markDropped');
        markDropped.set(c.targetKey, {
          dropped: d.dropped as string,
          key: c.targetKey,
          plugin: c.targetPlugin,
        });
      }
      continue;
    }

    if (!isElProp) {
      failMap(
        c.owner,
        'must target an element type, text mark, or element property.'
      );
    }
    if (d.property !== undefined && typeof d.property !== 'string') {
      failMap(c.owner, 'property must be a string.');
    }
    const prop = typeof d.property === 'string' ? d.property : c.targetKey;
    if (!prop || !c.ownedPropertyKeys.includes(prop)) {
      failMap(
        c.owner,
        `must name an element property owned by "${c.targetPlugin}".`
      );
    }
    if (!prop) continue;
    claim(
      seen.prop,
      `${c.targetPlugin}:${prop}`,
      c.owner,
      `property "${prop}" of "${c.targetPlugin}"`
    );

    const dropIdx = propertyDropped.findIndex(
      (e) => e.plugin === c.targetPlugin && e.property === prop
    );
    const list = propertyEncoders.get(prop) ?? [];
    const encIdx = list.findIndex((e) => e.plugin === c.targetPlugin);
    if (hasEnc) {
      assertFields(c.owner, 'property', d, 'propertyEncode');
      if (dropIdx !== -1) propertyDropped.splice(dropIdx, 1);
      const entry = {
        encode: d.encode as PropEncoderEntry['encode'],
        owner: c.owner,
        plugin: c.targetPlugin,
        property: prop,
        schema: c.schema,
      };
      if (encIdx === -1) list.push(entry);
      else list[encIdx] = entry;
      propertyEncoders.set(prop, list);
    } else {
      assertFields(c.owner, 'property', d, 'propertyDropped');
      if (encIdx !== -1) {
        list.splice(encIdx, 1);
        if (!list.length) propertyEncoders.delete(prop);
      }
      const next = {
        dropped: d.dropped as string,
        plugin: c.targetPlugin,
        property: prop,
      };
      if (dropIdx === -1) propertyDropped.push(next);
      else propertyDropped[dropIdx] = next;
    }
  }

  const schemaMarks = new Map<string, string>();
  const rt = A.getPlateRuntime(owner);
  for (const b of model.bindings) {
    if (
      b.kind === 'mark' &&
      b.propertyKey &&
      rt.plugins[b.name]?.enabled !== false
    ) {
      schemaMarks.set(b.propertyKey, b.name);
    }
  }
  const compiled = {
    elementEncoders,
    elementTextFormats,
    markDropped,
    markEncoders,
    propertyDropped,
    propertyEncoders,
    schemaMarks,
  };
  FORMATS_CACHE.set(model.revision, compiled);
  return compiled;
};

const writesQuoteAt = (b: PendingBlock | undefined, end: -1 | 0): boolean =>
  b?.kind === 'blockquote' &&
  (!b.children.length ||
    (() => {
      const c = b.children.at(end);
      return (
        c !== undefined && (isQuoteParagraphBlock(c) || writesQuoteAt(c, end))
      );
    })());

const collectQuoteDiagnostics = (
  blocks: readonly PendingBlock[],
  commentId?: string
): DocxDiagnostic[] => {
  const out: DocxDiagnostic[] = [];
  const place = (p: Path) =>
    commentId === undefined
      ? p.join('.')
      : `${p.join('.')} in comment ${commentId}`;
  const warn = (path: Path, message: string) =>
    out.push({
      code: 'lossy-content',
      feature: 'quote-structure',
      impact: 'lossy',
      message,
      path,
      severity: 'warning',
      ...(commentId === undefined ? {} : { sourceId: commentId }),
    });
  const visit = (items: readonly PendingBlock[], pp: Path) => {
    items.forEach((b, i) => {
      const p = b.sourcePath ?? [...pp, i];
      if (b.kind === 'blockquote') {
        if (writesQuoteAt(items[i - 1], -1) && writesQuoteAt(b, 0)) {
          warn(
            p,
            `The quote at ${place(p)} joins the quote before it in Word.`
          );
        }
        b.children.forEach((c, ci) => {
          const cp = c.sourcePath ?? [...p, ci];
          if (c.kind === 'blockquote') {
            warn(
              cp,
              `The quote at ${place(cp)} merges into the quote around it in Word.`
            );
          } else if (!isQuoteParagraphBlock(c)) {
            warn(cp, `The block at ${place(cp)} exports outside its quote.`);
          }
        });
        visit(b.children, p);
      } else if (b.kind === 'table') {
        for (const r of b.rows) for (const c of r.cells) visit(c.children, p);
      } else if (b.kind === 'footnoteDefinition') visit(b.children, p);
    });
  };
  visit(blocks, []);
  return out;
};

export const extractMainStoryFootnotes = (
  blocks: readonly PendingBlock[],
  diagnostics: DocxDiagnostic[]
) => {
  type FnDef = Extract<PendingBlock, { kind: 'footnoteDefinition' }>;
  const defs = new Map<string, FnDef>();
  const collect = (items: readonly PendingBlock[]) => {
    for (const b of items) {
      if (b.kind === 'footnoteDefinition') {
        if (b.ref && !defs.has(b.ref)) defs.set(b.ref, b);
      } else if (b.kind === 'blockquote' || b.kind === 'toc') {
        collect(b.children);
      } else if (b.kind === 'table') {
        for (const r of b.rows) for (const c of r.cells) collect(c.children);
      }
    }
  };
  collect(blocks);
  if (!defs.size) {
    return { blocks: [...blocks], footnotes: [] as PendingFootnote[] };
  }

  const usedIds = new Set<number>();
  const referenced = new Set<FnDef>();
  const refCounts = new Map<string, number>();
  const footnotes: PendingFootnote[] = [];
  const allocId = (ref: string) => {
    if (/^[1-9]\d*$/.test(ref)) {
      const n = Number.parseInt(ref, 10);
      if (Number.isSafeInteger(n) && n > 0 && !usedIds.has(n)) {
        usedIds.add(n);
        return n;
      }
    }
    let c = 1;
    while (usedIds.has(c)) c += 1;
    usedIds.add(c);
    return c;
  };
  const bindInl = (items: PendingInline[]) => {
    for (const i of items) {
      if (i.kind === 'footnoteReference') {
        const def = defs.get(i.ref);
        if (!def) continue;
        const prior = refCounts.get(i.ref) ?? 0;
        refCounts.set(i.ref, prior + 1);
        if (prior === 1) {
          diagnostics.push(
            docxLossyContent({
              feature: 'footnote',
              message: `Footnote "${i.ref}" was referenced multiple times and exported as separate Word footnotes.`,
            })
          );
        }
        i.id = allocId(i.ref);
        referenced.add(def);
        footnotes.push({ blocks: def.children, id: i.id, ref: i.ref });
      } else if (i.kind === 'link') bindInl(i.children);
    }
  };
  const bindBlk = (items: readonly PendingBlock[]) => {
    for (const b of items) {
      if (b.kind === 'paragraph') bindInl(b.children);
      else if (b.kind === 'blockImage' && b.caption) bindInl(b.caption);
      else if (b.kind === 'blockquote' || b.kind === 'toc') bindBlk(b.children);
      else if (b.kind === 'table') {
        for (const r of b.rows) for (const c of r.cells) bindBlk(c.children);
      }
    }
  };
  const prune = (items: readonly PendingBlock[]): PendingBlock[] => {
    const out: PendingBlock[] = [];
    for (const b of items) {
      if (b.kind === 'footnoteDefinition') {
        if (!referenced.has(b)) out.push(b);
        continue;
      }
      if (b.kind === 'blockquote' || b.kind === 'toc') {
        b.children = prune(b.children);
      } else if (b.kind === 'table') {
        for (const r of b.rows) {
          for (const c of r.cells) c.children = prune(c.children);
        }
      }
      out.push(b);
    }
    return out;
  };
  bindBlk(blocks);
  return { blocks: prune(blocks), footnotes };
};

export const compileDocxAstSync = (
  editor: Editor,
  opts: Readonly<{
    comments: readonly DocxComment[];
    detachedSchema?: A.CompiledEditorSchema;
    document: A.EditorDocumentValue;
    review: R.ReviewProjection | undefined;
    storyRoots?: ReadonlySet<string>;
    styles?: DocxExportStyles;
  }>
) => {
  const formats = collectDocxFormats(editor);
  const diagnostics: DocxDiagnostic[] = [...(opts.review?.diagnostics ?? [])];
  const order = { value: 0 };
  const runStory = (
    doc: A.EditorDocumentValue,
    name: string,
    rev: R.ReviewProjection | undefined,
    diags: DocxDiagnostic[],
    root = A.MAIN_ROOT_KEY
  ) =>
    compileStorySync(
      editor,
      doc,
      name,
      formats,
      opts.styles,
      rev,
      diags,
      opts.detachedSchema,
      root,
      order
    );

  const mainStory = runStory(opts.document, 'body', opts.review, diagnostics);
  const pendingStoryRoots = new Map<string, StoryCompileResult>();
  const renderedRoots = new Set<string>(mainStory.renderedRoots);
  const allBlocks: PendingBlock[] = [...mainStory.blocks];
  const allSpans: TextSpanRecord[] = [...mainStory.textSpans];

  if (opts.storyRoots?.size && opts.document.roots) {
    for (const k of opts.storyRoots) {
      const nodes = Object.hasOwn(opts.document.roots, k)
        ? opts.document.roots[k]
        : undefined;
      if (!nodes) continue;
      const story = runStory(
        { children: nodes },
        `story:${k}`,
        opts.review,
        diagnostics,
        k
      );
      pendingStoryRoots.set(k, story);
      renderedRoots.add(k);
      for (const r of story.renderedRoots) renderedRoots.add(r);
      allBlocks.push(...story.blocks);
      allSpans.push(...story.textSpans);
    }
  }

  const quoteDiagnostics: DocxDiagnostic[] = [
    ...collectQuoteDiagnostics(mainStory.blocks),
    ...[...new Set(mainStory.footnotes.map((fn) => fn.blocks))].flatMap((b) =>
      collectQuoteDiagnostics(b)
    ),
  ];
  const anchored = anchorCommentsOnAst(
    allBlocks,
    allSpans,
    opts.comments,
    diagnostics
  );
  const droppedKeys = new Set<string>([
    ...formats.markDropped.keys(),
    ...formats.propertyDropped.map((e) => e.property),
  ]);
  const reviewBindings = attachReviewBindings(
    opts.review,
    mainStory.mainBlockRecords,
    diagnostics,
    droppedKeys
  );
  const anchoredIds = new Set(anchored.map((e) => e.comment.id));
  const pendingCommentStories = anchored.map((e) => {
    const story = runStory(
      { children: e.comment.body },
      `comment:${e.comment.id}`,
      undefined,
      diagnostics
    );
    quoteDiagnostics.push(
      ...collectQuoteDiagnostics(story.blocks, e.comment.id)
    );
    return { ...e, story };
  });

  for (const c of opts.comments) {
    if (!c.target || anchoredIds.has(c.id)) continue;
    try {
      quoteDiagnostics.push(
        ...collectQuoteDiagnostics(
          runStory({ children: c.body }, `comment:${c.id}`, undefined, [])
            .blocks,
          c.id
        )
      );
    } catch {
      /* ignore unrenderable unanchored comment body */
    }
  }

  if (opts.review && pendingStoryRoots.size > 0 && opts.review.stored.roots) {
    const mainCh = new Set<string>();
    const storyCh = new Set<string>();
    collectChangeIdsDeep(opts.review.stored.children, mainCh);
    for (const k of pendingStoryRoots.keys()) {
      const nodes = Object.hasOwn(opts.review.stored.roots, k)
        ? opts.review.stored.roots[k]
        : undefined;
      if (nodes) collectChangeIdsDeep(nodes, storyCh);
    }
    if ([...storyCh].some((id) => mainCh.has(id))) {
      diagnostics.push(
        docxLossyContent({
          feature: 'tracked-revision',
          message:
            'A tracked change spanning both the main document body and a header or footer exports as separate Word revisions.',
        })
      );
    }
  }

  const rawRecords = stripDroppedReviewRecords(
    filterAuthoredReviewRecords(opts.review?.stored.records),
    droppedKeys
  );
  return {
    diagnostics,
    mainStory,
    pendingCommentStories,
    pendingStoryRoots,
    quoteDiagnostics,
    renderedRoots,
    reviewBindings,
    reviewRecords: buildScopedReviewRecords(rawRecords, reviewBindings),
  };
};

export { resolveCompiledDocxDocument } from './compileResolve.internal';
