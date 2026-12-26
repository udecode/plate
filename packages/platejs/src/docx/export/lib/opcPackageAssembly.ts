import {
  contentTypeFor,
  decodeXml,
  getEntryCaseInsensitive,
  readRelationships,
  relationshipPartFor,
  type DocxContentTypeIndex,
} from '../../internal/packageParts';
import { isDocxHyperlinkTarget } from '../../internal/sourceEligibility';
import type { DocxDiagnostic } from '../../internal/types';
import {
  parseXmlTree,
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

export const PACKAGE_RELATIONSHIPS_NAMESPACE =
  'http://schemas.openxmlformats.org/package/2006/relationships';
export const OFFICE_RELATIONSHIPS_NAMESPACE =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const HYPERLINK_RELATIONSHIP = `${OFFICE_RELATIONSHIPS_NAMESPACE}/hyperlink`;
export const CUSTOM_PROPERTIES_RELATIONSHIP = `${OFFICE_RELATIONSHIPS_NAMESPACE}/custom-properties`;
const CUSTOM_XML_RELATIONSHIP = `${OFFICE_RELATIONSHIPS_NAMESPACE}/customXml`;
const CUSTOM_XML_PROPS_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.customXmlProperties+xml';
export const WORD_NAMESPACE =
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

export const encodeXml = (source: string): Uint8Array =>
  new TextEncoder().encode(source);

export const activePart = (part: string): boolean =>
  /(?:^|\/)(?:_xmlsignatures|activex|controls|embeddings)(?:\/|$)/i.test(
    part
  ) || /(?:vbaproject|oleobject|macros?)(?:\.|\/|$)/i.test(part);

export const activeClaim = (value: string): boolean =>
  /(?:digital-signature|vbaproject|macroenabled|activex|oleobject|\/control(?:s|\/|$))/i.test(
    value
  );

const omissionDiagnostic = (
  part: string,
  reason: Extract<DocxDiagnostic, { code: 'source-part-omitted' }>['reason']
): DocxDiagnostic => ({
  code: 'source-part-omitted',
  message: `Source part ${part} was omitted because ${
    {
      'active-content': 'it contains or reaches active content',
      conflict: 'the generated package owns the same part',
      'external-relationship': 'it reaches an external relationship',
      invalidated: 'export regenerated the document without it',
      'multiple-sections':
        'header and footer ownership is ambiguous across multiple sections',
      unreachable: 'it is not reachable from a preserved relationship',
    }[reason]
  }.`,
  part,
  reason,
  severity: 'warning',
});

export const sourceUnavailableOverlayDiagnostic = (): DocxDiagnostic => ({
  code: 'source-unavailable',
  message:
    'The retained DOCX source could not be safely overlaid; the document was generated from editor content.',
  reason: 'invalid',
  severity: 'warning',
});

export const collectUsedRelationshipIds = (
  document: XmlDocument
): Set<string> =>
  new Set(
    xmlElements(document)
      .filter((element) => element.local === 'Relationship')
      .map((element) => xmlGetAttribute(element, 'Id'))
      .filter((id): id is string => Boolean(id))
  );

export const nextRelationshipId = (
  usedIds: Set<string>,
  prefix = 'rIdSource'
): string => {
  let index = 1;

  while (usedIds.has(`${prefix}${index}`)) index += 1;
  const id = `${prefix}${index}`;

  usedIds.add(id);

  return id;
};

export const nextDocumentRelationshipId = (
  document: XmlDocument,
  prefix = 'rIdSource'
): string => nextRelationshipId(collectUsedRelationshipIds(document), prefix);

export const relativeTargetFrom = (
  fromPart: string,
  targetPart: string
): string => {
  const fromDir = fromPart.includes('/')
    ? fromPart.slice(0, fromPart.lastIndexOf('/')).split('/')
    : [];
  const toParts = targetPart.split('/');
  let shared = 0;

  while (
    shared < fromDir.length &&
    shared < toParts.length - 1 &&
    fromDir[shared] === toParts[shared]
  ) {
    shared += 1;
  }
  const ups = new Array<string>(fromDir.length - shared).fill('..');

  return [...ups, ...toParts.slice(shared)].join('/');
};

export const appendRelationshipElement = (
  root: XmlElement,
  rel: Readonly<{
    id: string;
    target: string;
    targetMode?: 'External' | 'Internal';
    type: string;
  }>
): void => {
  const attrs = [
    xmlAttr('Id', rel.id),
    xmlAttr('Type', rel.type),
    xmlAttr('Target', rel.target),
    ...(rel.targetMode ? [xmlAttr('TargetMode', rel.targetMode)] : []),
  ];

  xmlAppendChild(
    root,
    xmlCreateElement(
      'Relationship',
      root.uri || PACKAGE_RELATIONSHIPS_NAMESPACE,
      attrs
    )
  );
};

export const unionRootNamespaces = (
  sourceRoot: XmlElement,
  generatedRoot: XmlElement
): boolean => {
  const sourceXmlns = new Map<string, string>();

  for (const attr of sourceRoot.attributes) {
    if (attr.uri === XMLNS_NAMESPACE) {
      sourceXmlns.set(attr.name, attr.value);
    }
  }
  for (const attr of generatedRoot.attributes) {
    if (attr.uri !== XMLNS_NAMESPACE) continue;
    const existing = sourceXmlns.get(attr.name);

    if (existing !== undefined) {
      if (existing !== attr.value) return false;
      continue;
    }
    xmlSetAttribute(sourceRoot, { ...attr });
    sourceXmlns.set(attr.name, attr.value);
  }

  return true;
};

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
  const props = xmlChildElements(doc.root).filter(
    (element) => element.local === 'property'
  );
  let removedAny = false;
  const kept: XmlElement[] = [];

  for (const prop of props) {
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

export type TransitiveCopyResult =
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

  while (queue.length > 0) {
    const part = queue.shift();

    if (!part) break;
    const key = part.toLowerCase();

    if (visited.has(key) || copiedParts.has(key)) continue;
    visited.add(key);

    const rawBytes = getEntryCaseInsensitive(sourceEntries, part);

    if (!rawBytes) return { ok: false, part, reason: 'unreachable' };
    if (activePart(part)) return { ok: false, part, reason: 'active-content' };
    if (options.generatedParts?.has(key)) {
      return { ok: false, part, reason: 'conflict' };
    }
    const ct = contentTypeFor(sourceContentTypes, part);

    if (!ct) {
      return { ok: false, part, reason: options.missingContentTypeReason };
    }
    if (activeClaim(ct)) return { ok: false, part, reason: 'active-content' };

    const generatedCt = options.generatedContentTypes?.overrides.get(key);

    if (generatedCt !== undefined && generatedCt !== ct) {
      return { ok: false, part, reason: 'conflict' };
    }

    let finalBytes = rawBytes;

    if (options.transformPart) {
      const transformed = options.transformPart(part, rawBytes, ct);

      if (transformed === null) {
        return { ok: false, part, reason: 'unreachable' };
      }
      finalBytes = transformed;
    }

    stagedParts.set(part, finalBytes);
    stagedContentTypes.set(part, ct);

    const relsPart = relationshipPartFor(part);
    const relsBytes = getEntryCaseInsensitive(sourceEntries, relsPart);

    if (relsBytes) {
      if (activePart(relsPart)) {
        return { ok: false, part: relsPart, reason: 'active-content' };
      }
      if (options.generatedParts?.has(relsPart.toLowerCase())) {
        return { ok: false, part: relsPart, reason: 'conflict' };
      }
      const relsCt = contentTypeFor(sourceContentTypes, relsPart);

      if (!relsCt) {
        return {
          ok: false,
          part: relsPart,
          reason: options.missingContentTypeReason,
        };
      }
      stagedParts.set(relsPart, relsBytes);
      stagedContentTypes.set(relsPart, relsCt);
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
      if (!rel.targetPart) {
        return { ok: false, part, reason: 'unreachable' };
      }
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

  const relsDoc =
    options?.docRelsDoc ??
    (() => {
      const bytes = entries.get('word/_rels/document.xml.rels');

      return bytes ? parseXmlTree(decodeXml(bytes)) : null;
    })();

  if (relsDoc) {
    const hasReviewRel = xmlElements(relsDoc).some(
      (element) =>
        element.local === 'Relationship' &&
        xmlGetAttribute(element, 'Target') === '../customXml/item1.xml'
    );

    if (!hasReviewRel) {
      const id = options?.usedDocRelIds
        ? nextRelationshipId(options.usedDocRelIds, 'rIdReview')
        : nextDocumentRelationshipId(relsDoc, 'rIdReview');

      appendRelationshipElement(relsDoc.root, {
        id,
        target: '../customXml/item1.xml',
        type: CUSTOM_XML_RELATIONSHIP,
      });
      entries.set(
        'word/_rels/document.xml.rels',
        encodeXml(serializeXmlTree(relsDoc, true))
      );
    }
  }

  if (options?.copiedContentTypes) {
    options.copiedContentTypes.set(
      'customXml/itemProps1.xml',
      CUSTOM_XML_PROPS_CONTENT_TYPE
    );
  } else {
    const ctBytes = entries.get('[Content_Types].xml');

    if (ctBytes) {
      const ctDoc = parseXmlTree(decodeXml(ctBytes));
      const hasOverride = xmlElements(ctDoc).some(
        (element) =>
          element.local === 'Override' &&
          xmlGetAttribute(element, 'PartName') === '/customXml/itemProps1.xml'
      );

      if (!hasOverride) {
        xmlAppendChild(
          ctDoc.root,
          xmlCreateElement('Override', ctDoc.root.uri, [
            xmlAttr('PartName', '/customXml/itemProps1.xml'),
            xmlAttr('ContentType', CUSTOM_XML_PROPS_CONTENT_TYPE),
          ])
        );
        entries.set(
          '[Content_Types].xml',
          encodeXml(serializeXmlTree(ctDoc, true))
        );
      }
    }
  }

  return true;
};

export type OmissionReason = Extract<
  DocxDiagnostic,
  { code: 'source-part-omitted' }
>['reason'];

export const createOmissionDiagnoser = (): Readonly<{
  diagnose: (part: string, reason: OmissionReason) => void;
  diagnostics: DocxDiagnostic[];
}> => {
  const diagnostics: DocxDiagnostic[] = [];
  const diagnosed = new Set<string>();

  return {
    diagnose: (part, reason) => {
      const key = `${reason}:${part}`;

      if (diagnosed.has(key)) return;
      diagnosed.add(key);
      diagnostics.push(omissionDiagnostic(part, reason));
    },
    diagnostics,
  };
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
  const queue: string[] = [];

  for (const rel of readRelationships(sourceEntries, sourceMainPart)) {
    if (rel.targetPart && matchesType(rel.type)) {
      queue.push(rel.targetPart);
    }
  }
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

export const buildPrunedContentTypesXml = (
  finalEntries: ReadonlyMap<string, Uint8Array>,
  generatedContentTypes: DocxContentTypeIndex,
  sourceContentTypes: DocxContentTypeIndex,
  copiedContentTypes: ReadonlyMap<string, string>
): Uint8Array => {
  const finalCtDoc: XmlDocument = {
    root: xmlCreateElement('Types', generatedContentTypes.document.root.uri, [
      xmlAttr(
        'xmlns',
        generatedContentTypes.document.root.uri,
        XMLNS_NAMESPACE
      ),
    ]),
  };
  const defaults = new Map<string, string>(generatedContentTypes.defaults);

  for (const part of finalEntries.keys()) {
    const dot = part.lastIndexOf('.');

    if (dot === -1) continue;
    const ext = part.slice(dot + 1).toLowerCase();

    if (!defaults.has(ext)) {
      const srcDef = sourceContentTypes.defaults.get(ext);

      if (srcDef && !activeClaim(srcDef)) defaults.set(ext, srcDef);
    }
  }
  for (const [ext, ct] of defaults) {
    xmlAppendChild(
      finalCtDoc.root,
      xmlCreateElement('Default', finalCtDoc.root.uri, [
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
    const dot = part.lastIndexOf('.');
    const ext = dot !== -1 ? part.slice(dot + 1).toLowerCase() : '';
    const defaultCt = ext ? defaults.get(ext) : undefined;

    if (overrideCt && overrideCt !== defaultCt) {
      xmlAppendChild(
        finalCtDoc.root,
        xmlCreateElement('Override', finalCtDoc.root.uri, [
          xmlAttr('PartName', `/${part}`),
          xmlAttr('ContentType', overrideCt),
        ])
      );
    }
  }

  return encodeXml(serializeXmlTree(finalCtDoc, true));
};
