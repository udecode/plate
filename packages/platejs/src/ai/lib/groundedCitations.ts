import type { EditorEditItem } from './editorAgentTypes.internal';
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

/** How inline `[n]` citation markers inside structured `EditorEditItem` payloads are rewritten. */
export type CitationEditMode = 'remap' | 'strip';

/** Options for grounding and sanitizing `EditorEditItem` payloads inside `CitationSources.finalize`. */
export type FinalizeCitationsOptions = Readonly<{
  /**
   * How inline `[n]` markers inside `edits` are rewritten:
   * - `'strip'` (default): ground valid referenced sources into `citations`, then strip bare `[n]` markers so applying edits never writes dead citation brackets into document pages.
   * - `'remap'`: remap valid grounded indices to `1..citations.length` and strip ungrounded/unknown markers.
   */
  editMode?: CitationEditMode;
  /** Structured `EditorEditItem` payloads (such as `propose_edits`) to ground and sanitize alongside assistant prose. */
  edits?: readonly EditorEditItem[];
  /** Block IDs whose `replace` edits should keep `[n]` syntax untouched (for example `code_block` blocks). */
  skipEditBlockIds?: ReadonlySet<string>;
}>;

/** Options for sanitizing `EditorEditItem` payloads via `CitationSources.sanitizeEdits`. */
export type SanitizeEditorEditsOptions = Readonly<{
  /** Block IDs whose `replace` edits should keep `[n]` syntax untouched (for example `code_block` blocks). */
  skipBlockIds?: ReadonlySet<string>;
}>;

type MutableCitationSource = {
  blocks?: readonly CitationSourceBlock[];
  citation: GroundedCitation;
  grounded: boolean;
  number: number;
};

const MAX_PROMPT_TITLE_CHARS = 120;
const LINK_DEFINITION_RE = /^[ \t]{0,3}\[([1-9]\d{0,2})\]:/gm;
const MARKER_RE = /(?<!\\)\[([1-9]\d{0,2}(?:\s*,\s*[1-9]\d{0,2})*)\](?!\()/g;
const LINE_PREFIX_ONLY_RE = /(?:^|\n)[ \t]*(?:(?:[-*+>]|\d+[.)])[ \t]+)?$/;
const AFTER_STRIP_TRIM_BEFORE_RE = /^(?:[\n\r.,;:!?)\]}'"*_~]|$)/;
const SENTENCE_RE = /(?<=[.!?])\s+|\n+/;
const STOP_WORDS = new Set(
  'about after before could from have into page should that their there these this what when where which with would'.split(
    ' '
  )
);

/** Splits `text` into alternating `[nonCode, code, ...]` segments in linear time. */
const splitCodeSegments = (text: string): string[] => {
  if (!text.includes('`') && !text.includes('~')) return [text];

  const segments: string[] = [];
  const len = text.length;
  let plainStart = 0;
  let i = 0;

  while (i < len) {
    if (i === 0 || text[i - 1] === '\n') {
      let lead = i;
      while (lead < len && lead - i < 3 && text[lead] === ' ') lead += 1;

      const ch = text[lead];
      if (ch === '`' || ch === '~') {
        let fenceEnd = lead;
        while (fenceEnd < len && text[fenceEnd] === ch) fenceEnd += 1;

        const fenceLen = fenceEnd - lead;
        if (fenceLen >= 3) {
          const lineEnd = text.indexOf('\n', fenceEnd);
          const info =
            lineEnd === -1
              ? text.slice(fenceEnd)
              : text.slice(fenceEnd, lineEnd);

          // CommonMark backtick fences cannot contain backticks in the info string.
          if (ch === '~' || !info.includes('`')) {
            segments.push(text.slice(plainStart, i));

            let closeEnd = len;
            let cursor = lineEnd === -1 ? len : lineEnd + 1;
            while (cursor < len) {
              let cLead = cursor;
              while (cLead < len && cLead - cursor < 3 && text[cLead] === ' ') {
                cLead += 1;
              }
              let cFence = cLead;
              while (cFence < len && text[cFence] === ch) cFence += 1;

              const nextNl = text.indexOf('\n', cFence);
              const tailEnd = nextNl === -1 ? len : nextNl;
              if (
                cFence - cLead >= fenceLen &&
                /^[ \t]*\r?$/.test(text.slice(cFence, tailEnd))
              ) {
                closeEnd = tailEnd;
                break;
              }
              if (nextNl === -1) break;
              cursor = nextNl + 1;
            }

            segments.push(text.slice(i, closeEnd));
            plainStart = closeEnd;
            i = closeEnd;
            continue;
          }
        }
      }
    }

    if (text[i] === '`' && (i === 0 || text[i - 1] !== '\\')) {
      let tickEnd = i;
      while (tickEnd < len && text[tickEnd] === '`') tickEnd += 1;
      const tickLen = tickEnd - i;
      const lineEnd = text.indexOf('\n', tickEnd);
      const limit = lineEnd === -1 ? len : lineEnd;

      let search = tickEnd;
      let matchEnd = -1;
      while (search < limit) {
        const nextTick = text.indexOf('`', search);
        if (nextTick === -1 || nextTick >= limit) break;
        let closeTickEnd = nextTick;
        while (closeTickEnd < limit && text[closeTickEnd] === '`') {
          closeTickEnd += 1;
        }
        if (closeTickEnd - nextTick === tickLen) {
          matchEnd = closeTickEnd;
          break;
        }
        search = closeTickEnd;
      }

      if (matchEnd !== -1) {
        segments.push(text.slice(plainStart, i));
        segments.push(text.slice(i, matchEnd));
        plainStart = matchEnd;
        i = matchEnd;
        continue;
      }

      i = tickEnd;
      continue;
    }

    i += 1;
  }

  segments.push(text.slice(plainStart));

  return segments;
};

const collectDefinedLinkRefs = (segments: readonly string[]): Set<number> => {
  const defined = new Set<number>();

  segments.forEach((segment, index) => {
    if (index % 2 === 1 || !segment.includes(']:')) return;
    for (const match of segment.matchAll(LINK_DEFINITION_RE)) {
      if (match[1]) defined.add(Number(match[1]));
    }
  });

  return defined;
};

const parseMarkerGroup = (group: string): number[] =>
  group.split(',').map((raw) => Number(raw.trim()));

const rewriteCodeSegments = (
  segments: readonly string[],
  definedRefs: ReadonlySet<number>,
  resolve: (numbers: readonly number[]) => readonly number[] | null
): string =>
  segments
    .map((segment, index) => {
      if (index % 2 === 1 || !segment.includes('[')) return segment;

      let out = '';
      let cursor = 0;

      for (const match of segment.matchAll(MARKER_RE)) {
        const matchStart = match.index ?? 0;
        const matchEnd = matchStart + match[0].length;
        const group = match[1];
        if (!group) continue;

        if (matchStart < cursor) continue;
        out += segment.slice(cursor, matchStart);

        const numbers = parseMarkerGroup(group);
        if (numbers.some((value) => definedRefs.has(value))) {
          out += match[0];
          cursor = matchEnd;
          continue;
        }

        const resolved = resolve(numbers);
        if (resolved === null) {
          out += match[0];
          cursor = matchEnd;
          continue;
        }

        if (resolved.length > 0) {
          out += [...new Set(resolved)].map((value) => `[${value}]`).join('');
          cursor = matchEnd;
          continue;
        }

        const next = segment.slice(matchEnd);
        const hasSpaceBefore = /[ \t]$/.test(out);
        const spaceRun = /^[ \t]+/.exec(next)?.[0].length ?? 0;
        const hasSpaceAfter = spaceRun > 0;
        const atLineStart = out.length === 0 || /(?:^|\n)[ \t]*$/.test(out);
        const afterSpaces = hasSpaceAfter ? next.slice(spaceRun) : next;

        if (
          hasSpaceBefore &&
          !LINE_PREFIX_ONLY_RE.test(out) &&
          AFTER_STRIP_TRIM_BEFORE_RE.test(afterSpaces)
        ) {
          out = out.replace(/[ \t]+$/, '');
          cursor = matchEnd + spaceRun;
        } else if (hasSpaceAfter && (hasSpaceBefore || atLineStart)) {
          cursor = matchEnd + spaceRun;
        } else {
          cursor = matchEnd;
        }
      }

      out += segment.slice(cursor);

      return out;
    })
    .join('');

/**
 * Strips bare inline `[n]` / `[n, m]` citation markers outside fenced code,
 * inline code, escaped brackets, Markdown links, and link reference definitions,
 * cleaning up orphaned horizontal spacing around removed brackets.
 */
export const stripCitationMarkers = (text: string): string => {
  if (!text.includes('[')) return text;

  const segments = splitCodeSegments(text);
  const definedRefs = collectDefinedLinkRefs(segments);

  return rewriteCodeSegments(segments, definedRefs, () => []);
};

const isSkippedEdit = (
  edit: EditorEditItem,
  skipBlockIds?: ReadonlySet<string>
): boolean =>
  Boolean(
    skipBlockIds?.has(edit.blockId) &&
    (edit.mode === 'replace' || edit.mode === undefined)
  );

const editPayloadText = (
  edit: EditorEditItem,
  skipBlockIds?: ReadonlySet<string>
): string | null => {
  if (isSkippedEdit(edit, skipBlockIds)) return null;
  if ('markdown' in edit) return edit.markdown;
  if ('newText' in edit) return edit.newText;

  return null;
};

const mapEditPayload = (
  edit: EditorEditItem,
  transform: (value: string) => string,
  skipBlockIds?: ReadonlySet<string>
): EditorEditItem => {
  if (isSkippedEdit(edit, skipBlockIds)) return edit;
  if ('markdown' in edit) {
    const next = transform(edit.markdown);

    return next === edit.markdown ? edit : { ...edit, markdown: next };
  }
  if ('newText' in edit) {
    const next = transform(edit.newText);

    return next === edit.newText ? edit : { ...edit, newText: next };
  }

  return edit;
};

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

/** Stateful grounded-citation registry returned by `createCitationSources`. */
export interface CitationSources {
  add(
    citation: GroundedCitation,
    options?: Readonly<{
      blocks?: readonly CitationSourceBlock[];
      grounded?: boolean;
    }>
  ): number;
  finalize(text: string): Readonly<{
    citations: GroundedCitation[];
    text: string;
  }>;
  finalize(
    text: string,
    options: FinalizeCitationsOptions
  ): Readonly<{
    citations: GroundedCitation[];
    edits: readonly EditorEditItem[];
    text: string;
  }>;
  ground(pageId: string): void;
  isGrounded(pageId: string): boolean;
  prompt(): string;
  /**
   * Grounds any tracked sources cited inside structured `edits` and strips bare
   * inline `[n]` citation markers from `markdown` / `newText` fields so direct
   * or cross-page writes never persist dead citation brackets into a page.
   */
  sanitizeEdits(
    edits: readonly EditorEditItem[],
    options?: SanitizeEditorEditsOptions
  ): readonly EditorEditItem[];
  values(): CitationSourceEntry[];
}

/**
 * Numbers every source the model sees, in first-seen order, so inline `[n]`
 * markers in a reply resolve to sanitized, deduplicated `citations`.
 */
export const createCitationSources = (): CitationSources => {
  const sources = new Map<string, MutableCitationSource>();

  const getByNumber = () =>
    new Map([...sources.values()].map((source) => [source.number, source]));

  const scanSegments = (
    segments: readonly string[],
    definedRefs: ReadonlySet<number>,
    byNumber: ReadonlyMap<number, MutableCitationSource>,
    onMatch: (source: MutableCitationSource, sentence: string) => void
  ) => {
    segments.forEach((segment, index) => {
      if (index % 2 === 1 || !segment.includes('[')) return;
      for (const sentence of segment.split(SENTENCE_RE)) {
        for (const match of sentence.matchAll(MARKER_RE)) {
          const group = match[1];
          if (!group) continue;
          const numbers = parseMarkerGroup(group);
          if (numbers.some((value) => definedRefs.has(value))) continue;
          for (const value of numbers) {
            const source = byNumber.get(value);
            if (source) onMatch(source, sentence);
          }
        }
      }
    });
  };

  function finalize(text: string): Readonly<{
    citations: GroundedCitation[];
    text: string;
  }>;
  function finalize(
    text: string,
    options: FinalizeCitationsOptions
  ): Readonly<{
    citations: GroundedCitation[];
    edits: readonly EditorEditItem[];
    text: string;
  }>;
  function finalize(
    text: string,
    options?: FinalizeCitationsOptions
  ): Readonly<{
    citations: GroundedCitation[];
    edits?: readonly EditorEditItem[];
    text: string;
  }> {
    const byNumber = getByNumber();
    const segments = splitCodeSegments(text);
    const definedRefs = collectDefinedLinkRefs(segments);
    const contextByNumber = new Map<number, string[]>();
    const order: MutableCitationSource[] = [];
    const ordered = new Set<number>();

    const recordMatch = (source: MutableCitationSource, sentence: string) => {
      contextByNumber.set(source.number, [
        ...(contextByNumber.get(source.number) ?? []),
        sentence,
      ]);
      if (!ordered.has(source.number)) {
        ordered.add(source.number);
        order.push(source);
      }
    };

    scanSegments(segments, definedRefs, byNumber, recordMatch);

    const inputEdits = options?.edits;
    const skipEditBlockIds = options?.skipEditBlockIds;

    if (inputEdits && inputEdits.length > 0) {
      for (const edit of inputEdits) {
        const payload = editPayloadText(edit, skipEditBlockIds);
        if (!payload || !payload.includes('[')) continue;
        const editSegments = splitCodeSegments(payload);
        const editDefinedRefs = collectDefinedLinkRefs(editSegments);
        scanSegments(editSegments, editDefinedRefs, byNumber, recordMatch);
      }
    }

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

    const remapKnown = (numbers: readonly number[]): number[] =>
      numbers
        .map((value) => renumbered.get(value))
        .filter((value): value is number => value !== undefined);

    const rewritten = rewriteCodeSegments(segments, definedRefs, remapKnown);

    if (!options) {
      return { citations, text: rewritten };
    }

    const editMode = options.editMode ?? 'strip';
    const sanitizedEdits = (inputEdits ?? []).map((edit) =>
      mapEditPayload(
        edit,
        (payload) => {
          if (!payload.includes('[')) return payload;
          const editSegments = splitCodeSegments(payload);
          const editDefinedRefs = collectDefinedLinkRefs(editSegments);

          return rewriteCodeSegments(
            editSegments,
            editDefinedRefs,
            editMode === 'remap' ? remapKnown : () => []
          );
        },
        skipEditBlockIds
      )
    );

    return { citations, edits: sanitizedEdits, text: rewritten };
  }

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

    finalize,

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

    sanitizeEdits(
      edits: readonly EditorEditItem[],
      options?: SanitizeEditorEditsOptions
    ): readonly EditorEditItem[] {
      if (edits.length === 0) return edits;

      const byNumber = getByNumber();
      const skipBlockIds = options?.skipBlockIds;

      return edits.map((edit) =>
        mapEditPayload(
          edit,
          (payload) => {
            if (!payload.includes('[')) return payload;
            const editSegments = splitCodeSegments(payload);
            const editDefinedRefs = collectDefinedLinkRefs(editSegments);

            scanSegments(editSegments, editDefinedRefs, byNumber, (source) => {
              source.grounded = true;
            });

            return rewriteCodeSegments(editSegments, editDefinedRefs, () => []);
          },
          skipBlockIds
        )
      );
    },

    values: (): CitationSourceEntry[] => [...sources.values()],
  };
};
