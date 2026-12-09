'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  ChartColumnIcon,
  ChevronRightIcon,
  Columns2Icon,
  FileTextIcon,
  Grid2X2Icon,
  Loader2Icon,
  MessageSquareTextIcon,
  PenLineIcon,
  PlusIcon,
  RotateCcwIcon,
  TableIcon,
  Trash2Icon,
  UnplugIcon,
  XIcon,
} from 'lucide-react';
import type { Value } from 'platejs';
import {
  classifyPromptChipKind,
  createPromptQueueState,
  type PromptQueueAction,
  type PromptQueueItem,
  type PromptSlotSpec,
  reducePromptQueue,
} from 'platejs/ai/prompt';
import {
  type AgentStarterAccessMode,
  type AgentStarterArtifactKind,
  type AgentStarterModelSpec,
  type AgentStarterThread,
  type AgentStarterWorkspaceAction,
  type AgentStarterWorkspaceState,
  reduceAgentStarterWorkspace,
  STARTER_SCHEMA_VERSION,
  type SnapshotOwnedArtifactRecord,
  type StarterBoardCard,
  type StarterBoardPayload,
  type StarterChatMessage,
  type StarterChatTurnRequest,
  type StarterInkPayload,
  type StarterInkStroke,
  type StarterQuestionnaireSubmission,
  type StarterTablePayload,
  type StarterTableRow,
  toAskUserToolOutput,
} from 'platejs/ai/starter';
import { AuthoredPlugin } from 'platejs/authored';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
} from '@/components/ui/input-group';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { Bubble, BubbleContent } from '@/registry/components/editor/bubble';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import {
  Marker,
  MarkerContent,
  MarkerIcon,
} from '@/registry/components/editor/marker';
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from '@/registry/components/editor/message-scroller';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  PromptCiteEmbed,
  PromptCiteReplyButton,
  PromptCiteSelectionPopover,
  scrollAndHighlightCite,
} from '@/registry/components/editor/prompt-cite';
import {
  PinnedSkillBar,
  PromptAttachmentStrip,
  PromptQueueRail,
  PromptSlotStrip,
  PromptStashDrawer,
  usePromptComposer,
} from '@/registry/components/editor/prompt-composer-bar';
import {
  type PromptContextSource,
  PromptEditor,
  type PromptEditorHandle,
  type PromptSkill,
} from '@/registry/components/editor/prompt-editor';
import {
  expandPromptCitations,
  parsePromptMessage,
  type PromptCite,
  stripPromptTokens,
} from '@/registry/components/editor/prompt-message';

import { AgentStarterQuestionnaireCard } from './agent-starter-questionnaire';

type OfflineReplyInput = {
  access: AgentStarterAccessMode;
  artifactTitle: string;
  modelLabel: string;
  refIds: readonly string[];
  skillIds: readonly string[];
  text: string;
};

type AgentReply = { text: string; traceSummary?: string };

const RUN_MS = 1100;
const STEER_READ_MS = 450;
const DOC_SAVE_MS = 700;

const ACCESS_MODES: ReadonlyArray<{
  hint: string;
  label: string;
  value: AgentStarterAccessMode;
}> = [
  { hint: 'Agent reads, never edits', label: 'Read', value: 'read' },
  { hint: 'Agent edits land as proposals', label: 'Propose', value: 'propose' },
  { hint: 'Agent edits apply directly', label: 'Direct', value: 'direct' },
];

const ARTIFACT_TABS: ReadonlyArray<{
  icon: React.ReactNode;
  kind: AgentStarterArtifactKind;
  label: string;
}> = [
  { icon: <FileTextIcon />, kind: 'doc', label: 'Docs' },
  { icon: <Grid2X2Icon />, kind: 'board', label: 'Board' },
  { icon: <PenLineIcon />, kind: 'ink', label: 'Ink' },
  { icon: <TableIcon />, kind: 'table', label: 'Table' },
];

const BOARD_COLORS = ['amber', 'blue', 'emerald', 'neutral', 'rose'] as const;

const CARD_TONES: Record<StarterBoardCard['color'], string> = {
  amber:
    'border-amber-300/70 bg-amber-50 dark:border-amber-400/25 dark:bg-amber-400/10',
  blue: 'border-sky-300/70 bg-sky-50 dark:border-sky-400/25 dark:bg-sky-400/10',
  emerald:
    'border-emerald-300/70 bg-emerald-50 dark:border-emerald-400/25 dark:bg-emerald-400/10',
  neutral: 'border-border bg-background dark:bg-muted/40',
  rose: 'border-rose-300/70 bg-rose-50 dark:border-rose-400/25 dark:bg-rose-400/10',
};

const STATUS_TONES: Record<StarterTableRow['status'], string> = {
  'At Risk':
    'bg-amber-500/10 text-amber-700 ring-amber-500/20 dark:text-amber-300',
  Done: 'bg-muted text-muted-foreground ring-border',
  'On Track':
    'bg-emerald-500/10 text-emerald-700 ring-emerald-500/20 dark:text-emerald-300',
};

const TABLE_STATUSES: ReadonlyArray<StarterTableRow['status']> = [
  'On Track',
  'At Risk',
  'Done',
];

const INK_VIEW = { height: 240, width: 400 };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseJson = (payload: string): unknown => {
  try {
    const value: unknown = JSON.parse(payload);

    return value;
  } catch {
    return null;
  }
};

const toNumber = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;

const toText = (value: unknown) => (typeof value === 'string' ? value : '');

const isDocValue = (value: unknown): value is Value =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((node) => isRecord(node) && Array.isArray(node.children));

const readDoc = (payload: string): Value => {
  const raw = parseJson(payload);

  return isDocValue(raw)
    ? raw
    : [{ children: [{ text: '' }], type: 'paragraph' }];
};

const readBoard = (payload: string): StarterBoardPayload => {
  const raw = parseJson(payload);

  if (!isRecord(raw) || !Array.isArray(raw.cards)) {
    return { cards: [], frameTitle: 'Board' };
  }

  return {
    cards: raw.cards.flatMap((card) => {
      if (!isRecord(card) || typeof card.id !== 'string') return [];

      return [
        {
          color: BOARD_COLORS.find((tone) => tone === card.color) ?? 'neutral',
          id: card.id,
          note: toText(card.note),
          title: toText(card.title),
          x: toNumber(card.x),
          y: toNumber(card.y),
        },
      ];
    }),
    frameTitle: toText(raw.frameTitle) || 'Board',
  };
};

const readInk = (payload: string): StarterInkPayload => {
  const raw = parseJson(payload);

  if (!isRecord(raw)) return { passage: '', strokes: [] };

  return {
    passage: toText(raw.passage),
    strokes: Array.isArray(raw.strokes)
      ? raw.strokes.flatMap((stroke) => {
          if (
            !isRecord(stroke) ||
            typeof stroke.id !== 'string' ||
            !Array.isArray(stroke.points)
          ) {
            return [];
          }

          return [
            {
              color: toText(stroke.color) || 'currentColor',
              id: stroke.id,
              ...(typeof stroke.label === 'string'
                ? { label: stroke.label }
                : {}),
              points: stroke.points.flatMap((point) =>
                isRecord(point)
                  ? [{ x: toNumber(point.x), y: toNumber(point.y) }]
                  : []
              ),
            },
          ];
        })
      : [],
  };
};

const readTable = (payload: string): StarterTablePayload => {
  const raw = parseJson(payload);

  if (!isRecord(raw) || !Array.isArray(raw.rows)) {
    return { rows: [], view: 'table' };
  }

  return {
    rows: raw.rows.flatMap((row) => {
      if (!isRecord(row) || typeof row.id !== 'string') return [];

      return [
        {
          id: row.id,
          metric: toText(row.metric),
          owner: toText(row.owner),
          q1: toNumber(row.q1),
          q2: toNumber(row.q2),
          status:
            TABLE_STATUSES.find((status) => status === row.status) ??
            'On Track',
        },
      ];
    }),
    view: raw.view === 'chart' ? 'chart' : 'table',
  };
};

const NUMBER_FORMAT = new Intl.NumberFormat('en-US');

const EMPTY_SLOTS: readonly PromptSlotSpec[] = [];

/** Only event handlers and timers read the clock; render stays pure. */
const clockNow = () => Date.now();

const toInkPoint = (event: React.PointerEvent<SVGSVGElement>) => {
  const rect = event.currentTarget.getBoundingClientRect();

  return {
    x: Math.round(((event.clientX - rect.left) / rect.width) * INK_VIEW.width),
    y: Math.round(((event.clientY - rect.top) / rect.height) * INK_VIEW.height),
  };
};

const formatNumber = (value: number) => NUMBER_FORMAT.format(value);

const formatDelta = (value: number) =>
  `${value > 0 ? '+' : ''}${formatNumber(value)}`;

const plainText = (text: string) =>
  stripPromptTokens(text).replace(/\*\*|`/g, '');

const defaultOfflineReply = ({
  access,
  artifactTitle,
  text,
}: OfflineReplyInput): AgentReply => ({
  text: `Looked at ${artifactTitle} for "${plainText(text).slice(0, 80)}". ${
    access === 'read'
      ? 'Read access is on, so I only summarized.'
      : 'The change is ready in the workbench.'
  }`,
  traceSummary: `Read ${artifactTitle}`,
});

const readReply = (data: unknown): AgentReply | null => {
  if (!isRecord(data)) return null;
  const source = isRecord(data.message) ? data.message : data;

  if (typeof source.text !== 'string') return null;

  return {
    text: source.text,
    ...(typeof source.traceSummary === 'string'
      ? { traceSummary: source.traceSummary }
      : {}),
  };
};

const createBlankThread = (
  id: string,
  modelId: string,
  now: number
): AgentStarterThread => {
  const artifact = (
    kind: AgentStarterArtifactKind,
    title: string,
    payload: unknown
  ): SnapshotOwnedArtifactRecord => {
    const json = JSON.stringify(payload);

    return {
      checkpoints: [
        {
          createdAtMs: now,
          id: `cp-${id}-${kind}-r1`,
          label: 'Created',
          payload: json,
          revision: 1,
        },
      ],
      id: `${id}-${kind}`,
      kind,
      owner: 'snapshot',
      payload: json,
      revision: 1,
      schemaVersion: STARTER_SCHEMA_VERSION,
      title,
      updatedAtMs: now,
    };
  };

  return {
    activeArtifactId: `${id}-doc`,
    artifacts: [
      artifact('doc', 'Untitled doc', [
        { children: [{ text: '' }], type: 'paragraph' },
      ]),
      artifact('board', 'Board', { cards: [], frameTitle: 'Board' }),
      artifact('ink', 'Ink', {
        passage: 'Ask the agent for a draft, then mark it up here.',
        strokes: [],
      }),
      artifact('table', 'Table', { rows: [], view: 'table' }),
    ],
    createdAtMs: now,
    id,
    messages: [],
    modelId,
    title: 'New thread',
    updatedAtMs: now,
  };
};

function MessageText({
  text,
  onJumpToCite,
}: {
  text: string;
  onJumpToCite?: (cite: PromptCite) => void;
}) {
  return parsePromptMessage(text).map((part, index) => {
    if (part.type === 'mention') {
      return (
        <span
          key={`mention-${index}-${part.ref}`}
          className="mx-0.5 inline-flex items-center rounded-md border bg-background/60 px-1.5 align-baseline text-[13px] font-medium"
        >
          {part.label}
        </span>
      );
    }
    if (part.type === 'cite') {
      return (
        <PromptCiteEmbed
          // oxlint-disable-next-line react-doctor/no-array-index-as-key -- A sent message's parts never reorder.
          key={`cite-${index}`}
          cite={part.cite}
          onJump={onJumpToCite}
        />
      );
    }

    return (
      // oxlint-disable-next-line react-doctor/no-array-index-as-key -- A sent message's parts never reorder.
      <React.Fragment key={`text-${index}`}>
        {part.text.replace(/\*\*|`/g, '')}
      </React.Fragment>
    );
  });
}

function TraceSummary({ summary }: { summary: string }) {
  const [open, setOpen] = React.useState(false);
  const steps = summary.split(' · ');

  return (
    <div className="flex flex-col gap-1" data-slot="agent-starter-trace">
      <button
        aria-expanded={open}
        className="inline-flex w-fit items-center gap-1 rounded-md px-1 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        type="button"
        onClick={() => setOpen((prev) => !prev)}
      >
        <ChevronRightIcon
          className={cn('size-3 transition-transform', open && 'rotate-90')}
        />
        {steps.length} {steps.length === 1 ? 'step' : 'steps'}
      </button>
      {open ? (
        <ol className="ms-2 flex flex-col gap-1 border-s ps-3 text-xs text-muted-foreground">
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}

function DocPane({
  artifact,
  onCommit,
}: {
  artifact: SnapshotOwnedArtifactRecord;
  onCommit: (payload: string) => void;
}) {
  const editor = useCreateEditor({
    initialValue: readDoc(artifact.payload),
    plugins: [...BasicBlocksKit, ...BasicMarksKit, AuthoredPlugin],
  });
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    []
  );

  return (
    <EditorRoot
      editor={editor}
      onValueChange={({ value }) => {
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(
          () => onCommit(JSON.stringify(value)),
          DOC_SAVE_MS
        );
      }}
    >
      <EditorContainer className="h-full" data-slot="agent-starter-doc">
        <Editor
          aria-label={artifact.title}
          className="px-8 pt-6 pb-24 sm:px-12"
          variant="none"
        />
      </EditorContainer>
    </EditorRoot>
  );
}

function BoardPane({
  artifact,
  onCommit,
}: {
  artifact: SnapshotOwnedArtifactRecord;
  onCommit: (payload: string, label: string) => void;
}) {
  const board = readBoard(artifact.payload);
  const [drag, setDrag] = React.useState<{
    id: string;
    originX: number;
    originY: number;
    startX: number;
    startY: number;
    x: number;
    y: number;
  } | null>(null);

  const save = (cards: readonly StarterBoardCard[], label: string) =>
    onCommit(JSON.stringify({ ...board, cards }), label);

  const patchCard = (id: string, patch: Partial<StarterBoardCard>) =>
    board.cards.map((card) => (card.id === id ? { ...card, ...patch } : card));

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-slot="agent-starter-board"
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
        <span className="text-sm font-medium">{board.frameTitle}</span>
        <span className="text-xs text-muted-foreground">
          {board.cards.length} cards
        </span>
        <Button
          className="ms-auto h-7 gap-1 px-2 text-xs"
          size="sm"
          variant="outline"
          onClick={() => {
            const index = board.cards.length;

            save(
              [
                ...board.cards,
                {
                  color: BOARD_COLORS[index % BOARD_COLORS.length],
                  id: `card-${artifact.revision + 1}-${index}`,
                  note: 'Add a note',
                  title: 'New card',
                  x: 24 + (index % 4) * 28,
                  y: 24 + (index % 4) * 24,
                },
              ],
              'Card added'
            );
          }}
        >
          <PlusIcon className="size-3.5" />
          Add card
        </Button>
      </div>
      <div className="relative min-h-0 flex-1 overflow-auto bg-[radial-gradient(var(--border)_1px,transparent_1px)] [background-size:16px_16px]">
        {board.cards.map((card) => {
          const dragging = drag?.id === card.id;
          const x = dragging ? drag.x : card.x;
          const y = dragging ? drag.y : card.y;

          return (
            <div
              key={card.id}
              className={cn(
                'group/card absolute flex w-44 flex-col rounded-lg border shadow-xs transition-shadow',
                CARD_TONES[card.color],
                dragging && 'z-10 shadow-lg'
              )}
              data-slot="agent-starter-board-card"
              style={{ left: x, top: y }}
            >
              <div className="flex items-center px-1.5 pt-1.5">
                <div
                  aria-label={`Move ${card.title}`}
                  className="flex h-4 flex-1 cursor-grab touch-none items-center px-1 active:cursor-grabbing"
                  role="button"
                  tabIndex={-1}
                  onPointerDown={(event) => {
                    event.currentTarget.setPointerCapture(event.pointerId);
                    setDrag({
                      id: card.id,
                      originX: card.x,
                      originY: card.y,
                      startX: event.clientX,
                      startY: event.clientY,
                      x: card.x,
                      y: card.y,
                    });
                  }}
                  onPointerMove={(event) => {
                    if (!dragging) return;
                    setDrag({
                      ...drag,
                      x: Math.max(
                        0,
                        drag.originX + event.clientX - drag.startX
                      ),
                      y: Math.max(
                        0,
                        drag.originY + event.clientY - drag.startY
                      ),
                    });
                  }}
                  onPointerUp={() => {
                    if (!dragging) return;
                    setDrag(null);
                    if (drag.x !== card.x || drag.y !== card.y) {
                      save(
                        patchCard(card.id, { x: drag.x, y: drag.y }),
                        'Card moved'
                      );
                    }
                  }}
                >
                  <span className="h-1 w-8 rounded-full bg-foreground/15" />
                </div>
                <button
                  aria-label={`Remove ${card.title}`}
                  className="rounded p-0.5 text-muted-foreground opacity-0 transition-opacity group-hover/card:opacity-100 hover:text-foreground focus-visible:opacity-100"
                  type="button"
                  onClick={() =>
                    save(
                      board.cards.filter((item) => item.id !== card.id),
                      'Card removed'
                    )
                  }
                >
                  <XIcon className="size-3" />
                </button>
              </div>
              <input
                key={`${card.id}-title-${artifact.revision}`}
                aria-label="Card title"
                className="mx-2 bg-transparent text-sm font-medium outline-none"
                defaultValue={card.title}
                onBlur={(event) => {
                  if (event.target.value !== card.title) {
                    save(
                      patchCard(card.id, { title: event.target.value }),
                      'Card edited'
                    );
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                }}
              />
              <textarea
                key={`${card.id}-note-${artifact.revision}`}
                aria-label="Card note"
                className="mx-2 mb-2 resize-none bg-transparent text-xs leading-5 text-muted-foreground outline-none"
                defaultValue={card.note}
                rows={2}
                onBlur={(event) => {
                  if (event.target.value !== card.note) {
                    save(
                      patchCard(card.id, { note: event.target.value }),
                      'Card edited'
                    );
                  }
                }}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function InkPane({
  artifact,
  onCommit,
  onSteer,
}: {
  artifact: SnapshotOwnedArtifactRecord;
  onCommit: (payload: string, label: string) => void;
  onSteer: (ink: StarterInkPayload) => void;
}) {
  const ink = readInk(artifact.payload);
  const [draft, setDraft] = React.useState<StarterInkStroke | null>(null);

  const save = (strokes: readonly StarterInkStroke[], label: string) =>
    onCommit(JSON.stringify({ ...ink, strokes }), label);

  return (
    <div className="flex h-full min-h-0 flex-col" data-slot="agent-starter-ink">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
        <span className="text-sm font-medium">Mark up the passage</span>
        <span className="text-xs text-muted-foreground">
          {ink.strokes.length} {ink.strokes.length === 1 ? 'mark' : 'marks'}
        </span>
        <Button
          className="ms-auto h-7 gap-1 px-2 text-xs"
          disabled={ink.strokes.length === 0}
          size="sm"
          variant="ghost"
          onClick={() => save([], 'Ink cleared')}
        >
          <Trash2Icon className="size-3.5" />
          Clear
        </Button>
        <Button
          className="h-7 gap-1 px-2 text-xs"
          disabled={ink.strokes.length === 0}
          size="sm"
          onClick={() => onSteer(ink)}
        >
          <PlateAiIcon className="size-3.5" />
          Steer with Ink
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-6">
        <div className="relative mx-auto aspect-[5/3] w-full max-w-xl rounded-xl border bg-background shadow-xs">
          <p className="absolute inset-0 p-8 font-serif text-[15px] leading-8 text-foreground/90 select-none">
            {ink.passage}
          </p>
          <svg
            aria-label="Ink canvas"
            className="absolute inset-0 size-full cursor-crosshair touch-none"
            role="img"
            viewBox={`0 0 ${INK_VIEW.width} ${INK_VIEW.height}`}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              setDraft({
                color: '#e11d48',
                id: `stroke-${artifact.revision + 1}-${ink.strokes.length}`,
                points: [toInkPoint(event)],
              });
            }}
            onPointerMove={(event) => {
              if (!draft) return;
              setDraft({
                ...draft,
                points: [...draft.points, toInkPoint(event)],
              });
            }}
            onPointerUp={() => {
              if (!draft) return;
              setDraft(null);
              if (draft.points.length > 1) {
                save([...ink.strokes, draft], 'Ink added');
              }
            }}
          >
            {[...ink.strokes, ...(draft ? [draft] : [])].map((stroke) => (
              <g key={stroke.id}>
                <polyline
                  fill="none"
                  points={stroke.points
                    .map((point) => `${point.x},${point.y}`)
                    .join(' ')}
                  stroke={stroke.color}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeOpacity={0.75}
                  strokeWidth={3}
                />
                {stroke.label && stroke.points[0] ? (
                  <text
                    className="fill-rose-600 text-[9px] font-medium dark:fill-rose-400"
                    x={stroke.points[0].x}
                    y={stroke.points[0].y - 8}
                  >
                    {stroke.label}
                  </text>
                ) : null}
              </g>
            ))}
          </svg>
        </div>
      </div>
    </div>
  );
}

function TablePane({
  artifact,
  onCommit,
}: {
  artifact: SnapshotOwnedArtifactRecord;
  onCommit: (payload: string, label: string) => void;
}) {
  const table = readTable(artifact.payload);
  const totals = table.rows.reduce(
    (sum, row) => ({ q1: sum.q1 + row.q1, q2: sum.q2 + row.q2 }),
    { q1: 0, q2: 0 }
  );

  const save = (next: StarterTablePayload, label: string) =>
    onCommit(JSON.stringify(next), label);

  const editCell = (row: StarterTableRow, column: 'q1' | 'q2', raw: string) => {
    const value = Number(raw);

    if (!Number.isFinite(value) || value === row[column]) return;
    save(
      {
        ...table,
        rows: table.rows.map((item) =>
          item.id === row.id ? { ...item, [column]: value } : item
        ),
      },
      `${row.metric} ${column.toUpperCase()} edited`
    );
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-slot="agent-starter-table"
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b px-3">
        <span className="text-sm font-medium">Q1 → Q2</span>
        <div
          aria-label="Table view"
          className="ms-auto flex rounded-md bg-muted p-0.5"
          role="radiogroup"
        >
          {(['table', 'chart'] as const).map((view) => (
            <button
              key={view}
              aria-checked={table.view === view}
              className="inline-flex h-6 items-center gap-1 rounded-[5px] px-2 text-xs text-muted-foreground transition-colors aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-xs"
              role="radio"
              type="button"
              onClick={() => {
                if (table.view !== view) {
                  save({ ...table, view }, `${view} view`);
                }
              }}
            >
              {view === 'table' ? (
                <TableIcon className="size-3.5" />
              ) : (
                <ChartColumnIcon className="size-3.5" />
              )}
              {view === 'table' ? 'Table' : 'Chart'}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {table.view === 'table' ? (
          <table className="w-full border-separate border-spacing-0 text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                {['Metric', 'Owner', 'Q1', 'Q2', 'Δ', 'Status'].map((head) => (
                  <th
                    key={head}
                    className="border-b px-2 py-2 font-medium first:ps-0 data-[num]:text-right"
                    data-num={['Q1', 'Q2', 'Δ'].includes(head) || undefined}
                  >
                    {head}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row) => {
                const delta = row.q2 - row.q1;

                return (
                  <tr
                    key={row.id}
                    className="[&>td]:border-b [&>td]:px-2 [&>td]:py-1.5"
                  >
                    <td className="ps-0! font-medium">{row.metric}</td>
                    <td className="text-muted-foreground">{row.owner}</td>
                    {(['q1', 'q2'] as const).map((column) => (
                      <td key={column} className="text-right">
                        <input
                          key={`${row.id}-${column}-${artifact.revision}`}
                          aria-label={`${row.metric} ${column.toUpperCase()}`}
                          className="h-7 w-20 rounded-md border border-transparent bg-transparent px-1.5 text-right tabular-nums outline-none hover:border-input focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                          defaultValue={row[column]}
                          inputMode="numeric"
                          type="number"
                          onBlur={(event) =>
                            editCell(row, column, event.target.value)
                          }
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.currentTarget.blur();
                            }
                          }}
                        />
                      </td>
                    ))}
                    <td
                      className={cn(
                        'text-right tabular-nums',
                        delta > 0 && 'text-emerald-600 dark:text-emerald-400',
                        delta < 0 && 'text-rose-600 dark:text-rose-400'
                      )}
                      data-slot="agent-starter-delta"
                    >
                      {formatDelta(delta)}
                    </td>
                    <td>
                      <span
                        className={cn(
                          'inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset',
                          STATUS_TONES[row.status]
                        )}
                      >
                        {row.status}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="text-sm font-semibold [&>td]:px-2 [&>td]:pt-2.5">
                <td className="ps-0!">Total</td>
                <td className="text-xs font-normal text-muted-foreground">
                  All owners
                </td>
                <td className="text-right tabular-nums">
                  {formatNumber(totals.q1)}
                </td>
                <td
                  className="text-right tabular-nums"
                  data-slot="agent-starter-total-q2"
                >
                  {formatNumber(totals.q2)}
                </td>
                <td className="text-right tabular-nums">
                  {formatDelta(totals.q2 - totals.q1)}
                </td>
                <td>
                  <span className="sr-only">No status</span>
                </td>
              </tr>
            </tfoot>
          </table>
        ) : (
          <div className="flex flex-col gap-4" data-slot="agent-starter-chart">
            {table.rows.map((row) => {
              const max = Math.max(row.q1, row.q2, 1);

              return (
                <div key={row.id} className="flex flex-col gap-1.5">
                  <div className="flex items-baseline justify-between text-xs">
                    <span className="font-medium text-foreground">
                      {row.metric}
                    </span>
                    <span className="text-muted-foreground tabular-nums">
                      {formatDelta(row.q2 - row.q1)}
                    </span>
                  </div>
                  <svg
                    aria-label={`${row.metric}: Q1 ${row.q1}, Q2 ${row.q2}`}
                    className="h-9 w-full overflow-visible"
                    preserveAspectRatio="none"
                    role="img"
                    viewBox="0 0 100 36"
                  >
                    <rect
                      className="fill-muted-foreground/30"
                      height={14}
                      rx={2}
                      width={(row.q1 / max) * 100}
                      y={2}
                    />
                    <rect
                      className="fill-primary"
                      height={14}
                      rx={2}
                      width={(row.q2 / max) * 100}
                      y={20}
                    />
                  </svg>
                </div>
              );
            })}
            <div className="flex gap-4 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-sm bg-muted-foreground/30" />
                Q1
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="size-2 rounded-sm bg-primary" />
                Q2
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * A two-pane agent workspace: threads and chat on the left, a live artifact
 * workbench (doc, board, ink, table) with revisions and checkpoint rewind on
 * the right. Replies come from `apiEndpoint` when set, or offline otherwise.
 */
export function AgentStarterWorkspace({
  apiEndpoint,
  className,
  defaultAccess = 'propose',
  headers,
  initialPrompt,
  initialState,
  models,
  offlineReply = defaultOfflineReply,
  refSources,
  skills,
  slots = EMPTY_SLOTS,
  sources,
  onPersistState,
}: {
  apiEndpoint?: string;
  className?: string;
  defaultAccess?: AgentStarterAccessMode;
  headers?: Readonly<Record<string, string>>;
  initialPrompt?: string;
  initialState: AgentStarterWorkspaceState;
  models: readonly AgentStarterModelSpec[];
  offlineReply?: (input: OfflineReplyInput) => AgentReply;
  refSources?: readonly PromptContextSource[];
  skills?: readonly PromptSkill[];
  slots?: readonly PromptSlotSpec[];
  sources?: readonly PromptContextSource[];
  onPersistState?: (state: AgentStarterWorkspaceState) => void;
}) {
  const [state, setState] = React.useState(initialState);
  const stateRef = React.useRef(initialState);
  const [queue, setQueue] = React.useState(createPromptQueueState);
  const queueRef = React.useRef(queue);
  const [access, setAccess] = React.useState(defaultAccess);
  const [webMcp, setWebMcp] = React.useState(false);
  const [sidebarOpen, setSidebarOpen] = React.useState(true);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [docEpoch, setDocEpoch] = React.useState(0);
  const timersRef = React.useRef(new Set<ReturnType<typeof setTimeout>>());
  const abortRef = React.useRef<AbortController | null>(null);
  const seqRef = React.useRef(0);
  const promptRef = React.useRef<PromptEditorHandle>(null);
  const messagesRef = React.useRef<HTMLDivElement>(null);
  const composer = usePromptComposer({ initialMessage: initialPrompt, slots });

  const effectiveAccess: AgentStarterAccessMode =
    webMcp && access === 'direct' ? 'propose' : access;
  const thread =
    state.threads.find((item) => item.id === state.activeThreadId) ??
    state.threads[0];
  const artifact = thread.artifacts.find(
    (item) => item.id === thread.activeArtifactId
  );
  const model = models.find((item) => item.id === thread.modelId) ?? models[0];
  const running = Boolean(queue.activeRunId);

  React.useEffect(() => {
    const timers = timersRef.current;

    return () => {
      for (const timer of timers) clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, []);

  const nextId = (prefix: string) => {
    seqRef.current += 1;

    return `${prefix}-${clockNow().toString(36)}-${seqRef.current}`;
  };

  const after = (ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      timersRef.current.delete(timer);
      run();
    }, ms);

    timersRef.current.add(timer);
  };

  const apply = (action: AgentStarterWorkspaceAction) => {
    const result = reduceAgentStarterWorkspace(stateRef.current, action);

    if (!result.ok) {
      setNotice(
        result.code === 'revision-conflict'
          ? 'The artifact changed underneath you. Reload the latest revision.'
          : null
      );
      return false;
    }
    stateRef.current = result.state;
    setState(result.state);
    onPersistState?.(result.state);

    return true;
  };

  const appendMessage = (threadId: string, message: StarterChatMessage) =>
    apply({ message, threadId, type: 'append-message' });

  const commitArtifact = (
    threadId: string,
    artifactId: string,
    payload: string,
    label?: string
  ) => {
    const current = stateRef.current.threads
      .find((item) => item.id === threadId)
      ?.artifacts.find((item) => item.id === artifactId);

    if (
      !current ||
      current.owner !== 'snapshot' ||
      current.payload === payload
    ) {
      return;
    }
    apply({
      artifactId,
      ...(label ? { checkpointLabel: label } : {}),
      expectedRevision: current.revision,
      payload,
      threadId,
      type: 'update-snapshot-artifact',
      updatedAtMs: clockNow(),
    });
  };

  const requestReply = async (
    threadId: string,
    request: StarterChatTurnRequest,
    offline: () => AgentReply
  ): Promise<AgentReply> => {
    if (!apiEndpoint) {
      return new Promise((resolve) => {
        after(RUN_MS, () => resolve(offline()));
      });
    }
    abortRef.current = new AbortController();
    try {
      const response = await fetch(
        `${apiEndpoint}/threads/${encodeURIComponent(threadId)}/chat`,
        {
          body: JSON.stringify(request),
          headers: { 'content-type': 'application/json', ...headers },
          method: 'POST',
          signal: abortRef.current.signal,
        }
      );
      const data: unknown = response.ok ? await response.json() : null;

      return (
        readReply(data) ?? {
          text: `The agent endpoint answered ${response.status}. Check the server logs.`,
        }
      );
    } catch {
      return { text: 'The agent endpoint is unreachable. Try again.' };
    }
  };

  const dispatchQueue = (action: PromptQueueAction) => {
    const { effect, state: nextQueue } = reducePromptQueue(
      queueRef.current,
      action
    );

    queueRef.current = nextQueue;
    setQueue(nextQueue);
    if (effect?.type === 'dispatch-foreground') void startRun(effect.item);
    if (effect?.type === 'dispatch-steer') {
      const { deliveryId, item, runId } = effect;
      const threadId = stateRef.current.activeThreadId;

      after(STEER_READ_MS, () => {
        if (queueRef.current.inFlightSteer?.deliveryId !== deliveryId) return;
        dispatchQueue({ deliveryId, runId, type: 'ack-steer' });
        appendMessage(threadId, {
          createdAtMs: clockNow(),
          id: item.id,
          role: 'user',
          steer: true,
          text: item.message,
        });
      });
    }
    if (effect?.type === 'requeued-unread-steer') {
      setNotice('The run ended before reading your steer, so it is queued.');
    }
    if (effect?.type === 'rejected') {
      setNotice(
        effect.reason === 'slash-command'
          ? 'Slash commands cannot steer a running agent.'
          : 'The agent could not take that message right now.'
      );
    }

    return effect;
  };

  async function startRun(item: PromptQueueItem) {
    const { current } = stateRef;
    const runThread =
      current.threads.find((entry) => entry.id === current.activeThreadId) ??
      current.threads[0];
    const runArtifact = runThread.artifacts.find(
      (entry) => entry.id === runThread.activeArtifactId
    );
    const runModel =
      models.find((entry) => entry.id === runThread.modelId) ?? models[0];
    const refs = parsePromptMessage(item.message).flatMap((part) =>
      part.type === 'mention' ? [part.ref] : []
    );
    const skillIds = [
      ...item.pinnedSkillIds,
      ...refs.filter((ref) => classifyPromptChipKind(ref) === 'skill'),
    ];
    const refIds = refs.filter(
      (ref) => classifyPromptChipKind(ref) !== 'skill'
    );
    const runId = nextId('run');

    appendMessage(runThread.id, {
      createdAtMs: clockNow(),
      id: item.id,
      role: 'user',
      text: item.message,
    });
    if (runThread.messages.length === 0) {
      apply({
        threadId: runThread.id,
        title: plainText(item.message),
        type: 'rename-thread',
        updatedAtMs: clockNow(),
      });
    }
    dispatchQueue({ runId, type: 'run-started' });

    const reply = await requestReply(
      runThread.id,
      {
        kind: 'user-message',
        messageId: item.id,
        modelId: runModel?.id,
        refIds,
        requestedAccess: effectiveAccess,
        skillIds,
        text: expandPromptCitations(item.message),
      },
      () =>
        offlineReply({
          access: effectiveAccess,
          artifactTitle: runArtifact?.title ?? 'the workspace',
          modelLabel: runModel?.label ?? 'Agent',
          refIds,
          skillIds,
          text: item.message,
        })
    );

    appendMessage(runThread.id, {
      createdAtMs: clockNow(),
      id: nextId('reply'),
      modelId: runModel?.id,
      role: 'assistant',
      text: reply.text,
      ...(reply.traceSummary ? { traceSummary: reply.traceSummary } : {}),
    });
    dispatchQueue({ runId, type: 'run-ended' });
  }

  const send = (event: React.FormEvent) => {
    event.preventDefault();
    const item = composer.submit();

    if (!item) return;
    setNotice(null);
    if (
      dispatchQueue({ clientMutationId: item.id, item, type: 'submit' })
        ?.type === 'rejected'
    ) {
      return;
    }
    composer.commit(item.message);
  };

  const answerQuestionnaire = async (
    threadId: string,
    submission: StarterQuestionnaireSubmission
  ) => {
    const pending = stateRef.current.threads
      .find((entry) => entry.id === threadId)
      ?.messages.find(
        (message) =>
          message.pendingQuestionnaire?.toolCallId === submission.toolCallId
      )?.pendingQuestionnaire;

    if (
      !pending ||
      !apply({
        resolvedAtMs: clockNow(),
        submission,
        threadId,
        type: 'resolve-questionnaire',
      })
    ) {
      return;
    }

    const answers = toAskUserToolOutput(pending.spec, submission);
    const reply = await requestReply(
      threadId,
      {
        answers: submission.answers,
        kind: 'questionnaire-answer',
        toolCallId: submission.toolCallId,
      },
      () => ({
        text: `Got it: ${answers
          .map((item) => item.answer.toLowerCase())
          .filter(Boolean)
          .join(
            '; '
          )}. I'll draft the launch email around that and keep it in the doc.`,
        traceSummary: 'Received ask_user answers · Planned launch email',
      })
    );

    appendMessage(threadId, {
      createdAtMs: clockNow(),
      id: nextId('reply'),
      modelId: thread.modelId,
      role: 'assistant',
      text: reply.text,
      ...(reply.traceSummary ? { traceSummary: reply.traceSummary } : {}),
    });
  };

  const insertIntoComposer = (text: string) => {
    composer.editorProps.onChange(
      composer.draft.trim() ? `${text}\n${composer.draft}` : text
    );
    promptRef.current?.focus();
  };

  const rewind = (checkpointId: string) => {
    if (artifact?.owner !== 'snapshot') return;
    if (
      apply({
        artifactId: artifact.id,
        checkpointId,
        expectedRevision: artifact.revision,
        threadId: thread.id,
        type: 'rewind-snapshot-artifact',
        updatedAtMs: clockNow(),
      })
    ) {
      setDocEpoch((prev) => prev + 1);
    }
  };

  const commitActive = (payload: string, label?: string) => {
    if (artifact) commitArtifact(thread.id, artifact.id, payload, label);
  };

  const hint =
    composer.missing.length > 0
      ? `Fill ${composer.missing.join(', ')} before sending.`
      : notice;

  return (
    <div
      className={cn(
        'flex h-full min-h-0 w-full overflow-hidden rounded-xl border bg-background text-foreground',
        className
      )}
      data-slot="agent-starter"
    >
      <aside
        className={cn(
          'hidden shrink-0 flex-col border-e bg-muted/30 transition-[width] md:flex',
          sidebarOpen ? 'w-60' : 'w-0 border-e-0'
        )}
        data-slot="agent-starter-sidebar"
        data-state={sidebarOpen ? 'open' : 'closed'}
      >
        {sidebarOpen ? (
          <>
            <div className="flex h-11 shrink-0 items-center gap-1 px-2">
              <Button
                className="h-8 flex-1 justify-start gap-2 px-2 text-sm"
                variant="ghost"
                onClick={() => {
                  const now = clockNow();

                  apply({
                    thread: createBlankThread(
                      nextId('thread'),
                      thread.modelId,
                      now
                    ),
                    type: 'create-thread',
                  });
                  promptRef.current?.focus();
                }}
              >
                <PlusIcon className="size-4" />
                New thread
              </Button>
              <Button
                aria-label="Collapse sidebar"
                size="icon-sm"
                variant="ghost"
                onClick={() => setSidebarOpen(false)}
              >
                <Columns2Icon />
              </Button>
            </div>
            <nav
              aria-label="Threads"
              className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2"
            >
              {state.threads.map((item) => (
                <button
                  key={item.id}
                  aria-current={item.id === thread.id ? 'page' : undefined}
                  className="group/thread flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted aria-[current=page]:bg-background aria-[current=page]:shadow-xs aria-[current=page]:ring-1 aria-[current=page]:ring-border"
                  data-slot="agent-starter-thread"
                  type="button"
                  onClick={() =>
                    apply({ threadId: item.id, type: 'select-thread' })
                  }
                >
                  <span className="truncate text-sm font-medium">
                    {item.title}
                  </span>
                  <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <MessageSquareTextIcon className="size-3" />
                    {item.messages.length}
                    {item.messages.some(
                      (message) =>
                        message.pendingQuestionnaire?.status === 'pending'
                    ) ? (
                      <span className="ms-auto size-1.5 rounded-full bg-primary" />
                    ) : null}
                  </span>
                </button>
              ))}
            </nav>
            <div className="flex shrink-0 flex-col gap-3 border-t p-3">
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  Model
                </span>
                <Select
                  value={thread.modelId}
                  onValueChange={(next) => {
                    if (!next) return;
                    apply({
                      modelId: next,
                      threadId: thread.id,
                      type: 'set-thread-model',
                      updatedAtMs: clockNow(),
                    });
                  }}
                >
                  <SelectTrigger
                    aria-label="Model"
                    className="w-full text-xs"
                    size="sm"
                  >
                    <SelectValue>
                      {models.find((item) => item.id === thread.modelId)
                        ?.label ?? thread.modelId}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {models.map((item) => (
                      <SelectItem
                        key={item.id}
                        className="text-xs"
                        value={item.id}
                      >
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  Agent access
                </span>
                <div
                  aria-label="Agent access"
                  className="grid grid-cols-3 rounded-lg bg-muted p-0.5"
                  role="radiogroup"
                >
                  {ACCESS_MODES.map((mode) => {
                    const blocked = webMcp && mode.value === 'direct';

                    return (
                      <button
                        key={mode.value}
                        aria-checked={effectiveAccess === mode.value}
                        className="h-6 rounded-md text-xs font-medium text-muted-foreground transition-colors disabled:opacity-40 aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-xs"
                        disabled={blocked}
                        role="radio"
                        title={
                          blocked
                            ? 'WebMCP sessions stay at Read or Propose'
                            : mode.hint
                        }
                        type="button"
                        onClick={() => setAccess(mode.value)}
                      >
                        {mode.label}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <UnplugIcon className="size-3.5 text-muted-foreground" />
                <span className="flex-1">
                  <span className="font-medium">WebMCP</span>
                  <span className="block text-muted-foreground">
                    Let page tools call the agent
                  </span>
                </span>
                <Switch
                  aria-label="WebMCP"
                  checked={webMcp}
                  size="sm"
                  onCheckedChange={setWebMcp}
                />
              </div>
            </div>
          </>
        ) : null}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col lg:flex-row">
        <section
          aria-label="Chat"
          className="flex min-h-[420px] min-w-0 flex-col border-b lg:w-[44%] lg:max-w-[480px] lg:border-e lg:border-b-0"
          data-slot="agent-starter-chat"
        >
          <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3">
            {sidebarOpen ? null : (
              <Button
                aria-label="Expand sidebar"
                className="hidden md:inline-flex"
                size="icon-sm"
                variant="ghost"
                onClick={() => setSidebarOpen(true)}
              >
                <Columns2Icon />
              </Button>
            )}
            <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
              {thread.title}
            </h2>
            <Badge className="shrink-0 gap-1 font-normal" variant="outline">
              <PlateAiIcon className="size-3" />
              {model?.label ?? thread.modelId}
            </Badge>
          </header>

          <MessageScrollerProvider autoScroll defaultScrollPosition="end">
            <MessageScroller className="min-h-0 flex-1">
              <MessageScrollerViewport ref={messagesRef}>
                <MessageScrollerContent className="gap-4 px-3.5 py-4">
                  {thread.messages.length === 0 ? (
                    <Marker className="m-auto w-auto" variant="default">
                      <MarkerIcon>
                        <PlateAiIcon />
                      </MarkerIcon>
                      <MarkerContent>
                        Ask for a draft, a board or a table to get started.
                      </MarkerContent>
                    </Marker>
                  ) : null}
                  {thread.messages.map((message) => (
                    <MessageScrollerItem
                      key={message.id}
                      className="flex flex-col gap-2"
                      data-role={message.role}
                      data-slot="agent-starter-message"
                      messageId={message.id}
                    >
                      {message.steer ? (
                        <Marker variant="separator">
                          <MarkerContent>Steered mid-run</MarkerContent>
                        </Marker>
                      ) : null}
                      {message.role === 'user' ? (
                        <Bubble align="end" variant="muted">
                          <BubbleContent>
                            <MessageText
                              text={message.text}
                              onJumpToCite={(cite) => {
                                scrollAndHighlightCite(
                                  messagesRef.current,
                                  cite
                                );
                              }}
                            />
                          </BubbleContent>
                        </Bubble>
                      ) : (
                        <div className="group/cite-source flex gap-2.5">
                          <div className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
                            <PlateAiIcon className="size-3.5" />
                          </div>
                          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                            <Bubble
                              data-cite-kind="assistant"
                              data-cite-source={message.id}
                              variant="ghost"
                            >
                              <BubbleContent>{message.text}</BubbleContent>
                            </Bubble>
                            <div className="flex items-center gap-1">
                              {message.traceSummary ? (
                                <TraceSummary summary={message.traceSummary} />
                              ) : null}
                              <PromptCiteReplyButton
                                className="ms-auto"
                                sourceId={message.id}
                                text={message.text}
                                onCite={(cite) => promptRef.current?.cite(cite)}
                              />
                            </div>
                            {message.pendingQuestionnaire ? (
                              <AgentStarterQuestionnaireCard
                                spec={message.pendingQuestionnaire.spec}
                                submitted={
                                  message.pendingQuestionnaire.submission
                                }
                                toolCallId={
                                  message.pendingQuestionnaire.toolCallId
                                }
                                onSubmit={(submission) =>
                                  void answerQuestionnaire(
                                    thread.id,
                                    submission
                                  )
                                }
                              />
                            ) : null}
                          </div>
                        </div>
                      )}
                    </MessageScrollerItem>
                  ))}
                  {running ? (
                    <Marker data-slot="agent-starter-running">
                      <MarkerIcon>
                        <Loader2Icon className="animate-spin" />
                      </MarkerIcon>
                      <MarkerContent>
                        {model?.label ?? 'Agent'} is working…
                      </MarkerContent>
                    </Marker>
                  ) : null}
                </MessageScrollerContent>
              </MessageScrollerViewport>
              <MessageScrollerButton className="left-1/2" />
            </MessageScroller>
          </MessageScrollerProvider>
          <PromptCiteSelectionPopover
            containerRef={messagesRef}
            onCite={(cite, sourceAnchor) =>
              promptRef.current?.cite(cite, { sourceAnchor })
            }
          />

          <form
            className="flex shrink-0 flex-col gap-1.5 p-2.5"
            onSubmit={send}
          >
            <PromptQueueRail
              state={queue}
              onBehaviorChange={(behavior) =>
                dispatchQueue({ behavior, type: 'set-behavior' })
              }
              onEditLatest={() => {
                const effect = dispatchQueue({ type: 'edit-latest' });

                if (effect?.type === 'load-into-composer') {
                  composer.restore(effect.item);
                  promptRef.current?.focus();
                }
              }}
              onRemove={(itemId) => dispatchQueue({ itemId, type: 'remove' })}
              onSteerNow={() =>
                dispatchQueue({
                  deliveryId: nextId('promote'),
                  type: 'promote-next',
                })
              }
            />
            {hint ? (
              <p className="px-1 text-xs text-muted-foreground" role="status">
                {hint}
              </p>
            ) : null}
            <InputGroup className="bg-background">
              {composer.pinned.length > 0 || composer.attachments.length > 0 ? (
                <InputGroupAddon
                  align="block-start"
                  className="flex-wrap gap-1 pb-0"
                >
                  <PinnedSkillBar
                    pinned={composer.pinned}
                    skills={skills ?? []}
                    onUnpin={composer.unpin}
                  />
                  <PromptAttachmentStrip
                    attachments={composer.attachments}
                    onRemove={composer.removeAttachment}
                  />
                </InputGroupAddon>
              ) : null}
              <PromptEditor
                {...composer.editorProps}
                ref={promptRef}
                aria-label="Message the agent"
                citeContainerRef={messagesRef}
                className="max-h-32 min-h-10 overflow-y-auto px-3 py-2"
                markdownReveal
                placeholder="Ask the agent · @ sources · # refs · $ skills"
                refSources={refSources}
                skills={skills}
                sources={sources}
                onJumpToCite={(cite) => {
                  scrollAndHighlightCite(messagesRef.current, cite);
                }}
              />
              <InputGroupAddon
                align="block-end"
                className="flex-col items-stretch gap-1.5 pt-1 pb-2"
              >
                {slots.length > 0 ? (
                  <PromptSlotStrip
                    activeSlot={composer.activeSlot}
                    message={composer.draft}
                    missing={composer.missing}
                    slots={slots}
                    values={composer.slotValues}
                    onChange={composer.updateSlot}
                  />
                ) : null}
                <div className="flex min-w-0 items-center gap-1">
                  <PromptStashDrawer
                    entries={composer.stash}
                    onRestore={composer.restoreStash}
                  />
                  <span className="hidden truncate text-xs text-muted-foreground/80 xl:inline">
                    ⌘S stash · ↑ recall · Tab fills slots
                  </span>
                  <InputGroupButton
                    className="ms-auto h-7 shrink-0 rounded-full ps-3 pe-2.5"
                    disabled={
                      !composer.draft.trim() &&
                      composer.attachments.length === 0
                    }
                    size="sm"
                    type="submit"
                    variant="default"
                  >
                    {running
                      ? queue.followUpBehavior === 'steer'
                        ? 'Steer'
                        : 'Queue'
                      : 'Send'}
                    <ArrowUpIcon className="size-3.5" />
                  </InputGroupButton>
                </div>
              </InputGroupAddon>
            </InputGroup>
          </form>
        </section>

        <section
          aria-label="Workbench"
          className="flex min-h-[480px] min-w-0 flex-1 flex-col bg-muted/20"
          data-slot="agent-starter-workbench"
        >
          <div className="flex h-11 shrink-0 items-center gap-2 border-b bg-background px-2">
            <Tabs
              value={artifact?.kind ?? 'doc'}
              onValueChange={(kind) => {
                const target = thread.artifacts.find(
                  (item) => item.kind === kind
                );

                if (target) {
                  apply({
                    artifactId: target.id,
                    threadId: thread.id,
                    type: 'select-artifact',
                  });
                }
              }}
            >
              <TabsList variant="line">
                {ARTIFACT_TABS.map((tab) => (
                  <TabsTrigger
                    key={tab.kind}
                    className="gap-1 px-1.5 text-xs sm:gap-1.5 sm:px-2"
                    disabled={
                      !thread.artifacts.some((item) => item.kind === tab.kind)
                    }
                    value={tab.kind}
                  >
                    {tab.icon}
                    {tab.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            {artifact ? (
              <div className="ms-auto flex min-w-0 items-center gap-1.5">
                <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                  {artifact.title}
                </span>
                {artifact.owner === 'snapshot' ? (
                  <>
                    <Badge
                      className="font-mono tabular-nums"
                      data-revision={artifact.revision}
                      data-slot="agent-starter-revision"
                      variant="secondary"
                    >
                      r{artifact.revision}
                    </Badge>
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button
                          aria-label="Checkpoints"
                          size="icon-sm"
                          variant="ghost"
                        >
                          <RotateCcwIcon />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent align="end" className="w-72 p-1.5">
                        <div className="px-2 pt-1 pb-2 text-xs font-medium text-muted-foreground">
                          Checkpoints
                        </div>
                        <ol
                          className="flex max-h-72 flex-col gap-0.5 overflow-y-auto"
                          data-slot="agent-starter-checkpoints"
                        >
                          {artifact.checkpoints
                            .toReversed()
                            .map((checkpoint) => {
                              const current =
                                checkpoint.revision === artifact.revision;

                              return (
                                <li
                                  key={checkpoint.id}
                                  className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted"
                                >
                                  <span className="w-7 shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                                    r{checkpoint.revision}
                                  </span>
                                  <span className="min-w-0 flex-1 truncate">
                                    {checkpoint.label}
                                  </span>
                                  {current ? (
                                    <span className="text-xs text-muted-foreground">
                                      Current
                                    </span>
                                  ) : (
                                    <Button
                                      aria-label={`Rewind to r${checkpoint.revision}`}
                                      className="h-6 px-2 text-xs"
                                      size="sm"
                                      variant="outline"
                                      onClick={() => rewind(checkpoint.id)}
                                    >
                                      Rewind
                                    </Button>
                                  )}
                                </li>
                              );
                            })}
                        </ol>
                      </PopoverContent>
                    </Popover>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="min-h-0 flex-1 overflow-hidden bg-background">
            {artifact?.owner === 'snapshot' ? (
              artifact.kind === 'doc' ? (
                <DocPane
                  key={`${artifact.id}:${docEpoch}`}
                  artifact={artifact}
                  onCommit={(payload) => commitActive(payload, 'Doc edited')}
                />
              ) : artifact.kind === 'board' ? (
                <BoardPane artifact={artifact} onCommit={commitActive} />
              ) : artifact.kind === 'ink' ? (
                <InkPane
                  artifact={artifact}
                  onCommit={commitActive}
                  onSteer={(ink) =>
                    insertIntoComposer(
                      `Revise the passage where I left ${ink.strokes.length} ink ${
                        ink.strokes.length === 1 ? 'mark' : 'marks'
                      }${ink.strokes
                        .flatMap((stroke) =>
                          stroke.label ? [` (${stroke.label})`] : []
                        )
                        .join('')}: "${ink.passage.slice(0, 120)}"`
                    )
                  }
                />
              ) : (
                <TablePane artifact={artifact} onCommit={commitActive} />
              )
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                This artifact is shared live. Open it in its room.
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
