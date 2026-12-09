import { createBranch, runWithInternalBranchMergePolicy } from '../core/branch';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { liftProjectedDocumentChange } from '../core/lens-change-lift';
import { getViewLensSession, isEditorLensView } from '../core/lens-host';
import {
  evaluateMutationBudget,
  tightestMutationBudget,
  validateMutationBudget,
} from '../core/mutation-budget';
import { EMPTY_RECORD_STORE } from '../core/record-store';
import { relocateTextQuoteAnchor } from '../core/text-quote-anchor';
import { createEditorViewRuntime } from '../editor-runtime-view';
import {
  type AnyEditor,
  type Descendant,
  type EditorDocumentValue,
  type EditorUpdateTransaction,
  type NamedRootKey,
  type Path,
  PathApi,
  RangeApi,
} from '../interfaces';
import {
  applySingleOp,
  type BlockTextMap,
  buildBlockTextMap,
  captureBlockAnchor,
  collectTopLevelBlocksInRange,
  findAllOccurrences,
  findElementByIdInRoot,
  readRootChildren,
  resolveOffsetToPoint,
  resolveViewTarget,
  type TextSpanSegment,
} from './patch-ops';
import { hashBlock, hashRootChildren } from './tokens';
import {
  ContextValidationError,
  type StructuralPatchConflict,
  type StructuralPatchOptions,
  type StructuralPatchResult,
  type StructuralPatchSet,
  type TextQuoteAnchor,
} from './types';

/**
 * Unified model-agnostic structural patch executor over one `Editor` or `#4` `EditorView`.
 *
 * - Executes inside a `#3` COW `branch()` and always validates write admission
 *   via `branch.merge({ dryRun: true })` (enforcing `#4` lens `readOnly`,
 *   `writable`, `canInsert`, `canRemove`, `admitWrite`, `prepareInsert`, and
 *   `text.mask` rules with zero existence oracle).
 * - Enforces `tightestMutationBudget(options.budget, patchSet.budget)` (`#37`)
 *   against the final admitted change after normalization and ID reminting.
 * - With `dryRun: true`, performs zero live mutations and returns projected
 *   preview metadata only. With `dryRun: false` (default), settles atomically
 *   through the exact same branch merge.
 */
export const applyStructuralPatch = (
  target: AnyEditor,
  patchSet: StructuralPatchSet,
  options?: StructuralPatchOptions
): StructuralPatchResult => {
  if (!patchSet || !Array.isArray(patchSet.ops)) {
    throw new ContextValidationError(
      'StructuralPatchSet must provide an ops array.'
    );
  }

  if (options?.budget) validateMutationBudget(options.budget);
  if (patchSet.budget) validateMutationBudget(patchSet.budget);
  const effectiveBudget = tightestMutationBudget(
    options?.budget,
    patchSet.budget
  );

  const workingView = resolveViewTarget(target, options);
  const { root } = patchSet;
  const beforeChildren = readRootChildren(workingView, root);
  const beforeRootHash = hashRootChildren(beforeChildren);
  const beforeDoc = workingView.read.value();

  if (
    patchSet.expectedRootHash !== undefined &&
    patchSet.expectedRootHash !== beforeRootHash
  ) {
    return Object.freeze({
      affectedAnchors: Object.freeze([]),
      affectedBlockIds: Object.freeze([]),
      applied: false,
      beforeRootHash,
      conflicts: Object.freeze([
        Object.freeze({
          actual: beforeRootHash,
          code: 'root-hash-mismatch' as const,
          expected: patchSet.expectedRootHash,
          message: 'Root hash did not match expectedRootHash.',
          opIndex: -1,
        }),
      ]),
      ok: false,
    });
  }

  const branch = createBranch(workingView);
  const conflicts: StructuralPatchConflict[] = [];
  const touchedBlockIds = new Set<string>();
  const touchedPaths: Array<{ path: Path; root?: NamedRootKey }> = [];

  try {
    const updatePolicy =
      options?.author !== undefined || options?.origin !== undefined
        ? {
            ...(options?.author !== undefined
              ? { author: options.author }
              : {}),
            ...(options?.origin !== undefined
              ? { origin: options.origin }
              : {}),
          }
        : undefined;

    const initialBlockHashes = new Map<string, string>();

    for (const op of patchSet.ops) {
      if (op.target.kind === 'block') {
        const opRoot = op.target.root ?? root;
        const key = `${opRoot ?? ''}\u0000${op.target.blockId}`;

        if (!initialBlockHashes.has(key)) {
          const hit = findElementByIdInRoot(branch, op.target.blockId, opRoot);

          if (hit) {
            initialBlockHashes.set(key, hashBlock(hit.node));
          }
        }
      }
    }

    const executeOps = (): void => {
      for (const [opIndex, op] of patchSet.ops.entries()) {
        const opRoot =
          op.target.kind === 'block'
            ? (op.target.root ?? root)
            : (op.target.anchor.root ?? root);
        const opScopedBranch =
          opRoot !== undefined
            ? createEditorViewRuntime(branch, { root: opRoot })
            : branch;

        const runSingleOpTx = (tx: EditorUpdateTransaction): void => {
          if (op.target.kind === 'block') {
            const hit = findElementByIdInRoot(
              branch,
              op.target.blockId,
              opRoot
            );

            if (!hit) {
              conflicts.push(
                Object.freeze({
                  blockId: op.target.blockId,
                  code: 'target-not-found' as const,
                  message: `Target block "${op.target.blockId}" was not found.`,
                  opIndex,
                })
              );

              return;
            }

            if (!patchSet.allowUncheckedHash && op.expectedHash === undefined) {
              conflicts.push(
                Object.freeze({
                  blockId: op.target.blockId,
                  code: 'invalid-patch' as const,
                  message: `Op ${opIndex} requires expectedHash on block target "${op.target.blockId}".`,
                  opIndex,
                })
              );

              return;
            }

            const actualHash = hashBlock(hit.node);
            const initialHash = initialBlockHashes.get(
              `${opRoot ?? ''}\u0000${op.target.blockId}`
            );

            if (
              op.expectedHash !== undefined &&
              actualHash !== op.expectedHash &&
              initialHash !== op.expectedHash
            ) {
              conflicts.push(
                Object.freeze({
                  actual: actualHash,
                  blockId: op.target.blockId,
                  code: 'hash-mismatch' as const,
                  expected: op.expectedHash,
                  message: `Block "${op.target.blockId}" hash mismatch.`,
                  opIndex,
                })
              );

              return;
            }

            applySingleOp(
              branch,
              tx,
              op,
              opIndex,
              hit.node,
              hit.path,
              hit.root,
              null,
              conflicts,
              touchedBlockIds,
              touchedPaths
            );
          } else {
            // Require strict root agreement between anchor.root and patchSet.root so a
            // rootless main-root anchor can never verify main and mutate a named root.
            if (op.target.anchor.root !== opRoot) {
              conflicts.push(
                Object.freeze({
                  code: 'target-not-found' as const,
                  message: `Anchor target root does not match patch root "${String(opRoot ?? 'main')}".`,
                  opIndex,
                })
              );

              return;
            }

            const relocated = relocateTextQuoteAnchor(
              opScopedBranch,
              op.target.anchor,
              {
                maxErrorRatio:
                  op.target.allowFuzzy === true ? op.target.maxErrorRatio : 0,
              }
            );

            if (relocated.status === 'orphaned') {
              conflicts.push(
                Object.freeze({
                  code: 'anchor-orphaned' as const,
                  message: `Anchor target at op ${opIndex} could not be relocated.`,
                  opIndex,
                })
              );

              return;
            }

            if (relocated.range.anchor.root !== opRoot) {
              conflicts.push(
                Object.freeze({
                  code: 'target-not-found' as const,
                  message: `Relocated anchor root does not match target root "${String(opRoot ?? 'main')}".`,
                  opIndex,
                })
              );

              return;
            }

            const blocks = collectTopLevelBlocksInRange(
              branch,
              relocated.range
            );

            if (blocks.length === 0) {
              conflicts.push(
                Object.freeze({
                  code: 'target-not-found' as const,
                  message: `Anchor target at op ${opIndex} resolved to no block.`,
                  opIndex,
                })
              );

              return;
            }

            if (op.op !== 'replace_text' && blocks.length > 1) {
              conflicts.push(
                Object.freeze({
                  code: 'invalid-patch' as const,
                  message: `Block-level op "${op.op}" cannot target a multi-block anchor.`,
                  opIndex,
                })
              );

              return;
            }

            if (blocks.length === 1) {
              const single = blocks[0];

              if (!single) return;
              if (
                !patchSet.allowUncheckedHash &&
                op.expectedHash === undefined
              ) {
                conflicts.push(
                  Object.freeze({
                    ...(single.blockId ? { blockId: single.blockId } : {}),
                    code: 'invalid-patch' as const,
                    message: `Op ${opIndex} requires expectedHash on anchor target.`,
                    opIndex,
                  })
                );

                return;
              }

              const actualHash = hashBlock(single.node);

              if (
                op.expectedHash !== undefined &&
                actualHash !== op.expectedHash
              ) {
                conflicts.push(
                  Object.freeze({
                    actual: actualHash,
                    ...(single.blockId ? { blockId: single.blockId } : {}),
                    code: 'hash-mismatch' as const,
                    expected: op.expectedHash,
                    message: 'Anchor target block hash mismatch.',
                    opIndex,
                  })
                );

                return;
              }

              applySingleOp(
                branch,
                tx,
                op,
                opIndex,
                single.node,
                single.path,
                opRoot,
                relocated.range,
                conflicts,
                touchedBlockIds,
                touchedPaths
              );
            } else if (op.op === 'replace_text') {
              const expectedMap = op.expectedBlockHashes;

              if (!patchSet.allowUncheckedHash && !expectedMap) {
                conflicts.push(
                  Object.freeze({
                    code: 'invalid-patch' as const,
                    message:
                      'Multi-block anchor replace_text requires expectedBlockHashes.',
                    opIndex,
                  })
                );

                return;
              }

              if (expectedMap) {
                for (const blk of blocks) {
                  const actualHash = hashBlock(blk.node);
                  const expected = blk.blockId
                    ? expectedMap[blk.blockId]
                    : undefined;

                  if (!expected || expected !== actualHash) {
                    conflicts.push(
                      Object.freeze({
                        actual: actualHash,
                        ...(blk.blockId ? { blockId: blk.blockId } : {}),
                        code: 'hash-mismatch' as const,
                        ...(expected ? { expected } : {}),
                        message:
                          'Multi-block anchor precondition hash mismatch.',
                        opIndex,
                      })
                    );

                    return;
                  }
                }
              }

              if (op.oldText.length === 0) {
                conflicts.push(
                  Object.freeze({
                    code: 'invalid-patch' as const,
                    message: 'replace_text oldText must be non-empty.',
                    opIndex,
                  })
                );

                return;
              }

              // Build combined text across the anchor's spanned blocks so exact matching,
              // occurrence disambiguation, and void guards match single-block semantics.
              const segments: TextSpanSegment[] = [];
              const voidOffsets: number[] = [];
              const parts: string[] = [];
              let cursor = 0;

              for (const [bi, blk] of blocks.entries()) {
                if (bi > 0) {
                  parts.push('\n');
                  cursor += 1;
                }
                const blkMap = buildBlockTextMap(branch, blk.node, blk.path);

                for (const seg of blkMap.segments) {
                  segments.push({
                    end: seg.end + cursor,
                    path: seg.path,
                    start: seg.start + cursor,
                    text: seg.text,
                  });
                }
                for (const v of blkMap.voidOffsets) {
                  voidOffsets.push(v + cursor);
                }
                parts.push(blkMap.text);
                cursor += blkMap.text.length;
              }

              const combinedMap: BlockTextMap = {
                hasVoid: voidOffsets.length > 0,
                segments,
                text: parts.join(''),
                voidOffsets,
              };
              const [aStart, aEnd] = RangeApi.edges(relocated.range);
              let startBound = 0;
              let endBound = combinedMap.text.length;

              for (const seg of combinedMap.segments) {
                if (PathApi.equals(seg.path, aStart.path)) {
                  startBound = seg.start + aStart.offset;
                }
                if (PathApi.equals(seg.path, aEnd.path)) {
                  endBound = seg.start + aEnd.offset;
                }
              }

              const occurrences = findAllOccurrences(
                combinedMap.text,
                op.oldText,
                startBound,
                endBound
              );

              if (occurrences.length === 0) {
                conflicts.push(
                  Object.freeze({
                    code: 'text-not-found' as const,
                    message: `Text "${op.oldText.slice(0, 40)}" not found in anchor range.`,
                    opIndex,
                  })
                );

                return;
              }

              if (occurrences.length > 1 && op.occurrence === undefined) {
                conflicts.push(
                  Object.freeze({
                    code: 'text-ambiguous' as const,
                    message: `Text matched ${occurrences.length} times; specify occurrence index.`,
                    opIndex,
                  })
                );

                return;
              }

              const chosenIndex = op.occurrence ?? 0;

              if (
                !Number.isInteger(chosenIndex) ||
                chosenIndex < 0 ||
                chosenIndex >= occurrences.length
              ) {
                conflicts.push(
                  Object.freeze({
                    code: 'text-not-found' as const,
                    message: `Occurrence ${String(chosenIndex)} out of range (found ${occurrences.length}).`,
                    opIndex,
                  })
                );

                return;
              }

              const matchStart = occurrences[chosenIndex];

              if (matchStart === undefined) return;
              const matchEnd = matchStart + op.oldText.length;

              for (const voidOff of combinedMap.voidOffsets) {
                if (voidOff >= matchStart && voidOff < matchEnd) {
                  conflicts.push(
                    Object.freeze({
                      code: 'invalid-patch' as const,
                      message:
                        'replace_text cannot span across a void element.',
                      opIndex,
                    })
                  );

                  return;
                }
              }

              const startPt = resolveOffsetToPoint(
                combinedMap,
                matchStart,
                'start',
                opRoot
              );
              const endPt = resolveOffsetToPoint(
                combinedMap,
                matchEnd,
                'end',
                opRoot
              );

              if (!startPt || !endPt) {
                conflicts.push(
                  Object.freeze({
                    code: 'text-not-found' as const,
                    message: 'Could not map matched text span to editor range.',
                    opIndex,
                  })
                );

                return;
              }

              tx.text.delete({ at: { anchor: startPt, focus: endPt } });
              tx.text.insert(op.newText, { at: startPt });
              for (const blk of blocks) {
                if (blk.blockId) touchedBlockIds.add(blk.blockId);
              }
              touchedPaths.push({
                path: [startPt.path[0] ?? 0],
                ...(opRoot !== undefined ? { root: opRoot } : {}),
              });
            }
          }
        };

        if (updatePolicy) {
          opScopedBranch.update(updatePolicy, runSingleOpTx);
        } else {
          opScopedBranch.update(runSingleOpTx);
        }

        if (conflicts.length > 0) break;
      }
    };

    try {
      executeOps();
    } catch (error) {
      conflicts.push(
        Object.freeze({
          code: 'schema-violation' as const,
          message:
            error instanceof Error
              ? error.message
              : 'Patch operation violated editor schema.',
          opIndex: 0,
        })
      );
    }

    if (conflicts.length > 0) {
      return Object.freeze({
        affectedAnchors: Object.freeze([]),
        affectedBlockIds: Object.freeze([]),
        applied: false,
        beforeRootHash,
        conflicts: Object.freeze(conflicts),
        ok: false,
      });
    }

    const dryMerge = branch.merge({ dryRun: true });

    if (dryMerge.status === 'blocked') {
      const code =
        dryMerge.reason === 'write-policy' || dryMerge.reason === 'read-only'
          ? ('lens-blocked' as const)
          : ('schema-violation' as const);

      return Object.freeze({
        affectedAnchors: Object.freeze([]),
        affectedBlockIds: Object.freeze([]),
        applied: false,
        beforeRootHash,
        conflicts: Object.freeze([
          Object.freeze({
            code,
            message: dryMerge.message,
            opIndex: 0,
          }),
        ]),
        ok: false,
      });
    }

    if (dryMerge.status === 'conflict') {
      return Object.freeze({
        affectedAnchors: Object.freeze([]),
        affectedBlockIds: Object.freeze([]),
        applied: false,
        beforeRootHash,
        conflicts: Object.freeze([
          Object.freeze({
            code: 'hash-mismatch' as const,
            message: 'Concurrent edit conflicted with structural patch.',
            opIndex: 0,
          }),
        ]),
        ok: false,
      });
    }

    const admittedChange =
      dryMerge.status === 'merged' ? dryMerge.change : branch.diff().change;
    const isLens = isEditorLensView(workingView);
    let budgetChange = admittedChange;
    let previewDocument: EditorDocumentValue = isLens
      ? branch.read.value()
      : dryMerge.status === 'merged'
        ? dryMerge.document
        : branch.read.value();

    // Lift through the lens session so prepareInsert expansions and hidden-ID reminting
    // are accounted for in both the #37 MutationBudget and the projected dry-run preview.
    if (isLens && admittedChange && !admittedChange.empty) {
      const lensSession = getViewLensSession(workingView);

      if (lensSession) {
        const owner = getEditorRuntimeOwner(workingView);
        const canonicalBase = owner.read.value();
        const lifted = liftProjectedDocumentChange(
          owner,
          lensSession,
          canonicalBase,
          EMPTY_RECORD_STORE,
          admittedChange
        );

        budgetChange = lifted;
        if (!lifted.empty) {
          const postCanonical = lifted.apply(canonicalBase);

          previewDocument = lensSession.project(
            postCanonical,
            EMPTY_RECORD_STORE,
            'stored'
          ).document;
        }
      }
    }

    let budgetResult = undefined;

    if (effectiveBudget && budgetChange) {
      budgetResult = evaluateMutationBudget(budgetChange, effectiveBudget, {
        after: previewDocument,
        before: beforeDoc,
        schema: workingView.read.schema,
      });

      if (!budgetResult.ok) {
        return Object.freeze({
          affectedAnchors: Object.freeze([]),
          affectedBlockIds: Object.freeze([]),
          applied: false,
          beforeRootHash,
          budget: budgetResult,
          conflicts: Object.freeze([
            Object.freeze({
              code: 'budget-exceeded' as const,
              message: `Mutation budget exceeded (${budgetResult.exceeded}: ${budgetResult.usage[budgetResult.exceeded]} > ${budgetResult.limit}).`,
              opIndex: 0,
            }),
          ]),
          ok: false,
        });
      }
    }

    const previewChildren =
      root === undefined
        ? (previewDocument.children as readonly Descendant[])
        : ((previewDocument.roots && Object.hasOwn(previewDocument.roots, root)
            ? previewDocument.roots[root]
            : undefined) ?? ([] as readonly Descendant[]));
    const afterRootHash = hashRootChildren(previewChildren);
    const affectedAnchors: TextQuoteAnchor[] = [];
    const seenAnchorPaths = new Set<string>();

    // Resolve final post-patch paths from touchedBlockIds first so multi-op
    // insertions/deletions never shift captured anchors onto sibling blocks.
    for (const blockId of touchedBlockIds) {
      const entry = branch.read.nodes.byId(blockId);

      if (!entry) continue;
      const key = `${entry.root ?? ''}:${entry.path.join(',')}`;

      if (seenAnchorPaths.has(key)) continue;
      seenAnchorPaths.add(key);
      const anchor = captureBlockAnchor(branch, entry.path, entry.root);

      if (anchor) affectedAnchors.push(anchor);
    }

    if (affectedAnchors.length === 0) {
      for (const item of touchedPaths) {
        const key = `${item.root ?? ''}:${item.path.join(',')}`;

        if (seenAnchorPaths.has(key)) continue;
        seenAnchorPaths.add(key);
        const anchor = captureBlockAnchor(branch, item.path, item.root);

        if (anchor) affectedAnchors.push(anchor);
      }
    }

    if (options?.dryRun) {
      return Object.freeze({
        affectedAnchors: Object.freeze(affectedAnchors),
        affectedBlockIds: Object.freeze([...touchedBlockIds]),
        afterRootHash,
        applied: false,
        beforeRootHash,
        ...(budgetResult ? { budget: budgetResult } : {}),
        ...(!isLens && admittedChange ? { change: admittedChange } : {}),
        conflicts: Object.freeze([]),
        ok: true,
        previewDocument,
      });
    }

    const liveMerge = updatePolicy
      ? runWithInternalBranchMergePolicy(
          getEditorRuntimeOwner(workingView),
          updatePolicy,
          () => branch.merge()
        )
      : branch.merge();

    if (liveMerge.status === 'blocked') {
      return Object.freeze({
        affectedAnchors: Object.freeze([]),
        affectedBlockIds: Object.freeze([]),
        applied: false,
        beforeRootHash,
        conflicts: Object.freeze([
          Object.freeze({
            code:
              liveMerge.reason === 'write-policy' ||
              liveMerge.reason === 'read-only'
                ? ('lens-blocked' as const)
                : ('schema-violation' as const),
            message: liveMerge.message,
            opIndex: 0,
          }),
        ]),
        ok: false,
      });
    }

    if (liveMerge.status === 'conflict') {
      return Object.freeze({
        affectedAnchors: Object.freeze([]),
        affectedBlockIds: Object.freeze([]),
        applied: false,
        beforeRootHash,
        conflicts: Object.freeze([
          Object.freeze({
            code: 'hash-mismatch' as const,
            message: 'Concurrent edit conflicted during live commit.',
            opIndex: 0,
          }),
        ]),
        ok: false,
      });
    }

    const finalChildren = readRootChildren(workingView, root);
    const finalRootHash = hashRootChildren(finalChildren);

    return Object.freeze({
      affectedAnchors: Object.freeze(affectedAnchors),
      affectedBlockIds: Object.freeze([...touchedBlockIds]),
      afterRootHash: finalRootHash,
      applied: true,
      beforeRootHash,
      ...(budgetResult ? { budget: budgetResult } : {}),
      ...(!isLens && liveMerge.status === 'merged'
        ? { change: liveMerge.change }
        : {}),
      conflicts: Object.freeze([]),
      ok: true,
      previewDocument: workingView.read.value(),
    });
  } finally {
    branch.destroy();
  }
};
