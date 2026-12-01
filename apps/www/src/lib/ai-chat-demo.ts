import type { AiSeedConfig, Json } from '@emulators/ai';
import type { UIMessage } from 'ai';
import { LOCKED_BLOCK_PLACEHOLDER_TAG } from 'platejs/ai';

import type {
  AICommandRequestBody,
  AIInlineCommandContext,
} from '@/registry/app/api/ai/command/route';

type DemoRules = NonNullable<AiSeedConfig['rules']>;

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

const textRules = (text: string, chunkDelayMs: number): DemoRules => [
  {
    id: 'text',
    match: { stream: true },
    reply: [{ text, type: 'text' }],
    timing: { chunkDelayMs },
    times: 1,
  },
];

const arrayRules = (id: string, elements: Json[]): DemoRules => [
  {
    id,
    match: { stream: true },
    reply: [{ type: 'object', value: { elements } }],
    timing: { chunkDelayMs: 40 },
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

  return markdown
    .split(/\n{2,}/)
    .map((block) => {
      const trimmed = block.trim();

      if (!trimmed || placeholderRe.test(trimmed)) return trimmed;
      if (/^#{1,6}\s+/.test(trimmed)) return trimmed;
      if (/^[-*+]\s+/.test(trimmed)) {
        const body = trimmed.replace(/^[-*+]\s+/, '');

        return `- Updated: ${body}`;
      }
      if (/^\d+\.\s+/.test(trimmed)) {
        const match = /^(\d+\.\s+)(.*)$/.exec(trimmed);

        return match ? `${match[1]}Updated: ${match[2]}` : trimmed;
      }

      return trimmed.startsWith('Updated:')
        ? trimmed
        : `Updated: ${trimmed.charAt(0).toLowerCase()}${trimmed.slice(1)}`;
    })
    .filter(Boolean)
    .join('\n\n');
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
    const cells = (ctx.tableCells ?? []).map((cell, index) => ({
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
      .map((block, index) => {
        const plain = block.markdown
          .trim()
          .replace(/^(?:#{1,6}\s+|>\s+|[-*+]\s+|\d+\.\s+)/, '');
        const dotIndex = plain.indexOf('.');
        const sentence = dotIndex > 0 ? plain.slice(0, dotIndex) : plain;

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
    rules = textRules(
      rewriteLockedSelectionMarkdown(ctx.selectionMarkdown),
      15
    );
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

export function copilotDemoConfig({
  prompt = '',
}: {
  prompt?: string;
}): AiSeedConfig {
  let hash = 0;

  for (const char of prompt) {
    hash = (hash * 31 + char.charCodeAt(0)) % 2_147_483_647;
  }

  const completion = copilotCompletions[hash % copilotCompletions.length];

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
