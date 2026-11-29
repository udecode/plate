import {
  BlobReader,
  Uint8ArrayWriter,
  ZipReader,
  type Entry,
} from '@zip.js/zip.js';
import JSZip from 'jszip';
import { SaxesParser } from 'saxes';

import { throwIfDocxAborted } from './abort';
import { readRelationships } from './packageParts';
import { CONTENT_REVISIONS } from './reviewPart';
import {
  createDocxMarkupInspector,
  type DocxSourceViolation,
} from './sourceEligibility';
import type {
  DocxDiagnostic,
  DocxImportLimits,
  DocxSourceLocation,
} from './types';

export const DEFAULT_DOCX_IMPORT_LIMITS: DocxImportLimits = Object.freeze({
  maxComments: 5000,
  maxEntries: 1024,
  maxEntryBytes: 32 * 1024 * 1024,
  maxExpandedBytes: 128 * 1024 * 1024,
  maxInputBytes: 32 * 1024 * 1024,
  maxRelationships: 4096,
  maxRevisions: 2000,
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
): DocxImportLimits => {
  for (const [name, value] of Object.entries(overrides ?? {})) {
    if (!Number.isSafeInteger(value) || Number(value) <= 0) {
      throw new TypeError(`${name} must be a positive safe integer.`);
    }
  }

  return Object.freeze({ ...DEFAULT_DOCX_IMPORT_LIMITS, ...overrides });
};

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

const isXmlPart = (name: string) =>
  name === '[Content_Types].xml' ||
  name.endsWith('.xml') ||
  name.endsWith('.rels');

type DocxXmlDisposition = Readonly<{
  action: 'dropped' | 'replaced' | 'unwrapped';
  feature: string;
  lossy: boolean;
}>;

export type DocxXmlInventoryEntry = DocxXmlDisposition &
  Readonly<{ location: DocxSourceLocation }>;

const WORD_NAMESPACE =
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const STRICT_WORD_NAMESPACE =
  'http://purl.oclc.org/ooxml/wordprocessingml/main';
const OFFICE_DOCUMENT_RELATIONSHIPS = new Set([
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
  'http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument',
]);
const isWordNamespace = (uri: string) =>
  uri === WORD_NAMESPACE || uri === STRICT_WORD_NAMESPACE;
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
const VML_NAMESPACE = 'urn:schemas-microsoft-com:vml';
export const MAMMOTH_VML_ELEMENTS = new Set([
  'group',
  'rect',
  'roundrect',
  'shape',
  'textbox',
]);
// The import unwraps tracked insertions, deletions and moves before Mammoth
// reads the body.
export const MAMMOTH_WORD_CONTAINERS = new Set([
  ...CONTENT_REVISIONS,
  'body',
  'customXml',
  'document',
  'hyperlink',
  'object',
  'p',
  'pict',
  'r',
  'sdt',
  'sdtContent',
  'smartTag',
  'tbl',
  'tc',
  'tr',
  'txbxContent',
]);
const TEXT_BOX_KEPT: DocxXmlDisposition = Object.freeze({
  action: 'unwrapped',
  feature: 'text-box',
  lossy: true,
});
const TEXT_BOX_DROPPED: DocxXmlDisposition = Object.freeze({
  action: 'dropped',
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
  (uri === WORD_NAMESPACE ? isWordNamespace(frame.uri) : frame.uri === uri);

const isMammothVml = (frame: DocxXmlFrame) =>
  frame.uri === VML_NAMESPACE && MAMMOTH_VML_ELEMENTS.has(frame.local);

// Mammoth reads a text box only through VML elements it handles, up to a
// w:pict or w:object. It skips the whole subtree of an element it does not
// read, such as w:fldSimple or mc:Choice, reads mc:Fallback instead of
// mc:Choice, and reads only images under DrawingML wp:anchor and wp:inline.
const textBoxDisposition = (frames: readonly DocxXmlFrame[]) => {
  const host = frames.findLastIndex(
    (frame) =>
      isFrame(frame, WORD_NAMESPACE, 'pict') ||
      isFrame(frame, WORD_NAMESPACE, 'object')
  );

  return host !== -1 &&
    host < frames.length - 1 &&
    frames.every((frame, index) =>
      index > host
        ? isMammothVml(frame)
        : isMammothVml(frame) ||
          (isWordNamespace(frame.uri) &&
            MAMMOTH_WORD_CONTAINERS.has(frame.local)) ||
          isFrame(frame, MARKUP_COMPATIBILITY_NAMESPACE, 'AlternateContent') ||
          isFrame(frame, MARKUP_COMPATIBILITY_NAMESPACE, 'Fallback')
    )
    ? TEXT_BOX_KEPT
    : TEXT_BOX_DROPPED;
};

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

    if (main?.targetPart && entries.has(main.targetPart)) {
      return main.targetPart;
    }
  } catch {
    // Malformed _rels/.rels is reported when inspectXml validates all XML entries.
  }

  return 'word/document.xml';
};

const inspectXml = (
  source: Uint8Array,
  name: string,
  mainDocumentPart: string,
  limits: DocxImportLimits,
  counters: { relationships: number; xmlNodes: number },
  inventory: DocxXmlInventoryEntry[],
  roots: Map<string, DocxSourceLocation>,
  vocabulary: Map<string, DocxSourceViolation | null>
) => {
  let text: string;

  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(source);
  } catch {
    throw invalidPackage('DOCX contains XML that is not valid UTF-8.');
  }

  let depth = 0;
  let parseError: Error | undefined;
  const parser = new SaxesParser({ xmlns: true });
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
  parser.on('text', (value) => markup.text(value));
  parser.on('cdata', (value) => markup.text(value));
  parser.on('opentag', (tag) => {
    markup.open(tag);
    depth += 1;
    counters.xmlNodes += 1;
    const qName = tag.name;
    const startCodeUnit = Math.max(
      0,
      text.lastIndexOf('<', Math.max(0, parser.position - 1))
    );
    const mainDocument = name === mainDocumentPart;
    const disposition =
      mainDocument && isWordNamespace(tag.uri)
        ? tag.local === 'txbxContent'
          ? textBoxDisposition(frames)
          : MAIN_DOCUMENT_DISPOSITIONS.get(tag.local)
        : undefined;

    frames.push(
      Object.freeze({
        ...(mainDocument &&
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
    if (name.endsWith('.rels') && tag.local === 'Relationship') {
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
};

export type BoundedDocxPackage = Readonly<{
  entries: ReadonlyMap<string, Uint8Array>;
  /** Package-relative path of the main document resolved from `_rels/.rels`. */
  mainDocumentPart: string;
  source: Blob;
  xmlInventory: readonly DocxXmlInventoryEntry[];
  xmlRoots: ReadonlyMap<string, DocxSourceLocation>;
  /** First markup outside the passive source vocabulary per XML part, or null. */
  xmlVocabulary: ReadonlyMap<string, DocxSourceViolation | null>;
  toArrayBuffer: (
    replacements?: ReadonlyMap<string, string | Uint8Array>
  ) => Promise<ArrayBuffer>;
}>;

export const readBoundedDocxPackage = async (
  source: ArrayBuffer | Blob,
  limits: DocxImportLimits,
  signal?: AbortSignal,
  abortError?: () => unknown
): Promise<BoundedDocxPackage> => {
  const blob = source instanceof Blob ? source : new Blob([source]);

  if (blob.size > limits.maxInputBytes) {
    throw limitError('maxInputBytes', limits.maxInputBytes, blob.size);
  }
  throwIfDocxAborted(signal, abortError);
  const reader = new ZipReader(new BlobReader(blob), {
    checkCrc32: true,
    checkLocalDirectory: true,
    checkLocalFilename: true,
    checkOverlappingEntry: true,
    filenameValidation: 'strict',
    signal,
    strictness: 'strict',
    useWebWorkers: false,
  });

  try {
    const sourceEntries = await reader.getEntries({
      filenameValidation: 'strict',
      strictness: 'strict',
    });

    throwIfDocxAborted(signal, abortError);

    if (sourceEntries.length > limits.maxEntries) {
      throw limitError('maxEntries', limits.maxEntries, sourceEntries.length);
    }
    let declaredExpandedBytes = 0;

    for (const entry of sourceEntries) {
      throwIfDocxAborted(signal, abortError);
      assertSafePartName(entry);
      if (entry.directory) continue;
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
    let actualExpandedBytes = 0;

    for (const entry of sourceEntries) {
      if (entry.directory) continue;
      throwIfDocxAborted(signal, abortError);
      const value = await entry.getData(new Uint8ArrayWriter(), {
        checkCrc32: true,
        checkLocalDirectory: true,
        checkLocalFilename: true,
        checkOverlappingEntry: true,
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
        strictness: 'strict',
        useWebWorkers: false,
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

    const mainDocumentPart = resolveMainDocumentPart(entries);

    for (const [name, value] of entries) {
      if (isXmlPart(name)) {
        inspectXml(
          value,
          name,
          mainDocumentPart,
          limits,
          counters,
          inventory,
          roots,
          vocabulary
        );
      }
    }

    return Object.freeze({
      entries,
      mainDocumentPart,
      source: blob.slice(
        0,
        blob.size,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      ),
      xmlInventory: Object.freeze(inventory),
      xmlRoots: roots,
      xmlVocabulary: vocabulary,
      async toArrayBuffer(replacements = new Map()) {
        throwIfDocxAborted(signal, abortError);
        const zip = new JSZip();

        for (const [name, value] of entries) {
          zip.file(name, replacements.get(name) ?? value);
        }

        const result = await zip.generateAsync({
          compression: 'DEFLATE',
          compressionOptions: { level: 6 },
          type: 'arraybuffer',
        });

        throwIfDocxAborted(signal, abortError);

        return result;
      },
    });
  } catch (error) {
    if (signal?.aborted) throwIfDocxAborted(signal, abortError);
    if (error instanceof DocxPackageError) throw error;

    throw invalidPackage('DOCX package structure is invalid.');
  } finally {
    await reader.close().catch(() => undefined);
    throwIfDocxAborted(signal, abortError);
  }
};
