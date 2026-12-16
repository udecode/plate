/** Lifecycle status of an AI tool activity step shown during or after a turn. */
export type AIToolActivityStatus = 'done' | 'error' | 'running';

/** Structured tool activity step emitted during a streaming AI turn. */
export type AIToolActivity = Readonly<{
  counts?: Readonly<{ blocks?: number; pages?: number; records?: number }>;
  detail?: string;
  id: string;
  items?: readonly string[];
  label?: string;
  name: string;
  status: AIToolActivityStatus;
}>;

/** Terminal tool activity step guaranteed not to have `status: 'running'`. */
export type SettledAIToolActivity<T extends AIToolActivity = AIToolActivity> =
  Omit<T, 'status'> &
    Readonly<{
      status: Exclude<AIToolActivityStatus, 'running'>;
    }>;

/** Terminal outcome of an AI turn used to settle any in-flight tool steps. */
export type AIToolActivityTurnOutcome = 'aborted' | 'done' | 'error';

/** Options for `finalizeAIToolActivity` and `finalizeAIToolActivities`. */
export type FinalizeAIToolActivitiesOptions = Readonly<{
  /**
   * Turn termination outcome. `'done'` settles in-flight steps to `'done'`;
   * `'error'` and `'aborted'` settle them to `'error'`. Defaults to `'done'`.
   */
  outcome?: AIToolActivityTurnOutcome;
}>;

const TRAILING_ELLIPSIS_RE = /\s*(?:\.{3}|…)\s*$/u;
const LEADING_WORD_RE = /^([A-Za-z]+)(.*)$/u;

const PROGRESSIVE_VERBS: Readonly<
  Record<string, Readonly<{ base: string; past: string }>>
> = {
  analyzing: { base: 'analyze', past: 'Analyzed' },
  calling: { base: 'call', past: 'Called' },
  checking: { base: 'check', past: 'Checked' },
  creating: { base: 'create', past: 'Created' },
  deleting: { base: 'delete', past: 'Deleted' },
  drafting: { base: 'draft', past: 'Drafted' },
  editing: { base: 'edit', past: 'Edited' },
  fetching: { base: 'fetch', past: 'Fetched' },
  finding: { base: 'find', past: 'Found' },
  generating: { base: 'generate', past: 'Generated' },
  loading: { base: 'load', past: 'Loaded' },
  opening: { base: 'open', past: 'Opened' },
  proposing: { base: 'propose', past: 'Proposed' },
  querying: { base: 'query', past: 'Queried' },
  reading: { base: 'read', past: 'Read' },
  refreshing: { base: 'refresh', past: 'Refreshed' },
  running: { base: 'run', past: 'Ran' },
  saving: { base: 'save', past: 'Saved' },
  searching: { base: 'search', past: 'Searched' },
  sending: { base: 'send', past: 'Sent' },
  summarizing: { base: 'summarize', past: 'Summarized' },
  syncing: { base: 'sync', past: 'Synced' },
  updating: { base: 'update', past: 'Updated' },
  verifying: { base: 'verify', past: 'Verified' },
  writing: { base: 'write', past: 'Wrote' },
};

const settleToolLabel = (
  label: string,
  outcome: AIToolActivityTurnOutcome
): string => {
  const trimmed = label.replace(TRAILING_ELLIPSIS_RE, '').trim();

  if (!trimmed) return label;

  const match = LEADING_WORD_RE.exec(trimmed);

  if (match) {
    const [, word, rest] = match;
    const verb = PROGRESSIVE_VERBS[word.toLowerCase()];

    if (verb) {
      if (outcome === 'done') return `${verb.past}${rest}`;
      if (outcome === 'error') return `Could not ${verb.base}${rest}`;

      return `Stopped ${word.toLowerCase()}${rest}`;
    }
  }

  if (outcome === 'done') return trimmed;
  if (outcome === 'error') {
    return /\bfailed$/iu.test(trimmed) ? trimmed : `${trimmed} failed`;
  }

  return /\bstopped$/iu.test(trimmed) ? trimmed : `${trimmed} stopped`;
};

/** Replaces an existing tool activity with the same `id`, or appends it. */
export const upsertAIToolActivity = <T extends AIToolActivity>(
  tools: readonly T[],
  tool: T
): T[] =>
  tools.some((item) => item.id === tool.id)
    ? tools.map((item) => (item.id === tool.id ? tool : item))
    : [...tools, tool];

const isSettledTool = <T extends AIToolActivity>(
  tool: T
): tool is T & SettledAIToolActivity<T> => tool.status !== 'running';

const areAllToolsSettled = <T extends AIToolActivity>(
  tools: readonly T[]
): tools is ReadonlyArray<T & SettledAIToolActivity<T>> =>
  tools.every(isSettledTool);

/**
 * Settles a single in-flight (`status: 'running'`) tool activity step to a
 * terminal status (`'done'` or `'error'`) with a past-tense or terminal label.
 * Steps already in `'done'` or `'error'` are returned untouched.
 */
export const finalizeAIToolActivity = <T extends AIToolActivity>(
  tool: T,
  options?: FinalizeAIToolActivitiesOptions
): SettledAIToolActivity<T> => {
  if (isSettledTool(tool)) return tool;

  const outcome = options?.outcome ?? 'done';
  const status: Exclude<AIToolActivityStatus, 'running'> =
    outcome === 'done' ? 'done' : 'error';
  const label =
    tool.label !== undefined ? settleToolLabel(tool.label, outcome) : undefined;

  return {
    ...tool,
    ...(label !== undefined ? { label } : {}),
    status,
  };
};

/**
 * Settles every in-flight (`status: 'running'`) tool activity step in a turn
 * when the turn finishes, errors, or aborts. Returns the input array unchanged
 * when no step is running.
 */
export const finalizeAIToolActivities = <T extends AIToolActivity>(
  tools: readonly T[],
  options?: FinalizeAIToolActivitiesOptions
): ReadonlyArray<SettledAIToolActivity<T>> => {
  if (areAllToolsSettled(tools)) return tools;

  return tools.map((tool) => finalizeAIToolActivity(tool, options));
};
