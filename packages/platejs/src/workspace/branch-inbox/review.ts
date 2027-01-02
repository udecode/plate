import { cleanPath, compareStrings } from '../../internal/engine-kit';

/** Allowed branch doc change kind values ('created' | 'deleted' | 'modified') in the workspace branch review inbox and diff summary engine. */
export type BranchDocChangeKind = 'created' | 'deleted' | 'modified';

/** Allowed branch file disposition values ('approved' | 'blocked' | 'pending' | 'rejected') in the workspace branch review inbox and diff summary engine. */
export type BranchFileDisposition =
  | 'approved'
  | 'blocked'
  | 'pending'
  | 'rejected';

/** Allowed branch write set violation code values ('cloud-safe-private' | 'create-denied' | 'delete-denied' | 'doc-limit-exceeded' | 'doc-locked' (8 variants)) in the workspace branch review inbox and diff summary engine. */
export type BranchWriteSetViolationCode =
  | 'cloud-safe-private'
  | 'create-denied'
  | 'delete-denied'
  | 'doc-limit-exceeded'
  | 'doc-locked'
  | 'locked-block-tamper'
  | 'out-of-scope'
  | 'refactor-limit-exceeded';

/** Interface defining branch inbox file entry in the workspace branch review inbox and diff summary engine. */
export interface BranchInboxFileEntry {
  readonly addedCount: number;
  readonly baseRevision?: string;
  readonly blockReason?: string;
  readonly changeKind: BranchDocChangeKind;
  readonly cloudSafePrivate?: boolean;
  readonly disposition: BranchFileDisposition;
  readonly docId: string;
  readonly headDigest?: string;
  readonly hunkCount: number;
  readonly locked?: boolean;
  readonly path: string;
  readonly readOnly?: boolean;
  readonly removedCount: number;
  readonly title: string;
  readonly violationCode?: BranchWriteSetViolationCode;
}

/** Interface defining branch folder node in the workspace branch review inbox and diff summary engine. */
export interface BranchFolderNode {
  readonly approvedCount: number;
  readonly blockedCount: number;
  readonly files: readonly BranchInboxFileEntry[];
  readonly folders: readonly BranchFolderNode[];
  readonly name: string;
  readonly path: string;
  readonly pendingCount: number;
  readonly rejectedCount: number;
  readonly totalFiles: number;
}

/** Interface defining branch write set policy in the workspace branch review inbox and diff summary engine. */
export interface BranchWriteSetPolicy {
  readonly allowCreate?: boolean;
  readonly allowDelete?: boolean;
  readonly allowedDocIds?: readonly string[];
  readonly lockedDocIds?: readonly string[];
  readonly maxDocs?: number;
  readonly maxRefactorReplacements?: number;
  readonly privateDocIds?: readonly string[];
}

/** Interface defining branch write set violation in the workspace branch review inbox and diff summary engine. */
export interface BranchWriteSetViolation {
  readonly code: BranchWriteSetViolationCode;
  readonly docId: string;
  readonly message: string;
  readonly path: string;
}

/** Interface defining branch write set evaluation in the workspace branch review inbox and diff summary engine. */
export interface BranchWriteSetEvaluation {
  readonly blockedDocIds: readonly string[];
  readonly eligibleDocIds: readonly string[];
  readonly files: readonly BranchInboxFileEntry[];
  readonly ok: boolean;
  readonly violations: readonly BranchWriteSetViolation[];
}

export const normalizePath = (path: string): string =>
  cleanPath(path) || 'untitled.md';

/** Builds the folder at `path` from all files below it. */
function buildFolder(
  path: string,
  files: readonly BranchInboxFileEntry[]
): BranchFolderNode {
  const prefix = path && `${path}/`;
  const ownFiles: BranchInboxFileEntry[] = [];
  const filesByFolder = new Map<string, BranchInboxFileEntry[]>();
  for (const file of files) {
    const end = file.path.indexOf('/', prefix.length);
    const folder = file.path.slice(0, end);
    const list = filesByFolder.get(folder) ?? [];
    if (end !== -1) filesByFolder.set(folder, list);
    (end === -1 ? ownFiles : list).push(file);
  }
  const count = (disposition: BranchFileDisposition) =>
    files.filter((file) => file.disposition === disposition).length;
  return {
    approvedCount: count('approved'),
    blockedCount: count('blocked'),
    files: ownFiles,
    folders: [...filesByFolder]
      .sort(([a], [b]) => compareStrings(a, b))
      .map(([folder, list]) => buildFolder(folder, list)),
    name: path.slice(path.lastIndexOf('/') + 1),
    path,
    pendingCount: count('pending'),
    rejectedCount: count('rejected'),
    totalFiles: files.length,
  };
}
/**
 * Builds a deterministic, sorted collapsible folder tree over branch file entries.
 */
export function buildBranchFolderTree(
  files: readonly BranchInboxFileEntry[]
): BranchFolderNode {
  const sorted = files
    .map((file) => ({ ...file, path: normalizePath(file.path) }))
    .sort(
      (a, b) =>
        compareStrings(a.path, b.path) || compareStrings(a.docId, b.docId)
    );
  return buildFolder('', sorted);
}

/**
 * Advisory write-set evaluation for MIT UI display and Pro prechecks.
 * Authoritative enforcement runs in Business `policy.workspaceSync`.
 */
export function evaluateBranchWriteSet(
  files: readonly BranchInboxFileEntry[],
  policy: BranchWriteSetPolicy
): BranchWriteSetEvaluation {
  const {
    allowCreate,
    allowDelete,
    allowedDocIds,
    maxDocs = Infinity,
  } = policy;
  const allowedIds = allowedDocIds && new Set(allowedDocIds);
  const lockedIds = new Set(policy.lockedDocIds);
  const privateIds = new Set(policy.privateDocIds);
  const findViolation = ({
    changeKind,
    cloudSafePrivate,
    docId,
    locked,
    path,
  }: BranchInboxFileEntry):
    | readonly [BranchWriteSetViolationCode, string]
    | null => {
    if (cloudSafePrivate || privateIds.has(docId)) {
      return [
        'cloud-safe-private',
        `CloudSafe private document "${path}" cannot be modified by an agent branch.`,
      ];
    }
    if (locked || lockedIds.has(docId)) {
      const message = `Locked document "${path}" cannot be modified in this branch.`;
      return ['doc-locked', message];
    }
    if (changeKind === 'created' && allowCreate === false) {
      const message = `Agent branch creation of "${path}" is denied by write-set policy.`;
      return ['create-denied', message];
    }
    if (changeKind === 'deleted' && allowDelete === false) {
      const message = `Agent branch deletion of "${path}" is denied by write-set policy.`;
      return ['delete-denied', message];
    }
    if (allowedIds && !allowedIds.has(docId)) {
      const message = `"${path}" is outside the branch's authorized write set.`;
      return ['out-of-scope', message];
    }
    if (files.length <= maxDocs) return null;
    const message = `Branch touches ${files.length} docs, exceeding maxDocs (${maxDocs}).`;
    return ['doc-limit-exceeded', message];
  };

  const violations: BranchWriteSetViolation[] = [];
  const eligibleDocIds: string[] = [];
  const evaluated = files.map((file): BranchInboxFileEntry => {
    const { disposition, docId, path } = file;
    const [code, message] = findViolation(file) ?? [];
    if (code && message) {
      violations.push({ code, docId, message, path });
      return {
        ...file,
        blockReason: message,
        disposition: 'blocked',
        violationCode: code,
      };
    }
    eligibleDocIds.push(docId);
    const isBlocked = disposition === 'blocked';
    return { ...file, disposition: isBlocked ? 'pending' : disposition };
  });
  return {
    blockedDocIds: violations.map(({ docId }) => docId).sort(compareStrings),
    eligibleDocIds: eligibleDocIds.sort(compareStrings),
    files: evaluated,
    ok: violations.length === 0,
    violations,
  };
}

/**
 * Applies a reviewer disposition to one non-blocked file, optionally requiring
 * its `(baseRevision, headDigest)` pin to match the reviewed version.
 */
export function applyFileDisposition(
  files: readonly BranchInboxFileEntry[],
  docId: string,
  disposition: Exclude<BranchFileDisposition, 'blocked'>,
  expectedPin: Readonly<{ baseRevision?: string; headDigest?: string }> = {}
): readonly BranchInboxFileEntry[] {
  return files.map((file) => {
    if (file.docId !== docId || file.disposition === 'blocked') return file;
    const { baseRevision = file.baseRevision, headDigest = file.headDigest } =
      expectedPin;
    const isSame =
      baseRevision === file.baseRevision && headDigest === file.headDigest;
    return { ...file, disposition: isSame ? disposition : 'pending' };
  });
}

/**
 * Applies a bulk disposition across all non-blocked files, never approving
 * files blocked by write-set fences.
 */
export const decideAllBranchFiles = (
  files: readonly BranchInboxFileEntry[],
  disposition: 'approved' | 'pending' | 'rejected'
): readonly BranchInboxFileEntry[] =>
  files.map((file) =>
    file.disposition === 'blocked' ? file : { ...file, disposition }
  );

/**
 * Reconciles reviewer dispositions when branch files refresh: any file whose
 * `baseRevision`, `headDigest`, or `changeKind` changed resets to `'pending'`.
 */
export function reconcileBranchFilePins(
  previous: readonly BranchInboxFileEntry[],
  next: readonly BranchInboxFileEntry[]
): readonly BranchInboxFileEntry[] {
  const reviewed = new Map(previous.map((file) => [file.docId, file]));
  return next.map((file) => {
    const old = reviewed.get(file.docId);
    if (file.disposition === 'blocked') return file;
    const isSame =
      old?.changeKind === file.changeKind &&
      old.baseRevision === file.baseRevision &&
      old.headDigest === file.headDigest;
    const isKept = isSame && old.disposition !== 'blocked';
    return { ...file, disposition: isKept ? old.disposition : 'pending' };
  });
}
