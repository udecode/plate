/** Word of a transcript that a known term took the place of. */
export type SpeechCorrection = Readonly<{
  distance: number;
  from: string;
  to: string;
}>;

const MAX_TERMS = 100;
const THRESHOLD = 0.18;
const SAME_SOUND_WEIGHT = 0.3;

const SOUND_GROUPS = ['BFPV', 'CGJKQSXZ', 'DT', 'L', 'MN', 'R'];
const soundCode = (letter: string) =>
  SOUND_GROUPS.findIndex((group) => group.includes(letter)) + 1 || '';

function soundex(word: string): string {
  const letters = word.toUpperCase().replace(/[^A-Z]/g, '');
  if (!letters) return '';
  let out = letters[0];
  let previous = soundCode(letters[0]);
  for (const letter of letters.slice(1)) {
    const code = soundCode(letter);
    if (code !== previous) out += code;
    previous = code;
  }
  return out.slice(0, 4).padEnd(4, '0');
}

/** Edit distance over the length of the longer word, from 0 to 1. */
function wordDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      row.push(
        Math.min(
          previous[j] + 1,
          row[j - 1] + 1,
          previous[j - 1] + Number(a[i - 1] !== b[j - 1])
        )
      );
    }
    previous = row;
  }
  return previous[b.length] / Math.max(a.length, b.length);
}

function matchWordCase(original: string, term: string): string {
  if (/[A-Z]/.test(term.slice(1)) || /[_./:-]/.test(term)) return term;
  if (original.length > 1 && original === original.toUpperCase()) {
    return term.toUpperCase();
  }
  const rest = original.slice(1);
  return original.startsWith(original[0].toUpperCase()) &&
    rest === rest.toLowerCase()
    ? term[0].toUpperCase() + term.slice(1)
    : term;
}

/** Keeps what follows the last correction cue ("no wait"), or what came before a cue at the end. */
function applyCue(transcript: string, cue: string): string {
  const needle = cue.trim().toLowerCase();
  const at = needle ? transcript.toLowerCase().lastIndexOf(needle) : -1;
  if (at === -1) return transcript;
  const after = transcript
    .slice(at + needle.length)
    .replace(/^[\s,.:;!?-]+/, '');
  return after || transcript.slice(0, at).trimEnd();
}

/**
 * Corrects a transcript with a spoken cue, fixed aliases, and the terms of the
 * project and of the user. A word becomes a term that it nearly spells, and a
 * same sound counts as nearer. Project terms come first, up to 100 in all.
 */
export function correctSpeechTranscript(
  transcript: string,
  options: Readonly<{
    aliases?: Readonly<Record<string, string>>;
    correctionCue?: string;
    personalTerms?: readonly string[];
    projectTerms?: readonly string[];
  }> = {}
): Readonly<{ corrections: readonly SpeechCorrection[]; text: string }> {
  const corrections: SpeechCorrection[] = [];
  const correct = (from: string, to: string, distance: number) => {
    if (from !== to) corrections.push({ distance, from, to });
    return to;
  };

  let text = applyCue(transcript, options.correctionCue ?? '');
  const aliases = Object.entries(options.aliases ?? {})
    .filter(([alias]) => alias.trim())
    .sort(([a], [b]) => b.length - a.length);
  for (const [alias, replacement] of aliases) {
    const pattern = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(`\\b${pattern}\\b`, 'gi'), (word) =>
      correct(word, replacement, 0)
    );
  }

  const terms = new Map<string, { sound: string; term: string }>();
  for (const raw of [
    ...(options.projectTerms ?? []),
    ...(options.personalTerms ?? []),
  ]) {
    const term = raw.trim();
    const key = term.toLowerCase();
    if (term && !terms.has(key) && terms.size < MAX_TERMS) {
      terms.set(key, { sound: soundex(term), term });
    }
  }
  if (terms.size === 0) return { corrections, text };

  text = text.replace(/\b[A-Za-z][A-Za-z0-9_-]{2,}\b/g, (word) => {
    const lower = word.toLowerCase();
    const sound = soundex(word);
    let best = terms.get(lower)?.term;
    let distance = best ? 0 : Number.POSITIVE_INFINITY;
    for (const [key, candidate] of best ? [] : terms) {
      const weight = sound === candidate.sound ? SAME_SOUND_WEIGHT : 1;
      const next = wordDistance(lower, key) * weight;
      if (next <= THRESHOLD && next < distance) {
        best = candidate.term;
        distance = next;
      }
    }
    return best
      ? correct(word, matchWordCase(word, best), Number(distance.toFixed(4)))
      : word;
  });
  return { corrections, text };
}

/** Builds the prompt that asks a model to clean up a spoken transcript and answer in JSON. */
export function buildVoiceCleanupPrompt(
  input: Readonly<{
    composerAfter?: string;
    composerBefore?: string;
    composerSelection?: string;
    correctionCue?: string;
    instructions?: string;
    transcript: string;
  }>
): string {
  const section = (tag: string, text = '') =>
    text ? [`<${tag}>\n${text}\n</${tag}>`] : [];
  return [
    input.instructions ??
      'Clean up the spoken transcript for punctuation, technical spelling, and filler words without changing meaning. Return strict JSON {"transcription": "..."}.',
    ...(input.correctionCue
      ? [`Spoken self-correction cue: "${input.correctionCue}".`]
      : []),
    ...section('composer_before', input.composerBefore),
    ...section('composer_selection', input.composerSelection),
    ...section('composer_after', input.composerAfter),
    `<transcript>\n${input.transcript}\n</transcript>`,
  ].join('\n\n');
}

/** Reads the `{ "transcription": "..." }` answer. An answer that repeats the tags of the prompt is refused. */
export function parseVoiceCleanupResponse(raw: string): string | null {
  const json = raw
    .trim()
    .replace(/^```(?:json)?\s*([\s\S]*?)\s*(?:```)?$/i, '$1');
  try {
    const text: unknown = JSON.parse(json)?.transcription;
    return typeof text === 'string' &&
      !/<\/?(?:composer_(?:before|selection|after)|transcript)>/i.test(text)
      ? text
      : null;
  } catch {
    return null;
  }
}
