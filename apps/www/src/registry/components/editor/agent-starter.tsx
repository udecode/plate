'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  ChartColumnIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Columns2Icon,
  FileTextIcon,
  Grid2X2Icon,
  GripHorizontalIcon,
  Loader2Icon,
  MessageSquareTextIcon,
  PenLineIcon,
  PlusIcon,
  RotateCcwIcon,
  SquareIcon,
  TableIcon,
  Trash2Icon,
  UnplugIcon,
  XIcon,
} from 'lucide-react';
import type { DocumentJSON, EditorOptions, NodeJSON } from 'platejs';
import {
  classifyPromptChipKind,
  expandPromptCitations,
  parsePromptMessage,
  type PromptCite,
  type PromptQueueAction,
  type PromptQueueItem,
  type PromptSlotSpec,
  stripPromptTokens,
} from 'platejs/agent/prompt';
import {
  type AgentStarterAccessMode,
  type AgentStarterArtifactKind,
  type AgentStarterModelSpec,
  type AgentStarterThread,
  type AgentStarterWorkspaceAction,
  type AgentStarterWorkspaceState,
  reduceAgentStarterWorkspace,
  type SnapshotOwnedArtifactRecord,
  STARTER_SCHEMA_VERSION,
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
} from 'platejs/agent/starter';
import {
  AuthoredPlugin,
  authoredChanges,
  authoredEditor,
  authoredSetView,
  saveAuthored,
} from 'platejs/authored';
import { useActiveAuthored } from 'platejs/authored/react';
import { EditorRoot, useCreateEditor, useEditor } from 'platejs/react';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
} from '@/components/ui/input-group';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { Bubble, BubbleContent } from '@/registry/components/editor/bubble';
import {
  PromptCiteReplyButton,
  PromptCiteSelectionPopover,
} from '@/registry/components/editor/chat-cite-reader';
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
  useMessageScroller,
} from '@/registry/components/editor/message-scroller';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/registry/components/editor/popover';
import { scrollAndHighlightCite } from '@/registry/components/editor/prompt-cite-dom';
import {
  PinnedSkillBar,
  PromptAttachmentStrip,
  PromptSlotStrip,
  PromptStashDrawer,
} from '@/registry/components/editor/prompt-composer-bar';
import {
  type PromptContextSource,
  PromptEditor,
  type PromptEditorHandle,
  type PromptSkill,
} from '@/registry/components/editor/prompt-editor';
import { PromptQueueRail } from '@/registry/components/editor/prompt-queue';
import { PromptMessageContent } from '@/registry/components/editor/prompt-token-chip';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { usePromptComposer } from '@/registry/components/editor/use-prompt-composer';
import {
  UserDirectoryProvider,
  useUserDirectory,
} from '@/registry/components/editor/user-directory';
import { observeResize } from '@/registry/lib/resize-observer';

import { AgentStarterQuestionnaireCard } from './agent-starter-questionnaire';

type AgentArtifactUpdate = {
  artifactId: string;
  checkpointLabel?: string;
  focusChangeId?: string;
  payload: string;
};

type OfflineReplyInput = {
  access: AgentStarterAccessMode;
  artifact?: SnapshotOwnedArtifactRecord;
  artifactTitle: string;
  docArtifact?: SnapshotOwnedArtifactRecord;
  modelLabel: string;
  refIds: readonly string[];
  skillIds: readonly string[];
  text: string;
};

type OfflineQuestionnaireReplyInput = {
  access: AgentStarterAccessMode;
  answers: ReadonlyArray<{ answer: string; question: string }>;
  docArtifact?: SnapshotOwnedArtifactRecord;
  modelLabel: string;
  submission: StarterQuestionnaireSubmission;
};

type AgentReply = {
  artifactUpdate?: AgentArtifactUpdate;
  text: string;
  traceSummary?: string;
};

async function fetchStarterReply(
  apiEndpoint: string,
  threadId: string,
  request: StarterChatTurnRequest,
  headers: Record<string, string> | undefined,
  signal: AbortSignal
): Promise<AgentReply | null> {
  try {
    const response = await fetch(
      `${apiEndpoint}/threads/${encodeURIComponent(threadId)}/chat`,
      {
        body: JSON.stringify(request),
        headers: { 'content-type': 'application/json', ...headers },
        method: 'POST',
        signal,
      }
    );
    if (signal.aborted) return null;
    const data: unknown = response.ok ? await response.json() : null;
    if (signal.aborted) return null;

    return (
      readReply(data) ?? {
        text: `The agent endpoint answered ${response.status}. Check the server logs.`,
      }
    );
  } catch {
    if (signal.aborted) return null;
    return { text: 'The agent endpoint is unreachable. Try again.' };
  }
}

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

const INK_VIEW = { height: 300, width: 400 };

/** Table rows whose metric is in thousands of dollars add up to a total. */
const CURRENCY_UNIT = '($k)';

/** The author id the agent's doc proposals carry. */
const AGENT_AUTHOR_ID = 'ai';

/** Matches Tailwind's `lg` breakpoint, where chat and workbench sit side by side. */
const WIDE_QUERY = '(min-width: 64rem)';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseJson = (payload: string): unknown => {
  try {
    return JSON.parse(payload);
  } catch {
    return null;
  }
};
const toNumber = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : 0;
const toText = (value: unknown) => (typeof value === 'string' ? value : '');
const isDocValue = (value: unknown): value is readonly NodeJSON[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((node) => isRecord(node) && Array.isArray(node.children));
const isDocDocument = (value: unknown): value is DocumentJSON =>
  isRecord(value) && isDocValue(value.children);
const readDoc = (
  payload: string
): { initialValue: EditorOptions['initialValue']; saved?: string } => {
  const raw = parseJson(payload);
  if (
    isRecord(raw) &&
    isDocDocument(raw.value) &&
    typeof raw.ledger === 'string'
  ) {
    return { initialValue: raw.value, saved: raw.ledger };
  }
  return {
    initialValue:
      isDocValue(raw) || isDocDocument(raw)
        ? raw
        : [{ children: [{ text: '' }], type: 'paragraph' }],
  };
};
const readBoard = (payload: string): StarterBoardPayload => {
  const raw = parseJson(payload);
  if (!isRecord(raw) || !Array.isArray(raw.cards)) {
    return { cards: [], frameTitle: 'Board' };
  }
  return {
    cards: raw.cards.flatMap((card) =>
      isRecord(card) && typeof card.id === 'string'
        ? [
            {
              color:
                BOARD_COLORS.find((tone) => tone === card.color) ?? 'neutral',
              id: card.id,
              note: toText(card.note),
              title: toText(card.title),
              x: toNumber(card.x),
              y: toNumber(card.y),
            },
          ]
        : []
    ),
    frameTitle: toText(raw.frameTitle) || 'Board',
  };
};
const readInk = (payload: string): StarterInkPayload => {
  const raw = parseJson(payload);
  if (!isRecord(raw)) return { passage: '', strokes: [] };
  return {
    passage: toText(raw.passage),
    strokes: Array.isArray(raw.strokes)
      ? raw.strokes.flatMap((stroke) =>
          isRecord(stroke) &&
          typeof stroke.id === 'string' &&
          Array.isArray(stroke.points)
            ? [
                {
                  color: toText(stroke.color) || 'currentColor',
                  id: stroke.id,
                  ...(typeof stroke.label === 'string'
                    ? { label: stroke.label }
                    : {}),
                  ...(typeof stroke.targetText === 'string' && stroke.targetText
                    ? { targetText: stroke.targetText }
                    : {}),
                  points: stroke.points.flatMap((point) =>
                    isRecord(point)
                      ? [{ x: toNumber(point.x), y: toNumber(point.y) }]
                      : []
                  ),
                },
              ]
            : []
        )
      : [],
  };
};
const readTable = (payload: string): StarterTablePayload => {
  const raw = parseJson(payload);
  if (!isRecord(raw) || !Array.isArray(raw.rows)) {
    return { rows: [], view: 'table' };
  }
  return {
    rows: raw.rows.flatMap((row) =>
      isRecord(row) && typeof row.id === 'string'
        ? [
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
          ]
        : []
    ),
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
  return (
    <PromptMessageContent
      inline
      mentionClassName="border bg-background/60 py-0 shadow-none"
      mentionVariant="composer"
      renderText={(segment) => segment.replace(/\*\*|`/g, '')}
      showMetadata={false}
      text={text}
      onJumpToCite={onJumpToCite}
    />
  );
}

/** Scrolls to the newest message after a user or assistant turn appends. */
function ScrollToEndOnAppend({ count }: { count: number }) {
  const { scrollToEnd } = useMessageScroller();
  const prevCountRef = React.useRef(count);

  React.useEffect(() => {
    if (count > prevCountRef.current) {
      scrollToEnd({ behavior: 'smooth' });
    }
    prevCountRef.current = count;
  }, [count, scrollToEnd]);

  return null;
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

/** Keeps the agent's proposal author named after the thread's current model. */
function AgentAuthorName({ name }: { name: string }) {
  const directory = useUserDirectory();

  React.useEffect(() => {
    if (directory.getUser(AGENT_AUTHOR_ID)?.name === name) return;
    directory.mergeUsers({ [AGENT_AUTHOR_ID]: { id: AGENT_AUTHOR_ID, name } });
  }, [directory, name]);

  return null;
}

function scrollAuthoredGroupIntoView(
  docRoot: HTMLElement,
  groupId: string,
  margin = 24
) {
  const escaped = groupId.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  const matches = [
    ...docRoot.querySelectorAll<HTMLElement>(`[data-suggestion~="${escaped}"]`),
  ];

  if (matches.length === 0) return;

  let container: HTMLElement | null = matches[0].parentElement;

  while (container && container !== docRoot) {
    const { overflowY } = getComputedStyle(container);

    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      container.scrollHeight > container.clientHeight + 1
    ) {
      break;
    }
    container = container.parentElement;
  }

  if (!container || container === docRoot) return;

  const containerRect = container.getBoundingClientRect();
  let groupTop = Number.POSITIVE_INFINITY;
  let groupBottom = Number.NEGATIVE_INFINITY;

  for (const el of matches) {
    const rect = el.getBoundingClientRect();

    if (rect.height === 0 && rect.width === 0) continue;
    if (rect.top < groupTop) groupTop = rect.top;
    if (rect.bottom > groupBottom) groupBottom = rect.bottom;
  }

  if (!Number.isFinite(groupTop) || !Number.isFinite(groupBottom)) return;

  let delta = 0;

  if (groupBottom > containerRect.bottom - margin) {
    const needed = groupBottom - (containerRect.bottom - margin);
    const maxDown = Math.max(0, groupTop - (containerRect.top + margin));

    delta = Math.min(needed, maxDown);
  } else if (groupTop < containerRect.top + margin) {
    delta = groupTop - (containerRect.top + margin);
  }

  if (Math.abs(delta) >= 2) {
    container.scrollBy({ behavior: 'smooth', top: delta });
  }
}

function ActiveProposalFocus({
  docRef,
  preferredChangeId,
}: {
  docRef: React.RefObject<HTMLDivElement | null>;
  preferredChangeId?: string | null;
}) {
  const editor = useEditor();
  const activeId = useActiveAuthored()?.id ?? null;
  const setActiveId = React.useCallback(
    (nextId: string | null) => authoredSetView(editor, { activeId: nextId }),
    [editor]
  );
  const initializedEditorRef = React.useRef<typeof editor | null>(null);
  const lastScrolledKeyRef = React.useRef<string | null>(null);
  const appliedPreferredIdRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!preferredChangeId) appliedPreferredIdRef.current = null;
    const groups = authoredChanges(editor);
    if (groups.length === 0) return;
    const preferred =
      preferredChangeId && appliedPreferredIdRef.current !== preferredChangeId
        ? groups.find((group) => group.id === preferredChangeId)
        : undefined;
    if (preferred) {
      appliedPreferredIdRef.current = preferred.id;
      initializedEditorRef.current = editor;
      setActiveId(preferred.id);
      return;
    }
    if (activeId !== null && groups.some((group) => group.id === activeId)) {
      return;
    }
    if (initializedEditorRef.current !== editor) {
      initializedEditorRef.current = editor;
      // Skip auto-scroll on cold initial mount when no preferred change was requested.
      lastScrolledKeyRef.current = `init:${groups[0].id}`;
    }
    setActiveId(groups[0].id);
  }, [activeId, editor, preferredChangeId, setActiveId]);

  React.useEffect(() => {
    if (!activeId) return undefined;
    const key = preferredChangeId === activeId ? `pref:${activeId}` : activeId;
    if (lastScrolledKeyRef.current === `init:${activeId}`) {
      lastScrolledKeyRef.current = activeId;
      return undefined;
    }
    if (lastScrolledKeyRef.current === key) return undefined;
    lastScrolledKeyRef.current = key;
    let innerFrame = 0;
    const outerFrame = requestAnimationFrame(() => {
      // Wait a second frame so newly mounted proposal spans and review bar
      // scroll adjustments settle before measuring the full group bounds.
      innerFrame = requestAnimationFrame(() => {
        if (docRef.current) {
          scrollAuthoredGroupIntoView(docRef.current, activeId);
        }
      });
    });
    return () => {
      cancelAnimationFrame(outerFrame);
      cancelAnimationFrame(innerFrame);
    };
  }, [activeId, docRef, preferredChangeId]);

  if (!activeId) return null;
  const escaped = activeId.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  return (
    <style>{`[data-slot="agent-starter-doc"] [data-editor-suggestion-scope] [data-suggestion]:not([data-suggestion~="${escaped}"]){--suggestion-bg:transparent;}`}</style>
  );
}

function subscribeDebouncedDocCommit(
  editor: ReturnType<typeof useCreateEditor>,
  delayMs: number,
  onSave: (payload: string) => void
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = editor.subscribe(({ change }) => {
    if (change.steps.length === 0) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      onSave(JSON.stringify(saveAuthored(editor)));
    }, delayMs);
  });
  return () => {
    unsubscribe();
    clearTimeout(timer);
  };
}

function DocPane({
  agentName,
  artifact,
  preferredChangeId,
  onCommit,
}: {
  agentName: string;
  artifact: SnapshotOwnedArtifactRecord;
  preferredChangeId?: string | null;
  onCommit: (payload: string) => void;
}) {
  const parsedDoc = React.useMemo(
    () => readDoc(artifact.payload),
    [artifact.payload]
  );
  // The viewer is `user`, so the agent's `ai` proposals stay reviewable.
  const editor = useCreateEditor({
    initialValue: parsedDoc.initialValue,
    plugins: [
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...SuggestionKit,
      ...(parsedDoc.saved
        ? [AuthoredPlugin.configure({ saved: parsedDoc.saved })]
        : []),
    ],
    userId: 'user',
  });
  const docRef = React.useRef<HTMLDivElement | null>(null);
  const commitDoc = React.useEffectEvent((payload: string) => {
    onCommit(payload);
  });

  React.useEffect(
    () => subscribeDebouncedDocCommit(editor, DOC_SAVE_MS, commitDoc),
    [editor]
  );

  return (
    <UserDirectoryProvider
      initialUsers={{
        [AGENT_AUTHOR_ID]: { id: AGENT_AUTHOR_ID, name: agentName },
      }}
    >
      <AgentAuthorName name={agentName} />
      <EditorRoot editor={authoredEditor(editor)}>
        <div
          ref={docRef}
          className="flex h-full min-h-0 flex-col"
          data-slot="agent-starter-doc"
        >
          <ActiveProposalFocus
            docRef={docRef}
            preferredChangeId={preferredChangeId}
          />
          <SuggestionReviewBar
            className="min-h-12 py-0 md:min-h-10 md:py-1"
            showViewToggle={false}
          />
          <EditorContainer className="min-h-0 flex-1">
            <Editor
              aria-label={artifact.title}
              className="px-6 pt-5 pb-20 sm:px-12 sm:pt-7 [&>:first-child]:mt-0"
              variant="none"
            />
          </EditorContainer>
        </div>
      </EditorRoot>
    </UserDirectoryProvider>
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
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-3 md:h-10">
        <span className="text-sm font-medium">{board.frameTitle}</span>
        <span className="text-xs text-muted-foreground">
          {board.cards.length} cards
        </span>
        <Button
          className="ms-auto h-8 gap-1 px-2.5 text-xs md:h-7 md:px-2"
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
                'group/card absolute flex min-h-[112px] w-60 flex-col rounded-lg border shadow-xs transition-shadow',
                CARD_TONES[card.color],
                dragging && 'z-10 shadow-lg'
              )}
              data-slot="agent-starter-board-card"
              style={{ left: x, top: y }}
            >
              <div className="flex items-center ps-1.5 pe-7 pt-1.5">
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
                  <GripHorizontalIcon className="size-3.5 text-foreground/30" />
                </div>
              </div>
              <button
                aria-label={`Remove ${card.title}`}
                className="absolute end-1.5 top-1.5 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity group-hover/card:opacity-100 hover:text-foreground focus-visible:opacity-100"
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
                className="mx-2 mb-2.5 resize-none bg-transparent text-xs leading-5 text-foreground/75 outline-none"
                defaultValue={card.note}
                rows={4}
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

type InkLineRect = {
  bottom: number;
  left: number;
  right: number;
  top: number;
};

type InkSegment =
  | { key: string; stroke?: undefined; text: string }
  | { key: string; stroke: StarterInkStroke; text: string };

const splitParagraphByInkTargets = (
  paragraph: string,
  strokes: readonly StarterInkStroke[]
): InkSegment[] => {
  const targeted = strokes.filter(
    (stroke): stroke is StarterInkStroke & { targetText: string } =>
      Boolean(stroke.targetText)
  );
  if (targeted.length === 0) {
    return [{ key: 'plain-0', text: paragraph }];
  }

  const segments: InkSegment[] = [];
  let cursor = 0;

  while (cursor < paragraph.length) {
    let bestIndex = -1;
    let bestStroke: (StarterInkStroke & { targetText: string }) | null = null;

    for (const stroke of targeted) {
      const found = paragraph.indexOf(stroke.targetText, cursor);
      if (found === -1) continue;
      if (bestIndex === -1 || found < bestIndex) {
        bestIndex = found;
        bestStroke = stroke;
      }
    }

    if (!bestStroke || bestIndex === -1) {
      segments.push({
        key: `plain-${cursor}`,
        text: paragraph.slice(cursor),
      });
      break;
    }

    if (bestIndex > cursor) {
      segments.push({
        key: `plain-${cursor}`,
        text: paragraph.slice(cursor, bestIndex),
      });
    }

    segments.push({
      key: `target-${bestStroke.id}-${bestIndex}`,
      stroke: bestStroke,
      text: bestStroke.targetText,
    });
    cursor = bestIndex + bestStroke.targetText.length;
  }

  return segments;
};

const inkUnderlinePoints = (rect: InkLineRect) => {
  const y = rect.bottom + 1.5;
  const width = rect.right - rect.left;

  return [
    `${rect.left.toFixed(1)},${(y + 0.6).toFixed(1)}`,
    `${(rect.left + width * 0.28).toFixed(1)},${(y - 0.8).toFixed(1)}`,
    `${(rect.left + width * 0.64).toFixed(1)},${(y + 0.9).toFixed(1)}`,
    `${rect.right.toFixed(1)},${(y - 0.3).toFixed(1)}`,
  ].join(' ');
};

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
  const cardRef = React.useRef<HTMLDivElement>(null);
  const [strokeDraft, setStrokeDraft] = React.useState<StarterInkStroke | null>(
    null
  );
  const [layout, setLayout] = React.useState<{
    height: number;
    rects: Record<string, InkLineRect[]>;
    width: number;
  } | null>(null);

  const save = (strokes: readonly StarterInkStroke[], label: string) =>
    onCommit(JSON.stringify({ ...ink, strokes }), label);

  React.useEffect(() => {
    const card = cardRef.current;
    if (!card) return undefined;

    const measure = () => {
      const cardRect = card.getBoundingClientRect();
      if (cardRect.width <= 0 || cardRect.height <= 0) return;

      const rects: Record<string, InkLineRect[]> = {};
      for (const el of card.querySelectorAll<HTMLElement>(
        '[data-ink-target]'
      )) {
        const id = el.dataset.inkTarget;
        if (!id) continue;
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = [...range.getClientRects()]
          .filter((rect) => rect.width > 1 && rect.height > 1)
          .map((rect) => ({
            bottom: rect.bottom - cardRect.top,
            left: rect.left - cardRect.left,
            right: rect.right - cardRect.left,
            top: rect.top - cardRect.top,
          }));
        if (lines.length > 0) {
          rects[id] = lines;
        }
      }

      setLayout({
        height: cardRect.height,
        rects,
        width: cardRect.width,
      });
    };

    measure();

    return observeResize(card, measure);
  }, [artifact.payload]);

  const allStrokes = [...ink.strokes, ...(strokeDraft ? [strokeDraft] : [])];

  return (
    <div className="flex h-full min-h-0 flex-col" data-slot="agent-starter-ink">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-3 md:h-10">
        <span className="min-w-0 truncate text-sm font-medium">
          Mark up the passage
        </span>
        <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
          {ink.strokes.length} {ink.strokes.length === 1 ? 'mark' : 'marks'}
        </span>
        <Button
          aria-label="Clear ink marks"
          className="ms-auto h-8 shrink-0 gap-1 px-2 text-xs md:h-7"
          disabled={ink.strokes.length === 0}
          size="sm"
          variant="ghost"
          onClick={() => save([], 'Ink cleared')}
        >
          <Trash2Icon className="size-3.5" />
          <span className="sr-only sm:not-sr-only">Clear</span>
        </Button>
        <Button
          className="h-8 shrink-0 gap-1 px-2.5 text-xs whitespace-nowrap md:h-7 md:px-2"
          disabled={ink.strokes.length === 0}
          size="sm"
          variant="outline"
          onClick={() => onSteer(ink)}
        >
          <PlateAiIcon className="size-3.5" />
          Steer with Ink
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-4 sm:px-6 sm:py-8">
        <div
          ref={cardRef}
          className="relative mx-auto w-full max-w-[720px] rounded-xl border bg-background px-5 py-6 shadow-xs sm:px-10 sm:py-9"
        >
          <div className="flex flex-col gap-6 font-serif text-[16px] leading-[2.35] text-foreground/90 select-none sm:gap-7 sm:text-[20px] sm:leading-[2.3]">
            {ink.passage.split('\n\n').map((paragraph) => (
              <p key={paragraph}>
                {splitParagraphByInkTargets(paragraph, ink.strokes).map(
                  (segment) =>
                    segment.stroke ? (
                      <span
                        key={segment.key}
                        className={
                          layout?.rects[segment.stroke.id]
                            ? undefined
                            : 'underline decoration-rose-500/75 decoration-2 underline-offset-4'
                        }
                        data-ink-target={segment.stroke.id}
                      >
                        {segment.text}
                      </span>
                    ) : (
                      <React.Fragment key={segment.key}>
                        {segment.text}
                      </React.Fragment>
                    )
                )}
              </p>
            ))}
          </div>
          <svg
            aria-label="Ink canvas"
            className="absolute inset-0 size-full cursor-crosshair touch-none"
            role="img"
            viewBox={
              layout
                ? `0 0 ${layout.width} ${layout.height}`
                : `0 0 ${INK_VIEW.width} ${INK_VIEW.height}`
            }
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
              setStrokeDraft({
                color: '#e11d48',
                id: `stroke-${artifact.revision + 1}-${ink.strokes.length}`,
                points: [toInkPoint(event)],
              });
            }}
            onPointerMove={(event) => {
              if (!strokeDraft) return;
              setStrokeDraft({
                ...strokeDraft,
                points: [...strokeDraft.points, toInkPoint(event)],
              });
            }}
            onPointerUp={() => {
              if (!strokeDraft) return;
              setStrokeDraft(null);
              if (strokeDraft.points.length > 1) {
                save([...ink.strokes, strokeDraft], 'Ink added');
              }
            }}
          >
            {allStrokes.map((stroke) => {
              const targetLines = layout?.rects[stroke.id];
              if (targetLines && targetLines.length > 0) {
                return (
                  <g key={stroke.id}>
                    {targetLines.map((rect, index) => (
                      <polyline
                        key={`${stroke.id}-line-${index}`}
                        fill="none"
                        points={inkUnderlinePoints(rect)}
                        stroke={stroke.color}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeOpacity={0.8}
                        strokeWidth={3.5}
                      />
                    ))}
                  </g>
                );
              }
              if (stroke.targetText) return null;

              const scaleX = layout ? layout.width / INK_VIEW.width : 1;
              const scaleY = layout ? layout.height / INK_VIEW.height : 1;

              return (
                <g key={stroke.id}>
                  <polyline
                    fill="none"
                    points={stroke.points
                      .map(
                        (point) =>
                          `${(point.x * scaleX).toFixed(1)},${(point.y * scaleY).toFixed(1)}`
                      )
                      .join(' ')}
                    stroke={stroke.color}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeOpacity={0.75}
                    strokeWidth={3.5}
                  />
                  {stroke.label && stroke.points[0] ? (
                    <text
                      className="fill-rose-600 stroke-background font-sans text-xs font-semibold [paint-order:stroke] dark:fill-rose-400"
                      strokeLinejoin="round"
                      strokeWidth={3}
                      x={stroke.points[0].x * scaleX}
                      y={
                        Math.max(...stroke.points.map((point) => point.y)) *
                          scaleY +
                        15
                      }
                    >
                      {stroke.label}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </svg>
          {layout
            ? ink.strokes.map((stroke) => {
                const lines = layout.rects[stroke.id];
                const lastLine = lines?.at(-1);
                if (!stroke.label || !lastLine) return null;
                const alignRight = lastLine.left > layout.width - 156;

                return (
                  <span
                    key={`${stroke.id}-note`}
                    className="pointer-events-none absolute font-sans text-xs leading-none font-semibold whitespace-nowrap text-rose-600 dark:text-rose-400"
                    style={
                      alignRight
                        ? {
                            right: Math.max(
                              16,
                              Math.round(layout.width - lastLine.right)
                            ),
                            top: Math.round(lastLine.bottom + 4),
                          }
                        : {
                            left: Math.max(16, Math.round(lastLine.left)),
                            top: Math.round(lastLine.bottom + 4),
                          }
                    }
                  >
                    {stroke.label}
                  </span>
                );
              })
            : null}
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
  const [activeView, setActiveView] = React.useState<'chart' | 'table'>(
    table.view
  );
  const currencyRows = table.rows.filter((row) =>
    row.metric.endsWith(CURRENCY_UNIT)
  );
  const totals = currencyRows.reduce(
    (sum, row) => ({ q1: sum.q1 + row.q1, q2: sum.q2 + row.q2 }),
    { q1: 0, q2: 0 }
  );

  const save = (next: StarterTablePayload, label: string) =>
    onCommit(JSON.stringify(next), label);

  const editCell = (
    row: StarterTableRow,
    column: 'q1' | 'q2',
    input: HTMLInputElement
  ) => {
    const cleaned = input.value.replaceAll(',', '').trim();
    const value = cleaned === '' ? Number.NaN : Number(cleaned);

    if (!Number.isFinite(value)) {
      input.value = formatNumber(row[column]);
      return;
    }
    input.value = formatNumber(value);
    if (value === row[column]) return;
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
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-3 md:h-10">
        <span className="text-sm font-medium">Q1 → Q2 metrics</span>
        <span className="text-xs text-muted-foreground">
          {table.rows.length} {table.rows.length === 1 ? 'metric' : 'metrics'}
        </span>
        <div
          aria-label="Table view"
          className="ms-auto flex rounded-md bg-muted p-0.5"
          role="radiogroup"
        >
          {(['table', 'chart'] as const).map((view) => (
            <button
              key={view}
              aria-checked={activeView === view}
              className="inline-flex h-7 items-center gap-1 rounded-[5px] px-2 text-xs text-muted-foreground transition-colors aria-checked:bg-background aria-checked:text-foreground aria-checked:shadow-xs md:h-6"
              role="radio"
              type="button"
              onClick={() => setActiveView(view)}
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
      <div className="min-h-0 flex-1 overflow-auto p-3 sm:p-4">
        {activeView === 'table' ? (
          <table className="w-full border-separate border-spacing-0 text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                {['Metric', 'Owner', 'Q1', 'Q2', 'Δ', 'Status'].map((head) => (
                  <th
                    key={head}
                    className={cn(
                      'border-b px-1.5 py-2 font-medium first:ps-0 last:pe-0 sm:px-2 data-[num]:text-right',
                      head === 'Owner' && 'hidden sm:table-cell'
                    )}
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
                const lowerIsBetter = /\b(churn|failed|failures)\b/i.test(
                  row.metric
                );
                const favorable = lowerIsBetter ? delta < 0 : delta > 0;
                const unfavorable = lowerIsBetter ? delta > 0 : delta < 0;

                return (
                  <tr
                    key={row.id}
                    className="[&>td]:border-b [&>td]:px-1.5 [&>td]:py-2 sm:[&>td]:px-2"
                  >
                    <td className="ps-0! font-medium">
                      <div>{row.metric}</div>
                      <div className="text-xs font-normal text-muted-foreground sm:hidden">
                        {row.owner}
                      </div>
                    </td>
                    <td className="hidden text-muted-foreground sm:table-cell">
                      {row.owner}
                    </td>
                    {(['q1', 'q2'] as const).map((column) => (
                      <td key={column} className="text-right">
                        <input
                          key={`${row.id}-${column}-${artifact.revision}`}
                          aria-label={`${row.metric} ${column.toUpperCase()}`}
                          className="-me-1 h-7 w-13 rounded-md bg-transparent px-1 text-right tabular-nums ring-1 ring-transparent outline-none ring-inset hover:ring-input focus-visible:ring-2 focus-visible:ring-ring/50 sm:-me-1.5 sm:w-20 sm:px-1.5"
                          defaultValue={formatNumber(row[column])}
                          inputMode="numeric"
                          type="text"
                          onBlur={(event) =>
                            editCell(row, column, event.currentTarget)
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
                        'text-right whitespace-nowrap tabular-nums',
                        favorable && 'text-emerald-600 dark:text-emerald-400',
                        unfavorable && 'text-rose-600 dark:text-rose-400'
                      )}
                      data-slot="agent-starter-delta"
                    >
                      {formatDelta(delta)}
                    </td>
                    <td className="pe-0!">
                      <span
                        className={cn(
                          'inline-flex rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap ring-1 ring-inset',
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
            {currencyRows.length > 0 ? (
              <tfoot>
                {(() => {
                  const totalDelta = totals.q2 - totals.q1;

                  return (
                    <tr className="text-sm font-semibold [&>td]:px-1.5 [&>td]:pt-2.5 sm:[&>td]:px-2">
                      <td className="ps-0!">
                        Total ARR {CURRENCY_UNIT}
                        <span className="block text-xs font-normal text-muted-foreground sm:ms-1.5 sm:inline">
                          New + Expansion
                        </span>
                      </td>
                      <td className="hidden sm:table-cell">
                        <span className="sr-only">No owner</span>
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
                      <td
                        className={cn(
                          'text-right whitespace-nowrap tabular-nums',
                          totalDelta > 0 &&
                            'text-emerald-600 dark:text-emerald-400',
                          totalDelta < 0 && 'text-rose-600 dark:text-rose-400'
                        )}
                      >
                        {formatDelta(totalDelta)}
                      </td>
                      <td className="pe-0!">
                        <span className="sr-only">No status</span>
                      </td>
                    </tr>
                  );
                })()}
              </tfoot>
            ) : null}
          </table>
        ) : (
          (() => {
            const chartRows = table.rows.map((row) => {
              const delta = row.q2 - row.q1;
              const pct =
                row.q1 === 0
                  ? row.q2 === 0
                    ? 0
                    : 100
                  : Math.round((delta / Math.abs(row.q1)) * 100);
              const lowerIsBetter = /\b(churn|failed|failures)\b/i.test(
                row.metric
              );
              const favorable = lowerIsBetter ? delta < 0 : delta > 0;
              const unfavorable = lowerIsBetter ? delta > 0 : delta < 0;

              return { delta, favorable, pct, row, unfavorable };
            });
            const peakPct = Math.max(
              10,
              ...chartRows.map((entry) => Math.abs(entry.pct))
            );
            const axisMax = Math.ceil(peakPct / 10) * 10;

            return (
              <div
                className="flex flex-col gap-3"
                data-slot="agent-starter-chart"
              >
                <div className="flex items-center justify-between text-xs text-muted-foreground tabular-nums">
                  <span>-{axisMax}%</span>
                  <span>0%</span>
                  <span>+{axisMax}%</span>
                </div>
                <div className="flex flex-col gap-3">
                  {chartRows.map(({ favorable, pct, row, unfavorable }) => {
                    const widthPct = Math.min(
                      50,
                      (Math.abs(pct) / axisMax) * 50
                    );
                    const pctLabel = `${pct > 0 ? '+' : ''}${pct}%`;
                    const tone = favorable
                      ? 'bg-emerald-500 dark:bg-emerald-400'
                      : unfavorable
                        ? 'bg-rose-500 dark:bg-rose-400'
                        : 'bg-muted-foreground/45';

                    return (
                      <div key={row.id} className="flex flex-col gap-1">
                        <div className="flex items-baseline justify-between gap-2 text-xs">
                          <span className="truncate font-medium text-foreground">
                            {row.metric}
                          </span>
                          <div className="flex shrink-0 items-baseline gap-2 tabular-nums">
                            <span className="text-muted-foreground">
                              {formatNumber(row.q1)} → {formatNumber(row.q2)}
                            </span>
                            <span
                              className={cn(
                                'w-11 text-right font-medium',
                                favorable &&
                                  'text-emerald-600 dark:text-emerald-400',
                                unfavorable &&
                                  'text-rose-600 dark:text-rose-400',
                                !favorable &&
                                  !unfavorable &&
                                  'text-muted-foreground'
                              )}
                            >
                              {pctLabel}
                            </span>
                          </div>
                        </div>
                        <div
                          aria-label={`${row.metric}: ${formatNumber(row.q1)} to ${formatNumber(row.q2)} (${pctLabel})`}
                          className="relative h-2.5 w-full overflow-hidden rounded-full bg-muted/60"
                          role="img"
                        >
                          <div className="absolute inset-y-0 left-1/2 w-px bg-border" />
                          {pct !== 0 ? (
                            <div
                              className={cn(
                                'absolute inset-y-0',
                                pct > 0 ? 'rounded-r-full' : 'rounded-l-full',
                                tone
                              )}
                              style={
                                pct > 0
                                  ? { left: '50%', width: `${widthPct}%` }
                                  : { right: '50%', width: `${widthPct}%` }
                              }
                            />
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="flex flex-wrap items-center gap-4 pt-1 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-2 rounded-full bg-emerald-500 dark:bg-emerald-400" />
                    Favorable
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-2 rounded-full bg-rose-500 dark:bg-rose-400" />
                    At risk
                  </span>
                  <span className="ms-auto">
                    Shared scale: Q1 → Q2 % change
                  </span>
                </div>
              </div>
            );
          })()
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
  offlineQuestionnaireReply,
  offlineReply = defaultOfflineReply,
  presetPrompts,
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
  offlineQuestionnaireReply?: (
    input: OfflineQuestionnaireReplyInput
  ) => AgentReply;
  offlineReply?: (input: OfflineReplyInput) => AgentReply;
  presetPrompts?: ReadonlyArray<{ label: string; prompt: string }>;
  refSources?: readonly PromptContextSource[];
  skills?: readonly PromptSkill[];
  slots?: readonly PromptSlotSpec[];
  sources?: readonly PromptContextSource[];
  onPersistState?: (state: AgentStarterWorkspaceState) => void;
}) {
  const [state, setState] = React.useState(initialState);
  const stateRef = React.useRef(initialState);
  const [access, setAccess] = React.useState(defaultAccess);
  const [webMcp, setWebMcp] = React.useState(false);
  const [sidebarOpen, setSidebarOpen] = React.useState(false);
  const [mobilePane, setMobilePane] = React.useState<'chat' | 'workbench'>(
    'workbench'
  );
  const [workbenchUpdated, setWorkbenchUpdated] = React.useState(false);
  const mobilePaneRef = React.useRef(mobilePane);

  React.useEffect(() => {
    mobilePaneRef.current = mobilePane;
  }, [mobilePane]);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [docEpoch, setDocEpoch] = React.useState(0);
  const [focusChangeId, setFocusChangeId] = React.useState<string | null>(null);
  const timersRef = React.useRef(new Set<ReturnType<typeof setTimeout>>());
  const controllersRef = React.useRef(new Set<AbortController>());
  const activeRunRef = React.useRef<{
    cancel: () => void;
    runId: string;
  } | null>(null);
  const seqRef = React.useRef(0);
  const promptRef = React.useRef<PromptEditorHandle>(null);
  const messagesRef = React.useRef<HTMLDivElement>(null);
  const composer = usePromptComposer({
    enableStash: true,
    initialMessage: initialPrompt,
    slots,
    onFocus: () => promptRef.current?.focus(),
    onQueueEffect: (effect) => {
      if (effect.type === 'requeued-unread-steer') {
        setNotice('The run ended before reading your steer, so it is queued.');
      }
      if (effect.type === 'rejected') {
        setNotice(
          effect.reason === 'slash-command'
            ? 'Slash commands cannot steer a running agent.'
            : 'The agent could not take that message right now.'
        );
      }
    },
  });
  const activeSteerIdRef = React.useRef<string | null>(null);
  React.useLayoutEffect(() => {
    activeSteerIdRef.current = composer.state.inFlightSteer?.deliveryId ?? null;
  });

  const effectiveAccess: AgentStarterAccessMode =
    webMcp && access === 'direct' ? 'propose' : access;
  const thread =
    state.threads.find((item) => item.id === state.activeThreadId) ??
    state.threads[0];
  const artifact = thread.artifacts.find(
    (item) => item.id === thread.activeArtifactId
  );
  const model = models.find((item) => item.id === thread.modelId) ?? models[0];
  const modelLabel = model?.label ?? thread.modelId;
  const running = composer.busy;
  const pendingQuestions = thread.messages.reduce(
    (count, message) =>
      message.pendingQuestionnaire?.status === 'pending'
        ? count + message.pendingQuestionnaire.spec.questions.length
        : count,
    0
  );

  React.useEffect(() => {
    const timers = timersRef.current;
    const controllers = controllersRef.current;

    return () => {
      for (const timer of timers) clearTimeout(timer);
      for (const controller of controllers) controller.abort();
      controllers.clear();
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
    offline: () => AgentReply,
    runId?: string
  ): Promise<AgentReply | null> => {
    if (!apiEndpoint) {
      return new Promise((resolve) => {
        let settled = false;
        const timer = setTimeout(() => {
          timersRef.current.delete(timer);
          if (settled) return;
          settled = true;
          if (runId && activeRunRef.current?.runId === runId) {
            activeRunRef.current = null;
          }
          try {
            resolve(offline());
          } catch {
            resolve({ text: 'The offline reply failed. Try again.' });
          }
        }, RUN_MS);
        timersRef.current.add(timer);
        if (runId) {
          activeRunRef.current = {
            cancel: () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              timersRef.current.delete(timer);
              activeRunRef.current = null;
              resolve(null);
            },
            runId,
          };
        }
      });
    }
    const controller = new AbortController();
    controllersRef.current.add(controller);
    if (runId) {
      activeRunRef.current = {
        cancel: () => {
          controller.abort();
          activeRunRef.current = null;
        },
        runId,
      };
    }
    const reply = await fetchStarterReply(
      apiEndpoint,
      threadId,
      request,
      headers,
      controller.signal
    );
    controllersRef.current.delete(controller);
    if (runId && activeRunRef.current?.runId === runId) {
      activeRunRef.current = null;
    }
    return reply;
  };

  const stopRun = () => {
    const active = activeRunRef.current;
    if (!active) return;
    dispatchQueue({ runId: active.runId, type: 'stop-reached-run' });
    active.cancel();
  };

  const dispatchQueue = (action: PromptQueueAction) => {
    const effect = composer.dispatchQueue(action);

    if (effect?.type === 'dispatch-foreground') void startRun(effect.item);
    if (effect?.type === 'dispatch-steer') {
      const { deliveryId, item, runId } = effect;
      const threadId = stateRef.current.activeThreadId;

      activeSteerIdRef.current = deliveryId;
      after(STEER_READ_MS, () => {
        if (activeSteerIdRef.current !== deliveryId) return;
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

    return effect;
  };

  const applyAgentArtifactUpdate = (
    threadId: string,
    update: AgentArtifactUpdate | undefined
  ) => {
    if (!update || effectiveAccess === 'read') return;
    const targetThread = stateRef.current.threads.find(
      (entry) => entry.id === threadId
    );
    const targetArtifact = targetThread?.artifacts.find(
      (entry) => entry.id === update.artifactId
    );

    if (!targetArtifact || targetArtifact.owner !== 'snapshot') return;
    commitArtifact(
      threadId,
      update.artifactId,
      update.payload,
      update.checkpointLabel
    );
    if (targetArtifact.kind === 'doc') {
      setFocusChangeId(update.focusChangeId ?? null);
      setDocEpoch((prev) => prev + 1);
    }
    if (mobilePaneRef.current !== 'workbench') {
      setWorkbenchUpdated(true);
    }
  };

  async function startRun(item: PromptQueueItem) {
    const { current } = stateRef;
    const runThread =
      current.threads.find((entry) => entry.id === current.activeThreadId) ??
      current.threads[0];
    const runArtifact = runThread.artifacts.find(
      (entry) => entry.id === runThread.activeArtifactId
    );
    const runDocArtifact = runThread.artifacts.find(
      (entry) => entry.kind === 'doc' && entry.owner === 'snapshot'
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
      () => {
        const liveThread =
          stateRef.current.threads.find((entry) => entry.id === runThread.id) ??
          runThread;
        const liveArtifact = liveThread.artifacts.find(
          (entry) => entry.id === liveThread.activeArtifactId
        );
        const liveDocArtifact = liveThread.artifacts.find(
          (entry) => entry.kind === 'doc' && entry.owner === 'snapshot'
        );

        return offlineReply({
          access: effectiveAccess,
          artifact:
            liveArtifact?.owner === 'snapshot' ? liveArtifact : undefined,
          artifactTitle:
            liveArtifact?.title ?? runArtifact?.title ?? 'the workspace',
          docArtifact:
            liveDocArtifact?.owner === 'snapshot'
              ? liveDocArtifact
              : runDocArtifact?.owner === 'snapshot'
                ? runDocArtifact
                : undefined,
          modelLabel: runModel?.label ?? 'Agent',
          refIds,
          skillIds,
          text: item.message,
        });
      },
      runId
    );

    if (reply === null) {
      const effect = dispatchQueue({ runId, type: 'run-ended' });
      if (!effect) {
        setNotice('Stopped the current run.');
      }
      return;
    }

    setNotice(null);
    applyAgentArtifactUpdate(runThread.id, reply.artifactUpdate);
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

  const send = (event: React.SyntheticEvent<HTMLFormElement>) => {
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

  const runPresetPrompt = (prompt: string) => {
    if (running) return;
    setNotice(null);
    const id = nextId('preset');
    const item: PromptQueueItem = {
      createdAt: clockNow(),
      id,
      message: prompt,
      pinnedSkillIds: [],
    };
    if (
      dispatchQueue({ clientMutationId: id, item, type: 'submit' })?.type ===
      'rejected'
    ) {
      return;
    }
    composer.commit(prompt);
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
      () => {
        const liveThread = stateRef.current.threads.find(
          (entry) => entry.id === threadId
        );
        const liveDocArtifact = liveThread?.artifacts.find(
          (entry) => entry.kind === 'doc' && entry.owner === 'snapshot'
        );
        const liveModel =
          models.find((entry) => entry.id === liveThread?.modelId) ?? models[0];

        if (offlineQuestionnaireReply) {
          return offlineQuestionnaireReply({
            access: effectiveAccess,
            answers,
            docArtifact:
              liveDocArtifact?.owner === 'snapshot'
                ? liveDocArtifact
                : undefined,
            modelLabel: liveModel?.label ?? 'Agent',
            submission,
          });
        }

        return {
          text: `Got it: ${answers
            .map((item) => item.answer.toLowerCase())
            .filter(Boolean)
            .join('; ')}. Recorded your answers in this thread.`,
          traceSummary: 'Received ask_user answers',
        };
      }
    );

    if (!reply) return;

    applyAgentArtifactUpdate(threadId, reply.artifactUpdate);

    const targetModelId =
      stateRef.current.threads.find((entry) => entry.id === threadId)
        ?.modelId ?? thread.modelId;

    appendMessage(threadId, {
      createdAtMs: clockNow(),
      id: nextId('reply'),
      modelId: targetModelId,
      role: 'assistant',
      text: reply.text,
      ...(reply.traceSummary ? { traceSummary: reply.traceSummary } : {}),
    });
  };

  const insertIntoComposer = (text: string) => {
    composer.editorProps.onChange(
      composer.draft.trim() ? `${text}\n${composer.draft}` : text
    );
    setMobilePane('chat');
    promptRef.current?.focus();
  };

  const closeSidebarWhenNarrow = () => {
    if (!window.matchMedia(WIDE_QUERY).matches) setSidebarOpen(false);
  };

  const accessMode =
    ACCESS_MODES.find((mode) => mode.value === effectiveAccess) ??
    ACCESS_MODES[0];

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

  const settings = (
    <div className="flex flex-col text-sm">
      <div className="flex flex-col gap-0.5 p-1.5">
        <span className="px-2 pt-1 pb-1.5 text-xs font-medium text-muted-foreground">
          Model
        </span>
        <div aria-label="Model" className="flex flex-col" role="radiogroup">
          {models.map((item) => (
            <button
              key={item.id}
              aria-checked={item.id === thread.modelId}
              className="flex items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted aria-checked:font-medium"
              role="radio"
              type="button"
              onClick={() => {
                if (item.id === thread.modelId) return;
                apply({
                  modelId: item.id,
                  threadId: thread.id,
                  type: 'set-thread-model',
                  updatedAtMs: clockNow(),
                });
              }}
            >
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              <span className="text-xs font-normal text-muted-foreground">
                {item.provider}
              </span>
              <CheckIcon
                className={cn(
                  'size-3.5 shrink-0',
                  item.id === thread.modelId ? 'text-foreground' : 'invisible'
                )}
              />
            </button>
          ))}
        </div>
        {!apiEndpoint ? (
          <p className="px-2 pt-1 text-xs text-muted-foreground">
            Offline scripted preview. Connect an API key in Plate Agent for live
            models.
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5 border-t p-3">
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
        <p className="text-xs text-muted-foreground">{accessMode.hint}</p>
      </div>
      <div className="flex items-center gap-2 border-t p-3 text-xs">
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
          className="data-[state=unchecked]:border-muted-foreground/30 data-[state=unchecked]:bg-muted-foreground/35 [&_[data-slot=switch-thumb]]:shadow-xs"
          size="sm"
          onCheckedChange={setWebMcp}
        />
      </div>
    </div>
  );

  return (
    <div
      className={cn(
        'relative flex h-full min-h-0 w-full overflow-hidden rounded-xl border bg-background text-foreground',
        className
      )}
      data-slot="agent-starter"
    >
      {sidebarOpen ? (
        <>
          {/* Below `lg` the sidebar is a drawer over the panes. */}
          <button
            aria-label="Close sidebar"
            className="absolute inset-0 z-20 bg-foreground/10 lg:hidden"
            type="button"
            onClick={() => setSidebarOpen(false)}
          />
          <aside
            className="absolute inset-y-0 start-0 z-30 flex w-64 max-w-[85%] flex-col border-e bg-background shadow-lg lg:static lg:z-auto lg:w-60 lg:shrink-0 lg:bg-muted/30 lg:shadow-none"
            data-slot="agent-starter-sidebar"
            data-state="open"
          >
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
                  closeSidebarWhenNarrow();
                  setMobilePane('chat');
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
              className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-2"
            >
              {state.threads.map((item) => (
                <button
                  key={item.id}
                  aria-current={item.id === thread.id ? 'page' : undefined}
                  className="group/thread flex min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-muted aria-[current=page]:bg-background aria-[current=page]:shadow-xs aria-[current=page]:ring-1 aria-[current=page]:ring-border"
                  data-slot="agent-starter-thread"
                  type="button"
                  onClick={() => {
                    apply({ threadId: item.id, type: 'select-thread' });
                    closeSidebarWhenNarrow();
                  }}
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
          </aside>
        </>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1">
          <section
            aria-label="Chat"
            className={cn(
              'group/chat min-h-0 min-w-0 flex-1 flex-col lg:flex lg:w-[34%] lg:max-w-[420px] lg:flex-none lg:border-e',
              mobilePane === 'chat' ? 'flex' : 'hidden'
            )}
            data-slot="agent-starter-chat"
          >
            <header className="flex h-11 shrink-0 items-center gap-1.5 border-b px-2.5">
              {sidebarOpen ? null : (
                <Button
                  aria-label="Expand sidebar"
                  className="-ms-0.5 shrink-0"
                  size="icon-sm"
                  variant="ghost"
                  onClick={() => setSidebarOpen(true)}
                >
                  <Columns2Icon />
                </Button>
              )}
              <h2 className="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight">
                {thread.title}
              </h2>
              <Popover>
                <PopoverTrigger
                  aria-label={`Agent settings: ${modelLabel}, ${accessMode.label} access`}
                  className="h-7 max-w-[60%] shrink-0 gap-1 px-2 text-xs font-normal"
                  render={
                    <Button
                      data-slot="agent-starter-settings"
                      size="sm"
                      variant="outline"
                    />
                  }
                >
                  <PlateAiIcon className="size-3 shrink-0" />
                  <span className="truncate">{modelLabel}</span>
                  <span className="hidden shrink-0 text-muted-foreground sm:inline">
                    · {accessMode.label}
                  </span>
                  <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
                </PopoverTrigger>
                <PopoverContent align="end" className="w-72 p-0">
                  {settings}
                </PopoverContent>
              </Popover>
            </header>

            <MessageScrollerProvider
              key={thread.id}
              autoScroll
              defaultScrollPosition="end"
            >
              <ScrollToEndOnAppend count={thread.messages.length} />
              <MessageScroller className="min-h-0 flex-1">
                {/* Fades lines that scroll under the header instead of
                    slicing them in half. */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 top-0 z-10 h-4 bg-linear-to-b from-background to-transparent"
                />
                <MessageScrollerViewport ref={messagesRef}>
                  <MessageScrollerContent className="gap-3 px-3.5 pt-4 pb-3.5">
                    {thread.messages.length === 0 ? (
                      <Marker className="m-auto w-auto" variant="default">
                        <MarkerIcon>
                          <PlateAiIcon blink />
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
                            <div className="mt-0.5 flex size-6 shrink-0 items-center justify-center text-foreground">
                              <PlateAiIcon className="size-5" still />
                            </div>
                            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                              <Bubble
                                className="relative pe-7"
                                data-cite-kind="assistant"
                                data-cite-source={message.id}
                                variant="ghost"
                              >
                                <BubbleContent>{message.text}</BubbleContent>
                                <PromptCiteReplyButton
                                  className="absolute top-0 right-0"
                                  sourceId={message.id}
                                  text={message.text}
                                  onCite={(cite) =>
                                    promptRef.current?.cite(cite)
                                  }
                                />
                              </Bubble>
                              {message.traceSummary ? (
                                <TraceSummary summary={message.traceSummary} />
                              ) : null}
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
                        <MarkerContent className="flex items-center gap-2">
                          <span>{model?.label ?? 'Agent'} is working…</span>
                          <Button
                            className="h-6 gap-1 px-2 text-xs"
                            data-slot="agent-starter-stop"
                            size="sm"
                            type="button"
                            variant="ghost"
                            onClick={stopRun}
                          >
                            <SquareIcon className="size-2.5 fill-current" />
                            Stop
                          </Button>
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
                {...composer.railProps}
                showStatus
                onBehaviorChange={composer.setBehavior}
                onEditLatest={composer.editLatest}
                onSteer={(itemId) =>
                  dispatchQueue({
                    deliveryId: nextId('promote'),
                    itemId,
                    type: 'promote-next',
                  })
                }
              />
              {hint ? (
                <p className="px-1 text-xs text-muted-foreground" role="status">
                  {hint}
                </p>
              ) : null}
              {presetPrompts && presetPrompts.length > 0 ? (
                <div
                  className="flex flex-wrap gap-1.5"
                  data-slot="agent-starter-presets"
                >
                  {presetPrompts.map((preset) => (
                    <button
                      key={preset.label}
                      className="inline-flex h-6 items-center rounded-full border bg-background px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                      data-slot="agent-starter-preset"
                      disabled={running}
                      title={preset.prompt}
                      type="button"
                      onClick={() => runPresetPrompt(preset.prompt)}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              ) : null}
              <InputGroup className="bg-background">
                {composer.pinned.length > 0 ||
                composer.attachments.length > 0 ? (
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
                  menuPlacement="top"
                  aria-label="Message the agent"
                  citeContainerRef={messagesRef}
                  className="max-h-32 min-h-10 overflow-y-auto px-3 py-2"
                  markdownReveal
                  placeholder={
                    'Ask the agent · @\u00A0sources · #\u00A0refs · $\u00A0skills'
                  }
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
                      className="ms-auto h-7 shrink-0 rounded-full ps-3 pe-2.5 group-has-data-[primary-action=submit]/chat:border group-has-data-[primary-action=submit]/chat:border-input group-has-data-[primary-action=submit]/chat:bg-background group-has-data-[primary-action=submit]/chat:text-muted-foreground group-has-data-[primary-action=submit]/chat:shadow-xs group-has-data-[primary-action=submit]/chat:hover:bg-accent group-has-data-[primary-action=submit]/chat:hover:text-accent-foreground"
                      disabled={
                        !composer.draft.trim() &&
                        composer.attachments.length === 0
                      }
                      size="sm"
                      type="submit"
                      variant="default"
                    >
                      {running
                        ? composer.state.followUpBehavior === 'steer'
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
            className={cn(
              'min-h-0 min-w-0 flex-1 flex-col bg-muted/20 lg:flex',
              mobilePane === 'workbench' ? 'flex' : 'hidden'
            )}
            data-slot="agent-starter-workbench"
          >
            <div className="flex h-11 shrink-0 items-center gap-2 border-b bg-background px-2">
              <Tabs
                className="min-w-0"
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
                <TabsList
                  className="no-scrollbar max-w-full overflow-x-auto"
                  variant="line"
                >
                  {ARTIFACT_TABS.map((tab) => (
                    <TabsTrigger
                      key={tab.kind}
                      className="gap-1 px-1.5 text-xs sm:gap-1.5 sm:px-2 max-sm:[&_svg]:hidden"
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
                <div className="ms-auto flex shrink-0 items-center gap-1 sm:gap-1.5">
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
                        <PopoverTrigger
                          aria-label="Checkpoints"
                          render={<Button size="icon-sm" variant="ghost" />}
                        >
                          <RotateCcwIcon />
                        </PopoverTrigger>
                        <PopoverContent align="end" className="w-72 p-1.5">
                          <div className="px-2 pt-1 pb-2 text-xs font-medium text-muted-foreground">
                            Checkpoints
                          </div>
                          <ol
                            className="flex max-h-72 flex-col gap-0.5 overflow-y-auto"
                            data-slot="agent-starter-checkpoints"
                          >
                            {[...artifact.checkpoints]
                              .reverse()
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
                    agentName={modelLabel}
                    artifact={artifact}
                    preferredChangeId={focusChangeId}
                    onCommit={(payload) => {
                      setFocusChangeId(null);
                      commitActive(payload, 'Doc edited');
                    }}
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
                  <TablePane
                    key={artifact.id}
                    artifact={artifact}
                    onCommit={commitActive}
                  />
                )
              ) : (
                <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                  This artifact is shared live. Open it in its room.
                </div>
              )}
            </div>
          </section>
        </div>

        <div
          aria-label="Workspace panes"
          className="grid shrink-0 grid-cols-2 gap-1 border-t bg-background p-1.5 lg:hidden"
          data-slot="agent-starter-pane-switcher"
          role="group"
        >
          {(['workbench', 'chat'] as const).map((pane) => (
            <button
              key={pane}
              aria-pressed={mobilePane === pane}
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md text-sm font-medium text-muted-foreground transition-colors hover:text-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
              type="button"
              onClick={() => {
                setMobilePane(pane);
                if (pane === 'workbench') setWorkbenchUpdated(false);
              }}
            >
              {pane === 'workbench' ? (
                <>
                  <FileTextIcon className="size-4" />
                  Workbench
                  {workbenchUpdated && mobilePane !== 'workbench' ? (
                    <Badge
                      className="h-5 px-1.5 text-[11px]"
                      data-slot="agent-starter-workbench-cue"
                    >
                      Updated
                    </Badge>
                  ) : null}
                </>
              ) : (
                <>
                  <MessageSquareTextIcon className="size-4" />
                  Chat
                  {pendingQuestions > 0 && mobilePane !== 'chat' ? (
                    <Badge
                      className="h-5 px-1.5 text-[11px]"
                      data-slot="agent-starter-pending-cue"
                    >
                      {pendingQuestions}{' '}
                      {pendingQuestions === 1 ? 'question' : 'questions'}
                    </Badge>
                  ) : null}
                </>
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
