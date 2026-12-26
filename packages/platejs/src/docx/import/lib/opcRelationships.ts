import {
  type DocxRelationship,
  findEntryKey,
  readRelationships,
} from '../../internal/packageParts';

const OFFICE_REL =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const STRICT_OFFICE_REL =
  'http://purl.oclc.org/ooxml/officeDocument/relationships';

const relSet = (suffix: string) =>
  new Set([`${OFFICE_REL}/${suffix}`, `${STRICT_OFFICE_REL}/${suffix}`]);

const OFFICE_DOCUMENT_TYPES = relSet('officeDocument');
const STYLES_TYPES = relSet('styles');
const NUMBERING_TYPES = relSet('numbering');
const COMMENTS_TYPES = relSet('comments');
const FOOTNOTES_TYPES = relSet('footnotes');
const ENDNOTES_TYPES = relSet('endnotes');
const HEADER_TYPES = relSet('header');
const FOOTER_TYPES = relSet('footer');
const HYPERLINK_TYPES = relSet('hyperlink');
const IMAGE_TYPES = relSet('image');
const CUSTOM_XML_TYPES = relSet('customXml');

const COMMENTS_EXTENDED_TYPES = new Set([
  'http://schemas.microsoft.com/office/2011/relationships/commentsExtended',
]);
const COMMENTS_IDS_TYPES = new Set([
  'http://schemas.microsoft.com/office/2016/09/relationships/commentsIds',
  'http://schemas.microsoft.com/office/2016/relationships/commentsIds',
]);
const COMMENTS_EXTENSIBLE_TYPES = new Set([
  'http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible',
]);
const PEOPLE_TYPES = new Set([
  'http://schemas.microsoft.com/office/2011/relationships/people',
]);

export type ResolvedDocxParts = Readonly<{
  commentsExtendedPart: string | undefined;
  commentsExtensiblePart: string | undefined;
  commentsIdsPart: string | undefined;
  commentsPart: string | undefined;
  customXmlParts: readonly string[];
  endnotesPart: string | undefined;
  footerParts: readonly string[];
  footnotesPart: string | undefined;
  headerParts: readonly string[];
  mainDocumentPart: string;
  numberingPart: string | undefined;
  peoplePart: string | undefined;
  stylesPart: string | undefined;
}>;

const safeReadRelationships = (
  entries: ReadonlyMap<string, Uint8Array>,
  owner: string
): readonly DocxRelationship[] => {
  try {
    return readRelationships(entries, owner);
  } catch {
    return [];
  }
};

const firstInternalTarget = (
  relationships: readonly DocxRelationship[],
  types: ReadonlySet<string>,
  entries: ReadonlyMap<string, Uint8Array>,
  fallback?: string
): string | undefined => {
  const match = relationships.find(
    (rel) => !rel.external && rel.targetPart && types.has(rel.type)
  );

  if (match?.targetPart) {
    const found = findEntryKey(entries, match.targetPart);
    if (found) return found;
  }

  return fallback ? findEntryKey(entries, fallback) : undefined;
};

const allInternalTargets = (
  relationships: readonly DocxRelationship[],
  types: ReadonlySet<string>,
  entries: ReadonlyMap<string, Uint8Array>
): readonly string[] => {
  const result: string[] = [];
  const seen = new Set<string>();

  for (const rel of relationships) {
    if (rel.external || !rel.targetPart || !types.has(rel.type)) {
      continue;
    }
    const found = findEntryKey(entries, rel.targetPart);
    if (!found || seen.has(found)) {
      continue;
    }
    seen.add(found);
    result.push(found);
  }

  return Object.freeze(result);
};

/**
 * Resolve all DOCX story and auxiliary parts via OPC relationships (Transitional
 * and Strict Open XML), falling back to default Word paths only when no
 * relationship declares the part.
 */
export const resolveDocxPackageParts = (
  entries: ReadonlyMap<string, Uint8Array>,
  preferredMainPart?: string
): ResolvedDocxParts => {
  const rootRels = safeReadRelationships(entries, '');
  const resolvedPreferred = preferredMainPart
    ? findEntryKey(entries, preferredMainPart)
    : undefined;
  const mainDocumentPart =
    resolvedPreferred ??
    firstInternalTarget(
      rootRels,
      OFFICE_DOCUMENT_TYPES,
      entries,
      'word/document.xml'
    ) ??
    'word/document.xml';
  const mainRels = safeReadRelationships(entries, mainDocumentPart);

  const headerParts = new Set<string>(
    allInternalTargets(mainRels, HEADER_TYPES, entries)
  );
  const footerParts = new Set<string>(
    allInternalTargets(mainRels, FOOTER_TYPES, entries)
  );

  // Also include unlinked default-named header/footer entries so malformed
  // packages with orphaned header/footer parts are still inspected honestly.
  for (const name of entries.keys()) {
    const lower = name.toLowerCase();
    if (lower.startsWith('word/header') && !lower.includes('/_rels/')) {
      headerParts.add(name);
    } else if (lower.startsWith('word/footer') && !lower.includes('/_rels/')) {
      footerParts.add(name);
    }
  }

  return Object.freeze({
    commentsExtendedPart: firstInternalTarget(
      mainRels,
      COMMENTS_EXTENDED_TYPES,
      entries,
      'word/commentsExtended.xml'
    ),
    commentsExtensiblePart: firstInternalTarget(
      mainRels,
      COMMENTS_EXTENSIBLE_TYPES,
      entries,
      'word/commentsExtensible.xml'
    ),
    commentsIdsPart: firstInternalTarget(
      mainRels,
      COMMENTS_IDS_TYPES,
      entries,
      'word/commentsIds.xml'
    ),
    commentsPart: firstInternalTarget(
      mainRels,
      COMMENTS_TYPES,
      entries,
      'word/comments.xml'
    ),
    customXmlParts: allInternalTargets(mainRels, CUSTOM_XML_TYPES, entries),
    endnotesPart: firstInternalTarget(
      mainRels,
      ENDNOTES_TYPES,
      entries,
      'word/endnotes.xml'
    ),
    footerParts: Object.freeze([...footerParts]),
    footnotesPart: firstInternalTarget(
      mainRels,
      FOOTNOTES_TYPES,
      entries,
      'word/footnotes.xml'
    ),
    headerParts: Object.freeze([...headerParts]),
    mainDocumentPart,
    numberingPart: firstInternalTarget(
      mainRels,
      NUMBERING_TYPES,
      entries,
      'word/numbering.xml'
    ),
    peoplePart: firstInternalTarget(
      mainRels,
      PEOPLE_TYPES,
      entries,
      'word/people.xml'
    ),
    stylesPart: firstInternalTarget(
      mainRels,
      STYLES_TYPES,
      entries,
      'word/styles.xml'
    ),
  });
};

/** Read hyperlink `r:id -> target` map for a story part (main, comments, footnotes). */
export const readPartHyperlinks = (
  entries: ReadonlyMap<string, Uint8Array>,
  ownerPart: string
): ReadonlyMap<string, string> => {
  const map = new Map<string, string>();

  for (const rel of safeReadRelationships(entries, ownerPart)) {
    if (HYPERLINK_TYPES.has(rel.type) && rel.id && rel.target) {
      map.set(rel.id, rel.target);
    }
  }

  return map;
};

export type PartImageRelationship = Readonly<{
  external: boolean;
  targetPart?: string;
}>;

/** Read image `r:id -> target` map for a story part (internal and external). */
export const readPartImages = (
  entries: ReadonlyMap<string, Uint8Array>,
  ownerPart: string
): ReadonlyMap<string, PartImageRelationship> => {
  const map = new Map<string, PartImageRelationship>();

  for (const rel of safeReadRelationships(entries, ownerPart)) {
    if (IMAGE_TYPES.has(rel.type) && rel.id) {
      map.set(
        rel.id,
        Object.freeze({
          external: rel.external,
          ...(rel.targetPart ? { targetPart: rel.targetPart } : {}),
        })
      );
    }
  }

  return map;
};
