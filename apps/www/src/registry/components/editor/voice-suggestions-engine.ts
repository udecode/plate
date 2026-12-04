import {
  ElementApi,
  NodeApi,
  type Path,
  type Point,
  type Range,
  TextApi,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import {
  BaseBoardFramePlugin,
  BaseBoardNotePlugin,
  BaseBoardPlugin,
} from 'platejs/board';
import { CommentsPlugin } from 'platejs/comments/react';
import type { Editor } from 'platejs/react';
import type {
  DocId,
  WorkspaceBranch,
  WorkspaceBranchMergeResult,
} from 'platejs/workspace';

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

/** Live review state of a tracked suggestion linked to a voice note. */
export type VoiceSuggestionStatus = 'accepted' | 'pending' | 'rejected';

/** Tracked Plate suggestion created from a spoken clause. */
export type VoiceLinkedSuggestion = Readonly<{
  changeIds: readonly string[];
  groupId: string | null;
  id: string;
  kind: VoiceClauseAction['kind'];
  label: string;
  phraseEndWord: number;
  phraseStartWord: number;
  status: VoiceSuggestionStatus;
}>;

/** Pinned voice note with playable audio, synced word timings, and suggestions. */
export type VoiceNoteRecord = Readonly<{
  audioUrl: string | null;
  authorId: string;
  createdAt: string;
  durationMs: number;
  id: string;
  suggestions: readonly VoiceLinkedSuggestion[];
  target: VoiceTarget;
  threadId: string | null;
  transcript: string;
  waveform: readonly number[];
  words: readonly VoiceTranscriptWord[];
}>;

/** Pre-authored realistic voice take for zero-mic playback and filming. */
export type VoiceDemoTake = Readonly<{
  durationMs: number;
  id: string;
  label: string;
  summary: string;
  target: VoiceTarget;
  transcript: string;
}>;

/** Pre-authored spoken take that addresses several vault documents at once. */
export type VoiceCrossDocTake = Readonly<{
  durationMs: number;
  id: string;
  label: string;
  transcript: string;
}>;

/** Vault document a spoken instruction can address by file name. */
export type VoiceVaultFile = Readonly<{ id: DocId; name: string }>;

/** Spoken actions routed to one vault document. */
export type VoiceDocPlan = Readonly<{
  actions: readonly VoiceClauseAction[];
  docId: DocId;
}>;

/** Tracked edits staged in one document of a voice branch. */
export type VoiceBranchDoc = Readonly<{
  docId: DocId;
  labels: readonly string[];
}>;

/** Editor surface the block-level voice actions write through: live or staged. */
type VoiceDocEditor = Pick<Editor, 'plugin' | 'read' | 'update'>;

/** Result returned after lowering a recorded voice note into Plate suggestions. */
export type ApplyVoiceFeedbackResult = Readonly<{
  suggestions: readonly VoiceLinkedSuggestion[];
  threadId: string | null;
}>;

type BlockTextRun = Readonly<{
  end: number;
  path: Path;
  start: number;
  text: string;
}>;

type SpanMatch = Readonly<{
  end: number;
  matchedText: string;
  start: number;
}>;

type TranscriptClause = Readonly<{
  endWord: number;
  startWord: number;
  text: string;
}>;

const DEFAULT_WAVEFORM_BARS = 32;
const MIN_WORD_MS = 160;
const BOARD_NOTE_WIDTH = 162;
const BOARD_NOTE_HEIGHT = 76;
const BOARD_NOTE_GAP = 14;
const FLAG_NOTE = ' (flagged for review)';

const stripOuterQuotes = (value: string) =>
  value
    .trim()
    .replaceAll(/^[“"'`]+|[”"'`.,!?]+$/g, '')
    .trim();

const normalizeSearch = (value: string) =>
  value
    .toLowerCase()
    .replaceAll(/[“”"'`.,!?;:()[\]]/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();

/** Format milliseconds as `m:ss` for recorder and playback timers. */
export const formatVoiceDuration = (ms: number): string => {
  const safeSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(safeSeconds / 60);
  const seconds = safeSeconds % 60;

  return `${minutes}:${String(seconds).padStart(2, '0')}`;
};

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

/** Find the currently active word index for a playback timestamp in ms. */
export const activeWordIndexAt = (
  words: readonly VoiceTranscriptWord[],
  timeMs: number
): number => {
  if (words.length === 0 || timeMs < 0) return -1;

  for (const word of words) {
    if (timeMs >= word.startMs && timeMs <= word.endMs) {
      return word.index;
    }
  }

  const last = words.at(-1);

  if (last && timeMs > last.endMs) return last.index;

  return 0;
};

/**
 * Generate a deterministic speech-like waveform envelope from a transcript so
 * simulated takes and restored voice cards render organic audio bars.
 */
export const generateSpeechWaveform = (
  transcript: string,
  barCount = DEFAULT_WAVEFORM_BARS
): readonly number[] => {
  let seed = 2_166_136_261;

  for (let index = 0; index < transcript.length; index += 1) {
    seed ^= transcript.charCodeAt(index);
    seed = Math.imul(seed, 16_777_619);
  }

  const nextRand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;

    return ((seed >>> 0) % 1000) / 1000;
  };

  const bars: number[] = [];

  for (let index = 0; index < barCount; index += 1) {
    const progress = index / Math.max(1, barCount - 1);
    const phraseEnvelope = Math.sin(progress * Math.PI);
    const cadenceDip =
      index > 4 && index < barCount - 4 && index % 9 === 0 ? 0.32 : 1;
    const raw =
      (0.22 + 0.72 * nextRand()) * (0.45 + 0.55 * phraseEnvelope) * cadenceDip;

    bars.push(Number(Math.min(1, Math.max(0.14, raw)).toFixed(2)));
  }

  return bars;
};

/**
 * Normalize raw live RMS samples recorded during capture into a fixed-length
 * bar array suitable for the playback scrubber.
 */
export const resampleWaveform = (
  samples: readonly number[],
  barCount = DEFAULT_WAVEFORM_BARS
): readonly number[] => {
  if (samples.length === 0) {
    return Array.from({ length: barCount }, () => 0.25);
  }

  const bars: number[] = [];

  for (let index = 0; index < barCount; index += 1) {
    const start = Math.floor((index * samples.length) / barCount);
    const end = Math.max(
      start + 1,
      Math.floor(((index + 1) * samples.length) / barCount)
    );
    let peak = 0;

    for (
      let cursor = start;
      cursor < end && cursor < samples.length;
      cursor += 1
    ) {
      peak = Math.max(peak, samples[cursor]);
    }

    bars.push(Number(Math.min(1, Math.max(0.14, peak)).toFixed(2)));
  }

  return bars;
};

/**
 * Create a tiny valid PCM WAV data Blob matching the waveform envelope so demo
 * voice takes have real playable audio duration with gentle speech-cadence pulses.
 */
export const createSynthesizedVoiceBlob = (
  durationMs: number,
  waveform: readonly number[]
): Blob => {
  const sampleRate = 8000;
  const clampedMs = Math.min(15_000, Math.max(800, Math.round(durationMs)));
  const numSamples = Math.floor((sampleRate * clampedMs) / 1000);
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index += 1) {
      view.setUint8(offset + index, text.charCodeAt(index));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  // Write subtle, soft acoustic shimmer matching the waveform envelope so audio
  // playback advances smoothly without jarring tones.
  const bars = waveform.length > 0 ? waveform : [0.3];

  for (let sample = 0; sample < numSamples; sample += 1) {
    const progress = sample / Math.max(1, numSamples - 1);
    const barIndex = Math.min(
      bars.length - 1,
      Math.floor(progress * bars.length)
    );
    const envelope = bars[barIndex] * Math.sin(progress * Math.PI);
    const seconds = sample / sampleRate;
    const harmonic =
      0.65 * Math.sin(2 * Math.PI * 196 * seconds) +
      0.35 * Math.sin(2 * Math.PI * 294 * seconds);
    const amplitude = Math.round(harmonic * envelope * 420);

    view.setInt16(44 + sample * 2, amplitude, true);
  }

  return new Blob([buffer], { type: 'audio/wav' });
};

/** Split a spoken transcript into action clauses while preserving word indices. */
const splitTranscriptClauses = (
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

const parseClauseActions = (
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

const collectElementTextRuns = (
  node: unknown,
  basePath: Path
): readonly BlockTextRun[] => {
  const runs: BlockTextRun[] = [];
  let cursor = 0;

  const visit = (current: unknown, path: Path) => {
    if (TextApi.isText(current)) {
      const start = cursor;
      const end = start + current.text.length;

      runs.push({ end, path, start, text: current.text });
      cursor = end;
      return;
    }

    if (ElementApi.isElement(current)) {
      current.children.forEach((child, index) => {
        visit(child, [...path, index]);
      });
    }
  };

  visit(node, basePath);

  return runs;
};

const resolveOffsetToPoint = (
  runs: readonly BlockTextRun[],
  offset: number,
  edge: 'end' | 'start',
  root?: string
): Point | null => {
  if (runs.length === 0) return null;

  for (const run of runs) {
    const inside =
      edge === 'start'
        ? offset >= run.start && offset < run.end
        : offset > run.start && offset <= run.end;

    if (inside) {
      return {
        offset: offset - run.start,
        path: run.path,
        ...(root ? { root } : {}),
      };
    }
  }

  const last = runs.at(-1);

  if (!last) return null;

  return {
    offset: offset <= 0 ? 0 : last.text.length,
    path: offset <= 0 ? runs[0].path : last.path,
    ...(root ? { root } : {}),
  };
};

const expandDeleteWithSpace = (
  source: string,
  span: SpanMatch
): Readonly<{ end: number; start: number }> => {
  let { end, start } = span;

  if (end < source.length && source[end] === ' ') {
    end += 1;
  } else if (start > 0 && source[start - 1] === ' ') {
    start -= 1;
  }

  return { end, start };
};

const readChangeIds = (editor: VoiceDocEditor): Set<string> => {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return new Set();

  return new Set(
    authored.read.changes({ limit: 200 }).items.map((change) => change.id)
  );
};

const collectNewChanges = (
  editor: VoiceDocEditor,
  beforeIds: ReadonlySet<string>
): Readonly<{ changeIds: readonly string[]; groupId: string | null }> => {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return { changeIds: [], groupId: null };

  const created = authored.read
    .changes({ limit: 200 })
    .items.filter((change) => !beforeIds.has(change.id));
  const changeIds = created.map((change) => change.id);
  const groupId =
    changeIds.length > 0
      ? (authored.read.groupOf(changeIds[0])?.id ?? null)
      : null;

  return { changeIds, groupId };
};

const describeActionLabel = (action: VoiceClauseAction): string => {
  switch (action.kind) {
    case 'board-add-note': {
      return `Pin note “${action.text}”`;
    }
    case 'board-rename-frame': {
      return `Rename frame → “${action.nextName}”`;
    }
    case 'delete': {
      return `Delete “${action.find}”`;
    }
    case 'flag': {
      return `Flag “${action.find}”`;
    }
    case 'format': {
      return `${action.mark === 'bold' ? 'Bold' : 'Italicize'} “${action.find}”`;
    }
    case 'insert': {
      return `Add “${action.text}”`;
    }
    case 'replace': {
      return `“${action.find}” → “${action.replacement}”`;
    }
    case 'set-value': {
      return `${action.subject} → ${action.value}`;
    }
    default: {
      const unreachable: never = action;

      return String(unreachable);
    }
  }
};

const NUMBER_TOKEN = /\d+(?:[.,]\d+)?%?/g;

// Spoken targets such as "tighten the SLA to 99.95%" name a subject, not the
// exact text, so pick the number token closest to the subject mention.
const findValueSpan = (
  source: string,
  subject: string,
  value: string
): SpanMatch | null => {
  const wantsPercent = value.endsWith('%');
  const subjectIndex = source.toLowerCase().indexOf(subject.toLowerCase());
  let best: SpanMatch | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const match of source.matchAll(NUMBER_TOKEN)) {
    if (match.index === undefined) continue;
    if (match[0].endsWith('%') !== wantsPercent) continue;

    const distance =
      subjectIndex === -1 ? match.index : Math.abs(match.index - subjectIndex);

    if (distance < bestDistance) {
      bestDistance = distance;
      best = {
        end: match.index + match[0].length,
        matchedText: match[0],
        start: match.index,
      };
    }
  }

  return best;
};

/**
 * Apply one parsed text action to a block as a tracked `AuthoredPlugin`
 * proposal. Works on live editors and on `WorkspaceBranch` staged docs.
 */
const applyBlockVoiceAction = (
  editor: VoiceDocEditor,
  blockId: string,
  action: VoiceClauseAction
): boolean => {
  let applied = false;

  editor.update((tx) => {
    const entry = tx.nodes.byId(blockId);

    if (!entry || !ElementApi.isElement(entry.node)) return;

    const runs = collectElementTextRuns(entry.node, entry.path);
    const fullText = runs.map((run) => run.text).join('');

    const replaceSpan = (span: SpanMatch, replacement: string) => {
      const start = resolveOffsetToPoint(runs, span.start, 'start');
      const end = resolveOffsetToPoint(runs, span.end, 'end');

      if (!start || !end) return;

      tx.plugin(AuthoredPlugin).propose({ data: { reason: action.reason } });
      tx.text.delete({ at: { anchor: start, focus: end } });

      const updated = tx.nodes.byId(blockId);

      if (!updated || !ElementApi.isElement(updated.node)) return;

      const nextRuns = collectElementTextRuns(updated.node, updated.path);
      const insertAt = resolveOffsetToPoint(nextRuns, span.start, 'start');

      if (!insertAt) return;

      tx.text.insert(replacement, { at: insertAt });
      applied = true;
    };

    if (action.kind === 'replace') {
      const span = findSpokenSpanInText(fullText, action.find);

      if (span) replaceSpan(span, action.replacement);
      return;
    }

    if (action.kind === 'set-value') {
      const span = findValueSpan(fullText, action.subject, action.value);

      if (span && span.matchedText !== action.value) {
        replaceSpan(span, action.value);
      }
      return;
    }

    if (action.kind === 'delete') {
      const span = findSpokenSpanInText(fullText, action.find);

      if (!span) return;

      const expanded = expandDeleteWithSpace(fullText, span);
      const start = resolveOffsetToPoint(runs, expanded.start, 'start');
      const end = resolveOffsetToPoint(runs, expanded.end, 'end');

      if (!start || !end) return;

      tx.plugin(AuthoredPlugin).propose({ data: { reason: action.reason } });
      tx.text.delete({ at: { anchor: start, focus: end } });
      applied = true;
      return;
    }

    if (action.kind === 'format' || action.kind === 'flag') {
      const span = findSpokenSpanInText(fullText, action.find);

      if (!span) return;

      const start = resolveOffsetToPoint(runs, span.start, 'start');
      const end = resolveOffsetToPoint(runs, span.end, 'end');

      if (!start || !end) return;

      tx.plugin(AuthoredPlugin).propose({ data: { reason: action.reason } });
      tx.nodes.set(
        action.kind === 'format' && action.mark === 'italic'
          ? { italic: true }
          : { bold: true },
        {
          at: { anchor: start, focus: end },
          match: TextApi.isText,
          split: true,
        }
      );
      applied = true;

      if (action.kind === 'flag') {
        const updated = tx.nodes.byId(blockId);

        if (!updated || !ElementApi.isElement(updated.node)) return;

        const nextRuns = collectElementTextRuns(updated.node, updated.path);
        const insertAt = resolveOffsetToPoint(nextRuns, span.end, 'start');

        if (insertAt) tx.text.insert(FLAG_NOTE, { at: insertAt });
      }
      return;
    }

    if (action.kind === 'insert') {
      const offset = action.position === 'start' ? 0 : fullText.length;
      const insertAt = resolveOffsetToPoint(
        runs,
        offset,
        action.position === 'start' ? 'start' : 'end'
      );

      if (!insertAt) return;

      const prefix =
        action.position === 'end' &&
        fullText.length > 0 &&
        !/\s$/.test(fullText)
          ? ' '
          : '';
      const suffix =
        action.position === 'start' &&
        fullText.length > 0 &&
        !/^\s/.test(fullText)
          ? ' '
          : '';

      tx.plugin(AuthoredPlugin).propose({ data: { reason: action.reason } });
      tx.text.insert(`${prefix}${action.text}${suffix}`, { at: insertAt });
      applied = true;
    }
  });

  return applied;
};

const escapeRegExp = (value: string) =>
  value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

// Matches "in launch-spec", "on the q4 pricing doc" or a bare "launch-spec.md".
const docMentionPattern = (name: string) => {
  const stem = name
    .replace(/\.md$/i, '')
    .split(/[-_\s]+/)
    .map(escapeRegExp)
    .join(String.raw`[-_\s]?`);

  return new RegExp(
    String.raw`(?:\s*\b(?:in|on|inside|for)\s+(?:the\s+)?)?\b${stem}(?:\.md)?\b(?:\s+(?:doc|file))?`,
    'i'
  );
};

/**
 * Route each spoken clause to the vault document it names. A clause without a
 * file name stays on the last named document, so "...in launch-spec and cut
 * X" keeps both clauses on `launch-spec.md`.
 */
export const planCrossDocVoiceEdits = (
  transcript: string,
  files: readonly VoiceVaultFile[],
  words: readonly VoiceTranscriptWord[] = buildWordTimings(transcript)
): readonly VoiceDocPlan[] => {
  const byDoc = new Map<DocId, VoiceClauseAction[]>();
  let current: DocId | null = null;

  for (const clause of splitTranscriptClauses(words)) {
    let { text } = clause;

    for (const file of files) {
      const pattern = docMentionPattern(file.name);

      if (pattern.test(text)) {
        current = file.id;
        text = text.replace(pattern, '').trim();
        break;
      }
    }

    if (!current) continue;

    const actions = parseClauseActions([{ ...clause, text }], 'block');
    byDoc.set(current, [...(byDoc.get(current) ?? []), ...actions]);
  }

  return [...byDoc]
    .filter(([, actions]) => actions.length > 0)
    .map(([docId, actions]) => ({ actions, docId }));
};

const findActionBlockId = (
  editor: VoiceDocEditor,
  action: VoiceClauseAction
): string | null => {
  for (const node of editor.read.value().children) {
    if (!ElementApi.isElement(node) || typeof node.id !== 'string') continue;

    const text = NodeApi.string(node);
    const found =
      action.kind === 'set-value'
        ? text.toLowerCase().includes(action.subject.toLowerCase()) &&
          findValueSpan(text, action.subject, action.value) !== null
        : 'find' in action && findSpokenSpanInText(text, action.find) !== null;

    if (found) return node.id;
  }

  return null;
};

/**
 * Stage every planned action as tracked proposals inside `branch.doc(id)`.
 * Live documents stay untouched until `mergeVoiceBranch`. Returns only the
 * documents that `branch.diff()` reports as modified.
 */
export const stageVoiceBranch = (
  branch: WorkspaceBranch<Editor>,
  plans: readonly VoiceDocPlan[]
): readonly VoiceBranchDoc[] => {
  const staged = plans.map(({ actions, docId }) => {
    const doc = branch.doc(docId);
    const labels = actions.flatMap((action) => {
      const blockId = findActionBlockId(doc, action);

      return blockId && applyBlockVoiceAction(doc, blockId, action)
        ? [describeActionLabel(action)]
        : [];
    });

    return { docId, labels };
  });
  const { modified } = branch.diff();

  return staged.filter((doc) => modified.has(doc.docId));
};

/**
 * Accept the staged proposals inside each branch doc, then commit the whole
 * cohort into the live workspace with one atomic `branch.merge()`.
 */
export const mergeVoiceBranch = (
  branch: WorkspaceBranch<Editor>,
  docIds: readonly DocId[]
): WorkspaceBranchMergeResult => {
  for (const docId of docIds) {
    const doc = branch.doc(docId);
    const changes = doc
      .plugin(AuthoredPlugin)
      .read.changes({ limit: 200 }).items;

    if (changes.length > 0) {
      doc.update.result((tx) =>
        tx.plugin(AuthoredPlugin).decide([{ action: 'accept', changes }])
      );
    }
  }

  return branch.merge();
};

/** Inspect the document for every block and embedded board frame that can hold a voice pin. */
export const readVoiceTargets = (editor: Editor): readonly VoiceTarget[] => {
  const targets: VoiceTarget[] = [];
  const doc = editor.read.value();
  const boardPlugin = editor.plugin(BaseBoardPlugin);
  let paragraphCount = 0;

  doc.children.forEach((node, index) => {
    if (!ElementApi.isElement(node)) return;

    const id = typeof node.id === 'string' ? node.id : null;

    if (node.type === 'board' && id && boardPlugin.installed) {
      const boardKey = editor.key([index]);

      if (!boardKey) return;

      const shapes = boardPlugin.read.shapes(boardKey);

      for (const shape of shapes) {
        if (shape.kind !== 'frame') continue;

        const frameNode = editor.read.nodes.get(shape.key)?.[0];
        const frameName =
          ElementApi.isElement(frameNode) &&
          typeof frameNode.name === 'string' &&
          frameNode.name.trim()
            ? frameNode.name.trim()
            : 'Board Frame';

        targets.push({
          boardId: id,
          frameId: shape.id,
          kind: 'board-frame',
          label: `Frame · ${frameName}`,
          preview: frameName,
        });
      }

      return;
    }

    if (!id) return;

    const text = NodeApi.string(node).trim();

    if (!text) return;

    if (node.type === 'heading') {
      targets.push({
        blockId: id,
        kind: 'block',
        label: 'Title',
        preview: text.slice(0, 44),
      });
      return;
    }

    paragraphCount += 1;
    targets.push({
      blockId: id,
      kind: 'block',
      label: `Paragraph ${paragraphCount}`,
      preview: text.slice(0, 48),
    });
  });

  return targets;
};

/**
 * Apply parsed spoken feedback against the pinned block or board frame as real
 * `AuthoredPlugin` tracked suggestions and link a `CommentsPlugin` thread.
 */
export const applyVoiceFeedbackToEditor = async (
  editor: Editor,
  target: VoiceTarget,
  transcript: string,
  words: readonly VoiceTranscriptWord[],
  meta: Readonly<{
    durationMs: number;
    noteId: string;
    waveform: readonly number[];
  }>
): Promise<ApplyVoiceFeedbackResult> => {
  const actions = parseSpokenFeedback(transcript, target, words);
  const linked: VoiceLinkedSuggestion[] = [];

  for (let actionIndex = 0; actionIndex < actions.length; actionIndex += 1) {
    const action = actions[actionIndex];
    const beforeIds = readChangeIds(editor);
    let applied = false;

    if (target.kind === 'block') {
      applied = applyBlockVoiceAction(editor, target.blockId, action);
    } else if (target.kind === 'board-frame') {
      editor.update((tx) => {
        const boardEntry = tx.nodes.byId(target.boardId);

        if (!boardEntry || !ElementApi.isElement(boardEntry.node)) return;

        const boardKey = tx.key(boardEntry.path);

        if (!boardKey) return;

        const board = tx.plugin(BaseBoardPlugin);
        const frameShape = board.shape(target.frameId);

        if (!frameShape) return;

        if (action.kind === 'board-add-note') {
          const frameNode = editor.read.nodes.get(frameShape.key)?.[0];
          const frameOriginX =
            ElementApi.isElement(frameNode) &&
            typeof frameNode.place === 'object' &&
            frameNode.place !== null &&
            'x' in frameNode.place &&
            typeof frameNode.place.x === 'number'
              ? frameNode.place.x
              : 24;
          const frameOriginY =
            ElementApi.isElement(frameNode) &&
            typeof frameNode.place === 'object' &&
            frameNode.place !== null &&
            'y' in frameNode.place &&
            typeof frameNode.place.y === 'number'
              ? frameNode.place.y
              : 24;

          const existingInFrame = board
            .shapes(boardKey)
            .filter(
              (shape) =>
                shape.kind === 'shape' && shape.frame === target.frameId
            );
          const col = existingInFrame.length % 3;
          const row = Math.floor(existingInFrame.length / 3);
          const x =
            frameOriginX + 16 + col * (BOARD_NOTE_WIDTH + BOARD_NOTE_GAP);
          const y =
            frameOriginY + 32 + row * (BOARD_NOTE_HEIGHT + BOARD_NOTE_GAP);

          tx.plugin(AuthoredPlugin).propose({
            data: { reason: action.reason },
          });
          tx.plugin(BaseBoardNotePlugin).insert(
            {
              children: [
                { children: [{ text: action.text }], type: 'paragraph' },
              ],
              fill: action.fill,
              frame: target.frameId,
              height: BOARD_NOTE_HEIGHT,
              width: BOARD_NOTE_WIDTH,
              x,
              y,
            },
            { board: boardKey }
          );
          applied = true;
          return;
        }

        if (action.kind === 'board-rename-frame') {
          tx.plugin(AuthoredPlugin).propose({
            data: { reason: action.reason },
          });
          tx.nodes.set(
            { name: action.nextName },
            {
              at: frameShape.key,
              match: (node) =>
                ElementApi.isElement(node) &&
                node.type === editor.plugin(BaseBoardFramePlugin).schema.type,
            }
          );
          applied = true;
          return;
        }

        if (action.kind === 'replace' || action.kind === 'delete') {
          const boardRoot =
            typeof boardEntry.node.childRoots === 'object' &&
            boardEntry.node.childRoots !== null &&
            'shapes' in boardEntry.node.childRoots &&
            typeof boardEntry.node.childRoots.shapes === 'string'
              ? boardEntry.node.childRoots.shapes
              : undefined;

          if (!boardRoot) return;

          const memberNotes = board
            .shapes(boardKey)
            .filter(
              (shape) =>
                shape.kind === 'shape' &&
                shape.node.type === 'boardNote' &&
                shape.frame === target.frameId
            );

          for (const noteShape of memberNotes) {
            const noteEntry = editor.read.nodes.get(noteShape.key);

            if (!noteEntry || !ElementApi.isElement(noteEntry[0])) continue;

            const runs = collectElementTextRuns(noteEntry[0], noteEntry[1]);
            const noteText = runs.map((run) => run.text).join('');
            const span = findSpokenSpanInText(noteText, action.find);

            if (!span) continue;

            const bounds =
              action.kind === 'delete'
                ? expandDeleteWithSpace(noteText, span)
                : { end: span.end, start: span.start };
            const start = resolveOffsetToPoint(
              runs,
              bounds.start,
              'start',
              boardRoot
            );
            const end = resolveOffsetToPoint(
              runs,
              bounds.end,
              'end',
              boardRoot
            );

            if (!start || !end) continue;

            tx.plugin(AuthoredPlugin).propose({
              data: { reason: action.reason },
            });
            tx.text.delete({ at: { anchor: start, focus: end } });

            if (action.kind === 'replace') {
              const latestNote = tx.nodes.get(noteShape.key);

              if (latestNote && ElementApi.isElement(latestNote[0])) {
                const nextRuns = collectElementTextRuns(
                  latestNote[0],
                  latestNote[1]
                );
                const insertAt = resolveOffsetToPoint(
                  nextRuns,
                  bounds.start,
                  'start',
                  boardRoot
                );

                if (insertAt) {
                  tx.text.insert(action.replacement, { at: insertAt });
                }
              }
            }

            applied = true;
            break;
          }
        }
      });
    }

    if (!applied) continue;

    const { changeIds, groupId } = collectNewChanges(editor, beforeIds);

    if (changeIds.length === 0) continue;

    linked.push({
      changeIds,
      groupId,
      id: `${meta.noteId}-s-${actionIndex}`,
      kind: action.kind,
      label: describeActionLabel(action),
      phraseEndWord: action.phraseEndWord,
      phraseStartWord: action.phraseStartWord,
      status: 'pending',
    });
  }

  let threadId: string | null = null;
  const commentsPortal = editor.plugin(CommentsPlugin);

  if (commentsPortal.installed) {
    const firstChangeId = linked[0]?.changeIds[0] ?? null;
    const threadData = {
      durationMs: meta.durationMs,
      kind: 'note',
      targetKind: target.kind,
      targetLabel: target.label,
      voiceNoteId: meta.noteId,
      waveform: [...meta.waveform],
    };

    if (firstChangeId) {
      const created = await commentsPortal.api.createThread({
        body: [
          {
            children: [{ text: `Voice note: "${transcript.trim()}"` }],
            type: 'paragraph',
          },
        ],
        data: threadData,
        excerpt: target.preview,
        history: 'skip',
        target: { id: firstChangeId, type: 'change' },
      });

      if (created.status === 'applied') {
        threadId = created.value;
      }
    } else if (target.kind === 'block') {
      const range = resolveBlockExcerptRange(editor, target.blockId);

      if (range) {
        const created = await commentsPortal.api.createThread({
          body: [
            {
              children: [{ text: `Voice note: "${transcript.trim()}"` }],
              type: 'paragraph',
            },
          ],
          data: threadData,
          excerpt: editor.read.text.string(range),
          history: 'skip',
          target: { range, type: 'range' },
        });

        if (created.status === 'applied') {
          threadId = created.value;
        }
      }
    }
  }

  return { suggestions: linked, threadId };
};

const resolveBlockExcerptRange = (
  editor: Editor,
  blockId: string
): Range | null => {
  const entry = editor.read.nodes.byId(blockId);

  if (!entry || !ElementApi.isElement(entry.node)) return null;

  const runs = collectElementTextRuns(entry.node, entry.path);
  const fullText = runs.map((run) => run.text).join('');

  if (!fullText.trim()) return null;

  const sliceEnd = Math.min(fullText.length, 48);
  const start = resolveOffsetToPoint(runs, 0, 'start');
  const end = resolveOffsetToPoint(runs, sliceEnd, 'end');

  if (!start || !end) return null;

  return { anchor: start, focus: end };
};

/** Accept or reject the tracked `AuthoredPlugin` changes linked to a voice suggestion. */
export const decideVoiceSuggestion = (
  editor: Editor,
  changeIds: readonly string[],
  action: 'accept' | 'reject'
): boolean => {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return false;

  const pendingChanges = changeIds.flatMap((id) => {
    const change = authored.read.change(id);

    return change ? [change] : [];
  });

  if (pendingChanges.length === 0) return false;

  const outcome = editor.update.result((tx) =>
    tx.plugin(AuthoredPlugin).decide([{ action, changes: pendingChanges }])
  );

  return (
    outcome.status !== 'refused' &&
    (outcome.value.status === 'applied' || outcome.value.status === 'unchanged')
  );
};

/** Check whether any linked `AuthoredPlugin` changes for a voice suggestion are still pending. */
export const hasPendingVoiceChanges = (
  editor: Editor,
  changeIds: readonly string[]
): boolean => {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return false;

  return changeIds.some((id) => authored.read.change(id) !== null);
};
