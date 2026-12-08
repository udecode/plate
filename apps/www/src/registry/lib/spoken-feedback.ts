/** Document block or embedded board frame that a voice note can pin to. */
export type VoiceTarget =
  | Readonly<{
      blockId: string;
      kind: 'block';
      label: string;
      preview: string;
    }>
  | Readonly<{
      boardId: string;
      frameId: string;
      kind: 'board-frame';
      label: string;
      preview: string;
    }>;

/** Single spoken word with playback timing in milliseconds. */
export type VoiceTranscriptWord = Readonly<{
  endMs: number;
  index: number;
  startMs: number;
  text: string;
}>;

/** Supported colors for board sticky notes created from spoken feedback. */
export type VoiceBoardNoteFill = 'blue' | 'green' | 'red' | 'violet' | 'yellow';

/** Parsed editorial instruction extracted from one clause of spoken feedback. */
export type VoiceClauseAction =
  | Readonly<{
      find: string;
      kind: 'replace';
      phraseEndWord: number;
      phraseStartWord: number;
      reason: string;
      replacement: string;
    }>
  | Readonly<{
      find: string;
      kind: 'delete';
      phraseEndWord: number;
      phraseStartWord: number;
      reason: string;
    }>
  | Readonly<{
      find: string;
      kind: 'format';
      mark: 'bold' | 'italic';
      phraseEndWord: number;
      phraseStartWord: number;
      reason: string;
    }>
  | Readonly<{
      kind: 'insert';
      phraseEndWord: number;
      phraseStartWord: number;
      position: 'end' | 'start';
      reason: string;
      text: string;
    }>
  | Readonly<{
      find: string;
      kind: 'flag';
      phraseEndWord: number;
      phraseStartWord: number;
      reason: string;
    }>
  | Readonly<{
      kind: 'set-value';
      phraseEndWord: number;
      phraseStartWord: number;
      reason: string;
      subject: string;
      value: string;
    }>
  | Readonly<{
      fill: VoiceBoardNoteFill;
      kind: 'board-add-note';
      phraseEndWord: number;
      phraseStartWord: number;
      reason: string;
      text: string;
    }>
  | Readonly<{
      kind: 'board-rename-frame';
      nextName: string;
      phraseEndWord: number;
      phraseStartWord: number;
      reason: string;
    }>;

export type SpanMatch = Readonly<{
  end: number;
  matchedText: string;
  start: number;
}>;

type TranscriptClause = Readonly<{
  endWord: number;
  startWord: number;
  text: string;
}>;

const MIN_WORD_MS = 160;

export const stripOuterQuotes = (value: string) =>
  value
    .trim()
    .replaceAll(/^[“"'`]+|[”"'`.,!?]+$/g, '')
    .trim();

export const normalizeSearch = (value: string) =>
  value
    .toLowerCase()
    .replaceAll(/[“”"'`.,!?;:()[\]]/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();

/**
 * Distribute word timestamps across `totalDurationMs` weighted by syllable
 * length and punctuation pauses so karaoke playback tracks natural speech.
 */
export const buildWordTimings = (
  transcript: string,
  totalDurationMs?: number
): readonly VoiceTranscriptWord[] => {
  const tokens = transcript
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0);

  if (tokens.length === 0) return [];

  const weights = tokens.map((token) => {
    const letters = token.replaceAll(/[^a-zA-Z0-9]/g, '').length;
    const pause = /[.!?]$/.test(token) ? 3.2 : /[,;:]$/.test(token) ? 1.8 : 0;

    return Math.max(2, letters) + pause;
  });
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const naturalDuration = Math.max(
    tokens.length * MIN_WORD_MS,
    Math.round(totalWeight * 58)
  );
  const targetMs =
    totalDurationMs && totalDurationMs > 0 ? totalDurationMs : naturalDuration;

  let cursor = 0;

  return tokens.map((text, index) => {
    const startMs = Math.round(cursor);
    const slice = (weights[index] / totalWeight) * targetMs;
    cursor += slice;
    const endMs =
      index === tokens.length - 1
        ? Math.max(startMs + 80, Math.round(targetMs))
        : Math.max(startMs + 60, Math.round(cursor));

    return { endMs, index, startMs, text };
  });
};

export const splitTranscriptClauses = (
  words: readonly VoiceTranscriptWord[]
): readonly TranscriptClause[] => {
  if (words.length === 0) return [];

  const clauses: TranscriptClause[] = [];
  let start = 0;

  const isCommandLead = (word: string) =>
    /^(?:add|append|bold|bump|change|cut|delete|drop|emphasize|flag|highlight|insert|italicize|lower|pin|raise|remove|rename|replace|set|swap|tighten|turn)$/i.test(
      word.replaceAll(/[^a-zA-Z]/g, '')
    );

  const flush = (endInclusive: number) => {
    if (endInclusive < start) return;
    const text = words
      .slice(start, endInclusive + 1)
      .map((word) => word.text)
      .join(' ')
      .trim();

    if (text) {
      clauses.push({ endWord: endInclusive, startWord: start, text });
    }
  };

  for (let index = 0; index < words.length; index += 1) {
    const current = words[index].text;
    const next = words[index + 1]?.text ?? '';
    const cleaned = current.toLowerCase().replaceAll(/[^a-z]/g, '');

    if (/[.;!?]$/.test(current)) {
      flush(index);
      start = index + 1;
      continue;
    }

    if (
      (cleaned === 'and' || cleaned === 'then' || cleaned === 'also') &&
      index > start &&
      isCommandLead(next)
    ) {
      flush(index - 1);
      start = index + 1;
    }
  }

  flush(words.length - 1);

  return clauses;
};

const parseNoteFill = (raw: string | undefined): VoiceBoardNoteFill => {
  const lower = raw?.toLowerCase() ?? '';

  if (
    lower === 'blue' ||
    lower === 'green' ||
    lower === 'red' ||
    lower === 'violet'
  ) {
    return lower;
  }

  return 'yellow';
};

/**
 * Find the best character span `[start, end)` in `source` matching a spoken
 * `query`, tolerating punctuation and casing differences.
 */
export const findSpokenSpanInText = (
  source: string,
  query: string
): SpanMatch | null => {
  const cleanQuery = stripOuterQuotes(query);

  if (!cleanQuery || !source) return null;

  const exactIndex = source.toLowerCase().indexOf(cleanQuery.toLowerCase());

  if (exactIndex !== -1) {
    return {
      end: exactIndex + cleanQuery.length,
      matchedText: source.slice(exactIndex, exactIndex + cleanQuery.length),
      start: exactIndex,
    };
  }

  const normalizedQuery = normalizeSearch(cleanQuery);

  if (!normalizedQuery) return null;

  const queryTokens = normalizedQuery.split(' ');
  const sourceWords: Array<
    Readonly<{ end: number; lower: string; start: number }>
  > = [];
  const wordRegex = /[a-zA-Z0-9'-]+/g;

  for (const match of source.matchAll(wordRegex)) {
    if (match.index === undefined) continue;
    sourceWords.push({
      end: match.index + match[0].length,
      lower: match[0].toLowerCase(),
      start: match.index,
    });
  }

  for (
    let index = 0;
    index + queryTokens.length <= sourceWords.length;
    index += 1
  ) {
    let allMatch = true;

    for (let offset = 0; offset < queryTokens.length; offset += 1) {
      if (sourceWords[index + offset].lower !== queryTokens[offset]) {
        allMatch = false;
        break;
      }
    }

    if (allMatch) {
      const { start } = sourceWords[index];
      const { end } = sourceWords[index + queryTokens.length - 1];

      return { end, matchedText: source.slice(start, end), start };
    }
  }

  return null;
};

/**
 * Parse natural spoken editorial commands into structured Plate actions with
 * word ranges linked back to the transcript.
 */
export const parseSpokenFeedback = (
  transcript: string,
  target: VoiceTarget,
  words: readonly VoiceTranscriptWord[] = buildWordTimings(transcript)
): readonly VoiceClauseAction[] =>
  parseClauseActions(splitTranscriptClauses(words), target.kind);

export const parseClauseActions = (
  clauses: readonly TranscriptClause[],
  targetKind: VoiceTarget['kind']
): readonly VoiceClauseAction[] => {
  const actions: VoiceClauseAction[] = [];

  for (const clause of clauses) {
    const clean = clause.text.replaceAll(/[.!?]+$/g, '').trim();

    if (!clean) continue;

    if (targetKind === 'board-frame') {
      const addNoteMatch = clean.match(
        /^(?:please\s+)?(?:add|pin|create|drop)\s+(?:a\s+)?(?:(yellow|blue|green|violet|red)\s+)?(?:sticky\s+)?note(?:\s+(?:to|on|in)\s+[^:]+?)?(?:\s+saying|\s+with|\s*:\s*)\s+(.+)$/i
      );

      if (addNoteMatch) {
        const noteText = stripOuterQuotes(addNoteMatch[2]);

        if (noteText) {
          actions.push({
            fill: parseNoteFill(addNoteMatch[1]),
            kind: 'board-add-note',
            phraseEndWord: clause.endWord,
            phraseStartWord: clause.startWord,
            reason: `Voice note: "${clean}"`,
            text: noteText,
          });
          continue;
        }
      }

      const renameMatch = clean.match(
        /^(?:please\s+)?rename\s+(?:the\s+frame|this\s+frame|frame|.+?)\s+to\s+(.+)$/i
      );

      if (renameMatch) {
        const nextName = stripOuterQuotes(renameMatch[1]);

        if (nextName) {
          actions.push({
            kind: 'board-rename-frame',
            nextName,
            phraseEndWord: clause.endWord,
            phraseStartWord: clause.startWord,
            reason: `Voice note: "${clean}"`,
          });
          continue;
        }
      }
    }

    const replaceMatch = clean.match(
      /^(?:please\s+)?(?:change|replace|swap|turn)\s+(.+?)\s+(?:to|with|into)\s+(.+)$/i
    );

    if (replaceMatch) {
      const find = stripOuterQuotes(replaceMatch[1]);
      const replacement = stripOuterQuotes(replaceMatch[2]);

      if (find && replacement) {
        actions.push({
          find,
          kind: 'replace',
          phraseEndWord: clause.endWord,
          phraseStartWord: clause.startWord,
          reason: `Voice note: "${clean}"`,
          replacement,
        });
        continue;
      }
    }

    const setValueMatch = clean.match(
      /^(?:please\s+)?(?:tighten|raise|lower|bump|set)\s+(?:the\s+)?(.+?)\s+to\s+(\S*\d\S*)$/i
    );

    if (setValueMatch) {
      actions.push({
        kind: 'set-value',
        phraseEndWord: clause.endWord,
        phraseStartWord: clause.startWord,
        reason: `Voice note: "${clean}"`,
        subject: stripOuterQuotes(setValueMatch[1]),
        value: stripOuterQuotes(setValueMatch[2]),
      });
      continue;
    }

    const flagMatch = clean.match(/^(?:please\s+)?flag\s+(?:the\s+)?(.+)$/i);

    if (flagMatch) {
      const find = stripOuterQuotes(flagMatch[1]);

      if (find) {
        actions.push({
          find,
          kind: 'flag',
          phraseEndWord: clause.endWord,
          phraseStartWord: clause.startWord,
          reason: `Voice note: "${clean}"`,
        });
        continue;
      }
    }

    const deleteMatch = clean.match(
      /^(?:please\s+)?(?:cut|delete|remove|drop)\s+(?:the\s+(?:word|words|phrase)\s+)?(.+)$/i
    );

    if (deleteMatch) {
      const find = stripOuterQuotes(deleteMatch[1]);

      if (find) {
        actions.push({
          find,
          kind: 'delete',
          phraseEndWord: clause.endWord,
          phraseStartWord: clause.startWord,
          reason: `Voice note: "${clean}"`,
        });
        continue;
      }
    }

    const boldMatch = clean.match(
      /^(?:please\s+)?(?:bold|highlight|emphasize)\s+(?:the\s+(?:word|words|phrase)\s+)?(.+)$/i
    );

    if (boldMatch) {
      const find = stripOuterQuotes(boldMatch[1]);

      if (find) {
        actions.push({
          find,
          kind: 'format',
          mark: 'bold',
          phraseEndWord: clause.endWord,
          phraseStartWord: clause.startWord,
          reason: `Voice note: "${clean}"`,
        });
        continue;
      }
    }

    const italicMatch = clean.match(
      /^(?:please\s+)?italicize\s+(?:the\s+(?:word|words|phrase)\s+)?(.+)$/i
    );

    if (italicMatch) {
      const find = stripOuterQuotes(italicMatch[1]);

      if (find) {
        actions.push({
          find,
          kind: 'format',
          mark: 'italic',
          phraseEndWord: clause.endWord,
          phraseStartWord: clause.startWord,
          reason: `Voice note: "${clean}"`,
        });
        continue;
      }
    }

    const appendMatch = clean.match(
      /^(?:please\s+)?(?:add|append|insert)\s+(.+?)(?:\s+at\s+the\s+(end|start|beginning))?$/i
    );

    if (appendMatch) {
      const text = stripOuterQuotes(appendMatch[1]);
      const position =
        appendMatch[2]?.toLowerCase() === 'start' ||
        appendMatch[2]?.toLowerCase() === 'beginning'
          ? 'start'
          : 'end';

      if (text) {
        actions.push({
          kind: 'insert',
          phraseEndWord: clause.endWord,
          phraseStartWord: clause.startWord,
          position,
          reason: `Voice note: "${clean}"`,
          text,
        });
      }
    }
  }

  return actions;
};
