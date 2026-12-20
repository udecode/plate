import { HistoryReplayPort, isTextNode, pathEquals } from '../../core';
import { wordDeleteOffset } from './delete';
import type { InputKeydownAdvancedContext } from './keyboard-types';

export function runDeferredAndroidCtrlDelete(
  ctx: InputKeydownAdvancedContext,
  deferredType: string
): void {
  if (ctx.isReadOnly()) return;
  const curSel = ctx.getActiveSelection();
  const curIsRange =
    curSel !== null &&
    !(
      pathEquals(curSel.anchor.path, curSel.focus.path) &&
      curSel.anchor.offset === curSel.focus.offset
    );
  if (deferredType === 'deleteContentBackward') {
    ctx.handleCharDelete(false, curSel, curIsRange);
  } else {
    const pt = ctx.getActiveTextPoint();
    if (pt) {
      const leaf = ctx.readNode(pt.path);
      if (leaf && isTextNode(leaf) && pt.offset > 0) {
        const startOff = wordDeleteOffset(leaf.text, pt.offset, false);
        const delLen = pt.offset - startOff;
        if (delLen > 0) {
          ctx.deleteTextTx(
            pt.path,
            startOff,
            delLen,
            { offset: startOff, path: pt.path },
            'input:deleteWordBackward',
            true
          );
        }
      }
    }
  }
}

export function handleRichAndroidKeyUp(
  ctx: InputKeydownAdvancedContext,
  rawEvent: Event
): void {
  const event = rawEvent as KeyboardEvent;
  const lowerKey = event.key.toLowerCase();
  if (lowerKey === 'z' || event.code === 'KeyZ') {
    ctx.clearAndroidCtrlState();
    if (!ctx.isReadOnly()) {
      const hist = ctx.editor.getPort(HistoryReplayPort);
      if (hist) {
        if (event.shiftKey) hist.redo();
        else hist.undo();
        ctx.syncSelectionToDOM();
      }
    }
    return;
  }
  if (lowerKey === 'y' || event.code === 'KeyY') {
    ctx.clearAndroidCtrlState();
    if (!ctx.isReadOnly()) {
      const hist = ctx.editor.getPort(HistoryReplayPort);
      if (hist) {
        hist.redo();
        ctx.syncSelectionToDOM();
      }
    }
    return;
  }
  if (event.key === 'Backspace' || event.code === 'Backspace') {
    const deferred = ctx.getPendingAndroidCtrlDelete();
    ctx.clearAndroidCtrlState();
    if (deferred && !ctx.isReadOnly()) {
      runDeferredAndroidCtrlDelete(ctx, deferred.inputType);
    }
  }
}
