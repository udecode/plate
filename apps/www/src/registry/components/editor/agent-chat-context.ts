'use client';

import { isToolUIPart, type UIMessage } from 'ai';
import {
  type Editor,
  ElementApi,
  NodeApi,
  PathApi,
  type Range,
  RangeApi,
  SelectionApi,
  TextApi,
} from 'platejs';
import type { EditorAgent } from 'platejs/ai';
import { BaseCommentsPlugin } from 'platejs/comments';
import { useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { resolveAIVisibleView } from '@/registry/components/editor/ai-config';

export const HOSTED_CHAT_MAX_MESSAGES = 50;
export const HOSTED_CHAT_PREPAID_BODY_LIMIT_BYTES = 128 * 1024;
export const HOSTED_CHAT_BYOK_BODY_LIMIT_BYTES = 512 * 1024;
export const HOSTED_CHAT_PREPAID_MAX_BYTES = 112 * 1024;
export const HOSTED_CHAT_BYOK_MAX_BYTES = 480 * 1024;
export const HOSTED_CHAT_ENVELOPE_SAFETY_BYTES = 1024;

export const utf8ByteLength = (value: string): number =>
  new TextEncoder().encode(value).byteLength;

export const countRecentAssistantSteps = (
  messages: readonly UIMessage[]
): number => {
  let steps = 0;

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];

    if (message.role === 'user') break;
    if (message.role === 'assistant') {
      let stepStarts = 0;
      let hasToolPart = false;

      for (const part of message.parts) {
        if (part.type === 'step-start') stepStarts += 1;
        if (isToolUIPart(part)) hasToolPart = true;
      }
      steps += stepStarts > 0 ? stepStarts : hasToolPart ? 1 : 0;
    }
  }

  return steps;
};

const truncateTextToMaxJsonBytes = (
  text: string,
  maxJsonBytes: number
): string => {
  const suffix = '… [truncated]';
  if (utf8ByteLength(JSON.stringify(text)) <= maxJsonBytes) return text;
  if (maxJsonBytes <= utf8ByteLength(JSON.stringify(suffix))) return '';

  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    // Avoid splitting a UTF-16 surrogate pair.
    const safeMid =
      mid > 0 &&
      text.charCodeAt(mid - 1) >= 0xd8_00 &&
      text.charCodeAt(mid - 1) <= 0xdb_ff
        ? mid - 1
        : mid;
    const candidate = `${text.slice(0, safeMid)}${suffix}`;
    if (utf8ByteLength(JSON.stringify(candidate)) <= maxJsonBytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }

  const end =
    low > 0 &&
    text.charCodeAt(low - 1) >= 0xd8_00 &&
    text.charCodeAt(low - 1) <= 0xdb_ff
      ? low - 1
      : low;

  return `${text.slice(0, end)}${suffix}`;
};

const findLastUserIndex = (messages: readonly UIMessage[]): number => {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') return i;
  }

  return -1;
};

/**
 * Windows chat history by complete user turns, preserving the active user turn,
 * and shrinks attachments or text parts when needed to fit server byte limits.
 */
export const windowAgentChatMessages = (
  messages: readonly UIMessage[],
  options: { maxBytes?: number; maxMessages?: number } = {}
): UIMessage[] => {
  const maxMessages = options.maxMessages ?? HOSTED_CHAT_MAX_MESSAGES;
  const maxBytes = options.maxBytes ?? HOSTED_CHAT_PREPAID_MAX_BYTES;
  let windowed = [...messages];

  if (windowed.length > maxMessages) {
    const lastUserIdx = findLastUserIndex(windowed);
    const maxStart = lastUserIdx >= 0 ? lastUserIdx : windowed.length - 1;
    let start = Math.min(windowed.length - maxMessages, maxStart);
    while (start < maxStart && windowed[start]?.role !== 'user') {
      start += 1;
    }
    windowed = windowed.slice(start);
  }

  let lastUserIdx = findLastUserIndex(windowed);
  while (
    lastUserIdx > 0 &&
    utf8ByteLength(JSON.stringify(windowed)) > maxBytes
  ) {
    let nextStart = 1;
    while (nextStart < lastUserIdx && windowed[nextStart]?.role !== 'user') {
      nextStart += 1;
    }
    windowed = windowed.slice(nextStart);
    lastUserIdx -= nextStart;
  }

  if (
    windowed.length > 0 &&
    utf8ByteLength(JSON.stringify(windowed)) > maxBytes
  ) {
    // Drop secondary ink-alone PNGs first across the retained turn.
    windowed = windowed.map((message) => ({
      ...message,
      parts: message.parts.filter(
        (part) =>
          !(
            part.type === 'file' &&
            typeof part.filename === 'string' &&
            part.filename.endsWith('-ink-alone.png')
          )
      ),
    }));
  }

  if (
    windowed.length > 0 &&
    utf8ByteLength(JSON.stringify(windowed)) > maxBytes
  ) {
    // Drop remaining image attachments if still over budget.
    windowed = windowed.map((message) => ({
      ...message,
      parts: message.parts.filter(
        (part) =>
          !(
            part.type === 'file' &&
            typeof part.mediaType === 'string' &&
            part.mediaType.startsWith('image/')
          )
      ),
    }));
  }

  if (
    windowed.length > 0 &&
    utf8ByteLength(JSON.stringify(windowed)) > maxBytes
  ) {
    let currentBytes = utf8ByteLength(JSON.stringify(windowed));
    const candidates: Array<{
      bytes: number;
      msgIdx: number;
      partIdx: number;
    }> = [];

    windowed.forEach((message, msgIdx) => {
      message.parts.forEach((part, partIdx) => {
        if (part.type === 'text' && part.text.length > 0) {
          candidates.push({
            bytes: utf8ByteLength(JSON.stringify(part.text)),
            msgIdx,
            partIdx,
          });
        }
      });
    });

    candidates.sort((a, b) => b.bytes - a.bytes);

    for (const item of candidates) {
      if (currentBytes <= maxBytes) break;
      const excess = currentBytes - maxBytes;
      const msg = windowed[item.msgIdx];
      const part = msg?.parts[item.partIdx];
      if (!msg || !part || part.type !== 'text') continue;

      const targetJsonBytes = Math.max(0, item.bytes - excess);
      const nextText = truncateTextToMaxJsonBytes(part.text, targetJsonBytes);
      const nextParts = [...msg.parts];
      nextParts[item.partIdx] = { ...part, text: nextText };
      windowed = [
        ...windowed.slice(0, item.msgIdx),
        { ...msg, parts: nextParts },
        ...windowed.slice(item.msgIdx + 1),
      ];
      currentBytes = utf8ByteLength(JSON.stringify(windowed));
    }
  }

  return windowed;
};

const BLOCK_TYPE_LABELS: Record<string, string> = {
  blockquote: 'Quote',
  callout: 'Callout',
  'code-block': 'Code block',
  code_block: 'Code block',
  h1: 'Heading 1',
  h2: 'Heading 2',
  h3: 'Heading 3',
  h4: 'Heading 4',
  h5: 'Heading 5',
  h6: 'Heading 6',
  p: 'Paragraph',
  paragraph: 'Paragraph',
  table: 'Table',
  toggle: 'Toggle',
};

const formatBlockDescription = (
  node: { level?: unknown; type: string },
  index: number
) => {
  const kind =
    node.type === 'heading'
      ? typeof node.level === 'number'
        ? `Heading ${node.level}`
        : 'Heading'
      : (BLOCK_TYPE_LABELS[node.type] ??
        `${node.type.slice(0, 1).toUpperCase()}${node.type.slice(1).replaceAll(/[_-]/g, ' ')}`);

  return `${kind} · #${index + 1}`;
};

/**
 * Projects the zero-oracle AI-visible editor context (active visible comment,
 * `@` block mention items, and expanded selection summary) for `AgentChat`.
 */
export function useAgentChatEditorContext(editor: Editor, agent: EditorAgent) {
  const activeCommentId = React.useSyncExternalStore(
    React.useCallback(
      (onChange: () => void) => {
        const commentsPlugin = editor.plugin(BaseCommentsPlugin);

        if (!commentsPlugin.installed) return () => {};

        const stopActive = commentsPlugin.api.subscribeActive(onChange);
        const stopSnapshot = commentsPlugin.api.subscribeSnapshot(onChange);
        const stopAttachments =
          commentsPlugin.api.subscribeAttachments(onChange);
        const stopCommit = editor.subscribeCommit(onChange);

        return () => {
          stopActive();
          stopSnapshot();
          stopAttachments();
          stopCommit();
        };
      },
      [editor]
    ),
    () => {
      if (!agent.comments) return null;

      const commentsPlugin = editor.plugin(BaseCommentsPlugin);

      if (!commentsPlugin.installed) return null;

      const activeIds = commentsPlugin.api.activeIds();
      const selection = editor.read.selection();
      const selectionIds = selection ? commentsPlugin.api.idsAt(selection) : [];
      const candidates =
        activeIds.length > 0
          ? activeIds
          : selectionIds.filter(
              (id) => !commentsPlugin.api.getThread(id)?.resolution
            );

      if (candidates.length === 0) return null;

      const view = resolveAIVisibleView(editor);

      if (!view) return null;

      const viewComments = view.plugin(BaseCommentsPlugin);
      const viewRoot = view.read.view.root() ?? 'main';
      const isVisibleCommentRange = (range: Range): boolean =>
        (SelectionApi.root(range) ?? 'main') === viewRoot;

      for (const candidateId of candidates) {
        const thread = viewComments.api.getThread(candidateId);

        if (!thread) continue;

        const attachment = viewComments.api.attachment(candidateId);

        if (!attachment) continue;

        if (attachment.type === 'range') {
          if (
            attachment.status === 'attached' &&
            isVisibleCommentRange(attachment.range)
          ) {
            return candidateId;
          }
          continue;
        }

        if (
          attachment.ranges.length > 0 &&
          attachment.ranges.every((range) => isVisibleCommentRange(range))
        ) {
          return candidateId;
        }
      }

      return null;
    },
    () => null
  );

  const mentionItems = useEditorSelector(
    (currentEditor) => {
      const view = resolveAIVisibleView(currentEditor);

      if (!view) return [];

      return view.read.children().flatMap((node, index) => {
        if (!ElementApi.isElement(node)) {
          return [];
        }

        const label = NodeApi.string(node)
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 48);
        const ref = typeof node.id === 'string' ? node.id : '';

        return label && ref
          ? [
              {
                description: formatBlockDescription(node, index),
                label,
                ref,
              },
            ]
          : [];
      });
    },
    {
      equalityFn: (left, right) =>
        left.length === right.length &&
        left.every(
          (item, index) =>
            item.ref === right[index]?.ref &&
            item.label === right[index]?.label &&
            item.description === right[index]?.description
        ),
    }
  );

  const activeSelection = useEditorSelector(
    (currentEditor) => {
      const view = resolveAIVisibleView(currentEditor);

      if (!view) return null;

      const selection = view.read.selection();

      if (!selection || RangeApi.isCollapsed(selection)) return null;

      const [start, end] = RangeApi.edges(selection);
      const startIndex = start.path[0];
      const endIndex = end.path[0];

      if (startIndex === undefined || endIndex === undefined) return null;

      const children = view.read.children();
      const blockIds: string[] = [];
      const textParts: string[] = [];

      for (let index = startIndex; index <= endIndex; index += 1) {
        const node = children[index];

        if (!node || !ElementApi.isElement(node)) {
          continue;
        }

        if (typeof node.id === 'string' && node.id.length > 0) {
          blockIds.push(node.id);
        }

        const text = NodeApi.string(node).replace(/\s+/g, ' ').trim();

        if (text) textParts.push(text);
      }

      const preview = textParts.join(' ').slice(0, 48);

      if (!preview && blockIds.length === 0) return null;

      const selectedParts: string[] = [];
      let lastBlockIndex: number | undefined;

      for (const [node, path] of view.read.nodes.entries({
        at: selection,
        match: TextApi.isText,
      })) {
        if (!TextApi.isText(node)) {
          continue;
        }

        const from = PathApi.equals(path, start.path) ? start.offset : 0;
        const to = PathApi.equals(path, end.path)
          ? end.offset
          : node.text.length;

        if (lastBlockIndex !== undefined && lastBlockIndex !== path[0]) {
          selectedParts.push('\n');
        }
        lastBlockIndex = path[0];
        selectedParts.push(node.text.slice(from, to));
      }

      const firstBlock = children[startIndex];

      return {
        blockCount: Math.max(blockIds.length, textParts.length > 0 ? 1 : 0),
        firstBlockId: blockIds[0] ?? null,
        label:
          firstBlock && ElementApi.isElement(firstBlock)
            ? formatBlockDescription(firstBlock, startIndex)
            : 'Selection',
        preview:
          preview ||
          `${blockIds.length} selected block${blockIds.length === 1 ? '' : 's'}`,
        selectedText: selectedParts
          .join('')
          .replaceAll(/\s+/g, ' ')
          .trim()
          .slice(0, 400),
      };
    },
    {
      equalityFn: (left, right) => {
        if (left === right) return true;
        if (!left || !right) return false;
        return (
          left.firstBlockId === right.firstBlockId &&
          left.blockCount === right.blockCount &&
          left.label === right.label &&
          left.preview === right.preview &&
          left.selectedText === right.selectedText
        );
      },
    }
  );

  return {
    activeCommentId,
    activeSelection,
    mentionItems,
  };
}
