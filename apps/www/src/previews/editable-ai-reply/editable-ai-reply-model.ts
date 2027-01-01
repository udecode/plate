import { nanoid } from 'nanoid';
import {
  BlockquotePlugin,
  byId,
  createEditor,
  type Editor,
  type ElementNode,
  elementOf,
  hasEdits,
  HeadingPlugin,
  historyOf,
  HorizontalRulePlugin,
  isElementNode,
  ListPlugin,
  type NodeJSON,
  type NodeKey,
  ParagraphPlugin,
  type Plugin,
  replace,
  setProps,
  span,
  valueOf,
  widthOf,
} from 'platejs';
import {
  createHistoryCoordinator,
  type HistoryCoordinator,
} from 'platejs/history';
import {
  MarkdownPlugin,
  serializeMarkdown,
  markdownStream,
  type MarkdownStream,
} from 'platejs/markdown';
import { loopbackTransport, memoryStore, SyncPlugin } from 'platejs/sync';
import { createSyncServer, type SyncServer } from 'platejs/sync/server';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

export const INITIAL_PROMPT = 'Make our festival poster';

export const INITIAL_REPLY_MARKDOWN = [
  '## Night Signal · Lineup',
  '',
  '* [x] Luna — Main Stage · 21:00',
  '* [x] Vesper — Warehouse · 22:30',
  '* [x] Solis — Rooftop · 23:45',
  '* [ ] Echo — Main Stage · 01:00',
  '* [ ] Kora — Warehouse · 02:15',
].join('\n');

export const EDITABLE_AI_REPLY_ROOM = 'editable-ai-reply-demo';

export const EDITABLE_AI_REPLY_SCHEMA = {
  id: EDITABLE_AI_REPLY_ROOM,
  version: 1,
} as const;

export const INITIAL_HEADING_ID = 'reply-heading-lineup';
export const INITIAL_OPTION_IDS = [
  'reply-opt-luna',
  'reply-opt-vesper',
  'reply-opt-solis',
  'reply-opt-echo',
  'reply-opt-kora',
] as const;

/** Marks the acts that the reply wrote. A row without it was typed by a person. */
const REPLY_OPTION_PREFIX = 'reply-opt-';

const isReplyOption = (node: NodeJSON): boolean =>
  typeof node.id === 'string' && node.id.startsWith(REPLY_OPTION_PREFIX);

/** Names a row in both panes. A typed row has no id, and its sync key is the same for every peer. */
export function optionIdOf(key: NodeKey, node: NodeJSON): string {
  return typeof node.id === 'string' && node.id
    ? node.id
    : key.slice(key.lastIndexOf('\u0000') + 1);
}

export type ReplyPhase = 'interactive' | 'streaming' | 'submitted';

export type LineupOption = Readonly<{
  checked: boolean;
  id: string;
  isCustom: boolean;
  /** The artist alone. `stage` and `time` are empty when the line names neither. */
  label: string;
  stage: string;
  time: string;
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

const PART_SEPARATOR_RE = /\s*[—–][\s·—–-]*|(?:^|\s+)[·-](?:[\s·-]+|$)/u;

/** Dropping empty parts keeps a half-typed `Nova —` from showing its separator. */
const splitParts = (line: string): string[] =>
  line
    .split(PART_SEPARATOR_RE)
    .map((part) => part.trim())
    .filter(Boolean);

/** Reads `Artist — Stage · Time`, where everything after the artist is optional. */
export function parseActLine(
  line: string
): Pick<LineupOption, 'label' | 'stage' | 'time'> {
  const [label = '', stage = '', ...rest] = splitParts(line);

  return { label, stage, time: rest.join(' · ') };
}

/** Reads `Event · Section`. A heading without a separator is all title. */
export function parseLineupHeading(
  heading: string
): Readonly<{ section: string; title: string }> {
  const [title = 'Lineup', ...rest] = splitParts(heading);

  return { section: rest.join(' · '), title };
}

const CORE_MARKDOWN_PLUGIN = MarkdownPlugin.configure({
  syntax: { gfm: true },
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
  });
}

function assignStableSeedIds(nodes: readonly NodeJSON[]): ElementNode[] {
  let taskIndex = 0;

  return nodes
    .filter((node): node is ElementNode => isElementNode(node))
    .map((node) => {
      if (node.type === 'heading') {
        return { ...node, id: INITIAL_HEADING_ID };
      }

      if (node.listType === 'task') {
        const seedId =
          INITIAL_OPTION_IDS[taskIndex] ??
          `${REPLY_OPTION_PREFIX}seed-${taskIndex}`;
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

export function extractLineupSnapshot(editor: Editor): LineupReplySnapshot {
  const { children } = valueOf(editor);
  let heading = '';
  let hasEmptyDraftRow = false;
  const options: LineupOption[] = [];

  let pos = 0;
  for (const node of children) {
    const width = widthOf(editor.state, node);
    const [hit] = editor.doc.nodes(span(pos, pos + 1));
    pos += width;
    if (!isElementNode(node) || !hit) continue;

    if (node.type === 'heading') {
      const text = nodeText(node).trim();
      if (text) heading = text;
      continue;
    }

    if (node.listType !== 'task') continue;

    const act = parseActLine(nodeText(node));
    if (!act.label) {
      hasEmptyDraftRow = true;
      continue;
    }

    options.push({
      checked: node.checked === true,
      id: optionIdOf(hit[0], node),
      isCustom: !isReplyOption(node),
      ...act,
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
  if (editor.readOnly) return null;

  let key: NodeKey | null = byId(editor, optionId);
  if (!key) {
    const direct = elementOf(editor, optionId as NodeKey);
    if (direct) {
      ({ key } = direct);
    } else {
      for (const [candidateKey] of editor.doc.nodes(
        span(0, editor.doc.size())
      )) {
        const s = String(candidateKey);
        if (s === optionId || s.endsWith(`\u0000${optionId}`)) {
          key = candidateKey;
          break;
        }
      }
    }
  }
  const entry = key ? elementOf(editor, key) : null;
  if (!entry || entry.node.listType !== 'task') {
    return null;
  }

  const target = nextChecked ?? entry.node.checked !== true;
  if (entry.node.checked === target) return target;

  editor.update((tx) => {
    setProps(tx, entry.key, { checked: target });
  });

  return target;
}

/** Exports the shared structured reply back to clean ordinary GFM Markdown. */
export function exportLineupMarkdown(editor: Editor): string {
  const result = serializeMarkdown(editor);

  return result.ok ? result.data.trim() : '';
}

const PARTIAL_TASK_PREFIX_RE = /^\[[ xX]?$/;

function normalizeStreamedNodes(rawNodes: readonly NodeJSON[]): ElementNode[] {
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

const isSameBlock = (live: NodeJSON, target: ElementNode): boolean =>
  live.type === target.type &&
  live.level === target.level &&
  live.listType === target.listType &&
  isReplyOption(live) === isReplyOption(target);

/** A synced room refuses an id whose block was deleted, so a block that comes in never brings an old one. */
const asNewBlock = (block: ElementNode): ElementNode => {
  const { id: _spent, ...node } = block;

  return isReplyOption(block)
    ? { ...node, id: `${REPLY_OPTION_PREFIX}${nanoid()}` }
    : node;
};

/**
 * Turns the document into `target` outside of undo history. Blocks that match
 * are edited in place, so a streamed token reaches the other peer as an insert
 * and its row keeps its identity.
 */
function reconcileBlocks(editor: Editor, target: readonly ElementNode[]): void {
  editor.update(
    (tx) => {
      const kept: Array<
        Readonly<{ key: NodeKey; live: NodeJSON; start: number; width: number }>
      > = [];
      let end = 0;
      for (const live of valueOf(tx).children) {
        const next = target[kept.length];
        const [hit] = tx.state.doc.nodes(span(end, end + 1));
        if (!next || !hit || !isSameBlock(live, next)) break;
        const width = widthOf(tx.state, live);
        kept.push({ key: hit[0], live, start: end, width });
        end += width;
      }

      const size = tx.state.doc.size();
      if (end < size || kept.length < target.length) {
        replace(
          tx,
          end,
          size,
          undefined,
          target.slice(kept.length).map(asNewBlock)
        );
      }

      // Back to front, so each start still holds when its block is written.
      for (const [index, { key, live, start, width }] of [
        ...kept.entries(),
      ].reverse()) {
        const next = target[index];
        const before = nodeText(live);
        const after = nodeText(next);
        if (before !== after) {
          const isAppend = before !== '' && after.startsWith(before);
          const close = start + width - 1;
          replace(
            tx,
            isAppend ? close : start + 1,
            close,
            undefined,
            isAppend ? [{ text: after.slice(before.length) }] : next.children
          );
        }
        if (live.checked !== next.checked) {
          setProps(tx, key, { checked: next.checked ?? null });
        }
      }
    },
    { save: false }
  );
}

/** Writes what `markdownStream` has parsed so far into the synced document. */
export function applyStreamedNodesToEditor(
  editor: Editor,
  rawNodes: readonly NodeJSON[]
): void {
  const incoming = normalizeStreamedNodes(rawNodes);
  if (incoming.length > 0) reconcileBlocks(editor, incoming);
}

/**
 * Settles a stopped stream on its finished lines. When no act had arrived yet,
 * the document from before the stream comes back.
 */
export function settleStoppedStream(
  editor: Editor,
  stopped: Readonly<{ draft: string; previous: readonly NodeJSON[] }>
): void {
  const finished = parseInitialLineupDocument(
    stopped.draft.slice(0, stopped.draft.lastIndexOf('\n') + 1)
  );

  reconcileBlocks(
    editor,
    finished.some((node) => node.listType === 'task')
      ? finished
      : stopped.previous.filter((node) => isElementNode(node))
  );
}

/** Splits scripted Markdown into realistic small streaming chunks. */
export function chunkMarkdownForStream(
  source = INITIAL_REPLY_MARKDOWN,
  chunkSize = 4
): string[] {
  const chars = Array.from(source);
  const chunks: string[] = [];

  for (let i = 0; i < chars.length; i += chunkSize) {
    chunks.push(chars.slice(i, i + chunkSize).join(''));
  }

  return chunks;
}

export type StreamDriverCallbacks = Readonly<{
  onChunk: (nodes: readonly NodeJSON[], draft: string) => void;
  onFinish: (nodes: readonly NodeJSON[]) => void;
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
    for (const [index, chunk] of options.chunks.entries()) {
      if (index > 0 && options.delayMs > 0) {
        await waitWithAbort(options.delayMs, options.signal);
      }
      if (options.signal.aborted) return false;

      draft += chunk;
      const snap = stream.set(draft);
      if (snap.ok) options.onChunk(snap.nodes, draft);
    }

    const finished = stream.finish();
    if (!finished.ok || options.signal.aborted) return false;

    options.onFinish(finished.slice.content);
    return true;
  } finally {
    stream.reset();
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
  serverPlugins?: readonly Plugin[];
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
    ) => SyncPlugin.configure(syncOpts));
  const leftPlugins = options.leftPlugins ?? CORE_PLUGINS;
  const rightPlugins = options.rightPlugins ?? CORE_PLUGINS;

  const server = createSyncServer({
    authorize: ({ token }) => ({
      access: 'edit',
      actor: token ?? 'anon',
      decide: false,
    }),
    // The room refuses a client whose schema differs, and its editor stays read-only.
    plugins: options.serverPlugins ?? rightPlugins,
    store: () => memoryStore(),
    value: () => ({ children: structuredClone(seed) }),
  });

  const leftEditor = createEditor({
    id: `${room}-you`,
    initialValue: structuredClone(seed),
    plugins: [
      ...leftPlugins,
      makeSync({
        room,
        transport: loopbackTransport(server, { token: 'you' }),
      }),
    ],
    userId: 'you',
  });

  const rightEditor = createEditor({
    id: `${room}-maya`,
    initialValue: structuredClone(seed),
    plugins: [
      ...rightPlugins,
      makeSync({
        room,
        transport: loopbackTransport(server, { token: 'maya' }),
      }),
    ],
    userId: 'maya',
  });

  let revision = 0;
  const unsubRev = leftEditor.subscribe((receipt) => {
    if (hasEdits(receipt)) revision += 1;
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
      historyOf(leftEditor)?.clear();
      historyOf(rightEditor)?.clear();
      history.clear();
    },
    destroy: () => {
      unsubRev();
      detachLeft();
      detachRight();
      history.destroy();
      leftEditor.destroy();
      rightEditor.destroy();
      void server.close(room);
    },
    getRevision: () => revision,
    history,
    leftEditor,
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
