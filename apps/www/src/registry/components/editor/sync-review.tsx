'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import { useOptionalEditor } from 'platejs/react';
import type {
  KeptReason,
  SyncApi,
  SyncKeptAction,
  SyncKeptItem,
  SyncKeptRefusal,
} from 'platejs/sync';
import { useSyncKept, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

type SyncReviewEditor = Parameters<typeof useSyncKept>[0];

type EditorWithSyncApi = SyncReviewEditor & {
  api?: { sync?: SyncApi };
};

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
      return 'Rejected by room';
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
      return 'Another edit ahead of this one must be resolved first.';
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
      return 'Sync is stopped. Reconnect or reset the outbox before reapplying or discarding edits.';
    }
    case 'suggesting': {
      return 'Switch out of Suggesting mode to reapply this edit, or copy or discard it.';
    }
    default: {
      return 'Could not apply this kept edit right now. Copy the text or discard it.';
    }
  }
};

export type SyncReviewProps = Readonly<{
  className?: string;
  editor?: SyncReviewEditor;
}>;

/**
 * Displays kept offline edits that could not automatically rebase onto the
 * shared room, with Apply, Copy, Export JSON, and Discard actions.
 */
export function SyncReview({ className, editor }: SyncReviewProps) {
  const contextEditor = useOptionalEditor();
  const resolvedEditor = (editor ?? contextEditor ?? undefined) as
    | EditorWithSyncApi
    | undefined;
  const kept = useSyncKept(resolvedEditor);
  const status = useSyncStatus(resolvedEditor);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const [exportedId, setExportedId] = React.useState<string | null>(null);
  const [refusals, setRefusals] = React.useState<
    Readonly<Record<string, SyncKeptRefusal>>
  >({});

  if (kept.length === 0) return null;

  const isStopped = status.connection === 'stopped';
  const isReadOnly = status.access === 'read';

  const decide = async (item: SyncKeptItem, action: SyncKeptAction) => {
    const syncApi = resolvedEditor?.api?.sync;

    if (
      !syncApi ||
      busyId !== null ||
      isStopped ||
      (action === 'apply' && isReadOnly)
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
    <div className={cn('flex flex-col gap-2', className)} data-sync-review="">
      <Alert variant="destructive">
        <TriangleAlertIcon className="size-4" />
        <AlertTitle>
          {kept.length === 1
            ? '1 unsynced edit needs review'
            : `${kept.length} unsynced edits need review`}
        </AlertTitle>
        <AlertDescription>
          These offline edits could not merge automatically. Reapply them to the
          latest document, copy their text, export the change JSON, or discard
          them.
        </AlertDescription>
      </Alert>

      <div className="flex flex-col gap-2">
        {kept.map((item) => {
          const isBusy = busyId === item.id;
          const refusal = refusals[item.id];
          const isCopied = copiedId === item.id;
          const isExported = exportedId === item.id;

          return (
            <div
              className="flex flex-col gap-2 rounded-md border border-border bg-card p-3 text-sm shadow-xs"
              data-sync-kept-id={item.id}
              data-sync-kept-reason={item.reason.kind}
              key={item.id}
            >
              <div className="flex items-center justify-between gap-2">
                <Badge variant="outline">{reasonLabel(item.reason)}</Badge>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    data-sync-kept-action="apply"
                    disabled={isBusy || isStopped || isReadOnly}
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
                  Structural or formatting change without plain text preview.
                </p>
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
    </div>
  );
}
