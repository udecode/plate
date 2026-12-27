import type { PageAgentAccessSettings, PageAgentGrant } from './access';
import {
  formatWorkspaceAiClientError,
  isWorkspaceAiMissingKeyError,
  type WorkspaceAiActor,
  WorkspaceAiClientError,
  type WorkspaceAiMutations,
  type WorkspaceAiPageAgentAccessResponse,
  type WorkspaceAiToolResult,
} from './client';
import type { WorkspaceContextPage } from './context';

/** Minimal message shape inspected by the Workspace AI thread-list runtime. */
export type WorkspaceAiThreadMessageLike = Readonly<{
  role: string;
  status?: string;
}>;

/** Minimal branched thread shape managed by `createWorkspaceAiSessionRuntime`. */
export type WorkspaceAiThreadLike = Readonly<{
  id: string;
  incognito?: boolean;
  messagesByBranch: Readonly<
    Record<string, readonly WorkspaceAiThreadMessageLike[]>
  >;
}>;

/** Stored automation/memory tools bundle persisted per Workspace AI user. */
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
}>;

/** Mutable field key on `WorkspaceAiToolsBundle`. */
export type WorkspaceAiToolsField =
  | 'connectors'
  | 'memories'
  | 'skills'
  | 'tasks'
  | 'toolOverrides';

/** Lightweight page metadata used to build Workspace AI `@`-mention context pages. */
export type WorkspaceAiSessionPageSummary = Readonly<{
  id: string;
  preview?: string | null;
  title?: string | null;
}>;

/** Snapshot emitted by `WorkspaceAiSessionRuntime.getSnapshot()`. */
export type WorkspaceAiSessionSnapshot<
  TThread extends WorkspaceAiThreadLike,
  TTools extends WorkspaceAiToolsBundle,
> = Readonly<{
  threads: readonly TThread[];
  tools: TTools;
  usingFallback: boolean;
}>;

/** Persistence callbacks wired into `createWorkspaceAiSessionRuntime`. */
export type WorkspaceAiSessionHandlers<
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

/** Configuration options for `createWorkspaceAiSessionRuntime`. */
export type WorkspaceAiSessionRuntimeOptions<
  TThread extends WorkspaceAiThreadLike,
  TTools extends WorkspaceAiToolsBundle,
> = WorkspaceAiSessionHandlers<TThread, TTools> &
  Readonly<{
    initialThreads: readonly TThread[];
    initialTools: TTools;
  }>;

/** External-store Workspace AI thread-list and serialized tools runtime. */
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

/** Flattens every branch's messages on a Workspace AI thread. */
export const getWorkspaceAiThreadMessages = <
  TThread extends WorkspaceAiThreadLike,
>(
  thread: TThread
): readonly WorkspaceAiThreadMessageLike[] =>
  Object.values(thread.messagesByBranch).flat();

/** Returns true when a thread is non-incognito, has messages, and has no streaming AI reply. */
export const isWorkspaceAiThreadPersistable = <
  TThread extends WorkspaceAiThreadLike,
>(
  thread: TThread
): boolean => {
  if (thread.incognito) return false;

  const messages = getWorkspaceAiThreadMessages(thread);

  if (messages.length === 0) return false;

  return !messages.some(
    (message) => message.role === 'ai' && message.status === 'streaming'
  );
};

/** Returns true when a Workspace AI reply or tool call mutated any page or database. */
export const hasWorkspaceAiMutations = (
  mutations: WorkspaceAiMutations | null | undefined
): boolean =>
  Boolean(
    mutations &&
    ((mutations.createdPageIds?.length ?? 0) > 0 ||
      (mutations.updatedPageIds?.length ?? 0) > 0 ||
      (mutations.updatedDatabaseIds?.length ?? 0) > 0)
  );

/** Options for `buildWorkspaceAiContextPages`. */
export type BuildWorkspaceAiContextPagesOptions = Readonly<{
  activeMarkdown: string;
  activePage: WorkspaceAiSessionPageSummary;
  pages: readonly WorkspaceAiSessionPageSummary[];
  spaceId: string;
  untitledTitle?: string;
}>;

/** Builds normalized `WorkspaceContextPage[]` with the active page first and remaining pages deduplicated. */
export const buildWorkspaceAiContextPages = ({
  activeMarkdown,
  activePage,
  pages,
  spaceId,
  untitledTitle = 'Untitled',
}: BuildWorkspaceAiContextPagesOptions): WorkspaceContextPage[] => {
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

/** Options for `resolveWorkspaceAiAccess`. */
export type ResolveWorkspaceAiAccessOptions = Readonly<{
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
}>;

/** Resolved Workspace AI access context passed to drawers and context compilers. */
export type ResolvedWorkspaceAiAccess = Readonly<{
  agentId: string;
  grants: readonly PageAgentGrant[];
  nowMs: number;
  settingsByPage: Record<string, PageAgentAccessSettings>;
  spaceId: string;
}>;

/** Resolves effective page agent access settings and grants across live, loading, and demo modes. */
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
}: ResolveWorkspaceAiAccessOptions): ResolvedWorkspaceAiAccess => {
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

/**
 * Creates a framework-agnostic external-store runtime (`subscribe`/`getSnapshot`)
 * coordinating Workspace AI thread-list reconciliation, dirty-thread persistence,
 * serialized tools hydration/saving, and demo-fallback state.
 */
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
          // A row saved before any skill edit keeps the built-in skills.
          skills:
            dirtyToolFields.has('skills') || stored.skills.length === 0
              ? current.skills
              : stored.skills,
          tasks: dirtyToolFields.has('tasks') ? current.tasks : stored.tasks,
          toolOverrides: dirtyToolFields.has('toolOverrides')
            ? current.toolOverrides
            : stored.toolOverrides,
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

/** Options for `executeWorkspaceAiToolProposal`. */
export type ExecuteWorkspaceAiToolProposalOptions = Readonly<{
  decision: 'approve' | 'skip';
  executeApprovedTool?: (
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
    unavailable?: string;
  }>;
  onWorkspaceMutated?: () => void;
  proposal: Readonly<{
    args: Readonly<Record<string, unknown>>;
    toolName: string;
  }>;
}>;

/** Executes an approved Workspace AI tool proposal with neutral offline and error classification. */
export const executeWorkspaceAiToolProposal = async ({
  decision,
  executeApprovedTool,
  live,
  messages,
  onWorkspaceMutated,
  proposal,
}: ExecuteWorkspaceAiToolProposalOptions): Promise<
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
  if (!executeApprovedTool) {
    return {
      detail:
        messages?.unavailable ??
        'Workspace tool execution is not enabled here.',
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
        error instanceof WorkspaceAiClientError && error.code === 'tool-denied'
          ? (messages?.denied?.(proposal.toolName) ??
            `${proposal.toolName} is set to Deny in Workspace tools.`)
          : (messages?.failed ?? 'Could not run this tool. Try again.'),
      ok: false,
    };
  }
};

/** Options for `testWorkspaceAiConnector`. */
export type TestWorkspaceAiConnectorOptions<TConnector, TResult> = Readonly<{
  connector: TConnector;
  live: boolean;
  messages?: Readonly<{
    failed?: string;
    rateLimited?: string;
    signedOut?: string;
  }>;
  testConnector: (connector: TConnector) => Promise<TResult>;
}>;

/** Tests an MCP/agent connector against a Workspace AI backend with neutral offline and 429 handling. */
export const testWorkspaceAiConnector = async <
  TConnector,
  TResult extends Readonly<{ detail: string; ok: boolean }>,
>({
  connector,
  live,
  messages,
  testConnector,
}: TestWorkspaceAiConnectorOptions<TConnector, TResult>): Promise<
  TResult | Readonly<{ detail: string; ok: boolean }>
> => {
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
        error instanceof WorkspaceAiClientError && error.status === 429
          ? (messages?.rateLimited ??
            'Too many connector tests. Try again in a minute.')
          : (messages?.failed ?? 'Could not reach this connector.'),
      ok: false,
    };
  }
};

/** Normalized fallback outcome returned by `classifyWorkspaceAiTurnError`. */
export type WorkspaceAiTurnErrorOutcome =
  | Readonly<{ kind: 'aborted' }>
  | Readonly<{ kind: 'error'; text: string }>
  | Readonly<{ kind: 'fallback' }>;

/** Classifies a failed Workspace AI chat turn into aborted, missing-key fallback, or formatted error text. */
export const classifyWorkspaceAiTurnError = (
  error: unknown,
  options?: Readonly<{
    fallbackText?: string;
    signal?: AbortSignal;
  }>
): WorkspaceAiTurnErrorOutcome => {
  if (options?.signal?.aborted) return { kind: 'aborted' };
  if (isWorkspaceAiMissingKeyError(error)) return { kind: 'fallback' };
  if (error instanceof WorkspaceAiClientError) {
    return { kind: 'error', text: formatWorkspaceAiClientError(error) };
  }

  return {
    kind: 'error',
    text: options?.fallbackText ?? 'Workspace AI could not answer. Try again.',
  };
};

/** Options for `scheduleWorkspaceAiCitationJump`. */
export type ScheduleWorkspaceAiCitationJumpOptions = Readonly<{
  cancelFrame?: (id: number) => void;
  maxFrames?: number;
  onDone: () => void;
  requestFrame?: (callback: () => void) => number;
  tryJump: () => boolean;
}>;

/**
 * Retries a citation block jump across animation frames until the target page
 * mounts its blocks or `maxFrames` elapses. Returns a cleanup function.
 */
export const scheduleWorkspaceAiCitationJump = ({
  cancelFrame = (id) => cancelAnimationFrame(id),
  maxFrames = 180,
  onDone,
  requestFrame = (cb) => requestAnimationFrame(cb),
  tryJump,
}: ScheduleWorkspaceAiCitationJumpOptions): (() => void) => {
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
