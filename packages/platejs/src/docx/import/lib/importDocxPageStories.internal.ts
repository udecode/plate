import type { Range } from '../../../core';
import { PAGE_SETTINGS_FIELD_KEY } from '../../../pagination';
import {
  docxLossyContent,
  docxPropertyDropped,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type { BoundedDocxPackage } from '../../internal/docxPackage';
import {
  type DocxContentTypeIndex,
  readRelationships,
} from '../../internal/packageParts';
import {
  buildPageSettingsFromWordSections,
  encodeDocumentPageSettingsRecord,
  type PageWatermarkConfig,
  type ParsedWordSection,
  parseWordSectionProperties,
  SHARED_STATE_RECORD_SET,
} from '../../internal/pageLayout';
import {
  deriveDocumentValue,
  type EditorDocumentValue,
  readAttachedDocumentRecords,
  type Value,
} from '../../internal/plateAdapter.internal';
import {
  type createDocxNumberingResolver,
  readDocxNumbering,
} from '../../internal/readDocxNumbering';
import type {
  DocxDiagnostic,
  DocxErrorDiagnostic,
  DocxImportLimits,
} from '../../internal/types';
import {
  xmlChildElements,
  type XmlDocument,
  type XmlElement,
  xmlFindChild,
} from '../../internal/xmlTree';
import { failed, rootValue } from './importDocxHelpers.internal';
import type {
  DocxImportFailure,
  DocxImportPageChrome,
  DocxImportTarget,
} from './importDocxTypes.internal';
import {
  readPartHyperlinks,
  readPartImages,
  type ResolvedDocxParts,
} from './opcRelationships';
import { readWordStory } from './readWordDocument';
import type { DocxImportImageBudget } from './readWordTypes';
import type { mapBodySpansThroughDecoded } from './substituteReviewBindings';
import {
  isEmptyXmlStory,
  isWordElement,
  wordAttr,
  type WordStyleIndex,
} from './wordStyles';
import {
  parseOptionalXml,
  readWordWatermark,
} from './wordWatermarkAndComments.internal';

export const inspectDocxStoryParts = (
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

    if (!doc) return true;

    return !isEmptyXmlStory(doc.root, styleIndex.mayParagraphDraw);
  });

  if (!nonEmpty) return;
  diagnostics.push({
    action: 'dropped',
    code: 'unsupported-content',
    feature,
    impact: 'lossy',
    message: `DOCX ${feature} content is not mapped into the main document.`,
    part: nonEmpty,
    severity: 'warning',
    ...(pkg.xmlRoots.get(nonEmpty)
      ? { sourceLocation: pkg.xmlRoots.get(nonEmpty) }
      : {}),
  });
};

export type PageLayoutDecodeContext<V extends Value> = Readonly<{
  activeBodySpans: ReturnType<typeof mapBodySpansThroughDecoded>;
  body: XmlElement;
  consumedInventoryByPart: Map<string, Set<number>>;
  contentTypes: DocxContentTypeIndex | undefined;
  diagnostics: DocxDiagnostic[];
  imageBudget: DocxImportImageBudget;
  limits: DocxImportLimits;
  numberingDoc: XmlDocument | undefined;
  numberingResolver: ReturnType<typeof createDocxNumberingResolver>;
  parts: ResolvedDocxParts;
  pkg: BoundedDocxPackage;
  resultCommentRanges: ReadonlyMap<string, Range>;
  resultDocument: EditorDocumentValue<V>;
  retainSource: boolean;
  revisionBudget: { count: number; limitHit: boolean };
  styleIndex: WordStyleIndex;
  stylesDoc: XmlDocument | undefined;
  target: DocxImportTarget<V>;
}>;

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
  ctx: PageLayoutDecodeContext<V>
): PageLayoutDecodeResult<V> => {
  const {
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
    retainSource,
    revisionBudget,
    styleIndex,
    stylesDoc,
    target,
  } = ctx;
  const { mainDocumentPart } = parts;
  let { resultCommentRanges, resultDocument } = ctx;
  const decodedHeaderFooterParts = new Set<string>();
  let importedPageChrome: DocxImportPageChrome | undefined;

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
  if (importedLineNumbers || importedWatermark) {
    importedPageChrome = Object.freeze({
      ...(importedLineNumbers ? { lineNumbers: importedLineNumbers } : {}),
      ...(importedWatermark ? { watermark: importedWatermark } : {}),
    });
  }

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
    const storyHyperlinks = readPartHyperlinks(pkg.entries, partName);
    const storyImages = readPartImages(pkg.entries, partName);
    const storyNumbering = readDocxNumbering(storyDoc, {
      numbering: numberingDoc,
      styles: stylesDoc,
    });
    const story = readWordStory(storyDoc.root, {
      allowImages: true,
      ...(contentTypes ? { contentTypes } : {}),
      entries: pkg.entries,
      hyperlinks: storyHyperlinks,
      imageBudget,
      images: storyImages,
      limits,
      numbering: storyNumbering,
      part: partName,
      preserveMentions: target.hasMention,
      preserveTableStyles: target.hasTable,
      preserveWordFields: target.hasWordField,
      resolveListItem: numberingResolver.forProperties,
      revisionBudget,
      styles: styleIndex,
    });

    if (story.consumedInventoryStarts.size > 0) {
      let consumed = consumedInventoryByPart.get(partName);

      if (!consumed) {
        consumed = new Set();
        consumedInventoryByPart.set(partName, consumed);
      }
      for (const start of story.consumedInventoryStarts) {
        consumed.add(start);
      }
    }
    const storyError = story.diagnostics.find(
      (diagnostic): diagnostic is DocxErrorDiagnostic =>
        diagnostic.severity === 'error'
    );

    if (storyError) {
      return failed(
        storyError,
        [...diagnostics, ...story.diagnostics].filter(
          (diagnostic) => diagnostic !== storyError
        )
      );
    }
    diagnostics.push(...story.diagnostics);
    const droppedStory = new Map<string, { count: number; message: string }>();

    for (const [feature, count] of story.droppedProperties) {
      droppedStory.set(feature, {
        count,
        message: `DOCX ${feature} formatting was omitted.`,
      });
    }
    const useReviewMode = Boolean(
      story.revisions.length > 0 && target.hasAuthored
    );

    if (story.revisions.length > 0 && !target.hasAuthored) {
      diagnostics.push(
        docxLossyContent({
          feature: 'tracked-revision',
          message:
            'DOCX tracked revisions in headers or footers require AuthoredPlugin and were flattened.',
          part: partName,
        })
      );
    }
    if (useReviewMode) anyStoryHadRevisions = true;
    let storyConsumed = consumedInventoryByPart.get(partName);

    if (!storyConsumed) {
      storyConsumed = new Set();
      consumedInventoryByPart.set(partName, storyConsumed);
    }
    const decodedStory = target.decodeStory(story.blocks, {
      consumedInventoryStarts: storyConsumed,
      diagnostics,
      droppedProperties: droppedStory,
      mode: useReviewMode ? 'review' : 'proposed',
      part: partName,
      revisions: story.revisions,
      selectedRevisionIds: new Set(story.revisions.map((r) => r.id)),
    });

    for (const [feature, { count, message }] of droppedStory) {
      diagnostics.push(
        docxPropertyDropped({
          count,
          feature,
          message,
          part: partName,
        })
      );
    }

    const fittedStory = target.fitReportedDocument(
      {
        children: rootValue(decodedStory.nodes, target.defaultBlockType),
      },
      decodedStory.endpoints,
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
      const hPart = section.headerParts[slot];

      if (hPart) {
        const failure = decodeHeaderFooterPart(
          hPart,
          'header',
          sectionIndex,
          slot
        );

        if (failure) return { failure, ok: false };
      }
      const fPart = section.footerParts[slot];

      if (fPart) {
        const failure = decodeHeaderFooterPart(
          fPart,
          'footer',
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
  const evenAndOddHeaders =
    evenAndOddEl !== undefined &&
    evenAndOddVal !== '0' &&
    evenAndOddVal !== 'false' &&
    evenAndOddVal !== 'off';

  const pageSettings = buildPageSettingsFromWordSections(
    parsedSections,
    rootByPart,
    evenAndOddHeaders
  );

  if (pageSettings || Object.keys(importedStoryRoots).length > 0) {
    const nextRoots =
      Object.keys(importedStoryRoots).length > 0
        ? {
            ...resultDocument.roots,
            ...importedStoryRoots,
          }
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
