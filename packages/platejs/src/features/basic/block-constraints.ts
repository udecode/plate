import {
  allBlocks,
  correctionFacet,
  definePlugin,
  type Doc,
  type Editor,
  type ElementNode,
  hasEdits,
  hasPlugin,
  InsertBreak,
  insertBlocks,
  insertText,
  isElementNode,
  isTextNode,
  lifecycleFacet,
  type NodeJSON,
  override,
  pluginOptions,
  point,
  provide,
  rangeOf,
  type Rule,
  select,
  sliceOf,
  span,
} from '../../core';
import {
  domEvents,
  focusEditorHost as focusEditor,
  resolveMountedDOMNode as resolveDOMNode,
} from '../../core/mounted';
import { selectionRoot } from '../../core/tree-selection';

const LINE_BREAK_RE = /[\r\n\u2028\u2029]+/g;
const HAS_LINE_BREAK_RE = /[\r\n\u2028\u2029]/;

const NESTED_BLOCK_TYPES = new Set([
  'ai_block',
  'blockquote',
  'bulletedList',
  'bulleted_list',
  'callout',
  'code-block',
  'code-line',
  'codeBlock',
  'codeLine',
  'code_block',
  'code_line',
  'column',
  'columnGroup',
  'column_group',
  'details',
  'detailsSummary',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'heading',
  'list',
  'listItem',
  'list_item',
  'numberedList',
  'numbered_list',
  'ol',
  'p',
  'paragraph',
  'summary',
  'table',
  'tableCell',
  'tableHeaderCell',
  'tableRow',
  'table_cell',
  'table_row',
  'td',
  'th',
  'toggle',
  'tr',
  'ul',
]);

const TRAILING_BLOCK_CONTAINER_TYPES = new Set([
  'ai_block',
  'audio',
  'board',
  'callout',
  'code-block',
  'codeBlock',
  'code_block',
  'column',
  'columnGroup',
  'column_group',
  'database',
  'details',
  'documentTabs',
  'equation',
  'excalidraw',
  'file',
  'horizontalRule',
  'hr',
  'image',
  'img',
  'mediaEmbed',
  'media_embed',
  'syncedBlock',
  'table',
  'toc',
  'toggle',
  'video',
]);

const collectTopLevelNodes = (doc: Doc): NodeJSON[] => {
  const size = doc.size();
  const nodes: NodeJSON[] = [];
  for (let i = 0; ; i += 1) {
    const at = doc.point([i], 0);
    if (!at) break;
    const end = Math.min(size, at.pos + 1);
    for (const [, nodeAt, node] of doc.nodes(span(at.pos, end))) {
      if (nodeAt.pos === at.pos) {
        nodes.push(node);
        break;
      }
    }
  }
  return nodes;
};

const stripBreaksInNode = (node: NodeJSON): NodeJSON => {
  if (isTextNode(node)) {
    const next = node.text.replace(LINE_BREAK_RE, ' ');
    return next === node.text ? node : { ...node, text: next };
  }
  let changed = false;
  const nextChildren = node.children.map((child) => {
    const next = stripBreaksInNode(child);
    if (next !== child) changed = true;
    return next;
  });
  return changed ? { ...node, children: nextChildren } : node;
};

const isEmptyInlineLine = (nodes: readonly NodeJSON[]): boolean =>
  nodes.every((node) => isTextNode(node) && node.text.length === 0);

const firstInlineChar = (nodes: readonly NodeJSON[]): string => {
  for (const node of nodes) {
    if (isTextNode(node)) {
      if (node.text.length > 0) return node.text[0];
    } else if (node.children.length > 0) {
      const inner = firstInlineChar(node.children);
      if (inner) return inner;
    } else {
      return '\uFFFC';
    }
  }
  return '';
};

const lastInlineChar = (nodes: readonly NodeJSON[]): string => {
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const node = nodes[i];
    if (isTextNode(node)) {
      const ch = node.text.at(-1);
      if (ch) return ch;
    } else if (node.children.length > 0) {
      const inner = lastInlineChar(node.children);
      if (inner) return inner;
    } else {
      return '\uFFFC';
    }
  }
  return '';
};

const extractInlineLines = (
  node: NodeJSON,
  stripNewlines: boolean
): NodeJSON[][] => {
  if (isTextNode(node)) {
    const clean = stripNewlines ? stripBreaksInNode(node) : node;
    return [[clean]];
  }
  const hasBlockChild = node.children.some(
    (child) => isElementNode(child) && NESTED_BLOCK_TYPES.has(child.type)
  );
  if (hasBlockChild) {
    const lines: NodeJSON[][] = [];
    for (const child of node.children) {
      lines.push(...extractInlineLines(child, stripNewlines));
    }
    return lines;
  }
  const children = node.children
    .map((child) => (stripNewlines ? stripBreaksInNode(child) : child))
    .filter((child) => !(isTextNode(child) && child.text.length === 0));
  return [children];
};

const hasAnyLineBreak = (doc: Doc, size: number): boolean => {
  for (const entry of doc.nodes(span(0, size))) {
    const node = entry[2];
    if (isTextNode(node) && HAS_LINE_BREAK_RE.test(node.text)) {
      return true;
    }
  }
  return false;
};

function singleBlockCorrection(stripNewlines: boolean): Rule {
  return {
    check: (_before, doc) => {
      const size = doc.size();
      if (size === 0) return [];
      const hasMultipleBlocks = doc.point([1], 0) !== null;
      if (
        !hasMultipleBlocks &&
        (!stripNewlines || !hasAnyLineBreak(doc, size))
      ) {
        return [];
      }

      const topNodes = collectTopLevelNodes(doc);
      if (topNodes.length === 0) return [];

      const lines = topNodes.flatMap((node) =>
        extractInlineLines(node, stripNewlines)
      );

      const mergedChildren: NodeJSON[] = [];
      if (stripNewlines) {
        for (const line of lines) {
          if (isEmptyInlineLine(line)) continue;
          if (mergedChildren.length > 0) {
            const prevChar = lastInlineChar(mergedChildren);
            const nextChar = firstInlineChar(line);
            if (
              prevChar &&
              !/\s/u.test(prevChar) &&
              nextChar &&
              !/\s/u.test(nextChar)
            ) {
              mergedChildren.push({ text: ' ' });
            }
          }
          mergedChildren.push(...line);
        }
      } else {
        for (let i = 0; i < lines.length; i += 1) {
          if (i > 0) mergedChildren.push({ text: '\n' });
          mergedChildren.push(...lines[i]);
        }
      }

      const first = topNodes[0];
      const keepFirstShell =
        isElementNode(first) && !TRAILING_BLOCK_CONTAINER_TYPES.has(first.type);
      const nextBlock: ElementNode = keepFirstShell
        ? { ...first, children: mergedChildren }
        : { children: mergedChildren, type: 'paragraph' };

      return [
        {
          fit: 'fit',
          insert: sliceOf([nextBlock]),
          kind: 'replace',
          range: span(0, size),
        },
      ];
    },
    id: stripNewlines ? 'single-line' : 'single-block',
    type: '*',
  };
}

/** Core plugin constraining an editor document to a single top-level block. */
export const SingleBlockPlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      provide(correctionFacet, singleBlockCorrection(false)),
      override(InsertBreak, ({ next, tx }) => {
        const range = rangeOf(tx.state.selection);
        if (range && selectionRoot(range)) return next();
        insertText(tx, '\n');
        return true;
      }),
    ],
    key: 'singleBlock',
  });

/** Core plugin constraining an editor document to a single line with no breaks. */
export const SingleLinePlugin =
  /*#__PURE__*/
  definePlugin({
    build: () => [
      provide(correctionFacet, singleBlockCorrection(true)),
      override(InsertBreak, ({ next, tx }) => {
        const range = rangeOf(tx.state.selection);
        if (range && selectionRoot(range)) return next();
        return false;
      }),
    ],
    key: 'singleLine',
  });

function needsTrailingBlock(
  editor: Editor,
  last: ElementNode,
  trailingType: string,
  matchOption: unknown
): boolean {
  if (last.type === trailingType) return false;
  if (typeof matchOption === 'function') {
    return Boolean((matchOption as (node: ElementNode) => boolean)(last));
  }
  if (
    matchOption &&
    typeof matchOption === 'object' &&
    !Array.isArray(matchOption)
  ) {
    for (const [k, v] of Object.entries(
      matchOption as Record<string, unknown>
    )) {
      if (last[k] !== v) return false;
    }
    return true;
  }
  const spec = editor.state.schema.nodes[last.type];
  return (
    Boolean(spec?.void) ||
    TRAILING_BLOCK_CONTAINER_TYPES.has(last.type) ||
    (last.children.length > 0 &&
      last.children.every(
        (c) => isElementNode(c) && !editor.state.schema.nodes[c.type]?.inline
      ))
  );
}

/** Core plugin ensuring the document always ends with a trailing editable block. */
export const TrailingBlockPlugin =
  /*#__PURE__*/
  definePlugin({
    build: ({ options }) => {
      const trailingType =
        typeof options.type === 'string' && options.type
          ? options.type
          : 'paragraph';
      return [
        provide(lifecycleFacet, {
          key: 'trailingBlock',
          onCommit: ({ editor, receipt }) => {
            if (
              !hasEdits(receipt) ||
              hasPlugin(editor, 'singleBlock') ||
              hasPlugin(editor, 'singleLine') ||
              receipt.change.origin === 'undo' ||
              receipt.change.origin === 'redo' ||
              receipt.change.origin === 'remote' ||
              receipt.change.tags.includes('normalize:trailingBlock')
            ) {
              return;
            }
            const blocks = allBlocks(editor);
            const last = blocks.at(-1);
            if (
              !last ||
              !needsTrailingBlock(
                editor,
                last.node,
                trailingType,
                options.match
              )
            ) {
              return;
            }
            editor.update(
              (tx) => {
                insertBlocks(
                  tx,
                  [{ children: [{ text: '' }], type: trailingType }],
                  point(tx.state.doc.size()),
                  'after'
                );
              },
              { merge: true, tags: ['normalize:trailingBlock'] }
            );
          },
        }),
        domEvents({
          pointerdown: ({ editor, event, mounted }) => {
            const { root } = mounted;
            if (
              editor.readOnly ||
              hasPlugin(editor, 'singleBlock') ||
              hasPlugin(editor, 'singleLine')
            ) {
              return false;
            }
            const blocks = allBlocks(editor, root);
            const last = blocks.at(-1);
            if (last) {
              const dom = resolveDOMNode(editor, last.key);
              if (!dom) return false;
              const rect = dom.getBoundingClientRect();
              if (
                (!rect.width && !rect.height) ||
                event.clientY <= rect.bottom
              ) {
                return false;
              }
            }
            const type =
              pluginOptions<{ readonly type?: string }>(editor, 'trailingBlock')
                ?.type || 'paragraph';
            const emptyPlain = Boolean(
              last &&
              last.node.type === type &&
              !last.node.listType &&
              !last.node.listStyleType &&
              !last.node.indent &&
              !last.node.align &&
              !last.node.textAlign &&
              !last.node.locked &&
              last.node.children.length === 1 &&
              isTextNode(last.node.children[0]) &&
              last.node.children[0].text.length === 0
            );
            if (emptyPlain && last) {
              editor.update(
                (tx) => {
                  select(tx, point(last.start, root));
                },
                { save: false }
              );
              focusEditor(editor, root ? { root } : undefined);
              return true;
            }
            editor.update((tx) => {
              const endPos = tx.state.doc.size(root);
              insertBlocks(
                tx,
                [{ children: [{ text: '' }], type }],
                point(endPos, root),
                'after'
              );
              select(tx, point(endPos + 1, root));
            });
            focusEditor(editor, root ? { root } : undefined);
            return true;
          },
        }),
      ];
    },
    key: 'trailingBlock',
    options: {
      match: undefined as unknown,
      type: 'paragraph',
    },
  });
