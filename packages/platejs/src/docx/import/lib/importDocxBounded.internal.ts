import type { Descendant, Range } from '../../../core';
import { throwIfDocxAborted } from '../../internal/abort';
import type { BoundedDocxPackage } from '../../internal/docxPackage';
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
import { xmlFindChild } from '../../internal/xmlTree';
import {
  applyLossPolicy,
  createDocxImportBlobBudget,
  decodeFailure,
  failed,
  failureFromDiagnostics,
  offloadDocxBlobs,
  reconcileXmlInventory,
  rootValue,
} from './importDocxHelpers.internal';
import {
  decodeCommentsAndResolveRanges,
  decodeFootnoteDefinitions,
} from './importDocxNoteStories.internal';
import { inspectMainPackageParts } from './importDocxPageLayout.internal';
import { decodePageLayoutAndHeaderFooters } from './importDocxPageStories.internal';
import { applyMainStoryReviewPipeline } from './importDocxReviewDecode.internal';
import {
  type DocxPackageDecodeContext,
  emitDroppedProperties,
} from './importDocxSecondaryStory.internal';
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
import { readWordStory } from './readWordDocument';
import { verifyReviewBindings } from './reviewRestore';
import { mapBodySpansThroughDecoded } from './substituteReviewBindings';
import { createWordStyleIndex } from './wordStyles';
import {
  parseOptionalXml,
  readCommentRecords,
} from './wordWatermarkAndComments.internal';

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
  const mainDoc = parseOptionalXml(pkg.entries, mainDocumentPart);

  if (!mainDoc) {
    return invalidPackage(
      `DOCX contains malformed XML in ${mainDocumentPart}.`
    );
  }
  const body = xmlFindChild(mainDoc.root, 'body');

  if (!body) {
    return invalidPackage(
      `DOCX ${mainDocumentPart} is missing a body element.`
    );
  }

  const stylesDoc = parseOptionalXml(pkg.entries, parts.stylesPart);
  const numberingDoc = parseOptionalXml(pkg.entries, parts.numberingPart);
  const styleIndex = createWordStyleIndex(stylesDoc);
  const diagnostics: DocxDiagnostic[] = [];

  const {
    footnoteIdSet,
    footnoteNotes,
    footnotesDoc,
    reportedMissingEndnotePart,
    reportedMissingFootnotePart,
  } = inspectMainPackageParts({
    body,
    diagnostics,
    hasFootnotes: target.hasFootnotes,
    hasPageLayout: target.hasPageLayout,
    parts,
    pkg,
    styleIndex,
  });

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
  const imageBudget = createDocxImportBlobBudget(
    blobs,
    blobInlineThresholdBytes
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
    hyperlinks: readPartHyperlinks(pkg.entries, mainDocumentPart),
    imageBudget,
    images: readPartImages(pkg.entries, mainDocumentPart),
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

  const pkgCtx: DocxPackageDecodeContext<V> = {
    consumedInventoryByPart,
    diagnostics,
    limits,
    numberingDoc,
    numberingResolver,
    parts,
    pkg,
    revisionBudget,
    styleIndex,
    stylesDoc,
    target,
  };

  const footnotesResult = decodeFootnoteDefinitions(pkgCtx, {
    footnoteNotes,
    footnotesDoc,
    referencedFootnotes: mainStory.referencedFootnotes,
  });

  if (!footnotesResult.ok) return footnotesResult.failure;
  const footnoteDefNodes = footnotesResult.nodes;

  emitDroppedProperties(diagnostics, droppedMain, mainDocumentPart);

  const proposedNodes: readonly Descendant[] = [
    ...decodedProposed.nodes,
    ...footnoteDefNodes,
  ];
  let proposed: EditorDocumentValue<V>;
  let repairs: readonly DocxSchemaRepairDiagnostic[];
  let resultCommentRanges: ReadonlyMap<string, Range>;

  try {
    ({
      commentRanges: resultCommentRanges,
      document: proposed,
      repairs,
    } = target.fitReportedDocument(
      { children: rootValue(proposedNodes, target.defaultBlockType) },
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

    if (reportedRepairs.has(key)) continue;
    reportedRepairs.add(key);
    diagnostics.push(repair);
  }

  let decodedHeaderFooterParts = new Set<string>();
  let importedPageChrome: DocxImportPageChrome | undefined;

  if (target.hasPageLayout) {
    const pageLayoutResult = decodePageLayoutAndHeaderFooters(pkgCtx, {
      activeBodySpans,
      body,
      contentTypes,
      imageBudget,
      resultCommentRanges,
      resultDocument,
      retainSource,
    });

    if (!pageLayoutResult.ok) return pageLayoutResult.failure;
    ({
      decodedHeaderFooterParts,
      pageChrome: importedPageChrome,
      resultCommentRanges,
      resultDocument,
    } = pageLayoutResult);
  }

  const commentsResult = decodeCommentsAndResolveRanges(pkgCtx, {
    comments,
    resultCommentRanges,
    resultDocument,
  });

  if (!commentsResult.ok) return commentsResult.failure;
  let importedComments = commentsResult.comments;

  reconcileXmlInventory({
    commentsPart: parts.commentsPart,
    consumedInventoryByPart,
    decodedHeaderFooterParts,
    diagnostics,
    footnotesPart: parts.footnotesPart,
    hasFootnotes: target.hasFootnotes,
    mainDocumentPart,
    pkg,
  });

  throwIfDocxAborted(signal, target.abortError);
  const preOffloadPolicyDiagnostics = applyLossPolicy(diagnostics, lossPolicy);
  const preOffloadPolicyFailure = failureFromDiagnostics(
    preOffloadPolicyDiagnostics
  );

  if (preOffloadPolicyFailure) return preOffloadPolicyFailure;

  const offloadResult = await offloadDocxBlobs({
    abortError: target.abortError,
    blobs,
    diagnostics,
    imageBudget,
    importedComments,
    mainDocumentPart,
    resultDocument,
    signal,
  });

  if (!offloadResult.ok) return offloadResult.failure;
  resultDocument = offloadResult.document;
  importedComments = offloadResult.comments;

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
    diagnostics:
      preOffloadPolicyDiagnostics as readonly DocxWarningDiagnostic[],
    document: resultDocument,
    envelope,
    ok: true,
    ...(importedPageChrome ? { pageChrome: importedPageChrome } : {}),
  });
};
