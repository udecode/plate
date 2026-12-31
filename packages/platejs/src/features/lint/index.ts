import {
  type Block,
  componentFacet,
  type DecorationEntry,
  decorationFacet,
  definePlugin,
  type Editor,
  editorOf,
  type ElementNode,
  ends,
  type FacetNode,
  getPluginStore,
  hasEdits,
  hasPlugin,
  lifecycleFacet,
  type NodeKey,
  pluginStoreFacet,
  point,
  provide,
  rangeOf,
  type Receipt,
  replace,
  runsIn,
  select,
  selectionOf,
  span,
  type Span,
  type StateStore,
  type Transaction,
  visitBlocks,
} from '../../core';
import { selectionRoot } from '../../core/tree-selection';

type Decoration =
  ReturnType<DecorationEntry['decorate']> extends Iterable<infer D> ? D : never;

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

const DEFAULT_LINT_OPTIONS: LintOptions = {
  decorate: undefined,
  rules: [],
};

const NO_FINDINGS: readonly LintFinding[] = Object.freeze([]);

const SEVERITY_RANK: Readonly<Record<LintFinding['severity'], number>> = {
  error: 3,
  info: 1,
  warning: 2,
};

interface TextSegment {
  readonly docFrom: number;
  readonly docTo: number;
  readonly textEnd: number;
  readonly textStart: number;
}

interface ProjectedBlock {
  readonly block: Block;
  readonly segments: readonly TextSegment[];
  readonly text: string;
}

interface StoredMatch {
  readonly end: number;
  readonly finding: LintFinding;
  readonly ruleIndex: number;
  readonly start: number;
}

interface StoredLintEntry {
  readonly blockKey: NodeKey;
  readonly end: number;
  readonly finding: LintFinding;
  readonly range: Span;
  readonly ruleIndex: number;
  readonly start: number;
}

interface DismissedSpan {
  readonly end: number;
  readonly message: string;
  readonly ruleId: string;
  readonly start: number;
  readonly text: string;
}

interface BlockLintRecord {
  readonly byRule: Map<number, readonly StoredMatch[]>;
  text: string;
}

interface LintController extends LintApi, LintCommands {
  readonly decorate: (visible: readonly Span[]) => readonly Decoration[];
  readonly dispose: () => void;
  readonly observe: (refresh: () => void) => () => void;
  readonly onCommit: (receipt: Receipt) => void;
}

const LINT_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<Editor, LintController>();

function isTx(target: Editor | Transaction): target is Transaction {
  return 'step' in target && 'start' in target;
}

function getLintStore(editor: Editor): StateStore<LintPluginState> {
  return getPluginStore(
    editor,
    'lint'
  ) as unknown as StateStore<LintPluginState>;
}

function getLintRuntime(
  target: Editor | Transaction
): LintController | undefined {
  const editor = editorOf(target);
  return LINT_RUNTIMES.get(editor);
}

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

function projectBlock(editor: Editor, block: Block): ProjectedBlock {
  const segments: TextSegment[] = [];
  let text = '';
  for (const run of runsIn(
    editor.doc,
    span(block.start, block.end, block.root)
  )) {
    const start = text.length;
    text += run.text;
    segments.push({
      docFrom: run.from,
      docTo: run.to,
      textEnd: text.length,
      textStart: start,
    });
  }
  return { block, segments, text };
}

function mapTextRangeToSpan(
  projected: ProjectedBlock,
  start: number,
  end: number
): Span | null {
  const first = projected.segments.find(
    (seg) => seg.textStart <= start && start < seg.textEnd
  );
  const last = projected.segments.find(
    (seg) => seg.textStart < end && end <= seg.textEnd
  );
  if (!first || !last) return null;
  const from = first.docFrom + (start - first.textStart);
  const to = last.docFrom + (end - last.textStart);
  return from < to ? span(from, to, projected.block.root) : null;
}

function computeTextEditSpan(prevText: string, nextText: string) {
  const minLen = Math.min(prevText.length, nextText.length);
  let prefix = 0;
  while (prefix < minLen && prevText[prefix] === nextText[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  const maxSuffix = minLen - prefix;
  while (
    suffix < maxSuffix &&
    prevText[prevText.length - 1 - suffix] ===
      nextText[nextText.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return {
    delta: nextText.length - prevText.length,
    editEnd: prevText.length - suffix,
    editStart: prefix,
  };
}

function remapSpanThroughEdit(
  start: number,
  end: number,
  edit: Readonly<{ delta: number; editEnd: number; editStart: number }>
): readonly [number, number] | null {
  if (edit.editEnd <= start) {
    return [start + edit.delta, end + edit.delta];
  }
  if (edit.editStart >= end) {
    return [start, end];
  }
  return null;
}

function createLintController(
  editor: Editor,
  options: LintOptions
): LintController {
  const state = getLintStore(editor);
  const configuredAttrs = options.decorate?.attributes ?? {};
  const blockRecords = new Map<NodeKey, BlockLintRecord>();
  const dismissalsByBlock = new Map<NodeKey, DismissedSpan[]>();
  const refreshListeners = new Set<() => void>();

  let entries: readonly StoredLintEntry[] = [];
  let findingsSnapshot: readonly LintFinding[] = NO_FINDINGS;
  let lastAtResult: readonly LintFinding[] = NO_FINDINGS;
  let currentRules: readonly LintRule[] = [];
  let initialized = false;
  let disposed = false;
  let findingSeq = 0;

  type Request = { controller: AbortController; text: string };
  type Queue = {
    accepted: Map<NodeKey, { matches: readonly StoredMatch[]; text: string }>;
    edited: Map<NodeKey, () => void>;
    edits: number;
    running: Map<NodeKey, Request>;
    waiting: Map<NodeKey, () => void>;
  };
  const queues = new Map<number, Queue>();

  const bumpVersion = () => {
    state.set('version', state.get('version') + 1);
    for (const refresh of refreshListeners) refresh();
  };

  const drain = (queue: Queue) => {
    while (queue.running.size < 4) {
      const priority =
        queue.edited.size > 0 && (queue.edits < 3 || queue.waiting.size === 0);
      const pending = priority ? queue.edited : queue.waiting;
      const item = pending.entries().next().value;
      if (!item) break;
      pending.delete(item[0]);
      queue.edits = priority ? queue.edits + 1 : 0;
      item[1]();
    }
  };

  const abortAllBlocks = () => {
    for (const queue of queues.values()) {
      for (const req of queue.running.values()) req.controller.abort();
    }
    queues.clear();
  };

  const collectProjected = (): ProjectedBlock[] => {
    const projected: ProjectedBlock[] = [];
    visitBlocks(editor, undefined, (block) => {
      projected.push(projectBlock(editor, block));
    });
    return projected;
  };

  const rebuildSnapshot = (projectedOverride?: readonly ProjectedBlock[]) => {
    const blocks = projectedOverride ?? collectProjected();
    const nextEntries: StoredLintEntry[] = [];

    for (const projected of blocks) {
      const rec = blockRecords.get(projected.block.key);
      if (!rec || rec.byRule.size === 0) continue;

      const blockMatches: StoredMatch[] = [];
      for (const list of rec.byRule.values()) {
        for (const m of list) blockMatches.push(m);
      }
      blockMatches.sort(
        (a, b) =>
          a.start - b.start || a.end - b.end || a.ruleIndex - b.ruleIndex
      );

      for (const m of blockMatches) {
        const range = mapTextRangeToSpan(projected, m.start, m.end);
        if (!range) continue;
        nextEntries.push({
          blockKey: projected.block.key,
          end: m.end,
          finding: m.finding,
          range,
          ruleIndex: m.ruleIndex,
          start: m.start,
        });
      }
    }

    entries = nextEntries;
    findingsSnapshot =
      nextEntries.length === 0
        ? NO_FINDINGS
        : Object.freeze(nextEntries.map((e) => e.finding));
  };

  const convertMatches = (
    blockKey: NodeKey,
    text: string,
    rule: LintRule,
    ruleIndex: number,
    rawMatches: Iterable<LintMatch>,
    priorMatches: readonly StoredMatch[]
  ): StoredMatch[] => {
    const dismissedList = dismissalsByBlock.get(blockKey);
    const usedPrior = new Set<string>();
    const out: StoredMatch[] = [];

    for (const match of rawMatches) {
      const start = Math.max(0, Math.min(text.length, match.start));
      const end = Math.max(start, Math.min(text.length, match.end));
      if (end <= start) continue;
      const matchedText = text.slice(start, end);

      if (
        dismissedList?.some(
          (d) =>
            d.ruleId === rule.id &&
            d.start === start &&
            d.end === end &&
            d.text === matchedText &&
            d.message === match.message
        )
      ) {
        continue;
      }

      const reused = priorMatches.find(
        (p) =>
          !usedPrior.has(p.finding.id) &&
          p.finding.ruleId === rule.id &&
          p.start === start &&
          p.end === end &&
          p.finding.message === match.message &&
          p.finding.text === matchedText
      );
      let id: string;
      if (reused) {
        ({ id } = reused.finding);
        usedPrior.add(id);
      } else {
        findingSeq += 1;
        id = `lint:${findingSeq}:${rule.id}`;
      }

      const finding: LintFinding = Object.freeze({
        fixes: Object.freeze((match.fixes ?? []).map(normalizeFix)),
        id,
        message: match.message,
        ruleId: rule.id,
        severity: rule.severity,
        text: matchedText,
      });

      out.push({ end, finding, ruleIndex, start });
    }

    return out;
  };

  const evaluateBlock = (
    projected: ProjectedBlock,
    rules: readonly LintRule[],
    priorByRule: ReadonlyMap<number, readonly StoredMatch[]>,
    edited = false,
    deferErrors = false
  ) => {
    const { block, text } = projected;
    const blockKey = block.key;
    const record: BlockLintRecord = { byRule: new Map(), text };
    blockRecords.set(blockKey, record);

    rules.forEach((rule, ruleIndex) => {
      let q = queues.get(ruleIndex);
      if (!q) {
        q = {
          accepted: new Map(),
          edited: new Map(),
          edits: 0,
          running: new Map(),
          waiting: new Map(),
        };
        queues.set(ruleIndex, q);
      }
      const queue = q;
      queue.waiting.delete(blockKey);
      queue.edited.delete(blockKey);
      const active = queue.running.get(blockKey);
      if (active) {
        active.controller.abort();
        queue.running.delete(blockKey);
      }
      const previous = queue.accepted.get(blockKey);
      if (previous && previous.text === text) {
        record.byRule.set(ruleIndex, previous.matches);
        return;
      }

      const run = () => {
        const controller = new AbortController();
        const isCurrent = () =>
          !disposed &&
          !controller.signal.aborted &&
          blockRecords.get(blockKey) === record &&
          queues.get(ruleIndex) === queue;
        const fail = (error: unknown) => {
          if (isCurrent()) {
            state.set(
              'error',
              error instanceof Error ? error : new Error(String(error))
            );
          }
        };
        const normalize = (matches: Iterable<LintMatch>) =>
          convertMatches(
            blockKey,
            text,
            rule,
            ruleIndex,
            matches,
            priorByRule.get(ruleIndex) ?? []
          );

        try {
          const result = rule.check(text, {
            block: block.node,
            editor,
            signal: controller.signal,
          });
          if (!isPromiseLike(result)) {
            record.byRule.set(ruleIndex, normalize(result));
            return;
          }
          queue.running.set(blockKey, { controller, text });
          const finish = () => {
            if (queue.running.get(blockKey)?.controller !== controller) return;
            queue.running.delete(blockKey);
            drain(queue);
          };
          Promise.resolve(result)
            .then((matches) => {
              if (!isCurrent()) return;
              const converted = normalize(matches);
              queue.accepted.set(blockKey, { matches: converted, text });
              record.byRule.set(ruleIndex, converted);
              rebuildSnapshot();
              bumpVersion();
            })
            .catch(fail)
            .finally(finish);
        } catch (error) {
          if (deferErrors || edited) queueMicrotask(() => fail(error));
          else fail(error);
        }
      };

      if (edited) queue.edited.set(blockKey, run);
      else queue.waiting.set(blockKey, run);
      if (!edited) drain(queue);
    });
  };

  const runFullEvaluation = (
    rules: readonly LintRule[],
    opts: { readonly bump?: boolean; readonly clearDismissals?: boolean } = {}
  ): readonly LintFinding[] => {
    currentRules = rules;
    initialized = true;
    abortAllBlocks();
    blockRecords.clear();
    if (opts.clearDismissals !== false) dismissalsByBlock.clear();
    state.set('error', null);

    const blocks = collectProjected();
    const emptyPrior = new Map<number, readonly StoredMatch[]>();
    for (const projected of blocks) {
      evaluateBlock(projected, rules, emptyPrior, false, opts.bump === false);
    }

    rebuildSnapshot(blocks);
    if (opts.bump !== false) bumpVersion();
    return findingsSnapshot;
  };

  const reconcileDocumentChange = () => {
    if (!state.get('active')) return;
    const rules = state.get('rules');
    if (!initialized) {
      bumpVersion();
      return;
    }
    if (rules !== currentRules) {
      runFullEvaluation(rules, { bump: true, clearDismissals: true });
      return;
    }

    const blocks = collectProjected();
    const liveKeys = new Set(blocks.map((b) => b.block.key));

    for (const key of blockRecords.keys()) {
      if (!liveKeys.has(key)) {
        for (const queue of queues.values()) {
          queue.running.get(key)?.controller.abort();
          queue.running.delete(key);
          queue.waiting.delete(key);
          queue.edited.delete(key);
          queue.accepted.delete(key);
        }
        blockRecords.delete(key);
        dismissalsByBlock.delete(key);
      }
    }

    for (const projected of blocks) {
      const existing = blockRecords.get(projected.block.key);
      if (existing && existing.text === projected.text) continue;

      const priorByRule = new Map<number, StoredMatch[]>();
      if (existing) {
        const edit = computeTextEditSpan(existing.text, projected.text);
        const existingDismissed = dismissalsByBlock.get(projected.block.key);
        if (existingDismissed && existingDismissed.length > 0) {
          const remapped: DismissedSpan[] = [];
          for (const d of existingDismissed) {
            const next = remapSpanThroughEdit(d.start, d.end, edit);
            if (next) remapped.push({ ...d, end: next[1], start: next[0] });
          }
          if (remapped.length > 0) {
            dismissalsByBlock.set(projected.block.key, remapped);
          } else {
            dismissalsByBlock.delete(projected.block.key);
          }
        }
        for (const [rIdx, list] of existing.byRule.entries()) {
          const shifted: StoredMatch[] = [];
          for (const m of list) {
            const next = remapSpanThroughEdit(m.start, m.end, edit);
            if (next) shifted.push({ ...m, end: next[1], start: next[0] });
          }
          if (shifted.length > 0) priorByRule.set(rIdx, shifted);
        }
      }

      evaluateBlock(projected, rules, priorByRule, true);
    }

    for (const queue of queues.values()) drain(queue);
    rebuildSnapshot(blocks);
    bumpVersion();
  };

  const ensureSynced = () => {
    if (!state.get('active')) return;
    const rules = state.get('rules');
    if (!initialized || rules !== currentRules) {
      runFullEvaluation(rules, { bump: false, clearDismissals: true });
    }
  };

  return {
    at: (): readonly LintFinding[] => {
      if (!state.get('active')) {
        lastAtResult = NO_FINDINGS;
        return NO_FINDINGS;
      }
      const range = rangeOf(selectionOf(editor));
      const rangeRoot = range ? selectionRoot(range) : undefined;
      if (!range || (rangeRoot && rangeRoot !== 'main')) {
        lastAtResult = NO_FINDINGS;
        return NO_FINDINGS;
      }
      ensureSynced();
      const { pos } = range.focus;
      const matched = entries
        .filter((e) => {
          const { from, to } = ends(e.range);
          return pos >= from && pos <= to;
        })
        .sort(
          (a, b) =>
            SEVERITY_RANK[b.finding.severity] -
              SEVERITY_RANK[a.finding.severity] ||
            a.range.anchor.pos - b.range.anchor.pos ||
            a.ruleIndex - b.ruleIndex
        )
        .map((e) => e.finding);

      if (matched.length === 0) {
        lastAtResult = NO_FINDINGS;
        return NO_FINDINGS;
      }
      if (
        matched.length === lastAtResult.length &&
        matched.every((item, idx) => item === lastAtResult[idx])
      ) {
        return lastAtResult;
      }
      lastAtResult = Object.freeze(matched);
      return lastAtResult;
    },
    clear: () => {
      abortAllBlocks();
      blockRecords.clear();
      dismissalsByBlock.clear();
      entries = [];
      findingsSnapshot = NO_FINDINGS;
      lastAtResult = NO_FINDINGS;
      state.set('active', false);
      state.set('error', null);
      bumpVersion();
    },
    decorate: (visible: readonly Span[]): readonly Decoration[] => {
      ensureSynced();
      if (!state.get('active') || entries.length === 0) return [];
      const ranges =
        visible.length > 0 ? visible : [span(0, editor.doc.size())];
      const out: Decoration[] = [];
      for (const entry of entries) {
        const { from, to, root } = ends(entry.range);
        const isVisible = ranges.some((v) => {
          const ve = ends(v);
          return ve.root === root && to >= ve.from && from <= ve.to;
        });
        if (!isVisible) continue;
        out.push({
          kind: 'mark',
          range: entry.range,
          spec: {
            attrs: {
              ...configuredAttrs,
              'data-lint-rule': entry.finding.ruleId,
              'data-lint-severity': entry.finding.severity,
            },
            tag: 'span',
          },
        });
      }
      return out;
    },
    dismiss: (id: string): boolean => {
      ensureSynced();
      if (!state.get('active')) return false;
      const target = entries.find((e) => e.finding.id === id);
      if (!target) return false;

      let list = dismissalsByBlock.get(target.blockKey);
      if (!list) {
        list = [];
        dismissalsByBlock.set(target.blockKey, list);
      }
      list.push({
        end: target.end,
        message: target.finding.message,
        ruleId: target.finding.ruleId,
        start: target.start,
        text: target.finding.text,
      });

      const rec = blockRecords.get(target.blockKey);
      if (rec) {
        const ruleMatches = rec.byRule.get(target.ruleIndex);
        if (ruleMatches) {
          rec.byRule.set(
            target.ruleIndex,
            ruleMatches.filter((m) => m.finding.id !== id)
          );
        }
      }

      rebuildSnapshot();
      bumpVersion();
      return true;
    },
    dispose: () => {
      disposed = true;
      abortAllBlocks();
      blockRecords.clear();
      dismissalsByBlock.clear();
      refreshListeners.clear();
    },
    findings: (): readonly LintFinding[] => {
      ensureSynced();
      return state.get('active') ? findingsSnapshot : NO_FINDINGS;
    },
    fix: (id: string, index = 0, activeTx?: Transaction): boolean => {
      ensureSynced();
      if (!state.get('active')) return false;
      if (!activeTx && editor.readOnly) {
        throw new Error('Cannot fix lint findings in a read-only view');
      }
      const entry = entries.find((e) => e.finding.id === id);
      const fix = entry?.finding.fixes[index];
      if (!entry || !fix) return false;
      const { from, to, root } = ends(entry.range);
      const apply = (tx: Transaction) => {
        replace(tx, from, to, root, fix.text ? [{ text: fix.text }] : []);
        select(tx, point(from + fix.text.length, root));
      };
      if (activeTx) {
        apply(activeTx);
        return true;
      }
      return (
        editor.updateResult(apply, { merge: false }).status === 'committed'
      );
    },
    move: (delta: -1 | 1, activeTx?: Transaction): boolean => {
      ensureSynced();
      if (!state.get('active') || entries.length === 0) return false;
      const apply = (tx: Transaction) => {
        const sel = rangeOf(selectionOf(tx));
        let idx = delta > 0 ? 0 : entries.length - 1;
        if (sel) {
          const { from, to } = ends(sel);
          const exact = entries.findIndex((e) => {
            const ee = ends(e.range);
            return ee.from === from && ee.to === to;
          });
          if (exact !== -1) {
            idx = (exact + delta + entries.length) % entries.length;
          } else {
            const next =
              delta > 0
                ? entries.findIndex((e) => ends(e.range).from >= from)
                : entries.findLastIndex((e) => ends(e.range).from < from);
            if (next !== -1) idx = next;
          }
        }
        select(tx, entries[idx].range);
      };
      if (activeTx) {
        apply(activeTx);
        return true;
      }
      return editor.updateResult(apply).status !== 'refused';
    },
    observe: (refresh) => {
      refreshListeners.add(refresh);
      return () => {
        refreshListeners.delete(refresh);
      };
    },
    onCommit: (receipt) => {
      if (hasEdits(receipt)) reconcileDocumentChange();
    },
    range: (id: string): Span | null => {
      ensureSynced();
      if (!state.get('active')) return null;
      return entries.find((e) => e.finding.id === id)?.range ?? null;
    },
    run: (rules?: readonly LintRule[]): readonly LintFinding[] => {
      const activeRules = rules ?? state.get('rules');
      if (rules !== undefined) state.set('rules', rules);
      state.set('active', true);
      return runFullEvaluation(activeRules, {
        bump: true,
        clearDismissals: true,
      });
    },
    select: (id: string, activeTx?: Transaction): boolean => {
      ensureSynced();
      if (!state.get('active')) return false;
      const entry = entries.find((e) => e.finding.id === id);
      if (!entry) return false;
      if (activeTx) {
        select(activeTx, entry.range);
        return true;
      }
      return (
        editor.updateResult((tx) => select(tx, entry.range)).status !==
        'refused'
      );
    },
  };
}

/** Returns active lint findings intersecting the current caret on `editor`. */
export function lintAt(editor: Editor): readonly LintFinding[] {
  return getLintRuntime(editor)?.at() ?? NO_FINDINGS;
}

/** Clears all lint findings, dismissals, and active state on `editor`. */
export function lintClear(editor: Editor): void {
  getLintRuntime(editor)?.clear();
}

/** Dismisses a single lint finding by `id` on `editor`. */
export function lintDismiss(editor: Editor, id: string): boolean {
  return getLintRuntime(editor)?.dismiss(id) ?? false;
}

/** Returns all active lint findings on `editor`. */
export function lintFindings(editor: Editor): readonly LintFinding[] {
  return getLintRuntime(editor)?.findings() ?? NO_FINDINGS;
}

/** Returns the live document span for lint finding `id` on `editor`, or `null`. */
export function lintRange(editor: Editor, id: string): Span | null {
  return getLintRuntime(editor)?.range(id) ?? null;
}

/** Runs lint rules (optionally replacing the configured rule list) on `editor`. */
export function lintRun(
  editor: Editor,
  rules?: readonly LintRule[]
): readonly LintFinding[] {
  return getLintRuntime(editor)?.run(rules) ?? NO_FINDINGS;
}

/** Applies the fix at `index` for lint finding `id` on `target` (editor or active transaction). */
export function lintFix(
  target: Editor | Transaction,
  id: string,
  index?: number
): boolean {
  const editor = editorOf(target);
  if (!isTx(target) && editor.readOnly) {
    throw new Error('Cannot fix lint findings in a read-only view');
  }
  return (
    getLintRuntime(target)?.fix(id, index, isTx(target) ? target : undefined) ??
    false
  );
}

/** Moves selection to the next (`1`) or previous (`-1`) lint finding on `target`. */
export function lintMove(target: Editor | Transaction, delta: -1 | 1): boolean {
  return (
    getLintRuntime(target)?.move(delta, isTx(target) ? target : undefined) ??
    false
  );
}

/** Selects the document range of lint finding `id` on `target`. */
export function lintSelect(target: Editor | Transaction, id: string): boolean {
  return (
    getLintRuntime(target)?.select(id, isTx(target) ? target : undefined) ??
    false
  );
}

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
          const controller = createLintController(editor, options);
          LINT_RUNTIMES.set(editor, controller);
          return () => {
            controller.dispose();
            if (LINT_RUNTIMES.get(editor) === controller) {
              LINT_RUNTIMES.delete(editor);
            }
          };
        },
        onCommit: ({ editor, receipt }) => {
          getLintRuntime(editor)?.onCommit(receipt);
        },
      }),
      provide(decorationFacet, {
        decorate: ({ editor, visible }) =>
          hasPlugin(editor, 'lint')
            ? (getLintRuntime(editor)?.decorate(visible) ?? [])
            : [],
        observe: ({ editor, refresh }) =>
          getLintRuntime(editor)?.observe(refresh) ?? (() => {}),
        pluginKey: 'lint',
      }),
    ];
    if (options.component != null) {
      nodes.push(
        provide(componentFacet, {
          component: options.component,
          type: 'lint',
        })
      );
    }
    return nodes;
  },
  key: 'lint',
  options: DEFAULT_LINT_OPTIONS,
});
