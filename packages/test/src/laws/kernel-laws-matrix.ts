import {
  childrenGet,
  createEditor,
  Delete,
  type Editor,
  hasHistory,
  InsertText,
  type Selection,
  selectionGet,
  selectionSet,
} from 'platejs';

import {
  applyAction,
  type BlockPrototype,
  canonicalDoc,
  checkReopen,
  collectAuthoredChangeIds,
  collectLeaves,
  decideAllSuggestions,
  extractFlatText,
  invokeUndo,
  type LawRunContext,
  makePoint,
  makeRange,
  type NodeRec,
} from './kernel-laws-helpers';
import type { KernelLawActionKind } from './types';

function createKitEditor(
  ctx: LawRunContext,
  doc: readonly NodeRec[],
  plugins = ctx.plugins
): Editor {
  return createEditor({
    initialValue: structuredClone(doc) as any,
    plugins: plugins as any,
    ...(ctx.options.schema ? { schema: ctx.options.schema } : {}),
  });
}

function checkWholeDocDeleteSlice(
  ctx: LawRunContext,
  first: BlockPrototype,
  second: BlockPrototype,
  doc: readonly NodeRec[],
  sliceSel: Selection
): void {
  const sliceEd = createKitEditor(ctx, doc);
  const t0 = performance.now();
  const sliceRes = applyAction(sliceEd, 'deleteSlice', sliceSel);
  const elapsed = performance.now() - t0;
  if (ctx.enabledLaws.has('LAW-TERMINATION')) {
    ctx.recordCheck('LAW-TERMINATION');
    if (elapsed > ctx.maxOpDurationMs) {
      ctx.reportViolation({
        action: 'deleteSlice',
        detail: `Whole-doc deleteSlice on ${first.label}+${second.label} took ${elapsed.toFixed(1)}ms.`,
        initialDocument: doc,
        law: 'LAW-TERMINATION',
        selection: sliceSel,
        signature: `slow-deleteSlice:${first.label}+${second.label}`,
      });
    }
  }
  if (sliceRes.ok && ctx.enabledLaws.has('LAW-REOPEN')) {
    ctx.recordCheck('LAW-REOPEN');
    const reopen = checkReopen(
      childrenGet(sliceEd),
      ctx.plugins,
      ctx.options.schema
    );
    if (!reopen.ok) {
      ctx.reportViolation({
        action: 'deleteSlice',
        detail: `Save->Reopen failed after whole-doc deleteSlice on ${first.label}+${second.label}: ${reopen.error}`,
        initialDocument: doc,
        law: 'LAW-REOPEN',
        selection: sliceSel,
        signature: `reopen-deleteSlice:${first.label}+${second.label}`,
      });
    }
  }
}

function checkSuggestingAndSameIntentBreak(
  ctx: LawRunContext,
  first: BlockPrototype,
  second: BlockPrototype,
  doc: readonly NodeRec[],
  selLabel: string,
  sel: Selection,
  action: KernelLawActionKind,
  beforeCanonical: string,
  afterCanonical: string
): void {
  const createSuggesting = ctx.options.createSuggestingPlugins;
  if (!createSuggesting) return;

  const pairTag = `${first.label}+${second.label}:${selLabel}:${action}`;
  const suggestPlugins = createSuggesting('propose', 'bob');
  const editPlugins = createSuggesting('edit', 'bob');

  if (ctx.enabledLaws.has('LAW-SUGGESTING-EQUIV')) {
    ctx.recordCheck('LAW-SUGGESTING-EQUIV');
    const sugEd = createKitEditor(ctx, doc, suggestPlugins);
    const sugRes = applyAction(sugEd, action, sel);
    if (sugRes.ok) {
      const sugChildren = childrenGet(sugEd);
      const changes = collectAuthoredChangeIds(sugChildren);
      const didMutate = canonicalDoc(sugChildren) !== beforeCanonical;
      if (didMutate || changes.length > 0) {
        const accepted = decideAllSuggestions(
          sugChildren,
          'accept',
          editPlugins,
          ctx.options.decideSuggestions,
          ctx.options.schema
        );
        const rejected = decideAllSuggestions(
          sugChildren,
          'reject',
          editPlugins,
          ctx.options.decideSuggestions,
          ctx.options.schema
        );
        if (canonicalDoc(accepted, true) !== afterCanonical) {
          ctx.reportViolation({
            action,
            detail: `Suggesting Accept !== Direct Edit on ${pairTag}: accepted=${canonicalDoc(accepted, true).slice(0, 140)} vs direct=${afterCanonical.slice(0, 140)}`,
            initialDocument: doc,
            law: 'LAW-SUGGESTING-EQUIV',
            selection: sel,
            signature: `suggest-accept:${pairTag}`,
          });
        }
        if (canonicalDoc(rejected, true) !== beforeCanonical) {
          ctx.reportViolation({
            action,
            detail: `Suggesting Reject !== Original on ${pairTag}: rejected=${canonicalDoc(rejected, true).slice(0, 140)} vs original=${beforeCanonical.slice(0, 140)}`,
            initialDocument: doc,
            law: 'LAW-SUGGESTING-EQUIV',
            selection: sel,
            signature: `suggest-reject:${pairTag}`,
          });
        }
      }
    }
  }

  if (
    ctx.enabledLaws.has('LAW-SAME-INTENT') &&
    action === 'insertBreak' &&
    selLabel === 'b0-mid-expanded'
  ) {
    ctx.recordCheck('LAW-SAME-INTENT');
    const txEd = createKitEditor(ctx, doc, suggestPlugins);
    applyAction(txEd, 'txBreakInsert', sel);

    const txRejected = decideAllSuggestions(
      childrenGet(txEd),
      'reject',
      editPlugins,
      ctx.options.decideSuggestions,
      ctx.options.schema
    );
    if (canonicalDoc(txRejected, true) !== beforeCanonical) {
      ctx.reportViolation({
        action: 'txBreakInsert',
        detail: `Same-Intent violation on ${first.label}+${second.label}: breakInsert(tx) on expanded selection in Suggesting mode cannot be rejected back to original.`,
        initialDocument: doc,
        law: 'LAW-SAME-INTENT',
        selection: sel,
        signature: `same-intent-tx-break-reject:${first.label}+${second.label}`,
      });
    }
  }
}

export function runTwoBlockLawMatrix(
  ctx: LawRunContext,
  blocks: readonly BlockPrototype[],
  elementTypes: ReadonlySet<string>
): void {
  const actions: readonly KernelLawActionKind[] = [
    'deleteForward',
    'deleteBackward',
    'insertText',
    'insertBreak',
  ];

  for (const first of blocks) {
    for (const second of blocks) {
      const doc = [structuredClone(first.node), structuredClone(second.node)];
      let probe: Editor;
      try {
        probe = createKitEditor(ctx, doc);
      } catch {
        continue;
      }
      const leaves = collectLeaves(childrenGet(probe));
      if (leaves.length < 2) continue;

      const firstLeaves = leaves.filter((l) => l.path[0] === 0);
      const secondLeaves = leaves.filter((l) => l.path[0] === 1);
      const firstStart = firstLeaves[0];
      const firstEnd = firstLeaves.at(-1);
      const secondStart = secondLeaves[0];
      const secondEnd = secondLeaves.at(-1);
      if (!firstStart || !firstEnd || !secondStart || !secondEnd) continue;

      checkWholeDocDeleteSlice(
        ctx,
        first,
        second,
        doc,
        makeRange(
          makePoint(firstStart.path, 0),
          makePoint(secondEnd.path, secondEnd.text.length)
        )
      );

      const selections: Array<{
        readonly label: string;
        readonly sel: Selection;
      }> = [
        {
          label: 'b0-end',
          sel: makeRange(makePoint(firstEnd.path, firstEnd.text.length)),
        },
        {
          label: 'b1-start',
          sel: makeRange(makePoint(secondStart.path, 0)),
        },
      ];
      if (firstEnd.text.length >= 2) {
        selections.push({
          label: 'b0-mid-expanded',
          sel: makeRange(
            makePoint(firstEnd.path, 0),
            makePoint(firstEnd.path, Math.min(2, firstEnd.text.length))
          ),
        });
      }

      for (const { label: selLabel, sel } of selections) {
        for (const action of actions) {
          const pairTag = `${first.label}+${second.label}:${selLabel}:${action}`;
          const ed = createKitEditor(ctx, doc);
          const beforeCanonical = canonicalDoc(childrenGet(ed));

          const opStart = performance.now();
          const res = applyAction(ed, action, sel);
          const opMs = performance.now() - opStart;
          if (ctx.enabledLaws.has('LAW-TERMINATION')) {
            ctx.recordCheck('LAW-TERMINATION');
            if (opMs > ctx.maxOpDurationMs) {
              ctx.reportViolation({
                action,
                detail: `Operation ${pairTag} took ${opMs.toFixed(1)}ms (budget ${ctx.maxOpDurationMs}ms).`,
                initialDocument: doc,
                law: 'LAW-TERMINATION',
                selection: sel,
                signature: `slow-op:${pairTag}`,
              });
            }
          }
          if (!res.ok) {
            if (ctx.enabledLaws.has('LAW-REOPEN')) {
              ctx.recordCheck('LAW-REOPEN');
              ctx.reportViolation({
                action,
                detail: `Operation ${pairTag} threw runtime error: ${res.error}`,
                initialDocument: doc,
                law: 'LAW-REOPEN',
                selection: sel,
                signature: `op-throw:${pairTag}`,
              });
            }
            continue;
          }

          const afterChildren = childrenGet(ed);
          const afterCanonical = canonicalDoc(afterChildren);

          if (
            ctx.enabledLaws.has('LAW-SAME-INTENT') &&
            (action === 'deleteBackward' || action === 'deleteForward')
          ) {
            ctx.recordCheck('LAW-SAME-INTENT');
            const dir = action === 'deleteBackward' ? 'backward' : 'forward';
            const cmdEd = createKitEditor(ctx, doc);
            const atEd = createKitEditor(ctx, doc);
            cmdEd.tx((tx) => {
              selectionSet(tx, sel);
              tx.run(Delete, { direction: dir });
            });
            atEd.tx((tx) => selectionSet(tx, sel));
            const activeSel = selectionGet(atEd);
            atEd.tx((tx) =>
              tx.run(Delete, { at: activeSel ?? undefined, direction: dir })
            );
            if (
              canonicalDoc(childrenGet(cmdEd)) !==
              canonicalDoc(childrenGet(atEd))
            ) {
              ctx.reportViolation({
                action,
                detail: `Same-Intent violation on ${pairTag}: Delete({ direction: '${dir}', at: selectionGet(ed) }) diverged from Delete({ direction: '${dir}' }).`,
                initialDocument: doc,
                law: 'LAW-SAME-INTENT',
                selection: sel,
                signature: `same-intent-delete-at:${first.label}+${second.label}:${selLabel}:${dir}`,
              });
            }
          }

          if (ctx.enabledLaws.has('LAW-REOPEN')) {
            ctx.recordCheck('LAW-REOPEN');
            const reopened = checkReopen(
              afterChildren,
              ctx.plugins,
              ctx.options.schema
            );
            if (!reopened.ok) {
              ctx.reportViolation({
                action,
                detail: `Save->Reopen failed after ${pairTag}: ${reopened.error}`,
                initialDocument: doc,
                law: 'LAW-REOPEN',
                selection: sel,
                signature: `reopen:${first.label}+${second.label}:${action}`,
              });
            }
          }

          if (
            ctx.enabledLaws.has('LAW-HISTORY-UNDO') &&
            afterCanonical !== beforeCanonical &&
            hasHistory(ed)
          ) {
            ctx.recordCheck('LAW-HISTORY-UNDO');
            try {
              invokeUndo(ed);
              if (canonicalDoc(childrenGet(ed)) !== beforeCanonical) {
                ctx.reportViolation({
                  action,
                  detail: `Undo did not restore pre-edit document after ${pairTag}.`,
                  initialDocument: doc,
                  law: 'LAW-HISTORY-UNDO',
                  selection: sel,
                  signature: `undo-mismatch:${first.label}+${second.label}:${action}`,
                });
              }
            } catch (error) {
              ctx.reportViolation({
                action,
                detail: `Undo threw after ${pairTag}: ${error instanceof Error ? error.message : String(error)}`,
                initialDocument: doc,
                law: 'LAW-HISTORY-UNDO',
                selection: sel,
                signature: `undo-throw:${first.label}+${second.label}:${action}`,
              });
            }
          }

          if (ctx.enabledLaws.has('LAW-FOLLOWUP-TYPING')) {
            ctx.recordCheck('LAW-FOLLOWUP-TYPING');
            const followEd = createKitEditor(ctx, doc);
            applyAction(followEd, action, sel);
            if (selectionGet(followEd)) {
              const preText = extractFlatText(childrenGet(followEd));
              try {
                followEd.tx((tx) => tx.run(InsertText, { text: 'q' }));
                if (
                  extractFlatText(childrenGet(followEd)).length < preText.length
                ) {
                  ctx.reportViolation({
                    action,
                    detail: `Follow-up typing shrunk text after ${pairTag}.`,
                    initialDocument: doc,
                    law: 'LAW-FOLLOWUP-TYPING',
                    selection: sel,
                    signature: `followup-shrink:${first.label}+${second.label}:${action}`,
                  });
                }
              } catch (error) {
                ctx.reportViolation({
                  action,
                  detail: `Follow-up typing threw after ${pairTag}: ${error instanceof Error ? error.message : String(error)}`,
                  initialDocument: doc,
                  law: 'LAW-FOLLOWUP-TYPING',
                  selection: sel,
                  signature: `followup-throw:${first.label}+${second.label}:${action}`,
                });
              }
            }
          }

          if (
            ctx.enabledLaws.has('LAW-SUGGESTING-EQUIV') ||
            ctx.enabledLaws.has('LAW-SAME-INTENT')
          ) {
            checkSuggestingAndSameIntentBreak(
              ctx,
              first,
              second,
              doc,
              selLabel,
              sel,
              action,
              beforeCanonical,
              afterCanonical
            );
          }
        }
      }

      if (
        ctx.enabledLaws.has('LAW-LOCALITY') &&
        elementTypes.has('paragraph')
      ) {
        ctx.recordCheck('LAW-LOCALITY');
        const baseEd = createKitEditor(ctx, doc);
        const padEd = createKitEditor(ctx, [
          { children: [{ text: 'prefix-unrelated' }], type: 'paragraph' },
          ...structuredClone(doc),
        ]);
        const baseSel = makeRange(
          makePoint(firstEnd.path, firstEnd.text.length)
        );
        const padSel = makeRange(
          makePoint(
            [firstEnd.path[0] + 1, ...firstEnd.path.slice(1)],
            firstEnd.text.length
          )
        );
        const r1 = applyAction(baseEd, 'insertText', baseSel);
        const r2 = applyAction(padEd, 'insertText', padSel);
        if (
          r1.ok &&
          r2.ok &&
          canonicalDoc(childrenGet(baseEd)) !==
            canonicalDoc(childrenGet(padEd).slice(1))
        ) {
          ctx.reportViolation({
            action: 'insertText',
            detail: `Locality violation on ${first.label}+${second.label}: prepending unrelated block altered edit outcome.`,
            initialDocument: doc,
            law: 'LAW-LOCALITY',
            selection: baseSel,
            signature: `locality:${first.label}+${second.label}`,
          });
        }
      }
    }
  }
}
