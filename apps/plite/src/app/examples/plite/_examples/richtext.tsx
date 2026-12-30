'use client';

import {
  BoldPlugin,
  CodePlugin,
  ItalicPlugin,
  ParagraphPlugin,
  UnderlinePlugin,
} from 'platejs';
import {
  definePlugin,
  domElementSpecFacet,
  draw,
  nodeSchema,
  provide,
  setBlock,
  toggleMark,
} from 'platejs/core';
import { PointerPlugin } from 'platejs/dnd';
import { androidKeys, lineKeys } from 'platejs/dom';
import { HistoryPlugin } from 'platejs/history';
import { HtmlPlugin } from 'platejs/html';
import {
  EditorRoot,
  PlateView,
  useCreateEditor,
  useEditor,
} from 'platejs/react';

const RichTextBlocksPlugin = definePlugin({
  key: 'richtext-blocks',
  build: () => [
    nodeSchema({ type: 'heading-one', content: '(text|inline)*' }),
    nodeSchema({ type: 'heading-two', content: '(text|inline)*' }),
    nodeSchema({ type: 'block-quote', content: '(text|inline)*' }),
    provide(domElementSpecFacet, {
      type: 'heading-one',
      renderer: () => draw({ tag: 'h1' }),
    }),
    provide(domElementSpecFacet, {
      type: 'heading-two',
      renderer: () => draw({ tag: 'h2' }),
    }),
    provide(domElementSpecFacet, {
      type: 'block-quote',
      renderer: () => draw({ tag: 'blockquote' }),
    }),
  ],
});

function RichTextToolbar() {
  const editor = useEditor();

  return (
    <div
      style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}
    >
      {(['bold', 'italic', 'underline', 'code'] as const).map((mark) => (
        <button
          data-test-id={`mark-button-${mark}`}
          key={mark}
          onClick={() => {
            editor.update((tx) => toggleMark(tx, mark));
          }}
          onPointerDown={(event) => event.preventDefault()}
          type="button"
        >
          {mark}
        </button>
      ))}
      {(
        ['heading-one', 'heading-two', 'block-quote', 'paragraph'] as const
      ).map((blockType) => (
        <button
          data-test-id={`block-button-${blockType}`}
          key={blockType}
          onClick={() => {
            editor.update((tx) => setBlock(tx, { type: blockType }));
          }}
          onPointerDown={(event) => event.preventDefault()}
          type="button"
        >
          {blockType}
        </button>
      ))}
    </div>
  );
}

export default function RichTextExample() {
  const editor = useCreateEditor({
    initialValue: [
      {
        children: [
          { text: 'This is editable ' },
          { bold: true, text: 'rich' },
          { text: ' text, ' },
          { italic: true, text: 'much' },
          { text: ' better than a ' },
          { code: true, text: '<textarea>' },
          { text: '!' },
        ],
        type: 'paragraph',
      },
      {
        children: [
          {
            text: "Since it's rich text, you can do things like turn a selection of text ",
          },
          { bold: true, text: 'bold' },
          {
            text: ', or add a semantically rendered block quote in the middle of the page, like this:',
          },
        ],
        type: 'paragraph',
      },
      {
        children: [{ text: 'A wise quote.' }],
        type: 'block-quote',
      },
      {
        children: [{ text: 'Try it out for yourself!' }],
        type: 'paragraph',
      },
    ],
    plugins: [
      ParagraphPlugin,
      BoldPlugin,
      ItalicPlugin,
      UnderlinePlugin,
      CodePlugin,
      RichTextBlocksPlugin,
      HtmlPlugin,
      HistoryPlugin,
      PointerPlugin,
      androidKeys,
      lineKeys,
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <RichTextToolbar />
      <PlateView autoFocus placeholder="Enter some rich text..." spellCheck />
    </EditorRoot>
  );
}
