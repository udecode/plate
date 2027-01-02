'use client';

import { CheckIcon, HistoryIcon, PencilLineIcon, XIcon } from 'lucide-react';
import type { DocumentJSON, Editor } from 'platejs';
import { historyOf, valueOf } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { applyDiff, compare, type Comparison, prepareDiff } from 'platejs/diff';
import { focusEditor } from 'platejs/dom';
import {
  EditorRoot,
  PlateView,
  useCreateEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/registry/components/editor/dialog';
import { Diff, DocumentDiff } from '@/registry/components/editor/diff';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from '@/registry/components/editor/sheet';
import { createRootTracker } from '@/registry/lib/editor-document';

type Revision = Readonly<{
  doc?: Editor['doc'];
  id: number;
  meta: string;
  summary: string;
  title: string;
  value: DocumentJSON;
}>;
/** The live document when `revision` is absent, else that revision's changes. */
type View = Readonly<{ against?: number; revision?: number }>;
/** Shown until the document moves on from `doc`. */
type Notice = Readonly<{
  doc: Editor['doc'];
  message: string;
  undoable?: boolean;
}>;

const previewPlugins = [...BasicNodesKit, AuthoredPlugin];

// Shared by the diff and the live document, so switching never moves the text.
const documentClassName =
  'mx-auto w-full max-w-3xl px-6 py-6 text-sm outline-none sm:px-10 sm:py-8';

// Keyed by stable block id (`#` heading, `**` bold) so diffs match by identity.
const spec: Readonly<Record<string, string>> = {
  title: '## Offline mode for field teams',
  problem: 'Crews lose signal underground and retype every lost report.',
  goals: '### Goals',
  queue: 'Queue edits on the device and replay them in order once online.',
  badge: 'Show a **Pending sync** badge on every document with unsent changes.',
  merge: 'Resolve conflicts with a three-way merge instead of last write wins.',
  nonGoals: '### Non-goals',
  peers: 'Peer-to-peer sync between devices on the same network.',
  history: 'Editing history older than 30 days on the device.',
  rolloutHeading: '### Rollout',
  rollout: 'Beta with 40 crews in March, general availability in May.',
};

const draft = (
  edits: Readonly<Record<string, string | null>>
): DocumentJSON => ({
  children: Object.entries(spec).flatMap(([id, source]) => {
    const line = id in edits ? edits[id] : source;
    if (!line) return [];

    const level = /^#+/u.exec(line)?.[0].length ?? 0;
    const children = line
      .slice(level)
      .trim()
      .split('**')
      .map((text, index) => (index % 2 ? { bold: true, text } : { text }));
    return level > 0
      ? [{ children, id, level, type: 'heading' }]
      : [{ children, id, type: 'paragraph' }];
  }),
});

const reviewEdits = {
  badge: 'Show a Pending sync badge on every document with unsent changes.',
  problem: 'Crews lose signal underground and lose unsent edits.',
  rollout: 'Beta with 20 crews in March, general availability in June.',
};

/** Newest first. */
const savedRevisions: readonly Revision[] = [
  {
    id: 2,
    meta: 'Maya Lin · 12m ago',
    summary: 'Added three-way merge, 30-day history, and rollout dates',
    title: 'Review pass',
    value: draft(reviewEdits),
  },
  {
    id: 1,
    meta: 'Alex Rivera · 2h ago',
    summary: 'First draft before merge & 30-day history scope',
    title: 'Initial outline',
    value: draft({
      ...reviewEdits,
      history: null,
      merge: null,
      problem: 'Crews lose signal on site.',
      rollout: 'Beta in March.',
      title: '## Offline mode',
    }),
  },
];

// Restoring some changes also leaves out every change that needs one of them.
const withDependents = (
  changes: Comparison['changes'],
  seeds: readonly string[]
) => {
  const excluded = new Set(seeds);

  for (let size = -1; size !== excluded.size;) {
    ({ size } = excluded);
    for (const { id, requiredChangeIds } of changes) {
      if (requiredChangeIds.some((r) => excluded.has(r))) excluded.add(id);
    }
  }

  return excluded;
};

const countChanges = (count: number) =>
  `${count} ${count === 1 ? 'change' : 'changes'}`;

function TimelineEntry({
  active,
  badge,
  live = false,
  meta,
  onSelect,
  summary,
  title,
}: {
  active: boolean;
  badge: React.ReactNode;
  live?: boolean;
  meta: string;
  onSelect: () => void;
  summary?: string;
  title: string;
}) {
  return (
    <li>
      <button
        aria-current={active || undefined}
        className="flex w-full gap-2.5 rounded-md px-2.5 py-2 text-start transition-colors outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50 aria-[current]:bg-muted"
        onClick={onSelect}
        type="button"
      >
        <span
          aria-hidden="true"
          className={cn(
            'mt-1.5 size-2 shrink-0 rounded-full',
            live ? 'bg-emerald-500' : 'border border-muted-foreground/60'
          )}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center justify-between gap-2">
            <span className="truncate text-sm font-medium">{title}</span>
            <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
              {badge}
            </span>
          </span>
          <span className="text-xs text-muted-foreground">{meta}</span>
          {summary && (
            <span className="mt-0.5 text-xs text-pretty text-foreground/80">
              {summary}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

function RestoreChangesDialog({
  comparison,
  onRestore,
  revisionId,
}: {
  comparison: Comparison;
  /** Resolves to a message when nothing was restored. */
  onRestore: (changeIds: readonly string[]) => Promise<string | null>;
  revisionId: number;
}) {
  const [picks, setPicks] = React.useState<readonly string[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const reset = () => {
    setPicks([]);
    setError(null);
  };

  return (
    <Dialog onOpenChange={reset}>
      <DialogTrigger
        className="h-7 w-full"
        render={<Button size="xs" variant="outline" />}
      >
        Select changes to restore…
      </DialogTrigger>
      <DialogContent className="flex max-h-[85dvh] flex-col gap-0 p-0 sm:max-w-2xl">
        <DialogHeader className="border-b p-4 pe-12">
          <DialogTitle className="text-base">
            Select changes to restore
          </DialogTitle>
          <DialogDescription>
            Checked changes go back to how they were in Revision {revisionId}.
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <Diff
            className="border-0 p-0"
            comparison={comparison}
            onSelectionChange={(changeIds) => {
              setPicks(changeIds);
              setError(null);
            }}
          />
        </div>
        <DialogFooter className="items-center border-t p-3">
          <p className="me-auto text-xs text-destructive" role="status">
            {error}
          </p>
          <Button
            aria-label={`Restore ${picks.length} selected ${picks.length === 1 ? 'change' : 'changes'}`}
            disabled={picks.length === 0}
            onClick={() => void onRestore(picks).then(setError)}
            size="sm"
          >
            Restore selected ({picks.length})
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// A closing sheet hands focus to its trigger, so the document takes it back.
function FocusDocumentAfterClose({ editor }: { editor: Editor }) {
  React.useEffect(
    () => () => {
      setTimeout(() => focusEditor(editor), 0);
    },
    [editor]
  );

  return null;
}

export default function VersionHistoryDemo() {
  const editor = useCreateEditor({
    initialValue: draft({}),
    plugins: BasicNodesKit,
  });
  const schema = editor.state.schema.nodes;
  const tracker = React.useMemo(
    () => createRootTracker(editor.state),
    [editor]
  );
  const liveDoc = useEditorSelector((cur) => cur.doc, {
    dependsOn: 'document',
    editor,
  });
  const current = React.useMemo<DocumentJSON>(() => {
    void liveDoc;
    return { children: tracker.read(editor.state) };
  }, [editor, liveDoc, tracker]);
  const [revisions, setRevisions] = React.useState(savedRevisions);
  const [view, setView] = React.useState<View>({ revision: 2 });
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [notice, setNotice] = React.useState<Notice | null>(null);
  const [restored, setRestored] = React.useState<Readonly<{
    doc: Editor['doc'];
    id: number;
  }> | null>(null);
  const [checked, setChecked] = React.useState<Readonly<{
    after: DocumentJSON;
    before: DocumentJSON;
    comparison: Comparison;
  }> | null>(null);

  const viewed = revisions.find(({ id }) => id === view.revision);
  const against = revisions.find(({ id }) => id === view.against);
  // Always read oldest to newest, whichever revision was picked first.
  const [before, after] =
    viewed && against && against.id < viewed.id
      ? [against, viewed]
      : [viewed, against];
  const restorable = against ? undefined : viewed;
  const restorableValue = restorable?.value;
  const liveComparison =
    checked?.after === current && checked.before === restorableValue
      ? checked.comparison
      : null;

  React.useEffect(() => {
    if (!restorableValue) return undefined;
    const controller = new AbortController();

    compare({
      after: current,
      before: restorableValue,
      identity: 'authoritative',
      schema,
      signal: controller.signal,
    }).then(
      (comparison) => {
        if (controller.signal.aborted) return;
        setChecked({ after: current, before: restorableValue, comparison });
      },
      // `DocumentDiff` runs the same comparison and reports its failure.
      () => undefined
    );

    return () => controller.abort();
  }, [current, restorableValue, schema]);

  // Opening the live document, even from itself, puts the caret back in it.
  React.useEffect(() => {
    if (view.revision === undefined) focusEditor(editor);
  }, [editor, view]);

  const open = (next: View) => {
    setView(next);
    setNotice(null);
    setHistoryOpen(false);
  };

  const restore = async (
    revision: Revision,
    target: DocumentJSON,
    message: string
  ) => {
    const live = valueOf(editor);
    const comparison = await compare({
      after: target,
      before: live,
      identity: 'authoritative',
      schema,
    });

    // A double click compares twice; the first restore already landed.
    if (valueOf(editor) !== live) return null;

    const prepared = prepareDiff({ comparison, editor, schema });
    const outcome =
      prepared.kind === 'ready'
        ? await applyDiff({ diff: prepared.diff, editor })
        : null;

    if (outcome?.kind === 'unchanged') return 'Already matches this revision.';
    if (outcome?.kind !== 'applied') {
      return 'Could not restore safely. Review the diff and try again.';
    }

    const { doc } = editor;

    open({});
    setRestored({ doc, id: revision.id });
    setNotice({ doc, message, undoable: true });
    return null;
  };

  const restoreRevision = async (revision: Revision) => {
    const error = await restore(
      revision,
      revision.value,
      `Restored Revision ${revision.id}`
    );

    if (error) setNotice({ doc: editor.doc, message: error });
  };

  const keepUnselected = (comparison: Comparison, ids: readonly string[]) => {
    const excluded = withDependents(comparison.changes, ids);

    return prepareDiff({
      comparison,
      groupIds: comparison.changes.flatMap(({ id }) =>
        excluded.has(id) ? [] : [id]
      ),
      schema,
    });
  };

  const restoreSelected = async (
    revision: Revision,
    comparison: Comparison,
    ids: readonly string[]
  ) => {
    const kept = keepUnselected(comparison, ids);

    return kept.kind === 'ready'
      ? restore(
          revision,
          kept.diff.after,
          `Restored ${countChanges(ids.length)} from Revision ${revision.id}`
        )
      : 'Those changes depend on nearby edits. Select them together.';
  };

  const save = () => {
    const live = valueOf(editor);
    const { doc } = editor;
    const id = revisions[0].id + 1;

    setRevisions([
      {
        doc,
        id,
        meta: 'You · Just now',
        summary: 'Snapshot of the live draft',
        title: 'Saved snapshot',
        value: live,
      },
      ...revisions,
    ]);
    setNotice({ doc, message: `Saved as Revision ${id}` });
    focusEditor(editor);
  };

  const historyButton = (
    <SheetTrigger
      className="h-7 @4xl/history:hidden"
      render={<Button size="xs" variant="outline" />}
    >
      <HistoryIcon />
      History
    </SheetTrigger>
  );

  const timeline = (
    <>
      <ol
        aria-label="Versions"
        className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2"
      >
        <TimelineEntry
          active={!viewed}
          badge={
            <>
              <PencilLineIcon className="size-3" />
              {viewed ? 'Edit' : 'Editing'}
            </>
          }
          live
          meta={
            restored?.doc === liveDoc
              ? `Restored from Revision ${restored.id} · Just now`
              : 'Live draft'
          }
          onSelect={() => open({})}
          title="Current version"
        />
        {revisions.map(({ id, meta, summary, title }) => (
          <TimelineEntry
            key={id}
            active={id === viewed?.id}
            badge={`Revision ${id}`}
            meta={meta}
            onSelect={() => open({ revision: id })}
            summary={summary}
            title={title}
          />
        ))}
      </ol>
      {viewed && (
        <div className="shrink-0 space-y-2 border-t p-3">
          <div className="flex items-center justify-between gap-2">
            <span aria-hidden="true" className="text-xs text-muted-foreground">
              Compare against
            </span>
            <Select
              onValueChange={(next) =>
                setView({
                  against: next === 'current' ? undefined : Number(next),
                  revision: viewed.id,
                })
              }
              value={against ? String(against.id) : 'current'}
            >
              <SelectTrigger
                aria-label="Compare against"
                className="min-w-28 px-2 text-xs data-[size=sm]:h-7"
                size="sm"
              >
                <SelectValue>
                  {against ? `Revision ${against.id}` : 'Current'}
                </SelectValue>
              </SelectTrigger>
              <SelectContent align="end">
                <SelectItem value="current">Current</SelectItem>
                {revisions.flatMap(({ id }) =>
                  id === viewed.id ? (
                    []
                  ) : (
                    <SelectItem key={id} value={String(id)}>
                      Revision {id}
                    </SelectItem>
                  )
                )}
              </SelectContent>
            </Select>
          </div>
          {liveComparison && liveComparison.changes.length > 0 && (
            <RestoreChangesDialog
              comparison={liveComparison}
              onRestore={(ids) => restoreSelected(viewed, liveComparison, ids)}
              revisionId={viewed.id}
            />
          )}
        </div>
      )}
    </>
  );

  return (
    <EditorRoot editor={editor}>
      <Sheet onOpenChange={setHistoryOpen} open={historyOpen}>
        <div className="@container/history flex h-full min-h-[min(640px,100dvh)] w-full overflow-hidden bg-background">
          <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
            {before ? (
              <DocumentDiff
                after={after?.value ?? current}
                afterLabel={after ? `Revision ${after.id}` : 'Current'}
                before={before.value}
                beforeLabel={`Revision ${before.id}`}
                compactHeader
                headerActions={
                  restorable && (
                    <Button
                      aria-label={`Restore revision ${restorable.id}`}
                      className="h-7"
                      disabled={liveComparison?.changes.length === 0}
                      onClick={() => void restoreRevision(restorable)}
                      size="xs"
                      type="button"
                    >
                      Restore this version
                    </Button>
                  )
                }
                headerPrefix={
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    {historyButton}
                    <p className="truncate text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">
                        Revision {before.id}
                      </span>{' '}
                      vs {after ? `Revision ${after.id}` : 'Current'}
                    </p>
                  </div>
                }
                identity="authoritative"
                plugins={previewPlugins}
                scrollOnMount={false}
                unifiedContentClassName={documentClassName}
                variant="frameless"
              />
            ) : (
              <>
                <div className="flex min-h-11 shrink-0 items-center gap-2 border-b bg-muted/20 px-3 py-1.5">
                  {historyButton}
                  <p className="min-w-0 flex-1 truncate text-xs font-medium">
                    Current version
                  </p>
                  <Button
                    className="h-7"
                    disabled={revisions[0].doc === liveDoc}
                    // Save appears where Restore was, under a double click.
                    onClick={({ detail }) => {
                      if (detail < 2) save();
                    }}
                    size="xs"
                    type="button"
                  >
                    Save revision
                  </Button>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto">
                  <PlateView
                    aria-label="Editable document"
                    className={cn(
                      documentClassName,
                      'min-h-full [&>*:first-child]:mt-0 [&>:first-child_h2]:mt-0'
                    )}
                  />
                </div>
              </>
            )}
            <div
              className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-4"
              role="status"
            >
              {notice?.doc === liveDoc && (
                <div className="pointer-events-auto flex items-center gap-1 rounded-lg border bg-popover p-1 ps-3 text-xs text-popover-foreground shadow-md">
                  {notice.undoable && (
                    <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                  )}
                  <span className="me-2 font-medium">{notice.message}</span>
                  {notice.undoable && (
                    <Button
                      className="h-7"
                      onClick={() => {
                        historyOf(editor)?.undo();
                        focusEditor(editor);
                      }}
                      size="xs"
                      type="button"
                      variant="outline"
                    >
                      Undo
                    </Button>
                  )}
                  <Button
                    aria-label="Dismiss"
                    className="size-7"
                    onClick={() => {
                      setNotice(null);
                      if (!viewed) focusEditor(editor);
                    }}
                    size="icon-xs"
                    type="button"
                    variant="ghost"
                  >
                    <XIcon />
                  </Button>
                </div>
              )}
            </div>
          </div>
          <aside
            aria-label="Version history"
            className="hidden w-64 shrink-0 flex-col overflow-hidden border-l bg-muted/15 @4xl/history:flex @5xl/history:w-72"
          >
            <h2 className="flex min-h-11 shrink-0 items-center border-b px-3 text-xs font-medium">
              Version history
            </h2>
            {timeline}
          </aside>
        </div>
        <SheetContent className="w-80 max-w-[85vw] gap-0" side="right">
          <SheetTitle className="flex min-h-11 shrink-0 items-center border-b px-3 text-xs font-medium">
            Version history
          </SheetTitle>
          <SheetDescription className="sr-only">
            Open the live document or compare it with a saved revision.
          </SheetDescription>
          {timeline}
          {!historyOpen && !viewed && (
            <FocusDocumentAfterClose editor={editor} />
          )}
        </SheetContent>
      </Sheet>
    </EditorRoot>
  );
}
