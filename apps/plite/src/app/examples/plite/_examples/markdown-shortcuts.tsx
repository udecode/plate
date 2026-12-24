import {
  Delete,
  InsertBreak,
  InsertText,
  definePlugin,
  override,
  type Transaction,
  type ElementNode,
  type Descendant,
  isElementNode,
  pathEquals,
  pathHasPrevious,
  pathNext,
  pathPrevious,
  pointEquals,
  rangeIsCollapsed,
  rangeStart,
  blocksSet,
  nodesAbove,
  nodesBlock,
  nodesGet,
  nodesMerge,
  nodesSet,
  nodesUnwrap,
  nodesWrap,
  pointsStart,
  selectionSet,
  textDelete,
  nodesIsEmpty,
  selectionGet,
  textString,
} from 'platejs';
import { history } from 'platejs/history';
import { EditorContent, EditorRoot, useCreateEditor } from 'platejs/react';

import type {
  BulletedListElement,
  CustomElementType,
  CustomValue,
  NumberedListItemElement,
} from './custom-types.d';
import { richTextBlock } from './rich-text-dom';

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
        domSpec={{ element: richTextBlock }}
        spellCheck
      />
    </EditorRoot>
  );
};

const markdownShortcuts = () =>
  definePlugin({
    key: 'markdownShortcuts',
    build: () => [
      override(Delete, ({ input, next, tx }) => {
        const selection = selectionGet(tx);

        if (
          input?.direction === 'backward' &&
          (input.unit ?? 'character') === 'character' &&
          selection &&
          rangeIsCollapsed(selection)
        ) {
          const match = nodesBlock(tx);

          if (match) {
            const [block, path] = match;
            const start = pointsStart(tx, path);

            if (
              start &&
              isElementNode(block) &&
              block.type !== 'paragraph' &&
              pointEquals(selection.anchor, start)
            ) {
              nodesSet(tx, {
                type: 'paragraph',
              } satisfies Partial<ElementNode>);

              if (block.type === 'list-item') {
                nodesUnwrap(tx, {
                  match: isListElement,
                  split: true,
                });
              }

              selectCurrentBlockStart(tx);
              return true;
            }
          }
        }

        return next();
      }),
      override(InsertBreak, ({ next, tx }) => {
        const selection = selectionGet(tx);

        if (!selection) return next();

        const isCollapsed = rangeIsCollapsed(selection);
        const startBlockEntry = nodesBlock(tx, {
          at: rangeStart(selection),
        });

        if (!startBlockEntry) return next();

        const [block, blockPath] = startBlockEntry;

        if (
          !isElementNode(block) ||
          !HEADING_TYPES.has(block.type as CustomElementType)
        ) {
          return next();
        }

        if (isCollapsed && nodesIsEmpty(tx, block)) {
          blocksSet(tx, { type: 'paragraph' }, { at: blockPath });
          selectCurrentBlockStart(tx);
          return true;
        }

        const start = pointsStart(tx, blockPath);
        const atStart =
          isCollapsed && Boolean(start && pointEquals(selection.anchor, start));
        const result = next();

        if (!result) return false;

        if (atStart) {
          blocksSet(tx, { type: 'paragraph' }, { at: blockPath });
          return result;
        }

        const afterBlock = nodesBlock(tx);

        if (
          afterBlock &&
          !pathEquals(afterBlock[1], blockPath) &&
          isElementNode(afterBlock[0]) &&
          HEADING_TYPES.has(afterBlock[0].type as CustomElementType)
        ) {
          blocksSet(tx, { type: 'paragraph' }, { at: afterBlock[1] });
        }
        return result;
      }),
      override(InsertText, ({ input, next, tx }) => {
        const { text } = input;
        const selection = selectionGet(tx);

        if (
          SHORTCUT_TRAILING_WHITESPACE.test(text) &&
          selection &&
          rangeIsCollapsed(selection)
        ) {
          const { anchor } = selection;
          const block = nodesBlock(tx);
          const path = block ? block[1] : [];
          const currentBlock = block?.[0];
          const start = pointsStart(tx, path);

          if (!start) return next();

          const range = { anchor, focus: start };
          const beforeText =
            textString(tx, range) +
            text.replace(SHORTCUT_TRAILING_WHITESPACE, '');
          const orderedListMatch = ORDERED_LIST_SHORTCUT.exec(beforeText);
          const type = orderedListMatch ? 'list-item' : SHORTCUTS[beforeText];

          if (type) {
            if (
              currentBlock &&
              isElementNode(currentBlock) &&
              currentBlock.type !== 'paragraph'
            ) {
              if (type === 'list-item' && currentBlock.type === 'list-item') {
                const list = createListElement(beforeText, orderedListMatch);
                const currentList = nodesAbove(tx, {
                  at: path,
                  match: isListElement,
                })?.[0];

                selectionSet(tx, range);

                if (!rangeIsCollapsed(range)) {
                  textDelete(tx);
                }

                if (!currentList || currentList.type !== list.type) {
                  if (currentList) {
                    nodesUnwrap(tx, {
                      match: isListElement,
                      split: true,
                    });
                  }

                  wrapListItem(tx, list);
                }

                selectCurrentBlockStart(tx);
                return true;
              }

              return next();
            }

            selectionSet(tx, range);

            if (!rangeIsCollapsed(range)) {
              textDelete(tx);
            }

            blocksSet(tx, { type });

            if (type === 'list-item') {
              wrapListItem(tx, createListElement(beforeText, orderedListMatch));
            }

            selectCurrentBlockStart(tx);
            return true;
          }
        }

        return next();
      }),
    ],
  });

const isListElement = (node: Descendant): node is ElementNode =>
  isElementNode(node) &&
  (node.type === 'bulleted-list' || node.type === 'numbered-list');

const wrapListItem = (
  tx: Transaction,
  list: BulletedListElement | NumberedListItemElement
) => {
  nodesWrap(tx, list, {
    match: (n: Descendant) => isElementNode(n) && n.type === 'list-item',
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

const mergeAdjacentBulletedLists = (tx: Transaction) => {
  const selection = tx.selection();

  if (!selection) {
    return;
  }

  const listEntry = nodesAbove(tx, {
    at: selection,
    match: (n) => isElementNode(n) && n.type === 'bulleted-list',
  });

  if (!listEntry) {
    return;
  }

  let [, listPath] = listEntry;

  if (pathHasPrevious(listPath)) {
    const previousPath = pathPrevious(listPath);
    const previousNode = nodesGet(tx, previousPath)?.[0] ?? null;

    if (
      previousNode &&
      isElementNode(previousNode) &&
      previousNode.type === 'bulleted-list'
    ) {
      nodesMerge(tx, { at: listPath });
      listPath = previousPath;
    }
  }

  const nextPath = pathNext(listPath);
  const nextNode = nodesGet(tx, nextPath)?.[0] ?? null;

  if (
    nextNode &&
    isElementNode(nextNode) &&
    nextNode.type === 'bulleted-list'
  ) {
    nodesMerge(tx, { at: nextPath });
  }
};

const selectCurrentBlockStart = (tx: Transaction) => {
  const block = nodesBlock(tx);

  if (block) {
    const start = pointsStart(tx, block[1]);

    if (start) selectionSet(tx, start);
  }
};

export default MarkdownShortcutsExample;
