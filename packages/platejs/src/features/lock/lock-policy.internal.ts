import {
  contributionFacet,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  facet,
  getNodeAtDoc,
  getProjectedNodeOrigin,
  isElementNode,
  nodeKey,
  type NodeKey,
  nodesGet,
  type Path,
  pathEquals,
  pathIsAncestor,
  pathStartsWith,
  type Range,
  type Selection,
  selectionRoot,
  type Step,
} from '../../core';
import {
  currentSelection,
  draftOf,
  getRawDocumentValue,
  getVisibleValue,
  LOCK_INTERNAL_PORT,
  LOCK_WRITE_EXEMPTION_CONTRIBUTION_ID,
  LOCK_WRITE_EXEMPTION_TAG,
  type LockLocation,
  type LockState,
  type LockWriteExemptionSpec,
} from './lock-types.internal';

export function normalizeRoot(root: string | undefined): string {
  return root ?? 'main';
}

export function sameRoot(
  a: string | undefined,
  b: string | undefined
): boolean {
  return normalizeRoot(a) === normalizeRoot(b);
}

export function toDocRoot(root: string | undefined): string | undefined {
  return root === undefined || root === 'main' ? undefined : root;
}

export function isNodeLockedProp(node: Descendant | null | undefined): boolean {
  return (
    node !== null &&
    node !== undefined &&
    isElementNode(node) &&
    (node as { readonly locked?: unknown }).locked === true
  );
}

function getRootNodes(
  doc: DocumentValue,
  root?: string
): readonly Descendant[] {
  const resolved = normalizeRoot(root);
  if (resolved === 'main') return doc.children;
  return doc.roots && Object.hasOwn(doc.roots, resolved)
    ? doc.roots[resolved]
    : [];
}

export function treeHasLockedDescendant(
  nodes: readonly Descendant[],
  doc?: DocumentValue,
  seen = new Set<string>()
): boolean {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (doc && node.childRoots) {
      for (const root of Object.values(node.childRoots)) {
        if (typeof root !== 'string' || seen.has(root)) continue;
        seen.add(root);
        if (treeHasLockedDescendant(getRootNodes(doc, root), doc, seen)) {
          return true;
        }
      }
    }
    if (
      isNodeLockedProp(node) ||
      treeHasLockedDescendant(node.children, doc, seen)
    ) {
      return true;
    }
  }
  return false;
}

export function hasPersistedLockAtOrAbove(
  doc: DocumentValue,
  path: Path,
  root?: string,
  strictlyAbove = false
): boolean {
  const docRoot = toDocRoot(root);
  const limit = strictlyAbove ? path.length - 1 : path.length;
  for (let depth = 1; depth <= limit; depth += 1) {
    if (isNodeLockedProp(getNodeAtDoc(doc, path.slice(0, depth), docRoot))) {
      return true;
    }
  }
  return false;
}

export function collectLockedDescendantNodes(
  nodes: readonly Descendant[],
  out: Descendant[]
): void {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (isNodeLockedProp(node)) {
      out.push(node);
    } else {
      collectLockedDescendantNodes(node.children, out);
    }
  }
}

export function findPersistedBlockingNodes(
  doc: DocumentValue,
  path: Path,
  root: string | undefined,
  strictlyAbove = false
): readonly Descendant[] {
  const docRoot = toDocRoot(root);
  const limit = strictlyAbove ? path.length - 1 : path.length;
  for (let depth = 1; depth <= limit; depth += 1) {
    const ancestor = getNodeAtDoc(doc, path.slice(0, depth), docRoot);
    if (ancestor && isNodeLockedProp(ancestor)) return [ancestor];
  }
  return [];
}

export function resolveBlockingKeysFromNodes(
  editor: Editor | undefined,
  nodes: readonly Descendant[],
  root?: string
): readonly string[] | undefined {
  if (!editor || nodes.length === 0) return undefined;
  const docRoot = toDocRoot(root);
  const keys: string[] = [];
  for (const node of nodes) {
    const key = nodeKey(editor, node, docRoot);
    if (key !== null && key !== undefined) {
      const str = String(key);
      if (!keys.includes(str)) keys.push(str);
    }
  }
  return keys.length > 0 ? keys : undefined;
}

function collectOwnerLockedRoots(
  doc: DocumentValue,
  visited = new Set<string>(),
  lockedRoots = new Set<string>()
): Set<string> {
  const walk = (nodes: readonly Descendant[], ancestorLocked: boolean) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      const locked = ancestorLocked || isNodeLockedProp(node);
      const { childRoots } = node as ElementNode & {
        readonly childRoots?: Readonly<Record<string, unknown>>;
      };
      if (childRoots && typeof childRoots === 'object') {
        for (const rootName of Object.values(childRoots)) {
          if (typeof rootName !== 'string' || rootName.length === 0) continue;
          if (locked) lockedRoots.add(rootName);
          if (visited.has(rootName)) continue;
          visited.add(rootName);
          const rootChildren =
            doc.roots && Object.hasOwn(doc.roots, rootName)
              ? doc.roots[rootName]
              : undefined;
          if (Array.isArray(rootChildren)) {
            walk(rootChildren, locked);
          }
        }
      }
      walk(node.children, locked);
    }
  };
  walk(doc.children, false);
  return lockedRoots;
}

export function isNamedRootOwnerLocked(
  doc: DocumentValue,
  root: string | undefined
): boolean {
  const docRoot = toDocRoot(root);
  if (!docRoot) return false;
  return collectOwnerLockedRoots(doc).has(docRoot);
}

export function isStateRootLocked(
  state: LockState | undefined,
  root?: string
): boolean {
  if (!state) return false;
  return (
    state.lockedRoots.has(normalizeRoot(root)) ||
    (root !== undefined && state.lockedRoots.has(root))
  );
}

export function evaluatePathLock(
  doc: DocumentValue,
  state: LockState | undefined,
  path: Path,
  root?: string,
  includeDescendants = false
): boolean {
  const docRoot = toDocRoot(root);
  if (isStateRootLocked(state, docRoot)) return true;
  if (isNamedRootOwnerLocked(doc, docRoot)) return true;
  if (hasPersistedLockAtOrAbove(doc, path, docRoot)) return true;
  if (state) {
    for (const entry of state.lockedEntries) {
      if (!sameRoot(entry.root, docRoot)) continue;
      if (entry.path.length === 0 || pathStartsWith(path, entry.path)) {
        return true;
      }
      if (includeDescendants && pathIsAncestor(path, entry.path)) {
        return true;
      }
    }
  }
  if (includeDescendants) {
    if (path.length === 0) {
      return treeHasLockedDescendant(getRootNodes(doc, docRoot), doc);
    }
    const node = getNodeAtDoc(doc, path, docRoot);
    return Boolean(
      node && isElementNode(node) && treeHasLockedDescendant([node], doc)
    );
  }
  return false;
}

export function hasBlockingAncestorOrRootLock(
  doc: DocumentValue,
  lockState: LockState | undefined,
  paths: readonly Path[],
  root?: string
): boolean {
  const resolvedRoot = normalizeRoot(root);
  if (
    lockState &&
    (isStateRootLocked(lockState, resolvedRoot) ||
      lockState.lockedEntries.some(
        (e) =>
          sameRoot(e.root, resolvedRoot) &&
          (e.path.length === 0 || paths.some((p) => pathIsAncestor(e.path, p)))
      ))
  ) {
    return true;
  }
  return paths.some((p) =>
    hasPersistedLockAtOrAbove(doc, p, resolvedRoot, true)
  );
}

export function isIdAssignOnlyStep(step: Step): boolean {
  if (step.kind !== 'setProps') return false;
  const keys = Object.keys(step.next);
  if (keys.length === 0 || !keys.every((k) => k === 'id')) return false;
  if (step.prev && Object.keys(step.prev).some((k) => k !== 'id')) {
    return false;
  }
  return (
    typeof step.next.id === 'string' &&
    step.next.id.length > 0 &&
    (step.prev?.id === undefined ||
      step.prev.id === null ||
      step.prev.id === '')
  );
}

export function isExemptSetPropsStep(
  step: Extract<Step, { readonly kind: 'setProps' }>,
  targetNode: Descendant | null | undefined,
  exemptions: readonly LockWriteExemptionSpec[],
  editor?: Editor
): boolean {
  if (!targetNode || !isElementNode(targetNode) || exemptions.length === 0) {
    return false;
  }
  const touchedKeys = new Set<string>([
    ...Object.keys(step.next),
    ...Object.keys(step.prev ?? {}),
  ]);
  if (touchedKeys.size === 0 || touchedKeys.has('locked')) return false;
  for (const ex of exemptions) {
    if (typeof ex.allow === 'function') {
      try {
        if (
          ex.allow({
            ...(editor ? { editor } : {}),
            element: targetNode,
            modifications: step.next,
            path: step.path,
            root: step.root,
          })
        ) {
          return true;
        }
      } catch {
        // Ignore failing exemption predicates.
      }
    }
    if (Array.isArray(ex.properties) && ex.properties.length > 0) {
      const allowed = new Set(ex.properties);
      let allAllowed = true;
      for (const k of touchedKeys) {
        if (!allowed.has(k)) {
          allAllowed = false;
          break;
        }
      }
      if (allAllowed) return true;
    }
  }
  return false;
}

export function collectLockExemptionsFromEditor(
  editor: Editor
): readonly LockWriteExemptionSpec[] {
  const out: LockWriteExemptionSpec[] = [];
  for (const item of facet(editor, contributionFacet)) {
    const val = item.value;
    if (
      val &&
      typeof val === 'object' &&
      (item.id === LOCK_WRITE_EXEMPTION_CONTRIBUTION_ID ||
        (val as LockWriteExemptionSpec)[LOCK_WRITE_EXEMPTION_TAG] === true)
    ) {
      out.push(val as LockWriteExemptionSpec);
    }
  }
  return out;
}

function extractRootFromTarget(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const fromSel = selectionRoot(value as Selection);
  if (typeof fromSel === 'string' && fromSel.length > 0) return fromSel;
  const rec = value as { readonly root?: unknown };
  return typeof rec.root === 'string' && rec.root.length > 0
    ? rec.root
    : undefined;
}

function resolveTargetRoot(
  editor: Editor,
  at?: LockLocation | readonly NodeKey[],
  explicitRoot?: string
): string {
  if (explicitRoot !== undefined) return normalizeRoot(explicitRoot);
  const candidate =
    at === undefined
      ? extractRootFromTarget(currentSelection(editor))
      : extractRootFromTarget(at);
  if (candidate !== undefined) return normalizeRoot(candidate);
  const viewRoot = editor?.state?.root;
  return normalizeRoot(typeof viewRoot === 'string' ? viewRoot : undefined);
}

function comparePathsLex(a: Path, b: Path): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

export function expandRangePaths(
  doc: DocumentValue,
  range: Range,
  root?: string
): readonly Path[] {
  const { anchor, focus } = range;
  if (pathEquals(anchor.path, focus.path)) return [anchor.path];
  const [startPath, endPath] =
    comparePathsLex(anchor.path, focus.path) <= 0
      ? [anchor.path, focus.path]
      : [focus.path, anchor.path];
  const out: Path[] = [];
  const walk = (nodes: readonly Descendant[], prefix: Path): void => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      const path = [...prefix, i];
      if (
        comparePathsLex(path, startPath) < 0 &&
        !pathIsAncestor(path, startPath)
      ) {
        continue;
      }
      if (
        comparePathsLex(path, endPath) > 0 &&
        !pathStartsWith(path, endPath)
      ) {
        break;
      }
      if (isElementNode(node) && node.children.length > 0) {
        walk(node.children, path);
      } else {
        out.push(path);
      }
    }
  };
  walk(getRootNodes(doc, root), []);
  return out.length > 0 ? out : [startPath, endPath];
}

type ResolvedTargetGroup = Readonly<{
  readonly paths: readonly Path[];
  readonly root: string;
}>;

function locateNodeKeyWithRoot(
  editor: Editor,
  key: NodeKey | string,
  preferredRoot: string
): { readonly path: Path; readonly root: string } | null {
  const draft = draftOf(editor);
  if (draft?.steps.length) {
    const find = (
      nodes: readonly Descendant[],
      base: Path = []
    ): Path | undefined => {
      for (const [index, node] of nodes.entries()) {
        const path = [...base, index];
        if (draft.key(node) === key) return path;
        if (isElementNode(node)) {
          const nested = find(node.children, path);
          if (nested) return nested;
        }
      }
      return undefined;
    };
    for (const root of new Set([
      preferredRoot,
      'main',
      ...Object.keys(draft.getValue().roots ?? {}),
    ])) {
      const path = find(draft.children(root));
      if (path) return { path, root };
    }
    return null;
  }
  const direct = nodesGet(editor, key as NodeKey, preferredRoot);
  if (direct) return { path: direct[1], root: preferredRoot };
  if (preferredRoot !== 'main') {
    const mainHit = nodesGet(editor, key as NodeKey, 'main');
    if (mainHit) return { path: mainHit[1], root: 'main' };
  }
  const { roots } = getVisibleValue(editor);
  if (roots) {
    for (const rootName of Object.keys(roots)) {
      if (!Object.hasOwn(roots, rootName) || rootName === preferredRoot) {
        continue;
      }
      const hit = nodesGet(editor, key as NodeKey, rootName);
      if (hit) return { path: hit[1], root: rootName };
    }
  }
  return null;
}

function groupResolvedTargets(
  hits: ReadonlyArray<{ readonly path: Path; readonly root: string }>
): readonly ResolvedTargetGroup[] {
  if (hits.length === 0) return [];
  const byRoot = new Map<string, Path[]>();
  for (const hit of hits) {
    let list = byRoot.get(hit.root);
    if (!list) {
      list = [];
      byRoot.set(hit.root, list);
    }
    list.push(hit.path);
  }
  return [...byRoot.entries()].map(([root, paths]) => ({ paths, root }));
}

function resolveTargetGroups(
  editor: Editor,
  at?: LockLocation | readonly NodeKey[],
  fallbackRoot = 'main',
  preferKeys = false
): readonly ResolvedTargetGroup[] {
  if (at === null) return [];
  const target = at === undefined ? currentSelection(editor) : at;
  if (!target) return [];
  if (typeof target === 'string' || typeof target === 'number') {
    const hit = locateNodeKeyWithRoot(editor, target, fallbackRoot);
    return hit ? [{ paths: [hit.path], root: hit.root }] : [];
  }
  if (Array.isArray(target)) {
    if (target.length === 0) {
      return preferKeys ? [] : [{ paths: [[]], root: fallbackRoot }];
    }
    if (preferKeys) {
      const byKeys: Array<{ readonly path: Path; readonly root: string }> = [];
      let allLiveKeys = true;
      for (const item of target as readonly NodeKey[]) {
        const hit = locateNodeKeyWithRoot(editor, item, fallbackRoot);
        if (hit) {
          byKeys.push(hit);
        } else {
          allLiveKeys = false;
          break;
        }
      }
      if (allLiveKeys && byKeys.length > 0) {
        return groupResolvedTargets(byKeys);
      }
    }
    if (typeof target[0] === 'number') {
      return [{ paths: [target as Path], root: fallbackRoot }];
    }
    const hits: Array<{ readonly path: Path; readonly root: string }> = [];
    for (const key of target as readonly NodeKey[]) {
      const hit = locateNodeKeyWithRoot(editor, key, fallbackRoot);
      if (hit) hits.push(hit);
    }
    return groupResolvedTargets(hits);
  }
  if (typeof target === 'object') {
    if ('kind' in target && target.kind === 'multi-range') {
      return target.ranges.flatMap((range) =>
        resolveTargetGroups(editor, range, fallbackRoot)
      );
    }
    if ('kind' in target && target.kind === 'grid') {
      const {
        anchorCell: [ar, ac],
        focusCell: [fr, fc],
        tablePath,
      } = target;
      const paths: Path[] = [];
      for (let r = Math.min(ar, fr); r <= Math.max(ar, fr); r += 1) {
        for (let c = Math.min(ac, fc); c <= Math.max(ac, fc); c += 1) {
          paths.push([...tablePath, r, c]);
        }
      }
      return [{ paths, root: fallbackRoot }];
    }
    if ('paths' in target && Array.isArray(target.paths)) {
      return target.paths.length > 0
        ? [{ paths: target.paths, root: fallbackRoot }]
        : [];
    }
    if ('path' in target && Array.isArray(target.path)) {
      return [{ paths: [target.path], root: fallbackRoot }];
    }
    if (
      'anchor' in target &&
      target.anchor &&
      Array.isArray(target.anchor.path)
    ) {
      if (
        'focus' in target &&
        target.focus &&
        Array.isArray(target.focus.path)
      ) {
        return [
          {
            paths: expandRangePaths(
              getVisibleValue(editor),
              { anchor: target.anchor, focus: target.focus },
              fallbackRoot
            ),
            root: fallbackRoot,
          },
        ];
      }
      return [{ paths: [target.anchor.path], root: fallbackRoot }];
    }
  }
  return [];
}

function resolveRawChildIndex(
  projNode: Descendant,
  rawList: readonly Descendant[]
): number {
  let cur: unknown = projNode;
  const seen = new WeakSet<object>();
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur);
    const idx = rawList.indexOf(cur as Descendant);
    if (idx !== -1) return idx;
    const origin = getProjectedNodeOrigin(cur);
    if (!origin || origin === cur) break;
    cur = origin;
  }
  if (isElementNode(projNode) && projNode.id) {
    let hit = -1;
    let count = 0;
    for (let i = 0; i < rawList.length; i += 1) {
      const n = rawList[i];
      if (isElementNode(n) && n.id === projNode.id) {
        hit = i;
        count += 1;
      }
    }
    if (count === 1) return hit;
  }
  return -1;
}

export function mapProjectedPathToRaw(
  editor: Editor,
  path: Path,
  root?: string
): Path | null {
  if (path.length === 0) return path;
  const rawDoc = getRawDocumentValue(editor);
  const readDoc = getVisibleValue(editor);
  if (rawDoc === readDoc) return path;
  let readList = getRootNodes(readDoc, root);
  let rawList = getRootNodes(rawDoc, root);
  if (readList === rawList) return path;

  const mapped: number[] = [];
  for (let depth = 0; depth < path.length; depth += 1) {
    const projNode = readList[path[depth]];
    if (!projNode) return null;
    const rawIdx = resolveRawChildIndex(projNode, rawList);
    if (rawIdx < 0) return null;
    mapped.push(rawIdx);
    if (depth + 1 < path.length) {
      const rawNode = rawList[rawIdx];
      if (!isElementNode(projNode) || !isElementNode(rawNode)) return null;
      readList = projNode.children;
      rawList = rawNode.children;
      if (readList === rawList) {
        mapped.push(...path.slice(depth + 1));
        break;
      }
    }
  }
  return mapped;
}

const LOCK_TABLE_CELL_TYPES = new Set([
  'table-cell',
  'table-header',
  'tableCell',
  'tableHeader',
  'tableHeaderCell',
  'td',
  'th',
]);

export function resolveRawElementTargets(
  editor: Editor,
  at?: LockLocation
): { readonly paths: readonly Path[]; readonly root: string } {
  const fallbackRoot = resolveTargetRoot(editor, at);
  const group = resolveTargetGroups(editor, at, fallbackRoot)[0];
  const root = group?.root ?? fallbackRoot;
  const docRoot = toDocRoot(root);
  const projectedPaths = group?.paths ?? [];
  const promoteTableCells = at === undefined;
  const rawDoc = promoteTableCells ? getRawDocumentValue(editor) : null;
  const lockState = promoteTableCells
    ? editor.getPort(LOCK_INTERNAL_PORT)?.state
    : undefined;
  const isRawOwnLocked = (path: Path): boolean => {
    if (rawDoc && isNodeLockedProp(getNodeAtDoc(rawDoc, path, docRoot))) {
      return true;
    }
    if (!lockState) return false;
    const key = path.join(',');
    return lockState.lockedEntries.some(
      (e) => sameRoot(e.root, root) && e.path.join(',') === key
    );
  };
  const seen = new Set<string>();
  const out: Path[] = [];
  const promotedCellKeys = new Set<string>();
  const innerLockedCellKeys = new Set<string>();
  for (const p of projectedPaths) {
    const node = getNodeAtDoc(getVisibleValue(editor), p, docRoot);
    const elPath =
      node && isElementNode(node) ? p : p.length > 1 ? p.slice(0, -1) : p;
    const elNode = getNodeAtDoc(getVisibleValue(editor), elPath, docRoot);
    if (!elNode || !isElementNode(elNode)) continue;
    const rawPath = mapProjectedPathToRaw(editor, elPath, root);
    if (!rawPath) continue;
    let targetPath = rawPath;
    if (promoteTableCells && rawDoc) {
      const rawNode = getNodeAtDoc(rawDoc, rawPath, docRoot);
      const isCell =
        isElementNode(rawNode) && LOCK_TABLE_CELL_TYPES.has(rawNode.type);
      if (!isCell) {
        let cellPath: Path | null = null;
        for (let depth = rawPath.length - 1; depth >= 1; depth -= 1) {
          const ancestorPath = rawPath.slice(0, depth);
          const ancestor = getNodeAtDoc(rawDoc, ancestorPath, docRoot);
          if (
            isElementNode(ancestor) &&
            LOCK_TABLE_CELL_TYPES.has(ancestor.type)
          ) {
            cellPath = ancestorPath;
            break;
          }
        }
        if (cellPath) {
          const cellKey = cellPath.join(',');
          let hasInnerOwnLock = false;
          for (
            let depth = rawPath.length;
            depth > cellPath.length;
            depth -= 1
          ) {
            if (isRawOwnLocked(rawPath.slice(0, depth))) {
              hasInnerOwnLock = true;
              break;
            }
          }
          if (hasInnerOwnLock) {
            innerLockedCellKeys.add(cellKey);
          } else {
            targetPath = cellPath;
            promotedCellKeys.add(cellKey);
          }
        }
      }
    }
    const key = targetPath.join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(targetPath);
  }
  const filtered =
    innerLockedCellKeys.size > 0
      ? out.filter((p) => {
          const k = p.join(',');
          return !(promotedCellKeys.has(k) && innerLockedCellKeys.has(k));
        })
      : out;
  return { paths: filtered, root };
}

export function buildLockReadMethods(editor: Editor) {
  const getState = () => editor.getPort(LOCK_INTERNAL_PORT)?.state;
  const isPathOwnLocked = (path: Path, root?: string): boolean => {
    if (
      isNodeLockedProp(
        getNodeAtDoc(getVisibleValue(editor), path, toDocRoot(root))
      )
    ) {
      return true;
    }
    return (
      getState()?.lockedEntries.some(
        (e) => sameRoot(e.root, root) && pathEquals(e.path, path)
      ) ?? false
    );
  };
  const checkProjectedPaths = (
    paths: readonly Path[],
    root: string,
    includeDescendants: boolean
  ): boolean => {
    const doc = getVisibleValue(editor);
    return paths.some((path) =>
      evaluatePathLock(doc, getState(), path, root, includeDescendants)
    );
  };
  const checkLocked = (
    paths: readonly Path[],
    root: string,
    includeDescendants: boolean
  ): boolean =>
    isStateRootLocked(getState(), root) ||
    checkProjectedPaths(paths, root, includeDescendants);
  return {
    containsLocked: (at?: LockLocation | readonly NodeKey[]): boolean => {
      if (Array.isArray(at) && at.length === 0) return false;
      const fallbackRoot = resolveTargetRoot(editor, at);
      const groups = resolveTargetGroups(editor, at, fallbackRoot, true);
      if (groups.length === 0) {
        return isStateRootLocked(getState(), fallbackRoot);
      }
      return groups.some((g) => checkLocked(g.paths, g.root, true));
    },
    isLocked: (at?: LockLocation): boolean => {
      const fallbackRoot = resolveTargetRoot(editor, at);
      const groups = resolveTargetGroups(editor, at, fallbackRoot);
      if (groups.length === 0) {
        return isStateRootLocked(getState(), fallbackRoot);
      }
      return groups.some((g) => checkLocked(g.paths, g.root, false));
    },
    isOwnLocked: (at?: LockLocation): boolean => {
      const fallbackRoot = resolveTargetRoot(editor, at);
      const groups = resolveTargetGroups(editor, at, fallbackRoot);
      let matched = 0;
      for (const g of groups) {
        const docRoot = toDocRoot(g.root);
        for (const p of g.paths) {
          const node = getNodeAtDoc(getVisibleValue(editor), p, docRoot);
          const elPath =
            node && isElementNode(node) ? p : p.length > 1 ? p.slice(0, -1) : p;
          if (node) {
            matched += 1;
            if (!isPathOwnLocked(elPath, g.root)) return false;
          }
        }
      }
      return matched > 0;
    },
    isPathLocked: (path: Path, root?: string): boolean =>
      checkLocked([path], resolveTargetRoot(editor, undefined, root), true),
    isPathOwnLocked,
    isRangeLocked: (range: Range, root?: string): boolean => {
      const resolvedRoot = resolveTargetRoot(editor, range, root);
      return checkLocked(
        expandRangePaths(getVisibleValue(editor), range, resolvedRoot),
        resolvedRoot,
        true
      );
    },
  };
}
