import { HtmlPlugin, definePlugin, schema } from 'platejs';
import { PointerPlugin } from 'platejs/dnd';
import { history } from 'platejs/history';
import {
  registryWidgetAdapter,
  EditorContent,
  type RenderElementProps,
  type RenderLeafProps,
  type RenderVoidProps,
  EditorRoot,
  useChildRoot,
  useCreateEditor,
  useRootEditor,
} from 'platejs/react';
import { type PointerEvent, useId, useState } from 'react';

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

const EditableVoidsExample = () => {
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

  return (
    <EditorRoot editor={editor}>
      <Toolbar>
        <InsertEditableVoidButton />
      </Toolbar>

      <EditorContent
        placeholder="Enter some text..."
        stages={[
          registryWidgetAdapter({ renderElement, renderLeaf, renderVoid }),
        ]}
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
