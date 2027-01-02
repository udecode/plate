'use client';

import {
  byId,
  type DocumentJSON,
  elementOf,
  getPluginStore,
  hasPlugin,
  isElementNode,
  type NodeJSON,
  type Plugin,
  valueOf,
} from 'platejs';
import {
  type ArtifactBlockTarget,
  type ArtifactReviewComment,
  type ArtifactTurnChunk,
  type ArtifactTurnResult,
  type ArtifactTurnStatus,
  type ArtifactTurnStopReason,
  buildArtifactTargetLabelMap,
  canonicalizeWorkspaceJson,
  computeStreamedWordDiff,
  countArtifactWords,
  describeDocumentTarget,
  describeTarget,
  diffWords,
  formatArtifactTurnStopMessage,
  formatReviewCommentChip,
  listTargets,
  resolveArtifactTurnFinalStatus,
  selectArtifactTarget,
  spansToHunks,
  type WordDiffSpan,
} from 'platejs/agent/artifacts';
import {
  formatPromptTitle,
  type PromptStashAttachment,
} from 'platejs/agent/prompt';
import { createEditorAI } from 'platejs/ai';
import {
  AuthoredPlugin,
  authoredAccept,
  authoredChange,
  authoredChanges,
  authoredReject,
  authoredWithdraw,
} from 'platejs/authored';
import { createEditor, type Editor } from 'platejs/react';
import { SyncPlugin, syncStatus } from 'platejs/sync';
import * as React from 'react';

import {
  type AgentTurnHandler,
  type AgentTurnRoomEdit,
  type AgentWorkspaceArtifact,
  type AgentWorkspaceMessage,
  formatCheckpointLabel,
  truncateText,
} from './agent-workspace-types';
import { ARTIFACT_PLUGINS } from './artifact-doc-pane';
import type { ArtifactWorkspaceStore } from './artifact-workspace-store';

type TurnHandle = {
  controller: AbortController;
  reason: ArtifactTurnStopReason | null;
};

const wait = (ms: number, signal: AbortSignal) =>
  signal.aborted
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(resolve, ms);
        signal.addEventListener('abort', onAbort, { once: true });
      });

const buildStreamingReplacementSpans = (
  before: string,
  inserted: string
): WordDiffSpan[] => [
  ...(before ? [{ kind: 'delete' as const, text: before }] : []),
  ...(inserted ? [{ kind: 'insert' as const, text: inserted }] : []),
];

const consumeTurnStream = async (
  output: AsyncIterable<ArtifactTurnChunk>,
  before: string,
  apply: (
    spans: readonly WordDiffSpan[],
    visibleWordCount: number,
    totalWords: number
  ) => boolean
): Promise<string> => {
  let reply = '';
  let text = '';
  let streamed = false;
  let stopped = false;
  for await (const chunk of output) {
    if (chunk.type === 'reply') {
      reply += chunk.text;
      continue;
    }
    streamed = true;
    text = chunk.type === 'delta' ? text + chunk.text : chunk.text;
    const words = countArtifactWords(text);
    if (!apply(buildStreamingReplacementSpans(before, text), words, 0)) {
      stopped = true;
      break;
    }
  }
  if (streamed && !stopped) {
    const words = countArtifactWords(text);
    apply(diffWords(before, text), words, words);
  }
  return reply;
};

const executeTurnOutput = async ({
  activeModality,
  apply,
  artifact,
  attachments,
  before,
  blockId,
  chips,
  humanTargetLabel,
  messageId,
  onRoomEdit,
  onSubmitTurn,
  prompt,
  signal,
  streamIntervalMs,
  turnIndex,
  turnTier,
  userMessageId,
}: Readonly<{
  activeModality?: Readonly<{ id: string; title: string }>;
  apply: (
    spans: readonly WordDiffSpan[],
    visibleWordCount: number,
    totalWords: number
  ) => boolean;
  artifact: AgentWorkspaceArtifact;
  attachments?: readonly PromptStashAttachment[];
  before: string;
  blockId: string;
  chips: ReadonlyArray<ReturnType<typeof formatReviewCommentChip>>;
  humanTargetLabel?: string;
  messageId: string;
  onRoomEdit?: (edit: AgentTurnRoomEdit) => void;
  onSubmitTurn: AgentTurnHandler;
  prompt: string;
  signal: AbortSignal;
  streamIntervalMs: number;
  turnIndex: number;
  turnTier: Parameters<AgentTurnHandler>[0]['tier'];
  userMessageId: string;
}>): Promise<string> => {
  const output = onSubmitTurn({
    ...(activeModality ? { activeModality } : {}),
    artifact,
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
    before,
    blockId,
    chips,
    messageId,
    ...(onRoomEdit ? { onRoomEdit } : {}),
    prompt,
    signal,
    ...(humanTargetLabel ? { targetLabel: humanTargetLabel } : {}),
    text: [...chips.map((chip) => chip.safeText), prompt]
      .filter(Boolean)
      .join('\n'),
    tier: turnTier,
    turnIndex,
    userMessageId,
  });

  if (isAsyncIterable(output)) {
    return consumeTurnStream(output, before, apply);
  }

  const result = await output;
  const { totalWords } = computeStreamedWordDiff(before, result.rewrite, 0);
  const reply = result.reply ?? '';
  if (totalWords === 0) apply(diffWords(before, result.rewrite), 0, 0);
  let lastAppliedKey = '';
  for (let words = 1; words <= totalWords; words += 1) {
    const step = computeStreamedWordDiff(before, result.rewrite, words);
    const key = step.spans.map((s) => `${s.kind}:${s.text}`).join('\0');
    if (key === lastAppliedKey && words < totalWords) continue;
    await wait(streamIntervalMs, signal);
    lastAppliedKey = key;
    if (!apply(step.spans, step.visibleWordCount, step.totalWords)) break;
  }
  return reply;
};

const isAsyncIterable = (
  value:
    | ArtifactTurnResult
    | AsyncIterable<ArtifactTurnChunk>
    | Promise<ArtifactTurnResult>
): value is AsyncIterable<ArtifactTurnChunk> => Symbol.asyncIterator in value;

const TARGET_STOP_WORDS = new Set([
  'about',
  'add',
  'after',
  'all',
  'and',
  'any',
  'are',
  'before',
  'block',
  'but',
  'can',
  'document',
  'for',
  'from',
  'get',
  'has',
  'have',
  'heading',
  'how',
  'into',
  'item',
  'its',
  'let',
  'list',
  'make',
  'may',
  'new',
  'not',
  'now',
  'one',
  'our',
  'out',
  'paragraph',
  'put',
  'run',
  'section',
  'set',
  'should',
  'that',
  'the',
  'their',
  'there',
  'these',
  'this',
  'too',
  'use',
  'was',
  'who',
  'why',
  'with',
  'you',
]);

const tokenizeTargetText = (text: string): string[] =>
  (text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter(
    (word) => !TARGET_STOP_WORDS.has(word)
  );

const targetTokensMatch = (a: string, b: string): boolean => {
  if (a === b) return true;
  const min = Math.min(a.length, b.length);
  if (min < 4) return false;
  if (
    (a.endsWith('s') && a.slice(0, -1) === b) ||
    (b.endsWith('s') && b.slice(0, -1) === a)
  ) {
    return true;
  }
  return min >= 5 && a.slice(0, 5) === b.slice(0, 5);
};

function inferTargetBlockId(
  document: DocumentJSON,
  targets: readonly ArtifactBlockTarget[],
  prompt: string,
  artifactTitle?: string
): string | undefined {
  const candidates = targets.filter(
    (item) =>
      item.type !== 'heading' &&
      item.type !== 'table' &&
      item.text.trim().length > 0
  );
  if (candidates.length <= 1) return undefined;

  const promptTokens = tokenizeTargetText(prompt);
  if (promptTokens.length === 0) return undefined;

  const labels = buildArtifactTargetLabelMap(document, { artifactTitle });
  let bestId: string | undefined;
  let bestScore = 0;

  for (const candidate of candidates) {
    const labelTokens = tokenizeTargetText(labels[candidate.id] ?? '');
    const textTokens = tokenizeTargetText(candidate.text);
    let score = 0;

    for (const token of promptTokens) {
      if (labelTokens.some((word) => targetTokensMatch(token, word))) {
        score += 3;
      } else if (textTokens.some((word) => targetTokensMatch(token, word))) {
        score += 1;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestId = candidate.id;
    }
  }

  return bestId;
}

const createDetachedEditorSlot = (
  create: () => Editor
): Readonly<{
  consume: () => Editor | null;
  getOrCreate: () => Editor;
  peek: () => Editor | null;
}> => {
  let instance: Editor | null = null;
  return {
    consume: () => {
      const value = instance;
      instance = null;
      return value;
    },
    getOrCreate: () => {
      instance ??= create();
      return instance;
    },
    peek: () => instance,
  };
};

const decideAuthoredChange = (
  editor: Editor,
  id: string,
  action: 'accept' | 'reject'
): boolean =>
  (action === 'accept'
    ? authoredAccept(editor, id)
    : authoredReject(editor, id)
  ).status === 'committed';

const spansToText = (spans: readonly WordDiffSpan[]): string =>
  spans
    .filter((span) => span.kind !== 'delete')
    .map((span) => span.text)
    .join('');

type BlockOffsetInfo = Readonly<{
  inlineId: number;
  markSig: string;
}>;

type PlannedTextEdit = {
  from: number;
  text: string;
  to: number;
};

const collectBlockOffsetInfo = (
  children: readonly NodeJSON[],
  inlineId = 0,
  nextInline = { value: 0 },
  out: BlockOffsetInfo[] = []
): readonly BlockOffsetInfo[] => {
  for (const child of children) {
    if (isElementNode(child)) {
      nextInline.value += 1;
      collectBlockOffsetInfo(child.children, nextInline.value, nextInline, out);
    } else {
      const markSig = Object.entries(child)
        .filter(([key, value]) => key !== 'text' && value !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
        .join('&');
      let remaining = child.text.length;
      while (remaining > 0) {
        out.push({ inlineId, markSig });
        remaining -= 1;
      }
    }
  }
  return out;
};

const anchorScore = (
  before: string,
  info: readonly BlockOffsetInfo[],
  index: number
): number => {
  const meta = info[index];
  return (
    (meta && meta.inlineId > 0 ? 4 : 0) +
    (meta && meta.markSig.length > 0 ? 2 : 0) +
    (/\s/.test(before[index] ?? '') ? 0 : 1)
  );
};

const crossesStyleBoundary = (
  info: readonly BlockOffsetInfo[],
  start: number,
  end: number
): boolean => {
  const first = info[start];
  if (!first) return false;
  for (let i = start + 1; i < end; i += 1) {
    const curr = info[i];
    if (
      !curr ||
      curr.inlineId !== first.inlineId ||
      curr.markSig !== first.markSig
    ) {
      return true;
    }
  }
  return false;
};

const trimCommonEdges = (
  hunk: Readonly<{
    deleteText: string;
    end: number;
    insertText: string;
    start: number;
  }>
) => {
  let prefix = 0;
  const maxPrefix = Math.min(hunk.deleteText.length, hunk.insertText.length);
  while (
    prefix < maxPrefix &&
    hunk.deleteText[prefix] === hunk.insertText[prefix]
  ) {
    prefix += 1;
  }
  let suffix = 0;
  const maxSuffix = Math.min(
    hunk.deleteText.length - prefix,
    hunk.insertText.length - prefix
  );
  while (
    suffix < maxSuffix &&
    hunk.deleteText[hunk.deleteText.length - 1 - suffix] ===
      hunk.insertText[hunk.insertText.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return {
    deleteText: hunk.deleteText.slice(prefix, hunk.deleteText.length - suffix),
    end: hunk.end - suffix,
    insertText: hunk.insertText.slice(prefix, hunk.insertText.length - suffix),
    start: hunk.start + prefix,
  };
};

const occurrenceOf = (
  whole: string,
  find: string,
  targetOffset: number
): number | undefined => {
  let count = 0;
  let total = 0;
  let at = whole.indexOf(find);
  while (at !== -1) {
    total += 1;
    if (at === targetOffset) count = total;
    at = whole.indexOf(find, at + 1);
  }
  return total > 1 ? count : undefined;
};

const buildTextEdits = (
  before: string,
  spans: readonly WordDiffSpan[],
  offsetInfo: readonly BlockOffsetInfo[]
): readonly PlannedTextEdit[] => {
  const hunks = spansToHunks(spans)
    .map((hunk) =>
      hunk.start < hunk.end &&
      crossesStyleBoundary(offsetInfo, hunk.start, hunk.end)
        ? trimCommonEdges(hunk)
        : hunk
    )
    .filter((hunk) => hunk.deleteText !== hunk.insertText);
  if (hunks.length === 0) return [];

  // Multi-line replacements trigger Markdown block-splitting in `ai.edit` only
  // when sent as a single `mode: 'text'` edit on the block.
  const first = hunks[0];
  const last = hunks.at(-1);
  if (
    hunks.length > 1 &&
    first &&
    last &&
    hunks.some((hunk) => hunk.insertText.includes('\n')) &&
    !crossesStyleBoundary(offsetInfo, first.start, last.end)
  ) {
    let from = first.start;
    let to = last.end;
    let text = '';
    let cursor = from;
    for (const hunk of hunks) {
      text += before.slice(cursor, hunk.start) + hunk.insertText;
      cursor = hunk.end;
    }
    if (from === to) {
      if (from > 0) {
        from -= 1;
        text = `${before[from]}${text}`;
      } else if (to < before.length) {
        text = `${text}${before[to]}`;
        to += 1;
      }
    }
    return [{ from, text, to }];
  }

  const planned: PlannedTextEdit[] = [];
  for (const [i, hunk] of hunks.entries()) {
    if (hunk.start < hunk.end) {
      planned.push({ from: hunk.start, text: hunk.insertText, to: hunk.end });
      continue;
    }

    const prev = planned.at(-1);
    const minOffset = prev?.to ?? 0;
    const maxOffset = hunks[i + 1]?.start ?? before.length;
    const canLeft = hunk.start > minOffset;
    const canRight = hunk.start < maxOffset;

    if (
      canLeft &&
      (!canRight ||
        anchorScore(before, offsetInfo, hunk.start - 1) <=
          anchorScore(before, offsetInfo, hunk.start))
    ) {
      const from = hunk.start - 1;
      planned.push({
        from,
        text: `${before[from]}${hunk.insertText}`,
        to: hunk.start,
      });
    } else if (canRight) {
      planned.push({
        from: hunk.start,
        text: `${hunk.insertText}${before[hunk.start]}`,
        to: hunk.start + 1,
      });
    } else if (prev) {
      prev.text += before.slice(prev.to, hunk.start) + hunk.insertText;
      prev.to = hunk.start;
    }
  }
  return planned;
};

const proposeBlockRewrite = (
  editor: Editor,
  options: Readonly<{
    agentId: string;
    before: string;
    blockId: string;
    previousChangeId: string | null;
    reason: string;
    spans: readonly WordDiffSpan[];
  }>
): Readonly<{ changeId: string | null; ok: boolean }> => {
  if (
    options.previousChangeId &&
    authoredChange(editor, options.previousChangeId)?.state === 'pending'
  ) {
    authoredWithdraw(editor, options.previousChangeId);
  }
  if (options.before.length === 0) {
    const nextText = spansToText(options.spans);
    if (nextText.length === 0) return { changeId: null, ok: true };
    const ai = createEditorAI(editor, {
      access: 'suggest',
      authorId: options.agentId,
      lens: 'allow-all',
    });
    const read = ai.read({ ids: [options.blockId] });
    const block = read.ok ? read.blocks[0] : undefined;
    if (!block) return { changeId: null, ok: false };
    const result = ai.edit(
      [
        {
          blockId: block.id,
          markdown: nextText,
          mode: 'replace',
          revision: block.revision,
        },
      ],
      { delivery: 'suggest', reason: options.reason }
    );
    return result.ok
      ? { changeId: result.changeId, ok: true }
      : { changeId: null, ok: false };
  }

  const blockKey = byId(editor, options.blockId);
  const blockNode = blockKey ? elementOf(editor, blockKey)?.node : undefined;
  const offsetInfo = blockNode
    ? collectBlockOffsetInfo(blockNode.children)
    : [];
  const planned = buildTextEdits(options.before, options.spans, offsetInfo);
  if (planned.length === 0) return { changeId: null, ok: true };

  const ai = createEditorAI(editor, {
    access: 'suggest',
    authorId: options.agentId,
    lens: 'allow-all',
  });
  const read = ai.read({ ids: [options.blockId] });
  const block = read.ok ? read.blocks[0] : undefined;
  if (!block) return { changeId: null, ok: false };

  const edits = planned.map(({ from, text, to }) => {
    const find = options.before.slice(from, to);
    const nth = occurrenceOf(options.before, find, from);
    return {
      blockId: block.id,
      find,
      mode: 'text' as const,
      ...(nth !== undefined ? { nth } : {}),
      revision: block.revision,
      text,
    };
  });
  const result = ai.edit(edits, {
    delivery: 'suggest',
    reason: options.reason,
  });
  return result.ok
    ? { changeId: result.changeId, ok: true }
    : { changeId: null, ok: false };
};

const isInitialSyncPending = (editor: Editor): boolean => {
  if (!hasPlugin(editor, SyncPlugin)) return false;
  const status = syncStatus(editor);
  return status.connection === 'loading' || status.connection === 'joining';
};

/**
 * Owns active turn abort handles, lazy detached editor creation/destruction,
 * word-diff proposal streaming, and turn review decisions over `ArtifactWorkspaceStore`.
 */
export function useArtifactTurnController({
  agentId,
  extraPlugins,
  onSubmitTurn,
  store,
  streamIntervalMs,
  userId,
}: Readonly<{
  agentId: string;
  extraPlugins?: readonly Plugin[];
  onSubmitTurn: AgentTurnHandler;
  store: ArtifactWorkspaceStore;
  streamIntervalMs: number;
  userId: string;
}>) {
  const turnRef = React.useRef<TurnHandle | null>(null);
  const activeEditor = React.useSyncExternalStore(
    store.subscribe,
    () => store.getSnapshot().activeEditor,
    () => null
  );
  const syncWaitersRef = React.useRef(new Set<() => void>());

  React.useLayoutEffect(() => {
    for (const wake of syncWaitersRef.current) wake();
  }, [activeEditor]);

  const stopTurn = React.useCallback((reason: ArtifactTurnStopReason) => {
    const { current } = turnRef;
    if (!current) return;
    current.reason = reason;
    current.controller.abort();
    turnRef.current = null;
  }, []);

  React.useEffect(() => {
    let lastDocId = store.getSnapshot().activeDocId;
    return store.subscribe(() => {
      const nextDocId = store.getSnapshot().activeDocId;
      if (nextDocId !== lastDocId) {
        lastDocId = nextDocId;
        stopTurn('switched');
      }
    });
  }, [stopTurn, store]);

  React.useEffect(
    () => () => {
      const { current } = turnRef;
      if (!current) return;
      current.reason = 'switched';
      current.controller.abort();
    },
    []
  );

  const submitTurn = async (
    promptOverride?: string,
    commentsOverride?: readonly ArtifactReviewComment[],
    blockIdOverride?: string,
    attachmentsOverride?: readonly PromptStashAttachment[],
    checkpointLabelOverride?: string
  ) => {
    const snapshot = store.getSnapshot();
    const derived = store.getDerived();
    const active = derived.activeDoc;
    if (!active) return;

    const prompt = (promptOverride ?? snapshot.composer.prompt).trim();
    const attached = (commentsOverride ?? snapshot.composer.comments).filter(
      (item) => item.artifactId === active.id
    );
    if (!prompt && attached.length === 0) return;

    const getBoundActiveEditor = (): Editor | null => {
      const snap = store.getSnapshot();
      return snap.activeDocId === active.id &&
        !store.getDerived().activeModality
        ? snap.activeEditor
        : null;
    };

    const getBoundActiveSyncApi = (editor: Editor): Editor | null =>
      hasPlugin(editor, SyncPlugin) ? editor : null;

    const { activeModality } = derived;
    const artifact = active;
    const turnTier = derived.tier;
    const explicitBlockId = attached[0]?.blockId ?? blockIdOverride;

    const waitForInitialSync = async (signal: AbortSignal): Promise<void> => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (signal.aborted) return;
        const editor = getBoundActiveEditor();
        if (!editor || !isInitialSyncPending(editor)) return;

        const outcome = await new Promise<'aborted' | 'remounted' | 'settled'>(
          (resolve) => {
            let done = false;
            let unsubSync: (() => void) | undefined;
            const finish = (next: 'aborted' | 'remounted' | 'settled') => {
              if (done) return;
              done = true;
              unsubSync?.();
              signal.removeEventListener('abort', onAbort);
              syncWaitersRef.current.delete(onEditorUpdate);
              resolve(next);
            };
            const onAbort = () => finish('aborted');
            const onEditorUpdate = () => {
              const current = getBoundActiveEditor();
              if (current && current !== editor) finish('remounted');
            };
            signal.addEventListener('abort', onAbort, { once: true });
            syncWaitersRef.current.add(onEditorUpdate);
            unsubSync = getPluginStore(editor, SyncPlugin).subscribe(() => {
              if (!isInitialSyncPending(editor)) finish('settled');
            });
            if (!isInitialSyncPending(editor)) finish('settled');
          }
        );

        if (outcome !== 'remounted') return;
      }
    };

    const resolveTarget = (doc: DocumentJSON) => {
      const targets = activeModality ? [] : listTargets(doc);
      const preferredBlockId = activeModality
        ? undefined
        : explicitBlockId && targets.some((item) => item.id === explicitBlockId)
          ? explicitBlockId
          : (inferTargetBlockId(doc, targets, prompt, artifact.title) ??
            targets.find(
              (item) => item.type !== 'heading' && item.text.trim().length > 0
            )?.id ??
            targets.find((item) => item.type !== 'heading')?.id);
      return activeModality
        ? { id: '', text: '', type: 'paragraph' }
        : selectArtifactTarget(targets, preferredBlockId);
    };

    const initialLiveEditor = getBoundActiveEditor();
    const initialSyncApi = initialLiveEditor
      ? getBoundActiveSyncApi(initialLiveEditor)
      : null;
    const waitingForSync = Boolean(
      !activeModality && initialSyncApi && isInitialSyncPending(initialSyncApi)
    );

    const preSyncDoc =
      (initialLiveEditor ? valueOf(initialLiveEditor) : undefined) ??
      snapshot.docs[artifact.id] ??
      artifact.document;
    let target = waitingForSync ? null : resolveTarget(preSyncDoc);
    if (!waitingForSync && !target) {
      store.setNotice('Quote a block so the agent knows what to rewrite.');
      return;
    }

    stopTurn('replaced');
    const turn: TurnHandle = {
      controller: new AbortController(),
      reason: null,
    };
    turnRef.current = turn;

    const changeId = store.nextId(`agent-${artifact.id}`);
    const userMessageId = store.nextId('message');
    const messageId = store.nextId('message');

    if (waitingForSync) {
      store.setMessages((list) => [
        ...list,
        { comments: attached, id: userMessageId, role: 'user', text: prompt },
        {
          id: messageId,
          role: 'agent',
          text: `Connecting to ${artifact.title}…`,
          turn: {
            artifactId: artifact.id,
            blockId: '',
            changeId,
            status: 'streaming',
            tier: turnTier,
            totalWords: 0,
            words: 0,
          },
        },
      ]);
      store.clearComposer({
        clearComments: !commentsOverride,
        clearPrompt: promptOverride === undefined,
      });
      if (attached.length > 0) {
        store.resolveComments(attached.map((item) => item.id));
      }
      store.setNotice(null);

      await waitForInitialSync(turn.controller.signal);

      if (turn.controller.signal.aborted) {
        if (turnRef.current === turn) turnRef.current = null;
        store.patchTurn(
          messageId,
          { status: 'stopped' },
          formatArtifactTurnStopMessage(turn.reason ?? 'stopped')
        );
        return;
      }
    }

    const latestSnapshot = store.getSnapshot();
    const liveEditor = getBoundActiveEditor();
    const initialDoc =
      (liveEditor ? valueOf(liveEditor) : undefined) ??
      latestSnapshot.docs[artifact.id] ??
      artifact.document;
    target = resolveTarget(initialDoc);
    if (!target) {
      if (turnRef.current === turn) turnRef.current = null;
      if (waitingForSync) {
        store.setMessages((list) =>
          list.filter((item) => item.id !== messageId)
        );
      }
      store.setNotice('Quote a block so the agent knows what to rewrite.');
      return;
    }

    const baseline = structuredClone(initialDoc);

    // Ephemeral headless editor is created lazily ONLY if a turn produces a Doc
    // rewrite while no `<ArtifactDocPane>` editor is mounted.
    const detachedSlot = createDetachedEditorSlot(() =>
      createEditor({
        initialValue: structuredClone(
          store.getSnapshot().docs[artifact.id] ?? artifact.document
        ),
        plugins: [...ARTIFACT_PLUGINS, ...(extraPlugins ?? [])],
        userId,
      })
    );
    const getOrCreateTargetEditor = (): Editor =>
      getBoundActiveEditor() ?? detachedSlot.getOrCreate();

    if (liveEditor) {
      const superseded = latestSnapshot.messages.flatMap((item) =>
        item.turn &&
        item.turn.artifactId === artifact.id &&
        item.turn.blockId === target.id
          ? (authoredChange(liveEditor, item.turn.changeId) ?? [])
          : []
      );
      if (superseded.length > 0) {
        for (const change of superseded) {
          authoredWithdraw(liveEditor, change.id);
        }
      }
    }

    const currentDoc =
      (liveEditor ? valueOf(liveEditor) : undefined) ?? initialDoc;
    const before = activeModality
      ? ''
      : (listTargets(currentDoc).find((item) => item.id === target.id)?.text ??
        target.text);
    const turnIndex = store.nextTurnIndex(artifact.id);
    const humanTargetLabel = activeModality
      ? activeModality.title
      : (describeDocumentTarget(currentDoc, target.id, {
          artifactTitle: artifact.title,
        }) ?? undefined);
    const sent = attached.map((item) => ({
      ...item,
      body: item.body || prompt || 'Rewrite this block.',
      ...(item.targetLabel || humanTargetLabel
        ? { targetLabel: item.targetLabel ?? humanTargetLabel }
        : {}),
    }));
    const chips = sent.map((item) => formatReviewCommentChip(item));
    const label = activeModality
      ? activeModality.title
      : humanTargetLabel
        ? `the ${humanTargetLabel}`
        : describeTarget(target, { style: 'quote' });
    const streamingText = activeModality
      ? `Working on ${activeModality.title}…`
      : `Rewriting ${label} in ${artifact.title}…`;

    if (waitingForSync) {
      store.patchTurn(messageId, { blockId: target.id }, streamingText);
    } else {
      store.setMessages((list) => [
        ...list,
        { comments: attached, id: userMessageId, role: 'user', text: prompt },
        {
          id: messageId,
          role: 'agent',
          text: streamingText,
          turn: {
            artifactId: activeModality ? activeModality.id : artifact.id,
            blockId: target.id,
            changeId,
            status: 'streaming',
            tier: turnTier,
            totalWords: 0,
            words: 0,
          },
        },
      ]);
      store.clearComposer({
        clearComments: !commentsOverride,
        clearPrompt: promptOverride === undefined,
      });
      if (attached.length > 0) {
        store.resolveComments(attached.map((item) => item.id));
      }
      store.setNotice(null);
    }
    store.setBaseline(artifact.id, baseline);

    const cleanReason = formatPromptTitle(prompt) || 'Rewrite';
    const reason = truncateText(`Turn ${turnIndex}: ${cleanReason}`, 80);
    const initialFingerprint = canonicalizeWorkspaceJson(currentDoc);
    let fingerprint = initialFingerprint;
    let editedDocument = false;
    const preTurnChangeIds = new Set<string>();
    if (liveEditor && hasPlugin(liveEditor, AuthoredPlugin)) {
      for (const item of authoredChanges(liveEditor)) {
        preTurnChangeIds.add(item.id);
      }
    }
    const serverRoomChangeIds: string[] = [];
    const onRoomEdit = activeModality
      ? undefined
      : (edit: AgentTurnRoomEdit) => {
          if (
            !edit.changeId ||
            (edit.artifactId && edit.artifactId !== artifact.id)
          ) {
            return;
          }
          if (!serverRoomChangeIds.includes(edit.changeId)) {
            serverRoomChangeIds.push(edit.changeId);
          }
        };

    let activeChangeId: string | null = null;
    const apply = (
      spans: readonly WordDiffSpan[],
      words: number,
      totalWords: number
    ) => {
      if (turn.controller.signal.aborted) return false;
      if (activeModality) return true;
      const hasChange = spans.some((span) => span.kind !== 'equal');
      if (!hasChange && !editedDocument) return true;
      const targetEditor = getOrCreateTargetEditor();
      if (canonicalizeWorkspaceJson(valueOf(targetEditor)) !== fingerprint) {
        stopTurn('edited');
        return false;
      }
      const previousChangeId = activeChangeId;
      const proposal = proposeBlockRewrite(targetEditor, {
        agentId,
        before,
        blockId: target.id,
        previousChangeId,
        reason,
        spans,
      });
      if (!proposal.ok) {
        if (previousChangeId) {
          activeChangeId = null;
          fingerprint = canonicalizeWorkspaceJson(valueOf(targetEditor));
        }
        return true;
      }
      activeChangeId = proposal.changeId;
      if (hasChange && proposal.changeId) editedDocument = true;
      const updated = valueOf(targetEditor);
      fingerprint = canonicalizeWorkspaceJson(updated);
      if (detachedSlot.peek()) {
        store.setDoc(artifact.id, structuredClone(updated), {
          markDirty: true,
        });
      }
      if (proposal.changeId) {
        store.patchTurn(messageId, {
          changeId: proposal.changeId,
          totalWords,
          words,
        });
      }
      return true;
    };

    let reply = '';
    let failure: string | undefined;
    const turnInput = {
      ...(activeModality
        ? {
            activeModality: {
              id: activeModality.id,
              title: activeModality.title,
            },
          }
        : {}),
      apply,
      artifact,
      ...(attachmentsOverride && attachmentsOverride.length > 0
        ? { attachments: attachmentsOverride }
        : {}),
      before,
      blockId: target.id,
      chips,
      humanTargetLabel,
      messageId,
      ...(onRoomEdit ? { onRoomEdit } : {}),
      onSubmitTurn,
      prompt,
      signal: turn.controller.signal,
      streamIntervalMs,
      turnIndex,
      turnTier,
      userMessageId,
    };

    try {
      reply = await executeTurnOutput(turnInput);
    } catch (error) {
      if (!turn.reason) {
        turn.reason = 'failed';
        failure = error instanceof Error && error.message ? error.message : '';
      }
    }

    if (turnRef.current === turn) turnRef.current = null;
    const stopped = turn.reason;

    const finalizeDetached = () => {
      const detached = detachedSlot.consume();
      if (!detached) return;
      const finalValue = structuredClone(valueOf(detached));
      store.setDoc(artifact.id, finalValue);
      detached.destroy();
    };

    if (stopped === 'failed') {
      if (editedDocument && activeChangeId) {
        authoredWithdraw(getOrCreateTargetEditor(), activeChangeId);
      }
      finalizeDetached();
      store.patchTurn(
        messageId,
        { error: failure || undefined, status: 'failed' },
        failure || reply || formatArtifactTurnStopMessage('failed')
      );
      return;
    }

    if (stopped) {
      const boundEditor = getBoundActiveEditor();
      const detachedEditor = detachedSlot.peek();
      const stopDoc =
        (boundEditor ? valueOf(boundEditor) : undefined) ??
        (detachedEditor ? valueOf(detachedEditor) : undefined) ??
        store.getSnapshot().docs[artifact.id] ??
        artifact.document;
      finalizeDetached();
      store.patchTurn(
        messageId,
        { status: 'stopped' },
        formatArtifactTurnStopMessage(stopped)
      );
      if (stopped === 'edited' || stopped === 'stopped') {
        store.attachCheckpointToMessage(
          messageId,
          store.recordCheckpointFromDoc(stopDoc, artifact, {
            label: `Turn ${turnIndex} · stopped`,
            tier: turnTier,
            turnIndex,
          })
        );
      }
      return;
    }

    let activeChangeIds: readonly string[] = activeChangeId
      ? [activeChangeId]
      : [changeId];
    if (!editedDocument && !activeModality) {
      const syncedEditor = getBoundActiveEditor();
      if (syncedEditor && hasPlugin(syncedEditor, AuthoredPlugin)) {
        const readNewServerChangeIds = (): string[] => {
          const items = authoredChanges(syncedEditor);
          const present = items
            .map((item) => item.id)
            .filter((id) => !preTurnChangeIds.has(id));
          if (serverRoomChangeIds.length === 0) return present;
          const ordered = serverRoomChangeIds.filter((id) =>
            Boolean(authoredChange(syncedEditor, id))
          );
          for (const id of present) {
            if (!ordered.includes(id)) ordered.push(id);
          }
          return ordered;
        };

        let detected = readNewServerChangeIds();
        if (
          serverRoomChangeIds.length > 0 &&
          !serverRoomChangeIds.every((id) =>
            Boolean(authoredChange(syncedEditor, id))
          )
        ) {
          await new Promise<void>((resolve) => {
            const deadline = setTimeout(() => {
              unsub();
              resolve();
            }, 2000);
            const unsub = syncedEditor.subscribe(() => {
              if (
                turn.controller.signal.aborted ||
                serverRoomChangeIds.every((id) =>
                  Boolean(authoredChange(syncedEditor, id))
                )
              ) {
                clearTimeout(deadline);
                unsub();
                resolve();
              }
            });
            if (
              serverRoomChangeIds.every((id) =>
                Boolean(authoredChange(syncedEditor, id))
              )
            ) {
              clearTimeout(deadline);
              unsub();
              resolve();
            }
          });
          detected = readNewServerChangeIds();
        }

        if (detected.length > 0) {
          editedDocument = true;
          activeChangeIds = detected;
        }
      }
    }

    if (editedDocument && !activeModality && serverRoomChangeIds.length === 0) {
      const liveOrDetached = getBoundActiveEditor() ?? detachedSlot.peek();
      const hasNewLedgerChanges = Boolean(
        liveOrDetached &&
        hasPlugin(liveOrDetached, AuthoredPlugin) &&
        authoredChanges(liveOrDetached).some(
          (item) => !preTurnChangeIds.has(item.id)
        )
      );
      if (
        liveOrDetached &&
        !hasNewLedgerChanges &&
        canonicalizeWorkspaceJson(valueOf(liveOrDetached)) ===
          initialFingerprint
      ) {
        editedDocument = false;
      }
    }

    if (!editedDocument) {
      finalizeDetached();
      store.setMessages((list) =>
        list.map((item) =>
          item.id === messageId
            ? { id: item.id, role: item.role, text: reply || item.text }
            : item
        )
      );
      return;
    }

    let status: ArtifactTurnStatus = resolveArtifactTurnFinalStatus(turnTier);
    const targetEditor = getOrCreateTargetEditor();
    if (
      turnTier === 'auto' &&
      !activeChangeIds.every((id) =>
        decideAuthoredChange(targetEditor, id, 'accept')
      )
    ) {
      status = 'review';
    }
    const finalDoc = structuredClone(valueOf(targetEditor));
    finalizeDetached();
    store.patchTurn(
      messageId,
      {
        changeId: activeChangeIds[0] ?? changeId,
        ...(activeChangeIds.length > 1 ? { changeIds: activeChangeIds } : {}),
        status,
      },
      reply || `Rewrote ${label} in ${artifact.title}.`
    );
    store.attachCheckpointToMessage(
      messageId,
      store.recordCheckpointFromDoc(finalDoc, artifact, {
        label: formatCheckpointLabel(
          checkpointLabelOverride?.trim() || cleanReason
        ),
        tier: turnTier,
        turnIndex,
      })
    );
  };

  const decideTurn = (
    message: AgentWorkspaceMessage,
    action: 'accept' | 'reject'
  ) => {
    const editor = store.getSnapshot().activeEditor;
    const derived = store.getDerived();
    const active = derived.activeDoc;
    if (
      !message.turn ||
      !editor ||
      !active ||
      derived.activeModality ||
      message.turn.artifactId !== active.id
    ) {
      return;
    }
    const ids =
      message.turn.changeIds && message.turn.changeIds.length > 0
        ? message.turn.changeIds
        : [message.turn.changeId];
    let decidedAny = false;
    for (const id of ids) {
      if (decideAuthoredChange(editor, id, action)) decidedAny = true;
    }
    if (decidedAny) {
      const targetArtifact =
        derived.allDocArtifacts.find(
          (item) => item.id === message.turn?.artifactId
        ) ?? active;
      const nextDoc = structuredClone(valueOf(editor));
      store.setDoc(targetArtifact.id, nextDoc, { markDirty: true });
      store.patchTurn(message.id, {
        status: action === 'accept' ? 'approved' : 'rejected',
      });
      if (message.checkpointId) {
        store.updateCheckpointSnapshot(message.checkpointId, nextDoc);
      } else if (action === 'accept') {
        store.attachCheckpointToMessage(
          message.id,
          store.recordCheckpointFromDoc(nextDoc, targetArtifact, {
            label: 'Approved edit',
            tier: derived.tier,
            turnIndex: store.nextTurnIndex(targetArtifact.id),
          })
        );
      }
      return;
    }
    store.patchTurn(message.id, { status: 'review' });
    store.setNotice('That turn was already reviewed in the artifact.');
  };

  const retryTurn = (message: AgentWorkspaceMessage) => {
    if (message.turn?.status !== 'failed') return undefined;
    const { messages } = store.getSnapshot();
    const index = messages.findIndex((item) => item.id === message.id);
    const sent = index > 0 ? messages[index - 1] : undefined;
    if (sent?.role !== 'user') return undefined;
    if (!sent.text.trim() && !sent.comments?.length) return undefined;
    return () => void submitTurn(sent.text, sent.comments ?? []);
  };

  const recordRewindEvent = (
    artifact: AgentWorkspaceArtifact,
    checkpointLabel: string
  ) => {
    store.setMessages((list) => [
      ...list.map((message) =>
        message.turn?.artifactId === artifact.id &&
        (message.turn.status === 'approval' || message.turn.status === 'review')
          ? {
              ...message,
              turn: { ...message.turn, status: 'rewound' as const },
            }
          : message
      ),
      {
        id: store.nextId('event'),
        role: 'event',
        text: `Rewound ${artifact.title} to ${checkpointLabel}. Other artifacts kept their edits.`,
      },
    ]);
  };

  return {
    decideTurn,
    recordRewindEvent,
    retryTurn,
    stopTurn,
    submitTurn,
  };
}
