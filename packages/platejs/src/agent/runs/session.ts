/** The threads that a session holds, for any message shape. */
export type WorkspaceAiThreadLike = Readonly<{
  id: string;
  incognito?: boolean;
  messagesByBranch: Readonly<
    Record<string, ReadonlyArray<Readonly<{ role: string; status?: string }>>>
  >;
}>;

/** The connectors, memories, skills and tasks of a person, and the tools they changed. */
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

/** One list of a tools bundle. */
export type WorkspaceAiToolsField = keyof WorkspaceAiToolsBundle;

type SaveResult = Promise<Readonly<{ updatedAtMs: number }>>;

type Handlers<TThread, TTools> = Readonly<{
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
  saveThread?: (thread: TThread, pageId: string | null) => SaveResult;
  saveTools?: (tools: TTools) => SaveResult;
}>;

/** With `live`, a change also goes to the server. */
type LiveOption = Readonly<{ live?: boolean }>;

/** Incognito and empty threads stay on the device, and a reply is saved when it ends. */
const canSave = ({ incognito, messagesByBranch }: WorkspaceAiThreadLike) => {
  const messages = Object.values(messagesByBranch).flat();

  return (
    !incognito &&
    messages.length > 0 &&
    !messages.some(
      ({ role, status }) => role === 'ai' && status === 'streaming'
    )
  );
};

/**
 * Holds the threads and the tools of a person, and saves what changed. It is an
 * external store, so any framework can subscribe to it.
 */
export const createWorkspaceAiSessionRuntime = <
  TThread extends WorkspaceAiThreadLike,
  TTools extends WorkspaceAiToolsBundle,
>({
  initialThreads,
  initialTools,
  ...initialHandlers
}: Handlers<TThread, TTools> &
  Readonly<{ initialThreads: readonly TThread[]; initialTools: TTools }>) => {
  type Snapshot = Readonly<{
    threads: readonly TThread[];
    tools: TTools;
    /** The server has no AI key, so a demo answers. */
    usingFallback: boolean;
  }>;

  let handlers: Handlers<TThread, TTools> = initialHandlers;
  let snapshot: Snapshot = {
    threads: initialThreads,
    tools: initialTools,
    usingFallback: false,
  };
  const listeners = new Set<() => void>();
  /** The version of each thread that the server has. */
  const savedById = new Map<string, TThread>();
  const storedIds = new Set<string>();
  /** The threads deleted here. A save or a list that the server sent earlier must not bring one back. */
  const deletedIds = new Set<string>();
  /** Settles when the server has answered every save of a thread. */
  const savesById = new Map<string, Promise<void>>();
  const changedFields = new Set<WorkspaceAiToolsField>();
  let isHydrated = false;
  let isSaving = false;
  let needsSave = false;

  const update = (next: Partial<Snapshot>) => {
    snapshot = { ...snapshot, ...next };
    for (const listener of listeners) listener();
  };

  /** Saves the tools one write at a time, and never before the stored ones arrive. */
  const saveTools = async (): Promise<void> => {
    needsSave = true;
    if (isSaving || !isHydrated) return;
    isSaving = true;
    while (needsSave) {
      needsSave = false;
      const { tools } = snapshot;
      try {
        const saved = await handlers.saveTools?.(tools);
        if (saved) handlers.onToolsSaved?.(tools, saved.updatedAtMs);
      } catch (error) {
        handlers.onToolsSaveError?.(error);
      }
    }
    isSaving = false;
  };

  const saveThread = async (
    save: NonNullable<Handlers<TThread, TTools>['saveThread']>,
    thread: TThread,
    pageId: string | null
  ): Promise<void> => {
    const { id } = thread;
    savedById.set(id, thread);
    deletedIds.delete(id);
    try {
      const { updatedAtMs } = await save(thread, pageId);
      storedIds.add(id);
      if (!deletedIds.has(id)) {
        handlers.onThreadSaved?.(thread, pageId, updatedAtMs);
      }
    } catch (error) {
      if (savedById.get(id) === thread) savedById.delete(id);
      if (!deletedIds.has(id)) handlers.onThreadSaveError?.(thread, error);
    }
  };

  const trackSave = (threadId: string, save: Promise<void>): Promise<void> => {
    const saves = Promise.all([savesById.get(threadId), save]).then(() => {
      if (savesById.get(threadId) === saves) savesById.delete(threadId);
    });
    savesById.set(threadId, saves);

    return saves;
  };

  /** Deletes a thread on the server, after its saves, because a save that lands later stores it again. */
  const removeThread = async (threadId: string): Promise<void> => {
    const saves = savesById.get(threadId);
    if (saves) await saves;
    // Somebody saved the thread again in the meantime.
    if (!deletedIds.has(threadId)) return;
    if (storedIds.delete(threadId)) {
      try {
        await handlers.deleteThread?.(threadId);
      } catch (error) {
        deletedIds.delete(threadId);
        storedIds.add(threadId);
        throw error;
      }
    }
    handlers.onThreadDeleted?.(threadId);
  };

  return {
    /** Forgets a thread. Gives a promise when the server has to delete it too. */
    deleteThread: (
      threadId: string,
      { live }: LiveOption = {}
    ): Promise<void> | null => {
      savedById.delete(threadId);
      if (
        !live ||
        !handlers.deleteThread ||
        deletedIds.has(threadId) ||
        !(storedIds.has(threadId) || savesById.has(threadId))
      ) {
        return null;
      }
      deletedIds.add(threadId);

      return removeThread(threadId);
    },

    /** Saves each thread that changed since its last save. */
    flushDirtyThreads: (
      pageId: string | null,
      { live }: LiveOption = {}
    ): ReadonlyArray<Promise<void>> => {
      const save = handlers.saveThread;
      if (!live || !save) return [];

      return snapshot.threads
        .filter(
          (thread) => savedById.get(thread.id) !== thread && canSave(thread)
        )
        .map((thread) =>
          trackSave(thread.id, saveThread(save, thread, pageId))
        );
    },

    getSnapshot: () => snapshot,

    /** The threads, with a draft in front while it is not one of them. */
    getVisibleThreads: (draft: TThread | null): readonly TThread[] =>
      draft && !snapshot.threads.some(({ id }) => id === draft.id)
        ? [draft, ...snapshot.threads]
        : snapshot.threads,

    /** Takes over the stored tools, except for the fields that a person already changed. */
    hydrateTools: (stored: TTools | null) => {
      if (stored) {
        const { tools } = snapshot;
        const pick = <K extends WorkspaceAiToolsField>(field: K) =>
          changedFields.has(field) ? tools[field] : stored[field];
        update({
          tools: {
            connectors: pick('connectors'),
            memories: pick('memories'),
            // Somebody who never changed a skill has none stored, and keeps the built-in ones.
            skills: stored.skills.length > 0 ? pick('skills') : tools.skills,
            tasks: pick('tasks'),
            toolOverrides: pick('toolOverrides'),
          } as TTools,
        });
      }
      isHydrated = true;
      if (needsSave) void saveTools();
    },

    isStoredThread: (threadId: string) => storedIds.has(threadId),

    setThreads: (
      next:
        | readonly TThread[]
        | ((current: readonly TThread[]) => readonly TThread[])
    ) => {
      const threads =
        typeof next === 'function' ? next(snapshot.threads) : next;
      if (threads !== snapshot.threads) update({ threads });
    },

    setUsingFallback: (usingFallback: boolean) => {
      if (usingFallback !== snapshot.usingFallback) update({ usingFallback });
    },

    subscribe: (listener: () => void) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },

    /** Takes over the list of the server: adds new threads and drops the ones deleted elsewhere. */
    syncStoredThreads: (stored: readonly TThread[]) => {
      const { threads } = snapshot;
      const incoming = stored.filter(({ id }) => !deletedIds.has(id));
      const incomingIds = new Set(incoming.map(({ id }) => id));
      const currentIds = new Set(threads.map(({ id }) => id));
      const kept = threads.filter(
        ({ id }) => incomingIds.has(id) || !storedIds.has(id)
      );
      const added = incoming.filter(({ id }) => !currentIds.has(id));
      for (const thread of incoming) {
        storedIds.add(thread.id);
        if (!savedById.has(thread.id)) savedById.set(thread.id, thread);
      }
      if (added.length > 0 || kept.length < threads.length) {
        update({ threads: [...kept, ...added] });
      }
    },

    updateHandlers: (next: Handlers<TThread, TTools>) => {
      handlers = next;
    },

    updateToolsField: <K extends WorkspaceAiToolsField>(
      field: K,
      value: TTools[K],
      { live }: LiveOption = {}
    ) => {
      changedFields.add(field);
      update({ tools: { ...snapshot.tools, [field]: value } });
      if (live) void saveTools();
    },
  };
};
