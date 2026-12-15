import {
  type Editor,
  HistoryReplayPort,
  isElementNode,
  isTextNode,
  type Point,
} from '../core';
import type {
  ForeignSurfaceRegistry,
  MountedBlockSlotView,
  MountEditorOptions,
} from './types';

function formatShortcut(event: KeyboardEvent): string {
  const parts: string[] = [];
  if (event.metaKey || event.ctrlKey) parts.push('Mod');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  parts.push(key);
  return parts.join('+');
}

export function attachInputController(
  editable: HTMLElement,
  editor: Editor,
  slotView: MountedBlockSlotView,
  foreignSurfaces: ForeignSurfaceRegistry,
  options: MountEditorOptions
): () => void {
  const { root } = options;
  let composing = false;

  const getActiveTextPoint = (): Point => {
    const sel = editor.read.selection();
    if (sel && sel.kind === 'text' && sel.root === root) {
      return sel.anchor;
    }
    const children = editor.read.children(root);
    const first = children[0];
    if (first && isElementNode(first) && first.children.length > 0) {
      const leaf = first.children[0];
      return {
        offset: isTextNode(leaf) ? leaf.text.length : 0,
        path: [0, 0],
      };
    }
    return { offset: 0, path: [0, 0] };
  };

  const onCompositionStart = (event: Event) => {
    if (foreignSurfaces.contains(event.target)) return;
    composing = true;
    const pt = getActiveTextPoint();
    slotView.pinBlock?.(pt.path[0] ?? 0, 'composition');
  };

  const onCompositionEnd = (event: Event) => {
    if (foreignSurfaces.contains(event.target)) return;
    composing = false;
    slotView.clearPins?.('composition');
  };

  const onBeforeInput = (rawEvent: Event) => {
    if (options.readOnly || composing) return;
    if (foreignSurfaces.contains(rawEvent.target)) return;
    const event = rawEvent as InputEvent;
    const { inputType } = event;
    const pt = getActiveTextPoint();

    if (inputType === 'insertText' && typeof event.data === 'string') {
      // native-override: vNext DOM controller routes beforeinput text inserts through canonical steps
      event.preventDefault();
      const inserted = event.data;
      editor.tx(
        (tx) => {
          tx.insertText(pt.path, pt.offset, inserted, root);
          const nextPt: Point = {
            offset: pt.offset + inserted.length,
            path: pt.path,
          };
          tx.setSelection({
            anchor: nextPt,
            focus: nextPt,
            kind: 'text',
            ...(root !== undefined ? { root } : {}),
          });
        },
        { merge: true, origin: 'input:insertText' }
      );
      // Run matching inputRules from compiled kit
      const leaf = editor.read.node(pt.path, root);
      if (leaf && isTextNode(leaf) && editor.kit.inputRules.length > 0) {
        const beforeCursor = leaf.text.slice(0, pt.offset + inserted.length);
        for (const rule of editor.kit.inputRules) {
          const match = beforeCursor.match(rule.match);
          if (match) {
            const handled = rule.run(editor, match, {
              offset: pt.offset + inserted.length,
              path: pt.path,
            });
            if (handled) break;
          }
        }
      }
      return;
    }

    if (inputType === 'deleteContentBackward' && pt.offset > 0) {
      // native-override: canonical backward deletion through vNext step pipeline
      event.preventDefault();
      editor.tx(
        (tx) => {
          tx.deleteText(pt.path, pt.offset - 1, 1, root);
          const nextPt: Point = { offset: pt.offset - 1, path: pt.path };
          tx.setSelection({
            anchor: nextPt,
            focus: nextPt,
            kind: 'text',
            ...(root !== undefined ? { root } : {}),
          });
        },
        { merge: true, origin: 'input:deleteBackward' }
      );
      return;
    }

    if (inputType === 'insertParagraph') {
      // native-override: canonical paragraph split through vNext step pipeline
      event.preventDefault();
      editor.tx(
        (tx) => {
          tx.splitNode(pt.path, pt.offset, undefined, root);
          const nextBlockIdx = (pt.path[0] ?? 0) + 1;
          const nextPt: Point = { offset: 0, path: [nextBlockIdx, 0] };
          tx.setSelection({
            anchor: nextPt,
            focus: nextPt,
            kind: 'text',
            ...(root !== undefined ? { root } : {}),
          });
        },
        { merge: false, origin: 'input:insertParagraph' }
      );
      return;
    }

    if (inputType === 'historyUndo') {
      // native-override: route browser historyUndo to vNext HistoryReplayPort
      event.preventDefault();
      editor.getPort(HistoryReplayPort)?.undo();
      return;
    }

    if (inputType === 'historyRedo') {
      // native-override: route browser historyRedo to vNext HistoryReplayPort
      event.preventDefault();
      editor.getPort(HistoryReplayPort)?.redo();
    }
  };

  const onKeyDown = (rawEvent: Event) => {
    if (options.readOnly || composing) return;
    if (foreignSurfaces.contains(rawEvent.target)) return;
    const event = rawEvent as KeyboardEvent;
    const combo = formatShortcut(event);
    const bindings = editor.kit.shortcuts.get(combo);
    if (!bindings || bindings.length === 0) return;

    for (const b of bindings) {
      const entry = editor.kit.pluginsByKey.get(b.pluginKey);
      if (!entry) continue;
      const access = editor.use(entry.handle);
      const handled = b.handler({
        editor,
        options: access.options,
        state: access.state,
      });
      if (handled) {
        // native-override: plugin keyboard shortcut explicitly handled keydown
        event.preventDefault();
        break;
      }
    }
  };

  const onPaste = (rawEvent: Event) => {
    if (options.readOnly) return;
    if (foreignSurfaces.contains(rawEvent.target)) return;
    const event = rawEvent as ClipboardEvent;
    const text = event.clipboardData?.getData('text/plain');
    if (!text) return;
    // native-override: canonical clipboard plain-text paste into vNext steps
    event.preventDefault();
    const pt = getActiveTextPoint();
    editor.tx(
      (tx) => {
        tx.insertText(pt.path, pt.offset, text, root);
        const nextPt: Point = {
          offset: pt.offset + text.length,
          path: pt.path,
        };
        tx.setSelection({
          anchor: nextPt,
          focus: nextPt,
          kind: 'text',
          ...(root !== undefined ? { root } : {}),
        });
      },
      { merge: false, origin: 'clipboard:paste' }
    );
  };

  // Lane 2 delegated root click handler for DOM-owned semantic spans & links
  const onClick = (rawEvent: Event) => {
    if (!options.onSemanticClick) return;
    if (foreignSurfaces.contains(rawEvent.target)) return;
    const event = rawEvent as MouseEvent;
    let cur = event.target as HTMLElement | null;
    while (cur && cur !== editable) {
      for (const attr of [
        'data-comment-id',
        'data-suggestion-id',
        'data-semantic-link',
      ]) {
        const val = cur.getAttribute?.(attr);
        if (val !== null && val !== undefined) {
          options.onSemanticClick({
            attrName: attr,
            attrValue: val,
            element: cur,
            event,
          });
          return;
        }
      }
      cur = cur.parentElement;
    }
  };

  editable.addEventListener('compositionstart', onCompositionStart);
  editable.addEventListener('compositionend', onCompositionEnd);
  editable.addEventListener('beforeinput', onBeforeInput);
  editable.addEventListener('keydown', onKeyDown);
  editable.addEventListener('paste', onPaste);
  editable.addEventListener('click', onClick);

  return () => {
    editable.removeEventListener('compositionstart', onCompositionStart);
    editable.removeEventListener('compositionend', onCompositionEnd);
    editable.removeEventListener('beforeinput', onBeforeInput);
    editable.removeEventListener('keydown', onKeyDown);
    editable.removeEventListener('paste', onPaste);
    editable.removeEventListener('click', onClick);
  };
}
