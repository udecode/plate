'use client';

import { RangeApi } from 'platejs';
import {
  type EditorElementProps,
  definePlugin,
  EditorRoot,
  EditorElement,
  useCreateEditor,
} from 'platejs/react';
import * as React from 'react';

import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { EditorKit } from '@/registry/components/editor/plugins';
import { editableVoidsValue } from '@/registry/examples/values/editable-voids-value';

export const EditableVoidPlugin = definePlugin('editableVoid', {
  schema: { element: { void: 'block' } },
});

const isAndroidBrowser = () =>
  typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);

function isOwnEditorEvent(event: {
  currentTarget: EventTarget | null;
  target: EventTarget | null;
}) {
  const { currentTarget, target } = event;
  if (!(currentTarget instanceof Element) || !(target instanceof Node)) {
    return false;
  }
  const el = target instanceof Element ? target : target.parentElement;

  return el?.closest('[data-editor="true"]') === currentTarget;
}

// On Android Chrome with Gboard and a hardware keyboard, Ctrl+Z while Gboard's
// IME undo stack is non-empty arrives as Unidentified(229) + deleteContentBackward
// before keyup('z'). Recording those IME deletions as forward edits makes the
// next real Ctrl+Z restore the undone text.
function useAndroidCtrlZUndoGuard(
  editor: ReturnType<typeof useCreateEditor<typeof EditorKit>>
) {
  const stateRef = React.useRef<{
    ctrlHeld: boolean;
    hadNativeCtrlKey: boolean;
    historyBefore: ReturnType<typeof editor.read.history> | null;
    imeEdits: number;
    sawImeKey: boolean;
  }>({
    ctrlHeld: false,
    hadNativeCtrlKey: false,
    historyBefore: null,
    imeEdits: 0,
    sawImeKey: false,
  });

  const resetPending = (keepHistory = false) => {
    const state = stateRef.current;
    state.hadNativeCtrlKey = false;
    state.historyBefore = keepHistory ? editor.read.history() : null;
    state.imeEdits = 0;
    state.sawImeKey = false;
  };

  return {
    onBlur: () => {
      stateRef.current.ctrlHeld = false;
      resetPending();
    },
    onDOMBeforeInput: (event: InputEvent) => {
      const state = stateRef.current;
      if (
        !isAndroidBrowser() ||
        !state.ctrlHeld ||
        !state.sawImeKey ||
        state.hadNativeCtrlKey ||
        !event.cancelable
      ) {
        return;
      }

      const targetRange = event.getTargetRanges?.()[0];
      const resolved = targetRange
        ? editor.api.dom.resolveRange(targetRange, { exactMatch: false })
        : null;
      const expanded = resolved && RangeApi.isExpanded(resolved);

      if (
        event.inputType === 'deleteContentBackward' ||
        event.inputType === 'deleteWordBackward'
      ) {
        event.preventDefault();
        state.historyBefore ??= editor.read.history();
        editor.update({ history: 'isolate' }, (tx) => {
          if (expanded) tx.text.delete({ at: resolved });
          else {
            tx.text.deleteBackward({
              unit:
                event.inputType === 'deleteWordBackward' ? 'word' : 'character',
            });
          }
        });
        state.imeEdits += 1;
      } else if (
        (event.inputType === 'insertText' ||
          event.inputType === 'insertReplacementText') &&
        typeof event.data === 'string' &&
        event.data.length > 0
      ) {
        const text = event.data;
        event.preventDefault();
        state.historyBefore ??= editor.read.history();
        editor.update({ history: 'isolate' }, (tx) => {
          if (expanded) {
            tx.text.delete({ at: resolved });
            tx.text.insert(text, { at: RangeApi.start(resolved) });
          } else {
            tx.text.insert(text);
          }
        });
        state.imeEdits += 1;
      }
    },
    onKeyDownCapture: (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (!isAndroidBrowser() || !isOwnEditorEvent(event)) return;
      const state = stateRef.current;

      if (event.key === 'Control') {
        if (!state.ctrlHeld) {
          state.ctrlHeld = true;
          resetPending(true);
        }
        return;
      }
      if (!state.ctrlHeld) {
        resetPending();
        return;
      }
      if (event.key === 'Unidentified') {
        state.sawImeKey = true;
      } else {
        state.hadNativeCtrlKey = true;
        state.historyBefore = null;
        state.imeEdits = 0;
      }
    },
    onKeyUpCapture: (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (!isAndroidBrowser() || !isOwnEditorEvent(event)) return;
      const state = stateRef.current;

      if (event.key === 'Control') {
        state.ctrlHeld = false;
        return;
      }
      if (event.key === 'Unidentified') return;

      if (
        (event.key.toLowerCase() === 'z' || event.code === 'KeyZ') &&
        !event.shiftKey &&
        !event.altKey &&
        !event.metaKey &&
        !state.hadNativeCtrlKey &&
        state.imeEdits > 0 &&
        state.historyBefore !== null
      ) {
        const { historyBefore } = state;
        const expectedUndos = historyBefore.undos.length;
        let reverted = 0;

        while (
          reverted < state.imeEdits &&
          editor.read.history().undos.length > expectedUndos
        ) {
          editor.api.history.undo();
          reverted += 1;
        }
        editor.update((tx) => {
          tx.history.restore(historyBefore);
        });
        if (historyBefore.undos.length > 0) editor.api.history.undo();
      }
      resetPending(state.ctrlHeld);
    },
  };
}

export function EditableVoidElement({
  children,
  ...props
}: EditorElementProps<typeof EditableVoidPlugin>) {
  const [inputValue, setInputValue] = React.useState('');
  const id = React.useId();
  const nameId = `${id}-name`;
  const handedLabelId = `${id}-handed`;
  const leftId = `${id}-left`;
  const rightId = `${id}-right`;
  const aboutLabelId = `${id}-about`;

  const editor = useCreateEditor({
    plugins: EditorKit,
  });
  const nestedUndoGuard = useAndroidCtrlZUndoGuard(editor);

  return (
    // Need contentEditable=false or Firefox has issues with certain input types.
    <EditorElement
      {...props}
      attributes={{ ...props.attributes, contentEditable: false }}
    >
      <div className="mt-2 grid gap-6 rounded-md border p-6 shadow-sm">
        <div className="grid gap-2">
          <Label htmlFor={nameId}>Name:</Label>
          <Input
            id={nameId}
            className="my-2"
            value={inputValue}
            onChange={(e) => {
              setInputValue(e.target.value);
            }}
            placeholder="Name"
            type="text"
          />
        </div>

        <div className="grid w-full max-w-sm items-center gap-2">
          <Label id={handedLabelId}>Left or right handed:</Label>

          <RadioGroup aria-labelledby={handedLabelId} defaultValue="r1">
            <div className="flex items-center space-x-2">
              <RadioGroupItem id={leftId} value="r1" />
              <Label htmlFor={leftId}>Left</Label>
            </div>
            <div className="flex items-center space-x-2">
              <RadioGroupItem id={rightId} value="r2" />
              <Label htmlFor={rightId}>Right</Label>
            </div>
          </RadioGroup>
        </div>

        <div className="grid gap-2">
          <Label id={aboutLabelId}>Tell us about yourself:</Label>

          <EditorRoot
            editor={editor}
            // initialValue={basicBlocksValue}
          >
            <EditorFrame className="h-auto">
              <EditorContainer>
                <Editor aria-labelledby={aboutLabelId} {...nestedUndoGuard} />
              </EditorContainer>
            </EditorFrame>
          </EditorRoot>
        </div>
      </div>
      {children}
    </EditorElement>
  );
}

export default function EditableVoidsDemo() {
  const editor = useCreateEditor({
    plugins: [
      ...EditorKit,
      EditableVoidPlugin.configure({ component: EditableVoidElement }),
    ],
    initialValue: editableVoidsValue,
  });
  const outerUndoGuard = useAndroidCtrlZUndoGuard(editor);

  return (
    <EditorRoot editor={editor}>
      <EditorFrame>
        <EditorContainer>
          <Editor {...outerUndoGuard} />
        </EditorContainer>
      </EditorFrame>
    </EditorRoot>
  );
}
