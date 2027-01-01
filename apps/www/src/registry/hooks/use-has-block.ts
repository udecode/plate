'use client';

import { type Editor, type NodeJSON, valueOf } from 'platejs';
import { useEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { topBlockAt } from '@/registry/lib/editor-document';

/** Count matches once, then inspect only the blocks replaced by each edit. */
function createBlockSelector(
  editor: Editor,
  matches: (node: NodeJSON) => boolean
) {
  let previous = editor.state;
  let count = valueOf(editor).children.reduce(
    (n, node) => n + Number(matches(node)),
    0
  );
  return () => {
    const current = editor.state;
    if (current.doc === previous.doc) return count > 0;
    for (const [from, to, start, end] of current.doc.splices(previous.doc)) {
      for (let i = from; i < to; i++) {
        const block = topBlockAt(previous, i);
        if (block && matches(block.node)) count -= 1;
      }
      for (let i = start; i < end; i++) {
        const block = topBlockAt(current, i);
        if (block && matches(block.node)) count += 1;
      }
    }
    previous = current;
    return count > 0;
  };
}

export function useHasBlock(matches: (node: NodeJSON) => boolean) {
  const editor = useEditor();
  const select = React.useMemo(
    () => createBlockSelector(editor, matches),
    [editor, matches]
  );
  return useEditorSelector(select, { dependsOn: 'document' });
}
