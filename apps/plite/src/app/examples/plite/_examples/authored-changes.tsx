'use client';

import {
  HtmlPlugin,
  InsertBreak,
  definePlugin,
  override,
  property,
  redo,
  schema,
  textInsert,
  undo,
  nodesAbove,
  selectionGet,
  schemaContribution,
} from 'platejs';
import {
  type AuthoredChange,
  type AuthoredMark,
  authored,
  authoredChanges,
  authoredSubscribeRefusals,
  authoredView,
  authoredDecide,
  authoredSetView,
} from 'platejs/authored';
import type { createCodeMirrorAdapter } from 'platejs/code-block/codemirror';
import type { DOMSpec } from 'platejs/dom';
import { history } from 'platejs/history';
import {
  registryWidgetAdapter,
  EditorContent,
  EditorRoot,
  type RenderElementProps,
  type RenderVoidProps,
  useCreateEditor,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useElementSelected,
} from 'platejs/react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

import { textareaAdapter } from './external-text';

const historyPlugin = history();

type CodeMirrorAdapter = ReturnType<typeof createCodeMirrorAdapter>;

let resolvedCodeMirrorAdapter: CodeMirrorAdapter | null = null;
let pendingCodeMirrorAdapter: Promise<CodeMirrorAdapter> | null = null;

const loadCodeMirrorAdapter = () => {
  if (resolvedCodeMirrorAdapter) {
    return Promise.resolve(resolvedCodeMirrorAdapter);
  }
  pendingCodeMirrorAdapter ??= Promise.all([
    import('@codemirror/commands'),
    import('@codemirror/view'),
    import('platejs/code-block/codemirror'),
  ]).then(([{ standardKeymap }, { keymap }, { createCodeMirrorAdapter }]) => {
    resolvedCodeMirrorAdapter = createCodeMirrorAdapter({
      extensions: keymap.of(standardKeymap),
    });
    return resolvedCodeMirrorAdapter;
  });
  return pendingCodeMirrorAdapter;
};
const inlineSchema = definePlugin({
  key: 'authoredExampleInlineSchema',
  build() {
    return [
      schemaContribution(
        {
          unknown: 'preserve',
          elements: {
            code: { content: schema.content.text({ min: 1, max: 1 }) },
            mention: {
              properties: { label: property.string() },
              void: 'markable-inline',
            },
            media: {
              properties: { label: property.string() },
              void: 'block',
            },
            link: {
              content: schema.content.text({ default: 'text', min: 1 }),
              inline: true,
            },
            paragraph: schema.element.textBlock(),
          },
          root: schema.content.openBlocks({
            default: { type: 'paragraph' },
          }),
        },
        'authoredExampleInlineSchema'
      ),
    ];
  },
});
const codeLines = definePlugin({
  key: 'authoredExampleCodeLines',
  build: () => [
    override(InsertBreak, ({ next, tx }) => {
      const selection = selectionGet(tx);

      if (!selection || !nodesAbove(tx, { at: selection, type: 'code' })) {
        return next();
      }

      textInsert(tx, '\n', { at: selection });
      return true;
    }),
  ],
});
const proposal = { intent: 'propose' } as const;
const paragraph = (text: string) => ({
  type: 'paragraph',
  children: [{ text }],
});
const samples = {
  'media-first': {
    label: 'Media at document start',
    value: [
      { type: 'media', label: 'Preview', children: [{ text: '' }] },
      paragraph('AB'),
    ],
  },
  'media-last': {
    label: 'Media at document end',
    value: [
      paragraph('AB'),
      { type: 'media', label: 'Preview', children: [{ text: '' }] },
    ],
  },
  'media-only': {
    label: 'One media block',
    value: [{ type: 'media', label: 'Preview', children: [{ text: '' }] }],
  },
  atomics: {
    label: 'Mentions and media',
    value: [
      {
        type: 'paragraph',
        children: [
          { text: 'A' },
          { type: 'mention', label: 'Alice', children: [{ text: '' }] },
          { text: 'B' },
        ],
      },
      { type: 'media', label: 'Preview', children: [{ text: '' }] },
      paragraph('CD'),
    ],
  },
  codemirror: {
    label: 'CodeMirror',
    value: [{ type: 'code', children: [{ text: 'AB' }] }],
  },
  'codemirror-boundaries': {
    label: 'CodeMirror and paragraphs',
    value: [
      paragraph('EF'),
      { type: 'code', children: [{ text: 'AB' }] },
      paragraph('CD'),
    ],
  },
  'external-text': {
    label: 'External text editor',
    value: [{ type: 'code', children: [{ text: 'AB' }] }],
  },
  paragraphs: {
    label: 'Paragraphs',
    value: [
      paragraph('A shared draft.'),
      paragraph('Select a phrase, type a replacement, and review the result.'),
    ],
  },
  'quote-suffix': {
    label: 'Paragraph and quote',
    value: [paragraph('AB'), { type: 'quote', children: [paragraph('CD')] }],
  },
  'quote-prefix': {
    label: 'Quote and paragraph',
    value: [{ type: 'quote', children: [paragraph('AB')] }, paragraph('CD')],
  },
  'two-quotes': {
    label: 'Two quotes',
    value: [
      { type: 'quote', children: [paragraph('AB')] },
      { type: 'quote', children: [paragraph('CD')] },
    ],
  },
  'table-cell': {
    label: 'Paragraphs in a table cell',
    value: [
      {
        type: 'table',
        children: [
          {
            type: 'table-row',
            children: [
              {
                type: 'table-cell',
                children: [paragraph('AB'), paragraph('CD')],
              },
              { type: 'table-cell', children: [paragraph('Other cell')] },
            ],
          },
        ],
      },
    ],
  },
  'named-root': {
    label: 'Quotes in a named root',
    value: {
      children: [paragraph('Main document')],
      roots: {
        notes: [
          { type: 'quote', children: [paragraph('AB')] },
          { type: 'quote', children: [paragraph('CD')] },
        ],
      },
    },
  },
  link: {
    label: 'Inline link',
    value: [
      {
        type: 'paragraph',
        children: [
          { text: 'A' },
          { type: 'link', url: '/docs', children: [{ text: 'BC' }] },
          { text: 'D' },
        ],
      },
    ],
  },
};

const kindsOf = (node: object) =>
  new Set(
    ((node as { authored?: readonly AuthoredMark[] }).authored ?? []).map(
      (mark) => mark.kind
    )
  );

const ReviewVoid = ({ attributes, element }: RenderVoidProps) => {
  const selected = useElementSelected();
  const kinds = kindsOf(element);
  const marks = cn(
    kinds.has('insert') && 'bg-emerald-100 text-emerald-800 underline',
    kinds.has('delete') && 'bg-red-50 text-red-700 line-through'
  );
  return element.type === 'mention' ? (
    <span {...attributes}>
      <span
        className={cn(
          'rounded bg-blue-100 px-1 text-gray-900',
          marks,
          'data-[selected=true]:bg-blue-300'
        )}
        data-authored-atomic="mention"
        data-selected={selected}
      >
        @{String(element.label)}
      </span>
    </span>
  ) : (
    <div {...attributes}>
      <div
        className={cn(
          'my-2 rounded border bg-gray-100 p-3 text-gray-900',
          marks,
          'data-[selected=true]:bg-blue-300'
        )}
        data-authored-atomic="media"
        data-selected={selected}
      >
        {String(element.label)}
      </div>
    </div>
  );
};

const splitJoinMark = (element: object) => {
  const kinds = kindsOf(element);
  return cn(
    (kinds.has('split') || kinds.has('join')) &&
      "relative before:absolute before:-left-4 before:content-['¶']",
    kinds.has('split') &&
      'before:text-emerald-700 dark:before:text-emerald-300',
    kinds.has('join') &&
      'before:text-red-700 before:line-through dark:before:text-red-300'
  );
};

const reviewDOM: DOMSpec = {
  leaf: (marks) => {
    const kinds = kindsOf(marks);
    return {
      className: cn(
        kinds.has('insert') &&
          'bg-emerald-100 text-emerald-800 underline dark:bg-emerald-950 dark:text-emerald-200',
        kinds.has('delete') &&
          'bg-red-50 text-red-700 line-through dark:bg-red-950 dark:text-red-300',
        kinds.has('format') &&
          'bg-amber-100 text-gray-900 dark:bg-amber-950 dark:text-amber-100'
      ),
    };
  },
  element: (element) => {
    if (element.type === 'link') {
      return {
        tag: 'a',
        className: 'text-blue-600 underline',
        attrs: { href: String(element.url) },
      };
    }
    if (element.type === 'quote') {
      return {
        tag: 'blockquote',
        className: cn('my-2 border-l-2 pl-3', splitJoinMark(element)),
      };
    }
    if (element.type === 'table') {
      return {
        tag: 'table',
        className: 'w-full border-collapse',
      };
    }
    if (element.type === 'table-row') {
      return { tag: 'tr' };
    }
    if (element.type === 'table-cell') {
      return {
        tag: 'td',
        className: 'border p-2 align-top',
      };
    }
    return element.type === 'paragraph'
      ? { tag: 'div', className: splitJoinMark(element) }
      : null;
  },
};

const ReviewEditable = ({
  external,
  label,
}: {
  external?: 'codemirror' | 'textarea';
  label: string;
}) => {
  const [cmAdapter, setCmAdapter] = useState<CodeMirrorAdapter | null>(() =>
    external === 'codemirror' ? resolvedCodeMirrorAdapter : null
  );

  useEffect(() => {
    if (external !== 'codemirror' || cmAdapter) return undefined;
    let active = true;
    void loadCodeMirrorAdapter().then((adapter) => {
      if (active) setCmAdapter(adapter);
    });
    return () => {
      active = false;
    };
  }, [cmAdapter, external]);

  const Code = useCallback(
    ({ attributes, element, slots }: RenderElementProps) => (
      <div {...attributes} className={splitJoinMark(element)}>
        {external
          ? external === 'codemirror'
            ? cmAdapter
              ? slots.externalText({
                  adapter: cmAdapter,
                  ariaLabel: `${label} code`,
                  config: {},
                })
              : null
            : slots.externalText({
                adapter: textareaAdapter,
                ariaLabel: `${label} text`,
              })
          : slots.children()}
      </div>
    ),
    [cmAdapter, external, label]
  );

  const stages = useMemo(
    () => [
      registryWidgetAdapter({
        components: {
          code: Code,
          media: ReviewVoid,
          mention: ReviewVoid,
        },
      }),
    ],
    [Code]
  );

  return (
    <EditorContent
      aria-label={label}
      className="min-h-44 rounded-lg border p-4 outline-none focus:ring-2 focus:ring-blue-500/30"
      domSpec={reviewDOM}
      stages={stages}
    />
  );
};

const ReviewSurface = ({
  external,
  label,
}: {
  external?: 'codemirror' | 'textarea';
  label: string;
}) => {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const mode = useEditorSelector((currentEditor) =>
    authoredView(currentEditor)
  );

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap gap-2" aria-label={`${label} controls`}>
        <Button
          aria-pressed={'intent' in mode && mode.intent === 'propose'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => authoredSetView(editor, proposal)}
          size="sm"
          variant="outline"
        >
          Suggest
        </Button>
        <Button
          aria-pressed={'intent' in mode && mode.intent === 'edit'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => authoredSetView(editor, { intent: 'edit' })}
          size="sm"
          variant="outline"
        >
          Edit
        </Button>
        <Button
          aria-pressed={'preview' in mode && mode.preview === 'accepted'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => authoredSetView(editor, { preview: 'accepted' })}
          size="sm"
          variant="outline"
        >
          Preview accepted
        </Button>
        <Button
          aria-pressed={'preview' in mode && mode.preview === 'proposed'}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => authoredSetView(editor, { preview: 'proposed' })}
          size="sm"
          variant="outline"
        >
          Preview proposed
        </Button>
        <Button
          disabled={readOnly}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => undo(editor)}
          size="sm"
          variant="outline"
        >
          Undo
        </Button>
        <Button
          disabled={readOnly}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => redo(editor)}
          size="sm"
          variant="outline"
        >
          Redo
        </Button>
      </div>
      <ReviewEditable external={external} label={label} />
    </div>
  );
};

const ReviewCards = ({
  authoring,
}: {
  authoring: ReturnType<typeof authored>;
}) => {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const pending = useEditorSelector((currentEditor) =>
    authoredChanges(currentEditor)
  );
  const [result, setResult] = useState('');
  useEffect(
    () =>
      authoredSubscribeRefusals(editor, ({ message }) => setResult(message)),
    [authoring, editor]
  );
  const byAuthor = (authorId: string) => {
    const changes: AuthoredChange[] = [];
    let cursor: string | undefined;

    do {
      const page = authoredChanges(editor, { authorId, cursor, limit: 200 });

      changes.push(...page.items);
      cursor = page.cursor ?? undefined;
    } while (cursor);

    return changes;
  };
  const decide = (
    action: 'accept' | 'reject',
    changes: readonly AuthoredChange[]
  ) => {
    const outcome = authoredDecide(editor, { action, changes });
    if (!outcome) return;
    setResult(
      outcome.status === 'applied'
        ? `${action === 'accept' ? 'Accepted' : 'Rejected'} ${
            outcome.ids.length
          } proposal${outcome.ids.length === 1 ? '' : 's'}.`
        : `Review result: ${outcome.status}.`
    );
  };

  return (
    <section className="grid gap-3" aria-label="Pending proposals">
      <h2 className="font-semibold">Pending proposals</h2>
      <div className="flex flex-wrap gap-2">
        {(['alice', 'bob'] as const).map((authorId) => (
          <div className="flex gap-2" key={authorId}>
            <Button
              disabled={readOnly}
              onClick={() => decide('accept', byAuthor(authorId))}
              size="sm"
              variant="outline"
            >
              Accept all {authorId === 'alice' ? 'Alice' : 'Bob'}
            </Button>
            <Button
              disabled={readOnly}
              onClick={() => decide('reject', byAuthor(authorId))}
              size="sm"
              variant="outline"
            >
              Reject all {authorId === 'alice' ? 'Alice' : 'Bob'}
            </Button>
          </div>
        ))}
      </div>
      <p aria-live="polite">{result}</p>
      {pending.items.length === 0 ? (
        <p>No pending proposals.</p>
      ) : (
        <ul className="grid gap-2">
          {pending.items.map((change) => (
            <li
              className="flex items-center justify-between gap-3 rounded-lg border p-3"
              key={change.id}
            >
              <span>
                {change.authorId === 'alice' ? 'Alice' : 'Bob'} · {change.kind}
              </span>
              <div className="flex gap-2">
                <Button
                  disabled={readOnly}
                  onClick={() => decide('accept', [change])}
                  size="sm"
                >
                  Accept
                </Button>
                <Button
                  disabled={readOnly}
                  onClick={() => decide('reject', [change])}
                  size="sm"
                  variant="outline"
                >
                  Reject
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {pending.cursor ? (
        <p>
          The list shows the first 50 proposals. Author decisions include every
          matching proposal.
        </p>
      ) : null}
    </section>
  );
};

const IndependentDocument = ({
  authoring,
}: {
  authoring: ReturnType<typeof authored>;
}) => {
  const editor = useCreateEditor({
    plugins: [HtmlPlugin, historyPlugin, authoring],
    initialValue: [paragraph('A separate document.')],
  });
  return (
    <EditorRoot editor={editor}>
      <EditorContent
        aria-label="Independent document"
        className="min-h-20 rounded-lg border p-4"
      />
    </EditorRoot>
  );
};

const acceptedPreview = { preview: 'accepted' } as const;

const AuthoredChangesDocument = ({
  sample,
}: {
  sample: keyof typeof samples;
}) => {
  const [readOnly, setReadOnly] = useState(false);
  const [sharedViewCount, setSharedViewCount] = useState<1 | 2 | 8>(2);
  const [{ authoring, setAuthorId }] = useState(() => {
    let authorId = 'alice';
    return {
      authoring: authored({ authorId: () => authorId }),
      setAuthorId: (value: string) => {
        authorId = value;
      },
    };
  });
  const editor = useCreateEditor({
    plugins: [HtmlPlugin, inlineSchema, codeLines, historyPlugin, authoring],
    initialValue: samples[sample].value,
  });

  return (
    <div className="grid gap-6">
      <p>
        Every mounted view shares one document while keeping its own view:
        editing, suggesting or a preview of the accepted or proposed document.
        Suggested edits remain pending until reviewed.
      </p>
      <div className="flex flex-wrap gap-4">
        <label className="flex items-center gap-3">
          Editing as
          <select
            aria-label="Author"
            className="rounded border p-2"
            defaultValue="alice"
            onChange={(event) => setAuthorId(event.target.value)}
          >
            <option value="alice">Alice</option>
            <option value="bob">Bob</option>
          </select>
        </label>
        <label className="flex items-center gap-3">
          Shared document views
          <select
            aria-label="Shared document views"
            className="rounded border p-2"
            onChange={(event) => {
              const value = Number(event.target.value);
              if (value === 1 || value === 2 || value === 8) {
                setSharedViewCount(value);
              }
            }}
            value={sharedViewCount}
          >
            <option value="1">1</option>
            <option value="2">2</option>
            <option value="8">8</option>
          </select>
        </label>
      </div>
      <EditorRoot
        authored={proposal}
        editor={editor}
        readOnly={readOnly}
        root={sample === 'named-root' ? 'notes' : undefined}
      >
        <div className="grid gap-6 lg:grid-cols-2">
          {sharedViewCount >= 2 ? (
            <section
              id="authored-accepted-surface"
              className="grid content-start gap-3"
              data-authored-projection="accepted"
              data-authored-shared-view=""
            >
              <h2 className="font-semibold">Accepted content</h2>
              <EditorRoot
                authored={acceptedPreview}
                editor={editor}
                root={sample === 'named-root' ? 'notes' : undefined}
              >
                <ReviewSurface label="Accepted document" />
              </EditorRoot>
            </section>
          ) : null}
          <section
            id="authored-proposed-surface"
            className="grid content-start gap-3"
            data-authored-projection="proposed"
            data-authored-shared-view=""
          >
            <h2 className="font-semibold">Proposed content</h2>
            <label className="flex items-center gap-2">
              <input
                checked={readOnly}
                onChange={(event) => setReadOnly(event.target.checked)}
                type="checkbox"
              />
              Read-only proposed view
            </label>
            <ReviewSurface
              external={
                sample === 'external-text'
                  ? 'textarea'
                  : sample === 'codemirror' ||
                      sample === 'codemirror-boundaries'
                    ? 'codemirror'
                    : undefined
              }
              label="Proposed document"
            />
            <ReviewCards authoring={authoring} />
          </section>
          {sharedViewCount === 8
            ? Array.from({ length: 6 }, (_, index) => {
                const label = `Markup observer ${index + 1}`;

                return (
                  <section
                    className="grid content-start gap-3"
                    data-authored-projection="markup"
                    data-authored-shared-view=""
                    key={label}
                  >
                    <h2 className="font-semibold">{label}</h2>
                    <EditorRoot
                      authored={{ intent: 'propose' }}
                      editor={editor}
                      readOnly
                      root={sample === 'named-root' ? 'notes' : undefined}
                    >
                      <ReviewEditable label={label} />
                    </EditorRoot>
                  </section>
                );
              })
            : null}
        </div>
      </EditorRoot>
      <section className="grid gap-3">
        <h2 className="font-semibold">Independent document</h2>
        <IndependentDocument authoring={authoring} />
      </section>
    </div>
  );
};

const SAMPLE_KEYS = new Set<string>(Object.keys(samples));

const readInitialSample = (): keyof typeof samples => {
  if (typeof window === 'undefined') return 'paragraphs';
  const param = new URLSearchParams(window.location.search).get('sample');
  if (param && SAMPLE_KEYS.has(param)) {
    return param as keyof typeof samples;
  }
  return 'paragraphs';
};

const AuthoredChangesExample = () => {
  const [sample, setSample] = useState<keyof typeof samples>(readInitialSample);
  return (
    <div className="grid gap-6">
      <label className="flex flex-wrap items-center gap-3">
        Sample document
        <select
          aria-label="Sample document"
          className="rounded border p-2"
          value={sample}
          onChange={(event) => {
            const selected = event.target.value;
            if (
              selected === 'media-first' ||
              selected === 'media-last' ||
              selected === 'media-only' ||
              selected === 'atomics' ||
              selected === 'codemirror' ||
              selected === 'codemirror-boundaries' ||
              selected === 'external-text' ||
              selected === 'paragraphs' ||
              selected === 'quote-suffix' ||
              selected === 'quote-prefix' ||
              selected === 'two-quotes' ||
              selected === 'table-cell' ||
              selected === 'named-root' ||
              selected === 'link'
            ) {
              setSample(selected);
            }
          }}
        >
          {Object.entries(samples).map(([value, document]) => (
            <option key={value} value={value}>
              {document.label}
            </option>
          ))}
        </select>
      </label>
      <AuthoredChangesDocument key={sample} sample={sample} />
    </div>
  );
};

export default AuthoredChangesExample;
