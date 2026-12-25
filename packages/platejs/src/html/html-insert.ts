import {
  type Editor,
  type ElementNode,
  isElementNode,
  pathEquals,
  type Point,
  type TextSelection,
  type Transaction,
  sliceReplace,
} from '../core';
import { compileHtmlToNodes } from './html-parse';

const WORD_FRAGMENT_RE = /<!--StartFragment-->([\s\S]*?)<!--EndFragment-->/i;

export interface RichHtmlPasteResult {
  readonly applied: boolean;
  readonly cancelled: boolean;
  readonly vetoed: boolean;
}

export function applyRichHtmlPasteInPlace(params: {
  readonly boundDocVersion: number;
  readonly boundEpoch: number;
  readonly boundSelection: TextSelection | null;
  readonly boundSession: object;
  readonly deleteRange: (
    tx: Transaction,
    sel: TextSelection,
    root?: string
  ) => Point;
  readonly editor: Editor;
  readonly fallbackPoint: Point;
  readonly html: string;
  readonly isCancelled: () => boolean;
  readonly root?: string;
}): RichHtmlPasteResult {
  const {
    boundDocVersion,
    boundEpoch,
    boundSelection,
    boundSession,
    deleteRange,
    editor,
    fallbackPoint,
    html,
    isCancelled,
    root,
  } = params;
  const cur = editor.getSession();
  if (
    isCancelled() ||
    cur !== boundSession ||
    cur.epoch !== boundEpoch ||
    editor.state.docVersion !== boundDocVersion
  ) {
    return { applied: false, cancelled: true, vetoed: false };
  }
  const m = WORD_FRAGMENT_RE.exec(html);
  const blocks: ElementNode[] = compileHtmlToNodes(m ? m[1] : html).map((n) =>
    isElementNode(n) ? n : { children: [n], type: 'paragraph' }
  );
  if (!blocks.length) {
    return { applied: false, cancelled: false, vetoed: false };
  }
  const open = blocks.length === 1 && blocks[0].type === 'paragraph' ? 1 : 0;

  let attempted = false;
  let innerSteps = 0;
  const committed = editor.tx(
    (tx) => {
      attempted = true;
      const beforeSteps = tx.steps.length;
      const sel = boundSelection?.root === root ? boundSelection : null;
      const pt =
        sel &&
        (sel.anchor.offset !== sel.focus.offset ||
          !pathEquals(sel.anchor.path, sel.focus.path))
          ? deleteRange(tx, sel, root)
          : (sel?.anchor ?? fallbackPoint);
      tx.setSelection({
        anchor: pt,
        focus: pt,
        kind: 'text',
        ...(root !== undefined ? { root } : {}),
      });
      sliceReplace(
        tx,
        { content: blocks, openEnd: open, openStart: open },
        root !== undefined ? { root } : undefined
      );
      innerSteps = tx.steps.length - beforeSteps;
    },
    { merge: false, origin: 'dom:paste-html' }
  );
  const applied = committed !== null || innerSteps > 0;
  return {
    applied,
    cancelled: false,
    vetoed: attempted && !applied,
  };
}
