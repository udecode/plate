import { type Descendant, isElementNode } from '../../core';
import type { BoundedDocxPackage } from './docxPackage';
import type { EditorDocumentValue } from './plateAdapter.internal';
import {
  inspectXmlSlice,
  scanPackageIds,
  type DocxRawBodySpan,
  type DocxSourceMaxIds,
} from './sourceEnvelopeSpans.internal';
import { collectHiddenStyleInfo } from './sourceHiddenText.internal';
import { fnv1a64Hex } from './units';
import {
  isWordElement,
  serializeXmlTree,
  STRICT_WORD_MAIN_NAMESPACE,
  wordChild,
  xmlChildElements,
  type XmlElement,
} from './xmlTree';

export {
  coalescePairedBodySpans,
  REVIEW_BOOKMARK_PREFIX,
  type DocxRawBodySpan,
} from './sourceEnvelopeSpans.internal';
export {
  collectHiddenStyleInfo,
  elementHasHiddenText,
  resolveRunHiddenFlags,
  type DocxHiddenFlags,
  type DocxHiddenStyleInfo,
} from './sourceHiddenText.internal';

/** Immutable provenance metadata for one atomic `<w:body>` XML child group. */
export type DocxSourceBodyUnit = Readonly<{
  blockHashes: readonly string[];
  blockIds: readonly string[];
  bookmarkIds: readonly string[];
  bookmarkNames: readonly string[];
  endnoteIds: readonly string[];
  footnoteIds: readonly string[];
  hasComments: boolean;
  hasHiddenText: boolean;
  hasOpaqueContent: boolean;
  hasRevisions: boolean;
  patchableParagraph: boolean;
  relIds: readonly string[];
  trailingSectPrXml: string | null;
  xmlEnd: number;
  xmlStart: number;
}>;

/** Private OOXML structural envelope captured on `importDocx(..., { retainSource: true })`. */
export type DocxSourceEnvelope = Readonly<{
  bodyUnits: readonly DocxSourceBodyUnit[];
  finalSectPrXml: string | null;
  isStrict: boolean;
  maxIds: DocxSourceMaxIds;
  revisionAuthorNames: Readonly<Record<string, string>>;
  revisionAuthors: readonly string[];
  sectionCount: number;
}>;

export const collectStoredAuthorIds = (
  stored: EditorDocumentValue
): ReadonlySet<string> => {
  const authors = new Set<string>();
  const visit = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      const record = node as Record<string, unknown>;

      if (Array.isArray(record.authored)) {
        for (const member of record.authored) {
          if (
            member &&
            typeof member === 'object' &&
            typeof (member as Record<string, unknown>).author === 'string'
          ) {
            authors.add((member as Record<string, unknown>).author as string);
          }
        }
      }
      if (isElementNode(node)) {
        visit(node.children);
      }
    }
  };

  visit(stored.children);
  for (const nodes of Object.values(stored.roots ?? {})) {
    visit(nodes);
  }

  return authors;
};

const canonicalJson = (value: unknown): string => {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();

    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(',')}}`;
  }

  return `${typeof value}:${JSON.stringify(value)}`;
};

/** Deterministic FNV-1a-64 hash over a canonicalized Plate node value. */
export const hashDocxBlock = (value: unknown): string =>
  fnv1a64Hex(canonicalJson(value));

/**
 * Build the immutable OOXML structural envelope for a retained `DocxSource`.
 * Fails closed (`bodyUnits: []`) whenever post-fit `resultChildren` lengths or
 * minted element IDs cannot establish exact correspondence.
 */
export const buildDocxSourceEnvelope = ({
  bodyElement,
  documentRoot,
  expectedBodyNodeCount,
  footnoteDefCount,
  pkg,
  resolveBaselineAuthorName,
  resultDocument,
  spans,
}: Readonly<{
  bodyElement: XmlElement;
  documentRoot: XmlElement;
  expectedBodyNodeCount: number;
  footnoteDefCount: number;
  pkg: BoundedDocxPackage;
  resolveBaselineAuthorName?: (userId: string) => string;
  resultDocument: EditorDocumentValue;
  spans: readonly DocxRawBodySpan[];
}>): DocxSourceEnvelope => {
  const resultChildren = resultDocument.children;
  const isStrict = documentRoot.uri === STRICT_WORD_MAIN_NAMESPACE;
  const allBodyChildren = xmlChildElements(bodyElement);
  const lastChild = allBodyChildren.at(-1);
  const hasFinalSectPr = Boolean(
    lastChild && isWordElement(lastChild, 'sectPr')
  );
  const contentChildren = hasFinalSectPr
    ? allBodyChildren.slice(0, -1)
    : allBodyChildren;
  const finalSectPrXml =
    hasFinalSectPr && lastChild
      ? serializeXmlTree({ root: lastChild }, false)
      : null;

  let sectionCount = hasFinalSectPr ? 1 : 0;

  for (const child of contentChildren) {
    if (isWordElement(child, 'p')) {
      const pPr = wordChild(child, 'pPr');

      if (wordChild(pPr, 'sectPr')) sectionCount += 1;
    }
  }

  const { maxIds, revisionAuthors } = scanPackageIds(pkg);
  const revisionAuthorNamesMap: Record<string, string> = {};

  for (const authorId of collectStoredAuthorIds(resultDocument)) {
    revisionAuthorNamesMap[authorId] = resolveBaselineAuthorName
      ? resolveBaselineAuthorName(authorId)
      : authorId;
  }
  const revisionAuthorNames = Object.freeze(revisionAuthorNamesMap);
  const hiddenStyles = collectHiddenStyleInfo(pkg);
  const emptyEnvelope = (): DocxSourceEnvelope =>
    Object.freeze({
      bodyUnits: Object.freeze([]),
      finalSectPrXml,
      isStrict,
      maxIds,
      revisionAuthorNames,
      revisionAuthors,
      sectionCount,
    });

  const canAlign =
    expectedBodyNodeCount > 0 &&
    resultChildren.length === expectedBodyNodeCount + footnoteDefCount;

  if (!canAlign) return emptyEnvelope();

  const seenBlockIds = new Set<string>();
  const units: DocxSourceBodyUnit[] = [];

  for (const span of spans) {
    if (
      span.xmlStart < 0 ||
      span.xmlEnd > contentChildren.length ||
      span.xmlStart > span.xmlEnd ||
      span.blockStart < 0 ||
      span.blockEnd > expectedBodyNodeCount ||
      span.blockStart > span.blockEnd
    ) {
      return emptyEnvelope();
    }

    const blockIds: string[] = [];
    const blockHashes: string[] = [];

    for (let idx = span.blockStart; idx < span.blockEnd; idx += 1) {
      const node = resultChildren[idx] as Record<string, unknown> | undefined;
      const id =
        typeof node?.id === 'string' && node.id.length > 0 ? node.id : null;

      if (!id || seenBlockIds.has(id)) {
        return emptyEnvelope();
      }
      seenBlockIds.add(id);
      blockIds.push(id);
      blockHashes.push(hashDocxBlock(node));
    }

    const slice = contentChildren.slice(span.xmlStart, span.xmlEnd);
    const inspected = inspectXmlSlice(slice, hiddenStyles);
    const singleElement = slice.length === 1 ? slice[0] : undefined;
    const singleNode =
      blockIds.length === 1
        ? (resultChildren[span.blockStart] as Record<string, unknown>)
        : undefined;
    const singleNodeType =
      typeof singleNode?.type === 'string' ? singleNode.type : '';
    const patchableParagraph = Boolean(
      singleElement &&
      isWordElement(singleElement, 'p') &&
      blockIds.length === 1 &&
      !inspected.hasHiddenText &&
      !inspected.hasOpaqueContent &&
      !inspected.hasComments &&
      (singleNodeType === 'paragraph' ||
        singleNodeType === 'p' ||
        singleNodeType === 'heading' ||
        /^h[1-6]$/u.test(singleNodeType))
    );

    units.push(
      Object.freeze({
        blockHashes: Object.freeze(blockHashes),
        blockIds: Object.freeze(blockIds),
        bookmarkIds: inspected.bookmarkIds,
        bookmarkNames: inspected.bookmarkNames,
        endnoteIds: inspected.endnoteIds,
        footnoteIds: inspected.footnoteIds,
        hasComments: inspected.hasComments,
        hasHiddenText: inspected.hasHiddenText,
        hasOpaqueContent: inspected.hasOpaqueContent,
        hasRevisions: inspected.hasRevisions,
        patchableParagraph,
        relIds: inspected.relIds,
        trailingSectPrXml: inspected.trailingSectPrXml,
        xmlEnd: span.xmlEnd,
        xmlStart: span.xmlStart,
      })
    );
  }

  return Object.freeze({
    bodyUnits: Object.freeze(units),
    finalSectPrXml,
    isStrict,
    maxIds,
    revisionAuthorNames,
    revisionAuthors,
    sectionCount,
  });
};
