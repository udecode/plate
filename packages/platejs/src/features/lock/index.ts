import {
  applyStep,
  type CapabilitySlot,
  createPortToken,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  getProjectedNodeOrigin,
  HOOK_BEFORE_COMMIT,
  HOOK_INTERCEPT_TX,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  isEditorDryRun,
  isElementNode,
  type Location,
  LockPolicyPort,
  mapPath,
  type NodeKey,
  type NodeSelection,
  type Path,
  pathEquals,
  pathIsAncestor,
  pathStartsWith,
  type Point,
  type PortToken,
  type Range,
  type Selection,
  type Step,
  type Transaction,
  rangeIsCollapsed,
  selectionRoot,
  getEditableElement,
  nodeGet,
  nodeKey,
  nodesGet,
  pointsEnd,
  pointsStart,
  selectionGet,
  valueGet,
  nodesInsert,
} from '../../core';
import {
  getRawDocumentValue as rawValue,
  getRawSession,
  resultSessions,
} from '../../core/commit-pipeline';
import { getTxScope } from '../../core/scope-coords';
import {
  isTrustedEditorInit,
  isTrustedRemoteActive,
} from '../../core/trusted-remote';
import { getTxDraft, TX_SURFACE_EDITOR } from '../../core/tx-internal';

const isLockEditor = (target: Editor | Transaction): target is Editor =>
  'tx' in target && typeof target.tx === 'function';

const resolveLockTarget = (
  target: Editor | Transaction
): { readonly editor: Editor; readonly tx?: Transaction } => {
  if (isLockEditor(target)) return { editor: target };
  const editor =
    getTxScope(target)?.txEditor ??
    (target as unknown as Record<symbol, Editor | undefined>)[
      TX_SURFACE_EDITOR
    ] ??
    (getTxDraft(target)?.params.editor as Editor | undefined);
  if (!editor) {
    throw new Error('Transaction is not bound to an editor.');
  }
  return { editor, tx: target };
};

/** Document location specifier accepted when querying or toggling block locks. */
export type LockLocation =
  | Location
  | NodeKey
  | NodeSelection
  | Path
  | Point
  | Range
  | Selection
  | string
  | null;

/** Read API exposed by the lock plugin to inspect locked paths and refusals. */
export type LockApi = Readonly<{
  containsLocked: (
    at?: LockLocation | ReadonlyArray<NodeKey | string>
  ) => boolean;
  isLocked: (at?: LockLocation) => boolean;
  isOwnLocked: (at?: LockLocation) => boolean;
  isPathLocked: (path: Path, root?: string) => boolean;
  isRangeLocked: (range: Range, root?: string) => boolean;
  subscribeRefusals: (listener: (refusal: LockRefusal) => void) => () => void;
}>;

/** Options targeting a specific document location for a lock command. */
export type LockTargetOptions = Readonly<{
  at?: LockLocation;
}>;

/** Refusal payload describing why a write was blocked by a lock. */
export type LockRefusal = Readonly<{
  blockingKeys?: readonly string[];
  path?: Path;
  reason: 'block-locked' | (string & {});
  root?: string;
}>;

/** Event emitted when a transaction is refused due to a locked target. */
export interface LockRefusalEvent {
  readonly blockingKeys?: readonly string[];
  readonly path?: Path;
  readonly reason: string;
  readonly root?: string;
}

/** Tracked locked path entry paired with its optional document root. */
export interface LockedPathEntry {
  path: Path;
  readonly root?: string;
}

/** Session state held by the lock capability for paths, roots, and listeners. */
export interface LockState {
  activeTx: Transaction | null;
  readonly lockedEntries: LockedPathEntry[];
  readonly lockedPaths: Path[];
  readonly lockedRoots: Set<string>;
  readonly refusalListeners: Set<(event: LockRefusalEvent) => void>;
}

/** Unique capability symbol identifying the lock enforcement slot. */
export const LOCK_CAPABILITY_ID = Symbol.for('platejs.vnext.lock');

/** Controller port for imperatively locking paths, roots, and observing refusals. */
export interface LockController {
  readonly lockPath: (path: Path, root?: string) => void;
  readonly lockRoot: (root: string) => void;
  readonly onRefusal: (
    listener: (event: LockRefusalEvent) => void
  ) => () => void;
  readonly unlockPath: (path: Path, root?: string) => void;
  readonly unlockRoot: (root: string) => void;
}

interface PendingTransientUnlock {
  readonly paths: readonly Path[];
  readonly root?: string;
}

const LOCK_WRITE_EXEMPTION_TAG = Symbol.for(
  'platejs.vnext.lock.writeExemption'
);

interface LockWriteExemptionSpec {
  readonly [LOCK_WRITE_EXEMPTION_TAG]?: true;
  readonly allow?: (ctx: {
    readonly element: ElementNode;
    readonly modifications: Readonly<Record<string, unknown>>;
    readonly path: Path;
    readonly root?: string;
  }) => boolean;
  readonly id: string;
  readonly properties?: readonly string[];
}

interface LockInternalPortApi {
  readonly api: LockController;
  readonly authorizeUnlockStep: (step: Step, dryRun: boolean) => void;
  readonly clearLiveUnlockTransient: () => void;
  readonly revokeLiveUnlockStep: (step: Step) => void;
  readonly setExemptions: (
    exemptions: readonly LockWriteExemptionSpec[]
  ) => void;
  readonly setLiveUnlockTransient: (pending: PendingTransientUnlock) => void;
  readonly state: LockState;
}

const LOCK_INTERNAL_PORT =
  /*#__PURE__*/
  createPortToken<LockInternalPortApi>('lock.internal');

const LOCK_REFUSAL_PORT: PortToken<
  (
    listener: (event: {
      readonly path?: readonly number[];
      readonly reason?: string;
    }) => void
  ) => () => void
> =
  /*#__PURE__*/
  Object.freeze({
    description: 'lock.onRefusal',
    id:
      /*#__PURE__*/
      Symbol.for('platejs.port.lock.onRefusal'),
  });

function draftOf(editor: Editor) {
  return getLockInstance(editor)?.state.activeTx;
}
function getRawDocumentValue(editor: Editor) {
  return draftOf(editor)?.value() ?? rawValue(editor);
}
function getVisibleValue(editor: Editor) {
  const tx = draftOf(editor);
  return tx?.steps.length ? tx.getValue() : valueGet(editor);
}
function currentSelection(editor: Editor) {
  const tx = draftOf(editor);
  return tx ? tx.selection() : selectionGet(editor);
}
function notifyRefusal(state: LockState, event: LockRefusalEvent) {
  for (const listener of state.refusalListeners) {
    try {
      listener(event);
    } catch {
      /* Listener failures cannot change the admission decision. */
    }
  }
}

function normalizeRoot(root: string | undefined): string {
  return root ?? 'main';
}

function sameRoot(a: string | undefined, b: string | undefined): boolean {
  return normalizeRoot(a) === normalizeRoot(b);
}

function toDocRoot(root: string | undefined): string | undefined {
  return root === undefined || root === 'main' ? undefined : root;
}

function isNodeLockedProp(node: Descendant | null | undefined): boolean {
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

function treeHasLockedDescendant(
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

function hasPersistedLockAtOrAbove(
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

function collectLockedDescendantNodes(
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

function findPersistedBlockingNodes(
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

function resolveBlockingKeysFromNodes(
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

function isNamedRootOwnerLocked(
  doc: DocumentValue,
  root: string | undefined
): boolean {
  const docRoot = toDocRoot(root);
  if (!docRoot) return false;
  return collectOwnerLockedRoots(doc).has(docRoot);
}

function isStateRootLocked(
  state: LockState | undefined,
  root?: string
): boolean {
  if (!state) return false;
  return (
    state.lockedRoots.has(normalizeRoot(root)) ||
    (root !== undefined && state.lockedRoots.has(root))
  );
}

function evaluatePathLock(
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

function isIdAssignOnlyStep(step: Step): boolean {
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

function isExemptSetPropsStep(
  step: Extract<Step, { readonly kind: 'setProps' }>,
  targetNode: Descendant | null | undefined,
  exemptions: readonly LockWriteExemptionSpec[]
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

function collectLockExemptionsFromEditor(
  editor: Editor
): readonly LockWriteExemptionSpec[] {
  const out: LockWriteExemptionSpec[] = [];
  for (const entry of editor.kit.pluginsOrdered) {
    const spec = entry.handle.spec as {
      readonly contributions?: readonly unknown[];
    };
    if (!Array.isArray(spec.contributions)) continue;
    for (const item of spec.contributions) {
      if (
        item &&
        typeof item === 'object' &&
        (item as LockWriteExemptionSpec)[LOCK_WRITE_EXEMPTION_TAG] === true
      ) {
        out.push(item as LockWriteExemptionSpec);
      }
    }
  }
  return out;
}

/** Creates the editor capability slot enforcing path and root write locks. */
export function createLockCapability(options?: {
  readonly initialLockedPaths?: readonly Path[];
  readonly initialLockedRoots?: readonly string[];
}): CapabilitySlot<LockState, LockController> {
  return {
    createSessionState: (host) => {
      const initialEntries: LockedPathEntry[] = (
        options?.initialLockedPaths ?? []
      ).map((p) => ({ path: p.slice() }));
      const state: LockState = {
        activeTx: null,
        lockedEntries: initialEntries,
        lockedPaths: initialEntries.map((e) => e.path),
        lockedRoots: new Set(options?.initialLockedRoots),
        refusalListeners: new Set(),
      };

      // Session-local step-scoped unlock authorization (zero module-level WeakMaps).
      let authorizedLiveSteps = new WeakSet<Step>();
      let authorizedDryRunSteps = new WeakSet<Step>();
      let pendingLiveTransient: PendingTransientUnlock | null = null;
      let pendingCommitTransient: {
        readonly steps: readonly Step[];
        readonly unlock: PendingTransientUnlock;
      } | null = null;
      let rollbackTransient: LockedPathEntry[] | null = null;
      let announcedAt = -Infinity;
      let registeredExemptions: readonly LockWriteExemptionSpec[] = [];

      const resetSessionTransientAuth = () => {
        authorizedLiveSteps = new WeakSet<Step>();
        authorizedDryRunSteps = new WeakSet<Step>();
        pendingLiveTransient = null;
        pendingCommitTransient = null;
        rollbackTransient = null;
      };

      const syncLegacyPaths = () => {
        state.lockedPaths.length = 0;
        for (const e of state.lockedEntries) state.lockedPaths.push(e.path);
      };

      const isRootLocked = (root: string | undefined): boolean =>
        isStateRootLocked(state, root) ||
        isNamedRootOwnerLocked(host.getValue(), root);

      const hasWholeRootPathLock = (root: string | undefined): boolean =>
        state.lockedEntries.some(
          (e) => sameRoot(e.root, root) && e.path.length === 0
        );

      const isCurrentlyDryRun = (): boolean =>
        host.isDryRun
          ? host.isDryRun()
          : host.canMutate !== undefined
            ? !host.canMutate()
            : false;

      host.registerPort(LockPolicyPort, {
        isPathLocked: (path, root, opts) =>
          evaluatePathLock(
            state.activeTx?.value() ?? host.getValue(),
            state,
            path,
            root,
            Boolean(opts?.includeDescendants)
          ),
        isRootLocked: (root) => {
          const docRoot = toDocRoot(root);
          return isRootLocked(docRoot) || hasWholeRootPathLock(docRoot);
        },
      });

      const api: LockController = {
        lockPath: (path, root) => {
          state.lockedEntries.push({
            path: path.slice(),
            ...(root !== undefined && root !== 'main' ? { root } : {}),
          });
          syncLegacyPaths();
        },
        lockRoot: (root) => {
          state.lockedRoots.add(root);
        },
        onRefusal: (listener) => {
          state.refusalListeners.add(listener);
          return () => {
            state.refusalListeners.delete(listener);
          };
        },
        unlockPath: (path, root) => {
          const key = path.join(',');
          for (let i = state.lockedEntries.length - 1; i >= 0; i -= 1) {
            const entry = state.lockedEntries[i];
            if (sameRoot(entry.root, root) && entry.path.join(',') === key) {
              state.lockedEntries.splice(i, 1);
            }
          }
          syncLegacyPaths();
        },
        unlockRoot: (root) => {
          state.lockedRoots.delete(root);
        },
      };

      host.registerPort(LOCK_INTERNAL_PORT, {
        api,
        authorizeUnlockStep: (step, dryRun) => {
          if (dryRun) authorizedDryRunSteps.add(step);
          else authorizedLiveSteps.add(step);
        },
        clearLiveUnlockTransient: () => {
          pendingLiveTransient = null;
        },
        revokeLiveUnlockStep: (step) => {
          authorizedLiveSteps.delete(step);
        },
        setExemptions: (exemptions) => {
          registeredExemptions = exemptions;
        },
        setLiveUnlockTransient: (pending) => {
          pendingLiveTransient = pending;
        },
        state,
      });
      host.registerPort(LOCK_REFUSAL_PORT, (listener) =>
        api.onRefusal(listener as any)
      );

      return {
        api,
        beforeCommit: (draft) => {
          const draftTags = (draft as { readonly tags?: readonly string[] })
            .tags;
          if (
            (draft.meta.origin === 'sync:remote' &&
              isTrustedRemoteActive(host)) ||
            (draft.meta.origin === 'editor:init' &&
              isTrustedEditorInit(host)) ||
            (draft.replaced &&
              !draft.steps.some(
                (step) =>
                  'root' in step &&
                  isNamedRootOwnerLocked(draft.before, step.root)
              )) ||
            draft.meta.origin === 'collaboration' ||
            draftTags?.includes('collaboration')
          ) {
            return { allow: true };
          }

          const isDryRun = isCurrentlyDryRun();
          const editorRef = host.getEditor?.() as Editor | undefined;
          const refuse = (
            reason: string,
            tp?: Path,
            targetRoot?: string,
            blockingKeys?: readonly string[]
          ) => {
            const refusal: LockRefusalEvent = {
              ...(blockingKeys?.length ? { blockingKeys } : {}),
              ...(reason === 'block-locked'
                ? {}
                : {
                    ...(tp ? { path: tp } : {}),
                    ...(targetRoot ? { root: targetRoot } : {}),
                  }),
              reason,
            };
            if (
              !isDryRun &&
              editorRef &&
              !resultSessions.has(getRawSession(editorRef))
            ) {
              notifyRefusal(state, refusal);
              const now = Date.now();
              if (now - announcedAt > 1000) {
                announcedAt = now;
                host.emitEffectCommit?.({
                  effects: [
                    {
                      type: { key: 'screen-reader-announcement' },
                      value: 'This block is locked.',
                    },
                  ],
                });
              }
            }
            return { allow: false as const, reason, refusal };
          };
          const refusePersisted = (
            tp?: Path,
            targetRoot?: string,
            extraNodes?: readonly Descendant[]
          ) => {
            let nodes: readonly Descendant[] = [];
            if (tp && tp.length > 0) {
              nodes = findPersistedBlockingNodes(curDoc, tp, targetRoot);
            }
            if (nodes.length === 0 && extraNodes && extraNodes.length > 0) {
              const collected: Descendant[] = [];
              collectLockedDescendantNodes(extraNodes, collected);
              nodes = collected;
            }
            return refuse(
              'block-locked',
              tp,
              targetRoot,
              resolveBlockingKeysFromNodes(editorRef, nodes, targetRoot)
            );
          };
          const checkRoot = (targetRoot?: string) =>
            isRootLocked(targetRoot)
              ? refuse(
                  `root-locked:${normalizeRoot(targetRoot)}`,
                  undefined,
                  targetRoot
                )
              : null;
          const hasLockedChildren = (node: Descendant | null | undefined) =>
            Boolean(
              node &&
              isElementNode(node) &&
              treeHasLockedDescendant(node.children)
            );

          if (draft.steps.length === 0) {
            return isRootLocked(undefined) || hasWholeRootPathLock(undefined)
              ? refuse('root-locked:main', undefined, 'main')
              : { allow: true };
          }

          const rollingEntries =
            state.lockedEntries.length > 0
              ? state.lockedEntries.map((e) => ({
                  origPath: e.path.slice(),
                  path: e.path.slice(),
                  root: e.root,
                }))
              : [];

          const keysForLockedEntry = (entry: {
            readonly origPath: Path;
            readonly path: Path;
            readonly root?: string;
          }): readonly string[] | undefined => {
            if (entry.origPath.length === 0) return undefined;
            const node = getNodeAtDoc(
              draft.before,
              entry.origPath,
              toDocRoot(entry.root)
            );
            return node
              ? resolveBlockingKeysFromNodes(editorRef, [node], entry.root)
              : undefined;
          };

          const checkPathConflict = (
            targetRoot: string | undefined,
            tp: Path,
            opts?: {
              readonly allowDescendants?: boolean;
              readonly allowSelf?: boolean;
            }
          ) => {
            for (const entry of rollingEntries) {
              if (!sameRoot(entry.root, targetRoot)) continue;
              const isSelf = pathEquals(entry.path, tp);
              const isDescendant = pathIsAncestor(tp, entry.path);
              if (opts?.allowSelf && (isSelf || isDescendant)) continue;
              if (opts?.allowDescendants && isDescendant && !isSelf) continue;
              if (pathStartsWith(tp, entry.path) || isDescendant) {
                return refuse(
                  `path-locked:${tp.join('.')}`,
                  tp,
                  targetRoot,
                  keysForLockedEntry(entry)
                );
              }
            }
            return null;
          };

          // Consume exact step-level unlock capabilities up front so re-entrant commits
          // can never reuse them.
          const authorizedSteps = new Set<Step>();
          const authSet = isDryRun
            ? authorizedDryRunSteps
            : authorizedLiveSteps;
          for (const step of draft.steps) {
            if (authSet.has(step) || authorizedDryRunSteps.has(step)) {
              if (!isDryRun) {
                authSet.delete(step);
                authorizedDryRunSteps.delete(step);
              }
              authorizedSteps.add(step);
            }
          }
          const liveTransientUnlock =
            !isDryRun && authorizedSteps.size > 0 ? pendingLiveTransient : null;
          if (liveTransientUnlock) pendingLiveTransient = null;

          let curDoc: DocumentValue = draft.before;

          for (let stepIdx = 0; stepIdx < draft.steps.length; stepIdx += 1) {
            const step = draft.steps[stepIdx];
            if (step.kind === 'setSelection') continue;

            if (step.kind === 'setMeta' || step.kind === 'recordOp') {
              if (step.kind === 'recordOp') {
                const byId = (
                  nodes: readonly Descendant[],
                  prefix: Path = []
                ): Path | undefined => {
                  for (const [i, n] of nodes.entries()) {
                    if (!isElementNode(n)) continue;
                    const path = [...prefix, i];
                    if (n.id === step.id) return path;
                    const nested = byId(n.children, path);
                    if (nested) return nested;
                  }
                  return undefined;
                };
                const path = byId(curDoc.children);
                if (path && hasPersistedLockAtOrAbove(curDoc, path)) {
                  return refusePersisted(path);
                }
              }
              if (isRootLocked(undefined) || hasWholeRootPathLock(undefined)) {
                return refuse(
                  `root-locked:main:${step.kind}`,
                  undefined,
                  'main'
                );
              }
            } else if (step.kind === 'rootOp') {
              const mainLocked =
                isRootLocked(undefined) || hasWholeRootPathLock(undefined);
              const hasAnyLock =
                (step.op !== 'create' && isRootLocked(step.root)) ||
                state.lockedEntries.some((e) => sameRoot(e.root, step.root));
              if (hasAnyLock || mainLocked) {
                return refuse(
                  `root-locked:${mainLocked ? 'main' : step.root}`,
                  undefined,
                  step.root
                );
              }
              const existingRootNodes =
                step.root === 'main'
                  ? curDoc.children
                  : curDoc.roots && Object.hasOwn(curDoc.roots, step.root)
                    ? curDoc.roots[step.root]
                    : undefined;
              if (
                (step.op === 'delete' || step.op === 'create') &&
                existingRootNodes &&
                treeHasLockedDescendant(existingRootNodes)
              ) {
                return refusePersisted(undefined, step.root, existingRootNodes);
              }
            } else if (step.kind === 'moveNode') {
              const rootDeny =
                checkRoot(step.fromRoot) ?? checkRoot(step.toRoot);
              if (rootDeny) return rootDeny;
              const fromConflict = checkPathConflict(step.fromRoot, step.from);
              if (fromConflict) return fromConflict;
              if (hasWholeRootPathLock(step.toRoot)) {
                return refuse(
                  `path-locked:${step.to.join('.')}`,
                  step.to,
                  step.toRoot
                );
              }
              const movedNode = getNodeAtDoc(curDoc, step.from, step.fromRoot);
              if (
                hasPersistedLockAtOrAbove(curDoc, step.from, step.fromRoot) ||
                hasLockedChildren(movedNode)
              ) {
                return refusePersisted(
                  step.from,
                  step.fromRoot,
                  movedNode && isElementNode(movedNode)
                    ? movedNode.children
                    : undefined
                );
              }
              const toParent = step.to.slice(0, -1);
              if (toParent.length > 0) {
                const isNoop =
                  sameRoot(step.fromRoot, step.toRoot) &&
                  pathEquals(step.from, step.to);
                const fromParent = step.from.slice(0, -1);
                const fromIndex = step.from[fromParent.length];
                const removeStep: Step | null =
                  !isNoop && movedNode && typeof fromIndex === 'number'
                    ? {
                        index: fromIndex,
                        insert: [],
                        kind: 'spliceChildren',
                        path: fromParent,
                        removed: [movedNode],
                        ...(step.fromRoot !== undefined
                          ? { root: step.fromRoot }
                          : {}),
                      }
                    : null;
                for (const entry of rollingEntries) {
                  if (!sameRoot(entry.root, step.toRoot)) continue;
                  const postPath =
                    entry.path.length === 0 || !removeStep
                      ? entry.path
                      : mapPath(entry.path, removeStep, entry.root);
                  if (
                    postPath !== null &&
                    (postPath.length === 0 ||
                      pathStartsWith(toParent, postPath) ||
                      pathIsAncestor(toParent, postPath))
                  ) {
                    return refuse(
                      `path-locked:${toParent.join('.')}`,
                      toParent,
                      step.toRoot,
                      keysForLockedEntry(entry)
                    );
                  }
                }
                const afterRemoveDoc = removeStep
                  ? applyStep(curDoc, removeStep)
                  : curDoc;
                if (
                  hasPersistedLockAtOrAbove(
                    afterRemoveDoc,
                    toParent,
                    step.toRoot
                  )
                ) {
                  return refusePersisted(toParent, step.toRoot);
                }
              }
            } else {
              const stepRoot = 'root' in step ? step.root : undefined;
              const rootDeny =
                authorizedSteps.has(step) && !isStateRootLocked(state, stepRoot)
                  ? null
                  : checkRoot(stepRoot);
              if (rootDeny) return rootDeny;

              const touched: Path[] = [];
              if (step.kind === 'spliceChildren') {
                if (step.path.length > 0) {
                  touched.push(step.path);
                } else if (hasWholeRootPathLock(stepRoot)) {
                  return refuse(
                    `path-locked:${step.index}`,
                    [step.index],
                    stepRoot
                  );
                }
                for (let i = 0; i < step.removed.length; i += 1) {
                  touched.push([...step.path, step.index + i]);
                }
              } else if (step.kind === 'joinNodes') {
                touched.push(step.path);
                const last = step.path.at(-1);
                if (typeof last === 'number' && last > 0) {
                  touched.push([...step.path.slice(0, -1), last - 1]);
                }
              } else if ('path' in step && step.path) {
                touched.push(step.path);
              }

              if (
                step.kind === 'spliceChildren' &&
                step.removed.length &&
                ((treeHasLockedDescendant(step.removed, curDoc) &&
                  !treeHasLockedDescendant(step.removed)) ||
                  (step.path.length &&
                    hasPersistedLockAtOrAbove(curDoc, step.path, stepRoot) &&
                    step.removed.some(isElementNode)))
              ) {
                return refuse('node-write-veto');
              }
              const isAuthorizedSelfUnlock = authorizedSteps.has(step);
              const isIdAssignOnly = isIdAssignOnlyStep(step);

              for (let ti = 0; ti < touched.length; ti += 1) {
                const tp = touched[ti];
                const isSpliceParent =
                  step.kind === 'spliceChildren' &&
                  step.path.length > 0 &&
                  ti === 0;
                const conflict = checkPathConflict(stepRoot, tp, {
                  allowDescendants: step.kind === 'setProps' || isSpliceParent,
                  allowSelf: isAuthorizedSelfUnlock,
                });
                if (conflict) return conflict;
              }

              if (step.kind === 'setProps') {
                if (!isIdAssignOnly) {
                  const stepPath = step.path;
                  const targetNode = getNodeAtDoc(curDoc, stepPath, stepRoot);
                  if (
                    'type' in step.next &&
                    targetNode &&
                    editorRef?.kit.pluginsOrdered.some(({ handle }) =>
                      handle.spec.contributions?.some((raw) => {
                        const veto = raw as {
                          point?: { id?: string };
                          value?: (input: unknown) => boolean;
                        };
                        return (
                          veto?.point?.id === 'node.write.veto' &&
                          veto.value?.({
                            kind: 'retype',
                            node: targetNode,
                            path: stepPath,
                          })
                        );
                      })
                    )
                  ) {
                    return { allow: false, reason: 'node-write-veto' };
                  }
                  if (
                    'locked' in step.next &&
                    !isAuthorizedSelfUnlock &&
                    draft.meta.origin !== 'history:undo' &&
                    draft.meta.origin !== 'history:redo'
                  ) {
                    return refusePersisted(stepPath, stepRoot);
                  }
                  const isExempt = isExemptSetPropsStep(
                    step,
                    targetNode,
                    registeredExemptions
                  );
                  if (
                    !isExempt &&
                    (hasPersistedLockAtOrAbove(
                      curDoc,
                      stepPath,
                      stepRoot,
                      true
                    ) ||
                      (!isAuthorizedSelfUnlock && isNodeLockedProp(targetNode)))
                  ) {
                    return refusePersisted(
                      stepPath,
                      stepRoot,
                      targetNode && isElementNode(targetNode)
                        ? targetNode.children
                        : undefined
                    );
                  }
                }
              } else {
                for (const tp of touched) {
                  if (hasPersistedLockAtOrAbove(curDoc, tp, stepRoot)) {
                    return refusePersisted(tp, stepRoot);
                  }
                }
                if (
                  step.kind === 'spliceChildren' &&
                  step.removed.length > 0 &&
                  treeHasLockedDescendant(step.removed)
                ) {
                  return refusePersisted(
                    [...step.path, step.index],
                    stepRoot,
                    step.removed
                  );
                }
                if (step.kind === 'splitNode' || step.kind === 'joinNodes') {
                  const target = getNodeAtDoc(curDoc, step.path, stepRoot);
                  if (target && isElementNode(target)) {
                    const affected =
                      step.kind === 'splitNode'
                        ? target.children.slice(step.position)
                        : target.children;
                    if (treeHasLockedDescendant(affected)) {
                      return refusePersisted(step.path, stepRoot, affected);
                    }
                  }
                }
              }
            }

            for (const entry of rollingEntries) {
              if (entry.path.length === 0) continue;
              const mapped = mapPath(entry.path, step, entry.root);
              if (mapped !== null) entry.path = [...mapped];
            }
            if (stepIdx + 1 < draft.steps.length) {
              curDoc = applyStep(curDoc, step);
            }
          }

          if (
            !isDryRun &&
            liveTransientUnlock &&
            liveTransientUnlock.paths.length > 0
          ) {
            pendingCommitTransient = {
              steps: draft.steps,
              unlock: liveTransientUnlock,
            };
          }
          return { allow: true };
        },
        interceptTx: (tx, next) => {
          const prev = state.activeTx;
          state.activeTx = tx;
          try {
            next();
          } finally {
            state.activeTx = prev;
          }
        },
        onAbort: () => {
          if (!isCurrentlyDryRun()) authorizedLiveSteps = new WeakSet();
          pendingCommitTransient = null;
          if (rollbackTransient) {
            state.lockedEntries.push(...rollbackTransient);
            rollbackTransient = null;
            syncLegacyPaths();
          }
        },
        onCommit: (commit) => {
          rollbackTransient = null;
          if (pendingCommitTransient?.steps === commit.steps) {
            pendingCommitTransient = null;
          }
          if (isTrustedEditorInit(commit)) return;
          if (state.lockedEntries.length === 0) return;
          for (const step of commit.steps) {
            for (let i = state.lockedEntries.length - 1; i >= 0; i -= 1) {
              const entry = state.lockedEntries[i];
              if (entry.path.length === 0) continue;
              const mapped = mapPath(entry.path, step, entry.root);
              if (mapped === null) state.lockedEntries.splice(i, 1);
              else entry.path = mapped;
            }
          }
          syncLegacyPaths();
        },
        onDestroy: resetSessionTransientAuth,
        onDetach: resetSessionTransientAuth,
        prepareCommit: (draft) => {
          if (pendingCommitTransient?.steps !== draft.steps) return;
          const transientUnlocks = pendingCommitTransient.unlock;
          pendingCommitTransient = null;
          const unlockKeys = new Set(
            transientUnlocks.paths.map((p) => p.join(','))
          );
          const removed: LockedPathEntry[] = [];
          for (let i = state.lockedEntries.length - 1; i >= 0; i -= 1) {
            const entry = state.lockedEntries[i];
            if (
              sameRoot(entry.root, transientUnlocks.root) &&
              unlockKeys.has(entry.path.join(','))
            ) {
              removed.push(entry);
              state.lockedEntries.splice(i, 1);
            }
          }
          if (removed.length > 0) {
            rollbackTransient = removed;
            syncLegacyPaths();
          }
        },
        state,
      };
    },
    hookMask:
      HOOK_BEFORE_COMMIT |
      HOOK_INTERCEPT_TX |
      HOOK_PREPARE_COMMIT |
      HOOK_ON_COMMIT,
    id: LOCK_CAPABILITY_ID,
    priority: 5,
  };
}

function isEditorReadOnly(editor: Editor): boolean {
  return Boolean(editor?.state.readOnly);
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

function expandRangePaths(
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
      ...Object.keys(draft.value().roots ?? {}),
    ])) {
      const path = find(draft.children(root));
      if (path) return { root, path };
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

function mapProjectedPathToRaw(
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

function resolveRawElementTargets(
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

function buildLockReadMethods(editor: Editor) {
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

function getLockInstance(editor: Editor): LockInternalPortApi | undefined {
  return editor.getPort(LOCK_INTERNAL_PORT);
}

function hasBlockingAncestorOrRootLock(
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

/** Headless plugin enforcing block, path, and root edit locks with commands. */
const lockHtml = {
  match: [{ attributes: { 'data-editor-html-locked': 'true' } }],
  encode: (ctx: unknown) =>
    ctx && typeof ctx === 'object' && 'value' in ctx && ctx.value === true
      ? { attributes: { 'data-editor-html-locked': 'true' } }
      : undefined,
  decode: () => true,
};
/** Protect locked content from edits and clipboard cuts. */
export const LockPlugin = definePlugin({
  activate: ({ editor: rawEditor }) => {
    const editor = rawEditor as Editor;
    const inst = getLockInstance(editor);
    inst?.setExemptions(collectLockExemptionsFromEditor(editor));

    const { containsLocked, isRangeLocked } = buildLockReadMethods(editor);
    type CutDocLike = {
      addEventListener: (
        type: string,
        listener: (ev: unknown) => void,
        capture: boolean
      ) => void;
      removeEventListener: (
        type: string,
        listener: (ev: unknown) => void,
        capture: boolean
      ) => void;
    };
    let attachedDoc: CutDocLike | null = null;

    const onCutCapture = (rawEv: unknown) => {
      const ev = rawEv as {
        readonly defaultPrevented?: boolean;
        readonly preventDefault?: () => void;
        readonly stopImmediatePropagation?: () => void;
        readonly target?: unknown;
      };
      if (ev.defaultPrevented) return;
      const editable = getEditableElement(editor) as {
        readonly contains?: (node: unknown) => boolean;
      } | null;
      if (!editable || typeof editable.contains !== 'function') return;
      if (!ev.target || !editable.contains(ev.target)) return;
      const sel = selectionGet(editor);
      if (!sel) return;
      const locked =
        sel.kind === 'text'
          ? isRangeLocked(sel, sel.root)
          : containsLocked(sel);
      if (!locked) return;
      // native-override: block native cut when selection includes locked document ranges
      ev.preventDefault?.();
      ev.stopImmediatePropagation?.();
      const lockState = getLockInstance(editor)?.state;
      if (lockState) {
        const cutRoot =
          'root' in sel && typeof sel.root === 'string' && sel.root !== 'main'
            ? sel.root
            : undefined;
        const cutDoc = getRawDocumentValue(editor);
        const blockingNodes: Descendant[] = [];
        const candidatePaths: Path[] = [];
        if (sel.kind === 'text') {
          candidatePaths.push(...expandRangePaths(cutDoc, sel, cutRoot));
        } else if (sel.kind === 'node') {
          candidatePaths.push(...sel.paths);
        } else if (sel.kind === 'grid') {
          const gridPaths =
            'paths' in sel &&
            Array.isArray((sel as { readonly paths?: unknown }).paths)
              ? (sel as { readonly paths: readonly Path[] }).paths
              : null;
          if (gridPaths && gridPaths.length > 0) {
            candidatePaths.push(...gridPaths);
          } else {
            const minR = Math.min(sel.anchorCell[0], sel.focusCell[0]);
            const maxR = Math.max(sel.anchorCell[0], sel.focusCell[0]);
            const minC = Math.min(sel.anchorCell[1], sel.focusCell[1]);
            const maxC = Math.max(sel.anchorCell[1], sel.focusCell[1]);
            for (let r = minR; r <= maxR; r += 1) {
              for (let c = minC; c <= maxC; c += 1) {
                candidatePaths.push([...sel.tablePath, r, c]);
              }
            }
          }
        }
        for (const p of candidatePaths) {
          for (const node of findPersistedBlockingNodes(cutDoc, p, cutRoot)) {
            if (!blockingNodes.includes(node)) blockingNodes.push(node);
          }
          for (const entry of lockState.lockedEntries) {
            if (
              entry.path.length > 0 &&
              sameRoot(entry.root, cutRoot) &&
              (pathStartsWith(p, entry.path) || pathIsAncestor(p, entry.path))
            ) {
              const node = getNodeAtDoc(
                cutDoc,
                entry.path,
                toDocRoot(entry.root)
              );
              if (node && !blockingNodes.includes(node)) {
                blockingNodes.push(node);
              }
            }
          }
        }
        const blockingKeys = resolveBlockingKeysFromNodes(
          editor,
          blockingNodes,
          cutRoot
        );
        const refusal: LockRefusalEvent = {
          ...(blockingKeys ? { blockingKeys } : {}),
          reason: 'block-locked',
          ...(cutRoot !== undefined ? { root: cutRoot } : {}),
        };
        for (const l of lockState.refusalListeners) l(refusal);
      }
    };

    const ensureCutGuardAttached = () => {
      if (attachedDoc) return;
      const editable = getEditableElement(editor) as {
        readonly ownerDocument?: CutDocLike | null;
      } | null;
      const doc = editable?.ownerDocument ?? null;
      if (doc && typeof doc.addEventListener === 'function') {
        attachedDoc = doc;
        doc.addEventListener('cut', onCutCapture, true);
      }
    };

    ensureCutGuardAttached();
    const unsub = editor.subscribe(() => {
      ensureCutGuardAttached();
    });

    const COPY_STRIP_ORIGINS = new Set([
      'clipboard:paste',
      'dnd:copy',
      'dom:drag-drop',
      'paste',
      'transfer:copy',
    ]);
    const unsubCommit = editor.subscribeCommit((commit) => {
      if (!commit.docChanged) return;
      const origin = commit.meta.origin ?? '';
      const isCopyOrPaste =
        COPY_STRIP_ORIGINS.has(origin) || commit.tags.includes('paste');
      if (!isCopyOrPaste) return;

      const lockedPathsToStrip: Array<{
        readonly path: Path;
        readonly root?: string;
      }> = [];
      const collectLockedInInserted = (
        nodes: readonly Descendant[],
        parentPath: Path,
        startIdx: number,
        stepRoot?: string
      ) => {
        for (let i = 0; i < nodes.length; i += 1) {
          const n = nodes[i];
          const p = [...parentPath, startIdx + i];
          if (isElementNode(n)) {
            if (isNodeLockedProp(n)) {
              lockedPathsToStrip.push({ path: p, root: stepRoot });
            }
            if (n.children.length > 0) {
              collectLockedInInserted(n.children, p, 0, stepRoot);
            }
          }
        }
      };
      for (const step of commit.steps) {
        if (step.kind === 'spliceChildren' && step.insert.length > 0) {
          collectLockedInInserted(
            step.insert,
            step.path,
            step.index,
            step.root
          );
        }
      }
      if (lockedPathsToStrip.length === 0) return;

      const lockInst = getLockInstance(editor);
      const docNow = getRawDocumentValue(editor);
      const steps: Step[] = [];
      for (const item of lockedPathsToStrip) {
        const nodeNow = getNodeAtDoc(docNow, item.path, item.root);
        if (isNodeLockedProp(nodeNow)) {
          steps.push({
            kind: 'setProps',
            next: { locked: undefined },
            path: item.path,
            prev: { locked: true },
            ...(item.root !== undefined ? { root: item.root } : {}),
          });
        }
      }
      if (steps.length === 0) return;
      for (const s of steps) lockInst?.authorizeUnlockStep(s, false);
      try {
        editor.tx(
          (tx) => {
            for (const s of steps) tx.pushStep(s);
          },
          { merge: false, origin: 'lock:strip-copied', save: false }
        );
      } finally {
        for (const s of steps) lockInst?.revokeLiveUnlockStep(s);
      }
    });

    return () => {
      unsub();
      unsubCommit();
      if (attachedDoc) {
        attachedDoc.removeEventListener('cut', onCutCapture, true);
        attachedDoc = null;
      }
    };
  },
  api: ({ editor }): LockApi => {
    getLockInstance(editor)?.setExemptions(
      collectLockExemptionsFromEditor(editor)
    );
    return {
      containsLocked: (at) => containsLocked(editor, at),
      isLocked: (at) => isLocked(editor, at),
      isOwnLocked: (at) => isOwnLocked(editor, at),
      isPathLocked: (path, root) => isPathLocked(editor, path, root),
      isRangeLocked: (range, root) => isRangeLocked(editor, range, root),
      subscribeRefusals: (listener) => subscribeLockRefusals(editor, listener),
    };
  },
  capabilities: (options) => [createLockCapability(options)],
  commands: ({ editor }) => ({
    containsLocked: (at?: LockLocation | ReadonlyArray<NodeKey | string>) =>
      containsLocked(editor, at),
    isLocked: (at?: LockLocation) => isLocked(editor, at),
    isOwnLocked: (at?: LockLocation) => isOwnLocked(editor, at),
    isPathLocked: (path: Path, root?: string) =>
      isPathLocked(editor, path, root),
    isRangeLocked: (range: Range, root?: string) =>
      isRangeLocked(editor, range, root),
    lock: (options?: LockTargetOptions): boolean => lockNodes(editor, options),
    lockPath: (path: Path, root?: string) => lockPath(editor, path, root),
    lockRoot: (root: string) => lockRoot(editor, root),
    onRefusal: (listener: (event: LockRefusalEvent) => void) =>
      subscribeLockRefusals(editor, listener),
    toggle: (options?: LockTargetOptions): boolean =>
      toggleLock(editor, options),
    unlock: (options?: LockTargetOptions): boolean =>
      unlockNodes(editor, options),
    unlockPath: (path: Path, root?: string) => unlockPath(editor, path, root),
    unlockRoot: (root: string) => unlockRoot(editor, root),
  }),
  contributions: [
    {
      point: Object.freeze({ id: 'transfer.veto' }),
      value: (
        input: Record<string, unknown>,
        targetEditor: Editor
      ): boolean => {
        const report = (
          editor: Editor,
          nodes: readonly Descendant[],
          root?: string
        ) => {
          const state = getLockInstance(editor)?.state;
          if (input.execute === true && state) {
            const blockingKeys = resolveBlockingKeysFromNodes(
              editor,
              nodes,
              root
            );
            notifyRefusal(state, {
              reason: 'block-locked',
              ...(blockingKeys ? { blockingKeys } : {}),
            });
          }
          return true;
        };
        const targetSel = selectionGet(targetEditor);
        const targetRoot =
          typeof input.targetRoot === 'string'
            ? input.targetRoot
            : (targetEditor?.state.root ??
              (targetSel &&
              'root' in targetSel &&
              typeof targetSel.root === 'string' &&
              targetSel.root !== 'main'
                ? targetSel.root
                : undefined));
        const targetLockInst = getLockInstance(targetEditor);
        if (
          isStateRootLocked(targetLockInst?.state, targetRoot) ||
          (targetRoot !== undefined &&
            isStateRootLocked(targetLockInst?.state, undefined))
        ) {
          return true;
        }

        const rawTarget = input.target;
        const targetPath =
          Array.isArray(rawTarget) && Array.isArray(rawTarget[1])
            ? (rawTarget[1] as Path)
            : null;
        const { edge } = input;

        if (input.intent === 'move') {
          const fromEditor = (input.from as Editor | undefined) ?? targetEditor;
          const fromSel = selectionGet(fromEditor);
          const fromRoot =
            typeof input.fromRoot === 'string'
              ? input.fromRoot
              : (fromEditor?.state.root ??
                (fromSel &&
                'root' in fromSel &&
                typeof fromSel.root === 'string' &&
                fromSel.root !== 'main'
                  ? fromSel.root
                  : undefined));
          const fromLockInst = getLockInstance(fromEditor);
          if (
            isStateRootLocked(fromLockInst?.state, fromRoot) ||
            (fromRoot !== undefined &&
              isStateRootLocked(fromLockInst?.state, undefined))
          ) {
            return true;
          }
          const payload = input.payload as
            | {
                readonly kind?: string;
                readonly nodes?: readonly Descendant[];
                readonly range?: Range;
                readonly parentKeys?: ReadonlyArray<NodeKey | null>;
              }
            | undefined;
          if (payload?.kind === 'text' && payload.range) {
            const doc = getRawDocumentValue(fromEditor);
            const port = fromEditor.getPort(LockPolicyPort);
            for (const path of expandRangePaths(doc, payload.range, fromRoot)) {
              if (port?.isPathLocked(path, fromRoot)) {
                return report(
                  fromEditor,
                  findPersistedBlockingNodes(doc, path, fromRoot),
                  fromRoot
                );
              }
            }
          }
          if (payload?.kind === 'nodes') {
            const fromDoc = getRawDocumentValue(fromEditor);
            const fromLockPort = fromEditor.getPort(LockPolicyPort);
            for (const node of payload.nodes ?? []) {
              if (!isElementNode(node)) continue;
              if (
                isNodeLockedProp(node) ||
                treeHasLockedDescendant([node], fromDoc)
              ) {
                const locked: Descendant[] = [];
                collectLockedDescendantNodes([node], locked);
                return report(fromEditor, locked, fromRoot);
              }
              const key = nodeKey(fromEditor, node, fromRoot);
              if (key) {
                const found = nodesGet(fromEditor, key, fromRoot);
                if (found && fromLockPort?.isPathLocked(found[1], fromRoot)) {
                  return true;
                }
              }
            }
            for (const parentKey of payload.parentKeys ?? []) {
              if (!parentKey) continue;
              const found = nodesGet(fromEditor, parentKey, fromRoot);
              if (
                found &&
                (hasPersistedLockAtOrAbove(fromDoc, found[1], fromRoot) ||
                  fromLockPort?.isPathLocked(found[1], fromRoot))
              ) {
                return true;
              }
            }
          }
        }

        if (targetPath && targetPath.length > 0) {
          const targetDoc = getRawDocumentValue(targetEditor);
          const targetLockPort = targetEditor.getPort(LockPolicyPort);
          const checkPath =
            edge === 'inside' ? targetPath : targetPath.slice(0, -1);
          if (
            checkPath.length > 0 &&
            (hasPersistedLockAtOrAbove(targetDoc, checkPath, targetRoot) ||
              targetLockPort?.isPathLocked(checkPath, targetRoot))
          ) {
            return report(
              targetEditor,
              findPersistedBlockingNodes(targetDoc, checkPath, targetRoot),
              targetRoot
            );
          }
        }

        return false;
      },
    },
  ],
  key: 'lock',
  formats: { html: lockHtml },

  schema: {
    properties: {
      locked: {
        placement: 'element',
        target: { kind: 'not', target: { kind: 'group', group: 'inline' } },
        value: { kind: 'boolean' },
        lifecycle: { copy: 'drop' },
      },
    },
  },
  options: {
    initialLockedPaths: [] as readonly Path[],
    initialLockedRoots: [] as readonly string[],
  },
  shortcuts: {
    toggle: {
      handler: ({ editor }: { readonly editor: Editor }): boolean => {
        if (!getLockInstance(editor)) return false;
        toggleLock(editor);
        return true;
      },
      keys: 'mod+shift+l',
    },
  },
}).extend(() => ({
  commands: ({ around }) => [
    around('insertBreak', ({ editor: cmdEditor, next }) => {
      const sel = selectionGet(cmdEditor);
      if (!sel || sel.kind !== 'text' || !rangeIsCollapsed(sel)) {
        return next();
      }
      const root = sel.root && sel.root !== 'main' ? sel.root : undefined;
      const lockState = getLockInstance(cmdEditor)?.state;
      if (isStateRootLocked(lockState, root)) {
        const ev: LockRefusalEvent = {
          reason: `root-locked:${normalizeRoot(root)}`,
          ...(root !== undefined ? { root } : {}),
        };
        if (lockState) {
          notifyRefusal(lockState, ev);
        }
        return false;
      }

      const rawDoc = getRawDocumentValue(cmdEditor);
      const caretPath = sel.anchor.path;
      let highestLockedPath: Path | null = null;
      for (let depth = 1; depth <= caretPath.length; depth += 1) {
        const candidate = caretPath.slice(0, depth);
        const node = getNodeAtDoc(rawDoc, candidate, root);
        if (
          isNodeLockedProp(node) ||
          Boolean(
            lockState?.lockedEntries.some(
              (e) => sameRoot(e.root, root) && pathEquals(e.path, candidate)
            )
          )
        ) {
          highestLockedPath = candidate;
          break;
        }
      }
      if (!highestLockedPath) return next();

      const startPt = pointsStart(cmdEditor, highestLockedPath, root);
      const endPt = pointsEnd(cmdEditor, highestLockedPath, root);
      const isAtStart = Boolean(
        startPt &&
        pathEquals(sel.anchor.path, startPt.path) &&
        sel.anchor.offset === startPt.offset
      );
      const isAtEnd = Boolean(
        endPt &&
        pathEquals(sel.anchor.path, endPt.path) &&
        sel.anchor.offset === endPt.offset
      );

      if (!isAtStart && !isAtEnd) return next();

      const parentPath = highestLockedPath.slice(0, -1);
      const blockIdx = highestLockedPath.at(-1) ?? 0;
      const insertIdx = isAtStart ? blockIdx : blockIdx + 1;
      const parent = parentPath.length
        ? nodeGet(cmdEditor, parentPath, root)
        : undefined;
      const block = cmdEditor.state.schema.createDefaultChild(
        isElementNode(parent) ? parent.type : undefined
      );
      if (
        !isElementNode(block) ||
        cmdEditor.state.schema.validateNodeProps?.(block) === false
      ) {
        return next();
      }
      const committed = cmdEditor.tx(
        (tx) => {
          nodesInsert(tx, [block], { at: [...parentPath, insertIdx], root });
          const insertedPath: Path = [...parentPath, insertIdx, 0];
          tx.setSelection({
            anchor: {
              offset: 0,
              path: insertedPath,
              ...(root !== undefined ? { root } : {}),
            },
            focus: {
              offset: 0,
              path: insertedPath,
              ...(root !== undefined ? { root } : {}),
            },
            kind: 'text',
            ...(root !== undefined ? { root } : {}),
          });
        },
        { merge: false, origin: 'lock:edge-break' }
      );
      return committed !== null;
    }),
  ],
}));

export { LockPlugin as BaseLockPlugin };

function dryRunTouchLock(editor: Editor, origin: string): void {
  editor.tx((tx) => tx.setSelection(selectionGet(editor)), {
    merge: false,
    origin,
    save: false,
  });
}

function commitLockSteps(
  editor: Editor,
  steps: readonly Step[],
  origin: string,
  dryRun = false,
  explicitTx?: Transaction
): boolean {
  const activeTx = explicitTx ?? getLockInstance(editor)?.state?.activeTx;
  if (activeTx) {
    for (const step of steps) activeTx.pushStep(step);
    return true;
  }
  let pushed = false;
  const committed = editor.tx(
    (tx) => {
      for (const step of steps) tx.pushStep(step);
      pushed = true;
    },
    { merge: false, origin, save: false }
  );
  return dryRun ? pushed : committed !== null;
}

function performLockPaths(
  editor: Editor,
  paths: readonly Path[],
  origin: 'lock:lock' | 'lock:toggle',
  root: string,
  explicitTx?: Transaction
): boolean {
  if (isEditorReadOnly(editor)) return false;
  const lockState = getLockInstance(editor)?.state;
  const doc = getRawDocumentValue(editor);
  const docRoot = toDocRoot(root);
  const toLock = paths.filter(
    (p) => !isNodeLockedProp(getNodeAtDoc(doc, p, docRoot))
  );
  const eligible = toLock.filter(
    (p) => !hasBlockingAncestorOrRootLock(doc, lockState, [p], root)
  );
  if (eligible.length) toLock.splice(0, toLock.length, ...eligible);
  const dryRun = isEditorDryRun(editor);
  if (toLock.length === 0) {
    if (hasBlockingAncestorOrRootLock(doc, lockState, paths, root)) {
      return false;
    }
    if (dryRun) dryRunTouchLock(editor, origin);
    return true;
  }
  const steps: Step[] = toLock.map((p) => {
    const node = getNodeAtDoc(doc, p, docRoot) as {
      readonly locked?: unknown;
    } | null;
    return {
      kind: 'setProps',
      next: { locked: true },
      path: p,
      prev: { locked: node?.locked },
      ...(docRoot !== undefined ? { root: docRoot } : {}),
    };
  });
  for (const step of steps) {
    getLockInstance(editor)?.authorizeUnlockStep(step, dryRun);
  }
  return commitLockSteps(editor, steps, origin, dryRun, explicitTx);
}

function performUnlockPaths(
  editor: Editor,
  paths: readonly Path[],
  origin: 'lock:toggle' | 'lock:unlock',
  requireExistingLock: boolean,
  root: string,
  explicitTx?: Transaction
): boolean {
  if (isEditorReadOnly(editor)) return false;
  const inst = getLockInstance(editor);
  const lockState = inst?.state;
  const doc = getRawDocumentValue(editor);
  if (hasBlockingAncestorOrRootLock(doc, lockState, paths, root)) {
    return false;
  }
  const docRoot = toDocRoot(root);
  const dryRun = isEditorDryRun(editor);
  const persistedPaths = paths.filter((p) =>
    isNodeLockedProp(getNodeAtDoc(doc, p, docRoot))
  );
  if (persistedPaths.length > 0) {
    const steps: Step[] = persistedPaths.map((p) => ({
      kind: 'setProps',
      next: { locked: undefined },
      path: p,
      prev: { locked: true },
      ...(docRoot !== undefined ? { root: docRoot } : {}),
    }));
    const hasActiveTx = Boolean(explicitTx ?? lockState?.activeTx);
    if (!dryRun) inst?.setLiveUnlockTransient({ paths, root });
    for (const step of steps) inst?.authorizeUnlockStep(step, dryRun);
    try {
      return commitLockSteps(editor, steps, origin, dryRun, explicitTx);
    } finally {
      if (!dryRun && !hasActiveTx) {
        for (const step of steps) inst?.revokeLiveUnlockStep(step);
        inst?.clearLiveUnlockTransient();
      }
    }
  }
  if (
    requireExistingLock &&
    (!lockState ||
      !paths.some((p) => {
        const key = p.join(',');
        return lockState.lockedEntries.some(
          (e) => sameRoot(e.root, root) && e.path.join(',') === key
        );
      }))
  ) {
    return false;
  }
  if (dryRun) {
    dryRunTouchLock(editor, origin);
    return true;
  }
  for (const p of paths) inst?.api?.unlockPath(p, docRoot);
  return true;
}

/** Returns whether `at` (or any descendant or owned content root within `at`) is locked on `target`. */
export const containsLocked = (
  target: Editor | Transaction,
  at?: LockLocation | ReadonlyArray<NodeKey | string>
): boolean =>
  buildLockReadMethods(resolveLockTarget(target).editor).containsLocked(at);

/** Returns whether `at` (or the active selection) is locked directly or via an ancestor/root lock. */
export const isLocked = (
  target: Editor | Transaction,
  at?: LockLocation
): boolean =>
  buildLockReadMethods(resolveLockTarget(target).editor).isLocked(at);

/** Returns whether every targeted element at `at` carries its own direct lock. */
export const isOwnLocked = (
  target: Editor | Transaction,
  at?: LockLocation
): boolean =>
  buildLockReadMethods(resolveLockTarget(target).editor).isOwnLocked(at);

/** Returns whether `path` in `root` is locked directly, via an ancestor/root, or contains a locked descendant. */
export const isPathLocked = (
  target: Editor | Transaction,
  path: Path,
  root?: string
): boolean =>
  buildLockReadMethods(resolveLockTarget(target).editor).isPathLocked(
    path,
    root
  );

/** Returns whether any node covered by `range` in `root` is locked on `target`. */
export const isRangeLocked = (
  target: Editor | Transaction,
  range: Range,
  root?: string
): boolean =>
  buildLockReadMethods(resolveLockTarget(target).editor).isRangeLocked(
    range,
    root
  );

/** Subscribes to lock refusal notifications emitted when a write is blocked on `editor`. */
export const subscribeLockRefusals = (
  editor: Editor,
  listener: (refusal: LockRefusal) => void
): (() => void) =>
  getLockInstance(editor)?.api?.onRefusal(listener) ?? (() => {});

/** Locks the targeted block(s) on `target` (editor or active transaction). */
export const lockNodes = (
  target: Editor | Transaction,
  options?: LockTargetOptions
): boolean => {
  const { editor, tx } = resolveLockTarget(target);
  const { paths, root } = resolveRawElementTargets(editor, options?.at);
  return (
    paths.length > 0 && performLockPaths(editor, paths, 'lock:lock', root, tx)
  );
};

/** Unlocks the targeted block(s) on `target` (editor or active transaction). */
export const unlockNodes = (
  target: Editor | Transaction,
  options?: LockTargetOptions
): boolean => {
  const { editor, tx } = resolveLockTarget(target);
  const { paths, root } = resolveRawElementTargets(editor, options?.at);
  return (
    paths.length > 0 &&
    performUnlockPaths(editor, paths, 'lock:unlock', true, root, tx)
  );
};

/** Toggles the lock state of the targeted block(s) on `target` (editor or active transaction). */
export const toggleLock = (
  target: Editor | Transaction,
  options?: LockTargetOptions
): boolean => {
  const { editor, tx } = resolveLockTarget(target);
  const { paths, root } = resolveRawElementTargets(editor, options?.at);
  if (paths.length === 0) return false;
  const { isPathOwnLocked } = buildLockReadMethods(editor);
  return paths.every((p) => isPathOwnLocked(p, root))
    ? performUnlockPaths(editor, paths, 'lock:toggle', false, root, tx)
    : performLockPaths(editor, paths, 'lock:toggle', root, tx);
};

/** Imperatively locks a specific `path` in `root` on `target`'s lock controller. */
export const lockPath = (
  target: Editor | Transaction,
  path: Path,
  root?: string
): void => {
  const { editor } = resolveLockTarget(target);
  if (isEditorReadOnly(editor)) return;
  const mapped = mapProjectedPathToRaw(editor, path, root);
  if (!mapped) return;
  getLockInstance(editor)?.api?.lockPath(mapped, root);
};

/** Imperatively unlocks a specific `path` in `root` on `target`'s lock controller. */
export const unlockPath = (
  target: Editor | Transaction,
  path: Path,
  root?: string
): void => {
  const { editor } = resolveLockTarget(target);
  if (isEditorReadOnly(editor)) return;
  const mapped = mapProjectedPathToRaw(editor, path, root);
  if (!mapped) return;
  getLockInstance(editor)?.api?.unlockPath(mapped, root);
};

/** Imperatively locks an entire content `root` on `target`'s lock controller. */
export const lockRoot = (target: Editor | Transaction, root: string): void => {
  const { editor } = resolveLockTarget(target);
  if (!isEditorReadOnly(editor)) getLockInstance(editor)?.api?.lockRoot(root);
};

/** Imperatively unlocks an entire content `root` on `target`'s lock controller. */
export const unlockRoot = (
  target: Editor | Transaction,
  root: string
): void => {
  const { editor } = resolveLockTarget(target);
  if (!isEditorReadOnly(editor)) getLockInstance(editor)?.api?.unlockRoot(root);
};

/** Declares a tagged write exemption allowing specific mutations on locked nodes. */
export function lockWriteExemption(
  spec: Readonly<{
    allow?: LockWriteExemptionSpec['allow'];
    id?: string;
    properties?: readonly string[];
  }>
): Readonly<{
  readonly [LOCK_WRITE_EXEMPTION_TAG]: true;
  allow?: LockWriteExemptionSpec['allow'];
  id: string;
  properties?: readonly string[];
}> {
  return Object.freeze({
    [LOCK_WRITE_EXEMPTION_TAG]: true as const,
    ...(spec.allow ? { allow: spec.allow } : {}),
    id: spec.id ?? 'lock-exemption',
    ...(spec.properties ? { properties: [...spec.properties] } : {}),
  });
}

/** Type guard checking whether a refusal object represents a lock refusal. */
export function isLockRefusal(value: unknown): value is LockRefusal {
  if (typeof value !== 'object' || value === null) return false;
  const { reason } = value as { reason?: unknown };
  if (typeof reason !== 'string') return false;
  if (reason === 'block-locked') {
    const { blockingKeys } = value as { blockingKeys?: unknown };
    return (
      blockingKeys === undefined ||
      (Array.isArray(blockingKeys) &&
        blockingKeys.every((key) => typeof key === 'string'))
    );
  }
  return reason.startsWith('path-locked:') || reason.startsWith('root-locked:');
}
