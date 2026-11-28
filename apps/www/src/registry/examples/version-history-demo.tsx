'use client';

import type { EditorDocumentValue, Value } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { compare, type Comparison } from 'platejs/diff';
import {
  createEditor,
  EditorContent,
  EditorRoot,
  useCreateEditor,
  useEditor,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { Diff } from '@/registry/components/editor/diff';

type SavedRevision = Readonly<{
  id: number;
  value: EditorDocumentValue;
}>;

const previewPlugins = [...BasicMarksKit, AuthoredPlugin] as const;

type DiffPreviewEditor = ReturnType<
  typeof createEditor<typeof previewPlugins, Value>
>;

const initialValue: Value = [
  {
    children: [{ text: 'Save a revision after each edit to compare them.' }],
    type: 'paragraph',
  },
  {
    children: [
      { text: 'Edit this ' },
      { bold: true, text: 'text' },
      { text: ', then save a revision.' },
    ],
    type: 'paragraph',
  },
];

const INLINE_DIFF_CLASSES = [
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=insert]]:rounded-xs',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=insert]]:bg-editor-insert/22',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=insert]]:text-foreground',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=delete]]:rounded-xs',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=delete]]:bg-editor-delete/22',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=delete]]:text-foreground',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=delete]]:line-through',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=format]]:underline',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=format]]:decoration-dotted',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=format]]:decoration-editor-insert',
  '[&_:is([data-editor-node=text],[data-editor-text-piece])[data-editor-authored-kind~=format]]:underline-offset-4',
].join(' ');

function RevisionPreview({ value }: { value: EditorDocumentValue }) {
  const editor = useCreateEditor({
    initialValue: value,
    plugins: BasicMarksKit,
  });

  return (
    <EditorRoot editor={editor} readOnly>
      <EditorContent
        aria-label="Selected revision"
        className="min-h-28 rounded-md border bg-muted/20 p-3 text-sm outline-none"
      />
    </EditorRoot>
  );
}

type DiffPreviewState = Readonly<{
  after: EditorDocumentValue;
  before: EditorDocumentValue;
  comparison: Comparison | null;
  editor: DiffPreviewEditor | null;
  error: string | null;
  inlineSupported: boolean;
}>;

function DocumentDiff({
  after,
  before,
  revisionLabel,
}: {
  after: EditorDocumentValue;
  before: EditorDocumentValue;
  revisionLabel: string;
}) {
  const [result, setResult] = React.useState<DiffPreviewState | null>(null);

  React.useEffect(() => {
    const controller = new AbortController();
    const previewEditor = createEditor({
      initialValue: before,
      plugins: previewPlugins,
      userId: 'diff',
    });
    const beforeSnapshot = previewEditor.read.value();

    void compare({
      after,
      before: beforeSnapshot,
      schema: previewEditor.read.schema,
      signal: controller.signal,
    }).then(
      (comparison) => {
        if (controller.signal.aborted) return;

        const imported = previewEditor
          .plugin(AuthoredPlugin)
          .api.proposeComparison({ comparison });

        setResult({
          after,
          before,
          comparison,
          editor: previewEditor,
          error: null,
          inlineSupported:
            imported.status === 'applied' || imported.status === 'unchanged',
        });
      },
      (error: unknown) => {
        if (
          !controller.signal.aborted &&
          !(error instanceof Error && error.name === 'AbortError')
        ) {
          setResult({
            after,
            before,
            comparison: null,
            editor: null,
            error:
              error instanceof Error ? error.message : 'Comparison failed.',
            inlineSupported: false,
          });
        }
      }
    );

    return () => controller.abort();
  }, [after, before]);

  const changeCount = result?.comparison?.changes.length ?? 0;

  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <section className="space-y-2">
          <h3 className="text-sm font-medium">{revisionLabel}</h3>
          <RevisionPreview key={revisionLabel} value={before} />
        </section>

        <section className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-medium">Diff</h3>
            {result?.comparison && (
              <span
                aria-live="polite"
                className="text-xs text-muted-foreground"
              >
                {changeCount === 0
                  ? 'No changes'
                  : `${changeCount} ${changeCount === 1 ? 'change' : 'changes'}`}
              </span>
            )}
          </div>

          {result?.error ? (
            <p className="min-h-28 rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-foreground">
              {result.error}
            </p>
          ) : result?.comparison && result.editor && result.inlineSupported ? (
            <div data-inline-diff={result.comparison.id}>
              <EditorRoot
                key={result.comparison.id}
                editor={result.editor}
                readOnly
              >
                <EditorContent
                  aria-label="Document diff"
                  className={`min-h-28 rounded-md border p-3 text-sm outline-none ${INLINE_DIFF_CLASSES}`}
                />
              </EditorRoot>
            </div>
          ) : result?.comparison ? (
            <Diff comparison={result.comparison} />
          ) : (
            <p
              aria-live="polite"
              className="min-h-28 rounded-md border p-3 text-sm text-muted-foreground"
            >
              Comparing revisions…
            </p>
          )}
        </section>
      </div>

      {result?.comparison && result.inlineSupported && (
        <details className="rounded-md border">
          <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-muted-foreground select-none hover:text-foreground">
            Inspect structured diff ({changeCount}{' '}
            {changeCount === 1 ? 'group' : 'groups'})
          </summary>
          <div className="border-t p-3">
            <Diff comparison={result.comparison} />
          </div>
        </details>
      )}
    </div>
  );
}

function RevisionControls({
  onSave,
  onSelectRevision,
  revisions,
  selectedIndex,
  selectedRevision,
}: {
  onSave: (revision: EditorDocumentValue) => void;
  onSelectRevision: (id: number) => void;
  revisions: readonly SavedRevision[];
  selectedIndex: number;
  selectedRevision: SavedRevision;
}) {
  const editor = useEditor();

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          Edit the document to compare it live against a saved revision.
        </p>
        <Button
          onClick={() => onSave(structuredClone(editor.read.value()))}
          size="sm"
        >
          Save revision
        </Button>
      </div>

      <EditorContent
        aria-label="Editable document"
        className="min-h-28 rounded-md border p-3 text-sm outline-none"
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <label
            className="text-sm font-medium"
            htmlFor="version-history-revision"
          >
            Revision to compare:
          </label>
          <NativeSelect
            id="version-history-revision"
            onChange={(event) => onSelectRevision(Number(event.target.value))}
            size="sm"
            value={String(selectedRevision.id)}
          >
            {revisions.map(({ id }, index) => (
              <NativeSelectOption key={id} value={String(id)}>
                Revision {index + 1}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Button
            aria-label={`Restore revision ${selectedIndex + 1}`}
            onClick={() =>
              editor.update((tx) => tx.value.replace(selectedRevision.value))
            }
            size="sm"
            variant="outline"
          >
            Restore
          </Button>
        </div>
        <span className="text-xs text-muted-foreground">
          {revisions.length} {revisions.length === 1 ? 'revision' : 'revisions'}{' '}
          saved
        </span>
      </div>
    </>
  );
}

export default function VersionHistoryDemo() {
  const editor = useCreateEditor({
    initialValue,
    plugins: BasicMarksKit,
  });
  const [revisions, setRevisions] = React.useState<readonly SavedRevision[]>(
    () => [{ id: 0, value: structuredClone(editor.read.value()) }]
  );
  const [selectedRevisionId, setSelectedRevisionId] = React.useState(0);
  const [currentValue, setCurrentValue] = React.useState(() =>
    structuredClone(editor.read.value())
  );

  const selectedIndex = Math.max(
    0,
    revisions.findIndex(({ id }) => id === selectedRevisionId)
  );
  const selectedRevision = revisions[selectedIndex] ?? revisions[0];

  return (
    <div className="flex flex-col gap-4 p-3">
      <EditorRoot
        editor={editor}
        onValueChange={({ value }) => setCurrentValue(structuredClone(value))}
      >
        <RevisionControls
          onSave={(revision) =>
            setRevisions((current) => [
              ...current,
              { id: current.length, value: revision },
            ])
          }
          onSelectRevision={setSelectedRevisionId}
          revisions={revisions}
          selectedIndex={selectedIndex}
          selectedRevision={selectedRevision}
        />
      </EditorRoot>

      <DocumentDiff
        after={currentValue}
        before={selectedRevision.value}
        revisionLabel={`Revision ${selectedIndex + 1}`}
      />
    </div>
  );
}
