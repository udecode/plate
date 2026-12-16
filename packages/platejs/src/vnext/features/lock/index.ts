import {
  applyStep,
  type CapabilitySlot,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  getNodeAtDoc,
  HOOK_BEFORE_COMMIT,
  HOOK_ON_COMMIT,
  isElementNode,
  type Location,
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
  type Step,
} from '../../core';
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

// Module-private single-use path-scoped capability gate so only LockPlugin.do.{unlock,toggle}
// can authorize persisted-lock removal on the exact resolved target paths; plain-string origins
// are never trusted and re-entrant commit listeners cannot reuse the capability.
const activeUnlockPathSets = new WeakMap<LockState, Set<string>>();

function runWithAuthorizedUnlock<T>(
  lockState: LockState | undefined,
  paths: readonly Path[],
  fn: () => T
): T {
  if (!lockState) return fn();
  const authorized = new Set<string>(paths.map((p) => p.join(',')));
  const prev = activeUnlockPathSets.get(lockState);
  activeUnlockPathSets.set(lockState, authorized);
  try {
    return fn();
  } finally {
    if (activeUnlockPathSets.get(lockState) === authorized) {
      if (prev) activeUnlockPathSets.set(lockState, prev);
      else activeUnlockPathSets.delete(lockState);
    }
  }
}

function consumeAuthorizedUnlockPaths(
  lockState: LockState
): Set<string> | undefined {
  const authorized = activeUnlockPathSets.get(lockState);
  if (authorized) {
    activeUnlockPathSets.delete(lockState);
  }
  return authorized;
}

export interface LockController {
  readonly lockPath: (path: Path, root?: string) => void;
  readonly lockRoot: (root: string) => void;
  readonly onRefusal: (
    listener: (event: LockRefusalEvent) => void
  ) => () => void;
  readonly unlockPath: (path: Path, root?: string) => void;
  readonly unlockRoot: (root: string) => void;
}

function normalizeRoot(root: string | undefined): string {
  return root ?? 'main';
}

function sameRoot(a: string | undefined, b: string | undefined): boolean {
  return normalizeRoot(a) === normalizeRoot(b);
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

      const syncLegacyPaths = () => {
        state.lockedPaths.length = 0;
        for (const e of state.lockedEntries) {
          state.lockedPaths.push(e.path);
        }
      };

      const emitRefusal = (ev: LockRefusalEvent) => {
        for (const l of state.refusalListeners) l(ev);
      };

      const isRootLocked = (root: string | undefined): boolean =>
        state.lockedRoots.has(normalizeRoot(root)) ||
        (root !== undefined && state.lockedRoots.has(root));

      const hasWholeRootPathLock = (root: string | undefined): boolean =>
        state.lockedEntries.some(
          (e) => sameRoot(e.root, root) && e.path.length === 0
        );

      const hasAnyLockOnRoot = (root: string | undefined): boolean =>
        isRootLocked(root) ||
        state.lockedEntries.some((e) => sameRoot(e.root, root));

      const api: LockController = {
        lockPath: (path, root) => {
          const entry: LockedPathEntry = {
            path: path.slice(),
            ...(root !== undefined && root !== 'main' ? { root } : {}),
          };
          state.lockedEntries.push(entry);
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

      return {
        api,
        beforeCommit: (draft) => {
          if (
            draft.meta.origin === 'sync:remote' &&
            isTrustedRemoteActive(host)
          ) {
            return { allow: true };
          }

          const hasRuntimeLocks =
            state.lockedEntries.length > 0 || state.lockedRoots.size > 0;

          // Block whole-root metadata / stored-marks writes when main root is fully locked
          if (draft.steps.length === 0) {
            if (isRootLocked(undefined) || hasWholeRootPathLock(undefined)) {
              const reason = 'root-locked:main';
              emitRefusal({ reason, root: 'main' });
              return { allow: false, reason };
            }
            return { allow: true };
          }

          // Simulate rolling locked paths across multi-step drafts so earlier steps can't shift a later step out of lock
          const rollingEntries: Array<{
            path: Path;
            root: string | undefined;
          }> = hasRuntimeLocks
            ? state.lockedEntries.map((e) => ({
                path: e.path.slice(),
                root: e.root,
              }))
            : [];

          const checkPathConflict = (
            targetRoot: string | undefined,
            tp: Path,
            allowExactSelfPath = false
          ): { readonly allow: false; readonly reason: string } | null => {
            for (const entry of rollingEntries) {
              if (!sameRoot(entry.root, targetRoot)) continue;
              if (
                allowExactSelfPath &&
                entry.path.length === tp.length &&
                entry.path.every((seg, idx) => seg === tp[idx])
              ) {
                continue;
              }
              if (
                pathStartsWith(tp, entry.path) ||
                pathIsAncestor(tp, entry.path)
              ) {
                const reason = `path-locked:${tp.join('.')}`;
                emitRefusal({ path: tp, reason, root: targetRoot });
                return { allow: false, reason };
              }
            }
            return null;
          };

          const refusePersistedLock = (
            tp: Path | undefined,
            targetRoot: string | undefined
          ): { readonly allow: false; readonly reason: string } => {
            const reason = 'block-locked';
            emitRefusal({
              ...(tp ? { path: tp } : {}),
              reason,
              ...(targetRoot !== undefined ? { root: targetRoot } : {}),
            });
            return { allow: false, reason };
          };

          const authorizedUnlockPaths = consumeAuthorizedUnlockPaths(state);
          if (authorizedUnlockPaths) {
            for (const step of draft.steps) {
              if (step.kind === 'setSelection') continue;
              const stepRoot = 'root' in step ? step.root : undefined;
              if (
                !isUnlockOnlySetPropsStep(step) ||
                !sameRoot(stepRoot, 'main') ||
                !authorizedUnlockPaths.has(step.path.join(','))
              ) {
                const tp = 'path' in step ? step.path : undefined;
                return refusePersistedLock(tp, stepRoot);
              }
            }
          }

          let curDoc: DocumentValue = draft.before;

          for (let stepIdx = 0; stepIdx < draft.steps.length; stepIdx += 1) {
            const step = draft.steps[stepIdx];
            if (step.kind === 'setSelection') continue;

            if (step.kind === 'setMeta' || step.kind === 'recordOp') {
              if (isRootLocked(undefined) || hasWholeRootPathLock(undefined)) {
                const reason = `root-locked:main:${step.kind}`;
                emitRefusal({ reason, root: 'main' });
                return { allow: false, reason };
              }
              if (stepIdx + 1 < draft.steps.length) {
                curDoc = applyStep(curDoc, step);
              }
              continue;
            }

            if (step.kind === 'rootOp') {
              if (
                hasAnyLockOnRoot(step.root) ||
                hasWholeRootPathLock(undefined)
              ) {
                const reason = `root-locked:${step.root}`;
                emitRefusal({ reason, root: step.root });
                return { allow: false, reason };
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
                return refusePersistedLock(undefined, step.root);
              }
              if (stepIdx + 1 < draft.steps.length) {
                curDoc = applyStep(curDoc, step);
              }
              continue;
            }

            if (step.kind === 'moveNode') {
              if (isRootLocked(step.fromRoot)) {
                const reason = `root-locked:${normalizeRoot(step.fromRoot)}`;
                emitRefusal({ reason, root: step.fromRoot });
                return { allow: false, reason };
              }
              if (isRootLocked(step.toRoot)) {
                const reason = `root-locked:${normalizeRoot(step.toRoot)}`;
                emitRefusal({ reason, root: step.toRoot });
                return { allow: false, reason };
              }
              const fromConflict = checkPathConflict(step.fromRoot, step.from);
              if (fromConflict) return fromConflict;
              if (hasWholeRootPathLock(step.toRoot)) {
                const reason = `path-locked:${step.to.join('.')}`;
                emitRefusal({ path: step.to, reason, root: step.toRoot });
                return { allow: false, reason };
              }
              if (hasPersistedLockAtOrAbove(curDoc, step.from, step.fromRoot)) {
                return refusePersistedLock(step.from, step.fromRoot);
              }
              const movedNode = getNodeAtDoc(curDoc, step.from, step.fromRoot);
              if (
                movedNode &&
                isElementNode(movedNode) &&
                treeHasLockedDescendant(movedNode.children)
              ) {
                return refusePersistedLock(step.from, step.fromRoot);
              }
              const toParent = step.to.slice(0, -1);
              if (toParent.length > 0) {
                const isNoopMove =
                  sameRoot(step.fromRoot, step.toRoot) &&
                  pathEquals(step.from, step.to);
                const fromParent = step.from.slice(0, -1);
                const fromIndex = step.from[fromParent.length];
                const removeStep: Step | null =
                  !isNoopMove && movedNode && typeof fromIndex === 'number'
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
                    const reason = `path-locked:${toParent.join('.')}`;
                    emitRefusal({
                      path: toParent,
                      reason,
                      root: step.toRoot,
                    });
                    return { allow: false, reason };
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
                  return refusePersistedLock(toParent, step.toRoot);
                }
              }
            } else {
              const stepRoot = 'root' in step ? step.root : undefined;
              if (isRootLocked(stepRoot)) {
                const reason = `root-locked:${normalizeRoot(stepRoot)}`;
                emitRefusal({ reason, root: stepRoot });
                return { allow: false, reason };
              }

              const touched: Path[] = [];
              if (step.kind === 'spliceChildren') {
                if (step.path.length > 0) {
                  touched.push(step.path);
                } else if (hasWholeRootPathLock(stepRoot)) {
                  const reason = `path-locked:${step.index}`;
                  emitRefusal({
                    path: [step.index],
                    reason,
                    root: stepRoot,
                  });
                  return { allow: false, reason };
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

              const isAuthorizedSelfUnlock =
                step.kind === 'setProps' &&
                authorizedUnlockPaths !== undefined &&
                sameRoot(stepRoot, 'main') &&
                isUnlockOnlySetPropsStep(step) &&
                authorizedUnlockPaths.has(step.path.join(','));

              for (const tp of touched) {
                const conflict = checkPathConflict(
                  stepRoot,
                  tp,
                  isAuthorizedSelfUnlock
                );
                if (conflict) return conflict;
              }

              if (step.kind === 'setProps') {
                if (
                  hasPersistedLockStrictlyAbove(curDoc, step.path, stepRoot)
                ) {
                  return refusePersistedLock(step.path, stepRoot);
                }
                if (
                  isNodeLockedProp(getNodeAtDoc(curDoc, step.path, stepRoot)) &&
                  !isAuthorizedSelfUnlock
                ) {
                  return refusePersistedLock(step.path, stepRoot);
                }
              } else {
                for (const tp of touched) {
                  if (hasPersistedLockAtOrAbove(curDoc, tp, stepRoot)) {
                    return refusePersistedLock(tp, stepRoot);
                  }
                }
                if (
                  step.kind === 'spliceChildren' &&
                  step.removed.length > 0 &&
                  treeHasLockedDescendant(step.removed)
                ) {
                  return refusePersistedLock(
                    [...step.path, step.index],
                    stepRoot
                  );
                }
                if (step.kind === 'splitNode') {
                  const splitTarget = getNodeAtDoc(curDoc, step.path, stepRoot);
                  if (
                    splitTarget &&
                    isElementNode(splitTarget) &&
                    treeHasLockedDescendant(
                      splitTarget.children.slice(step.position)
                    )
                  ) {
                    return refusePersistedLock(step.path, stepRoot);
                  }
                }
                if (step.kind === 'joinNodes') {
                  const joinTarget = getNodeAtDoc(curDoc, step.path, stepRoot);
                  if (
                    joinTarget &&
                    isElementNode(joinTarget) &&
                    treeHasLockedDescendant(joinTarget.children)
                  ) {
                    return refusePersistedLock(step.path, stepRoot);
                  }
                }
              }
            }

            // Advance rolling locked paths and doc state through this admitted step
            for (const entry of rollingEntries) {
              if (entry.path.length === 0) continue;
              const mapped = mapPath(entry.path, step, entry.root);
              if (mapped !== null) {
                entry.path = mapped;
              }
            }
            if (stepIdx + 1 < draft.steps.length) {
              curDoc = applyStep(curDoc, step);
            }
          }
          return { allow: true };
        },
        onCommit: (commit) => {
          activeUnlockPathSets.delete(state);
          if (state.lockedEntries.length === 0) return;
          for (const step of commit.steps) {
            for (let i = state.lockedEntries.length - 1; i >= 0; i -= 1) {
              const entry = state.lockedEntries[i];
              if (entry.path.length === 0) continue;
              const mapped = mapPath(entry.path, step, entry.root);
              if (mapped === null) {
                state.lockedEntries.splice(i, 1);
              } else {
                entry.path = mapped;
              }
            }
          }
          syncLegacyPaths();
        },
        state,
      };
    },
    hookMask: HOOK_BEFORE_COMMIT | HOOK_ON_COMMIT,
    id: LOCK_CAPABILITY_ID,
    priority: 5,
  };
}

function isNodeLockedProp(node: Descendant | null | undefined): boolean {
  return (
    node !== null &&
    node !== undefined &&
    isElementNode(node) &&
    (node as { readonly locked?: unknown }).locked === true
  );
}

function toDocRoot(root: string | undefined): string | undefined {
  return root === undefined || root === 'main' ? undefined : root;
}

function hasPersistedLockAtOrAbove(
  doc: DocumentValue,
  path: Path,
  root?: string
): boolean {
  const docRoot = toDocRoot(root);
  for (let depth = 1; depth <= path.length; depth += 1) {
    if (isNodeLockedProp(getNodeAtDoc(doc, path.slice(0, depth), docRoot))) {
      return true;
    }
  }
  return false;
}

function hasPersistedLockStrictlyAbove(
  doc: DocumentValue,
  path: Path,
  root?: string
): boolean {
  const docRoot = toDocRoot(root);
  for (let depth = 1; depth < path.length; depth += 1) {
    if (isNodeLockedProp(getNodeAtDoc(doc, path.slice(0, depth), docRoot))) {
      return true;
    }
  }
  return false;
}

function isUnlockOnlySetPropsStep(
  step: Step
): step is Extract<Step, { readonly kind: 'setProps' }> {
  if (step.kind !== 'setProps') return false;
  const keys = Object.keys(step.next);
  if (keys.length === 0) return false;
  if (step.prev && Object.keys(step.prev).some((k) => k !== 'locked')) {
    return false;
  }
  return (
    keys.every((k) => k === 'locked') &&
    (step.next.locked === false || step.next.locked === undefined)
  );
}

function resolveElementPaths(
  editor: Editor,
  at?: LockLocation
): readonly Path[] {
  const raw = resolveTargetPaths(editor, at);
  const seen = new Set<string>();
  const out: Path[] = [];
  for (const p of raw) {
    const node = editor.read.node(p);
    const elPath =
      node && isElementNode(node) ? p : p.length > 1 ? p.slice(0, -1) : p;
    const elNode = editor.read.node(elPath);
    if (!elNode || !isElementNode(elNode)) continue;
    const key = elPath.join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(elPath);
  }
  return out;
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

function comparePathsLex(a: Path, b: Path): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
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

function expandRangePaths(
  doc: DocumentValue,
  range: Range,
  root?: string
): readonly Path[] {
  const anchorPath = range.anchor.path;
  const focusPath = range.focus.path;
  if (pathEquals(anchorPath, focusPath)) return [anchorPath];
  const [startPath, endPath] =
    comparePathsLex(anchorPath, focusPath) <= 0
      ? [anchorPath, focusPath]
      : [focusPath, anchorPath];
  const out: Path[] = [startPath, endPath];
  const rootNodes = getRootNodes(doc, root);
  const startTop = startPath[0] ?? 0;
  const endTop = Math.min(
    rootNodes.length - 1,
    endPath[0] ?? rootNodes.length - 1
  );
  for (let i = startTop; i <= endTop; i += 1) {
    out.push([i]);
  }
  return out;
}

function resolveTargetPaths(
  editor: Editor,
  at?: LockLocation | readonly NodeKey[],
  root?: string
): readonly Path[] {
  if (at === null) return [];
  if (at === undefined) {
    const sel = editor.read.selection();
    if (!sel) return [];
    if ('anchor' in sel && sel.anchor && 'focus' in sel && sel.focus) {
      return expandRangePaths(
        editor.read.value(),
        { anchor: sel.anchor, focus: sel.focus },
        root
      );
    }
    if ('anchor' in sel && sel.anchor) return [sel.anchor.path];
    if ('paths' in sel && Array.isArray(sel.paths)) return sel.paths;
    return [];
  }
  if (typeof at === 'string') {
    const entry = editor.read.nodes.get(at);
    return entry ? [entry[1]] : [];
  }
  if (Array.isArray(at)) {
    if (at.length === 0) return [];
    if (typeof at[0] === 'number') return [at as Path];
    const out: Path[] = [];
    for (const key of at as readonly NodeKey[]) {
      const entry = editor.read.nodes.get(key);
      if (entry) out.push(entry[1]);
    }
    return out;
  }
  if (typeof at === 'object' && at !== null) {
    if ('paths' in at && Array.isArray(at.paths)) return at.paths;
    if ('path' in at && Array.isArray(at.path)) return [at.path];
    if (
      'anchor' in at &&
      at.anchor &&
      Array.isArray(at.anchor.path) &&
      'focus' in at &&
      at.focus &&
      Array.isArray(at.focus.path)
    ) {
      return expandRangePaths(
        editor.read.value(),
        { anchor: at.anchor, focus: at.focus },
        root
      );
    }
    if ('anchor' in at && at.anchor && Array.isArray(at.anchor.path)) {
      return [at.anchor.path];
    }
  }
  return [];
}

function checkLockHelpers(editor: Editor, lockState?: LockState) {
  const isStateRootLocked = (root?: string): boolean => {
    if (!lockState) return false;
    return (
      lockState.lockedRoots.has(normalizeRoot(root)) ||
      (root !== undefined && lockState.lockedRoots.has(root))
    );
  };

  const isPathOwnLocked = (path: Path, root?: string): boolean => {
    const doc = editor.read.value();
    const node = getNodeAtDoc(doc, path, toDocRoot(root));
    if (isNodeLockedProp(node)) return true;
    if (lockState) {
      const key = path.join(',');
      if (
        lockState.lockedEntries.some(
          (e) => sameRoot(e.root, root) && e.path.join(',') === key
        )
      ) {
        return true;
      }
    }
    return false;
  };

  const isPathEffectivelyLocked = (path: Path, root?: string): boolean => {
    if (isStateRootLocked(root)) return true;
    const doc = editor.read.value();
    if (hasPersistedLockAtOrAbove(doc, path, root)) return true;
    if (lockState) {
      for (const entry of lockState.lockedEntries) {
        if (!sameRoot(entry.root, root)) continue;
        if (entry.path.length === 0 || pathStartsWith(path, entry.path)) {
          return true;
        }
      }
    }
    return false;
  };

  const isPathLocked = (path: Path, root?: string): boolean => {
    if (isPathEffectivelyLocked(path, root)) return true;
    const doc = editor.read.value();
    const node = getNodeAtDoc(doc, path, toDocRoot(root));
    if (node && isElementNode(node) && treeHasLockedDescendant(node.children)) {
      return true;
    }
    if (
      lockState &&
      lockState.lockedEntries.some(
        (e) => sameRoot(e.root, root) && pathIsAncestor(path, e.path)
      )
    ) {
      return true;
    }
    return false;
  };

  const isRangeLocked = (range: Range, root?: string): boolean => {
    if (isStateRootLocked(root)) return true;
    const doc = editor.read.value();
    const paths = expandRangePaths(doc, range, root);
    return paths.some((p) => isPathLocked(p, root));
  };

  const isLocked = (at?: LockLocation): boolean => {
    if (isStateRootLocked('main')) return true;
    const paths = resolveTargetPaths(editor, at, 'main');
    return paths.some((p) => isPathEffectivelyLocked(p, 'main'));
  };

  const isOwnLocked = (at?: LockLocation): boolean => {
    const paths = resolveTargetPaths(editor, at, 'main');
    return paths.length > 0 && paths.every((p) => isPathOwnLocked(p, 'main'));
  };

  const containsLocked = (at?: LockLocation | readonly NodeKey[]): boolean => {
    if (isStateRootLocked('main')) return true;
    const paths = resolveTargetPaths(editor, at, 'main');
    return paths.some((p) => isPathLocked(p, 'main'));
  };

  return {
    containsLocked,
    isLocked,
    isOwnLocked,
    isPathLocked,
    isRangeLocked,
  };
}

export const LockPlugin = definePlugin({
  api: ({ editor }): LockApi => {
    const getInstance = () => {
      const session = editor.getSession() as {
        readonly capabilityInstances?: Map<
          symbol,
          { readonly api?: LockController; readonly state?: LockState }
        >;
      };
      return session.capabilityInstances?.get(LOCK_CAPABILITY_ID);
    };
    return {
      containsLocked: (at) =>
        checkLockHelpers(editor, getInstance()?.state).containsLocked(at),
      isLocked: (at) =>
        checkLockHelpers(editor, getInstance()?.state).isLocked(at),
      isOwnLocked: (at) =>
        checkLockHelpers(editor, getInstance()?.state).isOwnLocked(at),
      isPathLocked: (path, root) =>
        checkLockHelpers(editor, getInstance()?.state).isPathLocked(path, root),
      isRangeLocked: (range, root) =>
        checkLockHelpers(editor, getInstance()?.state).isRangeLocked(
          range,
          root
        ),
      subscribeRefusals: (listener) =>
        getInstance()?.api?.onRefusal(listener) ?? (() => {}),
    };
  },
  capabilities: (options) => [createLockCapability(options)],
  commands: ({ editor }) => {
    const getInstance = () => {
      const session = editor.getSession() as {
        readonly capabilityInstances?: Map<
          symbol,
          { readonly api?: LockController; readonly state?: LockState }
        >;
      };
      return session.capabilityInstances?.get(LOCK_CAPABILITY_ID);
    };
    const getCtrl = (): LockController | undefined => getInstance()?.api;
    return {
      containsLocked: (at?: LockLocation | readonly NodeKey[]): boolean =>
        checkLockHelpers(editor, getInstance()?.state).containsLocked(at),
      isLocked: (at?: LockLocation): boolean =>
        checkLockHelpers(editor, getInstance()?.state).isLocked(at),
      isOwnLocked: (at?: LockLocation): boolean =>
        checkLockHelpers(editor, getInstance()?.state).isOwnLocked(at),
      isPathLocked: (path: Path, root?: string): boolean =>
        checkLockHelpers(editor, getInstance()?.state).isPathLocked(path, root),
      isRangeLocked: (range: Range, root?: string): boolean =>
        checkLockHelpers(editor, getInstance()?.state).isRangeLocked(
          range,
          root
        ),
      lock: (options?: LockTargetOptions): boolean => {
        const paths = resolveElementPaths(editor, options?.at);
        if (paths.length === 0) return false;
        const committed = editor.tx(
          (tx) => {
            for (const p of paths) {
              tx.setNodeProps(p, { locked: true });
            }
          },
          { merge: false, origin: 'lock:lock' }
        );
        return committed !== null;
      },
      lockPath: (path: Path, root?: string) => getCtrl()?.lockPath(path, root),
      lockRoot: (root: string) => getCtrl()?.lockRoot(root),
      onRefusal: (listener: (event: LockRefusalEvent) => void) =>
        getCtrl()?.onRefusal(listener) ?? (() => {}),
      toggle: (options?: LockTargetOptions): boolean => {
        const paths = resolveElementPaths(editor, options?.at);
        if (paths.length === 0) return false;
        const inst = getInstance();
        const helpers = checkLockHelpers(editor, inst?.state);
        const allLocked = paths.every((p) => helpers.isOwnLocked(p));
        if (allLocked) {
          const persistedPaths = paths.filter((p) =>
            isNodeLockedProp(editor.read.node(p))
          );
          if (persistedPaths.length > 0) {
            const committed = runWithAuthorizedUnlock(
              inst?.state,
              persistedPaths,
              () =>
                editor.tx(
                  (tx) => {
                    for (const p of persistedPaths) {
                      tx.setNodeProps(p, { locked: undefined });
                    }
                  },
                  { merge: false, origin: 'lock:toggle' }
                )
            );
            if (committed !== null) {
              for (const p of paths) inst?.api?.unlockPath(p);
              return true;
            }
            return false;
          }
          if (
            inst?.state &&
            (inst.state.lockedRoots.has('main') ||
              inst.state.lockedEntries.some(
                (e) =>
                  sameRoot(e.root, 'main') &&
                  (e.path.length === 0 ||
                    paths.some((p) => pathIsAncestor(e.path, p)))
              ))
          ) {
            return false;
          }
          const doc = editor.read.value();
          if (paths.some((p) => hasPersistedLockStrictlyAbove(doc, p))) {
            return false;
          }
          for (const p of paths) inst?.api?.unlockPath(p);
          return true;
        }
        const committed = editor.tx(
          (tx) => {
            for (const p of paths) {
              tx.setNodeProps(p, { locked: true });
            }
          },
          { merge: false, origin: 'lock:toggle' }
        );
        return committed !== null;
      },
      unlock: (options?: LockTargetOptions): boolean => {
        const paths = resolveElementPaths(editor, options?.at);
        if (paths.length === 0) return false;
        const inst = getInstance();
        const persistedPaths = paths.filter((p) =>
          isNodeLockedProp(editor.read.node(p))
        );
        if (persistedPaths.length > 0) {
          const committed = runWithAuthorizedUnlock(
            inst?.state,
            persistedPaths,
            () =>
              editor.tx(
                (tx) => {
                  for (const p of persistedPaths) {
                    tx.setNodeProps(p, { locked: undefined });
                  }
                },
                { merge: false, origin: 'lock:unlock' }
              )
          );
          if (committed !== null) {
            for (const p of paths) inst?.api?.unlockPath(p);
            return true;
          }
          return false;
        }
        const lockState = inst?.state;
        const hasTransientLock =
          lockState !== undefined &&
          paths.some((p) => {
            const key = p.join(',');
            return lockState.lockedEntries.some(
              (e) => sameRoot(e.root, 'main') && e.path.join(',') === key
            );
          });
        if (!hasTransientLock || !lockState) return false;
        if (
          lockState.lockedRoots.has('main') ||
          lockState.lockedEntries.some(
            (e) =>
              sameRoot(e.root, 'main') &&
              (e.path.length === 0 ||
                paths.some((p) => pathIsAncestor(e.path, p)))
          )
        ) {
          return false;
        }
        const doc = editor.read.value();
        if (paths.some((p) => hasPersistedLockStrictlyAbove(doc, p))) {
          return false;
        }
        for (const p of paths) inst?.api?.unlockPath(p);
        return true;
      },
      unlockPath: (path: Path, root?: string) =>
        getCtrl()?.unlockPath(path, root),
      unlockRoot: (root: string) => getCtrl()?.unlockRoot(root),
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
