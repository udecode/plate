import { type AuthoredMark, AuthoredPlugin } from '../../authored';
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
  sameValue,
  type Selection,
  SelectionApi,
  type Step,
  type TextNode,
  type Transaction,
} from '../../core';
import {
  EDITOR_INTERNALS,
  getBranchSourceMeta,
  getRawDocumentValue,
} from '../../core/commit-pipeline';
import { normalizeRoot } from '../../core/step-validate';
import type { EditorLens } from '../../lens';
import { deserializeMarkdown, serializeMarkdown } from '../../markdown';
import type {
  BaseInkPlugin,
  InkDigitizedMeta,
  InkMark,
  InkPassage,
  InkPassageMark,
  InkPassageSvgSuggestion,
} from '../ink';
import { type BranchDiffOp, diffBlockSegment } from './branch-diff';
import { clipCitationSnippet, normalizeMatchText } from './citations';
import { canonicalJson, hashString } from './editorAgentDispatcher.internal';
import type {
  EditorInkPassage,
  EditorToolAnnotation,
} from './editorAgentTypes.internal';
import {
  buildEditorToolDefinitions,
  parseEditorEditsInternal as parseEditorEditsStrict,
  RESERVED_STRUCTURED_BLOCK_KEYS,
} from './editorToolSchema.internal';
import { bindConfinedSuggestAgent } from './webmcpConfinement.internal';

export { registerEditorTools } from './registerEditorTools';

const INK_PLUGIN_HANDLE = { key: 'ink' } as unknown as typeof BaseInkPlugin;

export {
  type CitationEditMode,
  type CitationSourceBlock,
  type CitationSourceEntry,
  type CitationSources,
  citationSnippet,
  clipCitationSnippet,
  createCitationSources,
  type FinalizeCitationsOptions,
  type GroundedCitation,
  markdownToPlainText,
  normalizeMatchText,
  type SanitizeEditorEditsOptions,
  stripCitationMarkers,
  textMentionsTitleOrId,
  textReflectsBlocks,
} from './citations';

const INLINE_TEXT_ELEMENT_TYPES = new Set(
  'a badge code date em footnote inline_equation kbd link mark mention span strong sub sup tag'.split(
    ' '
  )
);

function randomUint32(): number {
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buf);
    return buf[0];
  }
  return Math.floor(Math.random() * 0x1_00_00_00_00) >>> 0;
}

// Lazy-initialized inside allocateSyncClientSeq() so Cloudflare Workers global-scope imports never call crypto.getRandomValues().
let nextSyncAgentClientSeq: number | null = null;

function allocateSyncClientSeq(): number {
  if (nextSyncAgentClientSeq === null) {
    const instanceTag = (randomUint32() & 0x3f_ff_ff_ff) + 1;
    nextSyncAgentClientSeq = instanceTag * 0x40_00_00;
  }
  nextSyncAgentClientSeq += 1;
  return nextSyncAgentClientSeq;
}

function walkOrigin<T>(
  node: unknown,
  visit: (cur: object) => T | undefined
): T | undefined {
  let cur: unknown = node;
  const seen = new WeakSet<object>();
  while (cur && typeof cur === 'object' && !seen.has(cur)) {
    seen.add(cur);
    const hit = visit(cur);
    if (hit !== undefined) return hit;
    const orig = getProjectedNodeOrigin(cur);
    if (!orig || orig === cur) break;
    cur = orig;
  }
  return undefined;
}

interface AiSuggestionRecord {
  readonly authorId: string;
  readonly createdAt: number;
  readonly groupId?: string;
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
  readonly withViewAuthored?: <T>(
    view: Readonly<{ readonly intent?: 'direct' | 'propose' }>,
    fn: () => T
  ) => T;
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

/** XML tag name used for locked block placeholders in AI context markdown. */
export const LOCKED_BLOCK_PLACEHOLDER_TAG = 'Locked';

/** Visibility lens restricting which document blocks an AI agent can read. */
export type AIVisibilityLens =
  | 'allow-all'
  | EditorLens
  | Readonly<Record<string, unknown>>;

/** Reference to an external context record discovered inside a document block. */
export type AIContextRecordRef = Readonly<{
  blockId: string;
  id: string;
  kind: string;
  label?: string;
  metadata?: Readonly<Record<string, unknown>>;
}>;

/** Resolved external context record rendered as markdown for AI prompts. */
export type AIContextRecord = Readonly<{
  blockId?: string;
  data?: Readonly<Record<string, unknown>>;
  id: string;
  kind: string;
  markdown: string;
  title?: string;
}>;

/** Block inspection context passed when extracting AI context record references. */
export type AIContextRecordExtractContext = Readonly<{
  blockId: string;
  node: ElementNode;
  path: Path;
  read: Editor['read'];
}>;

/** Provider extracting and resolving external context records for AI agents. */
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

/** Limit and abort options for resolving AI context record references. */
export type ResolveAIContextRecordsOptions = Readonly<{
  maxRecords?: number;
  signal?: AbortSignal;
}>;

/** Single unchanged, inserted, or deleted text segment in an AI draft diff. */
export type AIDiffSegment = Readonly<{
  kind: 'delete' | 'equal' | 'insert';
  text: string;
}>;

/** Structured diff output comparing text before and after an AI draft. */
export type AIDiffResult = Readonly<{
  hasChanges: boolean;
  segments: readonly AIDiffSegment[];
  truncated: boolean;
}>;

/** Token budget options for computing an AI draft diff. */
export type ComputeAIDraftDiffOptions = Readonly<{
  maxTokens?: number;
}>;

/** Placeholder reference pairing a locked block path with its tag ID. */
export type AILockedBlockRef = Readonly<{
  path: Path;
  ref: string;
}>;

/** Optional lens and locked-block hints for checking editable AI selections. */
export type HasEditableAISelectionRefs = Readonly<{
  lens?: AIVisibilityLens;
  lockedBlocks?: readonly AILockedBlockRef[];
  tableCells?: readonly AILockedBlockRef[];
}>;

/** Options controlling visibility lens and locked blocks when serializing AI context. */
export type SerializeAIEditContextOptions = Readonly<{
  lens?: AIVisibilityLens;
  lockedBlocks?: readonly AILockedBlockRef[];
}>;

/** Options controlling lens filtering and selection markers in serialized markdown. */
export type SerializeAISelectionMarkdownOptions = Readonly<{
  includeSelectionMarkers?: boolean;
  lens?: AIVisibilityLens;
}>;

/** Serialized AI prompt markdown with locked-block placeholders and summaries. */
export type SerializedAIEditContext = Readonly<{
  lockedContext?: string;
  markdown: string;
  refs: readonly AILockedBlockRef[];
}>;

/** Behavioral hints describing read-only, idempotent, and destructive tool traits. */
export type { EditorToolAnnotation };

/** Schema and metadata definition for a callable editor agent tool. */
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

/** Permission level granting an AI agent direct edits or tracked suggestions. */
export type EditorAgentAccess = 'edit' | 'suggest';

/** Current activity phase reported by an active editor AI agent. */
export type EditorAgentPresenceState =
  | 'idle'
  | 'reading'
  | 'thinking'
  | 'writing';

/** Live presence snapshot reporting an editor agent's state and selection. */
export type EditorAgentPresence = Readonly<{
  actor: string;
  meta?: Readonly<Record<string, unknown>>;
  selection: Range | null;
  state: EditorAgentPresenceState;
}>;

/** Block ID and character offset endpoint for sync-server agent presence. */
export type SyncServerAgentPresencePoint = Readonly<{
  id: string;
  offset: number;
  root?: string;
}>;

/** Anchor and focus block selection reported by a sync-server agent. */
export type SyncServerAgentPresenceSelection = Readonly<{
  anchor: SyncServerAgentPresencePoint;
  focus: SyncServerAgentPresencePoint;
}>;

/** Description and JSON input schema for a custom block tool adapter. */
export type EditorBlockToolSchema = Readonly<{
  description?: string;
  inputSchema: Readonly<Record<string, unknown>>;
}>;

/** Read-only editor context passed when serializing a custom block for tools. */
export type EditorBlockToolReadContext = Readonly<{
  read: Editor['read'];
}>;

/** Editor context and URL policy passed when building or patching custom blocks. */
export type EditorBlockToolWriteContext = Readonly<{
  allowRemoteMediaUrl: (url: string) => boolean;
  read: Editor['read'];
}>;

/** Adapter enabling AI tools to read, build, and patch a custom block type. */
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

/** Options selecting which tool groups and prefix getEditorTools exposes. */
export type GetEditorToolsOptions = Readonly<{
  access?: EditorAgentAccess;
  blocks?: Readonly<Record<string, EditorBlockToolSchema>>;
  comments?: boolean;
  ink?: boolean;
  prefix?: string;
}>;

/** Machine-readable error code returned when an editor tool call fails. */
export type EditorToolErrorCode =
  | 'aborted'
  | 'conflict'
  | 'denied'
  | 'invalid'
  | 'locked'
  | 'not_found'
  | 'stale'
  | 'unchanged';

/** Error receipt returned when an editor agent tool call is refused or fails. */
export type EditorToolErrorResult = Readonly<{
  code: EditorToolErrorCode;
  ok: false;
  policyCode?: string;
  postRevision: string;
  preRevision: string;
  reason: string;
}>;

/** Comment lifecycle action supported by editor agent comment tools. */
export type EditorCommentAction =
  | 'create'
  | 'delete'
  | 'edit'
  | 'reopen'
  | 'reply'
  | 'resolve';

/** Serialized document block returned by the editor read tool. */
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

/** Summary of the active editor selection included in read tool results. */
export type EditorReadSelection = Readonly<{
  blockIds: readonly string[];
  collapsed: boolean;
  text?: string;
}>;

/** Result returned by the editor read tool containing blocks and revisions. */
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

/** Result returned by the editor find tool listing matching block excerpts. */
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

/** Result returned by the editor suggestions listing tool. */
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

/** Single comment message entry returned inside an editor comments listing. */
export type EditorCommentEntry = Readonly<{
  authorId: string;
  body: string;
  createdAt: string;
  editedAt?: string;
  id: string;
}>;

/** Summarized comment thread returned by the editor comments listing tool. */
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

/** Result returned by the editor comments listing tool. */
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

/** Rendered ink passage image data and bounding boxes returned to agents. */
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

/** Individual ink mark metadata attached to an ink passage result. */
export type EditorInkPassageMark = Readonly<{
  id: string;
  [key: string]: unknown;
}>;

/** Anchored ink passage with recognized words, marks, and optional imagery. */
export type { EditorInkPassage };

/** Result returned by the editor ink reading tool. */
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

/** Receipt returned after executing a mutating editor agent tool call. */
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

/** Discriminated union of all result payloads returned by editor agent tools. */
export type EditorToolResult =
  | EditorCommentsListResult
  | EditorFindResult
  | EditorReadInkResult
  | EditorReadResult
  | EditorSuggestionsListResult
  | EditorWriteReceipt;

/** Tool invocation descriptor passed to agent allow-policy callbacks. */
export type EditorToolCall = Readonly<{
  editorId?: string;
  input: Readonly<Record<string, unknown>>;
  name: string;
  readOnly: boolean;
  writes: boolean;
}>;

/** Cached tool result paired with its hashed input payload for idempotency. */
export type EditorIdempotencyEntry = Readonly<{
  payloadHash: string;
  result: EditorToolResult;
}>;

/** Key-value store backing idempotent deduplication of editor tool calls. */
export type EditorIdempotencyStore = Readonly<{
  get: (
    key: string
  ) =>
    | EditorIdempotencyEntry
    | undefined
    | Promise<EditorIdempotencyEntry | undefined>;
  set: (key: string, entry: EditorIdempotencyEntry) => void | Promise<void>;
}>;

/** Structured telemetry event emitted during editor agent tool execution. */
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

/** Configuration options for creating a local or remote editor AI agent. */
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

/** Mutation mode specifying how a block edit applies to its target block. */
export type EditorEditMode =
  | 'delete'
  | 'insert_after'
  | 'insert_before'
  | 'replace';

/** Delivery mode applying agent edits directly or as tracked suggestions. */
export type EditorEditDelivery = 'direct' | 'suggest';

/** Typed custom block payload supplied inside an editor edit item. */
export type EditorEditBlockInput = Readonly<{
  input: unknown;
  type: string;
}>;

/** Single revision-checked block deletion, replacement, or insertion edit. */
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

/** Validation outcome returned by parseEditorEdits. */
export type ParseEditorEditsResult =
  | Readonly<{ edits: readonly EditorEditItem[]; ok: true }>
  | Readonly<{ errors: readonly string[]; ok: false }>;

/** Delivery, revision check, and reason options when committing an agent branch. */
export type EditorCommitBranchOptions = Readonly<{
  delivery?: EditorEditDelivery;
  expectedRevisions?: Readonly<Record<string, string>>;
  reason?: string;
}>;

/** Per-call idempotency key and abort signal for executing an agent tool. */
export type EditorAgentExecuteOptions = Readonly<{
  idempotencyKey?: string;
  signal?: AbortSignal;
}>;

/** Async agent handle executing editor tools and publishing agent presence. */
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

/** In-process editor agent adding synchronous execution and branch commits. */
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

/** WebMCP producer context capable of registering callable editor tools. */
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

/** Policy and target context options for registering editor agent tools. */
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

/** Authorization grant describing a sync-server agent's actor and access. */
export type SyncServerAgentGrant = Readonly<{
  access?: EditorAgentAccess;
  actorId?: string;
  [key: string]: unknown;
}>;

/** Sync server host adapter providing room snapshots and granted transactions. */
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

/** Configuration options for creating a sync-server-backed editor agent. */
export type SyncServerAgentOptions = Readonly<{
  access?: EditorAgentAccess;
  allow?: EditorAgentOptions['allow'];
  allowRemoteMediaUrl?: EditorAgentOptions['allowRemoteMediaUrl'];
  authorId?: string;
  blocks?: EditorAgentOptions['blocks'];
  budget?: EditorAgentOptions['budget'];
  comments?: boolean;
  editorId?: string;
  expiresAt?: number;
  grant?: unknown;
  grantMeta?: Readonly<Record<string, unknown>>;
  headers?: Readonly<Record<string, string>>;
  host?: SyncServerAgentHost;
  idempotencyStore?: EditorIdempotencyStore;
  ink?: boolean;
  lens?: AIVisibilityLens;
  onTrace?: EditorAgentOptions['onTrace'];
  prefix?: string;
  recordProviders?: readonly AIContextRecordProvider[];
  room?: string;
  root?: string;
  token?: string;
}>;

/** Presence state and block selection payload published by a sync-server agent. */
export type SyncServerAgentPresenceInput = Readonly<{
  label?: string;
  selection: SyncServerAgentPresenceSelection | null;
  state: EditorAgentPresenceState;
}>;

/** Time-to-live options for sync-server agent presence updates. */
export type SyncServerAgentPresenceOptions = Readonly<{
  ttlMs?: number;
}>;

export { type EditorWriteReceipt as SyncServerAgentReceipt };

/** Outcome wrapper returned from a sync-server agent turn execution. */
export type SyncServerAgentRunResult = Readonly<{
  ok: boolean;
  receipt?: EditorToolResult;
}>;

/** Abort signal options passed to a sync-server agent turn. */
export type SyncServerAgentTurnOptions = Readonly<{
  signal?: AbortSignal;
}>;

/** Target block, change ID, and span hunks for writing an artifact proposal. */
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

/** Read block entry annotated with whether it holds a pending suggestion. */
export type WorkspaceAiSnapshotBlock = EditorReadBlock &
  Readonly<{ hasPendingSuggestion?: boolean }>;

/** Projected workspace snapshot containing blocks, markdown, and context record refs. */
export type WorkspaceAiEditorSnapshot = Readonly<{
  blocks: readonly WorkspaceAiSnapshotBlock[];
  markdown: string;
  recordRefs: readonly AIContextRecordRef[];
}>;

/** Options configuring lens, author, and providers for a workspace AI snapshot. */
export type ReadWorkspaceAiEditorSnapshotOptions = Readonly<{
  authorId: string;
  lens: AIVisibilityLens;
  limit?: number;
  maxRecords?: number;
  recordProviders?: readonly AIContextRecordProvider[];
}>;

const DEFAULT_DIFF_MAX_TOKENS = 400;

type TokenDiffChunk = {
  items: string[];
  kind: 'delete' | 'equal' | 'insert';
};

function diffTokenSequences(
  before: readonly string[],
  after: readonly string[],
  maxCells: number
): Readonly<{ chunks: TokenDiffChunk[]; truncated: boolean }> {
  const chunks: TokenDiffChunk[] = [];
  const append = (kind: TokenDiffChunk['kind'], item: string) => {
    const previous = chunks.at(-1);
    if (previous?.kind === kind) previous.items.push(item);
    else chunks.push({ items: [item], kind });
  };

  let prefixLen = 0;
  while (
    prefixLen < before.length &&
    prefixLen < after.length &&
    before[prefixLen] === after[prefixLen]
  ) {
    prefixLen += 1;
  }

  let beforeEnd = before.length;
  let afterEnd = after.length;
  while (
    beforeEnd > prefixLen &&
    afterEnd > prefixLen &&
    before[beforeEnd - 1] === after[afterEnd - 1]
  ) {
    beforeEnd -= 1;
    afterEnd -= 1;
  }

  for (const item of before.slice(0, prefixLen)) append('equal', item);

  const midBefore = before.slice(prefixLen, beforeEnd);
  const midAfter = after.slice(prefixLen, afterEnd);
  let truncated = false;

  const isSubsequence = (
    source: readonly string[],
    target: readonly string[]
  ): boolean => {
    let sourceIndex = 0;
    for (const item of target) {
      if (source[sourceIndex] === item) sourceIndex += 1;
    }
    return sourceIndex === source.length;
  };

  if (midBefore.length === 0) {
    for (const item of midAfter) append('insert', item);
  } else if (midAfter.length === 0) {
    for (const item of midBefore) append('delete', item);
  } else if (isSubsequence(midBefore, midAfter)) {
    let beforeIndex = 0;
    for (const item of midAfter) {
      if (midBefore[beforeIndex] === item) {
        append('equal', item);
        beforeIndex += 1;
      } else {
        append('insert', item);
      }
    }
  } else if (isSubsequence(midAfter, midBefore)) {
    let afterIndex = 0;
    for (const item of midBefore) {
      if (midAfter[afterIndex] === item) {
        append('equal', item);
        afterIndex += 1;
      } else {
        append('delete', item);
      }
    }
  } else if ((midBefore.length + 1) * (midAfter.length + 1) > maxCells) {
    truncated = true;
    for (const item of midBefore) append('delete', item);
    for (const item of midAfter) append('insert', item);
  } else {
    const rows = midBefore.length + 1;
    const cols = midAfter.length + 1;
    const lengths = new Uint32Array(rows * cols);

    for (let i = midBefore.length - 1; i >= 0; i -= 1) {
      const b = midBefore[i];
      for (let j = midAfter.length - 1; j >= 0; j -= 1) {
        lengths[i * cols + j] =
          b === midAfter[j]
            ? (lengths[(i + 1) * cols + j + 1] ?? 0) + 1
            : Math.max(
                lengths[(i + 1) * cols + j] ?? 0,
                lengths[i * cols + j + 1] ?? 0
              );
      }
    }

    let i = 0;
    let j = 0;
    while (i < midBefore.length || j < midAfter.length) {
      const b = midBefore[i];
      const a = midAfter[j];
      if (b !== undefined && a !== undefined && b === a) {
        append('equal', b);
        i += 1;
        j += 1;
      } else if (
        b !== undefined &&
        (j === midAfter.length ||
          (lengths[(i + 1) * cols + j] ?? 0) >=
            (lengths[i * cols + j + 1] ?? 0))
      ) {
        append('delete', b);
        i += 1;
      } else if (a !== undefined) {
        append('insert', a);
        j += 1;
      } else {
        break;
      }
    }
  }

  for (const item of before.slice(beforeEnd)) append('equal', item);

  return { chunks, truncated };
}

function extractInlinePlainText(nodes: readonly Descendant[]): string {
  let out = '';
  for (const node of nodes) {
    if (isTextNode(node)) {
      out += node.text;
    } else if (isElementNode(node)) {
      out += extractInlinePlainText(node.children);
    }
  }
  return out;
}

function collectBlockPlainLines(
  nodes: readonly Descendant[],
  lines: string[]
): void {
  let inlineBuffer = '';
  const flushInline = () => {
    if (inlineBuffer.length > 0) {
      lines.push(inlineBuffer);
      inlineBuffer = '';
    }
  };

  for (const node of nodes) {
    if (isTextNode(node)) {
      inlineBuffer += node.text;
      continue;
    }
    if (!isElementNode(node)) continue;
    const hasInlineChildren = node.children.some((child) => isTextNode(child));
    flushInline();
    if (hasInlineChildren) {
      lines.push(extractInlinePlainText(node.children));
    } else {
      collectBlockPlainLines(node.children, lines);
    }
  }
  flushInline();
}

/**
 * Extract plain text from a string or descendant list, joining sibling blocks
 * with newlines so words across adjacent blocks never fuse together.
 */
export function extractAIPlainText(
  input: string | readonly Descendant[]
): string {
  if (typeof input === 'string') return input;
  const lines: string[] = [];
  collectBlockPlainLines(input, lines);
  return lines.join('\n');
}

function tokenizeAIDiffText(text: string): string[] {
  if (text.length === 0) return [];
  return text.match(/\n|[ \t\r\f\v]+|[^\s]+/g) ?? [];
}

/** Computes a bounded word-and-whitespace-preserving diff between before and after AI draft values. */
export function computeAIDraftDiff(
  before: string | readonly Descendant[],
  after: string | readonly Descendant[],
  options?: ComputeAIDraftDiffOptions
): AIDiffResult {
  const beforeStr = extractAIPlainText(before);
  const afterStr = extractAIPlainText(after);
  if (beforeStr === afterStr) {
    return Object.freeze({
      hasChanges: false,
      segments:
        beforeStr.length > 0
          ? Object.freeze([
              Object.freeze({ kind: 'equal' as const, text: beforeStr }),
            ])
          : Object.freeze([]),
      truncated: false,
    });
  }
  if (beforeStr.length === 0) {
    return Object.freeze({
      hasChanges: true,
      segments: Object.freeze([
        Object.freeze({ kind: 'insert' as const, text: afterStr }),
      ]),
      truncated: false,
    });
  }
  if (afterStr.length === 0) {
    return Object.freeze({
      hasChanges: true,
      segments: Object.freeze([
        Object.freeze({ kind: 'delete' as const, text: beforeStr }),
      ]),
      truncated: false,
    });
  }
  const maxTokens =
    options?.maxTokens !== undefined && options.maxTokens > 0
      ? Math.floor(options.maxTokens)
      : DEFAULT_DIFF_MAX_TOKENS;
  const { chunks, truncated } = diffTokenSequences(
    tokenizeAIDiffText(beforeStr),
    tokenizeAIDiffText(afterStr),
    maxTokens * maxTokens
  );
  const frozenSegments = Object.freeze(
    chunks.map((chunk) =>
      Object.freeze({ kind: chunk.kind, text: chunk.items.join('') })
    )
  );
  return Object.freeze({
    hasChanges: frozenSegments.some((segment) => segment.kind !== 'equal'),
    segments: frozenSegments,
    truncated,
  });
}

/** Builds the list of tool definitions exposed for the given agent options. */
export function getEditorTools(
  options?: EditorAgentAccess | GetEditorToolsOptions
): readonly EditorToolDefinition[] {
  const opts: GetEditorToolsOptions =
    typeof options === 'string' ? { access: options } : (options ?? {});
  return buildEditorToolDefinitions({
    access: opts.access,
    blocks: opts.blocks,
    comments: opts.comments,
    ink: opts.ink,
    prefix: opts.prefix,
  });
}

/** Live editor instance or static document snapshot targeted by an editor agent. */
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
    records: NonNullable<DocumentValue['records']>
  ) => NonNullable<DocumentValue['records']>;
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
  return (
    port.readOnly === true ||
    (typeof port.projectValue !== 'function' &&
      typeof port.project !== 'function')
  );
}

function projectDocumentWithLens(
  value: DocumentValue,
  lens?: AIVisibilityLens
): DocumentValue {
  if (!isCustomLens(lens)) return value;
  if (typeof lens !== 'object' || lens === null) return { children: [] };
  const port = lens as LensObjectLike;
  if (typeof port.projectValue === 'function') return port.projectValue(value);
  if (typeof port.project !== 'function') return { children: [] };
  let nextRoots: Record<string, readonly Descendant[]> | undefined;
  if (value.roots) {
    nextRoots = Object.create(null) as Record<string, readonly Descendant[]>;
    for (const rKey of Object.keys(value.roots)) {
      if (isSafeObjectKey(rKey) && Object.hasOwn(value.roots, rKey)) {
        nextRoots[rKey] = port.project(value.roots[rKey], rKey);
      }
    }
  }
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
    ...(nextMeta && Object.keys(nextMeta).length > 0 ? { meta: nextMeta } : {}),
  };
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
  const byRef = walkOrigin(projectedNode, (cur) => {
    const idx = rawIndexByRef.get(cur);
    return idx !== undefined && !claimedRaw.has(idx) ? idx : undefined;
  });
  if (byRef !== undefined) return byRef;
  if (
    isElementNode(projectedNode) &&
    typeof projectedNode.id === 'string' &&
    projectedNode.id.length > 0 &&
    rawIdCounts.get(projectedNode.id) === 1
  ) {
    return rawNodes.findIndex(
      (n, i) =>
        !claimedRaw.has(i) && isElementNode(n) && n.id === projectedNode.id
    );
  }
  return !hasProjection &&
    projectedIndex < rawNodes.length &&
    !claimedRaw.has(projectedIndex)
    ? projectedIndex
    : -1;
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
  const docRoot = normalizeRoot(root);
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
    const rawDoc = getRawDocumentValue(target);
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

function makeWriteReceipt(
  affectedBlockIds: readonly string[],
  preRevision: string,
  postRevision: string,
  delivery: EditorEditDelivery,
  changeId?: string
): EditorWriteReceipt {
  return {
    affectedBlockIds,
    blockRevisions: makeBlockRevisions(affectedBlockIds, postRevision),
    ...(changeId ? { changeId } : {}),
    code: 'applied',
    delivery,
    kind: 'write',
    ok: true,
    postRevision,
    preRevision,
  };
}

function extractRawEditList(input: Readonly<Record<string, unknown>>): unknown {
  if (Array.isArray(input.edits)) return input.edits;
  if (typeof input.blockId === 'string') {
    const {
      delivery: _delivery,
      editorId: _editorId,
      reason: _reason,
      ...singleItem
    } = input;
    return [singleItem];
  }
  return null;
}

function makeBlockRevisions(
  blockIds: readonly string[],
  rev: string
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const id of blockIds) out[id] = rev;
  return out;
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
    return lens as unknown as Record<string, unknown>;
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
    promise: Promise<EditorToolResult>;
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
    const release = (wasAborted: boolean) => {
      if (released) return;
      released = true;
      entry.activeWaiters = Math.max(0, entry.activeWaiters - 1);
      if (wasAborted && !entry.settled && entry.activeWaiters === 0) {
        entry.controller.abort();
      }
    };
    if (!signal) return entry.promise.finally(() => release(false));
    let onAbort: (() => void) | undefined;
    const abortP = new Promise<EditorToolResult>((resolve) => {
      onAbort = () => {
        release(true);
        resolve(makeAborted());
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    return Promise.race([entry.promise, abortP]).finally(() => {
      if (onAbort) signal.removeEventListener('abort', onAbort);
      release(false);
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
    if (!key) return run(signal ?? new AbortController().signal);
    const makeConflict = () =>
      makeToolError(
        'conflict',
        getRev(),
        'Idempotency key reused with different payload'
      );
    const checkLocal = (): Promise<EditorToolResult> | null => {
      const active = inFlight.get(key);
      if (active) {
        if (active.payloadHash !== payloadHash) {
          return Promise.resolve(makeConflict());
        }
        return attachWaiter(active, signal, makeAborted).then((res) =>
          !res.ok &&
          res.code === 'aborted' &&
          active.controller.signal.aborted &&
          !signal?.aborted
            ? gate(key, payloadHash, signal, getRev, run)
            : res
        );
      }
      const done = completed.get(key);
      return done
        ? Promise.resolve(
            done.payloadHash !== payloadHash ? makeConflict() : done.result
          )
        : null;
    };

    const pre = checkLocal();
    if (pre) return pre;
    if (store) {
      const cached = await store.get(key);
      if (signal?.aborted) return makeAborted();
      if (cached) {
        return cached.payloadHash !== payloadHash
          ? makeConflict()
          : cached.result;
      }
      const post = checkLocal();
      if (post) return post;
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
          if (store) await store.set(key, { payloadHash, result });
        }
        return result;
      } finally {
        entry.settled = true;
        if (inFlight.get(key) === entry) inFlight.delete(key);
      }
    })();
    ownerPromise.catch(() => {});
    entry.promise = ownerPromise;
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
  const controls = hasLensCheck
    ? EDITOR_INTERNALS.get(resolveRootAdmissionEditor(editor))
    : undefined;
  const run = () => editor.tx(fn, meta);
  const committed = controls
    ? controls.runWithAdmissionCheck((draft) => {
        if (checkedOuterDraft) return { allow: true };
        checkedOuterDraft = true;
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
      }, run)
    : run();
  return {
    committed,
    lensDenial: committed !== null ? null : lensDenial,
  };
}

function createAgentTracer(
  authorId: string,
  onTrace?: (event: EditorAgentTraceEvent) => void
) {
  const emit = (
    tool: string,
    input: Readonly<Record<string, unknown>>,
    extra: Omit<EditorAgentTraceEvent, 'actor' | 'inputKeys' | 'tool'>
  ) =>
    onTrace?.({
      actor: authorId,
      inputKeys: Object.keys(input),
      tool,
      ...extra,
    });
  return {
    denied: (
      tool: string,
      input: Readonly<Record<string, unknown>>,
      rev: string,
      reason: string
    ): EditorToolErrorResult => {
      emit(tool, input, {
        errorCode: 'denied',
        reason,
        status: 'denied',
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
      emit(tool, input, {
        ...(res.ok && res.kind === 'write'
          ? {
              affectedBlockIds: res.affectedBlockIds,
              ...(res.changeId ? { changeId: res.changeId } : {}),
            }
          : {}),
        durationMs: Date.now() - ts,
        ...(!res.ok ? { errorCode: res.code, reason: res.reason } : {}),
        status: res.ok ? 'done' : res.code === 'denied' ? 'denied' : 'error',
        ts: Date.now(),
      });
      return res;
    },
    running: (
      tool: string,
      input: Readonly<Record<string, unknown>>,
      ts: number
    ) => emit(tool, input, { status: 'running', ts }),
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

function computeBlockRevisionForNode(
  node: Descendant,
  baseRev: string,
  blocks?: Readonly<Record<string, EditorBlockToolAdapter>>,
  getRead?: () => Editor['read']
): string {
  if (!blocks || !isElementNode(node)) return baseRev;
  const adapter = blocks[node.type];
  if (!adapter || !getRead) return baseRev;
  const ctx = { read: getRead() };
  const fingerprintFn =
    'fingerprint' in adapter &&
    typeof (
      adapter as {
        readonly fingerprint?: (
          el: ElementNode,
          readCtx: EditorBlockToolReadContext
        ) => unknown;
      }
    ).fingerprint === 'function'
      ? (
          adapter as {
            readonly fingerprint: (
              el: ElementNode,
              readCtx: EditorBlockToolReadContext
            ) => unknown;
          }
        ).fingerprint
      : undefined;
  const fpSource = fingerprintFn
    ? fingerprintFn(node, ctx)
    : typeof adapter.read === 'function'
      ? adapter.read(node, ctx)
      : undefined;
  if (fpSource === undefined) return baseRev;
  return `${baseRev}:${hashString(canonicalJson(fpSource))}`;
}

function executeReadOnlyAgentTool(
  name: string,
  input: Readonly<Record<string, unknown>>,
  ctx: Readonly<{
    blocks?: Readonly<Record<string, EditorBlockToolAdapter>>;
    comments: boolean;
    editor?: Editor;
    entries: readonly ProjectedBlockEntry[];
    ink: boolean;
    isEntryLocked: (entry: ProjectedBlockEntry) => boolean;
    lens?: AIVisibilityLens;
    prefix: string;
    projectedDoc: DocumentValue;
    recordProviders?: readonly AIContextRecordProvider[];
    rev: string;
  }>
): EditorToolResult | null {
  const {
    blocks: blockAdapters,
    comments,
    editor,
    entries,
    ink,
    isEntryLocked,
    lens,
    prefix,
    projectedDoc,
    recordProviders,
    rev,
  } = ctx;
  const okBase = {
    code: 'ok' as const,
    ok: true as const,
    postRevision: rev,
    preRevision: rev,
  };
  let cachedRead: Editor['read'] | null = null;
  const getAdapterRead = (): Editor['read'] => {
    if (editor) return editor.read;
    cachedRead ??= createSnapshotEditorRead(projectedDoc);
    return cachedRead;
  };
  if (name === `${prefix}_read` || name === 'read_blocks') {
    const requestedIds = Array.isArray(input.blockIds)
      ? input.blockIds.filter((id): id is string => typeof id === 'string')
      : null;
    const filteredEntries = requestedIds
      ? requestedIds
          .map((id) => resolveProjectedBlockEntry(entries, id))
          .filter((e): e is ProjectedBlockEntry => e !== null)
      : entries;
    const startOffset =
      typeof input.cursor === 'string' && /^\d+$/.test(input.cursor)
        ? Math.min(Number(input.cursor), filteredEntries.length)
        : 0;
    const rawLimit = input.limit;
    const limit =
      typeof rawLimit === 'number' && Number.isInteger(rawLimit) && rawLimit > 0
        ? rawLimit
        : filteredEntries.length;
    const maxChars =
      typeof input.maxChars === 'number' &&
      Number.isInteger(input.maxChars) &&
      input.maxChars > 0
        ? input.maxChars
        : null;
    const slice = filteredEntries.slice(startOffset, startOffset + limit);
    const blocks: EditorReadBlock[] = [];
    let usedChars = 0;
    let truncatedByChars = false;
    let consumedCount = 0;
    for (const entry of slice) {
      const node = entry.projectedNode;
      const nodeType = isElementNode(node) ? node.type : 'text';
      const adapter = isElementNode(node)
        ? blockAdapters?.[node.type]
        : undefined;
      let data: Readonly<Record<string, unknown>> | undefined;
      if (
        adapter &&
        isElementNode(node) &&
        typeof adapter.read === 'function'
      ) {
        const rawData = adapter.read(node, { read: getAdapterRead() });
        if (rawData !== null && rawData !== undefined) {
          data = rawData;
        }
      }
      const markdown = serializeMarkdown([node]);
      const blockRev = computeBlockRevisionForNode(
        node,
        rev,
        blockAdapters,
        getAdapterRead
      );
      const dataChars = data !== undefined ? JSON.stringify(data).length : 0;
      const totalChars = markdown.length + dataChars;
      if (maxChars !== null && usedChars + totalChars > maxChars) {
        if (blocks.length === 0) {
          // Avoid pagination stall: emit the first block without oversized data.
          blocks.push({
            id: entry.blockId,
            locked: isEntryLocked(entry),
            markdown:
              markdown.length > maxChars
                ? markdown.slice(0, maxChars)
                : markdown,
            revision: blockRev,
            type: nodeType,
          });
          consumedCount += 1;
        }
        truncatedByChars = true;
        break;
      }
      blocks.push({
        ...(data !== undefined ? { data } : {}),
        id: entry.blockId,
        locked: isEntryLocked(entry),
        markdown,
        revision: blockRev,
        type: nodeType,
      });
      usedChars += totalChars;
      consumedCount += 1;
    }
    const endOffset = startOffset + consumedCount;
    const remaining = Math.max(0, filteredEntries.length - endOffset);
    let recordRefs: AIContextRecordRef[] | undefined;
    if (recordProviders && recordProviders.length > 0) {
      const refs: AIContextRecordRef[] = [];
      const seen = new Set<string>();
      const readApi = getAdapterRead();
      for (const entry of slice.slice(0, consumedCount)) {
        if (!isElementNode(entry.projectedNode)) continue;
        const path: Path = [
          entry.rawIndex >= 0 ? entry.rawIndex : entry.readIndex,
        ];
        for (const provider of recordProviders) {
          const extracted = provider.extract?.({
            blockId: entry.blockId,
            node: entry.projectedNode,
            path,
            read: readApi,
          });
          if (!extracted) continue;
          for (const ref of Array.isArray(extracted)
            ? extracted
            : [extracted]) {
            const key = `${ref.kind}:${ref.id}:${ref.blockId}`;
            if (seen.has(key)) continue;
            seen.add(key);
            refs.push(ref);
          }
        }
      }
      recordRefs = refs;
    }
    return {
      ...okBase,
      blocks,
      kind: 'read',
      more: remaining,
      nextCursor: remaining > 0 ? String(endOffset) : null,
      ...(recordRefs !== undefined ? { recordRefs } : {}),
      truncated: remaining > 0 || truncatedByChars,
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
    if (query) {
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
    return { ...okBase, kind: 'find', matches, truncated: false };
  }
  if (name === `${prefix}_list_suggestions`) {
    const allSuggestions = readSuggestionsList(editor, projectedDoc, rev);
    const authorFilter =
      typeof input.authorId === 'string' && input.authorId.length > 0
        ? input.authorId
        : null;
    const filtered = authorFilter
      ? allSuggestions.filter((item) => item.authorId === authorFilter)
      : allSuggestions;
    const startOffset =
      typeof input.cursor === 'string' && /^\d+$/.test(input.cursor)
        ? Math.min(Number(input.cursor), filtered.length)
        : 0;
    const rawLimit = input.limit;
    const limit =
      typeof rawLimit === 'number' && Number.isInteger(rawLimit) && rawLimit > 0
        ? rawLimit
        : filtered.length;
    const slice = filtered.slice(startOffset, startOffset + limit);
    const endOffset = startOffset + slice.length;
    const remaining = Math.max(0, filtered.length - endOffset);
    return {
      ...okBase,
      kind: 'suggestions',
      more: remaining,
      nextCursor: remaining > 0 ? String(endOffset) : null,
      suggestions: slice,
    };
  }
  if (name === `${prefix}_read_ink`) {
    if (!ink) return makeToolError('denied', rev, 'Ink tool is not enabled');
    if (editor && editor.plugin(INK_PLUGIN_HANDLE).installed) {
      return runReadInkSyncForEditor(editor, input, {
        entries,
        lens,
        rev,
      });
    }
    return {
      ...okBase,
      ...readInkPassagesFromDoc(projectedDoc, rev),
      kind: 'ink',
      more: 0,
      truncated: false,
    };
  }
  if (name === `${prefix}_list_comments` || name === `${prefix}_comments`) {
    if (!comments) {
      return makeToolError('denied', rev, 'Comments tool is not enabled');
    }
    const allComments = readCommentsList(editor, projectedDoc);
    const visibleBlockIds = new Set(entries.map((entry) => entry.blockId));
    const statusFilter =
      typeof input.status === 'string' ? input.status : 'all';
    const blockIdFilter =
      typeof input.blockId === 'string' && input.blockId.length > 0
        ? input.blockId
        : null;
    const changeIdFilter =
      typeof input.changeId === 'string' && input.changeId.length > 0
        ? input.changeId
        : null;
    const authorIdFilter =
      typeof input.authorId === 'string' && input.authorId.length > 0
        ? input.authorId
        : null;
    const threadIdFilter =
      typeof input.threadId === 'string' && input.threadId.length > 0
        ? input.threadId
        : null;
    const filtered = allComments.filter((item) => {
      if (
        isCustomLens(lens) &&
        item.elementId &&
        !visibleBlockIds.has(item.elementId)
      ) {
        return false;
      }
      if (statusFilter === 'open' && item.resolved) return false;
      if (statusFilter === 'resolved' && !item.resolved) return false;
      if (blockIdFilter && item.elementId !== blockIdFilter) return false;
      if (changeIdFilter && item.changeId !== changeIdFilter) return false;
      if (threadIdFilter && item.threadId !== threadIdFilter) return false;
      if (
        authorIdFilter &&
        !item.messages.some((m) => m.authorId === authorIdFilter)
      ) {
        return false;
      }
      return true;
    });
    const startOffset =
      typeof input.cursor === 'string' && /^\d+$/.test(input.cursor)
        ? Math.min(Number(input.cursor), filtered.length)
        : 0;
    const rawLimit = input.limit;
    const limit =
      typeof rawLimit === 'number' && Number.isInteger(rawLimit) && rawLimit > 0
        ? rawLimit
        : filtered.length;
    const slice = filtered.slice(startOffset, startOffset + limit);
    const endOffset = startOffset + slice.length;
    const remaining = Math.max(0, filtered.length - endOffset);
    return {
      ...okBase,
      comments: slice,
      kind: 'comments',
      more: remaining,
      nextCursor: remaining > 0 ? String(endOffset) : null,
      truncated: remaining > 0,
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
  return input.delivery === 'suggest' || input.mode === 'suggest'
    ? 'suggest'
    : 'direct';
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
  const docRoot = normalizeRoot(root);
  const lockPort = editor.getPort(LockPolicyPort);
  if (lockPort) {
    return lockPort.isPathLocked(path, docRoot, { includeDescendants: true });
  }
  const rawDoc = getRawDocumentValue(editor);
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

function readCommentsList(
  editor: Editor | undefined,
  doc: DocumentValue
): EditorCommentThreadItem[] {
  if (editor) {
    try {
      const plugin = editor.plugin({ key: 'comments' }) as {
        readonly api?: {
          readonly anchors?: () => Readonly<
            Record<
              string,
              {
                readonly quote?: { readonly exact?: string };
                readonly start?: { readonly elementId?: string };
              }
            >
          >;
          readonly getThreads?: () => ReadonlyArray<Record<string, unknown>>;
        };
        readonly installed?: boolean;
      };
      if (plugin?.installed && typeof plugin.api?.getThreads === 'function') {
        const threads = plugin.api.getThreads();
        const anchors = plugin.api.anchors?.() ?? {};
        const items: EditorCommentThreadItem[] = [];
        for (const t of threads) {
          if (!t || typeof t !== 'object' || typeof t.id !== 'string') continue;
          const tid = t.id;
          const rawMsgs = Array.isArray(t.messages)
            ? (t.messages as ReadonlyArray<Record<string, unknown>>)
            : [];
          const fallbackAuthor =
            typeof t.authorId === 'string' ? t.authorId : 'anon';
          const fallbackCreated =
            typeof t.createdAt === 'string' ? t.createdAt : '';
          const messages: EditorCommentEntry[] = rawMsgs.map((m, idx) => ({
            authorId: typeof m.userId === 'string' ? m.userId : fallbackAuthor,
            body:
              typeof m.body === 'string'
                ? m.body
                : Array.isArray(m.body)
                  ? getPlainText(m.body as readonly Descendant[])
                  : '',
            createdAt:
              typeof m.createdAt === 'string' ? m.createdAt : fallbackCreated,
            ...(typeof m.editedAt === 'string' ? { editedAt: m.editedAt } : {}),
            id: typeof m.id === 'string' ? m.id : `${tid}-msg-${idx}`,
          }));
          const target = t.target as Record<string, unknown> | undefined;
          const anchor = anchors[tid];
          const res = t.resolution as
            | Record<string, unknown>
            | null
            | undefined;
          const quote =
            typeof t.excerpt === 'string' && t.excerpt
              ? t.excerpt
              : anchor?.quote?.exact;
          items.push({
            attached: Boolean(anchor || target?.type === 'change'),
            ...(target?.type === 'change' && typeof target.id === 'string'
              ? { changeId: target.id, changeStatus: 'pending' as const }
              : {}),
            ...(anchor?.start?.elementId
              ? { elementId: anchor.start.elementId }
              : {}),
            messages,
            ...(quote ? { quote } : {}),
            resolved: Boolean(t.resolved || res),
            ...(res && typeof res.resolvedAt === 'string'
              ? { resolvedAt: res.resolvedAt }
              : {}),
            threadId: tid,
          });
        }
        return items;
      }
    } catch {
      // Fall back to document records
    }
  }
  return readCommentsListFromDoc(doc);
}

function readSuggestionsList(
  editor: Editor | undefined,
  doc: DocumentValue,
  rev: string
): Array<
  Readonly<{
    authorId: string;
    changeId: string;
    reason?: string;
    revision: string;
    summary: string;
  }>
> {
  if (editor) {
    try {
      const plugin = editor.plugin({ key: 'authored' }) as {
        readonly api?: {
          readonly changes?: () => {
            readonly items?: ReadonlyArray<{
              readonly authorId?: string;
              readonly id?: string;
              readonly kind?: string;
              readonly text?: string;
            }>;
          };
        };
        readonly installed?: boolean;
      };
      const items = plugin?.installed
        ? plugin.api?.changes?.()?.items
        : undefined;
      if (Array.isArray(items)) {
        return items
          .filter(
            (
              item
            ): item is {
              readonly authorId?: string;
              readonly id: string;
              readonly kind?: string;
              readonly text?: string;
            } => typeof item?.id === 'string' && item.id.length > 0
          )
          .map((item) => ({
            authorId: item.authorId ?? 'anon',
            changeId: item.id,
            revision: rev,
            summary: `${item.kind ?? 'change'}${item.text ? `: ${item.text}` : ''}`,
          }));
      }
    } catch {
      // Fall back to document records
    }
  }
  const col = doc.records?.suggestions;
  if (!col || typeof col !== 'object') return [];
  const out: Array<{
    readonly authorId: string;
    readonly changeId: string;
    readonly reason?: string;
    readonly revision: string;
    readonly summary: string;
  }> = [];
  for (const [id, raw] of Object.entries(col)) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = raw as Record<string, unknown>;
    const kind = typeof rec.kind === 'string' ? rec.kind : 'change';
    const text = typeof rec.text === 'string' ? rec.text : '';
    out.push({
      authorId: typeof rec.authorId === 'string' ? rec.authorId : 'anon',
      changeId: typeof rec.id === 'string' ? rec.id : id,
      revision: rev,
      summary: `${kind}${text ? `: ${text}` : ''}`,
    });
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
    const t = raw as Record<string, unknown>;
    if (typeof t.id !== 'string') continue;
    const tid = t.id;
    const rawMsgs = Array.isArray(t.messages)
      ? (t.messages as ReadonlyArray<Record<string, unknown>>)
      : [];
    const fallbackAuthor = typeof t.authorId === 'string' ? t.authorId : 'anon';
    const fallbackCreated = typeof t.createdAt === 'string' ? t.createdAt : '';
    const messages: EditorCommentEntry[] = rawMsgs.map((m, idx) => ({
      authorId: typeof m.userId === 'string' ? m.userId : fallbackAuthor,
      body:
        typeof m.body === 'string'
          ? m.body
          : Array.isArray(m.body)
            ? getPlainText(m.body as readonly Descendant[])
            : '',
      createdAt:
        typeof m.createdAt === 'string' ? m.createdAt : fallbackCreated,
      ...(typeof m.editedAt === 'string' ? { editedAt: m.editedAt } : {}),
      id: typeof m.id === 'string' ? m.id : `${tid}-msg-${idx}`,
    }));
    const target = t.target as Record<string, unknown> | undefined;
    const anchor = anchors[tid];
    const res = t.resolution as Record<string, unknown> | null | undefined;
    const quote =
      typeof t.excerpt === 'string' && t.excerpt
        ? t.excerpt
        : anchor?.quote?.exact;
    items.push({
      attached: Boolean(anchor || target?.type === 'change'),
      ...(target?.type === 'change' && typeof target.id === 'string'
        ? { changeId: target.id, changeStatus: 'pending' as const }
        : {}),
      ...(anchor?.start?.elementId
        ? { elementId: anchor.start.elementId }
        : {}),
      messages,
      ...(quote ? { quote } : {}),
      resolved: Boolean(t.resolved || res),
      ...(res && typeof res.resolvedAt === 'string'
        ? { resolvedAt: res.resolvedAt }
        : {}),
      threadId: tid,
    });
  }
  return items;
}

const DEFAULT_INK_MAX_SIDE = 1600;
const MIN_INK_MAX_SIDE = 64;
const MAX_INK_MAX_SIDE = 4096;
const MAX_INK_PASSAGES = 16;

interface InkImagesApiLike {
  readonly images?: (
    passages: readonly InkPassage[],
    options: Readonly<{ maxSide: number; priorMarkIds?: readonly string[] }>
  ) => Promise<ReadonlyArray<EditorInkPassageImage | null>>;
}

interface PreparedInkRead {
  readonly capped: ReadonlyArray<
    Readonly<{
      node: ElementNode;
      passage: InkPassage;
      priorMarkIds: readonly string[];
      revision: string;
      suggestions: readonly InkPassageSvgSuggestion[];
    }>
  >;
  readonly includeImages: boolean;
  readonly maxSide: number;
  readonly more: number;
  readonly priorMarkIds: readonly string[];
  readonly truncated: boolean;
}

function resolveVisibleInkBlock(
  editor: Editor,
  entries: readonly ProjectedBlockEntry[],
  lens: AIVisibilityLens | undefined,
  blockId: string
): Readonly<{ blockId: string; node: ElementNode; path: Path }> | null {
  const projectedEntry = entries.find((e) => e.blockId === blockId);
  if (projectedEntry && isElementNode(projectedEntry.projectedNode)) {
    return {
      blockId,
      node: projectedEntry.projectedNode,
      path:
        projectedEntry.rawIndex >= 0
          ? [projectedEntry.rawIndex]
          : [projectedEntry.projectedIndex],
    };
  }
  const byId = editor.read.nodes.byId?.(blockId);
  if (!byId || !isElementNode(byId.node)) return null;
  if (isCustomLens(lens)) {
    const topIdx = byId.path[0];
    if (
      typeof topIdx !== 'number' ||
      !entries.some((e) => e.rawIndex === topIdx)
    ) {
      return null;
    }
  }
  return {
    blockId,
    node: byId.node,
    path: byId.path,
  };
}

function inspectInkMarkVisibleBlocks(
  editor: Editor,
  entries: readonly ProjectedBlockEntry[],
  lens: AIVisibilityLens | undefined,
  mark: InkMark
): ReadonlyArray<
  Readonly<{ blockId: string; node: ElementNode; path: Path }>
> | null {
  const ink = editor.plugin(INK_PLUGIN_HANDLE);
  if (mark.blocks.length === 0) return null;
  const resolved: Array<
    Readonly<{ blockId: string; node: ElementNode; path: Path }>
  > = [];
  const seenBlocks = new Set<string>();
  for (const block of mark.blocks) {
    const saved = ink.read.copy(block.copy);
    if (!saved) return null;
    const hit = resolveVisibleInkBlock(editor, entries, lens, saved.block);
    if (!hit) return null;
    if (!seenBlocks.has(saved.block)) {
      seenBlocks.add(saved.block);
      resolved.push(hit);
    }
  }
  return resolved;
}

function extractInkPassageSuggestions(
  editor: Editor,
  blockNode: ElementNode,
  passage: InkPassage
): readonly InkPassageSvgSuggestion[] {
  const authored = editor.plugin(AuthoredPlugin);
  if (!authored.installed) return [];
  const passageStart = passage.start;
  const passageEnd = passage.start + passage.text.length;
  const raw: Array<{ end: number; kind: 'delete' | 'insert'; start: number }> =
    [];
  let offset = 0;

  const pushSuggestion = (
    start: number,
    end: number,
    kind: 'delete' | 'insert'
  ) => {
    const lo = Math.max(start, passageStart);
    const hi = Math.min(end, passageEnd);
    if (hi <= lo) return;
    const prev = raw.at(-1);
    if (prev && prev.kind === kind && prev.end === lo) {
      prev.end = hi;
    } else {
      raw.push({ end: hi, kind, start: lo });
    }
  };

  const reviewKindOf = (node: unknown): 'delete' | 'insert' | null => {
    const review = authored.api.reviewOf(node);
    let kind: 'delete' | 'insert' | null = null;
    for (const mark of review.marks) {
      if (mark.kind === 'delete') return 'delete';
      if (mark.kind === 'insert') kind = 'insert';
    }
    return kind;
  };

  const mergeKind = (
    inherited: 'delete' | 'insert' | null,
    own: 'delete' | 'insert' | null
  ): 'delete' | 'insert' | null => {
    if (inherited === 'delete' || own === 'delete') return 'delete';
    if (inherited === 'insert' || own === 'insert') return 'insert';
    return null;
  };

  const walk = (
    node: Descendant,
    inheritedKind: 'delete' | 'insert' | null
  ) => {
    const effectiveKind = mergeKind(inheritedKind, reviewKindOf(node));
    if (isTextNode(node)) {
      const len = node.text.length;
      if (len > 0) {
        if (effectiveKind) pushSuggestion(offset, offset + len, effectiveKind);
        offset += len;
      }
      return;
    }
    if (!isElementNode(node)) return;
    for (const child of node.children) {
      if (
        isElementNode(child) &&
        editor.kit.schema.isInline(child.type) &&
        editor.kit.schema.isVoid(child.type)
      ) {
        const voidKind = mergeKind(effectiveKind, reviewKindOf(child));
        if (voidKind) pushSuggestion(offset, offset + 1, voidKind);
        offset += 1;
      } else {
        walk(child, effectiveKind);
      }
    }
  };

  walk(blockNode, null);
  return Object.freeze(raw.map((item) => Object.freeze(item)));
}

function prepareReadInkForEditor(
  editor: Editor,
  input: Readonly<Record<string, unknown>>,
  ctx: Readonly<{
    entries: readonly ProjectedBlockEntry[];
    lens?: AIVisibilityLens;
    rev: string;
  }>
): EditorToolErrorResult | PreparedInkRead {
  const { entries, lens, rev } = ctx;
  const ink = editor.plugin(INK_PLUGIN_HANDLE);
  if (!ink.installed) {
    return makeToolError(
      'denied',
      rev,
      'BaseInkPlugin is required to read handwritten ink.'
    );
  }

  const roundId = typeof input.roundId === 'string' ? input.roundId : undefined;
  const authorFilter =
    typeof input.author === 'string' ? input.author : undefined;
  const includePrior = input.includePrior === true;

  let requestedIds: string[];
  if (roundId !== undefined) {
    const round = ink.read.round(roundId);
    if (!round) {
      return makeToolError(
        'not_found',
        rev,
        `Ink round "${roundId}" was not found.`
      );
    }
    if (Array.isArray(input.markIds)) {
      const roundSet = new Set(round.markIds);
      requestedIds = [
        ...new Set(
          input.markIds.filter((v): v is string => typeof v === 'string')
        ),
      ].filter((id) => roundSet.has(id));
    } else {
      requestedIds = [...round.markIds];
    }
  } else if (Array.isArray(input.markIds)) {
    requestedIds = [
      ...new Set(
        input.markIds.filter((v): v is string => typeof v === 'string')
      ),
    ];
  } else {
    requestedIds = ink.read.shownMarks().map((mark) => mark.id);
  }

  const activeMarkIds: string[] = [];
  const activeMarkIdSet = new Set<string>();
  const activeBlockIds = new Set<string>();
  for (const markId of requestedIds) {
    const mark = ink.read.mark(markId);
    if (!mark) continue;
    if (authorFilter !== undefined && mark.author !== authorFilter) continue;
    const inspected = inspectInkMarkVisibleBlocks(editor, entries, lens, mark);
    if (!inspected) continue;
    activeMarkIds.push(mark.id);
    activeMarkIdSet.add(mark.id);
    for (const block of inspected) {
      activeBlockIds.add(block.blockId);
    }
  }

  const priorMarkIds: string[] = [];
  const priorMarkIdSet = new Set<string>();
  if (includePrior && activeBlockIds.size > 0) {
    for (const mark of ink.read.marks()) {
      if (activeMarkIdSet.has(mark.id)) continue;
      if (ink.read.digitized(mark.id) === undefined) continue;
      if (authorFilter !== undefined && mark.author !== authorFilter) continue;
      const inspected = inspectInkMarkVisibleBlocks(
        editor,
        entries,
        lens,
        mark
      );
      if (!inspected) continue;
      if (!inspected.some((item) => activeBlockIds.has(item.blockId))) continue;
      priorMarkIds.push(mark.id);
      priorMarkIdSet.add(mark.id);
    }
  }

  const passageInputIds =
    priorMarkIds.length > 0
      ? [...activeMarkIds, ...priorMarkIds]
      : activeMarkIds;
  const rawPassages =
    activeMarkIds.length > 0 ? ink.read.passages(passageInputIds) : [];
  const visiblePassages: Array<
    Readonly<{
      node: ElementNode;
      passage: InkPassage;
      passagePriorMarkIds: readonly string[];
      revision: string;
    }>
  > = [];
  for (const passage of rawPassages) {
    if (!passage.marks.some((mark) => activeMarkIdSet.has(mark.id))) continue;
    const hit = resolveVisibleInkBlock(editor, entries, lens, passage.block);
    if (!hit) continue;
    const passagePriorMarkIds =
      priorMarkIdSet.size > 0
        ? passage.marks
            .map((mark) => mark.id)
            .filter((id) => priorMarkIdSet.has(id))
        : [];
    visiblePassages.push({
      node: hit.node,
      passage,
      passagePriorMarkIds,
      revision: rev,
    });
  }

  const truncated = visiblePassages.length > MAX_INK_PASSAGES;
  const cappedRaw = truncated
    ? visiblePassages.slice(0, MAX_INK_PASSAGES)
    : visiblePassages;
  const includeImages = input.includeImages !== false;
  const maxSide =
    typeof input.maxSide === 'number' && Number.isFinite(input.maxSide)
      ? Math.min(MAX_INK_MAX_SIDE, Math.max(MIN_INK_MAX_SIDE, input.maxSide))
      : DEFAULT_INK_MAX_SIDE;

  const capped = cappedRaw.map((item) => ({
    node: item.node,
    passage: item.passage,
    priorMarkIds: item.passagePriorMarkIds,
    revision: item.revision,
    suggestions: extractInkPassageSuggestions(editor, item.node, item.passage),
  }));

  return {
    capped,
    includeImages,
    maxSide,
    more: Math.max(0, visiblePassages.length - capped.length),
    priorMarkIds,
    truncated,
  };
}

function finalizeReadInkForEditor(
  editor: Editor,
  prepared: PreparedInkRead,
  ctx: Readonly<{
    entries: readonly ProjectedBlockEntry[];
    lens?: AIVisibilityLens;
    postRev: string;
    preRev: string;
  }>,
  renderedImages?: ReadonlyArray<EditorInkPassageImage | null>
): EditorReadInkResult {
  const { entries, lens, postRev, preRev } = ctx;
  const ink = editor.plugin(INK_PLUGIN_HANDLE);
  const passages: EditorInkPassage[] = prepared.capped.map((item, index) => {
    const image = renderedImages ? (renderedImages[index] ?? null) : undefined;
    const svg =
      image === null || image === undefined
        ? (
            ink.read as {
              readonly renderPassageSvg?: (
                passage: InkPassage,
                options?: Readonly<{
                  maxSide?: number;
                  priorMarkIds?: readonly string[];
                  suggestions?: readonly InkPassageSvgSuggestion[];
                }>
              ) => EditorInkPassage['svg'];
            }
          ).renderPassageSvg?.(item.passage, {
            maxSide: prepared.maxSide,
            ...(item.priorMarkIds.length > 0
              ? { priorMarkIds: item.priorMarkIds }
              : {}),
            ...(item.suggestions.length > 0
              ? { suggestions: item.suggestions }
              : {}),
          })
        : undefined;
    return Object.freeze({
      blockId: item.passage.block,
      clusters: item.passage.clusters,
      copy: item.passage.copy,
      ...(image !== undefined ? { image } : {}),
      marks: item.passage.marks,
      ...(item.priorMarkIds.length > 0
        ? { priorMarkIds: Object.freeze(item.priorMarkIds) }
        : {}),
      revision: item.revision,
      start: item.passage.start,
      ...(item.suggestions.length > 0
        ? {
            suggestions: item.suggestions,
          }
        : {}),
      ...(svg !== undefined ? { svg } : {}),
      text: item.passage.text,
      words: item.passage.words,
    });
  });

  const blockRevisions: Record<string, string> = {};
  for (const passage of passages) {
    blockRevisions[passage.blockId] = passage.revision;
    for (const entry of passage.marks) {
      const mark = ink.read.mark(entry.id);
      if (!mark) continue;
      const inspected = inspectInkMarkVisibleBlocks(
        editor,
        entries,
        lens,
        mark
      );
      if (!inspected) continue;
      for (const block of inspected) {
        if (!Object.hasOwn(blockRevisions, block.blockId)) {
          blockRevisions[block.blockId] = preRev;
        }
      }
    }
  }

  return Object.freeze({
    blockRevisions: Object.freeze(blockRevisions),
    code: 'ok',
    kind: 'ink',
    more: prepared.more,
    ok: true,
    passages: Object.freeze(passages),
    postRevision: postRev,
    preRevision: preRev,
    truncated: prepared.truncated,
  });
}

function runReadInkSyncForEditor(
  editor: Editor,
  input: Readonly<Record<string, unknown>>,
  ctx: Readonly<{
    entries: readonly ProjectedBlockEntry[];
    lens?: AIVisibilityLens;
    rev: string;
  }>
): EditorReadInkResult {
  const prepared = prepareReadInkForEditor(editor, input, ctx);
  if ('ok' in prepared) return prepared;
  return finalizeReadInkForEditor(editor, prepared, {
    entries: ctx.entries,
    lens: ctx.lens,
    postRev: readEditorRevision(editor),
    preRev: ctx.rev,
  });
}

async function runReadInkAsyncForEditor(
  editor: Editor,
  input: Readonly<Record<string, unknown>>,
  ctx: Readonly<{
    entries: readonly ProjectedBlockEntry[];
    lens?: AIVisibilityLens;
    rev: string;
    signal?: AbortSignal;
  }>
): Promise<EditorReadInkResult> {
  const prepared = prepareReadInkForEditor(editor, input, ctx);
  if ('ok' in prepared) return prepared;

  let renderedImages: ReadonlyArray<EditorInkPassageImage | null> | undefined;
  if (prepared.includeImages && prepared.capped.length > 0) {
    const ink = editor.plugin(INK_PLUGIN_HANDLE);
    const imagesApi = (ink.api as InkImagesApiLike | undefined)?.images;
    if (typeof imagesApi === 'function') {
      renderedImages = await imagesApi(
        prepared.capped.map((item) => item.passage),
        {
          maxSide: prepared.maxSide,
          ...(prepared.priorMarkIds.length > 0
            ? { priorMarkIds: prepared.priorMarkIds }
            : {}),
        }
      );
      if (ctx.signal?.aborted) {
        return makeToolError('aborted', ctx.rev, 'Tool execution aborted');
      }
    }
  }

  return finalizeReadInkForEditor(
    editor,
    prepared,
    {
      entries: ctx.entries,
      lens: ctx.lens,
      postRev: readEditorRevision(editor),
      preRev: ctx.rev,
    },
    renderedImages
  );
}

function readInkPassagesFromDoc(doc: DocumentValue, rev: string) {
  const passages: EditorInkPassage[] = [];
  const blockRevisions: Record<string, string> = {};
  const records = doc.records ?? {};
  const inkCol = (records.ink ?? records.ink_strokes ?? {}) as Record<
    string,
    unknown
  >;
  const marksByBlock = new Map<string, InkPassageMark[]>();
  const pushPassage = (
    blockId: string,
    text: string,
    marks: InkPassageMark[]
  ) => {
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
  };
  for (const [id, entry] of Object.entries(inkCol)) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const blockId =
      typeof rec.blockId === 'string'
        ? rec.blockId
        : typeof rec.targetId === 'string'
          ? rec.targetId
          : 'block-0';
    const list = marksByBlock.get(blockId) ?? [];
    list.push({
      ...rec,
      id: typeof rec.id === 'string' ? rec.id : id,
    } as unknown as InkPassageMark);
    marksByBlock.set(blockId, list);
  }
  for (let i = 0; i < doc.children.length; i += 1) {
    const child = doc.children[i];
    const blockId = getBlockIdAt(child, i);
    const rawStrokes =
      isElementNode(child) && Array.isArray((child as any).strokes)
        ? ((child as any).strokes as ReadonlyArray<Record<string, unknown>>)
        : null;
    const isInkBlock =
      isElementNode(child) &&
      (child.type === 'ink' ||
        child.type === 'ink_canvas' ||
        rawStrokes !== null);
    const recMarks = marksByBlock.get(blockId) ?? [];
    if (!isInkBlock && recMarks.length === 0) continue;
    const blockStrokes = (rawStrokes ?? []).map(
      (s, idx) =>
        ({
          ...s,
          id: typeof s.id === 'string' ? s.id : `${blockId}-stroke-${idx}`,
        }) as unknown as InkPassageMark
    );
    pushPassage(blockId, getPlainText([child]), [...blockStrokes, ...recMarks]);
  }
  for (const [blockId, marks] of marksByBlock) {
    if (!Object.hasOwn(blockRevisions, blockId)) {
      pushPassage(blockId, '', marks);
    }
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
  const elements: ElementNode[] = [];
  for (const node of deserializeMarkdown(markdown)) {
    if (isElementNode(node)) elements.push(cloneValue(node));
    else if (isTextNode(node)) {
      elements.push({ children: [cloneValue(node)], type: 'paragraph' });
    }
  }
  if (elements.length === 0) {
    elements.push({ children: [{ text: markdown }], type: 'paragraph' });
  }
  if (preserveId) elements[0] = { ...elements[0], id: preserveId };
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
  return (
    (rawLeafPathsByRef &&
      walkOrigin(leaf, (cur) => rawLeafPathsByRef.get(cur))) ??
    fallbackPath
  );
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

function isEntryLensRedacted(
  entry: ProjectedBlockEntry,
  expectedAuthoredByRawIndex: ReadonlyMap<number, Descendant> | null
): boolean {
  const projectedPlain = collectPlainTextLeafSegments(entry.projectedNode, [
    entry.rawIndex,
  ]).text;
  const expectedNode =
    expectedAuthoredByRawIndex?.get(entry.rawIndex) ?? entry.rawNode;
  return (
    projectedPlain !==
    collectPlainTextLeafSegments(expectedNode, [entry.rawIndex]).text
  );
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

const AI_REMOTE_MEDIA_URL_RE = /^(?:https?:|\/\/|\\\\)/iu;
const AI_MD_IMAGE_URL_RE = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?/gu;
const AI_HTML_MEDIA_SRC_RE =
  /<(?:img|video|audio|iframe|source)\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/giu;
const AI_HTML_OBJECT_DATA_RE =
  /<object\b[^>]*?\bdata\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/giu;
const AI_MEDIA_ELEMENT_TYPES = new Set([
  'audio',
  'embed',
  'file',
  'iframe',
  'image',
  'img',
  'mediaEmbed',
  'media_embed',
  'source',
  'video',
]);

function extractMediaUrlsFromText(text: string): string[] {
  const urls: string[] = [];
  for (const re of [
    AI_MD_IMAGE_URL_RE,
    AI_HTML_MEDIA_SRC_RE,
    AI_HTML_OBJECT_DATA_RE,
  ]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const candidate = (m[1] ?? m[2] ?? m[3] ?? '').trim();
      if (candidate.length > 0) urls.push(candidate);
    }
  }
  return urls;
}

const DEEP_MEDIA_PROP_KEYS = new Set([
  'avatarUrl',
  'backgroundImage',
  'iconUrl',
  'imageUrl',
  'mediaUrl',
  'poster',
  'src',
  'thumbnailUrl',
]);

function collectMediaUrlsFromBuiltNodes(
  nodes: readonly Descendant[]
): string[] {
  const urls: string[] = [];
  const seen = new Set<unknown>();
  const scanValue = (val: unknown, parentType?: string): void => {
    if (!val || typeof val !== 'object' || seen.has(val)) return;
    seen.add(val);
    if (Array.isArray(val)) {
      for (const item of val) scanValue(item, parentType);
      return;
    }
    const rec = val as Record<string, unknown>;
    const curType =
      typeof rec.type === 'string' ? rec.type.toLowerCase() : parentType;
    const isMediaObj =
      curType !== undefined &&
      (AI_MEDIA_ELEMENT_TYPES.has(curType) ||
        curType === 'image' ||
        curType === 'img' ||
        curType === 'video' ||
        curType === 'audio' ||
        curType === 'media');
    for (const [k, v] of Object.entries(rec)) {
      if (k === 'href') continue;
      if (typeof v === 'string' && v.trim().length > 0) {
        if (DEEP_MEDIA_PROP_KEYS.has(k) || (k === 'url' && isMediaObj)) {
          urls.push(v.trim());
        }
      } else if (v && typeof v === 'object') {
        scanValue(v, curType);
      }
    }
  };
  for (const node of nodes) {
    scanValue(node);
  }
  return urls;
}

function findDisallowedRemoteMediaUrl(
  urls: readonly string[],
  allowRemoteMediaUrl: (url: string) => boolean
): string | null {
  for (const raw of urls) {
    const trimmed = raw.trim();
    if (!AI_REMOTE_MEDIA_URL_RE.test(trimmed)) continue;
    if (!allowRemoteMediaUrl(trimmed)) return trimmed;
  }
  return null;
}

interface ValidatedEditorEdit {
  readonly block: Descendant;
  readonly blockId: string;
  readonly builtBlock?: ElementNode;
  readonly edit: EditorEditItem;
  readonly matchOffset?: number;
  readonly patchProps?: Readonly<Record<string, unknown>>;
  readonly rawIndex: number;
}

function createSnapshotEditorRead(doc: DocumentValue): Editor['read'] {
  const meta = doc.meta ?? {};
  const records = doc.records ?? {};
  const roots = doc.roots ?? {};
  const no = () => false;
  const nil = () => null;
  const children = (root?: string) =>
    readRootNodesSafe(doc, normalizeRoot(root));
  const node = (at: Path, root?: string) =>
    getNodeAtDoc(doc, at, normalizeRoot(root));
  const entriesList = (opts?: {
    readonly match?: (n: Descendant, p: Path) => boolean;
    readonly reverse?: boolean;
    readonly root?: string;
  }) => {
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
    return opts?.reverse ? out.reverse() : out;
  };
  const blocks = (opts?: any) =>
    entriesList({ root: opts?.root }).filter(
      (e): e is readonly [ElementNode, Path] =>
        isElementNode(e[0]) && (!opts?.match || opts.match(e[0], e[1]))
    );
  const textString = (at?: Path | Selection, root?: string) => {
    const hit = Array.isArray(at) ? node(at, root) : null;
    return getPlainText(hit ? [hit] : children(root));
  };
  const resolveCol = (c: any) => {
    const k = typeof c === 'string' ? c : String(c?.key ?? c?.name ?? '');
    return isSafeObjectKey(k) && Object.hasOwn(records, k)
      ? records[k]
      : undefined;
  };
  const readRecord = (c: any, id?: string) => {
    const col = resolveCol(c);
    return id === undefined
      ? col
      : isSafeObjectKey(id) && col && Object.hasOwn(col, id)
        ? col[id]
        : undefined;
  };
  const read = Object.assign(<T>(fn: (s: Editor['read']) => T): T => fn(read), {
    blockAt: (i: number, root?: string) => children(root)[i] ?? null,
    blockCount: (root?: string) => children(root).length,
    children,
    meta: () => meta,
    node,
    nodes: Object.assign((opts?: any) => entriesList(opts)[Symbol.iterator](), {
      blocks,
      byId: (id?: string, root?: string) => {
        const hit = id
          ? blocks({ root }).find(([n]) => n.id === id)
          : undefined;
        return hit ? { node: hit[0], path: hit[1], root } : undefined;
      },
      get: (at?: Path | Descendant, opts?: any) => {
        const r = typeof opts === 'string' ? opts : opts?.root;
        if (Array.isArray(at)) {
          const hit = node(at, r);
          return hit ? ([hit, at] as const) : undefined;
        }
        return entriesList({ root: r }).find(([n]) => n === at);
      },
      string: textString,
      toArray: entriesList,
    }),
    readOnly: no,
    record: readRecord,
    records: Object.assign(() => records, {
      entries: (c: any) => Object.entries(resolveCol(c) ?? {}),
      get: readRecord,
      list: (c: any) => Object.values(resolveCol(c) ?? {}),
    }),
    root: (name: string) =>
      name === 'main'
        ? doc.children
        : isSafeObjectKey(name) && Object.hasOwn(roots, name)
          ? roots[name]
          : undefined,
    selection: nil,
    text: { string: textString },
    value: () => doc,
    view: {
      children: doc.children,
      isFocused: no,
      isReadOnly: no,
      isViewing: no,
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
  const optRoot = (root?: string) => (root !== undefined ? { root } : {});
  const pushText = (
    path: Path,
    offset: number,
    insert: string,
    removed: string,
    root?: string
  ) =>
    push({
      insert,
      kind: 'spliceText',
      offset,
      path,
      removed,
      ...optRoot(root),
    });
  const pushChildren = (
    path: Path,
    index: number,
    insert: readonly Descendant[],
    removed: readonly Descendant[],
    root?: string
  ) =>
    push({
      index,
      insert,
      kind: 'spliceChildren',
      path,
      removed,
      ...optRoot(root),
    });
  const tx = {
    deleteText: (path: Path, offset: number, length: number, root?: string) => {
      if (length <= 0) return;
      const leaf = getNodeAtDoc(curDoc, path, root);
      const removed =
        leaf && isTextNode(leaf)
          ? leaf.text.slice(offset, offset + length)
          : '';
      if (removed) pushText(path, offset, '', removed, root);
    },
    insertNodes: (
      path: Path,
      index: number,
      nodes: readonly Descendant[],
      root?: string
    ) => {
      if (nodes.length > 0) {
        pushChildren(path, index, cloneValue(nodes), [], root);
      }
    },
    insertText: (path: Path, offset: number, text: string, root?: string) => {
      if (text) pushText(path, offset, text, '', root);
    },
    removeNodes: (path: Path, index: number, count: number, root?: string) => {
      if (count <= 0) return;
      const parent = path.length > 0 ? getNodeAtDoc(curDoc, path, root) : null;
      const list =
        path.length === 0
          ? readRootNodesSafe(curDoc, root)
          : parent && isElementNode(parent)
            ? parent.children
            : [];
      const removed = cloneValue(list.slice(index, index + count));
      if (removed.length > 0) pushChildren(path, index, [], removed, root);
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
    get steps() {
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
      const directReplace = (start: number, end: number, text: string) =>
        applyDirectReplaceTextRange(
          tx,
          curBlock,
          curIdx,
          start,
          end,
          text,
          rawLeafPathsByRef
        );
      const pushDeleteAllSegments = () => {
        for (const seg of segments) {
          if (seg.node.text.length > 0) {
            pushSuggestion('delete', seg.path, 0, seg.node.text);
          }
        }
      };

      if (edit.mode === 'delete') {
        if (useSuggestingTextOps) {
          if (flatText.length > 0) directReplace(0, flatText.length, '');
        } else {
          pushDeleteAllSegments();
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
            directReplace(pos, endPos, edit.newText);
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

      if (item.builtBlock) {
        const mode = edit.mode ?? 'replace';
        if (mode === 'insert_before') {
          tx.insertNodes([], curIdx, [item.builtBlock]);
          shiftAfterSplice(itemIdx, curIdx, 1);
          onAffected(getNonEmptyId(item.builtBlock) ?? item.blockId);
        } else if (mode === 'insert_after') {
          tx.insertNodes([], curIdx + 1, [item.builtBlock]);
          shiftAfterSplice(itemIdx, curIdx + 1, 1);
          onAffected(getNonEmptyId(item.builtBlock) ?? item.blockId);
        } else if (
          item.patchProps &&
          isElementNode(curRawBlock) &&
          curRawBlock.type === item.builtBlock.type
        ) {
          tx.setNodeProps([curIdx], item.patchProps);
          onAffected(item.blockId);
        } else {
          tx.removeNodes([], curIdx, 1);
          tx.insertNodes([], curIdx, [item.builtBlock]);
          onAffected(item.blockId);
        }
        continue;
      }

      const nextText =
        'markdown' in edit && typeof edit.markdown === 'string'
          ? getPlainText(parseMarkdownToBlocks(edit.markdown))
          : '';
      const isReplace = !edit.mode || edit.mode === 'replace';
      const insPath =
        edit.mode === 'insert_before' ? firstLeafPath : lastLeafPath;
      const insOff = edit.mode === 'insert_before' ? 0 : lastLeafLen;
      if (useSuggestingTextOps) {
        if (isReplace) directReplace(0, flatText.length, nextText);
        else if (nextText.length > 0) tx.insertText(insPath, insOff, nextText);
      } else {
        if (isReplace && flatText.length > 0) pushDeleteAllSegments();
        if (nextText.length > 0) {
          pushSuggestion('insert', insPath, insOff, nextText);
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
        onAffected(
          (item.builtBlock ? getNonEmptyId(item.builtBlock) : undefined) ??
            item.blockId
        );
      } else if (mode === 'insert_after') {
        tx.insertNodes([], curIdx + 1, nextNodes);
        shiftAfterSplice(itemIdx, curIdx + 1, nextNodes.length);
        onAffected(
          (item.builtBlock ? getNonEmptyId(item.builtBlock) : undefined) ??
            item.blockId
        );
      } else {
        tx.removeNodes([], curIdx, 1);
        tx.insertNodes([], curIdx, nextNodes);
        if (nextNodes.length !== 1) {
          shiftAfterSplice(itemIdx, curIdx + 1, nextNodes.length - 1);
        }
        onAffected(item.blockId);
      }
    }
  }
}

type EditExecutionTarget =
  | { readonly editor: Editor; readonly kind: 'editor' }
  | { readonly kind: 'snapshot'; readonly rawDoc: DocumentValue };

function extractAuthoredChangeIdFromNode(
  node: unknown,
  authorId: string
): string | undefined {
  if (!node || typeof node !== 'object') return undefined;
  const rec = node as Record<string, unknown>;
  const { authored } = rec;
  if (authored) {
    const list = Array.isArray(authored) ? authored : [authored];
    let fallback: string | undefined;
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const entry = item as Record<string, unknown>;
      const id =
        typeof entry.id === 'string'
          ? entry.id
          : typeof entry.change === 'string'
            ? entry.change
            : undefined;
      if (!id) continue;
      if (entry.authorId === authorId || entry.by === authorId) return id;
      fallback ??= id;
    }
    if (fallback) return fallback;
  }
  if (Array.isArray(rec.children)) {
    for (const child of rec.children) {
      const found = extractAuthoredChangeIdFromNode(child, authorId);
      if (found) return found;
    }
  }
  return undefined;
}

function extractCommittedSuggestionId(
  steps: readonly Step[],
  authorId: string
): string | undefined {
  let fallback: string | undefined;
  for (const step of steps) {
    if (step.kind === 'recordOp' && step.collection === 'suggestions') {
      const nextRec =
        step.next && typeof step.next === 'object'
          ? (step.next as { readonly authorId?: unknown })
          : undefined;
      if (nextRec?.authorId === authorId) return step.id;
      fallback ??= step.id;
      continue;
    }
    if (step.kind === 'setLeafMarks' && step.next) {
      const id = extractAuthoredChangeIdFromNode(step.next, authorId);
      if (id) return id;
      continue;
    }
    if (step.kind === 'setProps' && step.next) {
      const id = extractAuthoredChangeIdFromNode(step.next, authorId);
      if (id) return id;
      continue;
    }
    if (step.kind === 'spliceChildren' && Array.isArray(step.insert)) {
      for (const node of step.insert) {
        const id = extractAuthoredChangeIdFromNode(node, authorId);
        if (id) return id;
      }
    }
  }
  return fallback;
}

function checkBudgetAgainstSteps(
  budget: EditorAgentOptions['budget'],
  steps: readonly Step[],
  validated: readonly ValidatedEditorEdit[]
): Readonly<{ policyCode: string; reason: string }> | null {
  if (!budget || typeof budget !== 'object') return null;
  const b = budget as {
    readonly maxBlocks?: number;
    readonly maxBytes?: number;
    readonly maxDeletedBytes?: number;
    readonly maxInsertedBytes?: number;
    readonly maxOps?: number;
    readonly maxSteps?: number;
    readonly maxTouchedBlocks?: number;
  };
  const maxTouched = b.maxTouchedBlocks ?? b.maxBlocks;
  const touchedBlockIds = new Set(validated.map((v) => v.blockId));
  if (typeof maxTouched === 'number' && touchedBlockIds.size > maxTouched) {
    return {
      policyCode: 'budget-touchedBlocks',
      reason: `Mutation budget exceeded: ${touchedBlockIds.size} blocks > maxTouchedBlocks (${maxTouched})`,
    };
  }
  if (typeof b.maxSteps === 'number' && steps.length > b.maxSteps) {
    return {
      policyCode: 'budget-steps',
      reason: `Mutation budget exceeded: ${steps.length} steps > maxSteps (${b.maxSteps})`,
    };
  }
  if (typeof b.maxOps === 'number' && steps.length > b.maxOps) {
    return {
      policyCode: 'budget-ops',
      reason: `Mutation budget exceeded: ${steps.length} ops > maxOps (${b.maxOps})`,
    };
  }
  let insertedBytes = 0;
  let deletedBytes = 0;
  for (const step of steps) {
    if (step.kind === 'spliceText') {
      if (typeof step.insert === 'string') {
        insertedBytes += Buffer.byteLength(step.insert, 'utf-8');
      }
      if (typeof step.removed === 'string') {
        deletedBytes += Buffer.byteLength(step.removed, 'utf-8');
      }
    } else if (step.kind === 'spliceChildren') {
      if (Array.isArray(step.insert)) {
        insertedBytes += Buffer.byteLength(
          JSON.stringify(step.insert),
          'utf-8'
        );
      }
      if (Array.isArray(step.removed)) {
        deletedBytes += Buffer.byteLength(
          JSON.stringify(step.removed),
          'utf-8'
        );
      }
    } else if (step.kind === 'setProps') {
      insertedBytes += Buffer.byteLength(
        JSON.stringify(
          (step as { next?: unknown; props?: unknown }).props ??
            (step as { next?: unknown }).next ??
            {}
        ),
        'utf-8'
      );
    }
  }
  if (
    typeof b.maxBytes === 'number' &&
    insertedBytes + deletedBytes > b.maxBytes
  ) {
    return {
      policyCode: 'budget-bytes',
      reason: `Mutation budget exceeded: ${insertedBytes + deletedBytes} bytes > maxBytes (${b.maxBytes})`,
    };
  }
  if (
    typeof b.maxInsertedBytes === 'number' &&
    insertedBytes > b.maxInsertedBytes
  ) {
    return {
      policyCode: 'budget-insertedBytes',
      reason: `Mutation budget exceeded: ${insertedBytes} inserted bytes > maxInsertedBytes (${b.maxInsertedBytes})`,
    };
  }
  if (
    typeof b.maxDeletedBytes === 'number' &&
    deletedBytes > b.maxDeletedBytes
  ) {
    return {
      policyCode: 'budget-deletedBytes',
      reason: `Mutation budget exceeded: ${deletedBytes} deleted bytes > maxDeletedBytes (${b.maxDeletedBytes})`,
    };
  }
  return null;
}

function applyEdits(
  target: EditExecutionTarget,
  input: Readonly<Record<string, unknown>>,
  cfg: Readonly<{
    access: EditorAgentAccess;
    allowRemoteMediaUrl?: (url: string) => boolean;
    authorId: string;
    blocks?: Readonly<Record<string, EditorBlockToolAdapter>>;
    budget?: EditorAgentOptions['budget'];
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

  const parsedEdits = parseEditorEdits(extractRawEditList(input), { blocks });
  if (!parsedEdits.ok || parsedEdits.edits.length === 0) {
    return fail(
      'invalid',
      parsedEdits.ok ? 'No edits provided' : parsedEdits.errors.join('; ')
    );
  }

  if (
    access !== 'edit' &&
    (input.delivery === 'direct' || input.mode === 'direct')
  ) {
    return fail('denied', 'Direct edits require edit access');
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
  const useSuggestingTextOps =
    delivery === 'suggest' &&
    (isSuggestingMode || Boolean(authoredPort?.withViewAuthored));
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
      if ('block' in edit && edit.block && editor) {
        const nestedById = editor.read.nodes.byId?.(edit.blockId);
        if (
          nestedById &&
          isElementNode(nestedById.node) &&
          (nestedById.node.type === 'tableCell' ||
            nestedById.node.type === 'tableHeader' ||
            nestedById.node.type === 'td' ||
            nestedById.node.type === 'th')
        ) {
          return fail(
            'invalid',
            `Cannot apply structured block edit to table cell "${edit.blockId}"`
          );
        }
      }
      return fail('not_found', `Block "${edit.blockId}" not found`);
    }
    const { rawIndex, rawNode, projectedNode } = entry;
    const expectedBlockRev = computeBlockRevisionForNode(
      projectedNode,
      rev,
      blocks,
      getAdapterRead
    );
    if (
      typeof edit.expectedRevision === 'string' &&
      edit.expectedRevision.length > 0 &&
      edit.expectedRevision !== expectedBlockRev
    ) {
      return fail(
        'stale',
        `Revision mismatch for block "${edit.blockId}": expected ${edit.expectedRevision}, got ${expectedBlockRev}`
      );
    }
    const isLocked = editor
      ? isPathLockedOnEditor(editor, [rawIndex])
      : hasLockedDescendant(rawNode);
    if (isLocked) return fail('locked', `Block "${edit.blockId}" is locked`);

    const projectedPlain = collectPlainTextLeafSegments(projectedNode, [
      rawIndex,
    ]).text;
    const isRedacted =
      projectedPlain !==
      collectPlainTextLeafSegments(
        expectedAuthoredByRawIndex?.get(rawIndex) ?? rawNode,
        [rawIndex]
      ).text;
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
      if (isRedacted) {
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
      isRedacted
    ) {
      return fail(
        'denied',
        `Block "${edit.blockId}" contains lens-redacted content that cannot be replaced or deleted`
      );
    }

    let builtBlock: ElementNode | undefined;
    let patchProps: Record<string, unknown> | undefined;
    const allowRemoteMedia = cfg.allowRemoteMediaUrl ?? (() => false);
    if ('block' in edit && edit.block) {
      const adapter = blocks?.[edit.block.type];
      if (!adapter) {
        return fail('invalid', `Unknown block tool type "${edit.block.type}"`);
      }
      let deniedByMediaPolicy = false;
      const trackedAllowRemoteMedia = (url: string): boolean => {
        const ok = allowRemoteMedia(url);
        if (!ok) deniedByMediaPolicy = true;
        return ok;
      };
      const mode = edit.mode ?? 'replace';
      const patch =
        mode === 'replace' &&
        isElementNode(rawNode) &&
        rawNode.type === edit.block.type &&
        typeof adapter.patch === 'function'
          ? adapter.patch
          : null;
      const isSameTypeReplace = patch !== null;
      const rawBuilt =
        patch && isElementNode(rawNode)
          ? patch(rawNode, edit.block.input, {
              allowRemoteMediaUrl: trackedAllowRemoteMedia,
              read: getAdapterRead(),
            })
          : adapter.build(edit.block.input, {
              allowRemoteMediaUrl: trackedAllowRemoteMedia,
              read: getAdapterRead(),
            });
      if (!rawBuilt) {
        if (deniedByMediaPolicy) {
          return fail(
            'denied',
            `Remote media URL denied by allowRemoteMediaUrl for "${edit.block.type}"`
          );
        }
        return fail(
          'invalid',
          `Block adapter "${edit.block.type}" returned null`
        );
      }
      const sanitizedProps: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(rawBuilt)) {
        if (RESERVED_STRUCTURED_BLOCK_KEYS.has(key)) continue;
        sanitizedProps[key] = val;
      }
      if (isSameTypeReplace && isElementNode(rawNode)) {
        patchProps = sanitizedProps;
        builtBlock = {
          ...rawNode,
          ...sanitizedProps,
          type: edit.block.type,
        };
      } else {
        const preserveId =
          mode === 'replace'
            ? getNonEmptyId(rawNode)
            : `blk-${randomUint32().toString(36)}-${Date.now().toString(36)}`;
        builtBlock = {
          ...sanitizedProps,
          children: [{ text: '' }],
          ...(preserveId ? { id: preserveId } : {}),
          type: edit.block.type,
        };
      }
    }

    if (builtBlock) {
      const blockedBuiltUrl = findDisallowedRemoteMediaUrl(
        collectMediaUrlsFromBuiltNodes([builtBlock]),
        allowRemoteMedia
      );
      if (blockedBuiltUrl !== null) {
        return fail(
          'denied',
          `Remote media URL "${blockedBuiltUrl}" is not permitted by allowRemoteMediaUrl`
        );
      }
    }
    const textToInspect =
      'markdown' in edit && typeof edit.markdown === 'string'
        ? edit.markdown
        : 'newText' in edit && typeof edit.newText === 'string'
          ? edit.newText
          : null;
    if (textToInspect !== null) {
      const blockedUrl = findDisallowedRemoteMediaUrl(
        extractMediaUrlsFromText(textToInspect),
        allowRemoteMedia
      );
      if (blockedUrl !== null) {
        return fail(
          'denied',
          `Remote media URL "${blockedUrl}" is not permitted by allowRemoteMediaUrl`
        );
      }
    }

    validated.push({
      ...(builtBlock ? { builtBlock } : {}),
      ...(patchProps ? { patchProps } : {}),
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
    return {
      receipt: makeWriteReceipt(
        affectedBlockIds,
        rev,
        rev,
        delivery,
        firstChangeId
      ),
      steps,
    };
  }

  if (cfg.budget) {
    const drySteps = recordSnapshotSteps(cloneValue(sessionRawDoc), (tx) => {
      executeValidatedEditsOnTx(tx, sessionRawDoc, validated, {
        ...execOpts,
        onAffected: () => {},
        onChangeId: () => {},
      });
    });
    const budgetError = checkBudgetAgainstSteps(
      cfg.budget,
      drySteps,
      validated
    );
    if (budgetError !== null) {
      return {
        receipt: {
          ...makeToolError('denied', rev, budgetError.reason, rev),
          policyCode: budgetError.policyCode,
        },
        steps: [],
      };
    }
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
  const runWithAuthor = () =>
    useSuggestingTextOps && authoredPort?.withAuthor
      ? authoredPort.withAuthor(authorId, runEditTx)
      : runEditTx();
  const { committed, lensDenial } =
    useSuggestingTextOps && !isSuggestingMode && authoredPort?.withViewAuthored
      ? authoredPort.withViewAuthored({ intent: 'propose' }, runWithAuthor)
      : runWithAuthor();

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

  return {
    receipt: makeWriteReceipt(
      affectedBlockIds,
      rev,
      postRevision,
      delivery,
      firstChangeId
    ),
    steps: committed.steps,
  };
}

function createAgentBase(
  options: Readonly<{
    access?: EditorAgentAccess;
    allow?: EditorAgentOptions['allow'];
    authorId?: string;
    blocks?: Readonly<Record<string, EditorBlockToolAdapter>>;
    comments?: boolean;
    editorId?: string;
    idempotencyStore?: EditorIdempotencyStore;
    ink?: boolean;
    onTrace?: EditorAgentOptions['onTrace'];
    prefix?: string;
  }>,
  fallbackAuthor = 'ai'
) {
  const access: EditorAgentAccess = options.access ?? 'suggest';
  const authorId = options.authorId ?? fallbackAuthor;
  const prefix = options.prefix ?? 'editor';
  const comments = options.comments ?? false;
  const ink = options.ink ?? false;
  const presenceChannel = createAgentPresenceChannel(authorId);
  const tools = getEditorTools({
    access,
    blocks: options.blocks,
    comments,
    ink,
    prefix,
  });
  let disposed = false;
  const extraDisposers: Array<() => void> = [];
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    presenceChannel.dispose();
    for (const off of extraDisposers.splice(0)) {
      off();
    }
  };
  const runIdempotent = createIdempotencyGate(options.idempotencyStore);
  const tracer = createAgentTracer(authorId, options.onTrace);
  const { allow } = options;
  const checkAllowSync = (
    name: string,
    input: Readonly<Record<string, unknown>>,
    rev: string,
    denyReason: string
  ): EditorToolErrorResult | null => {
    if (!allow) return null;
    const allowed = allow(
      buildToolCallDescriptor(name, input, tools, prefix, options.editorId),
      {}
    );
    return allowed === true
      ? null
      : tracer.denied(
          name,
          input,
          rev,
          typeof allowed === 'object' && allowed !== null
            ? 'Async allow policy requires async execute()'
            : denyReason
        );
  };
  const checkAllowAsync = async (
    name: string,
    input: Readonly<Record<string, unknown>>,
    getRev: () => string,
    signal?: AbortSignal
  ): Promise<EditorToolErrorResult | null> => {
    if (!allow) return null;
    const allowed = await allow(
      buildToolCallDescriptor(name, input, tools, prefix, options.editorId),
      signal ? { signal } : {}
    );
    if (signal?.aborted) {
      return makeToolError('aborted', getRev(), 'Tool execution aborted');
    }
    return allowed
      ? null
      : tracer.denied(
          name,
          input,
          getRev(),
          'Tool execution denied by allow policy'
        );
  };
  const baseFields = {
    access,
    authorId,
    comments,
    dispose,
    ...(options.editorId !== undefined ? { editorId: options.editorId } : {}),
    ink,
    prefix,
    presence: presenceChannel.presence,
    setPresence: presenceChannel.setPresence,
    subscribePresence: presenceChannel.subscribePresence,
    tools,
  };
  return {
    access,
    addDisposer: (off: () => void) => {
      if (disposed) off();
      else extraDisposers.push(off);
    },
    authorId,
    baseFields,
    checkAllowAsync,
    checkAllowSync,
    comments,
    ink,
    isDisposed: () => disposed,
    prefix,
    runIdempotent,
    tools,
    tracer,
  };
}

/** Creates an in-process editor agent bound to a local editor or snapshot. */
export function createEditorAgent(
  editor: EditorAgentTarget,
  options: EditorAgentOptions
): LocalEditorAgent {
  const {
    access,
    addDisposer,
    authorId,
    baseFields,
    checkAllowAsync,
    checkAllowSync,
    comments,
    ink,
    isDisposed,
    prefix,
    runIdempotent,
    tracer,
  } = createAgentBase(options);
  let commitListenerBound = false;
  const ensureEditCommitListener = () => {
    if (
      commitListenerBound ||
      access !== 'edit' ||
      !('subscribeCommit' in editor) ||
      typeof editor.subscribeCommit !== 'function'
    ) {
      return;
    }
    commitListenerBound = true;
    const off = editor.subscribeCommit(() => {});
    addDisposer(off);
  };
  const readRevision = (): string => readEditorRevision(editor);

  const runWithdrawSuggestion = (
    input: Readonly<Record<string, unknown>>,
    rev: string
  ): EditorToolResult => {
    if (!('tx' in editor)) {
      return makeToolError(
        'denied',
        rev,
        'Read-only snapshot target cannot withdraw suggestions'
      );
    }
    if (isEditorReadOnly(editor) || isLensReadOnly(options.lens)) {
      return makeToolError('denied', rev, 'Editor is read-only');
    }
    const changeId =
      typeof input.changeId === 'string' ? input.changeId.trim() : '';
    if (!changeId) {
      return makeToolError('invalid', rev, 'changeId is required');
    }
    if (
      typeof input.expectedRevision === 'string' &&
      input.expectedRevision.length > 0 &&
      input.expectedRevision !== rev
    ) {
      return makeToolError(
        'stale',
        rev,
        `Revision mismatch: expected ${input.expectedRevision}, got ${rev}`
      );
    }
    const authoredPort = editor.getPort(AuthoredPolicyPort) as
      | AiAuthoredPortLike
      | undefined;
    const suggestions = readSuggestionsList(editor, editor.read.value(), rev);
    const target = suggestions.find((s) => s.changeId === changeId);
    if (!target) {
      return makeToolError(
        'not_found',
        rev,
        `Suggestion "${changeId}" not found`
      );
    }
    if (target.authorId !== authorId) {
      return makeToolError(
        'denied',
        rev,
        'Only the suggestion author may withdraw it'
      );
    }
    let withdrawn = false;
    try {
      const authoredPlugin = editor.plugin({ key: 'authored' }) as {
        readonly api?: {
          readonly decide?: (input: {
            readonly decision: 'reject';
            readonly id: string;
          }) => { readonly status?: string } | boolean;
        };
        readonly installed?: boolean;
      };
      if (
        authoredPlugin?.installed &&
        typeof authoredPlugin.api?.decide === 'function'
      ) {
        const res = authoredPlugin.api.decide({
          decision: 'reject',
          id: changeId,
        });
        withdrawn =
          res === true ||
          (typeof res === 'object' && res !== null && res.status === 'applied');
      }
    } catch {
      // Fall back to AuthoredPolicyPort
    }
    if (!withdrawn && typeof authoredPort?.rejectSuggestion === 'function') {
      withdrawn = authoredPort.rejectSuggestion(changeId);
    }
    if (!withdrawn) {
      return makeToolError(
        'not_found',
        readRevision(),
        `Suggestion "${changeId}" could not be withdrawn`
      );
    }
    return {
      affectedBlockIds: [],
      changeId,
      code: 'applied',
      kind: 'write',
      ok: true,
      postRevision: readRevision(),
      preRevision: rev,
    };
  };

  const runCommentToolAsync = async (
    input: Readonly<Record<string, unknown>>,
    rev: string
  ): Promise<EditorToolResult> => {
    if (!comments) {
      return makeToolError('denied', rev, 'Comments tool is not enabled');
    }
    if (!('tx' in editor)) {
      return makeToolError(
        'denied',
        rev,
        'Read-only snapshot target cannot mutate comments'
      );
    }
    if (isEditorReadOnly(editor) || isLensReadOnly(options.lens)) {
      return makeToolError('denied', rev, 'Editor is read-only');
    }
    const commentsPlugin = editor.plugin({ key: 'comments' }) as {
      readonly api?: {
        readonly createThread?: (input: unknown) => Promise<{
          readonly code?: string;
          readonly reason?: string;
          readonly status: string;
          readonly value?: string;
        }>;
        readonly edit?: (
          threadId: string,
          messageId: string,
          body: string
        ) => Promise<{
          readonly code?: string;
          readonly reason?: string;
          readonly status: string;
        }>;
        readonly getThread?: (
          id: string
        ) => Record<string, unknown> | undefined;
        readonly removeMessage?: (
          threadId: string,
          messageId: string
        ) => Promise<{
          readonly code?: string;
          readonly reason?: string;
          readonly status: string;
        }>;
        readonly reopen?: (threadId: string) => Promise<{
          readonly code?: string;
          readonly reason?: string;
          readonly status: string;
        }>;
        readonly reply?: (
          threadId: string,
          body: string
        ) => Promise<{
          readonly code?: string;
          readonly reason?: string;
          readonly status: string;
          readonly value?: string;
        }>;
        readonly resolve?: (threadId: string) => Promise<{
          readonly code?: string;
          readonly reason?: string;
          readonly status: string;
        }>;
      };
      readonly installed?: boolean;
    };
    if (!commentsPlugin?.installed || !commentsPlugin.api) {
      return makeToolError('denied', rev, 'Comments plugin is not installed');
    }
    const cApi = commentsPlugin.api;
    const rawAction =
      typeof input.action === 'string' ? input.action : undefined;
    const threadId =
      typeof input.threadId === 'string' ? input.threadId.trim() : '';
    const action = rawAction ?? (threadId ? 'reply' : 'create');
    const body = typeof input.body === 'string' ? input.body.trim() : '';
    const messageId =
      typeof input.messageId === 'string' ? input.messageId.trim() : '';
    const blockId =
      typeof input.blockId === 'string' ? input.blockId.trim() : '';
    const changeId =
      typeof input.changeId === 'string' ? input.changeId.trim() : '';

    const mapFailure = (
      res: {
        readonly code?: string;
        readonly reason?: string;
        readonly status: string;
      },
      fallbackMsg: string
    ): EditorToolErrorResult =>
      makeToolError(
        res.status === 'invalid'
          ? 'invalid'
          : res.status === 'stale'
            ? 'stale'
            : 'denied',
        readRevision(),
        res.reason ?? res.code ?? fallbackMsg,
        rev
      );

    if (action === 'reply') {
      if (!threadId || !body) {
        return makeToolError('invalid', rev, 'threadId and body are required');
      }
      const res = await cApi.reply?.(threadId, body);
      if (!res || res.status !== 'applied') {
        return mapFailure(
          res ?? { status: 'rejected' },
          'Failed to reply to comment thread'
        );
      }
      return {
        affectedBlockIds: blockId ? [blockId] : [],
        code: 'applied',
        ...(res.value ? { commentId: res.value } : {}),
        kind: 'write',
        ok: true,
        postRevision: readRevision(),
        preRevision: rev,
        threadId,
      };
    }

    if (action === 'create') {
      if (!body) {
        return makeToolError('invalid', rev, 'body is required');
      }
      if (!blockId && !changeId) {
        return makeToolError('invalid', rev, 'blockId or changeId is required');
      }
      const question =
        typeof input.question === 'string' && input.question.trim().length > 0
          ? input.question.trim()
          : undefined;
      const explicitKind =
        input.kind === 'answer' ||
        input.kind === 'note' ||
        input.kind === 'question'
          ? input.kind
          : undefined;
      const resolvedKind = explicitKind ?? (question ? 'answer' : undefined);
      const res = await cApi.createThread?.({
        body,
        ...(resolvedKind !== undefined || question !== undefined
          ? {
              data: {
                ...(resolvedKind !== undefined ? { kind: resolvedKind } : {}),
                ...(question !== undefined ? { question } : {}),
              },
            }
          : {}),
        target: changeId
          ? { id: changeId, type: 'change' }
          : {
              id: blockId,
              ...(typeof input.occurrence === 'number'
                ? { occurrence: input.occurrence }
                : {}),
              ...(typeof input.quote === 'string'
                ? { quote: input.quote }
                : {}),
              type: 'element',
            },
      });
      if (!res || res.status !== 'applied' || !res.value) {
        return mapFailure(
          res ?? { status: 'rejected' },
          'Failed to create comment thread'
        );
      }
      return {
        affectedBlockIds: blockId ? [blockId] : [],
        ...(changeId ? { changeId } : {}),
        code: 'applied',
        kind: 'write',
        ok: true,
        postRevision: readRevision(),
        preRevision: rev,
        threadId: res.value,
      };
    }

    if (action === 'edit') {
      if (!threadId || !messageId || !body) {
        return makeToolError(
          'invalid',
          rev,
          'threadId, messageId, and body are required'
        );
      }
      const res = await cApi.edit?.(threadId, messageId, body);
      if (!res || res.status !== 'applied') {
        return mapFailure(
          res ?? { status: 'rejected' },
          'Failed to edit comment message'
        );
      }
      return {
        affectedBlockIds: [],
        code: 'applied',
        commentId: messageId,
        kind: 'write',
        ok: true,
        postRevision: readRevision(),
        preRevision: rev,
        threadId,
      };
    }

    if (action === 'delete') {
      if (!threadId || !messageId) {
        return makeToolError(
          'invalid',
          rev,
          'threadId and messageId are required'
        );
      }
      const res = await cApi.removeMessage?.(threadId, messageId);
      if (!res || res.status !== 'applied') {
        return mapFailure(
          res ?? { status: 'rejected' },
          'Failed to delete comment message'
        );
      }
      return {
        affectedBlockIds: [],
        code: 'applied',
        commentId: messageId,
        kind: 'write',
        ok: true,
        postRevision: readRevision(),
        preRevision: rev,
        threadId,
      };
    }

    if (action === 'resolve' || action === 'reopen') {
      if (!threadId) {
        return makeToolError('invalid', rev, 'threadId is required');
      }
      const res =
        action === 'resolve'
          ? await cApi.resolve?.(threadId)
          : await cApi.reopen?.(threadId);
      if (!res || res.status !== 'applied') {
        return mapFailure(
          res ?? { status: 'rejected' },
          `Failed to ${action} comment thread`
        );
      }
      return {
        affectedBlockIds: [],
        code: 'applied',
        kind: 'write',
        ok: true,
        postRevision: readRevision(),
        preRevision: rev,
        resolved: action === 'resolve',
        threadId,
      };
    }

    return makeToolError('invalid', rev, `Unknown comment action "${action}"`);
  };

  const runSetInkDigitized = (
    input: Readonly<Record<string, unknown>>,
    rev: string
  ): EditorWriteReceipt => {
    if (!ink) return makeToolError('denied', rev, 'Ink tool is not enabled');
    if (!('tx' in editor)) {
      return makeToolError(
        'denied',
        rev,
        'Read-only snapshot target cannot mutate ink'
      );
    }
    if (isEditorReadOnly(editor) || isLensReadOnly(options.lens)) {
      return makeToolError('locked', rev, 'Editor is read-only');
    }
    const inkPlugin = editor.plugin(INK_PLUGIN_HANDLE);
    if (!inkPlugin.installed) {
      return makeToolError(
        'denied',
        rev,
        'BaseInkPlugin is required to update ink digitization state.'
      );
    }
    const rawMarkIds = Array.isArray(input.markIds)
      ? input.markIds.filter((v): v is string => typeof v === 'string')
      : [];
    const markIds = [...new Set(rawMarkIds)];
    if (markIds.length === 0) {
      return makeToolError('invalid', rev, 'markIds is required');
    }
    const digitized = input.digitized !== false;
    const { entries } = projectBlocksForTarget(editor, options.lens);
    const affectedBlockIds: string[] = [];
    const seenBlocks = new Set<string>();
    for (const markId of markIds) {
      const mark = inkPlugin.read.mark(markId);
      if (!mark) {
        return makeToolError(
          'not_found',
          rev,
          `Ink mark "${markId}" was not found.`
        );
      }
      const inspected = inspectInkMarkVisibleBlocks(
        editor,
        entries,
        options.lens,
        mark
      );
      if (!inspected) {
        return makeToolError(
          'not_found',
          rev,
          `Ink mark "${markId}" was not found.`
        );
      }
      for (const item of inspected) {
        if (isPathLockedOnEditor(editor, item.path)) {
          return makeToolError(
            'locked',
            rev,
            `Block "${item.blockId}" is locked and its ink cannot be modified.`
          );
        }
        if (!seenBlocks.has(item.blockId)) {
          seenBlocks.add(item.blockId);
          affectedBlockIds.push(item.blockId);
        }
      }
    }

    const expectedRevisions =
      input.expectedRevisions &&
      typeof input.expectedRevisions === 'object' &&
      !Array.isArray(input.expectedRevisions)
        ? (input.expectedRevisions as Readonly<Record<string, unknown>>)
        : undefined;
    if (expectedRevisions) {
      for (const blockId of affectedBlockIds) {
        if (!Object.hasOwn(expectedRevisions, blockId)) {
          return makeToolError(
            'stale',
            rev,
            `Missing expected revision for block "${blockId}".`
          );
        }
      }
      for (const [blockId, expectedRev] of Object.entries(expectedRevisions)) {
        if (
          !resolveVisibleInkBlock(editor, entries, options.lens, blockId) ||
          expectedRev !== rev
        ) {
          return makeToolError(
            'stale',
            rev,
            `Block "${blockId}" changed since revision "${String(expectedRev)}" (current "${rev}").`
          );
        }
      }
    }

    const roundId =
      typeof input.roundId === 'string' && input.roundId.length > 0
        ? input.roundId
        : undefined;
    const changeIds = Array.isArray(input.changeIds)
      ? [
          ...new Set(
            input.changeIds.filter((v): v is string => typeof v === 'string')
          ),
        ]
      : undefined;
    const threadIds = Array.isArray(input.threadIds)
      ? [
          ...new Set(
            input.threadIds.filter((v): v is string => typeof v === 'string')
          ),
        ]
      : undefined;
    const authored = editor.plugin(AuthoredPlugin);
    if (
      digitized &&
      changeIds &&
      changeIds.length > 0 &&
      (!threadIds || threadIds.length === 0) &&
      authored.installed &&
      changeIds.every((cid) => authored.api.outcome?.(cid) === 'rejected')
    ) {
      return makeToolError(
        'stale',
        rev,
        'Cannot digitize ink against already-rejected changeIds.'
      );
    }

    const digitizedValue: boolean | InkDigitizedMeta = digitized
      ? {
          at: Date.now(),
          by: authorId,
          ...(changeIds && changeIds.length > 0 ? { changeIds } : {}),
          ...(roundId !== undefined ? { roundId } : {}),
          ...(threadIds && threadIds.length > 0 ? { threadIds } : {}),
        }
      : false;

    const committed = editor.tx(
      (tx) => {
        const txInk = tx.plugin(INK_PLUGIN_HANDLE) as {
          readonly setDigitized?: (
            ids: readonly string[],
            value: boolean | InkDigitizedMeta
          ) => unknown;
        };
        txInk.setDigitized?.(markIds, digitizedValue);
      },
      { merge: false, origin: 'ai:ink-digitize', save: false, userId: authorId }
    );
    if (committed === null) {
      return makeToolError(
        'denied',
        rev,
        'Ink update was refused by editor policy.'
      );
    }

    return Object.freeze({
      affectedBlockIds: Object.freeze(affectedBlockIds),
      code: 'applied',
      digitized,
      kind: 'write',
      markIds: Object.freeze(markIds),
      ok: true,
      postRevision: readRevision(),
      preRevision: rev,
    });
  };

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
      const editReceipt = applyEdits({ editor, kind: 'editor' }, input, {
        access,
        allowRemoteMediaUrl: options.allowRemoteMediaUrl,
        authorId,
        blocks: options.blocks,
        budget: options.budget,
        lens: options.lens,
        rev,
      }).receipt;
      if (
        editReceipt.ok &&
        editReceipt.kind === 'write' &&
        editReceipt.delivery === 'direct'
      ) {
        ensureEditCommitListener();
      }
      return tracer.done(name, input, ts, editReceipt);
    }
    if (name === `${prefix}_withdraw_suggestion`) {
      return tracer.done(name, input, ts, runWithdrawSuggestion(input, rev));
    }
    if (name === `${prefix}_set_ink_digitized`) {
      return tracer.done(name, input, ts, runSetInkDigitized(input, rev));
    }
    const { entries, projectedDoc } = projectBlocksForTarget(
      editor,
      options.lens
    );
    const readOnlyRes = executeReadOnlyAgentTool(name, input, {
      ...(options.blocks ? { blocks: options.blocks } : {}),
      comments,
      ...('read' in editor ? { editor } : {}),
      entries,
      ink,
      isEntryLocked: (entry) =>
        'read' in editor && entry.rawIndex >= 0
          ? isPathLockedOnEditor(editor, [entry.rawIndex])
          : hasLockedDescendant(entry.projectedNode),
      lens: options.lens,
      prefix,
      projectedDoc,
      ...(options.recordProviders
        ? { recordProviders: options.recordProviders }
        : {}),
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
    if (isDisposed()) {
      return makeToolError('aborted', rev, 'Editor agent has been disposed');
    }
    const ts = Date.now();
    const denied = checkAllowSync(
      name,
      input,
      rev,
      'Tool execution denied by allow policy'
    );
    if (denied) return denied;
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
    if (isDisposed() || execOpts?.signal?.aborted) return makeAborted();
    const ts = Date.now();
    const denied = await checkAllowAsync(
      name,
      input,
      readRevision,
      execOpts?.signal
    );
    if (denied) return denied;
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
        if (name === `${prefix}_comment`) {
          return runCommentToolAsync(input, currentRev).then((res) =>
            tracer.done(name, input, ts, res)
          );
        }
        if (name === `${prefix}_read_ink`) {
          if (!ink) {
            return Promise.resolve(
              tracer.done(
                name,
                input,
                ts,
                makeToolError('denied', currentRev, 'Ink tool is not enabled')
              )
            );
          }
          if ('read' in editor && editor.plugin(INK_PLUGIN_HANDLE).installed) {
            const { entries } = projectBlocksForTarget(editor, options.lens);
            return runReadInkAsyncForEditor(editor, input, {
              entries,
              lens: options.lens,
              rev: currentRev,
              signal: sharedSignal,
            }).then((res) => tracer.done(name, input, ts, res));
          }
        }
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
    const denied = checkAllowSync(
      `${prefix}_edit`,
      {
        ...(commitOpts?.delivery ? { delivery: commitOpts.delivery } : {}),
        ...(commitOpts?.reason ? { reason: commitOpts.reason } : {}),
      },
      preRev,
      'Branch commit denied by allow policy'
    );
    if (denied) return denied;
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
    const staleEntry = Object.entries(commitOpts?.expectedRevisions ?? {}).find(
      ([, exp]) => exp && exp !== preRev
    );
    if (staleEntry) {
      return makeToolError(
        'stale',
        preRev,
        `Stale expectedRevision for block "${staleEntry[0]}"`
      );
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

    const branchSource = getBranchSourceMeta(branch as Editor);

    const findOrderedHiddenAnchors = (
      matchFn: (branchNode: Descendant, hiddenNode: Descendant) => boolean
    ): number[] | null => {
      const anchors: number[] = [];
      let cursor = 0;
      for (const hIdx of hiddenReadIndices) {
        let hit = -1;
        for (let bI = cursor; bI < branchValue.children.length; bI += 1) {
          if (matchFn(branchValue.children[bI], readChildren[hIdx])) {
            hit = bI;
            break;
          }
        }
        if (hit === -1) return null;
        anchors.push(hit);
        cursor = hit + 1;
      }
      return anchors;
    };

    const resolveReadNodeRawIndex = (
      readNode: Descendant | undefined,
      fallbackReadIndex: number
    ): number => {
      if (!readNode) return currentRawDoc.children.length;
      if (readChildren === currentRawDoc.children) return fallbackReadIndex;
      const rawBlocks = currentRawDoc.children;
      const byOrigin = walkOrigin(readNode, (cur) => {
        const idx = rawBlocks.indexOf(cur as Descendant);
        return idx !== -1 ? idx : undefined;
      });
      if (byOrigin !== undefined) return byOrigin;
      const rid = getNonEmptyId(readNode);
      const byId = rid
        ? rawBlocks.findIndex((n) => getNonEmptyId(n) === rid)
        : -1;
      return byId !== -1 ? byId : Math.min(fallbackReadIndex, rawBlocks.length);
    };

    let isReadAlignedBranch = false;
    if (hiddenReadIndices.length > 0) {
      if (branchSource) {
        isReadAlignedBranch = !branchSource.isProjectedView;
      } else {
        const cand = findOrderedHiddenAnchors(
          (bNode, hNode) =>
            sameValue(bNode, hNode) ||
            (Boolean(getNonEmptyId(hNode)) &&
              getNonEmptyId(bNode) === getNonEmptyId(hNode)) ||
            walkOrigin(bNode, (cur) => (cur === hNode ? true : undefined)) ===
              true
        );
        isReadAlignedBranch =
          cand !== null &&
          projectedEntries.every((entry) => {
            const pId = getNonEmptyId(entry.projectedNode);
            if (!pId) return true;
            const bIdx = branchValue.children.findIndex(
              (n) => getNonEmptyId(n) === pId
            );
            return (
              bIdx === -1 ||
              hiddenReadIndices.every(
                (hIdx, k) => entry.readIndex < hIdx === bIdx < cand[k]
              )
            );
          });
      }
    }

    const ops: BranchDiffOp[] = [];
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
      if (
        isCustomLens(options.lens) &&
        isEntryLensRedacted(entry, expectedAuthoredByRawIndex)
      ) {
        return makeToolError(
          'denied',
          preRev,
          `Block "${entry.blockId}" contains lens-redacted content that cannot be replaced or deleted`
        );
      }
      return null;
    };

    let insertedIdOffset = 0;
    const runSegmentDiff = (
      segEntries: readonly ProjectedBlockEntry[],
      segBranch: readonly Descendant[],
      segmentInsertRawIndex: number,
      nextVisibleBlockId?: string
    ): EditorToolErrorResult | null =>
      diffBlockSegment({
        allocateInsertBlockId: (node) => {
          const id = getBlockIdAt(
            node,
            projectedEntries.length + insertedIdOffset
          );
          insertedIdOffset += 1;
          return id;
        },
        nextVisibleBlockId,
        onAffected: (id) => {
          affectedBlockIds.push(id);
        },
        ops,
        segBranch,
        segEntries,
        segmentInsertRawIndex,
        validateEntry: validateVisibleEntryMutation,
      });

    if (hiddenReadIndices.length > 0) {
      for (const bNode of branchValue.children) {
        const bId = getNonEmptyId(bNode);
        if (!bId || !hiddenBlockIds.has(bId)) continue;
        const origHidden = isReadAlignedBranch
          ? hiddenReadIndices
              .map((i) => readChildren[i])
              .find((n) => getNonEmptyId(n) === bId)
          : undefined;
        if (!origHidden || !sameValue(origHidden, bNode)) {
          return makeToolError(
            'denied',
            preRev,
            `Cannot modify hidden block "${bId}"`
          );
        }
      }
    }

    if (isReadAlignedBranch && hiddenReadIndices.length > 0) {
      const hiddenBranchAnchors = findOrderedHiddenAnchors((b, h) =>
        sameValue(h, b)
      );
      if (!hiddenBranchAnchors) {
        const firstMissing = hiddenReadIndices.find(
          (hIdx) =>
            !branchValue.children.some((b) => sameValue(readChildren[hIdx], b))
        );
        const hiddenId =
          firstMissing !== undefined
            ? getNonEmptyId(readChildren[firstMissing])
            : null;
        return makeToolError(
          'denied',
          preRev,
          `Cannot modify or delete hidden block${hiddenId ? ` "${hiddenId}"` : ''}`
        );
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
            : curReadLimit < readChildren.length
              ? resolveReadNodeRawIndex(
                  readChildren[curReadLimit],
                  curReadLimit
                )
              : currentRawDoc.children.length;
        const err = runSegmentDiff(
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
      const lastEntry = projectedEntries.at(-1);
      const appendRawIdx =
        lastEntry && lastEntry.rawIndex >= 0
          ? lastEntry.rawIndex + 1
          : currentRawDoc.children.length;
      const err = runSegmentDiff(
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

    const finishBranchTx = (
      res: {
        readonly committed: ReturnType<Editor['tx']>;
        readonly lensDenial: string | null;
      },
      changeId?: string
    ): EditorWriteReceipt => {
      const postRev = readRevision();
      if (res.lensDenial !== null) {
        return makeToolError('denied', postRev, res.lensDenial, preRev);
      }
      if (!res.committed) {
        return makeToolError(
          'locked',
          postRev,
          'Branch commit was rejected',
          preRev
        );
      }
      return makeWriteReceipt(
        affectedBlockIds,
        preRev,
        postRev,
        delivery,
        changeId
      );
    };

    if (delivery === 'direct') {
      const orderedOps = [...ops].sort((a, b) => {
        if (b.rawIndex !== a.rawIndex) return b.rawIndex - a.rawIndex;
        if (a.kind !== 'insert' && b.kind === 'insert') return -1;
        if (b.kind !== 'insert' && a.kind === 'insert') return 1;
        return 0;
      });
      return finishBranchTx(
        runTxWithLensCheck(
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
        )
      );
    }

    const edits: EditorEditItem[] = [];
    const unanchoredOps: Array<{
      readonly nodes: readonly Descendant[];
      readonly rawIndex: number;
    }> = [];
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
      } else {
        const anchorId = op.anchorAfterBlockId ?? op.anchorBeforeBlockId;
        if (anchorId) {
          edits.push({
            blockId: anchorId,
            expectedRevision: preRev,
            markdown: serializeMarkdown(op.nodes),
            mode: op.anchorAfterBlockId ? 'insert_after' : 'insert_before',
          });
        } else {
          unanchoredOps.push({ nodes: op.nodes, rawIndex: op.rawIndex });
        }
      }
    }
    const runSuggestEdits = () =>
      applyEdits(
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

    if (unanchoredOps.length > 0) {
      const preparedUnanchored = unanchoredOps
        .map((u) => {
          const plain = getPlainText(u.nodes);
          return {
            ...u,
            effectiveText: plain || serializeMarkdown(u.nodes),
          };
        })
        .filter((u) => u.effectiveText.length > 0);
      if (preparedUnanchored.length === 0 && edits.length === 0) {
        return makeToolError(
          'unchanged',
          preRev,
          'Branch append produced no suggestion content'
        );
      }
      if (preparedUnanchored.length > 0 && isSuggestingMode) {
        return makeToolError(
          'denied',
          preRev,
          'Cannot append unanchored suggestion block while editor is in suggesting mode with no visible target block'
        );
      }
      const sortedUnanchored = [...preparedUnanchored].sort(
        (a, b) => b.rawIndex - a.rawIndex
      );
      const now = Date.now();
      const buildUnanchoredSteps = (baseDoc: DocumentValue) => {
        const rawLen = baseDoc.children.length;
        const steps: Step[] = [];
        let lastSugId: string | undefined;
        for (let i = 0; i < sortedUnanchored.length; i += 1) {
          const item = sortedUnanchored[i];
          const insertIdx = Math.max(0, Math.min(item.rawIndex, rawLen));
          const firstId = getNonEmptyId(item.nodes[0]);
          const hostBlock: ElementNode = {
            ...(firstId ? { id: firstId } : {}),
            children: [{ text: '' }],
            type: 'paragraph',
          };
          const sugId = `sug_${authorId}_${now}_${i + 1}`;
          lastSugId = sugId;
          steps.push(
            {
              index: insertIdx,
              insert: [hostBlock],
              kind: 'spliceChildren',
              path: [],
              removed: [],
            },
            {
              collection: 'suggestions',
              id: sugId,
              kind: 'recordOp',
              next: {
                authorId,
                createdAt: now + i,
                id: sugId,
                kind: 'insert',
                offset: 0,
                path: [insertIdx, 0],
                text: item.effectiveText,
              } satisfies AiSuggestionRecord,
              prev: undefined,
            }
          );
        }
        return { lastSugId, steps };
      };
      if (sortedUnanchored.length > 0 && isCustomLens(options.lens)) {
        const { steps: probeSteps } = buildUnanchoredSteps(currentRawDoc);
        const preCheck = checkLensWriteDraft(
          currentRawDoc,
          applyStepsToValue(currentRawDoc, probeSteps),
          probeSteps,
          options.lens,
          'ai:commit-branch',
          authorId
        );
        if (!preCheck.allow) {
          return makeToolError(
            'denied',
            preRev,
            preCheck.reason ?? 'Write denied by lens'
          );
        }
      }
      let baseChangeId: string | undefined;
      if (edits.length > 0) {
        const editRes = runSuggestEdits();
        if (!editRes.ok) return editRes;
        if (editRes.kind === 'write') baseChangeId = editRes.changeId;
      }
      if (sortedUnanchored.length > 0) {
        let lastSugId = baseChangeId;
        const txRes = runTxWithLensCheck(
          editor,
          options.lens,
          { merge: false, origin: 'ai:commit-branch', userId: authorId },
          (tx) => {
            const { lastSugId: builtSugId, steps: builtSteps } =
              buildUnanchoredSteps(getRawDocumentValue(editor));
            if (builtSugId) lastSugId = builtSugId;
            for (const step of builtSteps) tx.pushStep(step);
          }
        );
        return finishBranchTx(txRes, lastSugId);
      }
    }
    return runSuggestEdits();
  };

  const localAgent: LocalEditorAgent = {
    ...baseFields,
    commitBranch,
    execute,
    executeSync,
  };
  bindConfinedSuggestAgent(localAgent, {
    executeSuggest: async (name, input, execOptions) => {
      if (
        name === `${prefix}_edit` &&
        input &&
        typeof input === 'object' &&
        (input as Record<string, unknown>).delivery === 'direct'
      ) {
        return makeToolError(
          'denied',
          readRevision(),
          'Direct edits are not permitted over WebMCP.'
        );
      }
      if (
        name === `${prefix}_comment` &&
        input &&
        typeof input === 'object' &&
        ((input as Record<string, unknown>).action === 'resolve' ||
          (input as Record<string, unknown>).action === 'reopen')
      ) {
        return makeToolError(
          'denied',
          readRevision(),
          'Resolving or reopening comments is not permitted over WebMCP.'
        );
      }
      const nextInput =
        name === `${prefix}_edit` ? { ...input, delivery: 'suggest' } : input;
      return execute(name, nextInput, execOptions);
    },
    tools: buildEditorToolDefinitions({
      access: 'suggest',
      blocks: options.blocks,
      comments,
      ink,
      prefix,
    }),
  });
  return localAgent;
}

/** Creates an editor agent executing tool calls against a sync server host. */
export function createSyncServerAgent(
  server: SyncServerAgentHost,
  options: SyncServerAgentOptions
): EditorAgent {
  const room = options.room ?? options.editorId ?? 'default';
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
  const {
    access,
    authorId,
    baseFields,
    checkAllowAsync,
    comments,
    ink,
    prefix,
    runIdempotent,
    tracer,
  } = createAgentBase(options, grantActor ?? 'ai');
  const adaptedServerLens = adaptLensForSyncServer(options.lens);
  const rawCallOpts: Record<string, unknown> = {
    ...(options.grant !== undefined ? { grant: options.grant } : {}),
    ...(options.token !== undefined ? { token: options.token } : {}),
    ...(options.headers !== undefined ? { headers: options.headers } : {}),
    ...(adaptedServerLens !== undefined ? { lens: adaptedServerLens } : {}),
  };
  const serverCallOpts =
    Object.keys(rawCallOpts).length > 0 ? rawCallOpts : undefined;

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
  }) => {
    const projected = snap.projected === true;
    return {
      certifiedForClientLens:
        projected &&
        clientLensName !== undefined &&
        snap.projectedLens === clientLensName,
      projected,
      revision: String(snap.revision ?? 0),
      value: snap.value ?? { children: [] },
    };
  };

  const defaultServerGrant = options.grant ?? {
    access,
    actor: authorId,
    actorId: authorId,
    decide: false,
    ...(options.expiresAt !== undefined
      ? { expiresAt: options.expiresAt }
      : {}),
    ...(options.grantMeta !== undefined ? { meta: options.grantMeta } : {}),
  };

  const readRoomDocument = async () => {
    if (
      options.grant === undefined &&
      options.token === undefined &&
      options.headers === undefined &&
      typeof server.run === 'function'
    ) {
      const runRes = await server.run(
        room,
        defaultServerGrant,
        (roomEditor: Editor) => cloneValue(getRawDocumentValue(roomEditor)),
        serverCallOpts
      );
      if (
        runRes &&
        typeof runRes === 'object' &&
        'ok' in runRes &&
        (runRes as { readonly ok?: unknown }).ok === true &&
        'value' in runRes &&
        (runRes as { readonly value?: unknown }).value &&
        typeof (runRes as { readonly value?: unknown }).value === 'object'
      ) {
        const resRec = runRes as {
          readonly revision?: number;
          readonly value: DocumentValue;
          readonly version?: number;
        };
        return normalizeRoomSnapshot({
          projected: false,
          revision: resRec.version ?? resRec.revision ?? 0,
          value: resRec.value,
        });
      }
    }
    if (server.getSnapshotAsync) {
      return normalizeRoomSnapshot(
        await server.getSnapshotAsync(room, serverCallOpts)
      );
    }
    if (server.getSnapshot) {
      return normalizeRoomSnapshot(
        await server.getSnapshot(room, serverCallOpts)
      );
    }
    if (!server.getDocument) return normalizeRoomSnapshot({});
    const res = await server.getDocument(room, serverCallOpts);
    return normalizeRoomSnapshot(
      res && typeof res === 'object' && 'document' in res
        ? { ...res, value: res.document }
        : { value: res ?? { children: [] } }
    );
  };

  const readSyncLiveRevision = (): string | undefined => {
    if (typeof server.getSnapshot !== 'function') return undefined;
    try {
      const snap = server.getSnapshot(room, serverCallOpts);
      if (
        snap &&
        typeof snap === 'object' &&
        typeof snap.then !== 'function' &&
        typeof snap.revision === 'number'
      ) {
        return String(snap.revision);
      }
    } catch {
      // Fall back to doc comparison.
    }
    return undefined;
  };

  const serverExecute: EditorAgent['execute'] = async (
    name,
    input,
    execOpts
  ): Promise<EditorToolResult> => {
    const makeAborted = (rev: string): EditorToolErrorResult =>
      makeToolError('aborted', rev, 'Tool execution aborted');
    if (execOpts?.signal?.aborted) return makeAborted('0');
    const ts = Date.now();
    const denied = await checkAllowAsync(
      name,
      input,
      () => '0',
      execOpts?.signal
    );
    if (denied) return denied;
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
        } = await readRoomDocument();
        if (sharedSignal.aborted) return makeAborted(rev);
        tracer.running(name, input, ts);
        const finish = (res: EditorToolResult) =>
          tracer.done(name, input, ts, res);

        if (isEditTool) {
          if (isLensReadOnly(options.lens)) {
            return finish(makeToolError('denied', rev, 'Lens is read-only'));
          }
          if (typeof server.run === 'function') {
            const parsedInput = parseEditorEdits(extractRawEditList(input), {
              blocks: options.blocks,
            });
            const hasExpectedRevision =
              parsedInput.ok &&
              parsedInput.edits.some((e) => e.expectedRevision.length > 0);
            if (
              hasExpectedRevision &&
              parsedInput.edits.some(
                (e) =>
                  e.expectedRevision.length > 0 && e.expectedRevision !== rev
              )
            ) {
              return finish(
                makeToolError(
                  'stale',
                  rev,
                  'Stale expectedRevision before server.run()'
                )
              );
            }
            const extractCtxRev = (ctx: unknown): string | undefined => {
              if (typeof ctx === 'number') return String(ctx);
              const r =
                ctx && typeof ctx === 'object'
                  ? (ctx as { readonly revision?: unknown }).revision
                  : undefined;
              return typeof r === 'number' ? String(r) : undefined;
            };
            const runOpts = {
              ...serverCallOpts,
              signal: sharedSignal,
            };
            const grantArg = options.grant ?? {
              access,
              actor: authorId,
              actorId: authorId,
              ...(options.expiresAt !== undefined
                ? { expiresAt: options.expiresAt }
                : {}),
              ...(options.grantMeta !== undefined
                ? { meta: options.grantMeta }
                : {}),
            };
            let baselineRawDoc: DocumentValue | undefined = serverProjected
              ? undefined
              : rawValue;
            if (
              hasExpectedRevision &&
              serverProjected &&
              typeof server.getSnapshot !== 'function'
            ) {
              let probeRev: string | undefined;
              await server.run(
                room,
                grantArg,
                (roomEditor: Editor, ctx?: unknown) => {
                  probeRev = extractCtxRev(ctx);
                  baselineRawDoc = cloneValue(getRawDocumentValue(roomEditor));
                  return { ok: false, probe: true };
                },
                runOpts
              );
              if (sharedSignal.aborted) return makeAborted(rev);
              const recheckSnap =
                probeRev === undefined ? await readRoomDocument() : null;
              const checkedRev = probeRev ?? recheckSnap?.revision ?? rev;
              if (checkedRev !== rev) {
                return finish(
                  makeToolError(
                    'stale',
                    checkedRev,
                    'Document changed concurrently before server.run() executed',
                    rev
                  )
                );
              }
            }
            const runRes = await server.run(
              room,
              grantArg,
              (roomEditor: Editor, ctx?: unknown) => {
                const liveRev = extractCtxRev(ctx) ?? readSyncLiveRevision();
                if (
                  liveRev === undefined &&
                  hasExpectedRevision &&
                  baselineRawDoc !== undefined &&
                  !sameValue(getRawDocumentValue(roomEditor), baselineRawDoc)
                ) {
                  return makeToolError(
                    'stale',
                    rev,
                    'Document changed concurrently before server.run() executed'
                  );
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
                    rev: liveRev ?? rev,
                  }
                ).receipt;
              },
              runOpts
            );
            const unwrappedRunRes =
              runRes &&
              typeof runRes === 'object' &&
              'value' in runRes &&
              runRes.value &&
              typeof runRes.value === 'object' &&
              'ok' in (runRes.value as Record<string, unknown>)
                ? (runRes.value as EditorToolResult)
                : runRes && typeof runRes === 'object' && 'ok' in runRes
                  ? (runRes as EditorToolResult)
                  : null;
            if (unwrappedRunRes) {
              const { revision: serverPostRev } = await readRoomDocument();
              return finish({
                ...unwrappedRunRes,
                ...(unwrappedRunRes.ok && unwrappedRunRes.kind === 'write'
                  ? {
                      blockRevisions: makeBlockRevisions(
                        unwrappedRunRes.affectedBlockIds,
                        serverPostRev
                      ),
                    }
                  : {}),
                postRevision: serverPostRev,
                preRevision: rev,
              });
            }
            return sharedSignal.aborted
              ? makeAborted(rev)
              : finish(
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
            const baseRevision = Number.isFinite(Number(rev)) ? Number(rev) : 0;
            const admission = await server.admit(
              room,
              {
                actorId: authorId,
                baseRevision,
                clientSeq,
                steps: capturedSteps,
                timestamp: Date.now(),
                version: 4,
              },
              serverCallOpts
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
            const committedEnv = admission.committed as
              | {
                  readonly clientSeq?: number;
                  readonly originalSteps?: readonly Step[];
                }
              | undefined;
            const isConflictingDedup =
              admission.deduplicated === true ||
              (typeof admission.revision === 'number' &&
                admission.revision <= baseRevision) ||
              (typeof committedEnv?.clientSeq === 'number' &&
                committedEnv.clientSeq !== clientSeq) ||
              (Array.isArray(committedEnv?.originalSteps) &&
                !sameValue(committedEnv.originalSteps, capturedSteps));
            if (isConflictingDedup) {
              return finish(
                makeToolError(
                  'conflict',
                  postRevision,
                  'Sync server deduplicated conflicting clientSeq',
                  rev
                )
              );
            }
            return finish({
              ...localResult,
              blockRevisions: makeBlockRevisions(
                localResult.affectedBlockIds,
                postRevision
              ),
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
          certifiedForClientLens ? undefined : options.lens,
          options.root
        );
        return finish(
          executeReadOnlyAgentTool(name, input, {
            ...(options.blocks ? { blocks: options.blocks } : {}),
            comments,
            entries,
            ink,
            isEntryLocked: (entry) => hasLockedDescendant(entry.projectedNode),
            lens: options.lens,
            prefix,
            projectedDoc,
            rev,
          }) ?? makeToolError('not_found', rev, `Unknown tool "${name}"`)
        );
      }
    );
  };

  const serverAgent: EditorAgent = {
    ...baseFields,
    execute: serverExecute,
  };
  bindConfinedSuggestAgent(serverAgent, {
    executeSuggest: async (name, input, execOptions) => {
      if (
        name === `${prefix}_edit` &&
        input &&
        typeof input === 'object' &&
        (input as Record<string, unknown>).delivery === 'direct'
      ) {
        return makeToolError(
          'denied',
          '',
          'Direct edits are not permitted over WebMCP.'
        );
      }
      const nextInput =
        name === `${prefix}_edit` ? { ...input, delivery: 'suggest' } : input;
      return serverExecute(name, nextInput, execOptions);
    },
    tools: buildEditorToolDefinitions({
      access: 'suggest',
      blocks: options.blocks,
      comments,
      ink,
      prefix,
    }),
  });
  return serverAgent;
}

/** Accepts or rejects a tracked authored change group or suggestion by ID. */
export function decideChange(
  editor: Editor,
  changeId: string,
  decision: 'accept' | 'reject'
): boolean {
  if (!changeId || isEditorReadOnly(editor)) return false;
  const authored = editor.plugin(AuthoredPlugin);
  if (authored.installed) {
    const groupChanges = authored.api.changes({ group: changeId }).items;
    const singleChange =
      groupChanges.length === 0 ? authored.api.change(changeId) : null;
    const changes =
      groupChanges.length > 0
        ? groupChanges
        : singleChange
          ? [singleChange]
          : [];
    if (changes.length > 0) {
      const res = authored.commands.decide({ action: decision, changes });
      return res.status === 'applied' && !authored.api.change(changeId);
    }
  }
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
  const docRoot = normalizeRoot(sug.root);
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
  const rawLeaf = getNodeAtDoc(getRawDocumentValue(editor), sug.path, docRoot);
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

interface ProposalDiffHunk {
  readonly deleteText: string;
  readonly end: number;
  readonly insertText: string;
  readonly start: number;
}

function spansToProposalHunks(
  spans: ReadonlyArray<WriteArtifactProposalOptions['spans'][number]>
): readonly ProposalDiffHunk[] {
  const hunks: ProposalDiffHunk[] = [];
  let cursor = 0;
  let openStart: number | null = null;
  let openDel = '';
  let openIns = '';
  const flush = () => {
    if (openStart === null) return;
    if (openDel.length > 0 || openIns.length > 0) {
      hunks.push({
        deleteText: openDel,
        end: openStart + openDel.length,
        insertText: openIns,
        start: openStart,
      });
    }
    openStart = null;
    openDel = '';
    openIns = '';
  };
  for (const span of spans) {
    const text = typeof span.text === 'string' ? span.text : '';
    if (span.kind === 'equal' || span.kind === 'keep') {
      flush();
      cursor += text.length;
    } else if (span.kind === 'delete' || span.kind === 'remove') {
      if (openStart === null) openStart = cursor;
      openDel += text;
      cursor += text.length;
    } else {
      if (openStart === null) openStart = cursor;
      openIns += text;
    }
  }
  flush();
  return hunks;
}

function sameTextLeafProps(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined
  );
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((k) => sameValue(a[k], b[k]));
}

function mergeAdjacentProposalLeaves(
  nodes: readonly Descendant[]
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    const prev = out.at(-1);
    if (
      prev &&
      isTextNode(prev) &&
      isTextNode(node) &&
      sameTextLeafProps(prev, node)
    ) {
      out[out.length - 1] = { ...prev, text: prev.text + node.text };
    } else {
      out.push(node);
    }
  }
  return out.length > 0 ? out : [{ text: '' }];
}

function isMarkForProposalChange(mark: unknown, changeId: string): boolean {
  if (!mark || typeof mark !== 'object') return false;
  const rec = mark as Record<string, unknown>;
  return (
    rec.change === changeId || rec.id === changeId || rec.groupId === changeId
  );
}

function stripProposalMarksFromChildren(
  children: readonly Descendant[],
  changeId: string
): { readonly children: Descendant[]; readonly reverted: boolean } {
  let reverted = false;
  const result: Descendant[] = [];
  for (const child of children) {
    if (isTextNode(child)) {
      const rawAuthored = (child as { readonly authored?: unknown }).authored;
      if (Array.isArray(rawAuthored)) {
        const matching = rawAuthored.filter((m) =>
          isMarkForProposalChange(m, changeId)
        );
        if (matching.length > 0) {
          reverted = true;
          const isInserted = matching.some(
            (m) => (m as { readonly kind?: unknown }).kind === 'insert'
          );
          if (isInserted) {
            continue;
          }
          const remaining = rawAuthored.filter(
            (m) => !isMarkForProposalChange(m, changeId)
          );
          const nextLeaf: Record<string, unknown> = { ...child };
          if (remaining.length > 0) {
            nextLeaf.authored = remaining;
          } else {
            delete nextLeaf.authored;
          }
          result.push(nextLeaf as TextNode);
          continue;
        }
      }
      result.push(cloneValue(child));
      continue;
    }
    if (isElementNode(child)) {
      const inner = stripProposalMarksFromChildren(child.children, changeId);
      if (inner.reverted) reverted = true;
      result.push({
        ...cloneValue(child),
        children: inner.children,
      });
      continue;
    }
    result.push(cloneValue(child));
  }
  return {
    children: mergeAdjacentProposalLeaves(result),
    reverted,
  };
}

function applyProposalHunksToChildren(
  children: readonly Descendant[],
  hunks: readonly ProposalDiffHunk[],
  makeMark: (kind: 'delete' | 'insert') => AuthoredMark
): Descendant[] {
  let globalOffset = 0;
  let hunkIdx = 0;

  const basePropsOf = (leaf: TextNode): Record<string, unknown> => {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(leaf)) {
      if (k !== 'text' && k !== 'authored' && v !== undefined) {
        props[k] = cloneValue(v);
      }
    }
    return props;
  };

  const withAddedMark = (
    leaf: TextNode,
    text: string,
    mark: AuthoredMark
  ): TextNode => {
    const rawAuthored = (leaf as unknown as { readonly authored?: unknown })
      .authored;
    const existing = Array.isArray(rawAuthored)
      ? (rawAuthored as readonly AuthoredMark[]).map((m) => cloneValue(m))
      : [];
    return {
      ...basePropsOf(leaf),
      authored: [...existing, mark],
      text,
    };
  };

  const emitInsert = (baseLeaf: TextNode, text: string): TextNode => ({
    ...basePropsOf(baseLeaf),
    authored: [makeMark('insert')],
    text,
  });

  const transformNodes = (nodes: readonly Descendant[]): Descendant[] => {
    const out: Descendant[] = [];
    for (const node of nodes) {
      if (isTextNode(node)) {
        const leafStart = globalOffset;
        const leafEnd = leafStart + node.text.length;
        let localPos = 0;

        while (hunkIdx < hunks.length) {
          const hunk = hunks[hunkIdx];
          if (hunk.start > leafEnd) break;

          // Zero-length insert at boundary inside or at end of this leaf
          if (hunk.start === hunk.end) {
            if (hunk.start > leafEnd) break;
            const splitAt = Math.max(localPos, hunk.start - leafStart);
            if (splitAt > localPos) {
              out.push({
                ...cloneValue(node),
                text: node.text.slice(localPos, splitAt),
              });
              localPos = splitAt;
            }
            if (hunk.insertText.length > 0) {
              out.push(emitInsert(node, hunk.insertText));
            }
            hunkIdx += 1;
            continue;
          }

          if (hunk.start >= leafEnd) break;

          const delStart = Math.max(localPos, hunk.start - leafStart);
          const delEnd = Math.min(node.text.length, hunk.end - leafStart);
          if (delStart > localPos) {
            out.push({
              ...cloneValue(node),
              text: node.text.slice(localPos, delStart),
            });
            localPos = delStart;
          }
          if (delEnd > delStart) {
            out.push(
              withAddedMark(
                node,
                node.text.slice(delStart, delEnd),
                makeMark('delete')
              )
            );
            localPos = delEnd;
          }
          if (leafStart + delEnd >= hunk.end) {
            if (hunk.insertText.length > 0) {
              out.push(emitInsert(node, hunk.insertText));
            }
            hunkIdx += 1;
          } else {
            break;
          }
        }

        if (localPos < node.text.length) {
          out.push({
            ...cloneValue(node),
            text: node.text.slice(localPos),
          });
        } else if (node.text.length === 0 && out.length === 0) {
          out.push(cloneValue(node));
        }

        globalOffset = leafEnd;
        continue;
      }

      if (isElementNode(node)) {
        out.push({
          ...cloneValue(node),
          children: transformNodes(node.children),
        });
        continue;
      }

      out.push(cloneValue(node));
    }
    return mergeAdjacentProposalLeaves(out);
  };

  const transformed = transformNodes(children);
  if (hunkIdx < hunks.length) {
    const trailing: Descendant[] = [];
    for (; hunkIdx < hunks.length; hunkIdx += 1) {
      const hunk = hunks[hunkIdx];
      if (hunk.insertText.length > 0) {
        trailing.push({
          authored: [makeMark('insert')],
          text: hunk.insertText,
        });
      }
    }
    if (trailing.length > 0) {
      return mergeAdjacentProposalLeaves([...transformed, ...trailing]);
    }
  }
  return transformed;
}

/** Writes or updates a tracked artifact proposal's span hunks on a block. */
export function writeProposal(
  editor: Editor,
  options: WriteArtifactProposalOptions
): boolean {
  if (isEditorReadOnly(editor)) return false;
  const { entries } = projectBlocksForTarget(editor);
  const entry = resolveProjectedBlockEntry(entries, options.blockId);
  let targetPath: Path | null =
    entry && entry.rawIndex >= 0 ? [entry.rawIndex] : null;
  let targetNode: ElementNode | null =
    entry && isElementNode(entry.rawNode) ? entry.rawNode : null;
  let targetRoot: string | undefined;

  if (!targetPath || !targetNode) {
    const byId = editor.read.nodes.byId?.(options.blockId);
    if (byId && isElementNode(byId.node)) {
      targetPath = byId.path;
      targetNode = byId.node;
      targetRoot = byId.root;
    }
  }
  if (!targetPath || !targetNode) return false;
  if (isPathLockedOnEditor(editor, targetPath, targetRoot)) return false;

  const hunks = spansToProposalHunks(options.spans);
  const { children: restoredChildren, reverted } =
    stripProposalMarksFromChildren(targetNode.children, options.changeId);
  if (hunks.length === 0 && !reverted) return false;

  const now = Date.now();
  const makeMark = (kind: 'delete' | 'insert'): AuthoredMark => ({
    at: now,
    author: options.agentId,
    authorId: options.agentId,
    change: options.changeId,
    createdAt: now,
    ...(options.reason ? { data: { reason: options.reason } } : {}),
    groupId: options.changeId,
    id: options.changeId,
    kind,
  });

  const nextChildren =
    hunks.length > 0
      ? applyProposalHunksToChildren(restoredChildren, hunks, makeMark)
      : restoredChildren;

  const port = editor.getPort(AuthoredPolicyPort) as
    | AiAuthoredPortLike
    | undefined;
  const runWrite = () =>
    editor.tx(
      (tx) => {
        const liveNode = getNodeAtDoc(tx.getValue(), targetPath, targetRoot);
        if (!liveNode || !isElementNode(liveNode)) return;
        if (liveNode.children.length > 0) {
          tx.removeNodes(targetPath, 0, liveNode.children.length, targetRoot);
        }
        tx.insertNodes(targetPath, 0, nextChildren, targetRoot);
      },
      {
        merge: false,
        origin: 'ai:proposal',
        save: false,
        userId: options.agentId,
      }
    );

  const committed = port?.withViewAuthored
    ? port.withViewAuthored({ intent: 'direct' }, runWrite)
    : runWrite();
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

/** Resolved block targets for an active AI selection. */
export type AISelectedBlocksResult = Readonly<{
  entries: ReadonlyArray<readonly [ElementNode, Path]>;
  partialLockedContainer: boolean;
}>;

/** Resolves the active AI selection into sibling target block entries. */
export function resolveAISelectedBlocks(
  editor: Editor,
  explicitSelection?: Selection | null
): AISelectedBlocksResult {
  const sel =
    explicitSelection === undefined
      ? editor.read.selection()
      : explicitSelection;
  if (!sel) return { entries: [], partialLockedContainer: false };
  const root = normalizeRoot(SelectionApi.root(sel));
  const rootNodes = readRootNodesSafe(editor.read.value(), root);
  if (rootNodes.length === 0) {
    return { entries: [], partialLockedContainer: false };
  }

  if (SelectionApi.isNode(sel)) {
    const entries: Array<readonly [ElementNode, Path]> = [];
    for (const p of sel.paths) {
      const node = getNodeAtDoc(editor.read.value(), p, root);
      if (node && isElementNode(node)) entries.push([node, p]);
    }
    entries.sort(([, a], [, b]) => pathCompare(a, b));
    return { entries, partialLockedContainer: false };
  }

  if (!RangeApi.isRange(sel)) {
    return { entries: [], partialLockedContainer: false };
  }

  const [start, end] = RangeApi.edges(sel);
  const startIdx = Math.max(
    0,
    Math.min(start.path[0] ?? 0, rootNodes.length - 1)
  );
  const endIdx = Math.max(
    startIdx,
    Math.min(end.path[0] ?? startIdx, rootNodes.length - 1)
  );
  const entries: Array<readonly [ElementNode, Path]> = [];
  for (let i = startIdx; i <= endIdx; i += 1) {
    const node = rootNodes[i];
    if (node && isElementNode(node)) entries.push([node, [i]]);
  }
  return { entries, partialLockedContainer: false };
}

function hasHiddenLensDescendant(
  rawNode: Descendant,
  projectedNode: Descendant
): boolean {
  if (isTextNode(rawNode)) {
    return !isTextNode(projectedNode) || rawNode.text !== projectedNode.text;
  }
  if (!isElementNode(rawNode) || !isElementNode(projectedNode)) return true;
  if (rawNode.children.length !== projectedNode.children.length) return true;
  for (let i = 0; i < rawNode.children.length; i += 1) {
    if (
      hasHiddenLensDescendant(rawNode.children[i], projectedNode.children[i])
    ) {
      return true;
    }
  }
  return false;
}

function collectReferencedChildRootNodes(
  nodes: readonly Descendant[],
  roots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  seenRoots = new Set<string>()
): Descendant[] {
  if (!roots) return [];
  const extra: Descendant[] = [];
  const walk = (list: readonly Descendant[]) => {
    for (const node of list) {
      if (!isElementNode(node)) continue;
      const { childRoots } = node as { readonly childRoots?: unknown };
      if (childRoots && typeof childRoots === 'object') {
        for (const rootKey of Object.values(
          childRoots as Record<string, unknown>
        )) {
          if (
            typeof rootKey === 'string' &&
            !seenRoots.has(rootKey) &&
            Object.hasOwn(roots, rootKey)
          ) {
            seenRoots.add(rootKey);
            const rootChildren = roots[rootKey];
            if (Array.isArray(rootChildren) && rootChildren.length > 0) {
              extra.push(...rootChildren);
              walk(rootChildren);
            }
          }
        }
      }
      if (node.children.length > 0) walk(node.children);
    }
  };
  walk(nodes);
  return extra;
}

function serializeNodesWithEditorMarkdown(
  editor: Editor,
  nodes: readonly Descendant[],
  lens?: AIVisibilityLens
): string {
  const mdEntry = editor.kit?.pluginsByKey?.get('markdown');
  const mdApi = mdEntry
    ? (editor.plugin(mdEntry.handle).api as
        | {
            readonly serialize?: (
              options?: Readonly<{ readonly document?: DocumentValue }>
            ) => unknown;
          }
        | undefined)
    : undefined;
  const fullProjected = projectDocumentWithLens(editor.read.value(), lens);
  const serializeOne = (targetNodes: readonly Descendant[]): string => {
    const doc: DocumentValue = {
      children: targetNodes,
      ...(fullProjected.roots ? { roots: fullProjected.roots } : {}),
    };
    if (typeof mdApi?.serialize === 'function') {
      try {
        const res = mdApi.serialize({ document: doc }) as
          | string
          | { readonly data?: unknown; readonly markdown?: unknown }
          | undefined;
        if (typeof res === 'string') return res;
        if (res && typeof res === 'object') {
          if (typeof res.data === 'string') return res.data;
          if (typeof res.markdown === 'string') return res.markdown;
        }
      } catch {
        // Fallback to standalone markdown serializer
      }
    }
    return serializeMarkdown(targetNodes);
  };

  const primary = serializeOne(nodes);
  if (primary.trim().length > 0) return primary;

  const childRootNodes = collectReferencedChildRootNodes(
    nodes,
    fullProjected.roots
  );
  if (childRootNodes.length === 0) return primary;

  const flattenToTextBlocks = (list: readonly Descendant[]): Descendant[] => {
    const out: Descendant[] = [];
    for (const item of list) {
      if (!isElementNode(item)) continue;
      if (item.children.some((c) => isElementNode(c))) {
        out.push(...flattenToTextBlocks(item.children));
      } else if (getPlainText([item]).trim().length > 0) {
        out.push(item);
      }
    }
    return out;
  };
  const blocks = flattenToTextBlocks(childRootNodes);
  return blocks.length > 0 ? serializeOne(blocks) : primary;
}

export function hasEditableAISelection(
  editor: Editor,
  refs?: HasEditableAISelectionRefs
): boolean {
  if (isEditorReadOnly(editor) || isLensReadOnly(refs?.lens)) return false;
  const { byReadIndex, readNodes, root, sel } = resolveSelectionContext(
    editor,
    refs?.lens
  );
  if (!sel || readNodes.length === 0) return false;

  const checkReadIndex = (readIdx: number): boolean => {
    if (readIdx < 0 || readIdx >= readNodes.length) return false;
    const entry = byReadIndex.get(readIdx);
    if (!entry || entry.rawIndex < 0) return false;
    if (
      isCustomLens(refs?.lens) &&
      hasHiddenLensDescendant(entry.rawNode, entry.projectedNode)
    ) {
      return false;
    }
    const rawBlockPath: Path = [entry.rawIndex];
    return (
      !isPathLockedOnEditor(editor, rawBlockPath, root) &&
      !refs?.lockedBlocks?.some(
        (lb) =>
          pathEquals(lb.path, rawBlockPath) ||
          pathIsAncestor(lb.path, rawBlockPath) ||
          pathEquals(lb.path, [readIdx]) ||
          pathIsAncestor(lb.path, [readIdx])
      )
    );
  };

  if (refs?.tableCells) {
    if (refs.tableCells.length === 0) return false;
    return refs.tableCells.some(
      (cellRef) => !isPathLockedOnEditor(editor, cellRef.path, root)
    );
  }

  if (sel.kind === 'grid') {
    if (!Array.isArray(sel.tablePath) || sel.tablePath.length === 0) {
      return false;
    }
    if (isPathLockedOnEditor(editor, sel.tablePath, root)) return false;
    const gridPaths = (sel as { readonly paths?: readonly Path[] }).paths;
    if (Array.isArray(gridPaths) && gridPaths.length > 0) {
      return gridPaths.some((p) => !isPathLockedOnEditor(editor, p, root));
    }
    return true;
  }

  if (SelectionApi.isNode(sel)) {
    if (sel.paths.length === 0) return false;
    const sortedTopIndices = [...new Set(sel.paths.map((p) => p[0]))]
      .filter((idx): idx is number => typeof idx === 'number')
      .toSorted((a, b) => a - b);
    for (let i = 1; i < sortedTopIndices.length; i += 1) {
      if (sortedTopIndices[i] !== sortedTopIndices[i - 1] + 1) {
        return false;
      }
    }
    return sel.paths.some((p) => {
      const idx = p[0];
      if (typeof idx !== 'number' || !checkReadIndex(idx)) return false;
      const entry = byReadIndex.get(idx);
      return Boolean(
        entry &&
        entry.rawIndex >= 0 &&
        !isPathLockedOnEditor(editor, [entry.rawIndex, ...p.slice(1)], root)
      );
    });
  }

  if (
    !RangeApi.isRange(sel) ||
    !editor.read.node(sel.anchor.path, root) ||
    !editor.read.node(sel.focus.path, root)
  ) {
    return false;
  }
  const [start, end] = RangeApi.edges(sel);
  const startIdx = start.path[0] ?? 0;
  const endIdx = end.path[0] ?? startIdx;
  if (startIdx < 0 || endIdx >= readNodes.length) return false;
  if (startIdx === endIdx) {
    if (!checkReadIndex(startIdx)) return false;
    const entry = byReadIndex.get(startIdx);
    if (!entry || entry.rawIndex < 0) return false;
    const rawStartPath: Path = [entry.rawIndex, ...start.path.slice(1)];
    const rawEndPath: Path = [entry.rawIndex, ...end.path.slice(1)];
    return (
      !isPathLockedOnEditor(editor, rawStartPath, root) ||
      !isPathLockedOnEditor(editor, rawEndPath, root)
    );
  }
  for (let i = startIdx; i <= endIdx; i += 1) {
    if (checkReadIndex(i)) return true;
  }
  return false;
}

/** Parses and validates raw JSON or object input into typed editor edits. */
export function parseEditorEdits(
  raw: unknown,
  options?: Readonly<{
    blocks?: Readonly<Record<string, EditorBlockToolSchema>>;
  }>
): ParseEditorEditsResult {
  return parseEditorEditsStrict(raw, options?.blocks);
}

/** Resolves extracted AI context record references through matching record providers. */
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
  const bracketRe = /\[[^[\]\r\n]{1,64}\]|<[^<>\r\n]{1,64}>/g;
  let m: RegExpExecArray | null;
  while ((m = bracketRe.exec(b)) !== null) {
    if (!a.includes(m[0])) {
      hasBracketToken = true;
      mask.fill(1, m.index, m.index + m[0].length);
    }
  }
  if (!hasBracketToken && !/\s/.test(b) && !a.includes(b)) return mask.fill(1);
  const wordRe = /\S+/g;
  while ((m = wordRe.exec(b)) !== null) {
    if (!m[0].includes('[') && !m[0].includes('<') && !a.includes(m[0])) {
      mask.fill(1, m.index, m.index + m[0].length);
    }
  }
  return mask;
}

function findLongestCommonSubstring(a: string, b: string) {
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
  if (rawOffset >= rawEnd - suf) return projEnd - (rawEnd - rawOffset);
  const midRS = rawStart + pre;
  const midRE = rawEnd - suf;
  const midPS = projStart + pre;
  const midPE = projEnd - suf;
  const lcs = findLongestCommonSubstring(
    rawText.slice(midRS, midRE),
    projText.slice(midPS, midPE)
  );
  if (!lcs) return isEnd ? midPE : midPS;
  const aS = midRS + lcs.aIdx;
  const bS = midPS + lcs.bIdx;
  if (rawOffset < aS) {
    return mapRawOffsetInSlice(
      rawText,
      projText,
      midRS,
      aS,
      midPS,
      bS,
      rawOffset,
      isEnd
    );
  }
  if (rawOffset <= aS + lcs.len) return bS + (rawOffset - aS);
  return mapRawOffsetInSlice(
    rawText,
    projText,
    aS + lcs.len,
    midRE,
    bS + lcs.len,
    midPE,
    rawOffset,
    isEnd
  );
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

function resolveSelectionContext(editor: Editor, lens?: AIVisibilityLens) {
  const sel = editor.read.selection();
  const root = sel ? normalizeRoot(SelectionApi.root(sel)) : undefined;
  const readNodes = readRootNodesSafe(editor.read.value(), root);
  const { byReadIndex } = projectBlocksForTarget(editor, lens, root);
  return { byReadIndex, readNodes, root, sel };
}

/** Serializes selected editor blocks to markdown with locked block placeholders. */
export function serializeAIEditContext(
  editor: Editor,
  options?: SerializeAIEditContextOptions
): SerializedAIEditContext {
  const { byReadIndex, readNodes, root, sel } = resolveSelectionContext(
    editor,
    options?.lens
  );
  const [startIdx, endIdx] = resolveSelectionBlockBounds(
    sel,
    readNodes.length
  ) ?? [0, readNodes.length - 1];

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

  // Partial intra-block selection: serialize only the trimmed inline selection
  if (
    sel &&
    RangeApi.isRange(sel) &&
    !RangeApi.isCollapsed(sel) &&
    startIdx === endIdx
  ) {
    const entry = byReadIndex.get(startIdx);
    if (entry && isElementNode(entry.projectedNode)) {
      const rawPath: Path = [entry.rawIndex >= 0 ? entry.rawIndex : startIdx];
      const providedRef =
        providedByPath.get(rawPath.join(',')) ??
        providedByPath.get(String(startIdx));
      const locked =
        entry.rawIndex < 0 ||
        providedRef !== undefined ||
        isPathLockedOnEditor(editor, rawPath, root);
      const isTextBearing =
        entry.projectedNode.children.length > 0 &&
        entry.projectedNode.children.every(
          (child) =>
            isTextNode(child) ||
            (isElementNode(child) && INLINE_TEXT_ELEMENT_TYPES.has(child.type))
        );
      if (!locked && isTextBearing) {
        const [rawStart, rawEnd] = RangeApi.edges(sel);
        const fullText = getPlainText([entry.projectedNode]);
        const sliced = sliceNodeTextRange(
          entry.projectedNode,
          [startIdx],
          rawStart,
          rawEnd
        );
        if (sliced && isElementNode(sliced)) {
          const slicedText = getPlainText([sliced]);
          if (slicedText.length > 0 && slicedText.length < fullText.length) {
            const trimmedChildren = sliced.children.map((child) =>
              cloneValue(child)
            );
            const firstChild = trimmedChildren[0];
            if (firstChild && isTextNode(firstChild)) {
              trimmedChildren[0] = {
                ...firstChild,
                text: firstChild.text.trimStart(),
              };
            }
            const lastIdx = trimmedChildren.length - 1;
            const lastChild = trimmedChildren[lastIdx];
            if (lastChild && isTextNode(lastChild)) {
              trimmedChildren[lastIdx] = {
                ...lastChild,
                text: lastChild.text.trimEnd(),
              };
            }
            const inlineParagraph: ElementNode = {
              children: trimmedChildren,
              type: 'paragraph',
            };
            return Object.freeze({
              lockedContext: '',
              markdown: serializeNodesWithEditorMarkdown(
                editor,
                [inlineParagraph],
                options?.lens
              ).trim(),
              refs: Object.freeze([]),
            });
          }
        }
      }
    }
  }

  const parts: string[] = [];
  const lockedSummaries: string[] = [];
  const refs: AILockedBlockRef[] = [];
  let unlockedRun: Descendant[] = [];

  const flushUnlocked = () => {
    if (unlockedRun.length === 0) return;
    const md = serializeNodesWithEditorMarkdown(
      editor,
      unlockedRun,
      options?.lens
    ).trim();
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

/** Serializes the active editor selection to markdown with optional selection markers. */
export function serializeAISelectionMarkdown(
  editor: Editor,
  options?: SerializeAISelectionMarkdownOptions
): string {
  const { byReadIndex, readNodes, sel } = resolveSelectionContext(
    editor,
    options?.lens
  );
  if (!sel || readNodes.length === 0) return '';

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
    return picked.length > 0
      ? serializeNodesWithEditorMarkdown(editor, picked, options?.lens)
      : '';
  }

  if (!RangeApi.isRange(sel)) return '';

  const [rawStart, rawEnd] = RangeApi.edges(sel);
  const [startIdx, endIdx] = resolveSelectionBlockBounds(
    sel,
    readNodes.length
  ) ?? [0, readNodes.length - 1];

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
  const mapPoint = (pt: Point, isEnd: boolean) => {
    const e = entryByIdx.get(pt.path[0] ?? -1);
    return e
      ? mapSelectionPointToProjected(pt, e.sourceNode, e.node, isEnd)
      : pt;
  };
  const start = mapPoint(rawStart, false);
  const end = mapPoint(rawEnd, true);

  const expanded = !RangeApi.isCollapsed(sel);
  if (options?.includeSelectionMarkers && expanded) {
    const blocks = selectedEntries.map((e) => e.node);
    const posByIdx = new Map(selectedEntries.map((e, pos) => [e.idx, pos]));
    for (const [marker, point] of [
      [SELECTION_END_MARKER, end],
      [SELECTION_START_MARKER, start],
    ] as const) {
      const pos = posByIdx.get(point.path[0] ?? -1);
      if (pos !== undefined) {
        blocks[pos] = spliceMarkerIntoNode(
          blocks[pos],
          point.path.slice(1),
          point.offset,
          marker
        );
      }
    }
    return serializeNodesWithEditorMarkdown(editor, blocks, options?.lens)
      .replace(/\\?<Selection\\?>/g, SELECTION_START_MARKER)
      .replace(/\\?<\/Selection\\?>/g, SELECTION_END_MARKER);
  }
  if (expanded) {
    const sliced = selectedEntries
      .map((e) => sliceNodeTextRange(e.node, [e.idx], start, end))
      .filter((s): s is Descendant => s !== null);
    return sliced.length > 0
      ? serializeNodesWithEditorMarkdown(editor, sliced, options?.lens)
      : '';
  }
  return serializeNodesWithEditorMarkdown(
    editor,
    selectedEntries.map((e) => e.node),
    options?.lens
  );
}

/** Reads editable workspace blocks visible through the configured AI visibility lens. */
export function readWorkspaceAiEditableBlocks(
  editor: Editor,
  options: Readonly<{
    authorId: string;
    lens: AIVisibilityLens;
    limit?: number;
  }>
): readonly EditorReadBlock[] {
  const agent = createEditorAgent(editor, options);
  try {
    const res = agent.executeSync('editor_read', {
      limit: options.limit ?? 200,
    });
    return res.ok && res.kind === 'read' ? res.blocks : [];
  } finally {
    agent.dispose();
  }
}

/** Marks read blocks that currently contain pending authored suggestions. */
export function annotatePendingAuthoredBlocks(
  editor: Editor,
  blocks: readonly EditorReadBlock[],
  options?: Readonly<{ lens?: AIVisibilityLens }>
): readonly WorkspaceAiSnapshotBlock[] {
  const { byRawIndex, projectedDoc } = projectBlocksForTarget(
    editor,
    options?.lens
  );
  const pendingIds = new Set<string>();
  for (const sug of readPendingSuggestionsFromDoc(projectedDoc)) {
    if (normalizeRoot(sug.root) !== undefined) continue;
    const entry =
      sug.path[0] !== undefined ? byRawIndex.get(sug.path[0]) : undefined;
    if (entry) pendingIds.add(entry.blockId);
  }
  return pendingIds.size === 0
    ? blocks
    : blocks.map((b) =>
        pendingIds.has(b.id) ? { ...b, hasPendingSuggestion: true } : b
      );
}

/** Extracts deduplicated external context record references from editor blocks. */
export function readWorkspaceAiRecordRefs(
  editor: Editor,
  options?: Readonly<{
    authorId?: string;
    lens?: AIVisibilityLens;
    limit?: number;
    maxRecords?: number;
    recordProviders?: readonly AIContextRecordProvider[];
  }>
): readonly AIContextRecordRef[] {
  const providers = options?.recordProviders;
  if (!providers?.length) return [];
  const limit = options?.limit ?? 200;
  const maxRecords = options?.maxRecords ?? 100;
  const refs: AIContextRecordRef[] = [];
  const seen = new Set<string>();
  const topBlocks = editor.read.children().slice(0, limit);
  const walk = (nodes: readonly Descendant[], basePath: Path) => {
    for (let i = 0; i < nodes.length && refs.length < maxRecords; i += 1) {
      const node = nodes[i];
      if (!isElementNode(node)) continue;
      const path = [...basePath, i];
      const blockId = getBlockIdAt(node, i);
      for (const provider of providers) {
        const extracted = provider.extract?.({
          blockId,
          node,
          path,
          read: editor.read,
        });
        if (!extracted) continue;
        for (const ref of Array.isArray(extracted) ? extracted : [extracted]) {
          const metaKey = ref.metadata ? JSON.stringify(ref.metadata) : '';
          const key = `${ref.kind}:${ref.id}:${metaKey}`;
          if (seen.has(key)) continue;
          seen.add(key);
          refs.push(ref);
          if (refs.length >= maxRecords) return;
        }
      }
      walk(node.children, path);
    }
  };
  walk(topBlocks, []);
  return refs;
}

/** Captures a projected workspace snapshot of blocks, markdown, and context refs. */
export function readWorkspaceAiEditorSnapshot(
  editor: Editor,
  options: ReadWorkspaceAiEditorSnapshotOptions
): WorkspaceAiEditorSnapshot {
  const rawBlocks = readWorkspaceAiEditableBlocks(editor, options);
  const blocks = annotatePendingAuthoredBlocks(editor, rawBlocks, {
    lens: options.lens,
  });
  const recordRefs = readWorkspaceAiRecordRefs(editor, options);
  const markdown = rawBlocks
    .map((block) => block.markdown)
    .filter(Boolean)
    .join('\n\n');
  return {
    blocks,
    markdown,
    recordRefs,
  };
}

/** Execution lifecycle status of a displayed AI tool activity item. */
export type AIToolActivityStatus = 'done' | 'error' | 'running';

/** Status record describing a single AI tool invocation for UI display. */
export type AIToolActivity = Readonly<{
  counts?: Readonly<{ blocks?: number; pages?: number; records?: number }>;
  detail?: string;
  id: string;
  items?: readonly string[];
  label?: string;
  name: string;
  status: AIToolActivityStatus;
}>;

/** AI tool activity record narrowed to a completed done or error status. */
export type SettledAIToolActivity<T extends AIToolActivity = AIToolActivity> =
  Omit<T, 'status'> &
    Readonly<{
      status: Exclude<AIToolActivityStatus, 'running'>;
    }>;

/** Final turn outcome used when settling running AI tool activity labels. */
export type AIToolActivityTurnOutcome = 'aborted' | 'done' | 'error';

/** Options specifying the turn outcome when finalizing AI tool activities. */
export type FinalizeAIToolActivitiesOptions = Readonly<{
  outcome?: AIToolActivityTurnOutcome;
}>;

const TRAILING_ELLIPSIS_RE = /\s*(?:\.{3}|…)\s*$/u;
const LEADING_WORD_RE = /^([A-Za-z]+)(.*)$/u;

const PROGRESSIVE_VERB_ROWS =
  'analyzing:analyze:Analyzed calling:call:Called checking:check:Checked creating:create:Created deleting:delete:Deleted drafting:draft:Drafted editing:edit:Edited fetching:fetch:Fetched finding:find:Found generating:generate:Generated loading:load:Loaded opening:open:Opened proposing:propose:Proposed querying:query:Queried reading:read:Read refreshing:refresh:Refreshed running:run:Ran saving:save:Saved searching:search:Searched sending:send:Sent summarizing:summarize:Summarized syncing:sync:Synced updating:update:Updated verifying:verify:Verified writing:write:Wrote';
let progressiveVerbMap: Map<string, readonly [string, string]> | undefined;
const lookupProgressiveVerb = (word: string) => {
  if (!progressiveVerbMap) {
    progressiveVerbMap = new Map(
      PROGRESSIVE_VERB_ROWS.split(' ').map((r) => {
        const [k, b, p] = r.split(':');
        return [k, [b, p] as const];
      })
    );
  }
  return progressiveVerbMap.get(word);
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
    const verb = lookupProgressiveVerb(word.toLowerCase());
    if (verb) {
      if (outcome === 'done') return `${verb[1]}${rest}`;
      if (outcome === 'error') return `Could not ${verb[0]}${rest}`;
      return `Stopped ${word.toLowerCase()}${rest}`;
    }
  }
  if (outcome === 'done') return trimmed;
  if (outcome === 'error') {
    return /\bfailed$/iu.test(trimmed) ? trimmed : `${trimmed} failed`;
  }
  return /\bstopped$/iu.test(trimmed) ? trimmed : `${trimmed} stopped`;
};

/** Inserts or replaces an AI tool activity entry by matching ID. */
export const upsertAIToolActivity = <T extends AIToolActivity>(
  tools: readonly T[],
  tool: T
): T[] =>
  tools.some((item) => item.id === tool.id)
    ? tools.map((item) => (item.id === tool.id ? tool : item))
    : [...tools, tool];

/** Transitions a running AI tool activity to done or error with past-tense label. */
export const finalizeAIToolActivity = <T extends AIToolActivity>(
  tool: T,
  options?: FinalizeAIToolActivitiesOptions
): SettledAIToolActivity<T> => {
  if (tool.status !== 'running') return tool as T & SettledAIToolActivity<T>;
  const outcome = options?.outcome ?? 'done';
  return {
    ...tool,
    ...(tool.label !== undefined
      ? { label: settleToolLabel(tool.label, outcome) }
      : {}),
    status: outcome === 'done' ? 'done' : 'error',
  };
};

/** Settles every still-running AI tool activity entry in a list. */
export const finalizeAIToolActivities = <T extends AIToolActivity>(
  tools: readonly T[],
  options?: FinalizeAIToolActivitiesOptions
): ReadonlyArray<SettledAIToolActivity<T>> =>
  tools.every((t) => t.status !== 'running')
    ? (tools as ReadonlyArray<T & SettledAIToolActivity<T>>)
    : tools.map((tool) => finalizeAIToolActivity(tool, options));
