'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  CalendarIcon,
  ChartColumnIcon,
  CheckIcon,
  ChevronDownIcon,
  Loader2Icon,
  LockIcon,
  PlayIcon,
  RotateCcwIcon,
  SparklesIcon,
  TableIcon,
} from 'lucide-react';
import type { Editor as PlateEditor } from 'platejs';
import {
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
} from '@/components/ui/input-group';
import { Label } from '@/components/ui/label';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { Bubble, BubbleContent } from '@/registry/components/editor/bubble';
import {
  advanceChatTrace,
  applyChatLedgerEdit,
  CHAT_MORPH_AUDIT_PROMPT,
  CHAT_MORPH_QUICK_PROMPTS,
  type ChatLedgerArtifact,
  type ChatLedgerEditIntent,
  type ChatMorphTurn,
  type ChatMorphView,
  type ChatTableByokConfig,
  type ChatTraceSummary,
  createSeededChatMorphTurn,
  describeChatLedgerEdit,
  planChatMorphPrompt,
  readLedgerHeadlineTotal,
  requestByokChatTable,
  startChatMorphTurn,
  withChatLedgerSpec,
} from '@/registry/components/editor/chat-table-morph-engine';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { Message, MessageContent } from '@/registry/components/editor/message';
import { PromptEditor } from '@/registry/components/editor/prompt-editor';
import { LedgerTableKit } from '@/registry/components/editor/records';
import {
  RecordsChartView,
  RecordsTimelineView,
} from '@/registry/components/editor/records-dataviz';
import {
  type BasesEvaluatedRow,
  evaluateLedgerTable,
  ledgerEvaluationToRecords,
} from '@/registry/components/editor/records-engine';

// Replays run the recorded tool durations at 70% so the full trace and table
// drop land in about two seconds.
const REPLAY_PACE = 0.7;

const VIEWS = [
  ['table', 'Table', <TableIcon key="table" className="size-3" />],
  ['timeline', 'Timeline', <CalendarIcon key="timeline" className="size-3" />],
  ['chart', 'Chart', <ChartColumnIcon key="chart" className="size-3" />],
] as const;

// The card header owns the view switch, so the ledger's own views panel hides.
// TableElement's tall gutter makes room for document-scale hover controls;
// inside a chat card it pushed the Chart and Timeline below the fold.
const ARTIFACT_TABLE = cn(
  'px-3 py-1.5 text-xs sm:px-3.5 [&_[data-ledger-views]]:hidden [&_table]:my-0',
  '[&_[data-table-layout]]:pt-0.5! [&_[data-table-layout]]:pb-1! [&_[data-table-layout]]:pe-2!',
  '[&_tr]:h-8 [&_td]:align-middle [&_td_p]:m-0 [&_th]:text-left [&_th]:font-medium [&_th_p]:m-0',
  '[&_:is(td,th)[data-editor-node-key]>div]:px-2! [&_:is(td,th)[data-editor-node-key]>div]:py-1!',
  // Labels may wrap; headers, dates, numbers and formulas stay on one line.
  '[&_th]:whitespace-nowrap [&_tr>[data-editor-node-key]~[data-editor-node-key]]:whitespace-nowrap',
  '[&_td:has([data-ledger-result])>div]:flex [&_td:has([data-ledger-result])>div]:items-center [&_td:has([data-ledger-result])>div]:justify-between [&_td:has([data-ledger-result])>div]:gap-1.5',
  '[&_[data-ledger-result]]:mt-0! [&_[data-ledger-result]]:shrink-0 [&_[data-ledger-result]]:py-0',
  '[&_[data-ledger-summary-row]_td]:py-1!'
);

// The live table sits right above the projection, so the chart's fallback
// data table is redundant here.
const ARTIFACT_VIEW = cn(
  '[&_[data-records-chart]_details]:hidden [&_[data-records-chart]_svg]:max-h-[168px]',
  '[&_[data-records-chart]>div:first-child]:py-1.5! [&_[data-records-timeline]>div:first-child]:py-1.5!'
);

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });

type ChatTableByokState = ChatTableByokConfig & Readonly<{ enabled: boolean }>;

const DEFAULT_BYOK: ChatTableByokState = {
  apiKey: '',
  enabled: false,
  endpoint: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
};

/**
 * Sparkles button and popover for an optional OpenAI-compatible endpoint. Off
 * by default: offline ledgers answer every prompt, and a model reply passes the
 * same table validator.
 */
export function ChatTableMorphByokPopover({
  byok,
  onChange,
}: {
  byok: ChatTableByokState;
  onChange: (patch: Partial<ChatTableByokState>) => void;
}) {
  const id = React.useId();

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          aria-label="Model settings"
          className={cn(
            'relative size-7 rounded-full text-muted-foreground',
            byok.enabled && 'text-violet-700 dark:text-violet-300'
          )}
          data-slot="chat-table-morph-byok-trigger"
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          <SparklesIcon className="size-3.5" />
          {byok.enabled && (
            <span className="absolute top-1 right-1 size-1.5 rounded-full bg-violet-500" />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-3 p-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-0.5">
            <p className="text-sm font-medium">Bring your own model</p>
            <p className="text-xs text-muted-foreground">
              Off: offline ledgers answer. Model tables pass the same validator
              and formulas still run locally.
            </p>
          </div>
          <Switch
            aria-label="Use your model"
            checked={byok.enabled}
            onCheckedChange={(enabled) => onChange({ enabled })}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs" htmlFor={`${id}-endpoint`}>
            Endpoint
          </Label>
          <Input
            className="h-8 text-xs"
            id={`${id}-endpoint`}
            value={byok.endpoint}
            onChange={(event) => onChange({ endpoint: event.target.value })}
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <Label className="text-xs" htmlFor={`${id}-model`}>
              Model
            </Label>
            <Input
              className="h-8 text-xs"
              id={`${id}-model`}
              value={byok.model}
              onChange={(event) => onChange({ model: event.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs" htmlFor={`${id}-key`}>
              API key
            </Label>
            <Input
              autoComplete="off"
              className="h-8 text-xs"
              id={`${id}-key`}
              placeholder="sk-…"
              type="password"
              value={byok.apiKey}
              onChange={(event) => onChange({ apiKey: event.target.value })}
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          The key stays in this tab and is sent only to your endpoint.
        </p>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Inline trace pill for one assistant turn: a live step ticker while it
 * streams, then `Thought 3s · 2 tools` that expands into the tool steps.
 */
export function ChatTableMorphTracePill({
  trace,
}: {
  trace: ChatTraceSummary;
}) {
  const [open, setOpen] = React.useState(false);
  const index = trace.streamingStepIndex;
  const running = index === null ? null : trace.steps[index];
  const shown = index === null ? trace.steps : trace.steps.slice(0, index + 1);
  const tools = trace.steps.length;

  return (
    <>
      <button
        aria-expanded={open}
        className="inline-flex h-6 items-center gap-1.5 rounded-full border bg-background px-2 text-xs font-medium text-muted-foreground shadow-xs transition-colors hover:text-foreground"
        data-slot="chat-table-morph-trace"
        data-state={running ? 'streaming' : 'settled'}
        type="button"
        onClick={() => setOpen(!open)}
      >
        {running ? (
          <>
            <Loader2Icon className="size-3 animate-spin" />
            <span>
              Thinking ·{' '}
              <span className="text-foreground">{running.label}</span>…
            </span>
          </>
        ) : (
          <>
            <CheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" />
            <span className="tabular-nums">
              Thought {trace.thoughtSeconds}s · {tools}{' '}
              {tools === 1 ? 'tool' : 'tools'}
            </span>
          </>
        )}
        <ChevronDownIcon
          className={cn('size-3 transition-transform', open && 'rotate-180')}
        />
      </button>
      {open && (
        <ol
          className="basis-full animate-in space-y-0.5 rounded-xl border bg-muted/30 p-1 text-xs fade-in-0 slide-in-from-top-1"
          data-slot="chat-table-morph-steps"
        >
          {shown.map((step) => (
            <li key={step.id} className="flex items-start gap-2 px-2 py-1.5">
              {step.status === 'running' ? (
                <Loader2Icon className="mt-0.5 size-3 shrink-0 animate-spin text-muted-foreground" />
              ) : (
                <CheckIcon className="mt-0.5 size-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
              )}
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-foreground">
                    {step.label}
                  </span>
                  <code className="font-mono text-xs text-muted-foreground">
                    {step.tool}
                  </code>
                  <span className="ms-auto font-mono text-xs text-muted-foreground tabular-nums">
                    {(step.durationMs / 1000).toFixed(1)}s
                  </span>
                </div>
                <p className="text-muted-foreground">{step.summary}</p>
                {step.aclNote && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-300/70 bg-amber-50 px-1.5 py-px text-xs font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
                    <LockIcon className="size-2.5" />
                    {step.aclNote}
                  </span>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

function TotalPill({ total }: { total: string }) {
  const [flash, setFlash] = React.useState(false);
  const previous = React.useRef(total);

  React.useEffect(() => {
    if (previous.current === total) return undefined;
    previous.current = total;
    setFlash(true);

    const timer = window.setTimeout(() => setFlash(false), 900);

    return () => window.clearTimeout(timer);
  }, [total]);

  return (
    <span
      className={cn(
        'shrink-0 rounded-full border px-2 py-px text-xs font-semibold tabular-nums ring-0 ring-emerald-500/40 transition-[box-shadow,color,background-color] duration-500',
        flash &&
          'bg-emerald-500/10 text-emerald-700 ring-4 dark:text-emerald-300'
      )}
      data-slot="chat-table-morph-total"
    >
      {total}
    </span>
  );
}

function ArtifactCard({ artifact }: { artifact: ChatLedgerArtifact }) {
  const editor = useEditor();
  const [view, setView] = React.useState<ChatMorphView>(artifact.defaultView);
  const [switched, setSwitched] = React.useState(false);
  const viewRef = React.useRef<HTMLDivElement>(null);
  const evaluation = useEditorSelector(
    (current) => {
      const entry = current.read.nodes.byId(artifact.tableId);

      return entry ? evaluateLedgerTable(entry.node) : null;
    },
    { dependsOn: ['text', 'structure', 'properties'] }
  );
  const projected = React.useMemo(
    () => (evaluation ? ledgerEvaluationToRecords(evaluation) : null),
    [evaluation]
  );
  const rows = React.useMemo<readonly BasesEvaluatedRow[]>(
    () =>
      projected?.records.map((record) => ({
        file: record.file,
        formulas: {},
        id: record.id,
        values: record.properties,
      })) ?? [],
    [projected]
  );

  React.useEffect(() => {
    if (!switched || view === 'table') return;
    viewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [switched, view]);

  const selectView = (value: ChatMorphView) => {
    // A live cell selection keeps the table toolbar floating over the card
    // header after the switch.
    editor.update.selection.set(null);
    setSwitched(true);
    setView(value);
  };

  return (
    <div
      className="overflow-hidden rounded-2xl border bg-card shadow-xs"
      data-slot="chat-table-morph-artifact"
      data-view={view}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/25 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <TableIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate text-sm font-semibold tracking-tight">
            {artifact.title}
          </span>
          {evaluation && (
            <>
              <TotalPill
                total={readLedgerHeadlineTotal(
                  evaluation,
                  artifact.currencyPrefix
                )}
              />
              <span className="hidden rounded-full bg-muted px-1.5 py-px font-mono text-xs text-muted-foreground min-[480px]:inline">
                {evaluation.formulaCount} fx
              </span>
            </>
          )}
        </div>
        <div
          aria-label="Artifact view"
          className="inline-flex shrink-0 rounded-full border bg-muted/60 p-0.5"
          role="group"
        >
          {VIEWS.map(([value, label, icon]) => (
            <button
              key={value}
              aria-pressed={view === value}
              className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
              data-view-option={value}
              disabled={value === 'timeline' && !artifact.timelineConfig}
              type="button"
              onClick={() => selectView(value)}
            >
              {icon}
              {label}
            </button>
          ))}
        </div>
      </div>

      <EditorContainer className="overflow-visible">
        <Editor
          aria-label={artifact.title}
          className={ARTIFACT_TABLE}
          variant="none"
        />
      </EditorContainer>

      {view !== 'table' && projected && rows.length > 0 && (
        <div
          key={view}
          ref={viewRef}
          className={cn(
            'animate-in scroll-mb-2 border-t fade-in-0 [animation-duration:300ms] slide-in-from-top-1',
            ARTIFACT_VIEW
          )}
          data-slot="chat-table-morph-view"
        >
          {view === 'chart' ? (
            <RecordsChartView
              columnLabels={projected.columnLabels}
              config={artifact.chartConfig}
              rows={rows}
            />
          ) : (
            <RecordsTimelineView config={artifact.timelineConfig} rows={rows} />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Live calculated table an assistant turn drops into chat. Edits recalculate
 * its formulas, SUM footer, header total and the Timeline or Chart morph in
 * the same frame.
 */
export function ChatTableMorphArtifact({
  artifact,
  onEditor,
}: {
  artifact: ChatLedgerArtifact;
  onEditor?: (id: string, editor: PlateEditor | null) => void;
}) {
  const editor = useCreateEditor({
    initialValue: artifact.document,
    plugins: [...BasicBlocksKit, ...LedgerTableKit],
  });

  React.useEffect(() => {
    onEditor?.(artifact.id, editor);

    return () => onEditor?.(artifact.id, null);
  }, [artifact.id, editor, onEditor]);

  return (
    <EditorRoot editor={editor}>
      <ArtifactCard artifact={artifact} />
    </EditorRoot>
  );
}

function ChatTurn({
  onEditor,
  turn,
}: {
  turn: ChatMorphTurn;
  onEditor: (id: string, editor: PlateEditor | null) => void;
}) {
  const settled = turn.trace.streamingStepIndex === null;

  return (
    <>
      <Message align="end">
        <MessageContent className="items-end">
          <Bubble align="end" variant="secondary">
            <BubbleContent className="text-sm">{turn.prompt}</BubbleContent>
          </Bubble>
        </MessageContent>
      </Message>
      <Message>
        <MessageContent className="w-full gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <span className="grid size-4 place-items-center rounded-full bg-foreground text-background">
                <SparklesIcon className="size-2.5" />
              </span>
              Plate AI
            </span>
            <ChatTableMorphTracePill trace={turn.trace} />
          </div>
          {settled && turn.intro && (
            <p className="animate-in text-sm leading-relaxed fade-in-0 [animation-duration:300ms]">
              {turn.intro}
            </p>
          )}
          {settled && turn.kind === 'artifact' && (
            <div className="animate-in fade-in-0 [animation-duration:500ms] slide-in-from-bottom-2">
              <ChatTableMorphArtifact
                artifact={turn.artifact}
                onEditor={onEditor}
              />
            </div>
          )}
        </MessageContent>
      </Message>
    </>
  );
}

/**
 * AI chat whose answers are live calculated tables: each turn streams a tool
 * trace, drops an editable ledger, and morphs it into a Timeline or Chart that
 * recalculates on every cell edit. Follow-ups like "bump agent composer to 6
 * weeks" rewrite the earlier table in place.
 */
export function ChatTableMorphWorkspace({ onReset }: { onReset: () => void }) {
  const [turns, setTurns] = React.useState<ChatMorphTurn[]>(() => [
    createSeededChatMorphTurn(),
  ]);
  const [prompt, setPrompt] = React.useState('');
  const [failure, setFailure] = React.useState<string | null>(null);
  const [byok, setByok] = React.useState(DEFAULT_BYOK);
  const editors = React.useRef(new Map<string, PlateEditor>());
  const runRef = React.useRef(0);
  const nextTurnRef = React.useRef(2);
  const streamRef = React.useRef<HTMLDivElement>(null);
  const busy = turns.some((turn) => turn.trace.streamingStepIndex !== null);
  const settledCount = turns.length - (busy ? 1 : 0);

  React.useEffect(() => {
    const runs = runRef;

    return () => {
      runs.current += 1;
    };
  }, []);

  React.useEffect(() => {
    if (turns.length < 2 && settledCount === turns.length) return;
    streamRef.current?.lastElementChild?.scrollIntoView({
      behavior: 'smooth',
      block: 'nearest',
    });
  }, [settledCount, turns.length]);

  const registerEditor = React.useCallback(
    (id: string, editor: PlateEditor | null) => {
      if (editor) editors.current.set(id, editor);
      else editors.current.delete(id);
    },
    []
  );

  const applyEdit = (edit: ChatLedgerEditIntent) => {
    for (const candidate of [...turns].reverse()) {
      const editor =
        candidate.kind === 'artifact'
          ? editors.current.get(candidate.artifact.id)
          : undefined;
      const result =
        editor && candidate.kind === 'artifact'
          ? applyChatLedgerEdit(editor, candidate.artifact, edit)
          : null;

      if (result) return result;
    }

    return null;
  };

  const stream = async (text: string, replay: boolean) => {
    runRef.current += 1;

    const run = runRef.current;
    const intent = planChatMorphPrompt(text);
    const useModel =
      intent.kind === 'artifact' && byok.enabled && byok.apiKey.trim() !== '';
    const model = useModel
      ? requestByokChatTable(byok, text).then(
          (spec) => ({
            error: spec
              ? null
              : 'The model reply was not a valid table. Used the offline table instead.',
            spec,
          }),
          (error: unknown) => ({
            error: `${error instanceof Error ? error.message : 'Model request failed'}. Used the offline table instead.`,
            spec: null,
          })
        )
      : null;
    const first = startChatMorphTurn(
      `turn-${nextTurnRef.current}`,
      text,
      intent
    );
    let turn = first;

    nextTurnRef.current += 1;
    setFailure(null);
    setTurns((current) => (replay ? [first] : [...current, first]));

    for (
      let index = turn.trace.streamingStepIndex;
      index !== null;
      index = turn.trace.streamingStepIndex
    ) {
      const last = index === turn.trace.steps.length - 1;

      await wait((turn.trace.steps[index]?.durationMs ?? 0) * REPLAY_PACE);

      const reply = last && model ? await model : null;

      if (runRef.current !== run) return;
      if (reply?.spec) turn = withChatLedgerSpec(turn, reply.spec);
      if (reply?.error) setFailure(reply.error);
      if (last && turn.kind === 'edit') {
        turn = {
          ...turn,
          intro: describeChatLedgerEdit(applyEdit(turn.edit), turn.edit),
        };
      }
      turn = { ...turn, trace: advanceChatTrace(turn.trace) };

      const settled = turn;

      setTurns((current) =>
        current.map((item) => (item.id === settled.id ? settled : item))
      );
    }
  };

  const send = (text: string) => {
    if (busy || !text.trim()) return;
    setPrompt('');
    void stream(text.trim(), false);
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-background"
      data-slot="chat-table-morph"
    >
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-3 backdrop-blur-xs sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-semibold tracking-tight">
            Chat Table Morph
          </span>
          <span className="hidden items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-px text-xs font-medium text-emerald-700 min-[420px]:inline-flex dark:text-emerald-300">
            <span className="size-1.5 rounded-full bg-emerald-500" />
            Live Ledger
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            className="h-7 gap-1.5 rounded-full px-3 text-xs"
            data-slot="chat-table-morph-run"
            size="sm"
            type="button"
            onClick={() => void stream(CHAT_MORPH_AUDIT_PROMPT, true)}
          >
            <PlayIcon className="size-3" />
            Run audit
          </Button>
          <ChatTableMorphByokPopover
            byok={byok}
            onChange={(patch) =>
              setByok((current) => ({ ...current, ...patch }))
            }
          />
          <Button
            aria-label="Reset conversation"
            className="size-7 rounded-full text-muted-foreground"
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
          className="mx-auto flex max-w-3xl flex-col gap-3 px-3 py-2.5 sm:px-5"
          ref={streamRef}
        >
          {turns.map((turn) => (
            <ChatTurn key={turn.id} turn={turn} onEditor={registerEditor} />
          ))}
        </div>
      </div>

      <form
        className="shrink-0 border-t bg-background/95 px-3 py-2 backdrop-blur-xs sm:px-5"
        onSubmit={(event) => {
          event.preventDefault();
          send(prompt);
        }}
      >
        <div className="mx-auto flex max-w-3xl flex-col gap-2">
          {failure && (
            <p className="text-xs text-destructive" role="status">
              {failure}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            {CHAT_MORPH_QUICK_PROMPTS.map((quick) => (
              <button
                key={quick.prompt}
                className="inline-flex h-7 items-center rounded-full border bg-background px-3 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                data-slot="chat-table-morph-quick-prompt"
                disabled={busy}
                type="button"
                onClick={() => send(quick.prompt)}
              >
                {quick.label}
              </button>
            ))}
          </div>
          {/* PromptEditor's min height overflows InputGroup's fixed h-9 and
              clips the placeholder, so the group grows with the editor. */}
          <InputGroup className="h-auto">
            <PromptEditor
              aria-label="Message"
              className="max-h-24 min-h-10 overflow-y-auto px-3 py-2.5 text-sm"
              placeholder="Ask for a table, or change a cell…"
              value={prompt}
              onChange={setPrompt}
            />
            <InputGroupAddon align="inline-end">
              <InputGroupButton
                aria-label="Send"
                className="rounded-full"
                data-slot="chat-table-morph-submit"
                disabled={busy || !prompt.trim()}
                size="icon-sm"
                type="submit"
                variant="default"
              >
                <ArrowUpIcon className="size-3.5" />
              </InputGroupButton>
            </InputGroupAddon>
          </InputGroup>
        </div>
      </form>
    </div>
  );
}
