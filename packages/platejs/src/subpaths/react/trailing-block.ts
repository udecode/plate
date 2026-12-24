import {
  AuthoredPolicyPort,
  blockAt,
  blockCount,
  type Descendant,
  type Editor as CoreEditor,
  focusEditor,
  isEditorViewing,
  isElementNode,
  isTextNode,
  resolveDOMNode,
} from '../../core';
import { pathInsertChildren } from '../../core/verbs/path-ops';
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

export const selectLastTextPoint = (
  editor: CoreEditor,
  root?: string
): boolean => {
  const total = blockCount(editor, root);
  const lastIdx = total - 1;
  let cur: Descendant | null =
    total > 0 ? blockAt(editor, lastIdx, root) : null;
  const endPath: number[] = cur ? [lastIdx] : [];
  while (cur && isElementNode(cur) && cur.children.length) {
    const ci = cur.children.length - 1;
    endPath.push(ci);
    cur = cur.children[ci];
  }
  if (!cur || !isTextNode(cur)) return false;
  const end = {
    offset: cur.text.length,
    path: endPath,
    ...(root !== undefined && { root }),
  };
  editor.update((tx) => {
    tx.setSelection({
      anchor: end,
      focus: end,
      kind: 'text',
      ...(root !== undefined && { root }),
    });
  });
  return true;
};

export const tryFocusOrAppendTrailingBlockBelow = (
  editor: CoreEditor,
  clientY: number
): boolean => {
  const keys = editor.state.plugins.pluginKeys;
  if (
    !keys.has('trailingBlock') ||
    keys.has('singleBlock') ||
    keys.has('singleLine') ||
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

  const rawType = (
    editor.state.plugins.pluginOptions.get('trailingBlock') as
      | { readonly type?: unknown }
      | undefined
  )?.type;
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
    if (!selectLastTextPoint(editor, root)) return false;
    focusEditor(editor, { preventScroll: true });
    return true;
  }
  const index = emptyPlain ? lastIdx : total;
  editor.tx(
    (tx) => {
      if (!emptyPlain) {
        pathInsertChildren(
          tx,
          [],
          index,
          [{ children: [{ text: '' }], type }],
          root
        );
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
