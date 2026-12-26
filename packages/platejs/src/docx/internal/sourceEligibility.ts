import type { BoundedDocxPackage } from './docxPackage';
import {
  contentTypeFor,
  readContentTypes,
  readRelationships,
  relationshipPartFor,
} from './packageParts';
import { isCustomXmlItem } from './reviewPart';
import {
  canonicalRelationshipType,
  HYPERLINK,
  isDocxHyperlinkTarget,
  NO_RELATIONSHIPS,
  OFFICE_DOCUMENT,
  PACKAGE_VOCABULARY,
  RASTER_SIGNATURES,
  RELATIONSHIPS_BY_OWNER,
  RELATIONSHIPS_CONTENT_TYPE,
  violation,
  type DocxSourceViolation,
  type RelationshipVocabulary,
} from './sourceEligibilityVocabulary.internal';
import { RELATIONSHIPS_NAMESPACE } from './xmlTree';

export {
  describeDocxSourceViolation,
  detectRasterType,
  docxMainPartOnEdit,
  docxRootPartOnEdit,
  isDocxHyperlinkTarget,
  type DocxSourceViolation,
} from './sourceEligibilityVocabulary.internal';

const relationshipName = (type: string) => type.split('/').at(-1) ?? type;

// XML the bounded reader admitted can still fail DOM parsing; that part is
// unverified rather than an import failure.
const parseOrNull = <T>(parse: () => T): T | null => {
  try {
    return parse();
  } catch {
    return null;
  }
};

/**
 * Check that every package part, content type, relationship and inspected
 * markup belongs to the closed passive vocabulary exact reuse admits.
 */
export const findDocxSourceViolations = (
  pkg: BoundedDocxPackage
): readonly DocxSourceViolation[] => {
  const violations: DocxSourceViolation[] = [];

  if (pkg.hasUninspectedZipMetadata) {
    violations.push(
      violation(pkg.mainDocumentPart, { feature: 'zip-metadata' })
    );
  }
  const contentTypesSource = pkg.entries.get('[Content_Types].xml');
  const contentTypes =
    contentTypesSource &&
    parseOrNull(() => readContentTypes(contentTypesSource));

  if (!contentTypes) {
    return Object.freeze([
      ...violations,
      violation('[Content_Types].xml', { feature: 'part' }),
    ]);
  }
  const reached = new Set(['[Content_Types].xml']);
  const owners: Array<
    Readonly<{ part: string; vocabulary: RelationshipVocabulary }>
  > = [{ part: '', vocabulary: PACKAGE_VOCABULARY }];
  let mainDocuments = 0;
  let reviewCustomXmlParts = 0;
  const rootRelationshipCounts = new Map<string, number>();

  for (const owner of owners) {
    const relationshipsPart = relationshipPartFor(owner.part);

    if (!pkg.entries.has(relationshipsPart)) continue;
    reached.add(relationshipsPart);
    if (
      contentTypeFor(contentTypes, relationshipsPart) !==
      RELATIONSHIPS_CONTENT_TYPE
    ) {
      violations.push(violation(relationshipsPart, { feature: 'part' }));
    }
    const relationships = parseOrNull(() =>
      readRelationships(pkg.entries, owner.part)
    );

    if (!relationships) {
      violations.push(violation(relationshipsPart, { feature: 'part' }));
      continue;
    }
    for (const relationship of relationships) {
      const canonicalType = canonicalRelationshipType(relationship.type);
      const detail = relationshipName(canonicalType);
      const targetTypes = owner.vocabulary.get(canonicalType);

      if (relationship.external) {
        const nonHyperlinkIds = pkg.xmlNonHyperlinkRelIds.get(owner.part);

        if (
          !targetTypes ||
          canonicalType !== HYPERLINK ||
          !isDocxHyperlinkTarget(relationship.target) ||
          nonHyperlinkIds?.has(relationship.id)
        ) {
          violations.push(
            violation(relationshipsPart, {
              detail,
              feature: 'external-relationship',
            })
          );
        }
        continue;
      }
      const target = relationship.targetPart;

      if (!targetTypes || !target || !pkg.entries.has(target)) {
        violations.push(
          violation(relationshipsPart, { detail, feature: 'relationship' })
        );
        continue;
      }
      const contentType = contentTypeFor(contentTypes, target);

      if (!contentType || !targetTypes.includes(contentType)) {
        violations.push(
          violation(target, { detail: contentType, feature: 'part' })
        );
        continue;
      }
      if (canonicalType === `${RELATIONSHIPS_NAMESPACE}/customXml`) {
        if (!isCustomXmlItem(target)) {
          violations.push(
            violation(target, { detail: contentType, feature: 'part' })
          );
          continue;
        }
        reviewCustomXmlParts += 1;
        if (reviewCustomXmlParts > 1) {
          violations.push(
            violation(relationshipsPart, { detail, feature: 'relationship' })
          );
        }
      }
      if (canonicalType === OFFICE_DOCUMENT) {
        mainDocuments += 1;
      } else if (owner.part === '') {
        const count = (rootRelationshipCounts.get(canonicalType) ?? 0) + 1;

        rootRelationshipCounts.set(canonicalType, count);
        if (count > 1) {
          violations.push(
            violation(relationshipsPart, { detail, feature: 'relationship' })
          );
        }
      }
      const raster = RASTER_SIGNATURES.get(contentType);

      if (raster && !raster(pkg.entries.get(target) ?? new Uint8Array())) {
        violations.push(violation(target, { feature: 'raster' }));
      }
      if (reached.has(target)) continue;
      reached.add(target);
      owners.push({
        part: target,
        vocabulary: RELATIONSHIPS_BY_OWNER.get(contentType) ?? NO_RELATIONSHIPS,
      });
    }
  }
  if (mainDocuments !== 1) {
    violations.push(violation('_rels/.rels', { feature: 'main-document' }));
  }

  for (const part of pkg.entries.keys()) {
    const contentType = contentTypeFor(contentTypes, part);
    const markup = pkg.xmlVocabulary.get(part);

    if (!reached.has(part)) {
      violations.push(
        violation(part, { detail: contentType, feature: 'part' })
      );
    } else if (markup) {
      violations.push(markup);
    } else if (
      !RASTER_SIGNATURES.has(contentType ?? '') &&
      (markup === undefined ||
        !(
          part.toLowerCase().endsWith('.xml') ||
          part.toLowerCase().endsWith('.rels')
        ))
    ) {
      // An XML part must be both inspected and stored under an .xml or .rels name.
      violations.push(
        violation(part, { detail: contentType, feature: 'part' })
      );
    }
  }

  return Object.freeze(violations);
};
