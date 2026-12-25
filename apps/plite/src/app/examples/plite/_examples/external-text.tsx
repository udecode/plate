'use client';

import {
  type DecorationSource,
  HtmlPlugin,
  InsertBreak,
  defineEditorSchema,
  definePlugin,
  isTextNode,
  nodesAbove,
  override,
  schema,
  selectionGet,
  textInsert,
  valueGet,
} from 'platejs';
import { history } from 'platejs/history';
import {
  EditorContent,
  EditorRoot,
  type RenderElementProps,
  registryWidgetAdapter,
  useCreateEditor,
  useEditorHistory,
  useEditorSelector,
} from 'platejs/react';
import { StrictMode, useMemo, useState } from 'react';

import { textareaAdapter } from './external-text/textarea-adapter';
import { paragraphDOM } from './rich-text-dom';

export { textareaAdapter };

const textSchema = defineEditorSchema('externalTextExampleSchema', {
  elements: {
    'external-text': { content: schema.content.text({ min: 1, max: 1 }) },
    paragraph: { content: schema.content.text({ min: 0 }) },
  },
  id: 'external-text-example',
  root: schema.content.types(['paragraph', 'external-text'], {
    default: { type: 'paragraph' },
    min: 1,
  }),
  roots: {
    notes: schema.content.types(['paragraph', 'external-text'], {
      default: { type: 'paragraph' },
      min: 1,
    }),
  },
  version: 1,
});

const externalTextLines = definePlugin({
  key: 'externalTextExampleLines',
  build: () => [
    override(InsertBreak, ({ next, tx }) => {
      const selection = selectionGet(tx);

      if (
        !selection ||
        !nodesAbove(tx, { at: selection, type: 'external-text' })
      ) {
        return next();
      }

      textInsert(tx, '\n', { at: selection });
      return true;
    }),
  ],
});

const ExternalText = ({ attributes, slots }: RenderElementProps) => (
  <div {...attributes} className="my-3">
    {slots.externalText({
      adapter: textareaAdapter,
      ariaLabel: 'External text',
    })}
  </div>
);

const externalStages = [
  registryWidgetAdapter({
    components: { 'external-text': ExternalText },
    externalTextLabels: { 'external-text': 'External text' },
  }),
];

const Status = () => {
  const snapshot = useEditorSelector((current) =>
    JSON.stringify(
      {
        selection: selectionGet(current),
        value: valueGet(current),
      },
      null,
      2
    )
  );
  const commands = useEditorHistory({ focusPolicy: 'preserve' });
  return (
    <>
      <div className="flex gap-2">
        <button
          className="rounded border px-3 py-1"
          disabled={!commands.canUndo}
          onClick={commands.undo}
          type="button"
        >
          Undo
        </button>
        <button
          className="rounded border px-3 py-1"
          disabled={!commands.canRedo}
          onClick={commands.redo}
          type="button"
        >
          Redo
        </button>
      </div>
      <details className="mt-4 text-sm">
        <summary>Canonical value and selection</summary>
        <pre
          className="mt-2 overflow-auto rounded bg-muted p-3 text-xs"
          data-test-id="external-text-state"
        >
          {snapshot}
        </pre>
      </details>
    </>
  );
};

const ExternalTextExample = () => {
  const editor = useCreateEditor({
    plugins: [HtmlPlugin, textSchema, externalTextLines, history()],
    initialValue: {
      children: [
        {
          type: 'paragraph',
          children: [{ text: 'Before the external view.' }],
        },
        {
          type: 'external-text',
          children: [
            { text: 'One canonical text.\nEdit either view.\nUndo is shared.' },
          ],
        },
        { type: 'paragraph', children: [{ text: 'After the external view.' }] },
      ],
      roots: {
        notes: [
          {
            type: 'external-text',
            children: [{ text: 'An independently addressed note.' }],
          },
        ],
      },
    },
  });
  const [readOnly, setReadOnly] = useState(false);
  const [second, setSecond] = useState(false);
  const [showDecorations, setShowDecorations] = useState(false);
  const [root, setRoot] = useState<'notes' | undefined>();
  const [outerEvents, setOuterEvents] = useState(0);
  const outerEvent = () => {
    setOuterEvents((count) => count + 1);
  };
  const decorations = useMemo<DecorationSource[]>(
    () =>
      showDecorations
        ? [
            {
              id: 'external-text-example-decorations',
              read: ({ entry: [node, path] }) =>
                isTextNode(node) && node.text.length > 0
                  ? [0, 1].map((index) => ({
                      key: `decoration:${path.join('.')}:${index}`,
                      attributes: {
                        'data-example-decoration': index,
                        style: {
                          backgroundColor: index
                            ? 'color-mix(in srgb, #22c55e 30%, var(--background))'
                            : 'color-mix(in srgb, #facc15 35%, var(--background))',
                          color: 'var(--foreground)',
                        },
                      },
                      range: {
                        anchor: { path, offset: index },
                        focus: { path, offset: Math.min(node.text.length, 10) },
                      },
                    }))
                  : [],
            },
          ]
        : [],
    [showDecorations]
  );
  return (
    <StrictMode>
      <EditorRoot decorations={decorations} editor={editor}>
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            One Plite document, two rendering engines. The textarea demonstrates
            the adapter contract; it is not a large-code editor.
          </p>
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <label className="flex items-center gap-2">
              <input
                checked={readOnly}
                onChange={(event) => setReadOnly(event.target.checked)}
                type="checkbox"
              />
              Read-only
            </label>
            <label className="flex items-center gap-2">
              <input
                checked={second}
                onChange={(event) => setSecond(event.target.checked)}
                type="checkbox"
              />
              Second external view
            </label>
            <label className="flex items-center gap-2">
              <input
                checked={showDecorations}
                onChange={(event) => setShowDecorations(event.target.checked)}
                type="checkbox"
              />
              Show decorations
            </label>
            <label>
              Root{' '}
              <select
                aria-label="View root"
                className="rounded border p-1"
                onChange={(event) =>
                  setRoot(event.target.value === 'notes' ? 'notes' : undefined)
                }
                value={root ?? 'document'}
              >
                <option value="document">Document</option>
                <option value="notes">Notes</option>
              </select>
            </label>
            <span>
              Outer input events:{' '}
              <output data-test-id="external-text-outer-events">
                {outerEvents}
              </output>
            </span>
          </div>
          {showDecorations && (
            <p className="text-sm text-muted-foreground">
              Native Plite paints decoration ranges. The textarea receives the
              same ranges, but cannot style text inside its input.
            </p>
          )}
          <div className="grid gap-6 md:grid-cols-2">
            <section className="min-w-0">
              <h3 className="mb-2 font-medium">Native Plite</h3>
              <EditorContent
                aria-label="Native document"
                className="min-h-48 rounded-md border p-4"
                id="external-text-native"
                readOnly={readOnly}
                domSpec={{
                  element: ({ type }) =>
                    type === 'external-text'
                      ? {
                          tag: 'pre',
                          className:
                            'my-3 rounded-md border p-3 font-mono text-sm whitespace-pre-wrap',
                        }
                      : { tag: 'p' },
                }}
                root={root}
              />
            </section>
            <section className="min-w-0">
              <h3 className="mb-2 font-medium">External text view</h3>
              <EditorContent
                aria-label="External document"
                className="min-h-48 rounded-md border p-4"
                id="external-text-primary"
                onDOMBeforeInput={outerEvent}
                onInput={outerEvent}
                onKeyDown={outerEvent}
                onCopy={outerEvent}
                onCut={outerEvent}
                onPaste={outerEvent}
                onDrop={outerEvent}
                readOnly={readOnly}
                domSpec={paragraphDOM}
                stages={externalStages}
                root={root}
              />
            </section>
            {second && (
              <section className="min-w-0">
                <h3 className="mb-2 font-medium">Second external view</h3>
                <EditorContent
                  aria-label="Second external document"
                  className="min-h-48 rounded-md border p-4"
                  id="external-text-secondary"
                  readOnly={readOnly}
                  domSpec={paragraphDOM}
                  stages={externalStages}
                  root={root}
                />
              </section>
            )}
          </div>
          <Status />
        </div>
      </EditorRoot>
    </StrictMode>
  );
};

export default ExternalTextExample;
