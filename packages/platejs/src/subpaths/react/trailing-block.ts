import {
  AuthoredPolicyPort,
  type Editor as CoreEditor,
  isElementNode,
  isTextNode,
  blockAt,
  blockCount,
  focusEditor,
  isEditorViewing,
  pointsEnd,
  resolveDOMNode,
  selectionSet,
  nodesInsert,
} from '../../core';
import { getEditorViewAuthored } from '../../core/view-authored-state';

export type TrailingBlockPointerDown =
  | Readonly<{ eligible: true; x: number; y: number }>
  | Readonly<{ eligible: false }>;

export const captureTrailingBlockPointerDown = (
  ev: Pick<
    PointerEvent,
    'button' | 'clientX' | 'clientY' | 'defaultPrevented' | 'target'
  >,
  surface: EventTarget
): TrailingBlockPointerDown =>
  !ev.defaultPrevented && ev.button === 0 && ev.target === surface
    ? { eligible: true, x: ev.clientX, y: ev.clientY }
    : { eligible: false };

export const isEligibleTrailingBlockClick = (
  down: TrailingBlockPointerDown | null,
  ev: Pick<
    MouseEvent,
    | 'altKey'
    | 'button'
    | 'clientX'
    | 'clientY'
    | 'ctrlKey'
    | 'defaultPrevented'
    | 'metaKey'
    | 'shiftKey'
    | 'target'
  >,
  surface: HTMLElement
): boolean => {
  if (
    ev.defaultPrevented ||
    ev.button !== 0 ||
    ev.shiftKey ||
    ev.metaKey ||
    ev.ctrlKey ||
    ev.altKey ||
    ev.target !== surface ||
    down?.eligible === false ||
    (down?.eligible &&
      Math.max(Math.abs(ev.clientX - down.x), Math.abs(ev.clientY - down.y)) >=
        4)
  ) {
    return false;
  }
  if (down === null) {
    const sel = surface.ownerDocument.defaultView?.getSelection();
    if (
      sel &&
      !sel.isCollapsed &&
      sel.anchorNode &&
      surface.contains(sel.anchorNode)
    ) {
      return false;
    }
  }
  return true;
};

export const isTrailingBlockScrollbarClick = (
  el: HTMLElement,
  clientX: number,
  clientY: number
): boolean => {
  const box = el.getBoundingClientRect();
  const scale = (rect: number, off: number) =>
    off && Math.abs(rect - off) >= 1 ? rect / off : 1;
  const x =
    (clientX - box.left) / scale(box.width, el.offsetWidth) - el.clientLeft;
  const y =
    (clientY - box.top) / scale(box.height, el.offsetHeight) - el.clientTop;
  return (
    (el.scrollHeight > el.clientHeight && (x < 0 || x >= el.clientWidth)) ||
    (el.scrollWidth > el.clientWidth && y >= el.clientHeight)
  );
};

export const tryFocusOrAppendTrailingBlockBelow = (
  editor: CoreEditor,
  clientY: number
): boolean => {
  const entry = editor.kit.pluginsByKey.get('trailingBlock');
  if (
    !entry ||
    editor.kit.pluginsByKey.has('singleBlock') ||
    editor.kit.pluginsByKey.has('singleLine') ||
    editor.state.readOnly ||
    isEditorViewing(editor)
  ) {
    return false;
  }
  const av = getEditorViewAuthored(editor);
  const ap = av
    ? undefined
    : (editor.getPort(AuthoredPolicyPort) as
        | { getMode?: () => string; getViewMode?: () => string }
        | undefined);
  const vm = ap?.getViewMode?.();
  if (av ? av.preview !== undefined : vm === 'accepted' || vm === 'proposed') {
    return false;
  }

  const vr = editor.state.root;
  const root = vr === 'main' ? undefined : vr;
  const total = blockCount(editor, root);
  const lastIdx = total - 1;
  const last = total > 0 ? blockAt(editor, lastIdx, root) : null;
  if (total > 0) {
    const dom = last && resolveDOMNode(editor, last);
    if (!dom) return false;
    const rect = dom.getBoundingClientRect();
    if ((!rect.width && !rect.height) || clientY <= rect.bottom) return false;
  }

  const rawType = entry.options.type;
  const type = typeof rawType === 'string' && rawType ? rawType : 'paragraph';
  const emptyPlain = Boolean(
    last &&
    isElementNode(last) &&
    last.type === type &&
    !last.listType &&
    !last.listStyleType &&
    !last.indent &&
    !last.align &&
    !last.textAlign &&
    !last.locked &&
    last.children.length === 1 &&
    isTextNode(last.children[0]) &&
    !last.children[0].text.length
  );

  if (av?.intent === 'propose' || ap?.getMode?.() === 'suggesting') {
    const end = pointsEnd(editor, [], root);
    if (!end) return false;
    editor.update((tx) => {
      selectionSet(tx, end);
    });
    focusEditor(editor, { preventScroll: true });
    return true;
  }
  const index = emptyPlain ? lastIdx : total;
  editor.tx(
    (tx) => {
      if (!emptyPlain) {
        nodesInsert(tx, [{ children: [{ text: '' }], type }], {
          at: [index],
          root,
        });
      }
      const pt = { offset: 0, path: [index, 0] };
      tx.setSelection({
        anchor: pt,
        focus: pt,
        kind: 'text',
        ...(root !== undefined && { root }),
      });
    },
    emptyPlain
      ? { origin: 'dom:selection', save: false }
      : { merge: false, origin: 'dom:padding-click' }
  );
  focusEditor(editor, { preventScroll: true });
  return true;
};
