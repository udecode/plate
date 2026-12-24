import {
  type Commit,
  commitListener,
  componentFacet,
  createPortToken,
  decorationFacet,
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  getPluginStore,
  isElementNode,
  isTextNode,
  lifecycleFacet,
  type Path,
  pathCompare,
  pathEquals,
  type Plugin,
  pluginStoreFacet,
  type Point,
  provide,
  type Range,
  sameValue,
  nodeFindTextRanges,
  childrenGet,
  nodeGet,
  nodeKey,
  nodesGet,
  selectionGet,
  textDeleteAt,
  textInsertAt,
} from '../../core';
import { getRawSession } from '../../core/commit-pipeline';
import {
  getTxDraft,
  TX_DRAFT,
  TX_SURFACE_EDITOR,
} from '../../core/tx-internal';
import type { Transaction } from '../../core/tx-types';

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

/** Configuration options for the document lint plugin. */
export interface BaseLintOptions {
  readonly component?: unknown;
  readonly decorate?: unknown;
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
  range: (id: string) => Range | null;
  run: (rules?: readonly LintRule[]) => readonly LintFinding[];
}>;

/** Commands exposed by the lint plugin to fix or navigate findings. */
export type LintCommands = Readonly<{
  fix: (id: string, index?: number) => boolean;
  move: (delta: -1 | 1) => boolean;
  select: (id: string) => boolean;
}>;

const DEFAULT_LINT_OPTIONS: BaseLintOptions = {
  decorate: undefined,
  rules: [],
};
const NO_FINDINGS: readonly LintFinding[] = Object.freeze([]);
const NO_DECORATIONS: readonly unknown[] = Object.freeze([]);

const SEVERITY_RANK: Readonly<Record<LintFinding['severity'], number>> = {
  error: 3,
  info: 1,
  warning: 2,
};

const CODE_BLOCK_TYPES =
  /*#__PURE__*/
  new Set(['code-block', 'codeBlock', 'code_block']);

type LintRuntime = LintApi & LintCommands;

type LintController = LintRuntime & {
  readonly dispose: () => void;
  readonly observe: (
    refresh: (opts: { nodeKeys: readonly string[] | 'all' }) => void
  ) => () => void;
  readonly onCommit: (commit: Commit) => void;
  readonly readDecorations: (
    view: Editor,
    entry: readonly [Descendant, Path]
  ) => readonly unknown[];
};

const LINT_RUNTIME_PORT =
  /*#__PURE__*/
  createPortToken<LintController>('LintRuntimePort');

const LINT_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<object, LintController>();

const resolveLintEditor = (target: Editor | Transaction): Editor =>
  (target as unknown as Record<symbol, Editor | undefined>)[
    TX_SURFACE_EDITOR
  ] ??
  (TX_DRAFT in target
    ? (getTxDraft(target as Transaction)?.params.editor as Editor)
    : (target as Editor));

const getLintRuntime = (
  target: Editor | Transaction
): LintController | undefined => {
  const editor = resolveLintEditor(target);
  return (
    editor.getPort?.(LINT_RUNTIME_PORT) ??
    (typeof editor.getSession === 'function'
      ? LINT_RUNTIMES.get(getRawSession(editor))
      : undefined)
  );
};

/** Returns active lint findings intersecting the current caret on `editor`. */
export function lintAt(editor: Editor): readonly LintFinding[] {
  const viewRoot = editor.state.root;
  if (viewRoot && viewRoot !== 'main') return NO_FINDINGS;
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

/** Returns the live document range for lint finding `id` on `editor`, or `null`. */
export function lintRange(editor: Editor, id: string): Range | null {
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
  const editor = resolveLintEditor(target);
  const viewRoot = editor.state.root;
  if (viewRoot && viewRoot !== 'main') return false;
  if (!('steps' in target) && editor.state.readOnly) {
    throw new Error('Cannot fix lint findings in a read-only view');
  }
  return getLintRuntime(target)?.fix(id, index) ?? false;
}

/** Moves selection to the next (`1`) or previous (`-1`) lint finding on `target`. */
export function lintMove(target: Editor | Transaction, delta: -1 | 1): boolean {
  const viewRoot = resolveLintEditor(target).state.root;
  if (viewRoot && viewRoot !== 'main') return false;
  return getLintRuntime(target)?.move(delta) ?? false;
}

/** Selects the document range of lint finding `id` on `target`. */
export function lintSelect(target: Editor | Transaction, id: string): boolean {
  const viewRoot = resolveLintEditor(target).state.root;
  if (viewRoot && viewRoot !== 'main') return false;
  return getLintRuntime(target)?.select(id) ?? false;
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

function comparePoints(a: Point, b: Point): number {
  const cmp = pathCompare(a.path, b.path);
  return cmp !== 0 ? cmp : a.offset - b.offset;
}

function orderPoints(a: Point, b: Point): readonly [Point, Point] {
  return comparePoints(a, b) <= 0 ? [a, b] : [b, a];
}

function struck(node: Descendant) {
  return (
    Array.isArray(node.authored) &&
    node.authored.some((mark) => mark?.kind === 'delete')
  );
}

function projectBlock(editor: Editor, block: ElementNode, path: Path) {
  let text = '';
  const spans: Array<{
    start: number;
    end: number;
    path: Path;
    readOnly: boolean;
  }> = [];
  const voids: number[] = [];
  const walk = (node: Descendant, at: Path, readOnly: boolean) => {
    if (struck(node)) return;
    if (isTextNode(node)) {
      spans.push({
        start: text.length,
        end: text.length + node.text.length,
        path: at,
        readOnly,
      });
      text += node.text;
      return;
    }
    const behavior = editor.state.schema.getElementBehavior(node.type);
    if (behavior.void) {
      voids.push(text.length);
      text += '￼';
      return;
    }
    node.children.forEach((child, index) =>
      walk(child, [...at, index], readOnly || behavior.readOnly)
    );
  };
  walk(block, path, false);
  return { text, spans, voids };
}

interface LintBlockEntry {
  readonly block: ElementNode;
  readonly blockKey: string;
  readonly path: Path;
  readonly text: string;
  readonly spans: ReturnType<typeof projectBlock>['spans'];
  readonly voids: number[];
}

function collectLintBlocks(
  editor: Editor,
  children: readonly Descendant[] = childrenGet(editor),
  at?: Path
): LintBlockEntry[] {
  const out: LintBlockEntry[] = [];
  const walk = (nodes: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (
        !isElementNode(node) ||
        struck(node) ||
        editor.state.schema.isVoid(node.type) ||
        (at && at[prefix.length] !== i)
      ) {
        continue;
      }
      const path = [...prefix, i];
      if (CODE_BLOCK_TYPES.has(node.type)) {
        const key = nodeKey(editor, node) || path.join(',');
        out.push({
          block: node,
          blockKey: key,
          path,
          ...projectBlock(editor, node, path),
        });
        continue;
      }
      const hasBlockChildren = node.children.some(
        (child) =>
          isElementNode(child) && !editor.state.schema.isInline(child.type)
      );
      if (hasBlockChildren) {
        walk(node.children, path);
      } else {
        const key = nodeKey(editor, node) || path.join(',');
        out.push({
          block: node,
          blockKey: key,
          path,
          ...projectBlock(editor, node, path),
        });
      }
    }
  };
  walk(children, []);
  return out;
}

interface TextEditSpan {
  readonly delta: number;
  readonly editEnd: number;
  readonly editStart: number;
}

function computeTextEditSpan(prevText: string, nextText: string): TextEditSpan {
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
  edit: TextEditSpan
): readonly [number, number] | null {
  if (edit.editEnd <= start) {
    return [start + edit.delta, end + edit.delta];
  }
  if (edit.editStart >= end) {
    return [start, end];
  }
  return null;
}

interface StoredMatch {
  readonly end: number;
  readonly finding: LintFinding;
  readonly ruleIndex: number;
  readonly start: number;
}

interface StoredLintEntry {
  readonly blockKey: string;
  readonly end: number;
  readonly finding: LintFinding;
  readonly path: Path;
  readonly range: Range;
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
  readonly block: ElementNode;
  text: string;
}

interface FlattenedLeafSpan {
  readonly end: number;
  readonly ruleId: string;
  readonly severity: LintFinding['severity'];
  readonly start: number;
}

function extractConfiguredDecorateAttrs(
  options: BaseLintOptions
): Readonly<Record<string, unknown>> | undefined {
  const raw = options.decorate;
  if (!raw || typeof raw !== 'object') return undefined;
  const attrs = (raw as { readonly attributes?: unknown }).attributes;
  return attrs && typeof attrs === 'object'
    ? (attrs as Readonly<Record<string, unknown>>)
    : undefined;
}

function createLintController(
  editor: Editor,
  options: BaseLintOptions
): LintController {
  const state = getPluginStore<LintPluginState>(editor, 'lint');

  const configuredDecorateAttrs = extractConfiguredDecorateAttrs(options);
  const blockRecords = new Map<string, BlockLintRecord>();
  const dismissalsByBlock = new Map<string, DismissedSpan[]>();
  const refreshListeners = new Set<
    (opts: { nodeKeys: readonly string[] | 'all' }) => void
  >();

  let entries: readonly StoredLintEntry[] = [];
  let findingsSnapshot: readonly LintFinding[] = NO_FINDINGS;
  let lastAtResult: readonly LintFinding[] = NO_FINDINGS;
  let currentRules: readonly LintRule[] = [];
  let initialized = false;
  let disposed = false;
  let findingSeq = 0;
  let cachedLeafVersion = -1;
  const leafSpanCache = new Map<string, readonly FlattenedLeafSpan[]>();

  const bumpVersion = (nodeKeys?: readonly string[]) => {
    cachedLeafVersion = -1;
    leafSpanCache.clear();
    state.set('version', state.get('version') + 1);
    for (const refresh of refreshListeners) {
      refresh({ nodeKeys: nodeKeys ?? 'all' });
    }
  };

  const getConfiguredRules = (): readonly LintRule[] => state.get('rules');

  type Request = { block: ElementNode; controller: AbortController };
  type Queue = {
    running: Map<string, Request>;
    waiting: Map<string, () => void>;
    edited: Map<string, () => void>;
    accepted: Map<
      string,
      { block: ElementNode; matches: readonly StoredMatch[] }
    >;
    edits: number;
  };
  const queues = new Map<number, Queue>();
  const drain = (queue: Queue) => {
    while (queue.running.size < 4) {
      const priority =
        queue.edited.size && (queue.edits < 3 || !queue.waiting.size);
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
      for (const request of queue.running.values()) request.controller.abort();
    }
    queues.clear();
  };

  const rebuildSnapshot = (blocksOverride?: readonly LintBlockEntry[]) => {
    const blocks = blocksOverride ?? collectLintBlocks(editor);
    const nextEntries: StoredLintEntry[] = [];

    for (const { blockKey, path, spans, voids } of blocks) {
      const rec = blockRecords.get(blockKey);
      if (!rec || rec.byRule.size === 0) continue;

      const blockMatches: StoredMatch[] = [];
      for (const list of rec.byRule.values()) {
        for (const m of list) blockMatches.push(m);
      }
      if (blockMatches.length === 0) continue;

      blockMatches.sort(
        (a, b) =>
          a.start - b.start || a.end - b.end || a.ruleIndex - b.ruleIndex
      );

      for (const m of blockMatches) {
        if (voids.some((offset) => offset >= m.start && offset < m.end)) {
          continue;
        }
        const first = spans.find((s) => s.start <= m.start && m.start < s.end);
        const last = spans.find((s) => s.start < m.end && m.end <= s.end);
        if (!first || !last) continue;
        const start = { path: first.path, offset: m.start - first.start };
        const end = { path: last.path, offset: m.end - last.start };
        nextEntries.push({
          blockKey,
          end: m.end,
          finding: m.finding,
          path,
          range: Object.freeze({ anchor: start, focus: end }),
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
    cachedLeafVersion = -1;
    leafSpanCache.clear();
  };

  const convertMatches = (
    blockKey: string,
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
        dismissedList &&
        dismissedList.some(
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
    blockEntry: LintBlockEntry,
    rules: readonly LintRule[],
    priorMatchesByRule: ReadonlyMap<number, readonly StoredMatch[]>,
    edited = false,
    deferErrors = false
  ) => {
    const { block, blockKey, text } = blockEntry;
    const record: BlockLintRecord = { block, byRule: new Map(), text };
    blockRecords.set(blockKey, record);
    rules.forEach((rule, ruleIndex) => {
      let q = queues.get(ruleIndex);
      if (!q) {
        q = {
          running: new Map(),
          waiting: new Map(),
          edited: new Map(),
          accepted: new Map(),
          edits: 0,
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
      if (previous && sameValue(previous.block, block)) {
        record.byRule.set(ruleIndex, previous.matches);
        return;
      }
      const run = () => {
        const controller = new AbortController();
        const current = () =>
          !disposed &&
          !controller.signal.aborted &&
          blockRecords.get(blockKey) === record &&
          queues.get(ruleIndex) === queue;
        const fail = (error: unknown) => {
          if (current()) {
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
            priorMatchesByRule.get(ruleIndex) ?? []
          );
        try {
          const result = rule.check(text, {
            block,
            editor,
            signal: controller.signal,
          });
          if (!isPromiseLike(result)) {
            record.byRule.set(ruleIndex, normalize(result));
            return;
          }
          queue.running.set(blockKey, { block, controller });
          const finish = () => {
            if (queue.running.get(blockKey)?.controller !== controller) return;
            queue.running.delete(blockKey);
            drain(queue);
          };
          Promise.resolve(result)
            .then((matches) => {
              if (!current()) return;
              const converted = normalize(matches);
              queue.accepted.set(blockKey, { block, matches: converted });
              record.byRule.set(ruleIndex, converted);
              rebuildSnapshot();
              bumpVersion([blockKey]);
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
    const partial =
      !initialized && rules === currentRules ? new Map(blockRecords) : null;
    currentRules = rules;
    initialized = true;
    abortAllBlocks();
    blockRecords.clear();
    if (opts.clearDismissals !== false) {
      dismissalsByBlock.clear();
    }
    state.set('error', null);

    const blocks = collectLintBlocks(editor);
    const emptyPrior = new Map<number, readonly StoredMatch[]>();
    for (const blockEntry of blocks) {
      const prior = partial?.get(blockEntry.blockKey);
      evaluateBlock(
        blockEntry,
        rules,
        prior?.block === blockEntry.block ? prior.byRule : emptyPrior,
        false,
        opts.bump === false
      );
    }

    rebuildSnapshot(blocks);
    if (opts.bump !== false) {
      bumpVersion();
    }
    return findingsSnapshot;
  };

  const reconcileDocumentChange = (commit: Commit) => {
    if (!state.get('active')) return;
    const rules = getConfiguredRules();
    if (!initialized) {
      bumpVersion();
      return;
    }
    if (rules !== currentRules) {
      runFullEvaluation(rules, { bump: true, clearDismissals: true });
      return;
    }

    const blocks = collectLintBlocks(editor);
    const changed: string[] = [];
    const liveKeys = new Set(blocks.map((b) => b.blockKey));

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

    for (const blockEntry of blocks) {
      const existing = blockRecords.get(blockEntry.blockKey);
      if (existing && existing.block === blockEntry.block) {
        continue;
      }

      const priorByRule = new Map<number, StoredMatch[]>();
      if (existing) {
        const splices = commit.steps.filter(
          (step) =>
            step.kind === 'spliceText' &&
            pathEquals(step.path.slice(0, -1), blockEntry.path)
        );
        const first = splices[0];
        const edit =
          first?.kind === 'spliceText' && existing.block.children.length === 1
            ? {
                editStart: first.offset,
                editEnd: first.offset + first.removed.length,
                delta: first.insert.length - first.removed.length,
              }
            : computeTextEditSpan(existing.text, blockEntry.text);
        const invalidated =
          splices.length > 1 ||
          [...existing.byRule.values()].some((list) =>
            list.some((m) => !remapSpanThroughEdit(m.start, m.end, edit))
          );
        const existingDismissed = dismissalsByBlock.get(blockEntry.blockKey);
        if (existingDismissed && existingDismissed.length > 0) {
          const remappedDismissed: DismissedSpan[] = [];
          for (const d of existingDismissed) {
            const nextSpan = remapSpanThroughEdit(d.start, d.end, edit);
            if (nextSpan) {
              remappedDismissed.push({
                ...d,
                end: nextSpan[1],
                start: nextSpan[0],
              });
            }
          }
          if (remappedDismissed.length > 0) {
            dismissalsByBlock.set(blockEntry.blockKey, remappedDismissed);
          } else {
            dismissalsByBlock.delete(blockEntry.blockKey);
          }
        }

        if (!invalidated) {
          for (const [rIdx, list] of existing.byRule.entries()) {
            const shifted: StoredMatch[] = [];
            for (const m of list) {
              const nextSpan = remapSpanThroughEdit(m.start, m.end, edit);
              if (nextSpan) {
                shifted.push({
                  ...m,
                  end: nextSpan[1],
                  start: nextSpan[0],
                });
              }
            }
            if (shifted.length > 0) {
              priorByRule.set(rIdx, shifted);
            }
          }
        }
      }

      evaluateBlock(blockEntry, rules, priorByRule, true);
      changed.push(blockEntry.blockKey);
    }

    for (const queue of queues.values()) drain(queue);
    rebuildSnapshot(blocks);
    bumpVersion(changed);
  };

  const ensureSynced = () => {
    if (!state.get('active')) return;
    const rules = getConfiguredRules();
    if (!initialized || rules !== currentRules) {
      runFullEvaluation(rules, { bump: false, clearDismissals: true });
    }
  };

  const getFlattenedLeafSpans = (
    leafPath: Path,
    leafLen: number
  ): readonly FlattenedLeafSpan[] => {
    const ver = state.get('version');
    if (cachedLeafVersion !== ver) {
      cachedLeafVersion = ver;
      leafSpanCache.clear();
    }
    const key = leafPath.join(',');
    const cached = leafSpanCache.get(key);
    if (cached !== undefined) return cached;

    if (leafLen <= 0 || entries.length === 0) {
      leafSpanCache.set(key, []);
      return [];
    }

    interface ClippedSpan {
      readonly end: number;
      readonly ruleId: string;
      readonly ruleIndex: number;
      readonly severity: LintFinding['severity'];
      readonly start: number;
    }

    const clipped: ClippedSpan[] = [];
    for (const entry of entries) {
      const cmpStart = pathCompare(entry.range.anchor.path, leafPath);
      const cmpEnd = pathCompare(entry.range.focus.path, leafPath);
      if (cmpStart > 0 || cmpEnd < 0) continue;
      const start = cmpStart === 0 ? entry.range.anchor.offset : 0;
      const end = cmpEnd === 0 ? entry.range.focus.offset : leafLen;
      if (end <= start) continue;
      clipped.push({
        end: Math.min(leafLen, end),
        ruleId: entry.finding.ruleId,
        ruleIndex: entry.ruleIndex,
        severity: entry.finding.severity,
        start: Math.max(0, start),
      });
    }

    if (clipped.length === 0) {
      leafSpanCache.set(key, []);
      return [];
    }

    const pointSet = new Set<number>();
    for (const c of clipped) {
      pointSet.add(c.start);
      pointSet.add(c.end);
    }
    const cuts = [...pointSet].sort((a, b) => a - b);

    const flattened: FlattenedLeafSpan[] = [];
    for (let i = 0; i < cuts.length - 1; i += 1) {
      const segStart = cuts[i];
      const segEnd = cuts[i + 1];
      if (segEnd <= segStart) continue;

      let best: ClippedSpan | null = null;
      for (const c of clipped) {
        if (
          c.start <= segStart &&
          c.end >= segEnd &&
          (best === null ||
            SEVERITY_RANK[c.severity] > SEVERITY_RANK[best.severity] ||
            (SEVERITY_RANK[c.severity] === SEVERITY_RANK[best.severity] &&
              (c.start < best.start ||
                (c.start === best.start && c.ruleIndex < best.ruleIndex))))
        ) {
          best = c;
        }
      }

      if (!best) continue;
      const prev = flattened.at(-1);
      if (
        prev &&
        prev.end === segStart &&
        prev.severity === best.severity &&
        prev.ruleId === best.ruleId
      ) {
        flattened[flattened.length - 1] = {
          end: segEnd,
          ruleId: prev.ruleId,
          severity: prev.severity,
          start: prev.start,
        };
      } else {
        flattened.push({
          end: segEnd,
          ruleId: best.ruleId,
          severity: best.severity,
          start: segStart,
        });
      }
    }

    leafSpanCache.set(key, flattened);
    return flattened;
  };

  const lintApi: LintApi = {
    at: (): readonly LintFinding[] => {
      if (!state.get('active')) {
        lastAtResult = NO_FINDINGS;
        return NO_FINDINGS;
      }
      const selection = selectionGet(editor);
      if (
        !selection ||
        (selection.root && selection.root !== 'main') ||
        selection.kind !== 'text'
      ) {
        lastAtResult = NO_FINDINGS;
        return NO_FINDINGS;
      }
      const { focus } = selection;
      if (!initialized) {
        const rules = getConfiguredRules();
        if (rules !== currentRules) {
          blockRecords.clear();
          currentRules = rules;
        }
        const blocks = collectLintBlocks(
          editor,
          childrenGet(editor),
          focus.path
        );
        for (const block of blocks) {
          if (blockRecords.get(block.blockKey)?.block !== block.block) {
            evaluateBlock(block, rules, new Map(), false, true);
          }
        }
        rebuildSnapshot(blocks);
      } else ensureSynced();
      const matchedEntries = entries
        .filter(
          (e) =>
            comparePoints(focus, e.range.anchor) >= 0 &&
            comparePoints(focus, e.range.focus) <= 0
        )
        .sort(
          (a, b) =>
            SEVERITY_RANK[b.finding.severity] -
              SEVERITY_RANK[a.finding.severity] ||
            comparePoints(a.range.anchor, b.range.anchor) ||
            a.ruleIndex - b.ruleIndex
        );

      if (matchedEntries.length === 0) {
        lastAtResult = NO_FINDINGS;
        return NO_FINDINGS;
      }

      const matched = matchedEntries.map((e) => e.finding);
      if (
        matched.length === lastAtResult.length &&
        matched.every((item, idx) => item === lastAtResult[idx])
      ) {
        return lastAtResult;
      }

      lastAtResult = Object.freeze(matched);
      return lastAtResult;
    },
    clear: (): void => {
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
    findings: (): readonly LintFinding[] => {
      ensureSynced();
      if (!state.get('active')) return NO_FINDINGS;
      return findingsSnapshot;
    },
    range: (id: string): Range | null => {
      ensureSynced();
      if (!state.get('active')) return null;
      return entries.find((e) => e.finding.id === id)?.range ?? null;
    },
    run: (rules?: readonly LintRule[]): readonly LintFinding[] => {
      const activeRules = rules ?? getConfiguredRules();
      if (rules !== undefined) {
        state.set('rules', rules);
      }
      state.set('active', true);
      return runFullEvaluation(activeRules, {
        bump: true,
        clearDismissals: true,
      });
    },
  };

  const lintCommands: LintCommands = {
    fix: (id: string, index = 0): boolean => {
      ensureSynced();
      if (!state.get('active')) return false;
      if (editor.state.readOnly) {
        throw new Error('Cannot fix lint findings in a read-only view');
      }
      const entry = entries.find((e) => e.finding.id === id);
      const fix = entry?.finding.fixes[index];
      const record = entry && blockRecords.get(entry.blockKey);
      if (!entry || !fix || !record) return false;
      let applied = false;
      const commit = editor.tx(
        (tx) => {
          const draft =
            nodesGet(tx, entry.path)?.[0] !== record.block ||
            tx.steps.some((step) => step.kind !== 'setSelection');
          const current = draft
            ? collectLintBlocks(editor, tx.children()).find(
                (b) => b.block === record.block
              )
            : projectBlock(editor, record.block, entry.path);
          if (
            !current ||
            current.spans.some(
              (span) =>
                span.readOnly &&
                span.start < entry.end &&
                span.end > entry.start
            )
          ) {
            return;
          }
          const spans = current.spans.filter(
            (span) => span.start < entry.end && span.end > entry.start
          );
          const first = spans[0];
          if (!first) return;
          const start = entry.start - first.start;
          for (const span of spans.reverse()) {
            const offset = Math.max(entry.start - span.start, 0);
            const end = Math.min(span.end, entry.end) - span.start;
            if (end > offset) {
              textDeleteAt(tx, { offset, path: span.path }, end - offset);
            }
          }
          if (fix.text) {
            textInsertAt(tx, { offset: start, path: first.path }, fix.text);
          }
          const point = { path: first.path, offset: start + fix.text.length };
          tx.setSelection({ kind: 'text', anchor: point, focus: point });
          applied = draft;
        },
        { merge: false, origin: 'lint:fix' }
      );
      return applied || commit !== null;
    },
    move: (delta: -1 | 1): boolean => {
      ensureSynced();
      if (!state.get('active')) return false;
      let moved = false;
      editor.tx((tx) => {
        let ranges = entries.map((e) => e.range);
        if (tx.steps.some((step) => step.kind !== 'setSelection')) {
          const controller = new AbortController();
          try {
            ranges = nodeFindTextRanges(
              tx.children(),
              (text, [block]) => {
                if (!isElementNode(block)) return [];
                return getConfiguredRules().flatMap((rule) => {
                  try {
                    const matches = rule.check(text, {
                      block,
                      editor,
                      signal: controller.signal,
                    });
                    if (!isPromiseLike(matches)) return [...matches];
                    Promise.resolve(matches).catch(() => {});
                  } catch {
                    // Draft errors cannot be published before commit.
                  }
                  return [];
                });
              },
              { content: true, schema: editor.state.schema }
            );
            ranges.sort(
              (a, b) =>
                comparePoints(a.anchor, b.anchor) ||
                comparePoints(a.focus, b.focus)
            );
          } finally {
            controller.abort();
          }
        }
        const unique = ranges.filter(
          (r, i) => !i || !sameValue(ranges[i - 1], r)
        );
        if (!unique.length) return;
        const sel = tx.selection();
        let index = delta > 0 ? 0 : unique.length - 1;
        if (sel?.kind === 'text' && (!sel.root || sel.root === 'main')) {
          const [start, end] = orderPoints(sel.anchor, sel.focus);
          const exact = unique.findIndex(
            (r) =>
              !comparePoints(r.anchor, start) && !comparePoints(r.focus, end)
          );
          if (exact !== -1) {
            index = (exact + delta + unique.length) % unique.length;
          } else {
            const next =
              delta > 0
                ? unique.findIndex((r) => comparePoints(r.anchor, start) >= 0)
                : unique.findLastIndex(
                    (r) => comparePoints(r.anchor, start) < 0
                  );
            if (next !== -1) index = next;
          }
        }
        tx.setSelection({ ...unique[index], kind: 'text' });
        moved = true;
      });
      return moved;
    },
    select: (id: string): boolean => {
      ensureSynced();
      if (!state.get('active')) return false;
      const entry = entries.find((e) => e.finding.id === id);
      if (!entry) return false;
      const { anchor, focus } = entry.range;
      const rangeRoot = anchor.root;
      editor.tx((tx) => {
        tx.setSelection({
          anchor: { offset: anchor.offset, path: anchor.path },
          focus: { offset: focus.offset, path: focus.path },
          kind: 'text',
          ...(rangeRoot ? { root: rangeRoot } : {}),
        });
      });
      return true;
    },
  };

  return {
    ...lintApi,
    ...lintCommands,
    dispose: () => {
      disposed = true;
      abortAllBlocks();
      blockRecords.clear();
      dismissalsByBlock.clear();
      refreshListeners.clear();
    },
    observe: (refresh) => {
      refreshListeners.add(refresh);
      return () => {
        refreshListeners.delete(refresh);
      };
    },
    onCommit: (commit) => {
      if (!commit) return;
      const docChanged =
        commit.docChanged ||
        Boolean(
          (
            commit as unknown as {
              readonly changed?: { readonly has?: (k: string) => boolean };
            }
          ).changed?.has?.('document')
        );
      if (docChanged) {
        reconcileDocumentChange(commit);
      }
    },
    readDecorations: (view, [node, path]) => {
      ensureSynced();
      if (
        !state.get('active') ||
        nodeGet(editor, path) !== node ||
        (view.state.root ?? 'main') !== (editor.state.root ?? 'main')
      ) {
        return NO_DECORATIONS;
      }
      const result = [];
      const spans = isTextNode(node)
        ? [{ path, start: 0, end: node.text.length }]
        : projectBlock(editor, node, path).spans;
      for (const leaf of spans) {
        for (const span of getFlattenedLeafSpans(
          leaf.path,
          leaf.end - leaf.start
        )) {
          const anchor = { offset: span.start, path: leaf.path };
          const focus = { offset: span.end, path: leaf.path };
          result.push({
            anchor,
            focus,
            range: { anchor, focus },
            key: `lint:${leaf.path.join('.')}:${span.start}`,
            attributes: {
              ...configuredDecorateAttrs,
              'data-lint-rule': span.ruleId,
              'data-lint-severity': span.severity,
            },
          });
        }
      }
      return result;
    },
  };
}

/** Headless plugin providing document lint rules, decorations, and fix commands. */
export const BaseLintPlugin = definePlugin<BaseLintOptions>({
  build: ({ options }) => {
    const plugins: Plugin[] = [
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
          const session = getRawSession(editor) as {
            readonly registerPort?: <T>(token: unknown, impl: T) => void;
            readonly unregisterPort?: <T>(
              token: unknown,
              expectedImpl?: T
            ) => void;
          };
          LINT_RUNTIMES.set(session, controller);
          if (!editor.getPort(LINT_RUNTIME_PORT)) {
            session.registerPort?.(LINT_RUNTIME_PORT, controller);
          }
          return () => {
            controller.dispose();
            session.unregisterPort?.(LINT_RUNTIME_PORT, controller);
            if (LINT_RUNTIMES.get(session) === controller) {
              LINT_RUNTIMES.delete(session);
            }
          };
        },
      }),
      provide(commitListener, ({ commit, editor }) => {
        getLintRuntime(editor)?.onCommit(commit);
      }),
      provide(decorationFacet, {
        decorate: {
          observe: ({
            editor,
            refresh,
          }: {
            editor: Editor;
            refresh: (opts: { nodeKeys: readonly string[] | 'all' }) => void;
          }) => getLintRuntime(editor)?.observe(refresh) ?? (() => {}),
          read: ({
            editor: view,
            entry,
          }: {
            editor: Editor;
            entry: readonly [Descendant, Path];
          }) =>
            getLintRuntime(view)?.readDecorations(view, entry) ??
            NO_DECORATIONS,
          static: false,
        },
        pluginKey: 'lint',
      }),
    ];
    if (options.component != null) {
      plugins.push(
        provide(componentFacet, {
          component: options.component,
          pluginKey: 'lint',
          type: 'lint',
        })
      );
    }
    return plugins;
  },
  key: 'lint',
  options: DEFAULT_LINT_OPTIONS,
});
