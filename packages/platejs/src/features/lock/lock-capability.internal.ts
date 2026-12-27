import {
  applyStep,
  type CapabilitySlot,
  contributionFacet,
  type Descendant,
  type DocumentValue,
  type Editor,
  facet,
  getNodeAtDoc,
  HOOK_BEFORE_COMMIT,
  HOOK_INTERCEPT_TX,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  isElementNode,
  LockPolicyPort,
  mapPath,
  type Path,
  pathEquals,
  pathIsAncestor,
  pathStartsWith,
  type Step,
} from '../../core';
import { getRawSession, resultSessions } from '../../core/commit-pipeline';
import {
  isTrustedEditorInit,
  isTrustedRemoteActive,
} from '../../core/trusted-remote';
import {
  buildLockReadMethods,
  collectLockedDescendantNodes,
  collectLockExemptionsFromEditor,
  evaluatePathLock,
  findPersistedBlockingNodes,
  hasPersistedLockAtOrAbove,
  isExemptSetPropsStep,
  isIdAssignOnlyStep,
  isNamedRootOwnerLocked,
  isNodeLockedProp,
  isStateRootLocked,
  normalizeRoot,
  resolveBlockingKeysFromNodes,
  sameRoot,
  toDocRoot,
  treeHasLockedDescendant,
} from './lock-policy.internal';
import {
  LOCK_CAPABILITY_ID,
  LOCK_INTERNAL_PORT,
  LOCK_REFUSAL_PORT,
  type LockController,
  type LockedPathEntry,
  type LockRefusalEvent,
  type LockState,
  type LockWriteExemptionSpec,
  notifyRefusal,
  type PendingTransientUnlock,
} from './lock-types.internal';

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
            state.activeTx?.getValue() ?? host.getValue(),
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
        read: buildLockReadMethods,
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
          const metaTags = draft.meta.tags;
          const hasCollaborationTag =
            typeof metaTags === 'string'
              ? metaTags === 'collaboration'
              : Boolean(metaTags?.includes('collaboration'));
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
            hasCollaborationTag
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
                    editorRef &&
                    facet(editorRef, contributionFacet).some(
                      (item) =>
                        item.id === 'node.write.veto' &&
                        typeof item.value === 'function' &&
                        (item.value as (input: unknown) => boolean)({
                          kind: 'retype',
                          node: targetNode,
                          path: stepPath,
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
                  const activeExemptions = editorRef
                    ? collectLockExemptionsFromEditor(editorRef)
                    : registeredExemptions;
                  const isExempt = isExemptSetPropsStep(
                    step,
                    targetNode,
                    activeExemptions,
                    editorRef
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
