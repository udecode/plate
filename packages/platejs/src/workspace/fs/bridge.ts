import type { DocumentJSON } from '../../core';
import { utf8ByteLength } from '../../internal/engine-kit';
import { sha256Hex } from '../blobs';
import type { DocId } from '../types';
import { cloneValue } from '../value-utils.internal';
import { acquireFolderAuthorityLock, verifyCloudSafeFile } from './cloud-safe';
import { type VaultPath, normalizeVaultPath } from './path';
import { buildSpanMap, rebindDocumentIds } from './rebind';
import type {
  FileBridgeRecord,
  FileReconcileMetrics,
  FileReconcileResult,
  OpenWorkspaceFilesystemBridgeResult,
  TextSourceSpan,
  WorkspaceBridgeDocuments,
  WorkspaceBridgeTarget,
  WorkspaceFilesystemBridge,
  WorkspaceFilesystemBridgeOptions,
} from './types';

type Failed = { readonly message?: string; readonly ok: false };
type Serialized = {
  readonly blockSpans?: readonly TextSourceSpan[];
  readonly fellBackToFresh?: boolean;
  readonly frontmatterSpan?: TextSourceSpan;
  readonly ok: true;
  readonly preservedSpanCount?: number;
  readonly rewrittenSpanCount?: number;
  readonly text: string;
};
type Parsed = {
  readonly blockSpans?: readonly TextSourceSpan[];
  readonly document: DocumentJSON;
  readonly frontmatterSpan?: TextSourceSpan;
  readonly ok: true;
};
type BridgeCodecLike = {
  readonly parse?: (source: string) => Failed | Parsed;
  readonly parseWithSpans?: (source: string) => Failed | Parsed;
  readonly serializeFresh?: (document: DocumentJSON) => Failed | Serialized;
  readonly serializePreservingSpans?: (input: {
    readonly baseDoc: DocumentJSON;
    readonly baseSpans: readonly TextSourceSpan[];
    readonly baseText: string;
    readonly frontmatterSpan?: TextSourceSpan;
    readonly nextDoc: DocumentJSON;
  }) => Failed | Serialized;
};

const NO_WORK: FileReconcileMetrics = {
  bytesRead: 0,
  merged: false,
  parsed: false,
  written: false,
};
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const hashDocument = (document: DocumentJSON): string =>
  sha256Hex(encode(JSON.stringify(document)));
const dropExtension = (path: VaultPath): string => path.replace(/\.md$/iu, '');
const isConflictFile = (path: VaultPath): boolean =>
  /\.conflict-[0-9a-f]{6,16}\.md$/iu.test(path);
const deriveDocId = (path: VaultPath): DocId => {
  const name = dropExtension(path)
    .replaceAll(/[^A-Za-z0-9._-]+/gu, '-')
    .replaceAll(/^-+|-+$/gu, '');
  return (name || 'doc') as DocId;
};

/** Acquires folder authority and opens a bidirectional workspace filesystem bridge. */
export async function openWorkspaceFilesystemBridge(
  documents: WorkspaceBridgeDocuments,
  options: WorkspaceFilesystemBridgeOptions
): Promise<OpenWorkspaceFilesystemBridgeResult> {
  const {
    cloudSafePolicy,
    conflictPolicy = 'conflict-file',
    conflictWinner = 'crdt',
    fs,
    pathToDocId = deriveDocId,
  } = options;
  const acquired = options.lock
    ? ({ lock: options.lock, ok: true } as const)
    : await acquireFolderAuthorityLock(fs, options.authority);
  if (!acquired.ok) return acquired;
  const { lock } = acquired;
  const codec = (options.codec ?? {}) as BridgeCodecLike;
  const recordsByPath = new Map<VaultPath, FileBridgeRecord>();
  const recordsByDocId = new Map<DocId, FileBridgeRecord>();
  const spansByDocId = new Map<DocId, readonly TextSourceSpan[]>();

  /** Remembers what the file and the document hold once they are the same. */
  const remember = (
    document: DocumentJSON,
    {
      blockSpans = [],
      frontmatterSpan,
    }: Pick<Parsed, 'blockSpans' | 'frontmatterSpan'>,
    file: Readonly<{
      docId: DocId;
      relPath: VaultPath;
      sha256: string;
      text: string;
    }>
  ) => {
    const { docId, relPath, sha256, text } = file;
    const record: FileBridgeRecord = {
      blockIdSpanMap: buildSpanMap(document, blockSpans),
      docId,
      ...(frontmatterSpan ? { frontmatterSpan } : {}),
      lastBaseText: text,
      lastDiskSha256: sha256,
      lastDocHash: hashDocument(document),
      lastFrontiers: [],
      lastProjectedDoc: document,
      relPath,
      version: 1,
    };
    recordsByPath.set(relPath, record);
    recordsByDocId.set(docId, record);
    spansByDocId.set(docId, blockSpans);
  };
  const serialize = (
    document: DocumentJSON,
    record: FileBridgeRecord | undefined
  ): Serialized | null => {
    const preserved =
      record &&
      codec.serializePreservingSpans?.({
        baseDoc: record.lastProjectedDoc,
        baseSpans: spansByDocId.get(record.docId) ?? [],
        baseText: record.lastBaseText,
        ...(record.frontmatterSpan
          ? { frontmatterSpan: record.frontmatterSpan }
          : {}),
        nextDoc: document,
      });
    const output = preserved?.ok ? preserved : codec.serializeFresh?.(document);
    return output?.ok ? output : null;
  };
  const reportUnchanged = (
    docId: DocId,
    relPath: VaultPath,
    sha256 = '',
    metrics = NO_WORK
  ): FileReconcileResult => ({
    docId,
    echoDropped: false,
    metrics,
    relPath,
    sha256,
    status: 'unchanged',
  });

  const writeDocument = async (
    docId: DocId,
    relPath: VaultPath,
    document: DocumentJSON,
    record: FileBridgeRecord | undefined
  ): Promise<FileReconcileResult> => {
    const output = serialize(document, record);
    if (!output) return reportUnchanged(docId, relPath, record?.lastDiskSha256);
    const { frontmatterSpan = record?.frontmatterSpan, text } = output;
    const bytes = encode(text);
    const sha256 = sha256Hex(bytes);
    await fs.writeFile(relPath, bytes);
    remember(
      cloneValue(document),
      { ...output, ...(frontmatterSpan ? { frontmatterSpan } : {}) },
      { docId, relPath, sha256, text }
    );
    return {
      docId,
      fellBackToFresh: Boolean(output.fellBackToFresh),
      metrics: { ...NO_WORK, written: true },
      preservedSpanCount: output.preservedSpanCount ?? 0,
      relPath,
      rewrittenSpanCount: output.rewrittenSpanCount ?? 0,
      sha256,
      status: 'flushed-to-disk',
    };
  };

  const reconcileFile = async (
    path: VaultPath
  ): Promise<FileReconcileResult> => {
    const relPath = normalizeVaultPath(path) ?? path;
    const checked = await verifyCloudSafeFile(fs, relPath, {
      ...(cloudSafePolicy ? { policy: cloudSafePolicy } : {}),
    });
    const record = recordsByPath.get(relPath);
    const docId = record?.docId ?? pathToDocId(relPath);
    if (!checked.ok) {
      const { detail } = checked;
      const status = 'blocked-private';
      return { detail, docId, metrics: NO_WORK, relPath, status };
    }
    const { diskSha256: sha256, value } = checked.receipt;
    const { text } = value;
    const read = { ...NO_WORK, bytesRead: utf8ByteLength(text) };
    const live = record ? await documents.readDocument(docId) : null;
    const liveHash = live && hashDocument(live);
    const isEdited = live !== null && liveHash !== record?.lastDocHash;
    if (record?.lastDiskSha256 === sha256) {
      return isEdited
        ? writeDocument(docId, relPath, live, record)
        : reportUnchanged(docId, relPath, sha256, read);
    }

    const parsed = codec.parseWithSpans
      ? codec.parseWithSpans(text)
      : codec.parse?.(text);
    if (!parsed?.ok) return reportUnchanged(docId, relPath, sha256, read);
    const document = cloneValue(
      rebindDocumentIds({ nextDoc: parsed.document }).document
    );
    const metrics = { ...read, parsed: true };
    const rememberFile = () =>
      remember(document, parsed, { docId, relPath, sha256, text });
    const pull = async (): Promise<FileReconcileResult> => {
      await documents.importCold(docId, document);
      rememberFile();
      return {
        docId,
        metrics,
        preservedIds: [],
        relPath,
        remintedIds: [],
        sha256,
        status: record ? 'pulled-from-disk' : 'imported',
      };
    };
    if (!isEdited) return pull();

    if (hashDocument(document) === liveHash) {
      rememberFile();
      return reportUnchanged(docId, relPath, sha256, metrics);
    }
    if (conflictPolicy === 'disk-wins') return pull();
    if (conflictPolicy === 'crdt-wins') {
      return writeDocument(docId, relPath, live, record);
    }
    const reportConflict = (conflictPath?: VaultPath): FileReconcileResult => ({
      ...(conflictPath ? { conflictPath } : {}),
      conflicts: [{ kind: 'concurrent-edit', relPath }],
      docId,
      frontmatterConflict: false,
      lossyBlockIds: [],
      metrics: { ...metrics, written: conflictPath !== undefined },
      relPath,
      status: 'conflict',
    });
    const isDiskWinner = conflictWinner === 'disk';
    const loser = isDiskWinner ? serialize(live, record)?.text : text;
    // Without a copy of the document, the file must not replace it.
    if (conflictPolicy === 'keep-conflicts' || loser === undefined) {
      return reportConflict();
    }
    const bytes = encode(loser);
    const digest = isDiskWinner ? sha256Hex(bytes) : sha256;
    const conflictPath = `${dropExtension(relPath)}.conflict-${digest.slice(0, 8)}.md`;
    await fs.writeFile(conflictPath, bytes);
    await (isDiskWinner ? pull() : writeDocument(docId, relPath, live, record));
    return reportConflict(conflictPath);
  };

  const findPath = (target: WorkspaceBridgeTarget): VaultPath =>
    'path' in target
      ? target.path
      : (recordsByDocId.get(target.docId)?.relPath ?? `${target.docId}.md`);

  const bridge: WorkspaceFilesystemBridge = {
    atomicCas: typeof fs.writeFileIfMatch === 'function',
    checkCloudSafe: (target, { policy = cloudSafePolicy } = {}) =>
      verifyCloudSafeFile(fs, findPath(target), { ...(policy && { policy }) }),
    destroy: () => lock.release(),
    flushDoc: async (docId) => {
      const record = recordsByDocId.get(docId);
      const relPath = findPath({ docId });
      const document = await documents.readDocument(docId);
      return document
        ? writeDocument(docId, relPath, document, record)
        : reportUnchanged(docId, relPath, record?.lastDiskSha256);
    },
    getRecord: (target) => {
      const record =
        'docId' in target
          ? recordsByDocId.get(target.docId)
          : recordsByPath.get(normalizeVaultPath(target.path) ?? target.path);
      return Promise.resolve(record ?? null);
    },
    lock,
    reconcileAll: async () => {
      const results: FileReconcileResult[] = [];
      for (const { kind, path } of await fs.listFiles()) {
        const isDocument = kind === 'file' && path.endsWith('.md');
        if (isDocument && !isConflictFile(path)) {
          results.push(await reconcileFile(path));
        }
      }
      return { results };
    },
    reconcileFile,
    resolveConflict: (target) => reconcileFile(findPath(target)),
  };
  return Object.freeze({ bridge, ok: true });
}
