import type { ExternalTextAdapter, ExternalTextSelection } from 'platejs/react';

const readSelection = (input: HTMLTextAreaElement): ExternalTextSelection =>
  input.selectionDirection === 'backward'
    ? { anchor: input.selectionEnd, focus: input.selectionStart }
    : { anchor: input.selectionStart, focus: input.selectionEnd };

// A textarea is a small protocol example, not a large-document editor.
export const textareaAdapter: ExternalTextAdapter = {
  mount({ actions, host, state }) {
    const input = host.ownerDocument.createElement('textarea');
    const controller = new AbortController();
    const options = { signal: controller.signal };
    let current = state;
    let composing = false;
    let applying = false;
    input.rows = 6;
    input.spellcheck = false;
    input.className =
      'w-full resize-y rounded-md border border-input bg-background px-3 py-2 font-mono text-sm outline-none focus:border-ring focus:ring-2 focus:ring-ring/30';
    input.value = state.text;

    const writeSelection = (selection: ExternalTextSelection) => {
      const native = readSelection(input);
      if (
        native.anchor === selection.anchor &&
        native.focus === selection.focus
      ) {
        return;
      }
      input.setSelectionRange(
        Math.min(selection.anchor, selection.focus),
        Math.max(selection.anchor, selection.focus),
        selection.anchor > selection.focus ? 'backward' : 'forward'
      );
    };
    const syncSelection = () => {
      if (applying || input.ownerDocument.activeElement !== input) return;
      const selection = readSelection(input);
      if (
        selection.anchor === current.selection?.anchor &&
        selection.focus === current.selection?.focus
      ) {
        return;
      }
      actions.select({ baseVersion: current.version, selection });
    };
    const paintState = () => {
      input.setAttribute(
        'aria-label',
        host.getAttribute('aria-label') ?? 'External text'
      );
      input.readOnly = current.readOnly;
      input.dataset.selectionMode = current.selection?.mode ?? 'none';
      input.dataset.selectionAnchor = String(current.selection?.anchor ?? -1);
      input.dataset.selectionFocus = String(current.selection?.focus ?? -1);
      input.dataset.decorations = String(current.decorations.length);
      input.dataset.version = String(current.version);
      input.style.backgroundColor =
        current.selection?.mode === 'model'
          ? 'color-mix(in srgb, Highlight 12%, Canvas)'
          : '';
      if (current.selection?.mode === 'native') {
        writeSelection(current.selection);
      }
    };
    const dispatchInput = (
      intent: 'composition' | 'cut' | 'drop' | 'input' | 'paste'
    ) => {
      if (applying || input.value === current.text) return;
      if (current.readOnly) {
        input.value = current.text;
        return;
      }
      const before = current.text;
      const after = input.value;
      let from = 0;
      let to = before.length;
      let end = after.length;
      // Native textarea input exposes values, not patches. This demo diff belongs
      // to the adapter; Plite derives its outbound patches from canonical changes.
      while (from < to && from < end && before[from] === after[from]) from += 1;
      while (to > from && end > from && before[to - 1] === after[end - 1]) {
        to -= 1;
        end -= 1;
      }
      actions.dispatch({
        baseVersion: current.version,
        changes: [{ from, to, insert: after.slice(from, end) }],
        intent,
        selection: readSelection(input),
      });
    };
    const insert = (text: string, intent: 'cut' | 'drop' | 'paste') => {
      if (current.readOnly) return;
      input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end');
      dispatchInput(intent);
    };

    input.addEventListener('focus', syncSelection, options);
    input.addEventListener('select', syncSelection, options);
    input.addEventListener('keyup', syncSelection, options);
    input.addEventListener('mouseup', syncSelection, options);
    input.addEventListener(
      'input',
      (event) =>
        dispatchInput(composing || event.isComposing ? 'composition' : 'input'),
      options
    );
    input.addEventListener(
      'beforeinput',
      (event) => {
        if (
          event.inputType === 'historyUndo' ||
          event.inputType === 'historyRedo'
        ) {
          event.preventDefault();
          actions.history(event.inputType === 'historyUndo' ? 'undo' : 'redo');
        }
      },
      options
    );
    input.addEventListener(
      'compositionstart',
      () => {
        composing = true;
        actions.composition('start');
      },
      options
    );
    input.addEventListener(
      'compositionend',
      () => {
        dispatchInput('composition');
        composing = false;
        actions.composition('end');
      },
      options
    );
    const handleKey = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        typeof event.key === 'string' &&
        event.key.toLowerCase() === 'z'
      ) {
        event.preventDefault();
        actions.history(event.shiftKey ? 'redo' : 'undo');
        return;
      }
      if (
        composing ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return;
      }
      const selection = readSelection(input);
      const backward =
        event.key === 'ArrowLeft' ||
        event.key === 'ArrowUp' ||
        event.key === 'Backspace';
      const forward =
        event.key === 'ArrowRight' ||
        event.key === 'ArrowDown' ||
        event.key === 'Delete';
      const atStart = selection.focus === 0;
      const atEnd = selection.focus === input.value.length;
      if (!(backward && atStart) && !(forward && atEnd)) return;
      const direction = backward ? 'backward' : 'forward';
      if (event.key === 'Backspace' || event.key === 'Delete') {
        if (selection.anchor !== selection.focus || current.readOnly) return;
        event.preventDefault();
        syncSelection();
        actions.deleteOut({ baseVersion: current.version, direction });
      } else if (selection.anchor === selection.focus || event.shiftKey) {
        event.preventDefault();
        syncSelection();
        actions.navigateOut({
          baseVersion: current.version,
          direction,
          extend: event.shiftKey,
        });
      }
    };
    input.addEventListener(
      'keydown',
      (event) => {
        handleKey(event);
        if (event.defaultPrevented || composing || event.isComposing) return;
        syncSelection();
        actions.yieldKey(event);
      },
      options
    );
    input.addEventListener(
      'copy',
      (event) => {
        event.preventDefault();
        event.clipboardData?.setData(
          'text/plain',
          current.text.slice(input.selectionStart, input.selectionEnd)
        );
      },
      options
    );
    input.addEventListener(
      'cut',
      (event) => {
        event.preventDefault();
        event.clipboardData?.setData(
          'text/plain',
          current.text.slice(input.selectionStart, input.selectionEnd)
        );
        insert('', 'cut');
      },
      options
    );
    input.addEventListener(
      'paste',
      (event) => {
        event.preventDefault();
        insert(event.clipboardData?.getData('text/plain') ?? '', 'paste');
      },
      options
    );
    input.addEventListener(
      'dragstart',
      (event) => {
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy';
      },
      options
    );
    input.addEventListener(
      'dragover',
      (event) => {
        if (current.readOnly) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      },
      options
    );
    input.addEventListener(
      'drop',
      (event) => {
        event.preventDefault();
        insert(event.dataTransfer?.getData('text/plain') ?? '', 'drop');
      },
      options
    );
    host.append(input);
    paintState();
    return {
      destroy() {
        controller.abort();
        input.remove();
      },
      focus() {
        if (current.selection) writeSelection(current.selection);
        input.focus({ preventScroll: true });
      },
      update({ changes, state: next }) {
        applying = true;
        try {
          if (changes === null) {
            composing = false;
            input.value = next.text;
          } else {
            for (const change of [...changes].reverse()) {
              input.setRangeText(
                change.insert,
                change.from,
                change.to,
                'preserve'
              );
            }
          }
          current = next;
          paintState();
        } finally {
          applying = false;
        }
      },
    };
  },
};
