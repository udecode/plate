type AIToolActivityStatus = 'done' | 'error' | 'running';

/** What one call of a tool shows to people. */
export type AIToolActivity = Readonly<{
  counts?: Readonly<{ blocks?: number; pages?: number; records?: number }>;
  detail?: string;
  id: string;
  items?: readonly string[];
  /** What the tool does now, such as "Reading the page". */
  label?: string;
  name: string;
  status: AIToolActivityStatus;
}>;
/** An activity that ended. */
type SettledAIToolActivity<T extends AIToolActivity = AIToolActivity> = Omit<
  T,
  'status'
> &
  Readonly<{ status: Exclude<AIToolActivityStatus, 'running'> }>;

/** How the turn ended that a call belongs to. */
export type AIToolActivityTurnOutcome = 'aborted' | 'done' | 'error';
type FinalizeAIToolActivitiesOptions = Readonly<{
  outcome?: AIToolActivityTurnOutcome;
}>;

/** Verbs of labels, with what they are after the tool ended: `[now, to do it, done]`. */
const VERBS =
  'analyzing:analyze:Analyzed calling:call:Called checking:check:Checked creating:create:Created deleting:delete:Deleted drafting:draft:Drafted editing:edit:Edited fetching:fetch:Fetched finding:find:Found generating:generate:Generated loading:load:Loaded opening:open:Opened proposing:propose:Proposed querying:query:Queried reading:read:Read refreshing:refresh:Refreshed running:run:Ran saving:save:Saved searching:search:Searched sending:send:Sent summarizing:summarize:Summarized syncing:sync:Synced updating:update:Updated verifying:verify:Verified writing:write:Wrote';
let verbs: ReadonlyMap<string, readonly string[]> | undefined;
function verbOf(word: string): readonly string[] | undefined {
  verbs ??= new Map(
    VERBS.split(' ').map((row) => {
      const [now = '', ...rest] = row.split(':');
      return [now, rest];
    })
  );
  return verbs.get(word);
}

const ENDINGS = { aborted: 'stopped', error: 'failed' } as const;
function labelAfter(label: string, outcome: AIToolActivityTurnOutcome): string {
  const plain = label.replace(/\s*(?:\.{3}|…)\s*$/u, '').trim();
  if (!plain) return label;
  const [, word = '', rest = ''] = /^([a-z]*)(.*)$/isu.exec(plain) ?? [];
  const now = word.toLowerCase();
  const [base, past] = verbOf(now) ?? [];
  if (outcome === 'done') return past ? past + rest : plain;
  if (base) {
    return outcome === 'error'
      ? `Could not ${base}${rest}`
      : `Stopped ${now}${rest}`;
  }
  const ending = ENDINGS[outcome];
  return new RegExp(String.raw`\b${ending}$`, 'iu').test(plain)
    ? plain
    : `${plain} ${ending}`;
}

/** Adds an activity, or puts it in the place of the one with its id. */
export const upsertAIToolActivity = <T extends AIToolActivity>(
  tools: readonly T[],
  tool: T
): T[] =>
  tools.some(({ id }) => id === tool.id)
    ? tools.map((each) => (each.id === tool.id ? tool : each))
    : [...tools, tool];

/** Ends an activity that still runs, and says so in its label. */
export const finalizeAIToolActivity = <T extends AIToolActivity>(
  tool: T,
  { outcome = 'done' }: FinalizeAIToolActivitiesOptions = {}
): SettledAIToolActivity<T> =>
  (tool.status === 'running'
    ? {
        ...tool,
        ...(tool.label !== undefined && {
          label: labelAfter(tool.label, outcome),
        }),
        status: outcome === 'done' ? 'done' : 'error',
      }
    : tool) as SettledAIToolActivity<T>;

/** Ends all activities that still run. Gives the same list when there are none. */
export const finalizeAIToolActivities = <T extends AIToolActivity>(
  tools: readonly T[],
  options?: FinalizeAIToolActivitiesOptions
): ReadonlyArray<SettledAIToolActivity<T>> =>
  tools.some(({ status }) => status === 'running')
    ? tools.map((tool) => finalizeAIToolActivity(tool, options))
    : (tools as unknown as ReadonlyArray<SettledAIToolActivity<T>>);
