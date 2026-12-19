import {
  definePlugin,
  editorCommands,
  type EditorTransactionSpecBuilder,
  NodeApi,
  PathApi,
  PointApi,
  RangeApi,
  type Element as EditorElement,
  type Node as EditorNode,
} from 'platejs';
import { history } from 'platejs/history';
import {
  EditorContent,
  type RenderElementProps,
  EditorRoot,
  useCreateEditor,
} from 'platejs/react';

import type {
  BulletedListElement,
  CustomElement,
  CustomElementType,
  CustomValue,
  NumberedListItemElement,
} from './custom-types.d';

const SHORTCUTS: Record<string, CustomElementType> = {
  '+': 'list-item',
  '*': 'list-item',
  '-': 'list-item',
  '>': 'block-quote',
  '#': 'heading-one',
  '##': 'heading-two',
  '###': 'heading-three',
  '####': 'heading-four',
  '#####': 'heading-five',
  '######': 'heading-six',
} as const;
const BULLETED_LIST_SHORTCUTS = new Set(['*', '-', '+']);
const HEADING_TYPES = new Set<CustomElementType>([
  'heading-one',
  'heading-two',
  'heading-three',
  'heading-four',
  'heading-five',
  'heading-six',
]);
const ORDERED_LIST_SHORTCUT = /^(\d+)\.$/;
const SHORTCUT_TRAILING_WHITESPACE = /\s$/u;

const MarkdownShortcutsExample = () => {
  const initialValue: CustomValue = [
    {
      type: 'paragraph',
      children: [
        {
          text: 'The editor gives you full control over the logic you can add. For example, it\'s fairly common to want to add markdown-like shortcuts to editors. So that, when you start a line with "> " you get a blockquote that looks like this:',
        },
      ],
    },
    {
      type: 'block-quote',
      children: [{ text: 'A wise quote.' }],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Order when you start a line with "## " you get a level-two heading, like this:',
        },
      ],
    },
    {
      type: 'heading-two',
      children: [{ text: 'Try it out!' }],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Try it out for yourself! Try starting a new line with ">", "-", or "#"s.',
        },
      ],
    },
  ];
  const editor = useCreateEditor({
    plugins: [history(), markdownShortcuts()],
    initialValue,
  });
  return (
    <EditorRoot editor={editor}>
      <EditorContent
        autoFocus
        placeholder="Write some markdown..."
        renderElement={renderElement}
        spellCheck
      />
    </EditorRoot>
  );
};

const markdownShortcuts = () =>
  definePlugin('markdownShortcuts', {
    commands: ({ around, handle }) => [
      handle(editorCommands.delete, ({ input, state }) => {
        const selection = state.selection();

        if (
          input.direction === 'backward' &&
          input.unit === 'character' &&
          selection &&
          RangeApi.isCollapsed(selection)
        ) {
          const match = state.nodes.block();

          if (match) {
            const [block, path] = match;
            const start = state.points.start(path);

            if (
              start &&
              NodeApi.isElement(block) &&
              block.type !== 'paragraph' &&
              PointApi.equals(selection.anchor, start)
            ) {
              return state.transaction((tx) => {
                tx.nodes.set({
                  type: 'paragraph',
                } satisfies Partial<EditorElement>);

                if (block.type === 'list-item') {
                  tx.nodes.unwrap({
                    match: isListElement,
                    split: true,
                  });
                }

                selectCurrentBlockStart(tx);
              });
            }
          }
        }

        return false;
      }),
      around(editorCommands.insertBreak, ({ state, next }) => {
        const selection = state.selection();

        if (!selection) return next();

        const isCollapsed = RangeApi.isCollapsed(selection);
        const startBlockEntry = state.nodes.block({
          at: RangeApi.start(selection),
        });

        if (!startBlockEntry) return next();

        const [block, blockPath] = startBlockEntry;

        if (
          !NodeApi.isElement(block) ||
          !HEADING_TYPES.has(block.type as CustomElementType)
        ) {
          return next();
        }

        if (isCollapsed && state.nodes.isEmpty(block)) {
          return state.transaction((tx) => {
            tx.blocks.set({ type: 'paragraph' }, { at: blockPath });
            selectCurrentBlockStart(tx);
          });
        }

        const start = state.points.start(blockPath);
        const atStart =
          isCollapsed &&
          Boolean(start && PointApi.equals(selection.anchor, start));
        const result = next();

        if (result === false) return false;

        return state.transaction.extend(result, (tx) => {
          if (atStart) {
            tx.blocks.set({ type: 'paragraph' }, { at: blockPath });
            return;
          }

          const afterBlock = tx.nodes.block();

          if (
            afterBlock &&
            !PathApi.equals(afterBlock[1], blockPath) &&
            NodeApi.isElement(afterBlock[0]) &&
            HEADING_TYPES.has(afterBlock[0].type as CustomElementType)
          ) {
            tx.blocks.set({ type: 'paragraph' }, { at: afterBlock[1] });
          }
        });
      }),
      handle(editorCommands.insertText, ({ input, state }) => {
        const { text } = input;
        const selection = state.selection();

        if (
          SHORTCUT_TRAILING_WHITESPACE.test(text) &&
          selection &&
          RangeApi.isCollapsed(selection)
        ) {
          const { anchor } = selection;
          const block = state.nodes.block();
          const path = block ? block[1] : [];
          const currentBlock = block?.[0];
          const start = state.points.start(path);

          if (!start) return false;

          const range = { anchor, focus: start };
          const beforeText =
            state.text.string(range) +
            text.replace(SHORTCUT_TRAILING_WHITESPACE, '');
          const orderedListMatch = ORDERED_LIST_SHORTCUT.exec(beforeText);
          const type = orderedListMatch ? 'list-item' : SHORTCUTS[beforeText];

          if (type) {
            if (
              currentBlock &&
              NodeApi.isElement(currentBlock) &&
              currentBlock.type !== 'paragraph'
            ) {
              if (type === 'list-item' && currentBlock.type === 'list-item') {
                const list = createListElement(beforeText, orderedListMatch);
                const currentList = state.nodes.above({
                  at: path,
                  match: isListElement,
                })?.[0];

                return state.transaction((tx) => {
                  tx.selection.set(range);

                  if (!RangeApi.isCollapsed(range)) {
                    tx.text.delete();
                  }

                  if (!currentList || currentList.type !== list.type) {
                    if (currentList) {
                      tx.nodes.unwrap({
                        match: isListElement,
                        split: true,
                      });
                    }

                    wrapListItem(tx, list);
                  }

                  selectCurrentBlockStart(tx);
                });
              }

              return false;
            }

            return state.transaction((tx) => {
              tx.selection.set(range);

              if (!RangeApi.isCollapsed(range)) {
                tx.text.delete();
              }

              tx.blocks.set({ type });

              if (type === 'list-item') {
                wrapListItem(
                  tx,
                  createListElement(beforeText, orderedListMatch)
                );
              }

              selectCurrentBlockStart(tx);
            });
          }
        }

        return false;
      }),
    ],
  });

const renderElement = ({
  attributes,
  children,
  element,
}: RenderElementProps<CustomElement>) => {
  switch (element.type) {
    case 'block-quote': {
      return <blockquote {...attributes}>{children}</blockquote>;
    }
    case 'bulleted-list': {
      return <ul {...attributes}>{children}</ul>;
    }
    case 'heading-five': {
      return <h5 {...attributes}>{children}</h5>;
    }
    case 'heading-four': {
      return <h4 {...attributes}>{children}</h4>;
    }
    case 'heading-one': {
      return <h1 {...attributes}>{children}</h1>;
    }
    case 'heading-six': {
      return <h6 {...attributes}>{children}</h6>;
    }
    case 'heading-three': {
      return <h3 {...attributes}>{children}</h3>;
    }
    case 'heading-two': {
      return <h2 {...attributes}>{children}</h2>;
    }
    case 'list-item': {
      return <li {...attributes}>{children}</li>;
    }
    case 'numbered-list': {
      return (
        <ol start={element.start} {...attributes}>
          {children}
        </ol>
      );
    }
    default: {
      return <p {...attributes}>{children}</p>;
    }
  }
};

const isListElement = (node: EditorNode): node is EditorElement =>
  NodeApi.isElement(node) &&
  (node.type === 'bulleted-list' || node.type === 'numbered-list');

const wrapListItem = (
  tx: EditorTransactionSpecBuilder,
  list: BulletedListElement | NumberedListItemElement
) => {
  tx.nodes.wrap(list, {
    match: (n: EditorNode) => NodeApi.isElement(n) && n.type === 'list-item',
  });

  if (list.type === 'bulleted-list') {
    mergeAdjacentBulletedLists(tx);
  }
};

const createListElement = (
  shortcut: string,
  orderedListMatch: RegExpExecArray | null
): BulletedListElement | NumberedListItemElement => {
  if (orderedListMatch) {
    return {
      type: 'numbered-list',
      start: Number(orderedListMatch[1]),
      children: [],
    };
  }

  if (!BULLETED_LIST_SHORTCUTS.has(shortcut)) {
    throw new Error(`Unsupported list shortcut: ${shortcut}`);
  }

  return {
    type: 'bulleted-list',
    children: [],
  };
};

const mergeAdjacentBulletedLists = (tx: EditorTransactionSpecBuilder) => {
  const selection = tx.selection();

  if (!selection) {
    return;
  }

  const listEntry = tx.nodes.above({
    at: selection,
    match: (n) => NodeApi.isElement(n) && n.type === 'bulleted-list',
  });

  if (!listEntry) {
    return;
  }

  let [, listPath] = listEntry;

  if (PathApi.hasPrevious(listPath)) {
    const previousPath = PathApi.previous(listPath);
    const previousNode = tx.nodes.get(previousPath)?.[0] ?? null;

    if (
      previousNode &&
      NodeApi.isElement(previousNode) &&
      previousNode.type === 'bulleted-list'
    ) {
      tx.nodes.merge({ at: listPath });
      listPath = previousPath;
    }
  }

  const nextPath = PathApi.next(listPath);
  const nextNode = tx.nodes.get(nextPath)?.[0] ?? null;

  if (
    nextNode &&
    NodeApi.isElement(nextNode) &&
    nextNode.type === 'bulleted-list'
  ) {
    tx.nodes.merge({ at: nextPath });
  }
};

const selectCurrentBlockStart = (tx: EditorTransactionSpecBuilder) => {
  const block = tx.nodes.block();

  if (block) {
    const start = tx.points.start(block[1]);

    if (start) tx.selection.set(start);
  }
};

export default MarkdownShortcutsExample;
