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
  getRawDocumentValue,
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

interface PendingTransientUnlock {
  readonly paths: readonly Path[];
  readonly root?: string;
}

interface LockInternalPortApi {
  readonly api: LockController;
  readonly authorizeDryRunUnlockStep: (step: Step) => void;
  readonly authorizeLiveUnlockStep: (step: Step) => void;
  readonly bindEditor: (editor: Editor) => void;
  readonly clearLiveUnlockTransient: () => void;
  readonly revokeLiveUnlockStep: (step: Step) => void;
  readonly setLiveUnlockTransient: (pending: PendingTransientUnlock) => void;
  readonly state: LockState;
}

const LOCK_INTERNAL_PORT =
  createPortToken<LockInternalPortApi>('lock.internal');

// Module-private step-scoped capability tables so only exact setProps steps created by
// LockPlugin.do.{unlock,toggle} can clear persisted locks; plain-string origins are never
// trusted and re-entrant commit listeners cannot reuse or clobber unlock authorization.
const boundEditors = new WeakMap<LockState, Editor>();
const authorizedLiveUnlockSteps = new WeakMap<Step, LockState>();
const authorizedDryRunUnlockSteps = new WeakMap<Step, LockState>();
const pendingLiveUnlockTransient = new WeakMap<
  LockState,
  PendingTransientUnlock
>();
const pendingCommitTransientUnlocks = new WeakMap<
  readonly Step[],
  PendingTransientUnlock
>();
const rollbackTransientUnlocks = new WeakMap<LockState, LockedPathEntry[]>();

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

      host.registerPort(LockPolicyPort, {
        isPathLocked: (path, root, opts) => {
          const docRoot = toDocRoot(root);
          if (isRootLocked(docRoot)) return true;
          const doc = host.getValue();
          if (hasPersistedLockAtOrAbove(doc, path, docRoot)) return true;
          for (const entry of state.lockedEntries) {
            if (!sameRoot(entry.root, docRoot)) continue;
            if (entry.path.length === 0 || pathStartsWith(path, entry.path)) {
              return true;
            }
            if (opts?.includeDescendants && pathIsAncestor(path, entry.path)) {
              return true;
            }
          }
          if (opts?.includeDescendants) {
            if (path.length === 0) {
              if (treeHasLockedDescendant(getRootNodes(doc, docRoot))) {
                return true;
              }
            } else {
              const node = getNodeAtDoc(doc, path, docRoot);
              if (
                node &&
                isElementNode(node) &&
                treeHasLockedDescendant(node.children)
              ) {
                return true;
              }
            }
          }
          return false;
        },
        isRootLocked: (root) => {
          const docRoot = toDocRoot(root);
          return isRootLocked(docRoot) || hasWholeRootPathLock(docRoot);
        },
      });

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

      host.registerPort(LOCK_INTERNAL_PORT, {
        api,
        authorizeDryRunUnlockStep: (step) => {
          authorizedDryRunUnlockSteps.set(step, state);
        },
        authorizeLiveUnlockStep: (step) => {
          authorizedLiveUnlockSteps.set(step, state);
        },
        bindEditor: (ed) => {
          boundEditors.set(state, ed);
        },
        clearLiveUnlockTransient: () => {
          pendingLiveUnlockTransient.delete(state);
        },
        revokeLiveUnlockStep: (step) => {
          authorizedLiveUnlockSteps.delete(step);
        },
        setLiveUnlockTransient: (pending) => {
          pendingLiveUnlockTransient.set(state, pending);
        },
        state,
      });

      const isCurrentlyDryRun = (): boolean => {
        const ed = boundEditors.get(state);
        if (ed) return isEditorDryRun(ed);
        return host.canMutate !== undefined ? !host.canMutate() : false;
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

          const isDryRun = isCurrentlyDryRun();
          const refuse = (
            reason: string,
            tp?: Path,
            targetRoot?: string
          ): { readonly allow: false; readonly reason: string } => {
            if (!isDryRun) {
              emitRefusal({
                ...(tp ? { path: tp } : {}),
                reason,
                ...(targetRoot !== undefined ? { root: targetRoot } : {}),
              });
            }
            return { allow: false, reason };
          };

          const hasRuntimeLocks =
            state.lockedEntries.length > 0 || state.lockedRoots.size > 0;

          // Block whole-root metadata / stored-marks writes when main root is fully locked
          if (draft.steps.length === 0) {
            if (isRootLocked(undefined) || hasWholeRootPathLock(undefined)) {
              return refuse('root-locked:main', undefined, 'main');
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
            opts?: {
              readonly allowDescendants?: boolean;
              readonly allowSelf?: boolean;
            }
          ): { readonly allow: false; readonly reason: string } | null => {
            for (const entry of rollingEntries) {
              if (!sameRoot(entry.root, targetRoot)) continue;
              const isSelf = pathEquals(entry.path, tp);
              const isDescendant = pathIsAncestor(tp, entry.path);
              if (opts?.allowSelf && (isSelf || isDescendant)) {
                continue;
              }
              if (opts?.allowDescendants && isDescendant && !isSelf) {
                continue;
              }
              if (pathStartsWith(tp, entry.path) || isDescendant) {
                return refuse(`path-locked:${tp.join('.')}`, tp, targetRoot);
              }
            }
            return null;
          };

          const refusePersistedLock = (
            tp: Path | undefined,
            targetRoot: string | undefined
          ) => refuse('block-locked', tp, targetRoot);

          // Consume exact step-level unlock capabilities up front so re-entrant commits
          // (including priority < 5 onCommit listeners) can never reuse them.
          const authorizedSteps = new Set<Step>();
          for (const step of draft.steps) {
            if (!isUnlockOnlySetPropsStep(step)) continue;
            if (isDryRun) {
              if (authorizedDryRunUnlockSteps.get(step) === state) {
                authorizedSteps.add(step);
              }
            } else if (authorizedLiveUnlockSteps.get(step) === state) {
              authorizedLiveUnlockSteps.delete(step);
              authorizedSteps.add(step);
            }
          }
          const liveTransientUnlock =
            !isDryRun && authorizedSteps.size > 0
              ? pendingLiveUnlockTransient.get(state)
              : undefined;
          if (!isDryRun && authorizedSteps.size > 0) {
            pendingLiveUnlockTransient.delete(state);
          }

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
                return refuse(`root-locked:${step.root}`, undefined, step.root);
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
                return refuse(
                  `root-locked:${normalizeRoot(step.fromRoot)}`,
                  undefined,
                  step.fromRoot
                );
              }
              if (isRootLocked(step.toRoot)) {
                return refuse(
                  `root-locked:${normalizeRoot(step.toRoot)}`,
                  undefined,
                  step.toRoot
                );
              }
              const fromConflict = checkPathConflict(step.fromRoot, step.from);
              if (fromConflict) return fromConflict;
              if (hasWholeRootPathLock(step.toRoot)) {
                return refuse(
                  `path-locked:${step.to.join('.')}`,
                  step.to,
                  step.toRoot
                );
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
                  return refusePersistedLock(toParent, step.toRoot);
                }
              }
            } else {
              const stepRoot = 'root' in step ? step.root : undefined;
              if (isRootLocked(stepRoot)) {
                return refuse(
                  `root-locked:${normalizeRoot(stepRoot)}`,
                  undefined,
                  stepRoot
                );
              }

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
              const isLockOnly = isLockOnlySetPropsStep(step);

              for (const tp of touched) {
                const conflict = checkPathConflict(stepRoot, tp, {
                  allowDescendants: isLockOnly,
                  allowSelf: isAuthorizedSelfUnlock,
                });
                if (conflict) return conflict;
              }

              if (step.kind === 'setProps') {
                const stepPath = step.path;
                if (hasPersistedLockStrictlyAbove(curDoc, stepPath, stepRoot)) {
                  return refusePersistedLock(stepPath, stepRoot);
                }
                const targetNode = getNodeAtDoc(curDoc, stepPath, stepRoot);
                if (isNodeLockedProp(targetNode) && !isAuthorizedSelfUnlock) {
                  return refusePersistedLock(stepPath, stepRoot);
                }
                if (
                  !isAuthorizedSelfUnlock &&
                  !isLockOnly &&
                  targetNode &&
                  isElementNode(targetNode) &&
                  treeHasLockedDescendant(targetNode.children)
                ) {
                  return refusePersistedLock(stepPath, stepRoot);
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
          if (
            !isDryRun &&
            liveTransientUnlock &&
            liveTransientUnlock.paths.length > 0
          ) {
            pendingCommitTransientUnlocks.set(draft.steps, liveTransientUnlock);
          }
          return { allow: true };
        },
        onAbort: () => {
          const rollback = rollbackTransientUnlocks.get(state);
          if (rollback) {
            rollbackTransientUnlocks.delete(state);
            state.lockedEntries.push(...rollback);
            syncLegacyPaths();
          }
        },
        onCommit: (commit) => {
          rollbackTransientUnlocks.delete(state);
          pendingCommitTransientUnlocks.delete(commit.steps);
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
        prepareCommit: (draft) => {
          const transientUnlocks = pendingCommitTransientUnlocks.get(
            draft.steps
          );
          if (!transientUnlocks) return;
          pendingCommitTransientUnlocks.delete(draft.steps);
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
            rollbackTransientUnlocks.set(state, removed);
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

function isLockOnlySetPropsStep(
  step: Step
): step is Extract<Step, { readonly kind: 'setProps' }> {
  if (step.kind !== 'setProps') return false;
  const keys = Object.keys(step.next);
  if (keys.length === 0) return false;
  if (step.prev && Object.keys(step.prev).some((k) => k !== 'locked')) {
    return false;
  }
  return keys.every((k) => k === 'locked') && step.next.locked === true;
}

function extractRootFromTarget(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const fromSelection = SelectionApi.root(value as Selection);
  if (typeof fromSelection === 'string' && fromSelection.length > 0) {
    return fromSelection;
  }
  const rec = value as { readonly root?: unknown };
  if (typeof rec.root === 'string' && rec.root.length > 0) return rec.root;
  return undefined;
}

function resolveTargetRoot(
  editor: Editor,
  at?: LockLocation | readonly NodeKey[],
  explicitRoot?: string
): string {
  if (explicitRoot !== undefined) return normalizeRoot(explicitRoot);
  if (at === undefined) {
    const selRoot = extractRootFromTarget(editor.read.selection());
    if (selRoot !== undefined) return normalizeRoot(selRoot);
  } else {
    const atRoot = extractRootFromTarget(at);
    if (atRoot !== undefined) return normalizeRoot(atRoot);
  }
  const viewRoot = editor.read.view?.root?.();
  return normalizeRoot(typeof viewRoot === 'string' ? viewRoot : undefined);
}

function resolveElementTargets(
  editor: Editor,
  at?: LockLocation
): { readonly paths: readonly Path[]; readonly root: string } {
  const root = resolveTargetRoot(editor, at);
  const docRoot = toDocRoot(root);
  const raw = resolveTargetPaths(editor, at, root);
  const seen = new Set<string>();
  const out: Path[] = [];
  for (const p of raw) {
    const node = editor.read.node(p, docRoot);
    const elPath =
      node && isElementNode(node) ? p : p.length > 1 ? p.slice(0, -1) : p;
    const elNode = editor.read.node(elPath, docRoot);
    if (!elNode || !isElementNode(elNode)) continue;
    const key = elPath.join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(elPath);
  }
  return { paths: out, root };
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

function mapProjectedPathToRaw(
  editor: Editor,
  path: Path,
  root?: string
): Path | null {
  if (path.length === 0) return path;
  const rawDoc = getRawDocumentValue(editor);
  const readDoc = editor.read.value();
  if (rawDoc === readDoc) return path;
  const readNodes = getRootNodes(readDoc, root);
  const rawNodes = getRootNodes(rawDoc, root);
  if (readNodes === rawNodes) return path;
  const projBlock = readNodes[path[0]];
  if (!projBlock) return null;
  let cur: unknown = projBlock;
  const seen = new WeakSet<object>();
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur);
    const idx = rawNodes.indexOf(cur as Descendant);
    if (idx !== -1) return [idx, ...path.slice(1)];
    const origin = getProjectedNodeOrigin(cur);
    if (!origin || origin === cur) break;
    cur = origin;
  }
  if (
    isElementNode(projBlock) &&
    typeof projBlock.id === 'string' &&
    projBlock.id.length > 0
  ) {
    let hit = -1;
    let count = 0;
    for (let i = 0; i < rawNodes.length; i += 1) {
      const n = rawNodes[i];
      if (isElementNode(n) && n.id === projBlock.id) {
        hit = i;
        count += 1;
      }
    }
    if (count === 1 && hit >= 0) return [hit, ...path.slice(1)];
  }
  return null;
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
    const doc = getRawDocumentValue(editor);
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
    const lockPort = editor.getPort(LockPolicyPort);
    if (lockPort) {
      return lockPort.isPathLocked(path, root);
    }
    if (isStateRootLocked(root)) return true;
    const doc = getRawDocumentValue(editor);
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
    const lockPort = editor.getPort(LockPolicyPort);
    if (lockPort) {
      return lockPort.isPathLocked(path, root, { includeDescendants: true });
    }
    if (isPathEffectivelyLocked(path, root)) return true;
    const doc = getRawDocumentValue(editor);
    const docRoot = toDocRoot(root);
    if (path.length === 0) {
      if (treeHasLockedDescendant(getRootNodes(doc, docRoot))) return true;
    } else {
      const node = getNodeAtDoc(doc, path, docRoot);
      if (
        node &&
        isElementNode(node) &&
        treeHasLockedDescendant(node.children)
      ) {
        return true;
      }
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

  const resolveRawPaths = (
    at: LockLocation | readonly NodeKey[] | undefined,
    root: string
  ): readonly Path[] => {
    const projected = resolveTargetPaths(editor, at, root);
    const isDirectPath =
      Array.isArray(at) && at.length > 0 && typeof at[0] === 'number';
    const out: Path[] = [];
    for (const p of projected) {
      const mapped = mapProjectedPathToRaw(editor, p, root);
      if (mapped !== null) {
        out.push(mapped);
      } else if (isDirectPath) {
        out.push(p);
      }
    }
    return out;
  };

  const isRangeLocked = (range: Range, root?: string): boolean => {
    const resolvedRoot = resolveTargetRoot(editor, range, root);
    if (isStateRootLocked(resolvedRoot)) return true;
    const doc = editor.read.value();
    const paths = expandRangePaths(doc, range, resolvedRoot);
    return paths.some((p) => {
      const mapped = mapProjectedPathToRaw(editor, p, resolvedRoot);
      return mapped !== null ? isPathLocked(mapped, resolvedRoot) : true;
    });
  };

  const isLocked = (at?: LockLocation): boolean => {
    const root = resolveTargetRoot(editor, at);
    if (isStateRootLocked(root)) return true;
    const paths = resolveRawPaths(at, root);
    return paths.some((p) => isPathEffectivelyLocked(p, root));
  };

  const isOwnLocked = (at?: LockLocation): boolean => {
    const root = resolveTargetRoot(editor, at);
    const paths = resolveRawPaths(at, root);
    return paths.length > 0 && paths.every((p) => isPathOwnLocked(p, root));
  };

  const containsLocked = (at?: LockLocation | readonly NodeKey[]): boolean => {
    const root = resolveTargetRoot(editor, at);
    if (isStateRootLocked(root)) return true;
    const paths = resolveRawPaths(at, root);
    return paths.some((p) => isPathLocked(p, root));
  };

  return {
    containsLocked,
    isLocked,
    isOwnLocked,
    isPathLocked,
    isPathOwnLocked,
    isRangeLocked,
  };
}

function getLockInstance(editor: Editor): LockInternalPortApi | undefined {
  const port = editor.getPort(LOCK_INTERNAL_PORT);
  port?.bindEditor(editor);
  return port;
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
    (lockState.lockedRoots.has(resolvedRoot) ||
      (root !== undefined && lockState.lockedRoots.has(root)) ||
      lockState.lockedEntries.some(
        (e) =>
          sameRoot(e.root, resolvedRoot) &&
          (e.path.length === 0 || paths.some((p) => pathIsAncestor(e.path, p)))
      ))
  ) {
    return true;
  }
  return paths.some((p) => hasPersistedLockStrictlyAbove(doc, p, resolvedRoot));
}

function buildLockReadMethods(editor: Editor) {
  return {
    containsLocked: (at?: LockLocation | readonly NodeKey[]): boolean =>
      checkLockHelpers(editor, getLockInstance(editor)?.state).containsLocked(
        at
      ),
    isLocked: (at?: LockLocation): boolean =>
      checkLockHelpers(editor, getLockInstance(editor)?.state).isLocked(at),
    isOwnLocked: (at?: LockLocation): boolean =>
      checkLockHelpers(editor, getLockInstance(editor)?.state).isOwnLocked(at),
    isPathLocked: (path: Path, root?: string): boolean =>
      checkLockHelpers(editor, getLockInstance(editor)?.state).isPathLocked(
        path,
        root
      ),
    isRangeLocked: (range: Range, root?: string): boolean =>
      checkLockHelpers(editor, getLockInstance(editor)?.state).isRangeLocked(
        range,
        root
      ),
  };
}

export const LockPlugin = definePlugin({
  api: ({ editor }): LockApi => ({
    ...buildLockReadMethods(editor),
    subscribeRefusals: (listener) =>
      getLockInstance(editor)?.api?.onRefusal(listener) ?? (() => {}),
  }),
  capabilities: (options) => [createLockCapability(options)],
  commands: ({ editor }) => {
    const getCtrl = (): LockController | undefined =>
      getLockInstance(editor)?.api;

    const performLock = (
      paths: readonly Path[],
      origin: 'lock:lock' | 'lock:toggle',
      root: string
    ): boolean => {
      if (editor.read.view.isReadOnly() || editor.read.readOnly?.()) {
        return false;
      }
      const inst = getLockInstance(editor);
      const lockState = inst?.state;
      const doc = editor.read.value();
      const docRoot = toDocRoot(root);
      const toLock = paths.filter(
        (p) => !isNodeLockedProp(getNodeAtDoc(doc, p, docRoot))
      );
      if (toLock.length === 0) {
        if (hasBlockingAncestorOrRootLock(doc, lockState, paths, root)) {
          return false;
        }
        if (isEditorDryRun(editor)) {
          editor.tx(
            (tx) => {
              tx.setSelection(editor.read.selection());
            },
            { merge: false, origin, save: false }
          );
        }
        return true;
      }
      if (isEditorDryRun(editor)) {
        editor.tx(
          (tx) => {
            for (const p of toLock) {
              tx.setNodeProps(p, { locked: true }, docRoot);
            }
          },
          { merge: false, origin, save: false }
        );
        return true;
      }
      const committed = editor.tx(
        (tx) => {
          for (const p of toLock) {
            tx.setNodeProps(p, { locked: true }, docRoot);
          }
        },
        { merge: false, origin, save: false }
      );
      return committed !== null;
    };

    const performUnlock = (
      paths: readonly Path[],
      origin: 'lock:toggle' | 'lock:unlock',
      requireExistingLock: boolean,
      root: string
    ): boolean => {
      if (editor.read.view.isReadOnly() || editor.read.readOnly?.()) {
        return false;
      }
      const inst = getLockInstance(editor);
      const lockState = inst?.state;
      const doc = editor.read.value();
      if (hasBlockingAncestorOrRootLock(doc, lockState, paths, root)) {
        return false;
      }
      const docRoot = toDocRoot(root);
      const persistedPaths = paths.filter((p) =>
        isNodeLockedProp(getNodeAtDoc(doc, p, docRoot))
      );
      if (persistedPaths.length > 0) {
        if (isEditorDryRun(editor)) {
          editor.tx(
            (tx) => {
              const startIdx = tx.steps.length;
              for (const p of persistedPaths) {
                tx.setNodeProps(p, { locked: undefined }, docRoot);
              }
              if (inst) {
                for (let i = startIdx; i < tx.steps.length; i += 1) {
                  inst.authorizeDryRunUnlockStep(tx.steps[i]);
                }
              }
            },
            { merge: false, origin, save: false }
          );
          return true;
        }
        const createdSteps: Step[] = [];
        inst?.setLiveUnlockTransient({ paths, root });
        try {
          const committed = editor.tx(
            (tx) => {
              const startIdx = tx.steps.length;
              for (const p of persistedPaths) {
                tx.setNodeProps(p, { locked: undefined }, docRoot);
              }
              if (inst) {
                for (let i = startIdx; i < tx.steps.length; i += 1) {
                  const step = tx.steps[i];
                  createdSteps.push(step);
                  inst.authorizeLiveUnlockStep(step);
                }
              }
            },
            { merge: false, origin, save: false }
          );
          return committed !== null;
        } finally {
          for (const step of createdSteps) {
            inst?.revokeLiveUnlockStep(step);
          }
          inst?.clearLiveUnlockTransient();
        }
      }
      if (requireExistingLock) {
        const hasTransientLock =
          lockState !== undefined &&
          paths.some((p) => {
            const key = p.join(',');
            return lockState.lockedEntries.some(
              (e) => sameRoot(e.root, root) && e.path.join(',') === key
            );
          });
        if (!hasTransientLock) return false;
      }
      if (isEditorDryRun(editor)) {
        editor.tx(
          (tx) => {
            tx.setSelection(editor.read.selection());
          },
          { merge: false, origin, save: false }
        );
        return true;
      }
      for (const p of paths) inst?.api?.unlockPath(p, docRoot);
      return true;
    };

    return {
      ...buildLockReadMethods(editor),
      lock: (options?: LockTargetOptions): boolean => {
        const { paths, root } = resolveElementTargets(editor, options?.at);
        return paths.length > 0 && performLock(paths, 'lock:lock', root);
      },
      lockPath: (path: Path, root?: string) => getCtrl()?.lockPath(path, root),
      lockRoot: (root: string) => getCtrl()?.lockRoot(root),
      onRefusal: (listener: (event: LockRefusalEvent) => void) =>
        getCtrl()?.onRefusal(listener) ?? (() => {}),
      toggle: (options?: LockTargetOptions): boolean => {
        const { paths, root } = resolveElementTargets(editor, options?.at);
        if (paths.length === 0) return false;
        const helpers = checkLockHelpers(
          editor,
          getLockInstance(editor)?.state
        );
        return paths.every((p) => helpers.isPathOwnLocked(p, root))
          ? performUnlock(paths, 'lock:toggle', false, root)
          : performLock(paths, 'lock:toggle', root);
      },
      unlock: (options?: LockTargetOptions): boolean => {
        const { paths, root } = resolveElementTargets(editor, options?.at);
        return (
          paths.length > 0 && performUnlock(paths, 'lock:unlock', true, root)
        );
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
