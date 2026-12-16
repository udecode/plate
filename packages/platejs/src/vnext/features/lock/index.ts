import {
  applyStep,
  type CapabilitySlot,
  createPortToken,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  getNodeAtDoc,
  getProjectedNodeOrigin,
  HOOK_BEFORE_COMMIT,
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
  type Range,
  type Selection,
  SelectionApi,
  type Step,
} from '../../core';
import { getRawDocumentValue } from '../../core/commit-pipeline';
import { isTrustedRemoteActive } from '../../core/trusted-remote';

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

export type LockTargetOptions = Readonly<{
  at?: LockLocation;
}>;

export type LockRefusal = Readonly<{
  blockingKeys?: readonly string[];
  path?: Path;
  reason: 'block-locked' | (string & {});
  root?: string;
}>;

export interface LockRefusalEvent {
  readonly blockingKeys?: readonly string[];
  readonly path?: Path;
  readonly reason: string;
  readonly root?: string;
}

export interface LockedPathEntry {
  path: Path;
  readonly root?: string;
}

export interface LockState {
  readonly lockedEntries: LockedPathEntry[];
  readonly lockedPaths: Path[];
  readonly lockedRoots: Set<string>;
  readonly refusalListeners: Set<(event: LockRefusalEvent) => void>;
}

export const LOCK_CAPABILITY_ID = Symbol.for('platejs.vnext.lock');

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

interface LockInternalPortApi {
  readonly api: LockController;
  readonly authorizeUnlockStep: (step: Step, dryRun: boolean) => void;
  readonly clearLiveUnlockTransient: () => void;
  readonly revokeLiveUnlockStep: (step: Step) => void;
  readonly setLiveUnlockTransient: (pending: PendingTransientUnlock) => void;
  readonly state: LockState;
}

const LOCK_INTERNAL_PORT =
  createPortToken<LockInternalPortApi>('lock.internal');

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

function treeHasLockedDescendant(nodes: readonly Descendant[]): boolean {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (isNodeLockedProp(node) || treeHasLockedDescendant(node.children)) {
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
      return treeHasLockedDescendant(getRootNodes(doc, docRoot));
    }
    const node = getNodeAtDoc(doc, path, docRoot);
    return Boolean(
      node && isElementNode(node) && treeHasLockedDescendant(node.children)
    );
  }
  return false;
}

function isLockPropOnlyStep(
  step: Step,
  target: 'lock' | 'unlock'
): step is Extract<Step, { readonly kind: 'setProps' }> {
  if (step.kind !== 'setProps') return false;
  const keys = Object.keys(step.next);
  if (keys.length === 0 || !keys.every((k) => k === 'locked')) return false;
  if (step.prev && Object.keys(step.prev).some((k) => k !== 'locked')) {
    return false;
  }
  return target === 'lock'
    ? step.next.locked === true
    : step.next.locked === false || step.next.locked === undefined;
}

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
        isStateRootLocked(state, root);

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
            host.getValue(),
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
        setLiveUnlockTransient: (pending) => {
          pendingLiveTransient = pending;
        },
        state,
      });

      return {
        api,
        beforeCommit: (draft) => {
          if (
            draft.meta.origin === 'sync:remote' &&
            isTrustedRemoteActive(host)
          ) {
            return { allow: true };
          }

          const isDryRun = isCurrentlyDryRun();
          const refuse = (
            reason: string,
            tp?: Path,
            targetRoot?: string
          ): { readonly allow: false; readonly reason: string } => {
            if (!isDryRun) {
              const ev: LockRefusalEvent = {
                ...(tp ? { path: tp } : {}),
                reason,
                ...(targetRoot !== undefined ? { root: targetRoot } : {}),
              };
              for (const l of state.refusalListeners) l(ev);
            }
            return { allow: false, reason };
          };
          const refusePersisted = (tp?: Path, targetRoot?: string) =>
            refuse('block-locked', tp, targetRoot);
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
                  path: e.path.slice(),
                  root: e.root,
                }))
              : [];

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
                return refuse(`path-locked:${tp.join('.')}`, tp, targetRoot);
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
            if (isLockPropOnlyStep(step, 'unlock') && authSet.has(step)) {
              authSet.delete(step);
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
                isRootLocked(step.root) ||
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
                return refusePersisted(undefined, step.root);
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
                return refusePersisted(step.from, step.fromRoot);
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
                      step.toRoot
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
              const rootDeny = checkRoot(stepRoot);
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

              const isAuthorizedSelfUnlock = authorizedSteps.has(step);
              const isLockOnly = isLockPropOnlyStep(step, 'lock');

              for (const tp of touched) {
                const conflict = checkPathConflict(stepRoot, tp, {
                  allowDescendants: isLockOnly,
                  allowSelf: isAuthorizedSelfUnlock,
                });
                if (conflict) return conflict;
              }

              if (step.kind === 'setProps') {
                const stepPath = step.path;
                const targetNode = getNodeAtDoc(curDoc, stepPath, stepRoot);
                if (
                  hasPersistedLockAtOrAbove(curDoc, stepPath, stepRoot, true) ||
                  (!isAuthorizedSelfUnlock &&
                    (isNodeLockedProp(targetNode) ||
                      (!isLockOnly && hasLockedChildren(targetNode))))
                ) {
                  return refusePersisted(stepPath, stepRoot);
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
                  return refusePersisted([...step.path, step.index], stepRoot);
                }
                if (step.kind === 'splitNode' || step.kind === 'joinNodes') {
                  const target = getNodeAtDoc(curDoc, step.path, stepRoot);
                  if (target && isElementNode(target)) {
                    const affected =
                      step.kind === 'splitNode'
                        ? target.children.slice(step.position)
                        : target.children;
                    if (treeHasLockedDescendant(affected)) {
                      return refusePersisted(step.path, stepRoot);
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
        onAbort: () => {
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
    hookMask: HOOK_BEFORE_COMMIT | HOOK_PREPARE_COMMIT | HOOK_ON_COMMIT,
    id: LOCK_CAPABILITY_ID,
    priority: 5,
  };
}

function isEditorReadOnly(editor: Editor): boolean {
  return Boolean(editor.read.view.isReadOnly() || editor.read.readOnly?.());
}

function extractRootFromTarget(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const fromSel = SelectionApi.root(value as Selection);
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
      ? extractRootFromTarget(editor.read.selection())
      : extractRootFromTarget(at);
  if (candidate !== undefined) return normalizeRoot(candidate);
  const viewRoot = editor.read.view?.root?.();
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

function resolveTargetPaths(
  editor: Editor,
  at?: LockLocation | readonly NodeKey[],
  root?: string
): readonly Path[] {
  if (at === null) return [];
  const target = at === undefined ? editor.read.selection() : at;
  if (!target) return [];
  if (typeof target === 'string') {
    const entry = editor.read.nodes.get(target);
    return entry ? [entry[1]] : [];
  }
  if (Array.isArray(target)) {
    if (target.length === 0) return [[]];
    if (typeof target[0] === 'number') return [target as Path];
    const out: Path[] = [];
    for (const key of target as readonly NodeKey[]) {
      const entry = editor.read.nodes.get(key);
      if (entry) out.push(entry[1]);
    }
    return out;
  }
  if (typeof target === 'object') {
    if ('paths' in target && Array.isArray(target.paths)) return target.paths;
    if ('path' in target && Array.isArray(target.path)) return [target.path];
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
        return expandRangePaths(
          editor.read.value(),
          { anchor: target.anchor, focus: target.focus },
          root
        );
      }
      return [target.anchor.path];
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
  const readDoc = editor.read.value();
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

function resolveRawElementTargets(
  editor: Editor,
  at?: LockLocation
): { readonly paths: readonly Path[]; readonly root: string } {
  const root = resolveTargetRoot(editor, at);
  const docRoot = toDocRoot(root);
  const projectedPaths = resolveTargetPaths(editor, at, root);
  const seen = new Set<string>();
  const out: Path[] = [];
  for (const p of projectedPaths) {
    const node = editor.read.node(p, docRoot);
    const elPath =
      node && isElementNode(node) ? p : p.length > 1 ? p.slice(0, -1) : p;
    const elNode = editor.read.node(elPath, docRoot);
    if (!elNode || !isElementNode(elNode)) continue;
    const rawPath = mapProjectedPathToRaw(editor, elPath, root);
    if (!rawPath) continue;
    const key = rawPath.join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(rawPath);
  }
  return { paths: out, root };
}

function buildLockReadMethods(editor: Editor) {
  const getState = () => editor.getPort(LOCK_INTERNAL_PORT)?.state;
  const isPathOwnLocked = (path: Path, root?: string): boolean => {
    const node = getNodeAtDoc(
      getRawDocumentValue(editor),
      path,
      toDocRoot(root)
    );
    if (isNodeLockedProp(node)) return true;
    const state = getState();
    if (!state) return false;
    const key = path.join(',');
    return state.lockedEntries.some(
      (e) => sameRoot(e.root, root) && e.path.join(',') === key
    );
  };
  const queryPathLock = (
    path: Path,
    root: string | undefined,
    includeDescendants: boolean
  ): boolean => {
    const lockPort = editor.getPort(LockPolicyPort);
    if (lockPort) {
      return lockPort.isPathLocked(
        path,
        root,
        includeDescendants ? { includeDescendants: true } : undefined
      );
    }
    return evaluatePathLock(
      getRawDocumentValue(editor),
      getState(),
      path,
      root,
      includeDescendants
    );
  };
  const mapSingleProjectedPath = (
    path: Path,
    root: string
  ):
    | { readonly kind: 'mapped'; readonly path: Path }
    | { readonly kind: 'out-of-bounds' }
    | { readonly kind: 'unmapped' } => {
    if (path.length === 0) return { kind: 'mapped', path };
    const rawDoc = getRawDocumentValue(editor);
    const readDoc = editor.read.value();
    if (rawDoc === readDoc) return { kind: 'mapped', path };
    const docRoot = toDocRoot(root);
    if (getRootNodes(readDoc, docRoot) === getRootNodes(rawDoc, docRoot)) {
      return { kind: 'mapped', path };
    }
    if (!getNodeAtDoc(readDoc, path, docRoot)) return { kind: 'out-of-bounds' };
    const mapped = mapProjectedPathToRaw(editor, path, root);
    return mapped !== null
      ? { kind: 'mapped', path: mapped }
      : { kind: 'unmapped' };
  };
  const checkProjectedPaths = (
    projected: readonly Path[],
    root: string,
    includeDescendants: boolean
  ): boolean => {
    for (const p of projected) {
      const resolved = mapSingleProjectedPath(p, root);
      if (resolved.kind === 'out-of-bounds') continue;
      if (resolved.kind === 'unmapped') return true;
      if (
        includeDescendants &&
        resolved.path.length === 0 &&
        editor.read.value() !== getRawDocumentValue(editor)
      ) {
        const readChildren = getRootNodes(editor.read.value(), toDocRoot(root));
        if (
          readChildren.some((_, idx) =>
            checkProjectedPaths([[idx]], root, true)
          )
        ) {
          return true;
        }
        continue;
      }
      if (queryPathLock(resolved.path, root, includeDescendants)) return true;
    }
    return false;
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
      const root = resolveTargetRoot(editor, at);
      return checkLocked(resolveTargetPaths(editor, at, root), root, true);
    },
    isLocked: (at?: LockLocation): boolean => {
      const root = resolveTargetRoot(editor, at);
      return checkLocked(resolveTargetPaths(editor, at, root), root, false);
    },
    isOwnLocked: (at?: LockLocation): boolean => {
      const root = resolveTargetRoot(editor, at);
      const mapped: Path[] = [];
      for (const p of resolveTargetPaths(editor, at, root)) {
        const resolved = mapSingleProjectedPath(p, root);
        if (resolved.kind === 'mapped') mapped.push(resolved.path);
        else if (resolved.kind === 'unmapped') return false;
      }
      return mapped.length > 0 && mapped.every((p) => isPathOwnLocked(p, root));
    },
    isPathLocked: (path: Path, root?: string): boolean =>
      checkLocked([path], resolveTargetRoot(editor, undefined, root), true),
    isPathOwnLocked,
    isRangeLocked: (range: Range, root?: string): boolean => {
      const resolvedRoot = resolveTargetRoot(editor, range, root);
      return checkLocked(
        expandRangePaths(editor.read.value(), range, resolvedRoot),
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

export const LockPlugin = definePlugin({
  api: ({ editor }): LockApi => {
    const { isPathOwnLocked: _unused, ...reads } = buildLockReadMethods(editor);
    return {
      ...reads,
      subscribeRefusals: (listener) =>
        getLockInstance(editor)?.api?.onRefusal(listener) ?? (() => {}),
    };
  },
  capabilities: (options) => [createLockCapability(options)],
  commands: ({ editor }) => {
    const getCtrl = (): LockController | undefined =>
      getLockInstance(editor)?.api;
    const { isPathOwnLocked, ...reads } = buildLockReadMethods(editor);

    const dryRunTouch = (origin: string) => {
      editor.tx((tx) => tx.setSelection(editor.read.selection()), {
        merge: false,
        origin,
        save: false,
      });
    };
    const commitSteps = (steps: readonly Step[], origin: string) =>
      editor.tx(
        (tx) => {
          for (const step of steps) tx.pushStep(step);
        },
        { merge: false, origin, save: false }
      );

    const performLock = (
      paths: readonly Path[],
      origin: 'lock:lock' | 'lock:toggle',
      root: string
    ): boolean => {
      if (isEditorReadOnly(editor)) return false;
      const lockState = getLockInstance(editor)?.state;
      const doc = getRawDocumentValue(editor);
      const docRoot = toDocRoot(root);
      const toLock = paths.filter(
        (p) => !isNodeLockedProp(getNodeAtDoc(doc, p, docRoot))
      );
      const dryRun = isEditorDryRun(editor);
      if (toLock.length === 0) {
        if (hasBlockingAncestorOrRootLock(doc, lockState, paths, root)) {
          return false;
        }
        if (dryRun) dryRunTouch(origin);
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
      return dryRun || commitSteps(steps, origin) !== null;
    };

    const performUnlock = (
      paths: readonly Path[],
      origin: 'lock:toggle' | 'lock:unlock',
      requireExistingLock: boolean,
      root: string
    ): boolean => {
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
        if (!dryRun) inst?.setLiveUnlockTransient({ paths, root });
        for (const step of steps) inst?.authorizeUnlockStep(step, dryRun);
        try {
          return dryRun || commitSteps(steps, origin) !== null;
        } finally {
          if (!dryRun) {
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
        dryRunTouch(origin);
        return true;
      }
      for (const p of paths) inst?.api?.unlockPath(p, docRoot);
      return true;
    };

    const mutatePathLock = (
      action: 'lockPath' | 'unlockPath',
      path: Path,
      root?: string
    ) => {
      if (isEditorReadOnly(editor)) return;
      const mapped = mapProjectedPathToRaw(editor, path, root);
      if (!mapped) return;
      getCtrl()?.[action](mapped, root);
    };

    return {
      ...reads,
      lock: (options?: LockTargetOptions): boolean => {
        const { paths, root } = resolveRawElementTargets(editor, options?.at);
        return paths.length > 0 && performLock(paths, 'lock:lock', root);
      },
      lockPath: (path: Path, root?: string) =>
        mutatePathLock('lockPath', path, root),
      lockRoot: (root: string) => {
        if (!isEditorReadOnly(editor)) getCtrl()?.lockRoot(root);
      },
      onRefusal: (listener: (event: LockRefusalEvent) => void) =>
        getCtrl()?.onRefusal(listener) ?? (() => {}),
      toggle: (options?: LockTargetOptions): boolean => {
        const { paths, root } = resolveRawElementTargets(editor, options?.at);
        if (paths.length === 0) return false;
        return paths.every((p) => isPathOwnLocked(p, root))
          ? performUnlock(paths, 'lock:toggle', false, root)
          : performLock(paths, 'lock:toggle', root);
      },
      unlock: (options?: LockTargetOptions): boolean => {
        const { paths, root } = resolveRawElementTargets(editor, options?.at);
        return (
          paths.length > 0 && performUnlock(paths, 'lock:unlock', true, root)
        );
      },
      unlockPath: (path: Path, root?: string) =>
        mutatePathLock('unlockPath', path, root),
      unlockRoot: (root: string) => {
        if (!isEditorReadOnly(editor)) getCtrl()?.unlockRoot(root);
      },
    };
  },
  key: 'lock',
  options: {
    initialLockedPaths: [] as readonly Path[],
    initialLockedRoots: [] as readonly string[],
  },
});

export { LockPlugin as BaseLockPlugin };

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
