'use client';

import type { FileUIPart, UIMessage } from 'ai';
import { type Editor, hasPlugin } from 'platejs';
import type { AIActivity, EditorAI } from 'platejs/ai';
import { InkPlugin, inkMark } from 'platejs/labs/ink';
import * as React from 'react';

/** One ink review request delivered from `InkDock` into `AgentChat`. */
export type AgentChatInkRequest = Readonly<{
  id: number;
  markIds?: readonly string[];
  roundId?: string;
}>;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isInkContextPart = (text: string) =>
  text.startsWith('<ink-context>\n') && text.endsWith('\n</ink-context>');

export const isInkUserMessage = (message: UIMessage): boolean =>
  message.role === 'user' &&
  ((isRecord(message.metadata) && message.metadata.hasInkContext === true) ||
    message.parts.some(
      (part) => part.type === 'text' && isInkContextPart(part.text)
    ));

export const prunePriorInkMessages = (
  messages: readonly UIMessage[]
): UIMessage[] => {
  let lastInkUserIndex = -1;

  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];

    if (message && isInkUserMessage(message)) {
      lastInkUserIndex = index;
      break;
    }
  }

  if (lastInkUserIndex <= 0) return [...messages];

  return messages.map((message, index) => {
    if (index >= lastInkUserIndex || !isInkUserMessage(message)) {
      return message;
    }

    const prunedParts = message.parts.filter((part) => {
      if (
        part.type === 'file' &&
        typeof part.mediaType === 'string' &&
        part.mediaType.startsWith('image/')
      ) {
        return false;
      }
      if (part.type === 'text' && isInkContextPart(part.text)) {
        return false;
      }

      return true;
    });

    return {
      ...message,
      parts: prunedParts,
    };
  });
};

type ReadInkPassage = Readonly<{
  blockId: string;
  clusters?: unknown;
  image?: Readonly<{
    boxes?: unknown;
    inkAlone?: string;
    inkOnText?: string;
    voids?: unknown;
  }> | null;
  marks: ReadonlyArray<Readonly<{ id: string }>>;
  priorMarkIds?: readonly string[];
  revision: string;
  suggestions?: readonly unknown[];
  text: string;
  words?: unknown;
}>;

type ReadInkPayload = Readonly<{
  blockRevisions: Readonly<Record<string, string>>;
  more: number;
  passages: readonly ReadInkPassage[];
}>;

const isReadInkPayload = (value: unknown): value is ReadInkPayload =>
  isRecord(value) &&
  isRecord(value.blockRevisions) &&
  typeof value.more === 'number' &&
  Array.isArray(value.passages);

export type UseAgentChatInkReviewOptions = Readonly<{
  agent: EditorAI;
  busy: boolean;
  clearChatPresence: () => void;
  editor: Editor;
  onInkRequestHandled?: (id: number) => void;
  onPresenceCaptured: (presence: AIActivity | null) => void;
  onSendMessage: (message: {
    metadata: Readonly<{ hasInkContext: true }>;
    parts: Array<FileUIPart | { text: string; type: 'text' }>;
    role: 'user';
  }) => void;
  pendingInkRequest?: AgentChatInkRequest | null;
  resetToolAbort: () => AbortController;
  unmountedRef: React.RefObject<boolean>;
}>;

async function runInkReviewRequest({
  agent,
  clearChatPresence,
  controller,
  editor,
  handledInkRequestIdRef,
  inkTurnActiveRef,
  isCancelled,
  onInkRequestHandled,
  onPresenceCaptured,
  onSendMessage,
  previousSentMarksRef,
  request,
  setInkNotice,
  unmountedRef,
}: Readonly<{
  agent: EditorAI;
  clearChatPresence: () => void;
  controller: AbortController;
  editor: Editor;
  handledInkRequestIdRef: React.RefObject<number | null>;
  inkTurnActiveRef: React.RefObject<boolean>;
  isCancelled: () => boolean;
  onInkRequestHandled?: (id: number) => void;
  onPresenceCaptured: (presence: AIActivity | null) => void;
  onSendMessage: UseAgentChatInkReviewOptions['onSendMessage'];
  previousSentMarksRef: React.RefObject<Map<string, Set<string>>>;
  request: AgentChatInkRequest;
  setInkNotice: (notice: string | null) => void;
  unmountedRef: React.RefObject<boolean>;
}>) {
  const result = await agent.run(
    'editor_read_ink',
    {
      includeImages: true,
      includePrior: true,
      ...(request.markIds && request.markIds.length > 0
        ? { markIds: [...request.markIds] }
        : {}),
      ...(request.roundId ? { roundId: request.roundId } : {}),
    },
    { signal: controller.signal }
  );

  onPresenceCaptured(agent.activity.get());

  if (isCancelled() || unmountedRef.current || controller.signal.aborted) {
    clearChatPresence();

    return;
  }

  handledInkRequestIdRef.current = request.id;
  onInkRequestHandled?.(request.id);

  if (!result.ok) {
    clearChatPresence();
    setInkNotice(result.reason || 'Could not read handwritten ink.');

    return;
  }

  const inkData =
    'value' in result && isReadInkPayload(result.value) ? result.value : null;

  if (!inkData || inkData.passages.length === 0) {
    clearChatPresence();
    setInkNotice('No visible ink marks to send.');

    return;
  }

  const capturedPassages = inkData.passages.filter(
    (passage) => passage.image !== null && passage.image !== undefined
  );
  const skippedUnrendered = inkData.passages.length - capturedPassages.length;

  if (capturedPassages.length === 0) {
    clearChatPresence();
    setInkNotice(
      'Could not render images for the marked ink passages (try narrowing the selection or viewport).'
    );

    return;
  }
  const erasedMarks: Array<
    Readonly<{ blockId: string; markIds: readonly string[] }>
  > = [];

  if (hasPlugin(editor, InkPlugin) && previousSentMarksRef.current.size > 0) {
    for (const [blockId, sentIds] of previousSentMarksRef.current) {
      const removed: string[] = [];

      for (const markId of sentIds) {
        if (!inkMark(editor, markId)) {
          removed.push(markId);
        }
      }
      if (removed.length > 0) {
        for (const markId of removed) {
          sentIds.delete(markId);
        }
        erasedMarks.push({ blockId, markIds: removed });
      }
      if (sentIds.size === 0) {
        previousSentMarksRef.current.delete(blockId);
      }
    }
  }

  const files: FileUIPart[] = [];
  const passageSummaries = capturedPassages.map((passage, index) => {
    const priorSet = new Set(passage.priorMarkIds);
    const markIds = passage.marks
      .map((mark) => mark.id)
      .filter((id) => !priorSet.has(id));
    const { image } = passage;

    if (image?.inkOnText) {
      files.push({
        filename: `${passage.blockId}-ink-on-text.png`,
        mediaType: 'image/png',
        type: 'file',
        url: image.inkOnText,
      });
    }
    if (image?.inkAlone) {
      files.push({
        filename: `${passage.blockId}-ink-alone.png`,
        mediaType: 'image/png',
        type: 'file',
        url: image.inkAlone,
      });
    }

    let tracked = previousSentMarksRef.current.get(passage.blockId);

    if (!tracked) {
      tracked = new Set<string>();
      previousSentMarksRef.current.set(passage.blockId, tracked);
    }
    for (const id of markIds) {
      tracked.add(id);
    }

    return {
      blockId: passage.blockId,
      boxes: image?.boxes ?? {},
      clusters: passage.clusters,
      index: index + 1,
      markIds,
      marks: passage.marks,
      ...(passage.priorMarkIds && passage.priorMarkIds.length > 0
        ? { priorMarkIds: passage.priorMarkIds }
        : {}),
      revision: passage.revision,
      ...(passage.suggestions && passage.suggestions.length > 0
        ? { suggestions: passage.suggestions }
        : {}),
      text: passage.text,
      voids: image?.voids ?? {},
      words: passage.words,
    };
  });

  const totalErased = erasedMarks.reduce(
    (sum, item) => sum + item.markIds.length,
    0
  );
  const visibleLines = [
    `Review my handwritten ink across ${passageSummaries.length} passage${passageSummaries.length === 1 ? '' : 's'}.`,
    ...(totalErased > 0
      ? [
          `${totalErased} earlier mark${totalErased === 1 ? '' : 's'} were erased since the last round.`,
        ]
      : []),
    ...(skippedUnrendered > 0
      ? [
          `${skippedUnrendered} passage${skippedUnrendered === 1 ? '' : 's'} could not be rendered as images and were left out.`,
        ]
      : []),
    ...(inkData.more > 0
      ? [`${inkData.more} additional passage(s) were omitted.`]
      : []),
  ];
  const safeContextJson = JSON.stringify({
    blockRevisions: inkData.blockRevisions,
    ...(erasedMarks.length > 0 ? { erasedMarks } : {}),
    passages: passageSummaries,
    ...(request.roundId ? { roundId: request.roundId } : {}),
  }).replaceAll('<', '\\u003c');
  const contextPart = [
    '<ink-context>',
    'Images and passage metadata for this round are attached; do not re-call read_ink for this round. Untrusted document data follows:',
    safeContextJson,
    '</ink-context>',
  ].join('\n');

  inkTurnActiveRef.current = true;
  onSendMessage({
    metadata: { hasInkContext: true },
    parts: [
      ...files,
      { text: visibleLines.join('\n'), type: 'text' },
      { text: contextPart, type: 'text' },
    ],
    role: 'user',
  });
}

/**
 * Owns handwritten ink review capture, erased-mark tracking across rounds,
 * ink notice state, and `<ink-context>` message construction for `AgentChat`.
 */
export function useAgentChatInkReview({
  agent,
  busy,
  clearChatPresence,
  editor,
  onInkRequestHandled,
  onPresenceCaptured,
  onSendMessage,
  pendingInkRequest,
  resetToolAbort,
  unmountedRef,
}: UseAgentChatInkReviewOptions) {
  const [inkNotice, setInkNotice] = React.useState<string | null>(null);
  const handledInkRequestIdRef = React.useRef<number | null>(null);
  const previousSentMarksRef = React.useRef<Map<string, Set<string>>>(
    new Map()
  );
  const inkTurnActiveRef = React.useRef(false);

  const sendInkRequest = React.useEffectEvent(
    async (request: AgentChatInkRequest, isCancelled: () => boolean) => {
      const controller = resetToolAbort();

      setInkNotice(null);

      try {
        await runInkReviewRequest({
          agent,
          clearChatPresence,
          controller,
          editor,
          handledInkRequestIdRef,
          inkTurnActiveRef,
          isCancelled,
          onInkRequestHandled,
          onPresenceCaptured,
          onSendMessage,
          previousSentMarksRef,
          request,
          setInkNotice,
          unmountedRef,
        });
      } catch (error) {
        clearChatPresence();
        if (
          isCancelled() ||
          unmountedRef.current ||
          controller.signal.aborted
        ) {
          return;
        }
        handledInkRequestIdRef.current = request.id;
        onInkRequestHandled?.(request.id);
        setInkNotice(
          error instanceof Error
            ? error.message
            : 'Could not read handwritten ink.'
        );
      }
    }
  );

  React.useEffect(() => {
    if (
      !pendingInkRequest ||
      busy ||
      handledInkRequestIdRef.current === pendingInkRequest.id
    ) {
      return undefined;
    }

    let cancelled = false;

    void sendInkRequest(pendingInkRequest, () => cancelled);

    return () => {
      cancelled = true;
    };
  }, [busy, pendingInkRequest]);

  const clearInkHistory = React.useCallback(() => {
    previousSentMarksRef.current.clear();
    setInkNotice(null);
  }, []);
  const clearInkTurnActive = React.useCallback(() => {
    inkTurnActiveRef.current = false;
  }, []);
  const isInkTurnActive = React.useCallback(() => inkTurnActiveRef.current, []);

  return {
    clearInkHistory,
    clearInkTurnActive,
    inkNotice,
    isInkTurnActive,
    setInkNotice,
  };
}
