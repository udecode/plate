/**
 * Brand-neutral, zero-import engine for multi-doc WorkspaceBranch review
 * inboxes, write-set evaluation, cross-doc comment triage, Plannotator-style
 * structured review feedback, rooted locked-block integrity checks, and atomic
 * workspace-wide find/replace planning.
 *
 * Byte-identical across MIT (`@plate/branch-inbox-engine`), Pro
 * (`@plate-pro/branch-review`), and Business (`@plate-business/security-kernel`).
 *
 * Security boundary note: MIT client-side evaluation (`evaluateBranchWriteSet`,
 * `planWorkspaceRefactor`) is advisory UI feedback; authoritative access
 * control, `CloudSafe` enforcement, and lock admission live in the Business
 * security kernel (`policy.workspaceSync`).
 */

export type BranchDocChangeKind = 'created' | 'deleted' | 'modified';

export type BranchFileDisposition =
  | 'approved'
  | 'blocked'
  | 'pending'
  | 'rejected';

export type BranchWriteSetViolationCode =
  | 'cloud-safe-private'
  | 'create-denied'
  | 'delete-denied'
  | 'doc-limit-exceeded'
  | 'doc-locked'
  | 'locked-block-tamper'
  | 'out-of-scope'
  | 'refactor-limit-exceeded';

export type BranchRootedDocument =
  | ReadonlyArray<Record<string, unknown>>
  | Readonly<{
      children: ReadonlyArray<Record<string, unknown>>;
      roots?: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>;
    }>;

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

export interface BranchWriteSetPolicy {
  readonly allowCreate?: boolean;
  readonly allowDelete?: boolean;
  readonly allowedDocIds?: readonly string[];
  readonly lockedDocIds?: readonly string[];
  readonly maxDocs?: number;
  readonly maxRefactorReplacements?: number;
  readonly privateDocIds?: readonly string[];
}

export interface BranchWriteSetViolation {
  readonly code: BranchWriteSetViolationCode;
  readonly docId: string;
  readonly message: string;
  readonly path: string;
}

export interface BranchWriteSetEvaluation {
  readonly blockedDocIds: readonly string[];
  readonly eligibleDocIds: readonly string[];
  readonly files: readonly BranchInboxFileEntry[];
  readonly ok: boolean;
  readonly violations: readonly BranchWriteSetViolation[];
}

export interface BranchReviewComment {
  readonly assignee?: string;
  readonly authorId: string;
  readonly blockId?: string;
  readonly body: string;
  readonly createdAt: number;
  readonly decision?: 'comment' | 'request-change';
  readonly docId: string;
  readonly docPath: string;
  readonly id: string;
  readonly quote?: string;
  readonly status: 'open' | 'resolved';
  readonly updatedAt: number;
  readonly visibility?: 'internal' | 'shared';
}

export interface BranchCommentFilter {
  readonly assignee?: string;
  readonly decision?: 'comment' | 'request-change';
  readonly docId?: string;
  readonly status?: 'all' | 'open' | 'resolved';
}

export interface BranchCommentDocGroup {
  readonly comments: readonly BranchReviewComment[];
  readonly docId: string;
  readonly docPath: string;
  readonly openCount: number;
  readonly requestChangeCount: number;
}

export interface BranchCommentTriageResult {
  readonly comments: readonly BranchReviewComment[];
  readonly groups: readonly BranchCommentDocGroup[];
  readonly openCount: number;
  readonly requestChangeCount: number;
  readonly resolvedCount: number;
  readonly totalCount: number;
}

export interface FormatBranchReviewFeedbackInput {
  readonly branchId: string;
  readonly branchTitle?: string;
  readonly comments: readonly BranchReviewComment[];
  readonly files: readonly BranchInboxFileEntry[];
  readonly summaryNote?: string;
}

export interface BranchReviewFeedbackPacket {
  readonly approvedDocIds: readonly string[];
  readonly blockedDocIds: readonly string[];
  readonly branchId: string;
  readonly markdown: string;
  readonly openCommentCount: number;
  readonly pendingDocIds: readonly string[];
  readonly rejectedDocIds: readonly string[];
  readonly requestChangeCount: number;
}

export interface WorkspaceRefactorQuery {
  readonly allowRegex?: boolean;
  readonly caseSensitive?: boolean;
  readonly find: string;
  readonly maxReplacements?: number;
  readonly regex?: boolean;
  readonly replace: string;
  readonly wholeWord?: boolean;
}

export interface WorkspaceRefactorDocInput {
  readonly cloudSafePrivate?: boolean;
  readonly docId: string;
  readonly document: BranchRootedDocument;
  readonly locked?: boolean;
  readonly lockedBlockIds?: readonly string[];
  readonly path: string;
  readonly readOnly?: boolean;
  readonly title: string;
}

export type WorkspaceRefactorSkipReason =
  | 'cloud-safe-private'
  | 'locked-block'
  | 'locked-doc'
  | 'read-only';

export interface WorkspaceRefactorMatchPreview {
  readonly afterSnippet: string;
  readonly beforeSnippet: string;
  readonly blockId?: string;
  readonly matchedText: string;
  readonly rootName: string;
}

export interface WorkspaceRefactorDocPlan {
  readonly docId: string;
  readonly lockedSkippedMatches: number;
  readonly matchCount: number;
  readonly nextDocument: BranchRootedDocument;
  readonly path: string;
  readonly previews: readonly WorkspaceRefactorMatchPreview[];
  readonly title: string;
}

export interface WorkspaceRefactorSkip {
  readonly docId: string;
  readonly path: string;
  readonly reason: WorkspaceRefactorSkipReason;
  readonly skippedCount: number;
  readonly title: string;
}

export interface WorkspaceRefactorPlan {
  readonly docs: readonly WorkspaceRefactorDocPlan[];
  readonly error?: string;
  readonly ok: boolean;
  readonly skipped: readonly WorkspaceRefactorSkip[];
  readonly totalMatches: number;
  readonly totalSkippedLockedMatches: number;
  readonly violationCode?: 'invalid-query' | 'refactor-limit-exceeded';
}

export interface LockedBlockViolation {
  readonly blockId: string;
  readonly kind:
    | 'child-root-modified'
    | 'deleted'
    | 'lock-flag-removed'
    | 'modified'
    | 'reordered'
    | 'reparented';
  readonly rootName: string;
}

export interface LockedBlockIntegrityResult {
  readonly ok: boolean;
  readonly violations: readonly LockedBlockViolation[];
}

const MAX_PATTERN_LENGTH = 256;
const MAX_AST_DEPTH = 64;
const MAX_AST_NODES = 10_000;
const MAX_PREVIEWS_PER_DOC = 12;
const DEFAULT_MAX_REFACTOR_REPLACEMENTS = 2000;
const FORBIDDEN_RECORD_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizePath(rawPath: string): string {
  const cleaned = rawPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return 'untitled.md';
  return cleaned
    .split('/')
    .filter(
      (segment) => segment.length > 0 && segment !== '.' && segment !== '..'
    )
    .join('/');
}

function isTextLeaf(
  node: unknown
): node is Record<string, unknown> & { text: string } {
  return isPlainRecord(node) && typeof node.text === 'string';
}

function isElementNode(node: unknown): node is Record<string, unknown> & {
  children: ReadonlyArray<Record<string, unknown>>;
} {
  return isPlainRecord(node) && Array.isArray(node.children);
}

function getNodeId(node: Record<string, unknown>): string | null {
  return typeof node.id === 'string' && node.id.length > 0 ? node.id : null;
}

function extractChildRootKeys(
  node: Record<string, unknown>
): readonly string[] {
  const keys: string[] = [];
  if (Array.isArray(node.childRoots)) {
    for (const entry of node.childRoots) {
      if (
        typeof entry === 'string' &&
        entry.length > 0 &&
        !FORBIDDEN_RECORD_KEYS.has(entry)
      ) {
        keys.push(entry);
      }
    }
  } else if (isPlainRecord(node.childRoots)) {
    for (const val of Object.values(node.childRoots)) {
      if (
        typeof val === 'string' &&
        val.length > 0 &&
        !FORBIDDEN_RECORD_KEYS.has(val)
      ) {
        keys.push(val);
      }
    }
  }
  return keys.sort(compareStrings);
}

function normalizeRootedDocument(doc: BranchRootedDocument): {
  readonly children: ReadonlyArray<Record<string, unknown>>;
  readonly isObjectForm: boolean;
  readonly roots: ReadonlyMap<string, ReadonlyArray<Record<string, unknown>>>;
} {
  const roots = new Map<string, ReadonlyArray<Record<string, unknown>>>();
  if (Array.isArray(doc)) {
    return { children: doc, isObjectForm: false, roots };
  }
  const obj = doc as Readonly<{
    children: ReadonlyArray<Record<string, unknown>>;
    roots?: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>;
  }>;
  const children = Array.isArray(obj.children) ? obj.children : [];
  if (isPlainRecord(obj.roots)) {
    const keys = Object.keys(obj.roots).sort(compareStrings);
    for (const key of keys) {
      if (FORBIDDEN_RECORD_KEYS.has(key)) continue;
      const val = obj.roots[key];
      if (Array.isArray(val)) {
        roots.set(key, val as ReadonlyArray<Record<string, unknown>>);
      }
    }
  }
  return { children, isObjectForm: true, roots };
}

function canonicalizeValue(
  value: unknown,
  roots: ReadonlyMap<string, ReadonlyArray<Record<string, unknown>>>,
  visitedRoots: Set<string>,
  depth: number
): string {
  if (depth > MAX_AST_DEPTH) return '"<depth-limit>"';
  if (value === null) return 'null';
  const kind = typeof value;
  if (kind === 'string' || kind === 'number' || kind === 'boolean') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeValue(item, roots, visitedRoots, depth + 1)).join(',')}]`;
  }
  if (isPlainRecord(value)) {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined && !FORBIDDEN_RECORD_KEYS.has(k))
      .sort(compareStrings);
    const parts: string[] = [];
    for (const key of keys) {
      parts.push(
        `${JSON.stringify(key)}:${canonicalizeValue(value[key], roots, visitedRoots, depth + 1)}`
      );
    }
    const childRoots = extractChildRootKeys(value);
    if (childRoots.length > 0) {
      const rootParts: string[] = [];
      for (const rootKey of childRoots) {
        if (visitedRoots.has(rootKey)) continue;
        const rootNodes = roots.get(rootKey);
        if (!rootNodes) continue;
        visitedRoots.add(rootKey);
        rootParts.push(
          `${JSON.stringify(rootKey)}:${canonicalizeValue(rootNodes, roots, visitedRoots, depth + 1)}`
        );
        visitedRoots.delete(rootKey);
      }
      if (rootParts.length > 0) {
        parts.push(`"$resolvedChildRoots":{${rootParts.join(',')}}`);
      }
    }
    return `{${parts.join(',')}}`;
  }
  return 'null';
}

interface IndexedLockedNode {
  readonly canonical: string;
  readonly id: string | null;
  readonly originallyLockedFlag: boolean;
  readonly parentKey: string;
  readonly rootName: string;
  readonly siblingIndex: number;
}

interface LockedSnapshot {
  readonly byId: Map<string, IndexedLockedNode>;
  readonly idlessByParent: Map<string, Map<string, number>>;
  readonly lockedSiblingOrderByParent: Map<string, string[]>;
  readonly nodeCountExceeded: boolean;
}

function collectLockedSnapshot(
  doc: BranchRootedDocument,
  extraLockedIds: ReadonlySet<string>
): LockedSnapshot {
  const normalized = normalizeRootedDocument(doc);
  const byId = new Map<string, IndexedLockedNode>();
  const idlessByParent = new Map<string, Map<string, number>>();
  const lockedSiblingOrderByParent = new Map<string, string[]>();
  let visitedNodes = 0;
  let nodeCountExceeded = false;

  const walkedRoots = new Set<string>();

  const walkList = (
    nodes: ReadonlyArray<Record<string, unknown>>,
    rootName: string,
    parentKey: string,
    ancestorLocked: boolean,
    depth: number
  ): void => {
    if (depth > MAX_AST_DEPTH || nodeCountExceeded) {
      nodeCountExceeded = true;
      return;
    }
    const orderedIds: string[] = [];
    for (let i = 0; i < nodes.length; i += 1) {
      visitedNodes += 1;
      if (visitedNodes > MAX_AST_NODES) {
        nodeCountExceeded = true;
        return;
      }
      const node = nodes[i];
      if (!isPlainRecord(node)) continue;
      const id = getNodeId(node);
      const explicitLocked = node.locked === true;
      const extraLocked = id !== null && extraLockedIds.has(id);
      const isLockedRoot = !ancestorLocked && (explicitLocked || extraLocked);
      const effectiveLocked = ancestorLocked || explicitLocked || extraLocked;

      if (isLockedRoot) {
        const canonical = canonicalizeValue(
          node,
          normalized.roots,
          new Set<string>(),
          0
        );
        const scopedParent = `${rootName}::${parentKey}`;
        if (id !== null) {
          byId.set(id, {
            canonical,
            id,
            originallyLockedFlag: explicitLocked,
            parentKey: scopedParent,
            rootName,
            siblingIndex: i,
          });
          orderedIds.push(id);
        } else {
          let multiset = idlessByParent.get(scopedParent);
          if (!multiset) {
            multiset = new Map<string, number>();
            idlessByParent.set(scopedParent, multiset);
          }
          multiset.set(canonical, (multiset.get(canonical) ?? 0) + 1);
        }
      }

      const nextParentKey = id !== null ? `id:${id}` : `${parentKey}/${i}`;
      if (isElementNode(node)) {
        walkList(
          node.children,
          rootName,
          nextParentKey,
          effectiveLocked,
          depth + 1
        );
      }

      const childRootKeys = extractChildRootKeys(node);
      for (const childRootKey of childRootKeys) {
        if (walkedRoots.has(childRootKey)) continue;
        const childRootNodes = normalized.roots.get(childRootKey);
        if (!childRootNodes) continue;
        walkedRoots.add(childRootKey);
        walkList(
          childRootNodes,
          childRootKey,
          `root:${childRootKey}`,
          effectiveLocked,
          depth + 1
        );
      }
    }
    if (orderedIds.length > 0) {
      const scopedParent = `${rootName}::${parentKey}`;
      const existing = lockedSiblingOrderByParent.get(scopedParent) ?? [];
      lockedSiblingOrderByParent.set(scopedParent, [
        ...existing,
        ...orderedIds,
      ]);
    }
  };

  walkList(normalized.children, 'primary', 'root:primary', false, 0);
  for (const [rootName, rootNodes] of normalized.roots.entries()) {
    if (walkedRoots.has(rootName)) continue;
    walkedRoots.add(rootName);
    walkList(rootNodes, rootName, `root:${rootName}`, false, 0);
  }

  return {
    byId,
    idlessByParent,
    lockedSiblingOrderByParent,
    nodeCountExceeded,
  };
}

interface AfterNodeRecord {
  readonly canonical: string;
  readonly lockedFlag: boolean;
  readonly parentKey: string;
  readonly rootName: string;
  readonly siblingIndex: number;
}

function indexAfterDocument(doc: BranchRootedDocument): {
  readonly byId: Map<string, AfterNodeRecord>;
  readonly idlessByParent: Map<string, Map<string, number>>;
  readonly nodeCountExceeded: boolean;
} {
  const normalized = normalizeRootedDocument(doc);
  const byId = new Map<string, AfterNodeRecord>();
  const idlessByParent = new Map<string, Map<string, number>>();
  const walkedRoots = new Set<string>();
  let visitedNodes = 0;
  let nodeCountExceeded = false;

  const walkList = (
    nodes: ReadonlyArray<Record<string, unknown>>,
    rootName: string,
    parentKey: string,
    depth: number
  ): void => {
    if (depth > MAX_AST_DEPTH || nodeCountExceeded) {
      nodeCountExceeded = true;
      return;
    }
    for (let i = 0; i < nodes.length; i += 1) {
      visitedNodes += 1;
      if (visitedNodes > MAX_AST_NODES) {
        nodeCountExceeded = true;
        return;
      }
      const node = nodes[i];
      if (!isPlainRecord(node)) continue;
      const id = getNodeId(node);
      const scopedParent = `${rootName}::${parentKey}`;
      if (id !== null) {
        byId.set(id, {
          canonical: canonicalizeValue(
            node,
            normalized.roots,
            new Set<string>(),
            0
          ),
          lockedFlag: node.locked === true,
          parentKey: scopedParent,
          rootName,
          siblingIndex: i,
        });
      } else if (node.locked === true) {
        const canonical = canonicalizeValue(
          node,
          normalized.roots,
          new Set<string>(),
          0
        );
        let multiset = idlessByParent.get(scopedParent);
        if (!multiset) {
          multiset = new Map<string, number>();
          idlessByParent.set(scopedParent, multiset);
        }
        multiset.set(canonical, (multiset.get(canonical) ?? 0) + 1);
      }

      const nextParentKey = id !== null ? `id:${id}` : `${parentKey}/${i}`;
      if (isElementNode(node)) {
        walkList(node.children, rootName, nextParentKey, depth + 1);
      }

      for (const childRootKey of extractChildRootKeys(node)) {
        if (walkedRoots.has(childRootKey)) continue;
        const childRootNodes = normalized.roots.get(childRootKey);
        if (!childRootNodes) continue;
        walkedRoots.add(childRootKey);
        walkList(
          childRootNodes,
          childRootKey,
          `root:${childRootKey}`,
          depth + 1
        );
      }
    }
  };

  walkList(normalized.children, 'primary', 'root:primary', 0);
  for (const [rootName, rootNodes] of normalized.roots.entries()) {
    if (walkedRoots.has(rootName)) continue;
    walkedRoots.add(rootName);
    walkList(rootNodes, rootName, `root:${rootName}`, 0);
  }

  return { byId, idlessByParent, nodeCountExceeded };
}

/**
 * Verifies that every locked block (explicit `locked: true`, inherited via
 * ancestor or `childRoots`, or listed in `extraLockedBlockIds`) survives in
 * `after` in the same root/parent with intact canonical subtree, lock flag,
 * and relative sibling order. Fails closed when AST depth/node bounds exceed.
 */
export function inspectLockedBlockIntegrity(
  before: BranchRootedDocument,
  after: BranchRootedDocument,
  extraLockedBlockIds?: readonly string[]
): LockedBlockIntegrityResult {
  const extraSet = new Set(
    (extraLockedBlockIds ?? []).filter(
      (id) => typeof id === 'string' && id.length > 0
    )
  );
  const beforeSnap = collectLockedSnapshot(before, extraSet);
  const afterSnap = indexAfterDocument(after);
  const violations: LockedBlockViolation[] = [];

  if (beforeSnap.nodeCountExceeded || afterSnap.nodeCountExceeded) {
    violations.push({
      blockId: '<ast-limit-exceeded>',
      kind: 'modified',
      rootName: 'primary',
    });
    return { ok: false, violations };
  }

  for (const [id, beforeNode] of beforeSnap.byId.entries()) {
    const afterNode = afterSnap.byId.get(id);
    if (!afterNode) {
      violations.push({
        blockId: id,
        kind: 'deleted',
        rootName: beforeNode.rootName,
      });
      continue;
    }
    if (
      afterNode.rootName !== beforeNode.rootName ||
      afterNode.parentKey !== beforeNode.parentKey
    ) {
      violations.push({
        blockId: id,
        kind: 'reparented',
        rootName: beforeNode.rootName,
      });
      continue;
    }
    if (beforeNode.originallyLockedFlag && !afterNode.lockedFlag) {
      violations.push({
        blockId: id,
        kind: 'lock-flag-removed',
        rootName: beforeNode.rootName,
      });
      continue;
    }
    if (afterNode.canonical !== beforeNode.canonical) {
      const childRootChanged =
        beforeNode.canonical.includes('"$resolvedChildRoots"') ||
        afterNode.canonical.includes('"$resolvedChildRoots"');
      violations.push({
        blockId: id,
        kind: childRootChanged ? 'child-root-modified' : 'modified',
        rootName: beforeNode.rootName,
      });
    }
  }

  for (const [
    ,
    orderedIds,
  ] of beforeSnap.lockedSiblingOrderByParent.entries()) {
    if (orderedIds.length < 2) continue;
    let prevIndex = -1;
    for (const id of orderedIds) {
      const afterNode = afterSnap.byId.get(id);
      const beforeNode = beforeSnap.byId.get(id);
      if (
        !afterNode ||
        !beforeNode ||
        afterNode.parentKey !== beforeNode.parentKey
      ) {
        continue;
      }
      if (afterNode.siblingIndex < prevIndex) {
        violations.push({
          blockId: id,
          kind: 'reordered',
          rootName: beforeNode.rootName,
        });
      }
      prevIndex = afterNode.siblingIndex;
    }
  }

  for (const [
    scopedParent,
    beforeMultiset,
  ] of beforeSnap.idlessByParent.entries()) {
    const rootName = scopedParent.split('::')[0] ?? 'primary';
    const afterMultiset = afterSnap.idlessByParent.get(scopedParent);
    let idx = 0;
    for (const [canonical, beforeCount] of beforeMultiset.entries()) {
      const afterCount = afterMultiset?.get(canonical) ?? 0;
      if (afterCount < beforeCount) {
        violations.push({
          blockId: `unided:${scopedParent}:${idx}`,
          kind: 'modified',
          rootName,
        });
      }
      idx += 1;
    }
  }

  violations.sort((a, b) => {
    const rootCmp = compareStrings(a.rootName, b.rootName);
    if (rootCmp !== 0) return rootCmp;
    const idCmp = compareStrings(a.blockId, b.blockId);
    if (idCmp !== 0) return idCmp;
    return compareStrings(a.kind, b.kind);
  });

  return {
    ok: violations.length === 0,
    violations,
  };
}

/**
 * Counts deterministic text-leaf edits between `before` and `after` rooted
 * documents so server gates can independently bound atomic workspace refactors.
 */
export function countDocumentTextReplacements(
  before: BranchRootedDocument,
  after: BranchRootedDocument
): number {
  const collectLeaves = (doc: BranchRootedDocument): string[] => {
    const normalized = normalizeRootedDocument(doc);
    const texts: string[] = [];
    let count = 0;
    const walk = (
      nodes: ReadonlyArray<Record<string, unknown>>,
      depth: number
    ): void => {
      if (depth > MAX_AST_DEPTH || count > MAX_AST_NODES) return;
      for (const node of nodes) {
        count += 1;
        if (count > MAX_AST_NODES) return;
        if (isTextLeaf(node)) {
          texts.push(node.text);
        } else if (isElementNode(node)) {
          walk(node.children, depth + 1);
        }
      }
    };
    walk(normalized.children, 0);
    for (const rootNodes of normalized.roots.values()) {
      walk(rootNodes, 0);
    }
    return texts;
  };

  const beforeLeaves = collectLeaves(before);
  const afterLeaves = collectLeaves(after);
  const maxLen = Math.max(beforeLeaves.length, afterLeaves.length);
  let changed = 0;
  for (let i = 0; i < maxLen; i += 1) {
    if ((beforeLeaves[i] ?? '') !== (afterLeaves[i] ?? '')) {
      changed += 1;
    }
  }
  return changed;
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

/**
 * Filters and groups cross-doc branch review comments deterministically.
 */
export function triageBranchComments(
  comments: readonly BranchReviewComment[],
  filter?: BranchCommentFilter
): BranchCommentTriageResult {
  const filtered = comments
    .filter((comment) => {
      if (filter?.docId && comment.docId !== filter.docId) return false;
      if (filter?.assignee && comment.assignee !== filter.assignee) {
        return false;
      }
      if (filter?.decision && comment.decision !== filter.decision) {
        return false;
      }
      if (
        filter?.status &&
        filter.status !== 'all' &&
        comment.status !== filter.status
      ) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      const docCmp = compareStrings(a.docId, b.docId);
      if (docCmp !== 0) return docCmp;
      const blockCmp = compareStrings(a.blockId ?? '', b.blockId ?? '');
      if (blockCmp !== 0) return blockCmp;
      if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
      return compareStrings(a.id, b.id);
    });

  const groupMap = new Map<
    string,
    {
      comments: BranchReviewComment[];
      docId: string;
      docPath: string;
      openCount: number;
      requestChangeCount: number;
    }
  >();

  let openCount = 0;
  let resolvedCount = 0;
  let requestChangeCount = 0;

  for (const comment of filtered) {
    if (comment.status === 'open') openCount += 1;
    else resolvedCount += 1;
    if (comment.status === 'open' && comment.decision === 'request-change') {
      requestChangeCount += 1;
    }

    let group = groupMap.get(comment.docId);
    if (!group) {
      group = {
        comments: [],
        docId: comment.docId,
        docPath: comment.docPath,
        openCount: 0,
        requestChangeCount: 0,
      };
      groupMap.set(comment.docId, group);
    }
    group.comments.push(comment);
    if (comment.status === 'open') {
      group.openCount += 1;
      if (comment.decision === 'request-change') {
        group.requestChangeCount += 1;
      }
    }
  }

  const groups: BranchCommentDocGroup[] = [...groupMap.values()].sort((a, b) =>
    compareStrings(a.docPath, b.docPath)
  );

  return {
    comments: filtered,
    groups,
    openCount,
    requestChangeCount,
    resolvedCount,
    totalCount: filtered.length,
  };
}

/**
 * Formats Plannotator-style structured review feedback for coding agents
 * (Claude Code, Cursor, T3 Code) with per-file dispositions and inline comments.
 */
export function formatBranchReviewFeedback(
  input: FormatBranchReviewFeedbackInput
): BranchReviewFeedbackPacket {
  const approvedDocIds: string[] = [];
  const rejectedDocIds: string[] = [];
  const blockedDocIds: string[] = [];
  const pendingDocIds: string[] = [];

  const sortedFiles = [...input.files].sort((a, b) =>
    compareStrings(a.path, b.path)
  );
  for (const file of sortedFiles) {
    if (file.disposition === 'approved') approvedDocIds.push(file.docId);
    else if (file.disposition === 'rejected') rejectedDocIds.push(file.docId);
    else if (file.disposition === 'blocked') blockedDocIds.push(file.docId);
    else pendingDocIds.push(file.docId);
  }

  const triage = triageBranchComments(input.comments, { status: 'open' });
  const lines: string[] = [
    `# Branch Review Feedback: ${input.branchTitle ?? input.branchId}`,
    `Branch ID: ${input.branchId}`,
  ];
  if (input.summaryNote) {
    lines.push('', input.summaryNote.trim());
  }

  lines.push(
    '',
    '## File Decisions',
    `- Approved (${approvedDocIds.length}): ${approvedDocIds.length > 0 ? approvedDocIds.join(', ') : 'none'}`,
    `- Rejected (${rejectedDocIds.length}): ${rejectedDocIds.length > 0 ? rejectedDocIds.join(', ') : 'none'}`,
    `- Blocked by policy (${blockedDocIds.length}): ${blockedDocIds.length > 0 ? blockedDocIds.join(', ') : 'none'}`,
    `- Pending (${pendingDocIds.length}): ${pendingDocIds.length > 0 ? pendingDocIds.join(', ') : 'none'}`
  );

  if (blockedDocIds.length > 0) {
    lines.push('', '## Policy Violations');
    for (const file of sortedFiles) {
      if (file.disposition === 'blocked') {
        lines.push(
          `- \`${file.path}\` (${file.violationCode ?? 'blocked'}): ${file.blockReason ?? 'Blocked by write-set fence.'}`
        );
      }
    }
  }

  if (triage.groups.length > 0) {
    lines.push('', '## Open Review Comments');
    for (const group of triage.groups) {
      lines.push('', `### ${group.docPath}`);
      for (const comment of group.comments) {
        const tag =
          comment.decision === 'request-change'
            ? '[REQUEST CHANGE]'
            : '[COMMENT]';
        const anchor = comment.blockId ? ` (block \`${comment.blockId}\`)` : '';
        lines.push(`- ${tag}${anchor} @${comment.authorId}: ${comment.body}`);
        if (comment.quote) {
          lines.push(`  > ${comment.quote}`);
        }
      }
    }
  }

  return {
    approvedDocIds,
    blockedDocIds,
    branchId: input.branchId,
    markdown: lines.join('\n'),
    openCommentCount: triage.openCount,
    pendingDocIds,
    rejectedDocIds,
    requestChangeCount: triage.requestChangeCount,
  };
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasUnsafeRegexConstructs(pattern: string): string | null {
  if (pattern.length > MAX_PATTERN_LENGTH) {
    return `Regex pattern exceeds ${MAX_PATTERN_LENGTH} characters.`;
  }
  if (/\\[1-9]|\\k</.test(pattern)) {
    return 'Backreferences are not allowed in workspace refactor regexes.';
  }
  if (/\(\?<[=!]/.test(pattern)) {
    return 'Lookbehind assertions are not allowed in workspace refactor regexes.';
  }
  // Reject nested quantifiers such as `(a+)+`, `(a*)*`, `(a{1,5})+`, `([a-z]+)+`
  if (/\([^()]*[+*?}][^()]*\)\s*[+*?{]/.test(pattern)) {
    return 'Nested quantifiers are rejected to prevent catastrophic backtracking.';
  }
  return null;
}

function compileSafeRefactorMatcher(
  query: WorkspaceRefactorQuery
):
  | Readonly<{ ok: true; regex: RegExp }>
  | Readonly<{ error: string; ok: false }> {
  if (typeof query.find !== 'string' || query.find.length === 0) {
    return { error: 'Find query must be a non-empty string.', ok: false };
  }
  if (query.find.length > MAX_PATTERN_LENGTH) {
    return {
      error: `Find query exceeds ${MAX_PATTERN_LENGTH} characters.`,
      ok: false,
    };
  }
  if (query.regex === true && query.allowRegex === false) {
    return {
      error: 'Regular expression refactors are disabled by server policy.',
      ok: false,
    };
  }

  const flags = query.caseSensitive ? 'gu' : 'giu';
  let source: string;
  if (query.regex === true) {
    const unsafeReason = hasUnsafeRegexConstructs(query.find);
    if (unsafeReason) {
      return { error: unsafeReason, ok: false };
    }
    source = query.find;
  } else {
    source = escapeRegExp(query.find);
  }

  if (query.wholeWord === true) {
    source = `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])`;
  }

  let regex: RegExp;
  try {
    regex = new RegExp(source, flags);
  } catch {
    return { error: 'Invalid regular expression syntax.', ok: false };
  }

  if (regex.test('')) {
    return {
      error: 'Zero-width patterns are rejected in workspace refactors.',
      ok: false,
    };
  }
  regex.lastIndex = 0;
  return { ok: true, regex };
}

interface TextRunSpan {
  readonly end: number;
  readonly leafIndex: number;
  readonly start: number;
}

function replaceAcrossTextRun(
  leaves: ReadonlyArray<Record<string, unknown> & { text: string }>,
  matcher: RegExp,
  replacement: string,
  rootName: string,
  blockId: string | undefined,
  previews: WorkspaceRefactorMatchPreview[]
): {
  readonly matchCount: number;
  readonly nextLeaves: ReadonlyArray<Record<string, unknown>>;
} {
  let fullText = '';
  const spans: TextRunSpan[] = [];
  for (let i = 0; i < leaves.length; i += 1) {
    const leaf = leaves[i];
    if (!leaf) continue;
    const start = fullText.length;
    fullText += leaf.text;
    spans.push({ end: fullText.length, leafIndex: i, start });
  }

  matcher.lastIndex = 0;
  const matches: Array<{
    readonly end: number;
    readonly matched: string;
    readonly start: number;
  }> = [];
  let m: RegExpExecArray | null;
  while ((m = matcher.exec(fullText)) !== null) {
    if (m[0].length === 0) {
      matcher.lastIndex += 1;
      continue;
    }
    matches.push({ end: m.index + m[0].length, matched: m[0], start: m.index });
  }

  if (matches.length === 0) {
    return { matchCount: 0, nextLeaves: leaves };
  }

  for (const hit of matches) {
    if (previews.length < MAX_PREVIEWS_PER_DOC) {
      const ctxStart = Math.max(0, hit.start - 24);
      const ctxEnd = Math.min(fullText.length, hit.end + 24);
      const beforeSnippet = fullText.slice(ctxStart, ctxEnd);
      const afterSnippet =
        fullText.slice(ctxStart, hit.start) +
        replacement +
        fullText.slice(hit.end, ctxEnd);
      previews.push({
        afterSnippet,
        beforeSnippet,
        ...(blockId ? { blockId } : {}),
        matchedText: hit.matched,
        rootName,
      });
    }
  }

  // Reconstruct leaves: for each match, the first touched leaf receives the
  // literal replacement string (preserving its marks); subsequent segments
  // inside the match range are trimmed cleanly.
  const nextTexts = leaves.map((leaf) => leaf.text);
  for (let mi = matches.length - 1; mi >= 0; mi -= 1) {
    const hit = matches[mi];
    if (!hit) continue;
    let placed = false;
    for (const span of spans) {
      if (span.end <= hit.start || span.start >= hit.end) continue;
      const localStart = Math.max(0, hit.start - span.start);
      const localEnd = Math.min(span.end - span.start, hit.end - span.start);
      const current = nextTexts[span.leafIndex];
      if (current === undefined) continue;
      const insert = placed ? '' : replacement;
      nextTexts[span.leafIndex] =
        current.slice(0, localStart) + insert + current.slice(localEnd);
      placed = true;
    }
  }

  const nextLeaves: Array<Record<string, unknown>> = [];
  for (let i = 0; i < leaves.length; i += 1) {
    const leaf = leaves[i];
    const text = nextTexts[i];
    if (!leaf || text === undefined) continue;
    if (text.length === 0 && leaves.length > 1) continue;
    nextLeaves.push({ ...leaf, text });
  }
  const firstLeaf = leaves[0];
  if (nextLeaves.length === 0 && firstLeaf) {
    nextLeaves.push({ ...firstLeaf, text: '' });
  }

  return { matchCount: matches.length, nextLeaves };
}

function countTextRunMatches(
  leaves: ReadonlyArray<Record<string, unknown> & { text: string }>,
  matcher: RegExp
): number {
  let fullText = '';
  for (const leaf of leaves) {
    fullText += leaf.text;
  }
  matcher.lastIndex = 0;
  let count = 0;
  let m: RegExpExecArray | null;
  while ((m = matcher.exec(fullText)) !== null) {
    if (m[0].length === 0) {
      matcher.lastIndex += 1;
      continue;
    }
    count += 1;
  }
  return count;
}

/**
 * Plans an atomic workspace-wide find/replace across Plate documents.
 * Skips `CloudSafe`-private, locked, and read-only documents as well as any
 * locked block subtree (including transitive `childRoots`) without leaking
 * private text. Fails closed atomically if `maxReplacements` is exceeded.
 */
export function planWorkspaceRefactor(
  docs: readonly WorkspaceRefactorDocInput[],
  query: WorkspaceRefactorQuery
): WorkspaceRefactorPlan {
  const compiled = compileSafeRefactorMatcher(query);
  if (!compiled.ok) {
    return {
      docs: [],
      error: compiled.error,
      ok: false,
      skipped: [],
      totalMatches: 0,
      totalSkippedLockedMatches: 0,
      violationCode: 'invalid-query',
    };
  }

  const maxReplacements =
    query.maxReplacements !== undefined &&
    Number.isFinite(query.maxReplacements) &&
    query.maxReplacements >= 0
      ? query.maxReplacements
      : DEFAULT_MAX_REFACTOR_REPLACEMENTS;

  const matcher = compiled.regex;
  const docPlans: WorkspaceRefactorDocPlan[] = [];
  const skipped: WorkspaceRefactorSkip[] = [];
  let totalMatches = 0;
  let totalSkippedLockedMatches = 0;

  for (const docInput of docs) {
    const normalizedPath = normalizePath(docInput.path);
    if (docInput.cloudSafePrivate === true) {
      skipped.push({
        docId: docInput.docId,
        path: normalizedPath,
        reason: 'cloud-safe-private',
        skippedCount: 0,
        title: docInput.title,
      });
      continue;
    }
    if (docInput.locked === true) {
      skipped.push({
        docId: docInput.docId,
        path: normalizedPath,
        reason: 'locked-doc',
        skippedCount: 0,
        title: docInput.title,
      });
      continue;
    }
    if (docInput.readOnly === true) {
      skipped.push({
        docId: docInput.docId,
        path: normalizedPath,
        reason: 'read-only',
        skippedCount: 0,
        title: docInput.title,
      });
      continue;
    }

    const extraLockedIds = new Set(docInput.lockedBlockIds);
    const normalized = normalizeRootedDocument(docInput.document);
    const previews: WorkspaceRefactorMatchPreview[] = [];
    let docMatchCount = 0;
    let docLockedSkipped = 0;

    // Pre-mark roots owned by locked ancestors so childRoots inside locked
    // blocks are never mutated either.
    const lockedRootNames = new Set<string>();
    const markLockedRoots = (
      nodes: ReadonlyArray<Record<string, unknown>>,
      ancestorLocked: boolean,
      depth: number
    ): void => {
      if (depth > MAX_AST_DEPTH) return;
      for (const node of nodes) {
        if (!isPlainRecord(node)) continue;
        const id = getNodeId(node);
        const lockedHere =
          ancestorLocked ||
          node.locked === true ||
          (id !== null && extraLockedIds.has(id));
        if (lockedHere) {
          for (const rk of extractChildRootKeys(node)) {
            lockedRootNames.add(rk);
          }
        }
        if (isElementNode(node)) {
          markLockedRoots(node.children, lockedHere, depth + 1);
        }
      }
    };
    markLockedRoots(normalized.children, false, 0);
    for (const [rootName, rootNodes] of normalized.roots.entries()) {
      markLockedRoots(rootNodes, lockedRootNames.has(rootName), 0);
    }

    const transformList = (
      nodes: ReadonlyArray<Record<string, unknown>>,
      rootName: string,
      ancestorLocked: boolean,
      parentBlockId: string | undefined,
      depth: number
    ): ReadonlyArray<Record<string, unknown>> => {
      if (depth > MAX_AST_DEPTH) return nodes;
      const out: Array<Record<string, unknown>> = [];
      let i = 0;
      while (i < nodes.length) {
        const node = nodes[i];
        if (!node) {
          i += 1;
          continue;
        }
        if (isTextLeaf(node)) {
          const run: Array<Record<string, unknown> & { text: string }> = [];
          while (i < nodes.length && isTextLeaf(nodes[i])) {
            run.push(nodes[i] as Record<string, unknown> & { text: string });
            i += 1;
          }
          if (ancestorLocked) {
            docLockedSkipped += countTextRunMatches(run, matcher);
            for (const leaf of run) out.push(leaf);
          } else {
            const res = replaceAcrossTextRun(
              run,
              matcher,
              query.replace,
              rootName,
              parentBlockId,
              previews
            );
            docMatchCount += res.matchCount;
            for (const leaf of res.nextLeaves) out.push(leaf);
          }
          continue;
        }

        i += 1;
        if (!isPlainRecord(node)) {
          out.push(node);
          continue;
        }
        const id = getNodeId(node);
        const lockedHere =
          ancestorLocked ||
          node.locked === true ||
          (id !== null && extraLockedIds.has(id));
        if (isElementNode(node)) {
          const nextChildren = transformList(
            node.children,
            rootName,
            lockedHere,
            id ?? parentBlockId,
            depth + 1
          );
          out.push(
            nextChildren === node.children
              ? node
              : { ...node, children: nextChildren }
          );
        } else {
          out.push(node);
        }
      }
      return out;
    };

    const nextChildren = transformList(
      normalized.children,
      'primary',
      false,
      undefined,
      0
    );
    const nextRootsRecord: Record<
      string,
      ReadonlyArray<Record<string, unknown>>
    > = {};
    for (const [rootName, rootNodes] of normalized.roots.entries()) {
      nextRootsRecord[rootName] = transformList(
        rootNodes,
        rootName,
        lockedRootNames.has(rootName),
        undefined,
        0
      );
    }

    totalMatches += docMatchCount;
    totalSkippedLockedMatches += docLockedSkipped;

    if (docLockedSkipped > 0) {
      skipped.push({
        docId: docInput.docId,
        path: normalizedPath,
        reason: 'locked-block',
        skippedCount: docLockedSkipped,
        title: docInput.title,
      });
    }

    if (docMatchCount > 0) {
      const nextDocument: BranchRootedDocument = normalized.isObjectForm
        ? {
            ...(docInput.document as Record<string, unknown>),
            children: nextChildren,
            ...(normalized.roots.size > 0 ? { roots: nextRootsRecord } : {}),
          }
        : nextChildren;
      docPlans.push({
        docId: docInput.docId,
        lockedSkippedMatches: docLockedSkipped,
        matchCount: docMatchCount,
        nextDocument,
        path: normalizedPath,
        previews,
        title: docInput.title,
      });
    }
  }

  if (totalMatches > maxReplacements) {
    return {
      docs: [],
      error: `Workspace refactor matched ${totalMatches} occurrences, exceeding maxReplacements (${maxReplacements}).`,
      ok: false,
      skipped,
      totalMatches,
      totalSkippedLockedMatches,
      violationCode: 'refactor-limit-exceeded',
    };
  }

  return {
    docs: docPlans,
    ok: true,
    skipped,
    totalMatches,
    totalSkippedLockedMatches,
  };
}
