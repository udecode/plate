import {
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
  type Path,
  type Range,
} from '../../core';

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

/** Public reactive state for `BaseLintPlugin`. */
export type LintPluginState = Readonly<{
  active: boolean;
  error: Error | null;
  rules: readonly LintRule[];
  version: number;
}>;

export interface BaseLintOptions {
  readonly component?: unknown;
  readonly decorate?: unknown;
  readonly initialState?: Partial<LintPluginState>;
  readonly rules?: readonly LintRule[];
  readonly [key: string]: unknown;
}

const DEFAULT_LINT_OPTIONS: BaseLintOptions = { rules: [] };
const NO_FINDINGS: readonly LintFinding[] = Object.freeze([]);

const SEVERITY_RANK: Readonly<Record<LintFinding['severity'], number>> = {
  error: 3,
  info: 1,
  warning: 2,
};

function normalizeFix(fix: LintFix | string): LintFix {
  if (typeof fix === 'string') return { text: fix };
  return fix.label === undefined
    ? { text: fix.text }
    : { label: fix.label, text: fix.text };
}

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as Partial<PromiseLike<T>>).then === 'function'
  );
}

function resolveBlockOffset(
  node: ElementNode,
  blockPath: Path,
  offset: number
): { readonly offset: number; readonly path: Path } | null {
  let cursor = 0;
  let last: { readonly offset: number; readonly path: Path } | null = null;
  const walk = (
    list: readonly Descendant[],
    prefix: Path
  ): { readonly offset: number; readonly path: Path } | null => {
    for (let i = 0; i < list.length; i += 1) {
      const child = list[i];
      const path = [...prefix, i];
      if (isTextNode(child)) {
        const next = cursor + child.text.length;
        if (offset >= cursor && offset <= next) {
          return { offset: offset - cursor, path };
        }
        last = { offset: child.text.length, path };
        cursor = next;
      } else if (isElementNode(child)) {
        const found = walk(child.children, path);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(node.children, blockPath) ?? last;
}

interface StoredLintEntry {
  readonly finding: LintFinding;
  readonly range: Range;
}

export type LintApi = Readonly<{
  at: () => readonly LintFinding[];
  clear: () => void;
  dismiss: (id: string) => boolean;
  findings: () => readonly LintFinding[];
  range: (id: string) => Range | null;
  run: (rules?: readonly LintRule[]) => readonly LintFinding[];
}>;

export const BaseLintPlugin = definePlugin({
  api: ({ editor, options, state }): LintApi => {
    let entries: readonly StoredLintEntry[] = [];
    let findingsSnapshot: readonly LintFinding[] = NO_FINDINGS;
    const dismissed = new Set<string>();

    const evaluateSync = (
      rules: readonly LintRule[]
    ): readonly LintFinding[] => {
      const controller = new globalThis.AbortController();
      const nextEntries: StoredLintEntry[] = [];
      const blocks = editor.read.children();
      let seq = 0;

      for (let i = 0; i < blocks.length; i += 1) {
        const block = blocks[i];
        if (!isElementNode(block)) continue;
        const text = getPlainText([block]);
        for (const rule of rules) {
          const result = rule.check(text, {
            block,
            editor,
            signal: controller.signal,
          });
          if (isPromiseLike(result)) continue;
          for (const match of result) {
            const start = resolveBlockOffset(block, [i], match.start);
            const end = resolveBlockOffset(block, [i], match.end);
            if (!start || !end) continue;
            seq += 1;
            const id = `lint:${seq}:${rule.id}`;
            if (dismissed.has(id)) continue;
            const finding: LintFinding = Object.freeze({
              fixes: Object.freeze((match.fixes ?? []).map(normalizeFix)),
              id,
              message: match.message,
              ruleId: rule.id,
              severity: rule.severity,
              text: text.slice(match.start, match.end),
            });
            nextEntries.push({
              finding,
              range: Object.freeze({ anchor: start, focus: end }),
            });
          }
        }
      }

      entries = nextEntries;
      findingsSnapshot =
        nextEntries.length === 0
          ? NO_FINDINGS
          : Object.freeze(nextEntries.map((e) => e.finding));
      return findingsSnapshot;
    };

    const getRules = (): readonly LintRule[] => {
      const fromState = state.get('rules');
      if (fromState.length > 0) return fromState;
      return options.initialState?.rules ?? options.rules ?? [];
    };

    return {
      at: (): readonly LintFinding[] => {
        if (!state.get('active')) return NO_FINDINGS;
        const selection = editor.read.selection();
        if (!selection || !('focus' in selection)) return NO_FINDINGS;
        const { focus } = selection;
        const matched = entries
          .filter(
            (e) =>
              e.range.anchor.path.join('.') === focus.path.join('.') &&
              focus.offset >= e.range.anchor.offset &&
              focus.offset <= e.range.focus.offset
          )
          .map((e) => e.finding)
          .sort(
            (a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]
          );
        return matched.length === 0 ? NO_FINDINGS : Object.freeze(matched);
      },
      clear: (): void => {
        entries = [];
        findingsSnapshot = NO_FINDINGS;
        dismissed.clear();
        state.set('active', false);
        state.set('version', state.get('version') + 1);
      },
      dismiss: (id: string): boolean => {
        if (!state.get('active')) return false;
        const before = entries.length;
        dismissed.add(id);
        entries = entries.filter((e) => e.finding.id !== id);
        if (entries.length === before) return false;
        findingsSnapshot =
          entries.length === 0
            ? NO_FINDINGS
            : Object.freeze(entries.map((e) => e.finding));
        state.set('version', state.get('version') + 1);
        return true;
      },
      findings: (): readonly LintFinding[] => {
        if (!state.get('active')) return NO_FINDINGS;
        return findingsSnapshot;
      },
      range: (id: string): Range | null => {
        if (!state.get('active')) return null;
        return entries.find((e) => e.finding.id === id)?.range ?? null;
      },
      run: (rules?: readonly LintRule[]): readonly LintFinding[] => {
        const activeRules = rules ?? getRules();
        if (rules !== undefined) {
          state.set('rules', rules);
        }
        dismissed.clear();
        state.set('active', true);
        const list = evaluateSync(activeRules);
        state.set('version', state.get('version') + 1);
        return list;
      },
    };
  },
  commands: ({ editor, state }) => ({
    fix: (id: string, index = 0): boolean => {
      if (!state.get('active')) return false;
      const lint = editor.plugin(BaseLintPlugin);
      const finding = (
        lint.api.findings?.() as readonly LintFinding[] | undefined
      )?.find((f) => f.id === id);
      const fix = finding?.fixes[index];
      const range = lint.api.range?.(id) as Range | null | undefined;
      if (!fix || !range) return false;
      const len = range.focus.offset - range.anchor.offset;
      const commit = editor.tx((tx) => {
        if (len > 0) {
          tx.deleteText(range.anchor.path, range.anchor.offset, len);
        }
        if (fix.text.length > 0) {
          tx.insertText(range.anchor.path, range.anchor.offset, fix.text);
        }
      });
      return commit !== null;
    },
    move: (_delta: -1 | 1): boolean => false,
    select: (id: string): boolean => {
      const lint = editor.plugin(BaseLintPlugin);
      const range = lint.api.range?.(id) as Range | null | undefined;
      if (!range) return false;
      editor.tx((tx) => {
        tx.setSelection({
          anchor: { offset: range.anchor.offset, path: range.anchor.path },
          focus: { offset: range.focus.offset, path: range.focus.path },
          kind: 'text',
        });
      });
      return true;
    },
  }),
  key: 'lint',
  options: DEFAULT_LINT_OPTIONS,
  stateFields: (): LintPluginState => ({
    active: true,
    error: null,
    rules: [],
    version: 0,
  }),
});
