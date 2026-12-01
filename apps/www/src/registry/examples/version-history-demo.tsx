'use client';

import type { EditorDocumentValue, Value } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import {
  type ApplyDiffResult,
  applyDiff,
  type ComparedChange,
  compare,
  type Comparison,
  type ComparisonSpan,
  prepareDiff,
} from 'platejs/diff';
import {
  EditorContent,
  EditorRoot,
  useCreateEditor,
  useEditor,
} from 'platejs/react';
import { useSyncApi } from 'platejs/sync/react';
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

const spanListKey = (spans: readonly ComparisonSpan[]) =>
  spans.map(({ from, root, to }) => `${root ?? ''}:${from}:${to}`).join('|');

const changeSignature = (change: ComparedChange) =>
  `${spanListKey(change.before)}=>${spanListKey(change.after)}`;

const reverseCloseRequired = (
  changes: readonly ComparedChange[],
  seeds: readonly string[]
) => {
  const dependents = new Map<string, string[]>();

  for (const change of changes) {
    for (const required of change.requiredChangeIds) {
      const list = dependents.get(required);

      if (list) list.push(change.id);
      else dependents.set(required, [change.id]);
    }
  }

  const excluded = new Set(seeds);
  const queue = [...excluded];

  for (const id of queue) {
    for (const dependent of dependents.get(id) ?? []) {
      if (!excluded.has(dependent)) {
        excluded.add(dependent);
        queue.push(dependent);
      }
    }
  }

  return excluded;
};

const describeApplyOutcome = (outcome: ApplyDiffResult): string | null => {
  if (outcome.kind === 'applied') return null;
  if (outcome.kind === 'unchanged') {
    return 'Document already matches the selected revision.';
  }
  if (outcome.kind === 'stale') {
    return outcome.reason === 'room-head'
      ? 'The room updated before restore finished. Review the latest diff and try again.'
      : 'Document changed before restore finished. Review the updated diff and try again.';
  }
  if (outcome.reason === 'write-policy') {
    return 'Restore is blocked while the editor is read-only or in suggesting mode.';
  }
  if (outcome.reason === 'room-unavailable') {
    return 'Sync room is unavailable. Reconnect before restoring.';
  }

  return 'Could not apply this restore safely.';
};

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
  activeComparison,
  onClearSelection,
  onSave,
  onSelectRevision,
  onStatus,
  revisions,
  selectedChangeIds,
  selectedIndex,
  selectedRevision,
  status,
}: {
  activeComparison: Comparison | null;
  onClearSelection: () => void;
  onSave: (revision: EditorDocumentValue) => void;
  onSelectRevision: (id: number) => void;
  onStatus: (message: string | null) => void;
  revisions: readonly SavedRevision[];
  selectedChangeIds: readonly string[];
  selectedIndex: number;
  selectedRevision: SavedRevision;
  status: string | null;
}) {
  const editor = useEditor();
  const syncApi = useSyncApi(editor);
  const [restoring, setRestoring] = React.useState(false);

  const restoreTarget = async (
    baseline: EditorDocumentValue,
    target: EditorDocumentValue,
    initialSyncVersion?: number | null
  ) => {
    const syncVersionBefore =
      initialSyncVersion !== undefined
        ? initialSyncVersion
        : (syncApi?.status().version ?? null);
    const comparison = await compare({
      after: target,
      before: baseline,
      identity: 'authoritative',
      schema: editor.read.schema,
    });
    if (syncApi && syncApi.status().version !== syncVersionBefore) {
      return { kind: 'stale', reason: 'room-head' } as const;
    }
    const prepared = prepareDiff({
      comparison,
      editor,
      schema: editor.read.schema,
    });

    if (prepared.kind !== 'ready') {
      onStatus('Could not prepare this restore for the current document.');
      return null;
    }

    return applyDiff({ diff: prepared.diff, editor });
  };

  const handleRestoreAll = async () => {
    setRestoring(true);
    onStatus(null);

    try {
      const syncVersionBefore = syncApi?.status().version ?? null;
      const baseline = structuredClone(editor.read.value());
      const outcome = await restoreTarget(
        baseline,
        selectedRevision.value,
        syncVersionBefore
      );

      if (outcome) {
        onStatus(describeApplyOutcome(outcome));
        if (outcome.kind === 'applied') onClearSelection();
      }
    } finally {
      setRestoring(false);
    }
  };

  const handleRestoreSelected = async () => {
    if (!activeComparison || selectedChangeIds.length === 0) return;

    setRestoring(true);
    onStatus(null);

    try {
      const syncVersionBefore = syncApi?.status().version ?? null;
      const liveBaseline = structuredClone(editor.read.value());
      const selectedSet = new Set(selectedChangeIds);
      const selectedSignatures = new Set(
        activeComparison.changes
          .filter(({ id }) => selectedSet.has(id))
          .map(changeSignature)
      );
      const liveComparison = await compare({
        after: liveBaseline,
        before: selectedRevision.value,
        identity: 'authoritative',
        schema: editor.read.schema,
      });
      if (syncApi && syncApi.status().version !== syncVersionBefore) {
        onStatus(describeApplyOutcome({ kind: 'stale', reason: 'room-head' }));
        return;
      }
      const matchedIds = liveComparison.changes
        .filter((change) => selectedSignatures.has(changeSignature(change)))
        .map(({ id }) => id);

      if (matchedIds.length !== selectedSignatures.size) {
        onStatus(
          'Selected changes are out of date. Review the diff and select again.'
        );
        return;
      }

      const excluded = reverseCloseRequired(liveComparison.changes, matchedIds);
      const keepIds = liveComparison.changes
        .filter(({ id }) => !excluded.has(id))
        .map(({ id }) => id);
      const kept = prepareDiff({
        comparison: liveComparison,
        groupIds: keepIds,
        schema: editor.read.schema,
      });

      if (kept.kind !== 'ready') {
        onStatus(
          'Cannot restore only those changes because they depend on adjacent edits.'
        );
        return;
      }

      const outcome = await restoreTarget(
        liveBaseline,
        kept.diff.after,
        syncVersionBefore
      );

      if (outcome) {
        onStatus(describeApplyOutcome(outcome));
        if (outcome.kind === 'applied') onClearSelection();
      }
    } finally {
      setRestoring(false);
    }
  };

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
            disabled={restoring}
            onClick={() => void handleRestoreAll()}
            size="sm"
            variant="outline"
          >
            Restore
          </Button>
          {selectedChangeIds.length > 0 && (
            <Button
              aria-label={`Restore ${selectedChangeIds.length} selected ${selectedChangeIds.length === 1 ? 'change' : 'changes'}`}
              disabled={restoring}
              onClick={() => void handleRestoreSelected()}
              size="sm"
            >
              Restore selected ({selectedChangeIds.length})
            </Button>
          )}
        </div>
        <span className="text-xs text-muted-foreground">
          {revisions.length} {revisions.length === 1 ? 'revision' : 'revisions'}{' '}
          saved
        </span>
      </div>

      {status && (
        <p
          aria-live="polite"
          className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-foreground"
          role="status"
        >
          {status}
        </p>
      )}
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
  const [selectedChanges, setSelectedChanges] = React.useState<Readonly<{
    comparison: Comparison;
    ids: readonly string[];
  }> | null>(null);
  const [status, setStatus] = React.useState<string | null>(null);
  const [diffView, setDiffView] = React.useState<'split' | 'unified'>(
    'unified'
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
        onValueChange={({ value }) => {
          setCurrentValue(structuredClone(value));
          setSelectedChanges(null);
          setStatus(null);
        }}
      >
        <RevisionControls
          activeComparison={selectedChanges?.comparison ?? null}
          onClearSelection={() => setSelectedChanges(null)}
          onSave={(revision) =>
            setRevisions((current) => [
              ...current,
              { id: current.length, value: revision },
            ])
          }
          onSelectRevision={(id) => {
            setSelectedRevisionId(id);
            setSelectedChanges(null);
            setStatus(null);
          }}
          onStatus={setStatus}
          revisions={revisions}
          selectedChangeIds={selectedChanges?.ids ?? []}
          selectedIndex={selectedIndex}
          selectedRevision={selectedRevision}
          status={status}
        />
      </EditorRoot>

      {/* The split view's original pane already shows the selected revision,
          so the diff takes the full width there. */}
      <div
        className={
          diffView === 'split'
            ? 'grid items-start gap-4'
            : 'grid items-start gap-4 md:grid-cols-2'
        }
      >
        {diffView === 'unified' && (
          <section className="min-w-0 space-y-2">
            <h3 className="flex min-h-8 items-center text-sm font-medium">
              Revision {selectedIndex + 1}
            </h3>
            <RevisionPreview
              key={selectedRevision.id}
              value={selectedRevision.value}
            />
          </section>
        )}

        <section aria-label="Diff" className="min-w-0">
          <DocumentDiff
            after={currentValue}
            afterLabel="Current"
            before={selectedRevision.value}
            beforeLabel={`Revision ${selectedIndex + 1}`}
            identity="authoritative"
            onSelectionChange={(ids, comparison) =>
              setSelectedChanges(ids.length > 0 ? { comparison, ids } : null)
            }
            onViewChange={setDiffView}
            plugins={previewPlugins}
            showInspector
            view={diffView}
          />
        </section>
      </div>
    </div>
  );
}
