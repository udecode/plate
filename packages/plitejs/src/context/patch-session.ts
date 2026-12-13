import { tightestMutationBudget } from '../core/mutation-budget';
import {
  openSpeculativeLane,
  subscribeSpeculativeLanes,
} from '../core/speculative';
import { relocateTextQuoteAnchor } from '../core/text-quote-anchor';
import { createEditorViewRuntime } from '../editor-runtime-view';
import type { AnyEditor, NamedRootKey } from '../interfaces';
import type { SpeculativeLane } from '../interfaces/speculative';
import { applyStructuralPatch } from './patch';
import {
  collectTopLevelBlocksInRange,
  findElementByIdInRoot,
  readRootChildren,
} from './patch-ops';
import { hashBlock, hashRootChildren } from './tokens';
import {
  ContextValidationError,
  type StructuralPatchOp,
  type StructuralPatchSession,
  type StructuralPatchSessionOptions,
  type StructuralPatchSessionSnapshot,
  type StructuralPatchSet,
} from './types';

type WatchedTargetHash = Readonly<{
  blockId: string;
  hash: string;
  root?: NamedRootKey;
}>;

type PatchLaneMeta = Readonly<{
  blockId?: string;
  op: StructuralPatchOp['op'];
}>;

let patchSessionSeq = 0;

/**
 * Creates an interactive `#10` `SpeculativeLane`-backed structural patch staging
 * session over an `Editor` or `#4` `EditorView`.
 *
 * - Staleness is driven strictly from the **authorized view projection** (never
 *   leaking masked-edit mutations behind a `text.mask` lens).
 * - `commit()` invokes the exact same unified `applyStructuralPatch` executor
 *   once inside one atomic settlement.
 */
export const createStructuralPatchSession = (
  target: AnyEditor,
  options?: StructuralPatchSessionOptions
): StructuralPatchSession => {
  const workingView = options?.lens
    ? createEditorViewRuntime(target, { lens: options.lens })
    : target;

  patchSessionSeq += 1;
  const owner = options?.owner ?? `context:structural-patch:${patchSessionSeq}`;
  const listeners = new Set<(snap: StructuralPatchSessionSnapshot) => void>();

  let lanes: Array<SpeculativeLane<string, PatchLaneMeta>> = [];
  let watchedTargets: readonly WatchedTargetHash[] = [];
  let watchedRootHash: { hash: string; root?: NamedRootKey } | null = null;
  let current: StructuralPatchSessionSnapshot = Object.freeze({
    lastResult: null,
    patchSet: null,
    status: 'idle' as const,
  });

  const emit = (next: StructuralPatchSessionSnapshot): void => {
    current = next;
    for (const listener of [...listeners]) {
      if (listeners.has(listener)) {
        listener(current);
      }
    }
  };

  const closeLanes = (): void => {
    for (const lane of lanes) {
      try {
        lane.abort();
      } catch {
        // Lane may already be closed or disposed.
      }
    }
    lanes = [];
    watchedTargets = [];
    watchedRootHash = null;
  };

  const checkProjectionStaleness = (): void => {
    if (current.status !== 'staged') return;

    if (watchedRootHash) {
      const nextRootHash = hashRootChildren(
        readRootChildren(workingView, watchedRootHash.root)
      );

      if (nextRootHash !== watchedRootHash.hash) {
        closeLanes();
        emit(
          Object.freeze({
            ...current,
            status: 'stale' as const,
          })
        );

        return;
      }
    }

    for (const watched of watchedTargets) {
      const hit = findElementByIdInRoot(
        workingView,
        watched.blockId,
        watched.root
      );

      if (!hit || hashBlock(hit.node) !== watched.hash) {
        closeLanes();
        emit(
          Object.freeze({
            ...current,
            status: 'stale' as const,
          })
        );

        return;
      }
    }
  };

  const unsubCommit = workingView.subscribeCommit(() => {
    checkProjectionStaleness();
  });
  const unsubLanes = subscribeSpeculativeLanes(workingView, () => {
    checkProjectionStaleness();
  });

  const stage = (
    patchSet: StructuralPatchSet
  ): StructuralPatchSessionSnapshot => {
    if (current.status === 'disposed') {
      throw new ContextValidationError(
        'Cannot stage on a disposed StructuralPatchSession.'
      );
    }

    closeLanes();

    const dryRun = applyStructuralPatch(workingView, patchSet, {
      ...(options?.budget ? { budget: options.budget } : {}),
      dryRun: true,
    });

    if (!dryRun.ok) {
      emit(
        Object.freeze({
          lastResult: dryRun,
          patchSet,
          status: 'invalid' as const,
        })
      );

      return current;
    }

    const nextWatched: WatchedTargetHash[] = [];
    const nextLanes: Array<SpeculativeLane<string, PatchLaneMeta>> = [];

    for (const [opIdx, op] of patchSet.ops.entries()) {
      if (op.target.kind === 'block') {
        const opRoot = op.target.root ?? patchSet.root;
        const hit = findElementByIdInRoot(
          workingView,
          op.target.blockId,
          opRoot
        );

        if (hit) {
          nextWatched.push({
            blockId: op.target.blockId,
            hash: hashBlock(hit.node),
            ...(hit.root !== undefined ? { root: hit.root } : {}),
          });

          try {
            const lane = openSpeculativeLane<string, PatchLaneMeta>(
              workingView,
              {
                anchor: {
                  from: hit.path,
                  kind: 'blocks',
                  ...(hit.root !== undefined ? { root: hit.root } : {}),
                  to: hit.path,
                },
                id: `${owner}:op-${opIdx}`,
                meta: { blockId: op.target.blockId, op: op.op },
                onConflict: 'stale',
              }
            );

            nextLanes.push(lane);
          } catch {
            // Projected-view watcher above still enforces authoritative staleness.
          }
        }
      } else {
        const opRoot = op.target.anchor.root ?? patchSet.root;

        if (op.target.anchor.root !== opRoot) continue;
        const opScopedView =
          opRoot !== undefined
            ? createEditorViewRuntime(workingView, { root: opRoot })
            : workingView;
        const relocated = relocateTextQuoteAnchor(
          opScopedView,
          op.target.anchor,
          {
            maxErrorRatio:
              op.target.allowFuzzy === true ? op.target.maxErrorRatio : 0,
          }
        );

        if (
          relocated.status !== 'orphaned' &&
          relocated.range.anchor.root === opRoot
        ) {
          const blocks = collectTopLevelBlocksInRange(
            workingView,
            relocated.range
          );

          for (const blk of blocks) {
            if (blk.blockId) {
              nextWatched.push({
                blockId: blk.blockId,
                hash: hashBlock(blk.node),
                ...(op.target.anchor.root !== undefined
                  ? { root: op.target.anchor.root }
                  : {}),
              });
            }
          }

          try {
            const lane = openSpeculativeLane<string, PatchLaneMeta>(
              workingView,
              {
                anchor: {
                  at: relocated.range,
                  kind: 'range',
                },
                id: `${owner}:op-${opIdx}`,
                meta: { op: op.op },
                onConflict: 'stale',
              }
            );

            nextLanes.push(lane);
          } catch {
            // Projected-view watcher above still enforces authoritative staleness.
          }
        }
      }
    }

    lanes = nextLanes;
    watchedTargets = nextWatched;
    watchedRootHash =
      patchSet.expectedRootHash !== undefined
        ? {
            hash: patchSet.expectedRootHash,
            ...(patchSet.root !== undefined ? { root: patchSet.root } : {}),
          }
        : null;

    emit(
      Object.freeze({
        lastResult: dryRun,
        patchSet,
        status: 'staged' as const,
      })
    );

    return current;
  };

  const commit: StructuralPatchSession['commit'] = (commitOptions) => {
    checkProjectionStaleness();

    if (current.status !== 'staged' || !current.patchSet) {
      const beforeRootHash = hashRootChildren(
        readRootChildren(workingView, current.patchSet?.root)
      );

      return Object.freeze({
        affectedAnchors: Object.freeze([]),
        affectedBlockIds: Object.freeze([]),
        applied: false,
        beforeRootHash,
        conflicts: Object.freeze([
          Object.freeze({
            code: 'hash-mismatch' as const,
            message: `Cannot commit session in status "${current.status}".`,
            opIndex: -1,
          }),
        ]),
        ok: false,
      });
    }

    const { patchSet } = current;

    closeLanes();
    const effectiveBudget = tightestMutationBudget(
      options?.budget,
      commitOptions?.budget
    );
    const result = applyStructuralPatch(workingView, patchSet, {
      ...commitOptions,
      ...(effectiveBudget ? { budget: effectiveBudget } : {}),
      dryRun: false,
    });

    emit(
      Object.freeze({
        lastResult: result,
        patchSet,
        status: result.ok ? ('committed' as const) : ('stale' as const),
      })
    );

    return result;
  };

  const dispose = (): void => {
    if (current.status === 'disposed') return;
    closeLanes();
    unsubCommit();
    unsubLanes();
    emit(
      Object.freeze({
        lastResult: current.lastResult,
        patchSet: null,
        status: 'disposed' as const,
      })
    );
    listeners.clear();
  };

  return Object.freeze({
    commit,
    dispose,
    snapshot: () => current,
    stage,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  });
};
