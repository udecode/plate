import {
  compareStrings,
  isRecord,
  canonicalFields,
  isPrototypeKey,
} from '../values';
import {
  type BranchRootedDocument,
  MAX_AST_DEPTH,
  MAX_AST_NODES,
  extractChildRootKeys,
  getNodeId,
  isElementNode,
  normalizeRootedDocument,
} from './document';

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
  if (isRecord(value)) {
    const parts = canonicalFields(
      value,
      (child) => canonicalizeValue(child, roots, visitedRoots, depth + 1),
      (key) => value[key] !== undefined && !isPrototypeKey(key)
    );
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
  readonly lockedFlag: boolean;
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
  extraLockedIds?: ReadonlySet<string>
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
      if (!isRecord(node)) continue;
      const id = getNodeId(node);
      const explicitLocked = node.locked === true;
      const extraLocked = id !== null && extraLockedIds?.has(id) === true;
      const isLockedRoot = !ancestorLocked && (explicitLocked || extraLocked);
      const effectiveLocked = ancestorLocked || explicitLocked || extraLocked;

      // Before edits only outer locks matter. Afterwards any ID can be a moved lock.
      if (extraLockedIds ? isLockedRoot : id !== null || explicitLocked) {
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
            lockedFlag: explicitLocked,
            parentKey: scopedParent,
            rootName,
            siblingIndex: i,
          });
          if (extraLockedIds) orderedIds.push(id);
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
  const afterSnap = collectLockedSnapshot(after);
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
    if (beforeNode.lockedFlag && !afterNode.lockedFlag) {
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
