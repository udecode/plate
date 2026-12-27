import { findEntryKey, readRelationships } from './packageParts';
import type { DocxSourceViolation } from './sourceEligibility';
import { createDocxMarkupInspector } from './sourceMarkupInspector.internal';
import type {
  DocxDiagnostic,
  DocxImportLimits,
  DocxSourceLocation,
} from './types';
import { scanXml } from './xmlParser.internal';
import {
  isWordNamespace,
  RELATIONSHIPS_NAMESPACE,
  STRICT_RELATIONSHIPS_NAMESPACE,
  WORD_MAIN_NAMESPACE,
  xmlStartCodeUnit,
} from './xmlTree';

export class DocxPackageError extends Error {
  readonly diagnostic: Extract<DocxDiagnostic, { severity: 'error' }>;

  constructor(diagnostic: Extract<DocxDiagnostic, { severity: 'error' }>) {
    super(diagnostic.message);
    this.name = 'DocxPackageError';
    this.diagnostic = diagnostic;
  }
}

export const limitError = (
  limit: keyof DocxImportLimits,
  maximum: number,
  actual: number
) =>
  new DocxPackageError({
    actual,
    code: 'limit-exceeded',
    limit,
    maximum,
    message: `DOCX exceeds ${limit}.`,
    severity: 'error',
  });

export const invalidPackage = (message: string) =>
  new DocxPackageError({
    code: 'invalid-package',
    message,
    severity: 'error',
  });

export const isXmlPart = (name: string) => {
  const lower = name.toLowerCase();

  return (
    lower === '[content_types].xml' ||
    lower.endsWith('.xml') ||
    lower.endsWith('.rels')
  );
};

export const isXmlContentType = (contentType: string | undefined): boolean => {
  if (!contentType) return false;
  const base = contentType.split(';', 1)[0].trim().toLowerCase();

  return (
    base === 'application/xml' || base === 'text/xml' || base.endsWith('+xml')
  );
};

const XML_RELATIONSHIP_SUFFIXES = [
  '/relationships/officedocument',
  '/relationships/styles',
  '/relationships/numbering',
  '/relationships/comments',
  '/relationships/commentsextended',
  '/relationships/commentsextensible',
  '/relationships/commentsids',
  '/relationships/people',
  '/relationships/footnotes',
  '/relationships/endnotes',
  '/relationships/header',
  '/relationships/footer',
  '/relationships/customxml',
  '/relationships/settings',
  '/relationships/theme',
  '/relationships/fonttable',
  '/relationships/metadata/core-properties',
  '/relationships/extended-properties',
  '/relationships/custom-properties',
];

export const isXmlRelationshipType = (type: string): boolean => {
  const lower = type.toLowerCase();

  return XML_RELATIONSHIP_SUFFIXES.some((suffix) => lower.endsWith(suffix));
};

type DocxXmlDisposition = Readonly<{
  action: 'dropped' | 'replaced' | 'unwrapped';
  feature: string;
  lossy: boolean;
}>;

export type DocxXmlInventoryEntry = DocxXmlDisposition &
  Readonly<{ location: DocxSourceLocation }>;

const OFFICE_DOCUMENT_RELATIONSHIPS = new Set([
  `${RELATIONSHIPS_NAMESPACE}/officeDocument`,
  `${STRICT_RELATIONSHIPS_NAMESPACE}/officeDocument`,
]);

const MAIN_DOCUMENT_DISPOSITIONS = new Map<string, DocxXmlDisposition>([
  [
    'altChunk',
    Object.freeze({ action: 'dropped', feature: 'alt-chunk', lossy: true }),
  ],
  [
    'customXml',
    Object.freeze({ action: 'unwrapped', feature: 'custom-xml', lossy: false }),
  ],
  [
    'fldSimple',
    Object.freeze({ action: 'replaced', feature: 'field', lossy: true }),
  ],
  [
    'instrText',
    Object.freeze({
      action: 'replaced',
      feature: 'field-instruction',
      lossy: true,
    }),
  ],
  [
    'object',
    Object.freeze({
      action: 'replaced',
      feature: 'embedded-object',
      lossy: true,
    }),
  ],
  [
    'sdt',
    Object.freeze({
      action: 'unwrapped',
      feature: 'structured-document-tag',
      lossy: false,
    }),
  ],
  [
    'smartTag',
    Object.freeze({ action: 'unwrapped', feature: 'smart-tag', lossy: false }),
  ],
]);

const MARKUP_COMPATIBILITY_NAMESPACE =
  'http://schemas.openxmlformats.org/markup-compatibility/2006';

const TEXT_BOX_KEPT: DocxXmlDisposition = Object.freeze({
  action: 'unwrapped',
  feature: 'text-box',
  lossy: true,
});

type DocxXmlFrame = Readonly<{
  alternate?: { fallbackBox: boolean; pending: DocxXmlInventoryEntry[] };
  disposition?: DocxXmlDisposition;
  local: string;
  qName: string;
  root: boolean;
  startCodeUnit: number;
  uri: string;
}>;

const isFrame = (
  frame: DocxXmlFrame | undefined,
  uri: string,
  local: string
): frame is DocxXmlFrame =>
  frame !== undefined &&
  frame.local === local &&
  (uri === WORD_MAIN_NAMESPACE
    ? isWordNamespace(frame.uri)
    : frame.uri === uri);

// mc:Choice and mc:Fallback are alternatives for the same content, so a Word
// text box and its VML fallback are one box.
const recordTextBox = (
  frames: readonly DocxXmlFrame[],
  entry: DocxXmlInventoryEntry,
  inventory: DocxXmlInventoryEntry[]
) => {
  const choice = frames.findIndex((frame) =>
    isFrame(frame, MARKUP_COMPATIBILITY_NAMESPACE, 'Choice')
  );

  const pending =
    choice > 0 ? frames[choice - 1]?.alternate?.pending : undefined;

  if (pending) {
    pending.push(entry);

    return;
  }
  inventory.push(entry);
  frames.forEach((frame, index) => {
    if (isFrame(frame, MARKUP_COMPATIBILITY_NAMESPACE, 'Fallback')) {
      const alternate = frames[index - 1]?.alternate;

      if (alternate) alternate.fallbackBox = true;
    }
  });
};

export const resolveMainDocumentPart = (
  entries: ReadonlyMap<string, Uint8Array>
): string => {
  try {
    const rootRelationships = readRelationships(entries, '');
    const main = rootRelationships.find(
      (rel) =>
        !rel.external &&
        rel.targetPart &&
        OFFICE_DOCUMENT_RELATIONSHIPS.has(rel.type)
    );

    if (main?.targetPart) {
      const found = findEntryKey(entries, main.targetPart);
      if (found) return found;
    }
  } catch {
    // Malformed _rels/.rels is reported when inspectXml validates all XML entries.
  }

  return findEntryKey(entries, 'word/document.xml') ?? 'word/document.xml';
};

export const inspectXml = (
  source: Uint8Array,
  name: string,
  mainDocumentPart: string,
  limits: DocxImportLimits,
  counters: { relationships: number; xmlNodes: number },
  inventory: DocxXmlInventoryEntry[],
  roots: Map<string, DocxSourceLocation>,
  vocabulary: Map<string, DocxSourceViolation | null>,
  nonHyperlinkRelIds: Map<string, ReadonlySet<string>>
) => {
  let text: string;

  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(source);
  } catch {
    throw invalidPackage('DOCX contains XML that is not valid UTF-8.');
  }

  let depth = 0;
  let parseError: Error | undefined;

  const markup = createDocxMarkupInspector(name);
  const frames: DocxXmlFrame[] = [];

  try {
    scanXml(text, {
      doctype: () => {
        parseError = invalidPackage(
          'DOCX XML must not contain a document type declaration.'
        );
      },
      processinginstruction: () => markup.processingInstruction(),
      comment: () => markup.comment(),
      text: (value) => markup.text(value),
      cdata: (value) => markup.text(value),
      opentag: (tag, position) => {
        markup.open(tag);
        depth += 1;
        counters.xmlNodes += 1;
        const qName = tag.name;
        const startCodeUnit = xmlStartCodeUnit(text, position);
        const storyPart =
          name === mainDocumentPart ||
          (frames.length > 0 &&
            isWordNamespace(frames[0].uri) &&
            (frames[0].local === 'footnotes' ||
              frames[0].local === 'comments' ||
              frames[0].local === 'hdr' ||
              frames[0].local === 'ftr'));
        const disposition =
          storyPart && isWordNamespace(tag.uri)
            ? tag.local === 'txbxContent'
              ? TEXT_BOX_KEPT
              : MAIN_DOCUMENT_DISPOSITIONS.get(tag.local)
            : undefined;

        frames.push(
          Object.freeze({
            ...(storyPart &&
            tag.uri === MARKUP_COMPATIBILITY_NAMESPACE &&
            tag.local === 'AlternateContent'
              ? { alternate: { fallbackBox: false, pending: [] } }
              : {}),
            ...(disposition ? { disposition } : {}),
            local: tag.local,
            qName,
            root: depth === 1,
            startCodeUnit,
            uri: tag.uri,
          })
        );

        if (depth > limits.maxXmlDepth) {
          parseError = limitError('maxXmlDepth', limits.maxXmlDepth, depth);
        }
        if (counters.xmlNodes > limits.maxXmlNodes) {
          parseError = limitError(
            'maxXmlNodes',
            limits.maxXmlNodes,
            counters.xmlNodes
          );
        }
        if (
          name.toLowerCase().endsWith('.rels') &&
          tag.local === 'Relationship'
        ) {
          counters.relationships += 1;

          if (counters.relationships > limits.maxRelationships) {
            parseError = limitError(
              'maxRelationships',
              limits.maxRelationships,
              counters.relationships
            );
          }
        }
      },
      closetag: (tag, position) => {
        markup.close(tag);
        const frame = frames.pop();

        if (frame) {
          const location = Object.freeze({
            endCodeUnit: position,
            part: name,
            qName: frame.qName,
            startCodeUnit: frame.startCodeUnit,
          });

          if (frame.root) roots.set(name, location);
          if (frame.disposition) {
            const entry = Object.freeze({ ...frame.disposition, location });

            if (frame.disposition.feature === 'text-box') {
              recordTextBox(frames, entry, inventory);
            } else {
              inventory.push(entry);
            }
          }
          if (frame.alternate && !frame.alternate.fallbackBox) {
            inventory.push(...frame.alternate.pending);
          }
        }
        depth -= 1;
      },
    });
  } catch {
    parseError ??= invalidPackage(`DOCX contains malformed XML in ${name}.`);
  }
  if (parseError) throw parseError;
  vocabulary.set(name, markup.finish());
  const nonHyperlinkIds = markup.nonHyperlinkRelIds();

  if (nonHyperlinkIds.size > 0) {
    nonHyperlinkRelIds.set(name, nonHyperlinkIds);
  }
};
