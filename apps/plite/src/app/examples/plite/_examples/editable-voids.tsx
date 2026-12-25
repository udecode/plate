import {
  definePlugin,
  schema,
  nodesInsert,
  rootsCreate,
  selectionGet,
  selectionSet,
  schemaContribution,
} from 'platejs';
import { PointerPlugin } from 'platejs/dnd';
import { history } from 'platejs/history';
import { HtmlPlugin } from 'platejs/html';
import {
  nodeViews,
  PlateView,
  type EditorElementProps,
  EditorRoot,
  useChildRoot,
  useCreateEditor,
  useRootEditor,
} from 'platejs/react';
import {
  type PointerEvent,
  createContext,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';

import { Button, Icon, Toolbar } from './components';
import type {
  CustomValue,
  EditableVoidElement,
  ParagraphElement as ParagraphElementType,
} from './custom-types.d';

const EditableVoidIdContext = createContext<() => string>(
  () => 'editable-void:0:body'
);

const paragraph = (text: string): ParagraphElementType => ({
  type: 'paragraph',
  children: [{ text }],
});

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

const EDITABLE_VOIDS_DOM_SPEC = {
  element: ({ type }: { type?: string }) =>
    type === 'editable-void'
      ? null
      : {
          tag: type === 'block-quote' ? 'blockquote' : 'p',
        },
};

const EditableVoidsExample = () => {
  const editableVoidIdRef = useRef(0);
  const nextEditableVoidRoot = useCallback(() => {
    editableVoidIdRef.current += 1;

    return `editable-void:${editableVoidIdRef.current}:body`;
  }, []);
  const editor = useCreateEditor({
    plugins: [HtmlPlugin, history(), PointerPlugin, editableVoid()],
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

  const stages = useMemo(
    () => [
      nodeViews({
        components: { 'editable-void': EditableVoid },
      }),
    ],
    []
  );

  return (
    <EditableVoidIdContext.Provider value={nextEditableVoidRoot}>
      <EditorRoot editor={editor}>
        <Toolbar>
          <InsertEditableVoidButton />
        </Toolbar>

        <PlateView
          placeholder="Enter some text..."
          domSpec={EDITABLE_VOIDS_DOM_SPEC}
          features={stages}
        />
      </EditorRoot>
    </EditableVoidIdContext.Provider>
  );
};

const editableVoid = () =>
  definePlugin({
    key: 'editableVoids',
    build() {
      return [
        schemaContribution(
          {
            elements: {
              'editable-void': {
                contentRoots: {
                  body: schema.content.not(schema.content.text()),
                },
                void: 'block',
              },
            },
          },
          'editableVoids'
        ),
      ];
    },
  });

const unsetWidthStyle = 'editor-editable-voids-unset-width-style';

const EditableVoid = ({
  attributes,
  element,
  slots,
}: EditorElementProps<EditableVoidElement>) => {
  const bodyRoot = useChildRoot(element, 'body');
  const bodyEditor = useRootEditor(bodyRoot);
  const [mountedWithCaret] = useState(() => selectionGet(bodyEditor) !== null);
  const id = useId();
  const nameId = `${id}-name`;
  const handedName = `${id}-handedness`;
  const leftId = `${id}-left`;
  const rightId = `${id}-right`;

  return (
    <div {...attributes}>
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
    </div>
  );
};

const InsertEditableVoidButton = () => {
  const editor = useRootEditor();
  const nextEditableVoidRoot = useContext(EditableVoidIdContext);
  return (
    <Button
      aria-label="Insert editable void"
      onClick={() => {
        const bodyRoot = nextEditableVoidRoot();

        editor.update((tx) => {
          rootsCreate(tx, bodyRoot, createEmptyEditableVoidBody());
          nodesInsert(tx, createEditableVoid(bodyRoot), { select: false });
          selectionSet(tx, { offset: 0, path: [0, 0], root: bodyRoot });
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
