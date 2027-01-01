import {
  canonicalFields,
  compareStrings,
  isRecord,
  isReserved,
} from '../../internal/engine-kit';
import {
  type BranchRootedDocument,
  type DocumentNode,
  MAX_AST_DEPTH,
  MAX_AST_NODES,
  extractChildRootKeys,
  getNodeId,
  isElementNode,
  isLockedNode,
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

/** A block holds its children in a list, so each level of blocks takes two levels here. Attributes can go deeper. */
const MAX_JSON_DEPTH = MAX_AST_DEPTH * 4;
type Roots = ReadonlyMap<string, readonly DocumentNode[]>;
/** Writes a block with sorted keys, and behind it each root that it owns. The text is null when the block is too deep. */
function canonicalize(
  block: DocumentNode,
  roots: Roots
): Readonly<{ hasRoots: boolean; text: string | null }> {
  const owned = new Set<string>();
  let isTooDeep = false;
  const encode = (value: unknown, depth: number): string => {
    isTooDeep ||= depth > MAX_JSON_DEPTH;
    if (isTooDeep) return '';
    const encodeChild = (child: unknown) => encode(child, depth + 1);
    if (Array.isArray(value)) return `[${value.map(encodeChild).join(',')}]`;
    if (!isRecord(value)) return JSON.stringify(value) ?? 'null';
    for (const key of extractChildRootKeys(value)) {
      if (roots.has(key)) owned.add(key);
    }
    const isKept = (key: string) =>
      value[key] !== undefined && !isReserved(key);
    return `{${canonicalFields(value, encodeChild, isKept).join(',')}}`;
  };
  const texts = [encode(block, 0)];
  // The loop also reaches the roots that other roots add on the way.
  for (const key of owned) {
    texts.push(JSON.stringify(key), encode(roots.get(key), 0));
  }
  const text = isTooDeep ? null : texts.join('\n');
  return { hasRoots: owned.size > 0, text };
}

type Place = Readonly<{
  index: number;
  node: DocumentNode;
  parentKey: string;
  rootName: string;
}>;
type Snapshot = Readonly<{
  byId: ReadonlyMap<string, Place>;
  isTooLarge: boolean;
  roots: Roots;
  /** How often each locked block without an ID is in each parent. */
  unnamed: ReadonlyMap<string, ReadonlyMap<string, number>>;
}>;
/** Finds the outer locked blocks, or with `isEdited`, every block that could be one of them after a move. */
function takeSnapshot(
  document: BranchRootedDocument,
  lockedIds: ReadonlySet<string>,
  isEdited: boolean
): Snapshot {
  const { children, roots } = normalizeRootedDocument(document);
  const byId = new Map<string, Place>();
  const unnamed = new Map<string, Map<string, number>>();
  const seenRoots = new Set<string>();
  let count = 0;
  let isTooLarge = false;

  const walk = (
    nodes: readonly DocumentNode[],
    rootName: string,
    parent: string,
    isInside: boolean,
    depth: number
  ): void => {
    count += nodes.length;
    isTooLarge ||= depth > MAX_AST_DEPTH || count > MAX_AST_NODES;
    if (isTooLarge) return;
    const parentKey = `${rootName}::${parent}`;
    for (const [index, node] of nodes.entries()) {
      if (!isRecord(node)) continue;
      const id = getNodeId(node);
      const isLocked = isInside || isLockedNode(node, lockedIds);
      const isWanted = isEdited
        ? id !== null || node.locked === true
        : isLocked && !isInside;
      if (isWanted && id !== null) {
        byId.set(id, { index, node, parentKey, rootName });
      } else if (isWanted) {
        const counts = unnamed.get(parentKey) ?? new Map<string, number>();
        const { text } = canonicalize(node, roots);
        if (text === null) isTooLarge = true;
        else counts.set(text, (counts.get(text) ?? 0) + 1);
        unnamed.set(parentKey, counts);
      }
      if (isElementNode(node)) {
        const key = id === null ? `${parent}/${index}` : `id:${id}`;
        walk(node.children, rootName, key, isLocked, depth + 1);
      }
      for (const key of extractChildRootKeys(node)) {
        walkRoot(key, isLocked, depth + 1);
      }
    }
  };
  const walkRoot = (name: string, isInside: boolean, depth: number): void => {
    const nodes = roots.get(name);
    if (!nodes || seenRoots.has(name)) return;
    seenRoots.add(name);
    walk(nodes, name, `root:${name}`, isInside, depth);
  };
  walk(children, 'primary', 'root:primary', false, 0);
  for (const name of roots.keys()) walkRoot(name, false, 0);
  return { byId, isTooLarge, roots, unnamed };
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
  extraLockedBlockIds: readonly string[] = []
): LockedBlockIntegrityResult {
  const lockedIds = new Set(extraLockedBlockIds);
  const old = takeSnapshot(before, lockedIds, false);
  const next = takeSnapshot(after, lockedIds, true);
  const violations: LockedBlockViolation[] = [];
  const report = (
    blockId: string,
    kind: LockedBlockViolation['kind'],
    rootName: string
  ) => violations.push({ blockId, kind, rootName });
  if (old.isTooLarge || next.isTooLarge) {
    report('<ast-limit-exceeded>', 'modified', 'primary');
    return { ok: false, violations };
  }

  const lastIndexes = new Map<string, number>();
  for (const [id, { node, parentKey, rootName }] of old.byId) {
    const place = next.byId.get(id);
    if (place?.parentKey !== parentKey) {
      report(id, place ? 'reparented' : 'deleted', rootName);
      continue;
    }
    if (place.index < (lastIndexes.get(parentKey) ?? 0)) {
      report(id, 'reordered', rootName);
    }
    lastIndexes.set(parentKey, place.index);
    if (node.locked === true && place.node.locked !== true) {
      report(id, 'lock-flag-removed', rootName);
      continue;
    }
    const was = canonicalize(node, old.roots);
    const is = canonicalize(place.node, next.roots);
    if (was.text !== null && was.text === is.text) continue;
    const hasRoots = was.hasRoots || is.hasRoots;
    report(id, hasRoots ? 'child-root-modified' : 'modified', rootName);
  }
  for (const [parentKey, counts] of old.unnamed) {
    const [rootName] = parentKey.split('::');
    const left = next.unnamed.get(parentKey);
    for (const [index, [text, count]] of [...counts].entries()) {
      if ((left?.get(text) ?? 0) >= count) continue;
      report(`unided:${parentKey}:${index}`, 'modified', rootName);
    }
  }
  violations.sort(
    (a, b) =>
      compareStrings(a.rootName, b.rootName) ||
      compareStrings(a.blockId, b.blockId) ||
      compareStrings(a.kind, b.kind)
  );
  return { ok: violations.length === 0, violations };
}
