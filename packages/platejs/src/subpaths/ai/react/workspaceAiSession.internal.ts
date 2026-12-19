type WorkspaceAiImageMediaType =
  | 'image/gif'
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp';

export type WorkspaceAiAttachmentFile = Readonly<{
  file: Pick<File, 'arrayBuffer' | 'name' | 'size' | 'text' | 'type'>;
  name?: string;
  type?: string;
}>;

export type WorkspaceAiAttachmentPayload =
  | Readonly<{
      data: string;
      kind: 'file';
      mediaType: 'application/pdf';
      name: string;
      size: number;
    }>
  | Readonly<{
      data: string;
      kind: 'image';
      mediaType: WorkspaceAiImageMediaType;
      name: string;
      size: number;
    }>
  | Readonly<{
      kind: 'text';
      mediaType: string;
      name: string;
      size: number;
      text: string;
    }>;

export type WorkspaceAiApprovalMode = 'always-ask' | 'auto' | 'review-for-me';
type WorkspaceAgentAccessLevel = 'edit' | 'none' | 'read' | 'suggest';
type PageDefaultAgentAccess = 'none' | 'read';
type AgentGrantorPolicy =
  | 'disabled'
  | 'editors-and-owners'
  | 'owners-only'
  | 'workspace-members';
type WorkspaceMemberRole = 'editor' | 'guest' | 'member' | 'owner' | 'viewer';
type WorkspaceContextPageKind = 'document' | 'instructions' | 'skill';

export interface PageAgentAccessSettings {
  readonly allowScheduledRuns: boolean;
  readonly defaultAccess: PageDefaultAgentAccess;
  readonly grantorPolicy: AgentGrantorPolicy;
  readonly maxAccess: WorkspaceAgentAccessLevel;
  readonly pageId: string;
  readonly revision: number;
  readonly spaceId: string;
  readonly updatedAtMs: number;
  readonly updatedBy: string;
}

export interface PageAgentGrant {
  readonly access: WorkspaceAgentAccessLevel;
  readonly agentId: string;
  readonly allowScheduledRuns: boolean;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly grantedBy: string;
  readonly grantId: string;
  readonly grantorRole: WorkspaceMemberRole;
  readonly pageId: string;
  readonly revokedAtMs?: number;
  readonly revokedBy?: string;
  readonly spaceId: string;
  readonly tenantId?: string;
}

export interface WorkspaceContextPage {
  readonly kind: WorkspaceContextPageKind;
  readonly markdown: string;
  readonly pageId: string;
  readonly revision: number;
  readonly spaceId: string;
  readonly tags?: readonly string[];
  readonly title: string;
  readonly trigger?: string;
  readonly updatedAtMs: number;
}

export type WorkspaceAiChatMode =
  | 'research'
  | 'slides'
  | 'spreadsheets'
  | 'visualize';

export type WorkspaceAiActor = Readonly<{
  id: string;
  pageAccess: WorkspaceAgentAccessLevel;
  role: WorkspaceMemberRole;
}>;

export type WorkspaceAiMutations = Readonly<{
  createdPageIds?: readonly string[];
  updatedDatabaseIds?: readonly string[];
  updatedPageIds?: readonly string[];
}>;

export type WorkspaceAiToolResult = Readonly<{
  detail: string;
  ok: boolean;
  pageId?: string;
  workspaceMutations?: WorkspaceAiMutations;
}>;

export type WorkspaceAiChatTurn<TMode extends string = WorkspaceAiChatMode> =
  Readonly<{
    activePageId: string | null;
    activePageTitle: string;
    approvalMode: WorkspaceAiApprovalMode;
    attachedPages: ReadonlyArray<
      Readonly<{ id: string; markdown: string; title: string }>
    >;
    attachments?: readonly WorkspaceAiAttachmentPayload[];
    blocks: readonly unknown[];
    connectorIds?: readonly string[];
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

export type WorkspaceAiStreamedReply<
  TReply = Readonly<Record<string, unknown>>,
> = Omit<TReply, 'edits'> &
  Readonly<{
    edits?: readonly unknown[];
    model?: string;
    workspaceMutations?: WorkspaceAiMutations;
  }>;

export type WorkspaceAiPageAgentAccessResponse = Readonly<{
  grants: readonly PageAgentGrant[];
  ok: true;
  settings: PageAgentAccessSettings;
}>;

export type WorkspaceAiPendingCitationJump = Readonly<{
  blockId?: string;
  pageId: string;
  quote?: string;
}>;

type WorkspaceAiThreadMessageLike = Readonly<{
  role: string;
  status?: string;
}>;

export type WorkspaceAiThreadLike = Readonly<{
  id: string;
  incognito?: boolean;
  messagesByBranch: Readonly<
    Record<string, readonly WorkspaceAiThreadMessageLike[]>
  >;
}>;

export type WorkspaceAiToolsBundle<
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
  updatedAtMs?: number;
}>;

export type WorkspaceAiToolsField =
  | 'connectors'
  | 'memories'
  | 'skills'
  | 'tasks'
  | 'toolOverrides';

export type WorkspaceAiSessionPageSummary = Readonly<{
  id: string;
  preview?: string | null;
  title?: string | null;
}>;

type WorkspaceAiSessionSnapshot<
  TThread extends WorkspaceAiThreadLike,
  TTools extends WorkspaceAiToolsBundle,
> = Readonly<{
  threads: readonly TThread[];
  tools: TTools;
  usingFallback: boolean;
}>;

type WorkspaceAiSessionHandlers<
  TThread extends WorkspaceAiThreadLike,
  TTools extends WorkspaceAiToolsBundle,
> = Readonly<{
  deleteThread?: (threadId: string) => Promise<unknown>;
  onThreadDeleted?: (threadId: string) => void;
  onThreadSaved?: (
    thread: TThread,
    pageId: string | null,
    updatedAtMs: number
  ) => void;
  onThreadSaveError?: (thread: TThread, error: unknown) => void;
  onToolsSaved?: (tools: TTools, updatedAtMs: number) => void;
  onToolsSaveError?: (error: unknown) => void;
  saveThread?: (
    thread: TThread,
    pageId: string | null
  ) => Promise<Readonly<{ updatedAtMs: number }>>;
  saveTools?: (tools: TTools) => Promise<Readonly<{ updatedAtMs: number }>>;
}>;

export type WorkspaceAiSessionRuntimeOptions<
  TThread extends WorkspaceAiThreadLike,
  TTools extends WorkspaceAiToolsBundle,
> = WorkspaceAiSessionHandlers<TThread, TTools> &
  Readonly<{
    initialThreads: readonly TThread[];
    initialTools: TTools & Readonly<{ updatedAtMs?: number }>;
  }>;

export type WorkspaceAiSessionRuntime<
  TThread extends WorkspaceAiThreadLike,
  TTools extends WorkspaceAiToolsBundle,
> = Readonly<{
  deleteThread: (
    threadId: string,
    options?: Readonly<{ live?: boolean }>
  ) => Promise<void> | null;
  flushDirtyThreads: (
    pageId: string | null,
    options?: Readonly<{ live?: boolean }>
  ) => ReadonlyArray<Promise<void>>;
  getSnapshot: () => WorkspaceAiSessionSnapshot<TThread, TTools>;
  getVisibleThreads: (draftThread: TThread | null) => readonly TThread[];
  hydrateTools: (stored: TTools | null) => void;
  isStoredThread: (threadId: string) => boolean;
  setThreads: (
    next:
      | ((current: readonly TThread[]) => readonly TThread[])
      | readonly TThread[]
  ) => void;
  setUsingFallback: (next: boolean) => void;
  subscribe: (listener: () => void) => () => void;
  syncStoredThreads: (incoming: readonly TThread[]) => void;
  updateHandlers: (
    handlers: WorkspaceAiSessionHandlers<TThread, TTools>
  ) => void;
  updateToolsField: <TField extends keyof TTools & WorkspaceAiToolsField>(
    field: TField,
    value: TTools[TField],
    options?: Readonly<{ live?: boolean }>
  ) => void;
}>;

export type ResolvedWorkspaceAiAccess = Readonly<{
  agentId: string;
  grants: readonly PageAgentGrant[];
  nowMs: number;
  settingsByPage: Record<string, PageAgentAccessSettings>;
  spaceId: string;
}>;

type WorkspaceAiClientErrorLike = Error &
  Readonly<{
    code: string;
    status: number;
  }>;

const isWorkspaceAiClientError = (
  error: unknown
): error is WorkspaceAiClientErrorLike =>
  error instanceof Error &&
  error.name === 'WorkspaceAiClientError' &&
  typeof (error as { code?: unknown }).code === 'string' &&
  typeof (error as { status?: unknown }).status === 'number';

const isWorkspaceAiMissingKeyError = (error: unknown): boolean =>
  isWorkspaceAiClientError(error) &&
  error.status === 503 &&
  error.code === 'ai-gateway-not-configured';

const isHumanWorkspaceAiErrorMessage = (value: string): boolean =>
  Boolean(value) && !/^http-\d+$/.test(value) && /\s/.test(value);

const DEFAULT_WORKSPACE_AI_CLIENT_ERROR_MESSAGES: Readonly<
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

const formatWorkspaceAiClientError = (
  error: WorkspaceAiClientErrorLike
): string => {
  const mapped = DEFAULT_WORKSPACE_AI_CLIENT_ERROR_MESSAGES[error.code];

  if (mapped) return mapped;

  if (error.status === 429 || error.status === 503) {
    if (isHumanWorkspaceAiErrorMessage(error.message)) return error.message;

    return error.status === 429
      ? 'Rate limit exceeded. Try again later.'
      : 'Workspace AI is temporarily unavailable. Try again shortly.';
  }

  if (error.message && error.message !== error.code) {
    return error.message;
  }

  return `Workspace AI could not answer (${error.code}). Try again.`;
};

const getWorkspaceAiThreadMessages = <TThread extends WorkspaceAiThreadLike>(
  thread: TThread
): readonly WorkspaceAiThreadMessageLike[] =>
  Object.values(thread.messagesByBranch).flat();

const isWorkspaceAiThreadPersistable = <TThread extends WorkspaceAiThreadLike>(
  thread: TThread
): boolean => {
  if (thread.incognito) return false;

  const messages = getWorkspaceAiThreadMessages(thread);

  if (messages.length === 0) return false;

  return !messages.some(
    (message) => message.role === 'ai' && message.status === 'streaming'
  );
};

export const hasWorkspaceAiMutations = (
  mutations: WorkspaceAiMutations | null | undefined
): boolean =>
  Boolean(
    mutations &&
    ((mutations.createdPageIds?.length ?? 0) > 0 ||
      (mutations.updatedPageIds?.length ?? 0) > 0 ||
      (mutations.updatedDatabaseIds?.length ?? 0) > 0)
  );

export const buildWorkspaceAiContextPages = ({
  activeMarkdown,
  activePage,
  pages,
  spaceId,
  untitledTitle = 'Untitled',
}: Readonly<{
  activeMarkdown: string;
  activePage: WorkspaceAiSessionPageSummary;
  pages: readonly WorkspaceAiSessionPageSummary[];
  spaceId: string;
  untitledTitle?: string;
}>): WorkspaceContextPage[] => {
  const toContextPage = (
    page: WorkspaceAiSessionPageSummary,
    markdown: string
  ): WorkspaceContextPage => ({
    kind: 'document',
    markdown,
    pageId: page.id,
    revision: 1,
    spaceId,
    title: page.title || untitledTitle,
    updatedAtMs: 0,
  });

  return [
    toContextPage(activePage, activeMarkdown),
    ...pages
      .filter((page) => page.id !== activePage.id)
      .map((page) => toContextPage(page, page.preview ?? '')),
  ];
};

export const resolveWorkspaceAiAccess = ({
  activePageId,
  actor,
  agentId,
  defaultSettingsForPage,
  demoGrant,
  isPage,
  live,
  liveAccess,
  nowMs,
  ownerGrant,
  pages,
  spaceId,
}: Readonly<{
  activePageId: string;
  actor: WorkspaceAiActor;
  agentId: string;
  defaultSettingsForPage: (pageId: string) => PageAgentAccessSettings;
  demoGrant: PageAgentGrant;
  isPage: boolean;
  live: boolean;
  liveAccess?: WorkspaceAiPageAgentAccessResponse | null;
  nowMs: number;
  ownerGrant: PageAgentGrant;
  pages: readonly WorkspaceContextPage[];
  spaceId: string;
}>): ResolvedWorkspaceAiAccess => {
  const settingsByPage: Record<string, PageAgentAccessSettings> =
    Object.fromEntries(
      pages.map((page) => [page.pageId, defaultSettingsForPage(page.pageId)])
    );

  if (live && liveAccess) {
    settingsByPage[activePageId] = {
      ...liveAccess.settings,
      spaceId,
    };
  }

  const loadingGrants = actor.role === 'owner' && isPage ? [ownerGrant] : [];

  return {
    agentId,
    grants: live
      ? liveAccess
        ? liveAccess.grants.map((grant) => ({ ...grant, spaceId }))
        : loadingGrants
      : [demoGrant],
    nowMs,
    settingsByPage,
    spaceId,
  };
};

export const createWorkspaceAiSessionRuntime = <
  TThread extends WorkspaceAiThreadLike,
  TTools extends WorkspaceAiToolsBundle,
>(
  options: WorkspaceAiSessionRuntimeOptions<TThread, TTools>
): WorkspaceAiSessionRuntime<TThread, TTools> => {
  let handlers: WorkspaceAiSessionHandlers<TThread, TTools> = {
    deleteThread: options.deleteThread,
    onThreadDeleted: options.onThreadDeleted,
    onThreadSaved: options.onThreadSaved,
    onThreadSaveError: options.onThreadSaveError,
    onToolsSaved: options.onToolsSaved,
    onToolsSaveError: options.onToolsSaveError,
    saveThread: options.saveThread,
    saveTools: options.saveTools,
  };

  let snapshot: WorkspaceAiSessionSnapshot<TThread, TTools> = {
    threads: options.initialThreads,
    tools: options.initialTools,
    usingFallback: false,
  };

  const listeners = new Set<() => void>();
  const savedById = new Map<string, TThread>();
  const storedIds = new Set<string>();
  const dirtyToolFields = new Set<WorkspaceAiToolsField>();
  let toolsHydrated = false;
  let toolsSaving = false;
  let toolsPendingSave = false;

  const emit = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  const updateSnapshot = (
    next: Partial<WorkspaceAiSessionSnapshot<TThread, TTools>>
  ) => {
    snapshot = { ...snapshot, ...next };
    emit();
  };

  const runSaveTools = () => {
    if (toolsSaving || !toolsHydrated) {
      toolsPendingSave = true;

      return;
    }

    const { saveTools } = handlers;

    if (!saveTools) {
      toolsPendingSave = false;

      return;
    }

    const payload = snapshot.tools;

    toolsSaving = true;
    toolsPendingSave = false;

    void saveTools(payload)
      .then(
        ({ updatedAtMs }) => {
          handlers.onToolsSaved?.(payload, updatedAtMs);
        },
        (error: unknown) => {
          handlers.onToolsSaveError?.(error);
        }
      )
      .finally(() => {
        toolsSaving = false;
        if (toolsPendingSave) runSaveTools();
      });
  };

  return {
    deleteThread: (threadId, opts) => {
      savedById.delete(threadId);
      if (!(opts?.live && storedIds.has(threadId))) return null;

      storedIds.delete(threadId);

      const deleteRemote = handlers.deleteThread;

      if (!deleteRemote) return null;

      return Promise.resolve(deleteRemote(threadId)).then(() => {
        handlers.onThreadDeleted?.(threadId);
      });
    },

    flushDirtyThreads: (pageId, opts) => {
      if (!opts?.live || !handlers.saveThread) return [];

      const { saveThread } = handlers;
      const writes: Array<Promise<void>> = [];

      for (const thread of snapshot.threads) {
        if (
          savedById.get(thread.id) === thread ||
          !isWorkspaceAiThreadPersistable(thread)
        ) {
          continue;
        }

        savedById.set(thread.id, thread);
        writes.push(
          saveThread(thread, pageId)
            .then(({ updatedAtMs }) => {
              storedIds.add(thread.id);
              handlers.onThreadSaved?.(thread, pageId, updatedAtMs);
            })
            .catch((error: unknown) => {
              if (savedById.get(thread.id) === thread) {
                savedById.delete(thread.id);
              }
              handlers.onThreadSaveError?.(thread, error);
            })
        );
      }

      return writes;
    },

    getSnapshot: () => snapshot,

    getVisibleThreads: (draftThread) =>
      draftThread &&
      !snapshot.threads.some((thread) => thread.id === draftThread.id)
        ? [draftThread, ...snapshot.threads]
        : snapshot.threads,

    hydrateTools: (stored) => {
      if (stored) {
        const current = snapshot.tools;
        const next = {
          connectors: dirtyToolFields.has('connectors')
            ? current.connectors
            : stored.connectors,
          memories: dirtyToolFields.has('memories')
            ? current.memories
            : stored.memories,
          skills:
            dirtyToolFields.has('skills') || stored.skills.length === 0
              ? current.skills
              : stored.skills,
          tasks: dirtyToolFields.has('tasks') ? current.tasks : stored.tasks,
          toolOverrides: dirtyToolFields.has('toolOverrides')
            ? current.toolOverrides
            : stored.toolOverrides,
          ...(stored.updatedAtMs !== undefined
            ? { updatedAtMs: stored.updatedAtMs }
            : current.updatedAtMs !== undefined
              ? { updatedAtMs: current.updatedAtMs }
              : {}),
        } as TTools;

        updateSnapshot({ tools: next });
      }

      toolsHydrated = true;
      if (toolsPendingSave) runSaveTools();
    },

    isStoredThread: (threadId) => storedIds.has(threadId),

    setThreads: (next) => {
      const resolved =
        typeof next === 'function' ? next(snapshot.threads) : next;

      if (resolved === snapshot.threads) return;

      updateSnapshot({ threads: resolved });
    },

    setUsingFallback: (next) => {
      if (snapshot.usingFallback === next) return;

      updateSnapshot({ usingFallback: next });
    },

    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    syncStoredThreads: (incoming) => {
      const incomingIds = new Set(incoming.map((thread) => thread.id));
      const currentIds = new Set(snapshot.threads.map((thread) => thread.id));
      const merged = [
        ...snapshot.threads.filter(
          (thread) => incomingIds.has(thread.id) || !storedIds.has(thread.id)
        ),
        ...incoming.filter((thread) => !currentIds.has(thread.id)),
      ];

      for (const thread of incoming) {
        storedIds.add(thread.id);
        if (!savedById.has(thread.id)) savedById.set(thread.id, thread);
      }

      if (
        merged.length === snapshot.threads.length &&
        merged.every((thread, index) => thread === snapshot.threads[index])
      ) {
        return;
      }

      updateSnapshot({ threads: merged });
    },

    updateHandlers: (nextHandlers) => {
      handlers = nextHandlers;
    },

    updateToolsField: (field, value, opts) => {
      const next = { ...snapshot.tools, [field]: value } as TTools;

      dirtyToolFields.add(field);
      updateSnapshot({ tools: next });
      if (opts?.live) runSaveTools();
    },
  };
};

export const executeWorkspaceAiToolProposal = async ({
  decision,
  executeApprovedTool,
  live,
  messages,
  onWorkspaceMutated,
  proposal,
}: Readonly<{
  decision: 'approve' | 'skip';
  executeApprovedTool: (
    payload: Readonly<{
      args: Readonly<Record<string, unknown>>;
      toolName: string;
    }>
  ) => Promise<WorkspaceAiToolResult>;
  live: boolean;
  messages?: Readonly<{
    denied?: (toolName: string) => string;
    failed?: string;
    signedOut?: string;
  }>;
  onWorkspaceMutated?: () => void;
  proposal: Readonly<{
    args: Readonly<Record<string, unknown>>;
    toolName: string;
  }>;
}>): Promise<
  | Readonly<{
      detail: string;
      ok: boolean;
      pageId?: string;
    }>
  | undefined
> => {
  if (decision === 'skip') return undefined;
  if (!live) {
    return {
      detail: messages?.signedOut ?? 'Sign in to run workspace tools.',
      ok: false,
    };
  }

  try {
    const result = await executeApprovedTool({
      args: proposal.args,
      toolName: proposal.toolName,
    });

    if (result.ok) onWorkspaceMutated?.();

    return {
      detail: result.detail,
      ok: result.ok,
      ...(result.pageId ? { pageId: result.pageId } : {}),
    };
  } catch (error) {
    return {
      detail:
        isWorkspaceAiClientError(error) && error.code === 'tool-denied'
          ? (messages?.denied?.(proposal.toolName) ??
            `${proposal.toolName} is set to Deny in Workspace tools.`)
          : (messages?.failed ?? 'Could not run this tool. Try again.'),
      ok: false,
    };
  }
};

export const testWorkspaceAiConnector = async <
  TConnector,
  TResult extends Readonly<{ detail: string; ok: boolean }>,
>({
  connector,
  live,
  messages,
  testConnector,
}: Readonly<{
  connector: TConnector;
  live: boolean;
  messages?: Readonly<{
    failed?: string;
    rateLimited?: string;
    signedOut?: string;
  }>;
  testConnector: (connector: TConnector) => Promise<TResult>;
}>): Promise<TResult | Readonly<{ detail: string; ok: boolean }>> => {
  if (!live) {
    return {
      detail: messages?.signedOut ?? 'Sign in to test connectors.',
      ok: false,
    };
  }

  try {
    return await testConnector(connector);
  } catch (error) {
    return {
      detail:
        isWorkspaceAiClientError(error) && error.status === 429
          ? (messages?.rateLimited ??
            'Too many connector tests. Try again in a minute.')
          : (messages?.failed ?? 'Could not reach this connector.'),
      ok: false,
    };
  }
};

export type WorkspaceAiTurnErrorOutcome =
  | Readonly<{ kind: 'aborted' }>
  | Readonly<{ kind: 'error'; text: string }>
  | Readonly<{ kind: 'fallback' }>;

export const classifyWorkspaceAiTurnError = (
  error: unknown,
  options?: Readonly<{
    fallbackText?: string;
    signal?: AbortSignal;
  }>
): WorkspaceAiTurnErrorOutcome => {
  if (options?.signal?.aborted) return { kind: 'aborted' };
  if (isWorkspaceAiMissingKeyError(error)) return { kind: 'fallback' };
  if (isWorkspaceAiClientError(error)) {
    return { kind: 'error', text: formatWorkspaceAiClientError(error) };
  }

  return {
    kind: 'error',
    text: options?.fallbackText ?? 'Workspace AI could not answer. Try again.',
  };
};

export const scheduleWorkspaceAiCitationJump = ({
  cancelFrame = (id) => cancelAnimationFrame(id),
  maxFrames = 180,
  onDone,
  requestFrame = (cb) => requestAnimationFrame(cb),
  tryJump,
}: Readonly<{
  cancelFrame?: (id: number) => void;
  maxFrames?: number;
  onDone: () => void;
  requestFrame?: (callback: () => void) => number;
  tryJump: () => boolean;
}>): (() => void) => {
  let frame = 0;
  let attempts = 0;
  let cancelled = false;

  const run = () => {
    if (cancelled) return;

    attempts += 1;
    if (tryJump() || attempts >= maxFrames) {
      onDone();

      return;
    }

    frame = requestFrame(run);
  };

  frame = requestFrame(run);

  return () => {
    cancelled = true;
    cancelFrame(frame);
  };
};
