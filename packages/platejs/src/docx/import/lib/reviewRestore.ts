import type { Descendant, Point } from '../../../core';
import { docxLossyContent } from '../../internal/diagnostics';
import { decodeXml, relationshipPartFor } from '../../internal/packageParts';
import type { EditorDocumentRecords } from '../../internal/plateAdapter.internal';
import {
  isCustomXmlItem,
  parseReviewPart,
  REVIEW_PART_NAMESPACE,
  reviewBindingBookmarks,
  reviewBindingFingerprints,
  reviewPackageKeys,
  type ReviewPart,
  type ReviewPartBinding,
} from '../../internal/reviewPart';
import type { DocxDiagnostic } from '../../internal/types';
import {
  XMLNS_NAMESPACE,
  xmlChildElements,
  xmlTextContent,
  type XmlDocument,
} from '../../internal/xmlTree';
import { parseOptionalXml } from './wordWatermarkAndComments.internal';

export type DecodedStoryResult = Readonly<{
  bindingIdsByBlock: ReadonlyMap<Descendant, readonly string[]>;
  endpoints: ReadonlyMap<
    string,
    Readonly<{ end?: Point; ref?: Point; start?: Point }>
  >;
  nodeRangeByBlock: ReadonlyArray<Readonly<{ end: number; start: number }>>;
  nodes: readonly Descendant[];
}>;

export const reviewLoss = (message: string, part: string): DocxDiagnostic =>
  docxLossyContent({
    feature: 'authored-review',
    message,
    part,
  });

const readReviewPart = (
  entries: ReadonlyMap<string, Uint8Array>,
  customXmlParts: readonly string[]
): ReviewPart | null | undefined => {
  const candidates = new Set<string>(customXmlParts);

  for (const name of entries.keys()) {
    if (isCustomXmlItem(name)) candidates.add(name);
  }

  let matched: ReviewPart | null | undefined;
  let matchCount = 0;

  for (const part of candidates) {
    const bytes = entries.get(part);
    const doc = parseOptionalXml(entries, part);

    if (!doc || !bytes || doc.root.uri !== REVIEW_PART_NAMESPACE) continue;

    matchCount += 1;
    if (matchCount > 1) return null;
    const hasExtraRootAttr = doc.root.attributes.some(
      (attr) =>
        attr.uri !== XMLNS_NAMESPACE &&
        attr.name !== 'xmlns' &&
        attr.prefix !== 'xmlns'
    );

    if (
      doc.root.local !== 'review' ||
      hasExtraRootAttr ||
      xmlChildElements(doc.root).length > 0 ||
      decodeXml(bytes).includes('<!--')
    ) {
      return null;
    }
    matched = parseReviewPart(xmlTextContent(doc.root));
  }

  return matched;
};

export type VerifiedReviewBindings = Readonly<{
  bindingBookmarks: ReadonlyMap<string, string>;
  bindings: ReadonlyMap<string, ReviewPartBinding>;
  records: EditorDocumentRecords | undefined;
}>;

export const verifyReviewBindings = (
  entries: ReadonlyMap<string, Uint8Array>,
  mainDocumentPart: string,
  mainDoc: XmlDocument,
  numberingDoc: XmlDocument | undefined,
  stylesDoc: XmlDocument | undefined,
  customXmlParts: readonly string[],
  diagnostics: DocxDiagnostic[]
): VerifiedReviewBindings | null => {
  const part = readReviewPart(entries, customXmlParts);

  if (part === undefined) return null;
  if (part === null) {
    diagnostics.push(
      reviewLoss(
        'The DOCX review part cannot be read, so its review facts are lost.',
        mainDocumentPart
      )
    );

    return null;
  }

  const names = new Set(part.bindings.map(({ name }) => name));
  const xmlBookmarks = reviewBindingBookmarks(mainDoc, names);
  const fingerprints = reviewBindingFingerprints(
    xmlBookmarks,
    reviewPackageKeys(
      mainDoc,
      {
        numbering: numberingDoc,
        relationships: parseOptionalXml(
          entries,
          relationshipPartFor(mainDocumentPart)
        ),
        styles: stylesDoc,
      },
      (path) => entries.get(path),
      mainDocumentPart
    )
  );
  const bindingBookmarks = new Map<string, string>();
  const bindings = new Map<string, ReviewPartBinding>();

  part.bindings.forEach((binding, index) => {
    const bookmark = xmlBookmarks.get(binding.name);

    if (
      bookmark?.start &&
      bookmark?.end &&
      fingerprints.get(binding.name) === binding.fingerprint
    ) {
      const id = String(index);

      bindingBookmarks.set(binding.name, id);
      bindings.set(id, binding);
    } else {
      diagnostics.push(
        reviewLoss(
          `The DOCX changed the block that review binding ${binding.name} keeps, so its review facts are lost.`,
          mainDocumentPart
        )
      );
    }
  });

  return {
    bindingBookmarks,
    bindings,
    records: part.records,
  };
};

export const replacePlaceholderImageUrls = <T>(
  value: T,
  replacements: ReadonlyMap<string, string>,
  seen = new Map<object, unknown>()
): T => {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  const existing = seen.get(value);

  if (existing !== undefined) {
    return existing as T;
  }

  if (Array.isArray(value)) {
    let changed = false;
    const mapped = new Array<unknown>(value.length);

    seen.set(value, mapped);
    for (let i = 0; i < value.length; i += 1) {
      const nextItem = replacePlaceholderImageUrls(
        value[i],
        replacements,
        seen
      );

      mapped[i] = nextItem;
      if (nextItem !== value[i]) changed = true;
    }

    return (changed ? Object.freeze(mapped) : value) as T;
  }

  const record = value as Record<string, unknown>;
  let changed = false;
  const clone: Record<string, unknown> = {};

  seen.set(value, clone);
  for (const key of Object.keys(record)) {
    const prop = record[key];

    if (key === 'url' && typeof prop === 'string') {
      const nextUrl = replacements.get(prop);

      if (nextUrl !== undefined) {
        clone[key] = nextUrl;
        changed = true;
        continue;
      }
    }
    const nextProp = replacePlaceholderImageUrls(prop, replacements, seen);

    clone[key] = nextProp;
    if (nextProp !== prop) changed = true;
  }

  return (changed ? Object.freeze(clone) : value) as T;
};
