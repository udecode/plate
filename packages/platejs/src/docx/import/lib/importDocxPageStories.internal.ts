import type { Range } from '../../../core';
import { PAGE_SETTINGS_FIELD_KEY } from '../../../pagination';
import {
  docxPropertyDropped,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type { DocxContentTypeIndex } from '../../internal/packageParts';
import {
  buildPageSettingsFromWordSections,
  encodeDocumentPageSettingsRecord,
  SHARED_STATE_RECORD_SET,
} from '../../internal/pageLayout';
import {
  deriveDocumentValue,
  type EditorDocumentValue,
  readAttachedDocumentRecords,
  type Value,
} from '../../internal/plateAdapter.internal';
import { readDocxNumbering } from '../../internal/readDocxNumbering';
import type { XmlElement } from '../../internal/xmlTree';
import { rootValue } from './importDocxHelpers.internal';
import {
  inspectDocxStoryParts,
  parseBodyWordSections,
  readEvenAndOddHeaders,
  readImportedPageChrome,
} from './importDocxPageLayout.internal';
import {
  decodeSecondaryWordStory,
  type DocxPackageDecodeContext,
} from './importDocxSecondaryStory.internal';
import type {
  DocxImportFailure,
  DocxImportPageChrome,
} from './importDocxTypes.internal';
import { readPartHyperlinks, readPartImages } from './opcRelationships';
import type { DocxImportImageBudget } from './readWordTypes';
import type { mapBodySpansThroughDecoded } from './substituteReviewBindings';
import { parseOptionalXml } from './wordWatermarkAndComments.internal';
import { isEmptyXmlStory } from './wordXmlNotes.internal';

export type PageLayoutDecodeResult<V extends Value> =
  | Readonly<{ failure: DocxImportFailure; ok: false }>
  | Readonly<{
      decodedHeaderFooterParts: Set<string>;
      ok: true;
      pageChrome?: DocxImportPageChrome;
      resultCommentRanges: ReadonlyMap<string, Range>;
      resultDocument: EditorDocumentValue<V>;
    }>;

export const decodePageLayoutAndHeaderFooters = <V extends Value>(
  pkgCtx: DocxPackageDecodeContext<V>,
  options: Readonly<{
    activeBodySpans: ReturnType<typeof mapBodySpansThroughDecoded>;
    body: XmlElement;
    contentTypes: DocxContentTypeIndex | undefined;
    imageBudget: DocxImportImageBudget;
    resultCommentRanges: ReadonlyMap<string, Range>;
    resultDocument: EditorDocumentValue<V>;
    retainSource: boolean;
  }>
): PageLayoutDecodeResult<V> => {
  const {
    diagnostics,
    numberingDoc,
    parts,
    pkg,
    styleIndex,
    stylesDoc,
    target,
  } = pkgCtx;
  const { activeBodySpans, body, contentTypes, imageBudget, retainSource } =
    options;
  const { mainDocumentPart } = parts;
  let { resultCommentRanges, resultDocument } = options;
  const decodedHeaderFooterParts = new Set<string>();

  const parsedSections = parseBodyWordSections(
    pkg,
    mainDocumentPart,
    body,
    activeBodySpans
  );
  const importedPageChrome = readImportedPageChrome(pkg, parsedSections);

  const importedStoryRoots: Record<string, Value> = {};
  const rootByPart = new Map<string, string>();
  const storyCommentRanges = new Map<string, Range>();
  let anyStoryHadRevisions = false;

  const decodeHeaderFooterPart = (
    partName: string,
    kind: 'footer' | 'header',
    sectionIndex: number,
    slot: 'default' | 'even' | 'first'
  ): DocxImportFailure | null => {
    if (rootByPart.has(partName)) return null;
    const storyDoc = parseOptionalXml(pkg.entries, partName);

    if (!storyDoc) return null;
    if (isEmptyXmlStory(storyDoc.root, styleIndex.mayParagraphDraw)) {
      decodedHeaderFooterParts.add(partName);

      return null;
    }

    const storyResult = decodeSecondaryWordStory(pkgCtx, {
      allowImages: true,
      allowReviewMode: true,
      contentTypes,
      element: storyDoc.root,
      flattenedRevisionMessage:
        'DOCX tracked revisions in headers or footers require AuthoredPlugin and were flattened.',
      flushDroppedProperties: true,
      hyperlinks: readPartHyperlinks(pkg.entries, partName),
      imageBudget,
      images: readPartImages(pkg.entries, partName),
      numbering: readDocxNumbering(storyDoc, {
        numbering: numberingDoc,
        styles: stylesDoc,
      }),
      part: partName,
    });

    if (!storyResult.ok) return storyResult.failure;
    if (storyResult.usedReviewMode) anyStoryHadRevisions = true;

    const fittedStory = target.fitReportedDocument(
      {
        children: rootValue(storyResult.decoded.nodes, target.defaultBlockType),
      },
      storyResult.decoded.endpoints,
      retainSource
    );

    diagnostics.push(...fittedStory.repairs);
    const rootKey = `${kind}:s${sectionIndex}:${slot}`;

    importedStoryRoots[rootKey] = fittedStory.document.children;
    rootByPart.set(partName, rootKey);
    decodedHeaderFooterParts.add(partName);
    fittedStory.commentRanges.forEach((range, commentId) => {
      storyCommentRanges.set(commentId, {
        anchor: { ...range.anchor, root: rootKey },
        focus: { ...range.focus, root: rootKey },
      });
    });

    return null;
  };

  for (
    let sectionIndex = 0;
    sectionIndex < parsedSections.length;
    sectionIndex += 1
  ) {
    const section = parsedSections[sectionIndex];

    if (!section) continue;

    for (const slot of ['default', 'first', 'even'] as const) {
      for (const [kind, partName] of [
        ['header', section.headerParts[slot]],
        ['footer', section.footerParts[slot]],
      ] as const) {
        if (!partName) continue;
        const failure = decodeHeaderFooterPart(
          partName,
          kind,
          sectionIndex,
          slot
        );

        if (failure) return { failure, ok: false };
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

  for (const section of parsedSections) {
    for (const unsupported of section.unsupportedFeatures) {
      diagnostics.push(
        unsupported.lossy
          ? docxUnsupportedContent({
              action: 'dropped',
              feature: unsupported.feature,
              impact: 'lossy',
              message: unsupported.message,
              part: mainDocumentPart,
            })
          : docxPropertyDropped({
              count: 1,
              feature: unsupported.feature,
              message: unsupported.message,
              part: mainDocumentPart,
            })
      );
    }
  }

  const evenAndOddHeaders = readEvenAndOddHeaders(pkg, mainDocumentPart);
  const pageSettings = buildPageSettingsFromWordSections(
    parsedSections,
    rootByPart,
    evenAndOddHeaders
  );

  if (pageSettings || Object.keys(importedStoryRoots).length > 0) {
    const nextRoots =
      Object.keys(importedStoryRoots).length > 0
        ? { ...resultDocument.roots, ...importedStoryRoots }
        : resultDocument.roots;
    const existingRecords = readAttachedDocumentRecords(resultDocument);
    const nextRecords = pageSettings
      ? {
          ...existingRecords,
          [SHARED_STATE_RECORD_SET]: {
            ...existingRecords?.[SHARED_STATE_RECORD_SET],
            [PAGE_SETTINGS_FIELD_KEY]:
              encodeDocumentPageSettingsRecord(pageSettings),
          },
        }
      : existingRecords;

    resultDocument = deriveDocumentValue(resultDocument, {
      ...(nextRecords ? { records: nextRecords } : {}),
      ...(nextRoots ? { roots: nextRoots } : {}),
    });

    if (storyCommentRanges.size > 0) {
      const mergedRanges = new Map(resultCommentRanges);

      storyCommentRanges.forEach((range, commentId) => {
        if (!mergedRanges.has(commentId)) {
          mergedRanges.set(commentId, range);
        }
      });
      resultCommentRanges = mergedRanges;
    }

    if (anyStoryHadRevisions) {
      const repairedWithStories = target.repairDocument(
        resultDocument,
        resultCommentRanges
      );

      resultDocument = repairedWithStories.document;
      resultCommentRanges = repairedWithStories.commentRanges;
    }
  }

  return {
    decodedHeaderFooterParts,
    ok: true,
    ...(importedPageChrome ? { pageChrome: importedPageChrome } : {}),
    resultCommentRanges,
    resultDocument,
  };
};
