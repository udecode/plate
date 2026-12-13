import {
  hasAuthoredRuntime,
  isAuthoredPreview,
} from '../../core/authored-runtime';
import { withEditorUpdateRootScope } from '../../core/draft-selection';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import { createEditorViewRuntime } from '../../editor-runtime-view';
import type { Editor, EditorLens, Range, RootKey } from '../../index';
import { ElementApi, PathApi } from '../../index';
import { MAIN_ROOT_KEY } from '../../internal/root-location';
import {
  checkReplaceableTextRange,
  compileSearchQuery,
  compileStickyCaptureRegExp,
  createSearchCursor,
  getCompiledQueryInternal,
  matchNodes,
  planTextMatchReplacement,
} from '../../search/internal-bridge';
import type { StagedDoc, WorkspaceBranch } from '../history/branch-types';
import { createWorkspaceBranch } from '../history/workspace-branch';
import type { DocId, Workspace } from '../types';
import { getWorkspaceHost } from '../workspace-host';
import { searchWorkspace } from './search';
import {
  assertNotAborted,
  composeOptionalLenses,
  DEFAULT_REPLACE_MAX_DOCS,
  hasOverlappingStructuralPaths,
  isLensOrReadOnlyError,
  type PlannedStructuralEdit,
  type WorkspaceReplaceDocOutcome,
  type WorkspaceReplaceDocStatus,
  type WorkspaceReplaceOptions,
  type WorkspaceReplaceResult,
  type WorkspaceReplaceSpec,
  type WorkspaceSearchHit,
  type WorkspaceSearchQuery,
} from './search-types';

let replaceTxCounter = 0;

const makeDocOutcome = (
  docId: DocId,
  status: WorkspaceReplaceDocStatus,
  opts?: Readonly<{
    previewedCount?: number;
    reason?: string;
    replacedCount?: number;
    skippedCount?: number;
  }>
): WorkspaceReplaceDocOutcome =>
  Object.freeze({
    docId,
    previewedCount: opts?.previewedCount ?? 0,
    ...(opts?.reason !== undefined ? { reason: opts.reason } : {}),
    replacedCount: opts?.replacedCount ?? 0,
    skippedCount: opts?.skippedCount ?? 0,
    status,
  });

const makeResult = (
  status: WorkspaceReplaceResult['status'],
  dryRun: boolean,
  docs: readonly WorkspaceReplaceDocOutcome[],
  opts?: Readonly<{
    committed?: boolean;
    previewedCount?: number;
    reason?: string;
    replacedCount?: number;
    skippedCount?: number;
  }>
): WorkspaceReplaceResult =>
  Object.freeze({
    committed: opts?.committed ?? false,
    docs: Object.freeze([...docs]),
    dryRun,
    previewedCount: opts?.previewedCount ?? 0,
    ...(opts?.reason !== undefined ? { reason: opts.reason } : {}),
    replacedCount: opts?.replacedCount ?? 0,
    skippedCount: opts?.skippedCount ?? 0,
    status,
  });

const stageDocReplacements = (
  docId: DocId,
  stagedEditor: Editor,
  spec: WorkspaceReplaceSpec,
  options: WorkspaceReplaceOptions,
  effectiveLens: EditorLens | undefined,
  remainingGlobalBudget: number
): Readonly<{
  outcome: WorkspaceReplaceDocOutcome;
  refused: boolean;
}> => {
  if (
    options.intent === 'propose' &&
    (!hasAuthoredRuntime(stagedEditor) || isAuthoredPreview(stagedEditor))
  ) {
    const installed = hasAuthoredRuntime(stagedEditor);

    return {
      outcome: makeDocOutcome(docId, installed ? 'read-only' : 'refused', {
        reason: installed ? 'read-only' : 'authored-not-installed',
      }),
      refused: true,
    };
  }

  let writeTarget: Editor = stagedEditor;

  if (effectiveLens || options.intent === 'propose') {
    writeTarget = createEditorViewRuntime(stagedEditor, {
      ...(options.intent === 'propose'
        ? {
            authored: { intent: 'propose' as const },
            ...(options.authorId !== undefined
              ? { authorId: options.authorId }
              : {}),
          }
        : {}),
      ...(effectiveLens ? { lens: effectiveLens } : {}),
    });
  }

  if (writeTarget.read.view.isReadOnly()) {
    return {
      outcome: makeDocOutcome(docId, 'read-only', { reason: 'read-only' }),
      refused: true,
    };
  }

  const limitPerDoc = Math.min(
    remainingGlobalBudget,
    options.limitPerDoc ?? Number.POSITIVE_INFINITY
  );

  if (spec.kind === 'text') {
    const compiled = compileSearchQuery(spec.query, spec.options);
    const stickyRegexp = compileStickyCaptureRegExp(
      getCompiledQueryInternal(compiled),
      spec.expandCaptures
    );
    const plannedByRoot = new Map<
      RootKey,
      Array<Readonly<{ range: Range; text: string }>>
    >();
    let skippedCount = 0;
    let plannedCount = 0;
    let hitDenied = false;

    for (const match of createSearchCursor(writeTarget, compiled, {
      allRoots: true,
      signal: options.signal,
    })) {
      if (plannedCount >= limitPerDoc) break;
      const rootKey: RootKey = match.root ?? MAIN_ROOT_KEY;

      if (
        options.canWrite &&
        !options.canWrite({
          docId,
          range: match.range,
          ...(match.root !== undefined ? { root: match.root } : {}),
        })
      ) {
        skippedCount += 1;
        hitDenied = true;
        continue;
      }

      const rootChildren =
        rootKey === MAIN_ROOT_KEY
          ? writeTarget.read.children()
          : writeTarget.read.root(rootKey);
      const check = checkReplaceableTextRange(
        writeTarget,
        rootKey,
        rootChildren,
        match.range,
        (node) => writeTarget.read.nodes.isContent(node),
        (node) =>
          ElementApi.isElement(node) && writeTarget.read.schema.isVoid(node)
      );

      if (check !== 'ok') {
        skippedCount += 1;
        if (check === 'non-writable') hitDenied = true;
        continue;
      }

      let resolvedText: string | null;

      if (typeof spec.replacement === 'function') {
        const hit: WorkspaceSearchHit = {
          ...(match.blockId !== undefined ? { blockId: match.blockId } : {}),
          blockIndex: match.blockIndex,
          docId,
          kind: 'text',
          range: match.range,
          ...(match.root !== undefined ? { root: match.root } : {}),
          textMatch: match,
        };

        resolvedText = spec.replacement(hit);
      } else {
        const planned = planTextMatchReplacement(
          writeTarget,
          writeTarget.read.schema,
          rootKey,
          rootChildren,
          match.range,
          spec.replacement,
          {
            expandCaptures: spec.expandCaptures,
            preserveCase: spec.preserveCase,
            regexp: spec.options?.regexp,
            wholeWord: spec.options?.wholeWord,
          },
          stickyRegexp
        );

        resolvedText = planned ? planned.replacement : null;
      }

      if (resolvedText === null || resolvedText === match.text) {
        skippedCount += 1;
        continue;
      }

      let list = plannedByRoot.get(rootKey);

      if (!list) {
        list = [];
        plannedByRoot.set(rootKey, list);
      }
      list.push({ range: match.range, text: resolvedText });
      plannedCount += 1;
    }

    if (hitDenied && options.atomic !== false) {
      return {
        outcome: makeDocOutcome(docId, 'refused', {
          reason: 'write-guard-refused',
          skippedCount,
        }),
        refused: true,
      };
    }

    if (plannedCount === 0) {
      return {
        outcome: makeDocOutcome(docId, 'skipped', { skippedCount }),
        refused: false,
      };
    }

    let mutatedCount = 0;

    try {
      writeTarget.update((tx) => {
        for (const [rootKey, edits] of plannedByRoot) {
          for (let i = edits.length - 1; i >= 0; i -= 1) {
            const edit = edits[i];

            withEditorUpdateRootScope(writeTarget, rootKey, () => {
              if (edit.text.length === 0) tx.text.delete({ at: edit.range });
              else tx.text.insert(edit.text, { at: edit.range });
            });
            mutatedCount += 1;
          }
        }
      });
    } catch (error) {
      return {
        outcome: makeDocOutcome(
          docId,
          isLensOrReadOnlyError(error) ?? 'refused',
          {
            reason: error instanceof Error ? error.message : String(error),
            skippedCount: skippedCount + plannedCount,
          }
        ),
        refused: true,
      };
    }

    return {
      outcome: makeDocOutcome(docId, options.dryRun ? 'dry-run' : 'applied', {
        previewedCount: mutatedCount,
        replacedCount: options.dryRun ? 0 : mutatedCount,
        skippedCount,
      }),
      refused: false,
    };
  }

  // Structural pattern replace: validate overlaps before deepest-first NodeKey-resolved mutation.
  const plannedEdits: PlannedStructuralEdit[] = [];
  let skippedCount = 0;
  let hitDenied = false;

  for (const match of matchNodes(writeTarget, spec.pattern, {
    allRoots: true,
    signal: options.signal,
  })) {
    if (plannedEdits.length >= limitPerDoc) break;
    const rootKey: RootKey = match.root ?? MAIN_ROOT_KEY;
    const edit = spec.replace({ docId, match });

    if (edit === null) {
      skippedCount += 1;
      continue;
    }

    if (
      options.canWrite &&
      !options.canWrite({
        docId,
        path: match.path,
        range: match.range,
        ...(match.root !== undefined ? { root: match.root } : {}),
      })
    ) {
      skippedCount += 1;
      hitDenied = true;
      continue;
    }

    const key = writeTarget.key(
      rootKey === MAIN_ROOT_KEY
        ? match.path
        : { offset: 0, path: match.path, root: rootKey }
    );

    if (!key) {
      skippedCount += 1;
      continue;
    }

    plannedEdits.push({
      edit,
      key,
      path: match.path,
      range: match.range,
      root: rootKey,
    });
  }

  if (hitDenied && options.atomic !== false) {
    return {
      outcome: makeDocOutcome(docId, 'refused', {
        reason: 'write-guard-refused',
        skippedCount,
      }),
      refused: true,
    };
  }

  if (hasOverlappingStructuralPaths(plannedEdits)) {
    return {
      outcome: makeDocOutcome(docId, 'refused', {
        reason: 'overlapping-structural-edits',
        skippedCount: skippedCount + plannedEdits.length,
      }),
      refused: true,
    };
  }

  if (plannedEdits.length === 0) {
    return {
      outcome: makeDocOutcome(docId, 'skipped', { skippedCount }),
      refused: false,
    };
  }

  const orderedEdits = [...plannedEdits].sort((a, b) => {
    if (a.root !== b.root) return a.root < b.root ? -1 : 1;
    if (a.path.length !== b.path.length) return b.path.length - a.path.length;

    return PathApi.compare(b.path, a.path);
  });

  let mutatedCount = 0;

  try {
    writeTarget.update((tx) => {
      for (const item of orderedEdits) {
        const currentPath = writeTarget.read.nodes.path(item.key);

        if (!currentPath) {
          skippedCount += 1;
          continue;
        }

        withEditorUpdateRootScope(writeTarget, item.root, () => {
          switch (item.edit.kind) {
            case 'setProps': {
              tx.nodes.set(item.edit.props, { at: currentPath });
              mutatedCount += 1;
              break;
            }
            case 'unsetProps': {
              tx.nodes.unset(item.edit.keys, { at: currentPath });
              mutatedCount += 1;
              break;
            }
            case 'remove': {
              tx.nodes.remove({ at: currentPath });
              mutatedCount += 1;
              break;
            }
            case 'replaceText': {
              const targetRange = item.edit.range ?? item.range;

              if (!targetRange) {
                skippedCount += 1;
                break;
              }
              if (item.edit.text.length === 0) {
                tx.text.delete({ at: targetRange });
              } else {
                tx.text.insert(item.edit.text, { at: targetRange });
              }
              mutatedCount += 1;
              break;
            }
          }
        });
      }
    });
  } catch (error) {
    return {
      outcome: makeDocOutcome(
        docId,
        isLensOrReadOnlyError(error) ?? 'refused',
        {
          reason: error instanceof Error ? error.message : String(error),
          skippedCount: skippedCount + orderedEdits.length,
        }
      ),
      refused: true,
    };
  }

  return {
    outcome: makeDocOutcome(docId, options.dryRun ? 'dry-run' : 'applied', {
      previewedCount: mutatedCount,
      replacedCount: options.dryRun ? 0 : mutatedCount,
      skippedCount,
    }),
    refused: false,
  };
};

/**
 * Execute atomic (or per-document) multi-document text or structural search-and-replace over
 * `#6` `WorkspaceBranch` and `#14` `WorkspaceUndoManager`.
 * Enforces `#4`/`#13` `EditorLens` confinement, supports `intent: 'propose'`, `dryRun: true`,
 * `maxDocs`, unique `txid`/`origin` undo cohorts, and strict all-or-nothing rollback when `atomic: true`.
 */
export const replaceInWorkspace = async <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  workspace: Workspace<TEditor>,
  spec: WorkspaceReplaceSpec,
  options: WorkspaceReplaceOptions = {}
): Promise<WorkspaceReplaceResult> => {
  assertNotAborted(options.signal);
  const dryRun = Boolean(options.dryRun);

  if (spec.kind === 'text' && spec.query.length === 0) {
    return makeResult('no-op', dryRun, []);
  }

  const atomic = options.atomic !== false;
  const maxDocs = Math.max(1, options.maxDocs ?? DEFAULT_REPLACE_MAX_DOCS);
  const globalLimit = options.limit ?? Number.POSITIVE_INFINITY;
  const origin = options.origin ?? 'workspace-search-replace';
  const host = getWorkspaceHost(workspace);

  const searchQuery: WorkspaceSearchQuery =
    spec.kind === 'text'
      ? { kind: 'text', options: spec.options, query: spec.query }
      : { kind: 'pattern', pattern: spec.pattern };

  const startGrantGen = host?.getGrantGeneration();
  const isGrantChanged = (): boolean =>
    startGrantGen !== undefined && host?.getGrantGeneration() !== startGrantGen;

  // Find touched doc IDs authoritatively first so untouched docs are never opened.
  const matchedDocIds: DocId[] = [];
  const seenDocs = new Set<DocId>();

  for await (const hit of searchWorkspace(workspace, searchQuery, {
    docIds: options.docIds,
    lens: options.lens,
    signal: options.signal,
    where: options.where,
  })) {
    if (isGrantChanged()) {
      return makeResult('refused', dryRun, [], { reason: 'grant-changed' });
    }
    if (!seenDocs.has(hit.docId)) {
      seenDocs.add(hit.docId);
      matchedDocIds.push(hit.docId);
      if (matchedDocIds.length > maxDocs) {
        return makeResult('refused', dryRun, [], {
          reason: `max-docs-exceeded:${maxDocs}`,
        });
      }
    }
  }

  if (isGrantChanged()) {
    return makeResult('refused', dryRun, [], { reason: 'grant-changed' });
  }
  if (matchedDocIds.length === 0) return makeResult('no-op', dryRun, []);

  const mergeBatch = (
    branch: WorkspaceBranch<TEditor>
  ): ReturnType<WorkspaceBranch<TEditor>['merge']> => {
    replaceTxCounter += 1;

    return branch.merge({
      ...(options.authorId !== undefined ? { author: options.authorId } : {}),
      ...(dryRun ? { dryRun: true } : {}),
      origin,
      txid: `${origin}:${replaceTxCounter}`,
    });
  };

  const openAndStageDoc = async (
    branch: WorkspaceBranch<TEditor>,
    docId: DocId,
    remainingBudget: number
  ): Promise<
    | Readonly<{ kind: 'grant-changed' }>
    | Readonly<{ kind: 'open-failed'; outcome: WorkspaceReplaceDocOutcome }>
    | Readonly<{
        kind: 'staged';
        outcome: WorkspaceReplaceDocOutcome;
        refused: boolean;
      }>
  > => {
    let stagedDoc: StagedDoc<TEditor>;

    try {
      stagedDoc = await branch.open(docId);
    } catch (error) {
      return {
        kind: 'open-failed',
        outcome: makeDocOutcome(docId, 'refused', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      };
    }

    if (isGrantChanged()) return { kind: 'grant-changed' };

    const effectiveLens = composeOptionalLenses(
      host?.getHandleLens(docId),
      options.lens
    );
    const staged = stageDocReplacements(
      docId,
      stagedDoc as unknown as Editor,
      spec,
      options,
      effectiveLens,
      remainingBudget
    );

    return { kind: 'staged', ...staged };
  };

  const docOutcomes: WorkspaceReplaceDocOutcome[] = [];
  let totalPreviewed = 0;
  let totalReplaced = 0;
  let totalSkipped = 0;
  let anyConflict = false;

  if (atomic) {
    const branch = createWorkspaceBranch(workspace);

    try {
      for (const docId of matchedDocIds) {
        assertNotAborted(options.signal);
        if (isGrantChanged()) {
          branch.destroy();

          return makeResult('refused', dryRun, docOutcomes, {
            reason: 'grant-changed',
            skippedCount: totalSkipped,
          });
        }
        const remainingBudget = globalLimit - totalPreviewed;

        if (remainingBudget <= 0) break;

        const step = await openAndStageDoc(branch, docId, remainingBudget);

        if (step.kind === 'grant-changed') {
          branch.destroy();

          return makeResult('refused', dryRun, docOutcomes, {
            reason: 'grant-changed',
            skippedCount: totalSkipped,
          });
        }
        docOutcomes.push(step.outcome);
        if (step.kind === 'open-failed') {
          branch.destroy();

          return makeResult('refused', dryRun, docOutcomes, {
            reason: 'open-failed',
            skippedCount: totalSkipped,
          });
        }
        totalSkipped += step.outcome.skippedCount;
        if (step.refused) {
          branch.destroy();

          return makeResult('refused', dryRun, docOutcomes, {
            reason: step.outcome.reason ?? step.outcome.status,
            skippedCount: totalSkipped,
          });
        }
        totalPreviewed += step.outcome.previewedCount;
      }

      if (totalPreviewed === 0) {
        branch.destroy();

        return makeResult('no-op', dryRun, docOutcomes, {
          skippedCount: totalSkipped,
        });
      }
      if (isGrantChanged()) {
        branch.destroy();

        return makeResult('refused', dryRun, docOutcomes, {
          reason: 'grant-changed',
          skippedCount: totalSkipped,
        });
      }

      const mergeResult = mergeBatch(branch);

      if (mergeResult.status !== 'merged') {
        branch.destroy();

        return makeResult('conflict', dryRun, docOutcomes, {
          reason: mergeResult.status,
          skippedCount: totalSkipped,
        });
      }
      if (dryRun) {
        branch.destroy();

        return makeResult('dry-run', true, docOutcomes, {
          previewedCount: totalPreviewed,
          skippedCount: totalSkipped,
        });
      }

      return makeResult('committed', false, docOutcomes, {
        committed: true,
        previewedCount: totalPreviewed,
        replacedCount: totalPreviewed,
        skippedCount: totalSkipped,
      });
    } catch (error) {
      branch.destroy();
      throw error;
    }
  }

  // Non-atomic mode: isolate each document in its own WorkspaceBranch.
  for (const docId of matchedDocIds) {
    assertNotAborted(options.signal);
    if (isGrantChanged()) {
      docOutcomes.push(
        makeDocOutcome(docId, 'refused', { reason: 'grant-changed' })
      );
      break;
    }
    const remainingBudget = globalLimit - totalPreviewed;

    if (remainingBudget <= 0) break;

    const branch = createWorkspaceBranch(workspace);

    try {
      const step = await openAndStageDoc(branch, docId, remainingBudget);

      if (step.kind === 'grant-changed') {
        branch.destroy();
        docOutcomes.push(
          makeDocOutcome(docId, 'refused', { reason: 'grant-changed' })
        );
        break;
      }
      if (step.kind === 'open-failed') {
        branch.destroy();
        docOutcomes.push(step.outcome);
        continue;
      }

      totalSkipped += step.outcome.skippedCount;
      if (step.refused || step.outcome.previewedCount === 0) {
        branch.destroy();
        docOutcomes.push(step.outcome);
        continue;
      }
      if (isGrantChanged()) {
        branch.destroy();
        docOutcomes.push(
          makeDocOutcome(docId, 'refused', {
            reason: 'grant-changed',
            skippedCount: step.outcome.skippedCount,
          })
        );
        break;
      }

      const mergeResult = mergeBatch(branch);

      if (dryRun || mergeResult.status !== 'merged') branch.destroy();
      if (mergeResult.status !== 'merged') {
        anyConflict = true;
        docOutcomes.push(
          makeDocOutcome(docId, 'conflict', {
            reason: mergeResult.status,
            skippedCount:
              step.outcome.skippedCount + step.outcome.previewedCount,
          })
        );
        continue;
      }

      totalPreviewed += step.outcome.previewedCount;
      if (!dryRun) totalReplaced += step.outcome.previewedCount;
      docOutcomes.push(step.outcome);
    } catch (error) {
      branch.destroy();
      throw error;
    }
  }

  const finalStatus = dryRun
    ? totalPreviewed > 0
      ? 'dry-run'
      : anyConflict
        ? 'conflict'
        : 'no-op'
    : totalReplaced > 0
      ? 'committed'
      : anyConflict
        ? 'conflict'
        : 'no-op';

  return makeResult(finalStatus, dryRun, docOutcomes, {
    committed: !dryRun && totalReplaced > 0,
    previewedCount: totalPreviewed,
    replacedCount: totalReplaced,
    skippedCount: totalSkipped,
  });
};
