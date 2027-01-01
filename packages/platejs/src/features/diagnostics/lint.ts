import {
  componentFacet,
  decorationFacet,
  definePlugin,
  type Editor,
  editorOf,
  type ElementNode,
  ends,
  type FacetNode,
  getPluginStore,
  hasEdits,
  lifecycleFacet,
  type NodeKey,
  pluginStoreFacet,
  point,
  provide,
  rangeOf,
  type Receipt,
  replace,
  select,
  selectionOf,
  type Span,
  type StateStore,
  type Transaction,
  visitBlocks,
} from '../../core';
import { recall } from '../../core/recall';
import {
  given,
  isPromiseLike,
  isTouching,
  neighborOf,
  project,
  type Projection,
  showFindings,
  toError,
} from './shared';
import { SEVERITY_RANK } from './types';

/** A replacement option on a finding, with an optional UI button label. */
export type LintFix = Readonly<{
  label?: string;
  text: string;
}>;

/** A live diagnostic produced for one text block, with no stored offsets. */
export type LintFinding = Readonly<{
  fixes: readonly LintFix[];
  id: string;
  message: string;
  ruleId: string;
  severity: 'error' | 'info' | 'warning';
  text: string;
}>;

/** A rule's match: UTF-16 offsets into the checked text, a message and fixes. */
export type LintMatch = Readonly<{
  end: number;
  fixes?: ReadonlyArray<LintFix | string>;
  message: string;
  start: number;
}>;

/** A sync or async content check that runs on one text block at a time. */
export type LintRule = Readonly<{
  check: (
    text: string,
    context: Readonly<{
      block: ElementNode;
      editor: Editor;
      signal: AbortSignal;
    }>
  ) => Iterable<LintMatch> | PromiseLike<Iterable<LintMatch>>;
  id: string;
  severity: LintFinding['severity'];
}>;

/** Public reactive state for `LintPlugin`. */
export type LintPluginState = Readonly<{
  active: boolean;
  error: Error | null;
  rules: readonly LintRule[];
  version: number;
}>;

/** Configuration options for the document lint plugin. */
export interface LintOptions {
  readonly component?: unknown;
  readonly decorate?: Readonly<{
    readonly attributes?: Readonly<Record<string, string>>;
  }>;
  readonly initialState?: Partial<LintPluginState>;
  readonly rules?: readonly LintRule[];
  readonly [key: string]: unknown;
}

/** Read API exposed by the lint plugin for querying and running rules. */
export type LintApi = Readonly<{
  at: () => readonly LintFinding[];
  clear: () => void;
  dismiss: (id: string) => boolean;
  findings: () => readonly LintFinding[];
  range: (id: string) => Span | null;
  run: (rules?: readonly LintRule[]) => readonly LintFinding[];
}>;

/** Commands exposed by the lint plugin to fix or navigate findings. */
export type LintCommands = Readonly<{
  fix: (id: string, index?: number, tx?: Transaction) => boolean;
  move: (delta: -1 | 1, tx?: Transaction) => boolean;
  select: (id: string, tx?: Transaction) => boolean;
}>;

const NO_FINDINGS: readonly LintFinding[] = Object.freeze([]);
const NO_ENTRIES: readonly LintEntry[] = [];

/** A finding with its place in the text of a block. */
interface StoredMatch {
  readonly end: number;
  readonly finding: LintFinding;
  readonly ruleIndex: number;
  readonly start: number;
}
interface LintEntry extends StoredMatch {
  readonly blockKey: NodeKey;
  readonly range: Span;
}
interface BlockRecord {
  readonly byRule: Map<number, readonly StoredMatch[]>;
  dismissed: readonly StoredMatch[];
  /** Rules read it too, so another one is another check, whatever its text. */
  readonly node: ElementNode;
  readonly text: string;
}
/** What one rule still has to do. At most four blocks run at once. */
interface Queue {
  readonly accepted: Map<
    NodeKey,
    Readonly<{ matches: readonly StoredMatch[]; node: ElementNode }>
  >;
  readonly edited: Map<NodeKey, () => boolean>;
  edits: number;
  readonly running: Map<NodeKey, AbortController>;
  readonly waiting: Map<NodeKey, () => boolean>;
}
type LintController = ReturnType<typeof createLintController>;

const LINT_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<Editor, LintController>();

const isTx = (target: Editor | Transaction): target is Transaction =>
  'step' in target && 'start' in target;
const runtimeOf = (target: Editor | Transaction) =>
  LINT_RUNTIMES.get(editorOf(target));
const txOf = (target: Editor | Transaction) =>
  isTx(target) ? target : undefined;

const normalizeFix = (fix: LintFix | string): LintFix =>
  typeof fix === 'string'
    ? { text: fix }
    : given({ label: fix.label, text: fix.text });

function projectBlocks(editor: Editor): Projection[] {
  const all: Projection[] = [];
  visitBlocks(editor, undefined, (block) => {
    all.push(project(editor.state, block));
  });
  return all;
}
/** Where a finding is in an update, or null once the update changed something in it. */
function placeIn({ start, state }: Transaction, range: Span): Span | null {
  if (state.doc === start.doc) return range;
  const { conflicts, deleted, pieces } = state.doc.locate(
    start.doc.anchor(range)
  );
  return pieces.length === 1 && !deleted.length && !conflicts.length
    ? pieces[0]
    : null;
}

/** Moves matches along with an edit of their text, and leaves out the ones that it touched. */
function moveMatches(
  matches: readonly StoredMatch[],
  before: string,
  after: string
): readonly StoredMatch[] {
  const shared = Math.min(before.length, after.length);
  let from = 0;
  while (from < shared && before[from] === after[from]) from += 1;
  let to = before.length;
  const by = after.length - to;
  while (to > from && to + by > from && before[to - 1] === after[to + by - 1]) {
    to -= 1;
  }
  return matches.flatMap((match) =>
    to <= match.start
      ? { ...match, end: match.end + by, start: match.start + by }
      : from >= match.end
        ? match
        : []
  );
}

/** Whether two matches say the same of the same place. */
const isSame = (
  a: StoredMatch,
  b: Readonly<{
    end: number;
    finding: Pick<LintFinding, 'message' | 'ruleId' | 'text'>;
    start: number;
  }>
): boolean =>
  a.start === b.start &&
  a.end === b.end &&
  a.finding.ruleId === b.finding.ruleId &&
  a.finding.message === b.finding.message &&
  a.finding.text === b.finding.text;

function createLintController(editor: Editor) {
  const state = getPluginStore(
    editor,
    'lint'
  ) as unknown as StateStore<LintPluginState>;
  const records = new Map<NodeKey, BlockRecord>();
  const queues = new Map<number, Queue>();
  const listeners = new Set<() => void>();
  let entries: readonly LintEntry[] = [];
  let findings = NO_FINDINGS;
  let lastAt = NO_FINDINGS;
  let currentRules: readonly LintRule[] | null = null;
  let isDisposed = false;
  let seq = 0;

  const bumpVersion = () => {
    state.set('version', state.get('version') + 1);
    for (const listener of listeners) listener();
  };
  /** What somebody edits goes first, and each fourth turn is for the rest. Returns whether a rule answered at once. */
  const drain = (queue: Queue): boolean => {
    let hasAnswers = false;
    while (queue.running.size < 4) {
      const isEdit =
        queue.edited.size > 0 && (queue.edits < 3 || !queue.waiting.size);
      const pending = isEdit ? queue.edited : queue.waiting;
      const [next] = pending;
      if (!next) break;
      pending.delete(next[0]);
      queue.edits = isEdit ? queue.edits + 1 : 0;
      if (next[1]()) hasAnswers = true;
    }
    return hasAnswers;
  };
  /** Stops what runs or waits for a block. */
  const cancel = (queue: Queue, key: NodeKey) => {
    queue.running.get(key)?.abort();
    for (const list of [queue.running, queue.waiting, queue.edited]) {
      list.delete(key);
    }
  };
  const reset = () => {
    for (const { running } of queues.values()) {
      for (const controller of running.values()) controller.abort();
    }
    queues.clear();
    records.clear();
  };
  const rebuild = (blocks = projectBlocks(editor)) => {
    entries = blocks.flatMap(({ block: { key }, spanOf }) =>
      [...(records.get(key)?.byRule.values() ?? [])]
        .flat()
        .sort(
          (a, b) =>
            a.start - b.start || a.end - b.end || a.ruleIndex - b.ruleIndex
        )
        .flatMap((match) => {
          const range = spanOf(match.start, match.end);
          return range ? { ...match, blockKey: key, range } : [];
        })
    );
    findings = entries.length
      ? Object.freeze(entries.map(({ finding }) => finding))
      : NO_FINDINGS;
  };

  const evaluateBlock = (
    { block, spanOf, text }: Projection,
    rules: readonly LintRule[],
    prior?: BlockRecord,
    isQuiet = false
  ) => {
    const { key, node } = block;
    const record: BlockRecord = {
      byRule: new Map(),
      dismissed: prior ? moveMatches(prior.dismissed, prior.text, text) : [],
      node,
      text,
    };
    records.set(key, record);
    for (const [ruleIndex, rule] of rules.entries()) {
      const queue = recall(queues, ruleIndex, () => ({
        accepted: new Map(),
        edited: new Map(),
        edits: 0,
        running: new Map(),
        waiting: new Map(),
      }));
      cancel(queue, key);
      const accepted = queue.accepted.get(key);
      if (accepted?.node === node) {
        record.byRule.set(
          ruleIndex,
          accepted.matches.filter(
            (match) => !record.dismissed.some((each) => isSame(each, match))
          )
        );
        continue;
      }
      const convert = (found: Iterable<LintMatch>) => {
        // A finding that an edit only moved keeps its id.
        const known = prior
          ? [
              ...moveMatches(
                prior.byRule.get(ruleIndex) ?? [],
                prior.text,
                text
              ),
            ]
          : [];
        const matches: StoredMatch[] = [];
        for (const match of found) {
          const { end, message, start } = match;
          if (!spanOf(start, end)) continue;
          const said = {
            end,
            finding: { message, ruleId: rule.id, text: text.slice(start, end) },
            start,
          };
          const isSaid = (each: StoredMatch) => isSame(each, said);
          if (record.dismissed.some(isSaid)) continue;
          const at = known.findIndex(isSaid);
          const [was] = at === -1 ? [] : known.splice(at, 1);
          const finding: LintFinding = Object.freeze({
            fixes: Object.freeze((match.fixes ?? []).map(normalizeFix)),
            id: was?.finding.id ?? `lint:${(seq += 1)}:${rule.id}`,
            severity: rule.severity,
            ...said.finding,
          });
          matches.push({ end, finding, ruleIndex, start });
        }
        return matches;
      };
      const run = (): boolean => {
        const controller = new AbortController();
        const { signal } = controller;
        const isCurrent = () =>
          !isDisposed &&
          !signal.aborted &&
          records.get(key) === record &&
          queues.get(ruleIndex) === queue;
        const fail = (error: unknown) => {
          if (isCurrent()) state.set('error', toError(error));
        };
        try {
          const found = rule.check(text, { block: node, editor, signal });
          if (!isPromiseLike(found)) {
            record.byRule.set(ruleIndex, convert(found));
            return true;
          }
          queue.running.set(key, controller);
          Promise.resolve(found)
            .then((result) => {
              if (!isCurrent()) return;
              const matches = convert(result);
              queue.accepted.set(key, { matches, node });
              record.byRule.set(ruleIndex, matches);
              rebuild();
              bumpVersion();
            })
            .catch(fail)
            .finally(() => {
              if (queue.running.get(key) !== controller) return;
              queue.running.delete(key);
              if (!drain(queue)) return;
              rebuild();
              bumpVersion();
            });
        } catch (error) {
          if (isQuiet || prior) queueMicrotask(() => fail(error));
          else fail(error);
        }
        return false;
      };
      if (prior) queue.edited.set(key, run);
      else {
        queue.waiting.set(key, run);
        drain(queue);
      }
    }
  };
  const evaluateAll = (rules: readonly LintRule[], isQuiet = false) => {
    currentRules = rules;
    reset();
    state.set('error', null);
    const blocks = projectBlocks(editor);
    for (const each of blocks) evaluateBlock(each, rules, undefined, isQuiet);
    rebuild(blocks);
    if (!isQuiet) bumpVersion();
  };
  /** The findings now, or none while the plugin is off. */
  const live = () => {
    if (!state.get('active')) return NO_ENTRIES;
    const rules = state.get('rules');
    if (rules !== currentRules) evaluateAll(rules, true);
    return entries;
  };
  /** The finding of an id with its place, which an update that is still open can have moved. */
  const find = (id: string, tx?: Transaction): LintEntry | undefined => {
    const entry = live().find(({ finding }) => finding.id === id);
    const range = entry && tx ? placeIn(tx, entry.range) : entry?.range;
    return entry && range ? { ...entry, range } : undefined;
  };
  /** Edits in the update of somebody else, or in one of its own. */
  const apply = (
    run: (tx: Transaction) => void,
    tx?: Transaction,
    meta?: Parameters<Editor['updateResult']>[1]
  ) => {
    if (!tx) return editor.updateResult(run, meta).status;
    run(tx);
    return 'committed' as const;
  };

  return {
    at: () => {
      const range = rangeOf(selectionOf(editor));
      const caret = range && ends({ anchor: range.focus, focus: range.focus });
      if (!caret || (caret.root && caret.root !== 'main')) return NO_FINDINGS;
      const now = live()
        .filter((entry) => isTouching(ends(entry.range), caret))
        .sort(
          (a, b) =>
            SEVERITY_RANK[b.finding.severity] -
              SEVERITY_RANK[a.finding.severity] ||
            a.range.anchor.pos - b.range.anchor.pos ||
            a.ruleIndex - b.ruleIndex
        )
        .map(({ finding }) => finding);
      if (
        now.length !== lastAt.length ||
        now.some((finding, i) => finding !== lastAt[i])
      ) {
        lastAt = now.length ? Object.freeze(now) : NO_FINDINGS;
      }
      return lastAt;
    },
    clear: () => {
      reset();
      entries = [];
      findings = NO_FINDINGS;
      state.set('active', false);
      state.set('error', null);
      bumpVersion();
    },
    dismiss: (id: string) => {
      const entry = find(id);
      const record = entry && records.get(entry.blockKey);
      if (!record) return false;
      const { ruleIndex } = entry;
      record.dismissed = [...record.dismissed, entry];
      record.byRule.set(
        ruleIndex,
        (record.byRule.get(ruleIndex) ?? []).filter(
          ({ finding }) => finding.id !== id
        )
      );
      rebuild();
      bumpVersion();
      return true;
    },
    dispose: () => {
      isDisposed = true;
      reset();
      listeners.clear();
    },
    entries: live,
    findings: () => (live().length ? findings : NO_FINDINGS),
    fix: (id: string, index = 0, tx?: Transaction) => {
      const entry = find(id, tx);
      const fix = entry?.finding.fixes[index];
      if (!entry || !fix) return false;
      const { from, root, to } = ends(entry.range);
      const edit = (into: Transaction) => {
        replace(into, from, to, root, fix.text ? [{ text: fix.text }] : []);
        select(into, point(from + fix.text.length, root));
      };
      return apply(edit, tx, { merge: false }) === 'committed';
    },
    move: (delta: -1 | 1, tx?: Transaction) => {
      const all = live().flatMap(
        ({ range }) => (tx ? placeIn(tx, range) : range) ?? []
      );
      if (!all.length) return false;
      const at = rangeOf(selectionOf(tx ?? editor));
      const next = neighborOf(
        all.map((range) => ends(range)),
        at && ends(at),
        delta,
        true
      );
      return apply((into) => select(into, all[next]), tx) !== 'refused';
    },
    onCommit: (receipt: Receipt) => {
      if (!hasEdits(receipt) || !state.get('active')) return;
      const rules = state.get('rules');
      if (!currentRules) {
        bumpVersion();
        return;
      }
      if (rules !== currentRules) {
        evaluateAll(rules);
        return;
      }
      const blocks = projectBlocks(editor);
      const keys = new Set(blocks.map(({ block }) => block.key));
      for (const key of records.keys()) {
        if (keys.has(key)) continue;
        for (const queue of queues.values()) {
          cancel(queue, key);
          queue.accepted.delete(key);
        }
        records.delete(key);
      }
      for (const each of blocks) {
        const prior = records.get(each.block.key);
        if (prior?.node === each.block.node) continue;
        evaluateBlock(
          each,
          rules,
          prior ?? {
            byRule: new Map(),
            dismissed: [],
            node: each.block.node,
            text: '',
          }
        );
      }
      for (const queue of queues.values()) drain(queue);
      rebuild(blocks);
      bumpVersion();
    },
    range: (id: string) => find(id)?.range ?? null,
    run: (rules?: readonly LintRule[]) => {
      if (rules) state.set('rules', rules);
      state.set('active', true);
      evaluateAll(rules ?? state.get('rules'));
      return findings;
    },
    select: (id: string, tx?: Transaction) => {
      const range = find(id, tx)?.range;
      return !!range && apply((into) => select(into, range), tx) !== 'refused';
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Returns active lint findings intersecting the current caret on `editor`. */
export const lintAt = (editor: Editor): readonly LintFinding[] =>
  runtimeOf(editor)?.at() ?? NO_FINDINGS;
/** Clears all lint findings, dismissals, and active state on `editor`. */
export const lintClear = (editor: Editor): void => runtimeOf(editor)?.clear();
/** Dismisses a single lint finding by `id` on `editor`. */
export const lintDismiss = (editor: Editor, id: string): boolean =>
  runtimeOf(editor)?.dismiss(id) ?? false;
/** Returns all active lint findings on `editor`. */
export const lintFindings = (editor: Editor): readonly LintFinding[] =>
  runtimeOf(editor)?.findings() ?? NO_FINDINGS;
/** Returns the live document span for lint finding `id` on `editor`, or `null`. */
export const lintRange = (editor: Editor, id: string): Span | null =>
  runtimeOf(editor)?.range(id) ?? null;
/** Runs lint rules (optionally replacing the configured rule list) on `editor`. */
export const lintRun = (
  editor: Editor,
  rules?: readonly LintRule[]
): readonly LintFinding[] => runtimeOf(editor)?.run(rules) ?? NO_FINDINGS;
/** Applies the fix at `index` for lint finding `id` on `target` (editor or active transaction). */
export function lintFix(
  target: Editor | Transaction,
  id: string,
  index?: number
): boolean {
  if (!isTx(target) && target.readOnly) {
    throw new Error('Cannot fix lint findings in a read-only view');
  }
  return runtimeOf(target)?.fix(id, index, txOf(target)) ?? false;
}
/** Moves selection to the next (`1`) or previous (`-1`) lint finding on `target`. */
export const lintMove = (
  target: Editor | Transaction,
  delta: -1 | 1
): boolean => runtimeOf(target)?.move(delta, txOf(target)) ?? false;
/** Selects the document range of lint finding `id` on `target`. */
export const lintSelect = (target: Editor | Transaction, id: string): boolean =>
  runtimeOf(target)?.select(id, txOf(target)) ?? false;

/** Headless plugin providing document lint rules, decorations, and fix commands. */
export const LintPlugin = definePlugin<LintOptions>({
  build: ({ options }) => {
    const nodes: FacetNode[] = [
      provide(pluginStoreFacet, {
        initialState: (): LintPluginState => ({
          active: options.initialState?.active ?? true,
          error: options.initialState?.error ?? null,
          rules: options.initialState?.rules ?? options.rules ?? [],
          version: options.initialState?.version ?? 0,
        }),
        key: 'lint',
      }),
      provide(lifecycleFacet, {
        key: 'lint',
        mount: ({ editor }) => {
          const controller = createLintController(editor);
          LINT_RUNTIMES.set(editor, controller);
          return () => {
            controller.dispose();
            if (LINT_RUNTIMES.get(editor) === controller) {
              LINT_RUNTIMES.delete(editor);
            }
          };
        },
        onCommit: ({ editor, receipt }) => runtimeOf(editor)?.onCommit(receipt),
      }),
      provide(
        decorationFacet,
        showFindings({
          pluginKey: 'lint',
          read: (editor) =>
            (runtimeOf(editor)?.entries() ?? []).map(({ finding, range }) => ({
              attrs: {
                ...options.decorate?.attributes,
                'data-lint-rule': finding.ruleId,
                'data-lint-severity': finding.severity,
              },
              id: finding.id,
              range,
              severity: finding.severity,
            })),
          subscribe: (editor, listener) =>
            runtimeOf(editor)?.subscribe(listener),
          versionOf: (editor) => runtimeOf(editor)?.entries(),
        })
      ),
    ];
    if (options.component != null) {
      nodes.push(
        provide(componentFacet, { component: options.component, type: 'lint' })
      );
    }
    return nodes;
  },
  key: 'lint',
  options: { decorate: undefined, rules: [] },
});
