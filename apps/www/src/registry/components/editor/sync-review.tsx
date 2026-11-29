'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  CopyIcon,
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
import { useSyncKept } from 'platejs/sync/react';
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
 * shared room, with Apply, Copy, and Discard actions.
 */
export function SyncReview({ className, editor }: SyncReviewProps) {
  const contextEditor = useOptionalEditor();
  const resolvedEditor = (editor ?? contextEditor ?? undefined) as
    | EditorWithSyncApi
    | undefined;
  const kept = useSyncKept(resolvedEditor);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const [refusals, setRefusals] = React.useState<
    Readonly<Record<string, SyncKeptRefusal>>
  >({});

  if (kept.length === 0) return null;

  const decide = async (item: SyncKeptItem, action: SyncKeptAction) => {
    const syncApi = resolvedEditor?.api?.sync;

    if (!syncApi || busyId !== null) return;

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

  const copyPreview = async (item: SyncKeptItem) => {
    const text = item.preview ?? '';

    if (!text) return;

    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(item.id);
    } catch {
      // Clipboard access can be unavailable in restricted contexts.
    }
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
          latest document, copy their text, or discard them.
        </AlertDescription>
      </Alert>

      <div className="flex flex-col gap-2">
        {kept.map((item) => {
          const isBusy = busyId === item.id;
          const refusal = refusals[item.id];
          const isCopied = copiedId === item.id;

          return (
            <div
              className="flex flex-col gap-2 rounded-md border border-border bg-card p-3 text-sm shadow-xs"
              data-sync-kept-id={item.id}
              data-sync-kept-reason={item.reason.kind}
              key={item.id}
            >
              <div className="flex items-center justify-between gap-2">
                <Badge variant="outline">{reasonLabel(item.reason)}</Badge>
                <div className="flex items-center gap-1.5">
                  <Button
                    data-sync-kept-action="apply"
                    disabled={isBusy}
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
                  {item.preview && (
                    <Button
                      data-sync-kept-action="copy"
                      disabled={isBusy}
                      onClick={() => {
                        void copyPreview(item);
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
                    data-sync-kept-action="discard"
                    disabled={isBusy}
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
