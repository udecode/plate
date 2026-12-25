import { HtmlPlugin } from 'platejs';
import { PointerPlugin } from 'platejs/dnd';
import { history } from 'platejs/history';
import { EditorContent, EditorRoot, useCreateEditor } from 'platejs/react';

import { Toolbar } from './components';
import { richTextBlock } from './rich-text-dom';
import { RichTextPlugin, handleRichTextKeyDown } from './richtext/commands';
import {
  BlockButton,
  ClearFormattingButton,
  MarkButton,
} from './richtext/toolbar';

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

export default RichTextExample;
