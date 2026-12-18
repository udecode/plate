type PromptChipKind = 'mention' | 'ref' | 'skill';

const REF_KINDS = new Set(['branch', 'commit', 'issue', 'pr']);

const CURRENCY_QUERY_START = /^[\d\uFF10-\uFF19.,+-]/;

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
  'rmb',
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

/** Structured fill-in placeholder token embedded inside a reusable prompt template. */
export type PromptSlotSpec = Readonly<{
  defaultValue?: string;
  label?: string;
  name: string;
  options?: readonly string[];
  placeholder?: string;
  required?: boolean;
}>;

type ParsedPromptSlot = Readonly<{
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

/** File or folded-paste attachment metadata preserved with a stashed or queued prompt. */
export type PromptStashAttachment = Readonly<{
  dataUrl?: string;
  id: string;
  mimeType: string;
  name: string;
  sizeBytes: number;
  textContent?: string;
}>;

/** Serializable snapshot of composer text, editor JSON, and attachments for history or stash. */
export type PromptDraftSnapshot = Readonly<{
  attachments: readonly PromptStashAttachment[];
  childrenJson?: string;
  message: string;
  pinnedSkillIds: readonly string[];
  slotValues: Readonly<Record<string, string>>;
}>;

/** Timestamped draft snapshot stored on the prompt stash stack. */
export type PromptStashEntry = PromptDraftSnapshot &
  Readonly<{ createdAt: number; id: string }>;

/** Default maximum number of stashed prompt drafts retained per composer. */
export const DEFAULT_STASH_MAX_ENTRIES = 100;

/** Default aggregate character budget enforced across stashed prompt drafts. */
export const DEFAULT_STASH_MAX_TOTAL_CHARS = 2_700_000;

/** Pushes a draft snapshot onto the stash stack while enforcing entry and total character bounds. */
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

/** Removes and returns the latest or named draft snapshot from the prompt stash stack. */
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

/** Immutable cursor state tracking submitted prompt history and the live unsent draft. */
export type PromptHistoryState = Readonly<{
  entries: readonly PromptDraftSnapshot[];
  index: number;
  liveDraft: PromptDraftSnapshot | null;
}>;

/** Initializes prompt navigation history positioned past the newest entry. */
export function createPromptHistoryState(
  entries: readonly PromptDraftSnapshot[] = []
): PromptHistoryState {
  return Object.freeze({
    entries: Object.freeze([...entries]),
    index: -1,
    liveDraft: null,
  });
}

/** Appends a non-empty submitted draft to prompt history while deduplicating consecutive repeats. */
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

/** Steps up or down through prompt history while preserving the unsent live draft. */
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

const DEFAULT_PASTE_FOLD_BYTES = 32 * 1024;

const DEFAULT_PASTE_FOLD_LINES = 20;

const DEFAULT_MAX_INPUT_CHARS = 120_000;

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

/** Decides whether pasted text should insert inline or fold into a chip attachment. */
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

/** Vocabulary term correction matched by edit distance during voice transcript cleanup. */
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

export const DEFAULT_SPEECH_THRESHOLD = 0.18;

export const soundex = (word: string): string => {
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

export const normalizedLevenshtein = (a: string, b: string): number => {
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

export const preserveWordCase = (original: string, target: string): string => {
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
