'use client';

import {
  createPromptHistoryState,
  createPromptQueueState,
  navigatePromptHistory,
  popPromptStash,
  type PromptDraftSnapshot,
  type PromptQueueAction,
  type PromptQueueEffect,
  type PromptQueueItem,
  type PromptQueueState,
  type PromptStashEntry,
  recordPromptHistory,
  reducePromptQueue,
} from 'platejs/agent/prompt';
import * as React from 'react';

import {
  attachPromptFiles,
  dispatchPromptComposerKeyDown,
  handlePromptComposerPaste,
  makeFoldedPasteAttachment,
  makeInitialPromptAttachments,
  promptAttachmentFiles,
  type PromptComposerAttachment,
  type PromptComposerItem,
} from './prompt-composer-attachments';
import {
  buildPromptComposerItem,
  createInitialDraftState,
  deliverPromptQueueEffect,
  drainReadyPromptQueue,
  nextPromptComposerId,
  type PromptComposerDraftState,
  type PromptComposerOptions,
  type PromptComposerRefs,
  pushComposerDraftToStash,
  steerPromptDraft,
  submitPromptDraft,
  syncPromptQueueLifecycle,
  toDraftSnapshot,
  toDraftState,
} from './prompt-composer-state';
import {
  EMPTY_SLOTS,
  type PromptEditorKeyDownInfo,
  type PromptSkill,
} from './prompt-editor-types';
import type { PromptQueueRailProps } from './prompt-queue';

export {
  promptAttachmentFiles,
  type PromptComposerAttachment,
  type PromptComposerItem,
  type PromptComposerOptions,
};

/**
 * Single composer state owner unifying draft text, pinned skills, slot values,
 * unified file/paste attachments, `Cmd+S` Stash, `ArrowUp`/`ArrowDown` History,
 * and optional `reducePromptQueue`-backed Queue & Steer.
 */
export function usePromptComposer(options: PromptComposerOptions = {}) {
  const {
    followUpBehavior = 'queue',
    slots = EMPTY_SLOTS,
    status,
    onFocus,
    onSend,
  } = options;

  const [draftState, setDraftState] = React.useState<PromptComposerDraftState>(
    () =>
      createInitialDraftState(
        options,
        makeInitialPromptAttachments(options.initialFiles)
      )
  );
  const [webSearch, setWebSearch] = React.useState(
    options.initialWebSearch ?? false
  );
  const [stash, setStash] = React.useState<readonly PromptStashEntry[]>([]);
  const [historyState, setHistoryState] = React.useState(() =>
    createPromptHistoryState(options.initialHistory ?? [])
  );
  const [queueState, setQueueState] = React.useState<PromptQueueState>(() =>
    createPromptQueueState(followUpBehavior)
  );
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [paused, setPaused] = React.useState(false);
  const [sending, setSending] = React.useState(false);

  const refs = React.useRef<PromptComposerRefs>({
    awaitingTurn: false,
    editingId: null,
    editStash: null,
    manualStreaming: false,
    queue: queueState,
    resetEpoch: 0,
    sending: false,
    seq: 0,
  });

  const {
    activeSlot,
    attachments,
    message: draft,
    missing,
    pinned,
    slotValues,
  } = draftState;
  const busy =
    status !== undefined
      ? status === 'submitted' || status === 'streaming'
      : Boolean(queueState.activeRunId);
  const ready = status === 'ready';
  const hasDraft = draft.trim().length > 0 || attachments.length > 0;
  const nextId = (prefix: string) => nextPromptComposerId(refs, prefix);

  const setDraft: React.Dispatch<React.SetStateAction<string>> = (next) =>
    setDraftState((prev) => ({
      ...prev,
      message: typeof next === 'function' ? next(prev.message) : next,
    }));

  const commitQueue = (next: PromptQueueState) => {
    refs.current.queue = next;
    setQueueState(next);
  };

  const reduce = (action: PromptQueueAction): PromptQueueEffect | undefined => {
    const result = reducePromptQueue(refs.current.queue, action);
    commitQueue(result.state);
    if (result.effect) options.onQueueEffect?.(result.effect);
    return result.effect;
  };

  const restore = (
    snapshot: PromptQueueItem | PromptStashEntry | PromptDraftSnapshot | null
  ) => setDraftState(toDraftState(snapshot));

  const updateSlot = (name: string, value: string) =>
    setDraftState((prev) => ({
      ...prev,
      activeSlot: name,
      missing: prev.missing.filter((slot) => slot !== name),
      slotValues: { ...prev.slotValues, [name]: value },
    }));

  const addPaste = (text: string, raw = false) => {
    const folded = makeFoldedPasteAttachment(text, {
      currentLength: draft.length,
      foldLines: options.foldLines,
      foldMaxChars: options.foldMaxChars,
      id: nextId('paste'),
      pasteFilename: options.pasteFilename,
      raw,
    });
    if (!folded) return false;
    setDraftState((prev) => ({
      ...prev,
      attachments: [...prev.attachments, folded],
    }));
    return true;
  };

  const addFiles = (files: FileList | Iterable<File> | null | undefined) =>
    attachPromptFiles(files, nextId, (updater) =>
      setDraftState((prev) => ({
        ...prev,
        attachments: updater(prev.attachments),
      }))
    );

  const commit = (message?: string) => {
    setHistoryState((prev) =>
      recordPromptHistory(prev, toDraftSnapshot(draftState, message))
    );
    setDraftState((prev) => ({ ...toDraftState(null), pinned: prev.pinned }));
  };

  const stashDraft = (): boolean => {
    if (refs.current.editingId !== null || (!hasDraft && pinned.length === 0)) {
      return false;
    }
    const next = pushComposerDraftToStash(
      draftState,
      stash,
      nextId('stash'),
      options.onStash
    );
    if (!next) return false;
    setStash(next);
    setDraftState(toDraftState(null));
    return true;
  };

  const deliverEffect = (effect: PromptQueueEffect | undefined) =>
    deliverPromptQueueEffect(effect, {
      commitQueue,
      onFocus,
      onSend,
      reduce,
      refs,
      restore,
      setPaused,
      setSending,
    });

  const syncRun = (streaming: boolean) => {
    refs.current.manualStreaming = streaming;
    const { activeRunId } = refs.current.queue;
    if (streaming) {
      refs.current.awaitingTurn = false;
      if (!activeRunId) reduce({ runId: nextId('run'), type: 'run-started' });
    } else if (
      activeRunId &&
      refs.current.editingId === null &&
      !refs.current.sending &&
      !paused
    ) {
      deliverEffect(reduce({ runId: activeRunId, type: 'run-ended' }));
    }
  };

  const syncLifecycle = React.useEffectEvent(() =>
    syncPromptQueueLifecycle(status, busy, ready, paused, {
      commitQueue,
      reduce,
      refs,
    })
  );
  React.useLayoutEffect(() => {
    syncLifecycle();
  }, [busy, paused, queueState.activeRunId, ready, status]);

  const drainReady = React.useEffectEvent(() => {
    if (status === undefined) {
      const { activeRunId } = refs.current.queue;
      if (
        !refs.current.manualStreaming &&
        activeRunId &&
        refs.current.editingId === null &&
        !refs.current.sending &&
        !paused
      ) {
        deliverEffect(reduce({ runId: activeRunId, type: 'run-ended' }));
      }
      return;
    }
    drainReadyPromptQueue(status, ready, paused, {
      deliverEffect,
      reduce,
      refs,
    });
  });
  React.useEffect(() => {
    drainReady();
  }, [editingId, paused, queueState.items, ready, sending]);

  const setEditing = (next: string | null) => {
    refs.current.editingId = next;
    setEditingId(next);
  };
  const cancelEdit = () => {
    setEditing(null);
    restore(refs.current.editStash);
    refs.current.editStash = null;
    onFocus?.();
  };
  const editItem = (itemId: string) => {
    const target = refs.current.queue.items.find((item) => item.id === itemId);
    if (!target) return;
    if (refs.current.editingId === null) {
      refs.current.editStash = toDraftSnapshot(draftState);
    }
    setEditing(target.id);
    restore(target);
    onFocus?.();
  };
  const editLatest = () => {
    const last = refs.current.queue.items.at(-1);
    if (last) editItem(last.id);
  };
  const removeQueued = (itemId: string) => {
    reduce({ itemId, type: 'remove' });
    if (refs.current.editingId === itemId) cancelEdit();
  };

  const buildItem = (id?: string): PromptComposerItem | null => {
    const built = buildPromptComposerItem(
      draftState,
      slots,
      id ?? nextId('msg')
    );
    setDraftState((prev) =>
      prev.missing === built.missing
        ? prev
        : { ...prev, missing: built.missing }
    );
    return built.item;
  };

  const steer = (itemId?: string) => {
    if (refs.current.sending) return;
    const targetId = itemId ?? refs.current.queue.items[0]?.id;
    if (!targetId) return;
    const effect = reduce({
      deliveryId: nextId('promote'),
      itemId: targetId,
      type: 'promote-next',
    });
    if (deliverEffect(effect) && refs.current.editingId === targetId) {
      cancelEdit();
    }
  };

  const getActionCtx = () => ({
    buildItem,
    busy,
    cancelEdit,
    commit,
    deliverEffect,
    draftState,
    hasDraft,
    hasSend: Boolean(onSend),
    reduce,
    refs,
  });
  const steerDraft = () => steerPromptDraft(getActionCtx());
  const submit = () => submitPromptDraft(getActionCtx());

  const onKeyDown = (
    event: React.KeyboardEvent<HTMLElement>,
    info?: PromptEditorKeyDownInfo
  ) =>
    dispatchPromptComposerKeyDown(event, info, {
      busy,
      canStash: Boolean(options.enableStash || options.onStash),
      draft,
      editingId: refs.current.editingId,
      hasDraft,
      hasHistory: historyState.entries.length > 0,
      hasPinned: pinned.length > 0,
      hasSend: Boolean(onSend),
      historyIndex: historyState.index,
      queueItems: refs.current.queue.items,
      onCancelEdit: cancelEdit,
      onEditLatest: editLatest,
      onHistory: (direction) => {
        const next = navigatePromptHistory(
          historyState,
          direction,
          toDraftSnapshot(draftState)
        );
        setHistoryState(next.state);
        restore(next.draft);
      },
      onStash: stashDraft,
      onSteerDraft: steerDraft,
      onSteerItem: steer,
    });

  const pause = () => {
    setPaused(true);
    const { activeRunId } = refs.current.queue;
    if (activeRunId) reduce({ runId: activeRunId, type: 'stop-reached-run' });
  };

  const railProps: PromptQueueRailProps = {
    editingId,
    onCancelEdit: cancelEdit,
    onEdit: (item) => editItem(item.id),
    onRemove: removeQueued,
    onSteer: steer,
    state: queueState,
  };

  return {
    activeSlot,
    addFiles,
    addPaste,
    appendText: (text: string) =>
      setDraft((prev) => (prev.trim() ? `${prev.trimEnd()} ${text}` : text)),
    attachments,
    busy,
    cancelEdit,
    commit,
    dispatchQueue: reduce,
    draft,
    editItem,
    editLatest,
    editingId,
    editorProps: {
      pinnedSkills: pinned,
      rawPasteShortcut: true as const,
      slots,
      slotValues,
      value: draft,
      onChange: setDraft,
      onFiles: (files: File[]) => {
        void addFiles(files);
      },
      onKeyDown,
      onPaste: (
        event: React.ClipboardEvent<HTMLDivElement>,
        info?: { readonly rawPaste?: boolean }
      ) => handlePromptComposerPaste(event, info, { addFiles, addPaste }),
      onPinSkill: (skill: PromptSkill) =>
        setDraftState((prev) =>
          prev.pinned.includes(skill.name)
            ? prev
            : { ...prev, pinned: [...prev.pinned, skill.name] }
        ),
      onSlotChange: updateSlot,
    },
    files: promptAttachmentFiles(attachments),
    hasDraft,
    history: historyState.entries,
    items: queueState.items as readonly PromptComposerItem[],
    missing,
    onKeyDown,
    onSubmit: (event: React.SyntheticEvent<HTMLFormElement>) => {
      event.preventDefault();
      submit();
    },
    pause,
    paused,
    pinned,
    railProps,
    removeAttachment: (id: string) =>
      setDraftState((prev) => ({
        ...prev,
        attachments: prev.attachments.filter((item) => item.id !== id),
      })),
    removeQueued,
    reset: () => {
      refs.current.resetEpoch += 1;
      refs.current.awaitingTurn = false;
      refs.current.editStash = null;
      refs.current.manualStreaming = false;
      refs.current.sending = false;
      commitQueue(createPromptQueueState(followUpBehavior));
      setDraftState(toDraftState(null));
      setHistoryState(createPromptHistoryState([]));
      setStash([]);
      setEditing(null);
      setPaused(false);
      setSending(false);
    },
    restore,
    restoreStash: (id: string) => {
      const { entries, restored } = popPromptStash(stash, id);
      setStash(entries);
      if (restored) restore(restored);
    },
    sending,
    setBehavior: (behavior: 'queue' | 'steer') =>
      reduce({ behavior, type: 'set-behavior' }),
    setDraft,
    setWebSearch,
    slotValues,
    stash,
    stashDraft,
    state: queueState,
    steer,
    steerDraft,
    submit,
    syncRun,
    toggleWebSearch: () => setWebSearch((prev) => !prev),
    unpin: (name: string) =>
      setDraftState((prev) => ({
        ...prev,
        pinned: prev.pinned.filter((skill) => skill !== name),
      })),
    updateSlot,
    webSearch,
  };
}
