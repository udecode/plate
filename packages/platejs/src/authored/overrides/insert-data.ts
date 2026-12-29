import {
  AuthoredPolicyPort,
  type CommandOverrideHandler,
  type ContentSlice,
  type Descendant,
  getNodeAtDoc,
  type InsertDataInput,
  isElementNode,
  isTextNode,
  type Point,
  ReplaceSlice,
  selectionGet,
  textDelete,
  textInsertAt,
  valueGet,
} from '../../core';
import { isPlainTextPaste } from '../../core/transfer-formats';
import { readTransferSlice } from '../../core/transfer-slice';
import { resolveEditorFromTarget } from '../../core/tx-internal';
import { getEditorViewAuthored } from '../../core/view-authored-state';
import type { AuthoredApi } from '../contracts';
import {
  getDocRootNodes,
  getSelectionRoot,
  isCollapsedTextSel,
  isStruckNode,
  isVoidElementLike,
  makeCollapsedTextSel,
  stripReviewMarksFromNode,
} from '../node-helpers';
import { type PasteTracker, PORT_PASTE_STATE } from '../paste';

const withPasteTracker = <T>(
  tracker: PasteTracker | undefined,
  fn: () => T
): T => {
  if (tracker) tracker.active += 1;
  try {
    return fn();
  } finally {
    if (tracker) tracker.active = Math.max(0, tracker.active - 1);
  }
};

export const authoredInsertDataOverride: CommandOverrideHandler<
  InsertDataInput,
  boolean
> = ({ input, next: runNext, tx: outerTx }) => {
  const editor = resolveEditorFromTarget(outerTx);
  const getPort = () =>
    editor.getPort(AuthoredPolicyPort) as AuthoredApi | undefined;

  const insertDecodedFragment = (
    nodes: readonly Descendant[],
    tracker: PasteTracker | undefined
  ): boolean => {
    const sel = selectionGet(editor);
    if (sel && sel.kind !== 'text' && sel.kind !== 'node') return false;
    const docRoot = getSelectionRoot(sel);
    return withPasteTracker(tracker, () => {
      const committed = editor.tx(
        (tx) => {
          const curSel = tx.selection();
          const rootNodes = getDocRootNodes(tx.getValue(), docRoot);
          const allVoidOrStruck = rootNodes.every(
            (n) => isVoidElementLike(editor, n) || isStruckNode(n)
          );
          if (!curSel || curSel.kind !== 'text' || allVoidOrStruck) {
            if (allVoidOrStruck) {
              const toInsert = nodes.every(isTextNode)
                ? [{ children: nodes, type: 'paragraph' }]
                : nodes;
              tx.insertNodes([], 0, toInsert, docRoot);
              const lastBlock = toInsert.at(-1);
              if (isElementNode(lastBlock) && lastBlock.children.length > 0) {
                const lastChildIdx = lastBlock.children.length - 1;
                const lastChild = lastBlock.children[lastChildIdx];
                if (isTextNode(lastChild)) {
                  tx.setSelection(
                    makeCollapsedTextSel(
                      {
                        offset: lastChild.text.length,
                        path: [toInsert.length - 1, lastChildIdx],
                      },
                      docRoot
                    )
                  );
                }
              }
            }
            return;
          }
          const pt = isCollapsedTextSel(curSel)
            ? curSel.anchor
            : (textDelete(tx, {
                at: { anchor: curSel.anchor, focus: curSel.focus },
                root: docRoot,
              }),
              tx.selection()?.kind === 'text'
                ? (tx.selection() as { readonly anchor: Point }).anchor
                : curSel.anchor);

          const inlineNodes =
            nodes.length === 1 &&
            isElementNode(nodes[0]) &&
            (nodes[0].type === 'paragraph' || nodes[0].type === 'p')
              ? nodes[0].children
              : nodes.every(isTextNode)
                ? nodes
                : null;
          if (inlineNodes) {
            if (
              inlineNodes.length === 1 &&
              isTextNode(inlineNodes[0]) &&
              Object.keys(inlineNodes[0]).every(
                (k) =>
                  k === 'text' ||
                  inlineNodes[0][k] === undefined ||
                  inlineNodes[0][k] === false
              )
            ) {
              textInsertAt(
                tx,
                { offset: pt.offset, path: pt.path },
                inlineNodes[0].text,
                docRoot
              );
              tx.setSelection(
                makeCollapsedTextSel(
                  {
                    offset: pt.offset + inlineNodes[0].text.length,
                    path: pt.path,
                  },
                  docRoot
                )
              );
              return;
            }
            const parentPath = pt.path.slice(0, -1);
            const leafIdx = pt.path.at(-1) ?? 0;
            const leaf = getNodeAtDoc(tx.getValue(), pt.path, docRoot);
            let insertIdx = leafIdx;
            if (isTextNode(leaf)) {
              if (pt.offset >= leaf.text.length) {
                insertIdx = leafIdx + 1;
              } else if (pt.offset > 0) {
                tx.splitLeaf(pt.path, pt.offset, docRoot);
                insertIdx = leafIdx + 1;
              }
            }
            tx.insertNodes(parentPath, insertIdx, inlineNodes, docRoot);
            const lastNode = inlineNodes.at(-1);
            if (isTextNode(lastNode)) {
              tx.setSelection(
                makeCollapsedTextSel(
                  {
                    offset: lastNode.text.length,
                    path: [...parentPath, insertIdx + inlineNodes.length - 1],
                  },
                  docRoot
                )
              );
            }
            return;
          }

          tx.insertNodes([], (pt.path[0] ?? 0) + 1, nodes, docRoot);
        },
        { merge: false, origin: 'clipboard:paste' }
      );
      return committed !== null;
    });
  };

  const isSuggestingNow = (): boolean => {
    const viewAuthored = getEditorViewAuthored(editor) ?? getPort()?.getView();
    return Boolean(
      viewAuthored &&
      'intent' in viewAuthored &&
      viewAuthored.intent === 'propose'
    );
  };

  const replaceDecodedSlice = (
    slice: ContentSlice,
    tracker: PasteTracker | undefined
  ): boolean =>
    withPasteTracker(tracker, () => {
      editor.update({ merge: false, origin: 'clipboard:paste' }, (innerTx) => {
        innerTx.run(ReplaceSlice, { slice });
      });
      return true;
    });

  const port = getPort();
  const tracker = port ? PORT_PASTE_STATE.get(port) : undefined;
  const dt = input as
    | { readonly getData?: (type: string) => string }
    | undefined;
  const html = typeof dt?.getData === 'function' ? dt.getData('text/html') : '';
  if (
    !isPlainTextPaste(dt) &&
    isSuggestingNow() &&
    html.includes('data-editor-fragment=')
  ) {
    const slice = readTransferSlice(
      editor,
      (type) => dt?.getData?.(type) ?? ''
    )?.slice;
    if (slice) {
      const strip = (nodes: readonly Descendant[]) =>
        nodes.map(stripReviewMarksFromNode);
      const content = strip(slice.content);
      const handled = slice.roots
        ? replaceDecodedSlice(
            {
              ...slice,
              content,
              roots: Object.fromEntries(
                Object.entries(slice.roots).map(([key, nodes]) => [
                  key,
                  strip(nodes),
                ])
              ),
            },
            tracker
          )
        : insertDecodedFragment(content, tracker);
      if (handled) return true;
    }
  }
  const plainText =
    typeof dt?.getData === 'function' ? dt.getData('text/plain') : '';
  if (plainText) {
    const sel = selectionGet(editor);
    const docRoot = getSelectionRoot(sel);
    const rootNodes = getDocRootNodes(valueGet(editor), docRoot);
    if (
      rootNodes.every((n) => isVoidElementLike(editor, n) || isStruckNode(n))
    ) {
      const paragraphs: Descendant[] = plainText
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => ({ children: [{ text: line }], type: 'paragraph' }));
      if (insertDecodedFragment(paragraphs, tracker)) return true;
    }
  }
  if (!tracker) return runNext();
  let releasePendingHtml: (() => void) | null = null;
  let committedDuringRun = false;
  let unsubCommit: (() => void) | undefined;
  if (html) {
    tracker.pendingHtml += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      tracker.pendingHtmlReleases.delete(release);
      unsubCommit?.();
      unsubCommit = undefined;
      tracker.pendingHtml = Math.max(0, tracker.pendingHtml - 1);
    };
    releasePendingHtml = release;
    tracker.pendingHtmlReleases.add(release);
    unsubCommit = editor.subscribeCommit(() => {
      committedDuringRun = true;
      if (tracker.active === 0) release();
    });
  }
  const stepsBefore = outerTx.steps.length;
  try {
    return withPasteTracker(tracker, runNext);
  } finally {
    if (releasePendingHtml) {
      if (committedDuringRun || outerTx.steps.length > stepsBefore) {
        releasePendingHtml();
      } else {
        queueMicrotask(releasePendingHtml);
      }
    }
  }
};
