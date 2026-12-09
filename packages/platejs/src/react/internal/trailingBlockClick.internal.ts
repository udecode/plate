import { isAuthoredPreview } from '../../facade';
import { getCompiledPlatePlugin } from '../../internal/plugin/compilePlateModel';
import { PLUGINS } from '../../utils/plate-keys';
import { focusOrAppendTrailingBlock } from '../../utils/plugins/trailingBlock.internal';
import type { Editor } from '../editor/Editor';

const TRAILING_CLICK_DRAG_DISTANCE = 4;

export const isPointDrag = (
  start: Readonly<{ x: number; y: number }> | null,
  end: Readonly<{ x: number; y: number }>
): boolean =>
  start !== null &&
  Math.max(Math.abs(end.x - start.x), Math.abs(end.y - start.y)) >=
    TRAILING_CLICK_DRAG_DISTANCE;

export const isScrollbarClick = (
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

const isPointBelowLastTopLevelBlock = (
  editor: Editor,
  clientY: number
): boolean => {
  const lastEntry = editor.read.nodes.last([], { level: 0 });

  if (!lastEntry) return true;

  const lastDom = editor.api.dom.resolveDOMNode(lastEntry[0]);

  if (!lastDom) return false;

  const lastRect = lastDom.getBoundingClientRect();

  if (lastRect.width === 0 && lastRect.height === 0) return false;

  return clientY > lastRect.bottom;
};

export const tryFocusOrAppendTrailingBlockBelow = (
  editor: Editor,
  clientY: number
): boolean => {
  if (!getCompiledPlatePlugin(editor, PLUGINS.trailingBlock)) return false;
  if (editor.read.view.isReadOnly() || isAuthoredPreview(editor)) return false;
  if (!isPointBelowLastTopLevelBlock(editor, clientY)) return false;
  if (!focusOrAppendTrailingBlock(editor)) return false;

  editor.api.dom.focus();

  return true;
};
