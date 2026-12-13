import { generateMarkdown } from './generate.internal';
import {
  type DemoCommand,
  detectDemoCommand,
  extractDemoPlainText,
  extractKeywords,
  rewriteMarkdown,
  splitSentences,
  summarizeDemoText,
} from './inline.internal';

/** Minimal block snapshot passed to `planDemoWorkspaceEdits`. */
export type DemoWorkspaceBlock = Readonly<{
  id: string;
  locked: boolean;
  markdown: string;
  revision: string;
}>;

/** Block-addressed replacement or insertion patch proposed by `planDemoWorkspaceEdits`. */
export type DemoWorkspaceEdit =
  | Readonly<{
      blockId: string;
      expectedRevision: string;
      markdown: string;
      mode: 'insert_after';
    }>
  | Readonly<{
      blockId: string;
      expectedRevision: string;
      mode: 'replace';
      newText: string;
      oldText: string;
    }>;

const WORKSPACE_INSERT_RE =
  /\b(add|append|insert|draft|write|expand|next steps|mitigat)/i;

/** Picks the sentence in `text` whose words overlap most with `query`. */
export const findDemoSnippet = (text: string, query: string): string => {
  const terms = new Set(
    (query.toLowerCase().match(/[a-z][a-z'-]{2,}/g) ?? []).filter(
      (term) => term.length > 3
    )
  );
  const sentences = splitSentences(text);
  const scored = sentences
    .map((sentence, index) => ({
      index,
      score: (sentence.toLowerCase().match(/[a-z'-]+/g) ?? []).filter((word) =>
        terms.has(word)
      ).length,
      sentence,
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index);

  return scored[0]?.score ? scored[0].sentence : (sentences[0] ?? '');
};

const rewriteLeaf = (leaf: string, command: DemoCommand, first: boolean) => {
  const lead = /^[^\p{L}\p{N}]*/u.exec(leaf)?.[0] ?? '';
  const trail = /\s*$/.exec(leaf)?.[0] ?? '';
  const core = leaf.slice(lead.length, leaf.length - trail.length);

  if (!core) return leaf;

  let next = rewriteMarkdown(core, command).trim();

  if (!(first || /[.!?]\s*$/.test(lead)) && /^\p{Ll}/u.test(core)) {
    next = next.charAt(0).toLowerCase() + next.slice(1);
  }
  if (!/[.!?。！？]$/.test(core)) next = next.replace(/[.。]$/, '');

  return `${lead}${next}${trail}`;
};

const editLabelFor = (command: DemoCommand) => {
  switch (command.kind) {
    case 'fix': {
      return 'Fix spelling and grammar in';
    }
    case 'shorter': {
      return 'Tighten';
    }
    case 'longer': {
      return 'Expand';
    }
    case 'simplify': {
      return 'Simplify';
    }
    case 'translate': {
      return `Translate to ${command.language} in`;
    }
    case 'tone': {
      return `Make ${command.tone}:`;
    }
    case 'emojify': {
      return 'Add emoji to';
    }
    default: {
      return 'Polish';
    }
  }
};

/** Planned block edits and human-readable summary returned by `planDemoWorkspaceEdits`. */
export type DemoWorkspaceEditsPlan = Readonly<{
  edits: DemoWorkspaceEdit[];
  reason?: string;
}>;

/** Plans structured block edits for a Workspace AI demo edit request. */
export const planDemoWorkspaceEdits = (
  query: string,
  blocks: readonly DemoWorkspaceBlock[],
  forceEdit = false
): DemoWorkspaceEditsPlan => {
  const prose = blocks.filter(
    (block) =>
      !block.locked &&
      extractDemoPlainText(block.markdown).trim().split(/\s+/).length >= 3
  );
  const command = detectDemoCommand(query);

  if (
    WORKSPACE_INSERT_RE.test(query) ||
    (forceEdit && command.kind === 'custom')
  ) {
    const anchor = prose.at(-1) ?? blocks.at(-1);

    if (!anchor) return { edits: [] };

    const all = blocks
      .map((block) => extractDemoPlainText(block.markdown))
      .join('\n');
    const [k1 = 'this plan', k2 = 'the timeline'] = extractKeywords(all, 2).map(
      (word) => word.toLowerCase()
    );
    const markdown = /mitigat|risk/i.test(query)
      ? `Mitigation: give ${k1} a named owner this week and review ${k2} daily until launch.`
      : /next steps/i.test(query)
        ? `Next steps: confirm an owner for ${k1}, agree on a date for ${k2}, and share a short update by Friday.`
        : `Building on this page: the next move for ${k1} is to agree on ${k2}, then share a short written update with everyone involved.`;

    return {
      edits: [
        {
          blockId: anchor.id,
          expectedRevision: anchor.revision,
          markdown,
          mode: 'insert_after',
        },
      ],
      reason: 'Add a paragraph from page context',
    };
  }

  const rewrite: DemoCommand =
    command.kind === 'custom' || command.kind === 'comment'
      ? { kind: 'improve' }
      : command;
  const reasons: string[] = [];
  const edits = prose
    .flatMap((block): DemoWorkspaceEdit[] => {
      const oldText = extractDemoPlainText(block.markdown).trim();
      const newText = rewriteLeaf(oldText, rewrite, true);

      if (!oldText || !newText.trim() || newText === oldText) return [];

      reasons.push(
        `${editLabelFor(rewrite)} "${oldText.slice(0, 32)}${oldText.length > 32 ? '...' : ''}"`
      );

      return [
        {
          blockId: block.id,
          expectedRevision: block.revision,
          mode: 'replace',
          newText,
          oldText,
        },
      ];
    })
    .slice(0, 3);

  return {
    edits,
    ...(reasons.length > 0 ? { reason: reasons.slice(0, 3).join('; ') } : {}),
  };
};

/** Page context and cited snippets passed to `planDemoWorkspaceAnswer`. */
export type DemoWorkspaceAnswerInput = Readonly<{
  activeText: string;
  allText: string;
  attachedTitles: readonly string[];
  citations: ReadonlyArray<Readonly<{ snippet?: string; title: string }>>;
  pageTitle?: string;
  query: string;
}>;

/** Deterministic Q&A reply and matched keywords returned by `planDemoWorkspaceAnswer`. */
export type DemoWorkspaceAnswerPlan = Readonly<{
  keywords: string[];
  text: string;
}>;

/** Plans a deterministic Q&A reply from page content and cited snippets. */
export const planDemoWorkspaceAnswer = ({
  activeText,
  attachedTitles,
  citations,
  pageTitle,
  query,
  allText,
}: DemoWorkspaceAnswerInput): DemoWorkspaceAnswerPlan => {
  const command = detectDemoCommand(query);
  const keywords = extractKeywords(allText, 4);

  if (
    command.kind === 'summarize' ||
    /\bwhat('?s| is) (this|the) page\b/i.test(query)
  ) {
    const points = summarizeDemoText(allText, 4);

    return {
      keywords,
      text: [
        `${pageTitle?.trim() || attachedTitles[0] || 'This page'} in short:`,
        '',
        ...(points.length > 0
          ? points.map((point) => `- ${point}`)
          : [`- It covers ${keywords.join(', ') || 'a short note'}.`]),
        ...(attachedTitles.length > 0
          ? ['', `I also read ${attachedTitles.join(', ')}.`]
          : []),
      ].join('\n'),
    };
  }
  if (command.kind === 'translate') {
    return {
      keywords,
      text: rewriteMarkdown(
        summarizeDemoText(activeText, 3).join(' '),
        command
      ),
    };
  }
  if (command.kind === 'explain' || command.kind === 'simplify') {
    return {
      keywords,
      text: generateMarkdown({
        command: { kind: 'explain' },
        document: allText,
        selection: '',
      }),
    };
  }

  const cited = citations
    .filter((citation) => Boolean(citation.snippet))
    .slice(0, 2);

  return {
    keywords,
    text:
      cited.length > 0
        ? `${cited.map((citation) => citation.snippet).join(' ')}\n\nThat comes from ${cited
            .map((citation) => citation.title)
            .join(
              ' and '
            )}. Ask me to edit the page and I'll propose tracked changes.`
        : `${pageTitle ?? 'This page'} doesn't mention that yet. It mostly covers ${keywords.join(', ') || 'a short note'}.`,
  };
};

/** Page text and user request passed to `planDemoWorkspaceSlides`. */
export type DemoWorkspaceSlidesInput = Readonly<{
  allText: string;
  pageTitle?: string;
  query: string;
}>;

/** Plans a deterministic three-slide Markdown outline for Workspace AI demo slides mode. */
export const planDemoWorkspaceSlides = ({
  allText,
  pageTitle,
  query,
}: DemoWorkspaceSlidesInput): string => {
  const deckTitle = pageTitle?.trim() || 'Slide Deck';
  const sourceLines = allText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 6);
  const summaryBullets =
    sourceLines.length > 0
      ? sourceLines.slice(0, 3).map((line) => `- ${line.slice(0, 110)}`)
      : [
          `- Goal: ${query.trim().slice(0, 100) || 'Turn notes into a crisp presentation.'}`,
          '- Structure: 3 focused slides with clear takeaways.',
          '- Next step: review and refine each point for your audience.',
        ];
  const detailBullets =
    sourceLines.length > 3
      ? sourceLines.slice(3, 6).map((line) => `- ${line.slice(0, 110)}`)
      : [
          '- Keep each slide under 5 short points for readability.',
          '- Group supporting details and next actions on separate slides.',
        ];

  return [
    `# ${deckTitle}`,
    query.trim() ? `> ${query.trim().slice(0, 120)}` : '',
    '',
    '---',
    '',
    '## Key Points',
    ...summaryBullets,
    '',
    '---',
    '',
    '## Next Steps',
    ...detailBullets,
  ]
    .filter((line, index, list) => line !== '' || list[index - 1] !== '')
    .join('\n');
};
