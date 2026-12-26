import { throwIfDocxAborted } from './abort';
import {
  contentTypeFor,
  findEntryKey,
  readContentTypes,
  readRelationships,
  relationshipPartFor,
} from './packageParts';
import { resolvePositiveIntegerLimits } from './plateAdapter.internal';
import {
  createDocxMarkupInspector,
  type DocxSourceViolation,
} from './sourceEligibility';
import type {
  DocxDiagnostic,
  DocxImportLimits,
  DocxSourceLocation,
} from './types';
import { XmlStreamParser as SaxesParser } from './xmlParser.internal';
import {
  isWordNamespace,
  WORD_MAIN_NAMESPACE,
  xmlStartCodeUnit,
} from './xmlTree';
import {
  parseStrictZipArchive,
  type StrictZipEntry as Entry,
  writeDeflateZipBlob,
} from './zipCodec.internal';

const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export const writeDocxPackage = async (
  entries: ReadonlyMap<string, Uint8Array | string>,
  options?: Readonly<{ lastModDate?: Date; signal?: AbortSignal }>
): Promise<Blob> =>
  writeDeflateZipBlob(entries, {
    lastModDate: options?.lastModDate ?? new Date(),
    mimeType: DOCX_MIME,
    signal: options?.signal,
  });

export const readRawZipEntries = async (
  source: Blob,
  signal?: AbortSignal
): Promise<Map<string, Uint8Array>> => {
  throwIfDocxAborted(signal);
  const rawBytes = new Uint8Array(await source.arrayBuffer());
  throwIfDocxAborted(signal);
  const archive = parseStrictZipArchive(rawBytes, { strict: false });
  const map = new Map<string, Uint8Array>();
  let totalExpanded = 0;

  for (const entry of archive.entries) {
    if (entry.directory) continue;
    throwIfDocxAborted(signal);
    const data = await entry.getData({
      maxEntryBytes: DEFAULT_DOCX_IMPORT_LIMITS.maxEntryBytes,
      onprogress: (bytes) => {
        if (
          totalExpanded + bytes >
          DEFAULT_DOCX_IMPORT_LIMITS.maxExpandedBytes
        ) {
          throw limitError(
            'maxExpandedBytes',
            DEFAULT_DOCX_IMPORT_LIMITS.maxExpandedBytes,
            totalExpanded + bytes
          );
        }
      },
      signal,
    });
    totalExpanded += data.byteLength;
    map.set(entry.filename, data);
  }

  return map;
};

export const DEFAULT_DOCX_IMPORT_LIMITS: DocxImportLimits = Object.freeze({
  maxComments: 5000,
  maxEntries: 1024,
  maxEntryBytes: 32 * 1024 * 1024,
  maxExpandedBytes: 128 * 1024 * 1024,
  maxImageBytes: 5 * 1024 * 1024,
  maxInputBytes: 32 * 1024 * 1024,
  maxRelationships: 4096,
  maxRevisions: 2000,
  maxTotalImageBytes: 20 * 1024 * 1024,
  maxXmlDepth: 128,
  maxXmlNodes: 500_000,
});

export class DocxPackageError extends Error {
  readonly diagnostic: Extract<DocxDiagnostic, { severity: 'error' }>;

  constructor(diagnostic: Extract<DocxDiagnostic, { severity: 'error' }>) {
    super(diagnostic.message);
    this.name = 'DocxPackageError';
    this.diagnostic = diagnostic;
  }
}

export const resolveDocxImportLimits = (
  overrides: Partial<DocxImportLimits> | undefined
): DocxImportLimits =>
  resolvePositiveIntegerLimits(DEFAULT_DOCX_IMPORT_LIMITS, overrides, {
    invalidLimit: (name) => `${name} must be a positive safe integer.`,
    notObject: 'DOCX import limits must be an object.',
  });

const limitError = (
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

const invalidPackage = (message: string) =>
  new DocxPackageError({
    code: 'invalid-package',
    message,
    severity: 'error',
  });

const assertSafePartName = (entry: Entry) => {
  const filename = entry.directory
    ? entry.filename.slice(0, -1)
    : entry.filename;

  if (
    !filename ||
    filename.includes('\\') ||
    filename.includes('\0') ||
    filename.startsWith('/') ||
    /^[A-Za-z]:/.test(filename) ||
    filename
      .split('/')
      .some((part) => part === '' || part === '.' || part === '..')
  ) {
    throw invalidPackage('DOCX contains an unsafe package part name.');
  }
};

const isXmlPart = (name: string) => {
  const lower = name.toLowerCase();

  return (
    lower === '[content_types].xml' ||
    lower.endsWith('.xml') ||
    lower.endsWith('.rels')
  );
};

const isXmlContentType = (contentType: string | undefined): boolean => {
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

const isXmlRelationshipType = (type: string): boolean => {
  const lower = type.toLowerCase();

  return XML_RELATIONSHIP_SUFFIXES.some((suffix) => lower.endsWith(suffix));
};

type DocxXmlDisposition = Readonly<{
  action: 'dropped' | 'replaced' | 'unwrapped';
  feature: string;
  lossy: boolean;
}>;

type DocxXmlInventoryEntry = DocxXmlDisposition &
  Readonly<{ location: DocxSourceLocation }>;

const OFFICE_DOCUMENT_RELATIONSHIPS = new Set([
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
  'http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument',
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

const resolveMainDocumentPart = (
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

const inspectXml = (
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
  const parser = new SaxesParser();
  const markup = createDocxMarkupInspector(name);
  const frames: DocxXmlFrame[] = [];

  parser.on('doctype', () => {
    parseError = invalidPackage(
      'DOCX XML must not contain a document type declaration.'
    );
  });
  parser.on('error', () => {
    parseError ??= invalidPackage(`DOCX contains malformed XML in ${name}.`);
  });
  parser.on('processinginstruction', () => markup.processingInstruction());
  parser.on('comment', () => markup.comment());
  parser.on('text', (value) => markup.text(value));
  parser.on('cdata', (value) => markup.text(value));
  parser.on('opentag', (tag) => {
    markup.open(tag);
    depth += 1;
    counters.xmlNodes += 1;
    const qName = tag.name;
    const startCodeUnit = xmlStartCodeUnit(text, parser.position);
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
    if (name.toLowerCase().endsWith('.rels') && tag.local === 'Relationship') {
      counters.relationships += 1;

      if (counters.relationships > limits.maxRelationships) {
        parseError = limitError(
          'maxRelationships',
          limits.maxRelationships,
          counters.relationships
        );
      }
    }
  });
  parser.on('closetag', (tag) => {
    markup.close(tag);
    const frame = frames.pop();

    if (frame) {
      const location = Object.freeze({
        endCodeUnit: parser.position,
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
  });

  try {
    parser.write(text).close();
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

export type BoundedDocxPackage = Readonly<{
  entries: ReadonlyMap<string, Uint8Array>;
  /** True when the ZIP container has archive/entry comments, non-standard extra fields, warnings, digital signatures, or unreferenced byte gaps. */
  hasUninspectedZipMetadata: boolean;
  /** Package-relative path of the main document resolved from `_rels/.rels`. */
  mainDocumentPart: string;
  source: Blob;
  xmlInventory: readonly DocxXmlInventoryEntry[];
  /** Relationship IDs referenced by non-hyperlink XML elements per XML part. */
  xmlNonHyperlinkRelIds: ReadonlyMap<string, ReadonlySet<string>>;
  xmlRoots: ReadonlyMap<string, DocxSourceLocation>;
  /** First markup outside the passive source vocabulary per XML part, or null. */
  xmlVocabulary: ReadonlyMap<string, DocxSourceViolation | null>;
}>;

export const readBoundedDocxPackage = async (
  source: ArrayBuffer | Blob | Uint8Array,
  limits: DocxImportLimits,
  signal?: AbortSignal,
  abortError?: () => unknown
): Promise<BoundedDocxPackage> => {
  const blob =
    source instanceof Blob
      ? source
      : source instanceof Uint8Array
        ? new Blob([new Uint8Array(source)])
        : new Blob([source]);

  if (blob.size > limits.maxInputBytes) {
    throw limitError('maxInputBytes', limits.maxInputBytes, blob.size);
  }
  throwIfDocxAborted(signal, abortError);
  const rawBytes = new Uint8Array(await blob.arrayBuffer());

  throwIfDocxAborted(signal, abortError);

  try {
    const archive = parseStrictZipArchive(rawBytes, { strict: true });
    const sourceEntries = archive.entries;

    throwIfDocxAborted(signal, abortError);

    if (sourceEntries.length > limits.maxEntries) {
      throw limitError('maxEntries', limits.maxEntries, sourceEntries.length);
    }
    let { hasUninspectedZipMetadata } = archive;
    let declaredExpandedBytes = 0;
    const seenPartNames = new Set<string>();

    for (const entry of sourceEntries) {
      throwIfDocxAborted(signal, abortError);
      assertSafePartName(entry);
      if (entry.comment.length > 0) {
        hasUninspectedZipMetadata = true;
      }
      if (entry.directory) continue;
      const normalizedPartKey = entry.filename.toLowerCase();

      if (seenPartNames.has(normalizedPartKey)) {
        throw invalidPackage('DOCX contains duplicate package part names.');
      }
      seenPartNames.add(normalizedPartKey);
      if (entry.encrypted || entry.symlink) {
        throw invalidPackage(
          'DOCX contains an encrypted or linked package part.'
        );
      }
      if (![0, 8].includes(entry.compressionMethod)) {
        throw invalidPackage(
          'DOCX uses an unsupported package compression method.'
        );
      }
      if (
        !Number.isSafeInteger(entry.compressedSize) ||
        entry.compressedSize < 0 ||
        !Number.isSafeInteger(entry.uncompressedSize) ||
        entry.uncompressedSize < 0
      ) {
        throw invalidPackage('DOCX contains an invalid package part size.');
      }
      if (
        entry.compressionMethod === 0 &&
        entry.compressedSize !== entry.uncompressedSize
      ) {
        throw invalidPackage('DOCX stored package part sizes do not match.');
      }
      if (entry.uncompressedSize > limits.maxEntryBytes) {
        throw limitError(
          'maxEntryBytes',
          limits.maxEntryBytes,
          entry.uncompressedSize
        );
      }
      declaredExpandedBytes += entry.uncompressedSize;
      if (declaredExpandedBytes > limits.maxExpandedBytes) {
        throw limitError(
          'maxExpandedBytes',
          limits.maxExpandedBytes,
          declaredExpandedBytes
        );
      }
    }

    const entries = new Map<string, Uint8Array>();
    const counters = { relationships: 0, xmlNodes: 0 };
    const inventory: DocxXmlInventoryEntry[] = [];
    const roots = new Map<string, DocxSourceLocation>();
    const vocabulary = new Map<string, DocxSourceViolation | null>();
    const nonHyperlinkRelIds = new Map<string, ReadonlySet<string>>();
    let actualExpandedBytes = 0;

    for (const entry of sourceEntries) {
      if (entry.directory) continue;
      throwIfDocxAborted(signal, abortError);
      const value = await entry.getData({
        maxEntryBytes: limits.maxEntryBytes,
        onprogress(index) {
          if (index > limits.maxEntryBytes) {
            throw limitError('maxEntryBytes', limits.maxEntryBytes, index);
          }
          if (actualExpandedBytes + index > limits.maxExpandedBytes) {
            throw limitError(
              'maxExpandedBytes',
              limits.maxExpandedBytes,
              actualExpandedBytes + index
            );
          }
        },
        signal,
      });

      throwIfDocxAborted(signal, abortError);

      if (value.byteLength !== entry.uncompressedSize) {
        throw invalidPackage('DOCX package part size does not match metadata.');
      }

      actualExpandedBytes += value.byteLength;
      if (actualExpandedBytes > limits.maxExpandedBytes) {
        throw limitError(
          'maxExpandedBytes',
          limits.maxExpandedBytes,
          actualExpandedBytes
        );
      }
      entries.set(entry.filename, value);
    }

    const inspectedParts = new Set<string>();
    const inspectPart = (
      name: string,
      value: Uint8Array,
      mainPart: string
    ): void => {
      if (inspectedParts.has(name)) return;
      inspectedParts.add(name);
      inspectXml(
        value,
        name,
        mainPart,
        limits,
        counters,
        inventory,
        roots,
        vocabulary,
        nonHyperlinkRelIds
      );
    };

    // Inspect [Content_Types].xml and _rels/.rels before parsing them so
    // malformed or over-deep bootstrap XML cannot bypass inspectXml limits.
    let contentTypesEntry: Uint8Array | undefined;

    for (const [name, value] of entries) {
      const lower = name.toLowerCase();

      if (lower === '[content_types].xml') {
        contentTypesEntry = value;
        inspectPart(name, value, '');
      } else if (lower === '_rels/.rels') {
        inspectPart(name, value, '');
      }
    }

    let contentTypes: ReturnType<typeof readContentTypes> | undefined;

    if (contentTypesEntry) {
      try {
        contentTypes = readContentTypes(contentTypesEntry);
      } catch {
        // Malformed [Content_Types].xml is already caught by inspectXml above.
      }
    }

    const mainDocumentPart = resolveMainDocumentPart(entries);
    const opcXmlParts = new Set<string>([mainDocumentPart]);
    const collectOpcXmlTargets = (owner: string) => {
      try {
        for (const rel of readRelationships(entries, owner)) {
          if (
            !rel.external &&
            rel.targetPart &&
            isXmlRelationshipType(rel.type)
          ) {
            const found = findEntryKey(entries, rel.targetPart);
            if (found) opcXmlParts.add(found);
          }
        }
      } catch {
        // Malformed relationship XML is reported by inspectXml below.
      }
    };

    collectOpcXmlTargets('');
    const mainRelsPart = findEntryKey(
      entries,
      relationshipPartFor(mainDocumentPart)
    );
    const mainRelsEntry = mainRelsPart ? entries.get(mainRelsPart) : undefined;

    if (mainRelsPart && mainRelsEntry) {
      inspectPart(mainRelsPart, mainRelsEntry, mainDocumentPart);
      collectOpcXmlTargets(mainDocumentPart);
    }

    for (const [name, value] of entries) {
      if (
        isXmlPart(name) ||
        opcXmlParts.has(name) ||
        (contentTypes && isXmlContentType(contentTypeFor(contentTypes, name)))
      ) {
        inspectPart(name, value, mainDocumentPart);
      }
    }

    return Object.freeze({
      entries,
      hasUninspectedZipMetadata,
      mainDocumentPart,
      source: blob.slice(
        0,
        blob.size,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      ),
      xmlInventory: Object.freeze(inventory),
      xmlNonHyperlinkRelIds: nonHyperlinkRelIds,
      xmlRoots: roots,
      xmlVocabulary: vocabulary,
    });
  } catch (error) {
    if (signal?.aborted) throwIfDocxAborted(signal, abortError);
    if (error instanceof DocxPackageError) throw error;

    throw invalidPackage('DOCX package structure is invalid.');
  } finally {
    throwIfDocxAborted(signal, abortError);
  }
};
