'use client';

import { BoldPlugin, CodePlugin, ParagraphPlugin } from 'platejs';
import {
  definePlugin,
  domElementSpecFacet,
  draw,
  nodeSchema,
  provide,
  schemaContribution,
} from 'platejs/core';
import { PointerPlugin } from 'platejs/dnd';
import { androidKeys, lineKeys } from 'platejs/dom';
import { HistoryPlugin } from 'platejs/history';
import { HtmlPlugin } from 'platejs/html';
import {
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  nodeView,
  PlateView,
  useCreateEditor,
} from 'platejs/react';

const BODY_ROOT = 'editable-void:initial:body';

function EditableVoidComponent(props: EditorElementProps) {
  return (
    <EditorElement {...props} contentEditable={false}>
      <div style={{ border: '1px solid #ccc', padding: 12 }}>
        <div contentEditable={false}>
          <label>
            Name: <input type="text" />
          </label>
        </div>
        <EditorRoot root={BODY_ROOT}>
          <PlateView
            aria-label="Editable void rich content"
            placeholder="Tell us about yourself..."
          />
        </EditorRoot>
      </div>
    </EditorElement>
  );
}

const EditableVoidPlugin = definePlugin({
  key: 'editable-voids',
  build: () => [
    schemaContribution({ roots: { [BODY_ROOT]: 'block+' } }),
    nodeSchema({ type: 'editable-void', void: true }),
    nodeSchema({ type: 'block-quote', content: '(text|inline)*' }),
    provide(domElementSpecFacet, {
      type: 'block-quote',
      renderer: () => draw({ tag: 'blockquote' }),
    }),
    nodeView({ component: EditableVoidComponent, type: 'editable-void' }),
  ],
});

export default function EditableVoidsExample() {
  const editor = useCreateEditor({
    initialValue: {
      children: [
        {
          children: [
            {
              text: 'In addition to nodes that contain editable text, you can insert void nodes, which can also contain editable elements, inputs, or rich same-runtime child roots.',
            },
          ],
          type: 'paragraph',
        },
        { children: [{ text: '' }], type: 'editable-void' },
        {
          children: [
            {
              text: 'The editable void above stores its body in an extra root.',
            },
          ],
          type: 'paragraph',
        },
      ],
      roots: {
        [BODY_ROOT]: [
          {
            children: [
              { text: 'This is editable ' },
              { bold: true, text: 'rich' },
              { text: ' text, much better than a ' },
              { code: true, text: '<textarea>' },
              { text: '!' },
            ],
            type: 'paragraph',
          },
          {
            children: [
              {
                text: "Since it's rich text, it can live in a same-runtime child root instead of a nested independent editor.",
              },
            ],
            type: 'paragraph',
          },
          {
            children: [{ text: 'A wise quote.' }],
            type: 'block-quote',
          },
        ],
      },
    },
    plugins: [
      ParagraphPlugin,
      BoldPlugin,
      CodePlugin,
      HtmlPlugin,
      HistoryPlugin,
      PointerPlugin,
      EditableVoidPlugin,
      androidKeys,
      lineKeys,
    ],
  });

  return (
    <EditorRoot editor={editor}>
      <PlateView placeholder="Enter some text..." />
    </EditorRoot>
  );
}
