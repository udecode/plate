import type {
  Descendant,
  Editor,
  ElementNode as Element,
  Path,
  Range,
} from '../../core';
import type {
  InkPassageCluster,
  InkPassageMark,
  InkPassageSvg,
  InkPassageSvgSuggestion,
  InkPassageWord,
} from '../ink';
import type { EditorBranch, MutationBudget } from './aiDraftRuntime.internal';
import type { AIVisibilityLens } from './aiPolicy.internal';
import type {
  AIContextRecordProvider,
  AIContextRecordRef,
} from './aiRecords.internal';

export type CommentChangeTargetStatus =
  | 'accepted'
  | 'contested'
  | 'deleted'
  | 'pending'
  | 'rejected'
  | 'unavailable';

export type CommentChangeMember = Readonly<{
  id: string;
  incarnations?: readonly string[];
}>;

export type CommentAttachment =
  | Readonly<{
      elementId: string | null;
      quote: string;
      range: Range;
      status: 'attached';
      type: 'range';
    }>
  | Readonly<{ status: 'unavailable'; type: 'range' }>
  | Readonly<{
      activeChangeId: string | null;
      groupId: string | null;
      id: string;
      incarnation?: string;
      locations: ReadonlyArray<Readonly<{ changeId: string; range: Range }>>;
      members?: readonly CommentChangeMember[];
      ranges: readonly Range[];
      status: CommentChangeTargetStatus;
      type: 'change';
    }>;

type CommentMessage = Readonly<{
  body: readonly Descendant[];
  createdAt: string;
  editedAt?: string;
  id: string;
  userId: string;
}>;

export type CommentThread = Readonly<{
  createdAt: string;
  data?: Readonly<Record<string, unknown>>;
  excerpt: string;
  id: string;
  messages: readonly CommentMessage[];
  resolution: Readonly<{
    resolvedAt: string | null;
    userId: string | null;
  }> | null;
  resolved?: boolean;
  target:
    | Readonly<{ type: 'range' }>
    | Readonly<{
        id: string;
        incarnation?: string;
        members?: readonly CommentChangeMember[];
        type: 'change';
      }>;
  userId: string;
}>;

export type CommentMutationResult<T = undefined> =
  | Readonly<{ status: 'applied'; value: T }>
  | Readonly<{ status: 'aborted' }>
  | Readonly<{ reason: string; status: 'invalid' }>
  | Readonly<{ code?: string; status: 'rejected' }>
  | Readonly<{ status: 'stale' }>;

export type CommentsPluginApi = Readonly<{
  attachment: (threadId: string) => CommentAttachment | null | undefined;
  createThread: (
    input: Readonly<{
      body: readonly Element[] | string;
      data?: Readonly<Record<string, unknown>>;
      history?: 'record' | 'skip';
      id?: string;
      signal?: AbortSignal;
      target:
        | Readonly<{
            id: string;
            members?: readonly CommentChangeMember[];
            type: 'change';
          }>
        | Readonly<{
            id: string;
            occurrence?: number;
            projection?: 'accepted' | 'proposed' | 'stored';
            quote?: string;
            root?: string;
            type: 'element';
          }>;
    }>
  ) => Promise<CommentMutationResult<string>>;
  edit: (
    threadId: string,
    messageId: string,
    body: readonly Element[] | string,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<CommentMutationResult>;
  getThread: (threadId: string) => CommentThread | undefined;
  getThreads: () => readonly CommentThread[];
  idsAt: (path: Path) => readonly string[];
  removeMessage: (
    threadId: string,
    messageId: string,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<CommentMutationResult>;
  reopen: (
    threadId: string,
    options?: Readonly<{ history?: 'record' | 'skip'; signal?: AbortSignal }>
  ) => Promise<CommentMutationResult>;
  reply: (
    threadId: string,
    body: readonly Element[] | string,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<CommentMutationResult>;
  resolve: (
    threadId: string,
    options?: Readonly<{ history?: 'record' | 'skip'; signal?: AbortSignal }>
  ) => Promise<CommentMutationResult>;
}>;

/** Tool metadata hints exposed to model clients and browser tool hosts. */
export type EditorToolAnnotation = Readonly<{
  consequentialHint: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  readOnlyHint: boolean;
  untrustedContentHint: true;
}>;

/** Framework-agnostic JSON Schema descriptor for one editor agent tool. */
export type EditorToolDefinition = Readonly<{
  annotations: EditorToolAnnotation;
  /** Front-loaded purpose and key argument names within the first 160 ASCII bytes. */
  description: string;
  idempotent: boolean;
  inputSchema: Readonly<Record<string, unknown>>;
  name: string;
  readOnly: boolean;
  /** Optional human-readable label forwarded to WebMCP hosts. */
  title?: string;
  writes: boolean;
}>;

/** Write capability ceiling for an editor agent (`'suggest'` by default). */
export type EditorAgentAccess = 'edit' | 'suggest';

/** High-level activity state advertised by an editor agent's ephemeral presence. */
export type EditorAgentPresenceState =
  | 'idle'
  | 'reading'
  | 'thinking'
  | 'writing';

/** Ephemeral live presence snapshot exposed by an editor agent. */
export type EditorAgentPresence = Readonly<{
  actor: string;
  meta?: Readonly<Record<string, unknown>>;
  selection: Range | null;
  state: EditorAgentPresenceState;
}>;

/** Wire point reference used by `SyncServerAgentHost.setPresence`. */
export type SyncServerAgentPresencePoint = Readonly<{
  id: string;
  offset: number;
  root?: string;
}>;

/** Wire selection reference used by `SyncServerAgentHost.setPresence`. */
export type SyncServerAgentPresenceSelection = Readonly<{
  anchor: SyncServerAgentPresencePoint;
  focus: SyncServerAgentPresencePoint;
}>;

/** Static JSON Schema descriptor for one structured block accepted by `editor_edit`. */
export type EditorBlockToolSchema = Readonly<{
  description?: string;
  inputSchema: Readonly<Record<string, unknown>>;
}>;

/** Read-only context passed to structured block tool `read` adapters. */
export type EditorBlockToolReadContext = Readonly<{
  read: Editor['read'];
}>;

/** Sanitization context passed to structured block tool `build` and `patch` adapters. */
export type EditorBlockToolWriteContext = Readonly<{
  allowRemoteMediaUrl: (url: string) => boolean;
  read: Editor['read'];
}>;

/**
 * Runtime adapter for building, patching, and reading one structured block type
 * through unified `editor_edit` and `editor_read`.
 */
export type EditorBlockToolAdapter = EditorBlockToolSchema &
  Readonly<{
    build: (
      input: unknown,
      ctx: EditorBlockToolWriteContext
    ) => Readonly<Record<string, unknown>> | null;
    patch?: (
      current: Element,
      input: unknown,
      ctx: EditorBlockToolWriteContext
    ) => Readonly<Record<string, unknown>> | null;
    read?: (
      element: Element,
      ctx: EditorBlockToolReadContext
    ) => Readonly<Record<string, unknown>> | null;
  }>;

/** Options controlling which tools `getEditorTools` returns and their name prefix. */
export type GetEditorToolsOptions = Readonly<{
  access?: EditorAgentAccess;
  blocks?: Readonly<Record<string, EditorBlockToolSchema>>;
  comments?: boolean;
  ink?: boolean;
  prefix?: string;
}>;

/** Structured machine-readable failure codes returned by editor agent tools. */
export type EditorToolErrorCode =
  | 'aborted'
  | 'conflict'
  | 'denied'
  | 'invalid'
  | 'locked'
  | 'not_found'
  | 'stale'
  | 'unchanged';

/** Structured failure receipt returned when an editor agent tool does not apply. */
export type EditorToolErrorResult = Readonly<{
  code: EditorToolErrorCode;
  ok: false;
  policyCode?: string;
  postRevision: string;
  preRevision: string;
  reason: string;
}>;

/** Lifecycle action accepted by the unified comment tool. */
export type EditorCommentAction =
  | 'create'
  | 'delete'
  | 'edit'
  | 'reopen'
  | 'reply'
  | 'resolve';

/** Serialized block entry returned by the read tool. */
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

/** Visibility-filtered active selection summary optionally returned by the read tool. */
export type EditorReadSelection = Readonly<{
  blockIds: readonly string[];
  collapsed: boolean;
  text?: string;
}>;

/** Result returned by the block-reading tool. */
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

/** Result returned by the text-search tool. */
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

/** Result returned by the pending-suggestions listing tool. */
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

/** Plain-text comment message entry returned by the comment-threads listing tool. */
export type EditorCommentEntry = Readonly<{
  authorId: string;
  body: string;
  createdAt: string;
  editedAt?: string;
  id: string;
}>;

/** Lean serialized thread entry returned by the comment-threads listing tool. */
export type EditorCommentThreadItem = Readonly<{
  attached: boolean;
  changeId?: string;
  changeStatus?: CommentChangeTargetStatus;
  elementId?: string;
  kind?: 'answer' | 'note' | 'question';
  messages: readonly EditorCommentEntry[];
  question?: string;
  quote?: string;
  resolved: boolean;
  resolvedAt?: string;
  threadId: string;
}>;

/** Result returned by the comment-threads listing tool. */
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

/** Rendered PNG image pair, mark boxes, and inline-void labels for one visible ink passage. */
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

/** One visible live ink passage returned by the opt-in ink reading tool. */
export type EditorInkPassage = Readonly<{
  blockId: string;
  clusters: readonly InkPassageCluster[];
  copy: string;
  image?: EditorInkPassageImage | null;
  marks: readonly InkPassageMark[];
  priorMarkIds?: readonly string[];
  revision: string;
  start: number;
  suggestions?: readonly InkPassageSvgSuggestion[];
  svg?: InkPassageSvg | null;
  text: string;
  words: readonly InkPassageWord[];
}>;

/** Result returned by the opt-in handwritten ink reading tool. */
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

/** Receipt returned by write tools (edit, withdraw suggestion, comment, set ink digitized). */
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

/** Discriminated union of every structured result an editor agent tool can return. */
export type EditorToolResult =
  | EditorCommentsListResult
  | EditorFindResult
  | EditorReadInkResult
  | EditorReadResult
  | EditorSuggestionsListResult
  | EditorWriteReceipt;

/** Normalized call envelope passed to authorization hooks (`allow`). */
export type EditorToolCall = Readonly<{
  editorId?: string;
  input: Readonly<Record<string, unknown>>;
  name: string;
  readOnly: boolean;
  writes: boolean;
}>;

/** Cached idempotency record storing a canonical payload fingerprint and tool result. */
export type EditorIdempotencyEntry = Readonly<{
  payloadHash: string;
  result: EditorToolResult;
}>;

/** Best-effort replay store consulted when `execute` receives an `idempotencyKey`. */
export type EditorIdempotencyStore = Readonly<{
  get: (
    key: string
  ) =>
    | EditorIdempotencyEntry
    | undefined
    | Promise<EditorIdempotencyEntry | undefined>;
  set: (key: string, entry: EditorIdempotencyEntry) => void | Promise<void>;
}>;

/** Structured lifecycle trace emitted before and after an `EditorAgent` tool call. */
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

/** Configuration for `createEditorAgent`. */
export type EditorAgentOptions = Readonly<{
  access?: EditorAgentAccess;
  allow?: (
    call: EditorToolCall,
    ctx: Readonly<{ signal?: AbortSignal }>
  ) => boolean | Promise<boolean>;
  allowRemoteMediaUrl?: (url: string) => boolean;
  authorId: string;
  blocks?: Readonly<Record<string, EditorBlockToolAdapter>>;
  budget?: MutationBudget;
  comments?: boolean;
  editorId?: string;
  idempotencyStore?: EditorIdempotencyStore;
  ink?: boolean;
  lens?: AIVisibilityLens;
  onTrace?: (event: EditorAgentTraceEvent) => void;
  prefix?: string;
  recordProviders?: readonly AIContextRecordProvider[];
}>;

/** Allowed block-edit modes for an `EditorEditItem`. */
export type EditorEditMode =
  | 'delete'
  | 'insert_after'
  | 'insert_before'
  | 'replace';

/** Write delivery mode for `editor_edit` and `LocalEditorAgent.commitBranch`. */
export type EditorEditDelivery = 'direct' | 'suggest';

/** Structured block payload accepted by `EditorEditItem` when block adapters are registered. */
export type EditorEditBlockInput = Readonly<{
  input: unknown;
  type: string;
}>;

/** Canonical block-addressed edit item accepted by `editor_edit` and `parseEditorEdits`. */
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

/** Result of parsing untrusted JSON or model output into canonical `EditorEditItem[]`. */
export type ParseEditorEditsResult =
  | Readonly<{ edits: readonly EditorEditItem[]; ok: true }>
  | Readonly<{ errors: readonly string[]; ok: false }>;

/** Options for committing a staged `EditorBranch` onto a local agent's target editor. */
export type EditorCommitBranchOptions = Readonly<{
  delivery?: EditorEditDelivery;
  expectedRevisions?: Readonly<Record<string, string>>;
  reason?: string;
}>;

/** Per-invocation execution controls for `EditorAgent.execute`. */
export type EditorAgentExecuteOptions = Readonly<{
  idempotencyKey?: string;
  signal?: AbortSignal;
}>;

/** Serialized headless document agent bound to one editor and visibility policy. */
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

/** Local editor agent with synchronous tool execution and staged branch commit. */
export type LocalEditorAgent = EditorAgent &
  Readonly<{
    commitBranch: (
      branch: EditorBranch,
      options?: EditorCommitBranchOptions
    ) => EditorWriteReceipt;
    executeSync: (
      name: string,
      input?: Readonly<Record<string, unknown>>
    ) => EditorToolResult;
  }>;
