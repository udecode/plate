import {
  AuthoredPolicyPort,
  type CommandOverrideHandler,
  type Descendant,
  getNodeAtDoc,
  type InsertDataInput,
  isElementNode,
  isTextNode,
  pathEquals,
  type Point,
  ReplaceSlice,
  selectionGet,
  textDelete,
  textInsertAt,
} from '../../core';
import { isPlainTextPaste } from '../../core/transfer-formats';
import { resolveEditorFromTarget } from '../../core/tx-internal';
import { getEditorViewAuthored } from '../../core/view-authored-state';
import type { AuthoredApi } from '../contracts';
import {
  isStruckNode,
  isVoidElementLike,
  makeCollapsedTextSel,
} from '../node-helpers';
import {
  type DecodedEditorFragmentSlice,
  decodeEditorFragmentHtml,
  type PasteTracker,
  PORT_PASTE_STATE,
} from '../paste';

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
    const docRoot =
      sel && 'root' in sel && typeof sel.root === 'string'
        ? sel.root
        : undefined;
    if (tracker) tracker.active += 1;
    try {
      const committed = editor.tx(
        (tx) => {
          const curSel = tx.selection();
          if (!curSel || curSel.kind !== 'text') {
            const docVal = tx.getValue();
            const rootNodes =
              docRoot && docVal.roots && Object.hasOwn(docVal.roots, docRoot)
                ? docVal.roots[docRoot]
                : docVal.children;
            if (
              rootNodes.every(
                (n) => isVoidElementLike(editor, n) || isStruckNode(n)
              )
            ) {
              const toInsert = nodes.every((n) => isTextNode(n))
                ? [{ children: nodes, type: 'paragraph' }]
                : nodes;
              tx.insertNodes([], 0, toInsert, docRoot);
              const lastBlock = toInsert.at(-1);
              if (
                lastBlock &&
                isElementNode(lastBlock) &&
                lastBlock.children.length > 0
              ) {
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
          const isExpanded =
            !pathEquals(curSel.anchor.path, curSel.focus.path) ||
            curSel.anchor.offset !== curSel.focus.offset;
          const pt = isExpanded
            ? (textDelete(tx, {
                at: { anchor: curSel.anchor, focus: curSel.focus },
                root: docRoot,
              }),
              tx.selection()?.kind === 'text'
                ? (tx.selection() as { readonly anchor: Point }).anchor
                : curSel.anchor)
            : curSel.anchor;

          // Single plain text leaf: route through insertText so struck-leaf and suggesting rules apply uniformly.
          if (nodes.length === 1 && isTextNode(nodes[0])) {
            const single = nodes[0];
            const hasExtraMarks = Object.keys(single).some(
              (k) =>
                k !== 'text' && single[k] !== undefined && single[k] !== false
            );
            if (!hasExtraMarks) {
              textInsertAt(
                tx,
                { offset: pt.offset, path: pt.path },
                single.text,
                docRoot
              );
              const nextPt: Point = {
                offset: pt.offset + single.text.length,
                path: pt.path,
              };
              tx.setSelection(makeCollapsedTextSel(nextPt, docRoot));
              return;
            }
          }

          // Inline nodes or single paragraph: insert inline children at caret.
          const inlineNodes =
            nodes.length === 1 &&
            isElementNode(nodes[0]) &&
            (nodes[0].type === 'paragraph' || nodes[0].type === 'p')
              ? nodes[0].children
              : nodes.every((n) => isTextNode(n))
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
              const nextPt: Point = {
                offset: pt.offset + inlineNodes[0].text.length,
                path: pt.path,
              };
              tx.setSelection(makeCollapsedTextSel(nextPt, docRoot));
              return;
            }
            const parentPath = pt.path.slice(0, -1);
            const leafIdx = pt.path.at(-1) ?? 0;
            const leaf = getNodeAtDoc(tx.getValue(), pt.path, docRoot);
            let insertIdx = leafIdx;
            if (leaf && isTextNode(leaf)) {
              if (pt.offset === 0) {
                insertIdx = leafIdx;
              } else if (pt.offset >= leaf.text.length) {
                insertIdx = leafIdx + 1;
              } else {
                tx.splitLeaf(pt.path, pt.offset, docRoot);
                insertIdx = leafIdx + 1;
              }
            }
            tx.insertNodes(parentPath, insertIdx, inlineNodes, docRoot);
            const lastNode = inlineNodes.at(-1);
            if (lastNode && isTextNode(lastNode)) {
              const endPt: Point = {
                offset: lastNode.text.length,
                path: [...parentPath, insertIdx + inlineNodes.length - 1],
              };
              tx.setSelection(makeCollapsedTextSel(endPt, docRoot));
            }
            return;
          }

          // Block fragment: insert after current block.
          const blockPath = pt.path.slice(0, 1);
          const blockIdx = blockPath[0] ?? 0;
          tx.insertNodes([], blockIdx + 1, nodes, docRoot);
        },
        { merge: false, origin: 'clipboard:paste' }
      );
      return committed !== null;
    } finally {
      if (tracker) tracker.active = Math.max(0, tracker.active - 1);
    }
  };

  const isSuggestingNow = (): boolean => {
    const viewAuthored = getEditorViewAuthored(editor);
    if (viewAuthored) {
      return 'intent' in viewAuthored && viewAuthored.intent === 'propose';
    }
    return getPort()?.getMode?.() === 'suggesting';
  };

  const replaceDecodedSlice = (
    slice: DecodedEditorFragmentSlice,
    tracker: PasteTracker | undefined
  ): boolean => {
    if (tracker) tracker.active += 1;
    try {
      editor.update(
        {
          merge: false,
          origin: 'clipboard:paste',
        },
        (innerTx) => {
          innerTx.run(ReplaceSlice, { slice });
        }
      );
      return true;
    } finally {
      if (tracker) tracker.active = Math.max(0, tracker.active - 1);
    }
  };

  const port = getPort();
  const tracker = port ? PORT_PASTE_STATE.get(port) : undefined;
  const dt = input as
    | { readonly getData?: (type: string) => string }
    | undefined;
  const html = typeof dt?.getData === 'function' ? dt.getData('text/html') : '';
  if (
    !isPlainTextPaste(dt) &&
    isSuggestingNow() &&
    html &&
    html.includes('data-editor-fragment=')
  ) {
    const decoded = decodeEditorFragmentHtml(html);
    if (decoded) {
      const handled =
        decoded.roots !== undefined
          ? replaceDecodedSlice(decoded, tracker)
          : insertDecodedFragment(decoded.content, tracker);
      if (handled) {
        return true;
      }
    }
  }
  if (!tracker) return runNext();
  tracker.active += 1;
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
      if (tracker.active === 0) {
        release();
      }
    });
  }
  const stepsBefore = outerTx.steps.length;
  try {
    return runNext();
  } finally {
    tracker.active = Math.max(0, tracker.active - 1);
    if (releasePendingHtml) {
      if (committedDuringRun || outerTx.steps.length > stepsBefore) {
        releasePendingHtml();
      } else {
        queueMicrotask(releasePendingHtml);
      }
    }
  }
};
