import { docxLossyContent } from '../../internal/diagnostics';
import {
  contentTypeFor,
  type DocxContentTypeIndex,
} from '../../internal/packageParts';
import type { DocxListItem } from '../../internal/readDocxNumbering';
import { detectRasterType } from '../../internal/sourceEligibility';
import type { DocxRawBodySpan } from '../../internal/sourceEnvelope';
import type { DocxDiagnostic, DocxImportLimits } from '../../internal/types';
import { bytesToBase64, emuToPx } from '../../internal/units';
import {
  isWordElement,
  wordAttr,
  xmlChildElements,
  xmlElements,
  xmlGetAttribute,
  type XmlElement,
} from '../../internal/xmlTree';
import type { PartImageRelationship } from './opcRelationships';
import {
  DRAWING_NS_SET,
  OFFICE_VML_NS,
  parseRevisionDate,
  PIC_NS_SET,
  REL_NS,
  relIdAttr,
  REVISION_LIMIT_ERROR,
  STRICT_REL_NS,
  VML_NS,
  WP_NS_SET,
} from './readWordHelpers';
import {
  createDocxImportImageBudget,
  type ActiveWordRevision,
  type CollectedWordRevision,
  type DocxImportImageBudget,
  type ReadWordStoryOptions,
  type WordInlineNode,
} from './readWordTypes';
import {
  readWordColor,
  type WordDroppedFeature,
  type WordStyleIndex,
} from './wordStyles';

export interface ReadWordStoryContext {
  activeBookmarks: Map<string, string>;
  activeMoveFromRanges: Map<string, string>;
  activeMoveToRanges: Map<string, string>;
  activeRevisions: ActiveWordRevision[];
  readonly allowImages: boolean;
  readonly bindingBookmarks: ReadonlyMap<string, string> | undefined;
  blockBindingsStack: Array<Set<string>>;
  consumedInventoryStarts: Set<number>;
  readonly container: XmlElement;
  readonly contentTypes: DocxContentTypeIndex | undefined;
  currentCellBackgroundHex: string | undefined;
  diagnostics: DocxDiagnostic[];
  droppedProperties: Map<WordDroppedFeature, number>;
  readonly entries: ReadonlyMap<string, Uint8Array> | undefined;
  readonly footnoteIds: ReadonlySet<string> | undefined;
  readonly hyperlinks: ReadonlyMap<string, string>;
  readonly imageBudget: DocxImportImageBudget;
  readonly images: ReadonlyMap<string, PartImageRelationship> | undefined;
  inFormatChangeDeletePass: number;
  readonly limits: DocxImportLimits;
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
  revisionsById: Map<string, CollectedWordRevision>;
  rootBodySpans: readonly DocxRawBodySpan[];
  sawDroppedSymbol: boolean;
  sawEquationSimplified: boolean;
  sawHiddenText: boolean;
  sawImage: boolean;
  sawLinkedImage: boolean;
  sawNameValPrefix: boolean;
  sawUnresolvedEndnote: boolean;
  sawUnresolvedFootnote: boolean;
  sawUnsupportedDrawing: boolean;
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
    activeBookmarks: new Map<string, string>(),
    activeMoveFromRanges: new Map<string, string>(),
    activeMoveToRanges: new Map<string, string>(),
    activeRevisions: [],
    allowImages: options.allowImages ?? false,
    bindingBookmarks: options.bindingBookmarks,
    blockBindingsStack: [],
    consumedInventoryStarts: new Set<number>(),
    container,
    contentTypes: options.contentTypes,
    currentCellBackgroundHex: undefined,
    diagnostics: [],
    droppedProperties: new Map<WordDroppedFeature, number>(),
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
    referencedComments: new Set<string>(),
    referencedFootnotes: new Set<string>(),
    resolveListItem: options.resolveListItem,
    revisionBudget: options.revisionBudget ?? {
      count: 0,
      limitHit: false,
    },
    revisionsById: new Map<string, CollectedWordRevision>(),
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

  // Page-level background fill (`w:document/w:background`) counts as dropped background-color.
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
  const rawId = wordAttr(el, 'id');
  const id =
    rawId && rawId.trim() ? rawId.trim() : `auto-${ctx.revisionsById.size + 1}`;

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

export const handleMoveRangeElement = (
  ctx: ReadWordStoryContext,
  el: XmlElement
): boolean => {
  if (isWordElement(el, 'moveFromRangeStart')) {
    const id = wordAttr(el, 'id');
    const name = wordAttr(el, 'name');

    if (id && name) ctx.activeMoveFromRanges.set(id, name);

    return true;
  }
  if (isWordElement(el, 'moveFromRangeEnd')) {
    const id = wordAttr(el, 'id');

    if (id) ctx.activeMoveFromRanges.delete(id);

    return true;
  }
  if (isWordElement(el, 'moveToRangeStart')) {
    const id = wordAttr(el, 'id');
    const name = wordAttr(el, 'name');

    if (id && name) ctx.activeMoveToRanges.set(id, name);

    return true;
  }
  if (isWordElement(el, 'moveToRangeEnd')) {
    const id = wordAttr(el, 'id');

    if (id) ctx.activeMoveToRanges.delete(id);

    return true;
  }

  return false;
};

export const handleBookmarkElement = (
  ctx: ReadWordStoryContext,
  el: XmlElement
) => {
  if (!ctx.bindingBookmarks || ctx.bindingBookmarks.size === 0) return;
  if (isWordElement(el, 'bookmarkStart')) {
    const id = wordAttr(el, 'id');
    const name = wordAttr(el, 'name');
    const bindingId = name ? ctx.bindingBookmarks.get(name) : undefined;

    if (id && bindingId) {
      ctx.activeBookmarks.set(id, bindingId);
      for (const target of ctx.blockBindingsStack) target.add(bindingId);
    }
  } else if (isWordElement(el, 'bookmarkEnd')) {
    const id = wordAttr(el, 'id');

    if (id) ctx.activeBookmarks.delete(id);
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

const resolveEmbeddedImage = (
  ctx: ReadWordStoryContext,
  relId: string | undefined,
  alt: string | undefined,
  widthPx: number | undefined,
  heightPx: number | undefined,
  inHyperlink: boolean
): Extract<WordInlineNode, { kind: 'inlineImageBlock' }> | null => {
  if (ctx.inFormatChangeDeletePass > 0) return null;

  const noteImageLoss = () => {
    ctx.sawImage = true;
  };

  if (!ctx.allowImages || !ctx.images || !ctx.entries || !relId) {
    noteImageLoss();

    return null;
  }
  const rel = ctx.images.get(relId);

  if (!rel || rel.external || !rel.targetPart) {
    noteImageLoss();

    return null;
  }
  const bytes = ctx.entries.get(rel.targetPart);

  if (!bytes || bytes.byteLength === 0) {
    noteImageLoss();

    return null;
  }
  const detectedMime = detectRasterType(bytes);
  const declaredMime = ctx.contentTypes
    ? contentTypeFor(ctx.contentTypes, rel.targetPart)
    : undefined;

  if (
    !detectedMime ||
    (declaredMime &&
      declaredMime !== detectedMime &&
      !(declaredMime === 'image/jpg' && detectedMime === 'image/jpeg'))
  ) {
    noteImageLoss();

    return null;
  }
  if (bytes.byteLength > ctx.limits.maxImageBytes) {
    noteImageLoss();

    return null;
  }
  let dataUrl = ctx.imageBudget.dataUrls.get(rel.targetPart);

  if (!dataUrl) {
    if (
      !ctx.imageBudget.chargedParts.has(rel.targetPart) &&
      ctx.imageBudget.totalBytes + bytes.byteLength >
        ctx.limits.maxTotalImageBytes
    ) {
      noteImageLoss();

      return null;
    }
    if (!ctx.imageBudget.chargedParts.has(rel.targetPart)) {
      ctx.imageBudget.chargedParts.add(rel.targetPart);
      ctx.imageBudget.totalBytes += bytes.byteLength;
    }
    const offload = ctx.imageBudget.blobOffload;

    if (
      offload &&
      (bytes.byteLength > offload.inlineThresholdBytes ||
        offload.inlineTotalBytes + bytes.byteLength >
          offload.maxInlineTotalBytes)
    ) {
      const placeholder = `https://docx-blob.invalid/${offload.nonce}/${offload.offloadedParts.size}/${encodeURIComponent(rel.targetPart)}`;

      offload.offloadedParts.set(
        rel.targetPart,
        Object.freeze({
          bytes: bytes.slice(),
          mimeType: detectedMime,
          placeholder,
        })
      );
      dataUrl = placeholder;
    } else {
      if (offload) {
        offload.inlineTotalBytes += bytes.byteLength;
      }
      dataUrl = `data:${detectedMime};base64,${bytesToBase64(bytes)}`;
    }
    ctx.imageBudget.dataUrls.set(rel.targetPart, dataUrl);
  }
  if (inHyperlink && ctx.inFormatChangeDeletePass === 0) {
    ctx.sawLinkedImage = true;
  }
  const trimmedAlt = alt?.trim() || undefined;
  const imageRevisions = ctx.activeRevisions.filter((rev) => {
    const kind = ctx.revisionsById.get(rev.id)?.kind;

    return kind !== 'rPrChange' && kind !== 'pPrChange';
  });

  return {
    ...(trimmedAlt ? { alt: trimmedAlt } : {}),
    ...(heightPx === undefined ? {} : { heightPx }),
    kind: 'inlineImageBlock',
    revisions: imageRevisions,
    url: dataUrl,
    ...(widthPx === undefined ? {} : { widthPx }),
  };
};

export const readDrawingImage = (
  ctx: ReadWordStoryContext,
  drawingEl: XmlElement,
  inHyperlink: boolean,
  reportUnsupported = true
): Extract<WordInlineNode, { kind: 'inlineImageBlock' }> | null => {
  const descendants = xmlElements(drawingEl);
  const picEl = descendants.find(
    (el) => PIC_NS_SET.has(el.uri) && el.local === 'pic'
  );

  if (!picEl) {
    if (
      descendants.some(
        (el) => DRAWING_NS_SET.has(el.uri) && el.local === 'blip'
      )
    ) {
      ctx.sawImage = true;
    } else if (reportUnsupported) {
      ctx.sawUnsupportedDrawing = true;
    }

    return null;
  }
  const picDescendants = xmlElements(picEl);
  const blip = picDescendants.find(
    (el) => DRAWING_NS_SET.has(el.uri) && el.local === 'blip'
  );

  if (!blip) {
    if (reportUnsupported) ctx.sawUnsupportedDrawing = true;

    return null;
  }
  const embedId =
    xmlGetAttribute(blip, 'embed', REL_NS) ??
    xmlGetAttribute(blip, 'embed', STRICT_REL_NS);

  if (!embedId) {
    ctx.sawImage = true;

    return null;
  }
  const extent = descendants.find(
    (el) => WP_NS_SET.has(el.uri) && el.local === 'extent'
  );
  const widthPx = emuToPx(xmlGetAttribute(extent, 'cx'));
  const heightPx = emuToPx(xmlGetAttribute(extent, 'cy'));
  const docPr = descendants.find(
    (el) => WP_NS_SET.has(el.uri) && el.local === 'docPr'
  );
  const cNvPr = picDescendants.find(
    (el) => PIC_NS_SET.has(el.uri) && el.local === 'cNvPr'
  );
  const alt =
    xmlGetAttribute(docPr, 'descr')?.trim() ||
    xmlGetAttribute(docPr, 'title')?.trim() ||
    xmlGetAttribute(cNvPr, 'descr')?.trim() ||
    xmlGetAttribute(cNvPr, 'title')?.trim() ||
    undefined;

  return resolveEmbeddedImage(
    ctx,
    embedId,
    alt,
    widthPx,
    heightPx,
    inHyperlink
  );
};

export const readVmlImage = (
  ctx: ReadWordStoryContext,
  pictEl: XmlElement,
  inHyperlink: boolean,
  reportUnsupported = true
): Extract<WordInlineNode, { kind: 'inlineImageBlock' }> | null => {
  const descendants = xmlElements(pictEl);
  const imageData = descendants.find(
    (el) => el.uri === VML_NS && el.local === 'imagedata'
  );

  if (!imageData) {
    // Header text watermarks (`PowerPlusWaterMarkObject*`) are decoded into `pageChrome.watermark`.
    const vmlShapes =
      ctx.container.local === 'hdr'
        ? descendants.filter((el) => el.uri === VML_NS && el.local === 'shape')
        : [];
    const isDecodedWatermarkOnly =
      vmlShapes.length > 0 &&
      vmlShapes.every(
        (shape) =>
          (xmlGetAttribute(shape, 'id') ?? '').startsWith(
            'PowerPlusWaterMarkObject'
          ) &&
          xmlChildElements(shape).some(
            (child) =>
              child.uri === VML_NS &&
              child.local === 'textpath' &&
              Boolean(xmlGetAttribute(child, 'string')?.trim())
          )
      );

    if (reportUnsupported && !isDecodedWatermarkOnly) {
      ctx.sawUnsupportedDrawing = true;
    }

    return null;
  }
  const relId =
    relIdAttr(imageData) ??
    xmlGetAttribute(imageData, 'relid', OFFICE_VML_NS) ??
    xmlGetAttribute(imageData, 'relid');
  const shape = descendants.find(
    (el) => el.uri === VML_NS && el.local === 'shape'
  );
  const alt =
    xmlGetAttribute(shape, 'alt')?.trim() ||
    xmlGetAttribute(imageData, 'title', OFFICE_VML_NS)?.trim() ||
    xmlGetAttribute(imageData, 'title')?.trim() ||
    undefined;

  return resolveEmbeddedImage(
    ctx,
    relId,
    alt,
    undefined,
    undefined,
    inHyperlink
  );
};
