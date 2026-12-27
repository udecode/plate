import {
  type Descendant,
  type DocumentValue,
  type Editor,
  cloneValue,
  isElementNode,
  isSafeObjectKey,
} from '../../core';
import { sha256Hex } from '../blobs';
import type { Workspace } from '../client-types';
import type { DocId, DocSummary } from '../types';
import {
  type FileSystemAdapter,
  UTF8_ENCODER,
  type VaultPath,
  normalizeVaultPath,
} from './adapters';

export {
  type DirectoryHandleFsOptions,
  type FileSystemAdapter,
  type FileSystemEntry,
  type FileSystemStat,
  type VaultPath,
  directoryHandleFileSystemAdapter,
  isValidVaultPath,
  memoryFileSystemAdapter,
  normalizeVaultPath,
} from './adapters';

type FsFrontiers = ReadonlyArray<
  Readonly<{
    readonly counter: number;
    readonly peer: string;
  }>
>;

interface FsStorageAdapter {
  readonly load: (key: readonly string[]) => Promise<Uint8Array | null>;
  readonly loadRange: (keyPrefix: readonly string[]) => Promise<
    ReadonlyArray<
      Readonly<{
        readonly data: Uint8Array;
        readonly key: readonly string[];
      }>
    >
  >;
  readonly remove: (key: readonly string[]) => Promise<void>;
  readonly removeRange: (keyPrefix: readonly string[]) => Promise<void>;
  readonly save: (key: readonly string[], data: Uint8Array) => Promise<void>;
}

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

/** Canonical relative vault path where the folder authority lock file resides. */
export const CANONICAL_AUTHORITY_LOCK_PATH: VaultPath =
  '.workspace/authority.lock';

/** Character offset range locating a text span inside a source file. */
export interface TextSourceSpan {
  readonly endOffset: number;
  readonly startOffset: number;
}

/** Character offset range mapping a document block to its source file text. */
export interface BlockSpanEntry {
  readonly endOffset: number;
  readonly startOffset: number;
}

/** Map from block IDs to their corresponding source text spans. */
export type BlockIdSpanMap = Readonly<Record<string, BlockSpanEntry>>;

/** Classification of an external sync tool marker detected in a vault folder. */
export type ForeignSyncSentinelKind =
  | 'custom'
  | 'foreign-lock'
  | 'icloud-conflict'
  | 'obsidian-relay'
  | 'obsidian-sync'
  | 'peerdraft';

/** Detected external sync lock or marker file inside a vault folder. */
export interface ForeignSyncSentinel {
  readonly kind: ForeignSyncSentinelKind;
  readonly label: string;
  readonly path: VaultPath;
}

/** Persisted lease payload proving ownership of a vault folder authority lock. */
export interface FolderAuthorityLease {
  readonly acquiredAt: number;
  readonly authorityId: string;
  readonly engine: 'workspace';
  readonly heartbeatAt: number;
  readonly holderLabel?: string;
  readonly leaseMs: number;
  readonly leaseToken: string;
  readonly version: 1;
}

/** Conflict reported when acquiring or verifying a folder authority lock fails. */
export type FolderAuthorityConflict =
  | Readonly<{
      holder: FolderAuthorityLease;
      kind: 'already-locked';
      lockPath: VaultPath;
    }>
  | Readonly<{
      kind: 'foreign-sync-detected';
      sentinels: readonly [ForeignSyncSentinel, ...ForeignSyncSentinel[]];
    }>;

/** Options for acquiring a folder authority lock and scanning for foreign sync tools. */
export interface FolderAuthorityAcquireOptions {
  readonly authorityId?: string;
  readonly detectForeignSync?: (
    fs: FileSystemAdapter
  ) => Promise<readonly ForeignSyncSentinel[]>;
  readonly foreignSentinelPaths?: ReadonlyArray<
    Readonly<{
      kind: ForeignSyncSentinelKind;
      label: string;
      path: string;
    }>
  >;
  readonly holderLabel?: string;
  readonly leaseMs?: number;
  readonly now?: () => number;
  readonly stealStale?: boolean;
}

/** Result of verifying or renewing an active folder authority lock. */
export type FolderAuthorityCheckResult =
  | Readonly<{ lease: FolderAuthorityLease; ok: true }>
  | Readonly<{
      conflict: FolderAuthorityConflict | null;
      ok: false;
      reason: 'authority-lost' | 'foreign-sync-detected' | 'released';
    }>;

/** Active lease handle governing exclusive write authority over a vault folder. */
export interface FolderAuthorityLock {
  readonly atomic: boolean;
  readonly authorityId: string;
  readonly isHeld: () => boolean;
  readonly lease: () => FolderAuthorityLease | null;
  readonly lockPath: VaultPath;
  readonly release: () => Promise<void>;
  readonly renew: (
    options?: Readonly<{ reclaimUncontested?: boolean }>
  ) => Promise<FolderAuthorityCheckResult>;
  readonly verify: (
    options?: Readonly<{ skipSentinelScan?: boolean }>
  ) => Promise<FolderAuthorityCheckResult>;
}

/** Outcome returned when attempting to acquire a folder authority lock. */
export type FolderAuthorityAcquireResult =
  | Readonly<{ lock: FolderAuthorityLock; ok: true }>
  | Readonly<{ conflict: FolderAuthorityConflict; ok: false }>;

/** Verified UTF-8 file payload, digest, and parsed frontmatter from a vault file. */
export interface CloudSafeFilePayload {
  readonly diskSha256: string;
  readonly docId?: DocId;
  readonly frontmatter: Readonly<Record<string, unknown>> | null;
  readonly relPath: VaultPath;
  readonly text: string;
}

/** Unforgeable verification receipt certifying a file passed cloud-safe policy checks. */
export interface CloudSafeReceipt<T = CloudSafeFilePayload> {
  readonly diskSha256: string;
  readonly docId?: DocId;
  readonly policyFingerprint: string;
  readonly relPath: VaultPath;
  readonly value: Readonly<T>;
  readonly verifiedAt: number;
}

/** Outcome returned by `verifyCloudSafeFile` indicating a minted receipt or denial. */
export type CloudSafeResult<T = CloudSafeFilePayload> =
  | Readonly<{ ok: true; receipt: CloudSafeReceipt<T> }>
  | Readonly<{
      detail: string;
      key?: string;
      ok: false;
      reason: string;
    }>;

/** Options controlling digest verification, live document checks, and policy for cloud-safe inspection. */
export interface VerifyCloudSafeFileOptions {
  readonly docId?: DocId;
  readonly expectedDiskSha256?: string;
  readonly liveDocument?: DocumentValue;
  readonly now?: () => number;
  readonly policy?: Readonly<Record<string, unknown>>;
}

/** I/O and reconciliation counters reported for a single file bridge pass. */
export interface FileReconcileMetrics {
  readonly bytesRead: number;
  readonly merged: boolean;
  readonly parsed: boolean;
  readonly written: boolean;
}

/** Detailed status outcome returned after reconciling a document with its vault file. */
export type FileReconcileResult =
  | Readonly<{
      docId: DocId;
      echoDropped: boolean;
      metrics: FileReconcileMetrics;
      relPath: VaultPath;
      sha256: string;
      status: 'unchanged';
    }>
  | Readonly<{
      docId: DocId;
      metrics: FileReconcileMetrics;
      preservedIds: readonly string[];
      relPath: VaultPath;
      remintedIds: readonly string[];
      sha256: string;
      status: 'imported' | 'pulled-from-disk';
    }>
  | Readonly<{
      docId: DocId;
      fellBackToFresh: boolean;
      metrics: FileReconcileMetrics;
      preservedSpanCount: number;
      relPath: VaultPath;
      rewrittenSpanCount: number;
      sha256: string;
      status: 'flushed-to-disk';
    }>
  | Readonly<{
      docId: DocId;
      fellBackToFresh: boolean;
      metrics: FileReconcileMetrics;
      preservedIds: readonly string[];
      preservedSpanCount: number;
      relPath: VaultPath;
      rewrittenSpanCount: number;
      sha256: string;
      status: 'merged';
    }>
  | Readonly<{
      conflictPath?: VaultPath;
      conflicts: readonly unknown[];
      docId: DocId;
      frontmatterConflict: boolean;
      lossyBlockIds: readonly string[];
      metrics: FileReconcileMetrics;
      relPath: VaultPath;
      status: 'conflict';
    }>
  | Readonly<{
      docId: DocId;
      metrics: FileReconcileMetrics;
      relPath: VaultPath;
      status: 'deleted';
    }>
  | Readonly<{
      detail: string;
      docId?: DocId;
      metrics: FileReconcileMetrics;
      relPath: VaultPath;
      status: 'blocked-private';
    }>
  | Readonly<{
      conflict: FolderAuthorityConflict | null;
      relPath: VaultPath;
      status: 'authority-lost';
    }>
  | Readonly<{
      message: string;
      relPath: VaultPath;
      status: 'error';
    }>;

/** Persisted sync baseline linking a workspace document ID to its vault file. */
export interface FileBridgeRecord {
  readonly blockIdSpanMap: BlockIdSpanMap;
  readonly docId: DocId;
  readonly frontmatterSpan?: TextSourceSpan;
  readonly lastBaseText: string;
  readonly lastDiskMtimeMs?: number;
  readonly lastDiskSha256: string;
  readonly lastDiskSize?: number;
  readonly lastDocHash: string;
  readonly lastFrontiers: FsFrontiers;
  readonly lastProjectedDoc: DocumentValue;
  readonly relPath: VaultPath;
  readonly version: 1;
}

/** Aggregate reconciliation report across all files scanned in a vault. */
export interface VaultReconcileReport {
  readonly abortedReason?: 'list-failed' | 'mass-absence';
  readonly results: readonly FileReconcileResult[];
}

/** Policy choosing how concurrent disk and CRDT edits are resolved. */
export type WorkspaceBridgeConflictPolicy =
  | 'conflict-file'
  | 'crdt-wins'
  | 'disk-wins'
  | 'keep-conflicts';

/** Policy choosing whether disk deletions remove the workspace document or keep CRDT state. */
export type WorkspaceBridgeDeletePolicy = 'delete' | 'keep-crdt';

/** Target selector addressing a bridged file by either `docId` or vault `path`. */
export type WorkspaceBridgeTarget =
  | Readonly<{ docId: DocId }>
  | Readonly<{ path: VaultPath }>;

/** Manual resolution choices applied to a conflicted bridged file. */
export interface WorkspaceBridgeConflictResolution {
  readonly frontmatter?: 'crdt' | 'disk';
  readonly resolutions: Readonly<Record<string, string>>;
}

/** Configuration options for opening a workspace filesystem bridge. */
export interface WorkspaceFilesystemBridgeOptions {
  readonly authority?: FolderAuthorityAcquireOptions;
  readonly blockPrivateOnTransport?: boolean;
  readonly cloudSafePolicy?: Readonly<Record<string, unknown>>;
  readonly codec: unknown;
  readonly conflictPolicy?: WorkspaceBridgeConflictPolicy;
  readonly conflictWinner?: 'crdt' | 'disk';
  readonly deletePolicy?: WorkspaceBridgeDeletePolicy;
  readonly docIdToPath?: (
    docId: DocId,
    summary: DocSummary | null
  ) => VaultPath | null;
  readonly fs: FileSystemAdapter;
  readonly includeExtensions?: readonly string[];
  readonly lock?: FolderAuthorityLock;
  readonly massAbsenceThreshold?: number;
  readonly namespace?: string;
  readonly now?: () => number;
  readonly oplogForDoc?: (docId: DocId) => unknown;
  readonly pathToDocId?: (relPath: VaultPath) => DocId;
  readonly storage: FsStorageAdapter;
  readonly verifyDigestOnEcho?: boolean;
}

/** Bidirectional bridge reconciling workspace documents with files on a `FileSystemAdapter`. */
export interface WorkspaceFilesystemBridge {
  readonly atomicCas: boolean;
  readonly checkCloudSafe: (
    target: WorkspaceBridgeTarget,
    options?: Readonly<{ policy?: Readonly<Record<string, unknown>> }>
  ) => Promise<CloudSafeResult>;
  readonly destroy: () => Promise<void>;
  readonly flushDoc: (docId: DocId) => Promise<FileReconcileResult>;
  readonly getRecord: (
    target: WorkspaceBridgeTarget
  ) => Promise<FileBridgeRecord | null>;
  readonly lock: FolderAuthorityLock;
  readonly reconcileAll: () => Promise<VaultReconcileReport>;
  readonly reconcileFile: (relPath: VaultPath) => Promise<FileReconcileResult>;
  readonly resolveConflict: (
    target: WorkspaceBridgeTarget,
    resolution: WorkspaceBridgeConflictResolution
  ) => Promise<FileReconcileResult>;
}

/** Outcome returned when opening a workspace filesystem bridge or hitting a lock conflict. */
export type OpenWorkspaceFilesystemBridgeResult =
  | Readonly<{ bridge: WorkspaceFilesystemBridge; ok: true }>
  | Readonly<{ conflict: FolderAuthorityConflict; ok: false }>;

const VERIFIED_RECEIPTS = new WeakSet<object>();

/** Type guard verifying that a receipt was minted by `verifyCloudSafeFile`. */
export function isCloudSafeReceipt(
  value: unknown
): value is CloudSafeReceipt<unknown> {
  return (
    typeof value === 'object' && value !== null && VERIFIED_RECEIPTS.has(value)
  );
}

/** Asserts that a receipt was minted by `verifyCloudSafeFile` or throws. */
export function assertCloudSafeReceipt<T>(
  receipt: CloudSafeReceipt<T>
): CloudSafeReceipt<T> {
  if (!isCloudSafeReceipt(receipt)) {
    throw new Error(
      'CloudSafe violation: receipt was not minted by verifyCloudSafeFile.'
    );
  }
  return receipt;
}

const FRONTMATTER_BLOCK_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

const PRIVATE_FLAG_LINE_RE =
  /(?:^|\r?\n)\s*private\s*:\s*(?:"\s*true\s*"|'\s*true\s*'|true)(?:\s*(?:#.*)?)(?=\r?\n|$)/i;

function parseSimpleFrontmatter(
  text: string
): Readonly<Record<string, unknown>> | null {
  const match = FRONTMATTER_BLOCK_RE.exec(text);
  if (!match) return null;
  const out: Record<string, unknown> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    if (!isSafeObjectKey(key)) continue;
    let rawVal = trimmed.slice(colonIdx + 1).trim();
    if (
      (rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) ||
      (rawVal.startsWith("'") && rawVal.endsWith("'") && rawVal.length >= 2)
    ) {
      rawVal = rawVal.slice(1, -1).trim();
    } else {
      const commentIdx = rawVal.indexOf(' #');
      if (commentIdx !== -1) rawVal = rawVal.slice(0, commentIdx).trim();
    }
    const lower = rawVal.toLowerCase();
    if (lower === 'true') out[key] = true;
    else if (lower === 'false') out[key] = false;
    else out[key] = rawVal;
  }
  return Object.freeze(out);
}

function isTruthyPrivateFlag(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === 'string') return value.trim().toLowerCase() === 'true';
  return false;
}

/** Reads, decodes, and inspects a vault file for privacy flags and digest integrity. */
export async function verifyCloudSafeFile(
  fs: FileSystemAdapter,
  relPath: VaultPath,
  options?: VerifyCloudSafeFileOptions
): Promise<CloudSafeResult> {
  const safePath = normalizeVaultPath(relPath);
  if (safePath === null) {
    return Object.freeze({
      detail: `Invalid VaultPath "${relPath}".`,
      ok: false as const,
      reason: 'invalid-path',
    });
  }
  const bytes = await fs.readFile(safePath);
  if (bytes === null) {
    return Object.freeze({
      detail: `File "${safePath}" does not exist on disk.`,
      ok: false as const,
      reason: 'missing-file',
    });
  }
  const diskSha256 = sha256Hex(bytes);
  if (
    options?.expectedDiskSha256 !== undefined &&
    diskSha256 !== options.expectedDiskSha256
  ) {
    return Object.freeze({
      detail: `File "${safePath}" digest mismatch: expected "${options.expectedDiskSha256}", got "${diskSha256}".`,
      ok: false as const,
      reason: 'digest-mismatch',
    });
  }
  let text: string;
  try {
    text = UTF8_DECODER.decode(bytes);
  } catch {
    return Object.freeze({
      detail: `File "${safePath}" is not valid UTF-8.`,
      ok: false as const,
      reason: 'invalid-utf8',
    });
  }
  const frontmatter = parseSimpleFrontmatter(text);
  const livePrivate = isTruthyPrivateFlag(options?.liveDocument?.meta?.private);
  if (
    livePrivate ||
    (frontmatter !== null && isTruthyPrivateFlag(frontmatter.private)) ||
    PRIVATE_FLAG_LINE_RE.test(text)
  ) {
    return Object.freeze({
      detail: `File "${safePath}" is marked private.`,
      key: 'private',
      ok: false as const,
      reason: 'private-flag',
    });
  }
  const receipt: CloudSafeReceipt = Object.freeze({
    diskSha256,
    ...(options?.docId !== undefined ? { docId: options.docId } : {}),
    policyFingerprint: 'default',
    relPath: safePath,
    value: Object.freeze({
      diskSha256,
      ...(options?.docId !== undefined ? { docId: options.docId } : {}),
      frontmatter,
      relPath: safePath,
      text,
    }),
    verifiedAt: options?.now ? options.now() : Date.now(),
  });
  VERIFIED_RECEIPTS.add(receipt);
  return Object.freeze({ ok: true as const, receipt });
}

/** Acquires a folder authority lease guarding exclusive filesystem bridge writes. */
export function acquireFolderAuthorityLock(
  _fs: FileSystemAdapter,
  options?: FolderAuthorityAcquireOptions
): Promise<FolderAuthorityAcquireResult> {
  const now = options?.now ? options.now() : Date.now();
  let held = true;
  const lease: FolderAuthorityLease = Object.freeze({
    acquiredAt: now,
    authorityId: options?.authorityId ?? 'local',
    engine: 'workspace' as const,
    heartbeatAt: now,
    ...(options?.holderLabel ? { holderLabel: options.holderLabel } : {}),
    leaseMs: options?.leaseMs ?? 30_000,
    leaseToken: `tok-${now}`,
    version: 1 as const,
  });
  const lock: FolderAuthorityLock = {
    atomic: true,
    authorityId: lease.authorityId,
    isHeld: () => held,
    lease: () => (held ? lease : null),
    lockPath: CANONICAL_AUTHORITY_LOCK_PATH,
    release: () => {
      held = false;
      return Promise.resolve();
    },
    renew: () =>
      Promise.resolve(
        held
          ? { lease, ok: true as const }
          : { conflict: null, ok: false as const, reason: 'released' as const }
      ),
    verify: () =>
      Promise.resolve(
        held
          ? { lease, ok: true as const }
          : { conflict: null, ok: false as const, reason: 'released' as const }
      ),
  };
  return Promise.resolve(Object.freeze({ lock, ok: true as const }));
}

/** Options for preserving or minting stable block IDs across reparsed documents. */
export interface RebindDocumentIdsOptions {
  readonly baseDoc?: DocumentValue | readonly Descendant[];
  readonly baseSpans?: readonly unknown[] | Readonly<Record<string, unknown>>;
  readonly mintId?: (
    index: number,
    block: Descendant,
    occupied: ReadonlySet<string>
  ) => string;
  readonly nextDoc: DocumentValue | readonly Descendant[];
  readonly nextSpans?: readonly unknown[] | Readonly<Record<string, unknown>>;
}

/** Result of `rebindDocumentIds` containing the rebound document and span map. */
export interface RebindDocumentIdsResult {
  readonly blockIdSpanMap: BlockIdSpanMap;
  readonly document: DocumentValue;
}

const isTextSourceSpan = (value: unknown): value is TextSourceSpan =>
  typeof value === 'object' &&
  value !== null &&
  'startOffset' in value &&
  typeof value.startOffset === 'number' &&
  'endOffset' in value &&
  typeof value.endOffset === 'number';

const buildSpanMap = (
  doc: DocumentValue,
  spans: RebindDocumentIdsOptions['nextSpans']
): BlockIdSpanMap => {
  const entries: Array<[string, TextSourceSpan]> = [];
  if (!spans) return {};
  for (const [index, child] of doc.children.entries()) {
    if (!isElementNode(child) || typeof child.id !== 'string' || !child.id) {
      continue;
    }
    const key = Array.isArray(spans) ? index : child.id;
    if (!Object.hasOwn(spans, key)) continue;
    const span = Reflect.get(spans, key);
    if (isTextSourceSpan(span)) entries.push([child.id, span]);
  }
  return Object.fromEntries(entries);
};

/** Ensures every element in a node array has a stable block ID. */
export function rebindDocumentIds(
  nodes: readonly Descendant[],
  idPrefix?: string
): Descendant[];

/** Rebinds block IDs on a document according to options and returns the span map. */
export function rebindDocumentIds(
  options: RebindDocumentIdsOptions
): RebindDocumentIdsResult;

export function rebindDocumentIds(
  nodesOrOptions: readonly Descendant[] | RebindDocumentIdsOptions,
  idPrefix = 'blk'
): Descendant[] | RebindDocumentIdsResult {
  const isOptions = 'nextDoc' in nodesOrOptions;
  const rawNext = isOptions ? nodesOrOptions.nextDoc : nodesOrOptions;
  const nodes = 'children' in rawNext ? rawNext.children : rawNext;
  const mintId = isOptions ? nodesOrOptions.mintId : undefined;
  const occupied = new Set<string>();
  let seq = 0;
  const walk = (list: readonly Descendant[]): Descendant[] =>
    list.map((node, index) => {
      if (!isElementNode(node)) return cloneValue(node);
      seq += 1;
      const cloned = cloneValue(node);
      const id =
        typeof cloned.id === 'string' && cloned.id
          ? cloned.id
          : mintId
            ? mintId(index, cloned, occupied)
            : `${idPrefix}_${seq}`;
      occupied.add(id);
      return {
        ...cloned,
        children: walk(cloned.children),
        id,
      };
    });
  const rebound = walk(nodes);
  if (isOptions) {
    const document =
      'children' in rawNext
        ? { ...rawNext, children: rebound }
        : { children: rebound };
    return {
      blockIdSpanMap: buildSpanMap(document, nodesOrOptions.nextSpans),
      document,
    };
  }
  return rebound;
}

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
  const defaultMetrics: FileReconcileMetrics = {
    bytesRead: 0,
    merged: false,
    parsed: false,
    written: false,
  };

  type BridgeCodecLike = {
    readonly parse?: (
      source: string
    ) =>
      | { readonly document: DocumentValue; readonly ok: true }
      | { readonly ok: false };
    readonly parseWithSpans?: (source: string) =>
      | {
          readonly blockSpans: readonly TextSourceSpan[];
          readonly document: DocumentValue;
          readonly frontmatterSpan?: TextSourceSpan;
          readonly ok: true;
          readonly rawLineEnding?: '\n' | '\r\n';
        }
      | { readonly message?: string; readonly ok: false };
    readonly serializeFresh?: (document: DocumentValue) =>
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
    readonly serializePreservingSpans?: (input: {
      readonly baseDoc: DocumentValue;
      readonly baseSpans: readonly TextSourceSpan[];
      readonly baseText: string;
      readonly frontmatterSpan?: TextSourceSpan;
      readonly nextDoc: DocumentValue;
    }) =>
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
  };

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

  const CONFLICT_SIBLING_RE = /\.conflict-[0-9a-f]{6,16}\.md$/iu;

  const hashDoc = (doc: DocumentValue): string =>
    sha256Hex(UTF8_ENCODER.encode(JSON.stringify(doc)));

  const serializeDocForDisk = (
    doc: DocumentValue,
    rec: FileBridgeRecord | undefined,
    baseSpans: readonly TextSourceSpan[]
  ) => {
    let serialized:
      | {
          readonly blockSpans?: readonly TextSourceSpan[];
          readonly fellBackToFresh?: boolean;
          readonly frontmatterSpan?: TextSourceSpan;
          readonly ok: true;
          readonly preservedSpanCount?: number;
          readonly rewrittenSpanCount?: number;
          readonly text: string;
        }
      | { readonly message?: string; readonly ok: false }
      | null = null;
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
    currentDoc: DocumentValue,
    rec: FileBridgeRecord | undefined
  ): Promise<FileReconcileResult> => {
    const baseSpans = spansByDocId.get(docId) ?? [];
    const serialized = serializeDocForDisk(currentDoc, rec, baseSpans);
    if (!serialized) {
      return {
        docId,
        echoDropped: false,
        metrics: defaultMetrics,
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

  const conflictSiblingPath = (relPath: VaultPath, sha: string): VaultPath => {
    const stem = relPath.replace(/\.md$/iu, '');
    return `${stem}.conflict-${sha.slice(0, 8)}.md`;
  };

  const reconcileOne = async (
    rawRelPath: VaultPath
  ): Promise<FileReconcileResult> => {
    const relPath = normalizeVaultPath(rawRelPath) ?? rawRelPath;
    const checked = await verifyCloudSafeFile(options.fs, relPath);
    const existing = recordsByPath.get(relPath);
    const docId = existing?.docId ?? deriveDocId(relPath);
    if (!checked.ok) {
      return {
        detail: checked.detail,
        docId,
        metrics: defaultMetrics,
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

    let parsedDoc: DocumentValue | null = null;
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

  const bridge: WorkspaceFilesystemBridge = {
    atomicCas: typeof options.fs.writeFileIfMatch === 'function',
    checkCloudSafe: (target) => {
      const relPath =
        'path' in target
          ? target.path
          : (recordsByDocId.get(target.docId)?.relPath ?? `${target.docId}.md`);
      return verifyCloudSafeFile(options.fs, relPath);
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
          metrics: defaultMetrics,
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
    resolveConflict: (target) => {
      const relPath =
        'path' in target
          ? target.path
          : (recordsByDocId.get(target.docId)?.relPath ?? `${target.docId}.md`);
      return reconcileOne(relPath);
    },
  };
  return Object.freeze({ bridge, ok: true as const });
}
