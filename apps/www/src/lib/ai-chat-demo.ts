import type { AiSeedConfig, Json } from '@emulators/ai';
import type { UIMessage } from 'ai';
import { LOCKED_BLOCK_PLACEHOLDER_TAG } from 'platejs/ai';

import type {
  AICommandRequestBody,
  AIInlineCommandContext,
} from '@/registry/app/api/ai/command/route';

import {
  copilotCompletions,
  copilotSentenceCompletions,
  demoCellTexts,
  demoComments,
  demoProse,
  markdownSample,
} from './ai-chat-demo-samples';

type DemoRules = NonNullable<AiSeedConfig['rules']>;

const MAX_DEMO_COMMENTS = 12;
const MAX_DEMO_COMMENT_QUOTE_CHARS = 280;
const MAX_DEMO_TABLE_CELLS = 24;
const MAX_DEMO_EDIT_TEXT_CHARS = 4000;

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

const extractInkDemoEdit = (
  messages: readonly UIMessage[]
): Readonly<{
  blockId: string;
  digitizeMarkIds: readonly string[];
  expectedRevision: string;
  newText: string;
  oldText: string;
  reason: string;
  roundId?: string;
}> | null => {
  const lastUser = [...messages]
    .reverse()
    .find((message) => message.role === 'user');
  const contextText = lastUser?.parts.find(
    (part): part is { text: string; type: 'text' } =>
      part.type === 'text' &&
      part.text.startsWith('<ink-context>\n') &&
      part.text.endsWith('\n</ink-context>')
  )?.text;

  if (!contextText) return null;

  const jsonStart = contextText.indexOf('{');
  const jsonEnd = contextText.lastIndexOf('}');

  if (jsonStart === -1 || jsonEnd <= jsonStart) return null;

  try {
    const parsed = JSON.parse(contextText.slice(jsonStart, jsonEnd + 1)) as {
      passages?: Array<{
        blockId?: unknown;
        markIds?: unknown;
        marks?: Array<{
          id?: unknown;
          margin?: unknown;
          words?: unknown;
        }>;
        revision?: unknown;
        text?: unknown;
        words?: Array<{ end?: unknown; start?: unknown }>;
      }>;
      roundId?: unknown;
    };

    for (const passage of parsed.passages ?? []) {
      if (
        typeof passage.blockId === 'string' &&
        typeof passage.revision === 'string' &&
        typeof passage.text === 'string' &&
        passage.text.includes('the theater seems to glow from inside')
      ) {
        const passageText = passage.text;
        const targetWordIndices = new Set(
          (passage.words ?? [])
            .map((word, index) => {
              if (
                typeof word.start !== 'number' ||
                typeof word.end !== 'number'
              ) {
                return -1;
              }
              const slice = passageText.slice(word.start, word.end);

              return /theater|glow|inside/i.test(slice) ? index : -1;
            })
            .filter((index) => index >= 0)
        );
        const circleIds = (passage.marks ?? [])
          .filter(
            (mark) =>
              typeof mark.id === 'string' &&
              !mark.margin &&
              Array.isArray(mark.words) &&
              mark.words.some(
                (wordIndex) =>
                  typeof wordIndex === 'number' &&
                  targetWordIndices.has(wordIndex)
              )
          )
          .map((mark) => mark.id as string);
        const fallbackIds = Array.isArray(passage.markIds)
          ? passage.markIds.filter(
              (id): id is string => typeof id === 'string' && id.length > 0
            )
          : [];

        return {
          blockId: passage.blockId,
          digitizeMarkIds:
            circleIds.length > 0 ? circleIds : fallbackIds.slice(0, 1),
          expectedRevision: passage.revision,
          newText:
            'the stone holds the late sun, a stage lit before the curtain lifts.',
          oldText:
            'the theater seems to glow from inside, a stage lit before the curtain rises.',
          reason:
            'Tighten the circled opener phrase to cut brochure phrasing per redline',
          ...(typeof parsed.roundId === 'string' && parsed.roundId.length > 0
            ? { roundId: parsed.roundId }
            : {}),
        };
      }
    }
  } catch {
    return null;
  }

  return null;
};

type ToolOutputPart = Readonly<{
  output?: unknown;
  state?: string;
  toolName?: string;
  type: string;
}>;

const currentTurnToolOutputs = (
  messages: readonly UIMessage[]
): readonly ToolOutputPart[] => {
  let lastUserIndex = -1;

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') {
      lastUserIndex = i;
      break;
    }
  }
  const parts: ToolOutputPart[] = [];

  for (let i = lastUserIndex + 1; i < messages.length; i += 1) {
    const msg = messages[i];

    if (!msg) continue;
    for (const part of msg.parts) {
      const candidate = part as unknown as ToolOutputPart;

      if (
        candidate.state === 'output-available' ||
        candidate.state === 'output-error'
      ) {
        parts.push(candidate);
      }
    }
  }

  return parts;
};

const toolShortNameOf = (part: ToolOutputPart, prefix: string): string => {
  const raw =
    typeof part.toolName === 'string'
      ? part.toolName
      : part.type.startsWith('tool-')
        ? part.type.slice('tool-'.length)
        : '';

  return raw.startsWith(`${prefix}_`) ? raw.slice(prefix.length + 1) : raw;
};

const buildAgentDemoConfig = (
  body: Extract<AICommandRequestBody, { mode: 'agent' }>
): AiSeedConfig => {
  const rawPrefix = body.agent?.prefix;
  const prefix =
    typeof rawPrefix === 'string' &&
    rawPrefix.length > 0 &&
    rawPrefix.length <= 40 &&
    /^[A-Za-z0-9_-]+$/.test(rawPrefix)
      ? rawPrefix
      : 'editor';
  const turnTools = currentTurnToolOutputs(body.messages);
  const hasToolResult = turnTools.length > 0;
  const inkEdit = extractInkDemoEdit(body.messages);

  if (inkEdit) {
    const findTool = (shortName: string) =>
      [...turnTools]
        .reverse()
        .find((part) => toolShortNameOf(part, prefix) === shortName);

    const editPart = findTool('edit');
    const readPart = findTool('read');
    const withdrawPart = findTool('withdraw_suggestion');
    const listPart = findTool('list_suggestions');

    if (editPart) {
      return {
        rules: [
          {
            id: 'agent-ink-summary',
            match: { stream: true },
            reply: [
              {
                text: 'Updated the opener suggestion in paragraph 1 ("the theater seems to glow from inside" -> "the stone holds the late sun", keeping "lifts") and dimmed the addressed circle. Click Done, then click the suggestion in the draft to accept or reject it.',
                type: 'text',
              },
            ],
            timing: { chunkDelayMs: 14, ttftMs: 80 },
            times: 1,
          },
        ],
        strict: true,
      };
    }

    if (!listPart) {
      return {
        rules: [
          {
            id: 'agent-ink-list',
            match: { stream: true },
            reply: [
              {
                arguments: {},
                name: `${prefix}_list_suggestions`,
                type: 'tool_call',
              },
            ],
            timing: { ttftMs: 60 },
            times: 1,
          },
        ],
        strict: true,
      };
    }

    const listOutput = listPart.output as
      | {
          postRevision?: unknown;
          suggestions?: Array<{ changeId?: unknown; revision?: unknown }>;
        }
      | undefined;
    const existingSuggestion = listOutput?.suggestions?.find(
      (item) => item.changeId === 'ink-demo-opener-tighten'
    );
    const existingChangeId =
      typeof existingSuggestion?.changeId === 'string'
        ? existingSuggestion.changeId
        : undefined;
    const withdrawRevision =
      typeof existingSuggestion?.revision === 'string'
        ? existingSuggestion.revision
        : typeof listOutput?.postRevision === 'string'
          ? listOutput.postRevision
          : null;

    if (existingChangeId && withdrawRevision && !withdrawPart) {
      return {
        rules: [
          {
            id: 'agent-ink-withdraw',
            match: { stream: true },
            reply: [
              {
                arguments: {
                  changeId: existingChangeId,
                  expectedRevision: withdrawRevision,
                },
                name: `${prefix}_withdraw_suggestion`,
                type: 'tool_call',
              },
            ],
            timing: { ttftMs: 60 },
            times: 1,
          },
        ],
        strict: true,
      };
    }

    if (withdrawPart && !readPart) {
      return {
        rules: [
          {
            id: 'agent-ink-read',
            match: { stream: true },
            reply: [
              {
                arguments: { limit: 6 },
                name: `${prefix}_read`,
                type: 'tool_call',
              },
            ],
            timing: { ttftMs: 60 },
            times: 1,
          },
        ],
        strict: true,
      };
    }

    const readOutput = readPart?.output as
      | { blocks?: Array<{ id?: unknown; revision?: unknown }> }
      | undefined;
    const refreshedRevision = readOutput?.blocks?.find(
      (block) => block.id === inkEdit.blockId
    )?.revision;
    const editRevision =
      typeof refreshedRevision === 'string' && refreshedRevision.length > 0
        ? refreshedRevision
        : inkEdit.expectedRevision;

    return {
      rules: [
        {
          id: 'agent-ink-edit',
          match: { stream: true },
          reply: [
            {
              arguments: {
                blockId: inkEdit.blockId,
                expectedRevision: editRevision,
                mode: 'replace',
                newText: inkEdit.newText,
                oldText: inkEdit.oldText,
                reason: inkEdit.reason,
              },
              name: `${prefix}_edit`,
              type: 'tool_call',
            },
            ...(inkEdit.digitizeMarkIds.length > 0
              ? [
                  {
                    arguments: {
                      digitized: true,
                      markIds: [...inkEdit.digitizeMarkIds],
                      ...(inkEdit.roundId ? { roundId: inkEdit.roundId } : {}),
                    },
                    name: `${prefix}_set_ink_digitized`,
                    type: 'tool_call' as const,
                  },
                ]
              : []),
          ],
          timing: { ttftMs: 60 },
          times: 1,
        },
      ],
      strict: true,
    };
  }

  if (!hasToolResult) {
    return {
      rules: [
        {
          id: 'agent-read',
          match: { stream: true },
          reply: [
            {
              arguments: { limit: 10 },
              name: `${prefix}_read`,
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
