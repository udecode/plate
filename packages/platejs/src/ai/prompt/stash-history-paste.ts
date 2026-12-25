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
    maxChars?: number;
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
    (options?.maxChars !== undefined && text.length >= options.maxChars) ||
    lineCount >= maxLines ||
    currentLength + text.length > maxInputChars;

  return Object.freeze({
    byteLength,
    disposition: shouldFold ? 'fold' : 'inline',
    lineCount,
  });
}
