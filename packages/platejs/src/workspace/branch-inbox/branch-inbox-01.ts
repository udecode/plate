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

/** Union of 2 branch rooted document shapes in the workspace branch review inbox and diff summary engine. */
export type BranchRootedDocument =
  | ReadonlyArray<Record<string, unknown>>
  | Readonly<{
      children: ReadonlyArray<Record<string, unknown>>;
      roots?: Readonly<Record<string, ReadonlyArray<Record<string, unknown>>>>;
    }>;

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

/** Interface defining branch review comment in the workspace branch review inbox and diff summary engine. */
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

/** Interface defining branch comment filter in the workspace branch review inbox and diff summary engine. */
export interface BranchCommentFilter {
  readonly assignee?: string;
  readonly decision?: 'comment' | 'request-change';
  readonly docId?: string;
  readonly status?: 'all' | 'open' | 'resolved';
}

/** Interface defining branch comment doc group in the workspace branch review inbox and diff summary engine. */
export interface BranchCommentDocGroup {
  readonly comments: readonly BranchReviewComment[];
  readonly docId: string;
  readonly docPath: string;
  readonly openCount: number;
  readonly requestChangeCount: number;
}

/** Interface defining branch comment triage result in the workspace branch review inbox and diff summary engine. */
export interface BranchCommentTriageResult {
  readonly comments: readonly BranchReviewComment[];
  readonly groups: readonly BranchCommentDocGroup[];
  readonly openCount: number;
  readonly requestChangeCount: number;
  readonly resolvedCount: number;
  readonly totalCount: number;
}

/** Interface defining format branch review feedback input in the workspace branch review inbox and diff summary engine. */
export interface FormatBranchReviewFeedbackInput {
  readonly branchId: string;
  readonly branchTitle?: string;
  readonly comments: readonly BranchReviewComment[];
  readonly files: readonly BranchInboxFileEntry[];
  readonly summaryNote?: string;
}

/** Interface defining branch review feedback packet in the workspace branch review inbox and diff summary engine. */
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

/** Interface defining workspace refactor query in the workspace branch review inbox and diff summary engine. */
export interface WorkspaceRefactorQuery {
  readonly allowRegex?: boolean;
  readonly caseSensitive?: boolean;
  readonly find: string;
  readonly maxReplacements?: number;
  readonly regex?: boolean;
  readonly replace: string;
  readonly wholeWord?: boolean;
}

/** Interface defining workspace refactor doc input in the workspace branch review inbox and diff summary engine. */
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

/** Allowed workspace refactor skip reason values ('cloud-safe-private' | 'locked-block' | 'locked-doc' | 'read-only') in the workspace branch review inbox and diff summary engine. */
export type WorkspaceRefactorSkipReason =
  | 'cloud-safe-private'
  | 'locked-block'
  | 'locked-doc'
  | 'read-only';

/** Interface defining workspace refactor match preview in the workspace branch review inbox and diff summary engine. */
export interface WorkspaceRefactorMatchPreview {
  readonly afterSnippet: string;
  readonly beforeSnippet: string;
  readonly blockId?: string;
  readonly matchedText: string;
  readonly rootName: string;
}

/** Interface defining workspace refactor doc plan in the workspace branch review inbox and diff summary engine. */
export interface WorkspaceRefactorDocPlan {
  readonly docId: string;
  readonly lockedSkippedMatches: number;
  readonly matchCount: number;
  readonly nextDocument: BranchRootedDocument;
  readonly path: string;
  readonly previews: readonly WorkspaceRefactorMatchPreview[];
  readonly title: string;
}

/** Interface defining workspace refactor skip in the workspace branch review inbox and diff summary engine. */
export interface WorkspaceRefactorSkip {
  readonly docId: string;
  readonly path: string;
  readonly reason: WorkspaceRefactorSkipReason;
  readonly skippedCount: number;
  readonly title: string;
}

/** Interface defining workspace refactor plan in the workspace branch review inbox and diff summary engine. */
export interface WorkspaceRefactorPlan {
  readonly docs: readonly WorkspaceRefactorDocPlan[];
  readonly error?: string;
  readonly ok: boolean;
  readonly skipped: readonly WorkspaceRefactorSkip[];
  readonly totalMatches: number;
  readonly totalSkippedLockedMatches: number;
  readonly violationCode?: 'invalid-query' | 'refactor-limit-exceeded';
}

/** Interface defining locked block violation in the workspace branch review inbox and diff summary engine. */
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

/** Interface defining locked block integrity result in the workspace branch review inbox and diff summary engine. */
export interface LockedBlockIntegrityResult {
  readonly ok: boolean;
  readonly violations: readonly LockedBlockViolation[];
}

export const MAX_PATTERN_LENGTH = 256;

export const MAX_AST_DEPTH = 64;

export const MAX_AST_NODES = 10_000;

export const MAX_PREVIEWS_PER_DOC = 12;

export const DEFAULT_MAX_REFACTOR_REPLACEMENTS = 2000;

const FORBIDDEN_RECORD_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function isPlainRecord(
  value: unknown
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

export function isTextLeaf(
  node: unknown
): node is Record<string, unknown> & { text: string } {
  return isPlainRecord(node) && typeof node.text === 'string';
}

export function isElementNode(node: unknown): node is Record<
  string,
  unknown
> & {
  children: ReadonlyArray<Record<string, unknown>>;
} {
  return isPlainRecord(node) && Array.isArray(node.children);
}

export function getNodeId(node: Record<string, unknown>): string | null {
  return typeof node.id === 'string' && node.id.length > 0 ? node.id : null;
}

export function extractChildRootKeys(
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

export function normalizeRootedDocument(doc: BranchRootedDocument): {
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
      const val = Object.hasOwn(obj.roots, key) ? obj.roots[key] : undefined;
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

export function collectLockedSnapshot(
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

export function indexAfterDocument(doc: BranchRootedDocument): {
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
