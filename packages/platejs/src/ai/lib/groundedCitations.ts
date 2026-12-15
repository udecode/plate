import {
  citationSnippet,
  clipCitationSnippet,
  markdownToPlainText,
} from './plainText';

/** A page or web source a reply drew on, as the reply's `citations` carry it. */
export type GroundedCitation = Readonly<{
  blockId?: string;
  kind: 'page' | 'web';
  pageId: string;
  snippet?: string;
  title: string;
  url?: string;
}>;

/** Block fragment indexed for grounding and best-block snippet selection. */
export type CitationSourceBlock = Readonly<{ id: string; markdown: string }>;

/** Tracked source entry held by `createCitationSources`. */
export type CitationSourceEntry = Readonly<{
  blocks?: readonly CitationSourceBlock[];
  citation: GroundedCitation;
  grounded: boolean;
  number: number;
}>;

type MutableCitationSource = {
  blocks?: readonly CitationSourceBlock[];
  citation: GroundedCitation;
  grounded: boolean;
  number: number;
};

const MAX_PROMPT_TITLE_CHARS = 120;
const CODE_RE = /(```[\s\S]*?```|`[^`\n]*`)/;
const MARKER_RE = /\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\](?!\()/g;
const SENTENCE_RE = /(?<=[.!?])\s+|\n+/;
const STOP_WORDS = new Set(
  'about after before could from have into page should that their there these this what when where which with would'.split(
    ' '
  )
);

/** Normalizes text for case- and whitespace-insensitive citation matching. */
export const normalizeMatchText = (value: string): string =>
  value.toLowerCase().replaceAll(/\s+/g, ' ').trim();

/** Returns true when `text` references a source by its ID or non-generic title. */
export const textMentionsTitleOrId = (
  text: string,
  idValue: string,
  title: string
): boolean => {
  if (!text) return false;
  if (idValue.length >= 4 && text.includes(idValue)) return true;

  const cleanTitle = normalizeMatchText(title);

  return (
    cleanTitle.length >= 3 &&
    cleanTitle !== 'untitled' &&
    normalizeMatchText(text).includes(cleanTitle)
  );
};

const wordsOf = (text: string, minLength: number): string[] =>
  normalizeMatchText(text)
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= minLength && !STOP_WORDS.has(token));

/** Returns true when a reply shares at least two non-trivial plain-text terms with `blocks`. */
export const textReflectsBlocks = (
  text: string,
  blocks: ReadonlyArray<{ markdown: string }>
): boolean => {
  if (!text || blocks.length === 0) return false;

  const replyTokens = new Set(wordsOf(text, 5));
  if (replyTokens.size === 0) return false;

  let matches = 0;
  const seen = new Set<string>();

  for (const block of blocks) {
    const cleaned = markdownToPlainText(block.markdown);
    if (!cleaned) continue;

    for (const token of wordsOf(cleaned, 5)) {
      if (seen.has(token) || !replyTokens.has(token)) continue;
      seen.add(token);
      matches += 1;
      if (matches >= 2) return true;
    }
  }

  return false;
};

const pickBestBlock = (
  blocks: readonly CitationSourceBlock[],
  context: string
): { block: CitationSourceBlock; plain: string } | null => {
  const contextWords = new Set(wordsOf(context, 4));
  let best: { block: CitationSourceBlock; plain: string } | null = null;
  let bestScore = 0;

  for (const block of blocks) {
    const plain = markdownToPlainText(block.markdown);
    if (!plain) continue;

    const score = new Set(
      wordsOf(plain, 4).filter((word) => contextWords.has(word))
    ).size;

    if (score > bestScore) {
      best = { block, plain };
      bestScore = score;
    }
  }

  return best;
};

const stripTrailingEllipsis = (text: string): string =>
  text.replace(/(?:\.{3}|…)+$/, '').trimEnd();

const omitEmptySnippet = (citation: GroundedCitation): GroundedCitation => {
  if (citation.snippet !== undefined) return citation;
  const { snippet: _empty, ...rest } = citation;

  return rest;
};

const resolveCitation = (
  source: MutableCitationSource,
  context: string
): GroundedCitation => {
  const { blocks, citation } = source;
  if (citation.kind === 'web') return citation;

  const matched = blocks && pickBestBlock(blocks, context);
  if (matched) {
    return {
      ...citation,
      blockId: matched.block.id,
      snippet: clipCitationSnippet(matched.plain),
    };
  }

  const sanitizedSnippet = citation.snippet
    ? citationSnippet(citation.snippet)
    : undefined;
  if (sanitizedSnippet) {
    return { ...citation, snippet: sanitizedSnippet };
  }

  if (blocks && blocks.length > 0) {
    const fallback = citationSnippet(blocks.map((entry) => entry.markdown));
    if (fallback) return { ...citation, snippet: fallback };
  }

  return omitEmptySnippet({ ...citation, snippet: undefined });
};

const isDuplicatePageCitation = (
  existing: GroundedCitation,
  candidate: GroundedCitation
): 'keep-candidate' | 'keep-existing' | 'none' => {
  if (existing.kind !== 'page' || candidate.kind !== 'page') return 'none';

  const existingTitle = normalizeMatchText(existing.title);
  const candidateTitle = normalizeMatchText(candidate.title);
  if (!existingTitle || existingTitle !== candidateTitle) return 'none';

  const existingSnippet = existing.snippet
    ? normalizeMatchText(stripTrailingEllipsis(existing.snippet))
    : '';
  const candidateSnippet = candidate.snippet
    ? normalizeMatchText(stripTrailingEllipsis(candidate.snippet))
    : '';

  if (!existingSnippet && !candidateSnippet) {
    return candidate.blockId && !existing.blockId
      ? 'keep-candidate'
      : 'keep-existing';
  }
  if (!candidateSnippet) return 'keep-existing';
  if (!existingSnippet) return 'keep-candidate';
  if (existingSnippet === candidateSnippet) {
    return candidate.blockId && !existing.blockId
      ? 'keep-candidate'
      : 'keep-existing';
  }
  if (existingSnippet.startsWith(candidateSnippet)) return 'keep-existing';
  if (candidateSnippet.startsWith(existingSnippet)) return 'keep-candidate';

  return 'none';
};

/**
 * Numbers every source the model sees, in first-seen order, so inline `[n]`
 * markers in a reply resolve to sanitized, deduplicated `citations`.
 */
export const createCitationSources = () => {
  const sources = new Map<string, MutableCitationSource>();

  return {
    add(
      citation: GroundedCitation,
      options: Readonly<{
        blocks?: readonly CitationSourceBlock[];
        grounded?: boolean;
      }> = {}
    ): number {
      const existing = sources.get(citation.pageId);
      if (existing) {
        const nextSnippet =
          citation.kind === 'web'
            ? (citation.snippet ?? existing.citation.snippet)
            : (citationSnippet(citation.snippet) ?? existing.citation.snippet);
        existing.citation = omitEmptySnippet({
          ...existing.citation,
          ...citation,
          blockId: citation.blockId ?? existing.citation.blockId,
          snippet: nextSnippet,
        });
        existing.grounded ||= options.grounded ?? false;
        if (options.blocks) existing.blocks = options.blocks;

        return existing.number;
      }

      const number = sources.size + 1;
      sources.set(citation.pageId, {
        blocks: options.blocks,
        citation,
        grounded: options.grounded ?? false,
        number,
      });

      return number;
    },

    ground(pageId: string): void {
      const source = sources.get(pageId);
      if (source) source.grounded = true;
    },

    isGrounded: (pageId: string): boolean =>
      sources.get(pageId)?.grounded ?? false,

    prompt(): string {
      if (sources.size === 0) return '';

      const lines = [...sources.values()].map(({ citation, number }) => {
        const title = JSON.stringify(
          citation.title.slice(0, MAX_PROMPT_TITLE_CHARS)
        );

        return citation.kind === 'web'
          ? `[${number}] web ${title} ${citation.url ?? citation.pageId}`
          : `[${number}] page ${title} (id ${citation.pageId})`;
      });

      return `<sources>\n${lines.join('\n')}\n</sources>`;
    },

    values: (): CitationSourceEntry[] => [...sources.values()],

    finalize(text: string): Readonly<{
      citations: GroundedCitation[];
      text: string;
    }> {
      const byNumber = new Map(
        [...sources.values()].map((source) => [source.number, source])
      );
      const segments = text.split(CODE_RE);
      const contextByNumber = new Map<number, string[]>();
      const order: MutableCitationSource[] = [];
      const ordered = new Set<number>();

      segments.forEach((segment, index) => {
        if (index % 2 === 1) return;
        for (const sentence of segment.split(SENTENCE_RE)) {
          for (const match of sentence.matchAll(MARKER_RE)) {
            const group = match[1];
            if (!group) continue;
            for (const raw of group.split(',')) {
              const source = byNumber.get(Number(raw.trim()));
              if (!source) continue;
              contextByNumber.set(source.number, [
                ...(contextByNumber.get(source.number) ?? []),
                sentence,
              ]);
              if (!ordered.has(source.number)) {
                ordered.add(source.number);
                order.push(source);
              }
            }
          }
        }
      });

      for (const source of sources.values()) {
        if (source.grounded && !ordered.has(source.number)) {
          ordered.add(source.number);
          order.push(source);
        }
      }

      const citations: GroundedCitation[] = [];
      const renumbered = new Map<number, number>();

      for (const source of order) {
        const resolved = resolveCitation(
          source,
          contextByNumber.get(source.number)?.join(' ') ?? text
        );

        let mergedIndex = -1;
        for (let idx = 0; idx < citations.length; idx += 1) {
          const decision = isDuplicatePageCitation(citations[idx], resolved);
          if (decision === 'none') continue;

          mergedIndex = idx;
          if (decision === 'keep-candidate') {
            citations[idx] = resolved;
          }
          break;
        }

        if (mergedIndex !== -1) {
          renumbered.set(source.number, mergedIndex + 1);
          continue;
        }

        citations.push(resolved);
        renumbered.set(source.number, citations.length);
      }

      const rewritten = segments
        .map((segment, index) =>
          index % 2 === 1
            ? segment
            : segment.replaceAll(MARKER_RE, (match, group: string) => {
                const numbers = group
                  .split(',')
                  .map((raw) => renumbered.get(Number(raw.trim())));

                return numbers.every((value) => value !== undefined)
                  ? [...new Set(numbers)].map((value) => `[${value}]`).join('')
                  : match;
              })
        )
        .join('');

      return { citations, text: rewritten };
    },
  };
};

/** Stateful grounded-citation registry returned by `createCitationSources`. */
export type CitationSources = ReturnType<typeof createCitationSources>;
