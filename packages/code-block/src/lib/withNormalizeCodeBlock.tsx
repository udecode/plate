import {
  type Descendant,
  type NodeEntry,
  type OverrideEditor,
  type Path,
  type SlateEditor,
  type TCodeBlockElement,
  type TNode,
  ElementApi,
  KEYS,
  PathApi,
  TextApi,
} from 'platejs';

import type { CodeBlockConfig } from './BaseCodeBlockPlugin';

import { setCodeBlockToDecorations } from './setCodeBlockToDecorations';

const isInlineOrText = (editor: SlateEditor, node: TNode) =>
  TextApi.isText(node) ||
  (ElementApi.isElement(node) && editor.api.isInline(node));

const wrapInlineRun = (
  editor: SlateEditor,
  children: Descendant[],
  parentPath: Path,
  startIndex: number,
  codeLineType: string
) => {
  let endIndex = startIndex;

  while (
    endIndex + 1 < children.length &&
    isInlineOrText(editor, children[endIndex + 1])
  ) {
    endIndex += 1;
  }

  const startPath = PathApi.child(parentPath, startIndex);

  editor.tf.withoutNormalizing(() => {
    for (let i = startIndex; i <= endIndex; i++) {
      const child = children[i];

      if (TextApi.isText(child) && 'type' in child) {
        editor.tf.unsetNodes('type', { at: PathApi.child(parentPath, i) });
      }
    }

    editor.tf.wrapNodes(
      { children: [], type: codeLineType },
      { at: startPath }
    );

    for (let offset = 1; offset <= endIndex - startIndex; offset++) {
      editor.tf.moveNodes({
        at: PathApi.next(startPath),
        to: PathApi.child(startPath, offset),
      });
    }
  });
};

/** Normalize code block node to force the pre>code>div.codeline structure. */
export const withNormalizeCodeBlock: OverrideEditor<CodeBlockConfig> = ({
  editor,
  getOptions,
  tf: { normalizeNode },
  type,
}) => ({
  transforms: {
    normalizeNode([node, path]) {
      if (ElementApi.isElement(node) && node.type === type) {
        const codeLineType = editor.getType(KEYS.codeLine);
        const nonCodeLineIndex = node.children.findIndex(
          (child) => !ElementApi.isElement(child) || child.type !== codeLineType
        );

        if (nonCodeLineIndex !== -1) {
          const nonCodeLine = node.children[nonCodeLineIndex];

          if (isInlineOrText(editor, nonCodeLine)) {
            wrapInlineRun(
              editor,
              node.children,
              path,
              nonCodeLineIndex,
              codeLineType
            );
          } else {
            editor.tf.setNodes(
              { type: codeLineType },
              { at: PathApi.child(path, nonCodeLineIndex) }
            );
          }

          return;
        }

        // Decorate is called on selection change as well, so we prefer to only run this on code block changes.
        if (getOptions().lowlight) {
          setCodeBlockToDecorations(editor, [
            node,
            path,
          ] as NodeEntry<TCodeBlockElement>);
        }
      }

      normalizeNode([node, path]);
    },
  },
});
