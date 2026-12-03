// Shared zero-dependency Agent Composer kernel (ES2023+DOM, "types": []).
// Byte-identical across MIT registry, Pro @plate-pro/context-chips, and
// Business @plate-business/security-kernel.

export type PromptChipKind = 'mention' | 'ref' | 'skill';

const REF_KINDS = new Set(['branch', 'commit', 'issue', 'pr']);
const CURRENCY_QUERY_START = /^[\d.,+-]/;
const CURRENCY_CODES = new Set([
  'aud',
  'btc',
  'cad',
  'chf',
  'cny',
  'eth',
  'eur',
  'gbp',
  'hkd',
  'inr',
  'jpy',
  'krw',
  'sgd',
  'usd',
]);

/**
 * Classifies a `<mention ref="kind:id">` ref using lowercased kind matching so
 * client and server never disagree on casing (`Skill:x` vs `skill:x`).
 * Keeps `doc:` on `'mention'` (`@`) to avoid colliding with existing `@doc:` chips.
 */
export function classifyPromptChipKind(ref: string): PromptChipKind {
  const colon = ref.indexOf(':');

  if (colon <= 0) return 'mention';

  const kind = ref.slice(0, colon).trim().toLowerCase();

  if (kind === 'skill') return 'skill';
  if (REF_KINDS.has(kind)) return 'ref';

  return 'mention';
}

/**
 * Returns true when a `$` trigger query looks like a currency amount or code
 * (`$100`, `$4.99`, `$1,200`, `$USD`) so typing prices never opens `$` skills.
 */
export function isCurrencySkillQuery(query: string): boolean {
  const trimmed = query.trim();

  if (trimmed.length === 0) return false;
  if (CURRENCY_QUERY_START.test(trimmed)) return true;

  return CURRENCY_CODES.has(trimmed.toLowerCase());
}

export type PromptSlotSpec = Readonly<{
  defaultValue?: string;
  label?: string;
  name: string;
  options?: readonly string[];
  placeholder?: string;
  required?: boolean;
}>;

export type ParsedPromptSlot = Readonly<{
  end: number;
  name: string;
  options?: readonly string[];
  placeholder?: string;
  start: number;
}>;

const buildCodeMask = (message: string): Uint8Array => {
  const mask = new Uint8Array(message.length);
  let i = 0;
  let inFence = false;
  let lineStart = true;

  while (i < message.length) {
    if (lineStart) {
      let lead = i;

      while (
        lead < message.length &&
        lead - i < 3 &&
        message.charCodeAt(lead) === 0x20
      ) {
        lead += 1;
      }

      if (
        message.charCodeAt(lead) === 0x60 &&
        message.charCodeAt(lead + 1) === 0x60 &&
        message.charCodeAt(lead + 2) === 0x60
      ) {
        inFence = !inFence;
        let lineEnd = message.indexOf('\n', i);

        if (lineEnd === -1) lineEnd = message.length;
        mask.fill(1, i, lineEnd);
        i = lineEnd < message.length ? lineEnd + 1 : lineEnd;
        lineStart = true;
        continue;
      }
    }

    if (inFence) {
      let lineEnd = message.indexOf('\n', i);

      if (lineEnd === -1) lineEnd = message.length;
      mask.fill(1, i, lineEnd);
      i = lineEnd < message.length ? lineEnd + 1 : lineEnd;
      lineStart = true;
      continue;
    }

    const ch = message.charCodeAt(i);

    if (ch === 0x0a) {
      lineStart = true;
      i += 1;
      continue;
    }

    lineStart = false;

    if (ch === 0x5c) {
      i += 2;
      continue;
    }

    if (ch === 0x60) {
      let tickEnd = i + 1;

      while (tickEnd < message.length && message.charCodeAt(tickEnd) === 0x60) {
        tickEnd += 1;
      }

      const delim = '`'.repeat(tickEnd - i);
      const closeIdx = message.indexOf(delim, tickEnd);

      if (closeIdx !== -1) {
        mask.fill(1, i, closeIdx + delim.length);
        i = closeIdx + delim.length;
        continue;
      }

      i = tickEnd;
      continue;
    }

    i += 1;
  }

  return mask;
};

/**
 * Extracts only declared prompt slots (`specs`) outside inline code and code
 * fences so pasted Jinja (`{{ name|upper }}`), Go (`{{ .Name }}`), and GitHub
 * Actions (`${{ secrets.X }}`) templates stay untouched.
 */
export function extractPromptSlots(
  message: string,
  specs: readonly PromptSlotSpec[]
): readonly ParsedPromptSlot[] {
  if (specs.length === 0 || !message.includes('{{')) {
    return Object.freeze([]);
  }

  const specByName = new Map<string, PromptSlotSpec>();

  for (const spec of specs) {
    if (spec.name.trim().length > 0) {
      specByName.set(spec.name, spec);
    }
  }

  if (specByName.size === 0) return Object.freeze([]);

  const codeMask = buildCodeMask(message);
  const out: ParsedPromptSlot[] = [];
  let cursor = 0;

  while (cursor + 4 <= message.length) {
    const open = message.indexOf('{{', cursor);

    if (open === -1) break;

    if (
      codeMask[open] === 1 ||
      (open > 0 && message.charCodeAt(open - 1) === 0x24)
    ) {
      cursor = open + 2;
      continue;
    }

    const close = message.indexOf('}}', open + 2);

    if (close === -1) break;

    const inner = message.slice(open + 2, close);

    if (inner.includes('\n') || inner.includes('{')) {
      cursor = open + 2;
      continue;
    }

    let rawName = inner;
    let inlinePlaceholder: string | undefined;
    let inlineOptions: readonly string[] | undefined;

    const pipeIdx = inner.indexOf('|');
    const colonIdx = inner.indexOf(':');

    if (pipeIdx !== -1 && (colonIdx === -1 || pipeIdx < colonIdx)) {
      rawName = inner.slice(0, pipeIdx);
      const opts = inner
        .slice(pipeIdx + 1)
        .split('|')
        .map((part) => part.trim())
        .filter((part) => part.length > 0);

      if (opts.length > 0) inlineOptions = Object.freeze(opts);
    } else if (colonIdx !== -1) {
      rawName = inner.slice(0, colonIdx);
      const placeholder = inner.slice(colonIdx + 1).trim();

      if (placeholder.length > 0) inlinePlaceholder = placeholder;
    }

    const name = rawName.trim();
    const spec = specByName.get(name);

    if (spec) {
      out.push(
        Object.freeze({
          end: close + 2,
          name: spec.name,
          ...(spec.options || inlineOptions
            ? { options: spec.options ?? inlineOptions }
            : {}),
          ...(spec.placeholder || inlinePlaceholder
            ? { placeholder: spec.placeholder ?? inlinePlaceholder }
            : {}),
          start: open,
        })
      );
      cursor = close + 2;
      continue;
    }

    cursor = open + 2;
  }

  return Object.freeze(out);
}

const escapeSlotPlainText = (value: string): string =>
  value.replace(/<(\/?)mention\b/gi, '&lt;$1mention');

/**
 * Substitutes declared prompt slots as plain text, escaping `<mention` inside
 * slot values so filled values can never forge `<mention ref="...">` chips.
 * Undeclared `{{...}}` tokens remain verbatim.
 */
export function applyPromptSlotValues(
  message: string,
  values: Readonly<Record<string, string>>,
  specs: readonly PromptSlotSpec[]
): string {
  const slots = extractPromptSlots(message, specs);

  if (slots.length === 0) return message;

  const specByName = new Map(specs.map((spec) => [spec.name, spec]));
  let out = '';
  let lastEnd = 0;

  for (const slot of slots) {
    out += message.slice(lastEnd, slot.start);
    const spec = specByName.get(slot.name);
    const hasOwn = Object.hasOwn(values, slot.name);
    const raw = hasOwn ? values[slot.name] : spec?.defaultValue;

    if (typeof raw === 'string' && raw.length > 0) {
      out += escapeSlotPlainText(raw);
    } else {
      out += message.slice(slot.start, slot.end);
    }
    lastEnd = slot.end;
  }

  out += message.slice(lastEnd);

  return out;
}

/** Validates that every required declared slot present in `message` has a non-empty value. */
export function validatePromptSlots(
  message: string,
  values: Readonly<Record<string, string>>,
  specs: readonly PromptSlotSpec[]
): Readonly<{ missing: readonly string[]; ok: boolean }> {
  const slots = extractPromptSlots(message, specs);

  if (slots.length === 0) {
    return Object.freeze({ missing: Object.freeze([]), ok: true });
  }

  const specByName = new Map(specs.map((spec) => [spec.name, spec]));
  const missingSet = new Set<string>();

  for (const slot of slots) {
    const spec = specByName.get(slot.name);

    if (!spec?.required) continue;

    const hasOwn = Object.hasOwn(values, slot.name);
    const candidate = hasOwn ? values[slot.name] : spec.defaultValue;

    if (typeof candidate !== 'string' || candidate.trim().length === 0) {
      missingSet.add(slot.name);
    }
  }

  const missing = Object.freeze(Array.from(missingSet));

  return Object.freeze({ missing, ok: missing.length === 0 });
}

export type PromptStashAttachment = Readonly<{
  id: string;
  mimeType: string;
  name: string;
  sizeBytes: number;
  textContent?: string;
}>;

export type PromptDraftSnapshot = Readonly<{
  attachments: readonly PromptStashAttachment[];
  childrenJson?: string;
  message: string;
  pinnedSkillIds: readonly string[];
  slotValues: Readonly<Record<string, string>>;
}>;

export type PromptStashEntry = PromptDraftSnapshot &
  Readonly<{ createdAt: number; id: string }>;

export const DEFAULT_STASH_MAX_ENTRIES = 100;
export const DEFAULT_STASH_MAX_TOTAL_CHARS = 2_700_000;

export function pushPromptStash(
  entries: readonly PromptStashEntry[],
  entry: PromptStashEntry,
  limits?: Readonly<{ maxEntries?: number; maxTotalChars?: number }>
): Readonly<{
  entries: readonly PromptStashEntry[];
  ok: boolean;
  reason?: 'entry-too-large';
}> {
  const maxEntries = Math.max(
    1,
    Math.floor(limits?.maxEntries ?? DEFAULT_STASH_MAX_ENTRIES)
  );
  const maxTotalChars = Math.max(
    1,
    Math.floor(limits?.maxTotalChars ?? DEFAULT_STASH_MAX_TOTAL_CHARS)
  );
  const entryChars = JSON.stringify(entry).length;

  if (entryChars > maxTotalChars) {
    return Object.freeze({
      entries: Object.freeze([...entries]),
      ok: false,
      reason: 'entry-too-large',
    });
  }

  const next = [entry, ...entries.filter((item) => item.id !== entry.id)].slice(
    0,
    maxEntries
  );

  while (next.length > 1 && JSON.stringify(next).length > maxTotalChars) {
    next.pop();
  }

  return Object.freeze({
    entries: Object.freeze(next),
    ok: true,
  });
}

export function popPromptStash(
  entries: readonly PromptStashEntry[],
  id?: string
): Readonly<{
  entries: readonly PromptStashEntry[];
  restored: PromptStashEntry | null;
}> {
  if (entries.length === 0) {
    return Object.freeze({ entries: Object.freeze([]), restored: null });
  }

  const targetIndex = id ? entries.findIndex((item) => item.id === id) : 0;

  if (targetIndex < 0) {
    return Object.freeze({
      entries: Object.freeze([...entries]),
      restored: null,
    });
  }

  const restored = entries[targetIndex];
  const remaining = [
    ...entries.slice(0, targetIndex),
    ...entries.slice(targetIndex + 1),
  ];

  return Object.freeze({
    entries: Object.freeze(remaining),
    restored,
  });
}

export type PromptHistoryState = Readonly<{
  entries: readonly PromptDraftSnapshot[];
  index: number;
  liveDraft: PromptDraftSnapshot | null;
}>;

export function createPromptHistoryState(
  entries: readonly PromptDraftSnapshot[] = []
): PromptHistoryState {
  return Object.freeze({
    entries: Object.freeze([...entries]),
    index: -1,
    liveDraft: null,
  });
}

export function recordPromptHistory(
  state: PromptHistoryState,
  draft: PromptDraftSnapshot,
  maxEntries = 100
): PromptHistoryState {
  if (draft.message.trim().length === 0 && draft.attachments.length === 0) {
    return state;
  }

  const cap = Math.max(1, Math.floor(maxEntries));
  const last = state.entries.at(-1);
  const sameAsLast =
    last !== undefined &&
    last.message === draft.message &&
    JSON.stringify(last.pinnedSkillIds) ===
      JSON.stringify(draft.pinnedSkillIds) &&
    JSON.stringify(last.slotValues) === JSON.stringify(draft.slotValues);

  const nextEntries = sameAsLast
    ? state.entries
    : [...state.entries, draft].slice(-cap);

  return Object.freeze({
    entries: Object.freeze(nextEntries),
    index: -1,
    liveDraft: null,
  });
}

export function navigatePromptHistory(
  state: PromptHistoryState,
  direction: 'down' | 'up',
  currentDraft: PromptDraftSnapshot
): Readonly<{ draft: PromptDraftSnapshot; state: PromptHistoryState }> {
  if (state.entries.length === 0) {
    return Object.freeze({ draft: currentDraft, state });
  }

  if (direction === 'up') {
    if (state.index === -1) {
      const nextIndex = state.entries.length - 1;
      const nextState: PromptHistoryState = Object.freeze({
        entries: state.entries,
        index: nextIndex,
        liveDraft: currentDraft,
      });

      return Object.freeze({
        draft: state.entries[nextIndex],
        state: nextState,
      });
    }

    if (state.index === 0) {
      return Object.freeze({ draft: state.entries[0], state });
    }

    const nextIndex = state.index - 1;
    const nextState: PromptHistoryState = Object.freeze({
      entries: state.entries,
      index: nextIndex,
      liveDraft: state.liveDraft,
    });

    return Object.freeze({
      draft: state.entries[nextIndex],
      state: nextState,
    });
  }

  // direction === 'down'
  if (state.index === -1) {
    return Object.freeze({ draft: currentDraft, state });
  }

  if (state.index >= state.entries.length - 1) {
    const restored = state.liveDraft ?? currentDraft;
    const nextState: PromptHistoryState = Object.freeze({
      entries: state.entries,
      index: -1,
      liveDraft: null,
    });

    return Object.freeze({ draft: restored, state: nextState });
  }

  const nextIndex = state.index + 1;
  const nextState: PromptHistoryState = Object.freeze({
    entries: state.entries,
    index: nextIndex,
    liveDraft: state.liveDraft,
  });

  return Object.freeze({
    draft: state.entries[nextIndex],
    state: nextState,
  });
}

export const DEFAULT_PASTE_FOLD_BYTES = 32 * 1024;
export const DEFAULT_PASTE_FOLD_LINES = 20;
export const DEFAULT_MAX_INPUT_CHARS = 120_000;

const utf8Length = (value: string): number => {
  let bytes = 0;

  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);

    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7_ff) {
      bytes += 2;
    } else if (code >= 0xd8_00 && code <= 0xdb_ff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }

  return bytes;
};

export function classifyPromptPaste(
  text: string,
  options?: Readonly<{
    bypassAutoFold?: boolean;
    currentLength?: number;
    maxBytes?: number;
    maxInputChars?: number;
    maxLines?: number;
  }>
): Readonly<{
  byteLength: number;
  disposition: 'fold' | 'inline';
  lineCount: number;
}> {
  const byteLength = utf8Length(text);
  const lineCount = text.length === 0 ? 0 : text.split(/\r\n|\r|\n/).length;

  if (options?.bypassAutoFold) {
    return Object.freeze({ byteLength, disposition: 'inline', lineCount });
  }

  const maxBytes = options?.maxBytes ?? DEFAULT_PASTE_FOLD_BYTES;
  const maxLines = options?.maxLines ?? DEFAULT_PASTE_FOLD_LINES;
  const maxInputChars = options?.maxInputChars ?? DEFAULT_MAX_INPUT_CHARS;
  const currentLength = options?.currentLength ?? 0;

  const shouldFold =
    byteLength >= maxBytes ||
    lineCount >= maxLines ||
    currentLength + text.length > maxInputChars;

  return Object.freeze({
    byteLength,
    disposition: shouldFold ? 'fold' : 'inline',
    lineCount,
  });
}

export type SpeechCorrection = Readonly<{
  distance: number;
  from: string;
  to: string;
}>;

export type VoiceCleanupPromptInput = Readonly<{
  composerAfter?: string;
  composerBefore?: string;
  composerSelection?: string;
  correctionCue?: string;
  instructions?: string;
  transcript: string;
}>;

export const DEFAULT_SPEECH_MAX_TERMS = 100;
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
  // Preserve explicit camelCase/PascalCase/symbol dictionary terms as authored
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

export type PromptQueueItem = Readonly<{
  attachments?: readonly PromptStashAttachment[];
  clientMutationId?: string;
  createdAt: number;
  deliveryId?: string;
  id: string;
  message: string;
  pinnedSkillIds: readonly string[];
  recovered?: boolean;
  slotValues?: Readonly<Record<string, string>>;
  steerFollowUpAfterOrdinal?: number;
}>;

export type PromptQueueState = Readonly<{
  activeRunId: string | null;
  followUpBehavior: 'queue' | 'steer';
  inFlightSteer: PromptQueueItem | null;
  items: readonly PromptQueueItem[];
  nextOrdinal: number;
  recentMutationIds: readonly string[];
  stopReachedRun: boolean;
}>;

export type PromptQueueAction =
  | Readonly<{ behavior: 'queue' | 'steer'; type: 'set-behavior' }>
  | Readonly<{ runId: string; type: 'run-started' }>
  | Readonly<{ runId: string; type: 'stop-reached-run' }>
  | Readonly<{
      lastConsumedSteerDeliveryId?: string;
      runId: string;
      type: 'run-ended';
    }>
  | Readonly<{
      clientMutationId?: string;
      deliveryId?: string;
      item: Omit<
        PromptQueueItem,
        | 'clientMutationId'
        | 'deliveryId'
        | 'recovered'
        | 'steerFollowUpAfterOrdinal'
      >;
      mode?: 'alternate' | 'default' | 'queue' | 'steer';
      type: 'submit';
    }>
  | Readonly<{
      clientMutationId?: string;
      deliveryId: string;
      type: 'promote-next';
    }>
  | Readonly<{ deliveryId: string; runId: string; type: 'ack-steer' }>
  | Readonly<{ type: 'edit-latest' }>
  | Readonly<{ itemId: string; type: 'remove' }>;

export type PromptQueueEffect =
  | Readonly<{ item: PromptQueueItem; type: 'dispatch-foreground' }>
  | Readonly<{
      deliveryId: string;
      item: PromptQueueItem;
      runId: string;
      type: 'dispatch-steer';
    }>
  | Readonly<{ item: PromptQueueItem; type: 'load-into-composer' }>
  | Readonly<{ item: PromptQueueItem; type: 'requeued-unread-steer' }>
  | Readonly<{
      reason:
        | 'duplicate-mutation'
        | 'no-active-run'
        | 'queue-full'
        | 'slash-command'
        | 'stop-reached-run';
      type: 'rejected';
    }>;

export const DEFAULT_MAX_QUEUE_ITEMS = 100;
const MAX_RECENT_MUTATION_IDS = 128;

export function createPromptQueueState(
  followUpBehavior: 'queue' | 'steer' = 'queue'
): PromptQueueState {
  return Object.freeze({
    activeRunId: null,
    followUpBehavior,
    inFlightSteer: null,
    items: Object.freeze([]),
    nextOrdinal: 1,
    recentMutationIds: Object.freeze([]),
    stopReachedRun: false,
  });
}

const isSlashCommandMessage = (message: string): boolean =>
  message.trimStart().startsWith('/');

const appendMutationId = (
  recent: readonly string[],
  clientMutationId: string | undefined
): readonly string[] => {
  if (!clientMutationId) return recent;

  return Object.freeze(
    [...recent, clientMutationId].slice(-MAX_RECENT_MUTATION_IDS)
  );
};

/**
 * Deterministic Queue & Steer state machine shared across MIT client rail and
 * Pro single-row CAS D1/DO Worker. Guards against duplicate retries
 * (`clientMutationId`), steering slash commands, steering after
 * `stopReachedRun`, wrong-run `run-ended` events, and silently dropped unread
 * steers (re-queueing unacknowledged steers ahead of later queued items).
 */
export function reducePromptQueue(
  state: PromptQueueState,
  action: PromptQueueAction
): Readonly<{ effect?: PromptQueueEffect; state: PromptQueueState }> {
  if (action.type === 'set-behavior') {
    return Object.freeze({
      state: Object.freeze({ ...state, followUpBehavior: action.behavior }),
    });
  }

  if (action.type === 'run-started') {
    return Object.freeze({
      state: Object.freeze({
        ...state,
        activeRunId: action.runId,
        inFlightSteer: null,
        stopReachedRun: false,
      }),
    });
  }

  if (action.type === 'stop-reached-run') {
    if (state.activeRunId !== action.runId) {
      return Object.freeze({ state });
    }

    return Object.freeze({
      state: Object.freeze({ ...state, stopReachedRun: true }),
    });
  }

  if (action.type === 'ack-steer') {
    if (
      state.activeRunId !== action.runId ||
      !state.inFlightSteer ||
      state.inFlightSteer.deliveryId !== action.deliveryId
    ) {
      return Object.freeze({ state });
    }

    return Object.freeze({
      state: Object.freeze({ ...state, inFlightSteer: null }),
    });
  }

  if (action.type === 'run-ended') {
    if (state.activeRunId !== action.runId) {
      return Object.freeze({ state });
    }

    const unacked =
      state.inFlightSteer &&
      state.inFlightSteer.deliveryId !== action.lastConsumedSteerDeliveryId
        ? state.inFlightSteer
        : null;

    if (unacked) {
      const recoveredItem: PromptQueueItem = Object.freeze({
        ...unacked,
        deliveryId: undefined,
        recovered: true,
      });
      const targetOrdinal =
        unacked.steerFollowUpAfterOrdinal ?? state.nextOrdinal;
      const before: PromptQueueItem[] = [];
      const after: PromptQueueItem[] = [];

      for (const existing of state.items) {
        const existingOrdinal =
          existing.steerFollowUpAfterOrdinal ?? Number.MAX_SAFE_INTEGER;

        if (existingOrdinal < targetOrdinal) {
          before.push(existing);
        } else {
          after.push(existing);
        }
      }

      const nextItems = Object.freeze(
        [...before, recoveredItem, ...after].slice(0, DEFAULT_MAX_QUEUE_ITEMS)
      );

      return Object.freeze({
        effect: Object.freeze({
          item: recoveredItem,
          type: 'requeued-unread-steer',
        }),
        state: Object.freeze({
          ...state,
          activeRunId: null,
          inFlightSteer: null,
          items: nextItems,
          stopReachedRun: false,
        }),
      });
    }

    if (state.items.length > 0) {
      const [nextItem, ...rest] = state.items;

      return Object.freeze({
        effect: Object.freeze({
          item: nextItem,
          type: 'dispatch-foreground',
        }),
        state: Object.freeze({
          ...state,
          activeRunId: null,
          inFlightSteer: null,
          items: Object.freeze(rest),
          stopReachedRun: false,
        }),
      });
    }

    return Object.freeze({
      state: Object.freeze({
        ...state,
        activeRunId: null,
        inFlightSteer: null,
        stopReachedRun: false,
      }),
    });
  }

  if (action.type === 'remove') {
    const nextItems = state.items.filter((item) => item.id !== action.itemId);

    return Object.freeze({
      state: Object.freeze({ ...state, items: Object.freeze(nextItems) }),
    });
  }

  if (action.type === 'edit-latest') {
    const latest = state.items.at(-1);

    if (!latest) {
      return Object.freeze({ state });
    }

    const nextItems = state.items.slice(0, -1);

    return Object.freeze({
      effect: Object.freeze({ item: latest, type: 'load-into-composer' }),
      state: Object.freeze({ ...state, items: Object.freeze(nextItems) }),
    });
  }

  if (action.type === 'promote-next') {
    if (
      action.clientMutationId &&
      state.recentMutationIds.includes(action.clientMutationId)
    ) {
      return Object.freeze({
        effect: Object.freeze({
          reason: 'duplicate-mutation',
          type: 'rejected',
        }),
        state,
      });
    }

    if (!state.activeRunId) {
      return Object.freeze({
        effect: Object.freeze({ reason: 'no-active-run', type: 'rejected' }),
        state,
      });
    }

    if (state.stopReachedRun) {
      return Object.freeze({
        effect: Object.freeze({ reason: 'stop-reached-run', type: 'rejected' }),
        state,
      });
    }

    if (state.items.length === 0) {
      return Object.freeze({ state });
    }

    const [head, ...rest] = state.items;

    if (isSlashCommandMessage(head.message)) {
      return Object.freeze({
        effect: Object.freeze({ reason: 'slash-command', type: 'rejected' }),
        state,
      });
    }

    const promoted: PromptQueueItem = Object.freeze({
      ...head,
      clientMutationId: action.clientMutationId ?? head.clientMutationId,
      deliveryId: action.deliveryId,
    });

    return Object.freeze({
      effect: Object.freeze({
        deliveryId: action.deliveryId,
        item: promoted,
        runId: state.activeRunId,
        type: 'dispatch-steer',
      }),
      state: Object.freeze({
        ...state,
        inFlightSteer: promoted,
        items: Object.freeze(rest),
        recentMutationIds: appendMutationId(
          state.recentMutationIds,
          action.clientMutationId
        ),
      }),
    });
  }

  // action.type === 'submit'
  if (
    action.clientMutationId &&
    state.recentMutationIds.includes(action.clientMutationId)
  ) {
    return Object.freeze({
      effect: Object.freeze({
        reason: 'duplicate-mutation',
        type: 'rejected',
      }),
      state,
    });
  }

  const ordinal = state.nextOrdinal;
  const recentMutationIds = appendMutationId(
    state.recentMutationIds,
    action.clientMutationId
  );

  if (!state.activeRunId) {
    const immediate: PromptQueueItem = Object.freeze({
      ...action.item,
      clientMutationId: action.clientMutationId,
      steerFollowUpAfterOrdinal: ordinal,
    });

    return Object.freeze({
      effect: Object.freeze({ item: immediate, type: 'dispatch-foreground' }),
      state: Object.freeze({
        ...state,
        nextOrdinal: ordinal + 1,
        recentMutationIds,
      }),
    });
  }

  const requestedMode = action.mode ?? 'default';
  const effectiveBehavior: 'queue' | 'steer' =
    requestedMode === 'queue' || requestedMode === 'steer'
      ? requestedMode
      : requestedMode === 'alternate'
        ? state.followUpBehavior === 'queue'
          ? 'steer'
          : 'queue'
        : state.followUpBehavior;

  if (effectiveBehavior === 'steer') {
    if (isSlashCommandMessage(action.item.message)) {
      return Object.freeze({
        effect: Object.freeze({ reason: 'slash-command', type: 'rejected' }),
        state,
      });
    }

    if (state.stopReachedRun) {
      return Object.freeze({
        effect: Object.freeze({ reason: 'stop-reached-run', type: 'rejected' }),
        state,
      });
    }

    const deliveryId =
      action.deliveryId ?? `steer-${ordinal}-${action.item.id}`;
    const steerItem: PromptQueueItem = Object.freeze({
      ...action.item,
      clientMutationId: action.clientMutationId,
      deliveryId,
      steerFollowUpAfterOrdinal: ordinal,
    });

    return Object.freeze({
      effect: Object.freeze({
        deliveryId,
        item: steerItem,
        runId: state.activeRunId,
        type: 'dispatch-steer',
      }),
      state: Object.freeze({
        ...state,
        inFlightSteer: steerItem,
        nextOrdinal: ordinal + 1,
        recentMutationIds,
      }),
    });
  }

  if (state.items.length >= DEFAULT_MAX_QUEUE_ITEMS) {
    return Object.freeze({
      effect: Object.freeze({ reason: 'queue-full', type: 'rejected' }),
      state,
    });
  }

  const queuedItem: PromptQueueItem = Object.freeze({
    ...action.item,
    clientMutationId: action.clientMutationId,
    steerFollowUpAfterOrdinal: ordinal,
  });

  return Object.freeze({
    state: Object.freeze({
      ...state,
      items: Object.freeze([...state.items, queuedItem]),
      nextOrdinal: ordinal + 1,
      recentMutationIds,
    }),
  });
}
