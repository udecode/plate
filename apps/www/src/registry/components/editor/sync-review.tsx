'use client';

import { cn } from 'cn';
import {
  CopyIcon,
  DownloadIcon,
  RefreshCwIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import { hasPlugin } from 'platejs';
import { useOptionalEditor } from 'platejs/react';
import {
  type SyncKept,
  SyncPlugin,
  syncDismiss,
  syncRestart,
} from 'platejs/sync';
import { useSyncKept, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { DocumentDiff } from '@/registry/components/editor/diff';

type SyncReviewEditor = Parameters<typeof useSyncKept>[0];

const codeLabel = (code: string): string => {
  switch (code) {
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
    case 'size': {
      return 'Edit too large';
    }
    default: {
      return code ? `Rejected by room (${code})` : 'Kept edit';
    }
  }
};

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
 * room, with Copy, Export JSON, Discard, and stopped-session Recover actions.
 */
export function SyncReview({ className, editor }: SyncReviewProps) {
  const contextEditor = useOptionalEditor();
  const resolvedEditor = editor ?? contextEditor ?? undefined;
  const hasSync = Boolean(
    resolvedEditor && hasPlugin(resolvedEditor, SyncPlugin)
  );
  const activeEditor = hasSync ? (resolvedEditor ?? null) : null;
  const kept = useSyncKept(activeEditor);
  const status = useSyncStatus(activeEditor);
  const [recovering, setRecovering] = React.useState(false);
  const [copiedId, setCopiedId] = React.useState<string | null>(null);
  const [exportedId, setExportedId] = React.useState<string | null>(null);

  const isStopped = status.connection === 'stopped';

  if (!hasSync || !resolvedEditor || (kept.length === 0 && !isStopped)) {
    return null;
  }

  const handleRecover = async () => {
    if (recovering) return;
    setRecovering(true);
    try {
      await syncRestart(resolvedEditor);
    } finally {
      setRecovering(false);
    }
  };

  const copyText = async (item: SyncKept) => {
    if (!item.text) return;

    try {
      await navigator.clipboard.writeText(item.text);
      setCopiedId(item.id);
    } catch {
      // Clipboard access can be unavailable in restricted contexts.
    }
  };

  const exportChange = (item: SyncKept) => {
    const payload = JSON.stringify(item, null, 2);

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
        <Alert
          data-sync-stopped={status.error ?? undefined}
          variant={status.error === 'protocol' ? 'default' : 'destructive'}
        >
          <TriangleAlertIcon className="size-4" />
          <AlertTitle>
            {status.error === 'protocol'
              ? 'Update available'
              : status.error === 'unservable'
                ? 'Sync unavailable (read-only)'
                : `Sync stopped (${status.error ?? 'unknown'})`}
          </AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {status.error === 'protocol'
                ? 'A newer version is available. Refresh to keep syncing.'
                : status.error === 'unservable'
                  ? 'This page cannot sync with the server right now. Copy or export any unsynced edits below.'
                  : 'This session cannot send edits until it reconnects to the current room state.'}
            </span>
            {status.error === 'protocol' ? (
              <Button
                data-sync-action="refresh"
                onClick={() => {
                  if (typeof window !== 'undefined') {
                    window.location.reload();
                  }
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                <RefreshCwIcon data-icon="inline-start" />
                Refresh
              </Button>
            ) : status.error === 'unservable' ? null : (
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
            )}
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
              These local edits could not merge automatically. Copy their text,
              export the change JSON, or discard them.
            </AlertDescription>
          </Alert>

          <div className="flex flex-col gap-2">
            {kept.map((item) => {
              const isCopied = copiedId === item.id;
              const isExported = exportedId === item.id;

              return (
                <div
                  className="flex flex-col gap-2 rounded-md border border-border bg-card p-3 text-sm shadow-xs"
                  data-sync-kept-code={item.code}
                  data-sync-kept-id={item.id}
                  key={item.id}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Badge variant="outline">{codeLabel(item.code)}</Badge>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {item.text.length > 0 && (
                        <Button
                          data-sync-kept-action="copy"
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
                        disabled={isStopped}
                        onClick={() => {
                          void syncDismiss(resolvedEditor, item.id);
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

                  {item.text ? (
                    <p
                      className="rounded-sm bg-muted px-2.5 py-1.5 text-xs whitespace-pre-wrap text-foreground"
                      data-sync-kept-preview=""
                    >
                      {item.text}
                    </p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Structural or formatting change without plain text
                      preview.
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
