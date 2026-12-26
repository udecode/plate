import {
  contentTypeFor,
  decodeXml,
  encodeXml,
  getEntryCaseInsensitive,
  readRelationships,
  relationshipPartFor,
  type DocxContentTypeIndex,
} from '../../internal/packageParts';
import { isDocxHyperlinkTarget } from '../../internal/sourceEligibility';
import {
  parseXmlTree,
  RELATIONSHIPS_NAMESPACE,
  serializeXmlTree,
  XMLNS_NAMESPACE,
  xmlAppendChild,
  xmlAttr,
  xmlChildElements,
  xmlCreateElement,
  xmlElements,
  xmlGetAttribute,
  xmlRemoveNode,
  xmlSetAttribute,
  type XmlDocument,
  type XmlElement,
} from '../../internal/xmlTree';
import type { CompiledDocxDocument } from './compileAst';
import { buildFinalReviewPartEntries } from './ooxmlBuilder';
import {
  activeClaim,
  activePart,
  appendRelationshipElement,
  HYPERLINK_RELATIONSHIP,
  nextDocumentRelationshipId,
  nextRelationshipId,
  PACKAGE_RELATIONSHIPS_NAMESPACE,
} from './opcRelationships.internal';

const CUSTOM_XML_RELATIONSHIP = `${RELATIONSHIPS_NAMESPACE}/customXml`;
const CUSTOM_XML_PROPS_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.customXmlProperties+xml';

export const createRelationshipsDoc = (): XmlDocument => ({
  root: xmlCreateElement('Relationships', PACKAGE_RELATIONSHIPS_NAMESPACE, [
    xmlAttr('xmlns', PACKAGE_RELATIONSHIPS_NAMESPACE, XMLNS_NAMESPACE),
  ]),
});

/**
 * Strip dangling `linkTarget` custom properties from `docProps/custom.xml` and
 * renumber surviving property `pid` attributes from `2` per ECMA-376.
 * When `survivingBookmarks` is omitted, every `linkTarget` property is dropped.
 */
export const sanitizeCustomPropertiesXml = (
  bytes: Uint8Array,
  survivingBookmarks?: ReadonlySet<string>
): Uint8Array | null => {
  const doc = parseXmlTree(decodeXml(bytes));
  const kept: XmlElement[] = [];
  let removedAny = false;

  for (const prop of xmlChildElements(doc.root)) {
    if (prop.local !== 'property') continue;
    const linkTarget = xmlGetAttribute(prop, 'linkTarget');

    if (
      linkTarget !== undefined &&
      (!survivingBookmarks || !survivingBookmarks.has(linkTarget))
    ) {
      xmlRemoveNode(prop);
      removedAny = true;
    } else {
      kept.push(prop);
    }
  }
  if (!removedAny) return bytes;
  if (kept.length === 0) return null;

  kept.forEach((prop, index) => {
    xmlSetAttribute(prop, xmlAttr('pid', String(index + 2)));
  });

  return encodeXml(serializeXmlTree(doc, true));
};

type TransitiveCopyFailureReason =
  | 'active-content'
  | 'conflict'
  | 'external-relationship'
  | 'unreachable';

type TransitiveCopyResult =
  | Readonly<{
      contentTypes: ReadonlyMap<string, string>;
      ok: true;
      parts: ReadonlyMap<string, Uint8Array>;
    }>
  | Readonly<{
      ok: false;
      part: string;
      reason: TransitiveCopyFailureReason;
    }>;

export const collectTransitiveSourceParts = (
  startPart: string,
  sourceEntries: ReadonlyMap<string, Uint8Array>,
  sourceContentTypes: DocxContentTypeIndex,
  copiedParts: ReadonlySet<string>,
  options: Readonly<{
    generatedContentTypes?: DocxContentTypeIndex;
    generatedParts?: ReadonlySet<string>;
    missingContentTypeReason: 'conflict' | 'unreachable';
    transformPart?: (
      part: string,
      rawBytes: Uint8Array,
      contentType: string
    ) => Uint8Array | null;
  }>
): TransitiveCopyResult => {
  const queue = [startPart];
  const stagedParts = new Map<string, Uint8Array>();
  const stagedContentTypes = new Map<string, string>();
  const visited = new Set<string>();

  const validatePart = (
    partPath: string,
    checkOverride: boolean
  ):
    | Readonly<{ ct: string; ok: true }>
    | Readonly<{
        ok: false;
        part: string;
        reason: TransitiveCopyFailureReason;
      }> => {
    const key = partPath.toLowerCase();

    if (activePart(partPath)) {
      return { ok: false, part: partPath, reason: 'active-content' };
    }
    if (options.generatedParts?.has(key)) {
      return { ok: false, part: partPath, reason: 'conflict' };
    }
    const ct = contentTypeFor(sourceContentTypes, partPath);

    if (!ct) {
      return {
        ok: false,
        part: partPath,
        reason: options.missingContentTypeReason,
      };
    }
    if (checkOverride) {
      if (activeClaim(ct)) {
        return { ok: false, part: partPath, reason: 'active-content' };
      }
      const generatedCt = options.generatedContentTypes?.overrides.get(key);

      if (generatedCt !== undefined && generatedCt !== ct) {
        return { ok: false, part: partPath, reason: 'conflict' };
      }
    }

    return { ct, ok: true };
  };

  while (queue.length > 0) {
    const part = queue.shift();

    if (!part) break;
    const key = part.toLowerCase();

    if (visited.has(key) || copiedParts.has(key)) continue;
    visited.add(key);

    const rawBytes = getEntryCaseInsensitive(sourceEntries, part);

    if (!rawBytes) return { ok: false, part, reason: 'unreachable' };
    const checked = validatePart(part, true);

    if (!checked.ok) return checked;

    const finalBytes = options.transformPart
      ? options.transformPart(part, rawBytes, checked.ct)
      : rawBytes;

    if (finalBytes === null) return { ok: false, part, reason: 'unreachable' };

    stagedParts.set(part, finalBytes);
    stagedContentTypes.set(part, checked.ct);

    const relsPart = relationshipPartFor(part);
    const relsBytes = getEntryCaseInsensitive(sourceEntries, relsPart);

    if (relsBytes) {
      const checkedRels = validatePart(relsPart, false);

      if (!checkedRels.ok) return checkedRels;
      stagedParts.set(relsPart, relsBytes);
      stagedContentTypes.set(relsPart, checkedRels.ct);
    }

    for (const rel of readRelationships(sourceEntries, part)) {
      if (rel.external) {
        if (
          rel.type === HYPERLINK_RELATIONSHIP &&
          isDocxHyperlinkTarget(rel.target)
        ) {
          continue;
        }

        return { ok: false, part, reason: 'external-relationship' };
      }
      if (activeClaim(rel.type)) {
        return { ok: false, part, reason: 'active-content' };
      }
      if (!rel.targetPart) return { ok: false, part, reason: 'unreachable' };
      queue.push(rel.targetPart);
    }
  }

  return Object.freeze({
    contentTypes: stagedContentTypes,
    ok: true,
    parts: stagedParts,
  });
};

export const commitTransitiveParts = (
  result: Extract<TransitiveCopyResult, { ok: true }>,
  targetEntries: Map<string, Uint8Array>,
  copiedParts: Set<string>,
  copiedContentTypes: Map<string, string>,
  overrides?: ReadonlyMap<string, Uint8Array>
): void => {
  for (const [part, bytes] of result.parts) {
    targetEntries.set(part, overrides?.get(part) ?? bytes);
    copiedParts.add(part.toLowerCase());
  }
  for (const [part, ct] of result.contentTypes) {
    copiedContentTypes.set(part, ct);
  }
};

const ensureXmlEntryChild = (
  entries: Map<string, Uint8Array>,
  partPath: string,
  existingDoc: XmlDocument | undefined,
  local: string,
  attrName: string,
  attrValue: string,
  append: (doc: XmlDocument) => void
): void => {
  const doc =
    existingDoc ??
    (() => {
      const bytes = entries.get(partPath);

      return bytes ? parseXmlTree(decodeXml(bytes)) : null;
    })();

  if (!doc) return;
  const exists = xmlElements(doc).some(
    (el) => el.local === local && xmlGetAttribute(el, attrName) === attrValue
  );

  if (exists) return;
  append(doc);
  entries.set(partPath, encodeXml(serializeXmlTree(doc, true)));
};

/**
 * Compute and attach `customXml/item1.xml` (plus props, rels, document rel,
 * and `[Content_Types].xml` override) against the exact final package bytes.
 */
export const attachFinalReviewPart = (
  entries: Map<string, Uint8Array>,
  compiled: CompiledDocxDocument,
  options?: Readonly<{
    copiedContentTypes?: Map<string, string>;
    docRelsDoc?: XmlDocument;
    usedDocRelIds?: Set<string>;
  }>
): boolean => {
  if (
    compiled.reviewBindings.length === 0 &&
    compiled.reviewRecords === undefined
  ) {
    return false;
  }
  const restored = buildFinalReviewPartEntries(
    entries,
    'word/document.xml',
    compiled.reviewBindings,
    compiled.reviewRecords
  );

  if (!restored) return false;

  entries.set('customXml/item1.xml', encodeXml(restored.itemXml));
  entries.set('customXml/itemProps1.xml', encodeXml(restored.itemPropsXml));
  entries.set(
    'customXml/_rels/item1.xml.rels',
    encodeXml(restored.itemRelsXml)
  );

  ensureXmlEntryChild(
    entries,
    'word/_rels/document.xml.rels',
    options?.docRelsDoc,
    'Relationship',
    'Target',
    '../customXml/item1.xml',
    (relsDoc) => {
      appendRelationshipElement(relsDoc.root, {
        id: options?.usedDocRelIds
          ? nextRelationshipId(options.usedDocRelIds, 'rIdReview')
          : nextDocumentRelationshipId(relsDoc, 'rIdReview'),
        target: '../customXml/item1.xml',
        type: CUSTOM_XML_RELATIONSHIP,
      });
    }
  );

  if (options?.copiedContentTypes) {
    options.copiedContentTypes.set(
      'customXml/itemProps1.xml',
      CUSTOM_XML_PROPS_CONTENT_TYPE
    );
  } else {
    ensureXmlEntryChild(
      entries,
      '[Content_Types].xml',
      undefined,
      'Override',
      'PartName',
      '/customXml/itemProps1.xml',
      (ctDoc) => {
        xmlAppendChild(
          ctDoc.root,
          xmlCreateElement('Override', ctDoc.root.uri, [
            xmlAttr('PartName', '/customXml/itemProps1.xml'),
            xmlAttr('ContentType', CUSTOM_XML_PROPS_CONTENT_TYPE),
          ])
        );
      }
    );
  }

  return true;
};

export const collectMainPartsMatching = (
  sourceEntries: ReadonlyMap<string, Uint8Array>,
  sourceMainPart: string,
  matchesType: (relType: string) => boolean,
  options?: Readonly<{
    includeChildRels?: boolean;
    seedCoreParts?: boolean;
  }>
): Set<string> => {
  const collected = new Set<string>(
    options?.seedCoreParts
      ? [
          '[Content_Types].xml',
          '_rels/.rels',
          sourceMainPart,
          relationshipPartFor(sourceMainPart),
        ]
      : []
  );
  const queue = readRelationships(sourceEntries, sourceMainPart)
    .filter((rel) => rel.targetPart && matchesType(rel.type))
    .map((rel) => rel.targetPart as string);

  while (queue.length > 0) {
    const part = queue.shift();

    if (!part || collected.has(part)) continue;
    collected.add(part);
    const relsPart = relationshipPartFor(part);

    if (sourceEntries.has(relsPart)) {
      collected.add(relsPart);
      if (options?.includeChildRels) {
        for (const childRel of readRelationships(sourceEntries, part)) {
          if (!childRel.external && childRel.targetPart) {
            queue.push(childRel.targetPart);
          }
        }
      }
    }
  }

  return collected;
};

const partExtension = (part: string): string => {
  const dot = part.lastIndexOf('.');

  return dot === -1 ? '' : part.slice(dot + 1).toLowerCase();
};

export const buildPrunedContentTypesXml = (
  finalEntries: ReadonlyMap<string, Uint8Array>,
  generatedContentTypes: DocxContentTypeIndex,
  sourceContentTypes: DocxContentTypeIndex,
  copiedContentTypes: ReadonlyMap<string, string>
): Uint8Array => {
  const ctUri = generatedContentTypes.document.root.uri;
  const finalCtDoc: XmlDocument = {
    root: xmlCreateElement('Types', ctUri, [
      xmlAttr('xmlns', ctUri, XMLNS_NAMESPACE),
    ]),
  };
  const defaults = new Map<string, string>(generatedContentTypes.defaults);

  for (const part of finalEntries.keys()) {
    const ext = partExtension(part);

    if (!ext || defaults.has(ext)) continue;
    const srcDef = sourceContentTypes.defaults.get(ext);

    if (srcDef && !activeClaim(srcDef)) defaults.set(ext, srcDef);
  }
  for (const [ext, ct] of defaults) {
    xmlAppendChild(
      finalCtDoc.root,
      xmlCreateElement('Default', ctUri, [
        xmlAttr('Extension', ext),
        xmlAttr('ContentType', ct),
      ])
    );
  }
  for (const part of finalEntries.keys()) {
    if (part === '[Content_Types].xml') continue;
    const overrideCt =
      copiedContentTypes.get(part) ??
      generatedContentTypes.overrides.get(part.toLowerCase()) ??
      sourceContentTypes.overrides.get(part.toLowerCase());
    const ext = partExtension(part);

    if (overrideCt && overrideCt !== (ext ? defaults.get(ext) : undefined)) {
      xmlAppendChild(
        finalCtDoc.root,
        xmlCreateElement('Override', ctUri, [
          xmlAttr('PartName', `/${part}`),
          xmlAttr('ContentType', overrideCt),
        ])
      );
    }
  }

  return encodeXml(serializeXmlTree(finalCtDoc, true));
};
