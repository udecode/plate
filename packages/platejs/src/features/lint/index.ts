import {
  type Commit,
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  type PluginHandle,
  type Point,
  type Range,
  type StateStore,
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

const DEFAULT_LINT_OPTIONS: BaseLintOptions = { rules: [] };
const NO_FINDINGS: readonly LintFinding[] = Object.freeze([]);
const NO_DECORATIONS: readonly unknown[] = Object.freeze([]);

const SEVERITY_RANK: Readonly<Record<LintFinding['severity'], number>> = {
  error: 3,
  info: 1,
  warning: 2,
};

const CODE_BLOCK_TYPES = new Set(['code-block', 'codeBlock', 'code_block']);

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

function extractBlockText(node: ElementNode): string {
  let out = '';
  const walk = (list: readonly Descendant[]) => {
    for (const child of list) {
      if (isTextNode(child)) {
        out += child.text;
      } else if (isElementNode(child)) {
        walk(child.children);
      }
    }
  };
  walk(node.children);
  return out;
}

function resolveBlockOffset(
  node: ElementNode,
  blockPath: Path,
  offset: number,
  affinity: 'end' | 'start'
): Point | null {
  let cursor = 0;
  let last: Point | null = null;
  const walk = (list: readonly Descendant[], prefix: Path): Point | null => {
    for (let i = 0; i < list.length; i += 1) {
      const child = list[i];
      const path = [...prefix, i];
      if (isTextNode(child)) {
        const next = cursor + child.text.length;
        if (affinity === 'start') {
          if (offset >= cursor && offset < next) {
            return { offset: offset - cursor, path };
          }
        } else if (offset >= cursor && offset <= next) {
          if (offset > cursor || cursor === 0 || child.text.length === 0) {
            return { offset: offset - cursor, path };
          }
          if (last) return last;
          return { offset: 0, path };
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

interface LintBlockEntry {
  readonly block: ElementNode;
  readonly blockKey: string;
  readonly path: Path;
  readonly text: string;
}

function collectLintBlocks(editor: Editor): LintBlockEntry[] {
  const out: LintBlockEntry[] = [];
  const walk = (nodes: readonly Descendant[], prefix: Path) => {
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!isElementNode(node)) continue;
      const path = [...prefix, i];
      if (CODE_BLOCK_TYPES.has(node.type)) {
        const key = editor.read.key(node) || path.join(',');
        out.push({
          block: node,
          blockKey: key,
          path,
          text: extractBlockText(node),
        });
        continue;
      }
      const hasBlockChildren = node.children.some(
        (child) =>
          isElementNode(child) && !editor.kit.schema.isInline(child.type)
      );
      if (hasBlockChildren) {
        walk(node.children, path);
      } else {
        const key = editor.read.key(node) || path.join(',');
        out.push({
          block: node,
          blockKey: key,
          path,
          text: extractBlockText(node),
        });
      }
    }
  };
  walk(editor.read.children(), []);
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
  controller: AbortController | null;
  runToken: number;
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

/** Headless plugin providing document lint rules, decorations, and fix commands. */
export const BaseLintPlugin: PluginHandle<
  'lint',
  BaseLintOptions,
  ElementNode,
  LintCommands,
  LintApi,
  LintPluginState
> = definePlugin({
  key: 'lint',
  options: DEFAULT_LINT_OPTIONS,
  stateFields: (): LintPluginState => ({
    active: true,
    error: null,
    rules: [],
    version: 0,
  }),
}).extend((extCtx) => {
  const { editor } = extCtx;
  const options = (extCtx.options ?? DEFAULT_LINT_OPTIONS) as BaseLintOptions;
  const state = extCtx.store as StateStore<LintPluginState>;

  const configuredDecorateAttrs = extractConfiguredDecorateAttrs(options);
  const blockRecords = new Map<string, BlockLintRecord>();
  const dismissalsByBlock = new Map<string, DismissedSpan[]>();
  const refreshListeners = new Set<() => void>();

  let entries: readonly StoredLintEntry[] = [];
  let findingsSnapshot: readonly LintFinding[] = NO_FINDINGS;
  let lastAtResult: readonly LintFinding[] = NO_FINDINGS;
  let currentRules: readonly LintRule[] = [];
  let initialized = false;
  let disposed = false;
  let findingSeq = 0;
  let refreshQueued = false;
  let cachedLeafVersion = -1;
  const leafSpanCache = new Map<string, readonly FlattenedLeafSpan[]>();

  const scheduleDecorationRefresh = () => {
    if (disposed || refreshListeners.size === 0 || refreshQueued) return;
    refreshQueued = true;
    const flush = () => {
      refreshQueued = false;
      if (disposed) return;
      for (const refresh of [...refreshListeners]) {
        try {
          refresh();
        } catch {
          // isolate refresh errors
        }
      }
    };
    if (typeof globalThis.queueMicrotask === 'function') {
      globalThis.queueMicrotask(flush);
    } else {
      flush();
    }
  };

  const bumpVersion = () => {
    cachedLeafVersion = -1;
    leafSpanCache.clear();
    state.set('version', state.get('version') + 1);
    scheduleDecorationRefresh();
  };

  const getConfiguredRules = (): readonly LintRule[] => {
    const fromState = state.get('rules');
    if (fromState.length > 0) return fromState;
    return options.initialState?.rules ?? options.rules ?? [];
  };

  const abortAllBlocks = () => {
    for (const rec of blockRecords.values()) {
      rec.controller?.abort();
      rec.controller = null;
      rec.runToken += 1;
    }
  };

  const rebuildSnapshot = (blocksOverride?: readonly LintBlockEntry[]) => {
    const blocks = blocksOverride ?? collectLintBlocks(editor);
    const nextEntries: StoredLintEntry[] = [];

    for (const { block, blockKey, path } of blocks) {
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
        const start = resolveBlockOffset(block, path, m.start, 'start');
        const end = resolveBlockOffset(block, path, m.end, 'end');
        if (!start || !end) continue;
        if (comparePoints(start, end) >= 0) continue;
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
    priorMatchesByRule: ReadonlyMap<number, readonly StoredMatch[]>
  ) => {
    const { block, blockKey, text } = blockEntry;
    let rec = blockRecords.get(blockKey);
    if (!rec) {
      rec = {
        byRule: new Map(),
        controller: null,
        runToken: 0,
        text,
      };
      blockRecords.set(blockKey, rec);
    }

    rec.controller?.abort();
    const controller = new globalThis.AbortController();
    rec.controller = controller;
    rec.runToken += 1;
    const token = rec.runToken;
    rec.text = text;
    rec.byRule.clear();

    for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex += 1) {
      const rule = rules[ruleIndex];
      const priorForRule = priorMatchesByRule.get(ruleIndex) ?? [];
      let result: ReturnType<LintRule['check']>;
      try {
        result = rule.check(text, {
          block,
          editor,
          signal: controller.signal,
        });
      } catch (error) {
        state.set(
          'error',
          error instanceof Error ? error : new Error(String(error))
        );
        continue;
      }

      if (isPromiseLike(result)) {
        Promise.resolve(result).then(
          (matches) => {
            if (disposed || controller.signal.aborted || !state.get('active')) {
              return;
            }
            const liveRec = blockRecords.get(blockKey);
            if (!liveRec || liveRec.runToken !== token) return;

            const liveBlocks = collectLintBlocks(editor);
            const liveBlock = liveBlocks.find((b) => b.blockKey === blockKey);
            if (!liveBlock || liveBlock.text !== text) return;

            const converted = convertMatches(
              blockKey,
              text,
              rule,
              ruleIndex,
              matches,
              priorForRule
            );
            liveRec.byRule.set(ruleIndex, converted);
            rebuildSnapshot(liveBlocks);
            bumpVersion();
          },
          (error: unknown) => {
            if (disposed || controller.signal.aborted) return;
            const liveRec = blockRecords.get(blockKey);
            if (!liveRec || liveRec.runToken !== token) return;
            state.set(
              'error',
              error instanceof Error ? error : new Error(String(error))
            );
            bumpVersion();
          }
        );
      } else {
        const converted = convertMatches(
          blockKey,
          text,
          rule,
          ruleIndex,
          result,
          priorForRule
        );
        rec.byRule.set(ruleIndex, converted);
      }
    }
  };

  const runFullEvaluation = (
    rules: readonly LintRule[],
    opts: { readonly bump?: boolean; readonly clearDismissals?: boolean } = {}
  ): readonly LintFinding[] => {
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
      evaluateBlock(blockEntry, rules, emptyPrior);
    }

    rebuildSnapshot(blocks);
    if (opts.bump !== false) {
      bumpVersion();
    }
    return findingsSnapshot;
  };

  const reconcileDocumentChange = () => {
    if (!state.get('active')) return;
    const rules = getConfiguredRules();
    if (!initialized || rules !== currentRules) {
      runFullEvaluation(rules, { bump: true, clearDismissals: true });
      return;
    }

    const blocks = collectLintBlocks(editor);
    const liveKeys = new Set(blocks.map((b) => b.blockKey));

    for (const [key, rec] of [...blockRecords.entries()]) {
      if (!liveKeys.has(key)) {
        rec.controller?.abort();
        blockRecords.delete(key);
        dismissalsByBlock.delete(key);
      }
    }

    for (const blockEntry of blocks) {
      const existing = blockRecords.get(blockEntry.blockKey);
      if (existing && existing.text === blockEntry.text) {
        continue;
      }

      const priorByRule = new Map<number, StoredMatch[]>();
      if (existing) {
        const edit = computeTextEditSpan(existing.text, blockEntry.text);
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

      evaluateBlock(blockEntry, rules, priorByRule);
    }

    rebuildSnapshot(blocks);
    bumpVersion();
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

  return {
    activate: ({ onCleanup }) => {
      ensureSynced();
      onCleanup(() => {
        disposed = true;
        abortAllBlocks();
        blockRecords.clear();
        dismissalsByBlock.clear();
        refreshListeners.clear();
      });
    },
    api: (): LintApi => ({
      at: (): readonly LintFinding[] => {
        ensureSynced();
        if (!state.get('active')) {
          lastAtResult = NO_FINDINGS;
          return NO_FINDINGS;
        }
        const selection = editor.read.selection();
        if (!selection || selection.kind !== 'text') {
          lastAtResult = NO_FINDINGS;
          return NO_FINDINGS;
        }
        const { focus } = selection;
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
    }),
    commands: () => ({
      fix: (id: string, index = 0): boolean => {
        ensureSynced();
        if (!state.get('active') || editor.read.view?.isReadOnly?.()) {
          return false;
        }
        const entry = entries.find((e) => e.finding.id === id);
        const fix = entry?.finding.fixes[index];
        if (!entry || !fix) return false;

        const { anchor, focus } = entry.range;
        const rangeRoot = anchor.root;
        let commit: Commit | null = null;

        const runFixTx = () => {
          commit = editor.tx((tx) => {
            if (pathEquals(anchor.path, focus.path)) {
              const len = focus.offset - anchor.offset;
              if (len > 0) {
                tx.deleteText(anchor.path, anchor.offset, len, rangeRoot);
              }
            } else {
              const blockNode = tx.nodes.get(entry.path, rangeRoot)?.[0];
              if (blockNode && isElementNode(blockNode)) {
                const leaves: Array<{
                  readonly len: number;
                  readonly path: Path;
                }> = [];
                const walkLeaves = (
                  list: readonly Descendant[],
                  prefix: Path
                ) => {
                  for (let i = 0; i < list.length; i += 1) {
                    const child = list[i];
                    const p = [...prefix, i];
                    if (isTextNode(child)) {
                      leaves.push({ len: child.text.length, path: p });
                    } else if (isElementNode(child)) {
                      walkLeaves(child.children, p);
                    }
                  }
                };
                walkLeaves(blockNode.children, entry.path);
                for (let i = leaves.length - 1; i >= 0; i -= 1) {
                  const leaf = leaves[i];
                  const cmpStart = pathCompare(leaf.path, anchor.path);
                  const cmpEnd = pathCompare(leaf.path, focus.path);
                  if (cmpStart < 0 || cmpEnd > 0) continue;
                  const segStart = cmpStart === 0 ? anchor.offset : 0;
                  const segEnd = cmpEnd === 0 ? focus.offset : leaf.len;
                  if (segEnd > segStart) {
                    tx.deleteText(
                      leaf.path,
                      segStart,
                      segEnd - segStart,
                      rangeRoot
                    );
                  }
                }
              }
            }
            if (fix.text.length > 0) {
              tx.insertText(anchor.path, anchor.offset, fix.text, rangeRoot);
            }
            const caretPt: Point = {
              offset: anchor.offset + fix.text.length,
              path: anchor.path,
              ...(rangeRoot ? { root: rangeRoot } : {}),
            };
            tx.setSelection({
              anchor: caretPt,
              focus: caretPt,
              kind: 'text',
              ...(rangeRoot ? { root: rangeRoot } : {}),
            });
          });
        };

        if (typeof editor.update?.history?.withoutMerging === 'function') {
          editor.update.history.withoutMerging(runFixTx);
        } else {
          runFixTx();
        }

        return commit !== null;
      },
      move: (delta: -1 | 1): boolean => {
        ensureSynced();
        if (!state.get('active') || entries.length === 0) return false;

        const sel = editor.read.selection();
        let target: StoredLintEntry | undefined;

        if (!sel || sel.kind !== 'text') {
          target = delta > 0 ? entries[0] : entries.at(-1);
        } else {
          const [selStart, selEnd] = orderPoints(sel.anchor, sel.focus);
          const exactIdx = entries.findIndex(
            (e) =>
              comparePoints(e.range.anchor, selStart) === 0 &&
              comparePoints(e.range.focus, selEnd) === 0
          );
          if (exactIdx !== -1) {
            const nextIdx =
              (exactIdx + delta + entries.length) % entries.length;
            target = entries[nextIdx];
          } else if (delta > 0) {
            const isCollapsed = comparePoints(selStart, selEnd) === 0;
            target =
              entries.find((e) => {
                const cmp = comparePoints(e.range.anchor, selStart);
                return isCollapsed ? cmp >= 0 : cmp > 0;
              }) ?? entries[0];
          } else {
            for (let i = entries.length - 1; i >= 0; i -= 1) {
              if (comparePoints(entries[i].range.anchor, selStart) < 0) {
                target = entries[i];
                break;
              }
            }
            target ??= entries.at(-1);
          }
        }

        if (!target) return false;
        const { anchor, focus } = target.range;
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
    }),
    decorate: {
      observe: ({ refresh }) => {
        refreshListeners.add(refresh);
        return () => {
          refreshListeners.delete(refresh);
        };
      },
      read: ({ entry }) => {
        ensureSynced();
        if (!state.get('active')) return NO_DECORATIONS;
        const [node, path] = entry;
        if (!isTextNode(node) || node.text.length === 0) {
          return NO_DECORATIONS;
        }
        const spans = getFlattenedLeafSpans(path, node.text.length);
        if (spans.length === 0) return NO_DECORATIONS;
        return spans.map((span) => ({
          anchor: { offset: span.start, path },
          attributes: {
            ...configuredDecorateAttrs,
            'data-lint-rule': span.ruleId,
            'data-lint-severity': span.severity,
          },
          focus: { offset: span.end, path },
        }));
      },
      static: false,
    },
    on: {
      commit: ({ commit }) => {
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
          reconcileDocumentChange();
        }
      },
    },
  };
}) as unknown as PluginHandle<
  'lint',
  BaseLintOptions,
  ElementNode,
  LintCommands,
  LintApi,
  LintPluginState
>;
