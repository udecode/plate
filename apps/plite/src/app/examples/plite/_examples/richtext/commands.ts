import {
  ContentSlice,
  type Descendant,
  type Editor,
  type EditorValueFromPlugins,
  InsertBreak,
  InsertData,
  type TextNode,
  ToggleMark,
  blocksSet,
  definePlugin,
  isElementNode,
  isTextNode,
  marksRemove,
  nodeText,
  nodesBlock,
  nodesSome,
  nodesUnwrap,
  nodesWrap,
  override,
  pathNext,
  pointEquals,
  pointsEnd,
  rangeIsCollapsed,
  schemaContribution,
  selectionGet,
  sliceReplace,
} from 'platejs';
import { isHotkey } from 'platejs/dom';
import type { KeyboardEvent } from 'react';

import { parseExampleHtml } from '../parse-html';
import { deserialize, isPlainTextClipboardHtml } from '../paste-html-import';
import {
  BLOCK_HOTKEYS,
  CLEAR_FORMATTING_HOTKEY,
  MARK_HOTKEYS,
  RICH_TEXT_HTML_BLOCK_TYPES,
  type RichTextDescendant,
  type RichTextElement,
  type RichTextElementFormat,
  type RichTextElementType,
  RichTextSchema,
  type RichTextText,
  TEXT_MARK_TYPES,
  isAlignType,
  isExitOnEnterType,
  isListType,
} from './schema';

type RichTextValue = EditorValueFromPlugins<readonly [typeof RichTextPlugin]>;

export const isBlockActive = (
  editor: Editor,
  format: RichTextElementFormat,
  blockType: 'type' | 'align' = 'type'
) => {
  if (!selectionGet(editor)) return false;

  return nodesSome(editor, {
    match: (n) => {
      if (isElementNode(n)) {
        if (blockType === 'align' && typeof n.align === 'string') {
          return n.align === format;
        }
        return n.type === format;
      }
      return false;
    },
  });
};

export const toggleBlock = (editor: Editor, format: RichTextElementFormat) => {
  const isActive = isBlockActive(
    editor,
    format,
    isAlignType(format) ? 'align' : 'type'
  );
  const isList = isListType(format);
  const alignBlockPath = (() => {
    if (!isAlignType(format)) return null;
    const selection = selectionGet(editor);

    if (!selection || !rangeIsCollapsed(selection)) {
      return null;
    }

    return (
      nodesBlock(editor, {
        at: selection,
      })?.[1] ?? null
    );
  })();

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

export const clearRichTextFormatting = (editor: Editor) => {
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

export const RichTextPlugin = definePlugin({
  key: 'richtext',
  build: () => [
    override(InsertData, ({ input, next, tx }) => {
      const html = input.getData?.('text/html');

      if (!html) {
        return next();
      }

      if (
        input.getData?.('application/x-editor-fragment') ||
        html.includes('data-editor-fragment=')
      ) {
        return next();
      }

      const hasPlainText = Array.from(input.types ?? []).includes('text/plain');
      const text = hasPlainText ? (input.getData?.('text/plain') ?? '') : '';

      if (isPlainTextClipboardHtml(html, text)) {
        return next();
      }

      const parsed = parseExampleHtml(html);
      const fragment = normalizeRichTextHtmlFragment(deserialize(parsed.body));

      sliceReplace(tx, ContentSlice.closed(fragment));
      return true;
    }),
    override(InsertBreak, ({ next, tx }) => {
      const selection = selectionGet(tx);

      if (selection && rangeIsCollapsed(selection)) {
        const blockEntry = nodesBlock(tx, {
          at: selection,
        });

        if (blockEntry) {
          const [block, blockPath] = blockEntry;

          if (
            isElementNode(block) &&
            isExitOnEnterType(block.type as RichTextElementType)
          ) {
            const blockText = nodeText(block);
            const end = pointsEnd(tx, blockPath);

            if (
              blockText === '' ||
              (end && pointEquals(selection.anchor, end))
            ) {
              const paragraphPath = pathNext(blockPath);
              const result = next();

              if (!result) return false;

              blocksSet(tx, { type: 'paragraph' }, { at: paragraphPath });
              return result;
            }
          }
        }
      }

      return next();
    }),
    schemaContribution(RichTextSchema.schema, 'richtext'),
  ],
});

export const handleRichTextKeyDown = (
  editor: Editor,
  event: KeyboardEvent<HTMLDivElement>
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
