import {
  type Editor as CoreEditor,
  AuthoredPolicyPort,
  isElementNode,
  isTextNode,
} from '../../core';
import { getEditorViewAuthored } from '../../view/authored-state';

const TRAILING_CLICK_DRAG_DISTANCE = 4;

export type TrailingBlockPointerDown =
  | Readonly<{ eligible: true; x: number; y: number }>
  | Readonly<{ eligible: false }>;

export const isTrailingBlockPointDrag = (
  start: Readonly<{ x: number; y: number }> | null,
  end: Readonly<{ x: number; y: number }>
): boolean =>
  start !== null &&
  Math.max(Math.abs(end.x - start.x), Math.abs(end.y - start.y)) >=
    TRAILING_CLICK_DRAG_DISTANCE;

export const captureTrailingBlockPointerDown = (
  event: Readonly<{
    button: number;
    clientX: number;
    clientY: number;
    defaultPrevented: boolean;
    target: EventTarget | null;
  }>,
  surface: EventTarget
): TrailingBlockPointerDown =>
  !event.defaultPrevented && event.button === 0 && event.target === surface
    ? { eligible: true, x: event.clientX, y: event.clientY }
    : { eligible: false };

export const isEligibleTrailingBlockClick = (
  pointerDown: TrailingBlockPointerDown | null,
  event: Readonly<{
    altKey: boolean;
    button: number;
    clientX: number;
    clientY: number;
    ctrlKey: boolean;
    defaultPrevented: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    target: EventTarget | null;
  }>,
  surface: HTMLElement
): boolean => {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.shiftKey ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.target !== surface ||
    pointerDown?.eligible === false ||
    isTrailingBlockPointDrag(pointerDown?.eligible ? pointerDown : null, {
      x: event.clientX,
      y: event.clientY,
    })
  ) {
    return false;
  }
  if (pointerDown === null) {
    const domSelection = surface.ownerDocument.defaultView?.getSelection();
    if (
      domSelection &&
      !domSelection.isCollapsed &&
      domSelection.anchorNode &&
      surface.contains(domSelection.anchorNode)
    ) {
      return false;
    }
  }
  return true;
};

export const isTrailingBlockScrollbarClick = (
  element: HTMLElement,
  clientX: number,
  clientY: number
): boolean => {
  const box = element.getBoundingClientRect();
  const scaleX =
    element.offsetWidth && Math.abs(box.width - element.offsetWidth) >= 1
      ? box.width / element.offsetWidth
      : 1;
  const scaleY =
    element.offsetHeight && Math.abs(box.height - element.offsetHeight) >= 1
      ? box.height / element.offsetHeight
      : 1;
  const x = (clientX - box.left) / scaleX - element.clientLeft;
  const y = (clientY - box.top) / scaleY - element.clientTop;
  return (
    (element.scrollHeight > element.clientHeight &&
      (x < 0 || x >= element.clientWidth)) ||
    (element.scrollWidth > element.clientWidth && y >= element.clientHeight)
  );
};

export const tryFocusOrAppendTrailingBlockBelow = (
  editor: CoreEditor,
  clientY: number
): boolean => {
  const trailingEntry = editor.kit.pluginsByKey.get('trailingBlock');
  if (!trailingEntry || editor.kit.pluginsByKey.has('singleBlock')) {
    return false;
  }
  if (editor.read.view.isReadOnly() || editor.read.view.isViewing()) {
    return false;
  }
  const authoredView = getEditorViewAuthored(editor);
  const authoredPort = authoredView
    ? undefined
    : (editor.getPort(AuthoredPolicyPort) as
        | {
            readonly getMode?: () => 'editing' | 'suggesting';
            readonly getViewMode?: () => 'accepted' | 'proposed' | 'raw';
          }
        | undefined);
  const authoredViewMode = authoredPort?.getViewMode?.();
  const isAuthoredPreview = authoredView
    ? 'preview' in authoredView && authoredView.preview !== undefined
    : authoredViewMode === 'accepted' || authoredViewMode === 'proposed';
  if (isAuthoredPreview) return false;

  const viewRoot = editor.read.view.root();
  const normRoot = viewRoot === 'main' ? undefined : viewRoot;
  const totalBlocks = editor.read.blockCount(normRoot);
  const lastIdx = totalBlocks - 1;
  const lastBlock =
    totalBlocks > 0 ? editor.read.blockAt(lastIdx, normRoot) : null;
  if (totalBlocks > 0) {
    const lastDom = lastBlock && editor.api?.dom?.resolveDOMNode?.(lastBlock);
    if (!lastDom) return false;
    const lastRect = lastDom.getBoundingClientRect();
    if (lastRect.width === 0 && lastRect.height === 0) return false;
    if (clientY <= lastRect.bottom) return false;
  }

  const rawType = trailingEntry.options.type;
  const trailingType =
    typeof rawType === 'string' && rawType.length > 0 ? rawType : 'paragraph';

  const isTrailingEmptyPlainPara = Boolean(
    lastBlock &&
    isElementNode(lastBlock) &&
    lastBlock.type === trailingType &&
    !lastBlock.listType &&
    !lastBlock.listStyleType &&
    !lastBlock.indent &&
    !lastBlock.align &&
    !lastBlock.textAlign &&
    !lastBlock.locked &&
    lastBlock.children.length === 1 &&
    isTextNode(lastBlock.children[0]) &&
    lastBlock.children[0].text.length === 0
  );

  if (
    authoredView?.intent === 'propose' ||
    authoredPort?.getMode?.() === 'suggesting'
  ) {
    const end = editor.read.points.end([], normRoot);
    if (!end) return false;
    editor.update.selection.set(end);
    editor.api.dom.focus({ preventScroll: true });
    return true;
  }
  const index = isTrailingEmptyPlainPara ? lastIdx : totalBlocks;
  editor.tx(
    (tx) => {
      if (!isTrailingEmptyPlainPara) {
        tx.insertNodes(
          [],
          index,
          [{ children: [{ text: '' }], type: trailingType }],
          normRoot
        );
      }
      tx.setSelection({
        anchor: { offset: 0, path: [index, 0] },
        focus: { offset: 0, path: [index, 0] },
        kind: 'text',
        ...(normRoot !== undefined ? { root: normRoot } : {}),
      });
    },
    isTrailingEmptyPlainPara
      ? { origin: 'dom:selection', save: false }
      : { merge: false, origin: 'dom:padding-click' }
  );
  editor.api?.dom?.focus?.({ preventScroll: true });
  return true;
};
