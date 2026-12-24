import {
  type ClipboardDataReader,
  type ClipboardDataWriter,
  getSurfaceClipboard,
} from './clipboard';
import {
  type EditorSurfaceRuntime,
  getSurfaceRuntime,
} from './commit-pipeline';
import type { Editor } from './editor-types';
import { isFunction, isObj } from './plugin-utils';
import { childrenGet } from './queries/nodes';
import { selectionGet, selectionIsCollapsed } from './queries/selection';
import { textString } from './queries/text';
import { mapPoint } from './step-mapping';
import { editorHtmlTransfers } from './transfer-formats';
import { collectContributions, evaluateTransferPlan } from './transfer-plan';
import { blocksDuplicate } from './verbs/blocks';
import { textDelete } from './verbs/delete';
import { nodesMove } from './verbs/remove';
import { sliceDelete, sliceReplace } from './verbs/slice';
import { textInsert } from './verbs/text';

/** Result returned by `transferMove` and `transferCopy`. */
export type TransferActionResult =
  | {
      readonly at?: unknown;
      readonly diagnostics?: readonly unknown[];
      readonly status: 'copied' | 'moved';
    }
  | {
      readonly diagnostics?: readonly unknown[];
      readonly reason: string;
      readonly status: 'refused';
    };

/** Surface transfer operations bound to an editor runtime. */
export interface SurfaceTransferOps {
  readonly copy: (
    input?: ClipboardDataWriter | Record<string, unknown>
  ) => TransferActionResult | undefined;
  readonly cut: (dt?: ClipboardDataWriter) => void;
  readonly insertData: (dt?: ClipboardDataReader) => void;
  readonly move: (input?: unknown) => TransferActionResult;
  readonly paste: (dt?: ClipboardDataReader) => void;
}

const refuse = (reason: string): TransferActionResult => ({
  reason,
  status: 'refused',
});

const SURFACE_TRANSFER_CACHE =
  /*#__PURE__*/
  new WeakMap<EditorSurfaceRuntime, SurfaceTransferOps>();

function buildSurfaceTransfer(rt: EditorSurfaceRuntime): SurfaceTransferOps {
  const cached = SURFACE_TRANSFER_CACHE.get(rt);
  if (cached) return cached;
  const ed = () => rt.getEditor();

  const transferCopy = (dt?: ClipboardDataWriter) => {
    const editor = ed();
    dt?.setData?.('text/plain', textString(editor));
    const html = editorHtmlTransfers.get(editor);
    if (html) dt?.setData?.('text/html', html.serialize(childrenGet(editor)));
  };

  const runTransfer = <R = TransferActionResult | undefined>(
    intent: 'copy' | 'move',
    input: unknown,
    onNodes: (
      plan: Extract<ReturnType<typeof evaluateTransferPlan>, { admitted: true }>
    ) => R
  ): R => {
    const editor = ed();
    if (intent === 'copy' && (!isObj(input) || !('to' in input))) {
      transferCopy(input as ClipboardDataWriter | undefined);
      return undefined as R;
    }
    const plan = evaluateTransferPlan(rt, editor, input, intent, true);
    if (!plan.admitted) return refuse(plan.reason) as R;
    if (plan.text) {
      const { text } = plan;
      return (
        rt.tx(
          (t) => {
            let target = text.point;
            if (intent === 'move') {
              textDelete(t, {
                at: { kind: 'text', ...text.range },
                root: plan.fromRoot,
              });
              if (!t.steps.length) return;
              for (const step of t.steps) {
                target = mapPoint(target, step, plan.targetRoot) ?? target;
              }
            }
            if (text.slice?.openEnd === 0) {
              sliceReplace(t, text.slice, {
                at: target,
                root: plan.targetRoot,
              });
            } else {
              textInsert(t, text.value, { at: target, root: plan.targetRoot });
            }
          },
          { merge: false, origin: `transfer:${intent}` }
        )
          ? {
              at: selectionGet(editor),
              status: intent === 'move' ? 'moved' : 'copied',
            }
          : refuse('policy')
      ) as R;
    }
    return onNodes(plan);
  };

  const runTransferAccept = <R>(
    hook: 'copy' | 'move',
    input: unknown,
    fallback: (resolvedInput: unknown) => R
  ): R => {
    const editor = ed();
    const handlers = collectContributions<any>(
      editor,
      'transfer.accept'
    ).filter((a) => isFunction(a?.[hook]));
    if (!handlers.length) return fallback(input);
    const dispatch = (idx: number, curInput: unknown): R => {
      if (idx >= handlers.length) return fallback(curInput);
      const res = handlers[idx][hook](
        editor,
        curInput,
        (nextInput: unknown = curInput) => dispatch(idx + 1, nextInput)
      );
      return res === undefined ? dispatch(idx + 1, curInput) : (res as R);
    };
    return dispatch(0, input);
  };

  const transferInsertData = (dt?: ClipboardDataReader) => {
    getSurfaceClipboard(ed())?.insertData(dt);
  };

  const transfer: SurfaceTransferOps = {
    copy: (input) =>
      runTransferAccept('copy', input, (resolvedInput) =>
        runTransfer('copy', resolvedInput, (plan) => {
          const to = plan.insertTo;
          if (!to) return refuse('target-missing');
          return rt.tx(
            (t) =>
              blocksDuplicate(t, {
                at: {
                  kind: 'node',
                  paths: plan.sourceEntries.map(([, p]) => p),
                },
                root: plan.targetRoot,
                to,
              }),
            { merge: false, origin: 'transfer:copy' }
          )
            ? { at: to, status: 'copied' }
            : refuse('policy');
        })
      ),
    cut: (dt) => {
      const curEditor = rt.getEditor();
      transferCopy(dt);
      const sel = selectionGet(curEditor);
      if (
        !rt.isWriteBlocked() &&
        sel?.kind === 'text' &&
        !selectionIsCollapsed(curEditor)
      ) {
        rt.tx((t) => sliceDelete(t));
      }
    },
    insertData: transferInsertData,
    move: (input) =>
      runTransferAccept<TransferActionResult>('move', input, (resolvedInput) =>
        runTransfer<TransferActionResult>('move', resolvedInput, (plan) =>
          !plan.moves.length
            ? refuse('no-op')
            : rt.tx(
                  (t) => {
                    for (const s of plan.moves) {
                      nodesMove(t, {
                        adjusted: true,
                        at: s.from,
                        fromRoot: plan.fromRoot,
                        to: s.to,
                        toRoot: plan.targetRoot,
                      });
                    }
                  },
                  { merge: false, origin: 'transfer:move' }
                )
              ? { at: selectionGet(ed()), status: 'moved' as const }
              : refuse('policy')
        )
      ),
    paste: transferInsertData,
  };

  SURFACE_TRANSFER_CACHE.set(rt, transfer);
  return transfer;
}

const getSurfaceTransfer = (editor: Editor): SurfaceTransferOps | undefined => {
  const rt = getSurfaceRuntime(editor);
  return rt ? buildSurfaceTransfer(rt) : undefined;
};

/** Moves nodes or text via `editor`'s transfer policy. */
export const transferMove = (
  editor: Editor,
  input?: unknown
): TransferActionResult =>
  getSurfaceTransfer(editor)?.move(input) ?? {
    reason: 'read-only-target',
    status: 'refused',
  };

/** Copies nodes or text via `editor`'s transfer policy. */
export const transferCopy = (
  editor: Editor,
  input?: ClipboardDataWriter | Record<string, unknown>
): TransferActionResult =>
  getSurfaceTransfer(editor)?.copy(input) ?? {
    reason: 'read-only-target',
    status: 'refused',
  };

/** Cuts the active selection via `editor`'s transfer policy. */
export const transferCut = (editor: Editor, dt?: ClipboardDataWriter): void => {
  getSurfaceTransfer(editor)?.cut(dt);
};
