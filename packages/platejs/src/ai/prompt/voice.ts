/** Vocabulary term correction matched by edit distance during voice transcript cleanup. */
export type SpeechCorrection = Readonly<{
  distance: number;
  from: string;
  to: string;
}>;

/** Context input passed to `buildVoiceCleanupPrompt`. */
export type VoiceCleanupPromptInput = Readonly<{
  composerAfter?: string;
  composerBefore?: string;
  composerSelection?: string;
  correctionCue?: string;
  instructions?: string;
  transcript: string;
}>;

const DEFAULT_SPEECH_MAX_TERMS = 100;
const DEFAULT_SPEECH_THRESHOLD = 0.18;

const soundex = (word: string): string => {
  const clean = word.toUpperCase().replace(/[^A-Z]/g, '');

  if (clean.length === 0) return '';

  const map: Record<string, string> = {
    B: '1',
    C: '2',
    D: '3',
    F: '1',
    G: '2',
    J: '2',
    K: '2',
    L: '4',
    M: '5',
    N: '5',
    P: '1',
    Q: '2',
    R: '6',
    S: '2',
    T: '3',
    V: '1',
    X: '2',
    Z: '2',
  };

  let out = clean[0];
  let prev = map[clean[0]] ?? '';

  for (let i = 1; i < clean.length && out.length < 4; i += 1) {
    const code = map[clean[i]] ?? '';

    if (code && code !== prev) {
      out += code;
    }
    prev = code;
  }

  return out.padEnd(4, '0');
};

const normalizedLevenshtein = (a: string, b: string): number => {
  if (a === b) return 0;

  const maxLen = Math.max(a.length, b.length);

  if (maxLen === 0) return 0;

  const prev = new Uint16Array(b.length + 1);
  const curr = new Uint16Array(b.length + 1);

  for (let j = 0; j <= b.length; j += 1) prev[j] = j;

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);

    for (let j = 1; j <= b.length; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;

      curr[j] = Math.min(del, ins, sub);
    }

    prev.set(curr);
  }

  return prev[b.length] / maxLen;
};

const preserveWordCase = (original: string, target: string): string => {
  if (/[A-Z]/.test(target.slice(1)) || /[_./:-]/.test(target)) {
    return target;
  }
  if (original.toUpperCase() === original && original.length > 1) {
    return target.toUpperCase();
  }
  if (
    original.length > 0 &&
    original.startsWith(original.slice(0, 1).toUpperCase()) &&
    original.slice(1) === original.slice(1).toLowerCase()
  ) {
    return target[0].toUpperCase() + target.slice(1);
  }

  return target;
};

const applyCorrectionCue = (transcript: string, cue: string): string => {
  const normalizedCue = cue.trim();

  if (normalizedCue.length === 0) return transcript;

  const lower = transcript.toLowerCase();
  const needle = normalizedCue.toLowerCase();
  const idx = lower.lastIndexOf(needle);

  if (idx === -1) return transcript;

  const after = transcript
    .slice(idx + needle.length)
    .replace(/^[\s,.:;!?-]+/, '');

  return after.length > 0 ? after : transcript.slice(0, idx).trimEnd();
};

/**
 * Applies spoken self-correction cue trimming, explicit misspelling aliases,
 * and Soundex + Levenshtein project/personal dictionary matching (project
 * terms take priority, capped at 100 combined terms).
 */
export function correctSpeechTranscript(
  transcript: string,
  options?: Readonly<{
    aliases?: Readonly<Record<string, string>>;
    correctionCue?: string;
    personalTerms?: readonly string[];
    projectTerms?: readonly string[];
  }>
): Readonly<{ corrections: readonly SpeechCorrection[]; text: string }> {
  let working = options?.correctionCue
    ? applyCorrectionCue(transcript, options.correctionCue)
    : transcript;

  const corrections: SpeechCorrection[] = [];

  if (options?.aliases) {
    const entries = Object.entries(options.aliases).sort(
      (a, b) => b[0].length - a[0].length
    );

    for (const [alias, replacement] of entries) {
      if (!alias.trim()) continue;
      const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`\\b${escaped}\\b`, 'gi');

      working = working.replace(regex, (matched) => {
        if (matched !== replacement) {
          corrections.push(
            Object.freeze({ distance: 0, from: matched, to: replacement })
          );
        }

        return replacement;
      });
    }
  }

  const combinedTerms: string[] = [];
  const seenLower = new Set<string>();

  for (const term of [
    ...(options?.projectTerms ?? []),
    ...(options?.personalTerms ?? []),
  ]) {
    const trimmed = term.trim();
    const key = trimmed.toLowerCase();

    if (!trimmed || seenLower.has(key)) continue;
    seenLower.add(key);
    combinedTerms.push(trimmed);
    if (combinedTerms.length >= DEFAULT_SPEECH_MAX_TERMS) break;
  }

  if (combinedTerms.length === 0) {
    return Object.freeze({
      corrections: Object.freeze(corrections),
      text: working,
    });
  }

  const termMeta = combinedTerms.map((term) => ({
    lower: term.toLowerCase(),
    soundex: soundex(term),
    term,
  }));

  const corrected = working.replace(
    /\b[A-Za-z][A-Za-z0-9_-]{2,}\b/g,
    (token) => {
      const tokenLower = token.toLowerCase();
      const tokenSoundex = soundex(token);

      let bestTerm: string | null = null;
      let bestScore = Number.POSITIVE_INFINITY;

      for (const candidate of termMeta) {
        if (candidate.lower === tokenLower) {
          bestTerm = candidate.term;
          bestScore = 0;
          break;
        }

        const rawDist = normalizedLevenshtein(tokenLower, candidate.lower);
        const effective =
          tokenSoundex && tokenSoundex === candidate.soundex
            ? rawDist * 0.3
            : rawDist;

        if (effective <= DEFAULT_SPEECH_THRESHOLD && effective < bestScore) {
          bestScore = effective;
          bestTerm = candidate.term;
        }
      }

      if (!bestTerm) return token;

      const finalWord = preserveWordCase(token, bestTerm);

      if (finalWord !== token) {
        corrections.push(
          Object.freeze({
            distance: Number(bestScore.toFixed(4)),
            from: token,
            to: finalWord,
          })
        );
      }

      return finalWord;
    }
  );

  return Object.freeze({
    corrections: Object.freeze(corrections),
    text: corrected,
  });
}

/** Assembles a bounded cleanup prompt with custom vocabulary hints for voice-to-text transcripts. */
export function buildVoiceCleanupPrompt(
  input: VoiceCleanupPromptInput
): string {
  const parts: string[] = [
    input.instructions ??
      'Clean up the spoken transcript for punctuation, technical spelling, and filler words without changing meaning. Return strict JSON {"transcription": "..."}.',
  ];

  if (input.correctionCue) {
    parts.push(`Spoken self-correction cue: "${input.correctionCue}".`);
  }
  if (input.composerBefore) {
    parts.push(
      `<composer_before>\n${input.composerBefore}\n</composer_before>`
    );
  }
  if (input.composerSelection) {
    parts.push(
      `<composer_selection>\n${input.composerSelection}\n</composer_selection>`
    );
  }
  if (input.composerAfter) {
    parts.push(`<composer_after>\n${input.composerAfter}\n</composer_after>`);
  }
  parts.push(`<transcript>\n${input.transcript}\n</transcript>`);

  return parts.join('\n\n');
}

const VOICE_FRAMING_ECHO =
  /<\/?(?:composer_before|composer_selection|composer_after|transcript)>/i;

/**
 * Parses strict `{ "transcription": "..." }` JSON from a voice cleanup model
 * and rejects any response that echoes composer framing tags.
 */
export function parseVoiceCleanupResponse(raw: string): string | null {
  const trimmed = raw.trim();

  if (!trimmed) return null;

  const jsonCandidate = trimmed.startsWith('```')
    ? trimmed
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
        .trim()
    : trimmed;

  let parsed: unknown;

  try {
    parsed = JSON.parse(jsonCandidate);
  } catch {
    return null;
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed) ||
    typeof (parsed as { transcription?: unknown }).transcription !== 'string'
  ) {
    return null;
  }

  const text = (parsed as { transcription: string }).transcription;

  if (VOICE_FRAMING_ECHO.test(text)) return null;

  return text;
}
