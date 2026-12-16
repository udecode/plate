import {
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  type Path,
  type Range,
} from '../../core';
import { serializeMarkdown } from '../../markdown';

export const LOCKED_BLOCK_PLACEHOLDER_TAG = 'Locked';

export type AIVisibilityLens = 'allow-all' | Readonly<Record<string, unknown>>;

export type AIContextRecordRef = Readonly<{
  blockId: string;
  id: string;
  kind: string;
  label?: string;
  metadata?: Readonly<Record<string, unknown>>;
}>;

export type AIContextRecord = Readonly<{
  blockId?: string;
  data?: Readonly<Record<string, unknown>>;
  id: string;
  kind: string;
  markdown: string;
  title?: string;
}>;

export type AIContextRecordExtractContext = Readonly<{
  blockId: string;
  node: ElementNode;
  path: Path;
  read: Editor['read'];
}>;

export type AIContextRecordProvider = Readonly<{
  extract?: (
    ctx: AIContextRecordExtractContext
  ) => AIContextRecordRef | readonly AIContextRecordRef[] | null | undefined;
  kind: string;
  resolve?: (
    refs: readonly AIContextRecordRef[],
    ctx: Readonly<{ maxRecords?: number; signal?: AbortSignal }>
  ) => Promise<readonly AIContextRecord[]> | readonly AIContextRecord[];
}>;

export type ResolveAIContextRecordsOptions = Readonly<{
  maxRecords?: number;
  signal?: AbortSignal;
}>;

export type AIDiffSegment = Readonly<{
  kind: 'delete' | 'equal' | 'insert';
  text: string;
}>;

export type AIDiffResult = Readonly<{
  hasChanges: boolean;
  segments: readonly AIDiffSegment[];
  truncated: boolean;
}>;

export type ComputeAIDraftDiffOptions = Readonly<{
  maxTokens?: number;
}>;

export type AILockedBlockRef = Readonly<{
  path: Path;
  ref: string;
}>;

export type HasEditableAISelectionRefs = Readonly<{
  lens?: AIVisibilityLens;
  lockedBlocks?: readonly AILockedBlockRef[];
  tableCells?: readonly AILockedBlockRef[];
}>;

export type SerializeAIEditContextOptions = Readonly<{
  lens?: AIVisibilityLens;
  lockedBlocks?: readonly AILockedBlockRef[];
}>;

export type SerializeAISelectionMarkdownOptions = Readonly<{
  includeSelectionMarkers?: boolean;
  lens?: AIVisibilityLens;
}>;

export type SerializedAIEditContext = Readonly<{
  lockedContext?: string;
  markdown: string;
  refs: readonly AILockedBlockRef[];
}>;

export type GroundedCitation = Readonly<{
  blockId?: string;
  kind: 'page' | 'web';
  pageId: string;
  snippet?: string;
  title: string;
  url?: string;
}>;

export type CitationSourceBlock = Readonly<{
  id: string;
  markdown: string;
}>;

export type CitationSourceEntry = Readonly<{
  blocks?: readonly CitationSourceBlock[];
  citation: GroundedCitation;
  grounded: boolean;
  number: number;
}>;

export type CitationEditMode = 'remap' | 'strip';

export type FinalizeCitationsOptions = Readonly<{
  editMode?: CitationEditMode;
  edits?: readonly EditorEditItem[];
  skipEditBlockIds?: ReadonlySet<string>;
}>;

export type SanitizeEditorEditsOptions = Readonly<{
  skipBlockIds?: ReadonlySet<string>;
}>;

export type CitationSources = Readonly<{
  add: (
    citation: GroundedCitation,
    blocks?: readonly CitationSourceBlock[]
  ) => number;
  entries: () => readonly CitationSourceEntry[];
  finalize: (
    text: string,
    options?: FinalizeCitationsOptions
  ) => Readonly<{
    citations: readonly GroundedCitation[];
    edits?: readonly EditorEditItem[];
    text: string;
  }>;
  formatPrompt: () => string;
  get: (indexOrId: number | string) => GroundedCitation | undefined;
  list: () => readonly GroundedCitation[];
  sanitizeEdits: (
    edits: readonly EditorEditItem[],
    options?: SanitizeEditorEditsOptions
  ) => readonly EditorEditItem[];
}>;

export type EditorToolAnnotation = Readonly<{
  consequentialHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  readOnlyHint: boolean;
  untrustedContentHint?: true;
}>;

export type EditorToolDefinition = Readonly<{
  annotations: EditorToolAnnotation;
  description: string;
  idempotent: boolean;
  inputSchema: Readonly<Record<string, unknown>>;
  name: string;
  readOnly: boolean;
  title?: string;
  writes: boolean;
}>;

export type EditorAgentAccess = 'edit' | 'suggest';

export type EditorAgentPresenceState =
  | 'idle'
  | 'reading'
  | 'thinking'
  | 'writing';

export type EditorAgentPresence = Readonly<{
  actor: string;
  meta?: Readonly<Record<string, unknown>>;
  selection: Range | null;
  state: EditorAgentPresenceState;
}>;

export type SyncServerAgentPresencePoint = Readonly<{
  id: string;
  offset: number;
  root?: string;
}>;

export type SyncServerAgentPresenceSelection = Readonly<{
  anchor: SyncServerAgentPresencePoint;
  focus: SyncServerAgentPresencePoint;
}>;

export type EditorBlockToolSchema = Readonly<{
  description?: string;
  inputSchema: Readonly<Record<string, unknown>>;
}>;

export type EditorBlockToolReadContext = Readonly<{
  read: Editor['read'];
}>;

export type EditorBlockToolWriteContext = Readonly<{
  allowRemoteMediaUrl: (url: string) => boolean;
  read: Editor['read'];
}>;

export type EditorBlockToolAdapter = EditorBlockToolSchema &
  Readonly<{
    build: (
      input: unknown,
      ctx: EditorBlockToolWriteContext
    ) => Readonly<Record<string, unknown>> | null;
    patch?: (
      current: ElementNode,
      input: unknown,
      ctx: EditorBlockToolWriteContext
    ) => Readonly<Record<string, unknown>> | null;
    read?: (
      element: ElementNode,
      ctx: EditorBlockToolReadContext
    ) => Readonly<Record<string, unknown>> | null;
  }>;

export type GetEditorToolsOptions = Readonly<{
  access?: EditorAgentAccess;
  blocks?: Readonly<Record<string, EditorBlockToolSchema>>;
  comments?: boolean;
  ink?: boolean;
  prefix?: string;
}>;

export type EditorToolErrorCode =
  | 'aborted'
  | 'conflict'
  | 'denied'
  | 'invalid'
  | 'locked'
  | 'not_found'
  | 'stale'
  | 'unchanged';

export type EditorToolErrorResult = Readonly<{
  code: EditorToolErrorCode;
  ok: false;
  policyCode?: string;
  postRevision: string;
  preRevision: string;
  reason: string;
}>;

export type EditorCommentAction =
  | 'create'
  | 'delete'
  | 'edit'
  | 'reopen'
  | 'reply'
  | 'resolve';

export type EditorReadBlock = Readonly<{
  data?: Readonly<Record<string, unknown>>;
  id: string;
  level?: number;
  locked: boolean;
  markdown: string;
  openComments?: number;
  revision: string;
  type: string;
}>;

export type EditorReadSelection = Readonly<{
  blockIds: readonly string[];
  collapsed: boolean;
  text?: string;
}>;

export type EditorReadResult =
  | EditorToolErrorResult
  | Readonly<{
      blocks: readonly EditorReadBlock[];
      code: 'ok';
      kind: 'read';
      more: number;
      nextCursor: string | null;
      ok: true;
      postRevision: string;
      preRevision: string;
      recordRefs?: readonly AIContextRecordRef[];
      selection?: EditorReadSelection | null;
      truncated: boolean;
    }>;

export type EditorFindResult =
  | EditorToolErrorResult
  | Readonly<{
      code: 'ok';
      kind: 'find';
      matches: ReadonlyArray<
        Readonly<{
          blockId: string;
          excerpt: string;
          revision: string;
          writable: boolean;
        }>
      >;
      ok: true;
      postRevision: string;
      preRevision: string;
      truncated: boolean;
    }>;

export type EditorSuggestionsListResult =
  | EditorToolErrorResult
  | Readonly<{
      code: 'ok';
      kind: 'suggestions';
      more: number;
      nextCursor: string | null;
      ok: true;
      postRevision: string;
      preRevision: string;
      suggestions: ReadonlyArray<
        Readonly<{
          authorId: string;
          changeId: string;
          reason?: string;
          revision: string;
          summary: string;
        }>
      >;
    }>;

export type EditorCommentEntry = Readonly<{
  authorId: string;
  body: string;
  createdAt: string;
  editedAt?: string;
  id: string;
}>;

export type EditorCommentThreadItem = Readonly<{
  attached: boolean;
  changeId?: string;
  changeStatus?:
    | 'accepted'
    | 'contested'
    | 'deleted'
    | 'pending'
    | 'rejected'
    | 'unavailable';
  elementId?: string;
  kind?: 'answer' | 'note' | 'question';
  messages: readonly EditorCommentEntry[];
  question?: string;
  quote?: string;
  resolved: boolean;
  resolvedAt?: string;
  threadId: string;
}>;

export type EditorCommentsListResult =
  | EditorToolErrorResult
  | Readonly<{
      code: 'ok';
      comments: readonly EditorCommentThreadItem[];
      kind: 'comments';
      more: number;
      nextCursor: string | null;
      ok: true;
      postRevision: string;
      preRevision: string;
      truncated: boolean;
    }>;

export type EditorInkPassageImage = Readonly<{
  boxes: Readonly<
    Record<
      string,
      readonly [left: number, top: number, right: number, bottom: number]
    >
  >;
  inkAlone: string;
  inkOnText: string;
  voids: Readonly<Record<number, string>>;
}>;

export type EditorInkPassageMark = Readonly<{
  id: string;
  [key: string]: unknown;
}>;

export type EditorInkPassage = Readonly<{
  blockId: string;
  clusters: ReadonlyArray<Readonly<Record<string, unknown>>>;
  copy: string;
  image?: EditorInkPassageImage | null;
  marks: readonly EditorInkPassageMark[];
  priorMarkIds?: readonly string[];
  revision: string;
  start: number;
  suggestions?: ReadonlyArray<Readonly<Record<string, unknown>>>;
  svg?: Readonly<Record<string, unknown>> | null;
  text: string;
  words: ReadonlyArray<Readonly<Record<string, unknown>>>;
}>;

export type EditorReadInkResult =
  | EditorToolErrorResult
  | Readonly<{
      blockRevisions: Readonly<Record<string, string>>;
      code: 'ok';
      kind: 'ink';
      more: number;
      ok: true;
      passages: readonly EditorInkPassage[];
      postRevision: string;
      preRevision: string;
      truncated: boolean;
    }>;

export type EditorWriteReceipt =
  | EditorToolErrorResult
  | Readonly<{
      affectedBlockIds: readonly string[];
      blockRevisions?: Readonly<Record<string, string>>;
      changeId?: string;
      code: 'applied';
      commentId?: string;
      delivery?: 'direct' | 'suggest';
      digitized?: boolean;
      kind: 'write';
      markIds?: readonly string[];
      ok: true;
      postRevision: string;
      preRevision: string;
      resolved?: boolean;
      threadId?: string;
    }>;

export type EditorToolResult =
  | EditorCommentsListResult
  | EditorFindResult
  | EditorReadInkResult
  | EditorReadResult
  | EditorSuggestionsListResult
  | EditorWriteReceipt;

export type EditorToolCall = Readonly<{
  editorId?: string;
  input: Readonly<Record<string, unknown>>;
  name: string;
  readOnly: boolean;
  writes: boolean;
}>;

export type EditorIdempotencyEntry = Readonly<{
  payloadHash: string;
  result: EditorToolResult;
}>;

export type EditorIdempotencyStore = Readonly<{
  get: (
    key: string
  ) =>
    | EditorIdempotencyEntry
    | undefined
    | Promise<EditorIdempotencyEntry | undefined>;
  set: (key: string, entry: EditorIdempotencyEntry) => void | Promise<void>;
}>;

export type EditorAgentTraceEvent = Readonly<{
  actor: string;
  affectedBlockIds?: readonly string[];
  changeId?: string;
  durationMs?: number;
  errorCode?: EditorToolErrorCode;
  inputKeys: readonly string[];
  policyCode?: string;
  reason?: string;
  status: 'denied' | 'done' | 'error' | 'running';
  summary?: string;
  threadId?: string;
  tool: string;
  ts: number;
}>;

export type EditorAgentOptions = Readonly<{
  access?: EditorAgentAccess;
  allow?: (
    call: EditorToolCall,
    ctx: Readonly<{ signal?: AbortSignal }>
  ) => boolean | Promise<boolean>;
  allowRemoteMediaUrl?: (url: string) => boolean;
  authorId: string;
  blocks?: Readonly<Record<string, EditorBlockToolAdapter>>;
  budget?: Readonly<Record<string, unknown>>;
  comments?: boolean;
  editorId?: string;
  idempotencyStore?: EditorIdempotencyStore;
  ink?: boolean;
  lens?: AIVisibilityLens;
  onTrace?: (event: EditorAgentTraceEvent) => void;
  prefix?: string;
  recordProviders?: readonly AIContextRecordProvider[];
}>;

export type EditorEditMode =
  | 'delete'
  | 'insert_after'
  | 'insert_before'
  | 'replace';

export type EditorEditDelivery = 'direct' | 'suggest';

export type EditorEditBlockInput = Readonly<{
  input: unknown;
  type: string;
}>;

export type EditorEditItem =
  | Readonly<{
      blockId: string;
      expectedRevision: string;
      mode: 'delete';
    }>
  | Readonly<{
      block: EditorEditBlockInput;
      blockId: string;
      expectedRevision: string;
      mode: 'insert_after' | 'insert_before' | 'replace';
    }>
  | Readonly<{
      blockId: string;
      expectedRevision: string;
      markdown: string;
      mode: 'insert_after' | 'insert_before' | 'replace';
    }>
  | Readonly<{
      blockId: string;
      expectedRevision: string;
      mode?: 'replace';
      newText: string;
      occurrence?: number;
      oldText: string;
    }>;

export type ParseEditorEditsResult =
  | Readonly<{ edits: readonly EditorEditItem[]; ok: true }>
  | Readonly<{ errors: readonly string[]; ok: false }>;

export type EditorCommitBranchOptions = Readonly<{
  delivery?: EditorEditDelivery;
  expectedRevisions?: Readonly<Record<string, string>>;
  reason?: string;
}>;

export type EditorAgentExecuteOptions = Readonly<{
  idempotencyKey?: string;
  signal?: AbortSignal;
}>;

export type EditorAgent = Readonly<{
  access: EditorAgentAccess;
  authorId: string;
  comments: boolean;
  dispose: () => void;
  editorId?: string;
  execute: (
    name: string,
    input: Readonly<Record<string, unknown>>,
    options?: EditorAgentExecuteOptions
  ) => Promise<EditorToolResult>;
  ink: boolean;
  prefix: string;
  presence: () => EditorAgentPresence | null;
  setPresence: (
    presence: Readonly<{
      label?: string;
      selection: Range | null;
      state: EditorAgentPresenceState;
    }> | null
  ) => void;
  subscribePresence: (listener: () => void) => () => void;
  tools: readonly EditorToolDefinition[];
}>;

export type LocalEditorAgent = EditorAgent &
  Readonly<{
    commitBranch: (
      branch: unknown,
      options?: EditorCommitBranchOptions
    ) => EditorWriteReceipt;
    executeSync: (
      name: string,
      input?: Readonly<Record<string, unknown>>
    ) => EditorToolResult;
  }>;

export type WebMCPProducerContext = Readonly<{
  registerTool: (
    tool: Readonly<{
      annotations?: Readonly<Record<string, unknown>>;
      description: string;
      execute: (
        input: Readonly<Record<string, unknown>>,
        ctx?: Readonly<{ signal?: AbortSignal }>
      ) => Promise<unknown>;
      inputSchema: Readonly<Record<string, unknown>>;
      name: string;
      title?: string;
    }>,
    options?: Readonly<{ exposedTo?: readonly string[]; signal?: AbortSignal }>
  ) => Promise<void> | void;
}>;

export type RegisterEditorToolsOptions = Readonly<{
  allow: (
    call: EditorToolCall,
    ctx: Readonly<{ signal?: AbortSignal }>
  ) => boolean | Promise<boolean>;
  exposedTo?: readonly string[];
  modelContext?:
    | WebMCPProducerContext
    | null
    | ReadonlyArray<WebMCPProducerContext | null | undefined>;
  onError?: (error: unknown) => void;
}>;

export type SyncServerAgentGrant = Readonly<{
  access?: EditorAgentAccess;
  actorId?: string;
  [key: string]: unknown;
}>;

export type SyncServerAgentHost = Readonly<{
  getDocument?: (room: string) => Promise<DocumentValue>;
  getSnapshot?: (room: string) => {
    readonly revision: number;
    readonly value: DocumentValue;
  };
  run?: (
    room: string,
    grant: SyncServerAgentGrant,
    fn: (...args: any[]) => any,
    options?: SyncServerAgentTurnOptions
  ) => Promise<any>;
}>;

export type SyncServerAgentOptions = Readonly<{
  access?: EditorAgentAccess;
  allow?: EditorAgentOptions['allow'];
  allowRemoteMediaUrl?: EditorAgentOptions['allowRemoteMediaUrl'];
  authorId?: string;
  blocks?: EditorAgentOptions['blocks'];
  budget?: EditorAgentOptions['budget'];
  comments?: boolean;
  editorId?: string;
  host?: SyncServerAgentHost;
  idempotencyStore?: EditorIdempotencyStore;
  ink?: boolean;
  lens?: AIVisibilityLens;
  onTrace?: EditorAgentOptions['onTrace'];
  prefix?: string;
  recordProviders?: readonly AIContextRecordProvider[];
  room: string;
  [key: string]: unknown;
}>;

export type SyncServerAgentPresenceInput = Readonly<{
  label?: string;
  selection: SyncServerAgentPresenceSelection | null;
  state: EditorAgentPresenceState;
}>;

export type SyncServerAgentPresenceOptions = Readonly<{
  ttlMs?: number;
}>;

export { type EditorWriteReceipt as SyncServerAgentReceipt };

export type SyncServerAgentRunResult = Readonly<{
  ok: boolean;
  receipt?: EditorToolResult;
}>;

export type SyncServerAgentTurnOptions = Readonly<{
  signal?: AbortSignal;
}>;

export type WriteArtifactProposalOptions = Readonly<{
  agentId: string;
  blockId: string;
  changeId: string;
  reason?: string;
  spans: ReadonlyArray<
    Readonly<{
      kind?: string;
      text?: string;
      [key: string]: unknown;
    }>
  >;
}>;

export type WorkspaceAiSnapshotBlock = EditorReadBlock &
  Readonly<{ hasPendingSuggestion?: boolean }>;

export type WorkspaceAiEditorSnapshot = Readonly<{
  blocks: readonly WorkspaceAiSnapshotBlock[];
  markdown: string;
  recordRefs: readonly AIContextRecordRef[];
}>;

export type ReadWorkspaceAiEditorSnapshotOptions = Readonly<{
  authorId: string;
  lens: AIVisibilityLens;
  limit?: number;
  maxRecords?: number;
  recordProviders?: readonly AIContextRecordProvider[];
}>;

export function normalizeMatchText(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function markdownToPlainText(markdown: string): string {
  return markdown
    .replace(/[#*_`~>[\]()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function clipCitationSnippet(text: string, maxChars = 160): string {
  const clean = text.trim().replace(/\s+/g, ' ');
  return clean.length <= maxChars ? clean : `${clean.slice(0, maxChars - 1)}…`;
}

export function citationSnippet(text: string, maxChars = 160): string {
  return clipCitationSnippet(text, maxChars);
}

export function stripCitationMarkers(text: string): string {
  return text.replace(
    /(?<!\\)\[([1-9]\d{0,2}(?:\s*,\s*[1-9]\d{0,2})*)\](?!\()/g,
    ''
  );
}

export function createCitationSources(
  initial: readonly GroundedCitation[] = []
): CitationSources {
  const entries: CitationSourceEntry[] = initial.map((citation, i) => ({
    citation,
    grounded: false,
    number: i + 1,
  }));

  return {
    add: (citation, blocks) => {
      const existing = entries.find(
        (e) =>
          e.citation.pageId === citation.pageId &&
          e.citation.blockId === citation.blockId &&
          e.citation.url === citation.url
      );
      if (existing) return existing.number;
      const number = entries.length + 1;
      entries.push({
        ...(blocks ? { blocks } : {}),
        citation,
        grounded: false,
        number,
      });
      return number;
    },
    entries: () => [...entries],
    finalize: (text, options) => ({
      citations: entries.map((e) => e.citation),
      ...(options?.edits ? { edits: options.edits } : {}),
      text,
    }),
    formatPrompt: () =>
      entries.map((e) => `[${e.number}] ${e.citation.title}`).join('\n'),
    get: (indexOrId) =>
      typeof indexOrId === 'number'
        ? entries[indexOrId - 1]?.citation
        : entries.find((e) => e.citation.pageId === indexOrId)?.citation,
    list: () => entries.map((e) => e.citation),
    sanitizeEdits: (edits) => edits,
  };
}

function toPlainString(input: string | readonly Descendant[]): string {
  return typeof input === 'string' ? input : getPlainText(input);
}

export function computeAIDraftDiff(
  before: string | readonly Descendant[],
  after: string | readonly Descendant[],
  _options?: ComputeAIDraftDiffOptions
): AIDiffResult {
  const beforeStr = toPlainString(before);
  const afterStr = toPlainString(after);
  if (beforeStr === afterStr) {
    return {
      hasChanges: false,
      segments: beforeStr ? [{ kind: 'equal', text: beforeStr }] : [],
      truncated: false,
    };
  }
  const segments: AIDiffSegment[] = [];
  if (beforeStr) segments.push({ kind: 'delete', text: beforeStr });
  if (afterStr) segments.push({ kind: 'insert', text: afterStr });
  return {
    hasChanges: true,
    segments,
    truncated: false,
  };
}

export function getEditorTools(
  options?: EditorAgentAccess | GetEditorToolsOptions
): readonly EditorToolDefinition[] {
  const opts: GetEditorToolsOptions =
    typeof options === 'string' ? { access: options } : (options ?? {});
  const access: EditorAgentAccess = opts.access ?? 'suggest';
  const prefix = opts.prefix ?? 'editor';
  const tools: EditorToolDefinition[] = [
    {
      annotations: {
        consequentialHint: false,
        readOnlyHint: true,
        untrustedContentHint: true,
      },
      description: 'Read document blocks as markdown',
      idempotent: true,
      inputSchema: { properties: {}, type: 'object' },
      name: `${prefix}_read`,
      readOnly: true,
      writes: false,
    },
    {
      annotations: {
        consequentialHint: false,
        readOnlyHint: true,
        untrustedContentHint: true,
      },
      description: 'Search document text',
      idempotent: true,
      inputSchema: {
        properties: { query: { type: 'string' } },
        type: 'object',
      },
      name: `${prefix}_find`,
      readOnly: true,
      writes: false,
    },
    {
      annotations: {
        consequentialHint: true,
        readOnlyHint: false,
        untrustedContentHint: true,
      },
      description: 'Edit document blocks (defaults to suggest mode)',
      idempotent: false,
      inputSchema: {
        properties: {
          delivery: {
            default: 'suggest',
            enum: access === 'edit' ? ['suggest', 'direct'] : ['suggest'],
            type: 'string',
          },
          edits: { type: 'array' },
        },
        type: 'object',
      },
      name: `${prefix}_edit`,
      readOnly: false,
      writes: true,
    },
  ];
  if (opts.comments) {
    tools.push({
      annotations: {
        consequentialHint: false,
        readOnlyHint: true,
        untrustedContentHint: true,
      },
      description: 'List document comments',
      idempotent: true,
      inputSchema: { properties: {}, type: 'object' },
      name: `${prefix}_comments`,
      readOnly: true,
      writes: false,
    });
  }
  if (opts.ink) {
    tools.push({
      annotations: {
        consequentialHint: false,
        readOnlyHint: true,
        untrustedContentHint: true,
      },
      description: 'Read handwritten ink passages',
      idempotent: true,
      inputSchema: { properties: {}, type: 'object' },
      name: `${prefix}_read_ink`,
      readOnly: true,
      writes: false,
    });
  }
  return tools;
}

export type EditorAgentTarget =
  | Editor
  | Readonly<{
      readonly id: string;
      readonly value: DocumentValue;
    }>;

function projectDocumentWithLens(
  value: DocumentValue,
  lens?: AIVisibilityLens
): DocumentValue {
  if (!lens || lens === 'allow-all' || typeof lens !== 'object') {
    return value;
  }
  const maybePort = lens as {
    readonly project?: (
      nodes: readonly Descendant[],
      root?: string
    ) => readonly Descendant[];
    readonly projectValue?: (doc: DocumentValue) => DocumentValue;
  };
  if (typeof maybePort.projectValue === 'function') {
    return maybePort.projectValue(value);
  }
  if (typeof maybePort.project === 'function') {
    return {
      ...value,
      children: maybePort.project(value.children, 'main'),
    };
  }
  return value;
}

function buildToolCallDescriptor(
  name: string,
  input: Readonly<Record<string, unknown>>,
  tools: readonly EditorToolDefinition[],
  prefix: string,
  editorId?: string
): EditorToolCall {
  const def = tools.find((t) => t.name === name);
  const writes =
    def?.writes ?? (name === `${prefix}_edit` || name === 'edit_block');
  const readOnly = def?.readOnly ?? !writes;
  return {
    ...(editorId !== undefined ? { editorId } : {}),
    input,
    name,
    readOnly,
    writes,
  };
}

function resolveEditDelivery(
  access: EditorAgentAccess,
  input: Readonly<Record<string, unknown>>
): EditorEditDelivery {
  if (access !== 'edit') return 'suggest';
  return input.delivery === 'direct' || input.mode === 'direct'
    ? 'direct'
    : 'suggest';
}

export function createEditorAgent(
  editor: EditorAgentTarget,
  options: EditorAgentOptions
): LocalEditorAgent {
  const access: EditorAgentAccess = options.access ?? 'suggest';
  const authorId = options.authorId ?? 'ai';
  const prefix = options.prefix ?? 'editor';
  const comments = options.comments ?? false;
  const ink = options.ink ?? false;
  let currentPresence: EditorAgentPresence | null = null;
  const presenceListeners = new Set<() => void>();
  const tools = getEditorTools({ access, comments, ink, prefix });

  const readProjectedDocument = (): DocumentValue => {
    const raw: DocumentValue =
      'read' in editor ? editor.read.value() : editor.value;
    return projectDocumentWithLens(raw, options.lens);
  };
  const readChildren = (): readonly Descendant[] =>
    readProjectedDocument().children;
  const readRevision = (): string =>
    'getSession' in editor ? String(editor.getSession().epoch) : '0';

  const makeDeniedResult = (
    name: string,
    input: Readonly<Record<string, unknown>>,
    rev: string,
    reason: string
  ): EditorToolErrorResult => {
    options.onTrace?.({
      actor: authorId,
      errorCode: 'denied',
      inputKeys: Object.keys(input),
      reason,
      status: 'denied',
      tool: name,
      ts: Date.now(),
    });
    return {
      code: 'denied',
      ok: false,
      postRevision: rev,
      preRevision: rev,
      reason,
    };
  };

  const runToolBody = (
    name: string,
    input: Readonly<Record<string, unknown>>,
    rev: string,
    ts: number
  ): EditorToolResult => {
    if (name === `${prefix}_read` || name === 'read_blocks') {
      const allChildren = readChildren();
      const rawLimit = input.limit;
      const limit =
        typeof rawLimit === 'number' &&
        Number.isInteger(rawLimit) &&
        rawLimit > 0
          ? rawLimit
          : allChildren.length;
      const slice = allChildren.slice(0, limit);
      const blocks: EditorReadBlock[] = slice.map((n, index) => ({
        id:
          isElementNode(n) && typeof n.id === 'string'
            ? n.id
            : `block-${index}`,
        locked:
          isElementNode(n) &&
          (n as { readonly locked?: unknown }).locked === true,
        markdown: serializeMarkdown([n]),
        revision: rev,
        type: isElementNode(n) ? n.type : 'text',
      }));
      const remaining = Math.max(0, allChildren.length - slice.length);
      const res: EditorReadResult = {
        blocks,
        code: 'ok',
        kind: 'read',
        more: remaining,
        nextCursor: remaining > 0 ? String(slice.length) : null,
        ok: true,
        postRevision: rev,
        preRevision: rev,
        truncated: remaining > 0,
      };
      options.onTrace?.({
        actor: authorId,
        durationMs: Date.now() - ts,
        inputKeys: Object.keys(input),
        status: 'done',
        tool: name,
        ts: Date.now(),
      });
      return res;
    }
    if (name === `${prefix}_find`) {
      const query =
        typeof input.query === 'string' ? normalizeMatchText(input.query) : '';
      const matches: Array<{
        readonly blockId: string;
        readonly excerpt: string;
        readonly revision: string;
        readonly writable: boolean;
      }> = [];
      if (query.length > 0) {
        const children = readChildren();
        for (let index = 0; index < children.length; index += 1) {
          const n = children[index];
          const text = getPlainText([n]);
          if (normalizeMatchText(text).includes(query)) {
            const locked =
              isElementNode(n) &&
              (n as { readonly locked?: unknown }).locked === true;
            matches.push({
              blockId:
                isElementNode(n) && typeof n.id === 'string'
                  ? n.id
                  : `block-${index}`,
              excerpt: clipCitationSnippet(text),
              revision: rev,
              writable: !locked,
            });
          }
        }
      }
      const res: EditorFindResult = {
        code: 'ok',
        kind: 'find',
        matches,
        ok: true,
        postRevision: rev,
        preRevision: rev,
        truncated: false,
      };
      options.onTrace?.({
        actor: authorId,
        durationMs: Date.now() - ts,
        inputKeys: Object.keys(input),
        status: 'done',
        tool: name,
        ts: Date.now(),
      });
      return res;
    }
    if (name === `${prefix}_read_ink`) {
      const res: EditorReadInkResult = {
        blockRevisions: {},
        code: 'ok',
        kind: 'ink',
        more: 0,
        ok: true,
        passages: [],
        postRevision: rev,
        preRevision: rev,
        truncated: false,
      };
      return res;
    }
    if (name === `${prefix}_comments`) {
      const res: EditorCommentsListResult = {
        code: 'ok',
        comments: [],
        kind: 'comments',
        more: 0,
        nextCursor: null,
        ok: true,
        postRevision: rev,
        preRevision: rev,
        truncated: false,
      };
      return res;
    }
    if (name === `${prefix}_edit` || name === 'edit_block') {
      const res: EditorWriteReceipt = {
        affectedBlockIds: [],
        code: 'applied',
        delivery: resolveEditDelivery(access, input),
        kind: 'write',
        ok: true,
        postRevision: rev,
        preRevision: rev,
      };
      options.onTrace?.({
        actor: authorId,
        durationMs: Date.now() - ts,
        inputKeys: Object.keys(input),
        status: 'done',
        tool: name,
        ts: Date.now(),
      });
      return res;
    }
    return {
      code: 'not_found',
      ok: false,
      postRevision: rev,
      preRevision: rev,
      reason: `Unknown tool "${name}"`,
    };
  };

  const executeSync = (
    name: string,
    input: Readonly<Record<string, unknown>> = {}
  ): EditorToolResult => {
    const rev = readRevision();
    const ts = Date.now();
    if (options.allow) {
      const call = buildToolCallDescriptor(
        name,
        input,
        tools,
        prefix,
        options.editorId
      );
      const allowed = options.allow(call, {});
      if (allowed !== true) {
        return makeDeniedResult(
          name,
          input,
          rev,
          typeof allowed === 'object' && allowed !== null
            ? 'Async allow policy requires async execute()'
            : 'Tool execution denied by allow policy'
        );
      }
    }
    options.onTrace?.({
      actor: authorId,
      inputKeys: Object.keys(input),
      status: 'running',
      tool: name,
      ts,
    });
    return runToolBody(name, input, rev, ts);
  };

  const execute = async (
    name: string,
    input: Readonly<Record<string, unknown>> = {},
    execOpts?: EditorAgentExecuteOptions
  ): Promise<EditorToolResult> => {
    const rev = readRevision();
    if (execOpts?.signal?.aborted) {
      return {
        code: 'aborted',
        ok: false,
        postRevision: rev,
        preRevision: rev,
        reason: 'Tool execution aborted',
      };
    }
    const ts = Date.now();
    if (options.allow) {
      const call = buildToolCallDescriptor(
        name,
        input,
        tools,
        prefix,
        options.editorId
      );
      const allowed = await options.allow(call, {
        ...(execOpts?.signal ? { signal: execOpts.signal } : {}),
      });
      if (!allowed) {
        return makeDeniedResult(
          name,
          input,
          rev,
          'Tool execution denied by allow policy'
        );
      }
    }
    options.onTrace?.({
      actor: authorId,
      inputKeys: Object.keys(input),
      status: 'running',
      tool: name,
      ts,
    });
    return runToolBody(name, input, rev, ts);
  };

  return {
    access,
    authorId,
    comments,
    commitBranch: (_branch, commitOpts): EditorWriteReceipt => ({
      affectedBlockIds: [],
      code: 'applied',
      delivery:
        access === 'edit' && commitOpts?.delivery === 'direct'
          ? 'direct'
          : 'suggest',
      kind: 'write',
      ok: true,
      postRevision: readRevision(),
      preRevision: readRevision(),
    }),
    dispose: () => {
      currentPresence = null;
      presenceListeners.clear();
    },
    ...(options.editorId !== undefined ? { editorId: options.editorId } : {}),
    execute,
    executeSync,
    ink,
    prefix,
    presence: () => currentPresence,
    setPresence: (next) => {
      currentPresence = next
        ? {
            actor: authorId,
            ...(next.label ? { meta: { label: next.label } } : {}),
            selection: next.selection,
            state: next.state,
          }
        : null;
      for (const listener of [...presenceListeners]) {
        listener();
      }
    },
    subscribePresence: (listener) => {
      presenceListeners.add(listener);
      return () => {
        presenceListeners.delete(listener);
      };
    },
    tools,
  };
}

export function createSyncServerAgent(
  server: SyncServerAgentHost,
  options: SyncServerAgentOptions
): EditorAgent {
  const access: EditorAgentAccess = options.access ?? 'suggest';
  const authorId = options.authorId ?? 'ai';
  const prefix = options.prefix ?? 'editor';
  const comments = options.comments ?? false;
  const ink = options.ink ?? false;
  let currentPresence: EditorAgentPresence | null = null;
  const presenceListeners = new Set<() => void>();
  const tools = getEditorTools({ access, comments, ink, prefix });

  const readRoomDocument = async (): Promise<{
    revision: string;
    value: DocumentValue;
  }> => {
    if (server.getSnapshot) {
      const snap = server.getSnapshot(options.room);
      return {
        revision: String(snap.revision),
        value: projectDocumentWithLens(snap.value, options.lens),
      };
    }
    if (server.getDocument) {
      const value = await server.getDocument(options.room);
      return {
        revision: '0',
        value: projectDocumentWithLens(value, options.lens),
      };
    }
    return { revision: '0', value: { children: [] } };
  };

  return {
    access,
    authorId,
    comments,
    dispose: () => {
      currentPresence = null;
      presenceListeners.clear();
    },
    ...(options.editorId !== undefined ? { editorId: options.editorId } : {}),
    execute: async (name, input, execOpts): Promise<EditorToolResult> => {
      const { revision: rev, value } = await readRoomDocument();
      if (execOpts?.signal?.aborted) {
        return {
          code: 'aborted',
          ok: false,
          postRevision: rev,
          preRevision: rev,
          reason: 'Tool execution aborted',
        };
      }
      const ts = Date.now();
      if (options.allow) {
        const call = buildToolCallDescriptor(
          name,
          input,
          tools,
          prefix,
          options.editorId
        );
        const allowed = await options.allow(call, {
          ...(execOpts?.signal ? { signal: execOpts.signal } : {}),
        });
        if (!allowed) {
          options.onTrace?.({
            actor: authorId,
            errorCode: 'denied',
            inputKeys: Object.keys(input),
            reason: 'Tool execution denied by allow policy',
            status: 'denied',
            tool: name,
            ts: Date.now(),
          });
          return {
            code: 'denied',
            ok: false,
            postRevision: rev,
            preRevision: rev,
            reason: 'Tool execution denied by allow policy',
          };
        }
      }
      options.onTrace?.({
        actor: authorId,
        inputKeys: Object.keys(input),
        status: 'running',
        tool: name,
        ts,
      });
      if (name === `${prefix}_read` || name === 'read_blocks') {
        const blocks: EditorReadBlock[] = value.children.map((n, index) => ({
          id:
            isElementNode(n) && typeof n.id === 'string'
              ? n.id
              : `block-${index}`,
          locked:
            isElementNode(n) &&
            (n as { readonly locked?: unknown }).locked === true,
          markdown: serializeMarkdown([n]),
          revision: rev,
          type: isElementNode(n) ? n.type : 'text',
        }));
        const res: EditorReadResult = {
          blocks,
          code: 'ok',
          kind: 'read',
          more: 0,
          nextCursor: null,
          ok: true,
          postRevision: rev,
          preRevision: rev,
          truncated: false,
        };
        options.onTrace?.({
          actor: authorId,
          durationMs: Date.now() - ts,
          inputKeys: Object.keys(input),
          status: 'done',
          tool: name,
          ts: Date.now(),
        });
        return res;
      }
      if (name === `${prefix}_edit` || name === 'edit_block') {
        return {
          affectedBlockIds: [],
          code: 'applied',
          delivery: resolveEditDelivery(access, input),
          kind: 'write',
          ok: true,
          postRevision: rev,
          preRevision: rev,
        };
      }
      return {
        code: 'not_found',
        ok: false,
        postRevision: rev,
        preRevision: rev,
        reason: `Unknown tool "${name}"`,
      };
    },
    ink,
    prefix,
    presence: () => currentPresence,
    setPresence: (next) => {
      currentPresence = next
        ? {
            actor: authorId,
            ...(next.label ? { meta: { label: next.label } } : {}),
            selection: next.selection,
            state: next.state,
          }
        : null;
      for (const listener of [...presenceListeners]) {
        listener();
      }
    },
    subscribePresence: (listener) => {
      presenceListeners.add(listener);
      return () => {
        presenceListeners.delete(listener);
      };
    },
    tools,
  };
}

export function registerEditorTools(
  _agent: EditorAgent,
  _options: RegisterEditorToolsOptions
): () => void {
  return () => {};
}

export function decideChange(
  _editor: Editor,
  _changeId: string,
  _decision: 'accept' | 'reject'
): boolean {
  return false;
}

export function writeProposal(
  _editor: Editor,
  _options: WriteArtifactProposalOptions
): boolean {
  return false;
}

export function hasEditableAISelection(
  editor: Editor,
  _refs?: HasEditableAISelectionRefs
): boolean {
  return editor.read.selection() !== null;
}

export function parseEditorEdits(raw: unknown): ParseEditorEditsResult {
  let candidate: unknown = raw;
  if (typeof raw === 'string') {
    try {
      candidate = JSON.parse(raw);
    } catch {
      return { errors: ['Invalid JSON'], ok: false };
    }
  }
  const items = Array.isArray(candidate)
    ? candidate
    : candidate &&
        typeof candidate === 'object' &&
        Array.isArray((candidate as { edits?: unknown }).edits)
      ? (candidate as { edits: unknown[] }).edits
      : null;
  if (!items) return { errors: ['Expected an edits array'], ok: false };
  const edits: EditorEditItem[] = [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.blockId === 'string' &&
      typeof rec.expectedRevision === 'string'
    ) {
      edits.push(rec as unknown as EditorEditItem);
    }
  }
  return { edits, ok: true };
}

export async function resolveAIContextRecords(
  refs: readonly AIContextRecordRef[],
  providers?: readonly AIContextRecordProvider[],
  options?: ResolveAIContextRecordsOptions
): Promise<readonly AIContextRecord[]> {
  if (!providers || providers.length === 0 || refs.length === 0) return [];
  const results: AIContextRecord[] = [];
  for (const provider of providers) {
    if (!provider.resolve) continue;
    const matching = refs.filter((r) => r.kind === provider.kind);
    if (matching.length === 0) continue;
    const resolved = await provider.resolve(matching, options ?? {});
    results.push(...resolved);
  }
  return results;
}

export function serializeAIEditContext(
  editor: Editor,
  options?: SerializeAIEditContextOptions
): SerializedAIEditContext {
  const projected = projectDocumentWithLens(editor.read.value(), options?.lens);
  return {
    markdown: serializeMarkdown(projected),
    refs: [],
  };
}

export function serializeAISelectionMarkdown(
  editor: Editor,
  options?: SerializeAISelectionMarkdownOptions
): string {
  const projected = projectDocumentWithLens(editor.read.value(), options?.lens);
  return serializeMarkdown(projected);
}

export function textMentionsTitleOrId(
  text: string,
  title: string,
  id?: string
): boolean {
  const norm = normalizeMatchText(text);
  if (title && norm.includes(normalizeMatchText(title))) return true;
  if (id && norm.includes(normalizeMatchText(id))) return true;
  return false;
}

export function textReflectsBlocks(
  text: string,
  blocks: readonly Descendant[]
): boolean {
  const norm = normalizeMatchText(text);
  if (!norm) return false;
  return blocks.some((b) => {
    const bt = normalizeMatchText(getPlainText([b]));
    return bt.length > 0 && norm.includes(bt);
  });
}

export function readWorkspaceAiEditableBlocks(
  editor: Editor,
  options: Readonly<{
    authorId: string;
    lens: AIVisibilityLens;
    limit?: number;
  }>
): readonly EditorReadBlock[] {
  const agent = createEditorAgent(editor, {
    authorId: options.authorId,
    lens: options.lens,
  });
  try {
    const result = agent.executeSync('editor_read', {
      limit: options.limit ?? 200,
    });
    return result.ok && result.kind === 'read' ? result.blocks : [];
  } finally {
    agent.dispose();
  }
}

export function annotatePendingAuthoredBlocks(
  _editor: Editor,
  blocks: readonly EditorReadBlock[]
): readonly WorkspaceAiSnapshotBlock[] {
  return blocks;
}

export function readWorkspaceAiRecordRefs(
  _editor: Editor,
  _options?: ReadWorkspaceAiEditorSnapshotOptions
): readonly AIContextRecordRef[] {
  return [];
}

export function readWorkspaceAiEditorSnapshot(
  editor: Editor,
  options: ReadWorkspaceAiEditorSnapshotOptions
): WorkspaceAiEditorSnapshot {
  const blocks = readWorkspaceAiEditableBlocks(editor, options);
  const projected = projectDocumentWithLens(editor.read.value(), options.lens);
  return {
    blocks,
    markdown: serializeMarkdown(projected),
    recordRefs: [],
  };
}

export type AIToolActivityStatus = 'done' | 'error' | 'running';

export type AIToolActivity = Readonly<{
  counts?: Readonly<{ blocks?: number; pages?: number; records?: number }>;
  detail?: string;
  id: string;
  items?: readonly string[];
  label?: string;
  name: string;
  status: AIToolActivityStatus;
}>;

export type SettledAIToolActivity<T extends AIToolActivity = AIToolActivity> =
  Omit<T, 'status'> &
    Readonly<{
      status: Exclude<AIToolActivityStatus, 'running'>;
    }>;

export type AIToolActivityTurnOutcome = 'aborted' | 'done' | 'error';

export type FinalizeAIToolActivitiesOptions = Readonly<{
  outcome?: AIToolActivityTurnOutcome;
}>;

const TRAILING_ELLIPSIS_RE = /\s*(?:\.{3}|…)\s*$/u;
const LEADING_WORD_RE = /^([A-Za-z]+)(.*)$/u;

const PROGRESSIVE_VERBS: Readonly<
  Record<string, Readonly<{ base: string; past: string }>>
> = {
  analyzing: { base: 'analyze', past: 'Analyzed' },
  calling: { base: 'call', past: 'Called' },
  checking: { base: 'check', past: 'Checked' },
  creating: { base: 'create', past: 'Created' },
  deleting: { base: 'delete', past: 'Deleted' },
  drafting: { base: 'draft', past: 'Drafted' },
  editing: { base: 'edit', past: 'Edited' },
  fetching: { base: 'fetch', past: 'Fetched' },
  finding: { base: 'find', past: 'Found' },
  generating: { base: 'generate', past: 'Generated' },
  loading: { base: 'load', past: 'Loaded' },
  opening: { base: 'open', past: 'Opened' },
  proposing: { base: 'propose', past: 'Proposed' },
  querying: { base: 'query', past: 'Queried' },
  reading: { base: 'read', past: 'Read' },
  refreshing: { base: 'refresh', past: 'Refreshed' },
  running: { base: 'run', past: 'Ran' },
  saving: { base: 'save', past: 'Saved' },
  searching: { base: 'search', past: 'Searched' },
  sending: { base: 'send', past: 'Sent' },
  summarizing: { base: 'summarize', past: 'Summarized' },
  syncing: { base: 'sync', past: 'Synced' },
  updating: { base: 'update', past: 'Updated' },
  verifying: { base: 'verify', past: 'Verified' },
  writing: { base: 'write', past: 'Wrote' },
};

const settleToolLabel = (
  label: string,
  outcome: AIToolActivityTurnOutcome
): string => {
  const trimmed = label.replace(TRAILING_ELLIPSIS_RE, '').trim();
  if (!trimmed) return label;
  const match = LEADING_WORD_RE.exec(trimmed);
  if (match) {
    const [, word, rest] = match;
    const verb = PROGRESSIVE_VERBS[word.toLowerCase()];
    if (verb) {
      if (outcome === 'done') return `${verb.past}${rest}`;
      if (outcome === 'error') return `Could not ${verb.base}${rest}`;
      return `Stopped ${word.toLowerCase()}${rest}`;
    }
  }
  if (outcome === 'done') return trimmed;
  if (outcome === 'error') {
    return /\bfailed$/iu.test(trimmed) ? trimmed : `${trimmed} failed`;
  }
  return /\bstopped$/iu.test(trimmed) ? trimmed : `${trimmed} stopped`;
};

export const upsertAIToolActivity = <T extends AIToolActivity>(
  tools: readonly T[],
  tool: T
): T[] =>
  tools.some((item) => item.id === tool.id)
    ? tools.map((item) => (item.id === tool.id ? tool : item))
    : [...tools, tool];

const isSettledTool = <T extends AIToolActivity>(
  tool: T
): tool is T & SettledAIToolActivity<T> => tool.status !== 'running';

const areAllToolsSettled = <T extends AIToolActivity>(
  tools: readonly T[]
): tools is ReadonlyArray<T & SettledAIToolActivity<T>> =>
  tools.every(isSettledTool);

export const finalizeAIToolActivity = <T extends AIToolActivity>(
  tool: T,
  options?: FinalizeAIToolActivitiesOptions
): SettledAIToolActivity<T> => {
  if (isSettledTool(tool)) return tool;
  const outcome = options?.outcome ?? 'done';
  const status: Exclude<AIToolActivityStatus, 'running'> =
    outcome === 'done' ? 'done' : 'error';
  const label =
    tool.label !== undefined ? settleToolLabel(tool.label, outcome) : undefined;
  return {
    ...tool,
    ...(label !== undefined ? { label } : {}),
    status,
  };
};

export const finalizeAIToolActivities = <T extends AIToolActivity>(
  tools: readonly T[],
  options?: FinalizeAIToolActivitiesOptions
): ReadonlyArray<SettledAIToolActivity<T>> => {
  if (areAllToolsSettled(tools)) return tools;
  return tools.map((tool) => finalizeAIToolActivity(tool, options));
};
