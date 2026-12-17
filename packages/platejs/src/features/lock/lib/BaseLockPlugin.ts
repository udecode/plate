import {
  definePlugin,
  definePluginPoint,
  defineUpdateAnnotation,
  type DocumentChange,
  documentReplacement,
  editorCommands,
  ElementApi,
  locateAt,
  NodeApi,
  nodeWriteVeto,
  PathApi,
  property,
  RangeApi,
  schema,
  screenReaderAnnouncementEffect,
  SelectionApi,
  target,
  transferVeto,
  txLocate,
  type Descendant,
  type EditorCommit,
  type EditorCoreStateView,
  type EditorDocumentValue,
  type EditorSelection,
  type Element,
  type Location,
  type NodeKey,
  type NodeSelection,
  type Path,
  type RootKey,
} from '../../../core';
import {
  type AnyEditor,
  authoredDirectProperties,
  canPlaceBlocksAtPath,
  claimsHistoryReplay,
  EditorRefusalError,
  type EditorTransactionSpecBuilder,
  getActiveEditorTransaction,
  getActiveEditorUpdateId,
  getActiveEditorUpdateIds,
  type InternalEditorSchemaApi,
  getEditorCommitSnapshot,
  getInternalEditorRuntimeOwner,
  getPluginContributions,
  hasNonWritableAt,
  isEditorDryRun,
  MAIN_ROOT_KEY,
  nonWritableContent,
  nonWritableRoot,
  readCommitRootIndex,
  readDocumentRootChildren,
  readShownDocument,
  registerEditorAdmissionCheck,
  registerEditorTransactionGuard,
  resolveLocationRoot,
  skipHistoryIfOnlyProperties,
  subscribeEditorRefusals,
  visitDocumentChangeSections,
} from '../../../facade';

const LOCK_KEY = 'locked' as const;
const LOCK_ANNOUNCEMENT_COOLDOWN_MS = 800;
const LOCK_ANNOUNCEMENT_TEXT =
  'This block is locked. Unlock it to make changes.';

type LockRefusalListener = (refusal: LockRefusal) => void;

type RecordedTransferVeto = Readonly<{
  blockingKeys: readonly string[];
  targetPath: Path;
  targetRoot: RootKey;
}>;

const REFUSAL_LISTENERS = new WeakMap<object, Set<LockRefusalListener>>();
const LAST_TRANSFER_VETO = new WeakMap<object, RecordedTransferVeto>();

const hasAuthoredPendingInsertion = (element: object): boolean => {
  const raw = (element as Record<string, unknown>).authored;

  if (!Array.isArray(raw)) return false;

  return raw.some(
    (entry) =>
      typeof entry === 'object' &&
      entry !== null &&
      (entry as Record<string, unknown>).kind === 'insert'
  );
};

const ACTIVE_LOCK_NONCES = new WeakMap<object, Set<string>>();
const DRY_RUN_LOCK_NONCE = '__lock_dry_run__';
let nextLockNonceId = 0;

const createLockNonce = (editor: AnyEditor): string => {
  nextLockNonceId += 1;
  const nonce = `lock:${nextLockNonceId}:${Math.random().toString(36).slice(2)}`;
  const updateId = getActiveEditorUpdateId(editor);

  if (updateId) {
    let nonces = ACTIVE_LOCK_NONCES.get(updateId);

    if (!nonces) {
      nonces = new Set();
      ACTIVE_LOCK_NONCES.set(updateId, nonces);
    }
    nonces.add(nonce);
  }

  return nonce;
};

const hasActiveLockNonce = (editor: AnyEditor, nonce: string): boolean => {
  for (const updateId of getActiveEditorUpdateIds(editor)) {
    if (ACTIVE_LOCK_NONCES.get(updateId)?.has(nonce)) {
      return true;
    }
  }

  return false;
};

const consumeActiveLockNonce = (editor: AnyEditor, nonce: string) => {
  for (const updateId of getActiveEditorUpdateIds(editor)) {
    const nonces = ACTIVE_LOCK_NONCES.get(updateId);

    if (nonces?.delete(nonce) && nonces.size === 0) {
      ACTIVE_LOCK_NONCES.delete(updateId);
    }
  }
};

type LockAuthorityEntry = Readonly<{
  key: NodeKey;
  nonce: string;
  root: RootKey;
}>;

const lockAuthority = defineUpdateAnnotation<readonly LockAuthorityEntry[]>({
  combine: (previous, next) => [...previous, ...next],
  key: 'lock.authority',
});

/** Options selecting the target block for a lock, unlock, or toggle command. */
export type LockTargetOptions = Readonly<{
  /** Target location, node selection, or node key. Defaults to the current selection. */
  at?: Location | NodeKey | NodeSelection;
}>;

/**
 * Refusal payload emitted when a transaction tries to mutate a locked block
 * or locked root.
 */
export type LockRefusal = Readonly<{
  blockingKeys?: readonly string[];
  reason: 'block-locked';
}>;

/**
 * Returns whether a refusal payload from `editor.update.result()` or
 * `onRefusal` came from a locked block (`reason === 'block-locked'`).
 */
export const isLockRefusal = (value: unknown): value is LockRefusal => {
  if (
    typeof value !== 'object' ||
    value === null ||
    (value as { reason?: unknown }).reason !== 'block-locked'
  ) {
    return false;
  }
  const { blockingKeys } = value as { blockingKeys?: unknown };

  return (
    blockingKeys === undefined ||
    (Array.isArray(blockingKeys) &&
      blockingKeys.every((key) => typeof key === 'string'))
  );
};

/** Property-write context passed to a `lockWriteExemption` contributor. */
export type LockWriteExemptionInput = Readonly<{
  /** Document value before the commit applied. */
  before: EditorDocumentValue;
  /** Target element receiving the property modifications. */
  element: Element;
  /** Non-lock property modifications applied to `element` in this section. */
  modifications: ReadonlyArray<
    Readonly<{
      key: string;
      type: string;
      value?: unknown;
      values?: readonly unknown[];
    }>
  >;
  /** Path of `element` inside `root`. */
  path: Path;
  /** Root key containing `element`. */
  root: RootKey;
}>;

/** Predicate approving validated property writes on elements inside locked blocks. */
export type LockWriteExemption = (input: LockWriteExemptionInput) => boolean;

/**
 * Plugin point allowing features (such as inline fields) to approve validated
 * element-property writes inside locked blocks without weakening the lock guard.
 */
export const lockWriteExemption = definePluginPoint<LockWriteExemption>(
  'lock.write.exemption'
);

type RootChildRootEdge = Readonly<{
  childRoot: RootKey;
  ownerLocked: boolean;
}>;

const EMPTY_ROOT_SET: ReadonlySet<RootKey> = new Set();
const EMPTY_ROOT_EDGES: readonly RootChildRootEdge[] = [];

const LOCK_ROOT_CACHE = new WeakMap<
  EditorDocumentValue,
  ReadonlySet<RootKey>
>();
const ROOT_CHILD_EDGES_CACHE = new WeakMap<
  readonly Descendant[],
  readonly RootChildRootEdge[]
>();
const OWNER_COMMITTED_LOCK_CACHE = new WeakMap<
  object,
  Readonly<{ lockedRoots: ReadonlySet<RootKey>; version: number }>
>();

type LockStateReader = EditorCoreStateView | EditorTransactionSpecBuilder;

const isOwnLockedElement = (node: unknown): boolean =>
  ElementApi.isElement(node) && node.locked === true;

const hasLockedDescendant = (
  node: Element,
  value?: EditorDocumentValue,
  visited = new Set<RootKey>()
): boolean => {
  for (const child of node.children) {
    if (
      ElementApi.isElement(child) &&
      (child.locked === true || hasLockedDescendant(child, value, visited))
    ) {
      return true;
    }
  }

  const { childRoots } = node as Element & {
    childRoots?: Readonly<Record<string, RootKey>>;
  };

  if (childRoots && value) {
    for (const root of Object.values(childRoots)) {
      if (visited.has(root)) continue;
      visited.add(root);

      for (const child of rootChildrenOf(value, root)) {
        if (
          ElementApi.isElement(child) &&
          (child.locked === true || hasLockedDescendant(child, value, visited))
        ) {
          return true;
        }
      }
    }
  }

  return false;
};

const rootChildrenOf = (
  value: EditorDocumentValue,
  root: RootKey
): readonly Descendant[] => readDocumentRootChildren(value, root) ?? [];

const getElementInRoot = (
  value: EditorDocumentValue,
  root: RootKey,
  path: Path
): Element | undefined => {
  if (path.length === 0) return undefined;

  let current: unknown = rootChildrenOf(value, root)[path[0]];

  if (!ElementApi.isElement(current)) return undefined;

  for (let index = 1; index < path.length; index += 1) {
    current = current.children[path[index]];
    if (!ElementApi.isElement(current)) return undefined;
  }

  return current;
};

const resolveTargetRoot = (
  reader: LockStateReader,
  editor: AnyEditor,
  at?: EditorSelection | Location | NodeKey
): RootKey => {
  if (at === undefined) {
    const selection = reader.selection.value();
    const selectionRoot = selection && SelectionApi.root(selection);

    if (selectionRoot) return selectionRoot;
  } else if (SelectionApi.isSelection(at)) {
    return SelectionApi.root(at) ?? resolveLocationRoot(editor, undefined);
  }

  return resolveLocationRoot(editor, at);
};

const hasLockedElementAtOrAbovePath = (
  value: EditorDocumentValue,
  root: RootKey,
  path: Path
): boolean => {
  let siblings = rootChildrenOf(value, root);

  for (const index of path) {
    const node = siblings[index];

    if (!ElementApi.isElement(node)) return false;
    if (node.locked === true) return true;
    siblings = node.children;
  }

  return false;
};

const hasLockedElementAtOrAbovePathInState = (
  reader: LockStateReader,
  editor: AnyEditor,
  root: RootKey,
  path: Path
): boolean => {
  const viewRoot = reader.view.root() ?? MAIN_ROOT_KEY;

  if (root === viewRoot) {
    for (let depth = 1; depth <= path.length; depth += 1) {
      const candidate = reader.nodes.get(
        depth === path.length ? path : path.slice(0, depth)
      )?.[0];

      if (!ElementApi.isElement(candidate)) return false;
      if (candidate.locked === true) return true;
    }

    return false;
  }

  return hasLockedElementAtOrAbovePath(
    readLockDocumentValue(editor, reader),
    root,
    path
  );
};

const hasLockedProperAncestor = (
  value: EditorDocumentValue,
  root: RootKey,
  path: Path
): boolean =>
  path.length > 1 &&
  hasLockedElementAtOrAbovePath(value, root, path.slice(0, -1));

const treeContainsLocked = (children: readonly Descendant[]): boolean => {
  for (const child of children) {
    if (!ElementApi.isElement(child)) continue;
    if (child.locked === true || treeContainsLocked(child.children)) {
      return true;
    }
  }

  return false;
};

const valueContainsLocked = (value: EditorDocumentValue): boolean => {
  if (treeContainsLocked(value.children)) return true;
  if (!value.roots) return false;

  for (const rootChildren of Object.values(value.roots)) {
    if (treeContainsLocked(rootChildren)) return true;
  }

  return false;
};

const collectRootChildEdges = (
  nodes: readonly Descendant[],
  allowCache: boolean
): readonly RootChildRootEdge[] => {
  const cached = ROOT_CHILD_EDGES_CACHE.get(nodes);

  if (cached) return cached;

  const edges: RootChildRootEdge[] = [];

  const walk = (children: readonly Descendant[], ancestorLocked: boolean) => {
    for (const node of children) {
      if (!ElementApi.isElement(node)) continue;

      const locked = ancestorLocked || node.locked === true;
      const { childRoots } = node as Element & {
        childRoots?: Record<string, unknown>;
      };

      if (childRoots && typeof childRoots === 'object') {
        for (const childRoot of Object.values(childRoots)) {
          if (typeof childRoot !== 'string') continue;
          edges.push({ childRoot, ownerLocked: locked });
        }
      }

      walk(node.children, locked);
    }
  };

  walk(nodes, false);

  const result = edges.length === 0 ? EMPTY_ROOT_EDGES : edges;

  if (allowCache) {
    ROOT_CHILD_EDGES_CACHE.set(nodes, result);
  }

  return result;
};

const computeLockedRootsFromValue = (
  value: EditorDocumentValue,
  allowCache: boolean
): ReadonlySet<RootKey> => {
  const { roots } = value;

  if (!roots) return EMPTY_ROOT_SET;

  const rootNames = Object.keys(roots);

  if (rootNames.length === 0) return EMPTY_ROOT_SET;

  const ownersByRoot = new Map<
    RootKey,
    Array<Readonly<{ ownerLocked: boolean; ownerRoot: RootKey }>>
  >();

  const registerEdges = (
    ownerRoot: RootKey,
    edges: readonly RootChildRootEdge[]
  ) => {
    for (const edge of edges) {
      let list = ownersByRoot.get(edge.childRoot);

      if (!list) {
        list = [];
        ownersByRoot.set(edge.childRoot, list);
      }

      list.push({ ownerLocked: edge.ownerLocked, ownerRoot });
    }
  };

  registerEdges(
    MAIN_ROOT_KEY,
    collectRootChildEdges(value.children, allowCache)
  );
  for (const rootName of rootNames) {
    const rootChildren = readDocumentRootChildren(value, rootName);

    if (rootChildren) {
      registerEdges(rootName, collectRootChildEdges(rootChildren, allowCache));
    }
  }

  if (ownersByRoot.size === 0) return EMPTY_ROOT_SET;

  const memo = new Map<RootKey, boolean>();

  const checkRoot = (root: RootKey, visiting: Set<RootKey>): boolean => {
    const known = memo.get(root);

    if (known !== undefined) return known;
    if (visiting.has(root)) return false;
    visiting.add(root);

    const owners = ownersByRoot.get(root);
    let locked = false;

    if (owners) {
      for (const owner of owners) {
        if (
          owner.ownerLocked ||
          (owner.ownerRoot !== MAIN_ROOT_KEY &&
            checkRoot(owner.ownerRoot, visiting))
        ) {
          locked = true;
          break;
        }
      }
    }

    visiting.delete(root);
    memo.set(root, locked);

    return locked;
  };

  const lockedRoots = new Set<RootKey>();

  for (const root of rootNames) {
    if (checkRoot(root, new Set())) {
      lockedRoots.add(root);
    }
  }

  return lockedRoots.size === 0 ? EMPTY_ROOT_SET : lockedRoots;
};

const isRootLockedForValue = (
  value: EditorDocumentValue,
  root: RootKey,
  allowCache: boolean
): boolean => {
  if (root === MAIN_ROOT_KEY) return false;

  const cached = LOCK_ROOT_CACHE.get(value);

  if (cached) return cached.has(root);

  const lockedRoots = computeLockedRootsFromValue(value, allowCache);

  if (allowCache) {
    LOCK_ROOT_CACHE.set(value, lockedRoots);
  }

  return lockedRoots.has(root);
};

const readLockDocumentValue = (
  editor: AnyEditor,
  state?: LockStateReader
): EditorDocumentValue =>
  readShownDocument(editor) ??
  state?.value() ??
  getActiveEditorTransaction(editor)?.value() ??
  editor.read.value();

const getLockedRoots = (
  editor: AnyEditor,
  committedValue?: EditorDocumentValue,
  state?: LockStateReader
): ReadonlySet<RootKey> => {
  const dryRun = isEditorDryRun(editor);

  if (committedValue !== undefined) {
    const cached = LOCK_ROOT_CACHE.get(committedValue);

    if (cached) return cached;

    const lockedRoots = computeLockedRootsFromValue(committedValue, !dryRun);

    if (!dryRun) {
      LOCK_ROOT_CACHE.set(committedValue, lockedRoots);
    }

    return lockedRoots;
  }

  const shown = readShownDocument(editor);

  if (shown) {
    const cached = LOCK_ROOT_CACHE.get(shown);

    if (cached) return cached;

    const lockedRoots = computeLockedRootsFromValue(shown, !dryRun);

    if (!dryRun) {
      LOCK_ROOT_CACHE.set(shown, lockedRoots);
    }

    return lockedRoots;
  }

  const activeTransaction = getActiveEditorTransaction(editor);

  if (activeTransaction) {
    const draftValue = state ? state.value() : activeTransaction.value();

    return computeLockedRootsFromValue(draftValue, false);
  }

  const owner = getInternalEditorRuntimeOwner(editor);
  const version = owner.read.lastCommit()?.version ?? 0;
  const ownerCached = OWNER_COMMITTED_LOCK_CACHE.get(owner);

  if (ownerCached && ownerCached.version === version) {
    return ownerCached.lockedRoots;
  }

  const value = state ? state.value() : editor.read.value();
  const cached = LOCK_ROOT_CACHE.get(value);
  const lockedRoots = cached ?? computeLockedRootsFromValue(value, !dryRun);

  if (!dryRun) {
    if (!cached) {
      LOCK_ROOT_CACHE.set(value, lockedRoots);
    }
    OWNER_COMMITTED_LOCK_CACHE.set(owner, { lockedRoots, version });
  }

  return lockedRoots;
};

const isRootLocked = (
  editor: AnyEditor,
  root: RootKey,
  committedValue?: EditorDocumentValue,
  state?: LockStateReader
): boolean =>
  root !== MAIN_ROOT_KEY &&
  getLockedRoots(editor, committedValue, state).has(root);

const canReuseLockedRootsAcrossCommit = (
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  change: DocumentChange,
  commit: EditorCommit
): boolean => {
  if (commit.annotations[documentReplacement.key] === true) return false;
  if (change.createRoots.size > 0 || change.deleteRoots.size > 0) return false;
  if (change.empty) return true;

  const hasOpenLockedAncestor = (
    index: ReturnType<typeof readCommitRootIndex>,
    pos: number
  ): boolean => {
    if (!index) return true;

    for (const ancestor of index.openContextAt(pos)) {
      if (
        ancestor.path.length === 0 ||
        ancestor.from >= pos ||
        pos >= ancestor.to
      ) {
        continue;
      }
      if (isOwnLockedElement(index.node(ancestor.path))) {
        return true;
      }
    }

    return false;
  };

  const hasLockOrChildRootOpening = (
    index: ReturnType<typeof readCommitRootIndex>,
    from: number,
    to: number
  ): boolean => {
    if (!index) return true;
    if (to <= from) return false;

    let found = false;

    index.elementsOpeningIn(from, to, (node) => {
      if (
        node.locked === true ||
        (node as Element & { childRoots?: unknown }).childRoots !== undefined
      ) {
        found = true;
      }
    });

    return found;
  };

  let dirty = false;

  visitDocumentChangeSections(change, (section) => {
    if (section.kind === 'properties') {
      if (
        section.modifications.some(
          (modification) =>
            modification.key === LOCK_KEY || modification.key === 'childRoots'
        )
      ) {
        dirty = true;
        return false;
      }

      return true;
    }

    const beforeIndex = readCommitRootIndex(before, section.root);
    const afterIndex = readCommitRootIndex(after, section.root);

    if (!beforeIndex || !afterIndex) {
      dirty = true;
      return false;
    }

    if (
      hasOpenLockedAncestor(beforeIndex, section.fromA) ||
      (section.toA > section.fromA &&
        hasOpenLockedAncestor(beforeIndex, section.toA - 1)) ||
      hasOpenLockedAncestor(afterIndex, section.fromB) ||
      (section.toB > section.fromB &&
        hasOpenLockedAncestor(afterIndex, section.toB - 1)) ||
      hasLockOrChildRootOpening(beforeIndex, section.fromA, section.toA) ||
      hasLockOrChildRootOpening(afterIndex, section.fromB, section.toB)
    ) {
      dirty = true;
      return false;
    }

    return true;
  });

  return !dirty;
};

const findBlockInRoot = (
  value: EditorDocumentValue,
  root: RootKey,
  path: Path,
  isBlock: (node: Element) => boolean
): readonly [Element, Path] | undefined => {
  for (let depth = path.length; depth >= 1; depth -= 1) {
    const candidatePath = depth === path.length ? path : path.slice(0, depth);
    const candidate = getElementInRoot(value, root, candidatePath);

    if (candidate && isBlock(candidate)) {
      return [candidate, candidatePath];
    }
  }

  return undefined;
};

const resolveBlockEntries = (
  reader: LockStateReader,
  editor: AnyEditor,
  at?: EditorSelection | Location | NodeKey
): ReadonlyArray<readonly [Element, Path]> => {
  const isBlock = (node: Element) => reader.schema.isBlock(node);

  if (typeof at === 'string') {
    const entry = reader.nodes.get(at);

    if (!entry) return [];

    const [node, path] = entry;

    if (ElementApi.isElement(node) && isBlock(node)) {
      return [[node, path]];
    }

    const found = findBlockInRoot(
      readLockDocumentValue(editor, reader),
      resolveLocationRoot(editor, at),
      path,
      isBlock
    );

    return found ? [found] : [];
  }

  if (at === undefined) {
    const selectedNodes = reader.selection.nodes();

    if (selectedNodes.length > 0) {
      const root = resolveTargetRoot(reader, editor, undefined);
      const results: Array<readonly [Element, Path]> = [];
      let value: EditorDocumentValue | undefined;

      for (const [node, path] of selectedNodes) {
        if (ElementApi.isElement(node) && isBlock(node)) {
          results.push([node, path]);
        } else {
          value ??= readLockDocumentValue(editor, reader);
          const found = findBlockInRoot(value, root, path, isBlock);

          if (found) results.push(found);
        }
      }

      return results;
    }
  }

  const targetLocation = at ?? reader.selection.value();

  if (!targetLocation || SelectionApi.isRecord(targetLocation)) return [];

  if (SelectionApi.isNode(targetLocation)) {
    const value = readLockDocumentValue(editor, reader);
    const root = resolveTargetRoot(reader, editor, targetLocation);
    const results: Array<readonly [Element, Path]> = [];

    for (const path of targetLocation.paths) {
      const found = findBlockInRoot(value, root, path, isBlock);

      if (found) results.push(found);
    }

    return results;
  }

  if (SelectionApi.isGrid(targetLocation)) {
    const grid = reader.selection.grid(targetLocation);

    if (!grid) return [];

    const value = readLockDocumentValue(editor, reader);
    const root = resolveTargetRoot(reader, editor, targetLocation);
    const results: Array<readonly [Element, Path]> = [];
    const seen = new Set<string>();

    for (const cellPath of grid.cellPaths) {
      const found = findBlockInRoot(value, root, cellPath, isBlock);

      if (!found) continue;
      const key = found[1].join(',');

      if (seen.has(key)) continue;
      seen.add(key);
      results.push(found);
    }

    return results;
  }

  if (SelectionApi.isMultiRange(targetLocation)) {
    const results: Array<readonly [Element, Path]> = [];
    const seen = new Set<string>();

    for (const range of targetLocation.ranges) {
      const entries: ReadonlyArray<readonly [Element, Path]> =
        RangeApi.isExpanded(range)
          ? [...reader.nodes.blocks({ at: range, mode: 'lowest' })]
          : (() => {
              const above = reader.nodes.above({
                at: range,
                match: (candidate): candidate is Element =>
                  ElementApi.isElement(candidate) && isBlock(candidate),
                mode: 'lowest',
              });

              return above ? [above] : [];
            })();

      for (const entry of entries) {
        const key = entry[1].join(',');

        if (seen.has(key)) continue;
        seen.add(key);
        results.push(entry);
      }
    }

    return results;
  }

  if (PathApi.isPath(targetLocation)) {
    const node = reader.nodes.get(targetLocation)?.[0];

    if (ElementApi.isElement(node) && isBlock(node)) {
      return [[node, targetLocation]];
    }

    const above = reader.nodes.above({
      at: targetLocation,
      match: (candidate): candidate is Element =>
        ElementApi.isElement(candidate) && isBlock(candidate),
      mode: 'lowest',
    });

    return above ? [above] : [];
  }

  if (RangeApi.isRange(targetLocation) && RangeApi.isExpanded(targetLocation)) {
    return [
      ...reader.nodes.blocks({
        at: targetLocation,
        mode: 'lowest',
      }),
    ];
  }

  const above = reader.nodes.above({
    at: targetLocation,
    match: (candidate): candidate is Element =>
      ElementApi.isElement(candidate) && isBlock(candidate),
    mode: 'lowest',
  });

  return above ? [above] : [];
};

const findOwnLockedAncestorPath = (
  value: EditorDocumentValue,
  root: RootKey,
  path: Path
): Path | null => {
  if (path.length === 0) return null;

  let siblings = rootChildrenOf(value, root);

  for (let depth = 0; depth < path.length; depth += 1) {
    const node = siblings[path[depth]];

    if (!ElementApi.isElement(node)) return null;
    if (node.locked === true) return path.slice(0, depth + 1);
    siblings = node.children;
  }

  return null;
};

const getElementAtPath = (
  value: EditorDocumentValue,
  root: RootKey,
  path: Path
): Element | null => {
  if (path.length === 0) return null;

  let siblings = rootChildrenOf(value, root);
  let node: Descendant | undefined;

  for (const index of path) {
    node = siblings[index];
    if (!ElementApi.isElement(node)) return null;
    siblings = node.children;
  }

  return ElementApi.isElement(node) ? node : null;
};

const readNodeKeyInRoot = (
  editor: AnyEditor,
  value: EditorDocumentValue,
  root: RootKey,
  path: Path
): NodeKey | null => {
  const element = getElementAtPath(value, root, path);

  if (!element) return null;

  return editor.read.key(element);
};

const collectLockedDescendantKeys = (
  editor: AnyEditor,
  node: Element,
  out: Set<string>,
  value?: EditorDocumentValue,
  visited = new Set<RootKey>()
): void => {
  if (node.locked === true) {
    const key = editor.read.key(node);

    if (key) out.add(key);
    return;
  }

  for (const child of node.children) {
    if (ElementApi.isElement(child)) {
      collectLockedDescendantKeys(editor, child, out, value, visited);
    }
  }

  const { childRoots } = node as Element & {
    childRoots?: Readonly<Record<string, RootKey>>;
  };

  if (childRoots && value) {
    for (const root of Object.values(childRoots)) {
      if (visited.has(root)) continue;
      visited.add(root);

      for (const child of rootChildrenOf(value, root)) {
        if (ElementApi.isElement(child)) {
          collectLockedDescendantKeys(editor, child, out, value, visited);
        }
      }
    }
  }
};

const normalizeBlockingKeys = (
  editor: AnyEditor,
  rawKeys: readonly string[] | undefined,
  value: EditorDocumentValue
): readonly string[] => {
  if (!rawKeys || rawKeys.length === 0) return [];

  const normalized = new Set<string>();

  for (const key of rawKeys) {
    const nodeKey = key as NodeKey;
    const entry = editor.read.nodes.get(nodeKey);

    if (entry) {
      const root = resolveLocationRoot(editor, nodeKey);
      const ancestorPath = findOwnLockedAncestorPath(value, root, entry[1]);

      if (ancestorPath) {
        const ancestorKey = readNodeKeyInRoot(
          editor,
          value,
          root,
          ancestorPath
        );

        if (ancestorKey) {
          normalized.add(ancestorKey);
          continue;
        }
      }
    }

    normalized.add(key);
  }

  return [...normalized];
};

const classifyLockRefusal = (
  editor: AnyEditor,
  refusal: unknown
): LockRefusal | null => {
  if (typeof refusal !== 'object' || refusal === null) return null;

  const owner = getInternalEditorRuntimeOwner(editor);
  const record = refusal as Record<string, unknown>;
  const value = readLockDocumentValue(editor);

  if (record.reason !== 'transfer-veto') {
    LAST_TRANSFER_VETO.delete(owner);
  }

  if (record.reason === 'block-locked') {
    const rawKeys = Array.isArray(record.blockingKeys)
      ? record.blockingKeys.filter(
          (key): key is string => typeof key === 'string'
        )
      : undefined;
    const blockingKeys = normalizeBlockingKeys(editor, rawKeys, value);

    return { blockingKeys, reason: 'block-locked' };
  }

  if (record.reason === 'non-writable') {
    const rawKeys = Array.isArray(record.blockingKeys)
      ? record.blockingKeys.filter(
          (key): key is string => typeof key === 'string'
        )
      : [];
    const matched = new Set<string>();
    let anyFromLock = false;

    for (const key of rawKeys) {
      const nodeKey = key as NodeKey;
      const root = resolveLocationRoot(editor, nodeKey);

      if (isRootLocked(editor, root, value)) {
        anyFromLock = true;
        matched.add(key);
        continue;
      }

      const entry = editor.read.nodes.get(nodeKey);

      if (!entry) continue;

      const ancestorPath = findOwnLockedAncestorPath(value, root, entry[1]);

      if (ancestorPath) {
        anyFromLock = true;
        const ancestorKey = readNodeKeyInRoot(
          editor,
          value,
          root,
          ancestorPath
        );

        matched.add(ancestorKey ?? key);
        continue;
      }

      if (
        ElementApi.isElement(entry[0]) &&
        hasLockedDescendant(entry[0], value)
      ) {
        anyFromLock = true;
        collectLockedDescendantKeys(editor, entry[0], matched, value);
      }
    }

    if (!anyFromLock && rawKeys.length === 0) {
      const refusalRoot =
        typeof record.root === 'string'
          ? record.root
          : (editor.read.view.root() ?? MAIN_ROOT_KEY);

      if (isRootLocked(editor, refusalRoot, value)) {
        anyFromLock = true;
      }
    }

    return anyFromLock
      ? { blockingKeys: [...matched], reason: 'block-locked' }
      : null;
  }

  if (
    record.reason === 'node-write-veto' &&
    Array.isArray(record.path) &&
    typeof record.root === 'string'
  ) {
    const path = record.path as Path;
    const { root } = record;
    const kind = typeof record.kind === 'string' ? record.kind : undefined;
    const node = getElementAtPath(value, root, path);

    if (isRootLocked(editor, root, value)) {
      const key = node ? editor.read.key(node) : null;

      return {
        blockingKeys: key ? [key] : [],
        reason: 'block-locked',
      };
    }

    const ancestorPath = findOwnLockedAncestorPath(value, root, path);

    if (ancestorPath) {
      const ancestorKey = readNodeKeyInRoot(editor, value, root, ancestorPath);

      return {
        blockingKeys: ancestorKey ? [ancestorKey] : [],
        reason: 'block-locked',
      };
    }

    if (kind === 'unwrap' && node && hasLockedDescendant(node, value)) {
      const descendantKeys = new Set<string>();

      collectLockedDescendantKeys(editor, node, descendantKeys, value);

      return {
        blockingKeys: [...descendantKeys],
        reason: 'block-locked',
      };
    }

    return null;
  }

  if (
    record.reason === 'transfer-veto' &&
    Array.isArray(record.path) &&
    typeof record.root === 'string'
  ) {
    const recorded = LAST_TRANSFER_VETO.get(owner);

    LAST_TRANSFER_VETO.delete(owner);

    if (
      recorded &&
      recorded.targetRoot === record.root &&
      PathApi.equals(recorded.targetPath, record.path as Path)
    ) {
      return {
        blockingKeys: recorded.blockingKeys,
        reason: 'block-locked',
      };
    }
  }

  return null;
};

/**
 * Headless plugin for per-block locking. Stores an optional `locked: true`
 * property on any block element, protects locked blocks and locked content
 * roots against local edits, deletion, structural wraps/unwraps/merges, moves,
 * local undo replays, and peer sync server admission (`'sync-admit'`), keeps
 * locked text selectable/copyable/searchable, and lets `lockWriteExemption`
 * contributors approve validated property writes (such as inline field fills)
 * inside locked blocks. Per-actor restrictions on which `edit` peers may lock
 * or unlock blocks belong in `SyncServerOptions.onAdmit`.
 */
export const BaseLockPlugin = definePlugin('lock', {
  activate: ({ editor, onCleanup }) => {
    const owner = getInternalEditorRuntimeOwner(editor);
    let lastAnnouncedAt = 0;
    let announcing = false;

    const announceLockRefusal = () => {
      const now = Date.now();

      if (announcing || now - lastAnnouncedAt < LOCK_ANNOUNCEMENT_COOLDOWN_MS) {
        return;
      }

      lastAnnouncedAt = now;
      announcing = true;
      try {
        editor.update((tx) => {
          tx.tags.add('history-skip');
          tx.effects.emit(
            screenReaderAnnouncementEffect,
            LOCK_ANNOUNCEMENT_TEXT
          );
        });
      } catch {
        queueMicrotask(() => {
          if (announcing) return;
          announcing = true;
          try {
            editor.update((tx) => {
              tx.tags.add('history-skip');
              tx.effects.emit(
                screenReaderAnnouncementEffect,
                LOCK_ANNOUNCEMENT_TEXT
              );
            });
          } catch {
            // Ignore disposed or read-only editors during deferred retry.
          } finally {
            announcing = false;
          }
        });
      } finally {
        announcing = false;
      }
    };

    onCleanup(
      subscribeEditorRefusals(editor, (refusal) => {
        const normalized = classifyLockRefusal(editor, refusal);

        if (!normalized) return;

        announceLockRefusal();

        const listeners = REFUSAL_LISTENERS.get(owner);

        if (!listeners || listeners.size === 0) return;

        for (const listener of [...listeners]) {
          try {
            listener(normalized);
          } catch {
            // Isolate subscriber faults so other refusal listeners still run.
          }
        }
      })
    );

    onCleanup(
      registerEditorAdmissionCheck(
        editor,
        ({ after, before, change, commit }) => {
          const isSyncAdmit = commit.tags.includes('sync-admit');

          if (commit.tags.includes('collaboration') && !isSyncAdmit) return;
          if (commit.annotations[documentReplacement.key] === true) return;

          const isHistoryReplay =
            commit.tags.includes('historic') || claimsHistoryReplay(commit);

          const hasRecordChanges = commit.changed.hasAny('records');

          if (change.empty && !isHistoryReplay && !hasRecordChanges) {
            return;
          }

          const blockingKeys = new Set<NodeKey>();
          const refuse = (message: string, key?: NodeKey | null): never => {
            if (key) blockingKeys.add(key);

            throw new EditorRefusalError(
              {
                blockingKeys: [...blockingKeys],
                reason: 'block-locked',
              },
              message
            );
          };

          if (
            commit.annotations[documentReplacement.key] === false &&
            (valueContainsLocked(before) || valueContainsLocked(after))
          ) {
            refuse(
              'Cannot mix document replacement with edits when locked blocks are present.'
            );
          }

          let beforeLockedRoots: ReadonlySet<RootKey> | undefined;
          const isBeforeRootLocked = (root: RootKey) => {
            if (root === MAIN_ROOT_KEY) return false;
            if (!beforeLockedRoots) {
              const ownerCached = OWNER_COMMITTED_LOCK_CACHE.get(owner);

              beforeLockedRoots =
                LOCK_ROOT_CACHE.get(before) ??
                (ownerCached && ownerCached.version === commit.previousVersion
                  ? ownerCached.lockedRoots
                  : getLockedRoots(editor, before));
            }

            return beforeLockedRoots.has(root);
          };

          for (const deletedRoot of change.deleteRoots) {
            if (
              isBeforeRootLocked(deletedRoot) ||
              treeContainsLocked(rootChildrenOf(before, deletedRoot))
            ) {
              refuse(`Cannot delete locked content root "${deletedRoot}".`);
            }
          }

          const dryRun = isEditorDryRun(editor);
          const authorized = new Set<string>();
          const authorityEntries = commit.annotations[lockAuthority.key] as
            | readonly LockAuthorityEntry[]
            | undefined;

          if (authorityEntries) {
            for (const entry of authorityEntries) {
              if (
                hasActiveLockNonce(editor, entry.nonce) ||
                (dryRun && entry.nonce === DRY_RUN_LOCK_NONCE)
              ) {
                authorized.add(`${entry.root}:${entry.key}`);
              }
            }
          }

          const hasPendingAuthoredInsertionAt = (
            index: NonNullable<ReturnType<typeof readCommitRootIndex>>,
            node: object,
            position: number
          ): boolean => {
            if (hasAuthoredPendingInsertion(node)) return true;

            for (const ancestor of index.openContextAt(position)) {
              if (ancestor.path.length === 0) continue;
              const ancestorNode = index.node(ancestor.path);

              if (
                ElementApi.isElement(ancestorNode) &&
                hasAuthoredPendingInsertion(ancestorNode)
              ) {
                return true;
              }
            }

            return false;
          };

          const exemptions = getPluginContributions(editor, lockWriteExemption);

          visitDocumentChangeSections(change, (section) => {
            const { root } = section;
            const beforeIndex = readCommitRootIndex(before, root);

            if (!beforeIndex) return;

            const rootLocked = isBeforeRootLocked(root);

            if (section.kind === 'properties') {
              const resolved = beforeIndex.nodeStartingAt(section.fromA);

              if (!resolved) {
                if (rootLocked) {
                  refuse('Cannot edit properties inside a locked root.');
                }
                return;
              }

              const targetPath = resolved.path;
              const node = beforeIndex.node(targetPath);

              if (!ElementApi.isElement(node)) {
                if (
                  rootLocked ||
                  hasLockedProperAncestor(before, root, targetPath)
                ) {
                  const beforeSnap = getEditorCommitSnapshot(
                    commit,
                    root,
                    'before'
                  );
                  const ancestorPath = findOwnLockedAncestorPath(
                    before,
                    root,
                    targetPath
                  );
                  const ancestorKey = ancestorPath
                    ? beforeSnap.index.keyAt(ancestorPath)
                    : null;

                  refuse(
                    'Cannot modify text marks inside a locked block.',
                    ancestorKey
                  );
                }
                return;
              }

              const beforeSnap = getEditorCommitSnapshot(
                commit,
                root,
                'before'
              );
              const nodeKey = beforeSnap.index.keyAt(targetPath);
              const hasLockMod = section.modifications.some(
                (modification) => modification.key === LOCK_KEY
              );
              const nonLockMods = hasLockMod
                ? section.modifications.filter(
                    (modification) => modification.key !== LOCK_KEY
                  )
                : section.modifications;

              if (hasLockMod) {
                const isAuthorized =
                  (nodeKey !== null && authorized.has(`${root}:${nodeKey}`)) ||
                  commit.tags.includes('historic') ||
                  (isSyncAdmit &&
                    nonLockMods.length === 0 &&
                    !hasPendingAuthoredInsertionAt(
                      beforeIndex,
                      node,
                      section.fromA
                    ));

                if (!isAuthorized) {
                  refuse(
                    'Use BaseLockPlugin commands to change a block lock.',
                    nodeKey
                  );
                }
              }

              if (nonLockMods.length === 0) return;

              const effectivelyLocked =
                rootLocked ||
                node.locked === true ||
                hasLockedProperAncestor(before, root, targetPath);

              if (!effectivelyLocked) return;

              const exempted = exemptions.some((exemption) =>
                exemption({
                  before,
                  element: node,
                  modifications: nonLockMods,
                  path: targetPath,
                  root,
                })
              );

              if (!exempted) {
                const ancestorPath = findOwnLockedAncestorPath(
                  before,
                  root,
                  targetPath
                );
                const blockingKey = ancestorPath
                  ? beforeSnap.index.keyAt(ancestorPath)
                  : nodeKey;

                refuse(
                  'Cannot edit properties of a locked block.',
                  blockingKey ?? nodeKey
                );
              }

              return;
            }

            if (rootLocked) {
              refuse('Cannot edit content inside a locked root.');
            }

            const checkOpenAncestors = (position: number) => {
              for (const ancestor of beforeIndex.openContextAt(position)) {
                const ancestorPath = ancestor.path;

                if (
                  ancestorPath.length === 0 ||
                  ancestor.from >= position ||
                  position >= ancestor.to
                ) {
                  continue;
                }

                const ancestorNode = beforeIndex.node(ancestorPath);

                if (isOwnLockedElement(ancestorNode)) {
                  const beforeSnap = getEditorCommitSnapshot(
                    commit,
                    root,
                    'before'
                  );

                  refuse(
                    'Cannot edit content inside a locked block.',
                    beforeSnap.index.keyAt(ancestorPath)
                  );
                }
              }
            };

            checkOpenAncestors(section.fromA);
            if (section.toA > section.fromA) {
              checkOpenAncestors(section.toA - 1);
              beforeIndex.elementsOpeningIn(
                section.fromA,
                section.toA,
                (openingNode, from) => {
                  const opening = beforeIndex.nodeStartingAt(from);

                  if (isOwnLockedElement(openingNode)) {
                    const beforeSnap = getEditorCommitSnapshot(
                      commit,
                      root,
                      'before'
                    );

                    refuse(
                      'Cannot remove or replace a locked block.',
                      opening ? beforeSnap.index.keyAt(opening.path) : null
                    );
                  }
                  if (opening && opening.to > section.toA) {
                    beforeIndex.elementsOpeningIn(
                      section.toA,
                      opening.to,
                      (childNode, childFrom) => {
                        if (isOwnLockedElement(childNode)) {
                          const childOpening =
                            beforeIndex.nodeStartingAt(childFrom);
                          const beforeSnap = getEditorCommitSnapshot(
                            commit,
                            root,
                            'before'
                          );

                          refuse(
                            'Cannot unwrap a locked block.',
                            childOpening
                              ? beforeSnap.index.keyAt(childOpening.path)
                              : null
                          );
                        }
                      }
                    );
                  }
                }
              );
            }

            if (section.toB > section.fromB) {
              const afterIndex = readCommitRootIndex(after, root);

              if (afterIndex) {
                afterIndex.elementsOpeningIn(
                  section.fromB,
                  section.toB,
                  (openingNode, from) => {
                    if (
                      isSyncAdmit &&
                      isOwnLockedElement(openingNode) &&
                      hasPendingAuthoredInsertionAt(
                        afterIndex,
                        openingNode,
                        from
                      )
                    ) {
                      refuse(
                        'Cannot insert a locked block as a pending suggestion.'
                      );
                    }

                    const opening = afterIndex.nodeStartingAt(from);

                    if (opening && opening.to > section.toB) {
                      afterIndex.elementsOpeningIn(
                        section.toB,
                        opening.to,
                        (childNode, childFrom) => {
                          if (isOwnLockedElement(childNode)) {
                            const childInfo =
                              afterIndex.nodeStartingAt(childFrom);
                            const afterSnap = getEditorCommitSnapshot(
                              commit,
                              root,
                              'after'
                            );
                            const childKey = childInfo
                              ? afterSnap.index.keyAt(childInfo.path)
                              : null;

                            refuse('Cannot wrap a locked block.', childKey);
                          }
                        }
                      );
                    }
                  }
                );
              }
            }
          });

          if (hasRecordChanges && valueContainsLocked(before)) {
            const docDeltas = commit.changed
              .records()
              .filter(
                (delta) =>
                  delta.scope === 'document' &&
                  delta.recordSet !== 'record-meta' &&
                  delta.recordSet !== 'shared-state'
              );

            if (docDeltas.length > 0) {
              const lockedElementKeys = new Map<string, NodeKey | null>();
              const collectLockedIds = (
                rootKey: RootKey,
                nodes: readonly Descendant[],
                pathPrefix: readonly number[],
                ownLockedPath: Path | null,
                rootLocked: boolean
              ) => {
                for (let index = 0; index < nodes.length; index += 1) {
                  const node = nodes[index];

                  if (!ElementApi.isElement(node)) continue;

                  const path = [...pathPrefix, index];
                  const effectiveOwnLockedPath =
                    ownLockedPath ?? (isOwnLockedElement(node) ? path : null);
                  const lockedHere =
                    rootLocked || effectiveOwnLockedPath !== null;

                  if (
                    lockedHere &&
                    typeof node.id === 'string' &&
                    node.id.length > 0 &&
                    !lockedElementKeys.has(node.id)
                  ) {
                    const beforeSnap = getEditorCommitSnapshot(
                      commit,
                      rootKey,
                      'before'
                    );
                    const blockingKey = beforeSnap.index.keyAt(
                      effectiveOwnLockedPath ?? path
                    );

                    lockedElementKeys.set(node.id, blockingKey);
                  }
                  if (node.children.length > 0) {
                    collectLockedIds(
                      rootKey,
                      node.children,
                      path,
                      effectiveOwnLockedPath,
                      rootLocked
                    );
                  }
                }
              };

              collectLockedIds(MAIN_ROOT_KEY, before.children, [], null, false);
              if (before.roots) {
                for (const [rootKey, rootNodes] of Object.entries(
                  before.roots
                )) {
                  collectLockedIds(
                    rootKey,
                    rootNodes,
                    [],
                    null,
                    isBeforeRootLocked(rootKey)
                  );
                }
              }

              for (const delta of docDeltas) {
                if (lockedElementKeys.has(delta.id)) {
                  refuse(
                    `Cannot modify record "${delta.id}" in "${delta.recordSet}" while block "${delta.id}" is locked.`,
                    lockedElementKeys.get(delta.id)
                  );
                }
              }
            }
          }
        }
      )
    );

    onCleanup(
      registerEditorTransactionGuard(
        editor,
        ({ after, before, change, commit }) => {
          LAST_TRANSFER_VETO.delete(owner);

          const isHistoryReplay =
            commit.tags.includes('historic') || claimsHistoryReplay(commit);

          if (
            !commit.tags.includes('collaboration') &&
            commit.annotations[documentReplacement.key] !== true &&
            (!change.empty || isHistoryReplay)
          ) {
            const authorityEntries = commit.annotations[lockAuthority.key] as
              | readonly LockAuthorityEntry[]
              | undefined;

            if (authorityEntries) {
              for (const entry of authorityEntries) {
                consumeActiveLockNonce(editor, entry.nonce);
              }
            }
          }

          const ownerCached = OWNER_COMMITTED_LOCK_CACHE.get(owner);
          const beforeLockedRoots =
            LOCK_ROOT_CACHE.get(before) ??
            (ownerCached && ownerCached.version === commit.previousVersion
              ? ownerCached.lockedRoots
              : undefined);

          if (
            beforeLockedRoots &&
            canReuseLockedRootsAcrossCommit(before, after, change, commit)
          ) {
            LOCK_ROOT_CACHE.set(after, beforeLockedRoots);
            OWNER_COMMITTED_LOCK_CACHE.set(owner, {
              lockedRoots: beforeLockedRoots,
              version: commit.version,
            });
          }
        }
      )
    );
  },
  api: ({ editor }) => ({
    /**
     * Subscribe to normalized lock refusals emitted after local writes,
     * native Cut/IME/drag denials, structural vetoes, or shortcut guards are
     * declined. Returns an unsubscribe callback.
     */
    subscribeRefusals: (listener: LockRefusalListener) => {
      const owner = getInternalEditorRuntimeOwner(editor);
      const listeners = REFUSAL_LISTENERS.get(owner) ?? new Set();

      listeners.add(listener);
      REFUSAL_LISTENERS.set(owner, listeners);

      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          REFUSAL_LISTENERS.delete(owner);
        }
      };
    },
  }),
  contributions: [
    nonWritableContent.of((node) => node.locked === true),
    nonWritableRoot.of((root, editor) => isRootLocked(editor, root)),
    authoredDirectProperties.of([LOCK_KEY]),
    nodeWriteVeto.of((input, state) => {
      if (input.node.locked === true) return true;

      const value = state.value();

      if (
        input.root !== MAIN_ROOT_KEY &&
        isRootLockedForValue(value, input.root, false)
      ) {
        return true;
      }

      if (hasLockedProperAncestor(value, input.root, input.path)) {
        return true;
      }

      if (input.kind === 'unwrap' && hasLockedDescendant(input.node, value)) {
        return true;
      }

      return false;
    }),
    transferVeto.of((input, editor) => {
      const owner = getInternalEditorRuntimeOwner(editor);
      const value = readLockDocumentValue(editor);
      const targetRoot = editor.read.view.root() ?? MAIN_ROOT_KEY;
      const [targetNode, targetPath] = input.target;
      const recordAndRefuse = (blockingKeys: readonly string[]): true => {
        if (!isEditorDryRun(editor)) {
          LAST_TRANSFER_VETO.set(owner, {
            blockingKeys,
            targetPath,
            targetRoot,
          });
        }

        return true;
      };

      if (!isEditorDryRun(editor)) {
        LAST_TRANSFER_VETO.delete(owner);
      }

      if (isRootLocked(editor, targetRoot, value)) {
        const targetKey = editor.read.key(targetNode);

        return recordAndRefuse(targetKey ? [targetKey] : []);
      }

      if (input.intent === 'move' && input.payload.kind === 'nodes') {
        const sourceValue = readLockDocumentValue(input.from);
        const sourceRoot = input.from.read.view.root() ?? MAIN_ROOT_KEY;

        if (isRootLocked(input.from, sourceRoot, sourceValue)) {
          const sourceKeys = input.payload.nodes
            .map((node) => input.from.read.key(node))
            .filter((key): key is NodeKey => key !== null);

          return recordAndRefuse(sourceKeys);
        }

        const lockedSourceKeys = new Set<string>();
        let hasLockedSource = false;

        for (const node of input.payload.nodes) {
          if (!ElementApi.isElement(node)) continue;

          if (node.locked === true || hasLockedDescendant(node, sourceValue)) {
            hasLockedSource = true;
            collectLockedDescendantKeys(
              input.from,
              node,
              lockedSourceKeys,
              sourceValue
            );
          }
        }

        if (hasLockedSource) {
          return recordAndRefuse([...lockedSourceKeys]);
        }

        for (const parentKey of input.payload.parentKeys) {
          if (!parentKey) continue;

          const parentEntry = input.from.read.nodes.get(parentKey);
          const parentRoot = resolveLocationRoot(input.from, parentKey);

          if (isRootLocked(input.from, parentRoot, sourceValue)) {
            return recordAndRefuse([parentKey]);
          }

          if (
            parentEntry &&
            hasLockedElementAtOrAbovePath(
              sourceValue,
              parentRoot,
              parentEntry[1]
            )
          ) {
            const ancestorPath = findOwnLockedAncestorPath(
              sourceValue,
              parentRoot,
              parentEntry[1]
            );
            const ancestorKey = ancestorPath
              ? readNodeKeyInRoot(
                  input.from,
                  sourceValue,
                  parentRoot,
                  ancestorPath
                )
              : null;

            return recordAndRefuse(ancestorKey ? [ancestorKey] : [parentKey]);
          }
        }
      }

      if (hasLockedProperAncestor(value, targetRoot, targetPath)) {
        const ancestorPath = findOwnLockedAncestorPath(
          value,
          targetRoot,
          targetPath
        );
        const ancestorKey = ancestorPath
          ? readNodeKeyInRoot(editor, value, targetRoot, ancestorPath)
          : null;

        return recordAndRefuse(ancestorKey ? [ancestorKey] : []);
      }

      if (
        input.wrap &&
        (targetNode.locked === true || hasLockedDescendant(targetNode, value))
      ) {
        const targetLockedKeys = new Set<string>();

        collectLockedDescendantKeys(
          editor,
          targetNode,
          targetLockedKeys,
          value
        );

        return recordAndRefuse([...targetLockedKeys]);
      }

      return false;
    }),
  ],
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        dropped: 'Block lock settings are not exported to Word documents.',
      },
      html: {
        decode: ({ element, preserve }) => {
          if (element.getAttribute('data-editor-html-locked') === 'true') {
            preserve('data-editor-html-locked');
            return true;
          }

          return undefined;
        },
        encode: ({ value }) =>
          value ? { attributes: { 'data-editor-html-locked': 'true' } } : null,
        match: [{ attributes: { 'data-editor-html-locked': 'true' } }],
      },
    }),
  read: ({ editor, state }) => ({
    /**
     * Return `true` when `at` (a location, node key, node key list, or the
     * current selection) is locked or contains any locked descendant or owned
     * content root.
     */
    containsLocked: (
      at?: Location | NodeKey | NodeSelection | readonly NodeKey[]
    ): boolean => {
      let cachedValue: EditorDocumentValue | undefined;
      const getValue = () =>
        (cachedValue ??= readLockDocumentValue(editor, state));

      if (Array.isArray(at)) {
        if (at.length === 0) return false;
        if (typeof at[0] === 'string') {
          for (const key of at as readonly NodeKey[]) {
            const root = resolveLocationRoot(editor, key);

            if (isRootLocked(editor, root, undefined, state)) return true;

            const entries = resolveBlockEntries(state, editor, key);

            if (
              entries.some(
                ([node, path]) =>
                  node.locked === true ||
                  hasLockedElementAtOrAbovePathInState(
                    state,
                    editor,
                    root,
                    path
                  ) ||
                  hasLockedDescendant(node, getValue())
              )
            ) {
              return true;
            }
          }

          return false;
        }
      }

      const targetAt = at as Location | NodeKey | NodeSelection | undefined;
      const root = resolveTargetRoot(state, editor, targetAt);

      if (isRootLocked(editor, root, undefined, state)) return true;

      const entries = resolveBlockEntries(state, editor, targetAt);

      if (entries.length === 0) return false;

      return entries.some(
        ([node, path]) =>
          node.locked === true ||
          hasLockedElementAtOrAbovePathInState(state, editor, root, path) ||
          hasLockedDescendant(node, getValue())
      );
    },
    /**
     * Return `true` when the block at `at` (or the current selection) is
     * effectively locked, either via its own `locked` flag, a locked ancestor,
     * or a locked `childRoots` owner.
     */
    isLocked: (at?: Location | NodeKey | NodeSelection): boolean => {
      const root = resolveTargetRoot(state, editor, at);

      if (isRootLocked(editor, root, undefined, state)) return true;

      const entries = resolveBlockEntries(state, editor, at);

      if (entries.length === 0) return false;

      return entries.some(
        ([node, path]) =>
          node.locked === true ||
          hasLockedElementAtOrAbovePathInState(state, editor, root, path)
      );
    },
    /**
     * Return `true` only when the target block itself owns `locked: true`
     * (ignoring ancestor or parent-root locks). Use this for lock toggle
     * controls and own-lock badges.
     */
    isOwnLocked: (at?: Location | NodeKey | NodeSelection): boolean => {
      const entries = resolveBlockEntries(state, editor, at);

      return (
        entries.length > 0 && entries.every(([node]) => node.locked === true)
      );
    },
  }),
  schema: () => ({
    properties: {
      locked: schema.elementProperty(property.boolean(), {
        copy: 'drop',
        split: 'drop',
        target: target.not(target.group('inline')),
        typeChange: 'preserve-if-allowed',
      }),
    },
  }),
  update: ({ editor, tx }) => {
    const applyLockState = (
      mode: 'lock' | 'toggle' | 'unlock',
      options?: LockTargetOptions
    ): boolean => {
      const entries = resolveBlockEntries(tx, editor, options?.at);

      if (entries.length === 0) return false;

      const shouldLock =
        mode === 'lock'
          ? true
          : mode === 'unlock'
            ? false
            : !entries.every(([node]) => node.locked === true);
      const authorityEntries: LockAuthorityEntry[] = [];
      const keysToChange: NodeKey[] = [];

      for (const [node] of entries) {
        const currentlyLocked = node.locked === true;

        if (currentlyLocked === shouldLock) continue;

        const key = tx.key(node);

        if (!key) continue;

        authorityEntries.push({
          key,
          nonce: isEditorDryRun(editor)
            ? DRY_RUN_LOCK_NONCE
            : createLockNonce(editor),
          root: resolveLocationRoot(editor, key),
        });
        keysToChange.push(key);
      }

      if (keysToChange.length === 0) return false;

      tx.annotations.set(lockAuthority, authorityEntries);
      tx.annotations.set(skipHistoryIfOnlyProperties, [LOCK_KEY]);

      for (const key of keysToChange) {
        if (shouldLock) {
          tx.nodes.set({ locked: true }, { at: key });
        } else {
          tx.nodes.unset(LOCK_KEY, { at: key });
        }
      }

      return true;
    };

    return {
      /** Lock the target block (or current selection). */
      lock: txLocate(locateAt(0), (options?: LockTargetOptions) =>
        applyLockState('lock', options)
      ),
      /** Toggle the lock state on the target block (or current selection). */
      toggle: txLocate(locateAt(0), (options?: LockTargetOptions) =>
        applyLockState('toggle', options)
      ),
      /** Unlock the target block (or current selection). */
      unlock: txLocate(locateAt(0), (options?: LockTargetOptions) =>
        applyLockState('unlock', options)
      ),
    };
  },
}).extend(({ editor }) => ({
  commands: ({ handle }) => [
    handle(editorCommands.insertBreak, ({ state }) => {
      const selection = state.selection();

      if (
        !selection ||
        !RangeApi.isRange(selection) ||
        !RangeApi.isCollapsed(selection)
      ) {
        return false;
      }

      const root =
        SelectionApi.root(selection) ?? state.view.root() ?? MAIN_ROOT_KEY;
      const refuseBreak = (message: string, key?: NodeKey | null) =>
        state.transaction(() => {
          throw new EditorRefusalError(
            {
              blockingKeys: key ? [key] : [],
              reason: 'block-locked',
            },
            message
          );
        });

      if (isRootLocked(editor, root, undefined, state)) {
        return refuseBreak('Cannot insert a break inside a locked root.');
      }

      const viewRoot = state.view.root() ?? MAIN_ROOT_KEY;
      const crossRootValue =
        root !== viewRoot ? readLockDocumentValue(editor, state) : undefined;
      const getNodeAt = (path: Path) =>
        crossRootValue
          ? getElementInRoot(crossRootValue, root, path)
          : state.nodes.get(path)?.[0];

      const caretPath = selection.anchor.path;
      let highestLockedPath: Path | null = null;
      let highestLockedNode: Element | null = null;
      let cursor: Path = caretPath;

      while (cursor.length > 0) {
        const node = getNodeAt(cursor);

        if (isOwnLockedElement(node)) {
          highestLockedPath = cursor;
          highestLockedNode = node as Element;
        }
        cursor = PathApi.parent(cursor);
      }

      if (!highestLockedPath || !highestLockedNode) {
        return false;
      }

      const highestLockedKey = state.key(highestLockedNode);
      const edgeTarget = highestLockedKey ?? highestLockedPath;
      const isAtStart = state.points.isStart(selection.anchor, edgeTarget);
      const isAtEnd = state.points.isEnd(selection.anchor, edgeTarget);

      if (!isAtStart && !isAtEnd) {
        return refuseBreak('Cannot split a locked block.', highestLockedKey);
      }

      const insertPath = isAtStart
        ? highestLockedPath
        : PathApi.next(highestLockedPath);
      const parentPath = PathApi.parent(insertPath);
      const schemaApi = state.schema as unknown as InternalEditorSchemaApi;
      const parent =
        parentPath.length > 0 ? state.nodes.get(parentPath)?.[0] : null;
      const endsInText = (candidate: Element) => {
        let current: unknown = candidate;
        let last: Element = candidate;

        while (NodeApi.isElement(current)) {
          last = current;
          current = current.children.at(-1);
        }

        return NodeApi.isText(last.children.at(-1));
      };
      const candidateBlock =
        hasNonWritableAt(editor, parentPath, {
          includeReadOnly: true,
          root,
        }) ||
        (NodeApi.isElement(parent) && !schemaApi.element(parent.type)?.content)
          ? null
          : schemaApi.tryCreateDefaultChild({
              at: insertPath,
              root: root === MAIN_ROOT_KEY ? undefined : root,
            });
      const defaultChild =
        NodeApi.isElement(candidateBlock) &&
        canPlaceBlocksAtPath(state.schema, insertPath, [candidateBlock], {
          root,
        }) &&
        endsInText(candidateBlock)
          ? candidateBlock
          : null;

      if (!defaultChild) {
        return refuseBreak(
          'Cannot insert a sibling block beside a locked block here.',
          highestLockedKey
        );
      }

      return state.transaction((tx) => {
        tx.nodes.insert(defaultChild, {
          at: insertPath,
          ...(root !== MAIN_ROOT_KEY ? { root } : {}),
          select: true,
        });
      });
    }),
  ],
}));
