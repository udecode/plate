import {
  AuthoredPolicyPort,
  cloneValue,
  type CommitAdmission,
  type CommitDraft,
  createEditor,
  createKit,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  getCapabilityInstance,
  getPlainText,
  getProjectedNodeOrigin,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  type Point,
  type Range,
  registerEditorAdmissionCheck,
  sameValue,
  type Selection,
  SelectionApi,
  type Step,
  type TextNode,
  type Transaction,
} from '../../core';
import { deserializeMarkdown, serializeMarkdown } from '../../markdown';

const LOCK_CAPABILITY_SYMBOL = Symbol.for('platejs.vnext.lock');

const INLINE_TEXT_ELEMENT_TYPES = new Set([
  'a',
  'badge',
  'code',
  'date',
  'em',
  'footnote',
  'inline_equation',
  'kbd',
  'link',
  'mark',
  'mention',
  'span',
  'strong',
  'sub',
  'sup',
  'tag',
]);

let nextSyncAgentClientSeq = 0;

function allocateSyncClientSeq(): number {
  nextSyncAgentClientSeq = Math.max(
    nextSyncAgentClientSeq + 1,
    Date.now() * 1000
  );
  return nextSyncAgentClientSeq;
}

interface AiSuggestionRecord {
  readonly authorId: string;
  readonly createdAt: number;
  readonly id: string;
  readonly kind: 'delete' | 'insert';
  readonly offset: number;
  readonly path: Path;
  readonly root?: string;
  readonly text: string;
}

interface AiAuthoredPortLike {
  readonly acceptSuggestion?: (id: string) => boolean;
  readonly getMode?: () => 'editing' | 'suggesting';
  readonly rejectSuggestion?: (id: string) => boolean;
  readonly setMode?: (mode: 'editing' | 'suggesting') => void;
}

function readRootNodesSafe(
  doc: DocumentValue,
  root?: string
): readonly Descendant[] {
  if (!root || root === 'main') return doc.children;
  const { roots } = doc;
  return roots && Object.hasOwn(roots, root) ? (roots[root] ?? []) : [];
}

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
      mode?: 'insert_after' | 'insert_before' | 'replace';
    }>
  | Readonly<{
      blockId: string;
      expectedRevision: string;
      markdown: string;
      mode?: 'insert_after' | 'insert_before' | 'replace';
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
  admit?: (room: string, envelope: any, options?: any) => any;
  getDocument?: (room: string, options?: any) => any;
  getSnapshot?: (room?: string, options?: any) => any;
  getSnapshotAsync?: (room?: string, options?: any) => Promise<any>;
  run?: (
    room: string,
    grant: any,
    fn: (...args: any[]) => any,
    options?: any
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

type LensObjectLike = Readonly<{
  checkWrite?: (draft: CommitDraft) => CommitAdmission;
  project?: (
    nodes: readonly Descendant[],
    root?: string
  ) => readonly Descendant[];
  projectValue?: (doc: DocumentValue) => DocumentValue;
  readOnly?: boolean;
}>;

interface ProjectedBlockEntry {
  readonly blockId: string;
  readonly projectedIndex: number;
  readonly projectedNode: Descendant;
  readonly rawIndex: number;
  readonly rawNode: Descendant;
}

interface PlainTextLeafSegment {
  readonly leafEnd: number;
  readonly leafStart: number;
  readonly node: TextNode;
  readonly path: Path;
}

function isCustomLens(lens?: AIVisibilityLens): boolean {
  return lens !== undefined && lens !== 'allow-all';
}

function isLensReadOnly(lens?: AIVisibilityLens): boolean {
  if (!isCustomLens(lens)) return false;
  if (typeof lens !== 'object' || lens === null) return true;
  const port = lens as LensObjectLike;
  if (port.readOnly === true) return true;
  // Fail closed on non-'allow-all' lens objects lacking a projector.
  if (
    typeof port.projectValue !== 'function' &&
    typeof port.project !== 'function'
  ) {
    return true;
  }
  return false;
}

function projectDocumentWithLens(
  value: DocumentValue,
  lens?: AIVisibilityLens
): DocumentValue {
  if (!isCustomLens(lens)) {
    return value;
  }
  if (typeof lens !== 'object' || lens === null) {
    return { children: [] };
  }
  const port = lens as LensObjectLike;
  if (typeof port.projectValue === 'function') {
    return port.projectValue(value);
  }
  if (typeof port.project === 'function') {
    let nextRoots: Record<string, readonly Descendant[]> | undefined;
    if (value.roots) {
      nextRoots = Object.create(null) as Record<string, readonly Descendant[]>;
      for (const rKey of Object.keys(value.roots)) {
        if (!isSafeObjectKey(rKey) || !Object.hasOwn(value.roots, rKey)) {
          continue;
        }
        nextRoots[rKey] = port.project(value.roots[rKey], rKey);
      }
    }
    return {
      ...value,
      children: port.project(value.children, 'main'),
      ...(nextRoots ? { roots: nextRoots } : {}),
    };
  }
  // Fail closed on unknown plain lens objects lacking projectValue/project.
  return { children: [] };
}

function resolveRawIndexForProjectedNode(
  projectedNode: Descendant,
  projectedIndex: number,
  rawNodes: readonly Descendant[],
  rawIndexByRef: ReadonlyMap<object, number>,
  claimedRaw: ReadonlySet<number>,
  hasLens: boolean
): number {
  let cur: unknown = projectedNode;
  const seen = new WeakSet<object>();
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur);
    const directIdx = rawIndexByRef.get(cur);
    if (directIdx !== undefined && !claimedRaw.has(directIdx)) {
      return directIdx;
    }
    const origin = getProjectedNodeOrigin(cur);
    if (!origin || origin === cur) break;
    cur = origin;
  }
  if (
    isElementNode(projectedNode) &&
    typeof projectedNode.id === 'string' &&
    projectedNode.id.length > 0
  ) {
    for (let i = 0; i < rawNodes.length; i += 1) {
      if (claimedRaw.has(i)) continue;
      const candidate = rawNodes[i];
      if (isElementNode(candidate) && candidate.id === projectedNode.id) {
        return i;
      }
    }
  }
  if (
    !hasLens &&
    projectedIndex < rawNodes.length &&
    !claimedRaw.has(projectedIndex)
  ) {
    return projectedIndex;
  }
  for (let i = 0; i < rawNodes.length; i += 1) {
    if (claimedRaw.has(i)) continue;
    if (sameValue(rawNodes[i], projectedNode)) return i;
  }
  return -1;
}

function projectBlocksWithOrigin(
  rawDoc: DocumentValue,
  lens?: AIVisibilityLens,
  root?: string
): {
  readonly byRawIndex: ReadonlyMap<number, ProjectedBlockEntry>;
  readonly entries: readonly ProjectedBlockEntry[];
  readonly projectedDoc: DocumentValue;
} {
  const projectedDoc = projectDocumentWithLens(rawDoc, lens);
  const rawNodes = readRootNodesSafe(rawDoc, root);
  const projectedNodes = readRootNodesSafe(projectedDoc, root);
  const hasLens = isCustomLens(lens);

  const rawIndexByRef = new Map<object, number>();
  for (let i = 0; i < rawNodes.length; i += 1) {
    const node = rawNodes[i];
    if (node && typeof node === 'object') {
      rawIndexByRef.set(node, i);
    }
  }

  const claimedRaw = new Set<number>();
  const entries: ProjectedBlockEntry[] = [];
  const byRawIndex = new Map<number, ProjectedBlockEntry>();

  for (let pIdx = 0; pIdx < projectedNodes.length; pIdx += 1) {
    const projectedNode = projectedNodes[pIdx];
    const rawIndex = resolveRawIndexForProjectedNode(
      projectedNode,
      pIdx,
      rawNodes,
      rawIndexByRef,
      claimedRaw,
      hasLens
    );
    if (rawIndex >= 0) claimedRaw.add(rawIndex);
    const entry: ProjectedBlockEntry = {
      blockId: getBlockIdAt(projectedNode, pIdx),
      projectedIndex: pIdx,
      projectedNode,
      rawIndex,
      rawNode: rawIndex >= 0 ? rawNodes[rawIndex] : projectedNode,
    };
    entries.push(entry);
    if (rawIndex >= 0) {
      byRawIndex.set(rawIndex, entry);
    }
  }

  return { byRawIndex, entries, projectedDoc };
}

function resolveProjectedBlockEntry(
  entries: readonly ProjectedBlockEntry[],
  blockId: string
): ProjectedBlockEntry | null {
  for (const entry of entries) {
    if (
      (isElementNode(entry.projectedNode) &&
        entry.projectedNode.id === blockId) ||
      entry.blockId === blockId
    ) {
      return entry;
    }
  }
  const m = /^block-(\d+)$/.exec(blockId);
  if (m) {
    const idx = Number(m[1]);
    if (Number.isInteger(idx) && idx >= 0 && idx < entries.length) {
      return entries[idx];
    }
  }
  return null;
}

function makeToolError(
  code: EditorToolErrorCode,
  postRevision: string,
  reason: string,
  preRevision = postRevision
): EditorToolErrorResult {
  return { code, ok: false, postRevision, preRevision, reason };
}

function adaptLensForSyncServer(
  lens?: AIVisibilityLens
): Record<string, unknown> | undefined {
  if (!isCustomLens(lens) || typeof lens !== 'object' || lens === null) {
    return undefined;
  }
  const port = lens as LensObjectLike;
  if (
    typeof port.projectValue === 'function' &&
    typeof port.checkWrite === 'function'
  ) {
    return lens;
  }
  const readOnly = isLensReadOnly(lens);
  return {
    ...lens,
    checkWrite:
      typeof port.checkWrite === 'function'
        ? port.checkWrite.bind(port)
        : () =>
            readOnly
              ? { allow: false, reason: 'Lens is read-only' }
              : { allow: true },
    projectValue:
      typeof port.projectValue === 'function'
        ? port.projectValue.bind(port)
        : (value: DocumentValue) => projectDocumentWithLens(value, lens),
  };
}

function runTxWithLensCheck(
  editor: Editor,
  lens: AIVisibilityLens | undefined,
  meta: {
    readonly merge: false;
    readonly origin: string;
    readonly userId: string;
  },
  fn: (tx: Transaction) => void
): {
  readonly committed: ReturnType<Editor['tx']>;
  readonly lensDenial: string | null;
} {
  let lensDenial: string | null = null;
  const hasLensCheck =
    isCustomLens(lens) &&
    typeof (lens as LensObjectLike).checkWrite === 'function';
  const unregister = hasLensCheck
    ? registerEditorAdmissionCheck(editor, (draft) => {
        const admission = checkLensWriteDraft(
          draft.before,
          draft.after,
          draft.steps,
          lens,
          meta.origin,
          meta.userId
        );
        if (!admission.allow) {
          lensDenial = admission.reason ?? 'Write denied by lens';
        }
        return admission;
      })
    : null;
  try {
    return { committed: editor.tx(fn, meta), lensDenial };
  } finally {
    unregister?.();
  }
}

function createAgentPresenceChannel(authorId: string) {
  let currentPresence: EditorAgentPresence | null = null;
  const presenceListeners = new Set<() => void>();
  return {
    dispose: () => {
      currentPresence = null;
      presenceListeners.clear();
    },
    presence: () => currentPresence,
    setPresence: (next: Parameters<EditorAgent['setPresence']>[0]) => {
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
    subscribePresence: (listener: () => void) => {
      presenceListeners.add(listener);
      return () => {
        presenceListeners.delete(listener);
      };
    },
  };
}

function executeReadOnlyAgentTool(
  name: string,
  input: Readonly<Record<string, unknown>>,
  ctx: Readonly<{
    comments: boolean;
    entries: readonly ProjectedBlockEntry[];
    ink: boolean;
    isEntryLocked: (entry: ProjectedBlockEntry) => boolean;
    lens?: AIVisibilityLens;
    prefix: string;
    projectedDoc: DocumentValue;
    rev: string;
  }>
): EditorToolResult | null {
  const {
    comments,
    entries,
    ink,
    isEntryLocked,
    lens,
    prefix,
    projectedDoc,
    rev,
  } = ctx;
  if (name === `${prefix}_read` || name === 'read_blocks') {
    const startOffset =
      typeof input.cursor === 'string' && /^\d+$/.test(input.cursor)
        ? Math.min(Number(input.cursor), entries.length)
        : 0;
    const rawLimit = input.limit;
    const limit =
      typeof rawLimit === 'number' && Number.isInteger(rawLimit) && rawLimit > 0
        ? rawLimit
        : entries.length;
    const slice = entries.slice(startOffset, startOffset + limit);
    const blocks: EditorReadBlock[] = slice.map((entry) => ({
      id: entry.blockId,
      locked: isEntryLocked(entry),
      markdown: serializeMarkdown([entry.projectedNode]),
      revision: rev,
      type: isElementNode(entry.projectedNode)
        ? entry.projectedNode.type
        : 'text',
    }));
    const endOffset = startOffset + slice.length;
    const remaining = Math.max(0, entries.length - endOffset);
    return {
      blocks,
      code: 'ok',
      kind: 'read',
      more: remaining,
      nextCursor: remaining > 0 ? String(endOffset) : null,
      ok: true,
      postRevision: rev,
      preRevision: rev,
      truncated: remaining > 0,
    };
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
      const lensRO = isLensReadOnly(lens);
      for (const entry of entries) {
        const text = getPlainText([entry.projectedNode]);
        if (normalizeMatchText(text).includes(query)) {
          matches.push({
            blockId: entry.blockId,
            excerpt: clipCitationSnippet(text),
            revision: rev,
            writable: !lensRO && !isEntryLocked(entry),
          });
        }
      }
    }
    return {
      code: 'ok',
      kind: 'find',
      matches,
      ok: true,
      postRevision: rev,
      preRevision: rev,
      truncated: false,
    };
  }
  if (name === `${prefix}_read_ink`) {
    if (!ink) return makeToolError('denied', rev, 'Ink tool is not enabled');
    const { blockRevisions, passages } = readInkPassagesFromDoc(
      projectedDoc,
      rev
    );
    return {
      blockRevisions,
      code: 'ok',
      kind: 'ink',
      more: 0,
      ok: true,
      passages,
      postRevision: rev,
      preRevision: rev,
      truncated: false,
    };
  }
  if (name === `${prefix}_comments`) {
    if (!comments) {
      return makeToolError('denied', rev, 'Comments tool is not enabled');
    }
    return {
      code: 'ok',
      comments: readCommentsListFromDoc(projectedDoc),
      kind: 'comments',
      more: 0,
      nextCursor: null,
      ok: true,
      postRevision: rev,
      preRevision: rev,
      truncated: false,
    };
  }
  return null;
}

function checkLensWriteDraft(
  rawDoc: DocumentValue,
  afterDoc: DocumentValue,
  steps: readonly Step[],
  lens: AIVisibilityLens | undefined,
  origin: string,
  authorId: string
): CommitAdmission {
  if (!isCustomLens(lens)) return { allow: true };
  if (isLensReadOnly(lens)) {
    return { allow: false, reason: 'Lens is read-only' };
  }
  const port = lens as LensObjectLike;
  if (typeof port.checkWrite === 'function') {
    return port.checkWrite({
      after: afterDoc,
      before: rawDoc,
      meta: { origin, userId: authorId },
      selectionAfter: null,
      selectionBefore: null,
      steps,
    });
  }
  return { allow: true };
}

function isRangeLike(value: unknown): value is Range {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  const anchor = rec.anchor as Record<string, unknown> | undefined;
  const focus = rec.focus as Record<string, unknown> | undefined;
  return Boolean(
    anchor &&
    focus &&
    Array.isArray(anchor.path) &&
    typeof anchor.offset === 'number' &&
    Array.isArray(focus.path) &&
    typeof focus.offset === 'number'
  );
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

const SELECTION_START_MARKER = '<Selection>';
const SELECTION_END_MARKER = '</Selection>';

function isEditorReadOnly(editor: Editor): boolean {
  const read = editor.read as Editor['read'] & {
    readonly readOnly?: () => boolean;
    readonly view?: { readonly isReadOnly?: () => boolean };
  };
  if (typeof read.readOnly === 'function' && read.readOnly()) return true;
  if (typeof read.view?.isReadOnly === 'function' && read.view.isReadOnly()) {
    return true;
  }
  return false;
}

function isNodeLockedFlag(node: Descendant | null | undefined): boolean {
  return Boolean(
    node &&
    isElementNode(node) &&
    (node as { readonly locked?: unknown }).locked === true
  );
}

function hasLockedDescendant(node: Descendant | null | undefined): boolean {
  if (!node) return false;
  if (isNodeLockedFlag(node)) return true;
  if (!isElementNode(node)) return false;
  return node.children.some(hasLockedDescendant);
}

function pathsOverlapOrContain(a: Path, b: Path): boolean {
  return (
    a.length === 0 ||
    pathEquals(a, b) ||
    pathIsAncestor(a, b) ||
    pathIsAncestor(b, a)
  );
}

function isPathLockedOnEditor(
  editor: Editor,
  path: Path,
  root?: string
): boolean {
  const targetRoot = root ?? 'main';
  for (let len = 1; len <= path.length; len += 1) {
    const ancestor = editor.read.node(path.slice(0, len), root);
    if (isNodeLockedFlag(ancestor)) return true;
  }
  const targetNode = editor.read.node(path, root);
  if (hasLockedDescendant(targetNode)) return true;

  const lockState = getCapabilityInstance<{
    readonly lockedEntries?: ReadonlyArray<{
      readonly path: Path;
      readonly root?: string;
    }>;
    readonly lockedPaths?: ReadonlyArray<
      Path | { readonly path: Path; readonly root?: string }
    >;
    readonly lockedRoots?: ReadonlySet<string> | readonly string[];
  }>(editor, LOCK_CAPABILITY_SYMBOL)?.state;
  if (lockState) {
    const { lockedRoots } = lockState;
    if (lockedRoots) {
      const hasRoot = (r: string) =>
        lockedRoots instanceof Set
          ? lockedRoots.has(r)
          : Array.isArray(lockedRoots) && lockedRoots.includes(r);
      if (hasRoot(targetRoot) || (root !== undefined && hasRoot(root))) {
        return true;
      }
    }
    if (Array.isArray(lockState.lockedEntries)) {
      for (const entry of lockState.lockedEntries) {
        if (!entry || !Array.isArray(entry.path)) continue;
        if ((entry.root ?? 'main') !== targetRoot) continue;
        if (pathsOverlapOrContain(entry.path, path)) return true;
      }
    } else if (Array.isArray(lockState.lockedPaths)) {
      for (const item of lockState.lockedPaths) {
        if (Array.isArray(item)) {
          if (targetRoot === 'main' && pathsOverlapOrContain(item, path)) {
            return true;
          }
        } else if (
          item &&
          typeof item === 'object' &&
          Array.isArray(item.path) &&
          (item.root ?? 'main') === targetRoot &&
          pathsOverlapOrContain(item.path, path)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

function orderRangePoints(range: Range): readonly [Point, Point] {
  const cmp = pathCompare(range.anchor.path, range.focus.path);
  if (cmp < 0) return [range.anchor, range.focus];
  if (cmp > 0) return [range.focus, range.anchor];
  return range.anchor.offset <= range.focus.offset
    ? [range.anchor, range.focus]
    : [range.focus, range.anchor];
}

function isRangeCollapsed(range: Range): boolean {
  return (
    pathEquals(range.anchor.path, range.focus.path) &&
    range.anchor.offset === range.focus.offset
  );
}

function getBlockIdAt(node: Descendant, index: number): string {
  return isElementNode(node) &&
    typeof node.id === 'string' &&
    node.id.length > 0
    ? node.id
    : `block-${index}`;
}

function findBlockIndexById(
  children: readonly Descendant[],
  blockId: string
): number {
  for (let i = 0; i < children.length; i += 1) {
    const node = children[i];
    if (isElementNode(node) && node.id === blockId) return i;
  }
  const m = /^block-(\d+)$/.exec(blockId);
  if (m) {
    const idx = Number(m[1]);
    if (Number.isInteger(idx) && idx >= 0 && idx < children.length) {
      return idx;
    }
  }
  return -1;
}

function readPendingSuggestionsFromDoc(
  doc: DocumentValue
): AiSuggestionRecord[] {
  const col = doc.records?.suggestions;
  if (!col || typeof col !== 'object') return [];
  const out: AiSuggestionRecord[] = [];
  for (const [key, value] of Object.entries(col)) {
    if (!isSafeObjectKey(key) || !value || typeof value !== 'object') continue;
    const rec = value as Record<string, unknown>;
    if (
      typeof rec.id === 'string' &&
      (rec.kind === 'insert' || rec.kind === 'delete') &&
      typeof rec.offset === 'number' &&
      Array.isArray(rec.path) &&
      typeof rec.text === 'string'
    ) {
      out.push(rec as unknown as AiSuggestionRecord);
    }
  }
  return out;
}

function readCommentsListFromDoc(
  doc: DocumentValue
): EditorCommentThreadItem[] {
  const col = doc.records?.comments;
  if (!col || typeof col !== 'object') return [];
  const anchors = (doc.records?.commentAnchors ?? {}) as Record<
    string,
    {
      readonly quote?: { readonly exact?: string };
      readonly start?: { readonly elementId?: string };
    }
  >;
  const items: EditorCommentThreadItem[] = [];
  for (const raw of Object.values(col)) {
    if (!raw || typeof raw !== 'object') continue;
    const thread = raw as Record<string, unknown>;
    if (typeof thread.id !== 'string') continue;
    const threadId = thread.id;
    const rawMessages = Array.isArray(thread.messages)
      ? (thread.messages as ReadonlyArray<Record<string, unknown>>)
      : [];
    const messages: EditorCommentEntry[] = rawMessages.map((m, idx) => ({
      authorId:
        typeof m.userId === 'string'
          ? m.userId
          : typeof thread.authorId === 'string'
            ? thread.authorId
            : 'anon',
      body:
        typeof m.body === 'string'
          ? m.body
          : Array.isArray(m.body)
            ? getPlainText(m.body as readonly Descendant[])
            : '',
      createdAt:
        typeof m.createdAt === 'string'
          ? m.createdAt
          : typeof thread.createdAt === 'string'
            ? thread.createdAt
            : '',
      ...(typeof m.editedAt === 'string' ? { editedAt: m.editedAt } : {}),
      id: typeof m.id === 'string' ? m.id : `${threadId}-msg-${idx}`,
    }));
    const target = thread.target as Record<string, unknown> | undefined;
    const anchor = anchors[thread.id];
    const resolution = thread.resolution as
      | Record<string, unknown>
      | null
      | undefined;
    items.push({
      attached: Boolean(anchor || target?.type === 'change'),
      ...(target?.type === 'change' && typeof target.id === 'string'
        ? { changeId: target.id, changeStatus: 'pending' as const }
        : {}),
      ...(anchor?.start?.elementId
        ? { elementId: anchor.start.elementId }
        : {}),
      messages,
      ...(typeof thread.excerpt === 'string' && thread.excerpt
        ? { quote: thread.excerpt }
        : anchor?.quote?.exact
          ? { quote: anchor.quote.exact }
          : {}),
      resolved: Boolean(thread.resolved || resolution),
      ...(resolution && typeof resolution.resolvedAt === 'string'
        ? { resolvedAt: resolution.resolvedAt }
        : {}),
      threadId: thread.id,
    });
  }
  return items;
}

function readInkPassagesFromDoc(
  doc: DocumentValue,
  rev: string
): {
  readonly blockRevisions: Readonly<Record<string, string>>;
  readonly passages: readonly EditorInkPassage[];
} {
  const passages: EditorInkPassage[] = [];
  const blockRevisions: Record<string, string> = {};
  const records = doc.records ?? {};
  const inkCollection = (records.ink ?? records.ink_strokes ?? {}) as Record<
    string,
    unknown
  >;

  const marksByBlock = new Map<string, EditorInkPassageMark[]>();
  for (const [id, entry] of Object.entries(inkCollection)) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const blockId =
      typeof rec.blockId === 'string'
        ? rec.blockId
        : typeof rec.targetId === 'string'
          ? rec.targetId
          : 'block-0';
    let list = marksByBlock.get(blockId);
    if (!list) {
      list = [];
      marksByBlock.set(blockId, list);
    }
    list.push({ ...rec, id: typeof rec.id === 'string' ? rec.id : id });
  }

  for (let i = 0; i < doc.children.length; i += 1) {
    const child = doc.children[i];
    const blockId = getBlockIdAt(child, i);
    const isInkBlock =
      isElementNode(child) &&
      (child.type === 'ink' ||
        child.type === 'ink_canvas' ||
        Array.isArray((child as Record<string, unknown>).strokes));
    const recMarks = marksByBlock.get(blockId) ?? [];
    if (!isInkBlock && recMarks.length === 0) continue;
    const blockStrokes =
      isElementNode(child) &&
      Array.isArray((child as Record<string, unknown>).strokes)
        ? (
            (child as Record<string, unknown>).strokes as ReadonlyArray<
              Record<string, unknown>
            >
          ).map((s, idx) => ({
            ...s,
            id: typeof s.id === 'string' ? s.id : `${blockId}-stroke-${idx}`,
          }))
        : [];
    const marks: EditorInkPassageMark[] = [...blockStrokes, ...recMarks];
    const text = getPlainText([child]);
    blockRevisions[blockId] = rev;
    passages.push({
      blockId,
      clusters: [],
      copy: text,
      marks,
      revision: rev,
      start: 0,
      text,
      words: [],
    });
  }

  for (const [blockId, marks] of marksByBlock) {
    if (Object.hasOwn(blockRevisions, blockId)) continue;
    blockRevisions[blockId] = rev;
    passages.push({
      blockId,
      clusters: [],
      copy: '',
      marks,
      revision: rev,
      start: 0,
      text: '',
      words: [],
    });
  }

  return { blockRevisions, passages };
}

function readEditorRevision(editor: EditorAgentTarget): string {
  if (!('getSession' in editor)) return '1';
  const session = editor.getSession() as {
    readonly docVersion?: number;
    readonly epoch?: number;
    readonly version?: number;
  };
  if (typeof session.docVersion === 'number') {
    return String(session.docVersion + 1);
  }
  if (typeof session.version === 'number') {
    return String(session.version + 1);
  }
  return String(session.epoch ?? 1);
}

function parseMarkdownToBlocks(
  markdown: string,
  preserveId?: string
): ElementNode[] {
  const parsed = deserializeMarkdown(markdown);
  const elements: ElementNode[] = [];
  for (const node of parsed) {
    if (isElementNode(node)) {
      elements.push(cloneValue(node));
    } else if (isTextNode(node)) {
      elements.push({ children: [cloneValue(node)], type: 'paragraph' });
    }
  }
  if (elements.length === 0) {
    elements.push({
      children: [{ text: markdown }],
      type: 'paragraph',
    });
  }
  if (preserveId && elements[0]) {
    elements[0] = { ...elements[0], id: preserveId };
  }
  return elements;
}

function findNthOccurrence(
  haystack: string,
  needle: string,
  occurrence = 1
): number {
  if (!needle) return -1;
  const target = Math.max(1, Math.floor(occurrence));
  let from = 0;
  let found = -1;
  for (let i = 0; i < target; i += 1) {
    found = haystack.indexOf(needle, from);
    if (found === -1) return -1;
    from = found + needle.length;
  }
  return found;
}

function collectPlainTextLeafSegments(
  block: Descendant,
  basePath: Path
): {
  readonly segments: readonly PlainTextLeafSegment[];
  readonly text: string;
} {
  const segments: PlainTextLeafSegment[] = [];
  let text = '';
  const seen = new WeakSet<object>();

  const walk = (nodes: readonly Descendant[], parentPath: Path) => {
    const hasInlineSibling = nodes.some(isTextNode);
    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i];
      const p = [...parentPath, i];
      if (isTextNode(n)) {
        const leafStart = text.length;
        text += n.text;
        segments.push({
          leafEnd: text.length,
          leafStart,
          node: n,
          path: p,
        });
      } else if (isElementNode(n)) {
        if (seen.has(n)) continue;
        seen.add(n);
        const isInlineEl =
          hasInlineSibling || INLINE_TEXT_ELEMENT_TYPES.has(n.type);
        if (!isInlineEl && i > 0 && text.length > 0 && !text.endsWith('\n')) {
          text += '\n';
        }
        walk(n.children, p);
        seen.delete(n);
      }
    }
  };

  if (isTextNode(block)) {
    segments.push({
      leafEnd: block.text.length,
      leafStart: 0,
      node: block,
      path: basePath,
    });
    return { segments, text: block.text };
  }
  if (isElementNode(block)) {
    walk(block.children, basePath);
  }
  return { segments, text };
}

function applyDirectReplaceTextRange(
  tx: Transaction,
  block: Descendant,
  blockIndex: number,
  startChar: number,
  endChar: number,
  replacement: string
): void {
  const { segments } = collectPlainTextLeafSegments(block, [blockIndex]);
  if (segments.length === 0) return;

  let insertTarget: { readonly offset: number; readonly path: Path } | null =
    null;
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const seg = segments[i];
    const ovStart = Math.max(startChar, seg.leafStart);
    const ovEnd = Math.min(endChar, seg.leafEnd);
    if (ovEnd > ovStart) {
      tx.deleteText(seg.path, ovStart - seg.leafStart, ovEnd - ovStart);
      insertTarget = { offset: ovStart - seg.leafStart, path: seg.path };
    }
  }
  if (!insertTarget) {
    const first = segments[0];
    insertTarget = {
      offset: Math.max(0, Math.min(startChar, first.leafEnd - first.leafStart)),
      path: first.path,
    };
  }
  if (replacement.length > 0) {
    tx.insertText(insertTarget.path, insertTarget.offset, replacement);
  }
}

function applyEditsToEditor(
  editor: Editor,
  input: Readonly<Record<string, unknown>>,
  cfg: Readonly<{
    access: EditorAgentAccess;
    allowRemoteMediaUrl?: (url: string) => boolean;
    authorId: string;
    blocks?: Readonly<Record<string, EditorBlockToolAdapter>>;
    lens?: AIVisibilityLens;
    rev: string;
  }>
): EditorWriteReceipt {
  const { access, authorId, blocks, lens, rev } = cfg;
  if (isEditorReadOnly(editor) || (access as string) === 'read') {
    return makeToolError('denied', rev, 'Editor is read-only');
  }
  if (isLensReadOnly(lens)) {
    return makeToolError('denied', rev, 'Lens is read-only');
  }

  const rawList: unknown = Array.isArray(input.edits)
    ? input.edits
    : typeof input.blockId === 'string'
      ? [input]
      : null;
  const parsedEdits = parseEditorEdits(rawList);
  if (!parsedEdits.ok || parsedEdits.edits.length === 0) {
    return makeToolError(
      'invalid',
      rev,
      parsedEdits.ok ? 'No edits provided' : parsedEdits.errors.join('; ')
    );
  }

  const delivery = resolveEditDelivery(access, input);
  const rawDoc = editor.read.value();
  const { entries: projectedEntries } = projectBlocksWithOrigin(rawDoc, lens);

  const validated: Array<{
    readonly builtBlock?: ElementNode;
    readonly block: Descendant;
    readonly blockId: string;
    readonly edit: EditorEditItem;
    readonly matchOffset?: number;
    readonly rawIndex: number;
  }> = [];

  for (const edit of parsedEdits.edits) {
    const entry = resolveProjectedBlockEntry(projectedEntries, edit.blockId);
    if (!entry || entry.rawIndex < 0) {
      return makeToolError(
        'not_found',
        rev,
        `Block "${edit.blockId}" not found`
      );
    }
    const { rawIndex, rawNode, projectedNode } = entry;
    const resolvedBlockId = entry.blockId;
    if (
      typeof edit.expectedRevision === 'string' &&
      edit.expectedRevision.length > 0 &&
      edit.expectedRevision !== rev
    ) {
      return makeToolError(
        'stale',
        rev,
        `Revision mismatch for block "${edit.blockId}": expected ${edit.expectedRevision}, got ${rev}`
      );
    }
    if (isPathLockedOnEditor(editor, [rawIndex])) {
      return makeToolError('locked', rev, `Block "${edit.blockId}" is locked`);
    }

    let matchOffset: number | undefined;
    if ('oldText' in edit && typeof edit.oldText === 'string') {
      // Match strictly against the lens-projected node so masked text cannot be probed.
      const projectedPlain = collectPlainTextLeafSegments(projectedNode, [
        rawIndex,
      ]).text;
      const projectedPos = findNthOccurrence(
        projectedPlain,
        edit.oldText,
        edit.occurrence ?? 1
      );
      if (projectedPos === -1) {
        return makeToolError(
          'not_found',
          rev,
          `Target text not found in block "${edit.blockId}"`
        );
      }
      const rawPlain = collectPlainTextLeafSegments(rawNode, [rawIndex]).text;
      if (projectedPlain !== rawPlain) {
        return makeToolError(
          'denied',
          rev,
          `Target text in block "${edit.blockId}" cannot be mapped through lens`
        );
      }
      matchOffset = projectedPos;
    }

    let builtBlock: ElementNode | undefined;
    if ('block' in edit && edit.block) {
      const adapter = blocks?.[edit.block.type];
      if (!adapter) {
        return makeToolError(
          'invalid',
          rev,
          `Unknown block tool type "${edit.block.type}"`
        );
      }
      const built = adapter.build(edit.block.input, {
        allowRemoteMediaUrl: cfg.allowRemoteMediaUrl ?? (() => false),
        read: editor.read,
      });
      if (!built) {
        return makeToolError(
          'invalid',
          rev,
          `Block adapter "${edit.block.type}" returned null`
        );
      }
      const mode = edit.mode ?? 'replace';
      const preserveId =
        mode === 'replace' &&
        isElementNode(rawNode) &&
        typeof rawNode.id === 'string'
          ? rawNode.id
          : undefined;
      builtBlock = {
        children: Array.isArray(built.children)
          ? (built.children as readonly Descendant[])
          : [{ text: '' }],
        type: typeof built.type === 'string' ? built.type : edit.block.type,
        ...built,
        ...(preserveId ? { id: preserveId } : {}),
      };
    }

    validated.push({
      ...(builtBlock ? { builtBlock } : {}),
      block: rawNode,
      blockId: resolvedBlockId,
      edit,
      matchOffset,
      rawIndex,
    });
  }

  const authoredPort = editor.getPort(AuthoredPolicyPort) as
    | AiAuthoredPortLike
    | undefined;
  const isSuggestingMode = authoredPort?.getMode?.() === 'suggesting';

  const runValidatedEdits = (
    tx: Transaction,
    useSuggestingTextOps: boolean,
    onAffected: (blockId: string) => void,
    onChangeId: (changeId: string) => void
  ) => {
    const liveIndices = validated.map((v) => v.rawIndex);
    let sugCounter = 0;
    const now = Date.now();
    const makeSugId = () => {
      sugCounter += 1;
      const id = `sug_${authorId}_${now}_${sugCounter}`;
      onChangeId(id);
      return id;
    };
    const pushSuggestion = (
      kind: 'delete' | 'insert',
      path: Path,
      offset: number,
      text: string
    ) => {
      const id = makeSugId();
      tx.setRecord('suggestions', id, {
        authorId,
        createdAt: now + sugCounter,
        id,
        kind,
        offset,
        path,
        text,
      } satisfies AiSuggestionRecord);
    };

    const shiftAfterSplice = (
      fromItemIdx: number,
      atIdx: number,
      delta: number
    ) => {
      for (let j = fromItemIdx + 1; j < liveIndices.length; j += 1) {
        if (liveIndices[j] === -1) continue;
        if (delta < 0 && liveIndices[j] === atIdx) {
          liveIndices[j] = -1;
        } else if (liveIndices[j] >= atIdx) {
          liveIndices[j] += delta;
        }
      }
    };

    for (let itemIdx = 0; itemIdx < validated.length; itemIdx += 1) {
      const item = validated[itemIdx];
      const curIdx = liveIndices[itemIdx];
      if (curIdx < 0) continue;
      const curChildren = tx.value().children;
      const curBlock = curChildren[curIdx];
      if (!curBlock) continue;
      const { edit } = item;

      if (delivery === 'suggest') {
        const { segments, text: flatText } = collectPlainTextLeafSegments(
          curBlock,
          [curIdx]
        );
        const firstSeg = segments[0];
        const lastSeg = segments.at(-1) ?? firstSeg;
        const firstLeafPath = firstSeg ? firstSeg.path : [curIdx, 0];
        const lastLeafPath = lastSeg ? lastSeg.path : firstLeafPath;
        const lastLeafLen = lastSeg ? lastSeg.node.text.length : 0;

        if (edit.mode === 'delete') {
          if (useSuggestingTextOps) {
            if (flatText.length > 0) {
              applyDirectReplaceTextRange(
                tx,
                curBlock,
                curIdx,
                0,
                flatText.length,
                ''
              );
            }
          } else {
            for (const seg of segments) {
              if (seg.node.text.length > 0) {
                pushSuggestion('delete', seg.path, 0, seg.node.text);
              }
            }
          }
          onAffected(item.blockId);
          continue;
        }

        if ('oldText' in edit && typeof edit.oldText === 'string') {
          const pos = findNthOccurrence(
            flatText,
            edit.oldText,
            edit.occurrence ?? 1
          );
          if (pos !== -1) {
            const endPos = pos + edit.oldText.length;
            if (useSuggestingTextOps) {
              applyDirectReplaceTextRange(
                tx,
                curBlock,
                curIdx,
                pos,
                endPos,
                edit.newText
              );
            } else {
              let insertTarget: {
                readonly offset: number;
                readonly path: Path;
              } | null = null;
              for (const seg of segments) {
                const ovStart = Math.max(pos, seg.leafStart);
                const ovEnd = Math.min(endPos, seg.leafEnd);
                if (ovEnd > ovStart) {
                  const localStart = ovStart - seg.leafStart;
                  const localText = seg.node.text.slice(
                    localStart,
                    ovEnd - seg.leafStart
                  );
                  if (localText.length > 0) {
                    pushSuggestion('delete', seg.path, localStart, localText);
                  }
                  insertTarget = {
                    offset: ovEnd - seg.leafStart,
                    path: seg.path,
                  };
                }
              }
              if (edit.newText.length > 0) {
                const target = insertTarget ?? {
                  offset: Math.min(pos, firstSeg?.node.text.length ?? 0),
                  path: firstLeafPath,
                };
                pushSuggestion(
                  'insert',
                  target.path,
                  target.offset,
                  edit.newText
                );
              }
            }
            onAffected(item.blockId);
          }
          continue;
        }

        const nextText =
          'markdown' in edit && typeof edit.markdown === 'string'
            ? getPlainText(parseMarkdownToBlocks(edit.markdown))
            : item.builtBlock
              ? getPlainText([item.builtBlock])
              : '';
        if (useSuggestingTextOps) {
          if (!edit.mode || edit.mode === 'replace') {
            applyDirectReplaceTextRange(
              tx,
              curBlock,
              curIdx,
              0,
              flatText.length,
              nextText
            );
          } else if (nextText.length > 0) {
            if (edit.mode === 'insert_before') {
              tx.insertText(firstLeafPath, 0, nextText);
            } else {
              tx.insertText(lastLeafPath, lastLeafLen, nextText);
            }
          }
        } else {
          if ((!edit.mode || edit.mode === 'replace') && flatText.length > 0) {
            for (const seg of segments) {
              if (seg.node.text.length > 0) {
                pushSuggestion('delete', seg.path, 0, seg.node.text);
              }
            }
          }
          if (nextText.length > 0) {
            pushSuggestion(
              'insert',
              edit.mode === 'insert_before' ? firstLeafPath : lastLeafPath,
              edit.mode === 'insert_before' ? 0 : lastLeafLen,
              nextText
            );
          }
        }
        onAffected(item.blockId);
        continue;
      }

      // Direct delivery
      if (edit.mode === 'delete') {
        tx.removeNodes([], curIdx, 1);
        shiftAfterSplice(itemIdx, curIdx, -1);
        onAffected(item.blockId);
        continue;
      }

      if ('oldText' in edit && typeof edit.oldText === 'string') {
        const curPlain = collectPlainTextLeafSegments(curBlock, [curIdx]).text;
        const pos = findNthOccurrence(
          curPlain,
          edit.oldText,
          edit.occurrence ?? 1
        );
        if (pos !== -1) {
          applyDirectReplaceTextRange(
            tx,
            curBlock,
            curIdx,
            pos,
            pos + edit.oldText.length,
            edit.newText
          );
          onAffected(item.blockId);
        }
        continue;
      }

      if ('markdown' in edit && typeof edit.markdown === 'string') {
        const mode = edit.mode ?? 'replace';
        const preserveId =
          mode === 'replace' &&
          isElementNode(curBlock) &&
          typeof curBlock.id === 'string'
            ? curBlock.id
            : undefined;
        const nextNodes = parseMarkdownToBlocks(edit.markdown, preserveId);
        if (mode === 'insert_before') {
          tx.insertNodes([], curIdx, nextNodes);
          shiftAfterSplice(itemIdx, curIdx, nextNodes.length);
        } else if (mode === 'insert_after') {
          tx.insertNodes([], curIdx + 1, nextNodes);
          shiftAfterSplice(itemIdx, curIdx + 1, nextNodes.length);
        } else {
          tx.removeNodes([], curIdx, 1);
          tx.insertNodes([], curIdx, nextNodes);
          if (nextNodes.length !== 1) {
            shiftAfterSplice(itemIdx, curIdx + 1, nextNodes.length - 1);
          }
        }
        onAffected(item.blockId);
        continue;
      }

      if (item.builtBlock) {
        const mode = edit.mode ?? 'replace';
        if (mode === 'insert_before') {
          tx.insertNodes([], curIdx, [item.builtBlock]);
          shiftAfterSplice(itemIdx, curIdx, 1);
        } else if (mode === 'insert_after') {
          tx.insertNodes([], curIdx + 1, [item.builtBlock]);
          shiftAfterSplice(itemIdx, curIdx + 1, 1);
        } else {
          tx.removeNodes([], curIdx, 1);
          tx.insertNodes([], curIdx, [item.builtBlock]);
        }
        onAffected(item.blockId);
      }
    }
  };

  const affectedBlockIds: string[] = [];
  let firstChangeId: string | undefined;
  const canSwitchSuggestMode =
    delivery === 'suggest' &&
    isSuggestingMode &&
    typeof authoredPort?.setMode === 'function';
  const useSuggestingTextOps =
    delivery === 'suggest' && isSuggestingMode && !canSwitchSuggestMode;

  if (canSwitchSuggestMode) authoredPort.setMode?.('editing');
  let txOutcome: ReturnType<typeof runTxWithLensCheck>;
  try {
    txOutcome = runTxWithLensCheck(
      editor,
      lens,
      { merge: false, origin: 'ai:edit', userId: authorId },
      (tx) => {
        runValidatedEdits(
          tx,
          useSuggestingTextOps,
          (blockId) => {
            if (!affectedBlockIds.includes(blockId)) {
              affectedBlockIds.push(blockId);
            }
          },
          (changeId) => {
            firstChangeId ??= changeId;
          }
        );
      }
    );
  } finally {
    if (canSwitchSuggestMode) authoredPort.setMode?.('suggesting');
  }

  const { committed, lensDenial } = txOutcome;
  const postRevision = readEditorRevision(editor);
  if (lensDenial !== null) {
    return makeToolError('denied', postRevision, lensDenial, rev);
  }
  if (committed === null) {
    return makeToolError(
      'locked',
      postRevision,
      'Edit transaction was rejected by editor policy',
      rev
    );
  }
  if (!firstChangeId && delivery === 'suggest' && committed.steps.length > 0) {
    for (const step of committed.steps) {
      if (step.kind === 'recordOp' && step.collection === 'suggestions') {
        firstChangeId = step.id;
        break;
      }
    }
  }

  const blockRevisions: Record<string, string> = {};
  for (const id of affectedBlockIds) {
    blockRevisions[id] = postRevision;
  }

  return {
    affectedBlockIds,
    blockRevisions,
    ...(firstChangeId ? { changeId: firstChangeId } : {}),
    code: 'applied',
    delivery,
    kind: 'write',
    ok: true,
    postRevision,
    preRevision: rev,
  };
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
  const presenceChannel = createAgentPresenceChannel(authorId);
  const tools = getEditorTools({ access, comments, ink, prefix });

  const readRawDocument = (): DocumentValue =>
    'read' in editor ? editor.read.value() : editor.value;
  const readRevision = (): string => readEditorRevision(editor);

  const traceDone = (
    name: string,
    input: Readonly<Record<string, unknown>>,
    ts: number,
    res: EditorToolResult
  ): EditorToolResult => {
    options.onTrace?.({
      actor: authorId,
      ...(res.ok && res.kind === 'write'
        ? { affectedBlockIds: res.affectedBlockIds }
        : {}),
      ...(res.ok && res.kind === 'write' && res.changeId
        ? { changeId: res.changeId }
        : {}),
      durationMs: Date.now() - ts,
      ...(!res.ok ? { errorCode: res.code, reason: res.reason } : {}),
      inputKeys: Object.keys(input),
      status: res.ok ? 'done' : res.code === 'denied' ? 'denied' : 'error',
      tool: name,
      ts: Date.now(),
    });
    return res;
  };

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
    return makeToolError('denied', rev, reason);
  };

  const runToolBody = (
    name: string,
    input: Readonly<Record<string, unknown>>,
    rev: string,
    ts: number
  ): EditorToolResult => {
    if (name === `${prefix}_edit` || name === 'edit_block') {
      if (!('tx' in editor)) {
        return traceDone(
          name,
          input,
          ts,
          makeToolError(
            'denied',
            rev,
            'Read-only snapshot target cannot be mutated'
          )
        );
      }
      return traceDone(
        name,
        input,
        ts,
        applyEditsToEditor(editor, input, {
          access,
          allowRemoteMediaUrl: options.allowRemoteMediaUrl,
          authorId,
          blocks: options.blocks,
          lens: options.lens,
          rev,
        })
      );
    }
    const { entries, projectedDoc } = projectBlocksWithOrigin(
      readRawDocument(),
      options.lens
    );
    const readOnlyRes = executeReadOnlyAgentTool(name, input, {
      comments,
      entries,
      ink,
      isEntryLocked: (entry) =>
        'read' in editor && entry.rawIndex >= 0
          ? isPathLockedOnEditor(editor, [entry.rawIndex])
          : hasLockedDescendant(entry.projectedNode),
      lens: options.lens,
      prefix,
      projectedDoc,
      rev,
    });
    if (readOnlyRes) return traceDone(name, input, ts, readOnlyRes);
    return makeToolError('not_found', rev, `Unknown tool "${name}"`);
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
    const makeAborted = (): EditorToolErrorResult =>
      makeToolError('aborted', readRevision(), 'Tool execution aborted');
    if (execOpts?.signal?.aborted) return makeAborted();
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
      if (execOpts?.signal?.aborted) return makeAborted();
      if (!allowed) {
        return makeDeniedResult(
          name,
          input,
          readRevision(),
          'Tool execution denied by allow policy'
        );
      }
    }
    const idempotencyKey = execOpts?.idempotencyKey;
    const payloadHash = idempotencyKey ? JSON.stringify({ input, name }) : '';
    if (idempotencyKey && options.idempotencyStore) {
      const cached = await options.idempotencyStore.get(idempotencyKey);
      if (execOpts?.signal?.aborted) return makeAborted();
      if (cached) {
        if (cached.payloadHash !== payloadHash) {
          return makeToolError(
            'conflict',
            readRevision(),
            'Idempotency key reused with different payload'
          );
        }
        return cached.result;
      }
    }
    const currentRev = readRevision();
    options.onTrace?.({
      actor: authorId,
      inputKeys: Object.keys(input),
      status: 'running',
      tool: name,
      ts,
    });
    const result = runToolBody(name, input, currentRev, ts);
    if (result.ok && idempotencyKey && options.idempotencyStore) {
      await options.idempotencyStore.set(idempotencyKey, {
        payloadHash,
        result,
      });
    }
    return result;
  };

  const commitBranch = (
    branch: unknown,
    commitOpts?: EditorCommitBranchOptions
  ): EditorWriteReceipt => {
    const preRev = readRevision();
    if (!('tx' in editor)) {
      return makeToolError(
        'denied',
        preRev,
        'Read-only target cannot commit branch'
      );
    }
    if (isEditorReadOnly(editor)) {
      return makeToolError('denied', preRev, 'Editor is read-only');
    }
    if (isLensReadOnly(options.lens)) {
      return makeToolError('denied', preRev, 'Lens is read-only');
    }
    if (options.allow) {
      const call = buildToolCallDescriptor(
        `${prefix}_edit`,
        {
          ...(commitOpts?.delivery ? { delivery: commitOpts.delivery } : {}),
          ...(commitOpts?.reason ? { reason: commitOpts.reason } : {}),
        },
        tools,
        prefix,
        options.editorId
      );
      const allowed = options.allow(call, {});
      if (allowed !== true) {
        return makeDeniedResult(
          `${prefix}_edit`,
          call.input,
          preRev,
          typeof allowed === 'object' && allowed !== null
            ? 'Async allow policy requires async execute()'
            : 'Branch commit denied by allow policy'
        );
      }
    }
    if (!branch || typeof branch !== 'object') {
      return makeToolError('invalid', preRev, 'Invalid branch input');
    }
    const candidate = branch as {
      readonly children?: readonly Descendant[];
      readonly read?: { readonly value?: () => DocumentValue };
      readonly value?: DocumentValue | (() => DocumentValue);
    };
    const branchValue: DocumentValue | null =
      typeof candidate.read?.value === 'function'
        ? candidate.read.value()
        : typeof candidate.value === 'function'
          ? candidate.value()
          : candidate.value && Array.isArray(candidate.value.children)
            ? candidate.value
            : Array.isArray(candidate.children)
              ? { children: candidate.children }
              : null;
    if (!branchValue) {
      return makeToolError(
        'invalid',
        preRev,
        'Branch does not expose a valid document value'
      );
    }

    if (commitOpts?.expectedRevisions) {
      for (const [blockId, exp] of Object.entries(
        commitOpts.expectedRevisions
      )) {
        if (exp && exp !== preRev) {
          return makeToolError(
            'stale',
            preRev,
            `Stale expectedRevision for block "${blockId}"`
          );
        }
      }
    }

    const currentDoc = editor.read.value();
    const delivery: EditorEditDelivery =
      access === 'edit' && commitOpts?.delivery === 'direct'
        ? 'direct'
        : 'suggest';

    const { entries: projectedEntries } = projectBlocksWithOrigin(
      currentDoc,
      options.lens
    );
    const ops: Array<
      | {
          readonly blockId: string;
          readonly kind: 'delete';
          readonly rawIndex: number;
        }
      | {
          readonly blockId: string;
          readonly kind: 'replace';
          readonly node: Descendant;
          readonly rawIndex: number;
        }
    > = [];
    const affectedBlockIds: string[] = [];

    for (let i = 0; i < projectedEntries.length; i += 1) {
      const entry = projectedEntries[i];
      const nextNode = branchValue.children[i];
      if (nextNode !== undefined && sameValue(entry.projectedNode, nextNode)) {
        continue;
      }
      if (entry.rawIndex < 0) {
        return makeToolError(
          'denied',
          preRev,
          `Projected block "${entry.blockId}" cannot be mapped to raw document`
        );
      }
      if (isPathLockedOnEditor(editor, [entry.rawIndex])) {
        return makeToolError(
          'locked',
          preRev,
          `Block "${entry.blockId}" is locked`
        );
      }
      affectedBlockIds.push(entry.blockId);
      if (nextNode === undefined) {
        ops.push({
          blockId: entry.blockId,
          kind: 'delete',
          rawIndex: entry.rawIndex,
        });
      } else {
        ops.push({
          blockId: entry.blockId,
          kind: 'replace',
          node: nextNode,
          rawIndex: entry.rawIndex,
        });
      }
    }

    const appended =
      branchValue.children.length > projectedEntries.length
        ? branchValue.children.slice(projectedEntries.length)
        : [];
    for (let j = 0; j < appended.length; j += 1) {
      affectedBlockIds.push(
        getBlockIdAt(appended[j], projectedEntries.length + j)
      );
    }

    if (ops.length === 0 && appended.length === 0) {
      return makeToolError(
        'unchanged',
        preRev,
        'Branch has no changes compared to editor'
      );
    }

    if (delivery === 'direct') {
      const lastEntry = projectedEntries.at(-1);
      let appendAt =
        lastEntry && lastEntry.rawIndex >= 0
          ? lastEntry.rawIndex + 1
          : currentDoc.children.length;
      const descendingOps = [...ops].sort((a, b) => b.rawIndex - a.rawIndex);
      const { committed, lensDenial } = runTxWithLensCheck(
        editor,
        options.lens,
        { merge: false, origin: 'ai:commit-branch', userId: authorId },
        (tx) => {
          for (const op of descendingOps) {
            tx.removeNodes([], op.rawIndex, 1);
            if (op.kind === 'replace') {
              tx.insertNodes([], op.rawIndex, [cloneValue(op.node)]);
            } else if (op.rawIndex < appendAt) {
              appendAt -= 1;
            }
          }
          if (appended.length > 0) {
            tx.insertNodes([], appendAt, cloneValue(appended));
          }
        }
      );
      const postRev = readRevision();
      if (lensDenial !== null) {
        return makeToolError('denied', postRev, lensDenial, preRev);
      }
      if (!committed) {
        return makeToolError(
          'locked',
          postRev,
          'Branch commit was rejected',
          preRev
        );
      }
      return {
        affectedBlockIds,
        code: 'applied',
        delivery: 'direct',
        kind: 'write',
        ok: true,
        postRevision: postRev,
        preRevision: preRev,
      };
    }

    const edits: EditorEditItem[] = [];
    for (const op of ops) {
      if (op.kind === 'delete') {
        edits.push({
          blockId: op.blockId,
          expectedRevision: preRev,
          mode: 'delete',
        });
      } else {
        edits.push({
          blockId: op.blockId,
          expectedRevision: preRev,
          markdown: serializeMarkdown([op.node]),
          mode: 'replace',
        });
      }
    }
    const lastProjected = projectedEntries.at(-1);
    if (appended.length > 0 && lastProjected) {
      edits.push({
        blockId: lastProjected.blockId,
        expectedRevision: preRev,
        markdown: serializeMarkdown(appended),
        mode: 'insert_after',
      });
    }
    return applyEditsToEditor(
      editor,
      { delivery: 'suggest', edits },
      {
        access,
        allowRemoteMediaUrl: options.allowRemoteMediaUrl,
        authorId,
        blocks: options.blocks,
        lens: options.lens,
        rev: preRev,
      }
    );
  };

  return {
    access,
    authorId,
    comments,
    commitBranch,
    dispose: presenceChannel.dispose,
    ...(options.editorId !== undefined ? { editorId: options.editorId } : {}),
    execute,
    executeSync,
    ink,
    prefix,
    presence: presenceChannel.presence,
    setPresence: presenceChannel.setPresence,
    subscribePresence: presenceChannel.subscribePresence,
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
  const presenceChannel = createAgentPresenceChannel(authorId);
  const tools = getEditorTools({ access, comments, ink, prefix });
  const adaptedServerLens = adaptLensForSyncServer(options.lens);

  const buildServerCallOptions = (
    includeLens = true
  ): Record<string, unknown> | undefined => {
    const callOpts: Record<string, unknown> = {};
    if (options.grant !== undefined) callOpts.grant = options.grant;
    if (options.token !== undefined) callOpts.token = options.token;
    if (options.headers !== undefined) callOpts.headers = options.headers;
    if (includeLens && adaptedServerLens !== undefined) {
      callOpts.lens = adaptedServerLens;
    }
    return Object.keys(callOpts).length > 0 ? callOpts : undefined;
  };

  const readRoomDocument = async (
    includeLens = true
  ): Promise<{
    revision: string;
    value: DocumentValue;
  }> => {
    const callOpts = buildServerCallOptions(includeLens);
    if (server.getSnapshotAsync) {
      const snap = await server.getSnapshotAsync(options.room, callOpts);
      return {
        revision: String(snap.revision),
        value: snap.value,
      };
    }
    if (server.getSnapshot) {
      const snap = await server.getSnapshot(options.room, callOpts);
      return {
        revision: String(snap.revision),
        value: snap.value,
      };
    }
    if (server.getDocument) {
      const res = await server.getDocument(options.room, callOpts);
      if (res && typeof res === 'object' && 'document' in res) {
        const snap = res as {
          readonly document: DocumentValue;
          readonly revision?: number;
        };
        return {
          revision: String(snap.revision ?? 0),
          value: snap.document ?? { children: [] },
        };
      }
      const value = res as DocumentValue | null | undefined;
      return {
        revision: '0',
        value: value ?? { children: [] },
      };
    }
    return { revision: '0', value: { children: [] } };
  };

  return {
    access,
    authorId,
    comments,
    dispose: presenceChannel.dispose,
    ...(options.editorId !== undefined ? { editorId: options.editorId } : {}),
    execute: async (name, input, execOpts): Promise<EditorToolResult> => {
      const makeAborted = (rev: string): EditorToolErrorResult =>
        makeToolError('aborted', rev, 'Tool execution aborted');
      if (execOpts?.signal?.aborted) return makeAborted('0');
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
        if (execOpts?.signal?.aborted) return makeAborted('0');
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
          return makeToolError(
            'denied',
            '0',
            'Tool execution denied by allow policy'
          );
        }
      }
      const idempotencyKey = execOpts?.idempotencyKey;
      const payloadHash = idempotencyKey ? JSON.stringify({ input, name }) : '';
      if (idempotencyKey && options.idempotencyStore) {
        const cached = await options.idempotencyStore.get(idempotencyKey);
        if (execOpts?.signal?.aborted) return makeAborted('0');
        if (cached) {
          if (cached.payloadHash !== payloadHash) {
            return makeToolError(
              'conflict',
              '0',
              'Idempotency key reused with different payload'
            );
          }
          return cached.result;
        }
      }

      const isEditTool = name === `${prefix}_edit` || name === 'edit_block';
      const useRawForAdmit =
        isEditTool &&
        typeof server.run !== 'function' &&
        typeof server.admit === 'function' &&
        isCustomLens(options.lens);
      const { revision: rev, value: rawValue } =
        await readRoomDocument(!useRawForAdmit);
      if (execOpts?.signal?.aborted) return makeAborted(rev);

      options.onTrace?.({
        actor: authorId,
        inputKeys: Object.keys(input),
        status: 'running',
        tool: name,
        ts,
      });

      const finish = async (
        res: EditorToolResult
      ): Promise<EditorToolResult> => {
        if (res.ok && idempotencyKey && options.idempotencyStore) {
          await options.idempotencyStore.set(idempotencyKey, {
            payloadHash,
            result: res,
          });
        }
        options.onTrace?.({
          actor: authorId,
          durationMs: Date.now() - ts,
          ...(!res.ok ? { errorCode: res.code, reason: res.reason } : {}),
          inputKeys: Object.keys(input),
          status: res.ok ? 'done' : res.code === 'denied' ? 'denied' : 'error',
          tool: name,
          ts: Date.now(),
        });
        return res;
      };

      if (isEditTool) {
        if (isLensReadOnly(options.lens)) {
          return finish(makeToolError('denied', rev, 'Lens is read-only'));
        }
        if (typeof server.run === 'function') {
          const runOpts: Record<string, unknown> = {
            ...buildServerCallOptions(true),
            ...(execOpts?.signal ? { signal: execOpts.signal } : {}),
          };
          const runRes = await server.run(
            options.room,
            options.grant ?? { access, actorId: authorId },
            (roomEditor: Editor) =>
              applyEditsToEditor(roomEditor, input, {
                access,
                allowRemoteMediaUrl: options.allowRemoteMediaUrl,
                authorId,
                blocks: options.blocks,
                lens: options.lens,
                rev,
              }),
            Object.keys(runOpts).length > 0 ? runOpts : undefined
          );
          if (execOpts?.signal?.aborted) return makeAborted(rev);
          // Never fall through from server.run to server.admit (prevents double-writes).
          if (runRes && typeof runRes === 'object' && 'ok' in runRes) {
            return finish(runRes as EditorToolResult);
          }
          return finish(
            makeToolError(
              'invalid',
              rev,
              'Sync server run() did not return a tool result'
            )
          );
        }
        if (typeof server.admit === 'function') {
          const scratchEditor = createEditor(
            createKit([]),
            cloneValue(rawValue),
            { userId: authorId }
          );
          const capturedSteps: Step[] = [];
          const unsub = scratchEditor.subscribeCommit((commit) => {
            capturedSteps.push(...commit.steps);
          });
          let localResult: EditorWriteReceipt;
          try {
            localResult = applyEditsToEditor(scratchEditor, input, {
              access,
              allowRemoteMediaUrl: options.allowRemoteMediaUrl,
              authorId,
              blocks: options.blocks,
              lens: options.lens,
              rev,
            });
          } finally {
            unsub();
          }
          if (!localResult.ok) return finish(localResult);
          if (capturedSteps.length === 0) {
            return finish(
              makeToolError('unchanged', rev, 'No steps produced by edit')
            );
          }
          const clientSeq = allocateSyncClientSeq();
          const baseRevision = Number.isFinite(Number(rev)) ? Number(rev) : 0;
          const admission = await server.admit(
            options.room,
            {
              actorId: authorId,
              baseRevision,
              clientSeq,
              steps: capturedSteps,
              timestamp: Date.now(),
              version: 4,
            },
            buildServerCallOptions(true)
          );
          const postRevision = String(admission.revision ?? rev);
          if (!admission.accepted) {
            return finish(
              makeToolError(
                admission.reason === 'unauthorized' ? 'denied' : 'conflict',
                postRevision,
                admission.reason ?? 'Server rejected edit',
                rev
              )
            );
          }
          if (
            admission.committed &&
            typeof admission.committed.clientSeq === 'number' &&
            admission.committed.clientSeq !== clientSeq
          ) {
            return finish(
              makeToolError(
                'conflict',
                postRevision,
                'Sync server deduplicated conflicting clientSeq',
                rev
              )
            );
          }
          const blockRevisions: Record<string, string> = {};
          for (const id of localResult.affectedBlockIds) {
            blockRevisions[id] = postRevision;
          }
          return finish({
            ...localResult,
            blockRevisions,
            postRevision,
            preRevision: rev,
          });
        }
        return finish(
          makeToolError(
            'denied',
            rev,
            'Sync server host does not support admit() or run()'
          )
        );
      }

      const { entries, projectedDoc } = projectBlocksWithOrigin(
        rawValue,
        options.lens
      );
      const readOnlyRes = executeReadOnlyAgentTool(name, input, {
        comments,
        entries,
        ink,
        isEntryLocked: (entry) => hasLockedDescendant(entry.projectedNode),
        lens: options.lens,
        prefix,
        projectedDoc,
        rev,
      });
      if (readOnlyRes) return finish(readOnlyRes);
      return finish(makeToolError('not_found', rev, `Unknown tool "${name}"`));
    },
    ink,
    prefix,
    presence: presenceChannel.presence,
    setPresence: presenceChannel.setPresence,
    subscribePresence: presenceChannel.subscribePresence,
    tools,
  };
}

export function registerEditorTools(
  agent: EditorAgent,
  options: RegisterEditorToolsOptions
): () => void {
  const controller = new AbortController();
  const contexts = Array.isArray(options.modelContext)
    ? options.modelContext
    : options.modelContext
      ? [options.modelContext]
      : [];

  for (const ctx of contexts) {
    if (!ctx || typeof ctx.registerTool !== 'function') continue;
    for (const tool of agent.tools) {
      try {
        const registration = ctx.registerTool(
          {
            annotations: tool.annotations,
            description: tool.description,
            execute: async (
              input: Readonly<Record<string, unknown>>,
              execCtx?: Readonly<{ signal?: AbortSignal }>
            ) => {
              if (controller.signal.aborted || execCtx?.signal?.aborted) {
                return {
                  code: 'aborted',
                  ok: false,
                  postRevision: '0',
                  preRevision: '0',
                  reason: 'Tool registration disposed',
                } satisfies EditorToolErrorResult;
              }
              const call: EditorToolCall = {
                ...(agent.editorId !== undefined
                  ? { editorId: agent.editorId }
                  : {}),
                input,
                name: tool.name,
                readOnly: tool.readOnly,
                writes: tool.writes,
              };
              const allowed = await options.allow(call, {
                ...(execCtx?.signal ? { signal: execCtx.signal } : {}),
              });
              if (controller.signal.aborted || execCtx?.signal?.aborted) {
                return {
                  code: 'aborted',
                  ok: false,
                  postRevision: '0',
                  preRevision: '0',
                  reason: 'Tool registration disposed',
                } satisfies EditorToolErrorResult;
              }
              if (!allowed) {
                return {
                  code: 'denied',
                  ok: false,
                  postRevision: '0',
                  preRevision: '0',
                  reason: 'Tool execution denied by allow policy',
                } satisfies EditorToolErrorResult;
              }
              return agent.execute(tool.name, input, {
                ...(execCtx?.signal ? { signal: execCtx.signal } : {}),
              });
            },
            inputSchema: tool.inputSchema,
            name: tool.name,
            ...(tool.title !== undefined ? { title: tool.title } : {}),
          },
          {
            ...(options.exposedTo ? { exposedTo: options.exposedTo } : {}),
            signal: controller.signal,
          }
        );
        if (registration && typeof registration.then === 'function') {
          void registration.catch((error: unknown) => {
            options.onError?.(error);
          });
        }
      } catch (error) {
        options.onError?.(error);
      }
    }
  }

  return () => {
    controller.abort();
  };
}

export function decideChange(
  editor: Editor,
  changeId: string,
  decision: 'accept' | 'reject'
): boolean {
  if (!changeId || isEditorReadOnly(editor)) return false;
  const port = editor.getPort(AuthoredPolicyPort) as
    | AiAuthoredPortLike
    | undefined;
  if (port?.acceptSuggestion && port.rejectSuggestion) {
    return decision === 'accept'
      ? port.acceptSuggestion(changeId)
      : port.rejectSuggestion(changeId);
  }
  const sug = editor.read.record('suggestions', changeId) as
    | AiSuggestionRecord
    | undefined;
  if (!sug) return false;
  if (decision === 'reject') {
    const committed = editor.tx(
      (tx) => {
        tx.deleteRecord('suggestions', changeId);
      },
      { merge: false, origin: 'authored:reject' }
    );
    return committed !== null;
  }
  const committed = editor.tx(
    (tx) => {
      const leaf = editor.read.node(sug.path, sug.root);
      if (leaf && isTextNode(leaf)) {
        const clamped = Math.max(0, Math.min(sug.offset, leaf.text.length));
        if (sug.kind === 'insert') {
          tx.insertText(sug.path, clamped, sug.text, sug.root);
        } else if (sug.kind === 'delete') {
          const delLen = Math.min(sug.text.length, leaf.text.length - clamped);
          if (delLen > 0) {
            tx.deleteText(sug.path, clamped, delLen, sug.root);
          }
        }
      }
      tx.deleteRecord('suggestions', changeId);
    },
    { merge: false, origin: 'authored:accept' }
  );
  return committed !== null;
}

export function writeProposal(
  editor: Editor,
  options: WriteArtifactProposalOptions
): boolean {
  if (isEditorReadOnly(editor)) return false;
  const children = editor.read.children();
  const blockIdx = findBlockIndexById(children, options.blockId);
  if (blockIdx === -1) return false;
  if (isPathLockedOnEditor(editor, [blockIdx])) return false;

  const block = children[blockIdx];
  const firstLeaf = collectPlainTextLeafSegments(block, [blockIdx]).segments[0];
  if (!firstLeaf) return false;

  const now = Date.now();
  const committed = editor.tx(
    (tx) => {
      let cursor = 0;
      let spanIdx = 0;
      for (const span of options.spans) {
        const text = typeof span.text === 'string' ? span.text : '';
        const { kind } = span;
        if (kind === 'equal' || kind === 'keep') {
          cursor += text.length;
          continue;
        }
        if (kind === 'delete' || kind === 'remove') {
          if (text.length > 0) {
            const id =
              spanIdx === 0
                ? options.changeId
                : `${options.changeId}_${spanIdx}`;
            spanIdx += 1;
            tx.setRecord('suggestions', id, {
              authorId: options.agentId,
              createdAt: now + spanIdx,
              id,
              kind: 'delete',
              offset: Math.min(cursor, firstLeaf.node.text.length),
              path: firstLeaf.path,
              text,
            } satisfies AiSuggestionRecord);
            cursor += text.length;
          }
          continue;
        }
        if (text.length > 0) {
          const id =
            spanIdx === 0 ? options.changeId : `${options.changeId}_${spanIdx}`;
          spanIdx += 1;
          tx.setRecord('suggestions', id, {
            authorId: options.agentId,
            createdAt: now + spanIdx,
            id,
            kind: 'insert',
            offset: Math.min(cursor, firstLeaf.node.text.length),
            path: firstLeaf.path,
            text,
          } satisfies AiSuggestionRecord);
        }
      }
    },
    { merge: false, origin: 'ai:proposal', userId: options.agentId }
  );
  return committed !== null;
}

function resolveSelectionBlockBounds(
  sel: Selection | Range | null,
  rootNodesLength: number
): readonly [number, number] | null {
  if (!sel || rootNodesLength === 0) return null;
  if (isRangeLike(sel)) {
    const [start, end] = orderRangePoints(sel);
    const startIdx = Math.max(
      0,
      Math.min(start.path[0] ?? 0, rootNodesLength - 1)
    );
    const endIdx = Math.max(
      startIdx,
      Math.min(end.path[0] ?? startIdx, rootNodesLength - 1)
    );
    return [startIdx, endIdx];
  }
  if (SelectionApi.isNode(sel) && sel.paths.length > 0) {
    let minIdx = Number.POSITIVE_INFINITY;
    let maxIdx = -1;
    for (const p of sel.paths) {
      const idx = p[0];
      if (typeof idx === 'number' && idx >= 0 && idx < rootNodesLength) {
        if (idx < minIdx) minIdx = idx;
        if (idx > maxIdx) maxIdx = idx;
      }
    }
    if (maxIdx >= minIdx) return [minIdx, maxIdx];
  }
  return null;
}

export function hasEditableAISelection(
  editor: Editor,
  refs?: HasEditableAISelectionRefs
): boolean {
  if (isEditorReadOnly(editor) || isLensReadOnly(refs?.lens)) return false;
  const sel = editor.read.selection();
  if (!sel) return false;
  const root = SelectionApi.root(sel);
  const rawDoc = editor.read.value();
  const rootNodes = readRootNodesSafe(rawDoc, root);
  if (rootNodes.length === 0) return false;

  const { byRawIndex } = projectBlocksWithOrigin(rawDoc, refs?.lens, root);

  const checkBlockIndex = (idx: number): boolean => {
    if (idx < 0 || idx >= rootNodes.length) return false;
    const blockPath: Path = [idx];
    if (isPathLockedOnEditor(editor, blockPath, root)) return false;
    if (
      refs?.lockedBlocks?.some(
        (lb) =>
          pathEquals(lb.path, blockPath) || pathIsAncestor(lb.path, blockPath)
      )
    ) {
      return false;
    }
    if (isCustomLens(refs?.lens) && !byRawIndex.has(idx)) {
      return false;
    }
    return true;
  };

  if (SelectionApi.isNode(sel)) {
    if (sel.paths.length === 0) return false;
    for (const p of sel.paths) {
      const idx = p[0];
      if (typeof idx !== 'number' || !checkBlockIndex(idx)) return false;
      if (isPathLockedOnEditor(editor, p, root)) return false;
    }
    return true;
  }

  if (!isRangeLike(sel)) return false;
  const anchorNode = editor.read.node(sel.anchor.path, root);
  const focusNode = editor.read.node(sel.focus.path, root);
  if (!anchorNode || !focusNode) return false;

  if (refs?.tableCells && refs.tableCells.length === 0) {
    const startBlock = editor.read.node([sel.anchor.path[0] ?? 0], root);
    if (
      startBlock &&
      isElementNode(startBlock) &&
      startBlock.type === 'table'
    ) {
      return false;
    }
  }

  const [start, end] = orderRangePoints(sel);
  const startIdx = start.path[0] ?? 0;
  const endIdx = end.path[0] ?? startIdx;
  if (startIdx < 0 || endIdx >= rootNodes.length) return false;

  for (let i = startIdx; i <= endIdx; i += 1) {
    if (!checkBlockIndex(i)) return false;
  }
  return true;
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
  const errors: string[] = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item || typeof item !== 'object') {
      errors.push(`Edit at index ${i} must be an object`);
      continue;
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec.blockId !== 'string' || rec.blockId.length === 0) {
      errors.push(`Edit at index ${i} missing blockId`);
      continue;
    }
    if (
      rec.expectedRevision !== undefined &&
      typeof rec.expectedRevision !== 'string'
    ) {
      errors.push(`Edit at index ${i} has non-string expectedRevision`);
      continue;
    }
    const hasAction =
      rec.mode === 'delete' ||
      typeof rec.markdown === 'string' ||
      (typeof rec.oldText === 'string' && typeof rec.newText === 'string') ||
      (rec.block !== null && typeof rec.block === 'object');
    if (!hasAction) {
      errors.push(`Edit at index ${i} has no valid edit operation`);
      continue;
    }
    edits.push({
      ...rec,
      expectedRevision:
        typeof rec.expectedRevision === 'string' ? rec.expectedRevision : '',
    } as unknown as EditorEditItem);
  }
  if (errors.length > 0) {
    return { errors, ok: false };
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

function spliceMarkerIntoNode(
  node: Descendant,
  relativePath: Path,
  offset: number,
  marker: string
): Descendant {
  if (relativePath.length === 0) {
    if (!isTextNode(node)) return node;
    const clamped = Math.max(0, Math.min(offset, node.text.length));
    return {
      ...node,
      text: `${node.text.slice(0, clamped)}${marker}${node.text.slice(clamped)}`,
    };
  }
  if (!isElementNode(node)) return node;
  const [childIdx, ...rest] = relativePath;
  if (
    childIdx === undefined ||
    childIdx < 0 ||
    childIdx >= node.children.length
  ) {
    return node;
  }
  return {
    ...node,
    children: node.children.map((child, idx) =>
      idx === childIdx
        ? spliceMarkerIntoNode(child, rest, offset, marker)
        : child
    ),
  };
}

function sliceNodeTextRange(
  node: Descendant,
  basePath: Path,
  start: Point,
  end: Point
): Descendant | null {
  if (isTextNode(node)) {
    if (
      pathCompare(basePath, start.path) < 0 ||
      pathCompare(basePath, end.path) > 0
    ) {
      return null;
    }
    const lo = pathEquals(basePath, start.path)
      ? Math.max(0, Math.min(start.offset, node.text.length))
      : 0;
    const hi = pathEquals(basePath, end.path)
      ? Math.max(lo, Math.min(end.offset, node.text.length))
      : node.text.length;
    return { ...node, text: node.text.slice(lo, hi) };
  }
  if (isElementNode(node)) {
    const nextChildren: Descendant[] = [];
    for (let i = 0; i < node.children.length; i += 1) {
      const sliced = sliceNodeTextRange(
        node.children[i],
        [...basePath, i],
        start,
        end
      );
      if (sliced) nextChildren.push(sliced);
    }
    if (nextChildren.length === 0) return null;
    return { ...node, children: nextChildren };
  }
  return null;
}

export function serializeAIEditContext(
  editor: Editor,
  options?: SerializeAIEditContextOptions
): SerializedAIEditContext {
  const rawDoc = editor.read.value();
  const sel = editor.read.selection();
  const root = sel ? SelectionApi.root(sel) : undefined;
  const rootNodes = readRootNodesSafe(rawDoc, root);
  const { byRawIndex } = projectBlocksWithOrigin(rawDoc, options?.lens, root);

  const bounds = resolveSelectionBlockBounds(sel, rootNodes.length);
  const startIdx = bounds ? bounds[0] : 0;
  const endIdx = bounds ? bounds[1] : rootNodes.length - 1;

  const providedByPath = new Map(
    (options?.lockedBlocks ?? []).map((entry) => [
      entry.path.join(','),
      entry.ref,
    ])
  );
  const usedRefs = new Set(providedByPath.values());
  let nextRefIndex = 1;
  const allocateRef = (): string => {
    while (usedRefs.has(`l${nextRefIndex}`)) {
      nextRefIndex += 1;
    }
    const ref = `l${nextRefIndex}`;
    usedRefs.add(ref);
    nextRefIndex += 1;
    return ref;
  };

  const parts: string[] = [];
  const lockedSummaries: string[] = [];
  const refs: AILockedBlockRef[] = [];
  let unlockedRun: Descendant[] = [];

  const flushUnlocked = () => {
    if (unlockedRun.length === 0) return;
    const md = serializeMarkdown(unlockedRun).trim();
    if (md) parts.push(md);
    unlockedRun = [];
  };

  for (let i = startIdx; i <= endIdx; i += 1) {
    const entry = byRawIndex.get(i);
    if (!entry) continue;
    const { projectedNode } = entry;
    const path: Path = [i];
    const providedRef = providedByPath.get(path.join(','));
    const locked =
      providedRef !== undefined || isPathLockedOnEditor(editor, path, root);
    if (!locked) {
      unlockedRun.push(projectedNode);
      continue;
    }
    flushUnlocked();
    const ref = providedRef ?? allocateRef();
    refs.push({ path, ref });
    parts.push(`<${LOCKED_BLOCK_PLACEHOLDER_TAG} ref="${ref}" />`);
    const summary = clipCitationSnippet(getPlainText([projectedNode]));
    lockedSummaries.push(
      `<${LOCKED_BLOCK_PLACEHOLDER_TAG} ref="${ref}" />: ${summary}`
    );
  }
  flushUnlocked();

  return Object.freeze({
    lockedContext: lockedSummaries.join('\n'),
    markdown: parts.join('\n\n'),
    refs: Object.freeze(refs),
  });
}

export function serializeAISelectionMarkdown(
  editor: Editor,
  options?: SerializeAISelectionMarkdownOptions
): string {
  const rawDoc = editor.read.value();
  const sel = editor.read.selection();
  if (!sel) return '';

  const root = SelectionApi.root(sel);
  const rootNodes = readRootNodesSafe(rawDoc, root);
  if (rootNodes.length === 0) return '';

  const { byRawIndex } = projectBlocksWithOrigin(rawDoc, options?.lens, root);

  if (SelectionApi.isNode(sel)) {
    const picked: Descendant[] = [];
    const seenIdx = new Set<number>();
    for (const p of sel.paths) {
      const idx = p[0];
      if (typeof idx !== 'number' || seenIdx.has(idx)) continue;
      seenIdx.add(idx);
      const entry = byRawIndex.get(idx);
      if (entry) picked.push(cloneValue(entry.projectedNode));
    }
    return picked.length > 0 ? serializeMarkdown(picked) : '';
  }

  if (!isRangeLike(sel)) return '';

  const [start, end] = orderRangePoints(sel);
  const startIdx = Math.max(
    0,
    Math.min(start.path[0] ?? 0, rootNodes.length - 1)
  );
  const endIdx = Math.max(
    startIdx,
    Math.min(end.path[0] ?? startIdx, rootNodes.length - 1)
  );

  const selectedEntries: Array<{
    readonly idx: number;
    readonly node: Descendant;
  }> = [];
  for (let i = startIdx; i <= endIdx; i += 1) {
    const entry = byRawIndex.get(i);
    if (!entry) continue;
    selectedEntries.push({ idx: i, node: cloneValue(entry.projectedNode) });
  }
  if (selectedEntries.length === 0) return '';

  const includeMarkers = options?.includeSelectionMarkers === true;
  const expanded = !isRangeCollapsed(sel);

  if (includeMarkers && expanded) {
    const blocks = selectedEntries.map((e) => e.node);
    const entryPosByIdx = new Map<number, number>(
      selectedEntries.map((entry, pos) => [entry.idx, pos])
    );
    const points = [
      { marker: SELECTION_END_MARKER, point: end },
      { marker: SELECTION_START_MARKER, point: start },
    ];
    for (const { marker, point } of points) {
      const entryPos = entryPosByIdx.get(point.path[0] ?? -1);
      if (entryPos === undefined) continue;
      blocks[entryPos] = spliceMarkerIntoNode(
        blocks[entryPos],
        point.path.slice(1),
        point.offset,
        marker
      );
    }
    return serializeMarkdown(blocks)
      .replace(/\\?<Selection\\?>/g, SELECTION_START_MARKER)
      .replace(/\\?<\/Selection\\?>/g, SELECTION_END_MARKER);
  }

  if (expanded) {
    const sliced: Descendant[] = [];
    for (const entry of selectedEntries) {
      const s = sliceNodeTextRange(entry.node, [entry.idx], start, end);
      if (s) sliced.push(s);
    }
    if (sliced.length === 0) return '';
    return serializeMarkdown(sliced);
  }

  return serializeMarkdown(selectedEntries.map((e) => e.node));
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
  editor: Editor,
  blocks: readonly EditorReadBlock[]
): readonly WorkspaceAiSnapshotBlock[] {
  const doc = editor.read.value();
  const suggestions = readPendingSuggestionsFromDoc(doc);
  if (suggestions.length === 0) return blocks;
  const pendingBlockIds = new Set<string>();
  for (const sug of suggestions) {
    const blockIdx = sug.path[0];
    if (blockIdx === undefined) continue;
    const block = doc.children[blockIdx];
    if (block) {
      pendingBlockIds.add(getBlockIdAt(block, blockIdx));
    }
  }
  if (pendingBlockIds.size === 0) return blocks;
  return blocks.map((block) =>
    pendingBlockIds.has(block.id)
      ? { ...block, hasPendingSuggestion: true }
      : block
  );
}

export function readWorkspaceAiRecordRefs(
  editor: Editor,
  options?: ReadWorkspaceAiEditorSnapshotOptions
): readonly AIContextRecordRef[] {
  const providers = options?.recordProviders;
  if (!providers || providers.length === 0) return [];
  const projected = projectDocumentWithLens(editor.read.value(), options?.lens);
  const refs: AIContextRecordRef[] = [];
  const seen = new Set<string>();
  const maxRecords = options?.maxRecords ?? 100;

  const walk = (nodes: readonly Descendant[], basePath: Path) => {
    for (let i = 0; i < nodes.length; i += 1) {
      if (refs.length >= maxRecords) return;
      const node = nodes[i];
      if (!isElementNode(node)) continue;
      const path = [...basePath, i];
      const blockId = getBlockIdAt(node, i);
      for (const provider of providers) {
        if (!provider.extract) continue;
        const extracted = provider.extract({
          blockId,
          node,
          path,
          read: editor.read,
        });
        if (!extracted) continue;
        const list = Array.isArray(extracted) ? extracted : [extracted];
        for (const ref of list) {
          const dedupeKey = `${ref.kind}:${ref.id}:${ref.blockId}`;
          if (seen.has(dedupeKey)) continue;
          seen.add(dedupeKey);
          refs.push(ref);
          if (refs.length >= maxRecords) return;
        }
      }
      walk(node.children, path);
    }
  };
  walk(projected.children, []);
  return refs;
}

export function readWorkspaceAiEditorSnapshot(
  editor: Editor,
  options: ReadWorkspaceAiEditorSnapshotOptions
): WorkspaceAiEditorSnapshot {
  const rawBlocks = readWorkspaceAiEditableBlocks(editor, options);
  const blocks = annotatePendingAuthoredBlocks(editor, rawBlocks);
  const projected = projectDocumentWithLens(editor.read.value(), options.lens);
  const recordRefs = readWorkspaceAiRecordRefs(editor, options);
  return {
    blocks,
    markdown: serializeMarkdown(projected),
    recordRefs,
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
