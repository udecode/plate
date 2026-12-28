import {
  BlockquotePlugin,
  childrenGet,
  createEditor,
  type Descendant,
  type Editor,
  type ElementNode,
  HeadingPlugin,
  historyClear,
  HorizontalRulePlugin,
  isElementNode,
  ListPlugin,
  nodesById,
  nodesReplaceChildren,
  nodesSet,
  nodeText,
  ParagraphPlugin,
  type Plugin,
  valueReplace,
} from 'platejs';
import {
  createHistoryCoordinator,
  type HistoryCoordinator,
} from 'platejs/history';
import {
  MarkdownPlugin,
  markdownSerialize,
  markdownStream,
  type MarkdownStream,
} from 'platejs/markdown';
import { SyncPlugin } from 'platejs/sync';
import {
  createSyncServer,
  loopbackTransport,
  memoryStorage,
  type SyncServer,
} from 'platejs/sync/server';
import remarkGfm from 'remark-gfm';

export const INITIAL_PROMPT = 'Make our festival poster';

export const INITIAL_REPLY_MARKDOWN = [
  '## Lineup',
  '',
  '* [x] Luna',
  '* [ ] Echo',
].join('\n');

export const EDITABLE_AI_REPLY_ROOM = 'editable-ai-reply-demo';

export const EDITABLE_AI_REPLY_SCHEMA = {
  id: EDITABLE_AI_REPLY_ROOM,
  version: 1,
} as const;

export const INITIAL_HEADING_ID = 'reply-heading-lineup';
export const INITIAL_OPTION_IDS = ['reply-opt-luna', 'reply-opt-echo'] as const;

export type ReplyPhase = 'interactive' | 'streaming' | 'submitted';

export type LineupOption = Readonly<{
  checked: boolean;
  id: string;
  isCustom: boolean;
  label: string;
}>;

export type LineupReplySnapshot = Readonly<{
  hasEmptyDraftRow: boolean;
  heading: string;
  options: readonly LineupOption[];
}>;

export type UiSubmitEvent = Readonly<{
  baseRevision: number;
  callId: string;
  requestId: string;
  selectedItems: readonly LineupOption[];
  unselectedItems: readonly LineupOption[];
}>;

export type UiSubmitResult =
  | Readonly<{ accepted: true; event: UiSubmitEvent }>
  | Readonly<{
      accepted: false;
      reason:
        | 'already-submitted'
        | 'duplicate-request'
        | 'empty-selection'
        | 'not-ready';
    }>;

const CORE_MARKDOWN_PLUGIN = MarkdownPlugin.configure({
  initialState: {
    remarkPlugins: [remarkGfm],
  },
});

export const CORE_PLUGINS: readonly Plugin[] = [
  ParagraphPlugin,
  HeadingPlugin,
  BlockquotePlugin,
  HorizontalRulePlugin,
  ListPlugin,
  CORE_MARKDOWN_PLUGIN,
];

/** Headless Plate editor configured with GFM Markdown for parsing and streaming. */
export function createMarkdownParserEditor(): Editor {
  return createEditor({
    plugins: CORE_PLUGINS,
    schema: EDITABLE_AI_REPLY_SCHEMA,
  });
}

function assignStableSeedIds(nodes: readonly Descendant[]): ElementNode[] {
  let taskIndex = 0;

  return nodes
    .filter((node): node is ElementNode => isElementNode(node))
    .map((node) => {
      if (node.type === 'heading') {
        return { ...node, id: INITIAL_HEADING_ID };
      }

      if (node.listType === 'task') {
        const seedId =
          INITIAL_OPTION_IDS[taskIndex] ?? `reply-opt-seed-${taskIndex}`;
        taskIndex += 1;

        return {
          ...node,
          checked: node.checked === true,
          id: seedId,
          indent:
            typeof node.indent === 'number' && node.indent > 0
              ? node.indent
              : 1,
          listStyle: 'no-strikethrough',
          listType: 'task',
        };
      }

      return node;
    });
}

/** Parses the initial scripted GFM reply through Plate's real markdownStream. */
export function parseInitialLineupDocument(
  source = INITIAL_REPLY_MARKDOWN
): ElementNode[] {
  const parser = createMarkdownParserEditor();

  try {
    const stream = markdownStream(parser);
    stream.set(source);
    const result = stream.finish();
    stream.reset();

    if (!result.ok) {
      return [];
    }

    return assignStableSeedIds(result.slice.content);
  } finally {
    parser.destroy();
  }
}

export function extractLineupSnapshot(
  editor: Editor,
  originalOptionIds: ReadonlySet<string>
): LineupReplySnapshot {
  const children = childrenGet(editor);
  let heading = '';
  let hasEmptyDraftRow = false;
  const options: LineupOption[] = [];

  for (const node of children) {
    if (!isElementNode(node)) continue;

    if (node.type === 'heading') {
      const text = nodeText(node).trim();
      if (text) heading = text;
      continue;
    }

    if (node.listType !== 'task') continue;

    const label = nodeText(node).trim();
    const id =
      typeof node.id === 'string' && node.id.length > 0
        ? node.id
        : String(editor.key(node));

    if (!label) {
      hasEmptyDraftRow = true;
      continue;
    }

    options.push({
      checked: node.checked === true,
      id,
      isCustom: !originalOptionIds.has(id),
      label,
    });
  }

  return {
    hasEmptyDraftRow,
    heading,
    options,
  };
}

/** Toggles a structured task item's `checked` boolean by stable node ID. */
export function toggleLineupOptionById(
  editor: Editor,
  optionId: string,
  nextChecked?: boolean
): boolean | null {
  if (editor.state.readOnly) return null;

  const entry = nodesById(editor, optionId);
  if (!entry || !isElementNode(entry.node) || entry.node.listType !== 'task') {
    return null;
  }

  const target = nextChecked ?? entry.node.checked !== true;
  if (entry.node.checked === target) return target;

  editor.update({ history: 'new-batch' }, (tx) => {
    nodesSet(tx, { checked: target }, { at: entry.path });
  });

  return target;
}

/** Exports the shared structured reply back to clean ordinary GFM Markdown. */
export function exportLineupMarkdown(editor: Editor): string {
  const result = markdownSerialize(editor);

  return result.ok ? result.data.trim() : '';
}

export type StreamApplyState = Readonly<{
  ids: readonly string[];
  nodes: readonly ElementNode[];
}>;

export const EMPTY_STREAM_APPLY_STATE: StreamApplyState = {
  ids: [],
  nodes: [],
};

const PARTIAL_TASK_PREFIX_RE = /^\[[ xX]?$/;

function normalizeStreamedNodes(
  rawNodes: readonly Descendant[]
): ElementNode[] {
  const normalized: ElementNode[] = [];

  for (const node of rawNodes) {
    if (!isElementNode(node)) continue;

    if (node.listType === 'bulleted') {
      const trimmed = nodeText(node).trim();

      if (trimmed === '[x]' || trimmed === '[X]') {
        normalized.push({
          ...node,
          checked: true,
          children: [{ text: '' }],
          listType: 'task',
        });
        continue;
      }

      if (trimmed === '[ ]') {
        normalized.push({
          ...node,
          checked: false,
          children: [{ text: '' }],
          listType: 'task',
        });
        continue;
      }

      if (trimmed === '' || PARTIAL_TASK_PREFIX_RE.test(trimmed)) {
        continue;
      }
    }

    normalized.push(node);
  }

  return assignStableSeedIds(normalized);
}

/**
 * Reconciles incremental `markdownStream` output onto a live synced editor
 * without replacing untouched prefix blocks or polluting undo history.
 */
export function applyStreamedNodesToEditor(
  editor: Editor,
  prev: StreamApplyState,
  rawNodes: readonly Descendant[]
): StreamApplyState {
  const incoming = normalizeStreamedNodes(rawNodes);
  if (incoming.length === 0) return prev;

  const currentChildren = childrenGet(editor);
  let common = 0;

  while (
    common < incoming.length &&
    common < prev.nodes.length &&
    common < currentChildren.length
  ) {
    const prevNode = prev.nodes[common];
    const nextNode = incoming[common];
    const liveNode = currentChildren[common];

    if (
      isElementNode(liveNode) &&
      liveNode.id === prev.ids[common] &&
      prevNode.type === nextNode.type &&
      prevNode.listType === nextNode.listType &&
      prevNode.checked === nextNode.checked &&
      nodeText(prevNode) === nodeText(nextNode)
    ) {
      common += 1;
    } else {
      break;
    }
  }

  if (common === incoming.length && common === currentChildren.length) {
    return prev;
  }

  editor.update({ history: 'skip' }, (tx) => {
    if (common === 0) {
      valueReplace(tx, { children: incoming });
    } else {
      nodesReplaceChildren(tx, incoming.slice(common), {
        at: [],
        index: common,
      });
    }
  });

  const updatedChildren = childrenGet(editor);

  return {
    ids: updatedChildren.map((child) =>
      isElementNode(child) && typeof child.id === 'string'
        ? child.id
        : String(editor.key(child))
    ),
    nodes: incoming,
  };
}

/** Splits scripted Markdown into realistic small streaming chunks. */
export function chunkMarkdownForStream(
  source = INITIAL_REPLY_MARKDOWN,
  chunkSize = 2
): string[] {
  const chars = Array.from(source);
  const chunks: string[] = [];

  for (let i = 0; i < chars.length; i += chunkSize) {
    chunks.push(chars.slice(i, i + chunkSize).join(''));
  }

  return chunks;
}

export type StreamDriverCallbacks = Readonly<{
  onChunk: (nodes: readonly Descendant[], draft: string) => void;
  onFinish: (nodes: readonly Descendant[]) => void;
}>;

/**
 * Feeds chunks sequentially through Plate's real `markdownStream` consumer.
 * Respects `AbortSignal` so canceled runs never emit a stale commit.
 */
export async function runMarkdownReplyStream(
  options: Readonly<{
    chunks: readonly string[];
    delayMs: number;
    parser: Editor;
    signal: AbortSignal;
  }> &
    StreamDriverCallbacks
): Promise<boolean> {
  const stream: MarkdownStream = markdownStream(options.parser);
  let draft = '';

  try {
    for (let index = 0; index < options.chunks.length; index += 1) {
      if (options.signal.aborted) {
        stream.reset();
        return false;
      }

      if (index > 0 && options.delayMs > 0) {
        await waitWithAbort(options.delayMs, options.signal);
        if (options.signal.aborted) {
          stream.reset();
          return false;
        }
      }

      draft += options.chunks[index];
      const snap = stream.set(draft);
      if (snap.ok) {
        options.onChunk(snap.nodes, draft);
      }
    }

    if (options.signal.aborted) {
      stream.reset();
      return false;
    }

    const finished = stream.finish();
    stream.reset();

    if (finished.ok) {
      options.onFinish(finished.slice.content);
      return true;
    }

    return false;
  } catch {
    stream.reset();
    return false;
  }
}

function waitWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export type EditableAiReplyRoom = Readonly<{
  clearHistory: () => void;
  destroy: () => void;
  getRevision: () => number;
  history: HistoryCoordinator;
  leftEditor: Editor;
  originalOptionIds: ReadonlySet<string>;
  rightEditor: Editor;
  room: string;
  server: SyncServer;
}>;

export type CreateEditableAiReplyRoomOptions = Readonly<{
  createSyncPlugin?: (
    options: Readonly<{
      room: string;
      transport: ReturnType<typeof loopbackTransport>;
    }>
  ) => Plugin;
  initialValue?: readonly ElementNode[];
  leftPlugins?: readonly Plugin[];
  rightPlugins?: readonly Plugin[];
  room?: string;
}>;

/**
 * Spins up an in-memory authoritative OT SyncServer with two real Plate editors
 * connected through loopback transports (`you` on the left, `maya` on the right).
 */
export function createEditableAiReplyRoom(
  options: CreateEditableAiReplyRoomOptions = {}
): EditableAiReplyRoom {
  const room = options.room ?? EDITABLE_AI_REPLY_ROOM;
  const seed = options.initialValue
    ? structuredClone(options.initialValue)
    : parseInitialLineupDocument();
  const makeSync =
    options.createSyncPlugin ??
    ((
      syncOpts: Readonly<{
        room: string;
        transport: ReturnType<typeof loopbackTransport>;
      }>
    ) => SyncPlugin.create(syncOpts));

  const server = createSyncServer({
    authorize: ({ token }) => ({
      access: 'edit',
      actor: token ?? 'anon',
      decide: false,
    }),
    editor: () =>
      createEditor({
        id: `${room}-server`,
        initialValue: structuredClone(seed),
        plugins: CORE_PLUGINS,
        schema: EDITABLE_AI_REPLY_SCHEMA,
      }),
    storage: memoryStorage(),
  });

  const leftPlugins = options.leftPlugins ?? CORE_PLUGINS;
  const rightPlugins = options.rightPlugins ?? CORE_PLUGINS;

  const leftEditor = createEditor({
    id: `${room}-you`,
    initialValue: structuredClone(seed),
    plugins: [
      ...leftPlugins,
      makeSync({
        room,
        transport: loopbackTransport(server, { room, token: 'you' }),
      }),
    ],
    schema: EDITABLE_AI_REPLY_SCHEMA,
    userId: 'you',
  });

  const rightEditor = createEditor({
    id: `${room}-maya`,
    initialValue: structuredClone(seed),
    plugins: [
      ...rightPlugins,
      makeSync({
        room,
        transport: loopbackTransport(server, { room, token: 'maya' }),
      }),
    ],
    schema: EDITABLE_AI_REPLY_SCHEMA,
    userId: 'maya',
  });

  const history = createHistoryCoordinator({
    ensureMounted: () => true,
    id: `${room}-history`,
  });
  const detachLeft = history.attach('left', leftEditor, { label: 'Markdown' });
  const detachRight = history.attach('right', rightEditor, {
    label: 'Collaborator',
  });
  history.setActive(null);

  return {
    clearHistory: () => {
      historyClear(leftEditor);
      historyClear(rightEditor);
      history.clear();
    },
    destroy: () => {
      detachLeft();
      detachRight();
      history.destroy();
      leftEditor.destroy();
      rightEditor.destroy();
      server.close();
    },
    getRevision: () => server.getRoom(room).getRevision(),
    history,
    leftEditor,
    originalOptionIds: new Set(INITIAL_OPTION_IDS),
    rightEditor,
    room,
    server,
  };
}

/**
 * Enforces single-submit, deduplicated, revision-pinned `ui.submit` semantics
 * for a pending interactive AI reply.
 */
export class ReplySubmissionController {
  private callId: string;
  private phase: ReplyPhase;
  private readonly seenRequestIds = new Set<string>();
  private submittedEvent: UiSubmitEvent | null = null;

  constructor(initialPhase: ReplyPhase = 'interactive', callId = 'call-1') {
    this.phase = initialPhase;
    this.callId = callId;
  }

  getPhase(): ReplyPhase {
    return this.phase;
  }

  getCallId(): string {
    return this.callId;
  }

  getSubmittedEvent(): UiSubmitEvent | null {
    return this.submittedEvent;
  }

  setPhase(next: ReplyPhase): void {
    if (next === 'submitted') return;
    this.phase = next;
    if (next === 'streaming') {
      this.submittedEvent = null;
    }
  }

  reopen(
    nextCallId: string,
    nextPhase: 'interactive' | 'streaming' = 'interactive'
  ): void {
    this.callId = nextCallId;
    this.phase = nextPhase;
    this.submittedEvent = null;
  }

  submit(
    params: Readonly<{
      baseRevision: number;
      requestId: string;
      snapshot: LineupReplySnapshot;
    }>
  ): UiSubmitResult {
    if (this.seenRequestIds.has(params.requestId)) {
      return { accepted: false, reason: 'duplicate-request' };
    }

    if (this.phase === 'submitted' || this.submittedEvent !== null) {
      return { accepted: false, reason: 'already-submitted' };
    }

    if (this.phase !== 'interactive') {
      return { accepted: false, reason: 'not-ready' };
    }

    const selectedItems = params.snapshot.options.filter(
      (item) => item.checked
    );
    const unselectedItems = params.snapshot.options.filter(
      (item) => !item.checked
    );

    if (selectedItems.length === 0) {
      return { accepted: false, reason: 'empty-selection' };
    }

    this.seenRequestIds.add(params.requestId);
    const event: UiSubmitEvent = {
      baseRevision: params.baseRevision,
      callId: this.callId,
      requestId: params.requestId,
      selectedItems,
      unselectedItems,
    };

    this.submittedEvent = event;
    this.phase = 'submitted';

    return { accepted: true, event };
  }
}
