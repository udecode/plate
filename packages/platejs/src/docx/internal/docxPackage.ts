import { throwIfDocxAborted } from './abort';
import { resolvePositiveIntegerLimits } from './diagnostics';
import {
  contentTypeFor,
  DocxParts,
  findEntryKey,
  readContentTypes,
  readRelationships,
  relationshipPartFor,
} from './packageParts';
import { createDocxMarkupInspector, type DocxSourceViolation } from './source';
import type { DocxDiagnostic, DocxImportLimits } from './types';
import {
  createXmlTreeBuilder,
  isWordNamespace,
  RELATIONSHIPS_NAMESPACE,
  scanXml,
  STRICT_RELATIONSHIPS_NAMESPACE,
  WORD_MAIN_NAMESPACE,
  xmlStartCodeUnit,
} from './xmlTree';
import {
  parseStrictZipArchive,
  type StrictZipEntry as Entry,
  writeDeflateZipBlob,
} from './zipCodec.internal';

type DocxSourceLocation = Readonly<{
  endCodeUnit: number;
  part: string;
  qName: string;
  startCodeUnit: number;
}>;

const DOCX_MIME =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const OFFICE_DOC_RELS = new Set([
  `${RELATIONSHIPS_NAMESPACE}/officeDocument`,
  `${STRICT_RELATIONSHIPS_NAMESPACE}/officeDocument`,
]);
const XML_REL_SUFFIXES = [
  'officedocument',
  'styles',
  'numbering',
  'comments',
  'commentsextended',
  'commentsextensible',
  'commentsids',
  'people',
  'footnotes',
  'endnotes',
  'header',
  'footer',
  'customxml',
  'settings',
  'theme',
  'fonttable',
  'metadata/core-properties',
  'extended-properties',
  'custom-properties',
].map((s) => `/relationships/${s}`);

export class DocxPackageError extends Error {
  readonly diagnostic: Extract<DocxDiagnostic, { severity: 'error' }>;

  constructor(diagnostic: Extract<DocxDiagnostic, { severity: 'error' }>) {
    super(diagnostic.message);
    this.name = 'DocxPackageError';
    this.diagnostic = diagnostic;
  }
}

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
  new DocxPackageError({ code: 'invalid-package', message, severity: 'error' });

const isXmlPart = (name: string) => {
  const lower = name.toLowerCase();
  return (
    lower === '[content_types].xml' ||
    lower.endsWith('.xml') ||
    lower.endsWith('.rels')
  );
};

const isXmlContentType = (ct: string | undefined) => {
  if (!ct) return false;
  const base = ct.split(';', 1)[0].trim().toLowerCase();
  return (
    base === 'application/xml' || base === 'text/xml' || base.endsWith('+xml')
  );
};

const isXmlRelType = (t: string) => {
  const lower = t.toLowerCase();
  return XML_REL_SUFFIXES.some((s) => lower.endsWith(s));
};

type XmlDisp = Readonly<{
  action: 'dropped' | 'replaced' | 'unwrapped';
  feature: string;
  lossy: boolean;
}>;
type DocxXmlInventoryEntry = XmlDisp &
  Readonly<{ location: DocxSourceLocation }>;

const MAIN_DISPOSITIONS = new Map<string, XmlDisp>([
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
const TEXT_BOX_KEPT: XmlDisp = Object.freeze({
  action: 'unwrapped',
  feature: 'text-box',
  lossy: true,
});

type XmlFrame = Readonly<{
  alternate?: { fallbackBox: boolean; pending: DocxXmlInventoryEntry[] };
  disposition?: XmlDisp;
  local: string;
  qName: string;
  root: boolean;
  startCodeUnit: number;
  uri: string;
}>;

const isFrame = (
  f: XmlFrame | undefined,
  uri: string,
  local: string
): f is XmlFrame =>
  f !== undefined &&
  f.local === local &&
  (uri === WORD_MAIN_NAMESPACE ? isWordNamespace(f.uri) : f.uri === uri);

const resolveMainDocumentPart = (
  entries: ReadonlyMap<string, Uint8Array>
): string => {
  try {
    const main = readRelationships(entries, '').find(
      (r) => !r.external && r.targetPart && OFFICE_DOC_RELS.has(r.type)
    );
    if (main?.targetPart) {
      const found = findEntryKey(entries, main.targetPart);
      if (found) return found;
    }
  } catch {
    // Malformed _rels/.rels is caught when inspectXml validates XML entries.
  }
  return findEntryKey(entries, 'word/document.xml') ?? 'word/document.xml';
};

const shouldCacheXmlTree = (name: string) => {
  const lower = name.toLowerCase();
  return (
    !lower.startsWith('word/theme/') &&
    !lower.startsWith('docprops/') &&
    lower !== 'word/fonttable.xml' &&
    lower !== 'word/websettings.xml'
  );
};

const inspectXml = (
  entries: DocxParts,
  source: Uint8Array,
  name: string,
  mainPart: string,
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
  const tree = shouldCacheXmlTree(name) ? createXmlTreeBuilder(text) : null;
  const frames: XmlFrame[] = [];

  try {
    scanXml(text, {
      cdata: (v) => {
        markup.text(v);
        tree?.text(v);
      },
      closetag: (tag, pos) => {
        markup.close(tag);
        tree?.closetag();
        const frame = frames.pop();
        if (frame) {
          const location = Object.freeze({
            endCodeUnit: pos,
            part: name,
            qName: frame.qName,
            startCodeUnit: frame.startCodeUnit,
          });
          if (frame.root) roots.set(name, location);
          if (frame.disposition) {
            const entry = Object.freeze({ ...frame.disposition, location });
            if (frame.disposition.feature === 'text-box') {
              const choice = frames.findIndex((f) =>
                isFrame(f, MC_NS, 'Choice')
              );
              const pending =
                choice > 0 ? frames[choice - 1]?.alternate?.pending : undefined;
              if (pending) pending.push(entry);
              else {
                inventory.push(entry);
                frames.forEach((f, idx) => {
                  if (isFrame(f, MC_NS, 'Fallback')) {
                    const alt = frames[idx - 1]?.alternate;
                    if (alt) alt.fallbackBox = true;
                  }
                });
              }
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
      comment: () => markup.comment(),
      doctype: () => {
        parseError = invalidPackage(
          'DOCX XML must not contain a document type declaration.'
        );
      },
      opentag: (tag, pos) => {
        markup.open(tag);
        tree?.opentag(tag, pos);
        depth += 1;
        counters.xmlNodes += 1;
        const storyPart =
          name === mainPart ||
          (frames.length > 0 &&
            isWordNamespace(frames[0].uri) &&
            ['comments', 'footnotes', 'ftr', 'hdr'].includes(frames[0].local));
        const disposition =
          storyPart && isWordNamespace(tag.uri)
            ? tag.local === 'txbxContent'
              ? TEXT_BOX_KEPT
              : MAIN_DISPOSITIONS.get(tag.local)
            : undefined;
        frames.push(
          Object.freeze({
            ...(storyPart &&
            tag.uri === MC_NS &&
            tag.local === 'AlternateContent'
              ? { alternate: { fallbackBox: false, pending: [] } }
              : {}),
            ...(disposition ? { disposition } : {}),
            local: tag.local,
            qName: tag.name,
            root: depth === 1,
            startCodeUnit: xmlStartCodeUnit(text, pos),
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
      processinginstruction: () => markup.processingInstruction(),
      text: (v) => {
        markup.text(v);
        tree?.text(v);
      },
    });
  } catch {
    parseError ??= invalidPackage(`DOCX contains malformed XML in ${name}.`);
  }
  if (parseError) throw parseError;
  const parsedDoc = tree?.finish();
  if (parsedDoc) entries.cacheXml(source, parsedDoc);
  vocabulary.set(name, markup.finish());
  const nonHlink = markup.nonHyperlinkRelIds();
  if (nonHlink.size > 0) nonHyperlinkRelIds.set(name, nonHlink);
};

export const writeDocxPackage = async (
  entries: ReadonlyMap<string, Uint8Array | string>,
  options?: Readonly<{ lastModDate?: Date; signal?: AbortSignal }>
): Promise<Blob> =>
  writeDeflateZipBlob(entries, {
    lastModDate: options?.lastModDate ?? new Date(),
    mimeType: DOCX_MIME,
    signal: options?.signal,
  });

const unpackParts = async (
  source: readonly Entry[],
  limits: DocxImportLimits,
  signal?: AbortSignal,
  abortError?: () => unknown,
  strict = true
) => {
  const files = source.filter((entry) => !entry.directory);
  let expanded = 0;
  const buffers = await Promise.all(
    files.map(async (entry) => {
      throwIfDocxAborted(signal, abortError);
      let seen = 0;
      const check = (size: number) => {
        if (strict && size > limits.maxEntryBytes) {
          throw limitError('maxEntryBytes', limits.maxEntryBytes, size);
        }
        const delta = Math.max(0, size - seen);
        seen = Math.max(seen, size);
        expanded += delta;
        if (expanded > limits.maxExpandedBytes) {
          throw limitError(
            'maxExpandedBytes',
            limits.maxExpandedBytes,
            expanded
          );
        }
      };
      const data = await entry.getData({
        maxEntryBytes: limits.maxEntryBytes,
        onprogress: check,
        signal,
      });
      if (strict) {
        throwIfDocxAborted(signal, abortError);
        if (data.byteLength !== entry.uncompressedSize) {
          throw invalidPackage(
            'DOCX package part size does not match metadata.'
          );
        }
        check(data.byteLength);
      }
      return data;
    })
  );
  const entries = new DocxParts();
  for (let i = 0; i < files.length; i += 1) {
    entries.set(files[i].filename, buffers[i]);
  }
  return entries;
};

export const readRawZipEntries = async (
  source: Blob,
  signal?: AbortSignal
): Promise<Map<string, Uint8Array>> => {
  throwIfDocxAborted(signal);
  const bytes = new Uint8Array(await source.arrayBuffer());
  throwIfDocxAborted(signal);
  return unpackParts(
    parseStrictZipArchive(bytes, { strict: false }).entries,
    DEFAULT_DOCX_IMPORT_LIMITS,
    signal,
    undefined,
    false
  );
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
    filename.split('/').some((p) => p === '' || p === '.' || p === '..')
  ) {
    throw invalidPackage('DOCX contains an unsafe package part name.');
  }
};

export type BoundedDocxPackage = Readonly<{
  entries: ReadonlyMap<string, Uint8Array>;
  hasUninspectedZipMetadata: boolean;
  mainDocumentPart: string;
  source: Blob;
  sourceViolations?: readonly DocxSourceViolation[];
  xmlInventory: readonly DocxXmlInventoryEntry[];
  xmlNonHyperlinkRelIds: ReadonlyMap<string, ReadonlySet<string>>;
  xmlRoots: ReadonlyMap<string, DocxSourceLocation>;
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
    throwIfDocxAborted(signal, abortError);
    if (archive.entries.length > limits.maxEntries) {
      throw limitError('maxEntries', limits.maxEntries, archive.entries.length);
    }
    let { hasUninspectedZipMetadata } = archive;
    let declaredExpanded = 0;
    const seenNames = new Set<string>();

    for (const entry of archive.entries) {
      throwIfDocxAborted(signal, abortError);
      assertSafePartName(entry);
      if (entry.comment.length > 0) hasUninspectedZipMetadata = true;
      if (entry.directory) continue;
      const key = entry.filename.toLowerCase();
      if (seenNames.has(key)) {
        throw invalidPackage('DOCX contains duplicate package part names.');
      }
      seenNames.add(key);
      if (entry.encrypted || entry.symlink) {
        throw invalidPackage(
          'DOCX contains an encrypted or linked package part.'
        );
      }
      if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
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
      declaredExpanded += entry.uncompressedSize;
      if (declaredExpanded > limits.maxExpandedBytes) {
        throw limitError(
          'maxExpandedBytes',
          limits.maxExpandedBytes,
          declaredExpanded
        );
      }
    }

    const entries = await unpackParts(
      archive.entries,
      limits,
      signal,
      abortError
    );
    const counters = { relationships: 0, xmlNodes: 0 };
    const inventory: DocxXmlInventoryEntry[] = [];
    const roots = new Map<string, DocxSourceLocation>();
    const vocabulary = new Map<string, DocxSourceViolation | null>();
    const nonHyperlinkRelIds = new Map<string, ReadonlySet<string>>();
    const inspected = new Set<string>();
    const inspectPart = (name: string, value: Uint8Array, mainPart: string) => {
      if (inspected.has(name)) return;
      inspected.add(name);
      inspectXml(
        entries,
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
        contentTypes = readContentTypes(
          contentTypesEntry,
          entries.cachedXml(contentTypesEntry)
        );
      } catch {
        // Malformed [Content_Types].xml is already caught by inspectXml above.
      }
    }
    const mainDocumentPart = resolveMainDocumentPart(entries);
    const opcXmlParts = new Set<string>([mainDocumentPart]);
    const collectOpcTargets = (owner: string) => {
      try {
        for (const rel of readRelationships(entries, owner)) {
          if (!rel.external && rel.targetPart && isXmlRelType(rel.type)) {
            const found = findEntryKey(entries, rel.targetPart);
            if (found) opcXmlParts.add(found);
          }
        }
      } catch {
        // Malformed relationship XML is reported by inspectXml below.
      }
    };
    collectOpcTargets('');
    const mainRelsPart = findEntryKey(
      entries,
      relationshipPartFor(mainDocumentPart)
    );
    const mainRelsEntry = mainRelsPart ? entries.get(mainRelsPart) : undefined;
    if (mainRelsPart && mainRelsEntry) {
      inspectPart(mainRelsPart, mainRelsEntry, mainDocumentPart);
      collectOpcTargets(mainDocumentPart);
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
      source: blob.slice(0, blob.size, DOCX_MIME),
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
