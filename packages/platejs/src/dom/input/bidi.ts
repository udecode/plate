import { type Descendant, isTextNode, type Point } from '../../core';
import { comparePoints } from '../input-helpers';
import { modifyDOMSelection } from '../selection-writes';
import type { InputKeydownAdvancedContext } from './keyboard-types';

const BIDI_RTL_RE = /[\u0590-\u08FF\uFB1D-\uFDFD\uFE70-\uFEFC]/;

export function handleBidiHomeEnd(
  ctx: Pick<
    InputKeydownAdvancedContext,
    | 'getDomSel'
    | 'inEditable'
    | 'isForeign'
    | 'editable'
    | 'doc'
    | 'isSetRoot'
    | 'fromDOMPoint'
    | 'getBlock'
    | 'getSelectionHintIdx'
    | 'editor'
    | 'withRoot'
    | 'root'
  >,
  event: KeyboardEvent,
  isEnd: boolean,
  effectiveFocus: Point | null,
  focusBlockNode: Descendant | null,
  activeSel: { readonly anchor: Point; readonly focus: Point } | null
): boolean {
  const domSel = ctx.getDomSel();
  if (
    !domSel ||
    !domSel.focusNode ||
    !ctx.inEditable(domSel.focusNode) ||
    ctx.isForeign(domSel.focusNode)
  ) {
    return false;
  }
  const collectBlockPlainText = (n: Descendant): string =>
    isTextNode(n) ? n.text : n.children.map(collectBlockPlainText).join('');
  const focusBlockEl =
    domSel.focusNode instanceof Element
      ? domSel.focusNode
      : (domSel.focusNode.parentElement ?? ctx.editable);
  const computedDir =
    ctx.doc.defaultView?.getComputedStyle?.(focusBlockEl)?.direction ?? 'ltr';
  const hasBidi =
    computedDir === 'rtl' ||
    (focusBlockNode !== null &&
      BIDI_RTL_RE.test(collectBlockPlainText(focusBlockNode)));
  if (!hasBidi) return false;
  const beforeNode = domSel.focusNode;
  const beforeOffset = domSel.focusOffset;
  const beforeMember = ctx.isSetRoot() ? effectiveFocus?.path[0] : undefined;
  try {
    if (
      modifyDOMSelection(
        domSel,
        event.shiftKey ? 'extend' : 'move',
        isEnd ? 'forward' : 'backward',
        'lineboundary'
      ) &&
      domSel.anchorNode &&
      domSel.focusNode &&
      ctx.inEditable(domSel.anchorNode) &&
      ctx.inEditable(domSel.focusNode) &&
      !ctx.isForeign(domSel.anchorNode) &&
      !ctx.isForeign(domSel.focusNode)
    ) {
      const nextAnchor = ctx.fromDOMPoint(
        ctx.editable,
        ctx.getBlock,
        domSel.anchorNode,
        domSel.anchorOffset,
        ctx.getSelectionHintIdx()
      );
      const nextFocus = ctx.fromDOMPoint(
        ctx.editable,
        ctx.getBlock,
        domSel.focusNode,
        domSel.focusOffset,
        nextAnchor?.path[0] ?? ctx.getSelectionHintIdx()
      );
      if (
        nextAnchor &&
        nextFocus &&
        (beforeMember === undefined || nextFocus.path[0] === beforeMember)
      ) {
        // native-override: keep line-edge selection clamped inside current member instead of crossing native boundaries
        event.preventDefault();
        if (
          domSel.focusNode !== beforeNode ||
          domSel.focusOffset !== beforeOffset ||
          !activeSel ||
          comparePoints(activeSel.anchor, nextAnchor) !== 0 ||
          comparePoints(activeSel.focus, nextFocus) !== 0
        ) {
          ctx.editor.tx(
            (tx) => {
              tx.setSelection({
                anchor: ctx.withRoot(nextAnchor),
                focus: ctx.withRoot(nextFocus),
                kind: 'text',
                ...(ctx.root && ctx.root !== 'main' ? { root: ctx.root } : {}),
              });
            },
            { origin: 'dom:selection', save: false }
          );
        }
        return true;
      }
    }
  } catch {
    // Fall through to model-level line/block edge resolution
  }
  return false;
}
