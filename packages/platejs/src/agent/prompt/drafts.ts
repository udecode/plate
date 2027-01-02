/** File or folded-paste attachment metadata preserved with a stashed or queued prompt. */
export type PromptStashAttachment = Readonly<{
  dataUrl?: string;
  id: string;
  mimeType: string;
  name: string;
  sizeBytes: number;
  textContent?: string;
}>;

/** Everything a composer needs to show a draft again. */
export type PromptDraftSnapshot = Readonly<{
  attachments: readonly PromptStashAttachment[];
  childrenJson?: string;
  message: string;
  pinnedSkillIds: readonly string[];
  slotValues: Readonly<Record<string, string>>;
}>;

/** A draft that the user put aside. */
export type PromptStashEntry = PromptDraftSnapshot &
  Readonly<{ createdAt: number; id: string }>;

/** Default maximum number of stashed prompt drafts retained per composer. */
export const DEFAULT_STASH_MAX_ENTRIES = 100;

/** Default aggregate character budget enforced across stashed prompt drafts. */
export const DEFAULT_STASH_MAX_TOTAL_CHARS = 2_700_000;

/** Puts a draft on top of the stash and drops the oldest ones over the limits. */
export function pushPromptStash(
  entries: readonly PromptStashEntry[],
  entry: PromptStashEntry,
  limits?: Readonly<{ maxEntries?: number; maxTotalChars?: number }>
): Readonly<{
  entries: readonly PromptStashEntry[];
  ok: boolean;
  reason?: 'entry-too-large';
}> {
  const { maxEntries = DEFAULT_STASH_MAX_ENTRIES } = limits ?? {};
  const maxTotalChars = Math.max(
    1,
    Math.floor(limits?.maxTotalChars ?? DEFAULT_STASH_MAX_TOTAL_CHARS)
  );
  if (JSON.stringify(entry).length > maxTotalChars) {
    return { entries: [...entries], ok: false, reason: 'entry-too-large' };
  }
  const next = [entry, ...entries.filter(({ id }) => id !== entry.id)].slice(
    0,
    Math.max(1, Math.floor(maxEntries))
  );
  while (next.length > 1 && JSON.stringify(next).length > maxTotalChars) {
    next.pop();
  }
  return { entries: next, ok: true };
}

/** Takes the latest draft, or the one with this id, out of the stash. */
export function popPromptStash(
  entries: readonly PromptStashEntry[],
  id?: string
): Readonly<{
  entries: readonly PromptStashEntry[];
  restored: PromptStashEntry | null;
}> {
  const restored =
    (id ? entries.find((entry) => entry.id === id) : entries[0]) ?? null;
  return { entries: entries.filter((entry) => entry !== restored), restored };
}

type PromptHistoryState = Readonly<{
  entries: readonly PromptDraftSnapshot[];
  index: number;
  liveDraft: PromptDraftSnapshot | null;
}>;

/** Creates the history of sent prompts, with the cursor on the live draft. */
export const createPromptHistoryState = (
  entries: readonly PromptDraftSnapshot[] = []
): PromptHistoryState => ({
  entries: [...entries],
  index: -1,
  liveDraft: null,
});

/** Adds a sent prompt unless it is empty or repeats the last one. */
export function recordPromptHistory(
  state: PromptHistoryState,
  draft: PromptDraftSnapshot,
  maxEntries = 100
): PromptHistoryState {
  if (!draft.message.trim() && draft.attachments.length === 0) return state;
  const identity = (item: PromptDraftSnapshot) =>
    JSON.stringify([item.message, item.pinnedSkillIds, item.slotValues]);
  const last = state.entries.at(-1);
  if (last && identity(last) === identity(draft)) {
    return createPromptHistoryState(state.entries);
  }
  const cap = Math.max(1, Math.floor(maxEntries));
  return createPromptHistoryState([...state.entries, draft].slice(-cap));
}

/** Steps through the history. Going down past the newest prompt brings the live draft back. */
export function navigatePromptHistory(
  state: PromptHistoryState,
  direction: 'down' | 'up',
  currentDraft: PromptDraftSnapshot
): Readonly<{ draft: PromptDraftSnapshot; state: PromptHistoryState }> {
  const { entries, index } = state;
  const isLive = index === -1;
  if (entries.length === 0 || (isLive && direction === 'down')) {
    return { draft: currentDraft, state };
  }
  if (direction === 'down' && index >= entries.length - 1) {
    return {
      draft: state.liveDraft ?? currentDraft,
      state: { entries, index: -1, liveDraft: null },
    };
  }
  const next = isLive
    ? entries.length - 1
    : Math.max(0, index + (direction === 'up' ? -1 : 1));
  return {
    draft: entries[next],
    state: {
      entries,
      index: next,
      liveDraft: isLive ? currentDraft : state.liveDraft,
    },
  };
}

/** Decides whether a pasted text goes into the prompt or becomes an attachment chip. */
export function classifyPromptPaste(
  text: string,
  options: Readonly<{
    bypassAutoFold?: boolean;
    currentLength?: number;
    maxBytes?: number;
    maxChars?: number;
    maxInputChars?: number;
    maxLines?: number;
  }> = {}
): Readonly<{
  byteLength: number;
  disposition: 'fold' | 'inline';
  lineCount: number;
}> {
  const byteLength = new TextEncoder().encode(text).length;
  const lineCount = text ? text.split(/\r\n|\r|\n/).length : 0;
  const {
    currentLength = 0,
    maxBytes = 32 * 1024,
    maxChars = Number.POSITIVE_INFINITY,
    maxInputChars = 120_000,
    maxLines = 20,
  } = options;
  const isLong =
    byteLength >= maxBytes ||
    text.length >= maxChars ||
    lineCount >= maxLines ||
    currentLength + text.length > maxInputChars;
  return {
    byteLength,
    disposition: isLong && !options.bypassAutoFold ? 'fold' : 'inline',
    lineCount,
  };
}
