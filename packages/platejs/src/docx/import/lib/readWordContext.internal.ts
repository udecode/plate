import { docxLossyContent } from '../../internal/diagnostics';
import type { DocxListItem } from '../../internal/readDocxNumbering';
import type { DocxRawBodySpan } from '../../internal/sourceEnvelope';
import type { DocxDiagnostic } from '../../internal/types';
import {
  isWordElement,
  wordAttr,
  xmlChildElements,
  xmlGetAttribute,
  type XmlElement,
} from '../../internal/xmlTree';
import { parseRevisionDate, REVISION_LIMIT_ERROR } from './readWordHelpers';
import type { ReadWordImageContext } from './readWordImages.internal';
import {
  createDocxImportImageBudget,
  type ActiveWordRevision,
  type CollectedWordRevision,
  type ReadWordStoryOptions,
  type WordInlineNode,
} from './readWordTypes';
import {
  readWordColor,
  type WordDroppedFeature,
} from './wordStyleClassify.internal';
import type { WordStyleIndex } from './wordStyles';

export type RevisionWrapperKind = 'del' | 'ins' | 'moveFrom' | 'moveTo';

const REVISION_WRAPPER_KINDS = new Set<string>([
  'del',
  'ins',
  'moveFrom',
  'moveTo',
]);

export const readRevisionWrapperKind = (
  el: XmlElement
): RevisionWrapperKind | undefined =>
  isWordElement(el) && REVISION_WRAPPER_KINDS.has(el.local)
    ? (el.local as RevisionWrapperKind)
    : undefined;

export interface ReadWordStoryContext extends ReadWordImageContext {
  activeBookmarks: Map<string, string>;
  activeMoveFromRanges: Map<string, string>;
  activeMoveToRanges: Map<string, string>;
  readonly bindingBookmarks: ReadonlyMap<string, string> | undefined;
  blockBindingsStack: Array<Set<string>>;
  consumedInventoryStarts: Set<number>;
  currentCellBackgroundHex: string | undefined;
  diagnostics: DocxDiagnostic[];
  droppedProperties: Map<WordDroppedFeature, number>;
  readonly footnoteIds: ReadonlySet<string> | undefined;
  readonly hyperlinks: ReadonlyMap<string, string>;
  readonly numbering: ReadonlyMap<XmlElement, DocxListItem>;
  readonly part: string;
  readonly preserveMentions: boolean;
  readonly preserveTableStyles: boolean;
  readonly preserveToc: boolean;
  readonly preserveWordFields: boolean;
  referencedComments: Set<string>;
  referencedFootnotes: Set<string>;
  readonly resolveListItem:
    | ((properties: XmlElement | undefined) => DocxListItem | undefined)
    | undefined;
  readonly revisionBudget: { count: number; limitHit: boolean };
  rootBodySpans: readonly DocxRawBodySpan[];
  sawDroppedSymbol: boolean;
  sawEquationSimplified: boolean;
  sawHiddenText: boolean;
  sawNameValPrefix: boolean;
  sawUnresolvedEndnote: boolean;
  sawUnresolvedFootnote: boolean;
  readonly styles: WordStyleIndex;
  readonly suppressMissingEndnoteRefDiagnostic: boolean;
  readonly suppressMissingFootnoteRefDiagnostic: boolean;
  suppressTocCachedPropertyDrops: number;
}

export const createReadWordStoryContext = (
  container: XmlElement,
  options: ReadWordStoryOptions
): ReadWordStoryContext => {
  const ctx: ReadWordStoryContext = {
    activeBookmarks: new Map(),
    activeMoveFromRanges: new Map(),
    activeMoveToRanges: new Map(),
    activeRevisions: [],
    allowImages: options.allowImages ?? false,
    bindingBookmarks: options.bindingBookmarks,
    blockBindingsStack: [],
    consumedInventoryStarts: new Set(),
    container,
    contentTypes: options.contentTypes,
    currentCellBackgroundHex: undefined,
    diagnostics: [],
    droppedProperties: new Map(),
    entries: options.entries,
    footnoteIds: options.footnoteIds,
    hyperlinks: options.hyperlinks,
    imageBudget: options.imageBudget ?? createDocxImportImageBudget(),
    images: options.images,
    inFormatChangeDeletePass: 0,
    limits: options.limits,
    numbering: options.numbering,
    part: options.part,
    preserveMentions: options.preserveMentions ?? false,
    preserveTableStyles: options.preserveTableStyles ?? false,
    preserveToc: options.preserveToc ?? false,
    preserveWordFields: options.preserveWordFields ?? false,
    referencedComments: new Set(),
    referencedFootnotes: new Set(),
    resolveListItem: options.resolveListItem,
    revisionBudget: options.revisionBudget ?? { count: 0, limitHit: false },
    revisionsById: new Map(),
    rootBodySpans: Object.freeze([]),
    sawDroppedSymbol: false,
    sawEquationSimplified: false,
    sawHiddenText: false,
    sawImage: false,
    sawLinkedImage: false,
    sawNameValPrefix: false,
    sawUnresolvedEndnote: false,
    sawUnresolvedFootnote: false,
    sawUnsupportedDrawing: false,
    styles: options.styles,
    suppressMissingEndnoteRefDiagnostic:
      options.suppressMissingEndnoteRefDiagnostic ?? false,
    suppressMissingFootnoteRefDiagnostic:
      options.suppressMissingFootnoteRefDiagnostic ?? false,
    suppressTocCachedPropertyDrops: 0,
  };

  if (options.rootDocument && isWordElement(options.rootDocument, 'document')) {
    for (const child of xmlChildElements(options.rootDocument)) {
      if (
        isWordElement(child, 'background') &&
        (readWordColor(child, 'color').kind !== 'unset' ||
          xmlChildElements(child).length > 0)
      ) {
        dropProperty(ctx, 'background-color');
      }
    }
  }

  return ctx;
};

export const recordConsumedElement = (
  ctx: ReadWordStoryContext,
  element: XmlElement
) => {
  if (element.startCodeUnit !== undefined) {
    ctx.consumedInventoryStarts.add(element.startCodeUnit);
  }
};

export const dropProperty = (
  ctx: ReadWordStoryContext,
  feature: WordDroppedFeature,
  count = 1
) => {
  if (ctx.suppressTocCachedPropertyDrops > 0) return;
  ctx.droppedProperties.set(
    feature,
    (ctx.droppedProperties.get(feature) ?? 0) + count
  );
};

export const currentRevisions = (
  ctx: ReadWordStoryContext
): readonly ActiveWordRevision[] =>
  ctx.activeRevisions.length > 0 ? [...ctx.activeRevisions] : [];

export const registerRevision = (
  ctx: ReadWordStoryContext,
  el: XmlElement,
  kind: CollectedWordRevision['kind']
): string | null => {
  const rawId = wordAttr(el, 'id')?.trim();
  const id = rawId || `auto-${ctx.revisionsById.size + 1}`;

  if (ctx.revisionsById.has(id)) return id;
  if (ctx.revisionBudget.count >= ctx.limits.maxRevisions) {
    if (!ctx.revisionBudget.limitHit) {
      ctx.revisionBudget.limitHit = true;
      ctx.diagnostics.push(
        REVISION_LIMIT_ERROR(ctx.limits, ctx.revisionBudget.count + 1)
      );
    }

    return null;
  }
  ctx.revisionBudget.count += 1;

  const rawAuthor = wordAttr(el, 'author')?.trim();

  if (!rawAuthor) {
    ctx.diagnostics.push(
      docxLossyContent({
        feature: 'tracked-revision',
        message: `Word revision ${id} is missing an author.`,
        part: ctx.part,
      })
    );
  }
  const rawDate =
    xmlGetAttribute(
      el,
      'dateUtc',
      'http://schemas.microsoft.com/office/word/2023/wordml/word16du'
    ) ?? wordAttr(el, 'date');
  const parsedDate = parseRevisionDate(rawDate);

  if (rawDate !== undefined && parsedDate === null) {
    ctx.diagnostics.push(
      docxLossyContent({
        feature: 'tracked-revision',
        message: `Word revision ${id} has an invalid date.`,
        part: ctx.part,
      })
    );
  }

  const moveName =
    kind === 'moveFrom'
      ? [...ctx.activeMoveFromRanges.values()].at(-1)
      : kind === 'moveTo'
        ? [...ctx.activeMoveToRanges.values()].at(-1)
        : undefined;

  ctx.revisionsById.set(id, {
    authorId: rawAuthor || 'Unknown',
    createdAt: parsedDate ?? 0,
    id,
    kind,
    ...(moveName ? { moveName } : {}),
  });

  return id;
};

export const registerRevisionWrapper = (
  ctx: ReadWordStoryContext,
  el: XmlElement,
  kind: RevisionWrapperKind
): ActiveWordRevision | null => {
  const revId = registerRevision(ctx, el, kind);

  return revId
    ? {
        id: revId,
        mode: kind === 'ins' || kind === 'moveTo' ? 'insert' : 'delete',
      }
    : null;
};

export const handleMoveRangeElement = (
  ctx: ReadWordStoryContext,
  el: XmlElement
): boolean => {
  if (!isWordElement(el)) return false;
  const isFrom =
    el.local === 'moveFromRangeStart' || el.local === 'moveFromRangeEnd';
  const isTo = el.local === 'moveToRangeStart' || el.local === 'moveToRangeEnd';

  if (!isFrom && !isTo) return false;
  const ranges = isFrom ? ctx.activeMoveFromRanges : ctx.activeMoveToRanges;
  const id = wordAttr(el, 'id');

  if (id) {
    if (el.local.endsWith('Start')) {
      const name = wordAttr(el, 'name');

      if (name) ranges.set(id, name);
    } else {
      ranges.delete(id);
    }
  }

  return true;
};

export const handleBookmarkElement = (
  ctx: ReadWordStoryContext,
  el: XmlElement
) => {
  if (!ctx.bindingBookmarks || ctx.bindingBookmarks.size === 0) return;
  const id = wordAttr(el, 'id');

  if (!id) return;
  if (isWordElement(el, 'bookmarkStart')) {
    const name = wordAttr(el, 'name');
    const bindingId = name ? ctx.bindingBookmarks.get(name) : undefined;

    if (bindingId) {
      ctx.activeBookmarks.set(id, bindingId);
      for (const target of ctx.blockBindingsStack) target.add(bindingId);
    }
  } else if (isWordElement(el, 'bookmarkEnd')) {
    ctx.activeBookmarks.delete(id);
  }
};

export const pushHyperlinkInlines = (
  ctx: ReadWordStoryContext,
  target: WordInlineNode[],
  linkChildren: WordInlineNode[],
  url: string
) => {
  const linkRevisions = currentRevisions(ctx);

  if (!linkChildren.some((item) => item.kind === 'inlineImageBlock')) {
    target.push({
      children: linkChildren,
      kind: 'link',
      revisions: linkRevisions,
      url,
    });

    return;
  }
  let pending: WordInlineNode[] = [];
  const flushLink = () => {
    if (pending.length === 0) return;
    target.push({
      children: pending,
      kind: 'link',
      revisions: linkRevisions,
      url,
    });
    pending = [];
  };

  for (const item of linkChildren) {
    if (item.kind === 'inlineImageBlock') {
      flushLink();
      target.push(item);
    } else {
      pending.push(item);
    }
  }
  flushLink();
};
