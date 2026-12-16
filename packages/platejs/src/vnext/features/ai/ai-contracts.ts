import {
  applyStep,
  applyStepsToValue,
  AuthoredPolicyPort,
  cloneValue,
  type CommitAdmission,
  type CommitDraft,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  getPlainText,
  getProjectedNodeOrigin,
  getRawDocumentValue,
  HOOK_PROJECT_READ,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  LockPolicyPort,
  type Path,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  type Point,
  type Range,
  RangeApi,
  registerEditorAdmissionCheck,
  sameValue,
  type Selection,
  SelectionApi,
  type Step,
  type TextNode,
  type Transaction,
} from '../../core';
import { deserializeMarkdown, serializeMarkdown } from '../../markdown';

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

const BRANCH_SOURCE_SYMBOL = Symbol.for('platejs.vnext.branchSource');

function randomUint32(): number {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buf);
    return buf[0];
  }
  return Math.floor(Math.random() * 0x1_00_00_00_00) >>> 0;
}

// 30-bit random instance tag + 22-bit monotonic sequence stays within Number.MAX_SAFE_INTEGER.
const SYNC_AGENT_INSTANCE_TAG = (randomUint32() & 0x3f_ff_ff_ff) + 1;
let nextSyncAgentClientSeq = SYNC_AGENT_INSTANCE_TAG * 0x40_00_00;

function allocateSyncClientSeq(): number {
  nextSyncAgentClientSeq += 1;
  return nextSyncAgentClientSeq;
}

function normalizeDocRoot(root?: string): string | undefined {
  return root === undefined || root === 'main' ? undefined : root;
}

function getRawEditorValue(editor: Editor): DocumentValue {
  return getRawDocumentValue(editor);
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
  readonly getViewMode?: () => 'accepted' | 'proposed' | 'raw';
  readonly project?: (
    value: DocumentValue,
    mode: 'accepted' | 'proposed'
  ) => DocumentValue;
  readonly rejectSuggestion?: (id: string) => boolean;
  readonly withAuthor?: <T>(authorId: string, fn: () => T) => T;
}

function getNonEmptyId(node: unknown): string | undefined {
  return isElementNode(node) &&
    typeof node.id === 'string' &&
    node.id.length > 0
    ? node.id
    : undefined;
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
  const readOnlyTool = (
    suffix: string,
    description: string,
    properties: Record<string, unknown> = {}
  ): EditorToolDefinition => ({
    annotations: {
      consequentialHint: false,
      readOnlyHint: true,
      untrustedContentHint: true,
    },
    description,
    idempotent: true,
    inputSchema: { properties, type: 'object' },
    name: `${prefix}_${suffix}`,
    readOnly: true,
    writes: false,
  });
  const tools: EditorToolDefinition[] = [
    readOnlyTool('read', 'Read document blocks as markdown'),
    readOnlyTool('find', 'Search document text', { query: { type: 'string' } }),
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
    tools.push(readOnlyTool('comments', 'List document comments'));
  }
  if (opts.ink) {
    tools.push(readOnlyTool('read_ink', 'Read handwritten ink passages'));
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
  name?: string;
  project?: (
    nodes: readonly Descendant[],
    root?: string
  ) => readonly Descendant[];
  projectMeta?: (
    meta: Readonly<Record<string, unknown>>
  ) => Readonly<Record<string, unknown>>;
  projectRecords?: (
    records: Readonly<Record<string, Readonly<Record<string, unknown>>>>
  ) => Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  projectValue?: (doc: DocumentValue) => DocumentValue;
  readOnly?: boolean;
}>;

interface ProjectedBlockEntry {
  readonly blockId: string;
  readonly projectedIndex: number;
  readonly projectedNode: Descendant;
  readonly rawIndex: number;
  readonly rawNode: Descendant;
  readonly readIndex: number;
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
    // Apply projectRecords/projectMeta when provided; fail closed (drop) on project-only lenses.
    const nextRecords =
      typeof port.projectRecords === 'function' && value.records
        ? port.projectRecords(value.records)
        : undefined;
    const nextMeta =
      typeof port.projectMeta === 'function' && value.meta
        ? port.projectMeta(value.meta)
        : undefined;
    return {
      children: port.project(value.children, 'main'),
      ...(nextRoots ? { roots: nextRoots } : {}),
      ...(nextRecords && Object.keys(nextRecords).length > 0
        ? { records: nextRecords }
        : {}),
      ...(nextMeta && Object.keys(nextMeta).length > 0
        ? { meta: nextMeta }
        : {}),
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
  rawIdCounts: ReadonlyMap<string, number>,
  claimedRaw: ReadonlySet<number>,
  hasProjection: boolean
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
    projectedNode.id.length > 0 &&
    rawIdCounts.get(projectedNode.id) === 1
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
    !hasProjection &&
    projectedIndex < rawNodes.length &&
    !claimedRaw.has(projectedIndex)
  ) {
    return projectedIndex;
  }
  // Fail closed under lenses/projection: never fall back to sameValue.
  return -1;
}

function buildRefAndIdIndex(nodes: readonly Descendant[]) {
  const indexByRef = new Map<object, number>();
  const idCounts = new Map<string, number>();
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (node && typeof node === 'object') indexByRef.set(node, i);
    if (
      isElementNode(node) &&
      typeof node.id === 'string' &&
      node.id.length > 0
    ) {
      idCounts.set(node.id, (idCounts.get(node.id) ?? 0) + 1);
    }
  }
  return { idCounts, indexByRef };
}

function projectBlocksWithOrigin(
  rawDoc: DocumentValue,
  lens?: AIVisibilityLens,
  root?: string,
  readDocOverride?: DocumentValue,
  editorHasProjection = false
): {
  readonly byRawIndex: ReadonlyMap<number, ProjectedBlockEntry>;
  readonly byReadIndex: ReadonlyMap<number, ProjectedBlockEntry>;
  readonly entries: readonly ProjectedBlockEntry[];
  readonly projectedDoc: DocumentValue;
  readonly rawDoc: DocumentValue;
  readonly readDoc: DocumentValue;
} {
  const docRoot = normalizeDocRoot(root);
  const readDoc = readDocOverride ?? rawDoc;
  const projectedDoc = projectDocumentWithLens(readDoc, lens);
  const rawNodes = readRootNodesSafe(rawDoc, docRoot);
  const readNodes = readRootNodesSafe(readDoc, docRoot);
  const projectedNodes = readRootNodesSafe(projectedDoc, docRoot);
  const hasLens = isCustomLens(lens);
  const hasProjection = hasLens || editorHasProjection;

  const { idCounts: rawIdCounts, indexByRef: rawIndexByRef } =
    buildRefAndIdIndex(rawNodes);
  const { idCounts: readIdCounts, indexByRef: readIndexByRef } =
    readDoc === rawDoc
      ? { idCounts: rawIdCounts, indexByRef: rawIndexByRef }
      : buildRefAndIdIndex(readNodes);

  const claimedRaw = new Set<number>();
  const claimedRead = new Set<number>();
  const entries: ProjectedBlockEntry[] = [];
  const byRawIndex = new Map<number, ProjectedBlockEntry>();
  const byReadIndex = new Map<number, ProjectedBlockEntry>();

  for (let pIdx = 0; pIdx < projectedNodes.length; pIdx += 1) {
    const projectedNode = projectedNodes[pIdx];
    const rawIndex = resolveRawIndexForProjectedNode(
      projectedNode,
      pIdx,
      rawNodes,
      rawIndexByRef,
      rawIdCounts,
      claimedRaw,
      hasProjection
    );
    if (rawIndex >= 0) claimedRaw.add(rawIndex);
    const readIndex =
      readDoc === rawDoc
        ? rawIndex
        : resolveRawIndexForProjectedNode(
            projectedNode,
            pIdx,
            readNodes,
            readIndexByRef,
            readIdCounts,
            claimedRead,
            hasLens
          );
    if (readIndex >= 0) claimedRead.add(readIndex);
    const entry: ProjectedBlockEntry = {
      blockId: getBlockIdAt(projectedNode, pIdx),
      projectedIndex: pIdx,
      projectedNode,
      rawIndex,
      rawNode: rawIndex >= 0 ? rawNodes[rawIndex] : projectedNode,
      readIndex,
    };
    entries.push(entry);
    if (rawIndex >= 0) byRawIndex.set(rawIndex, entry);
    if (readIndex >= 0) byReadIndex.set(readIndex, entry);
  }

  return { byRawIndex, byReadIndex, entries, projectedDoc, rawDoc, readDoc };
}

function projectBlocksForTarget(
  target: EditorAgentTarget,
  lens?: AIVisibilityLens,
  root?: string
) {
  if ('read' in target) {
    const rawDoc = getRawEditorValue(target);
    const readDoc = target.read.value();
    const editorHasProjection =
      ('kit' in target && (target.kit.hookMask & HOOK_PROJECT_READ) !== 0) ||
      rawDoc !== readDoc;
    return projectBlocksWithOrigin(
      rawDoc,
      lens,
      root,
      readDoc,
      editorHasProjection
    );
  }
  return projectBlocksWithOrigin(target.value, lens, root);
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
    name: typeof port.name === 'string' ? port.name : 'custom-lens',
    projectValue:
      typeof port.projectValue === 'function'
        ? port.projectValue.bind(port)
        : (value: DocumentValue) => projectDocumentWithLens(value, lens),
    readOnly,
  };
}

function createIdempotencyGate(store?: EditorIdempotencyStore) {
  interface InFlightEntry {
    activeWaiters: number;
    readonly controller: AbortController;
    readonly payloadHash: string;
    readonly promise: Promise<EditorToolResult>;
    settled: boolean;
  }
  const inFlight = new Map<string, InFlightEntry>();
  const completed = new Map<string, EditorIdempotencyEntry>();

  const attachWaiter = (
    entry: InFlightEntry,
    signal: AbortSignal | undefined,
    makeAborted: () => EditorToolErrorResult
  ): Promise<EditorToolResult> => {
    if (signal?.aborted) return Promise.resolve(makeAborted());
    entry.activeWaiters += 1;
    let released = false;
    const releaseWaiter = (wasAborted: boolean) => {
      if (released) return;
      released = true;
      entry.activeWaiters = Math.max(0, entry.activeWaiters - 1);
      if (wasAborted && !entry.settled && entry.activeWaiters === 0) {
        entry.controller.abort();
      }
    };
    if (!signal) {
      return entry.promise.finally(() => releaseWaiter(false));
    }
    let onAbort: (() => void) | undefined;
    const abortP = new Promise<EditorToolResult>((resolve) => {
      onAbort = () => {
        releaseWaiter(true);
        resolve(makeAborted());
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    return Promise.race([entry.promise, abortP]).finally(() => {
      if (onAbort) signal.removeEventListener('abort', onAbort);
      releaseWaiter(false);
    });
  };

  const gate = async (
    key: string | undefined,
    payloadHash: string,
    signal: AbortSignal | undefined,
    getRev: () => string,
    run: (sharedSignal: AbortSignal) => Promise<EditorToolResult>
  ): Promise<EditorToolResult> => {
    const makeAborted = () =>
      makeToolError('aborted', getRev(), 'Tool execution aborted');
    if (signal?.aborted) return makeAborted();
    if (!key) {
      const controller = new AbortController();
      let onAbort: (() => void) | undefined;
      if (signal) {
        onAbort = () => controller.abort();
        signal.addEventListener('abort', onAbort, { once: true });
      }
      try {
        return await run(controller.signal);
      } finally {
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      }
    }

    const makeConflict = () =>
      makeToolError(
        'conflict',
        getRev(),
        'Idempotency key reused with different payload'
      );

    const checkLocal = ():
      | { readonly hit: false }
      | { readonly hit: true; readonly result: Promise<EditorToolResult> } => {
      const active = inFlight.get(key);
      if (active) {
        if (active.payloadHash !== payloadHash) {
          return { hit: true, result: Promise.resolve(makeConflict()) };
        }
        return {
          hit: true,
          result: attachWaiter(active, signal, makeAborted).then((res) =>
            !res.ok && res.code === 'aborted' && !signal?.aborted
              ? gate(key, payloadHash, signal, getRev, run)
              : res
          ),
        };
      }
      const done = completed.get(key);
      if (done) {
        return {
          hit: true,
          result: Promise.resolve(
            done.payloadHash !== payloadHash ? makeConflict() : done.result
          ),
        };
      }
      return { hit: false };
    };

    const preHit = checkLocal();
    if (preHit.hit) return preHit.result;

    if (store) {
      const cached = await store.get(key);
      if (signal?.aborted) return makeAborted();
      if (cached) {
        return cached.payloadHash !== payloadHash
          ? makeConflict()
          : cached.result;
      }
      const postHit = checkLocal();
      if (postHit.hit) return postHit.result;
    }

    const controller = new AbortController();
    const entry: InFlightEntry = {
      activeWaiters: 0,
      controller,
      payloadHash,
      promise: null as unknown as Promise<EditorToolResult>,
      settled: false,
    };
    const ownerPromise = (async (): Promise<EditorToolResult> => {
      try {
        const result = await run(controller.signal);
        if (result.ok) {
          if (completed.size >= 256) {
            const oldest = completed.keys().next().value;
            if (oldest !== undefined) completed.delete(oldest);
          }
          completed.set(key, { payloadHash, result });
          if (store) {
            await store.set(key, { payloadHash, result });
          }
        }
        return result;
      } finally {
        entry.settled = true;
        if (inFlight.get(key) === entry) {
          inFlight.delete(key);
        }
      }
    })();
    // Suppress unhandled rejections if all waiters abort before the backend call settles.
    ownerPromise.catch(() => {});
    (entry as { promise: Promise<EditorToolResult> }).promise = ownerPromise;
    inFlight.set(key, entry);
    return attachWaiter(entry, signal, makeAborted);
  };

  return gate;
}

function resolveRootAdmissionEditor(editor: Editor): Editor {
  let cur: Editor = editor;
  const seen = new Set<Editor>();
  while (
    !seen.has(cur) &&
    'editor' in cur &&
    (cur as { readonly editor?: unknown }).editor &&
    typeof ((cur as { readonly editor?: unknown }).editor as Editor).tx ===
      'function'
  ) {
    seen.add(cur);
    cur = (cur as { readonly editor: Editor }).editor;
  }
  return cur;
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
  let checkedOuterDraft = false;
  const hasLensCheck =
    isCustomLens(lens) &&
    typeof (lens as LensObjectLike).checkWrite === 'function';
  let unregister: (() => void) | null = null;
  if (hasLensCheck) {
    const admissionEditor = resolveRootAdmissionEditor(editor);
    unregister = registerEditorAdmissionCheck(admissionEditor, (draft) => {
      if (checkedOuterDraft) return { allow: true };
      checkedOuterDraft = true;
      unregister?.();
      unregister = null;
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
    });
  }
  try {
    const committed = editor.tx(fn, meta);
    return {
      committed,
      lensDenial: committed !== null ? null : lensDenial,
    };
  } finally {
    unregister?.();
    unregister = null;
  }
}

function createAgentTracer(
  authorId: string,
  onTrace?: (event: EditorAgentTraceEvent) => void
) {
  return {
    denied: (
      tool: string,
      input: Readonly<Record<string, unknown>>,
      rev: string,
      reason: string
    ): EditorToolErrorResult => {
      onTrace?.({
        actor: authorId,
        errorCode: 'denied',
        inputKeys: Object.keys(input),
        reason,
        status: 'denied',
        tool,
        ts: Date.now(),
      });
      return makeToolError('denied', rev, reason);
    },
    done: (
      tool: string,
      input: Readonly<Record<string, unknown>>,
      ts: number,
      res: EditorToolResult
    ): EditorToolResult => {
      onTrace?.({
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
        tool,
        ts: Date.now(),
      });
      return res;
    },
    running: (
      tool: string,
      input: Readonly<Record<string, unknown>>,
      ts: number
    ) => {
      onTrace?.({
        actor: authorId,
        inputKeys: Object.keys(input),
        status: 'running',
        tool,
        ts,
      });
    },
  };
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
  return Boolean(read.readOnly?.() || read.view?.isReadOnly?.());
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

function isPathLockedOnEditor(
  editor: Editor,
  path: Path,
  root?: string
): boolean {
  const docRoot = normalizeDocRoot(root);
  const lockPort = editor.getPort(LockPolicyPort);
  if (lockPort) {
    return lockPort.isPathLocked(path, docRoot, { includeDescendants: true });
  }
  const rawDoc = getRawEditorValue(editor);
  for (let len = 1; len <= path.length; len += 1) {
    if (isNodeLockedFlag(getNodeAtDoc(rawDoc, path.slice(0, len), docRoot))) {
      return true;
    }
  }
  return hasLockedDescendant(getNodeAtDoc(rawDoc, path, docRoot));
}

function getBlockIdAt(node: Descendant, index: number): string {
  return isElementNode(node) &&
    typeof node.id === 'string' &&
    node.id.length > 0
    ? node.id
    : `block-${index}`;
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

function collectRawLeafPathsByRef(
  block: Descendant,
  basePath: Path
): Map<object, Path> {
  const byRef = new Map<object, Path>();
  const walk = (node: Descendant, path: Path) => {
    if (isTextNode(node)) {
      byRef.set(node, path);
    } else if (isElementNode(node)) {
      for (let i = 0; i < node.children.length; i += 1) {
        walk(node.children[i], [...path, i]);
      }
    }
  };
  walk(block, basePath);
  return byRef;
}

function resolveRawLeafPath(
  leaf: TextNode,
  fallbackPath: Path,
  rawLeafPathsByRef?: ReadonlyMap<object, Path>
): Path {
  if (!rawLeafPathsByRef) return fallbackPath;
  let cur: unknown = leaf;
  const seen = new WeakSet<object>();
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur);
    const hit = rawLeafPathsByRef.get(cur);
    if (hit) return hit;
    const origin = getProjectedNodeOrigin(cur);
    if (!origin || origin === cur) break;
    cur = origin;
  }
  return fallbackPath;
}

function buildRawToProjectedBlockMap(
  rawChildren: readonly Descendant[],
  projectedChildren: readonly Descendant[]
): Map<number, Descendant> {
  const { idCounts, indexByRef } = buildRefAndIdIndex(rawChildren);
  const claimed = new Set<number>();
  const byRaw = new Map<number, Descendant>();
  for (let i = 0; i < projectedChildren.length; i += 1) {
    const node = projectedChildren[i];
    const rawIdx = resolveRawIndexForProjectedNode(
      node,
      i,
      rawChildren,
      indexByRef,
      idCounts,
      claimed,
      true
    );
    if (rawIdx >= 0) {
      claimed.add(rawIdx);
      byRaw.set(rawIdx, node);
    }
  }
  return byRaw;
}

function buildExpectedAuthoredBlockMap(
  editor: Editor,
  rawDoc: DocumentValue
): Map<number, Descendant> | null {
  const authoredPort = editor.getPort(AuthoredPolicyPort) as
    | AiAuthoredPortLike
    | undefined;
  const viewMode = authoredPort?.getViewMode?.() ?? 'raw';
  if (viewMode === 'raw' || typeof authoredPort?.project !== 'function') {
    return null;
  }
  const expectedDoc = authoredPort.project(rawDoc, viewMode);
  return buildRawToProjectedBlockMap(rawDoc.children, expectedDoc.children);
}

function collectPlainTextLeafSegments(
  block: Descendant,
  basePath: Path,
  rawLeafPathsByRef?: ReadonlyMap<object, Path>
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
          path: resolveRawLeafPath(n, p, rawLeafPathsByRef),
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
      path: resolveRawLeafPath(block, basePath, rawLeafPathsByRef),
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
  replacement: string,
  rawLeafPathsByRef?: ReadonlyMap<object, Path>
): void {
  const { segments } = collectPlainTextLeafSegments(
    block,
    [blockIndex],
    rawLeafPathsByRef
  );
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

interface ValidatedEditorEdit {
  readonly block: Descendant;
  readonly blockId: string;
  readonly builtBlock?: ElementNode;
  readonly edit: EditorEditItem;
  readonly matchOffset?: number;
  readonly rawIndex: number;
}

function createSnapshotEditorRead(doc: DocumentValue): Editor['read'] {
  const meta = doc.meta ?? {};
  const records = doc.records ?? {};
  const roots = doc.roots ?? {};
  const children = (root?: string): readonly Descendant[] =>
    readRootNodesSafe(doc, normalizeDocRoot(root));
  const node = (at: Path, root?: string) =>
    getNodeAtDoc(doc, at, normalizeDocRoot(root));
  const entriesList = (opts?: {
    readonly match?: (n: Descendant, p: Path) => boolean;
    readonly reverse?: boolean;
    readonly root?: string;
  }): Array<readonly [Descendant, Path]> => {
    const out: Array<readonly [Descendant, Path]> = [];
    const walk = (list: readonly Descendant[], prefix: Path) => {
      for (let i = 0; i < list.length; i += 1) {
        const item = list[i];
        const p = [...prefix, i];
        if (!opts?.match || opts.match(item, p)) out.push([item, p] as const);
        if (isElementNode(item)) walk(item.children, p);
      }
    };
    walk(children(opts?.root), []);
    if (opts?.reverse) out.reverse();
    return out;
  };
  const walkEntries = (opts?: {
    readonly match?: (n: Descendant, p: Path) => boolean;
    readonly reverse?: boolean;
    readonly root?: string;
  }) => entriesList(opts)[Symbol.iterator]();
  const blocks = (opts?: {
    readonly match?: (n: ElementNode, p: Path) => boolean;
    readonly root?: string;
  }) =>
    entriesList({ root: opts?.root }).filter(
      (e): e is readonly [ElementNode, Path] =>
        isElementNode(e[0]) && (!opts?.match || opts.match(e[0], e[1]))
    );
  const textString = (at?: Path | Selection, root?: string): string => {
    const n = Array.isArray(at) ? node(at, root) : null;
    return n ? getPlainText([n]) : getPlainText(children(root));
  };
  const resolveCol = (c: any) => {
    const k = typeof c === 'string' ? c : String(c?.key ?? c?.name ?? '');
    return isSafeObjectKey(k) && Object.hasOwn(records, k)
      ? records[k]
      : undefined;
  };
  const nodes = Object.assign(walkEntries, {
    block: (opts?: any) => blocks(opts)[0],
    blocks,
    byId: (id?: string, root?: string) => {
      const hit = id ? blocks({ root }).find(([n]) => n.id === id) : undefined;
      return hit ? { node: hit[0], path: hit[1], root } : undefined;
    },
    byType: (
      type:
        | string
        | { readonly key: string }
        | ReadonlyArray<string | { readonly key: string }>,
      opts?: any
    ) => {
      const set = new Set(
        (Array.isArray(type) ? type : [type]).map((t) =>
          typeof t === 'string' ? t : t.key
        )
      );
      return blocks({ ...opts, match: (n) => set.has(n.type) }).map(
        ([n, p]) => ({ node: n, path: p })
      );
    },
    children: (at?: Path, root?: string) => {
      if (!Array.isArray(at) || at.length === 0) return children(root);
      const p = node(at, root);
      return p && isElementNode(p) ? p.children : [];
    },
    entries: walkEntries,
    first: (at?: Path) => {
      const p = Array.isArray(at) ? at : [];
      const n = p.length === 0 ? children()[0] : node(p);
      return n ? ([n, p.length === 0 ? [0] : p] as const) : undefined;
    },
    fragment: () => children(),
    get: (at?: Path | Descendant, opts?: any) => {
      const r =
        typeof opts === 'string'
          ? opts
          : typeof opts?.root === 'string'
            ? opts.root
            : undefined;
      if (Array.isArray(at)) {
        const hit = node(at, r);
        return hit ? ([hit, at] as const) : undefined;
      }
      return entriesList({ root: r }).find(([n]) => n === at);
    },
    isContent: () => true,
    isEmpty: (at?: Path | Descendant) =>
      !at
        ? children().length === 0
        : Array.isArray(at)
          ? textString(at as Path).length === 0
          : getPlainText([at as Descendant]).length === 0,
    isInline: () => false,
    isVoid: () => false,
    last: () => {
      const list = children();
      return list.length > 0
        ? ([list.at(-1), [list.length - 1]] as const)
        : undefined;
    },
    leaf: (at?: Path) => {
      const n = Array.isArray(at) ? node(at) : null;
      return n && isTextNode(n) ? n : null;
    },
    levels: walkEntries,
    parent: (at: Path, root?: string) => {
      if (!Array.isArray(at) || at.length <= 1) return undefined;
      const p = at.slice(0, -1);
      const n = node(p, root);
      return n && isElementNode(n) ? ([n, p] as const) : undefined;
    },
    some: (opts?: any) => entriesList(opts).length > 0,
    string: textString,
    toArray: (opts?: any) => entriesList(opts),
  });
  const read = Object.assign(<T>(fn: (s: Editor['read']) => T): T => fn(read), {
    blockAt: (i: number, root?: string) => children(root)[i] ?? null,
    blockCount: (root?: string) => children(root).length,
    children,
    docVersion: () => 0,
    fragment: () => children(),
    marks: () => null,
    meta: () => meta,
    node,
    nodes,
    persisted: () => doc,
    readOnly: () => false,
    record: (col: string, id: string) => {
      const bucket = resolveCol(col);
      return isSafeObjectKey(id) && bucket && Object.hasOwn(bucket, id)
        ? bucket[id]
        : undefined;
    },
    records: Object.assign(() => records, {
      entries: (c: any) => Object.entries(resolveCol(c) ?? {}),
      get: (c: any, id?: string) => {
        const col = resolveCol(c);
        return id === undefined
          ? col
          : col && Object.hasOwn(col, id)
            ? col[id]
            : undefined;
      },
      list: (c: any) => Object.values(resolveCol(c) ?? {}),
    }),
    revision: () => 0,
    root: (name: string) =>
      name === 'main'
        ? doc.children
        : isSafeObjectKey(name) && Object.hasOwn(roots, name)
          ? roots[name]
          : undefined,
    roots: () => Object.keys(roots).map((root) => ({ owners: [], root })),
    schema: { isInline: () => false, isVoid: () => false },
    selection: Object.assign(() => null, {
      isCollapsed: () => true,
      isExpanded: () => false,
      isValid: () => false,
      range: () => null,
      ranges: () => [],
      value: () => null,
    }),
    text: { string: textString },
    value: () => doc,
    version: () => 0,
    view: {
      children: doc.children,
      isFocused: () => false,
      isReadOnly: () => false,
      isViewing: () => false,
      meta,
      records,
      root: () => undefined,
      roots,
      selection: null,
      storedMarks: null,
    },
  }) as unknown as Editor['read'];
  return read;
}

function recordSnapshotSteps(
  rawDoc: DocumentValue,
  fn: (tx: Transaction) => void
): Step[] {
  let curDoc = rawDoc;
  const steps: Step[] = [];
  const push = (step: Step) => {
    curDoc = applyStep(curDoc, step);
    steps.push(step);
  };
  const tx = {
    deleteText: (path: Path, offset: number, length: number, root?: string) => {
      if (length <= 0) return;
      const leaf = getNodeAtDoc(curDoc, path, root);
      if (!leaf || !isTextNode(leaf)) return;
      const removed = leaf.text.slice(offset, offset + length);
      if (removed.length === 0) return;
      push({
        insert: '',
        kind: 'spliceText',
        offset,
        path,
        removed,
        ...(root !== undefined ? { root } : {}),
      });
    },
    insertNodes: (
      path: Path,
      index: number,
      nodes: readonly Descendant[],
      root?: string
    ) => {
      if (nodes.length === 0) return;
      push({
        index,
        insert: cloneValue(nodes),
        kind: 'spliceChildren',
        path,
        removed: [],
        ...(root !== undefined ? { root } : {}),
      });
    },
    insertText: (path: Path, offset: number, text: string, root?: string) => {
      if (text.length === 0) return;
      push({
        insert: text,
        kind: 'spliceText',
        offset,
        path,
        removed: '',
        ...(root !== undefined ? { root } : {}),
      });
    },
    removeNodes: (path: Path, index: number, count: number, root?: string) => {
      if (count <= 0) return;
      const parentNodes =
        path.length === 0
          ? readRootNodesSafe(curDoc, root)
          : (() => {
              const parent = getNodeAtDoc(curDoc, path, root);
              return parent && isElementNode(parent) ? parent.children : [];
            })();
      const removed = cloneValue(parentNodes.slice(index, index + count));
      if (removed.length === 0) return;
      push({
        index,
        insert: [],
        kind: 'spliceChildren',
        path,
        removed,
        ...(root !== undefined ? { root } : {}),
      });
    },
    setRecord: (collection: string, id: string, value: unknown) => {
      const prevCol = curDoc.records?.[collection];
      const prev =
        prevCol && Object.hasOwn(prevCol, id)
          ? cloneValue(prevCol[id])
          : undefined;
      if (prev === undefined && value === undefined) return;
      push({
        collection,
        id,
        kind: 'recordOp',
        next: value === undefined ? undefined : cloneValue(value),
        prev,
      });
    },
    get steps(): readonly Step[] {
      return steps;
    },
  } as unknown as Transaction;
  fn(tx);
  return steps;
}

function executeValidatedEditsOnTx(
  tx: Transaction,
  sessionRawDoc: DocumentValue,
  validated: readonly ValidatedEditorEdit[],
  opts: Readonly<{
    authorId: string;
    delivery: EditorEditDelivery;
    onAffected: (blockId: string) => void;
    onChangeId: (changeId: string) => void;
    projectProposedDoc?: (doc: DocumentValue) => DocumentValue;
    useSuggestingTextOps: boolean;
  }>
): void {
  const {
    authorId,
    delivery,
    onAffected,
    onChangeId,
    projectProposedDoc,
    useSuggestingTextOps,
  } = opts;
  const liveIndices = validated.map((v) => v.rawIndex);
  let sugCounter = 0;
  const now = Date.now();
  const pushSuggestion = (
    kind: 'delete' | 'insert',
    path: Path,
    offset: number,
    text: string
  ) => {
    sugCounter += 1;
    const id = `sug_${authorId}_${now}_${sugCounter}`;
    onChangeId(id);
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
      if (delta < 0 && liveIndices[j] === atIdx) liveIndices[j] = -1;
      else if (liveIndices[j] >= atIdx) liveIndices[j] += delta;
    }
  };

  for (let itemIdx = 0; itemIdx < validated.length; itemIdx += 1) {
    const item = validated[itemIdx];
    const curIdx = liveIndices[itemIdx];
    if (curIdx < 0) continue;
    const liveRawDoc = applyStepsToValue(sessionRawDoc, tx.steps);
    const curRawBlock = liveRawDoc.children[curIdx];
    if (!curRawBlock) continue;
    let curBlock = curRawBlock;
    let rawLeafPathsByRef: Map<object, Path> | undefined;
    if (projectProposedDoc) {
      const liveProjDoc = projectProposedDoc(liveRawDoc);
      const mapped = buildRawToProjectedBlockMap(
        liveRawDoc.children,
        liveProjDoc.children
      ).get(curIdx);
      if (!mapped) continue;
      curBlock = mapped;
      rawLeafPathsByRef = collectRawLeafPathsByRef(curRawBlock, [curIdx]);
    }
    const { edit } = item;

    if (delivery === 'suggest') {
      const { segments, text: flatText } = collectPlainTextLeafSegments(
        curBlock,
        [curIdx],
        rawLeafPathsByRef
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
              '',
              rawLeafPathsByRef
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
              edit.newText,
              rawLeafPathsByRef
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
                insertTarget ??= { offset: localStart, path: seg.path };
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
            nextText,
            rawLeafPathsByRef
          );
        } else if (nextText.length > 0) {
          tx.insertText(
            edit.mode === 'insert_before' ? firstLeafPath : lastLeafPath,
            edit.mode === 'insert_before' ? 0 : lastLeafLen,
            nextText
          );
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
      const curPlain = collectPlainTextLeafSegments(curRawBlock, [curIdx]).text;
      const pos = findNthOccurrence(
        curPlain,
        edit.oldText,
        edit.occurrence ?? 1
      );
      if (pos !== -1) {
        applyDirectReplaceTextRange(
          tx,
          curRawBlock,
          curIdx,
          pos,
          pos + edit.oldText.length,
          edit.newText
        );
        onAffected(item.blockId);
      }
      continue;
    }

    const nextNodes: readonly Descendant[] | null =
      'markdown' in edit && typeof edit.markdown === 'string'
        ? parseMarkdownToBlocks(
            edit.markdown,
            (edit.mode ?? 'replace') === 'replace'
              ? getNonEmptyId(curRawBlock)
              : undefined
          )
        : item.builtBlock
          ? [item.builtBlock]
          : null;
    if (nextNodes) {
      const mode = edit.mode ?? 'replace';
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
    }
  }
}

type EditExecutionTarget =
  | { readonly editor: Editor; readonly kind: 'editor' }
  | { readonly kind: 'snapshot'; readonly rawDoc: DocumentValue };

function extractCommittedSuggestionId(
  steps: readonly Step[],
  authorId: string
): string | undefined {
  let fallback: string | undefined;
  for (const step of steps) {
    if (step.kind !== 'recordOp' || step.collection !== 'suggestions') continue;
    const nextRec =
      step.next && typeof step.next === 'object'
        ? (step.next as { readonly authorId?: unknown })
        : undefined;
    if (nextRec?.authorId === authorId) return step.id;
    fallback ??= step.id;
  }
  return fallback;
}

function applyEdits(
  target: EditExecutionTarget,
  input: Readonly<Record<string, unknown>>,
  cfg: Readonly<{
    access: EditorAgentAccess;
    allowRemoteMediaUrl?: (url: string) => boolean;
    authorId: string;
    blocks?: Readonly<Record<string, EditorBlockToolAdapter>>;
    lens?: AIVisibilityLens;
    rev: string;
  }>
): { readonly receipt: EditorWriteReceipt; readonly steps: readonly Step[] } {
  const { access, authorId, blocks, lens, rev } = cfg;
  const fail = (
    code: EditorToolErrorCode,
    reason: string,
    postRev = rev
  ): {
    readonly receipt: EditorWriteReceipt;
    readonly steps: readonly Step[];
  } => ({
    receipt: makeToolError(code, postRev, reason, rev),
    steps: [],
  });

  if (
    (access as string) === 'read' ||
    (target.kind === 'editor' && isEditorReadOnly(target.editor))
  ) {
    return fail('denied', 'Editor is read-only');
  }
  if (isLensReadOnly(lens)) return fail('denied', 'Lens is read-only');

  const rawList: unknown = Array.isArray(input.edits)
    ? input.edits
    : typeof input.blockId === 'string'
      ? [input]
      : null;
  const parsedEdits = parseEditorEdits(rawList);
  if (!parsedEdits.ok || parsedEdits.edits.length === 0) {
    return fail(
      'invalid',
      parsedEdits.ok ? 'No edits provided' : parsedEdits.errors.join('; ')
    );
  }

  const delivery = resolveEditDelivery(access, input);
  const editor = target.kind === 'editor' ? target.editor : null;
  const authoredPort = editor?.getPort(AuthoredPolicyPort) as
    | AiAuthoredPortLike
    | undefined;
  const isSuggestingMode = authoredPort?.getMode?.() === 'suggesting';
  if (delivery === 'direct' && isSuggestingMode) {
    return fail(
      'denied',
      'Direct edits are denied while editor is in suggesting mode'
    );
  }
  const useSuggestingTextOps = delivery === 'suggest' && isSuggestingMode;
  const authoredViewMode = authoredPort?.getViewMode?.() ?? 'raw';
  const authoredProject =
    useSuggestingTextOps &&
    authoredViewMode === 'proposed' &&
    typeof authoredPort?.project === 'function'
      ? authoredPort.project
      : undefined;

  const { entries: projectedEntries, rawDoc: sessionRawDoc } =
    target.kind === 'editor'
      ? projectBlocksForTarget(target.editor, lens)
      : projectBlocksWithOrigin(target.rawDoc, undefined);
  const expectedAuthoredByRawIndex = editor
    ? buildExpectedAuthoredBlockMap(editor, sessionRawDoc)
    : null;
  let snapshotRead: Editor['read'] | null = null;
  const getAdapterRead = (): Editor['read'] => {
    if (editor) return editor.read;
    snapshotRead ??= createSnapshotEditorRead(sessionRawDoc);
    return snapshotRead;
  };

  const validated: ValidatedEditorEdit[] = [];
  for (const edit of parsedEdits.edits) {
    const entry = resolveProjectedBlockEntry(projectedEntries, edit.blockId);
    if (!entry || entry.rawIndex < 0) {
      return fail('not_found', `Block "${edit.blockId}" not found`);
    }
    const { rawIndex, rawNode, projectedNode } = entry;
    if (
      typeof edit.expectedRevision === 'string' &&
      edit.expectedRevision.length > 0 &&
      edit.expectedRevision !== rev
    ) {
      return fail(
        'stale',
        `Revision mismatch for block "${edit.blockId}": expected ${edit.expectedRevision}, got ${rev}`
      );
    }
    const isLocked = editor
      ? isPathLockedOnEditor(editor, [rawIndex])
      : hasLockedDescendant(rawNode);
    if (isLocked) return fail('locked', `Block "${edit.blockId}" is locked`);

    const projectedPlain = collectPlainTextLeafSegments(projectedNode, [
      rawIndex,
    ]).text;
    const expectedNode = expectedAuthoredByRawIndex?.get(rawIndex) ?? rawNode;
    const expectedPlain = collectPlainTextLeafSegments(expectedNode, [
      rawIndex,
    ]).text;

    let matchOffset: number | undefined;
    if ('oldText' in edit && typeof edit.oldText === 'string') {
      const projectedPos = findNthOccurrence(
        projectedPlain,
        edit.oldText,
        edit.occurrence ?? 1
      );
      if (projectedPos === -1) {
        return fail(
          'not_found',
          `Target text not found in block "${edit.blockId}"`
        );
      }
      if (projectedPlain !== expectedPlain) {
        return fail(
          'denied',
          `Target text in block "${edit.blockId}" cannot be mapped through lens`
        );
      }
      matchOffset = projectedPos;
    } else if (
      (edit.mode === undefined ||
        edit.mode === 'replace' ||
        edit.mode === 'delete') &&
      projectedPlain !== expectedPlain
    ) {
      return fail(
        'denied',
        `Block "${edit.blockId}" contains lens-redacted content that cannot be replaced or deleted`
      );
    }

    let builtBlock: ElementNode | undefined;
    if ('block' in edit && edit.block) {
      const adapter = blocks?.[edit.block.type];
      if (!adapter) {
        return fail('invalid', `Unknown block tool type "${edit.block.type}"`);
      }
      const built = adapter.build(edit.block.input, {
        allowRemoteMediaUrl: cfg.allowRemoteMediaUrl ?? (() => false),
        read: getAdapterRead(),
      });
      if (!built) {
        return fail(
          'invalid',
          `Block adapter "${edit.block.type}" returned null`
        );
      }
      const preserveId =
        (edit.mode ?? 'replace') === 'replace'
          ? getNonEmptyId(rawNode)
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
      blockId: entry.blockId,
      edit,
      matchOffset,
      rawIndex,
    });
  }

  const affectedBlockIds: string[] = [];
  let firstChangeId: string | undefined;
  const projectProposedDoc = authoredProject
    ? (doc: DocumentValue) => authoredProject(doc, 'proposed')
    : undefined;
  const execOpts = {
    authorId,
    delivery,
    onAffected: (blockId: string) => {
      if (!affectedBlockIds.includes(blockId)) affectedBlockIds.push(blockId);
    },
    onChangeId: (changeId: string) => {
      firstChangeId ??= changeId;
    },
    ...(projectProposedDoc ? { projectProposedDoc } : {}),
    useSuggestingTextOps,
  };

  if (!editor) {
    const steps = recordSnapshotSteps(sessionRawDoc, (tx) => {
      executeValidatedEditsOnTx(tx, sessionRawDoc, validated, execOpts);
    });
    if (steps.length === 0) {
      return fail('unchanged', 'No steps produced by edit');
    }
    const blockRevisions: Record<string, string> = {};
    for (const id of affectedBlockIds) blockRevisions[id] = rev;
    return {
      receipt: {
        affectedBlockIds,
        blockRevisions,
        ...(firstChangeId ? { changeId: firstChangeId } : {}),
        code: 'applied',
        delivery,
        kind: 'write',
        ok: true,
        postRevision: rev,
        preRevision: rev,
      },
      steps,
    };
  }

  const runEditTx = () =>
    runTxWithLensCheck(
      editor,
      lens,
      { merge: false, origin: 'ai:edit', userId: authorId },
      (tx) => {
        executeValidatedEditsOnTx(tx, sessionRawDoc, validated, execOpts);
      }
    );
  const { committed, lensDenial } =
    useSuggestingTextOps && authoredPort?.withAuthor
      ? authoredPort.withAuthor(authorId, runEditTx)
      : runEditTx();

  const postRevision = readEditorRevision(editor);
  if (lensDenial !== null) return fail('denied', lensDenial, postRevision);
  if (committed === null) {
    return fail(
      'locked',
      'Edit transaction was rejected by editor policy',
      postRevision
    );
  }
  if (committed.steps.length === 0) {
    return fail('unchanged', 'Edit produced no document changes', postRevision);
  }
  if (!firstChangeId && delivery === 'suggest') {
    firstChangeId = extractCommittedSuggestionId(committed.steps, authorId);
  }

  const blockRevisions: Record<string, string> = {};
  for (const id of affectedBlockIds) blockRevisions[id] = postRevision;
  return {
    receipt: {
      affectedBlockIds,
      blockRevisions,
      ...(firstChangeId ? { changeId: firstChangeId } : {}),
      code: 'applied',
      delivery,
      kind: 'write',
      ok: true,
      postRevision,
      preRevision: rev,
    },
    steps: committed.steps,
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
  const runIdempotent = createIdempotencyGate(options.idempotencyStore);

  const readRevision = (): string => readEditorRevision(editor);
  const tracer = createAgentTracer(authorId, options.onTrace);

  const runToolBody = (
    name: string,
    input: Readonly<Record<string, unknown>>,
    rev: string,
    ts: number
  ): EditorToolResult => {
    if (name === `${prefix}_edit` || name === 'edit_block') {
      if (!('tx' in editor)) {
        return tracer.done(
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
      return tracer.done(
        name,
        input,
        ts,
        applyEdits({ editor, kind: 'editor' }, input, {
          access,
          allowRemoteMediaUrl: options.allowRemoteMediaUrl,
          authorId,
          blocks: options.blocks,
          lens: options.lens,
          rev,
        }).receipt
      );
    }
    const { entries, projectedDoc } = projectBlocksForTarget(
      editor,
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
    return readOnlyRes
      ? tracer.done(name, input, ts, readOnlyRes)
      : makeToolError('not_found', rev, `Unknown tool "${name}"`);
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
        return tracer.denied(
          name,
          input,
          rev,
          typeof allowed === 'object' && allowed !== null
            ? 'Async allow policy requires async execute()'
            : 'Tool execution denied by allow policy'
        );
      }
    }
    tracer.running(name, input, ts);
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
        return tracer.denied(
          name,
          input,
          readRevision(),
          'Tool execution denied by allow policy'
        );
      }
    }
    const idempotencyKey = execOpts?.idempotencyKey;
    const payloadHash = idempotencyKey ? JSON.stringify({ input, name }) : '';
    return runIdempotent(
      idempotencyKey,
      payloadHash,
      execOpts?.signal,
      readRevision,
      (sharedSignal) => {
        if (sharedSignal.aborted) return Promise.resolve(makeAborted());
        const currentRev = readRevision();
        tracer.running(name, input, ts);
        return Promise.resolve(runToolBody(name, input, currentRev, ts));
      }
    );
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
        return tracer.denied(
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

    const delivery: EditorEditDelivery =
      access === 'edit' && commitOpts?.delivery === 'direct'
        ? 'direct'
        : 'suggest';
    const authoredPort = editor.getPort(AuthoredPolicyPort) as
      | AiAuthoredPortLike
      | undefined;
    const isSuggestingMode = authoredPort?.getMode?.() === 'suggesting';
    if (delivery === 'direct' && isSuggestingMode) {
      return makeToolError(
        'denied',
        preRev,
        'Direct branch commit is denied while editor is in suggesting mode'
      );
    }

    const {
      byReadIndex,
      entries: projectedEntries,
      rawDoc: currentRawDoc,
      readDoc: currentReadDoc,
    } = projectBlocksForTarget(editor, options.lens);
    const expectedAuthoredByRawIndex = buildExpectedAuthoredBlockMap(
      editor,
      currentRawDoc
    );

    const readChildren = currentReadDoc.children;
    const hiddenReadIndices: number[] = [];
    const hiddenBlockIds = new Set<string>();
    for (let rI = 0; rI < readChildren.length; rI += 1) {
      if (byReadIndex.has(rI)) continue;
      hiddenReadIndices.push(rI);
      const hiddenId = getNonEmptyId(readChildren[rI]);
      if (hiddenId) hiddenBlockIds.add(hiddenId);
    }

    const branchSource = (
      branch as {
        readonly [BRANCH_SOURCE_SYMBOL]?: { readonly isProjectedView: boolean };
      }
    )[BRANCH_SOURCE_SYMBOL];

    const isNodeMatchingHidden = (
      bNode: Descendant,
      hiddenNode: Descendant
    ): boolean => {
      if (sameValue(bNode, hiddenNode)) return true;
      const hiddenId = getNonEmptyId(hiddenNode);
      if (hiddenId && getNonEmptyId(bNode) === hiddenId) return true;
      let cur: unknown = bNode;
      const seen = new WeakSet<object>();
      while (cur && typeof cur === 'object' && !seen.has(cur)) {
        seen.add(cur);
        if (cur === hiddenNode) return true;
        const orig = getProjectedNodeOrigin(cur);
        if (!orig || orig === cur) break;
        cur = orig;
      }
      return false;
    };

    let isReadAlignedBranch = false;
    if (hiddenReadIndices.length > 0) {
      if (branchSource && !branchSource.isProjectedView) {
        isReadAlignedBranch = true;
      } else {
        isReadAlignedBranch =
          branchValue.children.some((bNode) =>
            hiddenReadIndices.some((hIdx) =>
              isNodeMatchingHidden(bNode, readChildren[hIdx])
            )
          ) ||
          projectedEntries.some((entry) => {
            const pId = getNonEmptyId(entry.projectedNode);
            return (
              Boolean(pId) &&
              entry.readIndex >= 0 &&
              entry.readIndex !== entry.projectedIndex &&
              getNonEmptyId(branchValue.children[entry.readIndex]) === pId &&
              getNonEmptyId(branchValue.children[entry.projectedIndex]) !== pId
            );
          });
      }
    }

    type BranchOp =
      | {
          readonly blockId: string;
          readonly kind: 'delete';
          readonly rawIndex: number;
        }
      | {
          readonly anchorAfterBlockId?: string;
          readonly anchorBeforeBlockId?: string;
          readonly blockIds: readonly string[];
          readonly kind: 'insert';
          readonly nodes: readonly Descendant[];
          readonly rawIndex: number;
        }
      | {
          readonly blockId: string;
          readonly kind: 'replace';
          readonly node: Descendant;
          readonly rawIndex: number;
        };

    const ops: BranchOp[] = [];
    const affectedBlockIds: string[] = [];

    const validateVisibleEntryMutation = (
      entry: ProjectedBlockEntry
    ): EditorToolErrorResult | null => {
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
      if (isCustomLens(options.lens)) {
        const projectedPlain = collectPlainTextLeafSegments(
          entry.projectedNode,
          [entry.rawIndex]
        ).text;
        const expectedNode =
          expectedAuthoredByRawIndex?.get(entry.rawIndex) ?? entry.rawNode;
        const expectedPlain = collectPlainTextLeafSegments(expectedNode, [
          entry.rawIndex,
        ]).text;
        if (projectedPlain !== expectedPlain) {
          return makeToolError(
            'denied',
            preRev,
            `Block "${entry.blockId}" contains lens-redacted content that cannot be replaced or deleted`
          );
        }
      }
      return null;
    };

    const diffVisibleSegment = (
      segEntries: readonly ProjectedBlockEntry[],
      segBranch: readonly Descendant[],
      insertRawIndex: number,
      anchorBeforeBlockId?: string
    ): EditorToolErrorResult | null => {
      const branchIdCounts = new Map<string, number>();
      const branchIdxById = new Map<string, number>();
      for (let bI = 0; bI < segBranch.length; bI += 1) {
        const id = getNonEmptyId(segBranch[bI]);
        if (id) {
          branchIdCounts.set(id, (branchIdCounts.get(id) ?? 0) + 1);
          branchIdxById.set(id, bI);
        }
      }
      const entryIdCounts = new Map<string, number>();
      for (const e of segEntries) {
        const id = getNonEmptyId(e.projectedNode);
        if (id) entryIdCounts.set(id, (entryIdCounts.get(id) ?? 0) + 1);
      }

      const matchedBranchForEntry = new Map<number, number>();
      const claimedBranch = new Set<number>();
      let lastMatchedBranch = -1;
      for (let eI = 0; eI < segEntries.length; eI += 1) {
        const id = getNonEmptyId(segEntries[eI].projectedNode);
        if (id && entryIdCounts.get(id) === 1 && branchIdCounts.get(id) === 1) {
          const bI = branchIdxById.get(id);
          if (bI !== undefined && bI > lastMatchedBranch) {
            matchedBranchForEntry.set(eI, bI);
            claimedBranch.add(bI);
            lastMatchedBranch = bI;
          }
        }
      }

      const unmatchedEntries = segEntries
        .map((_, eI) => eI)
        .filter((eI) => !matchedBranchForEntry.has(eI));
      const unmatchedBranch = segBranch
        .map((_, bI) => bI)
        .filter((bI) => !claimedBranch.has(bI));
      if (segEntries.length === segBranch.length) {
        const pairCount = Math.min(
          unmatchedEntries.length,
          unmatchedBranch.length
        );
        for (let k = 0; k < pairCount; k += 1) {
          matchedBranchForEntry.set(unmatchedEntries[k], unmatchedBranch[k]);
          claimedBranch.add(unmatchedBranch[k]);
        }
      } else {
        let ubCursor = 0;
        for (const eI of unmatchedEntries) {
          const prevMatched =
            eI > 0 ? (matchedBranchForEntry.get(eI - 1) ?? -1) : -1;
          let nextMatched = segBranch.length;
          for (let nI = eI + 1; nI < segEntries.length; nI += 1) {
            const m = matchedBranchForEntry.get(nI);
            if (m !== undefined) {
              nextMatched = m;
              break;
            }
          }
          while (
            ubCursor < unmatchedBranch.length &&
            unmatchedBranch[ubCursor] <= prevMatched
          ) {
            ubCursor += 1;
          }
          if (
            ubCursor < unmatchedBranch.length &&
            unmatchedBranch[ubCursor] < nextMatched
          ) {
            matchedBranchForEntry.set(eI, unmatchedBranch[ubCursor]);
            claimedBranch.add(unmatchedBranch[ubCursor]);
            ubCursor += 1;
          }
        }
      }

      for (let eI = 0; eI < segEntries.length; eI += 1) {
        const entry = segEntries[eI];
        const bI = matchedBranchForEntry.get(eI);
        const nextNode = bI !== undefined ? segBranch[bI] : undefined;
        if (
          nextNode !== undefined &&
          sameValue(entry.projectedNode, nextNode)
        ) {
          continue;
        }
        const err = validateVisibleEntryMutation(entry);
        if (err) return err;
        affectedBlockIds.push(entry.blockId);
        ops.push(
          nextNode === undefined
            ? {
                blockId: entry.blockId,
                kind: 'delete',
                rawIndex: entry.rawIndex,
              }
            : {
                blockId: entry.blockId,
                kind: 'replace',
                node: nextNode,
                rawIndex: entry.rawIndex,
              }
        );
      }

      const extraNodes: Descendant[] = [];
      const extraBlockIds: string[] = [];
      for (let bI = 0; bI < segBranch.length; bI += 1) {
        if (claimedBranch.has(bI)) continue;
        const node = segBranch[bI];
        const id = getBlockIdAt(
          node,
          projectedEntries.length + extraNodes.length
        );
        extraNodes.push(node);
        extraBlockIds.push(id);
        affectedBlockIds.push(id);
      }
      if (extraNodes.length > 0) {
        const lastSegEntry = segEntries.at(-1);
        ops.push({
          ...(lastSegEntry ? { anchorAfterBlockId: lastSegEntry.blockId } : {}),
          ...(anchorBeforeBlockId ? { anchorBeforeBlockId } : {}),
          blockIds: extraBlockIds,
          kind: 'insert',
          nodes: extraNodes,
          rawIndex: insertRawIndex,
        });
      }
      return null;
    };

    if (isReadAlignedBranch && hiddenReadIndices.length > 0) {
      for (const bNode of branchValue.children) {
        const bId = getNonEmptyId(bNode);
        if (bId && hiddenBlockIds.has(bId)) {
          const origHidden = hiddenReadIndices
            .map((i) => readChildren[i])
            .find((n) => getNonEmptyId(n) === bId);
          if (origHidden && !sameValue(origHidden, bNode)) {
            return makeToolError(
              'denied',
              preRev,
              `Cannot modify hidden block "${bId}"`
            );
          }
        }
      }
      const hiddenBranchAnchors: number[] = [];
      let searchFrom = 0;
      for (const hIdx of hiddenReadIndices) {
        const rawHidden = readChildren[hIdx];
        let foundAt = -1;
        for (let bI = searchFrom; bI < branchValue.children.length; bI += 1) {
          if (sameValue(rawHidden, branchValue.children[bI])) {
            foundAt = bI;
            break;
          }
        }
        if (foundAt === -1) {
          const hiddenId = getNonEmptyId(rawHidden);
          return makeToolError(
            'denied',
            preRev,
            `Cannot modify or delete hidden block${hiddenId ? ` "${hiddenId}"` : ''}`
          );
        }
        hiddenBranchAnchors.push(foundAt);
        searchFrom = foundAt + 1;
      }

      let prevReadEnd = 0;
      let prevBranchEnd = 0;
      for (let a = 0; a <= hiddenReadIndices.length; a += 1) {
        const curReadLimit =
          a < hiddenReadIndices.length
            ? hiddenReadIndices[a]
            : readChildren.length;
        const curBranchLimit =
          a < hiddenBranchAnchors.length
            ? hiddenBranchAnchors[a]
            : branchValue.children.length;
        const segEntries: ProjectedBlockEntry[] = [];
        for (let rI = prevReadEnd; rI < curReadLimit; rI += 1) {
          const e = byReadIndex.get(rI);
          if (e) segEntries.push(e);
        }
        const lastSegEntry = segEntries.at(-1);
        const nextVisibleEntry = projectedEntries.find(
          (e) => e.readIndex >= curReadLimit
        );
        const insertRawIdx =
          lastSegEntry && lastSegEntry.rawIndex >= 0
            ? lastSegEntry.rawIndex + 1
            : nextVisibleEntry && nextVisibleEntry.rawIndex >= 0
              ? nextVisibleEntry.rawIndex
              : currentRawDoc.children.length;
        const err = diffVisibleSegment(
          segEntries,
          branchValue.children.slice(prevBranchEnd, curBranchLimit),
          insertRawIdx,
          nextVisibleEntry?.blockId
        );
        if (err) return err;
        prevReadEnd = curReadLimit + 1;
        prevBranchEnd = curBranchLimit + 1;
      }
    } else {
      if (hiddenReadIndices.length > 0) {
        for (const bNode of branchValue.children) {
          const bId = getNonEmptyId(bNode);
          if (bId && hiddenBlockIds.has(bId)) {
            return makeToolError(
              'denied',
              preRev,
              `Cannot modify hidden block "${bId}"`
            );
          }
        }
      }
      const lastEntry = projectedEntries.at(-1);
      const appendRawIdx =
        lastEntry && lastEntry.rawIndex >= 0
          ? lastEntry.rawIndex + 1
          : currentRawDoc.children.length;
      const err = diffVisibleSegment(
        projectedEntries,
        branchValue.children,
        appendRawIdx
      );
      if (err) return err;
    }

    if (ops.length === 0) {
      return makeToolError(
        'unchanged',
        preRev,
        'Branch has no changes compared to editor'
      );
    }

    if (delivery === 'direct') {
      const orderedOps = [...ops].sort((a, b) => {
        if (b.rawIndex !== a.rawIndex) return b.rawIndex - a.rawIndex;
        if (a.kind === 'insert' && b.kind !== 'insert') return -1;
        if (b.kind === 'insert' && a.kind !== 'insert') return 1;
        return 0;
      });
      const { committed, lensDenial } = runTxWithLensCheck(
        editor,
        options.lens,
        { merge: false, origin: 'ai:commit-branch', userId: authorId },
        (tx) => {
          for (const op of orderedOps) {
            if (op.kind === 'insert') {
              tx.insertNodes([], op.rawIndex, cloneValue(op.nodes));
            } else {
              tx.removeNodes([], op.rawIndex, 1);
              if (op.kind === 'replace') {
                tx.insertNodes([], op.rawIndex, [cloneValue(op.node)]);
              }
            }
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
    const unanchoredInserts: Descendant[] = [];
    for (const op of ops) {
      if (op.kind === 'delete') {
        edits.push({
          blockId: op.blockId,
          expectedRevision: preRev,
          mode: 'delete',
        });
      } else if (op.kind === 'replace') {
        edits.push({
          blockId: op.blockId,
          expectedRevision: preRev,
          markdown: serializeMarkdown([op.node]),
          mode: 'replace',
        });
      } else if (op.anchorAfterBlockId) {
        edits.push({
          blockId: op.anchorAfterBlockId,
          expectedRevision: preRev,
          markdown: serializeMarkdown(op.nodes),
          mode: 'insert_after',
        });
      } else if (op.anchorBeforeBlockId) {
        edits.push({
          blockId: op.anchorBeforeBlockId,
          expectedRevision: preRev,
          markdown: serializeMarkdown(op.nodes),
          mode: 'insert_before',
        });
      } else {
        unanchoredInserts.push(...op.nodes);
      }
    }
    if (unanchoredInserts.length > 0 && edits.length === 0) {
      const appendPlain = getPlainText(unanchoredInserts);
      const effectiveText =
        appendPlain.length > 0
          ? appendPlain
          : serializeMarkdown(unanchoredInserts);
      if (effectiveText.length === 0) {
        return makeToolError(
          'unchanged',
          preRev,
          'Branch append produced no suggestion content'
        );
      }
      // Never write an orphan suggestion pointing past rawDoc.children.length!
      if (isSuggestingMode) {
        return makeToolError(
          'denied',
          preRev,
          'Cannot append unanchored suggestion block while editor is in suggesting mode with no visible target block'
        );
      }
      const appendBlockIdx = currentRawDoc.children.length;
      const firstId = getNonEmptyId(unanchoredInserts[0]);
      const hostBlock: ElementNode = {
        ...(firstId ? { id: firstId } : {}),
        children: [{ text: '' }],
        type: 'paragraph',
      };
      const sugId = `sug_${authorId}_${Date.now()}_1`;
      const { committed, lensDenial } = runTxWithLensCheck(
        editor,
        options.lens,
        { merge: false, origin: 'ai:commit-branch', userId: authorId },
        (tx) => {
          tx.insertNodes([], appendBlockIdx, [hostBlock]);
          tx.setRecord('suggestions', sugId, {
            authorId,
            createdAt: Date.now(),
            id: sugId,
            kind: 'insert',
            offset: 0,
            path: [appendBlockIdx, 0],
            text: effectiveText,
          } satisfies AiSuggestionRecord);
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
      const blockRevisions: Record<string, string> = {};
      for (const id of affectedBlockIds) blockRevisions[id] = postRev;
      return {
        affectedBlockIds,
        blockRevisions,
        changeId: sugId,
        code: 'applied',
        delivery: 'suggest',
        kind: 'write',
        ok: true,
        postRevision: postRev,
        preRevision: preRev,
      };
    }
    return applyEdits(
      { editor, kind: 'editor' },
      { delivery: 'suggest', edits },
      {
        access,
        allowRemoteMediaUrl: options.allowRemoteMediaUrl,
        authorId,
        blocks: options.blocks,
        lens: options.lens,
        rev: preRev,
      }
    ).receipt;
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
  const grantObj =
    options.grant && typeof options.grant === 'object'
      ? (options.grant as Record<string, unknown>)
      : undefined;
  const grantActor =
    typeof grantObj?.actor === 'string' && grantObj.actor.length > 0
      ? grantObj.actor
      : typeof grantObj?.actorId === 'string' && grantObj.actorId.length > 0
        ? grantObj.actorId
        : undefined;
  const authorId = options.authorId ?? grantActor ?? 'ai';
  const prefix = options.prefix ?? 'editor';
  const comments = options.comments ?? false;
  const ink = options.ink ?? false;
  const presenceChannel = createAgentPresenceChannel(authorId);
  const tools = getEditorTools({ access, comments, ink, prefix });
  const adaptedServerLens = adaptLensForSyncServer(options.lens);
  const runIdempotent = createIdempotencyGate(options.idempotencyStore);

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

  const clientLensName =
    isCustomLens(options.lens) &&
    typeof (options.lens as LensObjectLike)?.name === 'string'
      ? (options.lens as LensObjectLike).name
      : undefined;

  const normalizeRoomSnapshot = (snap: {
    readonly projected?: unknown;
    readonly projectedLens?: unknown;
    readonly revision?: number;
    readonly value?: DocumentValue;
  }): {
    certifiedForClientLens: boolean;
    projected: boolean;
    revision: string;
    value: DocumentValue;
  } => {
    const projected = snap.projected === true;
    const certifiedForClientLens =
      projected &&
      clientLensName !== undefined &&
      snap.projectedLens === clientLensName;
    return {
      certifiedForClientLens,
      projected,
      revision: String(snap.revision ?? 0),
      value: snap.value ?? { children: [] },
    };
  };

  const readRoomDocument = async (
    includeLens = true
  ): Promise<{
    certifiedForClientLens: boolean;
    projected: boolean;
    revision: string;
    value: DocumentValue;
  }> => {
    const callOpts = buildServerCallOptions(includeLens);
    if (server.getSnapshotAsync) {
      return normalizeRoomSnapshot(
        await server.getSnapshotAsync(options.room, callOpts)
      );
    }
    if (server.getSnapshot) {
      return normalizeRoomSnapshot(
        await server.getSnapshot(options.room, callOpts)
      );
    }
    if (server.getDocument) {
      const res = await server.getDocument(options.room, callOpts);
      if (res && typeof res === 'object' && 'document' in res) {
        const snap = res as {
          readonly document: DocumentValue;
          readonly projected?: boolean;
          readonly projectedLens?: unknown;
          readonly revision?: number;
        };
        return normalizeRoomSnapshot({
          projected: snap.projected,
          projectedLens: snap.projectedLens,
          revision: snap.revision,
          value: snap.document,
        });
      }
      return normalizeRoomSnapshot({
        value: (res as DocumentValue | null | undefined) ?? { children: [] },
      });
    }
    return normalizeRoomSnapshot({});
  };

  const readSyncLiveRevision = (): string | undefined => {
    if (typeof server.getSnapshot !== 'function') return undefined;
    try {
      const snap = server.getSnapshot(
        options.room,
        buildServerCallOptions(true)
      );
      if (
        snap &&
        typeof snap === 'object' &&
        typeof (snap as { then?: unknown }).then !== 'function' &&
        typeof (snap as { revision?: unknown }).revision === 'number'
      ) {
        return String((snap as { revision: number }).revision);
      }
    } catch {
      // Ignore sync snapshot errors and fall back to doc comparison.
    }
    return undefined;
  };

  const tracer = createAgentTracer(authorId, options.onTrace);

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
          return tracer.denied(
            name,
            input,
            '0',
            'Tool execution denied by allow policy'
          );
        }
      }
      const idempotencyKey = execOpts?.idempotencyKey;
      const payloadHash = idempotencyKey ? JSON.stringify({ input, name }) : '';

      return runIdempotent(
        idempotencyKey,
        payloadHash,
        execOpts?.signal,
        () => '0',
        async (sharedSignal): Promise<EditorToolResult> => {
          const isEditTool = name === `${prefix}_edit` || name === 'edit_block';
          const {
            certifiedForClientLens,
            projected: serverProjected,
            revision: rev,
            value: rawValue,
          } = await readRoomDocument(true);
          if (sharedSignal.aborted) return makeAborted(rev);
          tracer.running(name, input, ts);
          const finish = (res: EditorToolResult) =>
            tracer.done(name, input, ts, res);

          if (isEditTool) {
            if (isLensReadOnly(options.lens)) {
              return finish(makeToolError('denied', rev, 'Lens is read-only'));
            }
            if (typeof server.run === 'function') {
              const runOpts: Record<string, unknown> = {
                ...buildServerCallOptions(true),
                signal: sharedSignal,
              };
              const runRes = await server.run(
                options.room,
                options.grant ?? { access, actorId: authorId },
                (roomEditor: Editor) => {
                  const liveRev = readSyncLiveRevision();
                  const effectiveRev = liveRev ?? rev;
                  const roomRawDoc = getRawEditorValue(roomEditor);
                  const comparableRoomDoc =
                    serverProjected && isCustomLens(options.lens)
                      ? projectDocumentWithLens(roomRawDoc, options.lens)
                      : roomRawDoc;
                  if (
                    liveRev === undefined &&
                    !sameValue(comparableRoomDoc, rawValue) &&
                    !sameValue(roomEditor.read.value(), rawValue)
                  ) {
                    const rawList: unknown = Array.isArray(input.edits)
                      ? input.edits
                      : typeof input.blockId === 'string'
                        ? [input]
                        : null;
                    const parsed = parseEditorEdits(rawList);
                    if (
                      parsed.ok &&
                      parsed.edits.some((e) => e.expectedRevision.length > 0)
                    ) {
                      return makeToolError(
                        'stale',
                        rev,
                        'Document changed concurrently before server.run() executed'
                      );
                    }
                  }
                  return applyEdits(
                    { editor: roomEditor, kind: 'editor' },
                    input,
                    {
                      access,
                      allowRemoteMediaUrl: options.allowRemoteMediaUrl,
                      authorId,
                      blocks: options.blocks,
                      lens: options.lens,
                      rev: effectiveRev,
                    }
                  ).receipt;
                },
                Object.keys(runOpts).length > 0 ? runOpts : undefined
              );
              // Never fall through from server.run to server.admit (prevents double-writes).
              if (runRes && typeof runRes === 'object' && 'ok' in runRes) {
                const typedRes = runRes as EditorToolResult;
                const afterSnap = await readRoomDocument(true);
                const serverPostRev = afterSnap.revision;
                if (typedRes.ok && typedRes.kind === 'write') {
                  const blockRevisions: Record<string, string> = {};
                  for (const id of typedRes.affectedBlockIds) {
                    blockRevisions[id] = serverPostRev;
                  }
                  return finish({
                    ...typedRes,
                    blockRevisions,
                    postRevision: serverPostRev,
                    preRevision: rev,
                  });
                }
                return finish({
                  ...typedRes,
                  postRevision: serverPostRev,
                  preRevision: rev,
                });
              }
              if (sharedSignal.aborted) return makeAborted(rev);
              return finish(
                makeToolError(
                  'invalid',
                  rev,
                  'Sync server run() did not return a tool result'
                )
              );
            }
            if (typeof server.admit === 'function') {
              if (serverProjected || isCustomLens(options.lens)) {
                return finish(
                  makeToolError(
                    'denied',
                    rev,
                    'Cannot compute raw admit steps against a lensed or projected sync snapshot; use server.run()'
                  )
                );
              }
              const { receipt: localResult, steps: capturedSteps } = applyEdits(
                { kind: 'snapshot', rawDoc: cloneValue(rawValue) },
                input,
                {
                  access,
                  allowRemoteMediaUrl: options.allowRemoteMediaUrl,
                  authorId,
                  blocks: options.blocks,
                  rev,
                }
              );
              if (!localResult.ok) return finish(localResult);
              if (capturedSteps.length === 0) {
                return finish(
                  makeToolError('unchanged', rev, 'No steps produced by edit')
                );
              }
              const clientSeq = allocateSyncClientSeq();
              const baseRevision = Number.isFinite(Number(rev))
                ? Number(rev)
                : 0;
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
              const admittedRev =
                typeof admission.revision === 'number'
                  ? admission.revision
                  : undefined;
              const committedEnv = admission.committed as
                | {
                    readonly clientSeq?: number;
                    readonly originalSteps?: readonly Step[];
                    readonly steps?: readonly Step[];
                  }
                | undefined;
              const committedOriginalSteps =
                committedEnv?.originalSteps ?? committedEnv?.steps;
              const stepsMismatch =
                Array.isArray(committedOriginalSteps) &&
                !sameValue(committedOriginalSteps, capturedSteps);
              if (
                (admission as { readonly deduplicated?: unknown })
                  .deduplicated === true ||
                (admittedRev !== undefined && admittedRev <= baseRevision) ||
                (committedEnv &&
                  typeof committedEnv.clientSeq === 'number' &&
                  committedEnv.clientSeq !== clientSeq) ||
                stepsMismatch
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
            certifiedForClientLens ? undefined : options.lens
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
          return finish(
            makeToolError('not_found', rev, `Unknown tool "${name}"`)
          );
        }
      );
    },
    ink,
    prefix,
    presence: presenceChannel.presence,
    setPresence: presenceChannel.setPresence,
    subscribePresence: presenceChannel.subscribePresence,
    tools,
  };
}

function combineAbortSignals(
  disposeSignal: AbortSignal,
  callerSignal?: AbortSignal
): { readonly cleanup: () => void; readonly signal: AbortSignal } {
  if (!callerSignal) {
    return { cleanup: () => {}, signal: disposeSignal };
  }
  if (typeof AbortSignal.any === 'function') {
    return {
      cleanup: () => {},
      signal: AbortSignal.any([disposeSignal, callerSignal]),
    };
  }
  const combined = new AbortController();
  const abort = () => combined.abort();
  if (disposeSignal.aborted || callerSignal.aborted) {
    combined.abort();
    return { cleanup: () => {}, signal: combined.signal };
  }
  disposeSignal.addEventListener('abort', abort, { once: true });
  callerSignal.addEventListener('abort', abort, { once: true });
  return {
    cleanup: () => {
      disposeSignal.removeEventListener('abort', abort);
      callerSignal.removeEventListener('abort', abort);
    },
    signal: combined.signal,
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
                return makeToolError(
                  'aborted',
                  '0',
                  'Tool registration disposed'
                );
              }
              const effective = combineAbortSignals(
                controller.signal,
                execCtx?.signal
              );
              try {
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
                  signal: effective.signal,
                });
                if (effective.signal.aborted) {
                  return makeToolError(
                    'aborted',
                    '0',
                    'Tool registration disposed'
                  );
                }
                if (!allowed) {
                  return makeToolError(
                    'denied',
                    '0',
                    'Tool execution denied by allow policy'
                  );
                }
                return await agent.execute(tool.name, input, {
                  signal: effective.signal,
                });
              } finally {
                effective.cleanup();
              }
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
  const docRoot = normalizeDocRoot(sug.root);
  if (
    isPathLockedOnEditor(editor, sug.path, docRoot) ||
    (docRoot !== undefined && isPathLockedOnEditor(editor, [], 'main'))
  ) {
    return false;
  }
  if (decision === 'reject') {
    const committed = editor.tx(
      (tx) => {
        tx.deleteRecord('suggestions', changeId);
      },
      { merge: false, origin: 'authored:reject' }
    );
    return committed !== null;
  }
  const rawLeaf = getNodeAtDoc(getRawEditorValue(editor), sug.path, docRoot);
  if (!rawLeaf || !isTextNode(rawLeaf)) return false;
  const committed = editor.tx(
    (tx) => {
      const clamped = Math.max(0, Math.min(sug.offset, rawLeaf.text.length));
      if (sug.kind === 'insert') {
        tx.insertText(sug.path, clamped, sug.text, docRoot);
      } else if (sug.kind === 'delete') {
        const delLen = Math.min(sug.text.length, rawLeaf.text.length - clamped);
        if (delLen > 0) {
          tx.deleteText(sug.path, clamped, delLen, docRoot);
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
  const { entries } = projectBlocksForTarget(editor);
  const entry = resolveProjectedBlockEntry(entries, options.blockId);
  if (!entry || entry.rawIndex < 0) return false;
  if (isPathLockedOnEditor(editor, [entry.rawIndex])) return false;

  const firstLeaf = collectPlainTextLeafSegments(entry.rawNode, [
    entry.rawIndex,
  ]).segments[0];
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
  if (RangeApi.isRange(sel)) {
    const [start, end] = RangeApi.edges(sel);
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
  const root = normalizeDocRoot(SelectionApi.root(sel));
  const readDoc = editor.read.value();
  const readNodes = readRootNodesSafe(readDoc, root);
  if (readNodes.length === 0) return false;

  const { byReadIndex } = projectBlocksForTarget(editor, refs?.lens, root);

  const checkReadIndex = (readIdx: number): boolean => {
    if (readIdx < 0 || readIdx >= readNodes.length) return false;
    const entry = byReadIndex.get(readIdx);
    if (!entry || entry.rawIndex < 0) return false;
    const rawBlockPath: Path = [entry.rawIndex];
    if (isPathLockedOnEditor(editor, rawBlockPath, root)) return false;
    if (
      refs?.lockedBlocks?.some(
        (lb) =>
          pathEquals(lb.path, rawBlockPath) ||
          pathIsAncestor(lb.path, rawBlockPath) ||
          pathEquals(lb.path, [readIdx]) ||
          pathIsAncestor(lb.path, [readIdx])
      )
    ) {
      return false;
    }
    return true;
  };

  if (SelectionApi.isNode(sel)) {
    if (sel.paths.length === 0) return false;
    for (const p of sel.paths) {
      const idx = p[0];
      if (typeof idx !== 'number' || !checkReadIndex(idx)) return false;
      const entry = byReadIndex.get(idx);
      if (!entry || entry.rawIndex < 0) return false;
      const rawPath: Path = [entry.rawIndex, ...p.slice(1)];
      if (isPathLockedOnEditor(editor, rawPath, root)) return false;
    }
    return true;
  }

  if (!RangeApi.isRange(sel)) return false;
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

  const [start, end] = RangeApi.edges(sel);
  const startIdx = start.path[0] ?? 0;
  const endIdx = end.path[0] ?? startIdx;
  if (startIdx < 0 || endIdx >= readNodes.length) return false;

  for (let i = startIdx; i <= endIdx; i += 1) {
    if (!checkReadIndex(i)) return false;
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

function getRelativeDescendant(
  node: Descendant,
  relativePath: Path
): Descendant | null {
  let cur: Descendant = node;
  for (const seg of relativePath) {
    if (!isElementNode(cur) || seg < 0 || seg >= cur.children.length) {
      return null;
    }
    cur = cur.children[seg];
  }
  return cur;
}

function buildForbiddenReplacementMask(a: string, b: string): Uint8Array {
  const mask = new Uint8Array(b.length);
  let hasBracketToken = false;
  // Mark bracketed replacement tokens (e.g. [REDACTED], <redacted>) not present verbatim in raw text.
  const bracketRe = /\[[^[\]\s]{1,64}\]|<[^<>\s]{1,64}>/g;
  let m: RegExpExecArray | null;
  while ((m = bracketRe.exec(b)) !== null) {
    if (!a.includes(m[0])) {
      hasBracketToken = true;
      for (let k = m.index; k < m.index + m[0].length; k += 1) {
        mask[k] = 1;
      }
    }
  }
  if (!hasBracketToken && !/\s/.test(b) && !a.includes(b)) {
    mask.fill(1);
    return mask;
  }
  const wordRe = /\S+/g;
  while ((m = wordRe.exec(b)) !== null) {
    const token = m[0];
    if (token.includes('[') || token.includes('<')) continue;
    if (!a.includes(token)) {
      for (let k = m.index; k < m.index + token.length; k += 1) {
        mask[k] = 1;
      }
    }
  }
  return mask;
}

function findLongestCommonSubstring(
  a: string,
  b: string
): {
  readonly aIdx: number;
  readonly bIdx: number;
  readonly len: number;
} | null {
  if (a.length < 2 || b.length < 2 || a.length * b.length > 200_000) {
    return null;
  }
  const forbiddenB = buildForbiddenReplacementMask(a, b);
  const prev = new Int32Array(b.length + 1);
  let bestLen = 0;
  let bestA = 0;
  let bestB = 0;
  for (let i = 1; i <= a.length; i += 1) {
    const chA = a.charCodeAt(i - 1);
    for (let j = b.length; j >= 1; j -= 1) {
      if (forbiddenB[j - 1] === 0 && chA === b.charCodeAt(j - 1)) {
        const cur = prev[j - 1] + 1;
        prev[j] = cur;
        if (cur > bestLen) {
          bestLen = cur;
          bestA = i - cur;
          bestB = j - cur;
        }
      } else {
        prev[j] = 0;
      }
    }
  }
  return bestLen >= 2 ? { aIdx: bestA, bIdx: bestB, len: bestLen } : null;
}

function mapRawOffsetInSlice(
  rawText: string,
  projText: string,
  rawStart: number,
  rawEnd: number,
  projStart: number,
  projEnd: number,
  rawOffset: number,
  isEnd: boolean
): number {
  let pre = 0;
  const maxPre = Math.min(rawEnd - rawStart, projEnd - projStart);
  while (
    pre < maxPre &&
    rawText.charCodeAt(rawStart + pre) === projText.charCodeAt(projStart + pre)
  ) {
    pre += 1;
  }
  if (rawOffset <= rawStart + pre) {
    return projStart + Math.max(0, rawOffset - rawStart);
  }
  let suf = 0;
  const maxSuf = Math.min(rawEnd - rawStart - pre, projEnd - projStart - pre);
  while (
    suf < maxSuf &&
    rawText.charCodeAt(rawEnd - 1 - suf) ===
      projText.charCodeAt(projEnd - 1 - suf)
  ) {
    suf += 1;
  }
  if (rawOffset >= rawEnd - suf) {
    return projEnd - (rawEnd - rawOffset);
  }
  const midRawStart = rawStart + pre;
  const midRawEnd = rawEnd - suf;
  const midProjStart = projStart + pre;
  const midProjEnd = projEnd - suf;
  const lcs = findLongestCommonSubstring(
    rawText.slice(midRawStart, midRawEnd),
    projText.slice(midProjStart, midProjEnd)
  );
  if (lcs) {
    const aAnchorStart = midRawStart + lcs.aIdx;
    const aAnchorEnd = aAnchorStart + lcs.len;
    const bAnchorStart = midProjStart + lcs.bIdx;
    const bAnchorEnd = bAnchorStart + lcs.len;
    if (rawOffset < aAnchorStart) {
      return mapRawOffsetInSlice(
        rawText,
        projText,
        midRawStart,
        aAnchorStart,
        midProjStart,
        bAnchorStart,
        rawOffset,
        isEnd
      );
    }
    if (rawOffset <= aAnchorEnd) {
      return bAnchorStart + (rawOffset - aAnchorStart);
    }
    return mapRawOffsetInSlice(
      rawText,
      projText,
      aAnchorEnd,
      midRawEnd,
      bAnchorEnd,
      midProjEnd,
      rawOffset,
      isEnd
    );
  }
  return isEnd ? midProjEnd : midProjStart;
}

function mapSelectionPointToProjected(
  point: Point,
  sourceNode: Descendant,
  projectedNode: Descendant,
  isEnd: boolean
): Point {
  const rel = point.path.slice(1);
  const srcLeaf = getRelativeDescendant(sourceNode, rel);
  const projLeaf = getRelativeDescendant(projectedNode, rel);
  if (!srcLeaf || !projLeaf || !isTextNode(srcLeaf) || !isTextNode(projLeaf)) {
    return point;
  }
  const clamped = Math.max(0, Math.min(point.offset, srcLeaf.text.length));
  if (srcLeaf.text === projLeaf.text) {
    return clamped === point.offset ? point : { ...point, offset: clamped };
  }
  const mappedOffset = mapRawOffsetInSlice(
    srcLeaf.text,
    projLeaf.text,
    0,
    srcLeaf.text.length,
    0,
    projLeaf.text.length,
    clamped,
    isEnd
  );
  return { ...point, offset: mappedOffset };
}

export function serializeAIEditContext(
  editor: Editor,
  options?: SerializeAIEditContextOptions
): SerializedAIEditContext {
  const readDoc = editor.read.value();
  const sel = editor.read.selection();
  const root = sel ? normalizeDocRoot(SelectionApi.root(sel)) : undefined;
  const readNodes = readRootNodesSafe(readDoc, root);
  const { byReadIndex } = projectBlocksForTarget(editor, options?.lens, root);

  const bounds = resolveSelectionBlockBounds(sel, readNodes.length);
  const startIdx = bounds ? bounds[0] : 0;
  const endIdx = bounds ? bounds[1] : readNodes.length - 1;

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
    const entry = byReadIndex.get(i);
    if (!entry) continue;
    const { projectedNode } = entry;
    const rawPath: Path = [entry.rawIndex >= 0 ? entry.rawIndex : i];
    const providedRef =
      providedByPath.get(rawPath.join(',')) ?? providedByPath.get(String(i));
    const locked =
      entry.rawIndex < 0 ||
      providedRef !== undefined ||
      isPathLockedOnEditor(editor, rawPath, root);
    if (!locked) {
      unlockedRun.push(projectedNode);
      continue;
    }
    flushUnlocked();
    const ref = providedRef ?? allocateRef();
    refs.push({ path: rawPath, ref });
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
  const readDoc = editor.read.value();
  const sel = editor.read.selection();
  if (!sel) return '';

  const root = normalizeDocRoot(SelectionApi.root(sel));
  const readNodes = readRootNodesSafe(readDoc, root);
  if (readNodes.length === 0) return '';

  const { byReadIndex } = projectBlocksForTarget(editor, options?.lens, root);

  if (SelectionApi.isNode(sel)) {
    const picked: Descendant[] = [];
    const seenIdx = new Set<number>();
    for (const p of sel.paths) {
      const idx = p[0];
      if (typeof idx !== 'number' || seenIdx.has(idx)) continue;
      seenIdx.add(idx);
      const entry = byReadIndex.get(idx);
      if (entry) picked.push(cloneValue(entry.projectedNode));
    }
    return picked.length > 0 ? serializeMarkdown(picked) : '';
  }

  if (!RangeApi.isRange(sel)) return '';

  const [rawStart, rawEnd] = RangeApi.edges(sel);
  const startIdx = Math.max(
    0,
    Math.min(rawStart.path[0] ?? 0, readNodes.length - 1)
  );
  const endIdx = Math.max(
    startIdx,
    Math.min(rawEnd.path[0] ?? startIdx, readNodes.length - 1)
  );

  const selectedEntries: Array<{
    readonly idx: number;
    readonly node: Descendant;
    readonly sourceNode: Descendant;
  }> = [];
  for (let i = startIdx; i <= endIdx; i += 1) {
    const entry = byReadIndex.get(i);
    if (!entry) continue;
    selectedEntries.push({
      idx: i,
      node: cloneValue(entry.projectedNode),
      sourceNode:
        entry.rawIndex >= 0 ? entry.rawNode : (readNodes[i] ?? entry.rawNode),
    });
  }
  if (selectedEntries.length === 0) return '';

  const entryByIdx = new Map(selectedEntries.map((e) => [e.idx, e]));
  const startEntry = entryByIdx.get(rawStart.path[0] ?? -1);
  const endEntry = entryByIdx.get(rawEnd.path[0] ?? -1);
  const start = startEntry
    ? mapSelectionPointToProjected(
        rawStart,
        startEntry.sourceNode,
        startEntry.node,
        false
      )
    : rawStart;
  const end = endEntry
    ? mapSelectionPointToProjected(
        rawEnd,
        endEntry.sourceNode,
        endEntry.node,
        true
      )
    : rawEnd;

  const includeMarkers = options?.includeSelectionMarkers === true;
  const expanded = !RangeApi.isCollapsed(sel);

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
  blocks: readonly EditorReadBlock[],
  options?: Readonly<{ lens?: AIVisibilityLens }>
): readonly WorkspaceAiSnapshotBlock[] {
  const { byRawIndex, projectedDoc } = projectBlocksForTarget(
    editor,
    options?.lens
  );
  const suggestions = readPendingSuggestionsFromDoc(projectedDoc);
  if (suggestions.length === 0) return blocks;
  const pendingBlockIds = new Set<string>();
  for (const sug of suggestions) {
    if (sug.root !== undefined && sug.root !== 'main') continue;
    const rawBlockIdx = sug.path[0];
    if (rawBlockIdx === undefined) continue;
    const entry = byRawIndex.get(rawBlockIdx);
    if (entry) {
      pendingBlockIds.add(entry.blockId);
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
  const blocks = annotatePendingAuthoredBlocks(editor, rawBlocks, {
    lens: options.lens,
  });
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
