import {
  type ChatTransport,
  convertToModelMessages,
  type UIMessage,
  type UIMessageChunk,
  type UserContent,
} from 'ai';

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

export const PROMPT_INITIAL_MESSAGES: UIMessage[] = [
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
