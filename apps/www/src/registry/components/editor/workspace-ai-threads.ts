'use client';

import { forkThreadBranch } from 'platejs/ai/memory';
import * as React from 'react';

import {
  type AiMessage,
  type Message,
  type Thread,
  type WorkspaceAiView,
  branchMessages,
  createWorkspaceAiThread,
} from '@/registry/components/editor/workspace-ai-drawer-model';
import type { StagedBranchEntry } from '@/registry/components/editor/workspace-ai-edits';
import {
  groupThreads,
  threadHasMessages,
  threadLink,
} from '@/registry/components/editor/workspace-ai-formatting';
import type { WorkspaceAiDrawerSession } from '@/registry/components/editor/workspace-ai-session';
import type { ActiveDrawerRun } from '@/registry/components/editor/workspace-ai-turn-runner';

export function useWorkspaceAiThreadActions({
  activeThread,
  busy,
  ephemeral,
  incognito,
  messages,
  onCopyThreadLink,
  onShareThread,
  ownerId,
  resetQueueRef,
  runRef,
  send,
  session,
  sessionRef,
  setActiveThreadId,
  setCopy,
  setEditingMessageId,
  setView,
  stagedBranchesRef,
  stop,
  tenantId,
  threads,
}: Readonly<{
  activeThread: Thread | undefined;
  busy: boolean;
  ephemeral: boolean;
  incognito: boolean;
  messages: readonly Message[];
  onCopyThreadLink?: (threadId: string) => void;
  onShareThread?: (threadId: string) => void;
  ownerId: string;
  resetQueueRef: React.RefObject<() => void>;
  runRef: React.RefObject<ActiveDrawerRun | null>;
  send: (
    raw: string,
    options?: Readonly<{
      base?: readonly Message[];
      branchId?: string;
      files?: readonly File[];
      pageIds?: readonly string[];
    }>
  ) => Promise<void>;
  session: WorkspaceAiDrawerSession;
  sessionRef: React.RefObject<WorkspaceAiDrawerSession>;
  setActiveThreadId: (next: string | null) => void;
  setCopy: (copy: { id: string; ok: boolean } | null) => void;
  setEditingMessageId: (id: string | null) => void;
  setView: (view: WorkspaceAiView) => void;
  stagedBranchesRef?: React.RefObject<Map<string, StagedBranchEntry>>;
  stop: () => void;
  tenantId: string;
  threads: readonly Thread[];
}>) {
  const [threadsOpen, setThreadsOpen] = React.useState(false);
  const [threadQuery, setThreadQuery] = React.useState('');
  const [showArchived, setShowArchived] = React.useState(false);
  const [renaming, setRenaming] = React.useState<string | null>(null);
  const [listNowMs, setListNowMs] = React.useState(() => Date.now());
  const [forkError, setForkError] = React.useState<string | null>(null);
  const renameInputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (renaming) renameInputRef.current?.select();
  }, [renaming]);

  const updateThread = (threadId: string, update: (thread: Thread) => Thread) =>
    sessionRef.current.setThreads((current) =>
      current.map((thread) =>
        thread.id === threadId ? update(thread) : thread
      )
    );

  const updateMessages = (
    threadId: string,
    branchId: string,
    update: (current: readonly Message[]) => readonly Message[]
  ) =>
    updateThread(threadId, (thread) => ({
      ...thread,
      messagesByBranch: {
        ...thread.messagesByBranch,
        [branchId]: update(branchMessages(thread, branchId)),
      },
    }));

  const patchAiMessage = (
    threadId: string,
    branchId: string,
    messageId: string,
    update: (message: AiMessage) => AiMessage
  ) =>
    updateMessages(threadId, branchId, (current) =>
      current.map((message) =>
        message.id === messageId && message.role === 'ai'
          ? update(message)
          : message
      )
    );

  const replaceActiveThread = (nextIncognito: boolean) => {
    const left = activeThread?.incognito ? activeThread.id : null;
    const thread = createWorkspaceAiThread({
      incognito: nextIncognito,
      ownerId,
      tenantId,
    });

    if (left && runRef.current?.threadId === left) stop();
    resetQueueRef.current();
    session.setThreads((current) => [
      thread,
      ...current.filter((item) => item.id !== left),
    ]);
    setActiveThreadId(thread.id);
  };

  const setIncognito = (next: boolean) => {
    session.setIncognito?.(next);
    if (!activeThread || Boolean(activeThread.incognito) === next) return;
    if (threadHasMessages(activeThread)) {
      replaceActiveThread(next);

      return;
    }

    updateThread(activeThread.id, ({ incognito: _incognito, ...thread }) =>
      next ? { ...thread, incognito: true } : thread
    );
  };

  const newChat = () => {
    setView('chat');
    setThreadsOpen(false);
    if (!activeThread || threadHasMessages(activeThread)) {
      replaceActiveThread(incognito);
    } else if (Boolean(activeThread.incognito) !== incognito) {
      setIncognito(incognito);
    }
  };

  const selectThread = (threadId: string) => {
    if (threadId !== activeThread?.id) {
      const left = activeThread?.incognito ? activeThread.id : null;

      if (left && runRef.current?.threadId === left) stop();
      resetQueueRef.current();
      if (left) {
        session.setThreads((current) =>
          current.filter((item) => item.id !== left)
        );
      }
      if (incognito) session.setIncognito?.(false);
    }
    setActiveThreadId(threadId);
    setThreadsOpen(false);
    setView('chat');
  };

  const leaveThread = (threadId: string) => {
    if (activeThread?.id !== threadId) return;

    if (runRef.current?.threadId === threadId) stop();
    resetQueueRef.current();

    const liveThreads =
      sessionRef.current.shownThreads ?? sessionRef.current.threads;
    const next = liveThreads.find(
      (thread) => thread.id !== threadId && !thread.archivedAtMs
    );

    if (next) {
      setActiveThreadId(next.id);
      return;
    }

    const thread = createWorkspaceAiThread({ incognito, ownerId, tenantId });

    session.setThreads((current) => [thread, ...current]);
    setActiveThreadId(thread.id);
  };

  const renameThread = (threadId: string, title: string) => {
    const next = title.trim();

    setRenaming(null);
    if (!next) return;
    updateThread(threadId, (thread) =>
      thread.title === next
        ? thread
        : { ...thread, title: next, updatedAtMs: Date.now() }
    );
  };

  const togglePin = (threadId: string) =>
    updateThread(threadId, (thread) => ({
      ...thread,
      pinnedAtMs: thread.pinnedAtMs ? null : Date.now(),
    }));

  const toggleArchive = (threadId: string) => {
    const liveThreads =
      sessionRef.current.shownThreads ?? sessionRef.current.threads;
    const archived = liveThreads.find(
      (thread) => thread.id === threadId
    )?.archivedAtMs;

    updateThread(threadId, (thread) => ({
      ...thread,
      archivedAtMs: archived ? null : Date.now(),
    }));
    if (!archived) leaveThread(threadId);
  };

  const deleteThread = (threadId: string) => {
    if (runRef.current?.threadId === threadId) stop();
    const stagedBranches = stagedBranchesRef?.current;
    if (stagedBranches && stagedBranches.size > 0) {
      const liveThreads =
        sessionRef.current.shownThreads ?? sessionRef.current.threads;
      const targetThread = liveThreads.find((t) => t.id === threadId);
      if (targetThread) {
        const messageIds = new Set<string>();
        for (const list of Object.values(targetThread.messagesByBranch)) {
          for (const msg of list) messageIds.add(msg.id);
        }
        for (const msgId of messageIds) {
          const entry = stagedBranches.get(msgId);
          if (entry) {
            entry.branch.destroy();
            stagedBranches.delete(msgId);
          }
        }
      }
    }
    session.setThreads((current) =>
      current.filter((thread) => thread.id !== threadId)
    );
    leaveThread(threadId);
    session.deleteThread(threadId);
  };

  const copyThreadLink = async (threadId: string) => {
    if (onCopyThreadLink) {
      onCopyThreadLink(threadId);
      return;
    }

    const copyId = `link:${threadId}`;

    try {
      await navigator.clipboard.writeText(threadLink(threadId));
      setCopy({ id: copyId, ok: true });
    } catch {
      setCopy({ id: copyId, ok: false });
    }
  };

  const shareThread = (threadId: string) => {
    if (onShareThread) onShareThread(threadId);
    else void copyThreadLink(threadId);
  };

  const forkActiveBranch = (
    fromMessageId: string,
    seed: readonly Message[],
    onForked: (branchId: string) => void
  ) => {
    if (!activeThread) return;

    const fork: { result?: ReturnType<typeof forkThreadBranch> } = {};

    updateThread(activeThread.id, (thread) => {
      const parent = thread.branches.find(
        (branch) => branch.id === thread.activeBranchId
      );

      if (!parent) return thread;

      const result = forkThreadBranch(thread.branches, {
        artifactState: { kind: 'none' },
        branchId: `${thread.id}-branch-${thread.branches.length + 1}`,
        forkedFromMessageId: fromMessageId,
        incognito: ephemeral,
        label: `Branch ${thread.branches.length}`,
        nowMs: Date.now(),
        ownerId: parent.ownerId,
        parentBranchId: parent.id,
        projectId: parent.projectId,
        tenantId: parent.tenantId,
        threadId: thread.id,
      });

      fork.result = result;

      return result.ok
        ? {
            ...thread,
            activeBranchId: result.branch.id,
            branches: result.branches,
            messagesByBranch: {
              ...thread.messagesByBranch,
              [result.branch.id]: seed,
            },
          }
        : thread;
    });

    if (!fork.result) return;
    if (!fork.result.ok) {
      setForkError(fork.result.reason);

      return;
    }
    setForkError(null);
    onForked(fork.result.branch.id);
  };

  const forkBranch = () => {
    const last = messages.at(-1);

    if (last) forkActiveBranch(last.id, messages, () => setThreadsOpen(false));
  };

  const rerun = (userIndex: number, text: string) => {
    const previous = messages[userIndex - 1];
    const base = messages.slice(0, userIndex);

    if (!activeThread || busy) return;

    setEditingMessageId(null);

    const run = (branchId: string) => void send(text, { base, branchId });

    if (!ephemeral && previous) forkActiveBranch(previous.id, base, run);
    else run(activeThread.activeBranchId);
  };

  const retry = (index: number) => {
    let userIndex = -1;
    for (let i = Math.min(index - 1, messages.length - 1); i >= 0; i -= 1) {
      if (messages[i]?.role === 'user') {
        userIndex = i;
        break;
      }
    }
    const prompt = messages[userIndex];

    if (prompt?.role === 'user') rerun(userIndex, prompt.text);
  };

  const savedThreads = threads.filter((thread) => !thread.incognito);
  const archivedThreads = savedThreads.filter((thread) => thread.archivedAtMs);
  const threadQueryText = threadQuery.trim().toLowerCase();
  const matchesQuery = (thread: Thread) =>
    (thread.title ?? 'New chat').toLowerCase().includes(threadQueryText);
  const threadGroups = groupThreads(
    savedThreads.filter(
      (thread) => !thread.archivedAtMs && matchesQuery(thread)
    ),
    listNowMs
  );
  const shownArchived = archivedThreads.filter(matchesQuery);
  const hasMessages = messages.length > 0;
  const threadSaved = hasMessages && !activeThread?.incognito;
  const branchIndex =
    activeThread?.branches.findIndex(
      (branch) => branch.id === activeThread.activeBranchId
    ) ?? -1;
  const selectBranch = (branchId: string) =>
    activeThread &&
    updateThread(activeThread.id, (thread) => ({
      ...thread,
      activeBranchId: branchId,
    }));
  const branches =
    activeThread?.branches.map((branch) => ({
      ...branch,
      turnCount: branchMessages(activeThread, branch.id).filter(
        (message) => message.role === 'user'
      ).length,
    })) ?? [];

  return {
    archivedThreads,
    branchIndex,
    branches,
    copyThreadLink,
    deleteThread,
    forkActiveBranch,
    forkBranch,
    forkError,
    hasMessages,
    listNowMs,
    newChat,
    patchAiMessage,
    renameInputRef,
    renameThread,
    renaming,
    rerun,
    retry,
    savedThreads,
    selectBranch,
    selectThread,
    setIncognito,
    setListNowMs,
    setRenaming,
    setShowArchived,
    setThreadQuery,
    setThreadsOpen,
    shareThread,
    showArchived,
    shownArchived,
    threadGroups,
    threadQuery,
    threadSaved,
    threadsOpen,
    toggleArchive,
    togglePin,
    updateThread,
  };
}
