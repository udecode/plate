import {
  capitalize,
  type DemoCommand,
  detectDemoCommand,
  extractDemoPlainText,
  extractKeywords,
  lowerFirst,
  pick,
  readFollowUpInstruction,
  rewriteMarkdown,
  simplifyBody,
  splitLine,
  splitSentences,
  summarizeDemoText,
  toBullets,
} from './inline.internal';

const titleOf = (markdown: string) =>
  /^#{1,3}\s+(.+)$/m.exec(markdown)?.[1]?.trim() ?? null;

const listPhrase = (items: readonly string[]) =>
  items.length <= 1
    ? (items[0] ?? 'the plan')
    : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

type DemoGenerateInput = Readonly<{
  command: DemoCommand;
  document: string;
  selection: string;
}>;

function generateMarkdown({
  command,
  document,
  selection,
}: DemoGenerateInput): string {
  const source = selection.trim() || document;
  const keywords = extractKeywords(document || selection, 5).map((word) =>
    word.toLowerCase()
  );
  const [k1 = 'the plan', k2 = 'the timeline', k3 = 'the next review'] =
    keywords;
  const title = titleOf(document) ?? 'This page';

  switch (command.kind) {
    case 'continue': {
      const last = splitSentences(
        extractDemoPlainText(selection || document)
      ).at(-1);
      const topic =
        extractKeywords(last ?? document, 1)[0]?.toLowerCase() ?? k1;

      return pick(
        [
          `Next, we will turn ${topic} into a short checklist with one owner per item.`,
          `From there, the focus shifts to how ${topic} affects ${k2} over the coming weeks.`,
          `To keep momentum, we will share a brief update on ${topic} at the end of each week.`,
        ],
        source
      );
    }
    case 'draft': {
      return [
        '## Next steps',
        '',
        `Building on ${title}, here is what moves ${k1} forward:`,
        '',
        `- Confirm an owner for ${k1} and agree on a date.`,
        `- Review how ${k2} affects the plan, and flag blockers early.`,
        `- Share a short written update on ${k3} before the next sync.`,
      ].join('\n');
    }
    case 'summarize': {
      const summary = summarizeDemoText(source, 3);

      return summary.length > 0
        ? `**Summary:** ${summary.join(' ')}`
        : `**Summary:** ${title} covers ${listPhrase(keywords.slice(0, 3))}.`;
    }
    case 'explain': {
      const [first, second] = summarizeDemoText(source, 2);
      const term = extractKeywords(source, 1)[0] ?? k1;

      return [
        `**In plain words:** ${first ? simplifyBody(first) : `this is about ${term}.`}`,
        second
          ? `It also means that ${lowerFirst(simplifyBody(second))}`
          : `The key idea is **${term}**: what it is, and why it matters for ${k2}.`,
      ].join(' ');
    }
    case 'markdownSample': {
      return [
        `## ${title} at a glance`,
        '',
        `A quick **overview** of ${k1}, with _the details that matter most_.`,
        '',
        `- **Focus:** ${k1}`,
        `- **Watch:** ${k2}`,
        `- **Next:** ${k3}`,
        '',
        '| Area | Owner | Status |',
        '| --- | --- | --- |',
        `| ${capitalize(k1)} | You | In progress |`,
        `| ${capitalize(k2)} | Team | Planned |`,
      ].join('\n');
    }
    case 'title': {
      return `# ${capitalize(listPhrase(keywords.slice(0, 2)))}: what to know`;
    }
    case 'bullets': {
      return toBullets(source);
    }
    case 'comment': {
      return '';
    }
    case 'custom': {
      return customMarkdown(command.prompt, {
        document,
        k1,
        k2,
        k3,
        source,
        title,
      });
    }
    default: {
      // Edit-style commands at the cursor rewrite the nearby text.
      return rewriteMarkdown(
        selection.trim() || summarizeDemoText(document, 1).join(' '),
        command
      );
    }
  }
}

const customMarkdown = (
  prompt: string,
  ctx: Readonly<{
    document: string;
    k1: string;
    k2: string;
    k3: string;
    source: string;
    title: string;
  }>
) => {
  const text = prompt.toLowerCase();
  const subject =
    /(?:about|on|for)\s+(.+?)[.?!]*$/i.exec(prompt)?.[1]?.trim() || ctx.k1;

  if (/\bemail\b/.test(text)) {
    return [
      `**Subject:** Update on ${subject}`,
      '',
      'Hi team,',
      '',
      `Quick update on ${subject}: we are on track, and the next milestone is ${ctx.k2}. I will follow up with details on ${ctx.k3} by Friday.`,
      '',
      'Thanks,',
    ].join('\n');
  }
  if (text.includes('outline')) {
    return [
      `## Outline: ${capitalize(subject)}`,
      '',
      `1. Context: why ${subject} matters`,
      `2. Current state of ${ctx.k2}`,
      '3. Options and trade-offs',
      `4. Recommendation and next steps for ${ctx.k3}`,
    ].join('\n');
  }
  if (/idea|brainstorm/.test(text)) {
    return [
      `- Run a one-week pilot of ${subject} with a small group.`,
      `- Pair ${ctx.k1} with ${ctx.k2} so the two efforts share learnings.`,
      `- Write a one-page FAQ about ${subject} for new readers.`,
      `- Add a simple metric to track ${ctx.k3} each week.`,
    ].join('\n');
  }
  if (/faq|question/.test(text)) {
    return [
      `**What is ${subject}?** It is the focus of ${ctx.title}, covering ${ctx.k1} and ${ctx.k2}.`,
      '',
      `**Who owns it?** The team named in this page; add an owner if it is missing.`,
      '',
      `**What happens next?** The next checkpoint is ${ctx.k3}.`,
    ].join('\n');
  }
  if (text.includes('table')) {
    return [
      '| Item | Detail |',
      '| --- | --- |',
      ...summarizeDemoText(ctx.source, 3).map(
        (sentence, index) =>
          `| ${index + 1} | ${sentence.replace(/\|/g, '/')} |`
      ),
    ].join('\n');
  }
  if (/poem|haiku/.test(text)) {
    return [
      `${capitalize(ctx.k1)} takes shape,`,
      `${ctx.k2} close behind it,`,
      `${ctx.k3} comes next.`,
    ].join('\n');
  }

  return `${capitalize(subject)} ties directly to ${ctx.k1}. The clearest next move is to agree on ${ctx.k2}, then check progress on ${ctx.k3} so the plan stays grounded in what this page already says.`;
};

/** Anchored review comment produced by the deterministic AI demo responder. */
export type DemoComment = Readonly<{
  blockRef: string;
  comment: string;
  content: string;
}>;

function reviewBlocks(
  blocks: ReadonlyArray<Readonly<{ markdown: string; ref: string }>>,
  limit = 3
): DemoComment[] {
  return blocks
    .map((block) => {
      const quote = splitSentences(splitLine(block.markdown).body)
        .map((sentence) => sentence.replace(/[*_`~]/g, ''))
        .find((sentence) => block.markdown.includes(sentence));

      return { block, quote };
    })
    .filter(
      (entry): entry is { block: (typeof blocks)[number]; quote: string } =>
        Boolean(entry.quote && entry.quote.split(/\s+/).length >= 4)
    )
    .sort((a, b) => b.block.markdown.length - a.block.markdown.length)
    .slice(0, limit)
    .map(({ block, quote }) => ({
      blockRef: block.ref,
      comment: commentFor(quote),
      content: quote,
    }));
}

const commentFor = (quote: string) => {
  if (/\b(maybe|might|perhaps|probably|could)\b/i.test(quote)) {
    return 'This hedges. Commit to a clearer position, or name what would decide it.';
  }
  if (/\b(will be|was|were|is being|been)\s+\w+ed\b/i.test(quote)) {
    return 'Passive voice hides who owns this. Name the person or team.';
  }
  if (/\d/.test(quote)) {
    return 'Add a source or date for this number so readers can trust it.';
  }
  if (quote.split(/\s+/).length > 24) {
    return 'This sentence runs long. Split it so the main point lands first.';
  }

  return `Say what outcome this delivers for readers, and who acts on it.`;
};

/** Referenced Markdown block or table cell passed into inline AI demo planning. */
export type DemoBlockRef = Readonly<{ markdown: string; ref: string }>;

/** Inline Ask AI interaction mode planned by `planDemoInlineResponse`. */
export type DemoInlineIntent =
  | 'ask'
  | 'comment'
  | 'edit'
  | 'generate'
  | 'table';

/** Editor context passed to `planDemoInlineResponse` for offline inline AI demos. */
export type DemoInlineContext = Readonly<{
  blocks?: readonly DemoBlockRef[];
  intent?: DemoInlineIntent;
  markdown?: string;
  previousDraft?: string;
  prompt?: string;
  selectionMarkdown?: string;
  tableCells?: readonly DemoBlockRef[];
}>;

/** Deterministic inline AI response payload (Markdown text, review comments, or table cell rewrites). */
export type DemoInlinePlan = Readonly<{
  comments: DemoComment[];
  intent: DemoInlineIntent;
  tableCells: readonly DemoBlockRef[];
  text: string;
}>;

const GENERATE_KINDS = new Set<DemoCommand['kind']>([
  'continue',
  'draft',
  'explain',
  'markdownSample',
  'summarize',
  'title',
]);

const rewriteEdit = (source: string, command: DemoCommand) => {
  if (!source) return '';
  if (command.kind === 'custom') {
    const rewritten = rewriteMarkdown(source, { kind: 'improve' });

    return rewritten === source
      ? rewriteMarkdown(source, { kind: 'longer' })
      : rewritten;
  }
  if (GENERATE_KINDS.has(command.kind)) {
    return generateMarkdown({ command, document: source, selection: source });
  }

  return rewriteMarkdown(source, command);
};

/** Plans the deterministic response for one inline Ask AI demo request. */
export function planDemoInlineResponse(
  ctx: DemoInlineContext,
  instruction = ''
): DemoInlinePlan {
  const intent: DemoInlineIntent = ctx.intent ?? 'generate';
  const followUp = ctx.prompt ? readFollowUpInstruction(ctx.prompt) : null;
  const command = detectDemoCommand(
    followUp ?? (instruction || ctx.prompt || '')
  );
  const empty = { comments: [], tableCells: [], text: '' };

  if (intent === 'comment') {
    const blocks = ctx.blocks?.length
      ? ctx.blocks
      : [{ markdown: ctx.selectionMarkdown ?? '', ref: '0' }];

    return { ...empty, comments: reviewBlocks(blocks), intent };
  }
  if (intent === 'table') {
    const edit =
      command.kind === 'custom' ? { kind: 'improve' as const } : command;

    return {
      ...empty,
      intent,
      tableCells: (ctx.tableCells ?? []).map((cell) => ({
        markdown: rewriteMarkdown(cell.markdown, edit),
        ref: cell.ref,
      })),
    };
  }
  if (intent === 'edit') {
    const target =
      ctx.previousDraft?.trim() || ctx.selectionMarkdown?.trim() || '';

    return { ...empty, intent, text: rewriteEdit(target, command) };
  }
  if (ctx.previousDraft?.trim()) {
    return { ...empty, intent, text: rewriteEdit(ctx.previousDraft, command) };
  }

  return {
    ...empty,
    intent,
    text: generateMarkdown({
      command,
      document: ctx.markdown ?? '',
      selection: ctx.selectionMarkdown ?? '',
    }),
  };
}

export { generateMarkdown };
