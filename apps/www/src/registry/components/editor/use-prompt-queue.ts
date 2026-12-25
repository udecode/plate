'use client';

import {
  createPromptQueueState,
  type PromptQueueAction,
  type PromptQueueEffect,
  type PromptQueueItem,
  type PromptQueueState,
  reducePromptQueue,
} from 'platejs/ai/prompt';
import { isComposingKeyEvent } from 'platejs/dom';
import * as React from 'react';

import type { PromptQueueRailProps } from './prompt-queue';

/** A message that waits its turn while the agent is still replying. */
export type QueuedPrompt = Readonly<{
  files?: readonly File[];
  id: string;
  text: string;
}>;

export type PromptDraft = Omit<QueuedPrompt, 'id'>;

type SendRecoveryMeta = Readonly<{
  foregroundItem?: PromptQueueItem;
  steer?: Readonly<{
    deliveryId: string;
    queueItem: PromptQueueItem;
    runId: string;
  }>;
}>;

function toQueued(
  item: PromptQueueItem,
  filesMap: Readonly<Record<string, readonly File[]>>,
  overrideFiles?: readonly File[]
): QueuedPrompt {
  const files =
    overrideFiles && overrideFiles.length > 0
      ? overrideFiles
      : filesMap[item.id];

  return files && files.length > 0
    ? { files, id: item.id, text: item.message }
    : { id: item.id, text: item.message };
}

function recoverRejectedSend(
  current: PromptQueueState,
  meta?: SendRecoveryMeta
): { nextState: PromptQueueState; pauseQueue: boolean } | null {
  if (meta?.steer) {
    if (current.inFlightSteer?.deliveryId !== meta.steer.deliveryId) {
      return null;
    }
    const recovered: PromptQueueItem = Object.freeze({
      ...meta.steer.queueItem,
      deliveryId: undefined,
      recovered: true,
    });

    return {
      nextState: Object.freeze({
        ...current,
        inFlightSteer: null,
        items: Object.freeze([recovered, ...current.items]),
      }),
      pauseQueue: false,
    };
  }
  if (
    meta?.foregroundItem &&
    !current.items.some((entry) => entry.id === meta.foregroundItem?.id)
  ) {
    return {
      nextState: Object.freeze({
        ...current,
        items: Object.freeze([meta.foregroundItem, ...current.items]),
      }),
      pauseQueue: true,
    };
  }

  return null;
}

function isCaretAtStartOfField(field: HTMLElement) {
  const selection = field.ownerDocument.getSelection();
  if (!selection?.isCollapsed || selection.rangeCount === 0) return false;
  const caret = selection.getRangeAt(0);
  if (!field.contains(caret.startContainer)) return false;
  const before = field.ownerDocument.createRange();
  before.selectNodeContents(field);
  before.setEnd(caret.startContainer, caret.startOffset);
  return before.toString().replaceAll(/[\u200B\uFEFF]/g, '').length === 0;
}

/** Queue & Steer hook for a chat composer, backed by `reducePromptQueue`. */
export function usePromptQueue({
  draft: promptDraft,
  status,
  onLoad,
  onSend,
}: {
  draft: PromptDraft;
  onLoad: (draft: PromptDraft | null) => void;
  onSend: (item: QueuedPrompt, steer: boolean) => Promise<void> | void;
  status: 'error' | 'ready' | 'streaming' | 'submitted';
}) {
  const busy = status === 'submitted' || status === 'streaming';
  const ready = status === 'ready';
  const [queueState, setQueueState] = React.useState<PromptQueueState>(() =>
    createPromptQueueState('queue')
  );
  const queueRef = React.useRef(queueState);
  const [filesById, setFilesById] = React.useState<
    Readonly<Record<string, readonly File[]>>
  >({});
  const filesByIdRef = React.useRef(filesById);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const editingIdRef = React.useRef<string | null>(null);
  const [paused, setPaused] = React.useState(false);
  const [sending, setSending] = React.useState(false);
  const sendingRef = React.useRef(false);
  const awaitingTurnRef = React.useRef(false);
  const stashRef = React.useRef<PromptDraft | null>(null);
  const seqRef = React.useRef(0);
  const hasDraft = promptDraft.text.trim().length > 0;

  const nextId = (prefix: string) => {
    seqRef.current += 1;
    return `${prefix}-${seqRef.current}`;
  };

  const commitQueue = (next: PromptQueueState) => {
    queueRef.current = next;
    setQueueState(next);
  };

  const reduce = (action: PromptQueueAction): PromptQueueEffect | undefined => {
    const result = reducePromptQueue(queueRef.current, action);
    commitQueue(result.state);
    return result.effect;
  };

  const setItemFiles = (id: string, files: readonly File[] | undefined) => {
    const next = { ...filesByIdRef.current };
    if (files && files.length > 0) next[id] = files;
    else delete next[id];
    filesByIdRef.current = next;
    setFilesById(next);
  };

  const setEditing = (next: string | null) => {
    editingIdRef.current = next;
    setEditingId(next);
  };

  const send = (
    item: QueuedPrompt,
    isSteer: boolean,
    meta?: SendRecoveryMeta
  ) => {
    if (sendingRef.current) return false;
    sendingRef.current = true;
    awaitingTurnRef.current = true;
    setSending(true);
    setPaused(false);
    void Promise.resolve()
      .then(() => onSend(item, isSteer))
      .then(
        () => {
          setItemFiles(item.id, undefined);
          if (meta?.steer) {
            reduce({
              deliveryId: meta.steer.deliveryId,
              runId: meta.steer.runId,
              type: 'ack-steer',
            });
          }
        },
        () => {
          awaitingTurnRef.current = false;
          if (item.files && item.files.length > 0) {
            setItemFiles(item.id, item.files);
          }
          const recovered = recoverRejectedSend(queueRef.current, meta);
          if (recovered) {
            commitQueue(recovered.nextState);
            if (recovered.pauseQueue) setPaused(true);
          }
        }
      )
      .finally(() => {
        sendingRef.current = false;
        setSending(false);
      });
    return true;
  };

  const deliverEffect = (
    effect: PromptQueueEffect | undefined,
    overrideFiles?: readonly File[]
  ): boolean => {
    if (!effect) return false;
    if (effect.type === 'dispatch-foreground') {
      return send(
        toQueued(effect.item, filesByIdRef.current, overrideFiles),
        false,
        { foregroundItem: effect.item }
      );
    }
    if (effect.type === 'dispatch-steer') {
      return send(
        toQueued(effect.item, filesByIdRef.current, overrideFiles),
        true,
        {
          steer: {
            deliveryId: effect.deliveryId,
            queueItem: effect.item,
            runId: effect.runId,
          },
        }
      );
    }
    return false;
  };

  const syncLifecycle = React.useEffectEvent(() => {
    const { current } = queueRef;
    const { activeRunId } = current;
    if (busy) {
      awaitingTurnRef.current = false;
      if (!activeRunId) reduce({ runId: nextId('run'), type: 'run-started' });
      return;
    }
    if (status === 'error') {
      awaitingTurnRef.current = false;
      if (activeRunId) {
        if (current.inFlightSteer) {
          reduce({ runId: activeRunId, type: 'run-ended' });
        } else {
          commitQueue(
            Object.freeze({
              ...current,
              activeRunId: null,
              stopReachedRun: false,
            })
          );
        }
      }
      return;
    }
    if (ready && activeRunId && paused) {
      reduce({ runId: activeRunId, type: 'run-ended' });
    }
  });

  React.useLayoutEffect(() => {
    syncLifecycle();
  }, [busy, paused, ready, status]);

  const drainReady = React.useEffectEvent(() => {
    if (!ready || paused || editingIdRef.current !== null) return;
    if (sendingRef.current || awaitingTurnRef.current) return;
    const { activeRunId, items: currentItems } = queueRef.current;
    if (activeRunId) {
      deliverEffect(reduce({ runId: activeRunId, type: 'run-ended' }));
      return;
    }
    if (currentItems.length === 0) return;
    deliverEffect(
      reduce({ deliveryId: nextId('drain'), type: 'promote-next' })
    );
  });

  React.useEffect(() => {
    drainReady();
  }, [editingId, paused, queueState.items, ready, sending]);

  const cancelEdit = () => {
    setEditing(null);
    onLoad(stashRef.current);
    stashRef.current = null;
  };

  const editItem = (itemId: string) => {
    const target = queueRef.current.items.find((item) => item.id === itemId);
    if (!target) return;
    if (editingIdRef.current === null) stashRef.current = promptDraft;
    setEditing(target.id);
    onLoad(toQueued(target, filesByIdRef.current));
  };

  const remove = (itemId: string) => {
    reduce({ itemId, type: 'remove' });
    setItemFiles(itemId, undefined);
    if (editingIdRef.current === itemId) cancelEdit();
  };

  const isSlashSteerRejected = (effect: PromptQueueEffect | undefined) =>
    effect?.type === 'rejected' &&
    effect.reason === 'slash-command' &&
    !queueRef.current.stopReachedRun &&
    !queueRef.current.inFlightSteer;

  const steer = (itemId?: string) => {
    if (sendingRef.current) return;
    const targetId = itemId ?? queueRef.current.items[0]?.id;
    const target = targetId
      ? queueRef.current.items.find((item) => item.id === targetId)
      : undefined;
    if (!target) return;
    const effect = reduce({
      deliveryId: nextId('promote'),
      itemId: target.id,
      type: 'promote-next',
    });
    if (isSlashSteerRejected(effect)) {
      if (
        send(toQueued(target, filesByIdRef.current), true, {
          foregroundItem: target,
        })
      ) {
        reduce({ itemId: target.id, type: 'remove' });
        if (editingIdRef.current === target.id) cancelEdit();
      }
      return;
    }
    if (deliverEffect(effect) && editingIdRef.current === target.id) {
      cancelEdit();
    }
  };

  const steerDraft = () => {
    if (!hasDraft || sendingRef.current) return;
    const id = editingIdRef.current ?? crypto.randomUUID();
    const editingExisting = editingIdRef.current !== null;
    const item = {
      createdAt: Date.now(),
      id,
      message: promptDraft.text,
      pinnedSkillIds: [] as readonly string[],
    };
    const effect = reduce({
      deliveryId: nextId('steer'),
      item,
      mode: 'steer',
      type: 'submit',
    });
    const accepted = isSlashSteerRejected(effect)
      ? send(toQueued(item, filesByIdRef.current, promptDraft.files), true, {
          foregroundItem: item,
        })
      : (effect?.type === 'dispatch-steer' ||
          effect?.type === 'dispatch-foreground') &&
        deliverEffect(effect, promptDraft.files);
    if (!accepted) return;
    if (editingExisting) {
      reduce({ itemId: id, type: 'remove' });
      cancelEdit();
    } else {
      onLoad(null);
    }
  };

  const submit = () => {
    if (editingIdRef.current !== null) {
      const id = editingIdRef.current;
      if (hasDraft) {
        setItemFiles(id, promptDraft.files);
        reduce({ itemId: id, message: promptDraft.text, type: 'update-item' });
      } else {
        reduce({ itemId: id, type: 'remove' });
        setItemFiles(id, undefined);
      }
      cancelEdit();
      return;
    }
    if (!hasDraft || (!busy && sendingRef.current)) return;
    const id = crypto.randomUUID();
    setItemFiles(id, promptDraft.files);
    const effect = reduce({
      item: {
        createdAt: Date.now(),
        id,
        message: promptDraft.text,
        pinnedSkillIds: [],
      },
      mode: 'queue',
      type: 'submit',
    });
    if (effect?.type === 'rejected') {
      setItemFiles(id, undefined);
      return;
    }
    if (effect?.type === 'dispatch-foreground') {
      if (deliverEffect(effect)) onLoad(null);
      return;
    }
    onLoad(null);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (isComposingKeyEvent(event)) return;
    const mod = event.metaKey || event.ctrlKey;
    const currentItems = queueRef.current.items;
    if (event.key === 'Enter' && mod && !event.altKey) {
      const target = event.shiftKey ? currentItems[0] : undefined;
      if (
        event.shiftKey
          ? !target
          : editingIdRef.current === null && !(busy && hasDraft)
      ) {
        return;
      }
      event.preventDefault();
      if (event.repeat) return;
      if (target) steer(target.id);
      else steerDraft();
    } else if (
      event.key === 'ArrowUp' &&
      event.altKey &&
      !mod &&
      !event.shiftKey &&
      currentItems.length > 0 &&
      (promptDraft.text.length === 0 ||
        isCaretAtStartOfField(event.currentTarget))
    ) {
      const last = currentItems.at(-1);
      event.preventDefault();
      if (last) editItem(last.id);
    } else if (event.key === 'Escape' && editingIdRef.current !== null) {
      event.preventDefault();
      cancelEdit();
    }
  };

  const pause = () => {
    setPaused(true);
    const { activeRunId } = queueRef.current;
    if (activeRunId) reduce({ runId: activeRunId, type: 'stop-reached-run' });
  };

  const attachmentCounts: Record<string, number> = {};
  for (const item of queueState.items) {
    const count =
      (item.attachments?.length ?? 0) + (filesById[item.id]?.length ?? 0);
    if (count > 0) attachmentCounts[item.id] = count;
  }

  const railProps: PromptQueueRailProps = {
    attachmentCounts,
    editingId,
    onCancelEdit: cancelEdit,
    onEdit: (item) => editItem(item.id),
    onRemove: remove,
    onSteer: steer,
    state: queueState,
  };

  return {
    busy,
    cancelEdit,
    editingId,
    hasDraft,
    items: queueState.items.map((item) => toQueued(item, filesById)),
    onKeyDown,
    onSubmit: (event: React.SyntheticEvent<HTMLFormElement>) => {
      event.preventDefault();
      submit();
    },
    pause,
    paused,
    railProps,
    reset: () => {
      commitQueue(createPromptQueueState('queue'));
      filesByIdRef.current = {};
      setFilesById({});
      setEditing(null);
      setPaused(false);
      awaitingTurnRef.current = false;
      stashRef.current = null;
    },
    sending,
    state: queueState,
    steerDraft,
    submit,
  };
}
