import {
  type Descendant,
  type Editor,
  type EditorDocumentRecords,
  type EditorDocumentValue,
  type EditorStateSchemaApi,
  type Element,
  ElementApi,
  type Path,
  type Point,
  RangeApi,
  type Text,
  TextApi,
} from '../../../core';
import {
  type CompiledEditorSchema,
  createDetachedEditorSchema,
  MAIN_ROOT_KEY,
  getReaderRange,
  projectEditorView,
  readNamedRootChildren,
  withDocumentViewRead,
  withEditorDocumentProjection,
} from '../../../facade';
import {
  BaseListPlugin,
  type ListElement,
  type ListStyleScheme,
} from '../../../features/list';
import {
  getDocumentListOrdinal,
  resolveElementListStyle,
} from '../../../features/list/lib/listIndex.internal';
import { getPlateNodeMappingContributions } from '../../../internal/plugin/collectPlateNodeMappings';
import {
  getCompiledPlateModel,
  getPlateRuntime,
} from '../../../internal/plugin/compilePlateModel';
import { getPlateDecorationSources } from '../../../internal/plugin/getPlateDecorationSources';
import { getPlateRuntimeOwner } from '../../../internal/plugin/plateRuntime';
import {
  createPluginFormatModelView,
  createPluginFormatOperationContext,
} from '../../../internal/plugin/pluginFormatOperation';
import type {
  DocxBlock,
  DocxBlockProps,
  DocxBorder,
  DocxEncodeContext,
  DocxEncodedFragment,
  DocxFormatDiagnosticInput,
  DocxInline,
  DocxMarkEncodeContext,
  DocxPropertyEncodeContext,
  DocxRunMarks,
  DocxTabStop,
  DocxTableCell,
  DocxTableRow,
} from '../../../lib/plugin/DocxNodeMapping';
import type { PluginReference } from '../../../lib/plugin/PluginDefinition';
import { throwIfDocxAborted } from '../../internal/abort';
import {
  docxLossyContent,
  docxPropertyDropped,
  docxResourceOmitted,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import { filterAuthoredReviewRecords } from '../../internal/reviewPart';
import type { DocxComment, DocxDiagnostic } from '../../internal/types';
import { isAllowedDynamicWordFieldInstruction } from '../../internal/wordFields';
import { renderLatexToOmml } from './mathOmml';
import {
  type DocxBlobSource,
  resolveDocxImage,
  resolveDocxLinkUrl,
  type ResolvedDocxImage,
} from './outputSafety';
import {
  type CellPropertyRevision,
  type CellRevision,
  type DocxRevision,
  type ParagraphBreakRevision,
  type PreparedDocxReviewBinding,
  type ReviewProjection,
  type ReviewRun,
  type RowPropertyRevision,
  type RowRevision,
  reviewTargetKey,
  type TableGridRevision,
  type TablePropertyRevision,
} from './reviewProjection';
import type { DocxExportStyles, DocxRunStyle } from './styles';

export type DocxListItem = Readonly<{
  level: number;
  levels?: ListElement['listLevels'];
  list: Readonly<{ id: string; root: string; story: string }>;
  marker:
    | Readonly<{ explicitStyle?: string; kind: 'bulleted'; style: string }>
    | Readonly<{
        explicitStyle?: string;
        kind: 'numbered';
        number: number;
        restart: boolean;
        style: string;
      }>
    | Readonly<{ kind: 'task'; checked: boolean }>;
}>;

type CompiledLinkRevision =
  | Readonly<{
      kind: 'unwrap' | 'wrap';
      revision: DocxRevision;
    }>
  | Readonly<{
      kind: 'urlChange';
      previousTarget: string;
      previousTargetKind: 'bookmark' | 'external';
      revision: DocxRevision;
    }>;

export type CompiledInline =
  | Readonly<{
      kind: 'text';
      lookMarks?: DocxRunStyle;
      marks?: DocxRunMarks;
      placeholder?: 'equation' | 'toc' | true;
      previousMarks?: DocxRunMarks;
      reviewRun?: ReviewRun;
      text: string;
    }>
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
      reviewRun?: ReviewRun;
    }>
  | Readonly<{
      kind: 'lineBreak';
      reviewRun?: ReviewRun;
    }>
  | Readonly<{
      alt?: string;
      heightPx?: number;
      image: ResolvedDocxImage;
      kind: 'inlineImage';
      reviewRun?: ReviewRun;
      widthPx?: number;
    }>
  | Readonly<{
      id: number;
      kind: 'footnoteReference';
      ref: string;
      reviewRun?: ReviewRun;
    }>
  | Readonly<{
      instruction: string;
      kind: 'wordField';
      reviewRun?: ReviewRun;
      text: string;
    }>
  | Readonly<{
      kind: 'mention';
      label?: string;
      ref: string;
      reviewRun?: ReviewRun;
    }>
  | Readonly<{
      id: number;
      kind: 'commentRangeStart';
    }>
  | Readonly<{
      id: number;
      kind: 'commentRangeEnd';
    }>
  | Readonly<{
      kind: 'bookmarkStart';
      name: string;
    }>
  | Readonly<{
      kind: 'bookmarkEnd';
      name: string;
    }>;

type CompiledTableCell = Readonly<{
  backgroundColor?: string;
  borders?: Readonly<{
    bottom?: DocxBorder;
    left?: DocxBorder;
    right?: DocxBorder;
    top?: DocxBorder;
  }>;
  cellRevision?: CellRevision;
  children: readonly CompiledBlock[];
  colSpan?: number;
  header?: boolean;
  isCalloutIcon?: boolean;
  propertyRevision?: CellPropertyRevision;
  rowSpan?: number;
  verticalAlign?: 'bottom' | 'center' | 'top';
  widthPct?: number;
  widthPx?: number;
}>;

export type CompiledTableRow = Readonly<{
  cells: readonly CompiledTableCell[];
  header?: boolean;
  minHeightPx?: number;
  propertyRevision?: RowPropertyRevision;
  rowRevision?: RowRevision;
}>;

type CompiledCommentMarker = Extract<
  CompiledInline,
  { kind: 'commentRangeEnd' | 'commentRangeStart' }
>;

type CompiledBlockCommon = Readonly<{
  commentMarkers?: readonly CompiledCommentMarker[];
  isCheckedTaskContinuation?: boolean;
  listItem?: DocxListItem;
  mainBlockIndex?: number;
  reviewBlockEnd?: readonly string[];
  reviewBlockStart?: readonly string[];
}>;

export type CompiledParagraph = CompiledBlockCommon &
  Readonly<{
    align?: DocxBlockProps['align'];
    bookmark?: string;
    children: readonly CompiledInline[];
    codeLanguage?: string;
    firstLineIndentPx?: number;
    indentEndPx?: number;
    indentPx?: number;
    isCodeBlock?: boolean;
    keepLines?: boolean;
    keepNext?: boolean;
    kind: 'paragraph';
    lineHeight?: number;
    namedBookmark?: string;
    pageBreakBefore?: boolean;
    paragraphBreakRevision?: ParagraphBreakRevision;
    preserveWhitespace?: boolean;
    previousAlign?: DocxBlockProps['align'];
    previousFirstLineIndentPx?: number;
    previousIndentEndPx?: number;
    previousIndentPx?: number;
    previousLineHeight?: number;
    previousListItem?: DocxListItem;
    previousSpaceAfterPx?: number;
    previousSpaceBeforePx?: number;
    previousStyle?:
      | 'HTMLPreformatted'
      | 'Heading1'
      | 'Heading2'
      | 'Heading3'
      | 'Heading4'
      | 'Heading5'
      | 'Heading6'
      | 'Normal'
      | 'Quote';
    reviewRun?: ReviewRun;
    structureRevision?: DocxRevision;
    style?:
      | 'Heading1'
      | 'Heading2'
      | 'Heading3'
      | 'Heading4'
      | 'Heading5'
      | 'Heading6'
      | 'Normal'
      | 'Quote';
    spaceAfterPx?: number;
    spaceBeforePx?: number;
    tabStops?: readonly DocxTabStop[];
    widowControl?: boolean;
  }>;

export type CompiledTable = CompiledBlockCommon &
  Readonly<{
    borders?: 'default' | 'none';
    calloutVariant?: string;
    columnWidthsPx?: readonly number[];
    gridRevision?: TableGridRevision;
    isCallout?: boolean;
    kind: 'table';
    marginLeftPx?: number;
    propertyRevision?: TablePropertyRevision;
    rows: readonly CompiledTableRow[];
  }>;

type CompiledBlockImage = CompiledBlockCommon &
  Readonly<{
    alt?: string;
    caption?: readonly CompiledInline[];
    heightPx?: number;
    image: ResolvedDocxImage;
    kind: 'blockImage';
    previousHeightPx?: number;
    previousImage?: ResolvedDocxImage;
    previousWidthPx?: number;
    reviewRun?: ReviewRun;
    structureRevision?: DocxRevision;
    widthPx?: number;
  }>;

type CompiledBlockEquation = CompiledBlockCommon &
  Readonly<{
    kind: 'blockEquation';
    latex: string;
    omml: string;
    previousOmml?: string;
    reviewRun?: ReviewRun;
    structureRevision?: DocxRevision;
  }>;

type CompiledHorizontalRule = CompiledBlockCommon &
  Readonly<{
    kind: 'horizontalRule';
    reviewRun?: ReviewRun;
  }>;

type CompiledPageBreak = CompiledBlockCommon &
  Readonly<{
    kind: 'pageBreak';
    reviewRun?: ReviewRun;
  }>;

type CompiledBlockquote = CompiledBlockCommon &
  Readonly<{
    children: readonly CompiledBlock[];
    kind: 'blockquote';
  }>;

type CompiledToc = CompiledBlockCommon &
  Readonly<{
    captionCategory?: string;
    children: readonly CompiledBlock[];
    kind: 'toc';
    reviewRun?: ReviewRun;
  }>;

export type CompiledBlock =
  | CompiledBlockEquation
  | CompiledBlockImage
  | CompiledBlockquote
  | CompiledHorizontalRule
  | CompiledPageBreak
  | CompiledParagraph
  | CompiledTable
  | CompiledToc;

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
  reviewBindings: readonly PreparedDocxReviewBinding[];
  reviewRecords: EditorDocumentRecords | undefined;
  storyBlocks?: ReadonlyMap<string, readonly CompiledBlock[]>;
}>;

type TextProvenance = Readonly<{
  length: number;
  occurrence: number;
  order: number;
  path: Path;
  pathKey: string;
  root: string;
}>;

type PendingInline =
  | {
      kind: 'text';
      lookMarks?: DocxRunStyle;
      marks?: DocxRunMarks;
      placeholder?: 'equation' | 'toc' | true;
      previousMarks?: DocxRunMarks;
      provenance?: TextProvenance;
      reviewRun?: ReviewRun;
      sliceEnd?: number;
      sliceStart?: number;
      text: string;
    }
  | {
      children: PendingInline[];
      kind: 'link';
      linkRevision?:
        | Readonly<{ kind: 'unwrap' | 'wrap'; revision: DocxRevision }>
        | Readonly<{
            kind: 'urlChange';
            previousUrl: string;
            revision: DocxRevision;
          }>;
      url: string;
    }
  | {
      kind: 'inlineEquation';
      latex: string;
      previousLatex?: string;
      reviewRun?: ReviewRun;
    }
  | {
      kind: 'lineBreak';
      reviewRun?: ReviewRun;
    }
  | {
      alt?: string;
      heightPx?: number;
      kind: 'inlineImage';
      reviewRun?: ReviewRun;
      url: string;
      widthPx?: number;
    }
  | {
      id?: number;
      kind: 'footnoteReference';
      ref: string;
      reviewRun?: ReviewRun;
    }
  | {
      instruction: string;
      kind: 'wordField';
      reviewRun?: ReviewRun;
      text: string;
    }
  | {
      kind: 'mention';
      label?: string;
      ref: string;
      reviewRun?: ReviewRun;
    }
  | {
      id: number;
      kind: 'commentRangeStart';
    }
  | {
      id: number;
      kind: 'commentRangeEnd';
    }
  | {
      kind: 'bookmarkStart';
      name: string;
    }
  | {
      kind: 'bookmarkEnd';
      name: string;
    }
  | {
      kind: 'voidAnchor';
      provenance: TextProvenance;
    };

type PendingTableCell = {
  backgroundColor?: string;
  borders?: CompiledTableCell['borders'];
  cellRevision?: CellRevision;
  children: PendingBlock[];
  colSpan?: number;
  header?: boolean;
  isCalloutIcon?: boolean;
  propertyRevision?: CellPropertyRevision;
  rowSpan?: number;
  verticalAlign?: 'bottom' | 'center' | 'top';
  widthPct?: number;
  widthPx?: number;
};

type PendingTableRow = {
  cells: PendingTableCell[];
  header?: boolean;
  minHeightPx?: number;
  propertyRevision?: RowPropertyRevision;
  rowRevision?: RowRevision;
};

type PendingBlockBase = {
  isCheckedTaskContinuation?: boolean;
  listItem?: DocxListItem;
  mainBlockIndex?: number;
  reviewBlockEnd?: string[];
  reviewBlockStart?: string[];
  roots: Set<string>;
  sourcePath?: Path;
  sourceRoot?: string;
  voidAnchors?: PendingInline[];
};

/**
 * Shared predicate deciding whether a block stays inside Word's flat `Quote`
 * paragraph style or leaves the quote. Used by both OOXML emission and
 * `quote-structure` diagnostics so warnings always match the emitted file.
 */
export const isQuoteParagraphBlock = <
  T extends Readonly<{
    isCodeBlock?: boolean;
    kind: string;
    listItem?: unknown;
    style?: string;
  }>,
>(
  block: T
): block is Extract<T, Readonly<{ kind: 'paragraph' }>> =>
  block.kind === 'paragraph' &&
  !block.listItem &&
  !block.isCodeBlock &&
  (!block.style || block.style === 'Normal' || block.style === 'Quote');

type PendingBlock =
  | (PendingBlockBase & {
      align?: DocxBlockProps['align'];
      bookmark?: string;
      children: PendingInline[];
      codeLanguage?: string;
      firstLineIndentPx?: number;
      indentEndPx?: number;
      indentPx?: number;
      isCodeBlock?: boolean;
      keepLines?: boolean;
      keepNext?: boolean;
      kind: 'paragraph';
      lineHeight?: number;
      namedBookmark?: string;
      pageBreakBefore?: boolean;
      paragraphBreakRevision?: ParagraphBreakRevision;
      preserveWhitespace?: boolean;
      previousAlign?: DocxBlockProps['align'];
      previousFirstLineIndentPx?: number;
      previousIndentEndPx?: number;
      previousIndentPx?: number;
      previousLineHeight?: number;
      previousListItem?: DocxListItem;
      previousSpaceAfterPx?: number;
      previousSpaceBeforePx?: number;
      previousStyle?: CompiledParagraph['previousStyle'];
      reviewRun?: ReviewRun;
      spaceAfterPx?: number;
      spaceBeforePx?: number;
      structureRevision?: DocxRevision;
      style?: CompiledParagraph['style'];
      tabStops?: readonly DocxTabStop[];
      widowControl?: boolean;
    })
  | (PendingBlockBase & {
      borders?: 'default' | 'none';
      calloutVariant?: string;
      columnWidthsPx?: readonly number[];
      gridRevision?: TableGridRevision;
      isCallout?: boolean;
      kind: 'table';
      marginLeftPx?: number;
      propertyRevision?: TablePropertyRevision;
      rows: PendingTableRow[];
    })
  | (PendingBlockBase & {
      alt?: string;
      caption?: PendingInline[];
      heightPx?: number;
      kind: 'blockImage';
      previousHeightPx?: number;
      previousUrl?: string;
      previousWidthPx?: number;
      reviewRun?: ReviewRun;
      structureRevision?: DocxRevision;
      url: string;
      widthPx?: number;
    })
  | (PendingBlockBase & {
      kind: 'blockEquation';
      latex: string;
      previousLatex?: string;
      reviewRun?: ReviewRun;
      structureRevision?: DocxRevision;
    })
  | (PendingBlockBase & {
      kind: 'horizontalRule';
      reviewRun?: ReviewRun;
    })
  | (PendingBlockBase & {
      kind: 'pageBreak';
      reviewRun?: ReviewRun;
    })
  | (PendingBlockBase & {
      children: PendingBlock[];
      kind: 'blockquote';
    })
  | (PendingBlockBase & {
      children: PendingBlock[];
      kind: 'footnoteDefinition';
      ref: string;
    })
  | (PendingBlockBase & {
      captionCategory?: string;
      children: PendingBlock[];
      kind: 'toc';
      reviewRun?: ReviewRun;
    });

type FragmentPayload =
  | Readonly<{
      blocks: PendingBlock[];
      kind: 'blocks';
      rootsUsed: ReadonlySet<string>;
    }>
  | Readonly<{
      inlines: PendingInline[];
      kind: 'inlines';
      rootsUsed: ReadonlySet<string>;
    }>;

const FRAGMENT_PAYLOADS = new WeakMap<object, FragmentPayload>();

const createFragment = (payload: FragmentPayload): DocxEncodedFragment => {
  const handle = Object.freeze({}) as DocxEncodedFragment;

  FRAGMENT_PAYLOADS.set(handle, payload);

  return handle;
};

const readFragment = (value: unknown): FragmentPayload | undefined =>
  typeof value === 'object' && value !== null
    ? FRAGMENT_PAYLOADS.get(value)
    : undefined;

type ElementEncoderEntry = Readonly<{
  encode: (context: DocxEncodeContext) => unknown;
  owner: string;
  plugin: string;
  schema: unknown;
}>;

type ElementTextFormatEntry = Readonly<{
  dropped: string;
  plugin: string;
  text: (context: Readonly<{ node: Element }>) => string;
  type: string;
}>;

type MarkEncoderEntry = Readonly<{
  encode: (context: DocxMarkEncodeContext) => DocxRunMarks | null;
  key: string;
  owner: string;
  plugin: string;
  schema: unknown;
}>;

type MarkDroppedEntry = Readonly<{
  dropped: string;
  key: string;
  plugin: string;
}>;

type PropertyEncoderEntry = Readonly<{
  encode: (context: DocxPropertyEncodeContext) => DocxBlockProps | null;
  owner: string;
  plugin: string;
  property: string;
  schema: unknown;
}>;

type PropertyDroppedEntry = Readonly<{
  dropped: string;
  plugin: string;
  property: string;
}>;

type CollectedDocxFormats = Readonly<{
  elementEncoders: ReadonlyMap<string, ElementEncoderEntry>;
  elementTextFormats: ReadonlyMap<string, ElementTextFormatEntry>;
  markDropped: ReadonlyMap<string, MarkDroppedEntry>;
  markEncoders: ReadonlyMap<string, MarkEncoderEntry>;
  propertyDropped: readonly PropertyDroppedEntry[];
  propertyEncoders: ReadonlyMap<string, readonly PropertyEncoderEntry[]>;
  schemaMarks: ReadonlyMap<string, string>;
}>;

const ELEMENT_DROPPED_FIELDS = new Set(['dropped', 'text']);
const ELEMENT_ENCODE_FIELDS = new Set(['decode', 'encode', 'node']);
const MARK_DROPPED_FIELDS = new Set(['dropped']);
const MARK_ENCODE_FIELDS = new Set(['decode', 'encode', 'mark']);
const PROPERTY_DROPPED_FIELDS = new Set(['dropped', 'property']);
const PROPERTY_ENCODE_FIELDS = new Set(['decode', 'encode', 'property']);

const assertAllowedFields = (
  owner: string,
  kind: string,
  declaration: Readonly<Record<string, unknown>>,
  allowed: ReadonlySet<string>
) => {
  for (const field of Object.keys(declaration)) {
    if (!allowed.has(field)) {
      throw new Error(
        `DOCX node mapping "${owner}" has unknown ${kind} field "${field}".`
      );
    }
  }
};

const DOCX_FORMATS_CACHE = new WeakMap<object, CollectedDocxFormats>();

const collectDocxFormats = (editor: Editor): CollectedDocxFormats => {
  const runtimeOwner = getPlateRuntimeOwner(editor);
  const model = getCompiledPlateModel(runtimeOwner);
  const cached = DOCX_FORMATS_CACHE.get(model.revision);

  if (cached) return cached;

  const elementEncoders = new Map<string, ElementEncoderEntry>();
  const elementTextFormats = new Map<string, ElementTextFormatEntry>();
  const markEncoders = new Map<string, MarkEncoderEntry>();
  const markDropped = new Map<string, MarkDroppedEntry>();
  const propertyEncoders = new Map<string, PropertyEncoderEntry[]>();
  const propertyDropped: PropertyDroppedEntry[] = [];
  const seenElementTargets = new Map<string, string>();
  const seenMarkTargets = new Map<string, string>();
  const seenPropertyTargets = new Map<string, string>();

  for (const {
    declaration,
    ownedPropertyKeys,
    owner,
    schema,
    targetKey,
    targetKind,
    targetPlugin,
    targetType,
  } of getPlateNodeMappingContributions(runtimeOwner, 'docx')) {
    const hasEncode = declaration.encode !== undefined;
    const hasDecode = declaration.decode !== undefined;
    const hasDropped = declaration.dropped !== undefined;

    if (hasEncode && hasDropped) {
      throw new Error(
        `DOCX node mapping "${owner}" cannot define both encode and dropped.`
      );
    }
    if (!hasEncode && !hasDropped && !hasDecode) {
      throw new Error(
        `DOCX node mapping "${owner}" must define encode, decode, or dropped.`
      );
    }
    if (hasEncode && typeof declaration.encode !== 'function') {
      throw new Error(
        `DOCX node mapping "${owner}" encode must be a function.`
      );
    }
    if (hasDecode && typeof declaration.decode !== 'function') {
      throw new Error(
        `DOCX node mapping "${owner}" decode must be a function.`
      );
    }
    if (hasDropped && typeof declaration.dropped !== 'string') {
      throw new Error(
        `DOCX node mapping "${owner}" must define a dropped warning message.`
      );
    }
    if (!hasEncode && !hasDropped) {
      continue;
    }

    if (targetType !== null) {
      const prior = seenElementTargets.get(targetType);

      if (prior && prior !== owner) {
        throw new Error(
          `DOCX node mappings "${prior}" and "${owner}" both target element "${targetPlugin}".`
        );
      }
      seenElementTargets.set(targetType, owner);
      elementEncoders.delete(targetType);
      elementTextFormats.delete(targetType);

      if (hasEncode) {
        assertAllowedFields(
          owner,
          'element',
          declaration,
          ELEMENT_ENCODE_FIELDS
        );
        elementTextFormats.delete(targetType);
        elementEncoders.set(targetType, {
          encode: declaration.encode as ElementEncoderEntry['encode'],
          owner,
          plugin: targetPlugin,
          schema,
        });
      } else {
        assertAllowedFields(
          owner,
          'element',
          declaration,
          ELEMENT_DROPPED_FIELDS
        );
        if (typeof declaration.text !== 'function') {
          throw new Error(
            `DOCX node mapping "${owner}" must define dropped and text for an element.`
          );
        }
        elementEncoders.delete(targetType);
        elementTextFormats.set(targetType, {
          dropped: declaration.dropped as string,
          plugin: targetPlugin,
          text: declaration.text as ElementTextFormatEntry['text'],
          type: targetType,
        });
      }
      continue;
    }

    const hasTextProperty =
      targetKind === 'mark' ||
      Object.values(
        (schema as { properties?: Record<string, { placement?: string }> })
          .properties ?? {}
      ).some((handle) => handle?.placement === 'text');
    const isElementPropertyMapping =
      ownedPropertyKeys.length > 0 &&
      (!hasTextProperty || declaration.property !== undefined);

    if (!isElementPropertyMapping && hasTextProperty && targetKey) {
      const prior = seenMarkTargets.get(targetPlugin);

      if (prior && prior !== owner) {
        throw new Error(
          `DOCX node mappings "${prior}" and "${owner}" both target mark "${targetPlugin}".`
        );
      }
      seenMarkTargets.set(targetPlugin, owner);
      markEncoders.delete(targetKey);
      markDropped.delete(targetKey);

      if (hasEncode) {
        assertAllowedFields(owner, 'mark', declaration, MARK_ENCODE_FIELDS);
        markDropped.delete(targetKey);
        markEncoders.set(targetKey, {
          encode: declaration.encode as MarkEncoderEntry['encode'],
          key: targetKey,
          owner,
          plugin: targetPlugin,
          schema,
        });
      } else {
        assertAllowedFields(owner, 'mark', declaration, MARK_DROPPED_FIELDS);
        markEncoders.delete(targetKey);
        markDropped.set(targetKey, {
          dropped: declaration.dropped as string,
          key: targetKey,
          plugin: targetPlugin,
        });
      }
      continue;
    }

    if (!isElementPropertyMapping) {
      throw new Error(
        `DOCX node mapping "${owner}" must target an element type, text mark, or element property.`
      );
    }
    if (
      declaration.property !== undefined &&
      typeof declaration.property !== 'string'
    ) {
      throw new Error(
        `DOCX node mapping "${owner}" property must be a string.`
      );
    }

    const property =
      typeof declaration.property === 'string'
        ? declaration.property
        : targetKey;

    if (!property || !ownedPropertyKeys.includes(property)) {
      throw new Error(
        `DOCX node mapping "${owner}" must name an element property owned by "${targetPlugin}".`
      );
    }

    const propertyKey = `${targetPlugin}:${property}`;
    const prior = seenPropertyTargets.get(propertyKey);

    if (prior && prior !== owner) {
      throw new Error(
        `DOCX node mappings "${prior}" and "${owner}" both target property "${property}" of "${targetPlugin}".`
      );
    }
    seenPropertyTargets.set(propertyKey, owner);

    if (hasEncode) {
      assertAllowedFields(
        owner,
        'property',
        declaration,
        PROPERTY_ENCODE_FIELDS
      );
      const droppedIndex = propertyDropped.findIndex(
        (entry) => entry.plugin === targetPlugin && entry.property === property
      );

      if (droppedIndex !== -1) propertyDropped.splice(droppedIndex, 1);

      const list = propertyEncoders.get(property) ?? [];
      const existingIndex = list.findIndex(
        (entry) => entry.plugin === targetPlugin
      );
      const nextEntry = {
        encode: declaration.encode as PropertyEncoderEntry['encode'],
        owner,
        plugin: targetPlugin,
        property,
        schema,
      };

      if (existingIndex === -1) {
        list.push(nextEntry);
      } else {
        list[existingIndex] = nextEntry;
      }
      propertyEncoders.set(property, list);
    } else {
      assertAllowedFields(
        owner,
        'property',
        declaration,
        PROPERTY_DROPPED_FIELDS
      );
      const list = propertyEncoders.get(property);

      if (list) {
        const existingIndex = list.findIndex(
          (entry) => entry.plugin === targetPlugin
        );

        if (existingIndex !== -1) {
          list.splice(existingIndex, 1);
          if (list.length === 0) propertyEncoders.delete(property);
        }
      }

      const droppedIndex = propertyDropped.findIndex(
        (entry) => entry.plugin === targetPlugin && entry.property === property
      );
      const nextDropped = {
        dropped: declaration.dropped as string,
        plugin: targetPlugin,
        property,
      };

      if (droppedIndex === -1) {
        propertyDropped.push(nextDropped);
      } else {
        propertyDropped[droppedIndex] = nextDropped;
      }
    }
  }

  const schemaMarks = new Map<string, string>();
  const runtime = getPlateRuntime(runtimeOwner);

  for (const binding of model.bindings) {
    if (binding.kind !== 'mark' || !binding.propertyKey) continue;
    if (runtime.plugins[binding.name]?.enabled === false) continue;
    schemaMarks.set(binding.propertyKey, binding.name);
  }

  const compiled = Object.freeze({
    elementEncoders,
    elementTextFormats,
    markDropped,
    markEncoders,
    propertyDropped,
    propertyEncoders,
    schemaMarks,
  });

  DOCX_FORMATS_CACHE.set(model.revision, compiled);

  return compiled;
};

const resolveSyntaxStyle = (
  className: string,
  syntax: Readonly<Record<string, DocxRunStyle>> | undefined
): DocxRunStyle | undefined => {
  if (!syntax) return undefined;
  const rawTokens = className
    .split(/\s+/u)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);

  if (rawTokens.length === 0) return undefined;
  const stripped = rawTokens.map((token) =>
    token.startsWith('hljs-') ? token.slice(5) : token
  );

  // Highest specificity: full dot-joined compound tokens first, then single tokens.
  const candidates: string[] = [];

  if (stripped.length > 1) {
    candidates.push(stripped.join('.'));
    candidates.push(rawTokens.join('.'));
    for (let i = 0; i < stripped.length - 1; i += 1) {
      candidates.push(`${stripped[i]}.${stripped[i + 1]}`);
    }
  }
  for (let i = stripped.length - 1; i >= 0; i -= 1) {
    candidates.push(stripped[i]);
    if (rawTokens[i] !== stripped[i]) candidates.push(rawTokens[i]);
  }

  for (const key of candidates) {
    const style = syntax[key];

    if (style) return style;
  }

  return undefined;
};

const listItemOf = (
  listInstalled: boolean,
  ordinal: () => number,
  element: Element,
  list: DocxListItem['list'],
  defaultLevelStyles?: ListStyleScheme
): DocxListItem | undefined => {
  if (!listInstalled) return undefined;
  const listElement = element as ListElement;
  const base = {
    level: Math.max(0, (listElement.indent ?? 1) - 1),
    levels: listElement.listLevels,
    list,
  };
  const explicitStyle =
    typeof listElement.listStyle === 'string' &&
    listElement.listStyle.length > 0
      ? listElement.listStyle
      : undefined;

  switch (listElement.listType) {
    case 'bulleted': {
      return {
        ...base,
        marker: {
          ...(explicitStyle !== undefined ? { explicitStyle } : {}),
          kind: 'bulleted',
          style:
            resolveElementListStyle(listElement, defaultLevelStyles) ?? 'disc',
        },
      };
    }
    case 'numbered': {
      return {
        ...base,
        marker: {
          ...(explicitStyle !== undefined ? { explicitStyle } : {}),
          kind: 'numbered',
          number: ordinal(),
          restart: listElement.listRestart !== undefined,
          style:
            resolveElementListStyle(listElement, defaultLevelStyles) ??
            'decimal',
        },
      };
    }
    case 'task': {
      return {
        ...base,
        marker: { checked: listElement.checked === true, kind: 'task' },
      };
    }
    default: {
      return undefined;
    }
  }
};

type NodeLocation = Readonly<{
  path: Path;
  root: string;
}>;

type ChildrenLocation = Readonly<{
  parentPath: Path;
  root: string;
}>;

type TextSpanRecord = Readonly<{
  containerRoots: ReadonlySet<string>;
  length: number;
  occurrence: number;
  order: number;
  path: Path;
  pathKey: string;
  root: string;
}>;

type MainBlockRenderRecord = {
  count: number;
  firstBlock?: PendingBlock;
  hasForeignRoot: boolean;
  hasSiblingMainBlock: boolean;
  lastBlock?: PendingBlock;
  seenTextPaths: Set<string>;
  duplicateTextPath: boolean;
};

const mergeMarks = (
  base: DocxRunMarks | undefined,
  extra: DocxRunMarks | undefined
): DocxRunMarks | undefined => {
  if (!base) return extra;
  if (!extra) return base;

  return { ...base, ...extra };
};

const mergeBlockProps = (
  target: DocxBlockProps,
  extra: DocxBlockProps | null
): DocxBlockProps => {
  if (!extra) return target;

  return {
    ...target,
    ...(extra.align !== undefined ? { align: extra.align } : {}),
    ...(extra.bookmark !== undefined ? { bookmark: extra.bookmark } : {}),
    ...(extra.firstLineIndentPx !== undefined
      ? { firstLineIndentPx: extra.firstLineIndentPx }
      : {}),
    ...(extra.indentEndPx !== undefined
      ? { indentEndPx: extra.indentEndPx }
      : {}),
    ...(extra.indentPx !== undefined ? { indentPx: extra.indentPx } : {}),
    ...(extra.keepLines !== undefined ? { keepLines: extra.keepLines } : {}),
    ...(extra.keepNext !== undefined ? { keepNext: extra.keepNext } : {}),
    ...(extra.lineHeight !== undefined ? { lineHeight: extra.lineHeight } : {}),
    ...(extra.pageBreakBefore !== undefined
      ? { pageBreakBefore: extra.pageBreakBefore }
      : {}),
    ...(extra.spaceAfterPx !== undefined
      ? { spaceAfterPx: extra.spaceAfterPx }
      : {}),
    ...(extra.spaceBeforePx !== undefined
      ? { spaceBeforePx: extra.spaceBeforePx }
      : {}),
    ...(extra.tabStops !== undefined ? { tabStops: extra.tabStops } : {}),
    ...(extra.widowControl !== undefined
      ? { widowControl: extra.widowControl }
      : {}),
  };
};

const mergeInlineMarks = (
  inlines: PendingInline[],
  marks: DocxRunMarks
): PendingInline[] =>
  inlines.map((inline) => {
    if (inline.kind === 'text') {
      return { ...inline, marks: mergeMarks(marks, inline.marks) };
    }
    if (inline.kind === 'link') {
      return { ...inline, children: mergeInlineMarks(inline.children, marks) };
    }

    return inline;
  });

const attachReviewRunToInlines = (
  inlines: PendingInline[],
  reviewRun: ReviewRun
): PendingInline[] =>
  inlines.map((inline) => {
    if (
      inline.kind === 'text' ||
      inline.kind === 'inlineEquation' ||
      inline.kind === 'lineBreak' ||
      inline.kind === 'inlineImage' ||
      inline.kind === 'footnoteReference' ||
      inline.kind === 'wordField' ||
      inline.kind === 'mention'
    ) {
      return inline.reviewRun ? inline : { ...inline, reviewRun };
    }
    if (inline.kind === 'link') {
      return {
        ...inline,
        children: attachReviewRunToInlines(inline.children, reviewRun),
      };
    }

    return inline;
  });

const indexStoryTree = (
  nodes: readonly Descendant[],
  root: string,
  parentPath: Path,
  nodeLocations: WeakMap<object, NodeLocation>,
  childrenLocations: WeakMap<readonly Descendant[], ChildrenLocation>
) => {
  childrenLocations.set(nodes, { parentPath, root });
  nodes.forEach((node, index) => {
    const path = [...parentPath, index];

    nodeLocations.set(node, { path, root });
    if (ElementApi.isElement(node)) {
      indexStoryTree(
        node.children,
        root,
        path,
        nodeLocations,
        childrenLocations
      );
    }
  });
};

type StoryCompileResult = Readonly<{
  blocks: PendingBlock[];
  diagnostics: DocxDiagnostic[];
  footnotes: readonly PendingFootnote[];
  mainBlockRecords: ReadonlyMap<number, MainBlockRenderRecord>;
  renderedRoots: ReadonlySet<string>;
  textSpans: readonly TextSpanRecord[];
}>;

type DecorationSlice = Readonly<{
  className: string;
  end: number;
  pathKey: string;
  start: number;
}>;

type DocxStoryRuntime = Readonly<{
  decorations: (
    root: string,
    node: Element,
    path: Path
  ) => readonly DecorationSlice[];
  key: (root: string, target: Descendant) => string | undefined;
  listOrdinal: (root: string, element: Element, path: Path) => number;
  readFormatContext: (
    root: string,
    ownerName: string
  ) => ReturnType<ReturnType<typeof createPluginFormatOperationContext>>;
  readPlugin: (root: string, target: PluginReference | undefined) => unknown;
  runInRoot: <T>(root: string, fn: () => T) => T;
  schema: EditorStateSchemaApi;
}>;

const compileStorySync = (
  editor: Editor,
  storyDocument: EditorDocumentValue,
  storyName: string,
  formats: CollectedDocxFormats,
  styles: DocxExportStyles | undefined,
  review: ReviewProjection | undefined,
  diagnostics: DocxDiagnostic[],
  detachedSchema?: CompiledEditorSchema,
  storyRootKey: string = MAIN_ROOT_KEY,
  sharedOrderCounter: { value: number } = { value: 0 }
): StoryCompileResult => {
  const nodeLocations = new WeakMap<object, NodeLocation>();
  const childrenLocations = new WeakMap<
    readonly Descendant[],
    ChildrenLocation
  >();

  indexStoryTree(
    storyDocument.children,
    storyRootKey,
    [],
    nodeLocations,
    childrenLocations
  );
  if (storyDocument.roots) {
    for (const [rootKey, rootNodes] of Object.entries(storyDocument.roots)) {
      indexStoryTree(rootNodes, rootKey, [], nodeLocations, childrenLocations);
    }
  }

  const runtime = getPlateRuntime(editor);
  const compiledModel = getCompiledPlateModel(editor);
  const listInstalled =
    runtime.plugins[BaseListPlugin.name] !== undefined &&
    runtime.plugins[BaseListPlugin.name].enabled !== false;
  const defaultLevelStyles: ListStyleScheme | undefined = (() => {
    if (!listInstalled) return undefined;
    if (!detachedSchema) {
      const portal = editor.plugin(BaseListPlugin);

      if (portal.installed) return portal.store.get().defaultLevelStyles;
    }

    return (
      runtime.plugins[BaseListPlugin.name]?.initialState as
        | { defaultLevelStyles?: ListStyleScheme }
        | undefined
    )?.defaultLevelStyles;
  })();

  const storyRuntime: DocxStoryRuntime = (() => {
    const operationKey = {};

    if (detachedSchema) {
      const storySchema = createDetachedEditorSchema(
        detachedSchema,
        storyDocument
      );
      const getOperationContext = createPluginFormatOperationContext(
        editor,
        compiledModel,
        runtime.pluginList
      );
      const formatContextCache = new Map<
        string,
        ReturnType<typeof getOperationContext>
      >();

      return {
        decorations: () => [],
        key: (_root, target) => {
          const loc = nodeLocations.get(target);

          return loc
            ? `${storyName}:${loc.root}:${loc.path.join('.')}`
            : undefined;
        },
        listOrdinal: (root, element) =>
          getDocumentListOrdinal(storyDocument, root, element) ?? 1,
        readFormatContext: (_root, ownerName) => {
          const cached = formatContextCache.get(ownerName);

          if (cached) return cached;
          const ownerPlugin = runtime.plugins[ownerName];

          if (!ownerPlugin) {
            throw new Error(
              `DOCX format owner "${ownerName}" is not installed.`
            );
          }
          const resolved = withEditorDocumentProjection(
            editor,
            storyDocument,
            () =>
              editor.read((state) =>
                getOperationContext(
                  ownerPlugin,
                  Object.freeze({
                    ...state,
                    schema: storySchema,
                    value: () =>
                      storyDocument as ReturnType<typeof state.value>,
                  }),
                  operationKey
                )
              )
          );

          formatContextCache.set(ownerName, resolved);

          return resolved;
        },
        readPlugin: () => undefined,
        runInRoot: (_root, fn) => fn(),
        schema: storySchema,
      };
    }

    const baseView = projectEditorView(getPlateRuntimeOwner(editor), {
      document: storyDocument,
    });
    const rootViews = new Map<string, Editor>([[MAIN_ROOT_KEY, baseView]]);
    const getRootView = (root: string): Editor => {
      let view = rootViews.get(root);

      if (!view) {
        view = projectEditorView(baseView, { root });
        rootViews.set(root, view);
      }

      return view;
    };
    const decorationSources = getPlateDecorationSources(baseView).filter(
      (source) => source.static
    );
    const getOperationContext = createPluginFormatOperationContext(
      baseView,
      getCompiledPlateModel(baseView),
      runtime.pluginList
    );
    const formatContextCache = new Map<
      Editor,
      Map<string, ReturnType<typeof getOperationContext>>
    >();

    return {
      decorations: (root, node, path) => {
        if (decorationSources.length === 0 || !styles?.codeBlock?.syntax) {
          return [];
        }
        const view = getRootView(root);
        const result: DecorationSlice[] = [];

        for (const source of decorationSources) {
          const output = source.read({ editor: view, entry: [node, path] });

          for (const decoration of output) {
            if (decoration.kind && decoration.kind !== 'mark') continue;

            const className =
              typeof decoration.attributes?.className === 'string'
                ? decoration.attributes.className
                : undefined;

            if (!className) continue;
            const range = getReaderRange(decoration.range, root);

            if (!range) continue;
            const [start, end] = RangeApi.edges(range);

            if (
              start.path.join(',') === end.path.join(',') &&
              end.offset > start.offset
            ) {
              result.push({
                className,
                end: end.offset,
                pathKey: start.path.join(','),
                start: start.offset,
              });
            }
          }
        }

        return result;
      },
      key: (root, target) => {
        const loc = nodeLocations.get(target);
        const keyView = getRootView(loc?.root ?? root);

        try {
          return withDocumentViewRead(keyView, () =>
            keyView.read((state) => {
              try {
                return state.key(target);
              } catch {
                const viewNode = loc
                  ? state.nodes.get(loc.path)?.[0]
                  : undefined;

                return ElementApi.isElement(viewNode)
                  ? state.key(viewNode)
                  : undefined;
              }
            })
          );
        } catch {
          return loc
            ? `${storyName}:${loc.root}:${loc.path.join('.')}`
            : undefined;
        }
      },
      listOrdinal: (root, _element, path) => {
        const view = getRootView(root);

        return withDocumentViewRead(
          view,
          () => view.plugin(BaseListPlugin).read.ordinal(path) ?? 1
        );
      },
      readFormatContext: (root, ownerName) => {
        const view = getRootView(root);
        let byOwner = formatContextCache.get(view);

        if (!byOwner) {
          byOwner = new Map();
          formatContextCache.set(view, byOwner);
        }
        const cached = byOwner.get(ownerName);

        if (cached) return cached;
        const ownerPlugin = runtime.plugins[ownerName];

        if (!ownerPlugin) {
          throw new Error(`DOCX format owner "${ownerName}" is not installed.`);
        }
        const resolved = withDocumentViewRead(view, () =>
          view.read((state) =>
            getOperationContext(ownerPlugin, state, operationKey)
          )
        );

        byOwner.set(ownerName, resolved);

        return resolved;
      },
      readPlugin: (root, target) => {
        if (!target) return undefined;
        const view = getRootView(root);

        return withDocumentViewRead(view, () => {
          const handle = view.plugin(target);

          return handle.installed ? handle.read : undefined;
        });
      },
      runInRoot: (root, fn) => withDocumentViewRead(getRootView(root), fn),
      schema: baseView.read.schema,
    };
  })();

  const occurrenceCounter = new Map<string, number>();
  const textSpans: TextSpanRecord[] = [];
  const renderedRoots = new Set<string>();
  const reportedMissingMarks = new Set<string>();
  const droppedTextCounts = new Map<
    string,
    { count: number; dropped: string; plugin: string }
  >();
  const droppedMarkCounts = new Map<
    string,
    { count: number; dropped: string; plugin: string }
  >();
  const droppedPropertyCounts = new Map<
    string,
    { count: number; dropped: string; plugin: string }
  >();
  const mainBlockRecords = new Map<number, MainBlockRenderRecord>();

  const bumpDropped = (
    map: Map<string, { count: number; dropped: string; plugin: string }>,
    key: string,
    plugin: string,
    dropped: string
  ) => {
    const existing = map.get(key);

    if (existing) {
      existing.count += 1;
    } else {
      map.set(key, { count: 1, dropped, plugin });
    }
  };

  const nextOccurrence = (root: string) => {
    const current = (occurrenceCounter.get(root) ?? 0) + 1;

    occurrenceCounter.set(root, current);

    return current;
  };

  const readFormatContext = (root: string, ownerName: string) =>
    storyRuntime.readFormatContext(root, ownerName);
  const readBlockDecorations = (root: string, node: Element, path: Path) =>
    storyRuntime.decorations(root, node, path);

  const resolveTextLeafMarks = (
    textNode: Text,
    root: string,
    path: Path,
    silent = false
  ): DocxRunMarks | undefined => {
    const marks: Record<string, unknown> = {};

    for (const [key, value] of Object.entries(textNode)) {
      if (key === 'text' || key === 'authored') continue;
      if (value === undefined || value === false) continue;

      const markEncoder = formats.markEncoders.get(key);

      if (markEncoder) {
        const formatContext = readFormatContext(root, markEncoder.owner);
        const encoded = markEncoder.encode({
          ...formatContext,
          node: textNode,
          report: silent
            ? () => {}
            : (input: DocxFormatDiagnosticInput) =>
                pushFormatDiagnostic(input, root, path),
          value,
        } as unknown as DocxMarkEncodeContext);

        if (encoded) Object.assign(marks, encoded);
        continue;
      }

      if (silent) continue;

      const droppedMark = formats.markDropped.get(key);

      if (droppedMark) {
        bumpDropped(
          droppedMarkCounts,
          key,
          droppedMark.plugin,
          droppedMark.dropped
        );
        continue;
      }

      const ownerPlugin = formats.schemaMarks.get(key);

      if (
        ownerPlugin &&
        !reportedMissingMarks.has(`${storyName}:${ownerPlugin}`)
      ) {
        reportedMissingMarks.add(`${storyName}:${ownerPlugin}`);
        diagnostics.push(
          docxUnsupportedContent({
            action: 'dropped',
            feature: ownerPlugin,
            impact: 'lossy',
            message: `Plugin "${ownerPlugin}" has no DOCX mark mapping, so its formatting was dropped.`,
            path,
            root,
          })
        );
      }
    }

    return Object.keys(marks).length > 0 ? marks : undefined;
  };

  const compileTextLeaf = (
    textNode: Text,
    root: string,
    path: Path,
    occurrence: number,
    decorations: readonly DecorationSlice[],
    rootsUsed: Set<string>
  ): PendingInline[] => {
    rootsUsed.add(root);
    const pathKey = path.join(',');
    sharedOrderCounter.value += 1;
    const order = sharedOrderCounter.value;
    const provenance: TextProvenance = {
      length: textNode.text.length,
      occurrence,
      order,
      path,
      pathKey,
      root,
    };

    const resolvedMarks = resolveTextLeafMarks(textNode, root, path);
    const reviewRun = review?.runsByTarget.get(
      reviewTargetKey(root, 'text', path)
    );
    const previousMarks = reviewRun?.format
      ? resolveTextLeafMarks(
          { ...textNode, ...reviewRun.format.previous },
          root,
          path,
          true
        )
      : undefined;
    const leafDecorations = decorations.filter((d) => d.pathKey === pathKey);

    if (leafDecorations.length === 0 || textNode.text.length === 0) {
      return [
        {
          kind: 'text',
          ...(resolvedMarks ? { marks: resolvedMarks } : {}),
          ...(previousMarks ? { previousMarks } : {}),
          provenance,
          ...(reviewRun ? { reviewRun } : {}),
          sliceEnd: textNode.text.length,
          sliceStart: 0,
          text: textNode.text,
        },
      ];
    }

    const boundaries = new Set<number>([0, textNode.text.length]);

    for (const decoration of leafDecorations) {
      boundaries.add(
        Math.max(0, Math.min(textNode.text.length, decoration.start))
      );
      boundaries.add(
        Math.max(0, Math.min(textNode.text.length, decoration.end))
      );
    }
    const sorted = [...boundaries].sort((a, b) => a - b);
    const runs: PendingInline[] = [];

    for (let i = 0; i < sorted.length - 1; i += 1) {
      const start = sorted[i];
      const end = sorted[i + 1];

      if (start === end) continue;
      let lookMarks: DocxRunStyle | undefined;

      for (const decoration of leafDecorations) {
        if (decoration.start < end && decoration.end > start) {
          const matched = resolveSyntaxStyle(
            decoration.className,
            styles?.codeBlock?.syntax
          );

          if (matched) {
            lookMarks = lookMarks ? { ...lookMarks, ...matched } : matched;
          }
        }
      }

      runs.push({
        kind: 'text',
        ...(lookMarks ? { lookMarks } : {}),
        ...(resolvedMarks ? { marks: resolvedMarks } : {}),
        ...(previousMarks ? { previousMarks } : {}),
        provenance,
        ...(reviewRun ? { reviewRun } : {}),
        sliceEnd: end,
        sliceStart: start,
        text: textNode.text.slice(start, end),
      });
    }

    return runs;
  };

  const pushFormatDiagnostic = (
    input: DocxFormatDiagnosticInput,
    root: string,
    path: Path
  ) => {
    switch (input.code) {
      case 'lossy-content': {
        diagnostics.push(
          docxLossyContent({
            feature: input.feature,
            message: input.message,
            path,
            root,
          })
        );
        break;
      }
      case 'property-dropped': {
        const feature = input.feature ?? 'property';
        const key = `${feature}\0${input.message}`;
        const existing = droppedTextCounts.get(key);

        if (existing) {
          existing.count += 1;
        } else {
          droppedTextCounts.set(key, {
            count: 1,
            dropped: input.message,
            plugin: feature,
          });
        }
        break;
      }
      case 'resource-omitted': {
        diagnostics.push(
          docxResourceOmitted({
            feature: input.feature,
            impact: input.impact ?? 'lossy',
            message: input.message,
            path,
            root,
          })
        );
        break;
      }
      case 'unsupported-content': {
        diagnostics.push(
          docxUnsupportedContent({
            action: input.action ?? 'dropped',
            feature: input.feature,
            impact: input.impact ?? 'lossy',
            message: input.message,
            path,
            root,
          })
        );
        break;
      }
    }
  };

  const collectElementProperties = (
    element: Element,
    root: string,
    path: Path
  ): DocxBlockProps => {
    let props: DocxBlockProps = {};

    for (const [property, encoders] of formats.propertyEncoders) {
      const value = element[property];

      if (value === undefined) continue;
      for (const entry of encoders) {
        const formatContext = readFormatContext(root, entry.owner);
        const encoded = entry.encode({
          ...formatContext,
          key: property,
          node: element,
          report: (input: DocxFormatDiagnosticInput) =>
            pushFormatDiagnostic(input, root, path),
          value,
        });

        props = mergeBlockProps(props, encoded);
      }
    }

    for (const dropped of formats.propertyDropped) {
      const value = element[dropped.property];

      if (value !== undefined && value !== false) {
        bumpDropped(
          droppedPropertyCounts,
          `${dropped.plugin}:${dropped.property}`,
          dropped.plugin,
          dropped.dropped
        );
      }
    }

    return props;
  };

  const lowerInlines = (
    items: readonly DocxInline[],
    rootsUsed: Set<string>,
    inheritedMarks?: DocxRunMarks
  ): PendingInline[] => {
    const out: PendingInline[] = [];

    for (const item of items) {
      const fragment = readFragment(item);

      if (fragment) {
        for (const r of fragment.rootsUsed) rootsUsed.add(r);
        if (fragment.kind === 'inlines') {
          out.push(
            ...(inheritedMarks
              ? mergeInlineMarks(fragment.inlines, inheritedMarks)
              : fragment.inlines)
          );
        } else {
          // Block fragment placed in inline slot: flatten paragraph inlines.
          for (const block of fragment.blocks) {
            if (block.kind === 'paragraph') {
              out.push(
                ...(inheritedMarks
                  ? mergeInlineMarks(block.children, inheritedMarks)
                  : block.children)
              );
            }
          }
        }
        continue;
      }

      const inline = item as Exclude<DocxInline, DocxEncodedFragment>;

      switch (inline.kind) {
        case 'text': {
          const merged = mergeMarks(inheritedMarks, inline.marks);

          out.push({
            kind: 'text',
            ...(merged ? { marks: merged } : {}),
            ...(inline.placeholder !== undefined
              ? { placeholder: inline.placeholder }
              : {}),
            text: inline.text,
          });
          break;
        }
        case 'link': {
          out.push({
            children: lowerInlines(inline.children, rootsUsed, inheritedMarks),
            kind: 'link',
            url: inline.url,
          });
          break;
        }
        case 'inlineEquation': {
          out.push({ kind: 'inlineEquation', latex: inline.latex });
          break;
        }
        case 'lineBreak': {
          out.push({ kind: 'lineBreak' });
          break;
        }
        case 'inlineImage': {
          out.push({
            ...(inline.alt !== undefined ? { alt: inline.alt } : {}),
            ...(inline.heightPx !== undefined
              ? { heightPx: inline.heightPx }
              : {}),
            kind: 'inlineImage',
            url: inline.url,
            ...(inline.widthPx !== undefined
              ? { widthPx: inline.widthPx }
              : {}),
          });
          break;
        }
        case 'inlineGroup': {
          out.push(
            ...lowerInlines(
              inline.children,
              rootsUsed,
              mergeMarks(inheritedMarks, inline.marks)
            )
          );
          break;
        }
        case 'footnoteReference': {
          out.push({
            kind: 'footnoteReference',
            ref: inline.ref,
          });
          break;
        }
        case 'wordField': {
          if (!isAllowedDynamicWordFieldInstruction(inline.instruction)) {
            diagnostics.push(
              docxUnsupportedContent({
                action: 'replaced',
                feature: 'field-instruction',
                impact: 'lossy',
                message: `DOCX export omitted unsupported Word field instruction "${inline.instruction}" and kept its cached text.`,
              })
            );
            const fallbackText = inline.text ?? '';

            if (fallbackText.length > 0) {
              out.push({
                kind: 'text',
                marks: inheritedMarks,
                text: fallbackText,
              });
            }
            break;
          }
          out.push({
            instruction: inline.instruction,
            kind: 'wordField',
            text: inline.text ?? '',
          });
          break;
        }
        case 'mention': {
          out.push({
            kind: 'mention',
            ...(inline.label !== undefined ? { label: inline.label } : {}),
            ref: inline.ref,
          });
          break;
        }
      }
    }

    return out;
  };

  const lowerBlocks = (
    items: readonly DocxBlock[],
    rootsUsed: Set<string>,
    defaultRoot: string
  ): PendingBlock[] => {
    const out: PendingBlock[] = [];

    for (const item of items) {
      const fragment = readFragment(item);

      if (fragment) {
        for (const r of fragment.rootsUsed) rootsUsed.add(r);
        if (fragment.kind === 'blocks') {
          out.push(...fragment.blocks);
        } else if (fragment.inlines.length > 0) {
          out.push({
            children: fragment.inlines,
            kind: 'paragraph',
            roots: new Set(fragment.rootsUsed),
          });
        }
        continue;
      }

      const block = item as Exclude<DocxBlock, DocxEncodedFragment>;
      const blockRoots = new Set<string>([defaultRoot]);

      switch (block.kind) {
        case 'paragraph': {
          const children = lowerInlines(block.children, blockRoots);

          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            ...(block.align !== undefined ? { align: block.align } : {}),
            ...(block.bookmark !== undefined
              ? { bookmark: block.bookmark }
              : {}),
            children,
            ...(block.codeLanguage !== undefined
              ? { codeLanguage: block.codeLanguage }
              : {}),
            ...(block.firstLineIndentPx !== undefined
              ? { firstLineIndentPx: block.firstLineIndentPx }
              : {}),
            ...(block.indentEndPx !== undefined
              ? { indentEndPx: block.indentEndPx }
              : {}),
            ...(block.indentPx !== undefined
              ? { indentPx: block.indentPx }
              : {}),
            ...(block.isCodeBlock ? { isCodeBlock: true } : {}),
            ...(block.keepLines !== undefined
              ? { keepLines: block.keepLines }
              : {}),
            ...(block.keepNext !== undefined
              ? { keepNext: block.keepNext }
              : {}),
            kind: 'paragraph',
            ...(block.lineHeight !== undefined
              ? { lineHeight: block.lineHeight }
              : {}),
            ...(block.spaceAfterPx !== undefined
              ? { spaceAfterPx: block.spaceAfterPx }
              : {}),
            ...(block.spaceBeforePx !== undefined
              ? { spaceBeforePx: block.spaceBeforePx }
              : {}),
            ...(block.namedBookmark !== undefined
              ? { namedBookmark: block.namedBookmark }
              : {}),
            ...(block.pageBreakBefore !== undefined
              ? { pageBreakBefore: block.pageBreakBefore }
              : {}),
            ...(block.preserveWhitespace ? { preserveWhitespace: true } : {}),
            roots: blockRoots,
            ...(block.style !== undefined ? { style: block.style } : {}),
            ...(block.tabStops !== undefined
              ? { tabStops: block.tabStops }
              : {}),
            ...(block.widowControl !== undefined
              ? { widowControl: block.widowControl }
              : {}),
          });
          break;
        }
        case 'callout': {
          const bodyBlocks = lowerBlocks(
            block.children,
            blockRoots,
            defaultRoot
          );
          const icon = block.icon?.trim();
          const bodyCell = {
            ...(block.backgroundColor
              ? { backgroundColor: block.backgroundColor }
              : {}),
            children:
              bodyBlocks.length > 0
                ? bodyBlocks
                : [
                    {
                      children: [],
                      kind: 'paragraph' as const,
                      roots: new Set([defaultRoot]),
                    },
                  ],
          };

          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            borders: 'none',
            ...(block.variant ? { calloutVariant: block.variant } : {}),
            columnWidthsPx: icon ? [30, 594] : [624],
            isCallout: true,
            kind: 'table',
            roots: blockRoots,
            rows: [
              {
                cells: icon
                  ? [
                      {
                        ...(block.backgroundColor
                          ? { backgroundColor: block.backgroundColor }
                          : {}),
                        children: [
                          {
                            children: [{ kind: 'text', text: icon }],
                            kind: 'paragraph',
                            roots: new Set([defaultRoot]),
                          },
                        ],
                        isCalloutIcon: true,
                        widthPx: 30,
                      },
                      bodyCell,
                    ]
                  : [bodyCell],
              },
            ],
          });
          break;
        }
        case 'table': {
          const rows: PendingTableRow[] = block.rows.map(
            (row: DocxTableRow) => ({
              cells: row.cells.map((cell: DocxTableCell) => {
                const cellRoots = new Set<string>([defaultRoot]);
                const cellChildren = lowerBlocks(
                  cell.children,
                  cellRoots,
                  defaultRoot
                );

                for (const r of cellRoots) blockRoots.add(r);

                return {
                  ...(cell.backgroundColor !== undefined
                    ? { backgroundColor: cell.backgroundColor }
                    : {}),
                  ...(cell.borders !== undefined
                    ? { borders: cell.borders }
                    : {}),
                  children: cellChildren,
                  ...(cell.colSpan !== undefined
                    ? { colSpan: cell.colSpan }
                    : {}),
                  ...(cell.header ? { header: true } : {}),
                  ...(cell.rowSpan !== undefined
                    ? { rowSpan: cell.rowSpan }
                    : {}),
                  ...(cell.verticalAlign !== undefined
                    ? { verticalAlign: cell.verticalAlign }
                    : {}),
                  ...(cell.widthPct !== undefined
                    ? { widthPct: cell.widthPct }
                    : {}),
                  ...(cell.widthPx !== undefined
                    ? { widthPx: cell.widthPx }
                    : {}),
                };
              }),
              ...(row.header ? { header: true } : {}),
              ...(row.minHeightPx !== undefined
                ? { minHeightPx: row.minHeightPx }
                : {}),
            })
          );

          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            ...(block.borders !== undefined ? { borders: block.borders } : {}),
            ...(block.columnWidthsPx !== undefined
              ? { columnWidthsPx: block.columnWidthsPx }
              : {}),
            kind: 'table',
            ...(block.marginLeftPx !== undefined
              ? { marginLeftPx: block.marginLeftPx }
              : {}),
            roots: blockRoots,
            rows,
          });
          break;
        }
        case 'blockImage': {
          const caption = block.caption
            ? lowerInlines(block.caption, blockRoots)
            : undefined;

          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            ...(block.alt !== undefined ? { alt: block.alt } : {}),
            ...(caption ? { caption } : {}),
            ...(block.heightPx !== undefined
              ? { heightPx: block.heightPx }
              : {}),
            kind: 'blockImage',
            roots: blockRoots,
            url: block.url,
            ...(block.widthPx !== undefined ? { widthPx: block.widthPx } : {}),
          });
          break;
        }
        case 'blockEquation': {
          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            kind: 'blockEquation',
            latex: block.latex,
            roots: blockRoots,
          });
          break;
        }
        case 'horizontalRule': {
          for (const r of blockRoots) rootsUsed.add(r);
          out.push({ kind: 'horizontalRule', roots: blockRoots });
          break;
        }
        case 'pageBreak': {
          for (const r of blockRoots) rootsUsed.add(r);
          out.push({ kind: 'pageBreak', roots: blockRoots });
          break;
        }
        case 'blockquote': {
          const children = lowerBlocks(block.children, blockRoots, defaultRoot);

          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            children,
            kind: 'blockquote',
            roots: blockRoots,
          });
          break;
        }
        case 'group': {
          const children = lowerBlocks(block.children, blockRoots, defaultRoot);

          for (const r of blockRoots) rootsUsed.add(r);
          out.push(...children);
          break;
        }
        case 'footnoteDefinition': {
          const children = lowerBlocks(block.children, blockRoots, defaultRoot);

          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            children,
            kind: 'footnoteDefinition',
            ref: block.ref,
            roots: blockRoots,
          });
          break;
        }
        case 'toc': {
          const children = lowerBlocks(block.children, blockRoots, defaultRoot);

          for (const r of blockRoots) rootsUsed.add(r);
          out.push({
            ...(block.captionCategory !== undefined
              ? { captionCategory: block.captionCategory }
              : {}),
            children,
            kind: 'toc',
            roots: blockRoots,
          });
          break;
        }
      }
    }

    return out;
  };

  const applyElementBlockProps = (
    blocks: PendingBlock[],
    props: DocxBlockProps,
    listItem: DocxListItem | undefined,
    structureRevision: DocxRevision | undefined,
    previousListItem?: DocxListItem,
    previousStyle?: CompiledParagraph['previousStyle'],
    previousProps?: DocxBlockProps,
    paragraphBreakRevision?: ParagraphBreakRevision
  ) => {
    let appliedBookmark = false;

    for (const block of blocks) {
      if (block.kind === 'paragraph') {
        if (props.align !== undefined && block.align === undefined) {
          block.align = props.align;
        }
        if (
          !appliedBookmark &&
          props.bookmark !== undefined &&
          block.namedBookmark === undefined
        ) {
          block.namedBookmark = props.bookmark;
          appliedBookmark = true;
        }
        if (
          props.firstLineIndentPx !== undefined &&
          block.firstLineIndentPx === undefined
        ) {
          block.firstLineIndentPx = props.firstLineIndentPx;
        }
        if (
          props.indentEndPx !== undefined &&
          block.indentEndPx === undefined
        ) {
          block.indentEndPx = props.indentEndPx;
        }
        if (props.indentPx !== undefined && block.indentPx === undefined) {
          block.indentPx = props.indentPx;
        }
        if (props.keepLines !== undefined && block.keepLines === undefined) {
          block.keepLines = props.keepLines;
        }
        if (props.keepNext !== undefined && block.keepNext === undefined) {
          block.keepNext = props.keepNext;
        }
        if (props.lineHeight !== undefined && block.lineHeight === undefined) {
          block.lineHeight = props.lineHeight;
        }
        if (
          props.pageBreakBefore !== undefined &&
          block.pageBreakBefore === undefined
        ) {
          block.pageBreakBefore = props.pageBreakBefore;
        }
        if (
          props.spaceAfterPx !== undefined &&
          block.spaceAfterPx === undefined
        ) {
          block.spaceAfterPx = props.spaceAfterPx;
        }
        if (
          props.spaceBeforePx !== undefined &&
          block.spaceBeforePx === undefined
        ) {
          block.spaceBeforePx = props.spaceBeforePx;
        }
        if (props.tabStops !== undefined && block.tabStops === undefined) {
          block.tabStops = props.tabStops;
        }
        if (
          props.widowControl !== undefined &&
          block.widowControl === undefined
        ) {
          block.widowControl = props.widowControl;
        }
        if (structureRevision && !block.structureRevision) {
          block.structureRevision = structureRevision;
          if (previousListItem) block.previousListItem = previousListItem;
          if (previousStyle) block.previousStyle = previousStyle;
          if (previousProps?.align !== undefined) {
            block.previousAlign = previousProps.align;
          }
          if (previousProps?.firstLineIndentPx !== undefined) {
            block.previousFirstLineIndentPx = previousProps.firstLineIndentPx;
          }
          if (previousProps?.indentEndPx !== undefined) {
            block.previousIndentEndPx = previousProps.indentEndPx;
          }
          if (previousProps?.indentPx !== undefined) {
            block.previousIndentPx = previousProps.indentPx;
          }
          if (previousProps?.lineHeight !== undefined) {
            block.previousLineHeight = previousProps.lineHeight;
          }
          if (previousProps?.spaceAfterPx !== undefined) {
            block.previousSpaceAfterPx = previousProps.spaceAfterPx;
          }
          if (previousProps?.spaceBeforePx !== undefined) {
            block.previousSpaceBeforePx = previousProps.spaceBeforePx;
          }
        }
      } else if (block.kind === 'blockquote' || block.kind === 'toc') {
        const childProps =
          block.kind === 'toc' || appliedBookmark
            ? { ...props, bookmark: undefined }
            : props;

        applyElementBlockProps(
          block.children,
          childProps,
          undefined,
          structureRevision,
          undefined,
          previousStyle,
          previousProps
        );
        if (block.kind === 'blockquote' && props.bookmark !== undefined) {
          appliedBookmark = true;
        }
      }
    }
    if (paragraphBreakRevision && blocks.length > 0) {
      const last = blocks.at(-1);

      if (last?.kind === 'paragraph') {
        last.paragraphBreakRevision = paragraphBreakRevision;
      } else if (last?.kind === 'blockquote' && last.children.length > 0) {
        const lastInner = last.children.at(-1);

        if (lastInner?.kind === 'paragraph') {
          lastInner.paragraphBreakRevision = paragraphBreakRevision;
        }
      }
    }
    if (listItem && blocks.length > 0) {
      blocks[0].listItem = listItem;
      const isCheckedTask =
        listItem.marker.kind === 'task' && listItem.marker.checked;

      if (blocks.length > 1) {
        for (let i = 1; i < blocks.length; i += 1) {
          const b = blocks[i];

          if (isCheckedTask) {
            b.isCheckedTaskContinuation = true;
          }
          if (b.kind === 'paragraph' && b.indentPx === undefined) {
            b.indentPx = (listItem.level + 1) * 24;
          }
        }
      }
    }
  };

  const voidCoveredReviewRuns = new Set<ReviewRun>();
  const coverVoidBlockReviewRuns = (
    element: Element,
    root: string,
    path: Path
  ) => {
    if (!review) return;
    const visit = (nodes: readonly Descendant[], parentPath: Path) => {
      nodes.forEach((child, index) => {
        const childPath = [...parentPath, index];

        if (ElementApi.isElement(child)) {
          visit(child.children, childPath);
        } else {
          const run = review.runsByTarget.get(
            reviewTargetKey(root, 'text', childPath)
          );

          if (run) voidCoveredReviewRuns.add(run);
        }
      });
    };

    visit(element.children, path);
  };

  const compileVoidTextAnchors = (
    element: Element,
    root: string,
    path: Path,
    occurrence: number,
    rootsUsed: Set<string>
  ): PendingInline[] => {
    const anchors: PendingInline[] = [];
    const visit = (nodes: readonly Descendant[], parentPath: Path) => {
      nodes.forEach((child, index) => {
        const childPath = [...parentPath, index];

        if (ElementApi.isElement(child)) {
          visit(child.children, childPath);
        } else {
          rootsUsed.add(root);
          sharedOrderCounter.value += 1;
          const order = sharedOrderCounter.value;

          anchors.push({
            kind: 'voidAnchor',
            provenance: {
              length: child.text.length,
              occurrence,
              order,
              path: childPath,
              pathKey: childPath.join(','),
              root,
            },
          });
        }
      });
    };

    visit(element.children, path);

    return anchors;
  };

  const createEncodeContext = (
    element: Element,
    root: string,
    path: Path,
    occurrence: number,
    rootStack: readonly string[],
    encoder: ElementEncoderEntry,
    decorations: readonly DecorationSlice[]
  ): DocxEncodeContext => {
    const readSchema = storyRuntime.schema;
    const resolveChildrenLocation = (
      children: readonly Descendant[] | undefined
    ): Readonly<{
      nodes: readonly Descendant[];
      occ: number;
      parentPath: Path;
      root: string;
      stack: readonly string[];
    }> => {
      const targetNodes = children ?? element.children;
      const loc = childrenLocations.get(targetNodes);

      if (loc) {
        const targetRoot = loc.root;
        const isNewRoot = targetRoot !== root;

        return {
          nodes: targetNodes,
          occ: isNewRoot ? nextOccurrence(targetRoot) : occurrence,
          parentPath: loc.parentPath,
          root: targetRoot,
          stack: isNewRoot ? [...rootStack, targetRoot] : rootStack,
        };
      }

      if (targetNodes.length > 0) {
        const firstLoc = nodeLocations.get(targetNodes[0]);

        if (firstLoc) {
          const targetRoot = firstLoc.root;
          const isNewRoot = targetRoot !== root;

          return {
            nodes: targetNodes,
            occ: isNewRoot ? nextOccurrence(targetRoot) : occurrence,
            parentPath: firstLoc.path.slice(0, -1),
            root: targetRoot,
            stack: isNewRoot ? [...rootStack, targetRoot] : rootStack,
          };
        }
      }

      return {
        nodes: targetNodes,
        occ: occurrence,
        parentPath: path,
        root,
        stack: rootStack,
      };
    };

    const formatContext = readFormatContext(root, encoder.owner);
    const modelView = createPluginFormatModelView(
      storyDocument,
      element,
      path,
      root
    );

    return {
      ...formatContext,
      ...modelView,
      contentRoot: (slot: string) => {
        const targetRoot = readSchema.getElementContentRoots(element)[slot];

        if (!targetRoot) {
          throw new Error(
            `Element "${element.type}" does not own content root slot "${slot}".`
          );
        }
        if (rootStack.includes(targetRoot)) {
          throw new Error(
            `Content root "${targetRoot}" cannot recursively render itself.`
          );
        }
        const rootNodes = readNamedRootChildren(
          storyDocument.roots,
          targetRoot
        );

        if (!rootNodes) return [];
        if (!childrenLocations.has(rootNodes)) {
          indexStoryTree(
            rootNodes,
            targetRoot,
            [],
            nodeLocations,
            childrenLocations
          );
        }

        return rootNodes;
      },
      encodeBlocks: (children?: readonly Descendant[]) => {
        const resolved = resolveChildrenLocation(children);
        const rootsUsed = new Set<string>();
        const blocks = compileBlockList(
          resolved.nodes,
          resolved.root,
          resolved.parentPath,
          resolved.occ,
          resolved.stack,
          rootsUsed
        );

        return blocks.length > 0
          ? [createFragment({ blocks, kind: 'blocks', rootsUsed })]
          : [];
      },
      encodeInlines: (children?: readonly Descendant[]) => {
        const resolved = resolveChildrenLocation(children);
        const rootsUsed = new Set<string>();
        const inlines = compileInlineList(
          resolved.nodes,
          resolved.root,
          resolved.parentPath,
          resolved.occ,
          resolved.stack,
          decorations,
          rootsUsed
        );

        return inlines.length > 0
          ? [createFragment({ inlines, kind: 'inlines', rootsUsed })]
          : [];
      },
      key: (target?: Descendant) => storyRuntime.key(root, target ?? element),
      node: element,
      readPlugin: ((plugin?: PluginReference) =>
        storyRuntime.readPlugin(
          root,
          plugin ?? runtime.plugins[encoder.plugin]
        )) as DocxEncodeContext['readPlugin'],
      report: (input: DocxFormatDiagnosticInput) =>
        pushFormatDiagnostic(input, root, path),
    };
  };

  const compileInlineElement = (
    element: Element,
    root: string,
    path: Path,
    occurrence: number,
    rootStack: readonly string[],
    decorations: readonly DecorationSlice[],
    rootsUsed: Set<string>
  ): PendingInline[] => {
    rootsUsed.add(root);
    const readSchema = storyRuntime.schema;
    const isVoid = readSchema.isVoid(element);
    const reviewRun = isVoid
      ? review?.runsByTarget.get(reviewTargetKey(root, 'element', path))
      : undefined;
    const voidAnchors = isVoid
      ? compileVoidTextAnchors(element, root, path, occurrence, rootsUsed)
      : [];

    const textFormat = formats.elementTextFormats.get(element.type);

    if (textFormat) {
      bumpDropped(
        droppedTextCounts,
        element.type,
        textFormat.plugin,
        textFormat.dropped
      );
      const renderedText = textFormat.text({ node: element });
      const voidMarks =
        readSchema.isMarkableVoid(element) &&
        element.children.length === 1 &&
        TextApi.isText(element.children[0])
          ? resolveTextLeafMarks(element.children[0], root, [...path, 0])
          : undefined;
      const base: PendingInline[] = [
        ...voidAnchors,
        ...(renderedText
          ? [
              {
                kind: 'text' as const,
                ...(voidMarks ? { marks: voidMarks } : {}),
                text: renderedText,
              },
            ]
          : []),
      ];

      return reviewRun ? attachReviewRunToInlines(base, reviewRun) : base;
    }

    const encoder = formats.elementEncoders.get(element.type);

    if (encoder) {
      if (isVoid) {
        coverVoidBlockReviewRuns(element, root, path);
      }
      const ctx = createEncodeContext(
        element,
        root,
        path,
        occurrence,
        rootStack,
        encoder,
        decorations
      );
      const rawResult = storyRuntime.runInRoot(root, () => encoder.encode(ctx));

      if (rawResult === null || rawResult === undefined) {
        return voidAnchors;
      }
      const list = Array.isArray(rawResult) ? rawResult : [rawResult];
      const voidMarks =
        readSchema.isMarkableVoid(element) &&
        element.children.length === 1 &&
        TextApi.isText(element.children[0])
          ? resolveTextLeafMarks(element.children[0], root, [...path, 0])
          : undefined;
      const lowered = lowerInlines(list as DocxInline[], rootsUsed, voidMarks);
      const inlineTargetKey = reviewTargetKey(root, 'element', path);
      const inlineStructureRev = !isVoid
        ? review?.structuresByTarget.get(inlineTargetKey)
        : undefined;

      if (inlineStructureRev && review) {
        const structureKind = review.structureKindByTarget.get(inlineTargetKey);
        const structurePrev =
          review.structurePreviousByTarget.get(inlineTargetKey);

        for (const item of lowered) {
          if (item.kind !== 'link') continue;
          if (structureKind === 'wrap' || structureKind === 'unwrap') {
            item.linkRevision = {
              kind: structureKind,
              revision: inlineStructureRev,
            };
          } else if (
            typeof structurePrev?.url === 'string' &&
            structurePrev.url !== item.url
          ) {
            item.linkRevision = {
              kind: 'urlChange',
              previousUrl: structurePrev.url,
              revision: inlineStructureRev,
            };
          }
        }
      }
      if (reviewRun?.format?.previous) {
        const prevLatex = reviewRun.format.previous.latex;

        if (typeof prevLatex === 'string') {
          for (const item of lowered) {
            if (item.kind === 'inlineEquation' && prevLatex !== item.latex) {
              item.previousLatex = prevLatex;
            }
          }
        }
      }
      const combined = [...voidAnchors, ...lowered];

      return reviewRun
        ? attachReviewRunToInlines(combined, reviewRun)
        : combined;
    }

    // Unmapped inline element
    diagnostics.push(
      docxUnsupportedContent({
        action: isVoid ? 'dropped' : 'unwrapped',
        feature: element.type,
        impact: 'lossy',
        message: `Element "${element.type}" has no DOCX mapping, so it was ${isVoid ? 'dropped' : 'unwrapped'}.`,
        path,
        root,
      })
    );
    if (isVoid) return voidAnchors;

    return compileInlineList(
      element.children,
      root,
      path,
      occurrence,
      rootStack,
      decorations,
      rootsUsed
    );
  };

  const compileInlineList = (
    nodes: readonly Descendant[],
    root: string,
    parentPath: Path,
    occurrence: number,
    rootStack: readonly string[],
    decorations: readonly DecorationSlice[],
    rootsUsed: Set<string>
  ): PendingInline[] => {
    const out: PendingInline[] = [];

    nodes.forEach((child, index) => {
      const loc = nodeLocations.get(child);
      const childPath =
        loc && loc.root === root ? loc.path : [...parentPath, index];

      if (ElementApi.isElement(child)) {
        out.push(
          ...compileInlineElement(
            child,
            root,
            childPath,
            occurrence,
            rootStack,
            decorations,
            rootsUsed
          )
        );
      } else {
        out.push(
          ...compileTextLeaf(
            child,
            root,
            childPath,
            occurrence,
            decorations,
            rootsUsed
          )
        );
      }
    });

    return out;
  };

  const compileBlockElement = (
    element: Element,
    root: string,
    path: Path,
    occurrence: number,
    rootStack: readonly string[],
    rootsUsed: Set<string>
  ): PendingBlock[] => {
    rootsUsed.add(root);
    const readSchema = storyRuntime.schema;
    const isVoid = readSchema.isVoid(element);
    const blockProps = collectElementProperties(element, root, path);
    const listItem = listItemOf(
      listInstalled,
      () => storyRuntime.listOrdinal(root, element, path),
      element,
      {
        id: typeof element.listId === 'string' ? element.listId : '',
        root,
        story: storyName,
      },
      defaultLevelStyles
    );
    const elementTargetKey = reviewTargetKey(root, 'element', path);
    const structureRevision = review?.structuresByTarget.get(elementTargetKey);
    const structureKind = review?.structureKindByTarget.get(elementTargetKey);
    const structurePrevious =
      structureRevision && review
        ? review.structurePreviousByTarget.get(elementTargetKey)
        : undefined;
    const paragraphBreakRevision =
      review?.paragraphBreakByTarget.get(elementTargetKey);
    let previousListItem: DocxListItem | undefined;
    let previousStyle: CompiledParagraph['previousStyle'] | undefined;
    let previousProps: DocxBlockProps | undefined;

    if (structurePrevious) {
      const prevRecord: Record<string, unknown> = { ...element };

      for (const [key, value] of Object.entries(structurePrevious)) {
        if (value === undefined) {
          delete prevRecord[key];
        } else {
          prevRecord[key] = value;
        }
      }
      const prevElement = prevRecord as Element;

      previousProps = collectElementProperties(prevElement, root, path);
      previousListItem = listItemOf(
        listInstalled,
        () => storyRuntime.listOrdinal(root, element, path),
        prevElement,
        {
          id: typeof prevElement.listId === 'string' ? prevElement.listId : '',
          root,
          story: storyName,
        },
        defaultLevelStyles
      );
      if (structureKind === 'wrap' && element.type === 'blockquote') {
        previousStyle = 'Normal';
      } else if (
        prevElement.type === 'heading' &&
        typeof prevElement.level === 'number' &&
        prevElement.level >= 1 &&
        prevElement.level <= 6
      ) {
        previousStyle =
          `Heading${prevElement.level}` as CompiledParagraph['previousStyle'];
      } else if (prevElement.type === 'blockquote') {
        previousStyle = 'Quote';
      } else if (prevElement.type === 'codeBlock') {
        previousStyle = 'HTMLPreformatted';
      } else {
        previousStyle = 'Normal';
      }
    }
    const blockDecorations = readBlockDecorations(root, element, path);

    const textFormat = formats.elementTextFormats.get(element.type);

    if (textFormat) {
      bumpDropped(
        droppedTextCounts,
        element.type,
        textFormat.plugin,
        textFormat.dropped
      );
      const voidAnchors = isVoid
        ? compileVoidTextAnchors(element, root, path, occurrence, rootsUsed)
        : [];
      const renderedText = textFormat.text({ node: element });
      const blocks: PendingBlock[] = [
        {
          children: [
            ...voidAnchors,
            ...(renderedText
              ? [{ kind: 'text' as const, text: renderedText }]
              : []),
          ],
          kind: 'paragraph',
          roots: new Set([root]),
        },
      ];

      applyElementBlockProps(blocks, blockProps, listItem, structureRevision);

      return blocks;
    }

    const encoder = formats.elementEncoders.get(element.type);

    if (encoder) {
      if (isVoid) {
        coverVoidBlockReviewRuns(element, root, path);
      }
      const ctx = createEncodeContext(
        element,
        root,
        path,
        occurrence,
        rootStack,
        encoder,
        blockDecorations
      );
      const rawResult = storyRuntime.runInRoot(root, () => encoder.encode(ctx));

      if (rawResult === null || rawResult === undefined) {
        return [];
      }
      const list = Array.isArray(rawResult) ? rawResult : [rawResult];
      const blocks = lowerBlocks(list as DocxBlock[], rootsUsed, root);

      const firstBlock = blocks[0];
      const isCaptionlessBlockImage =
        !isVoid &&
        blocks.length === 1 &&
        firstBlock?.kind === 'blockImage' &&
        !firstBlock.caption;

      if (blocks.length === 1 && review && firstBlock?.kind === 'paragraph') {
        const elementRun = review.runsByTarget.get(elementTargetKey);

        if (elementRun) {
          firstBlock.reviewRun = elementRun;
        }
      }

      if (blocks.length === 1 && review && firstBlock?.kind === 'table') {
        const gridRev = review.tableGridRevisionByTarget.get(elementTargetKey);

        if (gridRev) {
          firstBlock.gridRevision = gridRev;
        }
        const tablePropRev =
          review.tablePropertyRevisionByTarget.get(elementTargetKey);

        if (tablePropRev) {
          firstBlock.propertyRevision = tablePropRev;
        }
        firstBlock.rows.forEach((row, rowIndex) => {
          const rowKey = reviewTargetKey(root, 'element', [...path, rowIndex]);
          const rowRev = review.rowRevisionsByTarget.get(rowKey);

          if (rowRev) {
            row.rowRevision = rowRev;
          }
          const rowPropRev = review.rowPropertyRevisionByTarget.get(rowKey);

          if (rowPropRev) {
            row.propertyRevision = rowPropRev;
          }
          row.cells.forEach((cell, cellIndex) => {
            const cellKey = reviewTargetKey(root, 'element', [
              ...path,
              rowIndex,
              cellIndex,
            ]);
            const cellRev = review.cellRevisionsByTarget.get(cellKey);

            if (cellRev) {
              cell.cellRevision = cellRev;
            }
            const cellPropRev =
              review.cellPropertyRevisionByTarget.get(cellKey);

            if (cellPropRev) {
              cell.propertyRevision = cellPropRev;
            }
          });
        });
      }

      if (
        blocks.length === 1 &&
        review &&
        (firstBlock?.kind === 'blockImage' ||
          (isVoid &&
            (firstBlock?.kind === 'horizontalRule' ||
              firstBlock?.kind === 'blockEquation' ||
              firstBlock?.kind === 'pageBreak' ||
              firstBlock?.kind === 'toc')))
      ) {
        const elementRun = review.runsByTarget.get(elementTargetKey);
        const voidRun =
          elementRun ??
          (isCaptionlessBlockImage || isVoid
            ? review.runsByTarget.get(
                reviewTargetKey(root, 'text', [...path, 0])
              )
            : undefined);

        if (voidRun) {
          if (isCaptionlessBlockImage || isVoid) {
            coverVoidBlockReviewRuns(element, root, path);
          }
          firstBlock.reviewRun = voidRun;
        }
        if (structureRevision) {
          if (firstBlock.kind === 'blockImage') {
            firstBlock.structureRevision = structureRevision;
            if (
              typeof structurePrevious?.url === 'string' &&
              structurePrevious.url !== firstBlock.url
            ) {
              firstBlock.previousUrl = structurePrevious.url;
            }
            if (
              typeof structurePrevious?.width === 'number' &&
              structurePrevious.width !== firstBlock.widthPx
            ) {
              firstBlock.previousWidthPx = structurePrevious.width;
            }
            const prevNaturalWidth =
              typeof structurePrevious?.naturalWidth === 'number'
                ? structurePrevious.naturalWidth
                : typeof (element as Record<string, unknown>).naturalWidth ===
                    'number'
                  ? ((element as Record<string, unknown>)
                      .naturalWidth as number)
                  : undefined;
            const prevNaturalHeight =
              typeof structurePrevious?.naturalHeight === 'number'
                ? structurePrevious.naturalHeight
                : typeof (element as Record<string, unknown>).naturalHeight ===
                    'number'
                  ? ((element as Record<string, unknown>)
                      .naturalHeight as number)
                  : undefined;

            if (
              typeof structurePrevious?.height === 'number' &&
              structurePrevious.height !== firstBlock.heightPx
            ) {
              firstBlock.previousHeightPx = structurePrevious.height;
            } else if (
              firstBlock.previousWidthPx !== undefined &&
              prevNaturalWidth &&
              prevNaturalHeight
            ) {
              firstBlock.previousHeightPx = Math.round(
                (firstBlock.previousWidthPx / prevNaturalWidth) *
                  prevNaturalHeight
              );
            }
          } else if (firstBlock.kind === 'blockEquation') {
            firstBlock.structureRevision = structureRevision;
            if (
              typeof structurePrevious?.latex === 'string' &&
              structurePrevious.latex !== firstBlock.latex
            ) {
              firstBlock.previousLatex = structurePrevious.latex;
            }
          }
        }
      }

      if ((isVoid || isCaptionlessBlockImage) && blocks.length > 0) {
        const voidAnchors = compileVoidTextAnchors(
          element,
          root,
          path,
          occurrence,
          rootsUsed
        );

        if (voidAnchors.length > 0) {
          if (blocks[0].kind === 'paragraph') {
            blocks[0].children.unshift(...voidAnchors);
          } else {
            blocks[0].voidAnchors = [
              ...(blocks[0].voidAnchors ?? []),
              ...voidAnchors,
            ];
          }
        }
      }
      applyElementBlockProps(
        blocks,
        blockProps,
        listItem,
        structureRevision,
        previousListItem,
        previousStyle,
        previousProps,
        paragraphBreakRevision
      );

      return blocks;
    }

    // Unmapped block element
    diagnostics.push(
      docxUnsupportedContent({
        action: isVoid ? 'dropped' : 'unwrapped',
        feature: element.type,
        impact: 'lossy',
        message: `Element "${element.type}" has no DOCX mapping, so it was ${isVoid ? 'dropped' : 'unwrapped'}.`,
        path,
        root,
      })
    );
    if (isVoid) return [];

    // Check if children are block elements or inline content.
    const hasBlockChild = element.children.some(
      (child) => ElementApi.isElement(child) && !readSchema.isInline(child)
    );

    if (hasBlockChild) {
      const blocks = compileBlockList(
        element.children,
        root,
        path,
        occurrence,
        rootStack,
        rootsUsed
      );

      applyElementBlockProps(blocks, blockProps, listItem, structureRevision);

      return blocks;
    }

    const inlines = compileInlineList(
      element.children,
      root,
      path,
      occurrence,
      rootStack,
      blockDecorations,
      rootsUsed
    );
    const blocks: PendingBlock[] = [
      { children: inlines, kind: 'paragraph', roots: new Set([root]) },
    ];

    applyElementBlockProps(blocks, blockProps, listItem, structureRevision);

    return blocks;
  };

  const compileBlockList = (
    nodes: readonly Descendant[],
    root: string,
    parentPath: Path,
    occurrence: number,
    rootStack: readonly string[],
    rootsUsed: Set<string>
  ): PendingBlock[] => {
    const out: PendingBlock[] = [];

    nodes.forEach((child, index) => {
      const loc = nodeLocations.get(child);
      const childPath =
        loc && loc.root === root ? loc.path : [...parentPath, index];

      if (ElementApi.isElement(child)) {
        const compiled = compileBlockElement(
          child,
          root,
          childPath,
          occurrence,
          rootStack,
          rootsUsed
        );

        for (const block of compiled) {
          if (block.sourcePath === undefined) {
            block.sourcePath = childPath;
            block.sourceRoot = root;
          }
          if (
            root === MAIN_ROOT_KEY &&
            parentPath.length === 0 &&
            block.mainBlockIndex === undefined
          ) {
            block.mainBlockIndex = childPath[0];
          }
        }
        out.push(...compiled);
      } else {
        const inlines = compileTextLeaf(
          child,
          root,
          childPath,
          occurrence,
          [],
          rootsUsed
        );

        if (inlines.length > 0) {
          out.push({
            children: inlines,
            kind: 'paragraph',
            roots: new Set([root]),
          });
        }
      }
    });

    return out;
  };

  const mainOccurrence = nextOccurrence(MAIN_ROOT_KEY);
  const rawBlocks = compileBlockList(
    storyDocument.children,
    MAIN_ROOT_KEY,
    [],
    mainOccurrence,
    [MAIN_ROOT_KEY],
    new Set<string>()
  );
  const extractedFootnotes =
    storyName === 'body'
      ? extractMainStoryFootnotes(rawBlocks, diagnostics)
      : { blocks: rawBlocks, footnotes: [] as readonly PendingFootnote[] };
  const { blocks } = extractedFootnotes;

  const emittedReviewRuns = new Set<ReviewRun>();

  const recordFootnoteReviewRuns = (items: readonly PendingBlock[]) => {
    const walkInlines = (inlines: readonly PendingInline[]) => {
      for (const inline of inlines) {
        if (
          (inline.kind === 'text' ||
            inline.kind === 'inlineEquation' ||
            inline.kind === 'lineBreak' ||
            inline.kind === 'inlineImage' ||
            inline.kind === 'footnoteReference' ||
            inline.kind === 'wordField' ||
            inline.kind === 'mention') &&
          inline.reviewRun
        ) {
          emittedReviewRuns.add(inline.reviewRun);
        } else if (inline.kind === 'link') {
          walkInlines(inline.children);
        }
      }
    };

    for (const block of items) {
      for (const r of block.roots) {
        if (r !== MAIN_ROOT_KEY) renderedRoots.add(r);
      }
      if (block.kind === 'paragraph') {
        walkInlines(block.children);
      } else if (block.kind === 'blockImage' && block.caption) {
        walkInlines(block.caption);
      } else if (block.kind === 'blockquote' || block.kind === 'toc') {
        recordFootnoteReviewRuns(block.children);
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            recordFootnoteReviewRuns(cell.children);
          }
        }
      }
    }
  };

  for (const fn of extractedFootnotes.footnotes) {
    recordFootnoteReviewRuns(fn.blocks);
  }

  // Post-pass over actually emitted blocks to collect renderedRoots, textSpans, and mainBlockRecords.
  const collectEmitted = (
    blockList: PendingBlock[],
    enclosingMainBlock: number | undefined,
    containerRoots: ReadonlySet<string>
  ) => {
    for (const block of blockList) {
      if (block.kind === 'footnoteDefinition') {
        for (const r of block.roots) {
          if (r !== MAIN_ROOT_KEY) renderedRoots.add(r);
        }
        recordFootnoteReviewRuns(block.children);
        continue;
      }
      const activeMain = block.mainBlockIndex ?? enclosingMainBlock;
      const mergedRoots = new Set<string>([...containerRoots, ...block.roots]);

      for (const r of block.roots) {
        if (r !== MAIN_ROOT_KEY) renderedRoots.add(r);
      }

      if (activeMain !== undefined) {
        let record = mainBlockRecords.get(activeMain);

        if (!record) {
          record = {
            count: 0,
            duplicateTextPath: false,
            hasForeignRoot: false,
            hasSiblingMainBlock: false,
            seenTextPaths: new Set(),
          };
          mainBlockRecords.set(activeMain, record);
        }
        if (enclosingMainBlock === undefined) {
          record.count += 1;
          record.firstBlock ??= block;
          record.lastBlock = block;
        }
        for (const r of block.roots) {
          if (r !== MAIN_ROOT_KEY) record.hasForeignRoot = true;
        }
        if (
          block.mainBlockIndex !== undefined &&
          enclosingMainBlock !== undefined &&
          block.mainBlockIndex !== enclosingMainBlock
        ) {
          record.hasSiblingMainBlock = true;
        }
      }

      const recordInlines = (inlines: readonly PendingInline[]) => {
        for (const inline of inlines) {
          if (
            (inline.kind === 'text' ||
              inline.kind === 'inlineEquation' ||
              inline.kind === 'lineBreak' ||
              inline.kind === 'inlineImage' ||
              inline.kind === 'footnoteReference' ||
              inline.kind === 'wordField' ||
              inline.kind === 'mention') &&
            inline.reviewRun
          ) {
            emittedReviewRuns.add(inline.reviewRun);
          }
          if (inline.kind === 'text' && inline.provenance) {
            const p = inline.provenance;

            if (p.root !== MAIN_ROOT_KEY) renderedRoots.add(p.root);
            // Record each distinct (root, pathKey, occurrence) span once.
            if (
              textSpans.at(-1)?.root !== p.root ||
              textSpans.at(-1)?.pathKey !== p.pathKey ||
              textSpans.at(-1)?.occurrence !== p.occurrence
            ) {
              textSpans.push({
                containerRoots: mergedRoots,
                length: p.length,
                occurrence: p.occurrence,
                order: p.order,
                path: p.path,
                pathKey: p.pathKey,
                root: p.root,
              });
              if (activeMain !== undefined && p.root === MAIN_ROOT_KEY) {
                const record = mainBlockRecords.get(activeMain);

                if (record) {
                  if (record.seenTextPaths.has(p.pathKey)) {
                    record.duplicateTextPath = true;
                  } else {
                    record.seenTextPaths.add(p.pathKey);
                  }
                  const blockOfPath = p.path[0];

                  if (blockOfPath !== undefined && blockOfPath !== activeMain) {
                    record.hasSiblingMainBlock = true;
                  }
                }
              } else if (activeMain !== undefined && p.root !== MAIN_ROOT_KEY) {
                const record = mainBlockRecords.get(activeMain);

                if (record) record.hasForeignRoot = true;
              }
            }
          } else if (inline.kind === 'voidAnchor') {
            const p = inline.provenance;

            if (p.root !== MAIN_ROOT_KEY) renderedRoots.add(p.root);
            textSpans.push({
              containerRoots: mergedRoots,
              length: p.length,
              occurrence: p.occurrence,
              order: p.order,
              path: p.path,
              pathKey: p.pathKey,
              root: p.root,
            });
          } else if (inline.kind === 'link') {
            recordInlines(inline.children);
          }
        }
      };

      if (block.voidAnchors?.length) {
        recordInlines(block.voidAnchors);
      }
      if (block.kind === 'paragraph') {
        recordInlines(block.children);
      } else if (block.kind === 'blockImage' && block.caption) {
        recordInlines(block.caption);
      } else if (block.kind === 'blockquote' || block.kind === 'toc') {
        collectEmitted(block.children, activeMain, mergedRoots);
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            collectEmitted(cell.children, activeMain, mergedRoots);
          }
        }
      }
    }
  };

  collectEmitted(blocks, undefined, new Set());

  if (review) {
    for (const entry of review.runs) {
      if (entry.root !== storyRootKey && !renderedRoots.has(entry.root)) {
        continue;
      }
      if (
        !emittedReviewRuns.has(entry.run) &&
        !voidCoveredReviewRuns.has(entry.run)
      ) {
        diagnostics.push(
          docxUnsupportedContent({
            action: 'dropped',
            feature: 'review-text-wrapper',
            impact: 'lossy',
            message:
              'A review run could not be attached because its custom DOCX encoder omitted text provenance.',
            path: entry.path,
            root: entry.root,
          })
        );
      }
    }
  }

  for (const entry of droppedTextCounts.values()) {
    diagnostics.push(
      docxPropertyDropped({
        count: entry.count,
        feature: entry.plugin,
        message: entry.dropped,
      })
    );
  }
  for (const entry of droppedMarkCounts.values()) {
    diagnostics.push(
      docxPropertyDropped({
        count: entry.count,
        feature: entry.plugin,
        message: entry.dropped,
      })
    );
  }
  for (const entry of droppedPropertyCounts.values()) {
    diagnostics.push(
      docxPropertyDropped({
        count: entry.count,
        feature: entry.plugin,
        message: entry.dropped,
      })
    );
  }

  return {
    blocks,
    diagnostics,
    footnotes: extractedFootnotes.footnotes,
    mainBlockRecords,
    renderedRoots,
    textSpans,
  };
};

type OffsetMarkerGroup = {
  collapsed: PendingInline[];
  ends: PendingInline[];
  starts: PendingInline[];
};

const spanKey = (root: string, pathKey: string, occurrence: number) =>
  `${root}\0${pathKey}\0${occurrence}`;

const anchorCommentsOnAst = (
  blocks: PendingBlock[],
  textSpans: readonly TextSpanRecord[],
  comments: readonly DocxComment[],
  diagnostics: DocxDiagnostic[]
): ReadonlyArray<{
  comment: DocxComment;
  id: number;
  paragraphId: string;
}> => {
  if (comments.length === 0) return [];

  const spansByRootAndPath = new Map<string, TextSpanRecord[]>();

  for (const span of textSpans) {
    const key = `${span.root}\0${span.pathKey}`;
    const list = spansByRootAndPath.get(key) ?? [];

    list.push(span);
    spansByRootAndPath.set(key, list);
  }

  const hasUnownedSpanBetween = (
    startSpan: TextSpanRecord,
    endSpan: TextSpanRecord,
    root: string
  ): boolean => {
    if (root === MAIN_ROOT_KEY) return false;

    for (const span of textSpans) {
      if (
        span.order > startSpan.order &&
        span.order < endSpan.order &&
        span.root !== root
      ) {
        return true;
      }
    }

    return false;
  };

  const resolveEndpoints = (
    start: Point,
    end: Point
  ): readonly [TextSpanRecord, TextSpanRecord] | null => {
    const startRoot = start.root ?? MAIN_ROOT_KEY;
    const endRoot = end.root ?? MAIN_ROOT_KEY;
    const startPath = start.path.join(',');
    const endPath = end.path.join(',');
    const startSpans =
      spansByRootAndPath.get(`${startRoot}\0${startPath}`) ?? [];

    if (startSpans.length === 0) return null;
    if (startRoot === endRoot && startPath === endPath) {
      return [startSpans[0], startSpans[0]];
    }
    const endSpans = spansByRootAndPath.get(`${endRoot}\0${endPath}`) ?? [];

    for (const startSpan of startSpans) {
      const endSpan = endSpans.find(
        (candidate) =>
          candidate.occurrence === startSpan.occurrence &&
          candidate.order > startSpan.order &&
          !hasUnownedSpanBetween(startSpan, candidate, startRoot)
      );

      if (endSpan) return [startSpan, endSpan];
    }

    return null;
  };

  const markersBySpan = new Map<string, Map<number, OffsetMarkerGroup>>();
  const groupAt = (span: TextSpanRecord, offset: number): OffsetMarkerGroup => {
    const key = spanKey(span.root, span.pathKey, span.occurrence);
    let byOffset = markersBySpan.get(key);

    if (!byOffset) {
      byOffset = new Map();
      markersBySpan.set(key, byOffset);
    }
    let group = byOffset.get(offset);

    if (!group) {
      group = { collapsed: [], ends: [], starts: [] };
      byOffset.set(offset, group);
    }

    return group;
  };

  const prepared: Array<{
    comment: DocxComment;
    id: number;
    paragraphId: string;
  }> = [];

  for (const comment of comments) {
    if (!comment.target) {
      diagnostics.push(
        docxLossyContent({
          feature: 'comment-range',
          message: `Comment ${comment.id} has no exportable range.`,
          sourceId: comment.id,
        })
      );
      continue;
    }
    const start = RangeApi.start(comment.target.range);
    const end = RangeApi.end(comment.target.range);
    const endpoints = resolveEndpoints(start, end);

    if (!endpoints) {
      diagnostics.push(
        docxLossyContent({
          feature: 'comment-range',
          message: `Comment ${comment.id} addresses content outside the selected DOCX projection.`,
          sourceId: comment.id,
        })
      );
      continue;
    }
    const [startSpan, endSpan] = endpoints;
    const validStart =
      Number.isSafeInteger(start.offset) &&
      start.offset >= 0 &&
      start.offset <= startSpan.length;
    const validEnd =
      Number.isSafeInteger(end.offset) &&
      end.offset >= 0 &&
      end.offset <= endSpan.length;

    if (
      !validStart ||
      !validEnd ||
      (startSpan === endSpan && start.offset > end.offset)
    ) {
      diagnostics.push(
        docxLossyContent({
          feature: 'comment-range',
          message: `Comment ${comment.id} has an invalid text offset.`,
          sourceId: comment.id,
        })
      );
      continue;
    }

    const id = prepared.length;
    const paragraphId = (id + 1).toString(16).toUpperCase().padStart(8, '0');
    const startMarker: PendingInline = { id, kind: 'commentRangeStart' };
    const endMarker: PendingInline = { id, kind: 'commentRangeEnd' };

    if (startSpan === endSpan && start.offset === end.offset) {
      groupAt(startSpan, start.offset).collapsed.push(startMarker, endMarker);
    } else {
      groupAt(endSpan, end.offset).ends.push(endMarker);
      groupAt(startSpan, start.offset).starts.push(startMarker);
    }
    prepared.push({ comment, id, paragraphId });
  }

  if (markersBySpan.size === 0) return prepared;

  const spliceInlines = (inlines: PendingInline[]): PendingInline[] => {
    const out: PendingInline[] = [];

    for (const inline of inlines) {
      if (inline.kind === 'link') {
        out.push({ ...inline, children: spliceInlines(inline.children) });
        continue;
      }
      if (inline.kind === 'voidAnchor') {
        const key = spanKey(
          inline.provenance.root,
          inline.provenance.pathKey,
          inline.provenance.occurrence
        );
        const byOffset = markersBySpan.get(key);

        if (byOffset) {
          const group = byOffset.get(0);

          if (group) {
            out.push(...group.ends, ...group.collapsed, ...group.starts);
            byOffset.delete(0);
          }
        }
        continue;
      }
      if (inline.kind === 'text' && inline.provenance) {
        const key = spanKey(
          inline.provenance.root,
          inline.provenance.pathKey,
          inline.provenance.occurrence
        );
        const byOffset = markersBySpan.get(key);

        if (!byOffset || byOffset.size === 0) {
          out.push(inline);
          continue;
        }
        const sliceStart = inline.sliceStart ?? 0;
        const sliceEnd = inline.sliceEnd ?? inline.text.length;
        const relevantOffsets = [...byOffset.keys()]
          .filter((offset) => offset >= sliceStart && offset <= sliceEnd)
          .sort((a, b) => a - b);

        if (relevantOffsets.length === 0) {
          out.push(inline);
          continue;
        }

        let cursor = sliceStart;

        for (const offset of relevantOffsets) {
          if (offset > cursor) {
            out.push({
              ...inline,
              sliceEnd: offset,
              sliceStart: cursor,
              text: inline.text.slice(cursor - sliceStart, offset - sliceStart),
            });
            cursor = offset;
          }
          const group = byOffset.get(offset);

          if (group) {
            out.push(...group.ends, ...group.collapsed, ...group.starts);
            byOffset.delete(offset);
          }
        }
        if (
          cursor < sliceEnd ||
          (sliceStart === sliceEnd && inline.text === '')
        ) {
          const remaining = inline.text.slice(cursor - sliceStart);

          if (
            remaining.length > 0 ||
            (sliceStart === sliceEnd && inline.text === '')
          ) {
            out.push({
              ...inline,
              sliceEnd,
              sliceStart: cursor,
              text: remaining,
            });
          }
        }
        continue;
      }
      out.push(inline);
    }

    return out;
  };

  const spliceBlocks = (list: PendingBlock[]) => {
    for (const block of list) {
      if (block.voidAnchors?.length) {
        block.voidAnchors = spliceInlines(block.voidAnchors);
      }
      if (block.kind === 'paragraph') {
        block.children = spliceInlines(block.children);
      } else if (block.kind === 'blockImage' && block.caption) {
        block.caption = spliceInlines(block.caption);
      } else if (block.kind === 'blockquote' || block.kind === 'toc') {
        spliceBlocks(block.children);
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            spliceBlocks(cell.children);
          }
        }
      }
    }
  };

  spliceBlocks(blocks);

  return prepared;
};

const stripDroppedKeysFromRecord = (
  record: Record<string, unknown>,
  droppedKeys: ReadonlySet<string>
): Record<string, unknown> => {
  const next: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(record)) {
    if (!droppedKeys.has(key)) next[key] = value;
  }

  return next;
};

const stripDroppedAuthoredMembers = (
  authored: readonly unknown[],
  droppedKeys: ReadonlySet<string>
): unknown[] => {
  const next: unknown[] = [];

  for (const member of authored) {
    if (!member || typeof member !== 'object' || Array.isArray(member)) {
      next.push(member);
      continue;
    }
    const record = member as Record<string, unknown>;

    if (
      record.kind === 'format' &&
      typeof record.key === 'string' &&
      droppedKeys.has(record.key)
    ) {
      continue;
    }
    if (
      record.kind === 'as' &&
      record.values &&
      typeof record.values === 'object' &&
      !Array.isArray(record.values)
    ) {
      const values = stripDroppedKeysFromRecord(
        record.values as Record<string, unknown>,
        droppedKeys
      );

      if (Object.keys(values).length > 0) {
        next.push({ ...record, values });
      }
      continue;
    }
    if (record.kind === 'split') {
      let updated: Record<string, unknown> = record;

      if (
        record.kept &&
        typeof record.kept === 'object' &&
        !Array.isArray(record.kept)
      ) {
        const kept = stripDroppedKeysFromRecord(
          record.kept as Record<string, unknown>,
          droppedKeys
        );

        if (Object.keys(kept).length > 0) {
          updated = { ...updated, kept };
        } else {
          const { kept: _kept, ...rest } = updated;

          updated = rest;
        }
      }
      if (
        record.gave &&
        typeof record.gave === 'object' &&
        !Array.isArray(record.gave)
      ) {
        const gave = stripDroppedKeysFromRecord(
          record.gave as Record<string, unknown>,
          droppedKeys
        );

        if (Object.keys(gave).length > 0) {
          updated = { ...updated, gave };
        } else {
          const { gave: _gave, ...rest } = updated;

          updated = rest;
        }
      }
      next.push(updated);
      continue;
    }
    if (
      record.kind === 'reserve' &&
      record.node &&
      typeof record.node === 'object' &&
      !Array.isArray(record.node)
    ) {
      next.push({
        ...record,
        node: stripDroppedReviewNode(record.node as Descendant, droppedKeys),
      });
      continue;
    }
    next.push(member);
  }

  return next;
};

const stripDroppedReviewNode = <T extends Descendant>(
  node: T,
  droppedKeys: ReadonlySet<string>
): T => {
  if (droppedKeys.size === 0) return node;
  const record = node as unknown as Record<string, unknown>;
  const next: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(record)) {
    if (droppedKeys.has(key)) continue;
    if (key === 'authored' && Array.isArray(value)) {
      const filtered = stripDroppedAuthoredMembers(value, droppedKeys);

      if (filtered.length > 0) next.authored = filtered;
      continue;
    }
    if (key === 'children' && Array.isArray(value)) {
      next.children = value.map((child) =>
        stripDroppedReviewNode(child as Descendant, droppedKeys)
      );
      continue;
    }
    next[key] = value;
  }

  return next as unknown as T;
};

const canonicalReserveJsonKey = (value: unknown): string => {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalReserveJsonKey(item)).join(',')}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;

    return `{${Object.keys(record)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalReserveJsonKey(record[key])}`
      )
      .join(',')}}`;
  }

  return `${typeof value}:${JSON.stringify(value)}`;
};

// Matches plitejs `hashSchemaIdentityString` (FNV-1a 64-bit) so stripped
// `built: true` authored-reserves keep valid content-hashed record IDs.
const hashReserveNodeKey = (value: string): string => {
  let high = 0xcb_f2_9c_e4;
  let low = 0x84_22_23_25;

  for (let index = 0; index < value.length; index++) {
    low = (low ^ value.charCodeAt(index)) >>> 0;

    const lowProduct = low * 0x01_b3;
    const carry = Math.floor(lowProduct / 0x1_00_00_00_00);

    high = (Math.imul(high, 0x01_b3) + Math.imul(low, 0x01_00) + carry) >>> 0;
    low = lowProduct >>> 0;
  }

  return `${high.toString(16).padStart(8, '0')}${low.toString(16).padStart(8, '0')}`;
};

const recomputeBuiltReserveId = (id: string, node: Descendant): string => {
  try {
    const parsed: unknown = JSON.parse(id);

    if (
      Array.isArray(parsed) &&
      parsed.length === 5 &&
      typeof parsed[4] === 'string' &&
      parsed[4].startsWith('b:')
    ) {
      const next = [...parsed];

      next[4] = `b:${hashReserveNodeKey(canonicalReserveJsonKey(node))}`;

      return JSON.stringify(next);
    }
  } catch {
    return id;
  }

  return id;
};

const stripDroppedReviewRecords = (
  records: EditorDocumentRecords | undefined,
  droppedKeys: ReadonlySet<string>
): EditorDocumentRecords | undefined => {
  if (!records || droppedKeys.size === 0) return records;
  const reserves = records['authored-reserves'];

  if (!reserves || typeof reserves !== 'object') return records;
  const nextReserves: Record<string, Record<string, unknown>> = {};

  for (const [id, entry] of Object.entries(reserves)) {
    if (
      entry &&
      typeof entry === 'object' &&
      !Array.isArray(entry) &&
      'node' in entry &&
      entry.node &&
      typeof entry.node === 'object' &&
      !Array.isArray(entry.node)
    ) {
      const strippedNode = stripDroppedReviewNode(
        entry.node as Descendant,
        droppedKeys
      );
      const nextId =
        entry.built === true &&
        canonicalReserveJsonKey(strippedNode) !==
          canonicalReserveJsonKey(entry.node)
          ? recomputeBuiltReserveId(id, strippedNode)
          : id;

      nextReserves[nextId] = {
        ...entry,
        node: strippedNode,
      };
    } else {
      nextReserves[id] = entry;
    }
  }

  return {
    ...records,
    'authored-reserves': nextReserves,
  };
};

const attachReviewBindings = (
  review: ReviewProjection | undefined,
  mainBlockRecords: ReadonlyMap<number, MainBlockRenderRecord>,
  diagnostics: DocxDiagnostic[],
  droppedKeys: ReadonlySet<string>
): PreparedDocxReviewBinding[] => {
  if (!review) return [];
  const bindings: PreparedDocxReviewBinding[] = [];

  for (const blockIndex of review.bound) {
    const record = mainBlockRecords.get(blockIndex);

    if (!record || !record.firstBlock || !record.lastBlock) {
      diagnostics.push(
        docxLossyContent({
          feature: 'authored-review',
          message: `The review marks of block ${blockIndex} have no rendered host to bind them to.`,
          path: [blockIndex],
        })
      );
      continue;
    }
    if (
      record.count > 1 ||
      record.duplicateTextPath ||
      record.hasForeignRoot ||
      record.hasSiblingMainBlock
    ) {
      continue;
    }
    const name = `_ReviewBlock${bindings.length + 1}`;

    record.firstBlock.reviewBlockStart = [
      ...(record.firstBlock.reviewBlockStart ?? []),
      name,
    ];
    record.lastBlock.reviewBlockEnd = [
      ...(record.lastBlock.reviewBlockEnd ?? []),
      name,
    ];
    bindings.push({
      name,
      nodes: [
        stripDroppedReviewNode(review.stored.children[blockIndex], droppedKeys),
      ],
    });
  }

  return bindings;
};

const splitNewlinesInText = (
  inline: Extract<PendingInline, { kind: 'text' }>
): CompiledInline[] => {
  const { lookMarks, marks, placeholder, previousMarks, reviewRun, text } =
    inline;

  if (!text.includes('\n')) {
    return [
      {
        kind: 'text',
        ...(lookMarks ? { lookMarks } : {}),
        ...(marks ? { marks } : {}),
        ...(placeholder !== undefined ? { placeholder } : {}),
        ...(previousMarks ? { previousMarks } : {}),
        ...(reviewRun ? { reviewRun } : {}),
        text,
      },
    ];
  }
  const parts = text.split('\n');
  const out: CompiledInline[] = [];

  parts.forEach((part, index) => {
    if (part.length > 0 || parts.length === 1) {
      out.push({
        kind: 'text',
        ...(lookMarks ? { lookMarks } : {}),
        ...(marks ? { marks } : {}),
        ...(placeholder !== undefined ? { placeholder } : {}),
        ...(previousMarks ? { previousMarks } : {}),
        ...(reviewRun ? { reviewRun } : {}),
        text: part,
      });
    }
    if (index < parts.length - 1) {
      out.push({
        kind: 'lineBreak',
        ...(reviewRun ? { reviewRun } : {}),
      });
    }
  });

  return out;
};

const hasPlainText = (inlines: readonly CompiledInline[]): boolean =>
  inlines.some((inline) => {
    if (inline.kind === 'text') return inline.text.trim().length > 0;
    if (inline.kind === 'link') return hasPlainText(inline.children);

    return false;
  });

const resolveInlinesAsync = async (
  inlines: readonly PendingInline[],
  options: Readonly<{
    allowRemoteImages: boolean;
    blobs?: DocxBlobSource;
    signal?: AbortSignal;
  }>,
  diagnostics: DocxDiagnostic[]
): Promise<CompiledInline[]> => {
  const out: CompiledInline[] = [];

  for (const inline of inlines) {
    throwIfDocxAborted(options.signal);
    switch (inline.kind) {
      case 'voidAnchor': {
        break;
      }
      case 'text': {
        out.push(...splitNewlinesInText(inline));
        break;
      }
      case 'footnoteReference': {
        if (inline.id !== undefined) {
          out.push({
            id: inline.id,
            kind: 'footnoteReference',
            ref: inline.ref,
            ...(inline.reviewRun ? { reviewRun: inline.reviewRun } : {}),
          });
        } else {
          diagnostics.push(
            docxLossyContent({
              feature: 'footnote',
              message: `Footnote reference "${inline.ref}" has no matching definition in the document body and was exported as plain text.`,
            })
          );
          out.push({
            kind: 'text',
            marks: { script: 'sup' },
            ...(inline.reviewRun ? { reviewRun: inline.reviewRun } : {}),
            text: `[${inline.ref}]`,
          });
        }
        break;
      }
      case 'lineBreak': {
        out.push({
          kind: 'lineBreak',
          ...(inline.reviewRun ? { reviewRun: inline.reviewRun } : {}),
        });
        break;
      }
      case 'wordField': {
        out.push({
          instruction: inline.instruction,
          kind: 'wordField',
          ...(inline.reviewRun ? { reviewRun: inline.reviewRun } : {}),
          text: inline.text,
        });
        break;
      }
      case 'mention': {
        out.push({
          kind: 'mention',
          ...(inline.label !== undefined ? { label: inline.label } : {}),
          ref: inline.ref,
          ...(inline.reviewRun ? { reviewRun: inline.reviewRun } : {}),
        });
        break;
      }
      case 'commentRangeStart':
      case 'commentRangeEnd':
      case 'bookmarkStart':
      case 'bookmarkEnd': {
        out.push(inline);
        break;
      }
      case 'link': {
        const resolvedChildren = await resolveInlinesAsync(
          inline.children,
          options,
          diagnostics
        );
        const link = resolveDocxLinkUrl(inline.url);

        if (link.kind === 'unwrapped') {
          if (link.diagnostic) diagnostics.push(link.diagnostic);
          out.push(...resolvedChildren);
        } else {
          let compiledLinkRev: CompiledLinkRevision | undefined;

          if (inline.linkRevision) {
            if (inline.linkRevision.kind === 'urlChange') {
              const prevLink = resolveDocxLinkUrl(
                inline.linkRevision.previousUrl
              );

              if (prevLink.kind !== 'unwrapped') {
                compiledLinkRev = {
                  kind: 'urlChange',
                  previousTarget: prevLink.target,
                  previousTargetKind: prevLink.kind,
                  revision: inline.linkRevision.revision,
                };
              }
            } else {
              compiledLinkRev = inline.linkRevision;
            }
          }
          out.push({
            children: resolvedChildren,
            kind: 'link',
            ...(compiledLinkRev ? { linkRevision: compiledLinkRev } : {}),
            target: link.target,
            targetKind: link.kind,
          });
        }
        break;
      }
      case 'inlineEquation': {
        const { omml } = await renderLatexToOmml(inline.latex, 'inline');
        const previousRendered = inline.previousLatex
          ? await renderLatexToOmml(inline.previousLatex, 'inline')
          : undefined;
        const previousOmml = previousRendered?.omml;

        throwIfDocxAborted(options.signal);
        out.push({
          kind: 'inlineEquation',
          latex: inline.latex,
          omml,
          ...(previousOmml ? { previousOmml } : {}),
          ...(inline.reviewRun ? { reviewRun: inline.reviewRun } : {}),
        });
        break;
      }
      case 'inlineImage': {
        const resolution = await resolveDocxImage(inline.url, options);

        if (resolution.ok) {
          out.push({
            ...(inline.alt !== undefined ? { alt: inline.alt } : {}),
            ...(inline.heightPx !== undefined
              ? { heightPx: inline.heightPx }
              : {}),
            image: resolution.image,
            kind: 'inlineImage',
            ...(inline.reviewRun ? { reviewRun: inline.reviewRun } : {}),
            ...(inline.widthPx !== undefined
              ? { widthPx: inline.widthPx }
              : {}),
          });
        } else {
          const alt = inline.alt?.trim() ?? '';

          diagnostics.push(
            docxResourceOmitted({
              feature: 'image',
              impact:
                resolution.unsafeScript && alt.length > 0
                  ? 'lossless'
                  : 'lossy',
              message: `An image was omitted because ${resolution.reason}.`,
            })
          );
          if (alt.length > 0) {
            out.push({
              kind: 'text',
              ...(inline.reviewRun ? { reviewRun: inline.reviewRun } : {}),
              text: alt,
            });
          }
        }
        break;
      }
    }
  }

  return out;
};

const resolveBlocksAsync = async (
  blocks: readonly PendingBlock[],
  options: Readonly<{
    allowRemoteImages: boolean;
    blobs?: DocxBlobSource;
    signal?: AbortSignal;
  }>,
  diagnostics: DocxDiagnostic[]
): Promise<CompiledBlock[]> => {
  const out: CompiledBlock[] = [];

  for (const block of blocks) {
    throwIfDocxAborted(options.signal);
    const commentMarkers = block.voidAnchors?.filter(
      (inline): inline is CompiledCommentMarker =>
        inline.kind === 'commentRangeStart' || inline.kind === 'commentRangeEnd'
    );
    const common: CompiledBlockCommon = {
      ...(commentMarkers?.length ? { commentMarkers } : {}),
      ...(block.isCheckedTaskContinuation
        ? { isCheckedTaskContinuation: true }
        : {}),
      ...(block.listItem ? { listItem: block.listItem } : {}),
      ...(block.mainBlockIndex !== undefined
        ? { mainBlockIndex: block.mainBlockIndex }
        : {}),
      ...(block.reviewBlockStart
        ? { reviewBlockStart: block.reviewBlockStart }
        : {}),
      ...(block.reviewBlockEnd ? { reviewBlockEnd: block.reviewBlockEnd } : {}),
    };

    switch (block.kind) {
      case 'paragraph': {
        const children = await resolveInlinesAsync(
          block.children,
          options,
          diagnostics
        );

        out.push({
          ...common,
          ...(block.align !== undefined ? { align: block.align } : {}),
          ...(block.bookmark !== undefined ? { bookmark: block.bookmark } : {}),
          children,
          ...(block.codeLanguage !== undefined
            ? { codeLanguage: block.codeLanguage }
            : {}),
          ...(block.firstLineIndentPx !== undefined
            ? { firstLineIndentPx: block.firstLineIndentPx }
            : {}),
          ...(block.indentEndPx !== undefined
            ? { indentEndPx: block.indentEndPx }
            : {}),
          ...(block.indentPx !== undefined ? { indentPx: block.indentPx } : {}),
          ...(block.isCodeBlock ? { isCodeBlock: true } : {}),
          ...(block.keepLines !== undefined
            ? { keepLines: block.keepLines }
            : {}),
          ...(block.keepNext !== undefined ? { keepNext: block.keepNext } : {}),
          kind: 'paragraph',
          ...(block.lineHeight !== undefined
            ? { lineHeight: block.lineHeight }
            : {}),
          ...(block.spaceAfterPx !== undefined
            ? { spaceAfterPx: block.spaceAfterPx }
            : {}),
          ...(block.spaceBeforePx !== undefined
            ? { spaceBeforePx: block.spaceBeforePx }
            : {}),
          ...(block.namedBookmark !== undefined
            ? { namedBookmark: block.namedBookmark }
            : {}),
          ...(block.pageBreakBefore !== undefined
            ? { pageBreakBefore: block.pageBreakBefore }
            : {}),
          ...(block.paragraphBreakRevision
            ? { paragraphBreakRevision: block.paragraphBreakRevision }
            : {}),
          ...(block.preserveWhitespace ? { preserveWhitespace: true } : {}),
          ...(block.previousAlign !== undefined
            ? { previousAlign: block.previousAlign }
            : {}),
          ...(block.previousIndentPx !== undefined
            ? { previousIndentPx: block.previousIndentPx }
            : {}),
          ...(block.previousLineHeight !== undefined
            ? { previousLineHeight: block.previousLineHeight }
            : {}),
          ...(block.previousListItem
            ? { previousListItem: block.previousListItem }
            : {}),
          ...(block.previousStyle
            ? { previousStyle: block.previousStyle }
            : {}),
          ...(block.reviewRun ? { reviewRun: block.reviewRun } : {}),
          ...(block.structureRevision
            ? { structureRevision: block.structureRevision }
            : {}),
          ...(block.style !== undefined ? { style: block.style } : {}),
          ...(block.tabStops !== undefined ? { tabStops: block.tabStops } : {}),
          ...(block.widowControl !== undefined
            ? { widowControl: block.widowControl }
            : {}),
        });
        break;
      }
      case 'horizontalRule': {
        out.push({
          ...common,
          kind: 'horizontalRule',
          ...(block.reviewRun ? { reviewRun: block.reviewRun } : {}),
        });
        break;
      }
      case 'pageBreak': {
        out.push({
          ...common,
          kind: 'pageBreak',
          ...(block.reviewRun ? { reviewRun: block.reviewRun } : {}),
        });
        break;
      }
      case 'blockquote': {
        const children = await resolveBlocksAsync(
          block.children,
          options,
          diagnostics
        );

        out.push({ ...common, children, kind: 'blockquote' });
        break;
      }
      case 'toc': {
        const children = await resolveBlocksAsync(
          block.children,
          options,
          diagnostics
        );

        out.push({
          ...common,
          ...(block.captionCategory !== undefined
            ? { captionCategory: block.captionCategory }
            : {}),
          children,
          kind: 'toc',
          ...(block.reviewRun ? { reviewRun: block.reviewRun } : {}),
        });
        break;
      }
      case 'footnoteDefinition': {
        diagnostics.push(
          docxLossyContent({
            feature: 'footnote',
            message: `Unreferenced footnote definition "${block.ref}" was flattened into body paragraphs.`,
          })
        );
        const children = await resolveBlocksAsync(
          block.children,
          options,
          diagnostics
        );

        out.push(
          {
            ...common,
            children: [{ kind: 'text', text: block.ref }],
            kind: 'paragraph',
          },
          ...children
        );
        break;
      }
      case 'blockEquation': {
        const { omml } = await renderLatexToOmml(block.latex, 'block');
        const previousRendered = block.previousLatex
          ? await renderLatexToOmml(block.previousLatex, 'block')
          : undefined;
        const previousOmml = previousRendered?.omml;

        throwIfDocxAborted(options.signal);
        out.push({
          ...common,
          kind: 'blockEquation',
          latex: block.latex,
          omml,
          ...(previousOmml ? { previousOmml } : {}),
          ...(block.reviewRun ? { reviewRun: block.reviewRun } : {}),
          ...(block.structureRevision
            ? { structureRevision: block.structureRevision }
            : {}),
        });
        break;
      }
      case 'blockImage': {
        const caption = block.caption
          ? await resolveInlinesAsync(block.caption, options, diagnostics)
          : undefined;
        const resolution = await resolveDocxImage(block.url, options);
        const prevResolution = block.previousUrl
          ? await resolveDocxImage(block.previousUrl, options)
          : undefined;

        if (resolution.ok) {
          out.push({
            ...common,
            ...(block.alt !== undefined ? { alt: block.alt } : {}),
            ...(caption && caption.length > 0 ? { caption } : {}),
            ...(block.heightPx !== undefined
              ? { heightPx: block.heightPx }
              : {}),
            image: resolution.image,
            kind: 'blockImage',
            ...(block.previousHeightPx !== undefined
              ? { previousHeightPx: block.previousHeightPx }
              : {}),
            ...(prevResolution?.ok
              ? { previousImage: prevResolution.image }
              : {}),
            ...(block.previousWidthPx !== undefined
              ? { previousWidthPx: block.previousWidthPx }
              : {}),
            ...(block.reviewRun ? { reviewRun: block.reviewRun } : {}),
            ...(block.structureRevision
              ? { structureRevision: block.structureRevision }
              : {}),
            ...(block.widthPx !== undefined ? { widthPx: block.widthPx } : {}),
          });
        } else {
          const alt = block.alt?.trim() ?? '';
          const hasCaption = caption !== undefined && hasPlainText(caption);
          const hasSurvivingText = hasCaption || alt.length > 0;

          diagnostics.push(
            docxResourceOmitted({
              feature: 'image',
              impact:
                resolution.unsafeScript && hasSurvivingText
                  ? 'lossless'
                  : 'lossy',
              message: `An image was omitted because ${resolution.reason}.`,
            })
          );
          const fallbackBlocks: CompiledParagraph[] = [];

          if (alt.length > 0) {
            fallbackBlocks.push({
              children: [{ kind: 'text', text: alt }],
              kind: 'paragraph',
            });
          }
          if (caption && caption.length > 0) {
            fallbackBlocks.push({
              children: caption,
              kind: 'paragraph',
            });
          }
          const first = fallbackBlocks[0];
          const last = fallbackBlocks.at(-1);

          if (first && last) {
            const startMarkers = common.commentMarkers?.filter(
              (marker) => marker.kind === 'commentRangeStart'
            );
            const endMarkers = common.commentMarkers?.filter(
              (marker) => marker.kind === 'commentRangeEnd'
            );

            fallbackBlocks[0] = {
              ...first,
              ...(startMarkers?.length
                ? { children: [...startMarkers, ...first.children] }
                : {}),
              ...(common.listItem ? { listItem: common.listItem } : {}),
              ...(common.reviewBlockStart
                ? { reviewBlockStart: common.reviewBlockStart }
                : {}),
            };
            const lastIndex = fallbackBlocks.length - 1;
            const updatedLast = fallbackBlocks[lastIndex];

            if (updatedLast) {
              fallbackBlocks[lastIndex] = {
                ...updatedLast,
                ...(endMarkers?.length
                  ? { children: [...updatedLast.children, ...endMarkers] }
                  : {}),
                ...(common.reviewBlockEnd
                  ? { reviewBlockEnd: common.reviewBlockEnd }
                  : {}),
              };
            }
            out.push(...fallbackBlocks);
          } else if (
            common.commentMarkers?.length ||
            common.listItem ||
            common.reviewBlockStart ||
            common.reviewBlockEnd
          ) {
            out.push({
              ...common,
              children: common.commentMarkers ? [...common.commentMarkers] : [],
              kind: 'paragraph',
            });
          }
        }
        break;
      }
      case 'table': {
        const rows: CompiledTableRow[] = [];

        for (const row of block.rows) {
          const cells: CompiledTableCell[] = [];

          for (const cell of row.cells) {
            const children = await resolveBlocksAsync(
              cell.children,
              options,
              diagnostics
            );

            cells.push({
              ...(cell.backgroundColor !== undefined
                ? { backgroundColor: cell.backgroundColor }
                : {}),
              ...(cell.borders !== undefined ? { borders: cell.borders } : {}),
              ...(cell.cellRevision ? { cellRevision: cell.cellRevision } : {}),
              children,
              ...(cell.colSpan !== undefined ? { colSpan: cell.colSpan } : {}),
              ...(cell.header ? { header: true } : {}),
              ...(cell.isCalloutIcon ? { isCalloutIcon: true } : {}),
              ...(cell.propertyRevision
                ? { propertyRevision: cell.propertyRevision }
                : {}),
              ...(cell.rowSpan !== undefined ? { rowSpan: cell.rowSpan } : {}),
              ...(cell.verticalAlign !== undefined
                ? { verticalAlign: cell.verticalAlign }
                : {}),
              ...(cell.widthPct !== undefined
                ? { widthPct: cell.widthPct }
                : {}),
              ...(cell.widthPx !== undefined ? { widthPx: cell.widthPx } : {}),
            });
          }
          rows.push({
            cells,
            ...(row.header ? { header: true } : {}),
            ...(row.minHeightPx !== undefined
              ? { minHeightPx: row.minHeightPx }
              : {}),
            ...(row.propertyRevision
              ? { propertyRevision: row.propertyRevision }
              : {}),
            ...(row.rowRevision ? { rowRevision: row.rowRevision } : {}),
          });
        }

        out.push({
          ...common,
          ...(block.borders !== undefined ? { borders: block.borders } : {}),
          ...(block.calloutVariant !== undefined
            ? { calloutVariant: block.calloutVariant }
            : {}),
          ...(block.columnWidthsPx !== undefined
            ? { columnWidthsPx: block.columnWidthsPx }
            : {}),
          ...(block.gridRevision ? { gridRevision: block.gridRevision } : {}),
          ...(block.isCallout ? { isCallout: true } : {}),
          kind: 'table',
          ...(block.marginLeftPx !== undefined
            ? { marginLeftPx: block.marginLeftPx }
            : {}),
          ...(block.propertyRevision
            ? { propertyRevision: block.propertyRevision }
            : {}),
          rows,
        });
        break;
      }
    }
  }

  return out;
};

type PendingFootnote = Readonly<{
  blocks: readonly PendingBlock[];
  id: number;
  ref: string;
}>;

const POSITIVE_INT_REF_RE = /^[1-9]\d*$/;

const extractMainStoryFootnotes = (
  blocks: readonly PendingBlock[],
  diagnostics: DocxDiagnostic[]
): Readonly<{
  blocks: PendingBlock[];
  footnotes: readonly PendingFootnote[];
}> => {
  const defByRef = new Map<
    string,
    Extract<PendingBlock, { kind: 'footnoteDefinition' }>
  >();

  const collectDefinitions = (items: readonly PendingBlock[]) => {
    for (const block of items) {
      if (block.kind === 'footnoteDefinition') {
        if (block.ref && !defByRef.has(block.ref)) {
          defByRef.set(block.ref, block);
        }
      } else if (block.kind === 'blockquote' || block.kind === 'toc') {
        collectDefinitions(block.children);
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            collectDefinitions(cell.children);
          }
        }
      }
    }
  };

  collectDefinitions(blocks);
  if (defByRef.size === 0) {
    return { blocks: [...blocks], footnotes: [] };
  }

  const usedIds = new Set<number>();
  const referencedDefs = new Set<
    Extract<PendingBlock, { kind: 'footnoteDefinition' }>
  >();
  const refCounts = new Map<string, number>();
  const footnotes: PendingFootnote[] = [];

  const allocateId = (ref: string): number => {
    if (POSITIVE_INT_REF_RE.test(ref)) {
      const parsed = Number.parseInt(ref, 10);

      if (Number.isSafeInteger(parsed) && parsed > 0 && !usedIds.has(parsed)) {
        usedIds.add(parsed);

        return parsed;
      }
    }
    let candidate = 1;

    while (usedIds.has(candidate)) candidate += 1;
    usedIds.add(candidate);

    return candidate;
  };

  const bindInlines = (inlines: PendingInline[]) => {
    for (const inline of inlines) {
      if (inline.kind === 'footnoteReference') {
        const def = defByRef.get(inline.ref);

        if (def) {
          const priorCount = refCounts.get(inline.ref) ?? 0;

          refCounts.set(inline.ref, priorCount + 1);
          if (priorCount === 1) {
            diagnostics.push(
              docxLossyContent({
                feature: 'footnote',
                message: `Footnote "${inline.ref}" was referenced multiple times and exported as separate Word footnotes.`,
              })
            );
          }
          const id = allocateId(inline.ref);

          inline.id = id;
          referencedDefs.add(def);
          footnotes.push({ blocks: def.children, id, ref: inline.ref });
        }
      } else if (inline.kind === 'link') {
        bindInlines(inline.children);
      }
    }
  };

  const bindBlocks = (items: readonly PendingBlock[]): PendingBlock[] => {
    const out: PendingBlock[] = [];

    for (const block of items) {
      if (block.kind === 'footnoteDefinition') {
        out.push(block);
        continue;
      }
      if (block.kind === 'paragraph') {
        bindInlines(block.children);
      } else if (block.kind === 'blockImage' && block.caption) {
        bindInlines(block.caption);
      } else if (block.kind === 'blockquote' || block.kind === 'toc') {
        block.children = bindBlocks(block.children);
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            cell.children = bindBlocks(cell.children);
          }
        }
      }
      out.push(block);
    }

    return out;
  };

  const pruneReferencedDefs = (
    items: readonly PendingBlock[]
  ): PendingBlock[] => {
    const out: PendingBlock[] = [];

    for (const block of items) {
      if (block.kind === 'footnoteDefinition') {
        if (referencedDefs.has(block)) continue;
        out.push(block);
        continue;
      }
      if (block.kind === 'blockquote' || block.kind === 'toc') {
        block.children = pruneReferencedDefs(block.children);
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            cell.children = pruneReferencedDefs(cell.children);
          }
        }
      }
      out.push(block);
    }

    return out;
  };

  const bound = bindBlocks(blocks);
  const pruned = pruneReferencedDefs(bound);

  return { blocks: pruned, footnotes };
};

const writesQuoteParagraphAt = (
  block: PendingBlock | undefined,
  end: -1 | 0
): boolean => {
  if (!block || block.kind !== 'blockquote') return false;
  if (block.children.length === 0) return true;
  const child = block.children.at(end);

  return (
    child !== undefined &&
    (isQuoteParagraphBlock(child) ||
      (child.kind === 'blockquote' && writesQuoteParagraphAt(child, end)))
  );
};

const collectQuoteDiagnostics = (
  blocks: readonly PendingBlock[],
  commentId?: string
): DocxDiagnostic[] => {
  const diagnostics: DocxDiagnostic[] = [];
  const place = (path: Path) =>
    commentId === undefined
      ? path.join('.')
      : `${path.join('.')} in comment ${commentId}`;
  const warn = (path: Path, message: string) => {
    diagnostics.push({
      code: 'lossy-content',
      feature: 'quote-structure',
      impact: 'lossy',
      message,
      path,
      severity: 'warning',
      ...(commentId === undefined ? {} : { sourceId: commentId }),
    });
  };
  const visit = (items: readonly PendingBlock[], parentPath: Path) => {
    items.forEach((block, index) => {
      const path = block.sourcePath ?? [...parentPath, index];

      if (block.kind === 'blockquote') {
        const previous = items[index - 1];

        if (
          previous?.kind === 'blockquote' &&
          writesQuoteParagraphAt(previous, -1) &&
          writesQuoteParagraphAt(block, 0)
        ) {
          warn(
            path,
            `The quote at ${place(path)} joins the quote before it in Word.`
          );
        }
        block.children.forEach((child, childIndex) => {
          const childPath = child.sourcePath ?? [...path, childIndex];

          if (child.kind === 'blockquote') {
            warn(
              childPath,
              `The quote at ${place(childPath)} merges into the quote around it in Word.`
            );
          } else if (!isQuoteParagraphBlock(child)) {
            warn(
              childPath,
              `The block at ${place(childPath)} exports outside its quote.`
            );
          }
        });
        visit(block.children, path);
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            visit(cell.children, path);
          }
        }
      } else if (block.kind === 'footnoteDefinition') {
        visit(block.children, path);
      }
    });
  };

  visit(blocks, []);

  return diagnostics;
};

export type PendingCompiledDocx = Readonly<{
  diagnostics: DocxDiagnostic[];
  mainStory: StoryCompileResult;
  pendingCommentStories: ReadonlyArray<
    Readonly<{
      comment: DocxComment;
      id: number;
      paragraphId: string;
      story: StoryCompileResult;
    }>
  >;
  pendingStoryRoots: ReadonlyMap<string, StoryCompileResult>;
  quoteDiagnostics: readonly DocxDiagnostic[];
  renderedRoots: ReadonlySet<string>;
  reviewBindings: readonly PreparedDocxReviewBinding[];
  reviewRecords: EditorDocumentRecords | undefined;
}>;

/**
 * Compile one captured document and its comment bodies synchronously through
 * plugin `formats.docx` encoders, returning an immutable pending IR holding no
 * editor reference.
 */
export const compileDocxAstSync = (
  editor: Editor,
  {
    comments,
    detachedSchema,
    document,
    review,
    storyRoots,
    styles,
  }: Readonly<{
    comments: readonly DocxComment[];
    detachedSchema?: CompiledEditorSchema;
    document: EditorDocumentValue;
    review: ReviewProjection | undefined;
    storyRoots?: ReadonlySet<string>;
    styles?: DocxExportStyles;
  }>
): PendingCompiledDocx => {
  const formats = collectDocxFormats(editor);
  const diagnostics: DocxDiagnostic[] = [...(review?.diagnostics ?? [])];
  const sharedOrderCounter = { value: 0 };
  const mainStory = compileStorySync(
    editor,
    document,
    'body',
    formats,
    styles,
    review,
    diagnostics,
    detachedSchema,
    MAIN_ROOT_KEY,
    sharedOrderCounter
  );
  const pendingStoryRoots = new Map<string, StoryCompileResult>();
  const renderedRoots = new Set<string>(mainStory.renderedRoots);
  const allCommentBlocks: PendingBlock[] = [...mainStory.blocks];
  const allTextSpans: TextSpanRecord[] = [...mainStory.textSpans];

  if (storyRoots && storyRoots.size > 0 && document.roots) {
    for (const rootKey of storyRoots) {
      if (!Object.hasOwn(document.roots, rootKey)) continue;
      const rootNodes = document.roots[rootKey];

      if (!rootNodes) continue;
      const story = compileStorySync(
        editor,
        { children: rootNodes },
        `story:${rootKey}`,
        formats,
        styles,
        review,
        diagnostics,
        detachedSchema,
        rootKey,
        sharedOrderCounter
      );

      pendingStoryRoots.set(rootKey, story);
      renderedRoots.add(rootKey);
      for (const nestedRoot of story.renderedRoots) {
        renderedRoots.add(nestedRoot);
      }
      allCommentBlocks.push(...story.blocks);
      allTextSpans.push(...story.textSpans);
    }
  }
  const quoteDiagnostics: DocxDiagnostic[] = [
    ...collectQuoteDiagnostics(mainStory.blocks),
    ...[
      ...new Set(mainStory.footnotes.map((footnote) => footnote.blocks)),
    ].flatMap((blocks) => collectQuoteDiagnostics(blocks)),
  ];
  const anchoredComments = anchorCommentsOnAst(
    allCommentBlocks,
    allTextSpans,
    comments,
    diagnostics
  );
  const droppedReviewPropertyKeys = new Set<string>([
    ...formats.markDropped.keys(),
    ...formats.propertyDropped.map((entry) => entry.property),
  ]);
  const reviewBindings = attachReviewBindings(
    review,
    mainStory.mainBlockRecords,
    diagnostics,
    droppedReviewPropertyKeys
  );
  const anchoredIds = new Set(
    anchoredComments.map((entry) => entry.comment.id)
  );
  const pendingCommentStories = anchoredComments.map((entry) => {
    const story = compileStorySync(
      editor,
      { children: entry.comment.body },
      `comment:${entry.comment.id}`,
      formats,
      styles,
      undefined,
      diagnostics,
      detachedSchema
    );

    quoteDiagnostics.push(
      ...collectQuoteDiagnostics(story.blocks, entry.comment.id)
    );

    return {
      ...entry,
      story,
    };
  });

  // Comments with a target that failed anchoring still report quote-structure
  // losses on their bodies when their body compiles; a throwing encoder on a
  // discarded comment never aborts the export.
  for (const comment of comments) {
    if (!comment.target || anchoredIds.has(comment.id)) continue;
    try {
      const unanchoredStory = compileStorySync(
        editor,
        { children: comment.body },
        `comment:${comment.id}`,
        formats,
        styles,
        undefined,
        [],
        detachedSchema
      );

      quoteDiagnostics.push(
        ...collectQuoteDiagnostics(unanchoredStory.blocks, comment.id)
      );
    } catch {
      // Discarded comments already carry a comment-range warning.
    }
  }

  const collectChangeIdsDeep = (value: unknown, out: Set<string>): void => {
    if (Array.isArray(value)) {
      for (const item of value) collectChangeIdsDeep(item, out);

      return;
    }
    if (!value || typeof value !== 'object') return;
    const rec = value as Record<string, unknown>;

    if (typeof rec.change === 'string') out.add(rec.change);
    if (Array.isArray(rec.authored)) collectChangeIdsDeep(rec.authored, out);
    if (Array.isArray(rec.over)) collectChangeIdsDeep(rec.over, out);
    if (rec.member) collectChangeIdsDeep(rec.member, out);
    if (Array.isArray(rec.children)) collectChangeIdsDeep(rec.children, out);
  };

  if (review && pendingStoryRoots.size > 0 && review.stored.roots) {
    const mainChanges = new Set<string>();
    const storyChanges = new Set<string>();

    collectChangeIdsDeep(review.stored.children, mainChanges);
    for (const rootKey of pendingStoryRoots.keys()) {
      const rootNodes = Object.hasOwn(review.stored.roots, rootKey)
        ? review.stored.roots[rootKey]
        : undefined;

      if (rootNodes) collectChangeIdsDeep(rootNodes, storyChanges);
    }
    for (const changeId of storyChanges) {
      if (mainChanges.has(changeId)) {
        diagnostics.push(
          docxLossyContent({
            feature: 'tracked-revision',
            message:
              'A tracked change spanning both the main document body and a header or footer exports as separate Word revisions.',
          })
        );
        break;
      }
    }
  }

  const rawReviewRecords = stripDroppedReviewRecords(
    filterAuthoredReviewRecords(review?.stored.records),
    droppedReviewPropertyKeys
  );
  const scopeReviewRecordsToBindings = (
    records: EditorDocumentRecords,
    bindings: readonly PreparedDocxReviewBinding[]
  ): EditorDocumentRecords => {
    const liveChanges = new Set<string>();
    const contextQueue: string[] = [];
    const enqueueContext = (id: string) => {
      contextQueue.push(id);
    };
    const collectRefs = (value: unknown): void => {
      if (Array.isArray(value)) {
        for (const item of value) collectRefs(item);

        return;
      }
      if (!value || typeof value !== 'object') return;
      const rec = value as Record<string, unknown>;

      if (typeof rec.change === 'string') liveChanges.add(rec.change);
      if (typeof rec.ctx === 'string') enqueueContext(rec.ctx);
      if (typeof rec.context === 'string') enqueueContext(rec.context);
      if (Array.isArray(rec.authored)) collectRefs(rec.authored);
      if (Array.isArray(rec.over)) collectRefs(rec.over);
      if (rec.member) collectRefs(rec.member);
      if (Array.isArray(rec.children)) collectRefs(rec.children);
    };

    for (const binding of bindings) {
      collectRefs(binding.nodes);
    }

    const contexts = records['authored-contexts'];
    const reachableContexts = new Set<string>();

    if (contexts && typeof contexts === 'object') {
      while (contextQueue.length > 0) {
        const ctxId = contextQueue.pop();

        if (!ctxId || reachableContexts.has(ctxId)) continue;
        const entry = (contexts as Record<string, unknown>)[ctxId];

        if (!entry || typeof entry !== 'object') continue;
        reachableContexts.add(ctxId);
        const rec = entry as Record<string, unknown>;

        if (typeof rec.base === 'string') enqueueContext(rec.base);
        if (rec.member) collectRefs(rec.member);
      }
    }

    const verdicts = records['authored-verdicts'];

    if (verdicts && typeof verdicts === 'object') {
      for (const entry of Object.values(verdicts)) {
        if (
          entry &&
          typeof entry === 'object' &&
          typeof (entry as Record<string, unknown>).change === 'string'
        ) {
          liveChanges.add((entry as Record<string, unknown>).change as string);
        }
      }
    }

    const events = records['authored-events'];
    const eventEntries =
      events && typeof events === 'object' ? Object.entries(events) : [];
    const keptEntries = eventEntries.filter(([, entry]) => {
      if (!entry || typeof entry !== 'object') return false;
      const { change } = entry as Record<string, unknown>;

      return typeof change === 'string' && liveChanges.has(change);
    });

    const sortedKept = [...keptEntries].sort(([, a], [, b]) => {
      const la =
        typeof (a as Record<string, unknown>).lamport === 'number'
          ? ((a as Record<string, unknown>).lamport as number)
          : 0;
      const lb =
        typeof (b as Record<string, unknown>).lamport === 'number'
          ? ((b as Record<string, unknown>).lamport as number)
          : 0;

      return la - lb;
    });
    const lamportMap = new Map<number, number>();
    const scopeClockList = new Map<string, number[]>();

    for (const [, entry] of sortedKept) {
      const rec = entry as Record<string, unknown>;

      if (typeof rec.scope === 'string' && typeof rec.clock === 'number') {
        let list = scopeClockList.get(rec.scope);

        if (!list) {
          list = [];
          scopeClockList.set(rec.scope, list);
        }
        list.push(rec.clock);
      }
    }
    const scopeClockMap = new Map<string, Map<number, number>>();

    for (const [scope, clocks] of scopeClockList) {
      const sortedClocks = [...new Set(clocks)].sort((a, b) => a - b);
      const map = new Map<number, number>();

      sortedClocks.forEach((orig, idx) => map.set(orig, idx + 1));
      scopeClockMap.set(scope, map);
    }

    const compactedEvents: Record<string, Record<string, unknown>> = {};

    sortedKept.forEach(([key, entry], idx) => {
      const rec = entry as Record<string, unknown>;
      const newLamport = idx + 1;

      if (typeof rec.lamport === 'number') {
        lamportMap.set(rec.lamport, newLamport);
      }
      const scope = typeof rec.scope === 'string' ? rec.scope : undefined;
      const origClock = typeof rec.clock === 'number' ? rec.clock : undefined;
      const newClock =
        scope && origClock !== undefined
          ? (scopeClockMap.get(scope)?.get(origClock) ?? 1)
          : origClock;
      let compactedVv: Record<string, number> | undefined;

      if (rec.vv && typeof rec.vv === 'object') {
        const nextVv: Record<string, number> = {};

        for (const [s, c] of Object.entries(
          rec.vv as Record<string, unknown>
        )) {
          if (typeof c !== 'number') continue;
          const map = scopeClockMap.get(s);

          if (!map) continue;
          let maxMapped = 0;

          for (const [origC, mappedC] of map) {
            if (origC <= c && mappedC > maxMapped) maxMapped = mappedC;
          }
          if (maxMapped > 0) nextVv[s] = maxMapped;
        }
        if (Object.keys(nextVv).length > 0) compactedVv = nextVv;
      }

      const nextRec: Record<string, unknown> = {
        ...rec,
        ...(newClock !== undefined ? { clock: newClock } : {}),
        lamport: newLamport,
      };

      if (compactedVv) nextRec.vv = compactedVv;
      else delete nextRec.vv;
      compactedEvents[key] = nextRec;
    });

    const filterByChange = (
      bucket: Record<string, Record<string, unknown>> | undefined
    ): Record<string, Record<string, unknown>> | undefined => {
      if (!bucket || typeof bucket !== 'object') return undefined;
      const filtered = Object.fromEntries(
        Object.entries(bucket).filter(([, entry]) => {
          if (!entry || typeof entry !== 'object') return false;
          const { change } = entry;

          return typeof change === 'string' && liveChanges.has(change);
        })
      );

      return Object.keys(filtered).length > 0 ? filtered : undefined;
    };

    const filteredContexts =
      contexts && typeof contexts === 'object'
        ? Object.fromEntries(
            Object.entries(contexts).filter(([id]) => reachableContexts.has(id))
          )
        : undefined;
    const filteredReserves = filterByChange(records['authored-reserves']);
    const filteredLanded = filterByChange(records['authored-landed']);
    const meta = records['authored-meta'];
    const filteredMeta =
      meta && typeof meta === 'object'
        ? Object.fromEntries(
            Object.entries(meta).filter(([changeId]) =>
              liveChanges.has(changeId)
            )
          )
        : undefined;
    const compactedVerdicts =
      verdicts && typeof verdicts === 'object'
        ? Object.fromEntries(
            Object.entries(verdicts).flatMap(([k, entry]) => {
              if (!entry || typeof entry !== 'object') return [];
              const rec = entry as Record<string, unknown>;

              if (typeof rec.order !== 'number') return [[k, entry]];
              let mappedOrder = lamportMap.get(rec.order);

              if (mappedOrder === undefined) {
                mappedOrder = 0;
                for (const [origL, nextL] of lamportMap) {
                  if (origL <= rec.order && nextL > mappedOrder) {
                    mappedOrder = nextL;
                  }
                }
              }

              return mappedOrder > 0
                ? [[k, { ...rec, order: mappedOrder }]]
                : [];
            })
          )
        : undefined;

    const scoped: Record<string, Record<string, unknown>> = {};

    if (Object.keys(compactedEvents).length > 0) {
      scoped['authored-events'] = compactedEvents;
    }
    if (filteredContexts && Object.keys(filteredContexts).length > 0) {
      scoped['authored-contexts'] = filteredContexts;
    }
    if (filteredReserves) {
      scoped['authored-reserves'] = filteredReserves;
    }
    if (filteredLanded) {
      scoped['authored-landed'] = filteredLanded;
    }
    if (filteredMeta && Object.keys(filteredMeta).length > 0) {
      scoped['authored-meta'] = filteredMeta;
    }
    if (compactedVerdicts && Object.keys(compactedVerdicts).length > 0) {
      scoped['authored-verdicts'] = compactedVerdicts;
    }

    return scoped as EditorDocumentRecords;
  };
  const reviewRecords = (() => {
    if (!rawReviewRecords) return undefined;
    if (reviewBindings.length > 0) {
      return scopeReviewRecordsToBindings(rawReviewRecords, reviewBindings);
    }
    const verdicts = rawReviewRecords['authored-verdicts'];

    if (
      !verdicts ||
      typeof verdicts !== 'object' ||
      Object.keys(verdicts).length === 0
    ) {
      return undefined;
    }
    const decidedChanges = new Set<string>();

    for (const entry of Object.values(verdicts)) {
      if (
        entry &&
        typeof entry === 'object' &&
        typeof (entry as Record<string, unknown>).change === 'string'
      ) {
        decidedChanges.add((entry as Record<string, unknown>).change as string);
      }
    }
    const events = rawReviewRecords['authored-events'];
    const filteredEvents =
      events && typeof events === 'object'
        ? Object.fromEntries(
            Object.entries(events).filter(([, entry]) => {
              if (!entry || typeof entry !== 'object') return false;
              const { change } = entry as Record<string, unknown>;

              return typeof change === 'string' && decidedChanges.has(change);
            })
          )
        : undefined;

    return {
      ...(filteredEvents && Object.keys(filteredEvents).length > 0
        ? { 'authored-events': filteredEvents }
        : {}),
      'authored-verdicts': verdicts,
    };
  })();

  return Object.freeze({
    diagnostics,
    mainStory,
    pendingCommentStories,
    pendingStoryRoots,
    quoteDiagnostics,
    renderedRoots,
    reviewBindings,
    reviewRecords,
  });
};

/** Resolve async images and KaTeX OMML equations on a synchronously compiled DOCX AST. */
export const resolveCompiledDocxDocument = async (
  pending: PendingCompiledDocx,
  {
    allowRemoteImages = false,
    blobs,
    signal,
  }: Readonly<{
    allowRemoteImages?: boolean;
    blobs?: DocxBlobSource;
    signal?: AbortSignal;
  }>
): Promise<CompiledDocxDocument> => {
  const {
    diagnostics,
    mainStory,
    pendingCommentStories,
    pendingStoryRoots,
    renderedRoots,
    reviewBindings,
    reviewRecords,
  } = pending;

  throwIfDocxAborted(signal);

  const resolveOptions = { allowRemoteImages, blobs, signal };
  const resolvedBlocks = await resolveBlocksAsync(
    mainStory.blocks,
    resolveOptions,
    diagnostics
  );
  const resolvedStoryBlocks = new Map<string, readonly CompiledBlock[]>();

  for (const [rootKey, story] of pendingStoryRoots) {
    const blocks = await resolveBlocksAsync(
      story.blocks,
      resolveOptions,
      diagnostics
    );

    resolvedStoryBlocks.set(
      rootKey,
      blocks.length > 0 ? blocks : [{ children: [], kind: 'paragraph' }]
    );
  }
  const resolvedFootnotes: CompiledFootnote[] = [];

  for (const entry of mainStory.footnotes) {
    const blocks = await resolveBlocksAsync(
      entry.blocks,
      resolveOptions,
      diagnostics
    );

    resolvedFootnotes.push({
      blocks:
        blocks.length > 0 ? blocks : [{ children: [], kind: 'paragraph' }],
      id: entry.id,
      ref: entry.ref,
    });
  }
  const resolvedComments: CompiledComment[] = [];

  for (const entry of pendingCommentStories) {
    const blocks = await resolveBlocksAsync(
      entry.story.blocks,
      resolveOptions,
      diagnostics
    );

    resolvedComments.push({
      blocks:
        blocks.length > 0 ? blocks : [{ children: [], kind: 'paragraph' }],
      comment: entry.comment,
      id: entry.id,
      paragraphId: entry.paragraphId,
    });
  }

  throwIfDocxAborted(signal);

  return Object.freeze({
    blocks: resolvedBlocks,
    comments: resolvedComments,
    diagnostics,
    footnotes: resolvedFootnotes,
    renderedRoots,
    reviewBindings,
    reviewRecords,
    ...(resolvedStoryBlocks.size > 0
      ? { storyBlocks: resolvedStoryBlocks }
      : {}),
  });
};
