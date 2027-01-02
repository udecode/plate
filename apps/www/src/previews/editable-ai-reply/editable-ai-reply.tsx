'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  CopyIcon,
  LockIcon,
  PencilLineIcon,
  PlayIcon,
  Redo2Icon,
  RotateCcwIcon,
  SquareIcon,
  Undo2Icon,
} from 'lucide-react';
import { type NodeJSON, valueOf } from 'platejs';
import type { HistoryCoordinator } from 'platejs/history';
import {
  EditorRoot,
  useEditor,
  useEditorSelector,
  useGlobalHistoryShortcuts,
  usePluginStore,
} from 'platejs/react';
import { SyncPlugin } from 'platejs/sync';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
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
  exportLineupMarkdown,
  extractLineupSnapshot,
  INITIAL_PROMPT,
  type LineupReplySnapshot,
  parseInitialLineupDocument,
  parseLineupHeading,
  type ReplyPhase,
  ReplySubmissionController,
  runMarkdownReplyStream,
  settleStoppedStream,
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

const PANE_HEADER =
  'flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-muted/35 px-4 text-xs md:h-9 md:px-5';
const PANE_FOOTER =
  'flex min-h-14 shrink-0 items-center border-t border-border/70 bg-muted/20 px-3 py-2.5 md:px-5 [@media(min-height:820px)]:min-h-16 [@media(min-height:820px)]:py-3';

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
      left.stage !== right.stage ||
      left.time !== right.time ||
      left.checked !== right.checked ||
      left.isCustom !== right.isCustom
    ) {
      return false;
    }
  }

  return true;
}

function StreamingStatus() {
  return (
    <span className="inline-flex items-center gap-1.5 font-mono text-xs text-[#C82B11] dark:text-[#FF7A63]">
      <span className="size-1.5 rounded-full bg-current motion-safe:animate-pulse" />
      Streaming…
    </span>
  );
}

function LeftMarkdownPane({
  phase,
  pulsedIds,
  revision,
}: Readonly<{
  phase: ReplyPhase;
  pulsedIds: ReadonlySet<string>;
  revision: number;
}>) {
  const readOnly = phase !== 'interactive';
  const ctxValue = React.useMemo(() => ({ pulsedIds }), [pulsedIds]);

  return (
    <section
      aria-label="Editable Markdown projection"
      className="flex min-w-0 flex-col border-border bg-background max-md:border-b md:min-h-0 md:border-e"
      data-phase={phase}
      data-slot="editable-reply-markdown-pane"
    >
      <header className={PANE_HEADER}>
        <span className="truncate font-mono font-medium text-foreground">
          lineup.md
        </span>
        {phase === 'submitted' ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 font-mono text-xs font-medium text-foreground tabular-nums"
            data-slot="markdown-locked-badge"
          >
            <LockIcon className="size-3" />
            Locked · rev #{revision}
          </span>
        ) : phase === 'streaming' ? (
          <StreamingStatus />
        ) : (
          <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
            rev #{revision}
          </span>
        )}
      </header>

      <MarkdownProjectionContext value={ctxValue}>
        <EditorFrame className="flex-1">
          <EditorContainer>
            <Editor
              aria-label="lineup.md editable Markdown reply"
              className={cn(
                'min-h-full rounded-none outline-none [&_div[data-editor-node=element]]:m-0! [&_div[data-editor-node=element]]:p-0! [&_h2]:m-0! [&_h2]:p-0!',
                readOnly && 'cursor-default'
              )}
              readOnly={readOnly}
              spellCheck={false}
              variant="none"
            />
          </EditorContainer>
        </EditorFrame>
      </MarkdownProjectionContext>

      <p
        className="bg-muted/20 px-4 py-2 text-xs leading-relaxed text-muted-foreground md:hidden"
        data-slot={
          phase === 'interactive' ? 'editable-reply-cue-mobile' : undefined
        }
      >
        {phase === 'interactive' ? (
          <>
            Press{' '}
            <kbd className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-xs text-foreground">
              Enter
            </kbd>{' '}
            after any act to add one. Switches and poster sync live.
          </>
        ) : phase === 'streaming' ? (
          'You can edit when the reply finishes.'
        ) : (
          'Read-only while the poster is locked.'
        )}
      </p>
    </section>
  );
}

function LineupSwitches({
  isStreaming,
  onToggleOption,
  section,
  snapshot,
}: Readonly<{
  isStreaming: boolean;
  onToggleOption: (optionId: string) => void;
  section: string;
  snapshot: LineupReplySnapshot;
}>) {
  const rightEditor = useEditor();
  const { hasEmptyDraftRow, options } = snapshot;

  return (
    <div
      className="flex shrink-0 flex-col overflow-hidden rounded-lg border border-border bg-card"
      data-slot="festival-pass-card"
    >
      <div className="flex h-8 items-center justify-between gap-3 border-b border-border/70 px-3.5 md:h-9 md:px-4 md:[@media(max-height:780px)]:h-8">
        <h2
          className="truncate text-sm font-semibold tracking-tight text-foreground"
          data-slot="festival-pass-heading"
        >
          {section}
        </h2>
        {options.length > 0 && (
          <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
            {options.filter((option) => option.checked).length}/{options.length}{' '}
            on
          </span>
        )}
      </div>

      <div
        aria-label={section}
        className="divide-y divide-border/60"
        data-slot="festival-pass-options"
        role="group"
      >
        {options.map((option) => {
          const switchId = `reply-switch-${option.id}`;
          const meta = [option.stage, option.time].filter(Boolean).join(' · ');

          return (
            <div
              key={option.id}
              className={cn(
                'flex min-h-8 items-center pe-3.5 transition-colors duration-150 md:min-h-9 md:pe-4 md:[@media(max-height:780px)]:min-h-7',
                !isStreaming && 'hover:bg-muted/50'
              )}
              data-custom={option.isCustom ? 'true' : undefined}
              data-option-id={option.id}
              data-slot="festival-pass-row"
            >
              <label
                className={cn(
                  'flex min-w-0 flex-1 items-center gap-2 self-stretch ps-3.5 pe-3 select-none md:ps-4',
                  isStreaming ? 'cursor-default' : 'cursor-pointer'
                )}
                htmlFor={switchId}
              >
                <span
                  className={cn(
                    'truncate text-sm font-medium transition-colors',
                    option.checked ? 'text-foreground' : 'text-muted-foreground'
                  )}
                >
                  {option.label}
                </span>
                {option.isCustom && (
                  <span
                    className="shrink-0 rounded-full border border-[#C82B11]/30 bg-[#C82B11]/8 px-1.5 font-mono text-[11px] leading-[1.125rem] font-medium text-[#B0240D] dark:border-[#FF7A63]/35 dark:bg-[#FF7A63]/12 dark:text-[#FF9A87]"
                    data-slot="custom-option-badge"
                  >
                    Added
                  </span>
                )}
                {meta && (
                  <span className="ms-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                    {meta}
                  </span>
                )}
              </label>
              <Switch
                aria-label={option.label}
                checked={option.checked}
                className="focus-visible:ring-[#C82B11]/40 data-[state=checked]:bg-[#C82B11] dark:**:data-[slot=switch-thumb]:bg-white! dark:data-[state=checked]:bg-[#E8391D]"
                data-option-label={option.label}
                data-slot="festival-pass-switch"
                disabled={isStreaming}
                id={switchId}
                onCheckedChange={(checked) => {
                  toggleLineupOptionById(rightEditor, option.id, checked);
                  onToggleOption(option.id);
                }}
              />
            </div>
          );
        })}

        {!isStreaming && (hasEmptyDraftRow || options.length === 0) && (
          <p
            className="flex min-h-11 items-center px-4 text-xs text-muted-foreground md:min-h-9"
            data-slot="festival-pass-draft-row"
          >
            {hasEmptyDraftRow
              ? 'Type an artist name in lineup.md'
              : 'Add a line such as * [x] Artist to lineup.md'}
          </p>
        )}
      </div>
    </div>
  );
}

function RightCollaboratorPane({
  onToggleOption,
  phase,
  submittedEvent,
}: Readonly<{
  onToggleOption: (optionId: string) => void;
  phase: ReplyPhase;
  submittedEvent: UiSubmitEvent | null;
}>) {
  const connection = usePluginStore(SyncPlugin, 'connection');
  const snapshot = useEditorSelector(extractLineupSnapshot, {
    equalityFn: areSnapshotsEqual,
  });

  const isStreaming = phase === 'streaming';
  const isLive = connection === 'live';
  const { section, title } = parseLineupHeading(snapshot.heading);
  const acts =
    submittedEvent?.selectedItems ??
    snapshot.options.filter((option) => option.checked);

  return (
    <section
      aria-label="Collaborator live interactive UI"
      className="flex min-w-0 flex-col bg-background md:min-h-0"
      data-phase={phase}
      data-slot="editable-reply-ui-pane"
    >
      <header className={PANE_HEADER}>
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium text-foreground">
            Collaborator
          </span>
          <span className="shrink-0 text-muted-foreground">· Live UI</span>
        </div>
        {isStreaming ? (
          <StreamingStatus />
        ) : (
          <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-xs text-muted-foreground">
            {!submittedEvent && (
              <span
                aria-hidden="true"
                className={cn(
                  'size-1.5 rounded-full',
                  isLive ? 'bg-emerald-500' : 'bg-muted-foreground/50'
                )}
              />
            )}
            {submittedEvent
              ? 'Poster locked'
              : isLive
                ? 'Synced live'
                : connection === 'stopped'
                  ? 'Sync stopped'
                  : 'Connecting…'}
          </span>
        )}
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3 md:px-5 md:py-3 [@media(min-height:820px)]:gap-3 [@media(min-height:820px)]:py-4">
        {!submittedEvent && (
          <LineupSwitches
            isStreaming={isStreaming}
            section={section || title}
            snapshot={snapshot}
            onToggleOption={onToggleOption}
          />
        )}
        <FestivalPoster
          acts={acts}
          emptyLabel={
            isStreaming ? 'First act coming up' : 'Switch on an act to print it'
          }
          heading={snapshot.heading}
          lockedRevision={submittedEvent?.baseRevision ?? null}
        />
      </div>
    </section>
  );
}

function WorkspaceFooter({
  onEdit,
  onSubmit,
  phase,
  submittedEvent,
}: Readonly<{
  onEdit: () => void;
  onSubmit: (snapshot: LineupReplySnapshot) => void;
  phase: ReplyPhase;
  submittedEvent: UiSubmitEvent | null;
}>) {
  const actionRef = React.useRef<HTMLButtonElement>(null);
  const wasLockedRef = React.useRef(false);
  const snapshot = useEditorSelector(extractLineupSnapshot, {
    equalityFn: areSnapshotsEqual,
  });
  const isLocked = submittedEvent !== null;
  const isStreaming = phase === 'streaming';
  const selectedCount = snapshot.options.filter(
    (option) => option.checked
  ).length;

  React.useEffect(() => {
    if (wasLockedRef.current !== isLocked) {
      actionRef.current?.focus({ preventScroll: true });
    }
    wasLockedRef.current = isLocked;
  }, [isLocked]);

  return (
    <div className="grid shrink-0 grid-cols-1 border-t border-border/70 bg-muted/20 md:grid-cols-2">
      <div className="hidden items-center border-e border-border px-5 py-2.5 text-xs leading-relaxed text-muted-foreground md:flex [@media(min-height:820px)]:min-h-16 [@media(min-height:820px)]:py-3">
        {phase === 'interactive' ? (
          <p className="text-pretty" data-slot="editable-reply-cue">
            Press{' '}
            <kbd className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-xs text-foreground">
              Enter
            </kbd>{' '}
            after any act to add one. Switches and poster sync live.
          </p>
        ) : (
          <p>
            {phase === 'streaming'
              ? 'You can edit when the reply finishes.'
              : 'Read-only while the poster is locked.'}
          </p>
        )}
      </div>

      <div className={cn(PANE_FOOTER, 'border-t-0')}>
        {isLocked ? (
          <Button
            ref={actionRef}
            className="w-full bg-[#0D0C0B] font-semibold text-[#F8F3EC] shadow-xs hover:bg-[#2A2624] focus-visible:ring-[#0D0C0B]/40 dark:bg-foreground dark:text-background dark:hover:bg-foreground/90"
            data-slot="poster-edit-button"
            type="button"
            onClick={onEdit}
          >
            <PencilLineIcon />
            Edit lineup
          </Button>
        ) : (
          <Button
            ref={actionRef}
            className="w-full bg-[#C82B11] font-semibold text-white shadow-xs hover:bg-[#B0240D] focus-visible:ring-[#C82B11]/40"
            data-slot="make-poster-button"
            disabled={isStreaming || selectedCount === 0}
            type="button"
            onClick={() => onSubmit(snapshot)}
          >
            {isStreaming ? (
              'Streaming reply…'
            ) : selectedCount === 0 ? (
              'Switch on at least one act'
            ) : (
              <>
                <LockIcon />
                Lock poster
              </>
            )}
          </Button>
        )}
      </div>
    </div>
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
  const streamRef = React.useRef<{
    abort: AbortController;
    draft: string;
    previous: readonly NodeJSON[];
  } | null>(null);
  const pulseTimersRef = React.useRef<
    Map<string, ReturnType<typeof setTimeout>>
  >(new Map());

  const [phase, setPhase] = React.useState<ReplyPhase>('interactive');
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
    const unsubLeft = room.leftEditor.subscribe(syncRev);
    const unsubRight = room.rightEditor.subscribe(syncRev);
    syncRev();

    return () => {
      unsubLeft();
      unsubRight();
    };
  }, [room]);

  React.useEffect(() => {
    const timers = pulseTimersRef.current;

    return () => {
      streamRef.current?.abort.abort();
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
    callCounterRef.current += 1;
    getController().reopen(`call-${callCounterRef.current}`, 'interactive');
    setSubmittedEvent(null);
    setPhase('interactive');
  }, [getController]);

  const handleStream = React.useCallback(() => {
    const stream = {
      abort: new AbortController(),
      draft: '',
      previous: valueOf(room.leftEditor).children,
    };
    streamRef.current = stream;

    callCounterRef.current += 1;
    getController().reopen(`call-${callCounterRef.current}`, 'streaming');
    setSubmittedEvent(null);
    setPhase('streaming');
    room.clearHistory();

    const parser = createMarkdownParserEditor();

    void runMarkdownReplyStream({
      chunks: chunkMarkdownForStream(),
      delayMs: STREAM_TICK_MS,
      onChunk: (nodes, draft) => {
        stream.draft = draft;
        applyStreamedNodesToEditor(room.leftEditor, nodes);
      },
      onFinish: (nodes) => {
        applyStreamedNodesToEditor(room.leftEditor, nodes);
        streamRef.current = null;
        getController().setPhase('interactive');
        setPhase('interactive');
      },
      parser,
      signal: stream.abort.signal,
    }).finally(() => {
      parser.destroy();
    });
  }, [getController, room]);

  const handleStop = React.useCallback(() => {
    const stream = streamRef.current;
    if (!stream) return;

    stream.abort.abort();
    streamRef.current = null;
    settleStoppedStream(room.leftEditor, stream);
    getController().setPhase('interactive');
    setPhase('interactive');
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
          <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border px-3 sm:px-4 md:pe-5">
            <p
              className="min-w-0 truncate rounded-2xl rounded-bl-sm bg-muted px-2.5 py-1.5 text-xs font-medium text-foreground sm:px-3 sm:text-[13px]"
              data-slot="reply-prompt"
            >
              <span className="sr-only">Prompt: </span>
              {INITIAL_PROMPT}
            </p>

            <div className="flex shrink-0 items-center gap-0.5 sm:gap-1.5">
              <EditorRoot editor={room.leftEditor}>
                <HeaderHistoryControls
                  disabled={phase !== 'interactive'}
                  history={room.history}
                />
              </EditorRoot>

              <Button
                aria-label="Copy GFM Markdown"
                className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground sm:min-w-[5.5rem]"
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
                className="h-7 min-w-[5rem] gap-1.5 rounded-full px-2 text-xs sm:min-w-[7.25rem] sm:px-2.5"
                data-slot="stream-reply-button"
                size="sm"
                type="button"
                variant="outline"
                onClick={phase === 'streaming' ? handleStop : handleStream}
              >
                {phase === 'streaming' ? (
                  <>
                    <SquareIcon className="size-3 fill-current" />
                    Stop
                  </>
                ) : phase === 'submitted' ? (
                  <>
                    <RotateCcwIcon className="size-3" />
                    Replay
                  </>
                ) : (
                  <>
                    <PlayIcon className="size-3" />
                    <span>
                      Stream<span className="max-sm:sr-only"> reply</span>
                    </span>
                  </>
                )}
              </Button>
            </div>
          </header>

          <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-2 md:overflow-hidden">
            <EditorRoot editor={room.leftEditor}>
              <LeftMarkdownPane
                phase={phase}
                pulsedIds={pulsedIds}
                revision={revision}
              />
            </EditorRoot>

            <EditorRoot editor={room.rightEditor}>
              <RightCollaboratorPane
                onToggleOption={triggerLeftPulse}
                phase={phase}
                submittedEvent={submittedEvent}
              />
            </EditorRoot>
          </div>

          <EditorRoot editor={room.rightEditor}>
            <WorkspaceFooter
              onEdit={handleEdit}
              onSubmit={handleSubmit}
              phase={phase}
              submittedEvent={submittedEvent}
            />
          </EditorRoot>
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
