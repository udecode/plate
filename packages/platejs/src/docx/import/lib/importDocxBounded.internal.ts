import type { Descendant, Range } from '../../../core';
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
import { readContentTypes } from '../../internal/packageParts';
import type {
  EditorDocumentValue,
  Value,
} from '../../internal/plateAdapter.internal';
import {
  createDocxNumberingResolver,
  readDocxNumbering,
} from '../../internal/readDocxNumbering';
import { buildDocxSourceEnvelope } from '../../internal/sourceEnvelope';
import type {
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxImportLimits,
  DocxWarningDiagnostic,
} from '../../internal/types';
import { xmlChildElements, xmlFindChild } from '../../internal/xmlTree';
import {
  applyLossPolicy,
  decodeFailure,
  failed,
  failureFromDiagnostics,
  rootValue,
} from './importDocxHelpers.internal';
import {
  decodeCommentsAndResolveRanges,
  decodeFootnoteDefinitions,
} from './importDocxNoteStories.internal';
import {
  decodePageLayoutAndHeaderFooters,
  inspectDocxStoryParts,
} from './importDocxPageStories.internal';
import type {
  BoundedDocxImportOutcome,
  DocxBlobSink,
  DocxImportPageChrome,
  DocxImportTarget,
  DocxSchemaRepairDiagnostic,
} from './importDocxTypes.internal';
import {
  readPartHyperlinks,
  readPartImages,
  resolveDocxPackageParts,
} from './opcRelationships';
import { createDocxImportImageBudget, readWordStory } from './readWordDocument';
import {
  replacePlaceholderImageUrls,
  reviewLoss,
  verifyReviewBindings,
} from './reviewRestore';
import {
  mapBodySpansThroughDecoded,
  substituteReviewBindings,
} from './substituteReviewBindings';
import {
  createWordStyleIndex,
  findXmlNoteElements,
  isWordElement,
  xmlPartHoldsNotes,
} from './wordStyles';
import {
  parseOptionalXml,
  readCommentRecords,
} from './wordWatermarkAndComments.internal';

const DOCX_MAX_AGGREGATE_INLINE_IMAGE_BYTES = 1_048_576;

export const importBoundedDocx = async <V extends Value>(
  target: DocxImportTarget<V>,
  pkg: BoundedDocxPackage,
  limits: DocxImportLimits,
  lossPolicy: 'allow' | 'reject',
  retainSource: boolean,
  resolveAuthorName: (userId: string) => string,
  blobs?: DocxBlobSink,
  blobInlineThresholdBytes?: number,
  signal?: AbortSignal
): Promise<BoundedDocxImportOutcome<V>> => {
  const parts = resolveDocxPackageParts(pkg.entries, pkg.mainDocumentPart);
  const { mainDocumentPart } = parts;

  if (!pkg.entries.has(mainDocumentPart)) {
    return failed(
      Object.freeze({
        code: 'invalid-package',
        message: `DOCX is missing ${mainDocumentPart}.`,
        part: mainDocumentPart,
        severity: 'error',
      })
    );
  }

  const mainDoc = parseOptionalXml(pkg.entries, mainDocumentPart);

  if (!mainDoc) {
    return failed(
      Object.freeze({
        code: 'invalid-package',
        message: `DOCX contains malformed XML in ${mainDocumentPart}.`,
        part: mainDocumentPart,
        severity: 'error',
      })
    );
  }
  const body = xmlFindChild(mainDoc.root, 'body');

  if (!body) {
    return failed(
      Object.freeze({
        code: 'invalid-package',
        message: `DOCX ${mainDocumentPart} is missing a body element.`,
        part: mainDocumentPart,
        severity: 'error',
      })
    );
  }

  const stylesDoc = parseOptionalXml(pkg.entries, parts.stylesPart);
  const numberingDoc = parseOptionalXml(pkg.entries, parts.numberingPart);
  const styleIndex = createWordStyleIndex(stylesDoc);
  const diagnostics: DocxDiagnostic[] = [];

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
    let bodySectionCount = 0;

    for (const child of xmlChildElements(body)) {
      if (isWordElement(child, 'sectPr')) {
        bodySectionCount += 1;
      } else if (isWordElement(child, 'p')) {
        const pPr = xmlFindChild(child, 'pPr');

        if (pPr && xmlFindChild(pPr, 'sectPr')) bodySectionCount += 1;
      }
    }
    if (bodySectionCount > 1) {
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

  const footnotesDoc = parseOptionalXml(pkg.entries, parts.footnotesPart);
  const footnoteNotes =
    footnotesDoc && target.hasFootnotes
      ? findXmlNoteElements(footnotesDoc, 'footnote')
      : [];
  const footnoteIdSet =
    footnoteNotes.length > 0
      ? new Set(footnoteNotes.map((n) => n.id))
      : undefined;

  const reportedMissingFootnotePart = Boolean(
    parts.footnotesPart &&
    !target.hasFootnotes &&
    (!footnotesDoc ||
      xmlPartHoldsNotes(footnotesDoc, styleIndex.mayParagraphDraw))
  );

  if (reportedMissingFootnotePart && parts.footnotesPart) {
    diagnostics.push({
      action: 'dropped',
      code: 'unsupported-content',
      feature: 'footnote',
      impact: 'lossy',
      message: 'DOCX footnote content is not mapped into the main document.',
      part: parts.footnotesPart,
      severity: 'warning',
      ...(pkg.xmlRoots.get(parts.footnotesPart)
        ? { sourceLocation: pkg.xmlRoots.get(parts.footnotesPart) }
        : {}),
    });
  }

  const endnotesDoc = parseOptionalXml(pkg.entries, parts.endnotesPart);
  const reportedMissingEndnotePart = Boolean(
    parts.endnotesPart &&
    (!endnotesDoc ||
      xmlPartHoldsNotes(endnotesDoc, styleIndex.mayParagraphDraw))
  );

  if (reportedMissingEndnotePart && parts.endnotesPart) {
    diagnostics.push({
      action: 'dropped',
      code: 'unsupported-content',
      feature: 'endnote',
      impact: 'lossy',
      message: 'DOCX endnote content is not mapped into the main document.',
      part: parts.endnotesPart,
      severity: 'warning',
      ...(pkg.xmlRoots.get(parts.endnotesPart)
        ? { sourceLocation: pkg.xmlRoots.get(parts.endnotesPart) }
        : {}),
    });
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
  const comments = readCommentRecords(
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
          return readContentTypes(contentTypesRaw);
        } catch {
          return undefined;
        }
      })()
    : undefined;
  const offloadNonce =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const imageBudget = createDocxImportImageBudget(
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
  const mainHyperlinks = readPartHyperlinks(pkg.entries, mainDocumentPart);
  const mainImages = readPartImages(pkg.entries, mainDocumentPart);
  const mainStory = readWordStory(body, {
    allowImages: true,
    ...(review ? { bindingBookmarks: review.bindingBookmarks } : {}),
    ...(contentTypes ? { contentTypes } : {}),
    entries: pkg.entries,
    ...(footnoteIdSet ? { footnoteIds: footnoteIdSet } : {}),
    hyperlinks: mainHyperlinks,
    imageBudget,
    images: mainImages,
    limits,
    numbering: mainNumbering,
    part: mainDocumentPart,
    preserveMentions: target.hasMention,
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
    (diagnostic): diagnostic is DocxErrorDiagnostic =>
      diagnostic.severity === 'error'
  );

  if (mainLimitError) {
    return failed(
      mainLimitError,
      diagnostics.filter((diagnostic) => diagnostic !== mainLimitError)
    );
  }

  const droppedMain = new Map<string, { count: number; message: string }>();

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

  const footnotesResult = decodeFootnoteDefinitions({
    consumedInventoryByPart,
    diagnostics,
    footnoteNotes,
    footnotesDoc,
    limits,
    numberingDoc,
    numberingResolver,
    parts,
    pkg,
    referencedFootnotes: mainStory.referencedFootnotes,
    revisionBudget,
    styleIndex,
    stylesDoc,
    target,
  });

  if (!footnotesResult.ok) {
    return footnotesResult.failure;
  }
  const footnoteDefNodes = footnotesResult.nodes;

  for (const [feature, { count, message }] of droppedMain) {
    diagnostics.push(
      docxPropertyDropped({
        count,
        feature,
        message,
        part: mainDocumentPart,
      })
    );
  }

  const proposedNodes: readonly Descendant[] = [
    ...decodedProposed.nodes,
    ...footnoteDefNodes,
  ];
  let proposed: EditorDocumentValue<V>;
  let repairs: readonly DocxSchemaRepairDiagnostic[];
  let resultCommentRanges: ReadonlyMap<string, Range>;

  try {
    const fittedProposed = target.fitReportedDocument(
      { children: rootValue(proposedNodes, target.defaultBlockType) },
      decodedProposed.endpoints,
      retainSource
    );

    ({
      commentRanges: resultCommentRanges,
      document: proposed,
      repairs,
    } = fittedProposed);
  } catch (error) {
    return failed(decodeFailure(mainDocumentPart, error), diagnostics);
  }

  let resultDocument = proposed;
  let reviewPartRestored = false;
  let activeBodySpans = mapBodySpansThroughDecoded(
    mainStory.bodySpans,
    decodedProposed.nodeRangeByBlock
  );
  let activeBodyNodeCount = decodedProposed.nodes.length;

  if (mainStory.revisions.length > 0 || review) {
    const reviewDropped = new Map<string, { count: number; message: string }>();
    const reviewDecodeDiagnostics: DocxDiagnostic[] = [];
    const decodedReview = target.decodeStory(mainStory.blocks, {
      diagnostics: reviewDecodeDiagnostics,
      droppedProperties: reviewDropped,
      mode: 'review',
      part: mainDocumentPart,
      revisions: mainStory.revisions,
      selectedRevisionIds: revisionIds,
    });

    for (const diag of reviewDecodeDiagnostics) {
      if (
        diag.code === 'lossy-content' &&
        diag.feature === 'table-column-revision'
      ) {
        diagnostics.push(diag);
      }
    }
    const reviewNodesAll: readonly Descendant[] = [
      ...decodedReview.nodes,
      ...footnoteDefNodes,
    ];
    const reviewBodySpans = mapBodySpansThroughDecoded(
      mainStory.bodySpans,
      decodedReview.nodeRangeByBlock
    );

    try {
      const native = target.fitReportedDocument(
        { children: rootValue(reviewNodesAll, target.defaultBlockType) },
        decodedReview.endpoints,
        retainSource
      );
      const nativeRepaired = target.repairDocument(
        native.document,
        native.commentRanges
      );

      if (!target.decidesTo(nativeRepaired.document, proposed)) {
        throw new Error('Tracked revisions do not decide to the document.');
      }
      resultDocument = nativeRepaired.document;
      resultCommentRanges = nativeRepaired.commentRanges;
      activeBodySpans = reviewBodySpans;
      activeBodyNodeCount = decodedReview.nodes.length;
      ({ repairs } = native);

      if (
        review &&
        (review.bindings.size > 0 || review.records !== undefined)
      ) {
        try {
          const substituted = substituteReviewBindings(
            decodedReview,
            review,
            mainDocumentPart,
            diagnostics,
            reviewBodySpans
          );
          const fitted = target.fitReportedDocument(
            {
              children: rootValue(
                [...substituted.nodes, ...footnoteDefNodes],
                target.defaultBlockType
              ),
              ...(review.records === undefined
                ? {}
                : { records: review.records }),
            },
            substituted.endpoints,
            retainSource
          );
          const restoredRepaired = target.repairDocument(
            fitted.document,
            fitted.commentRanges
          );

          if (
            !target.verifyRestoredReview(
              restoredRepaired.document,
              proposed,
              nativeRepaired.document,
              native.document,
              new Set(mainStory.revisions.map((rev) => rev.authorId)),
              substituted.hasUnbackedPendingMarks,
              review.bindings.size > 0,
              resolveAuthorName
            )
          ) {
            diagnostics.push(
              reviewLoss(
                'The DOCX review part did not match the visible Word document, so tracked revisions were read from Word markup instead.',
                mainDocumentPart
              )
            );
          } else {
            resultDocument = restoredRepaired.document;
            reviewPartRestored = true;
            resultCommentRanges = restoredRepaired.commentRanges;
            activeBodySpans = substituted.spans;
            activeBodyNodeCount = substituted.nodes.length;
            ({ repairs } = fitted);
          }
        } catch {
          diagnostics.push(
            reviewLoss(
              'The DOCX review part could not be restored, so tracked revisions were read from Word markup instead.',
              mainDocumentPart
            )
          );
        }
      }
    } catch {
      diagnostics.push(
        docxLossyContent({
          feature: 'tracked-revision',
          message:
            'Tracked revisions were flattened into the proposed document.',
          part: mainDocumentPart,
        })
      );
    }
  }

  const reportedRepairs = new Set<string>();

  for (const repair of repairs) {
    const key = JSON.stringify([
      repair.repair,
      repair.owner,
      repair.inputs,
      repair.outputs,
    ]);

    if (reportedRepairs.has(key)) continue;
    reportedRepairs.add(key);
    diagnostics.push(repair);
  }

  // Decode multi-section page layout (`w:sectPr`) and editable header/footer stories
  // into `layout.page` + named `roots` when `BasePaginationPlugin` / `PaginationPlugin` is installed.
  let decodedHeaderFooterParts = new Set<string>();
  let importedPageChrome: DocxImportPageChrome | undefined;

  if (target.hasPageLayout) {
    const pageLayoutResult = decodePageLayoutAndHeaderFooters({
      activeBodySpans,
      body,
      consumedInventoryByPart,
      contentTypes,
      diagnostics,
      imageBudget,
      limits,
      numberingDoc,
      numberingResolver,
      parts,
      pkg,
      resultCommentRanges,
      resultDocument,
      retainSource,
      revisionBudget,
      styleIndex,
      stylesDoc,
      target,
    });

    if (!pageLayoutResult.ok) {
      return pageLayoutResult.failure;
    }
    ({
      decodedHeaderFooterParts,
      pageChrome: importedPageChrome,
      resultCommentRanges,
      resultDocument,
    } = pageLayoutResult);
  }

  const commentsResult = decodeCommentsAndResolveRanges({
    comments,
    consumedInventoryByPart,
    diagnostics,
    limits,
    numberingDoc,
    numberingResolver,
    parts,
    pkg,
    resultCommentRanges,
    resultDocument,
    revisionBudget,
    styleIndex,
    stylesDoc,
    target,
  });

  if (!commentsResult.ok) {
    return commentsResult.failure;
  }
  let importedComments = commentsResult.comments;

  // Reconcile XML inventory entries by exact startCodeUnit against markup consumed by story readers.
  for (const entry of pkg.xmlInventory) {
    if (
      entry.location.part !== mainDocumentPart &&
      !(target.hasFootnotes && entry.location.part === parts.footnotesPart) &&
      entry.location.part !== parts.commentsPart &&
      !decodedHeaderFooterParts.has(entry.location.part)
    ) {
      continue;
    }
    const consumedStarts = consumedInventoryByPart.get(entry.location.part);

    if (
      entry.location.startCodeUnit !== undefined &&
      consumedStarts?.has(entry.location.startCodeUnit)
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
        part: entry.location.part,
        severity: 'warning' as const,
        sourceLocation: entry.location,
      })
    );
  }

  throwIfDocxAborted(signal, target.abortError);
  const preOffloadPolicyDiagnostics = applyLossPolicy(diagnostics, lossPolicy);
  const preOffloadPolicyFailure = failureFromDiagnostics(
    preOffloadPolicyDiagnostics
  );

  if (preOffloadPolicyFailure) return preOffloadPolicyFailure;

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
  const policyDiagnostics = preOffloadPolicyDiagnostics;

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
    diagnostics: policyDiagnostics as readonly DocxWarningDiagnostic[],
    document: resultDocument,
    envelope,
    ok: true,
    ...(importedPageChrome ? { pageChrome: importedPageChrome } : {}),
  });
};
