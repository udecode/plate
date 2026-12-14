'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  EraserIcon,
  Loader2Icon,
  MousePointer2Icon,
  RotateCcwIcon,
  Undo2Icon,
} from 'lucide-react';
import { BaseInkPlugin } from 'platejs/ink';
import { InkPlugin } from 'platejs/ink/react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
} from '@/components/ui/input-group';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { Bubble, BubbleContent } from '@/registry/components/editor/bubble';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import {
  Marker,
  MarkerContent,
  MarkerIcon,
} from '@/registry/components/editor/marker';
import { Message, MessageContent } from '@/registry/components/editor/message';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { PromptEditor } from '@/registry/components/editor/prompt-editor';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import {
  DEFAULT_BYOK,
  InkSteerByokContext,
  InkSteerByokPopover,
} from './ink-steer-chat-byok';
import { InkSteerCardElement, InkSteerChatKit } from './ink-steer-chat-card';
import {
  applyScopedInkSteer,
  buildInkPreviewSvg,
  classifyInkSteerMarks,
  countPendingSteer,
  createInitialInkSteerPlanValue,
  type InkSteerTarget,
  type InkSteerTurn,
  requestByokInkSteer,
} from './ink-steer-chat-engine';
import {
  nextFrame,
  playMarkPlan,
  seedSteerMarkup,
  shownMarksKey,
  STEER_BRUSH,
  STEER_ERASER,
  STEER_PEN,
  wait,
} from './ink-steer-chat-playback';
import { ReviewDock, SteerTurn, TargetChip } from './ink-steer-chat-transcript';

export { InkSteerByokPopover, InkSteerCardElement, InkSteerChatKit };

// Strokes of the same pen used to annotate the response; diffs read as an
// editor's redline rather than per-author suggestion tints.
const REDLINE = cn(
  '[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:me-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:rounded-[3px] [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:bg-rose-500/10! [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:px-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-700! [&_[data-editor-node=text][data-editor-authored-kind~=delete]]:decoration-rose-500/80 dark:[&_[data-editor-node=text][data-editor-authored-kind~=delete]]:text-rose-300!',
  '[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:rounded-[3px] [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:bg-emerald-500/12! [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:px-0.5 [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-emerald-800! [&_[data-editor-node=text][data-editor-authored-kind~=insert]]:no-underline! dark:[&_[data-editor-node=text][data-editor-authored-kind~=insert]]:text-emerald-300!'
);

const targetsKey = (targets: readonly InkSteerTarget[]) =>
  targets
    .map((target) => `${target.label}:${target.markIds.join(',')}`)
    .join('|');

function PenNibIcon() {
  return (
    <svg aria-hidden className="size-3.5" fill="none" viewBox="0 0 16 16">
      <g transform="rotate(45 8 8)">
        <rect
          fill="currentColor"
          fillOpacity="0.22"
          height="9"
          rx="1"
          stroke="currentColor"
          strokeOpacity="0.55"
          strokeWidth="0.8"
          width="4.4"
          x="5.8"
          y="-1.6"
        />
        <rect
          fill={STEER_BRUSH.color}
          height="1.6"
          width="4.4"
          x="5.8"
          y="4.6"
        />
        <path
          d="M5.8 7.4h4.4l-1.5 4.6a.75.75 0 0 1-1.4 0Z"
          fill={STEER_BRUSH.color}
        />
      </g>
    </svg>
  );
}

function InkSteerChat({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const { byok } = React.useContext(InkSteerByokContext);
  const { canUndo } = useEditorHistory({ editor });
  const tool = useViewStore(InkPlugin, (state) => state.tool);
  const surfaceRef = React.useRef<HTMLDivElement>(null);
  const streamRef = React.useRef<HTMLDivElement>(null);
  const [turns, setTurns] = React.useState<InkSteerTurn[]>([]);
  const [note, setNote] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [playing, setPlaying] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const targets = useEditorSelector(
    (current) => classifyInkSteerMarks(current),
    { equalityFn: (a, b) => targetsKey(a) === targetsKey(b) }
  );
  const shownKey = useEditorSelector(shownMarksKey);
  const pendingCount = useEditorSelector((current) =>
    countPendingSteer(current)
  );
  const [seededKey, setSeededKey] = React.useState<string | null>(null);
  const canSteer = !busy && (targets.length > 0 || note.trim() !== '');
  const lastOutcome = turns.at(-1)?.outcome;
  const showHint =
    turns.length === 0 && (seededKey === null || seededKey === shownKey);

  React.useEffect(() => {
    const ink = editor.plugin(InkPlugin).api;

    ink.setTool(STEER_PEN);
    ink.setFingerDraws(true);
    ink.setDigitizedMode('hide');
  }, [editor]);

  React.useEffect(() => {
    let attempts = 0;
    let rafId = 0;

    const trySeed = () => {
      if (seedSteerMarkup(editor) || attempts >= 30) {
        setSeededKey(shownMarksKey(editor));

        return;
      }
      attempts += 1;
      rafId = requestAnimationFrame(trySeed);
    };

    rafId = requestAnimationFrame(trySeed);

    return () => cancelAnimationFrame(rafId);
  }, [editor]);

  React.useEffect(() => {
    if (turns.length === 0) return;
    streamRef.current?.lastElementChild?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
    });
  }, [turns.length]);

  const clearMarks = (markIds: readonly string[]) => {
    if (markIds.length === 0) return;
    editor.update((tx) => {
      tx.plugin(BaseInkPlugin).remove(markIds);
    });
  };

  const markPlan = async () => {
    setPlaying(true);
    clearMarks(
      editor
        .plugin(BaseInkPlugin)
        .read.marks()
        .map((mark) => mark.id)
    );
    editor.plugin(InkPlugin).api.setDigitizedMode('hide');
    editor.plugin(InkPlugin).api.setTool(STEER_PEN);
    await nextFrame();
    await playMarkPlan(editor, surfaceRef.current);
    setPlaying(false);
  };

  const steer = async () => {
    if (!canSteer) return;

    const sent = targets;
    const text = note.trim();
    const ink = editor.plugin(BaseInkPlugin).read;
    const preview = buildInkPreviewSvg(
      [...new Set(sent.flatMap((target) => target.markIds))].flatMap((id) => {
        const mark = ink.mark(id);

        return mark ? [mark] : [];
      })
    );

    setBusy(true);
    setFailure(null);
    setNote('');

    let override = null;

    if (byok.enabled && byok.apiKey && sent.length > 0) {
      try {
        override = await requestByokInkSteer(byok, editor, sent, text);
      } catch (error) {
        setFailure(
          `${error instanceof Error ? error.message : 'Model request failed'}. Used offline rewrites instead.`
        );
      }
    } else {
      await wait(420);
    }

    const outcome =
      sent.length > 0
        ? applyScopedInkSteer(editor, sent, text, override)
        : {
            cardChanged: false,
            editedBlockIds: [],
            summary:
              'Circle or scratch out what should change and send it. I only touch what you mark.',
            untouchedSections: 4,
          };

    if (outcome.editedBlockIds.length > 0) {
      editor.plugin(InkPlugin).api.setDigitizedMode('hide');
      editor.plugin(InkPlugin).api.setTool(null);
    }

    setTurns((current) => [
      ...current,
      {
        id: `turn-${current.length + 2}`,
        note: text,
        outcome,
        preview,
        targets: sent,
      },
    ]);
    setBusy(false);
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-slot="ink-steer-chat"
    >
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-3 backdrop-blur-xs sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <span className="hidden truncate text-sm font-semibold tracking-tight min-[420px]:inline">
            Ink Steer Chat
          </span>
          <div
            aria-label="Tool"
            className="inline-flex shrink-0 rounded-full border bg-muted/60 p-0.5"
            role="group"
          >
            {[
              {
                icon: <PenNibIcon />,
                label: 'Pen',
                slot: 'ink-steer-pen',
                tool: STEER_PEN,
              },
              {
                icon: <EraserIcon className="size-3.5" />,
                label: 'Eraser',
                slot: 'ink-steer-eraser',
                tool: STEER_ERASER,
              },
              {
                icon: <MousePointer2Icon className="size-3" />,
                label: 'Select',
                slot: undefined,
                tool: null,
              },
            ].map((option) => (
              <button
                key={option.label}
                aria-label={option.label}
                aria-pressed={
                  (tool?.type ?? null) === (option.tool?.type ?? null)
                }
                className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs font-medium text-muted-foreground transition-[color,background-color,box-shadow] hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs min-[420px]:px-2.5 dark:aria-pressed:bg-white/10 pointer-coarse:h-7"
                data-slot={option.slot}
                type="button"
                onClick={() =>
                  editor.plugin(InkPlugin).api.setTool(option.tool)
                }
              >
                {option.icon}
                <span className="hidden min-[420px]:inline">
                  {option.label}
                </span>
              </button>
            ))}
          </div>
          <Button
            aria-label="Undo"
            className="extend-touch-target size-7 rounded-full text-muted-foreground"
            disabled={!canUndo}
            size="icon-sm"
            type="button"
            variant="ghost"
            onClick={() => editor.api.history.undo()}
          >
            <Undo2Icon className="size-3.5" />
          </Button>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            className="h-7 gap-1.5 rounded-full px-3 text-xs"
            data-slot="ink-steer-mark-plan"
            disabled={playing || busy}
            size="sm"
            type="button"
            variant={
              targets.length > 0 || pendingCount > 0 ? 'outline' : 'default'
            }
            onClick={markPlan}
          >
            <span className="size-1.5 rounded-full bg-red-500" />
            Mark plan
          </Button>
          <InkSteerByokPopover />
          <Button
            aria-label="Reset conversation"
            className="extend-touch-target size-7 rounded-full text-muted-foreground"
            size="icon-sm"
            type="button"
            variant="ghost"
            onClick={onReset}
          >
            <RotateCcwIcon className="size-3.5" />
          </Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
        <div
          className="mx-auto flex max-w-2xl flex-col gap-3 px-3 py-3 sm:px-5"
          ref={streamRef}
        >
          <Message align="end">
            <MessageContent className="items-end">
              <Bubble align="end" variant="secondary">
                <BubbleContent className="text-sm">
                  Draft the Q2 self-serve billing launch plan with an inline
                  upgrade card.
                </BubbleContent>
              </Bubble>
            </MessageContent>
          </Message>

          <Message>
            <MessageContent className="w-full gap-1.5">
              <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <PlateAiIcon className="size-4 shrink-0 text-foreground" />
                <span className="shrink-0">Plate AI</span>
                {showHint && (
                  <span
                    className="flex min-w-0 items-center gap-1.5 font-normal text-muted-foreground/80"
                    data-slot="ink-steer-hint"
                  >
                    <span aria-hidden className="shrink-0">
                      ·
                    </span>
                    <span className="truncate">
                      Draw on the plan or tap Steer
                    </span>
                  </span>
                )}
              </span>
              <div
                className="overflow-hidden rounded-2xl border bg-card shadow-xs"
                data-slot="ink-steer-response"
                ref={surfaceRef}
              >
                <EditorContainer className="overflow-visible">
                  <Editor
                    aria-label="AI response"
                    className={cn(
                      'px-4 pt-3.5 pb-2 text-sm leading-relaxed sm:px-5 [&_.editor-paragraph]:mb-1.5 [&_h3]:mt-0 [&_h3]:mb-2.5 [&_h3]:text-base [&_h3]:font-semibold [&_h3]:tracking-tight',
                      REDLINE
                    )}
                    variant="none"
                  />
                </EditorContainer>
                <ReviewDock
                  scoped={lastOutcome?.editedBlockIds.length ?? 0}
                  untouched={lastOutcome?.untouchedSections ?? 0}
                />
              </div>
            </MessageContent>
          </Message>

          {turns.map((turn) => (
            <SteerTurn key={turn.id} turn={turn} />
          ))}

          {busy && (
            <Marker data-slot="ink-steer-thinking">
              <MarkerIcon>
                <Loader2Icon className="animate-spin" />
              </MarkerIcon>
              <MarkerContent>
                Reading {targets.length || 'your'} inked{' '}
                {targets.length === 1 ? 'target' : 'targets'}…
              </MarkerContent>
            </Marker>
          )}
        </div>
      </div>

      <form
        className="shrink-0 border-t bg-background/95 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur-xs"
        onSubmit={(event) => {
          event.preventDefault();
          void steer();
        }}
      >
        <div className="mx-auto flex max-w-2xl flex-col gap-1.5 px-3 sm:px-5">
          {failure && (
            <p className="text-xs text-destructive" role="status">
              {failure}
            </p>
          )}
          {targets.length > 0 && (
            <div
              className="flex items-center gap-1.5"
              data-slot="ink-steer-targets"
            >
              <div className="scrollbar-hide flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
                {targets.map((target) => (
                  <TargetChip
                    key={target.label}
                    target={target}
                    onClear={() => clearMarks(target.markIds)}
                  />
                ))}
              </div>
              <button
                className="shrink-0 text-xs whitespace-nowrap text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                type="button"
                onClick={() =>
                  clearMarks(targets.flatMap((target) => target.markIds))
                }
              >
                Clear ink
              </button>
            </div>
          )}
          <InputGroup className="h-auto items-end rounded-xl">
            <PromptEditor
              aria-label="Steer note"
              className="max-h-24 min-h-10 overflow-y-auto py-2.5 pr-2 pl-3 text-sm pointer-coarse:text-base"
              placeholder={
                targets.length > 0
                  ? 'Add a steer note, or tap Steer...'
                  : 'Draw on the plan or type a steer note...'
              }
              value={note}
              onChange={setNote}
            />
            <InputGroupAddon
              align="inline-end"
              className="self-end py-1.5 pr-1.5"
            >
              <InputGroupButton
                className="h-7 gap-1 rounded-full px-3"
                data-slot="ink-steer-submit"
                disabled={!canSteer}
                size="sm"
                type="submit"
                variant="default"
              >
                Steer
                <ArrowUpIcon className="size-3.5" />
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </div>
      </form>
    </div>
  );
}

/**
 * AI chat whose response is a live Plate document: draw on it with the red
 * pen, then send. The next turn rewrites only what the ink marked, as tracked
 * word-level diffs plus a pending card proposal.
 */
export function InkSteerChatWorkspace({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: createInitialInkSteerPlanValue(),
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...SuggestionKit,
      ...InkSteerChatKit,
    ],
    userId: 'you',
  });
  const [byok, setByok] = React.useState(DEFAULT_BYOK);
  const byokValue = React.useMemo(() => ({ byok, setByok }), [byok]);

  return (
    <UserDirectoryProvider
      initialUsers={{
        ai: { id: 'ai', name: 'Plate AI' },
        you: { id: 'you', name: 'You' },
      }}
    >
      <EditorRoot authored={{ intent: 'edit' }} editor={editor}>
        <InkSteerByokContext.Provider value={byokValue}>
          <InkSteerChat onReset={onReset} />
        </InkSteerByokContext.Provider>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}
