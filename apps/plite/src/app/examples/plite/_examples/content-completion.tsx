'use client';

import {
  defineEditorSchema,
  property,
  schema,
  nodesInsert,
  nodesRemove,
} from 'platejs';
import { history } from 'platejs/history';
import {
  EditorContent,
  EditorRoot,
  useCreateEditor,
  useEditor,
} from 'platejs/react';

import type { CustomElement, ParagraphElement } from './custom-types.d';

const c = schema.content;

const ContentCompletion = defineEditorSchema('contentCompletionProofSchema', {
  elements: {
    'block-quote': {
      content: c.type('paragraph', {
        default: { type: 'paragraph' },
        min: 1,
      }),
    },
    paragraph: { content: c.text() },
    title: { content: c.text() },
  },
  id: 'content-completion-proof',
  properties: [schema.textProperty('bold', property.boolean())],
  root: c.prefix(
    [{ element: 'title' }],
    c.any([c.type('title'), c.type('paragraph'), c.type('block-quote')], {
      default: { type: 'paragraph' },
      min: 1,
    })
  ),
  unknown: 'reject',
  version: 1,
});

const paragraph = (text: string, bold?: boolean): ParagraphElement => ({
  children: [bold ? { bold, text } : { text }],
  type: 'paragraph',
});

const initialValue: CustomElement[] = [
  { children: [{ text: 'Title' }], type: 'title' },
  paragraph('Remove my text node'),
  {
    children: [paragraph('Lead'), paragraph('Block'), paragraph('Tail')],
    type: 'block-quote',
  },
  paragraph('bold', true),
  paragraph('bold', true),
  paragraph('Other line'),
];

const Commands = () => {
  const editor = useEditor();
  const command = (label: string, run: () => void) => (
    <button
      className="rounded border px-3 py-1"
      onClick={run}
      onMouseDown={(event) => event.preventDefault()}
      type="button"
    >
      {label}
    </button>
  );

  return (
    <div className="flex flex-wrap gap-2" contentEditable={false}>
      {command('Remove the text node of line 2', () => {
        editor.update((tx) => {
          nodesRemove(tx, { at: [1, 0] });
        });
      })}
      {command('Insert a heading above the title', () => {
        editor.update((tx) => {
          nodesInsert(
            tx,
            { children: [{ text: 'New' }], type: 'title' },
            { at: [0] }
          );
        });
      })}
    </div>
  );
};

const ContentCompletionExample = () => {
  const editor = useCreateEditor({
    initialValue,
    plugins: [ContentCompletion, history()],
  });

  return (
    <EditorRoot editor={editor}>
      <div className="flex flex-col gap-4" id="content-completion-surface">
        <Commands />
        <EditorContent
          aria-label="Content completion editor"
          id="content-completion"
          domSpec={{
            element: ({ type }) => {
              if (type === 'title') return { tag: 'h1' };
              if (type === 'block-quote') {
                return { tag: 'section', className: 'border-l-2 pl-3' };
              }
              return { tag: 'p' };
            },
          }}
        />
      </div>
    </EditorRoot>
  );
};

export default ContentCompletionExample;
