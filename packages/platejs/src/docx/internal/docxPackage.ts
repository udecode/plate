import { throwIfDocxAborted } from './abort';
import {
  DocxPackageError,
  inspectXml,
  invalidPackage,
  isXmlContentType,
  isXmlPart,
  isXmlRelationshipType,
  limitError,
  resolveMainDocumentPart,
  type DocxXmlInventoryEntry,
} from './docxXmlInspection.internal';
import {
  contentTypeFor,
  findEntryKey,
  readContentTypes,
  readRelationships,
  relationshipPartFor,
} from './packageParts';
import { resolvePositiveIntegerLimits } from './plateAdapter.internal';
import type { DocxSourceViolation } from './sourceEligibilityVocabulary.internal';
import type { DocxImportLimits, DocxSourceLocation } from './types';
import {
  parseStrictZipArchive,
  type StrictZipEntry as Entry,
  writeDeflateZipBlob,
} from './zipCodec.internal';

export { DocxPackageError } from './docxXmlInspection.internal';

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

export const resolveDocxImportLimits = (
  overrides: Partial<DocxImportLimits> | undefined
): DocxImportLimits =>
  resolvePositiveIntegerLimits(DEFAULT_DOCX_IMPORT_LIMITS, overrides, {
    invalidLimit: (name) => `${name} must be a positive safe integer.`,
    notObject: 'DOCX import limits must be an object.',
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
