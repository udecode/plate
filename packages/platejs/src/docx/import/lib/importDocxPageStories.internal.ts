import type { Range } from '../../../core';
import { PAGE_SETTINGS_FIELD_KEY } from '../../../pagination';
import {
  docxUnsupportedContent,
  docxPropertyDropped,
} from '../../internal/diagnostics';
import type { BoundedDocxPackage } from '../../internal/docxPackage';
import { readDocxNumbering } from '../../internal/numbering';
import {
  parseOptionalXml,
  readRelationships,
  type ResolvedDocxParts,
  type DocxContentTypeIndex,
  storyRelationships,
} from '../../internal/packageParts';
import {
  type PageWatermarkConfig,
  type ParsedWordSection,
  parseWordSectionProperties,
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
import type { DocxRawBodySpan } from '../../internal/sourceEnvelope';
import type { DocxDiagnostic } from '../../internal/types';
import {
  isWordElement,
  wordAttr,
  xmlChildElements,
  type XmlDocument,
  type XmlElement,
  xmlFindChild,
} from '../../internal/xmlTree';
import { rootValue } from './importDocxHelpers.internal';
import {
  decodeSecondaryWordStory,
  type DocxPackageDecodeContext,
} from './importDocxNoteStories.internal';
import type {
  DocxImportPageChrome,
  DocxImportFailure,
} from './importDocxTypes.internal';
import type { DocxImportImageBudget } from './readWordTypes';
import type { mapBodySpansThroughDecoded } from './reviewRestore';
import type { WordStyleIndex } from './wordStyles';
import { readWordWatermark } from './wordWatermarkAndComments.internal';
import {
  findXmlNoteElements,
  isEmptyXmlStory,
  xmlPartHoldsNotes,
} from './wordXmlNotes.internal';

export const pushUnmappedPartWarning = (
  pkg: BoundedDocxPackage,
  diagnostics: DocxDiagnostic[],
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
  styleIndex: WordStyleIndex,
  diagnostics: DocxDiagnostic[],
  partNames: readonly string[],
  feature: 'footer' | 'header',
  decodedParts?: ReadonlySet<string>
): void => {
  const nonEmpty = partNames.find((name) => {
    if (decodedParts?.has(name)) return false;
    if (!pkg.xmlRoots.has(name)) return true;
    const doc = parseOptionalXml(pkg.entries, name);

    return !doc || !isEmptyXmlStory(doc.root, styleIndex.mayParagraphDraw);
  });

  if (nonEmpty) pushUnmappedPartWarning(pkg, diagnostics, nonEmpty, feature);
};

const parseBodyWordSections = (
  pkg: BoundedDocxPackage,
  mainDocumentPart: string,
  body: XmlElement,
  activeBodySpans: readonly DocxRawBodySpan[]
): readonly ParsedWordSection[] => {
  const mainRelTargetById = new Map<string, string>();

  try {
    for (const rel of readRelationships(pkg.entries, mainDocumentPart)) {
      if (!rel.external && rel.targetPart) {
        mainRelTargetById.set(rel.id, rel.targetPart);
      }
    }
  } catch {
    // Ignore malformed rels; unresolved references stay empty.
  }

  const bodyChildren = xmlChildElements(body);
  const parsedSections: ParsedWordSection[] = [];
  const blockEndForXmlIndex = (xmlIdx: number): number => {
    let lastBlockEnd = -1;

    for (const span of activeBodySpans) {
      if (span.xmlStart <= xmlIdx && span.blockEnd > span.blockStart) {
        lastBlockEnd = Math.max(lastBlockEnd, span.blockEnd - 1);
      }
    }

    return lastBlockEnd;
  };

  for (let i = 0; i < bodyChildren.length; i += 1) {
    const child = bodyChildren[i];

    if (!child) continue;
    if (isWordElement(child, 'p')) {
      const pPr = xmlFindChild(child, 'pPr');
      const sectPr = pPr ? xmlFindChild(pPr, 'sectPr') : undefined;

      if (sectPr) {
        parsedSections.push(
          parseWordSectionProperties(
            sectPr,
            mainRelTargetById,
            blockEndForXmlIndex(i)
          )
        );
      }
    } else if (isWordElement(child, 'sectPr')) {
      parsedSections.push(parseWordSectionProperties(child, mainRelTargetById));
    }
  }

  return parsedSections;
};

const readImportedPageChrome = (
  pkg: BoundedDocxPackage,
  parsedSections: readonly ParsedWordSection[]
): DocxImportPageChrome | undefined => {
  const importedLineNumbers = parsedSections.findLast(
    (section) => section.lineNumbers
  )?.lineNumbers;
  let importedWatermark: PageWatermarkConfig | undefined;

  for (const section of parsedSections) {
    for (const part of Object.values(section.headerParts)) {
      importedWatermark ??= readWordWatermark(
        parseOptionalXml(pkg.entries, part)
      );
    }
  }

  if (!importedLineNumbers && !importedWatermark) return undefined;

  return Object.freeze({
    ...(importedLineNumbers ? { lineNumbers: importedLineNumbers } : {}),
    ...(importedWatermark ? { watermark: importedWatermark } : {}),
  });
};

const readEvenAndOddHeaders = (
  pkg: BoundedDocxPackage,
  mainDocumentPart: string
): boolean => {
  let settingsPart: string | undefined;

  try {
    for (const rel of readRelationships(pkg.entries, mainDocumentPart)) {
      if (
        !rel.external &&
        rel.targetPart &&
        rel.type.toLowerCase().endsWith('/settings')
      ) {
        settingsPart = rel.targetPart;
        break;
      }
    }
  } catch {
    // Ignore malformed rels.
  }
  const settingsDoc = parseOptionalXml(
    pkg.entries,
    settingsPart ?? 'word/settings.xml'
  );
  const evenAndOddEl = settingsDoc
    ? xmlFindChild(settingsDoc.root, 'evenAndOddHeaders')
    : undefined;
  const evenAndOddVal = evenAndOddEl
    ? wordAttr(evenAndOddEl, 'val')?.toLowerCase()
    : undefined;

  return (
    evenAndOddEl !== undefined &&
    evenAndOddVal !== '0' &&
    evenAndOddVal !== 'false' &&
    evenAndOddVal !== 'off'
  );
};

export const inspectMainPackageParts = ({
  body,
  diagnostics,
  hasFootnotes,
  hasPageLayout,
  parts,
  pkg,
  styleIndex,
}: Readonly<{
  body: XmlElement;
  diagnostics: DocxDiagnostic[];
  hasFootnotes: boolean;
  hasPageLayout: boolean;
  parts: ResolvedDocxParts;
  pkg: BoundedDocxPackage;
  styleIndex: WordStyleIndex;
}>): Readonly<{
  footnoteIdSet: ReadonlySet<string> | undefined;
  footnoteNotes: ReturnType<typeof findXmlNoteElements>;
  footnotesDoc: XmlDocument | undefined;
  reportedMissingEndnotePart: boolean;
  reportedMissingFootnotePart: boolean;
}> => {
  if (!hasPageLayout) {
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
          part: parts.mainDocumentPart,
        })
      );
    }
  }

  const footnotesDoc = parseOptionalXml(pkg.entries, parts.footnotesPart);
  const footnoteNotes =
    footnotesDoc && hasFootnotes
      ? findXmlNoteElements(footnotesDoc, 'footnote')
      : [];
  const footnoteIdSet =
    footnoteNotes.length > 0
      ? new Set(footnoteNotes.map((n) => n.id))
      : undefined;

  const reportedMissingFootnotePart = Boolean(
    parts.footnotesPart &&
    !hasFootnotes &&
    (!footnotesDoc ||
      xmlPartHoldsNotes(footnotesDoc, styleIndex.mayParagraphDraw))
  );

  if (reportedMissingFootnotePart && parts.footnotesPart) {
    pushUnmappedPartWarning(pkg, diagnostics, parts.footnotesPart, 'footnote');
  }

  const endnotesDoc = parseOptionalXml(pkg.entries, parts.endnotesPart);
  const reportedMissingEndnotePart = Boolean(
    parts.endnotesPart &&
    (!endnotesDoc ||
      xmlPartHoldsNotes(endnotesDoc, styleIndex.mayParagraphDraw))
  );

  if (reportedMissingEndnotePart && parts.endnotesPart) {
    pushUnmappedPartWarning(pkg, diagnostics, parts.endnotesPart, 'endnote');
  }

  return {
    footnoteIdSet,
    footnoteNotes,
    footnotesDoc,
    reportedMissingEndnotePart,
    reportedMissingFootnotePart,
  };
};

type PageLayoutDecodeResult<V extends Value> =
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
      ...storyRelationships(pkg.entries, partName),
      imageBudget,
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
