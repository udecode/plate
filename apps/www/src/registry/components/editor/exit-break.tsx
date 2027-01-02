'use client';

import {
  blockOf,
  chainAt,
  definePlugin,
  type Editor,
  elementOf,
  keymap,
  ParagraphPlugin,
  point,
  replace,
  select,
} from 'platejs';

function exitBlock(editor: Editor, before = false): boolean {
  if (editor.readOnly) return false;
  const block = blockOf(editor);
  if (!block) return false;
  const chain = chainAt(editor, point(block.at, block.root));
  const target = chain.at(-1) ?? block;
  const result = editor.updateResult((tx) => {
    const live = elementOf(tx, target.key);
    if (!live) return false;
    const insertAt = before
      ? live.at
      : live.at +
        (live.node.children.length > 0 ||
        !tx.state.schema.nodes[live.node.type]?.void
          ? live.end - live.at + 1
          : 1);
    replace(
      tx,
      insertAt,
      insertAt,
      live.root,
      [{ children: [{ text: '' }], type: ParagraphPlugin.key }],
      'precise'
    );
    const caretPos = Math.min(tx.state.doc.size(live.root), insertAt + 1);
    select(tx, point(caretPos, live.root));
    return true;
  });
  if (result.status === 'committed') return result.value;
  return (
    result.status === 'refused' &&
    (result.code === 'block-locked' || result.code.startsWith('root-locked:'))
  );
}

export const ExitBreakKit = [
  definePlugin({
    key: 'exitBreak',
    build() {
      return [
        keymap('exitBreak', {
          insert: {
            handler: ({ editor }) => exitBlock(editor, false),
            keys: 'mod+enter',
          },
          insertBefore: {
            handler: ({ editor }) => exitBlock(editor, true),
            keys: 'mod+shift+enter',
          },
        }),
      ];
    },
  }),
];
