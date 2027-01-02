import type {
  PageAgentAccessSettings,
  PageAgentGrant,
  WorkspaceAgentAccessLevel,
  WorkspaceAiApprovalMode,
  WorkspaceMemberRole,
} from '../policy/access';
import type { WorkspaceAiAttachmentPayload } from './attachments';
import type { WorkspaceAiToolsBundle } from './session';

// Browsers refuse a keepalive request whose body passes 64 KiB.
const MAX_KEEPALIVE_BYTES = 60_000;

/** How a turn answers, when the person picked more than a plain reply. */
export type WorkspaceAiChatMode =
  | 'research'
  | 'slides'
  | 'spreadsheets'
  | 'visualize';

/** The person that a page checks: who they are, and what they can do there. */
export type WorkspaceAiActor = Readonly<{
  id: string;
  pageAccess: WorkspaceAgentAccessLevel;
  role: WorkspaceMemberRole;
}>;

type WorkspaceAiMutations = Readonly<{
  createdPageIds?: readonly string[];
  updatedDatabaseIds?: readonly string[];
  updatedPageIds?: readonly string[];
}>;

/** What a tool did, once a person approved it. */
export type WorkspaceAiToolResult = Readonly<{
  detail: string;
  ok: boolean;
  pageId?: string;
  workspaceMutations?: WorkspaceAiMutations;
}>;

/** The body of one turn. */
export type WorkspaceAiChatTurn = Readonly<{
  activePageId: string | null;
  activePageTitle: string;
  activeTabTitle?: string;
  approvalMode: WorkspaceAiApprovalMode;
  attachedPages: ReadonlyArray<
    Readonly<{ id: string; markdown: string; title: string }>
  >;
  attachments?: readonly WorkspaceAiAttachmentPayload[];
  blocks: readonly unknown[];
  /** The connectors that this turn may use. The server skips one that is not connected. */
  connectorIds?: readonly string[];
  documentTabs?: readonly unknown[];
  /** An incognito turn saves no memories. */
  incognito?: boolean;
  messages: ReadonlyArray<
    Readonly<{ role: 'assistant' | 'user'; text: string }>
  >;
  mode?: WorkspaceAiChatMode;
  model?: string;
  prompt: string;
  recordRefs?: readonly unknown[];
  systemInstructions?: string;
  threadId?: string;
  webSearch?: boolean;
}>;

/** The end of a streamed reply. A model wrote its `edits`, so give them to the `editor_edit` tool of an agent, which checks them. */
export type WorkspaceAiStreamedReply<
  TReply = Readonly<Record<string, unknown>>,
> = Omit<TReply, 'edits'> &
  Readonly<{
    edits?: readonly unknown[];
    model?: string;
    workspaceMutations?: WorkspaceAiMutations;
  }>;

/** The cache keys of the threads, the tools and the access of a page. */
export const createWorkspaceAiQueryKeys = <
  TPrefix extends string = 'workspace-ai',
>(
  prefix: TPrefix = 'workspace-ai' as TPrefix
) => ({
  agentAccess: (pageId: string) => [prefix, 'agent-access', pageId] as const,
  threads: [prefix, 'threads'] as const,
  tools: [prefix, 'tools'] as const,
});

/** A saved thread, with the page that it started on. */
export type StoredWorkspaceAiThread<TThread = Readonly<{ id: string }>> =
  TThread & Readonly<{ pageId: string | null }>;

/** The saved connectors, memories, skills and tasks of a person. */
export type StoredWorkspaceAiTools<
  TConnector = unknown,
  TMemory = unknown,
  TSkill = unknown,
  TTask = unknown,
  TDecision = unknown,
> = WorkspaceAiToolsBundle<TConnector, TMemory, TSkill, TTask, TDecision> &
  Readonly<{ updatedAtMs: number }>;

/** A refusal from the server, or a stream that broke. */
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

/** Whether the server has no AI key, so a demo can answer instead. */
export const isWorkspaceAiMissingKeyError = (error: unknown): boolean =>
  error instanceof WorkspaceAiClientError &&
  error.status === 503 &&
  error.code === 'ai-gateway-not-configured';

/** Whether the server wrote a sentence for a person, and not only a code. */
const hasSentence = ({ message }: WorkspaceAiClientError): boolean =>
  /\s/.test(message);

const ERROR_TEXT: ReadonlyMap<string, string> = new Map([
  ['ai-gateway-not-configured', 'Workspace AI is not set up on this server.'],
  [
    'attachments-too-large',
    'Attachments exceed your plan limit (up to 2 files, 512 KB per image/PDF, 1 PDF max).',
  ],
  [
    'no-page-access',
    "Workspace AI can't read this page yet. Ask the page owner to allow it in Share > Agent access.",
  ],
  ['not-found', "Workspace AI can't read this page."],
  [
    'payload-too-large',
    'Message or attachments are too large for your plan. Try smaller files or fewer attachments.',
  ],
  ['pdf-limit-exceeded', 'Free plan supports 1 PDF attachment per message.'],
  [
    'too-many-attachments',
    'Too many attachments for your plan (maximum 2 files).',
  ],
]);

/** Says in plain words why a turn failed. */
export const formatWorkspaceAiClientError = (
  error: WorkspaceAiClientError
): string => {
  const text = ERROR_TEXT.get(error.code);
  if (text) return text;
  if (error.status === 429 || error.status === 503) {
    if (hasSentence(error)) return error.message;

    return error.status === 429
      ? 'Rate limit exceeded. Try again later.'
      : 'Workspace AI is temporarily unavailable. Try again shortly.';
  }

  return error.message && error.message !== error.code
    ? error.message
    : `Workspace AI could not answer (${error.code}). Try again.`;
};

const formatRefreshError = (error: WorkspaceAiClientError): string => {
  if (isWorkspaceAiMissingKeyError(error)) {
    return 'AI is not set up on this server.';
  }
  if (error.status === 403) return 'You need edit access to refresh AI blocks.';
  if (error.status === 429) {
    return hasSentence(error)
      ? error.message
      : 'AI is busy. Try again in a minute.';
  }
  if (error.status === 503) {
    return hasSentence(error)
      ? error.message
      : 'AI is temporarily unavailable. Try again shortly.';
  }

  return 'Refresh failed. Try again.';
};

type StreamEvent = Readonly<{
  code?: string;
  message?: string;
  type?: string;
}>;

/** Reads a response that holds one JSON event per line. An `error` event throws. */
const readEvents = async <TEvent>(
  { body }: Response,
  errorText: string | undefined,
  onEvent: (event: TEvent) => void
): Promise<void> => {
  if (!body) throw new WorkspaceAiClientError(502, 'empty-stream');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  const readLine = (line: string) => {
    if (!line.trim()) return;
    const event = JSON.parse(line) as StreamEvent;
    if (event.type === 'error') {
      throw new WorkspaceAiClientError(
        500,
        event.code ?? 'stream-error',
        event.message ?? errorText
      );
    }
    onEvent(event as TEvent);
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      const lines = (rest + decoder.decode(value, { stream: !done })).split(
        '\n'
      );
      rest = done ? '' : (lines.pop() ?? '');
      for (const line of lines) readLine(line);
      if (done) return;
    }
  } finally {
    reader.releaseLock();
  }
};

type RefreshBlock = Readonly<{
  blockId: string;
  contextScope: 'page' | 'section' | 'tab';
  contextTargetId?: string | null;
  prompt: string;
  sections: ReadonlyArray<
    Readonly<{
      cloudSafeMeta?: Readonly<Record<string, unknown>> | null;
      markdown: string;
      redacted?: boolean;
      scope: 'page' | 'section' | 'tab';
      sectionId: string;
      targetId?: string | null;
      title?: string;
    }>
  >;
}>;

type RefreshOptions = Readonly<{
  /** Gets the whole text so far, each time that more arrives. */
  onChunk?: (accumulated: string) => void;
  signal?: AbortSignal;
}>;

type RefreshRequest = RefreshBlock &
  Readonly<{ model?: string; pageId: string }>;

/** Makes the function that an AI block calls to write itself again. Its errors read well on the page. */
export const createWorkspaceAiBlockRefresh =
  ({
    client,
    documentId,
    getModel,
    onRequireSignIn,
    signedIn,
  }: Readonly<{
    client: Readonly<{
      refreshAiBlockStream: (
        body: RefreshRequest,
        options?: RefreshOptions
      ) => Promise<string>;
    }>;
    documentId: string | undefined;
    getModel?: () => string | undefined;
    onRequireSignIn?: () => void;
    signedIn: boolean;
  }>) =>
  async ({
    blockId,
    contextScope,
    contextTargetId,
    onChunk,
    prompt,
    sections,
    signal,
  }: RefreshBlock & RefreshOptions): Promise<string> => {
    if (!signedIn) {
      onRequireSignIn?.();
      throw new Error('Sign in to refresh AI blocks.');
    }
    if (!documentId) throw new Error('Open a page to refresh AI blocks.');

    try {
      return await client.refreshAiBlockStream(
        {
          blockId,
          contextScope,
          contextTargetId,
          model: getModel?.(),
          pageId: documentId,
          prompt,
          sections,
        },
        { onChunk, signal }
      );
    } catch (error) {
      throw error instanceof WorkspaceAiClientError
        ? new Error(formatRefreshError(error), { cause: error })
        : error;
    }
  };

/** The access that agents have to a page, as its owner sees it. */
export type WorkspaceAiPageAgentAccessResponse = Readonly<{
  grants: readonly PageAgentGrant[];
  ok: true;
  settings: PageAgentAccessSettings;
}>;

type ClientSchema = {
  connector?: unknown;
  storedTools?: unknown;
  streamEvent?: unknown;
  streamReply?: unknown;
  thread?: Readonly<{ id: string }>;
};

type SchemaOr<TSchema, K extends keyof ClientSchema, Fallback> =
  TSchema extends Readonly<Record<K, infer V>> ? NonNullable<V> : Fallback;

type RequestInitLike = Readonly<{
  body?: unknown;
  headers?: Readonly<Record<string, string>>;
  /** Lets a small request finish after the page closes. */
  keepalive?: boolean;
  method?: string;
  signal?: AbortSignal;
}>;

/** Calls the server of Workspace AI: threads, tools, page access and streamed turns. */
export const createWorkspaceAiClient = <
  TSchema extends ClientSchema = ClientSchema,
>({
  baseUrl = '/api/ai/workspace',
  credentials = 'same-origin',
  fetch: fetchImpl = globalThis.fetch,
}: Readonly<{
  baseUrl?: string;
  credentials?: RequestCredentials;
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}> = {}) => {
  type TThread = SchemaOr<TSchema, 'thread', Readonly<{ id: string }>>;
  type TStoredTools = SchemaOr<TSchema, 'storedTools', unknown>;
  type TReply = SchemaOr<TSchema, 'streamReply', WorkspaceAiStreamedReply>;

  const root = baseUrl.replace(/\/+$/, '');
  const pagePath = (pageId: string) => `/pages/${encodeURIComponent(pageId)}`;
  const threadPath = (threadId: string) =>
    `/threads/${encodeURIComponent(threadId)}`;

  const send = async (
    path: string,
    { body, headers, keepalive, method = 'GET', signal }: RequestInitLike = {}
  ): Promise<Response> => {
    const json = body === undefined ? undefined : JSON.stringify(body);
    const response = await fetchImpl(
      `${root}${path.startsWith('/') ? '' : '/'}${path}`,
      {
        credentials,
        method,
        signal,
        ...(json === undefined
          ? headers && { headers }
          : {
              body: json,
              headers: { 'Content-Type': 'application/json', ...headers },
              keepalive:
                keepalive === true &&
                new TextEncoder().encode(json).byteLength < MAX_KEEPALIVE_BYTES,
            }),
      }
    );
    if (response.ok) return response;
    const refusal = (await response.json().catch(() => null)) as {
      error?: string;
      reason?: string;
    } | null;

    throw new WorkspaceAiClientError(
      response.status,
      refusal?.error ?? `http-${response.status}`,
      refusal?.reason
    );
  };

  const readJson = async <T>(
    path: string,
    init?: RequestInitLike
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
      readJson<WorkspaceAiToolResult>('/tools/execute', {
        body,
        method: 'POST',
      }),

    getPageAgentAccess: (pageId: string) =>
      readJson<WorkspaceAiPageAgentAccessResponse>(
        `${pagePath(pageId)}/agent-access`
      ),

    getTools: async () => {
      const { tools } = await readJson<{ tools: TStoredTools | null }>(
        '/tools'
      );
      return tools;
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

    listThreads: async () => {
      const { threads } = await readJson<{
        threads: Array<StoredWorkspaceAiThread<TThread>>;
      }>('/threads');
      return threads;
    },

    readJson,

    /** Writes an AI block again, and gives its final Markdown. */
    refreshAiBlockStream: async (
      body: RefreshRequest,
      { onChunk, signal }: RefreshOptions = {}
    ): Promise<string> => {
      const response = await send('/ai-blocks/refresh', {
        body,
        method: 'POST',
        signal,
      });
      let text = '';
      let final: string | undefined;
      await readEvents<
        Readonly<{ delta?: string; markdown?: string; type: string }>
      >(response, 'Refresh failed. Try again.', (event) => {
        if (event.type === 'delta' && event.delta) {
          text += event.delta;
          onChunk?.(text);
        } else if (event.type === 'done') {
          final = event.markdown ?? text;
        }
      });

      return final ?? text;
    },

    revokeAgentAccess: (pageId: string, grantId: string) =>
      readJson<{ grant: PageAgentGrant; ok: true }>(
        `${pagePath(pageId)}/agent-grants/${encodeURIComponent(grantId)}/revoke`,
        { method: 'POST' }
      ),

    saveThread: (thread: TThread, pageId: string | null) =>
      readJson<{ ok: true; updatedAtMs: number }>(threadPath(thread.id), {
        body: { pageId, thread },
        method: 'PUT',
      }),

    saveTools: (tools: Omit<TStoredTools, 'updatedAtMs'>) =>
      readJson<{ ok: true; updatedAtMs: number }>('/tools', {
        body: tools,
        keepalive: true,
        method: 'PUT',
      }),

    send,

    /** Sends one turn, hands over its events as they arrive, and gives the reply. */
    streamChatTurn: async (
      body: WorkspaceAiChatTurn,
      onEvent: (event: SchemaOr<TSchema, 'streamEvent', unknown>) => void,
      signal?: AbortSignal
    ): Promise<TReply> => {
      const response = await send('/chat/stream', {
        body,
        method: 'POST',
        signal,
      });
      let reply: TReply | undefined;
      await readEvents<StreamEvent & Readonly<{ reply?: TReply }>>(
        response,
        undefined,
        (event) => {
          if (event.type === 'reply') ({ reply } = event);
          else onEvent(event as SchemaOr<TSchema, 'streamEvent', unknown>);
        }
      );
      if (!reply) throw new WorkspaceAiClientError(502, 'incomplete-stream');

      return reply;
    },

    testConnector: (connector: SchemaOr<TSchema, 'connector', unknown>) =>
      readJson<
        Readonly<{ detail: string; ok: boolean; tools?: readonly string[] }>
      >('/connectors/test', { body: { connector }, method: 'POST' }),

    updatePageAgentAccess: (
      pageId: string,
      body: Pick<
        PageAgentAccessSettings,
        'allowScheduledRuns' | 'defaultAccess' | 'grantorPolicy' | 'maxAccess'
      > &
        Readonly<{ expectedRevision: number }>
    ) =>
      readJson<{ ok: true; settings: PageAgentAccessSettings }>(
        `${pagePath(pageId)}/agent-access`,
        { body, method: 'PUT' }
      ),
  };
};
