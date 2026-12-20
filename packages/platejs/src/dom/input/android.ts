import { type Editor, HistoryReplayPort } from '../../core';
import { scrollCaretIntoVisualViewportHelper } from '../mount-scroll';
import { getActiveElement } from '../platform';

export function replayHistory(editor: Editor, redo: boolean) {
  const history = editor.getPort(HistoryReplayPort);
  if (!history) return false;
  if (redo) history.redo();
  else history.undo();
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
  let { height } = viewport;
  const isKeyboardOpen = () =>
    viewport.height > 0 && viewport.height < win.innerHeight - 40;
  const revealNow = () => {
    if (getActiveElement(doc) === editable) {
      scrollCaretIntoVisualViewportHelper(editable, scroller);
    }
  };
  const reveal = () => {
    if (isKeyboardOpen()) revealNow();
  };
  const resized = () => {
    const shrank = viewport.height < height - 1;
    ({ height } = viewport);
    if (shrank || isKeyboardOpen()) revealNow();
  };
  viewport.addEventListener('resize', resized);
  return {
    reveal,
    destroy() {
      viewport.removeEventListener('resize', resized);
    },
  };
}
