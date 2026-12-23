import type { AiSeedConfig, Json } from '@emulators/ai';
import type { UIMessage } from 'ai';
import { LOCKED_BLOCK_PLACEHOLDER_TAG } from 'platejs/ai';

import type {
  AICommandRequestBody,
  AIInlineCommandContext,
} from '@/registry/app/api/ai/command/route';

type DemoRules = NonNullable<AiSeedConfig['rules']>;

const MAX_DEMO_COMMENTS = 12;
const MAX_DEMO_COMMENT_QUOTE_CHARS = 280;
const MAX_DEMO_TABLE_CELLS = 24;
const MAX_DEMO_EDIT_TEXT_CHARS = 4000;

const markdownSample = `Make text **bold**, *italic*, __underlined__, or apply a ***combination*** of these styles for a visually striking effect.

Add ~~strikethrough~~ to indicate deleted or outdated content.

Write code snippets with inline \`code\` formatting for easy readability.

Add [links](https://example.com) to external resources or references.

Use inline math equations like $E = mc^2$ for scientific notation.

# Heading 1

## Heading 2

### Heading 3

> Blockquote

- Unordered list item 1
- Unordered list item 2

1. Ordered list item 1
2. Ordered list item 2

- [ ] Task list item 1
- [x] Task list item 2

![Alt text](https://images.unsplash.com/photo-1712688930249-98e1963af7bd?q=80&w=2070&auto=format&fit=crop&ixlib=rb-4.0.3&ixid=M3wxMjA3fDB8MHxwaG90by1wYWdlfHx8fGVufDB8fHx8fA%3D%3D)

### Advantage blocks:

$$
a^2 + b^2 = c^2
$$

\`\`\`python
# Code block
print("Hello, World!")
\`\`\`

Horizontal rule

---

| Header 1 | Header 2 |
|----------|----------|
| Row 1    | Data     |
| Row 2    | Data     |`;

const demoProse = `Plate turns a plain text box into an editor your users can shape: headings, lists, tables and media all live in one document model.

The AI menu works on that same model, so a draft, an edit or a comment lands as ordinary blocks you can undo, review and keep editing.

Add your own AI Gateway key to see a real model answer here instead of this scripted demo.`;

const demoComments = [
  'Consider opening with the main point so readers know where this is going.',
  'A short example here would make this easier to follow.',
  'This sentence could be tighter without losing its meaning.',
];

const demoCellTexts = [
  'Updated with a clearer summary.',
  'Rewritten to match the column heading.',
  'Shortened to fit the table.',
];

const copilotCompletions = [
  ' and the rest of the paragraph follows naturally from here.',
  ' which makes the idea easier to picture.',
  ' so the next step is to try it in your own editor.',
  ' while keeping the original meaning intact.',
];

const copilotSentenceCompletions = [
  ' Rollback stays one command away if error rates climb.',
  ' Workspace admins can pin a release window in settings.',
  ' Existing links and comments carry over with no migration step.',
  ' Telemetry dashboards track p95 reconnect times per region.',
];

const boundedChunkDelayMs = (contentLength: number, baseDelayMs: number) => {
  const estimatedChunks = Math.max(1, Math.ceil(contentLength / 4));

  return estimatedChunks * baseDelayMs > 800
    ? Math.floor(800 / estimatedChunks)
    : baseDelayMs;
};

const textRules = (text: string, chunkDelayMs: number): DemoRules => [
  {
    id: 'text',
    match: { stream: true },
    reply: [{ text, type: 'text' }],
    timing: { chunkDelayMs: boundedChunkDelayMs(text.length, chunkDelayMs) },
    times: 1,
  },
];

const arrayRules = (id: string, elements: Json[]): DemoRules => [
  {
    id,
    match: { stream: true },
    reply: [{ type: 'object', value: { elements } }],
    timing: {
      chunkDelayMs: boundedChunkDelayMs(JSON.stringify(elements).length, 40),
    },
    times: 1,
  },
];

const extractLastPrompt = (messages?: UIMessage[]): string => {
  const lastUser = [...(messages ?? [])]
    .reverse()
    .find((message) => message.role === 'user');

  return (
    lastUser?.parts
      .flatMap((part) => (part.type === 'text' ? [part.text] : []))
      .join('')
      .trim() ?? ''
  );
};

const rewriteLockedSelectionMarkdown = (markdown: string): string => {
  const placeholderRe = new RegExp(
    `^<${LOCKED_BLOCK_PLACEHOLDER_TAG}\\s+ref="[^"]+"\\s*/>$`
  );
  const rewrittenBlocks: string[] = [];
  let totalLength = 0;

  for (const block of markdown.split(/\n{2,}/)) {
    const trimmed = block.trim();

    if (!trimmed) continue;

    const isPlaceholder = placeholderRe.test(trimmed);
    let nextBlock: string;

    if (isPlaceholder || /^#{1,6}\s+/.test(trimmed)) {
      nextBlock = trimmed;
    } else if (/^[-*+]\s+/.test(trimmed)) {
      const body = trimmed.replace(/^[-*+]\s+/, '');
      nextBlock = `- Updated: ${body}`;
    } else if (/^\d+\.\s+/.test(trimmed)) {
      const match = /^(\d+\.\s+)(.*)$/.exec(trimmed);
      nextBlock = match ? `${match[1]}Updated: ${match[2]}` : trimmed;
    } else {
      nextBlock = trimmed.startsWith('Updated:')
        ? trimmed
        : `Updated: ${trimmed.charAt(0).toLowerCase()}${trimmed.slice(1)}`;
    }

    const separatorLength = rewrittenBlocks.length > 0 ? 2 : 0;
    const remaining = MAX_DEMO_EDIT_TEXT_CHARS - totalLength - separatorLength;

    if (remaining <= 0) break;

    if (nextBlock.length > remaining) {
      if (isPlaceholder) break;

      nextBlock = nextBlock.slice(0, remaining);
    }

    rewrittenBlocks.push(nextBlock);
    totalLength += separatorLength + nextBlock.length;
  }

  return rewrittenBlocks.join('\n\n');
};

const buildAgentDemoConfig = (
  body: Extract<AICommandRequestBody, { mode: 'agent' }>
): AiSeedConfig => {
  const hasToolResult = body.messages.some((message) =>
    message.parts.some(
      (part) =>
        'state' in part &&
        (part.state === 'output-available' || part.state === 'output-error')
    )
  );
  const rawPrefix = body.agent?.prefix;
  const prefix =
    typeof rawPrefix === 'string' &&
    rawPrefix.length > 0 &&
    rawPrefix.length <= 40 &&
    /^[A-Za-z0-9_-]+$/.test(rawPrefix)
      ? rawPrefix
      : 'editor';
  const readToolName = `${prefix}_read`;

  if (!hasToolResult) {
    return {
      rules: [
        {
          id: 'agent-read',
          match: { stream: true },
          reply: [
            {
              arguments: { limit: 10 },
              name: readToolName,
              type: 'tool_call',
            },
          ],
          timing: { ttftMs: 120 },
          times: 1,
        },
      ],
      strict: true,
    };
  }

  return {
    rules: [
      {
        id: 'agent-summary',
        match: { stream: true },
        reply: [
          {
            text: 'I inspected the document with your editor tools. Add an AI Gateway API key in Settings to run live multi-step edits.',
            type: 'text',
          },
        ],
        timing: { chunkDelayMs: 20, ttftMs: 120 },
        times: 1,
      },
    ],
    strict: true,
  };
};

export function commandDemoConfig(body: AICommandRequestBody): AiSeedConfig {
  if (body.mode === 'agent') {
    return buildAgentDemoConfig(body);
  }

  const ctx: AIInlineCommandContext = {
    blocks: body.ctx?.blocks ?? body.blocks,
    intent: body.ctx?.intent ?? body.intent,
    lockedContext: body.ctx?.lockedContext ?? body.lockedContext,
    markdown: body.ctx?.markdown ?? body.markdown,
    prompt: body.ctx?.prompt ?? body.prompt,
    selectionMarkdown: body.ctx?.selectionMarkdown ?? body.selectionMarkdown,
    tableCells: body.ctx?.tableCells ?? body.tableCells,
  };
  const prompt = ctx.prompt?.trim() || extractLastPrompt(body.messages);
  const asksForComment = /\b(comment|review|feedback)\b/i.test(prompt);
  const intent =
    ctx.intent ??
    (ctx.tableCells?.length && !asksForComment
      ? 'table'
      : asksForComment && (ctx.blocks?.length || ctx.markdown)
        ? 'comment'
        : ctx.selectionMarkdown || ctx.lockedContext
          ? 'edit'
          : 'generate');

  let rules: DemoRules;

  if (intent === 'table') {
    const cells = (ctx.tableCells ?? [])
      .slice(0, MAX_DEMO_TABLE_CELLS)
      .map((cell, index) => ({
        markdown: demoCellTexts[index % demoCellTexts.length],
        ref: cell.ref,
      }));

    rules = arrayRules('table-cells', cells);
  } else if (intent === 'comment') {
    const sourceBlocks =
      ctx.blocks && ctx.blocks.length > 0
        ? ctx.blocks
        : ctx.markdown
          ? ctx.markdown
              .split(/\n{2,}/)
              .map((markdown, index) => ({ markdown, ref: `b${index + 1}` }))
          : [];
    const comments = sourceBlocks
      .filter((block) => block.markdown.trim().length > 0)
      .filter((_, index) => index % 2 === 0)
      .slice(0, MAX_DEMO_COMMENTS)
      .map((block, index) => {
        const plain = block.markdown
          .trim()
          .replace(/^(?:#{1,6}\s+|>\s+|[-*+]\s+|\d+\.\s+)/, '');
        const dotIndex = plain.indexOf('.');
        const sentence = (
          dotIndex > 0 ? plain.slice(0, dotIndex) : plain
        ).slice(0, MAX_DEMO_COMMENT_QUOTE_CHARS);

        return {
          blockRef: block.ref,
          comment: demoComments[index % demoComments.length],
          content: sentence,
        };
      });

    rules = arrayRules('comments', comments);
  } else if (prompt.toLowerCase().includes('markdown sample')) {
    rules = textRules(markdownSample, 2);
  } else if (
    prompt.includes('Continue writing') ||
    prompt.includes('Start writing a new paragraph')
  ) {
    rules = textRules(
      'AI can help turn an initial idea into a clear and useful first draft.',
      30
    );
  } else if (intent === 'edit' && ctx.lockedContext && ctx.selectionMarkdown) {
    rules = textRules(rewriteLockedSelectionMarkdown(ctx.selectionMarkdown), 5);
  } else {
    rules = textRules(demoProse, 25);
  }

  const [first, ...rest] = rules;

  return {
    rules: [
      ...(first
        ? [{ ...first, timing: { ...first.timing, ttftMs: 250 } }]
        : []),
      ...rest,
    ],
    strict: true,
  };
}

// remark-stringify writes a trailing space as a hex character reference, &#x20;.
const extractCopilotPrefix = (prompt: string) => {
  const prefixMatch = /<prefix>\n([\s\S]*?)\n<\/prefix>/.exec(prompt);

  if (prefixMatch?.[1] !== undefined) return prefixMatch[1];

  const quoted = prompt.split('"""');

  return (quoted.length > 2 && quoted.at(-2)?.trimEnd()) || prompt;
};

const quotedContextEndsWithSpace = (prompt: string) => {
  const context = extractCopilotPrefix(prompt);
  const reference = /&#x([\da-f]+);$/i.exec(context);
  const last = reference
    ? String.fromCodePoint(Number.parseInt(reference[1], 16))
    : context.at(-1);

  return /\s/.test(last ?? '');
};

const quotedContextEndsSentence = (prompt: string) =>
  /[.!?]\s*$/.test(
    extractCopilotPrefix(prompt).replace(/&#x([\da-f]+);$/i, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16))
    )
  );

export function copilotDemoConfig({
  prompt = '',
}: {
  prompt?: string;
}): AiSeedConfig {
  let hash = 0;

  for (const char of prompt) {
    hash = (hash * 31 + char.charCodeAt(0)) % 2_147_483_647;
  }

  const pool = quotedContextEndsSentence(prompt)
    ? copilotSentenceCompletions
    : copilotCompletions;
  const completion = pool[hash % pool.length];

  return {
    rules: [
      {
        id: 'completion',
        match: { stream: true },
        reply: [
          {
            text: quotedContextEndsWithSpace(prompt)
              ? completion.trimStart()
              : completion,
            type: 'text',
          },
        ],
        timing: { chunkDelayMs: 15, ttftMs: 40 },
      },
    ],
    strict: true,
  };
}
