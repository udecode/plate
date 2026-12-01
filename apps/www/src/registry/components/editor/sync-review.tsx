'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  PencilLineIcon,
  RefreshCwIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import type { EditorDocumentValue } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { useEditorSelector, useOptionalEditor } from 'platejs/react';
import type {
  KeptReason,
  SyncKeptAction,
  SyncKeptItem,
  SyncKeptRefusal,
} from 'platejs/sync';
import { useSyncApi, useSyncKept, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { DocumentDiff } from '@/registry/components/editor/diff';

type SyncReviewEditor = Parameters<typeof useSyncKept>[0];

const DIFF_PREVIEW_PLUGINS = [...BasicNodesKit, AuthoredPlugin];

const reasonLabel = (reason: KeptReason): string => {
  switch (reason.kind) {
    case 'conflict': {
      return 'Edit conflict';
    }
    case 'decision': {
      return 'Review decision conflict';
    }
    case 'expired': {
      return 'History compacted';
    }
    case 'invalid': {
      return 'Invalid edit';
    }
    case 'judged': {
      return 'Contested change';
    }
    case 'refused': {
      return reason.code
        ? `Rejected by room (${reason.code})`
        : 'Rejected by room';
    }
    case 'size': {
      return 'Edit too large';
    }
    default: {
      return 'Kept edit';
    }
  }
};

const refusalMessage = (reason: SyncKeptRefusal): string => {
  switch (reason) {
    case 'conflict': {
      return 'This edit still conflicts with the latest document. Copy the text or discard it.';
    }
    case 'gap': {
      return 'The room history moved too far ahead to reapply automatically. Copy the text or discard it.';
    }
    case 'blocked': {
      return 'Permission or another pending edit ahead of this one blocks applying it right now.';
    }
    case 'decision': {
      return 'A pending review decision blocks reapplying this edit.';
    }
    case 'rewritten': {
      return 'The underlying target was rewritten. Copy the text or discard it.';
    }
    case 'missing': {
      return 'This kept edit was already resolved.';
    }
    case 'stopped': {
      return 'Sync is stopped. Recover the session before reapplying or discarding edits.';
    }
    case 'suggesting': {
      return 'Switch out of Suggesting mode to apply directly, use Suggest, or copy or discard it.';
    }
    default: {
      return 'Could not apply this kept edit right now. Copy the text or discard it.';
    }
  }
};

function KeptDiffPreview({
  editor,
  item,
  plugins,
  schema,
}: Readonly<{
  editor: NonNullable<ReturnType<typeof useOptionalEditor>>;
  item: SyncKeptItem;
  plugins?: React.ComponentProps<typeof DocumentDiff>['plugins'];
  schema?: React.ComponentProps<typeof DocumentDiff>['schema'];
}>) {
  const currentDocument = useEditorSelector(
    editor,
    (current) => current.read.value(),
    { dependsOn: 'document' }
  );
  const pair = React.useMemo((): Readonly<{
    after: EditorDocumentValue;
    before: EditorDocumentValue;
  }> | null => {
    void currentDocument;
    try {
      const preview = item.previewDocuments?.();

      if (!preview) return null;

      return {
        after: preview.after as EditorDocumentValue,
        before: preview.before as EditorDocumentValue,
      };
    } catch {
      return null;
    }
  }, [currentDocument, item]);

  if (!pair) {
    return (
      <p
        className="rounded-sm border border-border/70 bg-background px-2 py-1.5 text-xs text-muted-foreground"
        data-sync-kept-diff=""
      >
        Inline diff unavailable for this conflicted edit. Use Copy or Export
        JSON to inspect it.
      </p>
    );
  }

  return (
    <div
      className="rounded-sm border border-border/70 bg-background p-2"
      data-sync-kept-diff=""
    >
      <DocumentDiff
        after={pair.after}
        afterLabel="Kept edit"
        before={pair.before}
        beforeLabel="Current room"
        plugins={plugins ?? DIFF_PREVIEW_PLUGINS}
        schema={schema}
        showInspector={false}
      />
    </div>
  );
}

export type SyncReviewProps = Readonly<{
  className?: string;
  editor?: SyncReviewEditor;
  /** Optional editor plugins used when rendering kept-edit inline diffs. */
  plugins?: React.ComponentProps<typeof DocumentDiff>['plugins'];
  /** Optional schema forwarded to `<DocumentDiff>` when rendering kept-edit diffs. */
  schema?: React.ComponentProps<typeof DocumentDiff>['schema'];
}>;

/**
 * Displays kept local edits that could not automatically merge onto the shared
 * room, with Apply, Suggest, Diff preview, Copy, Export JSON, Discard, and
 * stopped-session Recover actions.
 */
export function SyncReview({
  className,
  editor,
  plugins,
  schema,
}: SyncReviewProps) {
  const contextEditor = useOptionalEditor();
  const resolvedEditor = editor ?? contextEditor ?? undefined;
  const syncApi = useSyncApi(resolvedEditor);
  const activeEditor = syncApi ? (resolvedEditor ?? null) : null;
  const kept = useSyncKept(activeEditor);
  const status = useSyncStatus(activeEditor);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [recovering, setRecovering] = React.useState(false);
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const [exportedId, setExportedId] = React.useState<string | null>(null);
  const [expandedDiffId, setExpandedDiffId] = React.useState<string | null>(
    null
  );
  const [refusals, setRefusals] = React.useState<
    Readonly<Record<string, SyncKeptRefusal>>
  >({});

  const isStopped = status.connection === 'stopped';
  const isReadOnly = status.access === 'read';
  const isSuggestAccess = status.access === 'suggest';
  const runtimeEditor = (resolvedEditor ?? null) as ReturnType<
    typeof useOptionalEditor
  >;
  const suggestionsInstalled =
    runtimeEditor !== null && runtimeEditor.plugin(AuthoredPlugin).installed;

  if (!syncApi || (kept.length === 0 && !isStopped)) return null;

  const decide = async (item: SyncKeptItem, action: SyncKeptAction) => {
    if (
      busyId !== null ||
      isStopped ||
      ((action === 'apply' || action === 'suggest') && isReadOnly)
    ) {
      return;
    }

    setBusyId(item.id);

    try {
      const result = await syncApi.decide(item.id, action);

      if (result.status === 'refused') {
        setRefusals((current) => ({
          ...current,
          [item.id]: result.reason,
        }));
      } else {
        setRefusals((current) => {
          if (!(item.id in current)) return current;

          const { [item.id]: _removed, ...rest } = current;

          return rest;
        });
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleRecover = async () => {
    if (recovering) return;
    setRecovering(true);
    try {
      await syncApi.recover();
    } finally {
      setRecovering(false);
    }
  };

  const copyText = async (item: SyncKeptItem) => {
    const { text } = item;

    if (!text) return;

    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(item.id);
    } catch {
      // Clipboard access can be unavailable in restricted contexts.
    }
  };

  const exportChange = (item: SyncKeptItem) => {
    const payload = JSON.stringify(item.exportChange(), null, 2);

    if (
      typeof URL !== 'undefined' &&
      typeof URL.createObjectURL === 'function'
    ) {
      const blob = new Blob([payload], { type: 'application/json' });
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement('a');

      anchor.href = href;
      anchor.download = `sync-edit-${item.id.replace(/[^a-zA-Z0-9_-]/g, '-')}.json`;
      anchor.click();
      URL.revokeObjectURL(href);
    }
    setExportedId(item.id);
  };

  return (
    <div
      className={cn('flex flex-col gap-2', className)}
      data-slot="sync-review"
      data-sync-review=""
    >
      {isStopped && (
        <Alert data-sync-stopped={status.stoppedReason} variant="destructive">
          <TriangleAlertIcon className="size-4" />
          <AlertTitle>Sync stopped ({status.stoppedReason})</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>
              This session cannot send edits until it reconnects to the current
              room state.
            </span>
            <Button
              data-sync-action="recover"
              disabled={recovering}
              onClick={() => {
                void handleRecover();
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              <RefreshCwIcon data-icon="inline-start" />
              {recovering ? 'Recovering…' : 'Recover'}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {kept.length > 0 && (
        <>
          <Alert variant="destructive">
            <TriangleAlertIcon className="size-4" />
            <AlertTitle>
              {kept.length === 1
                ? '1 unsynced edit needs review'
                : `${kept.length} unsynced edits need review`}
            </AlertTitle>
            <AlertDescription>
              These local edits could not merge automatically. Apply them,
              propose them as suggestions, copy their text, export the change
              JSON, or discard them.
            </AlertDescription>
          </Alert>

          <div className="flex flex-col gap-2">
            {kept.map((item) => {
              const isBusy = busyId === item.id;
              const refusal = refusals[item.id];
              const isCopied = copiedId === item.id;
              const isExported = exportedId === item.id;
              const isDiffOpen = expandedDiffId === item.id;
              const reasonCode =
                item.reason.kind === 'refused' ? item.reason.code : undefined;

              return (
                <div
                  className="flex flex-col gap-2 rounded-md border border-border bg-card p-3 text-sm shadow-xs"
                  data-sync-kept-code={reasonCode}
                  data-sync-kept-id={item.id}
                  data-sync-kept-reason={item.reason.kind}
                  key={item.id}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Badge variant="outline">{reasonLabel(item.reason)}</Badge>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        data-sync-kept-action="apply"
                        disabled={
                          isBusy || isStopped || isReadOnly || isSuggestAccess
                        }
                        onClick={() => {
                          void decide(item, 'apply');
                        }}
                        size="sm"
                        type="button"
                        variant="secondary"
                      >
                        <CheckIcon data-icon="inline-start" />
                        Apply
                      </Button>
                      {suggestionsInstalled && (
                        <Button
                          data-sync-kept-action="suggest"
                          disabled={isBusy || isStopped || isReadOnly}
                          onClick={() => {
                            void decide(item, 'suggest');
                          }}
                          size="sm"
                          type="button"
                          variant="outline"
                        >
                          <PencilLineIcon data-icon="inline-start" />
                          Suggest
                        </Button>
                      )}
                      {runtimeEditor && (
                        <Button
                          aria-expanded={isDiffOpen}
                          data-sync-kept-action="diff"
                          disabled={isBusy}
                          onClick={() => {
                            setExpandedDiffId((current) =>
                              current === item.id ? null : item.id
                            );
                          }}
                          size="sm"
                          type="button"
                          variant="outline"
                        >
                          <EyeIcon data-icon="inline-start" />
                          {isDiffOpen ? 'Hide diff' : 'Diff'}
                        </Button>
                      )}
                      {item.text.length > 0 && (
                        <Button
                          data-sync-kept-action="copy"
                          disabled={isBusy}
                          onClick={() => {
                            void copyText(item);
                          }}
                          size="sm"
                          type="button"
                          variant="outline"
                        >
                          <CopyIcon data-icon="inline-start" />
                          {isCopied ? 'Copied' : 'Copy'}
                        </Button>
                      )}
                      <Button
                        data-sync-kept-action="export"
                        disabled={isBusy}
                        onClick={() => {
                          exportChange(item);
                        }}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        <DownloadIcon data-icon="inline-start" />
                        {isExported ? 'Exported' : 'Export JSON'}
                      </Button>
                      <Button
                        data-sync-kept-action="discard"
                        disabled={isBusy || isStopped}
                        onClick={() => {
                          void decide(item, 'discard');
                        }}
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        <Trash2Icon data-icon="inline-start" />
                        Discard
                      </Button>
                    </div>
                  </div>

                  {item.preview ? (
                    <p
                      className="rounded-sm bg-muted px-2.5 py-1.5 text-xs whitespace-pre-wrap text-foreground"
                      data-sync-kept-preview=""
                    >
                      {item.preview}
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Structural or formatting change without plain text
                      preview.
                    </p>
                  )}

                  {isDiffOpen && runtimeEditor && (
                    <KeptDiffPreview
                      editor={runtimeEditor}
                      item={item}
                      plugins={plugins}
                      schema={schema}
                    />
                  )}

                  {refusal && (
                    <p
                      className="text-xs text-destructive"
                      data-sync-kept-refusal={refusal}
                    >
                      {refusalMessage(refusal)}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
