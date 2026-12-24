import {
  HtmlPlugin,
  ContentSlice,
  defineEditorSchema,
  definePlugin,
  type Descendant,
  type Editor,
  editorCommands,
  type EditorValueFromPlugins,
  type TextNode,
  property,
  schema,
  type SchemaDescendant,
  type SchemaElementFor,
  type SchemaElementTypes,
  type SchemaText,
  type SchemaTextPropertyKeys,
  target,
  isElementNode,
  isTextNode,
  nodeText,
  pathNext,
  pointEquals,
  rangeIsCollapsed,
  blocksSet,
  marksRemove,
  nodesUnwrap,
  nodesWrap,
  selectionGet,
  sliceReplace,
  ToggleMark,
  marksGet,
  nodesBlock,
  nodesSome,
  pointsEnd,
} from 'platejs';
import { PointerPlugin } from 'platejs/dnd';
import { domCommands, isHotkey } from 'platejs/dom';
import { history } from 'platejs/history';
import {
  EditorContent,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import type React from 'react';
import type { MouseEvent, PointerEvent } from 'react';

import { Button, Icon, Toolbar } from './components';
import { parseExampleHtml } from './parse-html';
import { deserialize, isPlainTextClipboardHtml } from './paste-html-import';
import { richTextBlock } from './rich-text-dom';

const TEXT_MARK_TYPES = ['bold', 'italic', 'underline', 'code'] as const;
type RichTextMark = (typeof TEXT_MARK_TYPES)[number];

const HOTKEYS = {
  'mod+b': 'bold',
  'mod+i': 'italic',
  'mod+u': 'underline',
  'mod+`': 'code',
} satisfies Record<string, RichTextMark>;

const LIST_TYPES = ['numbered-list', 'bulleted-list'] as const;
const TEXT_ALIGN_TYPES = ['left', 'center', 'right', 'justify'] as const;
const HEADING_TYPES = ['heading-one', 'heading-two'] as const;
const EXIT_ON_ENTER_TYPES = [...HEADING_TYPES, 'block-quote'] as const;

const RichTextSchema = defineEditorSchema('richtextSchema', {
  elements: {
    'block-quote': {
      content: schema.content.text({ default: 'text', min: 1 }),
      groups: ['alignable'],
      slice: { preserveContext: true },
    },
    'bulleted-list': {
      content: schema.content.type('list-item', {
        default: { type: 'list-item' },
        min: 1,
      }),
      groups: ['alignable'],
      slice: { preserveContext: true },
    },
    'heading-one': {
      content: schema.content.text({ default: 'text', min: 1 }),
      groups: ['alignable'],
      slice: { preserveContext: true },
    },
    'heading-two': {
      content: schema.content.text({ default: 'text', min: 1 }),
      groups: ['alignable'],
      slice: { preserveContext: true },
    },
    'list-item': {
      content: schema.content.text({ default: 'text', min: 1 }),
      groups: ['alignable'],
    },
    'numbered-list': {
      content: schema.content.type('list-item', {
        default: { type: 'list-item' },
        min: 1,
      }),
      groups: ['alignable'],
      properties: { start: property.number() },
      slice: { preserveContext: true },
    },
    paragraph: {
      content: schema.content.text({ default: 'text', min: 1 }),
      groups: ['alignable'],
    },
  },
  groups: {
    alignable: {},
  },
  properties: [
    schema.elementProperty('align', property.string(), {
      target: target.group('alignable'),
      typeChange: 'preserve-if-allowed',
    }),
    ...TEXT_MARK_TYPES.map((mark) =>
      schema.textProperty(
        mark,
        property.boolean({ default: false, omitDefault: true }),
        { typeChange: 'preserve-if-allowed' }
      )
    ),
  ],
  root: schema.content.group('block', {
    default: { type: 'paragraph' },
    min: 1,
  }),
  unknown: 'reject',
});

type RichTextValue = EditorValueFromPlugins<readonly [typeof RichTextPlugin]>;
type RichTextElement = SchemaElementFor<typeof RichTextSchema>;
type RichTextElementType = SchemaElementTypes<typeof RichTextSchema>;
type RichTextDescendant = SchemaDescendant<typeof RichTextSchema>;
type RichTextText = SchemaText<typeof RichTextSchema>;
type RichTextTextKey = SchemaTextPropertyKeys<typeof RichTextSchema>;

const RICH_TEXT_HTML_BLOCK_TYPES = new Set<RichTextElementType>([
  'block-quote',
  'bulleted-list',
  'heading-one',
  'heading-two',
  'list-item',
  'numbered-list',
  'paragraph',
]);

type AlignType = (typeof TEXT_ALIGN_TYPES)[number];
type ExitOnEnterType = (typeof EXIT_ON_ENTER_TYPES)[number];
type ListType = (typeof LIST_TYPES)[number];
type RichTextElementFormat = RichTextElementType | AlignType | ListType;

const MARK_HOTKEYS = Object.entries(HOTKEYS);
const BLOCK_HOTKEYS: Array<[string, RichTextElementFormat]> = [
  ['mod+alt+0', 'paragraph'],
  ['mod+alt+1', 'heading-one'],
  ['mod+alt+2', 'heading-two'],
  ['mod+shift+e', 'center'],
  ['mod+shift+j', 'justify'],
  ['mod+shift+l', 'left'],
  ['mod+shift+r', 'right'],
];
const CLEAR_FORMATTING_HOTKEY = 'mod+\\';

const RichTextExample = () => {
  const editor = useCreateEditor({
    plugins: [HtmlPlugin, history(), PointerPlugin, RichTextPlugin],
    initialValue: [
      {
        type: 'paragraph',
        children: [
          { text: 'This is editable ' },
          { text: 'rich', bold: true },
          { text: ' text, ' },
          { text: 'much', italic: true },
          { text: ' better than a ' },
          { text: '<textarea>', code: true },
          { text: '!' },
        ],
      },
      {
        type: 'paragraph',
        children: [
          {
            text: "Since it's rich text, you can do things like turn a selection of text ",
          },
          { text: 'bold', bold: true },
          {
            text: ', or add a semantically rendered block quote in the middle of the page, like this:',
          },
        ],
      },
      {
        type: 'block-quote',
        children: [{ text: 'A wise quote.' }],
      },
      {
        type: 'paragraph',
        align: 'center',
        children: [{ text: 'Try it out for yourself!' }],
      },
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <Toolbar>
        <MarkButton format="bold" icon="format_bold" />
        <MarkButton format="italic" icon="format_italic" />
        <MarkButton format="underline" icon="format_underlined" />
        <MarkButton format="code" icon="code" />
        <BlockButton format="heading-one" icon="looks_one" />
        <BlockButton format="heading-two" icon="looks_two" />
        <BlockButton format="block-quote" icon="format_quote" />
        <BlockButton format="numbered-list" icon="format_list_numbered" />
        <BlockButton format="bulleted-list" icon="format_list_bulleted" />
        <BlockButton format="left" icon="format_align_left" />
        <BlockButton format="center" icon="format_align_center" />
        <BlockButton format="right" icon="format_align_right" />
        <BlockButton format="justify" icon="format_align_justify" />
        <ClearFormattingButton />
      </Toolbar>
      <EditorContent
        autoFocus
        onKeyDown={(event, { editor: viewEditor }) =>
          handleRichTextKeyDown(viewEditor, event)
        }
        placeholder="Enter some rich text…"
        domSpec={{ element: richTextBlock }}
        spellCheck
      />
    </EditorRoot>
  );
};

const toggleBlock = (editor: Editor, format: RichTextElementFormat) => {
  const isActive = isBlockActive(
    editor,
    format,
    isAlignType(format) ? 'align' : 'type'
  );
  const isList = isListType(format);
  const alignBlockPath = isAlignType(format)
    ? editor.read((state) => {
        const selection = selectionGet(state);

        if (!selection || !rangeIsCollapsed(selection)) {
          return null;
        }

        return (
          nodesBlock(state, {
            at: selection,
          })?.[1] ?? null
        );
      })
    : null;

  editor.update((tx) => {
    if (isAlignType(format)) {
      if (alignBlockPath) {
        blocksSet(
          tx,
          { align: isActive ? undefined : format },
          { at: alignBlockPath }
        );
        return;
      }

      blocksSet(tx, { align: isActive ? undefined : format });
      return;
    }

    nodesUnwrap(tx, {
      match: (n: Descendant) =>
        isElementNode(n) && isListType(n.type as RichTextElementFormat),
      split: true,
    });

    blocksSet(tx, {
      type: isActive ? 'paragraph' : isList ? 'list-item' : format,
    });

    if (!isActive && isList) {
      nodesWrap(tx, { type: format, children: [] });
    }
  });
};

const clearRichTextFormatting = (editor: Editor) => {
  editor.update((tx) => {
    for (const mark of TEXT_MARK_TYPES) {
      marksRemove(tx, mark);
    }

    blocksSet(tx, { align: undefined });
  });
};

const toRichTextLeaf = (node: TextNode): RichTextText => ({
  ...(node.bold ? { bold: true } : {}),
  ...(node.code ? { code: true } : {}),
  ...(node.italic ? { italic: true } : {}),
  ...(node.underline ? { underline: true } : {}),
  text: node.text,
});

const normalizeRichTextHtmlChildren = (
  children: readonly unknown[]
): RichTextDescendant[] => children.flatMap(normalizeRichTextHtmlNode);

const normalizeRichTextHtmlNode = (node: unknown): RichTextDescendant[] => {
  if (typeof node === 'string') {
    return [{ text: node }];
  }

  if (isTextNode(node)) {
    return [toRichTextLeaf(node)];
  }

  if (!node || typeof node !== 'object' || !isElementNode(node)) {
    return [];
  }

  const pliteElement = node;
  const children = normalizeRichTextHtmlChildren(pliteElement.children);
  if (
    !RICH_TEXT_HTML_BLOCK_TYPES.has(pliteElement.type as RichTextElementType)
  ) {
    return children;
  }

  const element: RichTextElement = {
    type: pliteElement.type as RichTextElementType,
    children: children.length > 0 ? children : [{ text: '' }],
  };

  return typeof pliteElement.align === 'string'
    ? [{ ...element, align: pliteElement.align }]
    : [element];
};

const normalizeRichTextHtmlFragment = (fragment: unknown): RichTextValue => {
  const nodes = Array.isArray(fragment)
    ? normalizeRichTextHtmlChildren(fragment)
    : normalizeRichTextHtmlNode(fragment);
  const value: RichTextElement[] = [];
  let inlineChildren: RichTextDescendant[] = [];
  const flushInlineChildren = () => {
    if (inlineChildren.length === 0) {
      return;
    }

    value.push({ type: 'paragraph', children: inlineChildren });
    inlineChildren = [];
  };

  for (const node of nodes) {
    if (isTextNode(node)) {
      inlineChildren.push(node);
      continue;
    }

    flushInlineChildren();
    value.push(node);
  }

  flushInlineChildren();

  return value.length > 0
    ? value
    : [{ type: 'paragraph', children: [{ text: '' }] }];
};

const RichTextPlugin = definePlugin('richtext', {
  commands: ({ around }) => [
    around(domCommands.insertData, ({ input, next, state }) => {
      const html = input.getData('text/html');

      if (!html) {
        return next();
      }

      if (
        input.getData('application/x-editor-fragment') ||
        html.includes('data-editor-fragment=')
      ) {
        return next();
      }

      const hasPlainText = Array.from(input.types).includes('text/plain');
      const text = hasPlainText ? input.getData('text/plain') : '';

      if (isPlainTextClipboardHtml(html, text)) {
        return next();
      }

      const parsed = parseExampleHtml(html);
      const fragment = normalizeRichTextHtmlFragment(deserialize(parsed.body));

      return state.transaction((tx) => {
        sliceReplace(tx, ContentSlice.closed(fragment));
      });
    }),
    around(editorCommands.insertBreak, ({ state, next }) => {
      const selection = selectionGet(state);

      if (selection && rangeIsCollapsed(selection)) {
        const blockEntry = nodesBlock(state, {
          at: selection,
        });

        if (blockEntry) {
          const [block, blockPath] = blockEntry;

          if (
            isElementNode(block) &&
            isExitOnEnterType(block.type as RichTextElementType)
          ) {
            const blockText = nodeText(block);
            const end = pointsEnd(state, blockPath);

            if (
              blockText === '' ||
              (end && pointEquals(selection.anchor, end))
            ) {
              const paragraphPath = pathNext(blockPath);
              const result = next();

              if (result === false) return false;

              return state.transaction.extend(result, (tx) => {
                blocksSet(tx, { type: 'paragraph' }, { at: paragraphPath });
              });
            }
          }
        }
      }

      return next();
    }),
  ],
  schema: RichTextSchema.schema,
});

const handleRichTextKeyDown = (
  editor: Editor,
  event: React.KeyboardEvent<HTMLDivElement>
) => {
  if (isHotkey(CLEAR_FORMATTING_HOTKEY, event)) {
    clearRichTextFormatting(editor);
    return true;
  }

  for (const [hotkey, format] of BLOCK_HOTKEYS) {
    if (isHotkey(hotkey, event)) {
      toggleBlock(editor, format);
      return true;
    }
  }

  for (const [hotkey, mark] of MARK_HOTKEYS) {
    if (isHotkey(hotkey, event)) {
      editor.update((tx) => {
        tx.run(ToggleMark, { key: mark });
      });
      return true;
    }
  }

  return undefined;
};

const isBlockActive = (
  editor: Editor,
  format: RichTextElementFormat,
  blockType: 'type' | 'align' = 'type'
) => {
  if (!selectionGet(editor)) return false;

  return editor.read((state) =>
    nodesSome(state, {
      match: (n) => {
        if (isElementNode(n)) {
          if (blockType === 'align' && typeof n.align === 'string') {
            return n.align === format;
          }
          return n.type === format;
        }
        return false;
      },
    })
  );
};

const handleToolbarButtonClick = (
  event: MouseEvent<HTMLButtonElement>,
  command: () => void
) => {
  if (event.detail === 0) {
    command();
  }
};

const handleToolbarButtonPointerDown = (
  event: PointerEvent<HTMLButtonElement>,
  command: () => void
) => {
  event.preventDefault();
  command();
};

const BlockButton = ({
  format,
  icon,
}: {
  format: RichTextElementFormat;
  icon: string;
}) => {
  const editor = useEditor();
  const active = useEditorSelector((innerEditor) =>
    isBlockActive(innerEditor, format, isAlignType(format) ? 'align' : 'type')
  );
  const runCommand = () => {
    toggleBlock(editor, format);
  };
  return (
    <Button
      active={active}
      data-test-id={`block-button-${format}`}
      onClick={(event) => {
        handleToolbarButtonClick(event, runCommand);
      }}
      // iOS WebKit still sends mousedown after a prevented pointerdown, which blurs the editor.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        handleToolbarButtonPointerDown(event, runCommand);
      }}
    >
      <Icon>{icon}</Icon>
    </Button>
  );
};

const ClearFormattingButton = () => {
  const editor = useEditor();
  const runCommand = () => {
    clearRichTextFormatting(editor);
  };

  return (
    <Button
      data-test-id="clear-formatting-button"
      onClick={(event) => {
        handleToolbarButtonClick(event, runCommand);
      }}
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        handleToolbarButtonPointerDown(event, runCommand);
      }}
    >
      <Icon>format_clear</Icon>
    </Button>
  );
};

const MarkButton = ({
  format,
  icon,
}: {
  format: RichTextTextKey;
  icon: string;
}) => {
  const editor = useEditor();
  const active = useEditorSelector(
    (innerEditor2) => marksGet(innerEditor2)?.[format] === true
  );
  const runCommand = () => {
    editor.update((tx) => {
      tx.run(ToggleMark, { key: format });
    });
  };
  return (
    <Button
      active={active}
      data-test-id={`mark-button-${format}`}
      onClick={(event) => {
        handleToolbarButtonClick(event, runCommand);
      }}
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        handleToolbarButtonPointerDown(event, runCommand);
      }}
    >
      <Icon>{icon}</Icon>
    </Button>
  );
};

const isAlignType = (format: RichTextElementFormat): format is AlignType =>
  TEXT_ALIGN_TYPES.includes(format as AlignType);

const isListType = (format: RichTextElementFormat): format is ListType =>
  LIST_TYPES.includes(format as ListType);

const isExitOnEnterType = (
  format: RichTextElementFormat
): format is ExitOnEnterType =>
  EXIT_ON_ENTER_TYPES.includes(format as ExitOnEnterType);

export default RichTextExample;
