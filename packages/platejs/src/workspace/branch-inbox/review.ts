import { compareStrings } from '../values';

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

export function normalizePath(rawPath: string): string {
  const cleaned = rawPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return 'untitled.md';
  return cleaned
    .split('/')
    .filter(
      (segment) => segment.length > 0 && segment !== '.' && segment !== '..'
    )
    .join('/');
}

/**
 * Builds a deterministic, sorted collapsible folder tree over branch file entries.
 */
export function buildBranchFolderTree(
  files: readonly BranchInboxFileEntry[]
): BranchFolderNode {
  interface MutableFolder {
    files: BranchInboxFileEntry[];
    folders: Map<string, MutableFolder>;
    name: string;
    path: string;
  }

  const root: MutableFolder = {
    files: [],
    folders: new Map(),
    name: '',
    path: '',
  };

  const sortedFiles = [...files].sort((a, b) => {
    const pathCmp = compareStrings(
      normalizePath(a.path),
      normalizePath(b.path)
    );
    if (pathCmp !== 0) return pathCmp;
    return compareStrings(a.docId, b.docId);
  });

  for (const file of sortedFiles) {
    const normalized = normalizePath(file.path);
    const segments = normalized.split('/');
    let cursor = root;
    let currentPath = '';
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i];
      if (!seg) continue;
      currentPath = currentPath ? `${currentPath}/${seg}` : seg;
      let child = cursor.folders.get(seg);
      if (!child) {
        child = {
          files: [],
          folders: new Map(),
          name: seg,
          path: currentPath,
        };
        cursor.folders.set(seg, child);
      }
      cursor = child;
    }
    cursor.files.push({ ...file, path: normalized });
  }

  const finalize = (folder: MutableFolder): BranchFolderNode => {
    const childFolders = [...folder.folders.values()]
      .sort((a, b) => compareStrings(a.name, b.name))
      .map(finalize);

    let approvedCount = 0;
    let blockedCount = 0;
    let pendingCount = 0;
    let rejectedCount = 0;
    let totalFiles = folder.files.length;

    for (const file of folder.files) {
      if (file.disposition === 'approved') approvedCount += 1;
      else if (file.disposition === 'blocked') blockedCount += 1;
      else if (file.disposition === 'rejected') rejectedCount += 1;
      else pendingCount += 1;
    }
    for (const child of childFolders) {
      approvedCount += child.approvedCount;
      blockedCount += child.blockedCount;
      pendingCount += child.pendingCount;
      rejectedCount += child.rejectedCount;
      totalFiles += child.totalFiles;
    }

    return {
      approvedCount,
      blockedCount,
      files: folder.files,
      folders: childFolders,
      name: folder.name,
      path: folder.path,
      pendingCount,
      rejectedCount,
      totalFiles,
    };
  };

  return finalize(root);
}

/**
 * Advisory write-set evaluation for MIT UI display and Pro prechecks.
 * Authoritative enforcement runs in Business `policy.workspaceSync`.
 */
export function evaluateBranchWriteSet(
  files: readonly BranchInboxFileEntry[],
  policy: BranchWriteSetPolicy
): BranchWriteSetEvaluation {
  const allowedSet =
    policy.allowedDocIds !== undefined ? new Set(policy.allowedDocIds) : null;
  const lockedSet = new Set(policy.lockedDocIds);
  const privateSet = new Set(policy.privateDocIds);
  const violations: BranchWriteSetViolation[] = [];
  const eligibleDocIds: string[] = [];
  const blockedDocIds: string[] = [];
  const evaluatedFiles: BranchInboxFileEntry[] = [];

  const overDocLimit =
    policy.maxDocs !== undefined &&
    Number.isFinite(policy.maxDocs) &&
    files.length > policy.maxDocs;

  for (const file of files) {
    let violationCode: BranchWriteSetViolationCode | undefined;
    let blockReason: string | undefined;

    if (file.cloudSafePrivate === true || privateSet.has(file.docId)) {
      violationCode = 'cloud-safe-private';
      blockReason = `CloudSafe private document "${file.path}" cannot be modified by an agent branch.`;
    } else if (file.locked === true || lockedSet.has(file.docId)) {
      violationCode = 'doc-locked';
      blockReason = `Locked document "${file.path}" cannot be modified in this branch.`;
    } else if (file.changeKind === 'created' && policy.allowCreate === false) {
      violationCode = 'create-denied';
      blockReason = `Agent branch creation of "${file.path}" is denied by write-set policy.`;
    } else if (file.changeKind === 'deleted' && policy.allowDelete === false) {
      violationCode = 'delete-denied';
      blockReason = `Agent branch deletion of "${file.path}" is denied by write-set policy.`;
    } else if (allowedSet !== null && !allowedSet.has(file.docId)) {
      violationCode = 'out-of-scope';
      blockReason = `"${file.path}" is outside the branch's authorized write set.`;
    } else if (overDocLimit) {
      violationCode = 'doc-limit-exceeded';
      blockReason = `Branch touches ${files.length} docs, exceeding maxDocs (${policy.maxDocs}).`;
    }

    if (violationCode && blockReason) {
      violations.push({
        code: violationCode,
        docId: file.docId,
        message: blockReason,
        path: file.path,
      });
      blockedDocIds.push(file.docId);
      evaluatedFiles.push({
        ...file,
        blockReason,
        disposition: 'blocked',
        violationCode,
      });
    } else {
      eligibleDocIds.push(file.docId);
      evaluatedFiles.push({
        ...file,
        disposition:
          file.disposition === 'blocked' ? 'pending' : file.disposition,
      });
    }
  }

  return {
    blockedDocIds: blockedDocIds.sort(compareStrings),
    eligibleDocIds: eligibleDocIds.sort(compareStrings),
    files: evaluatedFiles,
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
  expectedPin?: Readonly<{ baseRevision?: string; headDigest?: string }>
): readonly BranchInboxFileEntry[] {
  return files.map((file) => {
    if (file.docId !== docId) return file;
    if (file.disposition === 'blocked') return file;
    if (
      expectedPin?.baseRevision !== undefined &&
      file.baseRevision !== expectedPin.baseRevision
    ) {
      return { ...file, disposition: 'pending' };
    }
    if (
      expectedPin?.headDigest !== undefined &&
      file.headDigest !== expectedPin.headDigest
    ) {
      return { ...file, disposition: 'pending' };
    }
    return { ...file, disposition };
  });
}

/**
 * Applies a bulk disposition across all non-blocked files, never approving
 * files blocked by write-set fences.
 */
export function decideAllBranchFiles(
  files: readonly BranchInboxFileEntry[],
  disposition: 'approved' | 'pending' | 'rejected'
): readonly BranchInboxFileEntry[] {
  return files.map((file) => {
    if (file.disposition === 'blocked') return file;
    return { ...file, disposition };
  });
}

/**
 * Reconciles reviewer dispositions when branch files refresh: any file whose
 * `baseRevision`, `headDigest`, or `changeKind` changed resets to `'pending'`.
 */
export function reconcileBranchFilePins(
  previous: readonly BranchInboxFileEntry[],
  next: readonly BranchInboxFileEntry[]
): readonly BranchInboxFileEntry[] {
  const prevById = new Map<string, BranchInboxFileEntry>();
  for (const file of previous) {
    prevById.set(file.docId, file);
  }
  return next.map((file) => {
    if (file.disposition === 'blocked') return file;
    const prev = prevById.get(file.docId);
    if (!prev || prev.disposition === 'blocked') {
      return { ...file, disposition: 'pending' };
    }
    const unchangedPin =
      prev.changeKind === file.changeKind &&
      prev.baseRevision === file.baseRevision &&
      prev.headDigest === file.headDigest;
    return unchangedPin
      ? { ...file, disposition: prev.disposition }
      : { ...file, disposition: 'pending' };
  });
}
