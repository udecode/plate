'use client';

import {
  InsertData,
  InsertText,
  definePlugin,
  nodesBlock,
  override,
  schema,
  schemaContribution,
  textInsert,
} from 'platejs';
import { PointerPlugin } from 'platejs/dnd';
import { isHotkey } from 'platejs/dom';
import { history } from 'platejs/history';
import {
  EditorContent,
  EditorRoot,
  useCreateEditor,
  useEditor,
} from 'platejs/react';
import type { PointerEvent } from 'react';

import { cn } from '@/utils/cn';

import {
  convertSelectionToCodeBlock,
  insertCodeBlockBreak,
  preventLeadingCodeBlockBackspace,
  updateSelectedCode,
} from './code-highlighting/code-block-editing';
import { codeHighlightingSource } from './code-highlighting/code-decorations';
import {
  CodeBlockType,
  CodeIndent,
  initialCodeHighlightingValue,
  prismThemeStyles,
} from './code-highlighting/fixtures';
import { Button, Icon, Toolbar } from './components';
import type { CustomValue } from './custom-types.d';

const CodeBlockTextPastePlugin = definePlugin({
  key: 'codeBlockTextPaste',
  build: () => [
    schemaContribution(
      {
        elements: {
          [CodeBlockType]: { content: schema.content.text({ max: 1, min: 1 }) },
        },
      },
      'codeBlockTextPaste'
    ),
    override(InsertData, ({ input, next, tx }) => {
      const text = input.getData?.('text/plain');

      if (!text || nodesBlock(tx)?.[0].type !== CodeBlockType) {
        return next();
      }

      textInsert(tx, text.replace(/\r\n?/g, '\n'));
      return true;
    }),
  ],
});

const CodeBlockButton = () => {
  const editor = useEditor();

  return (
    <Button
      active
      data-test-id="code-block-button"
      onClick={() => {
        convertSelectionToCodeBlock(editor);
      }}
      onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
        event.preventDefault();
      }}
    >
      <Icon>code</Icon>
    </Button>
  );
};

const CodeHighlightingExample = () => {
  const editor = useCreateEditor<CustomValue>({
    plugins: [history(), CodeBlockTextPastePlugin, PointerPlugin],
    initialValue: initialCodeHighlightingValue,
  });

  return (
    <EditorRoot decorations={[codeHighlightingSource]} editor={editor}>
      <Toolbar>
        <CodeBlockButton />
      </Toolbar>
      <EditorContent
        onKeyDown={(event, { editor: viewEditor }) => {
          if (isHotkey(['mod+shift+c', 'mod+alt+c'], event)) {
            convertSelectionToCodeBlock(viewEditor);
            return true;
          }

          if (insertCodeBlockBreak(editor, event)) {
            return true;
          }

          if (preventLeadingCodeBlockBackspace(editor, event)) {
            return true;
          }

          const isTab = isHotkey('tab', event);
          const isShiftTab = isHotkey('shift+tab', event);

          if (!isTab && !isShiftTab) {
            return undefined;
          }

          const handledCode = updateSelectedCode(
            editor,
            isShiftTab ? 'outdent' : 'indent'
          );

          if (!handledCode && isTab) {
            editor.update((tx) => {
              tx.run(InsertText, { text: CodeIndent });
            });
          }

          return true;
        }}
        domSpec={{
          element: (node) => ({
            tag: 'div',
            className: cn(
              'editor-code-highlighting-positioned',
              node.type === CodeBlockType && 'editor-code-highlighting-block'
            ),
            ...(node.type === CodeBlockType
              ? { attrs: { spellcheck: 'false' } }
              : {}),
          }),
        }}
      />
      <style>{prismThemeStyles}</style>
    </EditorRoot>
  );
};

export default CodeHighlightingExample;
