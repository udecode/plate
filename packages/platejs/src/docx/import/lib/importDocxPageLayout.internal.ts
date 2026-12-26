import { docxUnsupportedContent } from '../../internal/diagnostics';
import type { BoundedDocxPackage } from '../../internal/docxPackage';
import { readRelationships } from '../../internal/packageParts';
import {
  type PageWatermarkConfig,
  type ParsedWordSection,
  parseWordSectionProperties,
} from '../../internal/pageLayout';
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
import type { DocxImportPageChrome } from './importDocxTypes.internal';
import type { ResolvedDocxParts } from './opcRelationships';
import type { WordStyleIndex } from './wordStyles';
import {
  parseOptionalXml,
  readWordWatermark,
} from './wordWatermarkAndComments.internal';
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

    return !doc || !isEmptyXmlStory(doc.root, styleIndex.mayParagraphDraw);
  });

  if (nonEmpty) pushUnmappedPartWarning(pkg, diagnostics, nonEmpty, feature);
};

export const parseBodyWordSections = (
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

export const readImportedPageChrome = (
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

export const readEvenAndOddHeaders = (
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
