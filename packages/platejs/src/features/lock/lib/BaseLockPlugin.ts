import {
  BaseParagraphPlugin,
  definePlugin,
  definePluginPoint,
  defineUpdateAnnotation,
  documentReplacement,
  editorCommands,
  ElementApi,
  locateAt,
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
  type EditorDocumentValue,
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
  getActiveEditorUpdateId,
  getActiveEditorUpdateIds,
  getEditorCommitSnapshot,
  getPluginContributions,
  isEditorDryRun,
  MAIN_ROOT_KEY,
  nonWritableContent,
  nonWritableRoot,
  publishEditorRefusal,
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

const EMPTY_ROOT_SET: ReadonlySet<RootKey> = new Set();

const LOCK_ROOT_CACHE = new WeakMap<
  EditorDocumentValue,
  ReadonlySet<RootKey>
>();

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
  editor: AnyEditor,
  at?: Location | NodeKey | NodeSelection
): RootKey => {
  if (at === undefined) {
    const selection = editor.read.selection();
    const selectionRoot = selection && SelectionApi.root(selection);

    if (selectionRoot) return selectionRoot;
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

const computeLockedRootsFromValue = (
  value: EditorDocumentValue
): ReadonlySet<RootKey> => {
  const { roots } = value;

  if (!roots || Object.keys(roots).length === 0) {
    return EMPTY_ROOT_SET;
  }

  const ownersByRoot = new Map<
    RootKey,
    Array<Readonly<{ ownerLocked: boolean; ownerRoot: RootKey }>>
  >();

  const walk = (
    nodes: readonly Descendant[],
    ownerRoot: RootKey,
    ancestorLocked: boolean
  ) => {
    for (const node of nodes) {
      if (!ElementApi.isElement(node)) continue;

      const locked = ancestorLocked || node.locked === true;
      const { childRoots } = node as Element & {
        childRoots?: Record<string, unknown>;
      };

      if (childRoots && typeof childRoots === 'object') {
        for (const childRoot of Object.values(childRoots)) {
          if (typeof childRoot !== 'string') continue;

          let list = ownersByRoot.get(childRoot);

          if (!list) {
            list = [];
            ownersByRoot.set(childRoot, list);
          }

          list.push({ ownerLocked: locked, ownerRoot });
        }
      }

      walk(node.children, ownerRoot, locked);
    }
  };

  walk(value.children, MAIN_ROOT_KEY, false);
  for (const [rootName, rootChildren] of Object.entries(roots)) {
    walk(rootChildren, rootName, false);
  }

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

  for (const root of Object.keys(roots)) {
    if (checkRoot(root, new Set())) {
      lockedRoots.add(root);
    }
  }

  return lockedRoots;
};

const readLockDocumentValue = (editor: AnyEditor): EditorDocumentValue =>
  readShownDocument(editor) ?? editor.read.value();

const getLockedRoots = (
  editor: AnyEditor,
  committedValue?: EditorDocumentValue
): ReadonlySet<RootKey> => {
  const value = committedValue ?? readLockDocumentValue(editor);

  if (!value.roots || Object.keys(value.roots).length === 0) {
    return EMPTY_ROOT_SET;
  }

  const cached = LOCK_ROOT_CACHE.get(value);

  if (cached) return cached;

  const lockedRoots = computeLockedRootsFromValue(value);

  if (!isEditorDryRun(editor)) {
    LOCK_ROOT_CACHE.set(value, lockedRoots);
  }

  return lockedRoots;
};

const isRootLocked = (
  editor: AnyEditor,
  root: RootKey,
  committedValue?: EditorDocumentValue
): boolean =>
  root !== MAIN_ROOT_KEY && getLockedRoots(editor, committedValue).has(root);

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
  editor: AnyEditor,
  at?: Location | NodeKey | NodeSelection
): ReadonlyArray<readonly [Element, Path]> => {
  const isBlock = (node: Element) => editor.read.schema.isBlock(node);

  if (typeof at === 'string') {
    const entry = editor.read.nodes.get(at);

    if (!entry) return [];

    const [node, path] = entry;

    if (ElementApi.isElement(node) && isBlock(node)) {
      return [[node, path]];
    }

    const found = findBlockInRoot(
      readLockDocumentValue(editor),
      resolveLocationRoot(editor, at),
      path,
      isBlock
    );

    return found ? [found] : [];
  }

  if (at === undefined) {
    const selectedNodes = editor.read.selection.nodes();

    if (selectedNodes.length > 0) {
      const value = readLockDocumentValue(editor);
      const root = resolveTargetRoot(editor, undefined);
      const results: Array<readonly [Element, Path]> = [];

      for (const [node, path] of selectedNodes) {
        if (ElementApi.isElement(node) && isBlock(node)) {
          results.push([node, path]);
        } else {
          const found = findBlockInRoot(value, root, path, isBlock);

          if (found) results.push(found);
        }
      }

      return results;
    }
  }

  const targetLocation = at ?? editor.read.selection();

  if (!targetLocation) return [];

  if (SelectionApi.isNode(targetLocation)) {
    const value = readLockDocumentValue(editor);
    const root = resolveTargetRoot(editor, targetLocation);
    const results: Array<readonly [Element, Path]> = [];

    for (const path of targetLocation.paths) {
      const found = findBlockInRoot(value, root, path, isBlock);

      if (found) results.push(found);
    }

    return results;
  }

  if (PathApi.isPath(targetLocation)) {
    const node = editor.read.nodes.get(targetLocation)?.[0];

    if (ElementApi.isElement(node) && editor.read.schema.isBlock(node)) {
      return [[node, targetLocation]];
    }

    const above = editor.read.nodes.above({
      at: targetLocation,
      match: (candidate): candidate is Element =>
        ElementApi.isElement(candidate) &&
        editor.read.schema.isBlock(candidate),
      mode: 'lowest',
    });

    return above ? [above] : [];
  }

  if (RangeApi.isRange(targetLocation) && RangeApi.isExpanded(targetLocation)) {
    return [
      ...editor.read.nodes.blocks({
        at: targetLocation,
        mode: 'lowest',
      }),
    ];
  }

  const above = editor.read.nodes.above({
    at: targetLocation,
    match: (candidate): candidate is Element =>
      ElementApi.isElement(candidate) && editor.read.schema.isBlock(candidate),
    mode: 'lowest',
  });

  return above ? [above] : [];
};

const isTransferRefusalFromLock = (
  editor: AnyEditor,
  refusal: Readonly<{ path: Path; root: RootKey }>
): boolean => {
  const value = readLockDocumentValue(editor);

  if (isRootLocked(editor, refusal.root, value)) return true;
  if (hasLockedElementAtOrAbovePath(value, refusal.root, refusal.path)) {
    return true;
  }

  let siblings = rootChildrenOf(value, refusal.root);
  let node: Descendant | undefined;

  for (const index of refusal.path) {
    node = siblings[index];
    if (!ElementApi.isElement(node)) return false;
    siblings = node.children;
  }

  return ElementApi.isElement(node) && hasLockedDescendant(node, value);
};

/**
 * Headless plugin for client-side per-block locking. Stores an optional
 * `locked: true` property on any block element, protects locked blocks against
 * local edits, deletion, structural wraps/unwraps/merges, moves, and local undo
 * replays, keeps locked text selectable/copyable/searchable, and lets
 * `lockWriteExemption` contributors approve validated property writes (such as
 * inline field fills) inside locked blocks.
 */
export const BaseLockPlugin = definePlugin('lock', {
  activate: ({ editor, onCleanup }) => {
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
        if (typeof refusal !== 'object' || refusal === null) return;

        const record = refusal as Record<string, unknown>;

        if (record.reason === 'block-locked') {
          announceLockRefusal();
          return;
        }

        if (
          record.reason === 'non-writable' &&
          Array.isArray(record.blockingKeys) &&
          record.blockingKeys.some((key) => {
            if (typeof key !== 'string') return false;

            const nodeKey = key as NodeKey;
            const root = resolveLocationRoot(editor, nodeKey);
            const value = readLockDocumentValue(editor);

            if (isRootLocked(editor, root, value)) return true;

            const entry = editor.read.nodes.get(nodeKey);

            return (
              !!entry && hasLockedElementAtOrAbovePath(value, root, entry[1])
            );
          })
        ) {
          announceLockRefusal();
          return;
        }

        if (
          (record.reason === 'node-write-veto' ||
            record.reason === 'transfer-veto') &&
          Array.isArray(record.path) &&
          typeof record.root === 'string' &&
          isTransferRefusalFromLock(editor, {
            path: record.path as Path,
            root: record.root,
          })
        ) {
          announceLockRefusal();
        }
      })
    );

    onCleanup(
      registerEditorAdmissionCheck(
        editor,
        ({ after, before, change, commit }) => {
          if (commit.tags.includes('collaboration')) return;
          if (commit.annotations[documentReplacement.key] === true) return;

          const isHistoryReplay =
            commit.tags.includes('historic') || claimsHistoryReplay(commit);

          if (change.empty && !isHistoryReplay) return;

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
          const isBeforeRootLocked = (root: RootKey) =>
            root !== MAIN_ROOT_KEY &&
            (beforeLockedRoots ??= getLockedRoots(editor, before)).has(root);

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
                  refuse('Cannot modify text marks inside a locked block.');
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

              if (hasLockMod) {
                const isAuthorized =
                  (nodeKey !== null && authorized.has(`${root}:${nodeKey}`)) ||
                  commit.tags.includes('historic');

                if (!isAuthorized) {
                  refuse(
                    'Use BaseLockPlugin commands to change a block lock.',
                    nodeKey
                  );
                }
              }

              const nonLockMods = hasLockMod
                ? section.modifications.filter(
                    (modification) => modification.key !== LOCK_KEY
                  )
                : section.modifications;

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
                refuse('Cannot edit properties of a locked block.', nodeKey);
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
                  if (isOwnLockedElement(openingNode)) {
                    const opening = beforeIndex.nodeStartingAt(from);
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
                }
              );
            }
          });
        }
      )
    );

    onCleanup(
      registerEditorTransactionGuard(
        editor,
        ({ after, before, change, commit }) => {
          if (commit.tags.includes('collaboration')) return;
          if (commit.annotations[documentReplacement.key] === true) return;

          const isHistoryReplay =
            commit.tags.includes('historic') || claimsHistoryReplay(commit);

          if (change.empty && !isHistoryReplay) return;

          const authorityEntries = commit.annotations[lockAuthority.key] as
            | readonly LockAuthorityEntry[]
            | undefined;

          if (authorityEntries) {
            for (const entry of authorityEntries) {
              consumeActiveLockNonce(editor, entry.nonce);
            }
          }

          const cachedLockedRoots = LOCK_ROOT_CACHE.get(before);

          if (
            cachedLockedRoots &&
            !commit.changed.hasAny('properties') &&
            !commit.changed.hasAny('structure') &&
            !commit.changed.hasAny('replace')
          ) {
            LOCK_ROOT_CACHE.set(after, cachedLockedRoots);
          }
        }
      )
    );
  },
  contributions: [
    nonWritableContent.of((node) => node.locked === true),
    nonWritableRoot.of((root, editor) => isRootLocked(editor, root)),
    authoredDirectProperties.of([LOCK_KEY]),
    nodeWriteVeto.of((input) => {
      if (input.node.locked === true) return true;
      if (input.kind === 'unwrap' && hasLockedDescendant(input.node)) {
        return true;
      }

      return false;
    }),
    transferVeto.of((input, editor) => {
      const value = readLockDocumentValue(editor);
      const targetRoot = editor.read.view.root() ?? MAIN_ROOT_KEY;

      if (isRootLocked(editor, targetRoot, value)) return true;

      if (input.intent === 'move' && input.payload.kind === 'nodes') {
        const sourceValue = readLockDocumentValue(input.from);
        const sourceRoot = input.from.read.view.root() ?? MAIN_ROOT_KEY;

        if (isRootLocked(input.from, sourceRoot, sourceValue)) return true;

        if (
          input.payload.nodes.some(
            (node) =>
              ElementApi.isElement(node) &&
              (node.locked === true || hasLockedDescendant(node, sourceValue))
          )
        ) {
          return true;
        }

        for (const parentKey of input.payload.parentKeys) {
          if (!parentKey) continue;

          const parentEntry = input.from.read.nodes.get(parentKey);
          const parentRoot = resolveLocationRoot(input.from, parentKey);

          if (
            isRootLocked(input.from, parentRoot, sourceValue) ||
            (parentEntry &&
              hasLockedElementAtOrAbovePath(
                sourceValue,
                parentRoot,
                parentEntry[1]
              ))
          ) {
            return true;
          }
        }
      }

      const [targetNode, targetPath] = input.target;

      if (hasLockedProperAncestor(value, targetRoot, targetPath)) {
        return true;
      }

      if (
        input.wrap &&
        (targetNode.locked === true || hasLockedDescendant(targetNode, value))
      ) {
        return true;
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
  read: ({ editor }) => ({
    /**
     * Return `true` when `at` (a location, node key, node key list, or the
     * current selection) is locked or contains any locked descendant or owned
     * content root.
     */
    containsLocked: (
      at?: Location | NodeKey | NodeSelection | readonly NodeKey[]
    ): boolean => {
      const value = readLockDocumentValue(editor);

      if (Array.isArray(at)) {
        if (at.length === 0) return false;
        if (typeof at[0] === 'string') {
          for (const key of at as readonly NodeKey[]) {
            const root = resolveLocationRoot(editor, key);

            if (isRootLocked(editor, root, value)) return true;

            const entries = resolveBlockEntries(editor, key);

            if (
              entries.some(
                ([node, path]) =>
                  node.locked === true ||
                  hasLockedElementAtOrAbovePath(value, root, path) ||
                  hasLockedDescendant(node, value)
              )
            ) {
              return true;
            }
          }

          return false;
        }
      }

      const targetAt = at as Location | NodeKey | NodeSelection | undefined;
      const root = resolveTargetRoot(editor, targetAt);

      if (isRootLocked(editor, root, value)) return true;

      const entries = resolveBlockEntries(editor, targetAt);

      if (entries.length === 0) return false;

      return entries.some(
        ([node, path]) =>
          node.locked === true ||
          hasLockedElementAtOrAbovePath(value, root, path) ||
          hasLockedDescendant(node, value)
      );
    },
    /**
     * Return `true` when the block at `at` (or the current selection) is
     * effectively locked, either via its own `locked` flag, a locked ancestor,
     * or a locked `childRoots` owner.
     */
    isLocked: (at?: Location | NodeKey | NodeSelection): boolean => {
      const value = readLockDocumentValue(editor);
      const root = resolveTargetRoot(editor, at);

      if (isRootLocked(editor, root, value)) return true;

      const entries = resolveBlockEntries(editor, at);

      if (entries.length === 0) return false;

      return entries.some(
        ([node, path]) =>
          node.locked === true ||
          hasLockedElementAtOrAbovePath(value, root, path)
      );
    },
    /**
     * Return `true` only when the target block itself owns `locked: true`
     * (ignoring ancestor or parent-root locks). Use this for lock toggle
     * controls and own-lock badges.
     */
    isOwnLocked: (at?: Location | NodeKey | NodeSelection): boolean => {
      const entries = resolveBlockEntries(editor, at);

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
    const resolveDraftBlockEntries = (
      at?: Location | NodeKey | NodeSelection
    ): ReadonlyArray<readonly [Element, Path]> => {
      const isBlock = (node: Element) => tx.schema.isBlock(node);

      if (typeof at === 'string') {
        const entry = tx.nodes.get(at);

        if (!entry) return [];

        const [node, path] = entry;

        if (ElementApi.isElement(node) && isBlock(node)) {
          return [[node, path]];
        }

        const found = findBlockInRoot(
          tx.value(),
          resolveLocationRoot(editor, at),
          path,
          isBlock
        );

        return found ? [found] : [];
      }

      if (at === undefined) {
        const selectedNodes = tx.selection.nodes();

        if (selectedNodes.length > 0) {
          const value = tx.value();
          const root = resolveTargetRoot(editor, undefined);
          const results: Array<readonly [Element, Path]> = [];

          for (const [node, path] of selectedNodes) {
            if (ElementApi.isElement(node) && isBlock(node)) {
              results.push([node, path]);
            } else {
              const found = findBlockInRoot(value, root, path, isBlock);

              if (found) results.push(found);
            }
          }

          return results;
        }
      }

      const targetLocation = at ?? tx.selection();

      if (!targetLocation) return [];

      if (SelectionApi.isNode(targetLocation)) {
        const value = tx.value();
        const root = resolveTargetRoot(editor, targetLocation);
        const results: Array<readonly [Element, Path]> = [];

        for (const path of targetLocation.paths) {
          const found = findBlockInRoot(value, root, path, isBlock);

          if (found) results.push(found);
        }

        return results;
      }

      if (PathApi.isPath(targetLocation)) {
        const node = tx.nodes.get(targetLocation)?.[0];

        if (ElementApi.isElement(node) && tx.schema.isBlock(node)) {
          return [[node, targetLocation]];
        }

        const above = tx.nodes.above({
          at: targetLocation,
          match: (candidate): candidate is Element =>
            ElementApi.isElement(candidate) && tx.schema.isBlock(candidate),
          mode: 'lowest',
        });

        return above ? [above] : [];
      }

      if (
        RangeApi.isRange(targetLocation) &&
        RangeApi.isExpanded(targetLocation)
      ) {
        return [
          ...tx.nodes.blocks({
            at: targetLocation,
            mode: 'lowest',
          }),
        ];
      }

      const above = tx.nodes.above({
        at: targetLocation,
        match: (candidate): candidate is Element =>
          ElementApi.isElement(candidate) && tx.schema.isBlock(candidate),
        mode: 'lowest',
      });

      return above ? [above] : [];
    };

    const applyLockState = (
      mode: 'lock' | 'toggle' | 'unlock',
      options?: LockTargetOptions
    ): boolean => {
      const entries = resolveDraftBlockEntries(options?.at);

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
          root: tx.view.root() ?? resolveLocationRoot(editor, key),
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

      const root = state.view.root() ?? MAIN_ROOT_KEY;

      if (isRootLocked(editor, root)) {
        publishEditorRefusal(editor, {
          blockingKeys: [],
          reason: 'block-locked',
        });
        return state.transaction(() => {});
      }

      const caretPath = selection.anchor.path;
      let highestLockedPath: Path | null = null;
      let cursor: Path = caretPath;

      while (cursor.length > 0) {
        const node = state.nodes.get(cursor)?.[0];

        if (isOwnLockedElement(node)) {
          highestLockedPath = cursor;
        }
        cursor = PathApi.parent(cursor);
      }

      if (!highestLockedPath) {
        return false;
      }

      const isAtStart = state.points.isStart(
        selection.anchor,
        highestLockedPath
      );
      const isAtEnd = state.points.isEnd(selection.anchor, highestLockedPath);

      if (!isAtStart && !isAtEnd) {
        const key = editor.key(highestLockedPath);
        publishEditorRefusal(editor, {
          blockingKeys: key ? [key] : [],
          reason: 'block-locked',
        });
        return state.transaction(() => {});
      }

      const paragraphType =
        editor.plugin(BaseParagraphPlugin).schema.type ?? 'paragraph';
      const paragraph = { children: [{ text: '' }], type: paragraphType };
      const insertPath = isAtStart
        ? highestLockedPath
        : PathApi.next(highestLockedPath);

      if (
        !canPlaceBlocksAtPath(state.schema, insertPath, [paragraph], { root })
      ) {
        const key = editor.key(highestLockedPath);
        publishEditorRefusal(editor, {
          blockingKeys: key ? [key] : [],
          reason: 'block-locked',
        });
        return state.transaction(() => {});
      }

      return state.transaction((tx) => {
        tx.nodes.insert(paragraph, { at: insertPath, select: true });
      });
    }),
  ],
}));
