import type { DocumentJSON, Editor } from '../../core';
import { sha256Hex } from '../blobs';
import type { Workspace } from '../client-types';
import type { DocId } from '../types';
import { cloneValue } from '../value-utils.internal';
import { acquireFolderAuthorityLock, verifyCloudSafeFile } from './cloud-safe';
import { UTF8_ENCODER, type VaultPath, normalizeVaultPath } from './path';
import { buildSpanMap, rebindDocumentIds } from './rebind';
import type {
  FileBridgeRecord,
  FileReconcileMetrics,
  FileReconcileResult,
  OpenWorkspaceFilesystemBridgeResult,
  TextSourceSpan,
  WorkspaceFilesystemBridge,
  WorkspaceFilesystemBridgeOptions,
} from './types';

type SerializedOutput =
  | {
      readonly blockSpans?: readonly TextSourceSpan[];
      readonly fellBackToFresh?: boolean;
      readonly frontmatterSpan?: TextSourceSpan;
      readonly ok: true;
      readonly preservedSpanCount?: number;
      readonly rewrittenSpanCount?: number;
      readonly text: string;
    }
  | { readonly message?: string; readonly ok: false };

type BridgeCodecLike = {
  readonly parse?: (
    source: string
  ) =>
    | { readonly document: DocumentJSON; readonly ok: true }
    | { readonly ok: false };
  readonly parseWithSpans?: (source: string) =>
    | {
        readonly blockSpans: readonly TextSourceSpan[];
        readonly document: DocumentJSON;
        readonly frontmatterSpan?: TextSourceSpan;
        readonly ok: true;
        readonly rawLineEnding?: '\n' | '\r\n';
      }
    | { readonly message?: string; readonly ok: false };
  readonly serializeFresh?: (document: DocumentJSON) => SerializedOutput;
  readonly serializePreservingSpans?: (input: {
    readonly baseDoc: DocumentJSON;
    readonly baseSpans: readonly TextSourceSpan[];
    readonly baseText: string;
    readonly frontmatterSpan?: TextSourceSpan;
    readonly nextDoc: DocumentJSON;
  }) => SerializedOutput;
};

const CONFLICT_SIBLING_RE = /\.conflict-[0-9a-f]{6,16}\.md$/iu;

const DEFAULT_METRICS: FileReconcileMetrics = {
  bytesRead: 0,
  merged: false,
  parsed: false,
  written: false,
};

const hashDoc = (doc: DocumentJSON): string =>
  sha256Hex(UTF8_ENCODER.encode(JSON.stringify(doc)));

const conflictSiblingPath = (relPath: VaultPath, sha: string): VaultPath => {
  const stem = relPath.replace(/\.md$/iu, '');
  return `${stem}.conflict-${sha.slice(0, 8)}.md`;
};

/** Acquires folder authority and opens a bidirectional workspace filesystem bridge. */
export async function openWorkspaceFilesystemBridge<TEditor = Editor>(
  workspace: Workspace<TEditor>,
  options: WorkspaceFilesystemBridgeOptions
): Promise<OpenWorkspaceFilesystemBridgeResult> {
  const acquired = options.lock
    ? { lock: options.lock, ok: true as const }
    : await acquireFolderAuthorityLock(options.fs, options.authority);
  if (!acquired.ok) return acquired;
  const { lock } = acquired;

  const codec = (options.codec ?? {}) as BridgeCodecLike;
  const recordsByPath = new Map<VaultPath, FileBridgeRecord>();
  const recordsByDocId = new Map<DocId, FileBridgeRecord>();
  const spansByDocId = new Map<DocId, readonly TextSourceSpan[]>();

  const deriveDocId = (relPath: VaultPath): DocId => {
    if (options.pathToDocId) return options.pathToDocId(relPath);
    const stem = relPath
      .replace(/\.md$/iu, '')
      .replace(/[^A-Za-z0-9._-]+/gu, '-')
      .replace(/^-+|-+$/gu, '');
    return (stem.length > 0 ? stem : 'doc') as DocId;
  };

  const serializeDocForDisk = (
    doc: DocumentJSON,
    rec: FileBridgeRecord | undefined,
    baseSpans: readonly TextSourceSpan[]
  ) => {
    let serialized: SerializedOutput | null = null;
    if (rec && typeof codec.serializePreservingSpans === 'function') {
      serialized = codec.serializePreservingSpans({
        baseDoc: rec.lastProjectedDoc,
        baseSpans,
        baseText: rec.lastBaseText,
        ...(rec.frontmatterSpan
          ? { frontmatterSpan: rec.frontmatterSpan }
          : {}),
        nextDoc: doc,
      });
    }
    if (
      (!serialized || !serialized.ok) &&
      typeof codec.serializeFresh === 'function'
    ) {
      serialized = codec.serializeFresh(doc);
    }
    return serialized && serialized.ok ? serialized : null;
  };

  const writeDocToDisk = async (
    docId: DocId,
    relPath: VaultPath,
    currentDoc: DocumentJSON,
    rec: FileBridgeRecord | undefined
  ): Promise<FileReconcileResult> => {
    const baseSpans = spansByDocId.get(docId) ?? [];
    const serialized = serializeDocForDisk(currentDoc, rec, baseSpans);
    if (!serialized) {
      return {
        docId,
        echoDropped: false,
        metrics: DEFAULT_METRICS,
        relPath,
        sha256: rec?.lastDiskSha256 ?? '',
        status: 'unchanged' as const,
      };
    }
    const nextBytes = UTF8_ENCODER.encode(serialized.text);
    const nextSha = sha256Hex(nextBytes);
    await options.fs.writeFile(relPath, nextBytes);

    const nextSpans = serialized.blockSpans ?? [];
    const nextDocClone = cloneValue(currentDoc);
    const nextRecord: FileBridgeRecord = {
      blockIdSpanMap: buildSpanMap(nextDocClone, nextSpans),
      docId,
      ...(serialized.frontmatterSpan
        ? { frontmatterSpan: serialized.frontmatterSpan }
        : rec?.frontmatterSpan
          ? { frontmatterSpan: rec.frontmatterSpan }
          : {}),
      lastBaseText: serialized.text,
      lastDiskSha256: nextSha,
      lastDocHash: hashDoc(nextDocClone),
      lastFrontiers: [],
      lastProjectedDoc: nextDocClone,
      relPath,
      version: 1,
    };
    recordsByPath.set(relPath, nextRecord);
    recordsByDocId.set(docId, nextRecord);
    spansByDocId.set(docId, nextSpans);

    return {
      docId,
      fellBackToFresh: Boolean(serialized.fellBackToFresh),
      metrics: {
        bytesRead: 0,
        merged: false,
        parsed: false,
        written: true,
      },
      preservedSpanCount: serialized.preservedSpanCount ?? 0,
      relPath,
      rewrittenSpanCount: serialized.rewrittenSpanCount ?? 0,
      sha256: nextSha,
      status: 'flushed-to-disk' as const,
    };
  };

  const reconcileOne = async (
    rawRelPath: VaultPath
  ): Promise<FileReconcileResult> => {
    const relPath = normalizeVaultPath(rawRelPath) ?? rawRelPath;
    const checked = await verifyCloudSafeFile(options.fs, relPath, {
      ...(options.cloudSafePolicy ? { policy: options.cloudSafePolicy } : {}),
    });
    const existing = recordsByPath.get(relPath);
    const docId = existing?.docId ?? deriveDocId(relPath);
    if (!checked.ok) {
      return {
        detail: checked.detail,
        docId,
        metrics: DEFAULT_METRICS,
        relPath,
        status: 'blocked-private' as const,
      };
    }
    const { diskSha256 } = checked.receipt;
    const { text } = checked.receipt.value;
    const bytesRead = UTF8_ENCODER.encode(text).byteLength;
    const liveDoc = existing ? await workspace.readDocument(docId) : null;
    const liveDocHash = liveDoc ? hashDoc(liveDoc) : existing?.lastDocHash;
    const diskChanged = !existing || existing.lastDiskSha256 !== diskSha256;
    const crdtChanged = Boolean(
      existing && liveDoc && liveDocHash !== existing.lastDocHash
    );

    if (existing && !diskChanged) {
      if (crdtChanged && liveDoc) {
        return writeDocToDisk(docId, relPath, liveDoc, existing);
      }
      return {
        docId,
        echoDropped: false,
        metrics: { bytesRead, merged: false, parsed: false, written: false },
        relPath,
        sha256: diskSha256,
        status: 'unchanged' as const,
      };
    }

    let parsedDoc: DocumentJSON | null = null;
    let blockSpans: readonly TextSourceSpan[] = [];
    let frontmatterSpan: TextSourceSpan | undefined;
    if (typeof codec.parseWithSpans === 'function') {
      const res = codec.parseWithSpans(text);
      if (res.ok) {
        parsedDoc = res.document;
        blockSpans = res.blockSpans ?? [];
        ({ frontmatterSpan } = res);
      }
    } else if (typeof codec.parse === 'function') {
      const res = codec.parse(text);
      if (res.ok) {
        parsedDoc = res.document;
      }
    }
    if (!parsedDoc) {
      return {
        docId,
        echoDropped: false,
        metrics: { bytesRead, merged: false, parsed: false, written: false },
        relPath,
        sha256: diskSha256,
        status: 'unchanged' as const,
      };
    }

    const rebound = rebindDocumentIds({
      nextDoc: parsedDoc,
      nextSpans: blockSpans,
    });
    const finalDoc = cloneValue(rebound.document);
    const saveDiskRecord = () => {
      const record: FileBridgeRecord = {
        blockIdSpanMap: rebound.blockIdSpanMap,
        docId,
        ...(frontmatterSpan ? { frontmatterSpan } : {}),
        lastBaseText: text,
        lastDiskSha256: diskSha256,
        lastDocHash: hashDoc(finalDoc),
        lastFrontiers: [],
        lastProjectedDoc: finalDoc,
        relPath,
        version: 1,
      };
      recordsByPath.set(relPath, record);
      recordsByDocId.set(docId, record);
      spansByDocId.set(docId, blockSpans);
    };

    if (existing && crdtChanged && liveDoc) {
      if (hashDoc(finalDoc) === liveDocHash) {
        saveDiskRecord();
        return {
          docId,
          echoDropped: false,
          metrics: { bytesRead, merged: false, parsed: true, written: false },
          relPath,
          sha256: diskSha256,
          status: 'unchanged' as const,
        };
      }
      const conflictPolicy = options.conflictPolicy ?? 'conflict-file';
      const conflictWinner = options.conflictWinner ?? 'crdt';
      if (conflictPolicy === 'disk-wins') {
        await workspace.importCold(docId, finalDoc);
        saveDiskRecord();
        return {
          docId,
          metrics: { bytesRead, merged: false, parsed: true, written: false },
          preservedIds: [],
          relPath,
          remintedIds: [],
          sha256: diskSha256,
          status: 'pulled-from-disk' as const,
        };
      }
      if (conflictPolicy === 'crdt-wins') {
        return writeDocToDisk(docId, relPath, liveDoc, existing);
      }
      if (conflictPolicy === 'keep-conflicts') {
        return {
          conflicts: [{ kind: 'concurrent-edit', relPath }],
          docId,
          frontmatterConflict: false,
          lossyBlockIds: [],
          metrics: { bytesRead, merged: false, parsed: true, written: false },
          relPath,
          status: 'conflict' as const,
        };
      }
      if (conflictWinner === 'disk') {
        const serializedCrdt = serializeDocForDisk(
          liveDoc,
          existing,
          spansByDocId.get(docId) ?? []
        );
        const crdtBytes = UTF8_ENCODER.encode(serializedCrdt?.text ?? '');
        const conflictPath = conflictSiblingPath(relPath, sha256Hex(crdtBytes));
        await options.fs.writeFile(conflictPath, crdtBytes);
        await workspace.importCold(docId, finalDoc);
        saveDiskRecord();
        return {
          conflictPath,
          conflicts: [{ kind: 'concurrent-edit', relPath }],
          docId,
          frontmatterConflict: false,
          lossyBlockIds: [],
          metrics: { bytesRead, merged: false, parsed: true, written: true },
          relPath,
          status: 'conflict' as const,
        };
      }
      const conflictPath = conflictSiblingPath(relPath, diskSha256);
      await options.fs.writeFile(conflictPath, UTF8_ENCODER.encode(text));
      await writeDocToDisk(docId, relPath, liveDoc, existing);
      return {
        conflictPath,
        conflicts: [{ kind: 'concurrent-edit', relPath }],
        docId,
        frontmatterConflict: false,
        lossyBlockIds: [],
        metrics: { bytesRead, merged: false, parsed: true, written: true },
        relPath,
        status: 'conflict' as const,
      };
    }

    await workspace.importCold(docId, finalDoc);
    saveDiskRecord();

    return {
      docId,
      metrics: { bytesRead, merged: false, parsed: true, written: false },
      preservedIds: [],
      relPath,
      remintedIds: [],
      sha256: diskSha256,
      status: existing ? ('pulled-from-disk' as const) : ('imported' as const),
    };
  };

  const resolveTargetPath = (
    target: Readonly<{ docId: DocId }> | Readonly<{ path: VaultPath }>
  ): VaultPath =>
    'path' in target
      ? target.path
      : (recordsByDocId.get(target.docId)?.relPath ?? `${target.docId}.md`);

  const bridge: WorkspaceFilesystemBridge = {
    atomicCas: typeof options.fs.writeFileIfMatch === 'function',
    checkCloudSafe: (target, checkOpts) => {
      const policy = checkOpts?.policy ?? options.cloudSafePolicy;
      return verifyCloudSafeFile(options.fs, resolveTargetPath(target), {
        ...(policy ? { policy } : {}),
      });
    },
    destroy: async () => {
      await lock.release();
    },
    flushDoc: async (docId) => {
      const rec = recordsByDocId.get(docId);
      const relPath = rec?.relPath ?? `${docId}.md`;
      const currentDoc = await workspace.readDocument(docId);
      if (!currentDoc) {
        return {
          docId,
          echoDropped: false,
          metrics: DEFAULT_METRICS,
          relPath,
          sha256: rec?.lastDiskSha256 ?? '',
          status: 'unchanged' as const,
        };
      }
      return writeDocToDisk(docId, relPath, currentDoc, rec);
    },
    getRecord: (target) => {
      if ('docId' in target) {
        return Promise.resolve(recordsByDocId.get(target.docId) ?? null);
      }
      const norm = normalizeVaultPath(target.path) ?? target.path;
      return Promise.resolve(recordsByPath.get(norm) ?? null);
    },
    lock,
    reconcileAll: async () => {
      const entries = await options.fs.listFiles();
      const results: FileReconcileResult[] = [];
      for (const entry of entries) {
        if (
          entry.kind !== 'file' ||
          !entry.path.endsWith('.md') ||
          CONFLICT_SIBLING_RE.test(entry.path)
        ) {
          continue;
        }
        results.push(await reconcileOne(entry.path));
      }
      return { results };
    },
    reconcileFile: (relPath) => reconcileOne(relPath),
    resolveConflict: (target) => reconcileOne(resolveTargetPath(target)),
  };
  return Object.freeze({ bridge, ok: true as const });
}
