import {
  BlobReader,
  BlobWriter,
  TextReader,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipReader,
  ZipWriter,
  type Entry,
} from '@zip.js/zip.js';
import { SaxesParser } from 'saxes';

import { resolvePositiveIntegerLimits } from '../../internal/plugin/conversionLaws';
import { throwIfDocxAborted } from './abort';
import {
  contentTypeFor,
  readContentTypes,
  readRelationships,
} from './packageParts';
import {
  createDocxMarkupInspector,
  type DocxSourceViolation,
} from './sourceEligibility';
import type {
  DocxDiagnostic,
  DocxImportLimits,
  DocxSourceLocation,
} from './types';
import {
  isWordNamespace,
  WORD_MAIN_NAMESPACE,
  xmlStartCodeUnit,
} from './xmlTree';

const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const computeCrc32 = (bytes: Uint8Array): number => {
  let crc = 0xff_ff_ff_ff;

  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xed_b8_83_20 : 0);
    }
  }

  return (crc ^ 0xff_ff_ff_ff) >>> 0;
};

const isValidZipExtraField = (
  headerId: number,
  bytes: Uint8Array,
  view: DataView,
  dataOffset: number,
  dataSize: number,
  rawNameBytes: Uint8Array,
  isCentral: boolean,
  hasZip64Sentinel: boolean
): boolean => {
  switch (headerId) {
    case 0x00_01: {
      if (!hasZip64Sentinel) return false;

      return dataSize <= 28 && (dataSize % 8 === 0 || dataSize % 8 === 4);
    }
    case 0x00_0a: {
      return (
        dataSize === 32 &&
        view.getUint32(dataOffset, true) === 0 &&
        view.getUint16(dataOffset + 4, true) === 0x00_01 &&
        view.getUint16(dataOffset + 6, true) === 24
      );
    }
    case 0x54_55: {
      if (dataSize < 1 || dataSize > 13) return false;
      const flags = bytes[dataOffset];

      if ((flags & ~0x07) !== 0) return false;
      if (isCentral) return dataSize === 1 || dataSize === 5;
      if ((dataSize - 1) % 4 !== 0) return false;
      const flagBits = (flags & 1) + ((flags >> 1) & 1) + ((flags >> 2) & 1);

      return (dataSize - 1) / 4 <= flagBits;
    }
    case 0x70_75: {
      if (dataSize < 5 || bytes[dataOffset] !== 1) return false;
      const expectedCrc = view.getUint32(dataOffset + 1, true);

      if (expectedCrc !== computeCrc32(rawNameBytes)) return false;
      const unicodeBytes = bytes.subarray(
        dataOffset + 5,
        dataOffset + dataSize
      );

      if (unicodeBytes.length !== rawNameBytes.length) return false;
      for (let i = 0; i < unicodeBytes.length; i += 1) {
        if (unicodeBytes[i] !== rawNameBytes[i]) return false;
      }

      return true;
    }
    case 0x78_75: {
      if (dataSize < 3 || bytes[dataOffset] !== 1) return false;
      const uidSize = bytes[dataOffset + 1];

      if (uidSize > 8 || 2 + uidSize >= dataSize) return false;
      const gidSize = bytes[dataOffset + 2 + uidSize];

      return gidSize <= 8 && 3 + uidSize + gidSize === dataSize;
    }
    case 0xa2_20: {
      if (isCentral || dataSize < 4) return false;
      const signature = view.getUint16(dataOffset, true);
      const padVal = view.getUint16(dataOffset + 2, true);
      const padBytes = dataSize - 4;

      if (
        signature !== 0xa0_28 ||
        (padVal !== 0x00_00 && padVal !== padBytes)
      ) {
        return false;
      }
      for (let i = 4; i < dataSize; i += 1) {
        if (bytes[dataOffset + i] !== 0) return false;
      }

      return true;
    }
    default: {
      return false;
    }
  }
};

const hasDisallowedExtraFields = (
  bytes: Uint8Array,
  start: number,
  length: number,
  rawNameBytes: Uint8Array,
  isCentral: boolean,
  hasZip64Sentinel: boolean
): boolean => {
  const end = start + length;

  if (end > bytes.byteLength) return true;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = start;

  while (offset < end) {
    if (offset + 4 > end) return true;
    const headerId = view.getUint16(offset, true);
    const dataSize = view.getUint16(offset + 2, true);

    offset += 4;
    if (offset + dataSize > end) return true;
    if (
      !isValidZipExtraField(
        headerId,
        bytes,
        view,
        offset,
        dataSize,
        rawNameBytes,
        isCentral,
        hasZip64Sentinel
      )
    ) {
      return true;
    }
    offset += dataSize;
  }

  return false;
};

const inspectRawZipMetadata = (bytes: Uint8Array): boolean => {
  const len = bytes.byteLength;

  if (len < 22) return true;
  const view = new DataView(bytes.buffer, bytes.byteOffset, len);

  // Locate EOCD (0x06054b50) scanning backward from end (max comment 65535).
  const minEocd = Math.max(0, len - 22 - 65_535);
  let eocdOffset = -1;

  for (let pos = len - 22; pos >= minEocd; pos -= 1) {
    if (view.getUint32(pos, true) === 0x06_05_4b_50) {
      const commentLen = view.getUint16(pos + 20, true);

      if (pos + 22 + commentLen === len) {
        eocdOffset = pos;
        break;
      }
    }
  }
  if (eocdOffset < 0) return true;
  if (view.getUint16(eocdOffset + 20, true) !== 0) return true;

  let cdSize = view.getUint32(eocdOffset + 12, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);
  let cdEndExpected = eocdOffset;

  // Handle ZIP64 EOCD Locator (20 bytes right before EOCD) + ZIP64 EOCD.
  if (
    eocdOffset >= 20 &&
    view.getUint32(eocdOffset - 20, true) === 0x07_06_4b_50
  ) {
    const zip64Offset = Number(view.getBigUint64(eocdOffset - 12, true));

    if (
      !Number.isSafeInteger(zip64Offset) ||
      zip64Offset < 0 ||
      zip64Offset + 56 > eocdOffset - 20 ||
      view.getUint32(zip64Offset, true) !== 0x06_06_4b_50
    ) {
      return true;
    }
    const zip64RecordSize = Number(view.getBigUint64(zip64Offset + 4, true));

    if (zip64Offset + 12 + zip64RecordSize !== eocdOffset - 20) return true;
    cdSize = Number(view.getBigUint64(zip64Offset + 40, true));
    cdOffset = Number(view.getBigUint64(zip64Offset + 48, true));
    cdEndExpected = zip64Offset;
  }

  if (
    !Number.isSafeInteger(cdOffset) ||
    !Number.isSafeInteger(cdSize) ||
    cdOffset < 0 ||
    cdSize < 0 ||
    cdOffset + cdSize !== cdEndExpected
  ) {
    return true;
  }

  // Walk central directory records and collect local header offsets, CRC & sizes.
  const cdEntries: Array<{
    compressedSize: number;
    crc32: number;
    flags: number;
    localOffset: number;
    uncompressedSize: number;
  }> = [];
  let cdPos = cdOffset;

  while (cdPos < cdEndExpected) {
    if (cdPos + 46 > cdEndExpected) return true;
    if (view.getUint32(cdPos, true) !== 0x02_01_4b_50) return true;
    const flags = view.getUint16(cdPos + 8, true);
    const crc32 = view.getUint32(cdPos + 16, true);
    let compressedSize = view.getUint32(cdPos + 20, true);
    let uncompressedSize = view.getUint32(cdPos + 24, true);
    const nameLen = view.getUint16(cdPos + 28, true);
    const extraLen = view.getUint16(cdPos + 30, true);
    const commentLen = view.getUint16(cdPos + 32, true);
    let localOffset = view.getUint32(cdPos + 42, true);

    if (commentLen !== 0) return true;
    const extraStart = cdPos + 46 + nameLen;
    const rawNameBytes = bytes.subarray(cdPos + 46, extraStart);
    const hasCdZip64Sentinel =
      compressedSize === 0xff_ff_ff_ff ||
      localOffset === 0xff_ff_ff_ff ||
      uncompressedSize === 0xff_ff_ff_ff ||
      view.getUint16(cdPos + 34, true) === 0xff_ff;

    if (extraStart + extraLen > cdEndExpected) return true;
    if (
      hasDisallowedExtraFields(
        bytes,
        extraStart,
        extraLen,
        rawNameBytes,
        true,
        hasCdZip64Sentinel
      )
    ) {
      return true;
    }

    // Resolve ZIP64 sizes/offset if sentinel 0xffffffff is used.
    if (
      compressedSize === 0xff_ff_ff_ff ||
      localOffset === 0xff_ff_ff_ff ||
      uncompressedSize === 0xff_ff_ff_ff
    ) {
      let ex = extraStart;
      const exEnd = extraStart + extraLen;

      while (ex + 4 <= exEnd) {
        const id = view.getUint16(ex, true);
        const sz = view.getUint16(ex + 2, true);

        ex += 4;
        if (id === 0x00_01) {
          let z = ex;

          if (uncompressedSize === 0xff_ff_ff_ff) {
            if (z + 8 > ex + sz) return true;
            uncompressedSize = Number(view.getBigUint64(z, true));
            z += 8;
          }
          if (compressedSize === 0xff_ff_ff_ff) {
            if (z + 8 > ex + sz) return true;
            compressedSize = Number(view.getBigUint64(z, true));
            z += 8;
          }
          if (localOffset === 0xff_ff_ff_ff) {
            if (z + 8 > ex + sz) return true;
            localOffset = Number(view.getBigUint64(z, true));
          }
          break;
        }
        ex += sz;
      }
    }

    cdEntries.push({
      compressedSize,
      crc32,
      flags,
      localOffset,
      uncompressedSize,
    });
    cdPos = extraStart + extraLen + commentLen;
  }

  if (cdPos !== cdEndExpected) return true;

  // Verify contiguous local file records from offset 0 to cdOffset with zero gaps.
  cdEntries.sort((a, b) => a.localOffset - b.localOffset);
  let expectedOffset = 0;

  for (const entry of cdEntries) {
    if (entry.localOffset !== expectedOffset) return true;
    if (expectedOffset + 30 > cdOffset) return true;
    if (view.getUint32(expectedOffset, true) !== 0x04_03_4b_50) return true;
    const nameLen = view.getUint16(expectedOffset + 26, true);
    const extraLen = view.getUint16(expectedOffset + 28, true);
    const extraStart = expectedOffset + 30 + nameLen;
    const rawLocalNameBytes = bytes.subarray(expectedOffset + 30, extraStart);
    const hasLocalZip64Sentinel =
      view.getUint32(expectedOffset + 18, true) === 0xff_ff_ff_ff ||
      view.getUint32(expectedOffset + 22, true) === 0xff_ff_ff_ff;

    if (extraStart + extraLen > cdOffset) return true;
    if (
      hasDisallowedExtraFields(
        bytes,
        extraStart,
        extraLen,
        rawLocalNameBytes,
        false,
        hasLocalZip64Sentinel
      )
    ) {
      return true;
    }

    let nextOffset = extraStart + extraLen + entry.compressedSize;

    // Validate bit-3 (0x0008) data descriptor against Central Directory fields.
    if ((entry.flags & 0x00_08) !== 0) {
      const hasZip64 =
        entry.compressedSize >= 0xff_ff_ff_ff ||
        entry.uncompressedSize >= 0xff_ff_ff_ff;
      const descriptorBodySize = hasZip64 ? 20 : 12;
      const hasSig =
        nextOffset + 4 <= cdOffset &&
        view.getUint32(nextOffset, true) === 0x08_07_4b_50;
      const descStart = hasSig ? nextOffset + 4 : nextOffset;

      if (descStart + descriptorBodySize > cdOffset) return true;
      const descCrc = view.getUint32(descStart, true);
      const descComp = hasZip64
        ? Number(view.getBigUint64(descStart + 4, true))
        : view.getUint32(descStart + 4, true);
      const descUncomp = hasZip64
        ? Number(view.getBigUint64(descStart + 12, true))
        : view.getUint32(descStart + 8, true);

      if (
        descCrc !== entry.crc32 ||
        descComp !== entry.compressedSize ||
        descUncomp !== entry.uncompressedSize
      ) {
        return true;
      }
      nextOffset = descStart + descriptorBodySize;
    }

    if (nextOffset > cdOffset) return true;
    expectedOffset = nextOffset;
  }

  return expectedOffset !== cdOffset;
};

export const writeDocxPackage = async (
  entries: ReadonlyMap<string, Uint8Array | string>,
  options?: Readonly<{ lastModDate?: Date; signal?: AbortSignal }>
): Promise<Blob> => {
  const signal = options?.signal;
  const lastModDate = options?.lastModDate ?? new Date();

  throwIfDocxAborted(signal);
  const writer = new ZipWriter(new BlobWriter(DOCX_MIME), {
    bufferedWrite: true,
    dataDescriptor: false,
    extendedTimestamp: false,
    lastModDate,
    level: 6,
    signal,
    useWebWorkers: false,
  });

  for (const [name, value] of entries) {
    throwIfDocxAborted(signal);
    const reader =
      typeof value === 'string'
        ? new TextReader(value)
        : new Uint8ArrayReader(value);

    await writer.add(name, reader, {
      bufferedWrite: true,
      dataDescriptor: false,
      extendedTimestamp: false,
      lastModDate,
      level: 6,
      signal,
      useWebWorkers: false,
    });
  }

  throwIfDocxAborted(signal);
  const blob = await writer.close();

  throwIfDocxAborted(signal);

  return blob;
};

export const readRawZipEntries = async (
  source: Blob,
  signal?: AbortSignal
): Promise<Map<string, Uint8Array>> => {
  throwIfDocxAborted(signal);
  const reader = new ZipReader(new BlobReader(source), {
    signal,
    useWebWorkers: false,
  });

  try {
    const entries = await reader.getEntries();
    const map = new Map<string, Uint8Array>();

    for (const entry of entries) {
      if (entry.directory) continue;
      throwIfDocxAborted(signal);
      map.set(
        entry.filename,
        await entry.getData(new Uint8ArrayWriter(), {
          signal,
          useWebWorkers: false,
        })
      );
    }

    return map;
  } finally {
    await reader.close().catch(() => undefined);
  }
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
  '/relationships/commentsids',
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

export type DocxXmlInventoryEntry = DocxXmlDisposition &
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
  const rawBytes = new Uint8Array(await blob.arrayBuffer());

  throwIfDocxAborted(signal, abortError);
  const reader = new ZipReader(new Uint8ArrayReader(rawBytes), {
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
    let hasUninspectedZipMetadata =
      reader.comment.byteLength > 0 ||
      Boolean(reader.warnings && reader.warnings.length > 0) ||
      Boolean(
        (reader as Readonly<{ digitalSignature?: unknown }>).digitalSignature
      ) ||
      inspectRawZipMetadata(rawBytes);
    let declaredExpandedBytes = 0;
    const seenPartNames = new Set<string>();

    for (const entry of sourceEntries) {
      throwIfDocxAborted(signal, abortError);
      assertSafePartName(entry);
      if (
        entry.comment.length > 0 ||
        (entry.warnings && entry.warnings.length > 0)
      ) {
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
            entries.has(rel.targetPart) &&
            isXmlRelationshipType(rel.type)
          ) {
            opcXmlParts.add(rel.targetPart);
          }
        }
      } catch {
        // Malformed relationship XML is reported by inspectXml below.
      }
    };

    collectOpcXmlTargets('');
    const mainRelsPart = mainDocumentPart.includes('/')
      ? `${mainDocumentPart.slice(0, mainDocumentPart.lastIndexOf('/'))}/_rels/${mainDocumentPart.slice(mainDocumentPart.lastIndexOf('/') + 1)}.rels`
      : `_rels/${mainDocumentPart}.rels`;
    const mainRelsEntry = entries.get(mainRelsPart);

    if (mainRelsEntry) {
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
    await reader.close().catch(() => undefined);
    throwIfDocxAborted(signal, abortError);
  }
};
