import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  pointCompare,
  type Range,
} from '../../../core';
import { PAGE_SETTINGS_FIELD_KEY } from '../../../pagination';
import { throwIfDocxAborted } from '../../internal/abort';
import {
  docxLossyContent,
  docxPropertyDropped,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type { BoundedDocxPackage } from '../../internal/docxPackage';
import {
  decideUrl,
  isCanonicalBlobUri,
} from '../../internal/listAndTableHelpers.internal';
import {
  createDocxNumberingResolver,
  readDocxNumbering,
} from '../../internal/numbering';
import * as P from '../../internal/packageParts';
import * as PL from '../../internal/pageLayout';
import * as A from '../../internal/plateAdapter.internal';
import {
  buildDocxSourceEnvelope,
  type DocxRawBodySpan,
} from '../../internal/sourceEnvelope';
import type * as T from '../../internal/types';
import * as X from '../../internal/xmlTree';
import {
  applyMainStoryReviewPipeline,
  type BoundedDocxImportOutcome,
  type DocxBlobSink,
  type DocxImportFailure,
  type DocxImportPageChrome,
  type DocxImportTarget,
  type DocxSchemaRepairDiagnostic,
  type DroppedPropertiesMap,
  rootValue,
} from './importDocxReview.internal';
import {
  createDocxImportImageBudget,
  type DocxImportImageBudget,
  readWordStory,
} from './readWordDocument';
import {
  type DecodedStoryResult,
  mapBodySpansThroughDecoded,
  replacePlaceholderImageUrls,
  verifyReviewBindings,
} from './reviewRestore';
import * as WS from './wordStyles';

const DOCX_MAX_AGGREGATE_INLINE_IMAGE_BYTES = 1_048_576;

export const createAbortError = (): Error => {
  const error = new Error('The operation was aborted.');
  error.name = 'AbortError';
  return error;
};

export const failed = (
  diagnostic: T.DocxErrorDiagnostic,
  diagnostics: readonly T.DocxDiagnostic[] = []
): DocxImportFailure =>
  Object.freeze({
    diagnostics: A.assertErrorFirstDiagnostics('DOCX', [
      diagnostic,
      ...diagnostics,
    ]),
    ok: false,
  });

const isVisibleLoss = (d: T.DocxDiagnostic) =>
  d.code === 'lossy-content' ||
  (d.code === 'schema-repair' &&
    d.impact === 'lossy' &&
    d.repair !== 'resolve-exclusive-property') ||
  (d.code === 'resource-omitted' && d.impact === 'lossy') ||
  (d.code === 'unsupported-content' && d.impact === 'lossy');

const applyLossPolicy = (
  diagnostics: readonly T.DocxDiagnostic[],
  lossPolicy: 'allow' | 'reject'
): readonly T.DocxDiagnostic[] =>
  Object.freeze(
    diagnostics.map((d) =>
      lossPolicy === 'reject' && d.severity === 'warning' && isVisibleLoss(d)
        ? (Object.freeze({
            ...d,
            severity: 'error' as const,
          }) as T.DocxDiagnostic)
        : d
    )
  );

const decodeFailure = (
  part: string,
  cause?: unknown
): T.DocxErrorDiagnostic => {
  let detail = '';
  if (cause instanceof A.EditorSchemaValidationError) {
    const first =
      'diagnostics' in cause && Array.isArray(cause.diagnostics)
        ? cause.diagnostics[0]
        : undefined;
    const msg =
      first &&
      typeof first === 'object' &&
      'message' in first &&
      typeof first.message === 'string'
        ? first.message
        : undefined;
    detail = (msg ?? cause.message).trim();
  } else if (cause instanceof Error) detail = cause.message.trim();
  return Object.freeze({
    code: 'decode-failed',
    message: detail
      ? `DOCX content could not be decoded by the installed editor schema: ${detail}`
      : 'DOCX content could not be decoded by the installed editor schema.',
    part,
    severity: 'error',
  });
};

const emitDroppedProperties = (
  diagnostics: T.DocxDiagnostic[],
  dropped: DroppedPropertiesMap,
  part: string
): void => {
  for (const [feature, { count, message }] of dropped) {
    diagnostics.push(docxPropertyDropped({ count, feature, message, part }));
  }
};

const pushUnmappedPartWarning = (
  pkg: BoundedDocxPackage,
  diagnostics: T.DocxDiagnostic[],
  part: string,
  feature: 'endnote' | 'footer' | 'footnote' | 'header'
): void => {
  const sourceLocation = pkg.xmlRoots.get(part);
  diagnostics.push({
    action: 'dropped',
    code: 'unsupported-content',
    feature,
    impact: 'lossy',
    message: `DOCX ${feature} content is not mapped into the main document.`,
    part,
    severity: 'warning',
    ...(sourceLocation ? { sourceLocation } : {}),
  });
};

const inspectDocxStoryParts = (
  pkg: BoundedDocxPackage,
  styleIndex: WS.WordStyleIndex,
  diagnostics: T.DocxDiagnostic[],
  partNames: readonly string[],
  feature: 'footer' | 'header',
  decodedParts?: ReadonlySet<string>
): void => {
  const nonEmpty = partNames.find((name) => {
    if (decodedParts?.has(name)) return false;
    if (!pkg.xmlRoots.has(name)) return true;
    const doc = P.parseOptionalXml(pkg.entries, name);
    return !doc || !WS.isEmptyXmlStory(doc.root, styleIndex.mayParagraphDraw);
  });
  if (nonEmpty) pushUnmappedPartWarning(pkg, diagnostics, nonEmpty, feature);
};

const expandCollapsedCommentPoint = <V extends A.Value>(
  resultDocument: A.EditorDocumentValue<V>,
  point: Point
): Range | null => {
  const getNodeAt = (
    path: readonly number[],
    root?: string
  ): Descendant | undefined => {
    let current: readonly Descendant[] =
      root && resultDocument.roots && Object.hasOwn(resultDocument.roots, root)
        ? (resultDocument.roots[root] ?? [])
        : resultDocument.children;
    let node: Descendant | undefined;
    for (const index of path) {
      node = current[index];
      if (!node) return undefined;
      if (isElementNode(node)) current = node.children;
    }
    return node;
  };
  const snapTextLeaf = (
    path: Path,
    offset: number,
    root?: string
  ): Range | null => {
    const node = getNodeAt(path, root);
    if (!node || !isTextNode(node) || node.text.length === 0) return null;
    const { text } = node;
    const clamped = Math.max(0, Math.min(offset, text.length));
    const probe =
      clamped < text.length && /\S/.test(text[clamped])
        ? clamped
        : clamped > 0 && /\S/.test(text[clamped - 1])
          ? clamped - 1
          : -1;
    const pt = (off: number) => ({
      offset: off,
      path,
      ...(root ? { root } : {}),
    });
    if (probe >= 0) {
      let start = probe;
      let end = probe + 1;
      while (start > 0 && /\S/.test(text[start - 1])) start -= 1;
      while (end < text.length && /\S/.test(text[end])) end += 1;
      return { anchor: pt(start), focus: pt(end) };
    }
    const start = clamped < text.length ? clamped : clamped - 1;
    return { anchor: pt(start), focus: pt(start + 1) };
  };
  const direct = snapTextLeaf(point.path, point.offset, point.root);
  if (direct) return direct;
  if (point.path.length < 2) return null;
  const parentPath = point.path.slice(0, -1);
  const parent = getNodeAt(parentPath, point.root);
  if (!parent || !isElementNode(parent)) return null;
  const startIdx = point.path.at(-1) ?? 0;
  for (let dist = 1; dist < parent.children.length; dist += 1) {
    for (const idx of [startIdx - dist, startIdx + dist]) {
      if (idx < 0 || idx >= parent.children.length) continue;
      const child = parent.children[idx];
      if (isTextNode(child) && child.text.length > 0) {
        return snapTextLeaf(
          [...parentPath, idx],
          idx < startIdx ? child.text.length : 0,
          point.root
        );
      }
    }
  }
  return null;
};

const readEvenAndOddHeaders = (
  pkg: BoundedDocxPackage,
  mainDocumentPart: string
): boolean => {
  let settingsPart: string | undefined;
  try {
    settingsPart =
      P.readRelationships(pkg.entries, mainDocumentPart).find(
        (r) =>
          !r.external &&
          r.targetPart &&
          r.type.toLowerCase().endsWith('/settings')
      )?.targetPart ?? undefined;
  } catch {
    /* ignore malformed rels */
  }
  const doc = P.parseOptionalXml(
    pkg.entries,
    settingsPart ?? 'word/settings.xml'
  );
  const el = doc ? X.xmlFindChild(doc.root, 'evenAndOddHeaders') : undefined;
  return el !== undefined && !X.isToggleDisabled(X.wordAttr(el, 'val'));
};

const parseBodyWordSections = (
  pkg: BoundedDocxPackage,
  mainDocumentPart: string,
  body: X.XmlElement,
  activeBodySpans: readonly DocxRawBodySpan[]
): readonly PL.ParsedWordSection[] => {
  const relById = new Map<string, string>();
  try {
    for (const rel of P.readRelationships(pkg.entries, mainDocumentPart)) {
      if (!rel.external && rel.targetPart) relById.set(rel.id, rel.targetPart);
    }
  } catch {
    /* ignore malformed rels */
  }
  const blockEndFor = (xmlIdx: number): number => {
    let last = -1;
    for (const span of activeBodySpans) {
      if (span.xmlStart <= xmlIdx && span.blockEnd > span.blockStart) {
        last = Math.max(last, span.blockEnd - 1);
      }
    }
    return last;
  };
  const sections: PL.ParsedWordSection[] = [];
  const children = X.xmlChildElements(body);
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!child) continue;
    if (X.isWordElement(child, 'p')) {
      const sectPr = X.wordChild(X.wordChild(child, 'pPr'), 'sectPr');
      if (sectPr) {
        sections.push(
          PL.parseWordSectionProperties(sectPr, relById, blockEndFor(i))
        );
      }
    } else if (X.isWordElement(child, 'sectPr')) {
      sections.push(PL.parseWordSectionProperties(child, relById));
    }
  }
  return sections;
};

export const importBoundedDocx = async <V extends A.Value>(
  target: DocxImportTarget<V>,
  pkg: BoundedDocxPackage,
  limits: T.DocxImportLimits,
  lossPolicy: 'allow' | 'reject',
  retainSource: boolean,
  resolveAuthorName: (userId: string) => string,
  blobs?: DocxBlobSink,
  blobInlineThresholdBytes?: number,
  signal?: AbortSignal
): Promise<BoundedDocxImportOutcome<V>> => {
  const parts = P.resolveDocxPackageParts(pkg.entries, pkg.mainDocumentPart);
  const { mainDocumentPart } = parts;
  const invalidPackage = (message: string) =>
    failed(
      Object.freeze({
        code: 'invalid-package' as const,
        message,
        part: mainDocumentPart,
        severity: 'error' as const,
      })
    );
  if (!pkg.entries.has(mainDocumentPart)) {
    return invalidPackage(`DOCX is missing ${mainDocumentPart}.`);
  }
  const mainDoc = P.parseOptionalXml(pkg.entries, mainDocumentPart);
  if (!mainDoc) {
    return invalidPackage(
      `DOCX contains malformed XML in ${mainDocumentPart}.`
    );
  }
  const body = X.xmlFindChild(mainDoc.root, 'body');
  if (!body) {
    return invalidPackage(
      `DOCX ${mainDocumentPart} is missing a body element.`
    );
  }
  const stylesDoc = P.parseOptionalXml(pkg.entries, parts.stylesPart);
  const numberingDoc = P.parseOptionalXml(pkg.entries, parts.numberingPart);
  const styleIndex = WS.createWordStyleIndex(stylesDoc);
  const diagnostics: T.DocxDiagnostic[] = [];

  if (!target.hasPageLayout) {
    inspectDocxStoryParts(
      pkg,
      styleIndex,
      diagnostics,
      parts.headerParts,
      'header'
    );
    inspectDocxStoryParts(
      pkg,
      styleIndex,
      diagnostics,
      parts.footerParts,
      'footer'
    );
    let sectionCount = 0;
    for (const child of X.xmlChildElements(body)) {
      if (
        X.isWordElement(child, 'sectPr') ||
        (X.isWordElement(child, 'p') &&
          X.wordChild(X.wordChild(child, 'pPr'), 'sectPr'))
      ) {
        sectionCount += 1;
      }
    }
    if (sectionCount > 1) {
      diagnostics.push(
        docxUnsupportedContent({
          action: 'dropped',
          feature: 'section-layout',
          impact: 'lossy',
          message:
            'DOCX multi-section page layout requires BasePaginationPlugin or PaginationPlugin.',
          part: mainDocumentPart,
        })
      );
    }
  }

  const footnotesDoc = P.parseOptionalXml(pkg.entries, parts.footnotesPart);
  const footnoteNotes =
    footnotesDoc && target.hasFootnotes
      ? WS.findXmlNoteElements(footnotesDoc, 'footnote')
      : [];
  const footnoteIdSet =
    footnoteNotes.length > 0
      ? new Set(footnoteNotes.map((n) => n.id))
      : undefined;
  const reportedMissingFootnotePart = Boolean(
    parts.footnotesPart &&
    !target.hasFootnotes &&
    (!footnotesDoc ||
      WS.xmlPartHoldsNotes(footnotesDoc, styleIndex.mayParagraphDraw))
  );
  if (reportedMissingFootnotePart && parts.footnotesPart) {
    pushUnmappedPartWarning(pkg, diagnostics, parts.footnotesPart, 'footnote');
  }
  const endnotesDoc = P.parseOptionalXml(pkg.entries, parts.endnotesPart);
  const reportedMissingEndnotePart = Boolean(
    parts.endnotesPart &&
    (!endnotesDoc ||
      WS.xmlPartHoldsNotes(endnotesDoc, styleIndex.mayParagraphDraw))
  );
  if (reportedMissingEndnotePart && parts.endnotesPart) {
    pushUnmappedPartWarning(pkg, diagnostics, parts.endnotesPart, 'endnote');
  }

  throwIfDocxAborted(signal, target.abortError);
  const review = verifyReviewBindings(
    pkg.entries,
    mainDocumentPart,
    mainDoc,
    numberingDoc,
    stylesDoc,
    parts.customXmlParts,
    diagnostics
  );
  const comments = WS.readCommentRecords(
    pkg.entries,
    parts.commentsPart,
    parts.commentsExtendedPart,
    parts.commentsIdsPart,
    parts.commentsExtensiblePart,
    parts.peoplePart,
    limits
  );
  const mainNumbering = readDocxNumbering(mainDoc, {
    numbering: numberingDoc,
    styles: stylesDoc,
  });
  const contentTypesRaw = pkg.entries.get('[Content_Types].xml');
  const contentTypes = contentTypesRaw
    ? (() => {
        try {
          return P.readContentTypes(
            contentTypesRaw,
            pkg.entries instanceof P.DocxParts
              ? pkg.entries.cachedXml(contentTypesRaw)
              : undefined
          );
        } catch {
          return undefined;
        }
      })()
    : undefined;
  const offloadNonce =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const imageBudget: DocxImportImageBudget = createDocxImportImageBudget(
    blobs
      ? {
          inlineThresholdBytes: blobInlineThresholdBytes ?? 0,
          inlineTotalBytes: 0,
          maxInlineTotalBytes: DOCX_MAX_AGGREGATE_INLINE_IMAGE_BYTES,
          nonce: offloadNonce,
          offloadedParts: new Map(),
        }
      : undefined
  );
  const revisionBudget = { count: 0, limitHit: false };
  const numberingResolver = createDocxNumberingResolver({
    numbering: numberingDoc,
    styles: stylesDoc,
  });
  const mainStory = readWordStory(body, {
    allowImages: true,
    ...(review ? { bindingBookmarks: review.bindingBookmarks } : {}),
    ...(contentTypes ? { contentTypes } : {}),
    entries: pkg.entries,
    ...(footnoteIdSet ? { footnoteIds: footnoteIdSet } : {}),
    ...P.storyRelationships(pkg.entries, mainDocumentPart),
    imageBudget,
    limits,
    numbering: mainNumbering,
    part: mainDocumentPart,
    preserveMentions: target.hasMention,
    preservePageBreaks: target.hasPageBreak,
    preserveTableStyles: target.hasTable,
    preserveToc: target.hasToc,
    preserveWordFields: target.hasWordField,
    resolveListItem: numberingResolver.forProperties,
    revisionBudget,
    rootDocument: mainDoc.root,
    styles: styleIndex,
    suppressMissingEndnoteRefDiagnostic: reportedMissingEndnotePart,
    suppressMissingFootnoteRefDiagnostic: reportedMissingFootnotePart,
  });

  const consumedInventoryByPart = new Map<string, Set<number>>([
    [mainDocumentPart, new Set(mainStory.consumedInventoryStarts)],
  ]);
  diagnostics.push(...mainStory.diagnostics);
  const mainLimitError = mainStory.diagnostics.find(
    (d): d is T.DocxErrorDiagnostic => d.severity === 'error'
  );
  if (mainLimitError) {
    return failed(
      mainLimitError,
      diagnostics.filter((d) => d !== mainLimitError)
    );
  }
  const droppedMain: DroppedPropertiesMap = new Map();
  for (const [feature, count] of mainStory.droppedProperties) {
    droppedMain.set(feature, {
      count,
      message: `DOCX ${feature} formatting was omitted.`,
    });
  }

  const revisionIds = new Set(mainStory.revisions.map((r) => r.id));
  const decodedProposed = target.decodeStory(mainStory.blocks, {
    consumedInventoryStarts: consumedInventoryByPart.get(mainDocumentPart),
    diagnostics,
    droppedProperties: droppedMain,
    mode: 'proposed',
    part: mainDocumentPart,
    revisions: mainStory.revisions,
    selectedRevisionIds: revisionIds,
  });

  const decodeSecondaryStory = (
    input: Readonly<{
      allowImages?: boolean;
      allowReviewMode?: boolean;
      contentTypes?: P.DocxContentTypeIndex;
      droppedProperties?: DroppedPropertiesMap;
      element: X.XmlElement;
      flattenedRevisionMessage: string;
      flushDroppedProperties?: boolean;
      hyperlinks: ReadonlyMap<string, string>;
      imageBudget?: DocxImportImageBudget;
      images?: ReadonlyMap<string, P.PartImageRelationship>;
      isCommentsStory?: boolean;
      numbering: ReturnType<typeof readDocxNumbering>;
      part: string;
    }>
  ):
    | Readonly<{ failure: DocxImportFailure; ok: false }>
    | Readonly<{
        decoded: DecodedStoryResult;
        droppedProperties: DroppedPropertiesMap;
        ok: true;
        usedReviewMode: boolean;
      }> => {
    const story = readWordStory(input.element, {
      ...(input.allowImages ? { allowImages: true, entries: pkg.entries } : {}),
      ...(input.contentTypes ? { contentTypes: input.contentTypes } : {}),
      hyperlinks: input.hyperlinks,
      ...(input.imageBudget ? { imageBudget: input.imageBudget } : {}),
      ...(input.images ? { images: input.images } : {}),
      limits,
      numbering: input.numbering,
      part: input.part,
      preserveMentions: target.hasMention,
      preserveTableStyles: target.hasTable,
      preserveWordFields: target.hasWordField,
      resolveListItem: numberingResolver.forProperties,
      revisionBudget,
      styles: styleIndex,
    });
    let consumed = consumedInventoryByPart.get(input.part);
    if (!consumed) {
      consumed = new Set();
      consumedInventoryByPart.set(input.part, consumed);
    }
    for (const s of story.consumedInventoryStarts) consumed.add(s);
    const storyError = story.diagnostics.find(
      (d): d is T.DocxErrorDiagnostic => d.severity === 'error'
    );
    if (storyError) {
      return {
        failure: failed(
          storyError,
          [...diagnostics, ...story.diagnostics].filter((d) => d !== storyError)
        ),
        ok: false,
      };
    }
    diagnostics.push(...story.diagnostics);
    const usedReviewMode = Boolean(
      input.allowReviewMode && story.revisions.length > 0 && target.hasAuthored
    );
    if (story.revisions.length > 0 && !usedReviewMode) {
      diagnostics.push(
        docxLossyContent({
          feature: 'tracked-revision',
          message: input.flattenedRevisionMessage,
          part: input.part,
        })
      );
    }
    const dropped: DroppedPropertiesMap = input.droppedProperties ?? new Map();
    for (const [feature, count] of story.droppedProperties) {
      const existing = dropped.get(feature);
      dropped.set(feature, {
        count: (existing?.count ?? 0) + count,
        message: existing?.message ?? `DOCX ${feature} formatting was omitted.`,
      });
    }
    const decoded = target.decodeStory(story.blocks, {
      consumedInventoryStarts: consumed,
      diagnostics,
      droppedProperties: dropped,
      ...(input.isCommentsStory ? { isCommentsStory: true } : {}),
      mode: usedReviewMode ? 'review' : 'proposed',
      part: input.part,
      revisions: story.revisions,
      selectedRevisionIds: new Set(story.revisions.map((r) => r.id)),
    });
    if (input.flushDroppedProperties) {
      emitDroppedProperties(diagnostics, dropped, input.part);
    }
    return { decoded, droppedProperties: dropped, ok: true, usedReviewMode };
  };

  const footnoteDefNodes: Descendant[] = [];
  if (
    target.hasFootnotes &&
    parts.footnotesPart &&
    footnotesDoc &&
    mainStory.referencedFootnotes.size > 0
  ) {
    const fnHyperlinks = P.readPartHyperlinks(pkg.entries, parts.footnotesPart);
    const fnNumbering = readDocxNumbering(footnotesDoc, {
      numbering: numberingDoc,
      styles: stylesDoc,
    });
    for (const note of footnoteNotes) {
      if (!mainStory.referencedFootnotes.has(note.id)) continue;
      const res = decodeSecondaryStory({
        element: note.element,
        flattenedRevisionMessage:
          'Tracked revisions inside DOCX footnotes were flattened into proposed text.',
        hyperlinks: fnHyperlinks,
        numbering: fnNumbering,
        part: parts.footnotesPart,
      });
      if (!res.ok) return res.failure;
      footnoteDefNodes.push(
        ...target.decodeFootnoteDefinition(
          note.id,
          res.decoded.nodes,
          diagnostics,
          res.droppedProperties,
          parts.footnotesPart
        )
      );
      emitDroppedProperties(
        diagnostics,
        res.droppedProperties,
        parts.footnotesPart
      );
    }
    if (
      footnoteNotes.some(
        (n) =>
          !mainStory.referencedFootnotes.has(n.id) &&
          !WS.isEmptyXmlStory(n.element, styleIndex.mayParagraphDraw)
      )
    ) {
      pushUnmappedPartWarning(
        pkg,
        diagnostics,
        parts.footnotesPart,
        'footnote'
      );
    }
  } else if (
    target.hasFootnotes &&
    parts.footnotesPart &&
    footnotesDoc &&
    WS.xmlPartHoldsNotes(footnotesDoc, styleIndex.mayParagraphDraw)
  ) {
    pushUnmappedPartWarning(pkg, diagnostics, parts.footnotesPart, 'footnote');
  }

  emitDroppedProperties(diagnostics, droppedMain, mainDocumentPart);
  let proposed: A.EditorDocumentValue<V>;
  let repairs: readonly DocxSchemaRepairDiagnostic[];
  let resultCommentRanges: ReadonlyMap<string, Range>;
  try {
    ({
      commentRanges: resultCommentRanges,
      document: proposed,
      repairs,
    } = target.fitReportedDocument(
      {
        children: rootValue(
          [...decodedProposed.nodes, ...footnoteDefNodes],
          target.defaultBlockType
        ),
      },
      decodedProposed.endpoints,
      retainSource
    ));
  } catch (error) {
    return failed(decodeFailure(mainDocumentPart, error), diagnostics);
  }

  const reviewPipeline = applyMainStoryReviewPipeline({
    activeBodyNodeCount: decodedProposed.nodes.length,
    activeBodySpans: mapBodySpansThroughDecoded(
      mainStory.bodySpans,
      decodedProposed.nodeRangeByBlock
    ),
    diagnostics,
    footnoteDefNodes,
    mainDocumentPart,
    mainStory,
    proposed,
    repairs,
    resolveAuthorName,
    resultCommentRanges,
    resultDocument: proposed,
    retainSource,
    review,
    revisionIds,
    target,
  });
  const {
    activeBodyNodeCount,
    activeBodySpans,
    repairs: finalRepairs,
    reviewPartRestored,
  } = reviewPipeline;
  let { resultDocument } = reviewPipeline;
  ({ resultCommentRanges } = reviewPipeline);

  const reportedRepairs = new Set<string>();
  for (const repair of finalRepairs) {
    const key = JSON.stringify([
      repair.repair,
      repair.owner,
      repair.inputs,
      repair.outputs,
    ]);
    if (!reportedRepairs.has(key)) {
      reportedRepairs.add(key);
      diagnostics.push(repair);
    }
  }

  const decodedHeaderFooterParts = new Set<string>();
  let importedPageChrome: DocxImportPageChrome | undefined;
  if (target.hasPageLayout) {
    const parsedSections = parseBodyWordSections(
      pkg,
      mainDocumentPart,
      body,
      activeBodySpans
    );
    const importedLineNumbers = parsedSections.findLast(
      (s) => s.lineNumbers
    )?.lineNumbers;
    let importedWatermark: PL.PageWatermarkConfig | undefined;
    for (const s of parsedSections) {
      for (const p of Object.values(s.headerParts)) {
        importedWatermark ??= WS.readWordWatermark(
          P.parseOptionalXml(pkg.entries, p)
        );
      }
    }
    if (importedLineNumbers || importedWatermark) {
      importedPageChrome = Object.freeze({
        ...(importedLineNumbers ? { lineNumbers: importedLineNumbers } : {}),
        ...(importedWatermark ? { watermark: importedWatermark } : {}),
      });
    }
    const importedStoryRoots: Record<string, A.Value> = {};
    const rootByPart = new Map<string, string>();
    const storyCommentRanges = new Map<string, Range>();
    let anyStoryHadRevisions = false;
    for (let sIdx = 0; sIdx < parsedSections.length; sIdx += 1) {
      const section = parsedSections[sIdx];
      if (!section) continue;
      for (const slot of ['default', 'first', 'even'] as const) {
        for (const [kind, partName] of [
          ['header', section.headerParts[slot]],
          ['footer', section.footerParts[slot]],
        ] as const) {
          if (!partName || rootByPart.has(partName)) continue;
          const storyDoc = P.parseOptionalXml(pkg.entries, partName);
          if (!storyDoc) continue;
          if (WS.isEmptyXmlStory(storyDoc.root, styleIndex.mayParagraphDraw)) {
            decodedHeaderFooterParts.add(partName);
            continue;
          }
          const storyRes = decodeSecondaryStory({
            allowImages: true,
            allowReviewMode: true,
            contentTypes,
            element: storyDoc.root,
            flattenedRevisionMessage:
              'DOCX tracked revisions in headers or footers require AuthoredPlugin and were flattened.',
            flushDroppedProperties: true,
            ...P.storyRelationships(pkg.entries, partName),
            imageBudget,
            numbering: readDocxNumbering(storyDoc, {
              numbering: numberingDoc,
              styles: stylesDoc,
            }),
            part: partName,
          });
          if (!storyRes.ok) return storyRes.failure;
          if (storyRes.usedReviewMode) anyStoryHadRevisions = true;
          const fitted = target.fitReportedDocument(
            {
              children: rootValue(
                storyRes.decoded.nodes,
                target.defaultBlockType
              ),
            },
            storyRes.decoded.endpoints,
            retainSource
          );
          diagnostics.push(...fitted.repairs);
          const rootKey = `${kind}:s${sIdx}:${slot}`;
          importedStoryRoots[rootKey] = fitted.document.children;
          rootByPart.set(partName, rootKey);
          decodedHeaderFooterParts.add(partName);
          fitted.commentRanges.forEach((range, commentId) => {
            storyCommentRanges.set(commentId, {
              anchor: { ...range.anchor, root: rootKey },
              focus: { ...range.focus, root: rootKey },
            });
          });
        }
      }
    }
    inspectDocxStoryParts(
      pkg,
      styleIndex,
      diagnostics,
      parts.headerParts,
      'header',
      decodedHeaderFooterParts
    );
    inspectDocxStoryParts(
      pkg,
      styleIndex,
      diagnostics,
      parts.footerParts,
      'footer',
      decodedHeaderFooterParts
    );
    for (const s of parsedSections) {
      for (const u of s.unsupportedFeatures) {
        diagnostics.push(
          u.lossy
            ? docxUnsupportedContent({
                action: 'dropped',
                feature: u.feature,
                impact: 'lossy',
                message: u.message,
                part: mainDocumentPart,
              })
            : docxPropertyDropped({
                count: 1,
                feature: u.feature,
                message: u.message,
                part: mainDocumentPart,
              })
        );
      }
    }
    const pageSettings = PL.buildPageSettingsFromWordSections(
      parsedSections,
      rootByPart,
      readEvenAndOddHeaders(pkg, mainDocumentPart)
    );
    if (pageSettings || Object.keys(importedStoryRoots).length > 0) {
      const nextRoots =
        Object.keys(importedStoryRoots).length > 0
          ? { ...resultDocument.roots, ...importedStoryRoots }
          : resultDocument.roots;
      const existingRecords = A.readAttachedDocumentRecords(resultDocument);
      const nextRecords = pageSettings
        ? {
            ...existingRecords,
            [PL.SHARED_STATE_RECORD_SET]: {
              ...existingRecords?.[PL.SHARED_STATE_RECORD_SET],
              [PAGE_SETTINGS_FIELD_KEY]:
                PL.encodeDocumentPageSettingsRecord(pageSettings),
            },
          }
        : existingRecords;
      resultDocument = A.deriveDocumentValue(resultDocument, {
        ...(nextRecords ? { records: nextRecords } : {}),
        ...(nextRoots ? { roots: nextRoots } : {}),
      });
      if (storyCommentRanges.size > 0) {
        const merged = new Map(resultCommentRanges);
        storyCommentRanges.forEach((range, id) => {
          if (!merged.has(id)) merged.set(id, range);
        });
        resultCommentRanges = merged;
      }
      if (anyStoryHadRevisions) {
        const repaired = target.repairDocument(
          resultDocument,
          resultCommentRanges
        );
        resultDocument = repaired.document;
        resultCommentRanges = repaired.commentRanges;
      }
    }
  }

  const commentBodyById = new Map<string, A.Value>();
  if (parts.commentsPart && comments.elementsById.size > 0) {
    const commentsDoc = P.parseOptionalXml(pkg.entries, parts.commentsPart);
    const commentHyperlinks = P.readPartHyperlinks(
      pkg.entries,
      parts.commentsPart
    );
    const commentNumbering = commentsDoc
      ? readDocxNumbering(commentsDoc, {
          numbering: numberingDoc,
          styles: stylesDoc,
        })
      : new Map();
    const droppedComments: DroppedPropertiesMap = new Map();
    for (const [id, commentEl] of comments.elementsById) {
      const res = decodeSecondaryStory({
        droppedProperties: droppedComments,
        element: commentEl,
        flattenedRevisionMessage:
          'Tracked revisions inside DOCX comments were flattened into proposed text.',
        hyperlinks: commentHyperlinks,
        isCommentsStory: true,
        numbering: commentNumbering,
        part: parts.commentsPart,
      });
      if (!res.ok) return res.failure;
      try {
        const fitted = target.fitReportedDocument({
          children: rootValue(res.decoded.nodes, target.defaultBlockType),
        });
        diagnostics.push(...fitted.repairs);
        commentBodyById.set(id, fitted.document.children);
      } catch (error) {
        return failed(decodeFailure(parts.commentsPart, error), diagnostics);
      }
    }
    emitDroppedProperties(diagnostics, droppedComments, parts.commentsPart);
  }

  let importedComments: T.DocxComment[] = [
    ...comments.metadataById.values(),
  ].map((metadata) => {
    const rawRange = resultCommentRanges.get(metadata.id);
    const resolvedRange =
      rawRange && pointCompare(rawRange.anchor, rawRange.focus) < 0
        ? rawRange
        : rawRange && pointCompare(rawRange.anchor, rawRange.focus) === 0
          ? expandCollapsedCommentPoint(resultDocument, rawRange.anchor)
          : null;
    const commentTarget = resolvedRange ? { range: resolvedRange } : null;
    if (!commentTarget) {
      diagnostics.push(
        docxLossyContent({
          feature: 'comment-range',
          message: `Comment ${metadata.id} has no complete imported range.`,
          part: mainDocumentPart,
          sourceId: metadata.id,
        })
      );
    }
    return Object.freeze({
      ...metadata,
      body:
        commentBodyById.get(metadata.id) ??
        ([
          { children: [{ text: '' }], type: target.defaultBlockType },
        ] as A.Value),
      target: commentTarget,
    });
  });

  for (const entry of pkg.xmlInventory) {
    const { part } = entry.location;
    if (
      part !== mainDocumentPart &&
      !(target.hasFootnotes && part === parts.footnotesPart) &&
      part !== parts.commentsPart &&
      !decodedHeaderFooterParts.has(part)
    ) {
      continue;
    }
    if (
      entry.location.startCodeUnit !== undefined &&
      consumedInventoryByPart.get(part)?.has(entry.location.startCodeUnit)
    ) {
      continue;
    }
    diagnostics.push(
      Object.freeze({
        action: entry.action,
        code: 'unsupported-content' as const,
        feature: entry.feature,
        impact: entry.lossy ? ('lossy' as const) : ('lossless' as const),
        message: `DOCX ${entry.feature} content was ${entry.action}.`,
        part,
        severity: 'warning' as const,
        sourceLocation: entry.location,
      })
    );
  }

  throwIfDocxAborted(signal, target.abortError);
  const policyDiagnostics = applyLossPolicy(diagnostics, lossPolicy);
  const partitioned = A.partitionErrorFirstDiagnostics(policyDiagnostics);
  if (partitioned) {
    return Object.freeze({ diagnostics: partitioned, ok: false });
  }

  if (
    blobs &&
    imageBudget.blobOffload &&
    imageBudget.blobOffload.offloadedParts.size > 0
  ) {
    const replacements = new Map<string, string>();
    for (const entry of imageBudget.blobOffload.offloadedParts.values()) {
      throwIfDocxAborted(signal, target.abortError);
      let stored: Readonly<{ uri: string }>;
      try {
        stored = await blobs.put(entry.bytes, { signal });
      } catch (error) {
        throwIfDocxAborted(signal, target.abortError);
        return failed(decodeFailure(mainDocumentPart, error), diagnostics);
      }
      throwIfDocxAborted(signal, target.abortError);
      const uri = typeof stored?.uri === 'string' ? stored.uri : '';
      if (!isCanonicalBlobUri(uri) || !decideUrl('image', uri).ok) {
        return failed(
          decodeFailure(
            mainDocumentPart,
            new Error(
              `DOCX blob sink must return a canonical blob:<sha256> URI; received ${JSON.stringify(uri)}.`
            )
          ),
          diagnostics
        );
      }
      replacements.set(entry.placeholder, uri);
    }
    resultDocument = replacePlaceholderImageUrls(resultDocument, replacements);
    importedComments = replacePlaceholderImageUrls(
      importedComments,
      replacements
    );
  }

  throwIfDocxAborted(signal, target.abortError);
  try {
    target.assertDocument(resultDocument);
  } catch (error) {
    return failed(decodeFailure(mainDocumentPart, error), diagnostics);
  }
  throwIfDocxAborted(signal, target.abortError);

  const envelope = retainSource
    ? buildDocxSourceEnvelope({
        bodyElement: body,
        documentRoot: mainDoc.root,
        expectedBodyNodeCount: activeBodyNodeCount,
        footnoteDefCount: footnoteDefNodes.length,
        pkg,
        ...(reviewPartRestored
          ? { resolveBaselineAuthorName: resolveAuthorName }
          : {}),
        resultDocument,
        spans: activeBodySpans,
      })
    : undefined;

  return Object.freeze({
    comments: Object.freeze(importedComments),
    diagnostics: policyDiagnostics as readonly T.DocxWarningDiagnostic[],
    document: resultDocument,
    envelope,
    ok: true,
    ...(importedPageChrome ? { pageChrome: importedPageChrome } : {}),
  });
};
