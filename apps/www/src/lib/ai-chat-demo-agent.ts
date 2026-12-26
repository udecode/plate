import type { AiSeedConfig } from '@emulators/ai';
import type { UIMessage } from 'ai';

import type { AICommandRequestBody } from '@/registry/app/api/ai/command/route';

type SeedRule = NonNullable<AiSeedConfig['rules']>[number];

const seedRule = (
  id: string,
  reply: SeedRule['reply'],
  timing: SeedRule['timing'] = { ttftMs: 60 }
): AiSeedConfig => ({
  rules: [{ id, match: { stream: true }, reply, timing, times: 1 }],
  strict: true,
});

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

export const buildAgentDemoConfig = (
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
      return seedRule(
        'agent-ink-summary',
        [
          {
            text: 'Updated the opener suggestion in paragraph 1 ("the theater seems to glow from inside" -> "the stone holds the late sun", keeping "lifts") and dimmed the addressed circle. Click Done, then click the suggestion in the draft to accept or reject it.',
            type: 'text',
          },
        ],
        { chunkDelayMs: 14, ttftMs: 80 }
      );
    }

    if (!listPart) {
      return seedRule('agent-ink-list', [
        {
          arguments: {},
          name: `${prefix}_list_suggestions`,
          type: 'tool_call',
        },
      ]);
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
      return seedRule('agent-ink-withdraw', [
        {
          arguments: {
            changeId: existingChangeId,
            expectedRevision: withdrawRevision,
          },
          name: `${prefix}_withdraw_suggestion`,
          type: 'tool_call',
        },
      ]);
    }

    if (withdrawPart && !readPart) {
      return seedRule('agent-ink-read', [
        { arguments: { limit: 6 }, name: `${prefix}_read`, type: 'tool_call' },
      ]);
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

    return seedRule('agent-ink-edit', [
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
    ]);
  }

  if (turnTools.length === 0) {
    return seedRule(
      'agent-read',
      [
        {
          arguments: { limit: 10 },
          name: `${prefix}_read`,
          type: 'tool_call',
        },
      ],
      { ttftMs: 120 }
    );
  }

  return seedRule(
    'agent-summary',
    [
      {
        text: 'I inspected the document with your editor tools. Add an AI Gateway API key in Settings to run live multi-step edits.',
        type: 'text',
      },
    ],
    { chunkDelayMs: 20, ttftMs: 120 }
  );
};
