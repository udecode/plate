'use client';

import type { EditorDocumentValue, Value } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import {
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
import { DocumentDiff } from '@/registry/components/editor/diff';

type SavedRevision = Readonly<{
  id: number;
  value: EditorDocumentValue;
}>;

const previewPlugins = [...BasicMarksKit, AuthoredPlugin];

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
  const [currentValue, setCurrentValue] = React.useState<EditorDocumentValue>(
    () => structuredClone(editor.read.value())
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

      <div className="grid items-start gap-4 md:grid-cols-2">
        <section className="min-w-0 space-y-2">
          <h3 className="flex min-h-8 items-center text-sm font-medium">
            Revision {selectedIndex + 1}
          </h3>
          <RevisionPreview
            key={selectedRevision.id}
            value={selectedRevision.value}
          />
        </section>

        <section aria-label="Diff" className="min-w-0">
          <DocumentDiff
            after={currentValue}
            before={selectedRevision.value}
            plugins={previewPlugins}
            showInspector
          />
        </section>
      </div>
    </div>
  );
}
