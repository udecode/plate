'use client';

import {
  ArrowUpIcon,
  CheckIcon,
  EraserIcon,
  Loader2Icon,
  MessageSquareIcon,
  MousePointer2Icon,
  PenToolIcon,
  RotateCcwIcon,
  Undo2Icon,
} from 'lucide-react';
import { type Editor, historyOf } from 'platejs';
import { inkRemove } from 'platejs/labs/ink';
import {
  InkPlugin,
  inkSetDigitizedMode,
  inkSetFingerDraws,
  inkSetTool,
} from 'platejs/labs/ink/react';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
  useViewStore,
} from 'platejs/react';
import * as React from 'react';

import { InputGroup, InputGroupButton } from '@/components/ui/input-group';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { Bubble, BubbleContent } from '@/registry/components/editor/bubble';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { PromptEditor } from '@/registry/components/editor/prompt-editor';
import { SuggestionKit } from '@/registry/components/editor/suggestion';

import { plural } from '../preview-utils';
import { InkSteerChatKit } from './ink-steer-chat-card';
import {
  applyScopedInkSteer,
  commentTarget,
  countPendingSteer,
  createInitialInkSteerPlanValue,
  decideSteer,
  INK_STEER_PRESETS,
  type InkSteerSectionKey,
} from './ink-steer-chat-model';
import {
  blockElement,
  type CanvasMode,
  InkSteerResponse,
  type InkSteerTurn,
  SteerTurn,
  TargetChip,
} from './ink-steer-chat-stream';
import {
  classifyInkSteerMarks,
  seedSteerMarkup,
  STEER_ERASER,
  STEER_PEN,
} from './ink-steer-chat-strokes';

const DEFAULT_STEER_NOTE =
  'Single-region for launch; make this card self-serve, annual.';
const ICON_BTN =
  'extend-touch-target grid size-7 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40';
const MODES = [
  [MousePointer2Icon, 'select', 'Select', 'ink-steer-select'],
  [PenToolIcon, 'draw', 'Draw', 'ink-steer-pen'],
  [MessageSquareIcon, 'comment', 'Comment', 'ink-steer-comment'],
] as const;
const MODE_ACTION: Readonly<Record<CanvasMode, string>> = {
  comment: 'Click a section',
  draw: 'Draw on the plan',
  select: 'Switch to Draw',
};

const readUndoIds = (editor: Editor): readonly string[] => {
  const saved = historyOf(editor)?.save();
  if (!saved) return [];
  const parsed = JSON.parse(saved) as {
    undo?: ReadonlyArray<Readonly<{ id: string }>>;
  };
  return (parsed.undo ?? []).map((entry) => entry.id);
};

function InkSteerChat({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const { canUndo } = useEditorHistory({ editor });
  const tool = useViewStore(InkPlugin, (state) => state.tool);

  const scrollRef = React.useRef<HTMLDivElement>(null);
  const responseRef = React.useRef<HTMLDivElement>(null);
  const composerRef = React.useRef<HTMLFormElement>(null);

  const [commenting, setCommenting] = React.useState(false);
  const [turns, setTurns] = React.useState<InkSteerTurn[]>([]);
  const [comments, setComments] = React.useState<InkSteerSectionKey[]>([]);
  const [note, setNote] = React.useState(DEFAULT_STEER_NOTE);
  const [busy, setBusy] = React.useState(false);

  const inkTargets = useEditorSelector(classifyInkSteerMarks, {
    equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  const pendingCount = useEditorSelector(countPendingSteer);
  const undoIds = useEditorSelector(readUndoIds, {
    equalityFn: (a, b) => a.join(',') === b.join(','),
  });

  const mode: CanvasMode = tool ? 'draw' : commenting ? 'comment' : 'select';
  const erasing = tool?.type === 'erase';
  const targets = [
    ...inkTargets,
    ...comments
      .filter((section) => inkTargets.every((ink) => ink.section !== section))
      .map(commentTarget),
  ];
  const canSteer = targets.length > 0 || note.trim() !== '';
  const lastOutcome = turns.at(-1)?.outcome;
  const SubmitIcon = busy ? Loader2Icon : ArrowUpIcon;

  React.useEffect(() => {
    inkSetTool(editor, STEER_PEN);
    inkSetFingerDraws(editor, true);
    inkSetDigitizedMode(editor, 'hide');
    const seed = () => {
      if (!seedSteerMarkup(editor)) frame = requestAnimationFrame(seed);
    };
    let frame = requestAnimationFrame(seed);

    return () => cancelAnimationFrame(frame);
  }, [editor]);

  // Keeps the last line in view when the composer or review bar grows.
  React.useEffect(() => {
    let height = 0;
    const observer = new ResizeObserver(([{ target }]) => {
      const lost = height - target.clientHeight;

      height -= lost;
      const below = target.scrollHeight - height - target.scrollTop;

      if (lost > 0 && below <= lost + 32) target.scrollTop += lost;
    });

    if (scrollRef.current) observer.observe(scrollRef.current);

    return () => observer.disconnect();
  }, []);

  const setMode = (next: CanvasMode) => {
    setCommenting(next === 'comment');
    inkSetTool(editor, next === 'draw' ? STEER_PEN : null);
  };

  const clearTargets = (cleared: typeof targets) => {
    const markIds = cleared.flatMap((target) => target.markIds);
    const sections = new Set(cleared.map((target) => target.section));

    if (markIds.length > 0) {
      editor.update((tx) => {
        inkRemove(tx, markIds);
      });
    }
    setComments((current) => current.filter((it) => !sections.has(it)));
    if (cleared.length === targets.length && note === DEFAULT_STEER_NOTE) {
      setNote('');
    }
  };

  // Scrolls to a changed block, or keeps the confirmation receipt in view after accept/reject.
  const reveal = (blockId?: string, focus: 'edit' | 'result' = 'edit') =>
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const [scroller, response] = [scrollRef.current, responseRef.current];
        if (!scroller || !response) return;
        const tail = scroller.firstElementChild?.lastElementChild ?? response;
        const scrollerRect = scroller.getBoundingClientRect();
        const topEdge = scrollerRect.top + 12;
        const bottomEdge = scrollerRect.bottom - 16;

        if (focus === 'result') {
          const anchor = (blockId && blockElement(editor, blockId)) || response;
          const fullFits =
            tail.getBoundingClientRect().bottom -
              response.getBoundingClientRect().top <=
            scroller.clientHeight - 28;
          const anchorFits =
            tail.getBoundingClientRect().bottom -
              anchor.getBoundingClientRect().top <=
            scroller.clientHeight - 28;
          const top = fullFits
            ? response.getBoundingClientRect().top - topEdge
            : anchorFits
              ? anchor.getBoundingClientRect().top - topEdge
              : tail.getBoundingClientRect().bottom - bottomEdge;

          scroller.scrollBy({ behavior: 'smooth', top });
          return;
        }

        const fits = response.offsetHeight <= scroller.clientHeight - 24;
        const element =
          blockId && (fits ? response : blockElement(editor, blockId));
        const top = element
          ? element.getBoundingClientRect().top - topEdge
          : scroller.scrollHeight;

        scroller.scrollBy({ behavior: 'smooth', top });
      })
    );

  const steer = async (noteOverride?: string) => {
    const activeNote = (noteOverride ?? note).trim();
    if (busy || (targets.length === 0 && activeNote === '')) return;

    setBusy(true);
    setNote('');
    await new Promise((resolve) => {
      setTimeout(resolve, 420);
    });

    const outcome = applyScopedInkSteer(editor, targets, activeNote);
    const [firstEdit] = outcome.editedBlockIds;

    if (firstEdit) {
      inkSetDigitizedMode(editor, 'hide');
      setMode('select');
    }
    setTurns((current) => [
      ...current,
      {
        id: `turn-${current.length + 1}`,
        note: activeNote,
        outcome,
        targets,
        undoEntryId: readUndoIds(editor).at(-1),
      },
    ]);
    if (!outcome.scriptedFallback) setComments([]);
    setBusy(false);
    reveal(firstEdit);
  };

  const statusOf = ({ resolution, undoEntryId }: InkSteerTurn) =>
    resolution ??
    (undoIds.some((id) => id === undoEntryId) ? 'pending' : 'undone');

  const decideAll = (action: 'accept' | 'reject') => {
    decideSteer(editor, action);
    inkSetDigitizedMode(editor, action === 'accept' ? 'hide' : 'dim');
    setTurns((current) =>
      current.map((turn) =>
        turn.outcome.editedBlockIds.length > 0 && statusOf(turn) === 'pending'
          ? { ...turn, resolution: `${action}ed` }
          : turn
      )
    );
    reveal(lastOutcome?.editedBlockIds[0], 'result');
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-slot="ink-steer-chat"
    >
      <header className="grid h-11 shrink-0 grid-cols-[auto_1fr_auto] items-center gap-1.5 border-b bg-background/95 px-3 text-sm *:last:justify-self-end sm:grid-cols-[1fr_auto_1fr] sm:px-4">
        <div className="flex items-center gap-1.5">
          <h1 className="font-semibold max-sm:sr-only">Ink Steer Chat</h1>
          <span
            className="rounded-full border bg-muted/60 px-2 py-0.5 text-xs font-medium text-muted-foreground"
            data-slot="ink-steer-scripted-badge"
          >
            Scripted demo
          </span>
          <button
            aria-label="Undo"
            className={ICON_BTN}
            disabled={!canUndo}
            type="button"
            onClick={() => historyOf(editor)?.undo()}
          >
            <Undo2Icon className="size-3.5" />
          </button>
        </div>
        <div className="relative w-fit">
          <div
            aria-label="Canvas mode"
            className="inline-flex h-8 items-center rounded-full border bg-muted/60 p-0.5"
            data-slot="ink-steer-mode-pill"
            role="group"
          >
            {MODES.map(([Icon, id, label, slot]) => (
              <button
                key={id}
                aria-pressed={mode === id}
                className="inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
                data-slot={slot}
                type="button"
                onClick={() => setMode(id)}
              >
                <Icon className="size-3 in-data-[slot=ink-steer-pen]:text-red-600 max-sm:hidden dark:in-data-[slot=ink-steer-pen]:text-red-400" />
                {label}
              </button>
            ))}
          </div>
          {mode === 'draw' && (
            <button
              aria-label="Eraser"
              aria-pressed={erasing}
              className="absolute inset-y-0 left-full ms-1.5 grid size-8 place-items-center rounded-full border bg-muted/60 text-muted-foreground hover:text-foreground aria-pressed:border-foreground/20 aria-pressed:bg-foreground aria-pressed:text-background"
              data-slot="ink-steer-eraser"
              type="button"
              onClick={() =>
                inkSetTool(editor, erasing ? STEER_PEN : STEER_ERASER)
              }
            >
              <EraserIcon className="size-3.5" />
            </button>
          )}
        </div>
        <button
          aria-label="Reset conversation"
          className={ICON_BTN}
          type="button"
          onClick={onReset}
        >
          <RotateCcwIcon className="size-3.5" />
        </button>
      </header>

      <div
        className="min-h-0 flex-1 scroll-fade-b overflow-x-hidden overflow-y-auto overscroll-contain [--scroll-fade-size:--spacing(6)]"
        ref={scrollRef}
      >
        <div className="mx-auto flex max-w-3xl flex-col gap-3 px-3 pt-3 pb-7 sm:px-5">
          <Bubble align="end" variant="secondary">
            <BubbleContent>
              Draft the Q2 self-serve billing launch plan with an inline upgrade
              card.
            </BubbleContent>
          </Bubble>
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <PlateAiIcon className="size-4 shrink-0 text-foreground" />
              <span className="font-medium">Scripted demo</span>
              {turns.length === 0 && (
                <span data-slot="ink-steer-hint">
                  · {MODE_ACTION[mode]} or tap Steer
                </span>
              )}
            </div>
            <InkSteerResponse
              commented={comments}
              mode={mode}
              ref={responseRef}
              onComment={(section) => {
                setComments((current) => [...new Set([...current, section])]);
                composerRef.current
                  ?.querySelector<HTMLElement>('[contenteditable="true"]')
                  ?.focus({ preventScroll: true });
              }}
            />
          </div>
          {turns.map((turn) => (
            <SteerTurn key={turn.id} status={statusOf(turn)} turn={turn} />
          ))}
        </div>
      </div>

      <form
        className="shrink-0 border-t bg-background/95 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
        ref={composerRef}
        onSubmit={(event) => {
          event.preventDefault();
          void steer();
        }}
      >
        <div className="mx-auto flex max-w-3xl flex-col gap-1.5 px-3 sm:px-5">
          {lastOutcome && pendingCount > 0 && (
            <div
              className="flex items-center gap-1 text-xs"
              data-slot="ink-steer-review"
            >
              <p className="me-auto text-muted-foreground tabular-nums">
                <span className="font-medium text-foreground">
                  {plural(lastOutcome.editedBlockIds.length, 'scoped edit')}
                </span>
                <span className="max-sm:hidden">
                  {` · ${plural(lastOutcome.untouchedSections, 'section')} untouched`}
                </span>
              </p>
              <button
                className="h-7 rounded-full px-3 font-medium text-muted-foreground hover:bg-muted"
                type="button"
                onClick={() => decideAll('reject')}
              >
                Reject all
              </button>
              <button
                className="inline-flex h-7 items-center gap-1 rounded-full bg-primary px-3 font-medium text-primary-foreground"
                data-slot="ink-steer-accept-all"
                type="button"
                onClick={() => decideAll('accept')}
              >
                <CheckIcon className="size-3.5" /> Accept all
              </button>
            </div>
          )}
          {targets.length > 0 && (
            <div
              className="flex items-start gap-1.5"
              data-slot="ink-steer-targets"
            >
              <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                {targets.map((target) => (
                  <TargetChip
                    key={target.label}
                    target={target}
                    onClear={() => clearTargets([target])}
                  />
                ))}
              </div>
              <button
                aria-label="Clear targets"
                className="h-6 shrink-0 text-xs text-muted-foreground hover:text-foreground hover:underline"
                type="button"
                onClick={() => clearTargets(targets)}
              >
                Clear{inkTargets.length > 0 && ' ink'}
              </button>
            </div>
          )}
          <div
            className="flex flex-wrap items-center gap-1.5"
            data-slot="ink-steer-presets"
          >
            {INK_STEER_PRESETS.map((preset) => (
              <button
                key={preset.label}
                className="inline-flex h-6 items-center rounded-full border bg-background px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                data-slot="ink-steer-preset"
                disabled={busy}
                title={preset.note}
                type="button"
                onClick={() => {
                  if (targets.length > 0) void steer(preset.note);
                  else setNote(preset.note);
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <InputGroup className="h-auto items-center rounded-xl">
            <PromptEditor
              aria-label="Steer note"
              className="max-h-24 min-h-10 overflow-y-auto py-2.5 pr-2 pl-3 text-sm pointer-coarse:text-base"
              placeholder={
                targets.length > 0
                  ? 'Add a steer note, or tap Steer...'
                  : `${MODE_ACTION[mode]} or type a note...`
              }
              value={note}
              onChange={setNote}
            />
            <InputGroupButton
              className="me-2 h-7 gap-1 rounded-full px-3"
              data-slot="ink-steer-submit"
              disabled={busy || !canSteer}
              size="sm"
              type="submit"
              variant={canSteer ? 'default' : 'ghost'}
            >
              Steer
              <SubmitIcon
                className="size-3.5 data-[slot=ink-steer-thinking]:animate-spin"
                data-slot={busy ? 'ink-steer-thinking' : undefined}
              />
            </InputGroupButton>
          </InputGroup>
        </div>
      </form>
    </div>
  );
}

export function InkSteerChatDemo() {
  const [run, reset] = React.useReducer((count: number) => count + 1, 0);
  const editor = useCreateEditor(
    {
      initialValue: createInitialInkSteerPlanValue(),
      plugins: [...BasicNodesKit, ...SuggestionKit, ...InkSteerChatKit],
      userId: 'you',
    },
    [run]
  );

  return (
    <div className="h-full overflow-hidden" data-slot="ink-steer-chat-demo">
      <EditorRoot key={run} editor={editor}>
        <InkSteerChat onReset={reset} />
      </EditorRoot>
    </div>
  );
}
