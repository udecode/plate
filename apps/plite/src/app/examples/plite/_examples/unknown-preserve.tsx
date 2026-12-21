'use client';

import { defineEditorSchema, type EditorDocumentValue, schema } from 'platejs';
import { history } from 'platejs/history';
import {
  registryWidgetAdapter,
  EditorContent,
  EditorRoot,
  type RenderElementProps,
  type RenderUnknownElementProps,
  useCreateEditor,
} from 'platejs/react';
import React, { useState } from 'react';

const UNKNOWN_PRESERVE_SCHEMA = defineEditorSchema('unknownPreserveExample', {
  elements: {
    paragraph: schema.element.textBlock(),
  },
  id: 'unknown-preserve-example',
  root: schema.content.openBlocks({
    default: { type: 'paragraph' },
    min: 1,
  }),
  unknown: 'preserve',
  version: 1,
});

const INITIAL_VALUE: EditorDocumentValue = {
  children: [
    {
      children: [
        { text: 'Lead ' },
        { children: [{ text: 'hidden-inline' }], type: 'futureChip' },
        { text: ' tail' },
      ],
      type: 'paragraph',
    },
    {
      children: [{ text: 'hidden-block' }],
      type: 'futureWidget',
    },
    {
      childRoots: { body: 'root:future-1' },
      children: [{ text: '' }],
      type: 'futureSyncedBlock',
    },
    {
      children: [{ text: 'After' }],
      type: 'paragraph',
    },
  ],
  roots: {
    'root:future-1': [
      { children: [{ text: 'Synced child' }], type: 'paragraph' },
    ],
  },
};

const renderElement = ({ attributes, children }: RenderElementProps) => (
  <p {...attributes}>{children}</p>
);

const renderUnknownElement = ({
  attributes,
  element,
  inline,
}: RenderUnknownElementProps) => {
  const { childRoots } = element as { childRoots?: unknown };
  const hasChildRoots =
    typeof childRoots === 'object' &&
    childRoots !== null &&
    Object.keys(childRoots).length > 0;

  if (inline) {
    return (
      <span
        {...attributes}
        className="mx-0.5 inline-flex items-center rounded border px-1 text-xs"
        contentEditable={false}
        data-unknown-element={element.type}
        data-unknown-inline="true"
      >
        {element.type}
      </span>
    );
  }

  return (
    <div
      {...attributes}
      className="my-1 rounded border border-dashed p-2 text-xs"
      contentEditable={false}
      data-unknown-element={element.type}
      data-unknown-has-child-roots={hasChildRoots ? 'true' : undefined}
      data-unknown-inline="false"
    >
      {element.type} ({hasChildRoots ? 'Refresh to delete' : 'Refresh to edit'})
    </div>
  );
};

const UnknownPreserveExample = () => {
  const editor = useCreateEditor({
    initialValue: INITIAL_VALUE,
    plugins: [UNKNOWN_PRESERVE_SCHEMA, history()],
  });
  const [lastError, setLastError] = useState<string>('');

  const tryDeleteChildRootBlock = () => {
    try {
      const index = editor.read
        .children()
        .findIndex(
          (node) => 'type' in node && node.type === 'futureSyncedBlock'
        );
      if (index !== -1) {
        editor.update((tx) => {
          tx.nodes.remove({ at: [index] });
        });
      }
      setLastError('allowed');
    } catch (error) {
      setLastError(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div className="space-y-3 p-4" id="unknown-preserve-surface">
      <div className="flex items-center gap-2">
        <button
          data-action="delete-child-root-block"
          onClick={tryDeleteChildRootBlock}
          type="button"
        >
          Try delete childRoots unknown
        </button>
        <span data-last-error={lastError}>{lastError}</span>
      </div>
      <EditorRoot editor={editor} unknownWidget={renderUnknownElement}>
        <EditorContent
          aria-label="Unknown preserve editor"
          className="min-h-[160px] rounded border p-3"
          id="unknown-preserve"
          stages={[registryWidgetAdapter({ renderElement })]}
        />
      </EditorRoot>
    </div>
  );
};

export default UnknownPreserveExample;
