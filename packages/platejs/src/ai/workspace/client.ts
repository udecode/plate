import type { WorkspaceAiAttachmentPayload } from './attachments';
import type {
  PageAgentAccessSettings,
  PageAgentGrant,
  WorkspaceAgentAccessLevel,
  WorkspaceAiApprovalMode,
  WorkspaceMemberRole,
} from './workspace-01';

/** Composer modes that reshape a Workspace AI turn's instructions and tools. */
export const WORKSPACE_AI_CHAT_MODES = [
  'research',
  'slides',
  'spreadsheets',
  'visualize',
] as const;

/** Built-in Workspace AI composer mode union. */
export type WorkspaceAiChatMode = (typeof WORKSPACE_AI_CHAT_MODES)[number];

/** Page-scoped actor identity passed to Workspace AI access and grant helpers. */
export type WorkspaceAiActor = Readonly<{
  id: string;
  pageAccess: WorkspaceAgentAccessLevel;
  role: WorkspaceMemberRole;
}>;

/** Workspace mutations returned after an AI turn or approved tool execution. */
export type WorkspaceAiMutations = Readonly<{
  createdPageIds?: readonly string[];
  updatedDatabaseIds?: readonly string[];
  updatedPageIds?: readonly string[];
}>;

/** Result returned by an approved Workspace AI tool call. */
export type WorkspaceAiToolResult = Readonly<{
  detail: string;
  ok: boolean;
  pageId?: string;
  workspaceMutations?: WorkspaceAiMutations;
}>;

/** Wire payload sent to `/chat/stream` for one Workspace AI conversation turn. */
export type WorkspaceAiChatTurn<TMode extends string = WorkspaceAiChatMode> =
  Readonly<{
    activePageId: string | null;
    activePageTitle: string;
    activeTabTitle?: string;
    approvalMode: WorkspaceAiApprovalMode;
    attachedPages: ReadonlyArray<
      Readonly<{ id: string; markdown: string; title: string }>
    >;
    attachments?: readonly WorkspaceAiAttachmentPayload[];
    blocks: readonly unknown[];
    /** Saved connectors to offer this turn; only connected ones are used. */
    connectorIds?: readonly string[];
    documentTabs?: readonly unknown[];
    /** Incognito turns omit persistent memory writes. */
    incognito?: boolean;
    messages: ReadonlyArray<
      Readonly<{ role: 'assistant' | 'user'; text: string }>
    >;
    mode?: TMode;
    model?: string;
    prompt: string;
    recordRefs?: readonly unknown[];
    systemInstructions?: string;
    threadId?: string;
    webSearch?: boolean;
  }>;

/** Final streamed Workspace AI reply before `edits` are parsed by `parseEditorEdits`. */
export type WorkspaceAiStreamedReply<
  TReply = Readonly<Record<string, unknown>>,
> = Omit<TReply, 'edits'> &
  Readonly<{
    edits?: readonly unknown[];
    model?: string;
    workspaceMutations?: WorkspaceAiMutations;
  }>;

/** Builds consistent cache keys for Workspace AI threads, tools, and page agent access queries. */
export const createWorkspaceAiQueryKeys = <
  TPrefix extends string = 'workspace-ai',
>(
  prefix: TPrefix = 'workspace-ai' as TPrefix
) => ({
  agentAccess: (pageId: string) => [prefix, 'agent-access', pageId] as const,
  threads: [prefix, 'threads'] as const,
  tools: [prefix, 'tools'] as const,
});

/** Stored Workspace AI thread envelope associating a thread with its originating page. */
export type StoredWorkspaceAiThread<TThread = Readonly<{ id: string }>> =
  TThread & Readonly<{ pageId: string | null }>;

/** Stored Workspace AI automation/memory bundle persisted per user. */
export type StoredWorkspaceAiTools<
  TConnector = unknown,
  TMemory = unknown,
  TSkill = unknown,
  TTask = unknown,
  TDecision = unknown,
> = Readonly<{
  connectors: readonly TConnector[];
  memories: readonly TMemory[];
  skills: readonly TSkill[];
  tasks: readonly TTask[];
  toolOverrides: Readonly<Record<string, TDecision>>;
  updatedAtMs: number;
}>;

/** Structured HTTP or stream error returned by a Workspace AI backend. */
export class WorkspaceAiClientError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(status: number, code: string, message?: string) {
    super(message ?? code);
    this.name = 'WorkspaceAiClientError';
    this.code = code;
    this.status = status;
  }
}

/** Returns true when the server reported an unconfigured AI gateway (`503`). */
export const isWorkspaceAiMissingKeyError = (error: unknown): boolean =>
  error instanceof WorkspaceAiClientError &&
  error.status === 503 &&
  error.code === 'ai-gateway-not-configured';

/** Returns true when an error message reads as human-facing copy rather than an opaque code. */
export const isHumanWorkspaceAiErrorMessage = (value: string): boolean =>
  Boolean(value) && !/^http-\d+$/.test(value) && /\s/.test(value);

/** Customization options for `formatWorkspaceAiClientError`. */
export type FormatWorkspaceAiClientErrorOptions = Readonly<{
  codeMessages?: Readonly<Record<string, string>>;
  fallbackMessage?: (error: WorkspaceAiClientError) => string;
  rateLimitMessage?: string;
  unavailableMessage?: string;
}>;

/** Default neutral user-facing messages for standard Workspace AI HTTP error codes. */
export const DEFAULT_WORKSPACE_AI_CLIENT_ERROR_MESSAGES: Readonly<
  Record<string, string>
> = {
  'ai-gateway-not-configured': 'Workspace AI is not set up on this server.',
  'attachments-too-large':
    'Attachments exceed your plan limit (up to 2 files, 512 KB per image/PDF, 1 PDF max).',
  'no-page-access':
    "Workspace AI can't read this page yet. Ask the page owner to allow it in Share > Agent access.",
  'not-found': "Workspace AI can't read this page.",
  'payload-too-large':
    'Message or attachments are too large for your plan. Try smaller files or fewer attachments.',
  'pdf-limit-exceeded': 'Free plan supports 1 PDF attachment per message.',
  'too-many-attachments':
    'Too many attachments for your plan (maximum 2 files).',
};

/** Normalizes a `WorkspaceAiClientError` into user-facing copy without double-wrapping 429/503 messages. */
export const formatWorkspaceAiClientError = (
  error: WorkspaceAiClientError,
  options?: FormatWorkspaceAiClientErrorOptions
): string => {
  const mapped =
    options?.codeMessages?.[error.code] ??
    DEFAULT_WORKSPACE_AI_CLIENT_ERROR_MESSAGES[error.code];

  if (mapped) return mapped;

  if (error.status === 429 || error.status === 503) {
    if (isHumanWorkspaceAiErrorMessage(error.message)) return error.message;

    return error.status === 429
      ? (options?.rateLimitMessage ?? 'Rate limit exceeded. Try again later.')
      : (options?.unavailableMessage ??
          'Workspace AI is temporarily unavailable. Try again shortly.');
  }

  if (error.message && error.message !== error.code) {
    return error.message;
  }

  return (
    options?.fallbackMessage?.(error) ??
    `Workspace AI could not answer (${error.code}). Try again.`
  );
};

const DEFAULT_AI_BLOCK_REFRESH_STATUS_MESSAGES: Readonly<
  Record<number, string>
> = {
  403: 'You need edit access to refresh AI blocks.',
  429: 'AI is busy. Try again in a minute.',
  503: 'AI is temporarily unavailable. Try again shortly.',
};

/** Customization options for `formatAiBlockRefreshError`. */
export type FormatAiBlockRefreshErrorOptions = Readonly<{
  fallbackMessage?: string;
  missingKeyMessage?: string;
  statusMessages?: Readonly<Record<number, string>>;
}>;

/** Normalizes a `WorkspaceAiClientError` thrown during an AI Block refresh stream. */
export const formatAiBlockRefreshError = (
  error: WorkspaceAiClientError,
  options?: FormatAiBlockRefreshErrorOptions
): string => {
  if (isWorkspaceAiMissingKeyError(error)) {
    return options?.missingKeyMessage ?? 'AI is not set up on this server.';
  }

  if (
    (error.status === 429 || error.status === 503) &&
    isHumanWorkspaceAiErrorMessage(error.message)
  ) {
    return error.message;
  }

  return (
    options?.statusMessages?.[error.status] ??
    DEFAULT_AI_BLOCK_REFRESH_STATUS_MESSAGES[error.status] ??
    options?.fallbackMessage ??
    'Refresh failed. Try again.'
  );
};

/** Reads a newline-delimited JSON stream, invoking `onEvent` for each non-empty JSON line. */
export const readNdjsonStream = async <TEvent>(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: TEvent) => void
): Promise<void> => {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const flushLine = (line: string) => {
    const trimmed = line.trim();

    if (!trimmed) return;

    onEvent(JSON.parse(trimmed) as TEvent);
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();

      buffer += decoder.decode(value, { stream: !done });

      const lines = buffer.split('\n');

      buffer = lines.pop() ?? '';
      for (const line of lines) flushLine(line);
      if (done) break;
    }

    flushLine(buffer);
  } finally {
    reader.releaseLock();
  }
};

/** Reads an `event:`/`data:` Server-Sent Events stream, invoking `onFrame` with parsed JSON payloads. */
export const readSseStream = async (
  body: ReadableStream<Uint8Array>,
  onFrame: (event: string, data: unknown) => void
): Promise<void> => {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const flushFrame = (frame: string) => {
    let event = 'message';
    const data: string[] = [];

    for (const rawLine of frame.split(/\r?\n/)) {
      if (rawLine.startsWith('event:')) {
        event = rawLine.slice(6).trim();
      } else if (rawLine.startsWith('data:')) {
        data.push(rawLine.slice(5).trimStart());
      }
    }

    if (data.length > 0) {
      onFrame(event, JSON.parse(data.join('\n')));
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();

      buffer += decoder.decode(value, { stream: !done });

      const frames = buffer.split(/\r?\n\r?\n/);

      buffer = frames.pop() ?? '';
      for (const frame of frames) flushFrame(frame);
      if (done) break;
    }

    if (buffer.trim()) flushFrame(buffer);
  } finally {
    reader.releaseLock();
  }
};

/** Request options accepted by `createWorkspaceAiClient().send` and `readJson`. */
export type WorkspaceAiRequestInit = Readonly<{
  body?: unknown;
  headers?: Readonly<Record<string, string>>;
  /** Lets the request finish after page unload when the JSON body fits under the keepalive budget. */
  keepalive?: boolean;
  method?: string;
  signal?: AbortSignal;
}>;

/** Context section passed to an AI Block refresh stream request. */
export type WorkspaceAiBlockRefreshSection = Readonly<{
  cloudSafeMeta?: Readonly<Record<string, unknown>> | null;
  markdown: string;
  redacted?: boolean;
  scope: 'page' | 'section' | 'tab';
  sectionId: string;
  targetId?: string | null;
  title?: string;
}>;

/** Request payload for streaming an AI Block refresh. */
export type WorkspaceAiBlockRefreshRequest = Readonly<{
  blockId: string;
  contextScope: 'page' | 'section' | 'tab';
  contextTargetId?: string | null;
  model?: string;
  pageId: string;
  prompt: string;
  sections: readonly WorkspaceAiBlockRefreshSection[];
}>;

/** Callback and abort options for `refreshAiBlockStream`. */
export type WorkspaceAiBlockRefreshOptions = Readonly<{
  onChunk?: (accumulated: string) => void;
  signal?: AbortSignal;
}>;

/** Input accepted by a `createWorkspaceAiBlockRefresh` handler. */
export type WorkspaceAiBlockRefreshInput = Readonly<{
  blockId: string;
  contextScope: 'page' | 'section' | 'tab';
  contextTargetId?: string | null;
  onChunk?: (accumulated: string) => void;
  prompt: string;
  sections: readonly WorkspaceAiBlockRefreshSection[];
  signal?: AbortSignal;
}>;

/**
 * Creates a reusable AI Block refresh handler that gates sign-in/document
 * presence, streams Markdown chunks from `client.refreshAiBlockStream`, and
 * maps `WorkspaceAiClientError` into user-facing errors.
 */
export const createWorkspaceAiBlockRefresh =
  ({
    client,
    documentId,
    errorOptions,
    getModel,
    missingDocumentMessage = 'Open a page to refresh AI blocks.',
    onRequireSignIn,
    signedIn,
    signedOutMessage = 'Sign in to refresh AI blocks.',
  }: Readonly<{
    client: Readonly<{
      refreshAiBlockStream: (
        body: WorkspaceAiBlockRefreshRequest,
        options?: WorkspaceAiBlockRefreshOptions
      ) => Promise<string>;
    }>;
    documentId: string | undefined;
    errorOptions?: FormatAiBlockRefreshErrorOptions;
    getModel?: () => string | undefined;
    missingDocumentMessage?: string;
    onRequireSignIn?: () => void;
    signedIn: boolean;
    signedOutMessage?: string;
  }>) =>
  async ({
    onChunk,
    sections,
    signal,
    ...block
  }: WorkspaceAiBlockRefreshInput): Promise<string> => {
    if (!signedIn) {
      onRequireSignIn?.();

      throw new Error(signedOutMessage);
    }
    if (!documentId) throw new Error(missingDocumentMessage);

    try {
      return await client.refreshAiBlockStream(
        {
          blockId: block.blockId,
          contextScope: block.contextScope,
          contextTargetId: block.contextTargetId,
          model: getModel?.(),
          pageId: documentId,
          prompt: block.prompt,
          sections,
        },
        { onChunk, signal }
      );
    } catch (error) {
      if (!(error instanceof WorkspaceAiClientError)) throw error;

      throw new Error(formatAiBlockRefreshError(error, errorOptions), {
        cause: error,
      });
    }
  };

/** Page agent access settings and grants payload returned by `/pages/:id/agent-access`. */
export type WorkspaceAiPageAgentAccessResponse = Readonly<{
  grants: readonly PageAgentGrant[];
  ok: true;
  settings: PageAgentAccessSettings;
}>;

/** Type contract map customizing the payloads handled by `createWorkspaceAiClient`. */
export interface WorkspaceAiClientSchema {
  chatTurn?: unknown;
  connector?: unknown;
  connectorResult?: unknown;
  saveTools?: unknown;
  storedThread?: unknown;
  storedTools?: unknown;
  streamEvent?: unknown;
  streamReply?: unknown;
  thread?: Readonly<{ id: string }>;
  toolResult?: unknown;
}

type SchemaOr<
  TSchema extends WorkspaceAiClientSchema,
  K extends keyof WorkspaceAiClientSchema,
  Fallback,
> = K extends keyof TSchema
  ? unknown extends TSchema[K]
    ? Fallback
    : [Exclude<TSchema[K], undefined>] extends [never]
      ? Fallback
      : Exclude<TSchema[K], undefined>
  : Fallback;

/** Minimal `fetch` function signature accepted by `createWorkspaceAiClient`. */
export type WorkspaceAiFetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

/** Options configuring `createWorkspaceAiClient`. */
export type WorkspaceAiClientOptions = Readonly<{
  baseUrl?: string;
  chatStreamFormat?: 'ndjson' | 'sse';
  credentials?: RequestCredentials;
  fetch?: WorkspaceAiFetchLike;
  keepaliveMaxBytes?: number;
}>;

const DEFAULT_KEEPALIVE_MAX_BYTES = 60_000;

/**
 * Creates a transport-agnostic HTTP/NDJSON/SSE client for a Workspace AI
 * endpoint hierarchy (`/threads`, `/tools`, `/chat/stream`, `/ai-blocks/refresh`,
 * `/pages`, `/connectors/test`, and per-page agent access routes).
 */
export const createWorkspaceAiClient = <
  TSchema extends WorkspaceAiClientSchema = WorkspaceAiClientSchema,
>(
  options?: WorkspaceAiClientOptions
) => {
  type TThread = SchemaOr<TSchema, 'thread', Readonly<{ id: string }>>;
  type TStoredThread = SchemaOr<
    TSchema,
    'storedThread',
    StoredWorkspaceAiThread<TThread>
  >;
  type TStoredTools = SchemaOr<TSchema, 'storedTools', unknown>;
  type TSaveTools = SchemaOr<
    TSchema,
    'saveTools',
    Omit<TStoredTools, 'updatedAtMs'>
  >;
  type TChatTurn = SchemaOr<TSchema, 'chatTurn', WorkspaceAiChatTurn>;
  type TStreamEvent = SchemaOr<TSchema, 'streamEvent', unknown>;
  type TStreamReply = SchemaOr<
    TSchema,
    'streamReply',
    WorkspaceAiStreamedReply
  >;
  type TConnector = SchemaOr<TSchema, 'connector', unknown>;
  type TConnectorResult = SchemaOr<
    TSchema,
    'connectorResult',
    Readonly<{ detail: string; ok: boolean; tools?: readonly string[] }>
  >;
  type TToolResult = SchemaOr<TSchema, 'toolResult', WorkspaceAiToolResult>;

  const baseUrl = (options?.baseUrl ?? '/api/ai/workspace').replace(/\/+$/, '');
  const chatStreamFormat = options?.chatStreamFormat ?? 'ndjson';
  const credentials = options?.credentials ?? 'same-origin';
  const keepaliveMaxBytes =
    options?.keepaliveMaxBytes ?? DEFAULT_KEEPALIVE_MAX_BYTES;
  const fetchImpl = options?.fetch ?? globalThis.fetch;

  const pagePath = (pageId: string) => `/pages/${encodeURIComponent(pageId)}`;
  const threadPath = (threadId: string) =>
    `/threads/${encodeURIComponent(threadId)}`;

  const send = async (
    path: string,
    init: WorkspaceAiRequestInit = {}
  ): Promise<Response> => {
    const serialized =
      init.body === undefined ? undefined : JSON.stringify(init.body);
    const url = path.startsWith('/')
      ? `${baseUrl}${path}`
      : `${baseUrl}/${path}`;
    const response = await fetchImpl(url, {
      credentials,
      method: init.method ?? 'GET',
      signal: init.signal,
      ...(serialized === undefined
        ? init.headers
          ? { headers: init.headers }
          : {}
        : {
            body: serialized,
            headers: {
              'Content-Type': 'application/json',
              ...init.headers,
            },
            // Browsers reject a keepalive request whose body passes 64 KiB.
            keepalive:
              init.keepalive === true &&
              new TextEncoder().encode(serialized).byteLength <
                keepaliveMaxBytes,
          }),
    });

    if (!response.ok) {
      const errorBody = (await response.json().catch(() => null)) as {
        error?: string;
        reason?: string;
      } | null;

      throw new WorkspaceAiClientError(
        response.status,
        errorBody?.error ?? `http-${response.status}`,
        errorBody?.reason
      );
    }

    return response;
  };

  const readJson = async <T>(
    path: string,
    init?: WorkspaceAiRequestInit
  ): Promise<T> => {
    const response = await send(path, init);

    return response.json() as Promise<T>;
  };

  return {
    createPageFromReply: (
      body: Readonly<{ markdown: string; parentPageId?: string; title: string }>
    ) =>
      readJson<{ ok: true; pageId: string; title: string }>('/pages', {
        body,
        method: 'POST',
      }),

    deleteThread: (threadId: string) =>
      readJson<{ ok: boolean }>(threadPath(threadId), { method: 'DELETE' }),

    executeApprovedTool: (
      body: Readonly<{
        args: Readonly<Record<string, unknown>>;
        toolName: string;
      }>
    ) =>
      readJson<TToolResult>('/tools/execute', {
        body,
        method: 'POST',
      }),

    getPageAgentAccess: (pageId: string) =>
      readJson<WorkspaceAiPageAgentAccessResponse>(
        `${pagePath(pageId)}/agent-access`
      ),

    getTools: async (): Promise<TStoredTools | null> => {
      const result = await readJson<{ tools: TStoredTools | null }>('/tools');

      return result.tools;
    },

    grantAgentAccess: (
      pageId: string,
      body: Readonly<{
        agentId: string;
        allowScheduledRuns: boolean;
        requestedAccess: WorkspaceAgentAccessLevel;
        ttlMs: number;
      }>
    ) =>
      readJson<{ grant: PageAgentGrant; ok: true }>(
        `${pagePath(pageId)}/agent-grants`,
        { body, method: 'POST' }
      ),

    listThreads: async (): Promise<TStoredThread[]> => {
      const result = await readJson<{ threads: TStoredThread[] }>('/threads');

      return result.threads;
    },

    readJson,

    refreshAiBlockStream: async (
      body: WorkspaceAiBlockRefreshRequest,
      refreshOptions?: WorkspaceAiBlockRefreshOptions
    ): Promise<string> => {
      const response = await send('/ai-blocks/refresh', {
        body,
        method: 'POST',
        signal: refreshOptions?.signal,
      });

      if (!response.body) {
        throw new WorkspaceAiClientError(502, 'empty-stream');
      }

      let accumulated = '';
      let finished: string | null = null;

      await readNdjsonStream<
        | Readonly<{ delta?: string; type: 'delta' }>
        | Readonly<{ markdown?: string; type: 'done' }>
        | Readonly<{ code?: string; message?: string; type: 'error' }>
      >(response.body, (event) => {
        if (event.type === 'error') {
          throw new WorkspaceAiClientError(
            500,
            event.code ?? 'stream-error',
            event.message ?? 'Refresh failed. Try again.'
          );
        }
        if (event.type === 'delta' && event.delta) {
          accumulated += event.delta;
          refreshOptions?.onChunk?.(accumulated);
        } else if (event.type === 'done') {
          finished = event.markdown ?? accumulated;
        }
      });

      return finished ?? accumulated;
    },

    revokeAgentAccess: (pageId: string, grantId: string) =>
      readJson<{ grant: PageAgentGrant; ok: true }>(
        `${pagePath(pageId)}/agent-grants/${encodeURIComponent(grantId)}/revoke`,
        { method: 'POST' }
      ),

    saveThread: (value: TThread, pageId: string | null) =>
      readJson<{ ok: true; updatedAtMs: number }>(threadPath(value.id), {
        body: { pageId, thread: value },
        method: 'PUT',
      }),

    saveTools: (tools: TSaveTools) =>
      readJson<{ ok: true; updatedAtMs: number }>('/tools', {
        body: tools,
        keepalive: true,
        method: 'PUT',
      }),

    send,

    streamChatTurn: async (
      body: TChatTurn,
      onEvent: (event: TStreamEvent) => void,
      signal?: AbortSignal
    ): Promise<TStreamReply> => {
      const response = await send('/chat/stream', {
        body,
        method: 'POST',
        signal,
      });

      if (!response.body) {
        throw new WorkspaceAiClientError(502, 'empty-stream');
      }

      let reply: TStreamReply | null = null;

      if (chatStreamFormat === 'sse') {
        await readSseStream(response.body, (event, data) => {
          const payload = (data ?? {}) as Record<string, unknown>;

          if (event === 'error') {
            throw new WorkspaceAiClientError(
              500,
              typeof payload.code === 'string' ? payload.code : 'stream-error',
              typeof payload.message === 'string'
                ? payload.message
                : 'Workspace AI could not answer.'
            );
          }
          if (event === 'done') {
            reply = payload.reply as TStreamReply;
          } else if (event === 'delta') {
            onEvent({
              delta: typeof payload.delta === 'string' ? payload.delta : '',
              type: 'text-delta',
            } as TStreamEvent);
          } else if (event === 'tool') {
            onEvent({
              tool: payload.tool,
              type: 'tool',
            } as TStreamEvent);
          }
        });
      } else {
        await readNdjsonStream<
          | TStreamEvent
          | Readonly<{ code?: string; message?: string; type: 'error' }>
          | Readonly<{ reply: TStreamReply; type: 'reply' }>
        >(response.body, (event) => {
          const typed = event as {
            code?: string;
            message?: string;
            reply?: TStreamReply;
            type?: string;
          };

          if (typed.type === 'error') {
            throw new WorkspaceAiClientError(
              500,
              typed.code ?? 'stream-error',
              typed.message
            );
          }
          if (typed.type === 'reply') {
            reply = typed.reply as TStreamReply;
          } else {
            onEvent(event as TStreamEvent);
          }
        });
      }

      if (reply === null) {
        throw new WorkspaceAiClientError(502, 'incomplete-stream');
      }

      return reply;
    },

    testConnector: (connector: TConnector) =>
      readJson<TConnectorResult>('/connectors/test', {
        body: { connector },
        method: 'POST',
      }),

    updatePageAgentAccess: (
      pageId: string,
      body: Readonly<{
        allowScheduledRuns: boolean;
        defaultAccess: PageAgentAccessSettings['defaultAccess'];
        expectedRevision: number;
        grantorPolicy: PageAgentAccessSettings['grantorPolicy'];
        maxAccess: WorkspaceAgentAccessLevel;
      }>
    ) =>
      readJson<{ ok: true; settings: PageAgentAccessSettings }>(
        `${pagePath(pageId)}/agent-access`,
        { body, method: 'PUT' }
      ),
  };
};
