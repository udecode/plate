import { type Editor, HistoryReplayPort } from '../../core';
import { scrollCaretIntoVisualViewportHelper } from '../mount-scroll';
import { getActiveElement } from '../platform';

export function replayHistory(editor: Editor, redo: boolean) {
  const history = editor.getPort(HistoryReplayPort);
  if (!history) return false;
  history[redo ? 'redo' : 'undo']();
  return true;
}

/** Android may identify a shortcut only when the hardware key is released. */
export function historyKey(event: KeyboardEvent, ctrl = false) {
  if (!(ctrl || event.metaKey || event.ctrlKey) || event.altKey) {
    return undefined;
  }
  const key = event.key?.toLowerCase();
  if (key === 'z' || event.code === 'KeyZ') return event.shiftKey;
  if (!event.shiftKey && (key === 'y' || event.code === 'KeyY')) return true;
  return undefined;
}

/** Keep the focused caret above a software keyboard without moving the selection. */
export function watchKeyboard(
  editable: HTMLElement,
  scroller?: HTMLElement | null
) {
  const doc = editable.ownerDocument;
  const win = doc.defaultView;
  const viewport = win?.visualViewport;
  if (!win || !viewport) return undefined;
  let height: number | undefined;
  const syncViewport = (isResize: boolean) => {
    const current = viewport.height;
    const prev = height;
    height = current;
    const shrank =
      prev === undefined ? isResize && current > 0 : current < prev - 1;
    if (
      (shrank || (current > 0 && current < win.innerHeight - 40)) &&
      getActiveElement(doc) === editable
    ) {
      scrollCaretIntoVisualViewportHelper(editable, scroller);
    }
  };
  const onFocus = () => syncViewport(false);
  const onResize = () => syncViewport(true);
  editable.addEventListener('focusin', onFocus);
  viewport.addEventListener('resize', onResize);
  return {
    destroy() {
      editable.removeEventListener('focusin', onFocus);
      viewport.removeEventListener('resize', onResize);
    },
    reveal: onFocus,
  };
}
