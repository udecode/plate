import {
  type CapabilitySlot,
  definePlugin,
  HOOK_BEFORE_COMMIT,
  HOOK_ON_COMMIT,
  mapPath,
  type Path,
  pathIsAncestor,
  pathStartsWith,
} from '../../core';
import { isTrustedRemoteActive } from '../../core/trusted-remote';

export interface LockRefusalEvent {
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
          if (
            state.lockedEntries.length === 0 &&
            state.lockedRoots.size === 0
          ) {
            return { allow: true };
          }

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
          }> = state.lockedEntries.map((e) => ({
            path: e.path.slice(),
            root: e.root,
          }));

          const checkPathConflict = (
            targetRoot: string | undefined,
            tp: Path
          ): { readonly allow: false; readonly reason: string } | null => {
            for (const entry of rollingEntries) {
              if (!sameRoot(entry.root, targetRoot)) continue;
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

          for (const step of draft.steps) {
            if (step.kind === 'setSelection') continue;

            if (step.kind === 'setMeta' || step.kind === 'recordOp') {
              if (isRootLocked(undefined) || hasWholeRootPathLock(undefined)) {
                const reason = `root-locked:main:${step.kind}`;
                emitRefusal({ reason, root: 'main' });
                return { allow: false, reason };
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
              const toParent = step.to.slice(0, -1);
              if (toParent.length > 0) {
                const toParentConflict = checkPathConflict(
                  step.toRoot,
                  toParent
                );
                if (toParentConflict) return toParentConflict;
              }
              if (hasWholeRootPathLock(step.toRoot)) {
                const reason = `path-locked:${step.to.join('.')}`;
                emitRefusal({ path: step.to, reason, root: step.toRoot });
                return { allow: false, reason };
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

              for (const tp of touched) {
                const conflict = checkPathConflict(stepRoot, tp);
                if (conflict) return conflict;
              }
            }

            // Advance rolling locked paths through this admitted step
            for (const entry of rollingEntries) {
              if (entry.path.length === 0) continue;
              const mapped = mapPath(entry.path, step, entry.root);
              if (mapped !== null) {
                entry.path = mapped;
              }
            }
          }
          return { allow: true };
        },
        onCommit: (commit) => {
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

export const LockPlugin = definePlugin({
  capabilities: (options) => [createLockCapability(options)],
  commands: ({ editor }) => {
    const getCtrl = (): LockController | undefined => {
      const session = editor.getSession() as {
        readonly capabilityInstances?: Map<
          symbol,
          { readonly api?: LockController }
        >;
      };
      return session.capabilityInstances?.get(LOCK_CAPABILITY_ID)?.api;
    };
    return {
      lockPath: (path: Path, root?: string) => getCtrl()?.lockPath(path, root),
      lockRoot: (root: string) => getCtrl()?.lockRoot(root),
      onRefusal: (listener: (event: LockRefusalEvent) => void) =>
        getCtrl()?.onRefusal(listener) ?? (() => {}),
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
