import {
  type ChatTransport,
  convertToModelMessages,
  type UIMessage,
  type UIMessageChunk,
  type UserContent,
} from 'ai';

import { formatPromptMention } from '@/registry/components/editor/prompt-message';

export type PromptDemoModelParts = Exclude<UserContent, string>;

export const PROMPT_MENTION_ITEMS = [
  { description: 'docs/spec.md', label: 'Spec', ref: 'docs/spec.md' },
  {
    description: 'docs/changelog.md',
    label: 'Changelog',
    ref: 'docs/changelog.md',
  },
];

const PROMPT_COMPLETIONS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /<mention ref="docs\/spec\.md">Spec<\/mention>\s*$/i,
    'and summarize the streaming token changes.',
  ],
  [
    /<mention ref="docs\/changelog\.md">Changelog<\/mention>\s*$/i,
    'with a short entry for the streaming parser.',
  ],
  [/\b(?:read|review)\s+$/i, 'the spec and flag any edge cases.'],
  [/\b(?:summarize|explain)\s+$/i, 'how token streaming handles long docs.'],
  [/\b(?:draft|write)\s+$/i, 'a concise changelog note for this release.'],
];

export const suggestPromptContinuation = ({ prefix }: { prefix: string }) => {
  const match = PROMPT_COMPLETIONS.find(([pattern]) => pattern.test(prefix));

  return match?.[1] ?? null;
};

const SPEC_MENTION = formatPromptMention({
  label: 'Spec',
  ref: 'docs/spec.md',
});
const CHANGELOG_MENTION = formatPromptMention({
  label: 'Changelog',
  ref: 'docs/changelog.md',
});

export const PROMPT_INITIAL_MESSAGES: UIMessage[] = [
  {
    id: 'seed-ask',
    parts: [
      {
        text: `Update the parser to stream tokens as ${SPEC_MENTION} describes, then add a line to ${CHANGELOG_MENTION}`,
        type: 'text',
      },
    ],
    role: 'user',
  },
  {
    id: 'welcome',
    parts: [
      {
        text: 'The parser now streams tokens, so long docs render before the whole file loads. I left the changelog entry for you to word.',
        type: 'text',
      },
    ],
    role: 'assistant',
  },
  {
    id: 'seed-follow-up',
    parts: [
      {
        text: 'Does it still handle a file that ends without a newline?',
        type: 'text',
      },
    ],
    role: 'user',
  },
  {
    id: 'seed-follow-up-reply',
    parts: [
      {
        text: 'Yes. The tokenizer flushes the last partial line when the stream closes. New tests cover a 40 MB file with no trailing newline, CRLF line endings split across two chunks, and an empty file that closes with zero tokens.',
        type: 'text',
      },
    ],
    role: 'assistant',
  },
  {
    id: 'seed-memory',
    parts: [
      {
        text: `Does peak memory stay flat on the 40 MB ${SPEC_MENTION} fixture?`,
        type: 'text',
      },
    ],
    role: 'user',
  },
  {
    id: 'seed-memory-reply',
    parts: [
      {
        text: 'Heap stays under 18 MB because each chunk yields tokens directly into the renderer and drops its buffer once parsed. Backpressure pauses reads whenever the UI frame budget is full.',
        type: 'text',
      },
    ],
    role: 'assistant',
  },
  {
    id: 'seed-abort',
    parts: [
      {
        text: 'What happens if the user switches documents while a stream is still open?',
        type: 'text',
      },
    ],
    role: 'user',
  },
  {
    id: 'seed-abort-reply',
    parts: [
      {
        text: 'The reader hooks into the active AbortSignal, cancels the underlying fetch stream on unmount, and discards any trailing chunks before they reach the editor state.',
        type: 'text',
      },
    ],
    role: 'assistant',
  },
  {
    id: 'seed-changelog',
    parts: [
      {
        text: `Draft the ${CHANGELOG_MENTION} entry so I can tweak it`,
        type: 'text',
      },
    ],
    role: 'user',
  },
  {
    id: 'seed-changelog-reply',
    parts: [
      {
        text: `Parser: long documents now render while they load. Tokens stream as each line is parsed, so the first screen of a 40 MB file shows up without waiting for the rest.

Select any part of this reply to quote it back with your edits.`,
        type: 'text',
      },
    ],
    role: 'assistant',
  },
];

const replyChunks: UIMessageChunk[] = [
  { type: 'start' },
  { id: 'r', type: 'text-start' },
  ...'Got it. Reading the spec, then patching the parser.'
    .split(/(?<= )/)
    .map((delta): UIMessageChunk => ({ delta, id: 'r', type: 'text-delta' })),
  { id: 'r', type: 'text-end' },
  { type: 'finish' },
];

export const formatFilePartData = (
  data: Extract<PromptDemoModelParts[number], { type: 'file' }>['data']
) => {
  const value = data instanceof Object && 'url' in data ? data.url : data;

  return value instanceof URL
    ? value.href
    : typeof value === 'string'
      ? value
      : null;
};

export const createPromptDemoTransport = (
  onModelParts: (id: string, parts: PromptDemoModelParts) => void
): ChatTransport<UIMessage> => ({
  reconnectToStream: () => Promise.resolve(null),
  sendMessages: async ({ abortSignal, messages }) => {
    const sent = messages.at(-1);
    const converted = await convertToModelMessages(messages);
    const model = converted.at(-1);

    if (sent && model?.role === 'user' && Array.isArray(model.content)) {
      onModelParts(sent.id, model.content);
    }

    let cancelled = false;
    let index = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    return new ReadableStream<UIMessageChunk>({
      cancel: () => {
        cancelled = true;
        clearTimeout(timer);
      },
      pull: (controller) =>
        new Promise<void>((resolve) => {
          const chunk = replyChunks[index];

          index += 1;

          if (!chunk || cancelled || abortSignal?.aborted) {
            if (!cancelled) controller.close();
            resolve();

            return;
          }

          const stop = () => {
            clearTimeout(timer);
            resolve();
          };

          abortSignal?.addEventListener('abort', stop, { once: true });
          timer = setTimeout(() => {
            abortSignal?.removeEventListener('abort', stop);
            if (!cancelled && !abortSignal?.aborted) controller.enqueue(chunk);
            resolve();
          }, 220);
        }),
    });
  },
});
