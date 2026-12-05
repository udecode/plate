import { definePlugin, RangeApi, schema } from 'plitejs';
import { history } from 'plitejs/history';
import {
  EditorContent,
  type RenderElementProps,
  type RenderLeafProps,
  type RenderVoidProps,
  EditorRoot,
  useChildRoot,
  useCreateEditor,
  useRootEditor,
} from 'plitejs/react';
import {
  type KeyboardEvent,
  type PointerEvent,
  useId,
  useRef,
  useState,
} from 'react';

import { Button, Icon, Toolbar } from './components';
import type {
  BlockQuoteElement,
  CustomElement,
  CustomValue,
  EditableVoidElement,
  ParagraphElement as ParagraphElementType,
} from './custom-types.d';

let editableVoidId = 0;

const paragraph = (text: string): ParagraphElementType => ({
  type: 'paragraph',
  children: [{ text }],
});

const nextEditableVoidRoot = () => {
  editableVoidId += 1;

  return `editable-void:${editableVoidId}:body`;
};

const createEditableVoid = (bodyRoot: string): EditableVoidElement => ({
  type: 'editable-void',
  childRoots: { body: bodyRoot },
  children: [{ text: '' }],
});

const createEditableVoidBody = (): CustomValue => [
  {
    type: 'paragraph',
    children: [
      { text: 'This is editable ' },
      { text: 'rich', bold: true },
      { text: ' text, much better than a ' },
      { text: '<textarea>', code: true },
      { text: '!' },
    ],
  },
  paragraph(
    "Since it's rich text, it can live in a same-runtime child root instead of a nested independent editor."
  ),
  {
    type: 'block-quote',
    children: [{ text: 'A wise quote.' }],
  },
];

const createEmptyEditableVoidBody = (): CustomValue => [paragraph('')];

const isAndroidBrowser = () =>
  typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);

const EditableVoidsExample = () => {
  const editor = useCreateEditor({
    plugins: [history(), editableVoid()],
    initialValue: {
      children: [
        {
          type: 'paragraph',
          children: [
            {
              text: 'In addition to nodes that contain editable text, you can insert void nodes, which can also contain editable elements, inputs, or rich same-runtime child roots.',
            },
          ],
        },
        createEditableVoid('editable-void:initial:body'),
        {
          type: 'paragraph',
          children: [
            {
              text: 'The editable void above stores its body in an extra root.',
            },
          ],
        },
      ],
      roots: {
        'editable-void:initial:body': createEditableVoidBody(),
      },
    },
  });

  const ctrlUndoRef = useRef<{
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

  const resetCtrlUndo = () => {
    const state = ctrlUndoRef.current;
    state.hadNativeCtrlKey = false;
    state.historyBefore = null;
    state.imeEdits = 0;
    state.sawImeKey = false;
  };

  // On Android Chrome with Gboard and a hardware keyboard, Ctrl+Z while Gboard's
  // IME undo stack is non-empty arrives as Unidentified(229) + deleteContentBackward
  // before keyup('z'). Isolate that edit so keyup('z') reverts it and replays one
  // model undo instead of pushing a forward deletion onto history.
  const handleKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!isAndroidBrowser()) return;
    const state = ctrlUndoRef.current;

    if (event.key === 'Control') {
      if (!state.ctrlHeld) {
        state.ctrlHeld = true;
        state.hadNativeCtrlKey = false;
        state.historyBefore = editor.read.history();
        state.imeEdits = 0;
        state.sawImeKey = false;
      }
      return;
    }
    if (state.ctrlHeld) {
      if (event.key === 'Unidentified') {
        state.sawImeKey = true;
      } else {
        state.hadNativeCtrlKey = true;
        state.historyBefore = null;
        state.imeEdits = 0;
      }
      return;
    }
    resetCtrlUndo();
  };

  const handleDOMBeforeInput = (event: InputEvent) => {
    const state = ctrlUndoRef.current;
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

    if (
      event.inputType === 'deleteContentBackward' ||
      event.inputType === 'deleteWordBackward'
    ) {
      event.preventDefault();
      state.historyBefore ??= editor.read.history();
      editor.update({ history: 'isolate' }, (tx) => {
        if (resolved && RangeApi.isExpanded(resolved)) {
          tx.text.delete({ at: resolved });
        } else {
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
        if (resolved && RangeApi.isExpanded(resolved)) {
          tx.text.delete({ at: resolved });
          tx.text.insert(text, { at: RangeApi.start(resolved) });
        } else {
          tx.text.insert(text);
        }
      });
      state.imeEdits += 1;
    }
  };

  const handleKeyUpCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!isAndroidBrowser()) return;
    const state = ctrlUndoRef.current;

    if (event.key === 'Control') {
      state.ctrlHeld = false;
      return;
    }
    if (event.key === 'Unidentified') {
      return;
    }

    const isZKey = event.key.toLowerCase() === 'z' || event.code === 'KeyZ';

    if (
      isZKey &&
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
      if (historyBefore.undos.length > 0) {
        editor.api.history.undo();
      }
    }

    if (state.ctrlHeld) {
      state.hadNativeCtrlKey = false;
      state.historyBefore = editor.read.history();
      state.imeEdits = 0;
      state.sawImeKey = false;
    } else {
      resetCtrlUndo();
    }
  };

  return (
    <EditorRoot editor={editor}>
      <Toolbar>
        <InsertEditableVoidButton />
      </Toolbar>

      <EditorContent
        onBlur={() => {
          ctrlUndoRef.current.ctrlHeld = false;
          resetCtrlUndo();
        }}
        onDOMBeforeInput={handleDOMBeforeInput}
        onKeyDownCapture={handleKeyDownCapture}
        onKeyUpCapture={handleKeyUpCapture}
        placeholder="Enter some text..."
        renderElement={renderElement}
        renderLeaf={renderLeaf}
        renderVoid={renderVoid}
      />
    </EditorRoot>
  );
};

const editableVoid = () =>
  definePlugin('editableVoids', {
    schema: {
      elements: {
        'editable-void': {
          contentRoots: {
            body: schema.content.not(schema.content.text()),
          },
          void: 'block',
        },
      },
    },
  });

const renderElement = (props: RenderElementProps<CustomElement>) => {
  switch (props.element.type) {
    case 'block-quote': {
      return (
        <BlockQuote {...(props as RenderElementProps<BlockQuoteElement>)} />
      );
    }
    case 'paragraph': {
      return (
        <ParagraphElement
          {...(props as RenderElementProps<ParagraphElementType>)}
        />
      );
    }
    default: {
      return <p {...props.attributes}>{props.children}</p>;
    }
  }
};

const renderVoid = ({ element, slots }: RenderVoidProps<CustomElement>) => {
  switch (element.type) {
    case 'editable-void': {
      return <EditableVoid element={element} slots={slots} />;
    }
    default: {
      return null;
    }
  }
};

const renderLeaf = (props: RenderLeafProps) => <Leaf {...props} />;

const Leaf = ({
  attributes,
  children: initialChildren,
  leaf,
}: RenderLeafProps) => {
  let children = initialChildren;
  if (leaf.bold) {
    children = <strong>{children}</strong>;
  }

  if (leaf.code) {
    children = <code>{children}</code>;
  }

  return <span {...attributes}>{children}</span>;
};

const BlockQuote = ({
  attributes,
  children,
}: RenderElementProps<BlockQuoteElement>) => (
  <blockquote {...attributes}>{children}</blockquote>
);

const ParagraphElement = ({
  attributes,
  children,
}: RenderElementProps<ParagraphElementType>) => (
  <p {...attributes}>{children}</p>
);

const unsetWidthStyle = 'editor-editable-voids-unset-width-style';

const EditableVoid = ({
  element,
  slots,
}: RenderVoidProps<EditableVoidElement>) => {
  const bodyRoot = useChildRoot(element, 'body');
  const bodyEditor = useRootEditor(bodyRoot);
  const [mountedWithCaret] = useState(
    () => bodyEditor.read.selection() !== null
  );
  const id = useId();
  const nameId = `${id}-name`;
  const handedName = `${id}-handedness`;
  const leftId = `${id}-left`;
  const rightId = `${id}-right`;

  return (
    <div className="editor-editable-voids-card">
      <div contentEditable={false}>
        <h4>
          <label htmlFor={nameId}>Name:</label>
        </h4>
        <input
          className="editor-editable-voids-input"
          id={nameId}
          type="text"
        />
        <h4>Left or right handed:</h4>
        <input
          className={unsetWidthStyle}
          id={leftId}
          name={handedName}
          type="radio"
          value="left"
        />{' '}
        <label htmlFor={leftId}>Left</label>
        <br />
        <input
          className={unsetWidthStyle}
          id={rightId}
          name={handedName}
          type="radio"
          value="right"
        />{' '}
        <label htmlFor={rightId}>Right</label>
        <h4>Tell us about yourself:</h4>
      </div>
      {slots.contentRoot('body', {
        ariaLabel: 'Editable void rich content',
        autoFocus: mountedWithCaret,
        className: 'editor-editable-voids-child-editor',
        placeholder: 'Tell us about yourself...',
      })}
    </div>
  );
};

const InsertEditableVoidButton = () => {
  const editor = useRootEditor();
  return (
    <Button
      aria-label="Insert editable void"
      onClick={() => {
        const bodyRoot = nextEditableVoidRoot();

        editor.update((tx) => {
          tx.roots.create(bodyRoot, createEmptyEditableVoidBody());
          tx.nodes.insert(createEditableVoid(bodyRoot), { select: false });
          tx.selection.set({ offset: 0, path: [0, 0], root: bodyRoot });
        });
      }}
      onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
        event.preventDefault();
      }}
    >
      <Icon>add</Icon>
    </Button>
  );
};

export default EditableVoidsExample;
