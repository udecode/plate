import {
  type CapabilitySlot,
  definePlugin,
  HOOK_BEFORE_COMMIT,
  type Path,
  pathStartsWith,
} from '../../core';

export interface LockRefusalEvent {
  readonly path?: Path;
  readonly reason: string;
  readonly root?: string;
}

export interface LockState {
  readonly lockedPaths: Path[];
  readonly lockedRoots: Set<string>;
  readonly refusalListeners: Set<(event: LockRefusalEvent) => void>;
}

export const LOCK_CAPABILITY_ID = Symbol.for('platejs.vnext.lock');

export interface LockController {
  readonly lockPath: (path: Path) => void;
  readonly lockRoot: (root: string) => void;
  readonly onRefusal: (
    listener: (event: LockRefusalEvent) => void
  ) => () => void;
  readonly unlockPath: (path: Path) => void;
  readonly unlockRoot: (root: string) => void;
}

export function createLockCapability(options?: {
  readonly initialLockedPaths?: readonly Path[];
  readonly initialLockedRoots?: readonly string[];
}): CapabilitySlot<LockState, LockController> {
  return {
    createSessionState: () => {
      const state: LockState = {
        lockedPaths: (options?.initialLockedPaths ?? []).map((p) => p.slice()),
        lockedRoots: new Set(options?.initialLockedRoots),
        refusalListeners: new Set(),
      };

      const emitRefusal = (ev: LockRefusalEvent) => {
        for (const l of state.refusalListeners) l(ev);
      };

      const api: LockController = {
        lockPath: (path) => {
          state.lockedPaths.push(path.slice());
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
        unlockPath: (path) => {
          const key = path.join(',');
          for (let i = state.lockedPaths.length - 1; i >= 0; i -= 1) {
            if (state.lockedPaths[i].join(',') === key) {
              state.lockedPaths.splice(i, 1);
            }
          }
        },
        unlockRoot: (root) => {
          state.lockedRoots.delete(root);
        },
      };

      return {
        api,
        beforeCommit: (draft) => {
          if (state.lockedPaths.length === 0 && state.lockedRoots.size === 0) {
            return { allow: true };
          }
          for (const step of draft.steps) {
            if (step.kind === 'setSelection') continue;
            const rootName =
              step.kind === 'rootOp'
                ? step.root
                : step.kind === 'moveNode'
                  ? step.fromRoot
                  : 'root' in step
                    ? step.root
                    : undefined;
            if (rootName !== undefined && state.lockedRoots.has(rootName)) {
              const reason = `root-locked:${rootName}`;
              emitRefusal({ reason, root: rootName });
              return { allow: false, reason };
            }
            const touched: Path[] = [];
            if ('path' in step && step.path) touched.push(step.path);
            if (step.kind === 'moveNode') {
              touched.push(step.from, step.to);
            }
            if (step.kind === 'spliceChildren') {
              for (let i = 0; i < step.removed.length; i += 1) {
                touched.push([...step.path, step.index + i]);
              }
            }
            for (const tp of touched) {
              if (state.lockedPaths.some((lp) => pathStartsWith(tp, lp))) {
                const reason = `path-locked:${tp.join('.')}`;
                emitRefusal({ path: tp, reason });
                return { allow: false, reason };
              }
            }
          }
          return { allow: true };
        },
        state,
      };
    },
    hookMask: HOOK_BEFORE_COMMIT,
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
      lockPath: (path: Path) => getCtrl()?.lockPath(path),
      lockRoot: (root: string) => getCtrl()?.lockRoot(root),
      onRefusal: (listener: (event: LockRefusalEvent) => void) =>
        getCtrl()?.onRefusal(listener) ?? (() => {}),
      unlockPath: (path: Path) => getCtrl()?.unlockPath(path),
      unlockRoot: (root: string) => getCtrl()?.unlockRoot(root),
    };
  },
  key: 'lock',
  options: {
    initialLockedPaths: [] as readonly Path[],
    initialLockedRoots: [] as readonly string[],
  },
});
