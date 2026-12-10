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
      const detail = reason.code ?? reason.reason;

      return detail ? `Rejected by room (${detail})` : 'Rejected by room';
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
    case 'stale': {
      return 'The editor view is behind the latest document. Wait for sync to catch up and try again, or copy or discard it.';
    }
    case 'stopped': {
      return 'Sync is stopped. Recover the session before reapplying or discarding edits.';
    }
    case 'suggesting': {
      return 'Switch out of Suggesting mode to apply directly, use Suggest, or copy or discard it.';
    }
    case 'unchanged': {
      return 'This edit is already present in the latest document. Discard it to clear the card.';
    }
    default: {
      return 'Could not apply this kept edit right now. Copy the text or discard it.';
    }
  }
};

type ReadableSegment = Readonly<{
  /** Position-derived key, stable for one kept item. */
  id: string;
  kind: 'delete' | 'equal' | 'insert' | 'skip';
  text: string;
}>;

const BLOCK_BREAK = '\n';
const CONTEXT_WORDS = 6;
// Word diff is quadratic; past this the plain preview is the better read.
const MAX_DIFF_CELLS = 40_000;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

const childrenOf = (value: unknown): readonly unknown[] => {
  if (Array.isArray(value)) return value;
  if (isRecord(value) && Array.isArray(value.children)) return value.children;

  return [];
};

// Sibling blocks read as separate words; inline children (text, links) join
// as written.
const plainText = (node: unknown): string => {
  if (!isRecord(node)) return '';
  if (typeof node.text === 'string') return node.text;

  const children = childrenOf(node);
  const inline = children.some(
    (child) => isRecord(child) && typeof child.text === 'string'
  );

  return children.map(plainText).join(inline ? '' : ' ');
};

const blockTexts = (document: unknown) => childrenOf(document).map(plainText);

const wordsOf = (blocks: readonly string[]) =>
  blocks.flatMap((block, index) => [
    ...(index > 0 ? [BLOCK_BREAK] : []),
    ...(block.match(/\S+/g) ?? []),
  ]);

const diffWords = (
  before: readonly string[],
  after: readonly string[]
): Array<Readonly<{ kind: 'delete' | 'equal' | 'insert'; word: string }>> => {
  const rows = before.length + 1;
  const cols = after.length + 1;
  const lengths = new Uint32Array(rows * cols);

  for (let i = before.length - 1; i >= 0; i--) {
    for (let j = after.length - 1; j >= 0; j--) {
      lengths[i * cols + j] =
        before[i] === after[j]
          ? lengths[(i + 1) * cols + j + 1] + 1
          : Math.max(lengths[(i + 1) * cols + j], lengths[i * cols + j + 1]);
    }
  }

  const steps: Array<
    Readonly<{ kind: 'delete' | 'equal' | 'insert'; word: string }>
  > = [];
  let i = 0;
  let j = 0;

  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      steps.push({ kind: 'equal', word: before[i] });
      i += 1;
      j += 1;
    } else if (
      i < before.length &&
      (j === after.length ||
        lengths[(i + 1) * cols + j] >= lengths[i * cols + j + 1])
    ) {
      steps.push({ kind: 'delete', word: before[i] });
      i += 1;
    } else {
      steps.push({ kind: 'insert', word: after[j] });
      j += 1;
    }
  }

  return steps;
};

const joinWords = (words: readonly string[]) =>
  words.join(' ').replaceAll(` ${BLOCK_BREAK} `, BLOCK_BREAK);

/**
 * Word-level changes between the room and the kept edit, with unchanged text
 * trimmed to a few words around each change. Returns null when the documents
 * are unavailable, unchanged in plain text, or too large to diff.
 */
const readableSegments = (
  item: SyncKeptItem
): readonly ReadableSegment[] | null => {
  let pair: ReturnType<NonNullable<SyncKeptItem['previewDocuments']>>;

  try {
    pair = item.previewDocuments?.() ?? null;
  } catch {
    return null;
  }
  if (!pair) return null;

  const before = blockTexts(pair.before);
  const after = blockTexts(pair.after);
  let start = 0;
  let beforeEnd = before.length;
  let afterEnd = after.length;

  while (
    start < beforeEnd &&
    start < afterEnd &&
    before[start] === after[start]
  ) {
    start += 1;
  }
  while (
    beforeEnd > start &&
    afterEnd > start &&
    before[beforeEnd - 1] === after[afterEnd - 1]
  ) {
    beforeEnd -= 1;
    afterEnd -= 1;
  }

  const beforeWords = wordsOf(before.slice(start, beforeEnd));
  const afterWords = wordsOf(after.slice(start, afterEnd));

  if (beforeWords.length === 0 && afterWords.length === 0) return null;
  if ((beforeWords.length + 1) * (afterWords.length + 1) > MAX_DIFF_CELLS) {
    return null;
  }

  const steps = diffWords(beforeWords, afterWords);
  const runs: Array<{ kind: 'delete' | 'equal' | 'insert'; words: string[] }> =
    [];

  for (const step of steps) {
    const last = runs.at(-1);

    if (last?.kind === step.kind) last.words.push(step.word);
    else runs.push({ kind: step.kind, words: [step.word] });
  }

  return runs.flatMap((run, runIndex): ReadableSegment[] => {
    const id = `${runIndex}:${run.kind}`;
    const words = run.words.filter(
      (word, wordIndex, all) =>
        word !== BLOCK_BREAK || (wordIndex > 0 && wordIndex < all.length - 1)
    );

    if (words.length === 0) return [];
    if (run.kind !== 'equal') {
      return [{ id, kind: run.kind, text: joinWords(words) }];
    }

    const head = runIndex === 0 ? [] : words.slice(0, CONTEXT_WORDS);
    const tail =
      runIndex === runs.length - 1 ? [] : words.slice(-CONTEXT_WORDS);

    if (head.length + tail.length >= words.length) {
      return [{ id, kind: 'equal', text: joinWords(words) }];
    }

    return [
      ...(head.length > 0
        ? [{ id: `${id}:head`, kind: 'equal' as const, text: joinWords(head) }]
        : []),
      { id: `${id}:skip`, kind: 'skip', text: '…' },
      ...(tail.length > 0
        ? [{ id: `${id}:tail`, kind: 'equal' as const, text: joinWords(tail) }]
        : []),
    ];
  });
};

const SEGMENT_CLASS: Record<ReadableSegment['kind'], string> = {
  delete:
    'rounded-sm bg-red-500/10 px-0.5 text-red-700 line-through decoration-red-700/50 dark:bg-red-400/10 dark:text-red-300 dark:decoration-red-300/50',
  equal: 'text-muted-foreground',
  insert:
    'rounded-sm bg-emerald-500/15 px-0.5 text-emerald-800 no-underline dark:bg-emerald-400/15 dark:text-emerald-200',
  skip: 'text-muted-foreground/70',
};

/** The kept edit as readable word changes, or its plain summary. */
function KeptReadablePreview({ item }: Readonly<{ item: SyncKeptItem }>) {
  const segments = React.useMemo(() => readableSegments(item), [item]);

  if (!segments || segments.length === 0) {
    return item.preview ? (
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
    );
  }

  return (
    <p
      className="rounded-sm bg-muted px-2.5 py-1.5 text-xs leading-relaxed break-words whitespace-pre-wrap"
      data-sync-kept-preview=""
      data-sync-kept-preview-diff=""
    >
      {segments.map((segment, index) => {
        const Tag =
          segment.kind === 'delete'
            ? 'del'
            : segment.kind === 'insert'
              ? 'ins'
              : 'span';

        return (
          <React.Fragment key={segment.id}>
            {index > 0 && ' '}
            <Tag
              className={SEGMENT_CLASS[segment.kind]}
              data-sync-kept-segment={segment.kind}
            >
              {segment.text}
            </Tag>
          </React.Fragment>
        );
      })}
    </p>
  );
}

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
        <Alert
          data-sync-stopped={status.stoppedReason}
          variant={
            status.stoppedReason === 'protocol' ? 'default' : 'destructive'
          }
        >
          <TriangleAlertIcon className="size-4" />
          <AlertTitle>
            {status.stoppedReason === 'protocol'
              ? 'Update available'
              : status.stoppedReason === 'unservable'
                ? 'Sync unavailable (read-only)'
                : `Sync stopped (${status.stoppedReason})`}
          </AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {status.stoppedReason === 'protocol'
                ? 'A newer version is available. Refresh to keep syncing.'
                : status.stoppedReason === 'unservable'
                  ? 'This page cannot sync with the server right now. Copy or export any unsynced edits below.'
                  : 'This session cannot send edits until it reconnects to the current room state.'}
            </span>
            {status.stoppedReason === 'protocol' ? (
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
            ) : status.stoppedReason === 'unservable' ? null : (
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

                  <KeptReadablePreview item={item} />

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
