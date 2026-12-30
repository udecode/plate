'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  CopyIcon,
  LockIcon,
  PlayIcon,
  Redo2Icon,
  RotateCcwIcon,
  Undo2Icon,
} from 'lucide-react';
import { rootsReplace } from 'platejs';
import type { HistoryCoordinator } from 'platejs/history';
import {
  EditorRoot,
  useEditor,
  useEditorSelector,
  useGlobalHistoryShortcuts,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { CollaborationPlugin } from '@/registry/components/editor/remote-cursor-overlay';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import {
  EditableAiReplyMarkdownKit,
  EditableAiReplyRightKit,
  MarkdownProjectionContext,
} from './editable-ai-reply-markdown';
import {
  applyStreamedNodesToEditor,
  chunkMarkdownForStream,
  createEditableAiReplyRoom,
  createMarkdownParserEditor,
  type EditableAiReplyRoom,
  EMPTY_STREAM_APPLY_STATE,
  exportLineupMarkdown,
  extractLineupSnapshot,
  INITIAL_PROMPT,
  type LineupReplySnapshot,
  parseInitialLineupDocument,
  type ReplyPhase,
  ReplySubmissionController,
  runMarkdownReplyStream,
  toggleLineupOptionById,
  type UiSubmitEvent,
} from './editable-ai-reply-model';
import { FestivalPoster } from './editable-ai-reply-poster';

const STREAM_TICK_MS = 28;
const PULSE_DURATION_MS = 1150;

const USERS = {
  maya: { id: 'maya', name: 'Collaborator' },
  you: { id: 'you', name: 'You' },
} as const;

const ICON_BTN =
  'inline-flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40';

function areSnapshotsEqual(
  a: LineupReplySnapshot,
  b: LineupReplySnapshot
): boolean {
  if (
    a.heading !== b.heading ||
    a.hasEmptyDraftRow !== b.hasEmptyDraftRow ||
    a.options.length !== b.options.length
  ) {
    return false;
  }

  for (let i = 0; i < a.options.length; i += 1) {
    const left = a.options[i];
    const right = b.options[i];
    if (
      left.id !== right.id ||
      left.label !== right.label ||
      left.checked !== right.checked ||
      left.isCustom !== right.isCustom
    ) {
      return false;
    }
  }

  return true;
}

function PromptStrip() {
  return (
    <div className="flex min-h-12 shrink-0 items-center justify-end border-b border-border/60 px-4 py-2 sm:px-5">
      <div className="inline-flex max-w-full items-center rounded-2xl rounded-br-sm bg-muted px-3.5 py-1.5 text-xs font-medium text-foreground sm:text-[13px]">
        <span className="truncate">{INITIAL_PROMPT}</span>
      </div>
    </div>
  );
}

function LeftMarkdownPane({
  originalOptionIds,
  phase,
  pulsedIds,
  revision,
}: Readonly<{
  originalOptionIds: ReadonlySet<string>;
  phase: ReplyPhase;
  pulsedIds: ReadonlySet<string>;
  revision: number;
}>) {
  const locked = phase !== 'interactive';
  const ctxValue = React.useMemo(() => ({ pulsedIds }), [pulsedIds]);
  const hasCustomOption = useEditorSelector(
    (editor) =>
      extractLineupSnapshot(editor, originalOptionIds).options.some(
        (item) => item.isCustom
      ),
    { equalityFn: Object.is }
  );

  return (
    <section
      aria-label="Editable Markdown projection"
      className="flex min-h-[280px] min-w-0 flex-col bg-zinc-50/70 md:min-h-0 dark:bg-zinc-950/70"
      data-phase={phase}
      data-slot="editable-reply-markdown-pane"
    >
      <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-muted/35 px-4 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className="size-2 shrink-0 rounded-full bg-[#E8391D]"
          />
          <span className="truncate font-mono font-medium text-foreground">
            lineup.md
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2 text-muted-foreground">
          {phase === 'submitted' ? (
            <span
              className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 font-mono text-xs font-medium text-foreground"
              data-slot="markdown-locked-badge"
            >
              <LockIcon className="size-3" />
              Locked · rev #{revision}
            </span>
          ) : phase === 'streaming' ? (
            <span className="inline-flex items-center gap-1.5 font-mono text-xs text-[#E8391D] dark:text-[#FF5A3D]">
              <span className="size-1.5 animate-pulse rounded-full bg-current" />
              Streaming…
            </span>
          ) : (
            <span className="font-mono text-xs text-muted-foreground tabular-nums">
              rev #{revision}
            </span>
          )}
        </div>
      </header>

      <PromptStrip />

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-4 sm:px-6 sm:py-5 [@media(max-height:600px)]:py-3">
        <div className="overflow-hidden rounded-xl border border-border/75 bg-background shadow-xs dark:bg-zinc-900/55">
          <MarkdownProjectionContext value={ctxValue}>
            <EditorFrame className="min-h-0 flex-1">
              <EditorContainer>
                <Editor
                  aria-label="lineup.md editable Markdown reply"
                  className={cn(
                    'min-h-[144px] w-full outline-none [&_div[data-editor-node=element]]:m-0! [&_div[data-editor-node=element]]:p-0! [&_h2]:m-0! [&_h2]:p-0!',
                    locked && 'cursor-default'
                  )}
                  readOnly={locked}
                  spellCheck={false}
                  variant="none"
                />
              </EditorContainer>
            </EditorFrame>
          </MarkdownProjectionContext>
        </div>

        {phase === 'interactive' && !hasCustomOption && (
          <p
            className="mt-3 shrink-0 px-1 text-xs leading-relaxed text-muted-foreground"
            data-slot="editable-reply-cue"
          >
            Press{' '}
            <kbd className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-xs text-foreground">
              Enter
            </kbd>{' '}
            after Echo to add an option, then toggle it on the right.
          </p>
        )}
      </div>
    </section>
  );
}

function RightCollaboratorPane({
  onEdit,
  onReplay,
  onSubmit,
  onToggleOption,
  originalOptionIds,
  phase,
  streamClearing,
  submittedEvent,
}: Readonly<{
  onEdit: () => void;
  onReplay: () => void;
  onSubmit: (snapshot: LineupReplySnapshot) => void;
  onToggleOption: (optionId: string, nextChecked: boolean) => void;
  originalOptionIds: ReadonlySet<string>;
  phase: ReplyPhase;
  streamClearing: boolean;
  submittedEvent: UiSubmitEvent | null;
}>) {
  const rightEditor = useEditor();
  const snapshot = useEditorSelector(
    (editor) => extractLineupSnapshot(editor, originalOptionIds),
    { equalityFn: areSnapshotsEqual }
  );
  const isStreaming = phase === 'streaming';
  const visibleOptions = isStreaming && streamClearing ? [] : snapshot.options;
  const displayHeading = isStreaming
    ? streamClearing
      ? ''
      : snapshot.heading
    : snapshot.heading || 'Lineup';
  const selectedCount = visibleOptions.filter((item) => item.checked).length;

  return (
    <section
      aria-label="Collaborator live interactive UI"
      className="flex min-h-[300px] min-w-0 flex-col bg-background md:min-h-0"
      data-phase={phase}
      data-slot="editable-reply-ui-pane"
    >
      <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-muted/35 px-4 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className={cn(
              'size-2 shrink-0 rounded-full',
              isStreaming
                ? 'animate-pulse bg-[#E8391D] dark:bg-[#FF5A3D]'
                : 'bg-emerald-500'
            )}
          />
          <span className="truncate font-medium text-foreground">
            Collaborator
          </span>
          <span className="hidden text-muted-foreground sm:inline">
            · Live UI
          </span>
        </div>
        <span className="shrink-0 font-mono text-xs text-muted-foreground">
          {phase === 'submitted'
            ? 'Poster ready'
            : isStreaming
              ? 'Waiting for stream'
              : 'Synced live'}
        </span>
      </header>

      <PromptStrip />

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-4 sm:px-6 sm:py-5 [@media(max-height:600px)]:py-3">
        {phase === 'submitted' && submittedEvent ? (
          <FestivalPoster
            event={submittedEvent}
            heading={displayHeading || 'Lineup'}
            onEdit={onEdit}
            onReplay={onReplay}
          />
        ) : (
          <div
            className="flex flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xs"
            data-slot="festival-pass-card"
          >
            <div className="flex min-h-11 items-center justify-between gap-3 border-b border-border/70 bg-muted/25 px-4 py-2">
              <div className="flex min-w-0 items-center gap-2">
                <PlateAiIcon
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-[#E8391D]"
                  state={isStreaming ? 'writing' : 'idle'}
                />
                <h2
                  className="truncate text-[15px] font-semibold tracking-tight text-foreground"
                  data-slot="festival-pass-heading"
                >
                  {displayHeading}
                </h2>
              </div>
              <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                {selectedCount}/{visibleOptions.length} on
              </span>
            </div>

            <div
              className="divide-y divide-border/60"
              data-slot="festival-pass-options"
              role="group"
              aria-label={displayHeading || 'Lineup'}
            >
              {visibleOptions.map((option) => {
                const switchId = `reply-switch-${option.id}`;

                return (
                  <div
                    key={option.id}
                    className={cn(
                      'flex min-h-12 items-center justify-between gap-3 px-4 py-2 transition-colors duration-150',
                      !isStreaming && 'hover:bg-muted/35',
                      option.isCustom &&
                        'bg-[#E8391D]/[0.035] dark:bg-[#FF5A3D]/[0.05]'
                    )}
                    data-custom={option.isCustom ? 'true' : undefined}
                    data-option-id={option.id}
                    data-slot="festival-pass-row"
                  >
                    <label
                      className={cn(
                        'flex min-w-0 flex-1 items-center gap-2 text-sm font-medium text-foreground select-none',
                        isStreaming
                          ? 'cursor-wait opacity-70'
                          : 'cursor-pointer'
                      )}
                      htmlFor={switchId}
                    >
                      <span className="truncate">{option.label}</span>
                      {option.isCustom && (
                        <span
                          className="shrink-0 rounded-full border border-[#E8391D]/30 bg-[#E8391D]/10 px-1.5 py-0.5 font-mono text-xs font-medium text-[#C82D14] dark:border-[#FF5A3D]/35 dark:bg-[#FF5A3D]/15 dark:text-[#FF7A63]"
                          data-slot="custom-option-badge"
                        >
                          Added
                        </span>
                      )}
                    </label>
                    <Switch
                      aria-label={option.label}
                      checked={option.checked}
                      className="focus-visible:ring-[#E8391D]/50 **:data-[slot=switch-thumb]:transition-[transform,background-color]! **:data-[slot=switch-thumb]:duration-150 data-[state=checked]:bg-[#E8391D] dark:**:data-[slot=switch-thumb]:bg-white! dark:data-[state=checked]:bg-[#E8391D]"
                      data-option-label={option.label}
                      data-slot="festival-pass-switch"
                      disabled={isStreaming}
                      id={switchId}
                      onCheckedChange={(checked) => {
                        if (isStreaming) return;
                        toggleLineupOptionById(rightEditor, option.id, checked);
                        onToggleOption(option.id, checked);
                      }}
                    />
                  </div>
                );
              })}

              {!isStreaming && snapshot.hasEmptyDraftRow && (
                <div
                  className="flex min-h-12 items-center justify-between gap-3 px-4 py-2 text-xs text-muted-foreground"
                  data-slot="festival-pass-draft-row"
                >
                  <span className="truncate italic">
                    Type an artist name on the left…
                  </span>
                  <span className="h-[1.15rem] w-8 rounded-full border border-dashed border-border bg-muted/40" />
                </div>
              )}

              {visibleOptions.length === 0 &&
                (isStreaming || !snapshot.hasEmptyDraftRow) && (
                  <div className="flex min-h-12 items-center px-4 py-3 text-xs text-muted-foreground">
                    {isStreaming
                      ? 'Receiving Markdown lineup…'
                      : 'Add a task line (* [ ] Artist) on the left.'}
                  </div>
                )}
            </div>

            <div className="border-t border-border/70 bg-muted/20 p-3.5">
              <Button
                className="h-9 w-full bg-[#E8391D] font-medium text-white shadow-xs hover:bg-[#D03017] focus-visible:ring-[#E8391D]/50 disabled:opacity-50 dark:bg-[#E8391D] dark:text-white dark:hover:bg-[#D03017]"
                data-slot="make-poster-button"
                disabled={isStreaming || selectedCount === 0}
                type="button"
                onClick={() => onSubmit(snapshot)}
              >
                {isStreaming
                  ? 'Streaming reply…'
                  : selectedCount === 0
                    ? 'Select at least one artist'
                    : 'Make poster'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function HeaderHistoryControls({
  disabled,
  history,
}: Readonly<{
  disabled: boolean;
  history: HistoryCoordinator;
}>) {
  const canUndo = React.useSyncExternalStore(
    (notify) => history.subscribe(notify),
    () => history.canUndo(),
    () => false
  );
  const canRedo = React.useSyncExternalStore(
    (notify) => history.subscribe(notify),
    () => history.canRedo(),
    () => false
  );
  const runUndo = () => {
    void history.undo();
  };
  const runRedo = () => {
    void history.redo();
  };

  return (
    <div className="flex items-center gap-0.5">
      <button
        aria-label="Undo"
        className={ICON_BTN}
        data-slot="editable-reply-undo"
        disabled={disabled || !canUndo}
        title="Undo (Cmd+Z)"
        type="button"
        onClick={() => runUndo()}
      >
        <Undo2Icon className="size-3.5" />
      </button>
      <button
        aria-label="Redo"
        className={ICON_BTN}
        data-slot="editable-reply-redo"
        disabled={disabled || !canRedo}
        title="Redo (Cmd+Shift+Z)"
        type="button"
        onClick={() => runRedo()}
      >
        <Redo2Icon className="size-3.5" />
      </button>
    </div>
  );
}

function EditableAiReplyWorkspace({
  room,
}: Readonly<{
  room: EditableAiReplyRoom;
}>) {
  const controllerRef = React.useRef<ReplySubmissionController | null>(null);
  const getController = React.useCallback(() => {
    controllerRef.current ??= new ReplySubmissionController(
      'interactive',
      'call-1'
    );
    return controllerRef.current;
  }, []);
  const callCounterRef = React.useRef(1);
  const submitSeqRef = React.useRef(0);
  const abortRef = React.useRef<AbortController | null>(null);
  const pulseTimersRef = React.useRef<
    Map<string, ReturnType<typeof setTimeout>>
  >(new Map());

  const [phase, setPhase] = React.useState<ReplyPhase>('interactive');
  const [streamClearing, setStreamClearing] = React.useState(false);
  const streamClearingRef = React.useRef(false);
  const [submittedEvent, setSubmittedEvent] =
    React.useState<UiSubmitEvent | null>(null);
  const [pulsedIds, setPulsedIds] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [copied, setCopied] = React.useState(false);
  const [revision, setRevision] = React.useState(() => room.getRevision());

  useGlobalHistoryShortcuts({
    enabled: phase === 'interactive',
    target: room.history,
  });

  React.useEffect(() => {
    const syncRev = () => setRevision(room.getRevision());
    const syncRight = () => {
      syncRev();
      if (streamClearingRef.current) {
        const snap = extractLineupSnapshot(
          room.rightEditor,
          room.originalOptionIds
        );
        if (snap.heading === '' && snap.options.length === 0) {
          streamClearingRef.current = false;
          setStreamClearing(false);
        }
      }
    };
    const unsubLeft = room.leftEditor.subscribe(syncRev);
    const unsubRight = room.rightEditor.subscribe(syncRight);
    syncRev();

    return () => {
      unsubLeft();
      unsubRight();
    };
  }, [room]);

  React.useEffect(() => {
    const timers = pulseTimersRef.current;

    return () => {
      abortRef.current?.abort();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const triggerLeftPulse = React.useCallback((optionId: string) => {
    const existing = pulseTimersRef.current.get(optionId);
    if (existing) clearTimeout(existing);

    setPulsedIds((prev) => {
      const next = new Set(prev);
      next.add(optionId);
      return next;
    });

    const timer = setTimeout(() => {
      pulseTimersRef.current.delete(optionId);
      setPulsedIds((prev) => {
        if (!prev.has(optionId)) return prev;
        const next = new Set(prev);
        next.delete(optionId);
        return next;
      });
    }, PULSE_DURATION_MS);

    pulseTimersRef.current.set(optionId, timer);
  }, []);

  const handleRightToggle = React.useCallback(
    (optionId: string, _nextChecked: boolean) => {
      triggerLeftPulse(optionId);
    },
    [triggerLeftPulse]
  );

  const handleSubmit = React.useCallback(
    (snapshot: LineupReplySnapshot) => {
      const controller = getController();
      submitSeqRef.current += 1;
      const result = controller.submit({
        baseRevision: room.getRevision(),
        requestId: `req-${controller.getCallId()}-${submitSeqRef.current}`,
        snapshot,
      });

      if (!result.accepted) return;

      setSubmittedEvent(result.event);
      setPhase('submitted');
    },
    [getController, room]
  );

  const handleEdit = React.useCallback(() => {
    abortRef.current?.abort();
    streamClearingRef.current = false;
    setStreamClearing(false);
    callCounterRef.current += 1;
    getController().reopen(`call-${callCounterRef.current}`, 'interactive');
    setSubmittedEvent(null);
    setPhase('interactive');
  }, [getController]);

  const handleStreamReplay = React.useCallback(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    callCounterRef.current += 1;
    getController().reopen(`call-${callCounterRef.current}`, 'streaming');
    streamClearingRef.current = true;
    setStreamClearing(true);
    setSubmittedEvent(null);
    setPhase('streaming');

    room.clearHistory();

    // Clear the shared document before streaming chunks in via Plate's markdownStream.
    room.leftEditor.update(
      (tx) => {
        rootsReplace(tx, undefined, [
          { children: [{ text: '' }], id: 'stream-empty', type: 'paragraph' },
        ]);
      },
      { save: false }
    );

    const parser = createMarkdownParserEditor();
    let applyState = EMPTY_STREAM_APPLY_STATE;

    void runMarkdownReplyStream({
      chunks: chunkMarkdownForStream(),
      delayMs: STREAM_TICK_MS,
      onChunk: (nodes) => {
        applyState = applyStreamedNodesToEditor(
          room.leftEditor,
          applyState,
          nodes
        );
      },
      onFinish: (nodes) => {
        applyState = applyStreamedNodesToEditor(
          room.leftEditor,
          applyState,
          nodes
        );
        streamClearingRef.current = false;
        setStreamClearing(false);
        getController().setPhase('interactive');
        setPhase('interactive');
        setRevision(room.getRevision());
      },
      parser,
      signal: controller.signal,
    }).finally(() => {
      parser.destroy();
    });
  }, [getController, room]);

  const handleCopyMarkdown = React.useCallback(() => {
    const markdown = exportLineupMarkdown(room.leftEditor);
    if (!markdown || typeof navigator === 'undefined' || !navigator.clipboard) {
      return;
    }

    void navigator.clipboard.writeText(markdown).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  }, [room]);

  return (
    <UserDirectoryProvider initialUsers={USERS}>
      <div
        className="mx-auto flex h-full min-h-0 w-full max-w-6xl flex-col p-2 sm:p-4"
        data-phase={phase}
        data-slot="editable-ai-reply-demo"
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background shadow-xs">
          <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-background/95 px-3 sm:px-4">
            <div className="flex min-w-0 items-center gap-2">
              <h1 className="truncate text-sm font-semibold tracking-tight text-foreground max-sm:sr-only">
                Editable AI reply
              </h1>
              <span
                className="shrink-0 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-xs font-medium text-muted-foreground"
                data-slot="scripted-preview-badge"
              >
                Scripted preview
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <EditorRoot editor={room.leftEditor}>
                <HeaderHistoryControls
                  disabled={phase !== 'interactive'}
                  history={room.history}
                />
              </EditorRoot>

              <Button
                aria-label="Copy GFM Markdown"
                className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                data-slot="copy-markdown-button"
                size="sm"
                type="button"
                variant="ghost"
                onClick={handleCopyMarkdown}
              >
                {copied ? (
                  <CheckIcon className="size-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <CopyIcon className="size-3.5" />
                )}
                <span className="hidden sm:inline">
                  {copied ? 'Copied' : 'Copy .md'}
                </span>
              </Button>

              <Button
                className="h-7 gap-1.5 rounded-full px-2.5 text-xs"
                data-slot="stream-reply-button"
                size="sm"
                type="button"
                variant="outline"
                onClick={handleStreamReplay}
              >
                {phase === 'submitted' ? (
                  <RotateCcwIcon className="size-3" />
                ) : (
                  <PlayIcon className="size-3" />
                )}
                <span>
                  {phase === 'streaming'
                    ? 'Restart'
                    : phase === 'submitted'
                      ? 'Replay'
                      : 'Stream reply'}
                </span>
              </Button>
            </div>
          </header>

          <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-border overflow-y-auto md:grid-cols-2 md:divide-x md:divide-y-0">
            <EditorRoot editor={room.leftEditor}>
              <LeftMarkdownPane
                originalOptionIds={room.originalOptionIds}
                phase={phase}
                pulsedIds={pulsedIds}
                revision={revision}
              />
            </EditorRoot>

            <EditorRoot editor={room.rightEditor}>
              <RightCollaboratorPane
                onEdit={handleEdit}
                onReplay={handleStreamReplay}
                onSubmit={handleSubmit}
                onToggleOption={handleRightToggle}
                originalOptionIds={room.originalOptionIds}
                phase={phase}
                streamClearing={streamClearing}
                submittedEvent={submittedEvent}
              />
            </EditorRoot>
          </div>
        </div>
      </div>
    </UserDirectoryProvider>
  );
}

export function EditableAiReplyDemo(): React.ReactNode {
  const [room, setRoom] = React.useState<EditableAiReplyRoom | null>(null);

  React.useEffect(() => {
    const next = createEditableAiReplyRoom({
      createSyncPlugin: (syncOpts) => CollaborationPlugin.create(syncOpts),
      initialValue: parseInitialLineupDocument(),
      leftPlugins: EditableAiReplyMarkdownKit,
      rightPlugins: EditableAiReplyRightKit,
    });
    let active = true;
    queueMicrotask(() => {
      if (active) setRoom(next);
    });

    return () => {
      active = false;
      next.destroy();
    };
  }, []);

  if (!room) {
    return (
      <div
        className="mx-auto flex h-full min-h-0 w-full max-w-6xl flex-col p-2 sm:p-4"
        data-slot="editable-ai-reply-demo"
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background" />
      </div>
    );
  }

  return <EditableAiReplyWorkspace room={room} />;
}
