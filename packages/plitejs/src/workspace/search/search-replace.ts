import {
  hasAuthoredRuntime,
  isAuthoredPreview,
} from '../../core/authored-runtime';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import { hasNonWritableAt } from '../../core/non-writable';
import { withEditorUpdateRootScope } from '../../core/public-state';
import { createEditorViewRuntime } from '../../editor-runtime-view';
import type { Editor, EditorLens, Range, RootKey } from '../../index';
import { ElementApi, PathApi } from '../../index';
import { MAIN_ROOT_KEY } from '../../internal/root-location';
import {
  applyPreserveCase,
  compileSearchQuery,
  createSearchCursor,
  expandCaptureTemplate,
  getCompiledQueryInternal,
  isRangeContentAndNonVoid,
  isValidRangeInChildren,
  isWholeWordMatch,
  matchNodes,
  resolveRangeRunMatch,
  toStickyRegExp,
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
  type WorkspaceReplaceOptions,
  type WorkspaceReplaceResult,
  type WorkspaceReplaceSpec,
  type WorkspaceSearchHit,
  type WorkspaceSearchQuery,
} from './search-types';

let replaceTxCounter = 0;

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
    return {
      outcome: Object.freeze({
        docId,
        previewedCount: 0,
        reason: hasAuthoredRuntime(stagedEditor)
          ? 'read-only'
          : 'authored-not-installed',
        replacedCount: 0,
        skippedCount: 0,
        status: hasAuthoredRuntime(stagedEditor) ? 'read-only' : 'refused',
      }),
      refused: true,
    };
  }

  let writeTarget: Editor = stagedEditor;

  if (effectiveLens) {
    writeTarget = createEditorViewRuntime(stagedEditor, {
      ...(options.intent === 'propose'
        ? {
            authored: { intent: 'propose' as const },
            ...(options.authorId !== undefined
              ? { authorId: options.authorId }
              : {}),
          }
        : {}),
      lens: effectiveLens,
    });
  } else if (options.intent === 'propose') {
    writeTarget = createEditorViewRuntime(stagedEditor, {
      authored: { intent: 'propose' },
      ...(options.authorId !== undefined ? { authorId: options.authorId } : {}),
    });
  }

  if (writeTarget.read.view.isReadOnly()) {
    return {
      outcome: Object.freeze({
        docId,
        previewedCount: 0,
        reason: 'read-only',
        replacedCount: 0,
        skippedCount: 0,
        status: 'read-only',
      }),
      refused: true,
    };
  }

  const limitPerDoc = Math.min(
    remainingGlobalBudget,
    options.limitPerDoc ?? Number.POSITIVE_INFINITY
  );

  if (spec.kind === 'text') {
    const compiled = compileSearchQuery(spec.query, spec.options);
    const internal = getCompiledQueryInternal(compiled);
    const stickyRegexp =
      spec.expandCaptures &&
      spec.options?.regexp &&
      internal.captureSource !== null &&
      internal.captureFlags !== null
        ? toStickyRegExp(internal.captureSource, internal.captureFlags)
        : null;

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
      const hit: WorkspaceSearchHit = {
        ...(match.blockId !== undefined ? { blockId: match.blockId } : {}),
        blockIndex: match.blockIndex,
        docId,
        kind: 'text',
        range: match.range,
        ...(match.root !== undefined ? { root: match.root } : {}),
        textMatch: match,
      };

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

      if (!isValidRangeInChildren(rootChildren, match.range)) {
        skippedCount += 1;
        continue;
      }

      const nonWritable = withEditorUpdateRootScope(writeTarget, rootKey, () =>
        hasNonWritableAt(writeTarget, match.range)
      );

      if (nonWritable) {
        skippedCount += 1;
        hitDenied = true;
        continue;
      }

      const contentSafe = withEditorUpdateRootScope(writeTarget, rootKey, () =>
        isRangeContentAndNonVoid(
          rootChildren,
          match.range,
          (node) => writeTarget.read.nodes.isContent(node),
          (node) =>
            ElementApi.isElement(node) && writeTarget.read.schema.isVoid(node)
        )
      );

      if (!contentSafe) {
        skippedCount += 1;
        continue;
      }

      let resolvedText: string | null;

      if (typeof spec.replacement === 'function') {
        resolvedText = spec.replacement(hit);
      } else {
        const runMatch = withEditorUpdateRootScope(writeTarget, rootKey, () =>
          resolveRangeRunMatch(
            writeTarget.read.schema,
            rootChildren,
            match.range
          )
        );

        if (!runMatch) {
          skippedCount += 1;
          continue;
        }

        let nextText = spec.replacement;
        let hasDynamicCapture = false;

        if (spec.expandCaptures && spec.options?.regexp && stickyRegexp) {
          stickyRegexp.lastIndex = runMatch.runStart;
          const exec = stickyRegexp.exec(runMatch.runText);
          const expectedLength = runMatch.runEnd - runMatch.runStart;

          if (
            !exec ||
            exec.index !== runMatch.runStart ||
            exec[0].length !== expectedLength ||
            (spec.options?.wholeWord &&
              !isWholeWordMatch(
                runMatch.runText,
                runMatch.runStart,
                runMatch.runEnd
              ))
          ) {
            skippedCount += 1;
            continue;
          }
          const expanded = expandCaptureTemplate(
            spec.replacement,
            exec[0] ?? '',
            exec.slice(1),
            exec.groups
          );

          ({ hasDynamicCapture, text: nextText } = expanded);
        }

        if (spec.preserveCase && !hasDynamicCapture) {
          nextText = applyPreserveCase(runMatch.matchedText, nextText);
        }

        resolvedText = nextText;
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
        outcome: Object.freeze({
          docId,
          previewedCount: 0,
          reason: 'write-guard-refused',
          replacedCount: 0,
          skippedCount,
          status: 'refused',
        }),
        refused: true,
      };
    }

    if (plannedCount === 0) {
      return {
        outcome: Object.freeze({
          docId,
          previewedCount: 0,
          replacedCount: 0,
          skippedCount,
          status: 'skipped',
        }),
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
              if (edit.text.length === 0) {
                tx.text.delete({ at: edit.range });
              } else {
                tx.text.insert(edit.text, { at: edit.range });
              }
            });
            mutatedCount += 1;
          }
        }
      });
    } catch (error) {
      const classified = isLensOrReadOnlyError(error);

      return {
        outcome: Object.freeze({
          docId,
          previewedCount: 0,
          reason: error instanceof Error ? error.message : String(error),
          replacedCount: 0,
          skippedCount: skippedCount + plannedCount,
          status: classified ?? 'refused',
        }),
        refused: true,
      };
    }

    return {
      outcome: Object.freeze({
        docId,
        previewedCount: mutatedCount,
        replacedCount: options.dryRun ? 0 : mutatedCount,
        skippedCount,
        status: options.dryRun ? 'dry-run' : 'applied',
      }),
      refused: false,
    };
  }

  // Structural pattern replace: declarative edits validated before post-order NodeKey-resolved mutation.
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
      outcome: Object.freeze({
        docId,
        previewedCount: 0,
        reason: 'write-guard-refused',
        replacedCount: 0,
        skippedCount,
        status: 'refused',
      }),
      refused: true,
    };
  }

  if (hasOverlappingStructuralPaths(plannedEdits)) {
    return {
      outcome: Object.freeze({
        docId,
        previewedCount: 0,
        reason: 'overlapping-structural-edits',
        replacedCount: 0,
        skippedCount: skippedCount + plannedEdits.length,
        status: 'refused',
      }),
      refused: true,
    };
  }

  if (plannedEdits.length === 0) {
    return {
      outcome: Object.freeze({
        docId,
        previewedCount: 0,
        replacedCount: 0,
        skippedCount,
        status: 'skipped',
      }),
      refused: false,
    };
  }

  // Sort deepest-first, reverse sibling order so earlier edits never invalidate later NodeKeys/paths.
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
          const at =
            item.root === MAIN_ROOT_KEY
              ? currentPath
              : { offset: 0, path: currentPath, root: item.root };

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
              void at;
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
    const classified = isLensOrReadOnlyError(error);

    return {
      outcome: Object.freeze({
        docId,
        previewedCount: 0,
        reason: error instanceof Error ? error.message : String(error),
        replacedCount: 0,
        skippedCount: skippedCount + orderedEdits.length,
        status: classified ?? 'refused',
      }),
      refused: true,
    };
  }

  return {
    outcome: Object.freeze({
      docId,
      previewedCount: mutatedCount,
      replacedCount: options.dryRun ? 0 : mutatedCount,
      skippedCount,
      status: options.dryRun ? 'dry-run' : 'applied',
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

  if (spec.kind === 'text' && spec.query.length === 0) {
    return Object.freeze({
      committed: false,
      docs: Object.freeze([]),
      dryRun: Boolean(options.dryRun),
      previewedCount: 0,
      replacedCount: 0,
      skippedCount: 0,
      status: 'no-op',
    });
  }

  const atomic = options.atomic !== false;
  const dryRun = Boolean(options.dryRun);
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

  // Find touched doc IDs authoritatively first (respecting lens, where, docIds) so untouched docs are never opened.
  const matchedDocIds: DocId[] = [];
  const seenDocs = new Set<DocId>();

  for await (const hit of searchWorkspace(workspace, searchQuery, {
    docIds: options.docIds,
    lens: options.lens,
    signal: options.signal,
    where: options.where,
  })) {
    if (isGrantChanged()) {
      return Object.freeze({
        committed: false,
        docs: Object.freeze([]),
        dryRun,
        previewedCount: 0,
        reason: 'grant-changed',
        replacedCount: 0,
        skippedCount: 0,
        status: 'refused',
      });
    }
    if (!seenDocs.has(hit.docId)) {
      seenDocs.add(hit.docId);
      matchedDocIds.push(hit.docId);
      if (matchedDocIds.length > maxDocs) {
        return Object.freeze({
          committed: false,
          docs: Object.freeze([]),
          dryRun,
          previewedCount: 0,
          reason: `max-docs-exceeded:${maxDocs}`,
          replacedCount: 0,
          skippedCount: 0,
          status: 'refused',
        });
      }
    }
  }

  if (isGrantChanged()) {
    return Object.freeze({
      committed: false,
      docs: Object.freeze([]),
      dryRun,
      previewedCount: 0,
      reason: 'grant-changed',
      replacedCount: 0,
      skippedCount: 0,
      status: 'refused',
    });
  }

  if (matchedDocIds.length === 0) {
    return Object.freeze({
      committed: false,
      docs: Object.freeze([]),
      dryRun,
      previewedCount: 0,
      replacedCount: 0,
      skippedCount: 0,
      status: 'no-op',
    });
  }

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

  if (atomic) {
    const branch = createWorkspaceBranch(workspace);
    const docOutcomes: WorkspaceReplaceDocOutcome[] = [];
    let totalPreviewed = 0;
    let totalSkipped = 0;

    try {
      for (const docId of matchedDocIds) {
        assertNotAborted(options.signal);
        if (isGrantChanged()) {
          branch.destroy();

          return Object.freeze({
            committed: false,
            docs: Object.freeze(docOutcomes),
            dryRun,
            previewedCount: 0,
            reason: 'grant-changed',
            replacedCount: 0,
            skippedCount: totalSkipped,
            status: 'refused',
          });
        }
        const remainingBudget = globalLimit - totalPreviewed;

        if (remainingBudget <= 0) break;

        let stagedDoc: StagedDoc<TEditor>;

        try {
          stagedDoc = await branch.open(docId);
        } catch (error) {
          docOutcomes.push(
            Object.freeze({
              docId,
              previewedCount: 0,
              reason: error instanceof Error ? error.message : String(error),
              replacedCount: 0,
              skippedCount: 0,
              status: 'refused',
            })
          );
          branch.destroy();

          return Object.freeze({
            committed: false,
            docs: Object.freeze(docOutcomes),
            dryRun,
            previewedCount: 0,
            reason: 'open-failed',
            replacedCount: 0,
            skippedCount: totalSkipped,
            status: 'refused',
          });
        }

        if (isGrantChanged()) {
          branch.destroy();

          return Object.freeze({
            committed: false,
            docs: Object.freeze(docOutcomes),
            dryRun,
            previewedCount: 0,
            reason: 'grant-changed',
            replacedCount: 0,
            skippedCount: totalSkipped,
            status: 'refused',
          });
        }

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

        docOutcomes.push(staged.outcome);
        totalSkipped += staged.outcome.skippedCount;

        if (staged.refused) {
          branch.destroy();

          return Object.freeze({
            committed: false,
            docs: Object.freeze(docOutcomes),
            dryRun,
            previewedCount: 0,
            reason: staged.outcome.reason ?? staged.outcome.status,
            replacedCount: 0,
            skippedCount: totalSkipped,
            status: 'refused',
          });
        }

        totalPreviewed += staged.outcome.previewedCount;
      }

      if (totalPreviewed === 0) {
        branch.destroy();

        return Object.freeze({
          committed: false,
          docs: Object.freeze(docOutcomes),
          dryRun,
          previewedCount: 0,
          replacedCount: 0,
          skippedCount: totalSkipped,
          status: 'no-op',
        });
      }

      if (isGrantChanged()) {
        branch.destroy();

        return Object.freeze({
          committed: false,
          docs: Object.freeze(docOutcomes),
          dryRun,
          previewedCount: 0,
          reason: 'grant-changed',
          replacedCount: 0,
          skippedCount: totalSkipped,
          status: 'refused',
        });
      }

      const mergeResult = mergeBatch(branch);

      if (dryRun) {
        branch.destroy();
        if (mergeResult.status !== 'merged') {
          return Object.freeze({
            committed: false,
            docs: Object.freeze(docOutcomes),
            dryRun: true,
            previewedCount: 0,
            reason: mergeResult.status,
            replacedCount: 0,
            skippedCount: totalSkipped,
            status: 'conflict',
          });
        }

        return Object.freeze({
          committed: false,
          docs: Object.freeze(docOutcomes),
          dryRun: true,
          previewedCount: totalPreviewed,
          replacedCount: 0,
          skippedCount: totalSkipped,
          status: 'dry-run',
        });
      }

      if (mergeResult.status !== 'merged') {
        branch.destroy();

        return Object.freeze({
          committed: false,
          docs: Object.freeze(docOutcomes),
          dryRun: false,
          previewedCount: 0,
          reason: mergeResult.status,
          replacedCount: 0,
          skippedCount: totalSkipped,
          status: 'conflict',
        });
      }

      return Object.freeze({
        committed: true,
        docs: Object.freeze(docOutcomes),
        dryRun: false,
        previewedCount: totalPreviewed,
        replacedCount: totalPreviewed,
        skippedCount: totalSkipped,
        status: 'committed',
      });
    } catch (error) {
      branch.destroy();
      throw error;
    }
  }

  // Non-atomic mode: isolate each document in its own WorkspaceBranch so one refusal/conflict never rolls back others.
  const docOutcomes: WorkspaceReplaceDocOutcome[] = [];
  let totalPreviewed = 0;
  let totalReplaced = 0;
  let totalSkipped = 0;
  let anyConflict = false;

  for (const docId of matchedDocIds) {
    assertNotAborted(options.signal);
    if (isGrantChanged()) {
      docOutcomes.push(
        Object.freeze({
          docId,
          previewedCount: 0,
          reason: 'grant-changed',
          replacedCount: 0,
          skippedCount: 0,
          status: 'refused',
        })
      );
      break;
    }
    const remainingBudget = globalLimit - totalPreviewed;

    if (remainingBudget <= 0) break;

    const branch = createWorkspaceBranch(workspace);

    try {
      let stagedDoc: StagedDoc<TEditor>;

      try {
        stagedDoc = await branch.open(docId);
      } catch (error) {
        branch.destroy();
        docOutcomes.push(
          Object.freeze({
            docId,
            previewedCount: 0,
            reason: error instanceof Error ? error.message : String(error),
            replacedCount: 0,
            skippedCount: 0,
            status: 'refused',
          })
        );
        continue;
      }

      if (isGrantChanged()) {
        branch.destroy();
        docOutcomes.push(
          Object.freeze({
            docId,
            previewedCount: 0,
            reason: 'grant-changed',
            replacedCount: 0,
            skippedCount: 0,
            status: 'refused',
          })
        );
        break;
      }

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

      totalSkipped += staged.outcome.skippedCount;

      if (staged.refused || staged.outcome.previewedCount === 0) {
        branch.destroy();
        docOutcomes.push(staged.outcome);
        continue;
      }

      if (isGrantChanged()) {
        branch.destroy();
        docOutcomes.push(
          Object.freeze({
            docId,
            previewedCount: 0,
            reason: 'grant-changed',
            replacedCount: 0,
            skippedCount: staged.outcome.skippedCount,
            status: 'refused',
          })
        );
        break;
      }

      const mergeResult = mergeBatch(branch);

      if (dryRun) {
        branch.destroy();
      }
      if (mergeResult.status !== 'merged') {
        if (!dryRun) branch.destroy();
        anyConflict = true;
        docOutcomes.push(
          Object.freeze({
            docId,
            previewedCount: 0,
            reason: mergeResult.status,
            replacedCount: 0,
            skippedCount:
              staged.outcome.skippedCount + staged.outcome.previewedCount,
            status: 'conflict',
          })
        );
        continue;
      }

      totalPreviewed += staged.outcome.previewedCount;
      if (!dryRun) totalReplaced += staged.outcome.previewedCount;
      docOutcomes.push(staged.outcome);
    } catch (error) {
      branch.destroy();
      throw error;
    }
  }

  return Object.freeze({
    committed: !dryRun && totalReplaced > 0,
    docs: Object.freeze(docOutcomes),
    dryRun,
    previewedCount: totalPreviewed,
    replacedCount: totalReplaced,
    skippedCount: totalSkipped,
    status: dryRun
      ? totalPreviewed > 0
        ? 'dry-run'
        : anyConflict
          ? 'conflict'
          : 'no-op'
      : totalReplaced > 0
        ? 'committed'
        : anyConflict
          ? 'conflict'
          : 'no-op',
  });
};
