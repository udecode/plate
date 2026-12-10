import {
  applyStructuralPatch,
  ContextValidationError,
  hashRootChildren,
  type StructuralPatchConflict,
  type StructuralPatchOptions,
  type StructuralPatchResult,
  type StructuralPatchSet,
} from '../../context';
import {
  measureMutationBudget,
  type MutationBudget,
  type MutationBudgetResult,
  type MutationBudgetUsage,
  tightestMutationBudget,
  validateMutationBudget,
} from '../../core/mutation-budget';
import { createEditorViewRuntime } from '../../editor-runtime-view';
import type { AnyEditor, Descendant, NamedRootKey } from '../../interfaces';
import { createWorkspaceBranch } from '../history/workspace-branch';
import type { DocId, Workspace } from '../types';
import { getWorkspaceHost } from '../workspace-host';
import { assertNotAborted, composeOptionalLenses } from './context-pack';

export {
  type PackedWorkspaceContext,
  type PackWorkspaceContextOptions,
  packWorkspaceContext,
  type RankedWorkspaceDoc,
  type RankWorkspaceGraphOptions,
  rankWorkspaceGraph,
} from './context-pack';

/** Per-document patch entry inside a `WorkspaceStructuralPatchSet`. */
export type WorkspaceDocPatch = Readonly<{
  docId: DocId;
  patch: StructuralPatchSet;
}>;

/** Multi-document atomic structural patch set executed via `applyWorkspacePatch`. */
export type WorkspaceStructuralPatchSet = Readonly<{
  /** Optional payload `#37` budget aggregated across ALL touched docs (can only tighten `options.budget`). */
  budget?: MutationBudget;
  patches: readonly WorkspaceDocPatch[];
}>;

/** Options for unified `applyWorkspacePatch`. */
export type WorkspaceStructuralPatchOptions = Omit<
  StructuralPatchOptions,
  'budget'
> &
  Readonly<{
    /** Trusted caller aggregate `#37` budget across all touched documents in the cohort. */
    budget?: MutationBudget;
    signal?: AbortSignal;
  }>;

/** Result returned by `applyWorkspacePatch` (`dryRun: true` or atomic live commit). */
export type WorkspaceStructuralPatchResult = Readonly<{
  applied: boolean;
  budget?: MutationBudgetResult;
  conflicts: readonly StructuralPatchConflict[];
  docResults: Readonly<Record<DocId, StructuralPatchResult>>;
  grantGeneration: number;
  ok: boolean;
}>;

const evaluateAggregateBudget = (
  usages: readonly MutationBudgetUsage[],
  budget: MutationBudget
): MutationBudgetResult => {
  let bytes = 0;
  let ops = 0;
  let touchedBlocks = 0;

  for (const u of usages) {
    bytes += u.bytes;
    ops += u.ops;
    touchedBlocks += u.touchedBlocks;
  }

  const usage: MutationBudgetUsage = Object.freeze({
    bytes,
    ops,
    touchedBlocks,
  });

  if (budget.maxBytes !== undefined && bytes > budget.maxBytes) {
    return Object.freeze({
      exceeded: 'bytes' as const,
      limit: budget.maxBytes,
      ok: false as const,
      usage,
    });
  }
  if (budget.maxOps !== undefined && ops > budget.maxOps) {
    return Object.freeze({
      exceeded: 'ops' as const,
      limit: budget.maxOps,
      ok: false as const,
      usage,
    });
  }
  if (
    budget.maxTouchedBlocks !== undefined &&
    touchedBlocks > budget.maxTouchedBlocks
  ) {
    return Object.freeze({
      exceeded: 'touchedBlocks' as const,
      limit: budget.maxTouchedBlocks,
      ok: false as const,
      usage,
    });
  }

  return Object.freeze({
    ok: true as const,
    usage,
  });
};

/**
 * Unified atomic multi-document structural patch executor over a `#6` `Workspace`.
 *
 * - `dryRun: true`: NEVER hydrates idle handles or wakes live handle observers;
 *   runs full `#4` lens admission on detached snapshots for cold docs and on
 *   ready editors for hydrated docs, fences `grantGeneration`, and enforces the
 *   aggregate `#37` `MutationBudget` across ALL touched documents.
 * - `dryRun: false` (default): executes atomically inside one `WorkspaceBranch`,
 *   enforcing aggregate `#37` budget and `grantGeneration` BEFORE `branch.merge()`
 *   publishes any cohort member.
 */
export const applyWorkspacePatch = async (
  workspace: Workspace<any>,
  patchSet: WorkspaceStructuralPatchSet,
  options?: WorkspaceStructuralPatchOptions
): Promise<WorkspaceStructuralPatchResult> => {
  if (!patchSet || !Array.isArray(patchSet.patches)) {
    throw new ContextValidationError(
      'WorkspaceStructuralPatchSet must provide a patches array.'
    );
  }

  if (options?.budget) validateMutationBudget(options.budget);
  if (patchSet.budget) validateMutationBudget(patchSet.budget);
  const aggregateBudget = tightestMutationBudget(
    options?.budget,
    patchSet.budget
  );

  assertNotAborted(options?.signal);
  const host = getWorkspaceHost(workspace);
  const startGrantGen = host?.getGrantGeneration() ?? 0;
  const authorizedIds = new Set(workspace.list().map((s) => s.id));
  const conflicts: StructuralPatchConflict[] = [];
  const docResults: Record<DocId, StructuralPatchResult> = {};
  const usages: MutationBudgetUsage[] = [];

  // Reject duplicate docId entries upfront so dryRun and live apply share identical semantics.
  const seenDocIds = new Set<DocId>();

  for (const entry of patchSet.patches) {
    if (seenDocIds.has(entry.docId)) {
      return Object.freeze({
        applied: false,
        conflicts: Object.freeze([
          Object.freeze({
            code: 'invalid-patch' as const,
            docId: entry.docId,
            message: `Duplicate docId "${entry.docId}" in WorkspaceStructuralPatchSet; combine ops into one entry per document.`,
            opIndex: -1,
          }),
        ]),
        docResults: Object.freeze({}),
        grantGeneration: startGrantGen,
        ok: false,
      });
    }
    seenDocIds.add(entry.docId);
  }

  if (options?.dryRun) {
    for (const entry of patchSet.patches) {
      assertNotAborted(options?.signal);

      if (!authorizedIds.has(entry.docId)) {
        conflicts.push(
          Object.freeze({
            code: 'target-not-found' as const,
            docId: entry.docId,
            message: `Document "${entry.docId}" was not found.`,
            opIndex: -1,
          })
        );
        continue;
      }

      const handleLens = host?.getHandleLens(entry.docId);
      const effectiveLens = composeOptionalLenses(handleLens, options.lens);
      const handle = workspace.doc(entry.docId);
      const liveEditor = handle.editor();
      let scratchEditor: AnyEditor | null = null;

      try {
        let targetEditor: AnyEditor | null = liveEditor;

        if (!targetEditor) {
          const rawDoc = await workspace.readDocument(entry.docId);

          assertNotAborted(options?.signal);
          if (!rawDoc || !host) {
            conflicts.push(
              Object.freeze({
                code: 'target-not-found' as const,
                docId: entry.docId,
                message: `Document "${entry.docId}" was not found.`,
                opIndex: -1,
              })
            );
            continue;
          }
          scratchEditor = host.createDetachedEditor(
            entry.docId,
            rawDoc
          ) as AnyEditor;
          targetEditor = scratchEditor;
        }

        const beforeDoc = targetEditor.read.value();
        const res = applyStructuralPatch(targetEditor, entry.patch, {
          ...options,
          ...(aggregateBudget ? { budget: aggregateBudget } : {}),
          dryRun: true,
          ...(effectiveLens ? { lens: effectiveLens } : {}),
        });

        docResults[entry.docId] = res;

        if (!res.ok) {
          for (const c of res.conflicts) {
            conflicts.push(Object.freeze({ ...c, docId: entry.docId }));
          }
        } else if (res.budget) {
          usages.push(res.budget.usage);
        } else if (res.change) {
          usages.push(
            measureMutationBudget(res.change, {
              after: res.previewDocument,
              before: beforeDoc,
              schema: targetEditor.read.schema,
            })
          );
        }
      } finally {
        scratchEditor?.destroy();
      }
    }

    const endGrantGen = host?.getGrantGeneration() ?? startGrantGen;

    if (endGrantGen !== startGrantGen) {
      return Object.freeze({
        applied: false,
        conflicts: Object.freeze([
          Object.freeze({
            code: 'lens-blocked' as const,
            message:
              'Workspace authorization changed while preparing dry-run patch.',
            opIndex: -1,
          }),
        ]),
        docResults: Object.freeze({}),
        grantGeneration: endGrantGen,
        ok: false,
      });
    }

    let budgetResult: MutationBudgetResult | undefined;

    if (aggregateBudget && conflicts.length === 0) {
      budgetResult = evaluateAggregateBudget(usages, aggregateBudget);
      if (!budgetResult.ok) {
        conflicts.push(
          Object.freeze({
            code: 'budget-exceeded' as const,
            message: `Workspace aggregate mutation budget exceeded (${budgetResult.exceeded}: ${budgetResult.usage[budgetResult.exceeded]} > ${budgetResult.limit}).`,
            opIndex: -1,
          })
        );
      }
    }

    return Object.freeze({
      applied: false,
      ...(budgetResult ? { budget: budgetResult } : {}),
      conflicts: Object.freeze(conflicts),
      docResults: Object.freeze(docResults),
      grantGeneration: endGrantGen,
      ok: conflicts.length === 0,
    });
  }

  // Live atomic cohort execution via WorkspaceBranch.
  const branch = createWorkspaceBranch(workspace);

  try {
    const collectTouchedRoots = (
      patch: StructuralPatchSet
    ): ReadonlyArray<NamedRootKey | undefined> => {
      const roots = new Set<NamedRootKey | undefined>([patch.root]);

      for (const op of patch.ops) {
        const opRoot =
          op.target.kind === 'block'
            ? (op.target.root ?? patch.root)
            : (op.target.anchor.root ?? patch.root);

        roots.add(opRoot);
      }

      return [...roots];
    };

    const readProjectedRootHash = (
      view: AnyEditor,
      targetRoot: NamedRootKey | undefined
    ): string => {
      const val = view.read.value();
      const children =
        targetRoot === undefined
          ? (val.children as readonly Descendant[])
          : ((val.roots && Object.hasOwn(val.roots, targetRoot)
              ? val.roots[targetRoot]
              : undefined) ?? ([] as readonly Descendant[]));

      return hashRootChildren(children);
    };

    const stagedRootHashes = new Map<
      DocId,
      ReadonlyArray<Readonly<{ hash: string; root: NamedRootKey | undefined }>>
    >();

    for (const entry of patchSet.patches) {
      assertNotAborted(options?.signal);

      if (!authorizedIds.has(entry.docId)) {
        conflicts.push(
          Object.freeze({
            code: 'target-not-found' as const,
            docId: entry.docId,
            message: `Document "${entry.docId}" was not found.`,
            opIndex: -1,
          })
        );
        continue;
      }

      const staged = await branch.open(entry.docId, {
        ...(options?.signal ? { signal: options.signal } : {}),
      });
      const handleLens = host?.getHandleLens(entry.docId);
      const effectiveLens = composeOptionalLenses(handleLens, options?.lens);
      const stagedEditor = staged as unknown as AnyEditor;
      const stagedView = effectiveLens
        ? createEditorViewRuntime(stagedEditor, { lens: effectiveLens })
        : stagedEditor;

      stagedRootHashes.set(
        entry.docId,
        collectTouchedRoots(entry.patch).map((r) => ({
          hash: readProjectedRootHash(stagedView, r),
          root: r,
        }))
      );

      const res = applyStructuralPatch(stagedEditor, entry.patch, {
        ...options,
        budget: undefined,
        dryRun: false,
        ...(effectiveLens ? { lens: effectiveLens } : {}),
      });

      docResults[entry.docId] = res;
      if (!res.ok) {
        for (const c of res.conflicts) {
          conflicts.push(Object.freeze({ ...c, docId: entry.docId }));
        }
      }
    }

    const endGrantGen = host?.getGrantGeneration() ?? startGrantGen;

    if (endGrantGen !== startGrantGen) {
      return Object.freeze({
        applied: false,
        conflicts: Object.freeze([
          Object.freeze({
            code: 'lens-blocked' as const,
            message:
              'Workspace authorization changed while staging workspace patch.',
            opIndex: -1,
          }),
        ]),
        docResults: Object.freeze({}),
        grantGeneration: endGrantGen,
        ok: false,
      });
    }

    // Re-verify live CAS preconditions synchronously across ALL roots touched by
    // each doc patch right before branch.merge() so intervening live edits on
    // either main or named roots cannot rebase past a checked hash.
    if (conflicts.length === 0) {
      for (const entry of patchSet.patches) {
        const expectedRoots = stagedRootHashes.get(entry.docId);
        const liveEditor = workspace.doc(entry.docId).editor();

        if (!expectedRoots || !liveEditor) continue;
        const handleLens = host?.getHandleLens(entry.docId);
        const effectiveLens = composeOptionalLenses(handleLens, options?.lens);
        const liveView = effectiveLens
          ? createEditorViewRuntime(liveEditor, { lens: effectiveLens })
          : liveEditor;

        for (const expected of expectedRoots) {
          const liveRootHash = readProjectedRootHash(liveView, expected.root);

          if (liveRootHash !== expected.hash) {
            conflicts.push(
              Object.freeze({
                actual: liveRootHash,
                code: 'hash-mismatch' as const,
                docId: entry.docId,
                expected: expected.hash,
                message: `Document "${entry.docId}" changed concurrently before workspace commit.`,
                opIndex: -1,
              })
            );
            break;
          }
        }
      }
    }

    let budgetResult: MutationBudgetResult | undefined;

    if (conflicts.length === 0 && aggregateBudget) {
      const branchDiff = branch.diff();

      for (const [docId, docDiff] of Object.entries(branchDiff.modified)) {
        if (!docDiff?.change) continue;
        const stagedDoc = branch.doc(docId as DocId) as unknown as AnyEditor;

        usages.push(
          measureMutationBudget(docDiff.change, {
            after: docDiff.head,
            before: docDiff.base,
            schema: stagedDoc.read.schema,
          })
        );
      }
      budgetResult = evaluateAggregateBudget(usages, aggregateBudget);
      if (!budgetResult.ok) {
        conflicts.push(
          Object.freeze({
            code: 'budget-exceeded' as const,
            message: `Workspace aggregate mutation budget exceeded (${budgetResult.exceeded}: ${budgetResult.usage[budgetResult.exceeded]} > ${budgetResult.limit}).`,
            opIndex: -1,
          })
        );
      }
    }

    if (conflicts.length > 0) {
      return Object.freeze({
        applied: false,
        ...(budgetResult ? { budget: budgetResult } : {}),
        conflicts: Object.freeze(conflicts),
        docResults: Object.freeze(docResults),
        grantGeneration: endGrantGen,
        ok: false,
      });
    }

    const merged = branch.merge({
      ...(options?.author !== undefined ? { author: options.author } : {}),
      ...(options?.origin !== undefined ? { origin: options.origin } : {}),
    });

    if (merged.status !== 'merged' && merged.status !== 'unchanged') {
      conflicts.push(
        Object.freeze({
          code:
            merged.status === 'blocked'
              ? ('lens-blocked' as const)
              : ('hash-mismatch' as const),
          message:
            merged.status === 'blocked'
              ? `Workspace branch merge blocked (${merged.reason}).`
              : 'Workspace branch merge conflicted with concurrent edits.',
          opIndex: -1,
        })
      );

      return Object.freeze({
        applied: false,
        ...(budgetResult ? { budget: budgetResult } : {}),
        conflicts: Object.freeze(conflicts),
        docResults: Object.freeze(docResults),
        grantGeneration: endGrantGen,
        ok: false,
      });
    }

    return Object.freeze({
      applied: true,
      ...(budgetResult ? { budget: budgetResult } : {}),
      conflicts: Object.freeze([]),
      docResults: Object.freeze(docResults),
      grantGeneration: endGrantGen,
      ok: true,
    });
  } finally {
    branch.destroy();
  }
};
