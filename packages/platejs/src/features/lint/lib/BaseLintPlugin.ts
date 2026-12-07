import {
  type Anchor,
  type Decoration,
  type DecorationRefresh,
  type Descendant,
  type Editor,
  type EditorCanonicalUpdateTag,
  type Element,
  ElementApi,
  type Node,
  type NodeEntry,
  type NodeKey,
  type NodeTextRangeView,
  type Path,
  PathApi,
  type Point,
  type Range,
  RangeApi,
  TextApi,
  definePlugin,
  txLocate,
  txSelection,
} from '../../../core';
import { hasNonWritableAt, MAIN_ROOT_KEY } from '../../../facade';

/** A replacement option on a finding, with an optional UI button label. */
export type LintFix = Readonly<{
  label?: string;
  text: string;
}>;

/** A live diagnostic produced for one text block, with no stored offsets. */
export type LintFinding = Readonly<{
  id: string;
  ruleId: string;
  severity: 'error' | 'info' | 'warning';
  message: string;
  /** The content text the rule matched. */
  text: string;
  fixes: readonly LintFix[];
}>;

/** A rule's match: UTF-16 offsets into the checked text, a message and fixes. */
export type LintMatch = Readonly<{
  start: number;
  end: number;
  message: string;
  fixes?: ReadonlyArray<string | LintFix>;
}>;

/** A sync or async content check that runs on one text block at a time. */
export type LintRule = Readonly<{
  id: string;
  severity: LintFinding['severity'];
  /**
   * Check one text block's content text: its text joined through inline
   * elements, with U+FFFC (`\uFFFC`) at each inline void and without
   * non-content text such as struck suggestions. Offsets are UTF-16 indexes
   * into `text`; matches spanning an inline void are dropped. Return a promise
   * for a server check; the plugin keeps its result only while the block
   * matches the one it checked, marks and properties included, and aborts
   * `signal` when the block leaves the document, the editor releases the
   * plugin, or `run`, `clear` or a document replace restarts linting. `signal`
   * may already be aborted when probing an unmounted editor or an uncommitted
   * draft, so async rules should pass `signal` to `fetch` or check
   * `signal.aborted` before starting side effects. `editor` is for reading
   * plugin configuration, such as a plugin's schema type; a rule never updates
   * it.
   */
  check: (
    text: string,
    context: Readonly<{ block: Element; editor: Editor; signal: AbortSignal }>
  ) => Iterable<LintMatch> | PromiseLike<Iterable<LintMatch>>;
}>;

/** Public reactive state for `BaseLintPlugin`. Findings stay private behind `api`. */
export type LintPluginState = Readonly<{
  rules: readonly LintRule[];
  /** False after `clear` until the next `run`. */
  active: boolean;
  /** Moves whenever the findings list changes. */
  version: number;
  /** The last checker failure. */
  error: Error | null;
}>;

const initialState: LintPluginState = {
  rules: [],
  active: true,
  version: 0,
  error: null,
};

type Hit = Readonly<{
  end: number;
  fixes: readonly LintFix[];
  message: string;
  rule: LintRule;
  start: number;
}>;

type Item = Readonly<{ end: number; finding: LintFinding; start: number }>;

type ProjectedLeaf = Readonly<{
  end: number;
  relativePath: Path;
  start: number;
}>;

type BlockProjection = Readonly<{
  leaves: readonly ProjectedLeaf[];
  text: string;
  voidOffsets: readonly number[];
}>;

type BlockEntry = Readonly<{
  block: Element;
  group: number;
  items: readonly Item[];
  local: readonly Hit[];
  projection: BlockProjection;
  text: string;
}>;

type Dismissed = Readonly<{
  anchor: Anchor<Range>;
  message: string;
  ruleId: string;
  text: string;
}>;

type Request = Readonly<{
  block: Element;
  controller: AbortController;
  key: NodeKey;
  resend: boolean;
  text: string;
}>;

type PointLocation =
  | Readonly<{ kind: 'text'; offset: number }>
  | Readonly<{ end: number; kind: 'void'; start: number }>;

const NO_FINDINGS: readonly LintFinding[] = [];
const SEVERITY_RANK: Readonly<Record<LintFinding['severity'], number>> = {
  error: 3,
  info: 1,
  warning: 2,
};
const HISTORY_TAGS = [
  'history-isolate',
  'history-merge',
  'history-push',
  'history-skip',
] as const satisfies readonly EditorCanonicalUpdateTag[];
const SLOTS = 4;
const RESEND_SLOTS = 3;

type Reply = ReturnType<LintRule['check']>;

const isPromiseLike = (
  value: Reply
): value is PromiseLike<Iterable<LintMatch>> =>
  typeof (value as Partial<PromiseLike<unknown>>).then === 'function';

const toError = (error: unknown) =>
  error instanceof Error ? error : new Error(String(error));

const normalizeFix = (fix: string | LintFix): LintFix =>
  typeof fix === 'string'
    ? { text: fix }
    : fix.label === undefined
      ? { text: fix.text }
      : { label: fix.label, text: fix.text };

const crossesVoid = (
  voidOffsets: readonly number[],
  start: number,
  end: number
) => voidOffsets.some((offset) => offset >= start && offset < end);

const readHits = (
  rule: LintRule,
  text: string,
  voidOffsets: readonly number[],
  matches: Iterable<LintMatch>
) =>
  Array.from(matches, (match): Hit | null =>
    Number.isInteger(match.start) &&
    Number.isInteger(match.end) &&
    match.start >= 0 &&
    match.start < match.end &&
    match.end <= text.length &&
    !crossesVoid(voidOffsets, match.start, match.end)
      ? {
          end: match.end,
          fixes: (match.fixes ?? []).map(normalizeFix),
          message: match.message,
          rule,
          start: match.start,
        }
      : null
  ).filter((hit) => hit !== null);

const sameFixes = (a: readonly LintFix[], b: readonly LintFix[]) =>
  a.length === b.length &&
  a.every(
    (fix, index) => fix.text === b[index].text && fix.label === b[index].label
  );

const sameNode = (a: Descendant, b: Descendant): boolean => {
  if (a === b) return true;

  const keys = Object.keys(a);

  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) =>
      key === 'children'
        ? ElementApi.isElement(a) &&
          ElementApi.isElement(b) &&
          a.children.length === b.children.length &&
          a.children.every((child, index) => sameNode(child, b.children[index]))
        : Object.hasOwn(b, key) && Object.is(a[key], b[key])
    )
  );
};

const sameInput = (
  seen: Readonly<{ block: Element; text: string }>,
  block: Element,
  text: string
) => seen.text === text && sameNode(seen.block, block);

const diffSpan = (before: string, after: string) => {
  const shortest = Math.min(before.length, after.length);
  let prefix = 0;

  while (prefix < shortest && before[prefix] === after[prefix]) prefix += 1;

  let suffix = 0;

  while (
    suffix < shortest - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  return { prefix, shift: after.length - before.length, suffix };
};

const isInlineSubtree = (
  view: NodeTextRangeView,
  node: Descendant
): boolean => {
  if (TextApi.isText(node)) return true;
  if (!view.schema.isInline(node)) return false;
  if (view.schema.isVoid?.(node)) return true;

  return node.children.every((child) => isInlineSubtree(view, child));
};

const projectBlock = (
  view: NodeTextRangeView,
  block: Element
): BlockProjection => {
  const chunks: string[] = [];
  const leaves: ProjectedLeaf[] = [];
  const voidOffsets: number[] = [];
  let offset = 0;

  const walk = (children: readonly Descendant[], parent: Path) => {
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index];
      const relativePath = [...parent, index];

      if (TextApi.isText(child)) {
        if (!view.nodes.isContent(child)) continue;

        const start = offset;

        offset += child.text.length;
        chunks.push(child.text);
        leaves.push({ end: offset, relativePath, start });
        continue;
      }

      if (view.schema.isVoid?.(child)) {
        voidOffsets.push(offset);
        chunks.push('\uFFFC');
        offset += 1;
        continue;
      }

      walk(child.children, relativePath);
    }
  };

  walk(block.children, []);

  return { leaves, text: chunks.join(''), voidOffsets };
};

const rangeFromProjection = (
  projection: BlockProjection,
  blockPath: Path,
  start: number,
  end: number
): Range | null => {
  let anchor: Point | null = null;
  let focus: Point | null = null;

  for (const leaf of projection.leaves) {
    if (!anchor && leaf.start <= start && start < leaf.end) {
      anchor = {
        offset: start - leaf.start,
        path: [...blockPath, ...leaf.relativePath],
      };
    }
    if (!focus && leaf.start < end && end <= leaf.end) {
      focus = {
        offset: end - leaf.start,
        path: [...blockPath, ...leaf.relativePath],
      };
    }
    if (anchor && focus) return { anchor, focus };
  }

  return null;
};

const locatePointInBlock = (
  view: NodeTextRangeView,
  block: Element,
  blockPath: Path,
  point: Point
): PointLocation | null => {
  let offset = 0;

  const walk = (
    children: readonly Descendant[],
    parent: Path
  ): PointLocation | null => {
    for (let index = 0; index < children.length; index += 1) {
      const child = children[index];
      const path = [...parent, index];

      if (TextApi.isText(child)) {
        const content = view.nodes.isContent(child);

        if (PathApi.equals(path, point.path)) {
          return {
            kind: 'text',
            offset: content ? offset + point.offset : offset,
          };
        }
        if (content) offset += child.text.length;
        continue;
      }

      if (view.schema.isVoid?.(child)) {
        if (PathApi.isCommon(path, point.path)) {
          return { end: offset + 1, kind: 'void', start: offset };
        }
        offset += 1;
        continue;
      }

      const nested = walk(child.children, path);

      if (nested) return nested;
    }

    return null;
  };

  return walk(block.children, blockPath);
};

/** Lint text blocks with app rules; findings follow edits and never go stale. */
export const BaseLintPlugin = definePlugin('lint', {
  initialState,
}).extend(({ editor, store }) => {
  const entries = new Map<NodeKey, BlockEntry>();
  // The current entry of each linted block object, so a list rebuild reads an
  // unchanged block without a key or schema lookup.
  let byBlock = new WeakMap<Node, BlockEntry>();
  // The findings under each container element, so a rebuild reads an unchanged
  // container once.
  let containerFindings = new WeakMap<Node, readonly LintFinding[]>();
  // Nodes are immutable and the editor's schema is fixed, so a node's kind is
  // computed once.
  const kinds = new WeakMap<Node, 'container' | 'other' | 'text-block'>();
  const groupKeys = new Map<number, NodeKey>();
  const dismissals = new Set<Dismissed>();
  const accepted = new Map<
    NodeKey,
    Map<
      LintRule,
      Readonly<{ block: Element; hits: readonly Hit[]; text: string }>
    >
  >();
  const asyncRules = new WeakSet<LintRule>();
  const inflight = new Map<LintRule, Map<NodeKey, Request>>();
  const waiting = new Map<
    LintRule,
    Readonly<{ queue: Set<NodeKey>; resend: Set<NodeKey> }>
  >();
  const painters = new Set<(input: DecorationRefresh) => void>();
  const unacquiredKeys = new Set<NodeKey>();
  let groups = 0;
  let acquired = false;
  let destroyed = false;
  let resolvingCommit = false;
  let placedFix: Readonly<{
    framed: boolean;
    id: string;
    key: NodeKey;
    range: Range;
  }> | null = null;
  // A document view's decoration read throws when it reads the source editor,
  // so the paint guard compares against the document this plugin last saw
  // published.
  let documentChildren: readonly Descendant[] | null = null;
  let failure: Error | null = null;
  let lastAt: readonly LintFinding[] = NO_FINDINGS;
  let list: Readonly<{ findings: readonly LintFinding[]; version: number }> = {
    findings: NO_FINDINGS,
    version: -1,
  };

  const kindOf = (view: NodeTextRangeView, node: Node) => {
    let kind = kinds.get(node);

    if (!kind) {
      kind =
        !ElementApi.isElement(node) ||
        view.schema.isInline(node) ||
        view.schema.isVoid?.(node) ||
        node.children.length === 0
          ? 'other'
          : node.children.every((child) => isInlineSubtree(view, child))
            ? 'text-block'
            : 'container';
      kinds.set(node, kind);
    }

    return kind;
  };

  const isTextBlock = (view: NodeTextRangeView, node: Node): node is Element =>
    kindOf(view, node) === 'text-block';

  const setEntry = (key: NodeKey, entry: BlockEntry) => {
    const previous = entries.get(key);

    if (previous?.block === entry.block) {
      // A server result or dismissal changed findings under an unchanged block,
      // so any container above it may list stale findings.
      if (previous.group !== entry.group) containerFindings = new WeakMap();
    } else if (previous) {
      byBlock.delete(previous.block);
    }
    entries.set(key, entry);
    byBlock.set(entry.block, entry);
  };

  const paint = (nodeKeys: DecorationRefresh['nodeKeys']) => {
    for (const refresh of painters) refresh({ nodeKeys });
  };

  const bump = () => store.set({ version: store.get('version') + 1 });

  const publishFailure = () => {
    if (destroyed || !failure) return;
    store.set({ error: failure });
    failure = null;
  };

  // A rule can throw inside `findings()`, which React calls while rendering, or
  // inside a decoration read. A store write notifies subscribers at once, so
  // the failure publishes in a microtask, after the read returns.
  const fail = (error: unknown) => {
    if (destroyed) return;
    failure = toError(error);
    queueMicrotask(publishFailure);
  };

  const releaseDismissals = () => {
    for (const record of dismissals) record.anchor.release();
    dismissals.clear();
  };

  const pruneDismissals = () => {
    if (dismissals.size === 0) return;

    for (const record of [...dismissals]) {
      const range = record.anchor.resolve();

      if (!range) {
        record.anchor.release();
        dismissals.delete(record);
        continue;
      }

      const anchorBlock = blockAbove(editor.read, range.anchor.path);
      const focusBlock = blockAbove(editor.read, range.focus.path);

      if (
        !anchorBlock ||
        !focusBlock ||
        !PathApi.equals(anchorBlock[1], focusBlock[1])
      ) {
        record.anchor.release();
        dismissals.delete(record);
      }
    }
  };

  const dismissedSpansFor = (
    view: NodeTextRangeView,
    block: Element,
    blockPath: Path | null,
    text: string,
    prune: boolean
  ) => {
    if (dismissals.size === 0 || !blockPath) return null;

    const spans: Array<
      Readonly<{ end: number; message: string; ruleId: string; start: number }>
    > = [];

    for (const record of [...dismissals]) {
      const range = record.anchor.resolve();

      if (!range) {
        if (prune) {
          record.anchor.release();
          dismissals.delete(record);
        }
        continue;
      }

      const anchorInBlock = PathApi.isCommon(blockPath, range.anchor.path);
      const focusInBlock = PathApi.isCommon(blockPath, range.focus.path);

      if (!anchorInBlock || !focusInBlock) {
        if (prune && anchorInBlock !== focusInBlock) {
          record.anchor.release();
          dismissals.delete(record);
        }
        continue;
      }

      const [startEdge, endEdge] = RangeApi.edges(range);
      const startLoc = locatePointInBlock(view, block, blockPath, startEdge);
      const endLoc = locatePointInBlock(view, block, blockPath, endEdge);

      if (
        startLoc?.kind === 'text' &&
        endLoc?.kind === 'text' &&
        text.slice(startLoc.offset, endLoc.offset) === record.text
      ) {
        spans.push({
          end: endLoc.offset,
          message: record.message,
          ruleId: record.ruleId,
          start: startLoc.offset,
        });
      } else if (prune) {
        record.anchor.release();
        dismissals.delete(record);
      }
    }

    return spans.length > 0 ? spans : null;
  };

  const validAccepted = (key: NodeKey, block: Element, text: string) => {
    const results = accepted.get(key);

    if (!results) return [];

    return [...results.values()].flatMap((result) =>
      sameInput(result, block, text) ? result.hits : []
    );
  };

  const hitsOf = (
    view: NodeTextRangeView,
    key: NodeKey,
    block: Element,
    blockPath: Path | null,
    text: string,
    local: readonly Hit[],
    prune: boolean
  ) => {
    const rules = store.get('rules');
    const hidden = dismissedSpansFor(view, block, blockPath, text, prune);

    return [...local, ...validAccepted(key, block, text)]
      .filter(
        (hit) =>
          !hidden?.some(
            (span) =>
              span.ruleId === hit.rule.id &&
              span.message === hit.message &&
              span.start === hit.start &&
              span.end === hit.end
          )
      )
      .sort(
        (a, b) =>
          a.start - b.start ||
          a.end - b.end ||
          rules.indexOf(a.rule) - rules.indexOf(b.rule)
      );
  };

  const compose = (
    view: NodeTextRangeView,
    key: NodeKey,
    block: Element,
    blockPath: Path | null,
    projection: BlockProjection,
    local: readonly Hit[],
    previous: BlockEntry | undefined
  ): BlockEntry => {
    const { text } = projection;
    const hits = hitsOf(view, key, block, blockPath, text, local, true);

    if (previous && keepsGroup(previous, text, hits)) {
      return {
        block,
        group: previous.group,
        items: hits.map((hit, index) => ({
          end: hit.end,
          finding: previous.items[index].finding,
          start: hit.start,
        })),
        local,
        projection,
        text,
      };
    }

    groups += 1;
    const group = groups;
    const occurrences = new Map<string, number>();

    if (previous) groupKeys.delete(previous.group);
    groupKeys.set(group, key);

    return {
      block,
      group,
      items: hits.map((hit) => {
        const occurrence = occurrences.get(hit.rule.id) ?? 0;

        occurrences.set(hit.rule.id, occurrence + 1);

        return {
          end: hit.end,
          finding: {
            fixes: hit.fixes,
            id: `${group}:${key}:${hit.rule.id}:${occurrence}`,
            message: hit.message,
            ruleId: hit.rule.id,
            severity: hit.rule.severity,
            text: text.slice(hit.start, hit.end),
          },
          start: hit.start,
        };
      }),
      local,
      projection,
      text,
    };
  };

  // Ids survive only when every finding is the same payload in the same order
  // and lies outside the span between the old and new text's common prefix
  // and suffix, so an id never moves to text the user did not see flagged.
  const keepsGroup = (
    previous: BlockEntry,
    text: string,
    hits: readonly Hit[]
  ) => {
    if (previous.items.length !== hits.length) return false;
    if (hits.length === 0) return true;

    const before = previous.text;
    const { prefix, shift, suffix } = diffSpan(before, text);

    return hits.every((hit, index) => {
      const { end, finding, start } = previous.items[index];
      const offset =
        end <= prefix ? 0 : start >= before.length - suffix ? shift : null;

      return (
        offset !== null &&
        hit.start === start + offset &&
        hit.end === end + offset &&
        hit.rule.id === finding.ruleId &&
        hit.rule.severity === finding.severity &&
        hit.message === finding.message &&
        sameFixes(hit.fixes, finding.fixes)
      );
    });
  };

  const runRules = (
    projection: BlockProjection,
    block: Element,
    abortBeforeCheck = false
  ) => {
    const discovered: Array<
      Readonly<{
        controller: AbortController;
        result: Reply;
        rule: LintRule;
      }>
    > = [];
    const errors: unknown[] = [];
    const local: Hit[] = [];
    const pending: LintRule[] = [];
    const { text, voidOffsets } = projection;

    for (const rule of store.get('rules')) {
      if (asyncRules.has(rule)) {
        pending.push(rule);
        continue;
      }

      const controller = new AbortController();

      if (abortBeforeCheck) controller.abort();

      try {
        const result = rule.check(text, {
          block,
          editor,
          signal: controller.signal,
        });

        if (isPromiseLike(result)) {
          discovered.push({ controller, result, rule });
        } else {
          local.push(...readHits(rule, text, voidOffsets, result));
        }
      } catch (error) {
        if (
          !(
            abortBeforeCheck &&
            (error === controller.signal.reason ||
              (error instanceof Error && error.name === 'AbortError'))
          )
        ) {
          errors.push(error);
        }
      }
    }

    return { discovered, errors, local, pending };
  };

  const resolve = (
    view: NodeTextRangeView,
    block: Element,
    blockPath: Path,
    key: NodeKey,
    force = false
  ): BlockEntry => {
    const previous = entries.get(key);

    if (!force && previous?.block === block) return previous;

    const projection = projectBlock(view, block);
    const preAcquire = !acquired || destroyed;
    const { discovered, errors, local, pending } = runRules(
      projection,
      block,
      preAcquire
    );
    const entry = compose(
      view,
      key,
      block,
      blockPath,
      projection,
      local,
      previous
    );

    for (const error of errors) fail(error);
    setEntry(key, entry);
    if (preAcquire) {
      unacquiredKeys.add(key);
    } else {
      unacquiredKeys.delete(key);
    }
    for (const { controller, result, rule } of discovered) {
      asyncRules.add(rule);
      if (acquired && !destroyed) {
        track(
          rule,
          { block, controller, key, resend: false, text: projection.text },
          result
        );
      } else {
        if (!controller.signal.aborted) controller.abort();
        void Promise.resolve(result).catch(() => undefined);
        request(rule, key, false);
      }
    }
    for (const rule of pending) {
      const seen = accepted.get(key)?.get(rule);

      if (!seen || !sameInput(seen, block, projection.text)) {
        request(rule, key, previous !== undefined);
      }
    }

    return entry;
  };

  const entryAt = (key: NodeKey) => {
    const found = editor.read.nodes.get(key);

    if (!found || !isTextBlock(editor.read, found[0])) return null;

    return resolve(editor.read, found[0], found[1], key);
  };

  const queueOf = (rule: LintRule) => {
    let queued = waiting.get(rule);

    if (!queued) {
      queued = { queue: new Set(), resend: new Set() };
      waiting.set(rule, queued);
    }

    return queued;
  };

  const request = (rule: LintRule, key: NodeKey, resend: boolean) => {
    if (destroyed || inflight.get(rule)?.has(key)) return;

    const queued = queueOf(rule);

    if (resend) {
      queued.queue.delete(key);
      queued.resend.add(key);
    } else if (!queued.resend.has(key)) {
      queued.queue.add(key);
    }
    if (acquired && !resolvingCommit) pump(rule);
  };

  const pump = (rule: LintRule) => {
    if (!acquired || destroyed) return;

    const queued = queueOf(rule);

    for (;;) {
      const flying = inflight.get(rule);
      const count = flying?.size ?? 0;

      if (count >= SLOTS) return;

      const resends = flying
        ? [...flying.values()].filter((sent) => sent.resend).length
        : 0;
      const resend =
        queued.resend.size > 0 &&
        (resends < RESEND_SLOTS || queued.queue.size === 0);
      const source = resend ? queued.resend : queued.queue;
      const [key] = source;

      if (key === undefined) return;
      source.delete(key);
      send(rule, key, resend);
    }
  };

  const send = (rule: LintRule, key: NodeKey, resend: boolean) => {
    if (!acquired || destroyed) return;

    const found = editor.read.nodes.get(key);

    if (!found || !isTextBlock(editor.read, found[0])) return;

    const [block, path] = found;
    const { text } = resolve(editor.read, block, path, key);
    const seen = accepted.get(key)?.get(rule);

    if (seen && sameInput(seen, block, text)) return;

    const controller = new AbortController();
    let result: Reply;

    try {
      result = rule.check(text, { block, editor, signal: controller.signal });
    } catch (error) {
      fail(error);
      return;
    }
    track(rule, { block, controller, key, resend, text }, result);
  };

  const track = (rule: LintRule, sent: Request, result: Reply) => {
    let flying = inflight.get(rule);

    if (!flying) {
      flying = new Map();
      inflight.set(rule, flying);
    }
    flying.set(sent.key, sent);
    Promise.resolve(result)
      .then((matches) =>
        inflight.get(rule)?.get(sent.key) === sent ? Array.from(matches) : null
      )
      .then(
        (matches) => settle(rule, sent, matches, null),
        (error: unknown) => settle(rule, sent, null, error)
      );
  };

  const settle = (
    rule: LintRule,
    sent: Request,
    matches: readonly LintMatch[] | null,
    error: unknown
  ) => {
    if (destroyed) return;

    const flying = inflight.get(rule);

    if (flying?.get(sent.key) !== sent) return;
    flying.delete(sent.key);

    const entry = entryAt(sent.key);
    const stale = entry !== null && !sameInput(sent, entry.block, entry.text);

    if (error !== null) {
      if (entry !== null && !stale && !sent.controller.signal.aborted) {
        failure = toError(error);
      }
    } else if (matches && entry && !stale) {
      let hits: readonly Hit[] | null = null;

      try {
        hits = readHits(rule, sent.text, entry.projection.voidOffsets, matches);
      } catch (readError) {
        failure = toError(readError);
      }

      if (hits !== null) {
        let results = accepted.get(sent.key);

        if (!results) {
          results = new Map();
          accepted.set(sent.key, results);
        }
        results.set(rule, {
          block: sent.block,
          hits,
          text: sent.text,
        });

        const found = editor.read.nodes.get(sent.key);
        const next = compose(
          editor.read,
          sent.key,
          entry.block,
          found ? found[1] : null,
          entry.projection,
          entry.local,
          entry
        );

        setEntry(sent.key, next);
        if (next.group !== entry.group) {
          bump();
          paint([sent.key]);
        }
      }
    }
    if (stale) request(rule, sent.key, true);
    pump(rule);
    publishFailure();
  };

  const abortAll = () => {
    const controllers: AbortController[] = [];

    for (const flying of inflight.values()) {
      for (const sent of flying.values()) controllers.push(sent.controller);
    }
    inflight.clear();
    waiting.clear();
    for (const controller of controllers) controller.abort();
  };

  const forget = (key: NodeKey) => {
    const entry = entries.get(key);

    if (entry) {
      groupKeys.delete(entry.group);
      byBlock.delete(entry.block);
    }
    entries.delete(key);
    accepted.delete(key);
    unacquiredKeys.delete(key);
    for (const [rule, flying] of inflight) {
      const sent = flying.get(key);

      waiting.get(rule)?.queue.delete(key);
      waiting.get(rule)?.resend.delete(key);
      if (!sent) continue;
      flying.delete(key);
      sent.controller.abort();
    }

    return (entry?.items.length ?? 0) > 0;
  };

  const reset = (active: boolean, rules?: readonly LintRule[]) => {
    abortAll();
    entries.clear();
    byBlock = new WeakMap();
    containerFindings = new WeakMap();
    groupKeys.clear();
    accepted.clear();
    unacquiredKeys.clear();
    releaseDismissals();
    failure = null;
    lastAt = NO_FINDINGS;
    store.set({
      active,
      error: null,
      version: store.get('version') + 1,
      ...(rules ? { rules } : {}),
    });
  };

  const findings = (): readonly LintFinding[] => {
    if (!store.get('active')) return NO_FINDINGS;

    const version = store.get('version');

    if (list.version === version) return list.findings;

    const collect = (
      nodes: readonly Descendant[],
      parent: Path,
      into: LintFinding[]
    ) => {
      for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index];
        const known = byBlock.get(node);

        if (known) {
          known.items.forEach((item) => into.push(item.finding));
          continue;
        }

        let inner = containerFindings.get(node);

        if (!inner) {
          if (isTextBlock(editor.read, node)) {
            for (const item of resolve(
              editor.read,
              node,
              [...parent, index],
              editor.key(node)
            ).items) {
              into.push(item.finding);
            }
            continue;
          }
          if (
            !ElementApi.isElement(node) ||
            kindOf(editor.read, node) !== 'container'
          ) {
            continue;
          }

          const found: LintFinding[] = [];

          collect(node.children, [...parent, index], found);
          inner = found;
          containerFindings.set(node, inner);
        }
        inner.forEach((finding) => into.push(finding));
      }
    };
    const next: LintFinding[] = [];

    collect(editor.read.children(), [], next);
    list = { findings: next.length > 0 ? next : NO_FINDINGS, version };

    return list.findings;
  };

  // A text block holds only text and inline elements, so the first one on the
  // way down is the only one above the point.
  const blockAbove = (view: NodeTextRangeView, at: Path) => {
    let nodes = view.children();

    for (let depth = 1; depth < at.length; depth += 1) {
      const node = nodes[at[depth - 1]];

      if (!node || !ElementApi.isElement(node)) return null;
      if (kindOf(view, node) === 'text-block') {
        return [node, at.slice(0, depth)] as const;
      }
      nodes = node.children;
    }

    return null;
  };

  const findingKey = (id: string) =>
    groupKeys.get(Number(id.slice(0, id.indexOf(':'))));

  // The stored document's entry says whether an id is current; requiring the
  // same block reference in `exactBlock` mode rejects a same-transaction edit
  // that mutated the block even when its projected text still matches.
  const locate = (
    view: NodeTextRangeView,
    entryOf: (key: NodeKey) => NodeEntry | undefined,
    id: string,
    exactBlock = false
  ) => {
    if (!store.get('active')) return null;

    const key = findingKey(id);
    const entry = key ? entries.get(key) : undefined;
    const item = entry?.items.find((candidate) => candidate.finding.id === id);
    const found = item && key ? entryOf(key) : undefined;

    if (!key || !entry || !item || !found || !isTextBlock(view, found[0])) {
      return null;
    }
    if (exactBlock && found[0] !== entry.block) return null;

    const projection =
      found[0] === entry.block
        ? entry.projection
        : projectBlock(view, found[0]);

    if (
      projection.text !== entry.text ||
      projection.text.slice(item.start, item.end) !== item.finding.text ||
      crossesVoid(projection.voidOffsets, item.start, item.end)
    ) {
      return null;
    }

    const range = rangeFromProjection(
      projection,
      found[1],
      item.start,
      item.end
    );

    return range ? { item, key, range } : null;
  };

  return {
    activate: ({ acquire, beforePublish, onCleanup }) => {
      beforePublish(() => {
        documentChildren = editor.read.children();
      });
      acquire(() => {
        acquired = true;
        if (!destroyed) {
          if (unacquiredKeys.size > 0) {
            const staleKeys = [...unacquiredKeys];
            const repainted: NodeKey[] = [];
            let changed = false;

            unacquiredKeys.clear();
            for (const key of staleKeys) {
              const found = editor.read.nodes.get(key);

              if (!found || !isTextBlock(editor.read, found[0])) continue;

              const previous = entries.get(key);
              const next = resolve(editor.read, found[0], found[1], key, true);

              if (!previous || next.group !== previous.group) {
                changed = true;
                repainted.push(key);
              }
            }
            if (changed) bump();
            publishFailure();
            if (repainted.length > 0) paint(repainted);
          }
          for (const rule of waiting.keys()) pump(rule);
        }

        return () => {
          acquired = false;
          abortAll();
        };
      });
      onCleanup(() => {
        destroyed = true;
        acquired = false;
        abortAll();
        releaseDismissals();
      });
    },
    api: () => ({
      /** Findings in document order, the same array until `version` moves. */
      findings,
      /**
       * Findings under the selection focus, ordered by severity descending
       * (`error`, `warning`, `info`), then offset and rule order. Returns a
       * reference-stable array for `useSyncExternalStore`.
       */
      at: (): readonly LintFinding[] => {
        const selection = editor.read.selection();

        if (
          !selection ||
          !store.get('active') ||
          (selection.focus.root !== undefined &&
            selection.focus.root !== MAIN_ROOT_KEY)
        ) {
          lastAt = NO_FINDINGS;

          return NO_FINDINGS;
        }

        const above = blockAbove(editor.read, selection.focus.path);

        if (!above) {
          lastAt = NO_FINDINGS;

          return NO_FINDINGS;
        }

        const [block, path] = above;
        const point = locatePointInBlock(
          editor.read,
          block,
          path,
          selection.focus
        );

        if (point?.kind !== 'text') {
          lastAt = NO_FINDINGS;

          return NO_FINDINGS;
        }

        const matched = resolve(editor.read, block, path, editor.key(block))
          .items.filter(
            (item) => item.start <= point.offset && point.offset <= item.end
          )
          .sort(
            (a, b) =>
              SEVERITY_RANK[b.finding.severity] -
              SEVERITY_RANK[a.finding.severity]
          )
          .map((item) => item.finding);

        if (matched.length === 0) {
          lastAt = NO_FINDINGS;

          return NO_FINDINGS;
        }
        if (
          matched.length === lastAt.length &&
          matched.every((finding, index) => finding === lastAt[index])
        ) {
          return lastAt;
        }
        lastAt = matched;

        return lastAt;
      },
      /** Resolve a live finding's current document range, or null if stale. */
      range: (id: string): Range | null =>
        locate(editor.read, (key) => editor.read.nodes.get(key), id)?.range ??
        null,
      /**
       * Dismiss a finding for this editor session without writing to the
       * document. Survives unrelated edits in the same block and resets on
       * `run`, `clear`, block removal, or editing the dismissed text.
       */
      dismiss: (id: string): boolean => {
        if (!store.get('active')) return false;

        const key = findingKey(id);
        const entry = key ? entries.get(key) : undefined;
        const found = key ? editor.read.nodes.get(key) : undefined;
        const located = locate(
          editor.read,
          (nodeKey) => editor.read.nodes.get(nodeKey),
          id
        );

        if (!key || !entry || !found || !located) return false;

        const anchor = editor.anchor(located.range, {
          association: 'inward',
          deletion: 'drop',
        });

        dismissals.add({
          anchor,
          message: located.item.finding.message,
          ruleId: located.item.finding.ruleId,
          text: located.item.finding.text,
        });

        const next = compose(
          editor.read,
          key,
          entry.block,
          found[1],
          entry.projection,
          entry.local,
          entry
        );

        setEntry(key, next);
        bump();
        paint([key]);

        return true;
      },
      /** Lint the whole document again; `rules` replaces the current rules. */
      run: (rules?: readonly LintRule[]) => {
        reset(true, rules);
        findings();
        publishFailure();
        paint('all');
      },
      /** Stop linting and drop every finding until the next `run`. */
      clear: () => {
        reset(false);
        paint('all');
      },
    }),
    update: ({ editor: view, tx }) => ({
      /**
       * Replace a finding's text with one of its fixes as its own undo step.
       * Writes nothing and returns false when the finding is gone, has no fix
       * at `index`, or targets a locked or read-only range. Calling through a
       * read-only editor view throws `EditorReadOnlyError`.
       */
      fix: txLocate(
        (args, place) => {
          placedFix = null;
          if (view.read.view.root() !== undefined) return args;

          const draft = locate(
            tx,
            (nodeKey) => tx.nodes.get(nodeKey),
            args[0],
            true
          );

          if (!draft) return args;

          const placedKey = place.location(draft.key);

          if (placedKey === null) return args;

          const placedRange = place.location(draft.range);

          if (!RangeApi.isRange(placedRange)) return args;

          placedFix = {
            framed: placedRange !== draft.range,
            id: args[0],
            key: draft.key,
            range: placedRange,
          };

          return args;
        },
        (id: string, index: number = 0): boolean => {
          const placement = placedFix?.id === id ? placedFix : null;

          placedFix = null;
          if (!placement || view.read.view.root() !== undefined) return false;

          const entry = entries.get(placement.key);
          const item = entry?.items.find(
            (candidate) => candidate.finding.id === id
          );
          const replacement = item?.finding.fixes[index]?.text;

          if (!entry || !item || replacement === undefined) return false;

          let targetRange: Range;

          if (placement.framed) {
            const found = tx.nodes.get(placement.key);

            if (!found || !isTextBlock(tx, found[0])) return false;

            const [startEdge, endEdge] = RangeApi.edges(placement.range);
            const startLoc = locatePointInBlock(
              tx,
              found[0],
              found[1],
              startEdge
            );
            const endLoc = locatePointInBlock(tx, found[0], found[1], endEdge);
            const projection = projectBlock(tx, found[0]);

            if (
              startLoc?.kind !== 'text' ||
              endLoc?.kind !== 'text' ||
              projection.text.slice(startLoc.offset, endLoc.offset) !==
                item.finding.text ||
              crossesVoid(
                projection.voidOffsets,
                startLoc.offset,
                endLoc.offset
              )
            ) {
              return false;
            }
            targetRange = placement.range;
          } else {
            const located = locate(tx, (key) => tx.nodes.get(key), id, true);

            if (!located) return false;
            targetRange = located.range;
          }

          if (
            view.read.view.isReadOnly() ||
            hasNonWritableAt(editor, targetRange, { root: MAIN_ROOT_KEY }) ||
            tx.nodes.some({
              at: targetRange,
              match: (node) =>
                ElementApi.isElement(node) && tx.schema.isReadOnly(node),
              voids: true,
            })
          ) {
            return false;
          }

          if (!HISTORY_TAGS.some((tag) => tx.tags.has(tag))) {
            tx.tags.add('history-isolate');
          }
          tx.selection.set(targetRange);
          tx.text.insert(replacement, { marks: false });

          return true;
        }
      ),
      /** Select a finding's text. */
      select: txSelection((id: string): boolean => {
        if (view.read.view.root() !== undefined) return false;

        const located = locate(tx, (key) => tx.nodes.get(key), id, true);

        if (!located) return false;
        tx.selection.set(located.range);

        return true;
      }),
      /** Select the next or previous finding span from the selection, wrapping. */
      move: txSelection((delta: -1 | 1): boolean => {
        if (!store.get('active') || view.read.view.root() !== undefined) {
          return false;
        }

        const stops: Array<
          Readonly<{
            end: number;
            path: Path;
            projection: BlockProjection;
            start: number;
          }>
        > = [];
        const pushStop = (
          path: Path,
          projection: BlockProjection,
          start: number,
          end: number
        ) => {
          const previous = stops.at(-1);

          if (
            previous &&
            previous.start === start &&
            previous.end === end &&
            PathApi.equals(previous.path, path)
          ) {
            return;
          }
          stops.push({ end, path, projection, start });
        };
        const walk = (nodes: readonly Descendant[], parent: Path) => {
          nodes.forEach((node, index) => {
            const path = [...parent, index];

            if (
              ElementApi.isElement(node) &&
              kindOf(tx, node) === 'container'
            ) {
              walk(node.children, path);
              return;
            }

            const entry = byBlock.get(node);

            if (entry) {
              for (const { end, start } of entry.items) {
                pushStop(path, entry.projection, start, end);
              }
              return;
            }
            if (!isTextBlock(tx, node)) return;

            const projection = projectBlock(tx, node);
            const { discovered, local } = runRules(projection, node, true);

            // An app's server check may reject once aborted, and nothing reads
            // a draft's reply.
            for (const { controller, result } of discovered) {
              if (!controller.signal.aborted) controller.abort();
              void Promise.resolve(result).catch(() => undefined);
            }
            for (const { end, start } of hitsOf(
              tx,
              tx.key(node),
              node,
              path,
              projection.text,
              local,
              false
            )) {
              pushStop(path, projection, start, end);
            }
          });
        };

        walk(tx.children(), []);
        if (stops.length === 0) return false;

        const selection = tx.selection();
        const inMainRoot =
          selection !== null &&
          (selection.anchor.root === undefined ||
            selection.anchor.root === MAIN_ROOT_KEY) &&
          (selection.focus.root === undefined ||
            selection.focus.root === MAIN_ROOT_KEY);
        let target: (typeof stops)[number] | undefined;

        if (!inMainRoot) {
          target = delta === 1 ? stops[0] : stops.at(-1);
        } else {
          const [startEdge, endEdge] = RangeApi.edges(selection);
          const startAbove = blockAbove(tx, startEdge.path);
          const endAbove = blockAbove(tx, endEdge.path);
          const sameBlock =
            startAbove !== null &&
            endAbove !== null &&
            PathApi.equals(startAbove[1], endAbove[1]);

          if (sameBlock) {
            const startLoc = locatePointInBlock(
              tx,
              startAbove[0],
              startAbove[1],
              startEdge
            );
            const endLoc = locatePointInBlock(
              tx,
              endAbove[0],
              endAbove[1],
              endEdge
            );

            if (startLoc && endLoc) {
              const selStart =
                startLoc.kind === 'text'
                  ? startLoc.offset
                  : delta === 1
                    ? startLoc.end
                    : startLoc.start;
              const selEnd =
                endLoc.kind === 'text'
                  ? endLoc.offset
                  : delta === 1
                    ? endLoc.end
                    : endLoc.start;

              target =
                delta === 1
                  ? (stops.find((stop) => {
                      const order = PathApi.compare(stop.path, startAbove[1]);

                      return (
                        order > 0 ||
                        (order === 0 &&
                          (stop.start > selStart ||
                            (stop.start === selStart && stop.end > selEnd)))
                      );
                    }) ?? stops[0])
                  : (stops.findLast((stop) => {
                      const order = PathApi.compare(stop.path, startAbove[1]);

                      return (
                        order < 0 ||
                        (order === 0 &&
                          (stop.start < selStart ||
                            (stop.start === selStart && stop.end < selEnd)))
                      );
                    }) ?? stops.at(-1));
            }
          }

          if (!target) {
            const edge = delta === 1 ? endEdge : startEdge;
            const above = delta === 1 ? endAbove : startAbove;
            const loc =
              above && locatePointInBlock(tx, above[0], above[1], edge);
            const offset =
              loc === null
                ? null
                : loc.kind === 'text'
                  ? loc.offset
                  : delta === 1
                    ? loc.end
                    : loc.start;

            target =
              delta === 1
                ? (stops.find((stop) => {
                    if (!above || offset === null) {
                      return PathApi.compare(stop.path, edge.path) > 0;
                    }

                    const order = PathApi.compare(stop.path, above[1]);

                    return order === 0 ? stop.start >= offset : order > 0;
                  }) ?? stops[0])
                : (stops.findLast((stop) => {
                    if (!above || offset === null) {
                      return PathApi.compare(stop.path, edge.path) < 0;
                    }

                    const order = PathApi.compare(stop.path, above[1]);

                    return order === 0 ? stop.start < offset : order < 0;
                  }) ?? stops.at(-1));
          }
        }

        const range =
          target &&
          rangeFromProjection(
            target.projection,
            target.path,
            target.start,
            target.end
          );

        if (!range) return false;
        tx.selection.set(range);

        return true;
      }),
    }),
    decorate: {
      static: false,
      observe: ({ refresh }) => {
        painters.add(refresh);
        if (!store.get('active')) {
          refresh({ nodeKeys: [] });
        }

        return () => {
          painters.delete(refresh);
        };
      },
      read: ({ editor: view, entry: [node, path] }) => {
        if (
          !store.get('active') ||
          !isTextBlock(view.read, node) ||
          view.read.view.root() !== undefined ||
          view.read.children() !== documentChildren
        ) {
          return [];
        }

        const { items, projection } = resolve(
          view.read,
          node,
          path,
          view.key(node)
        );
        const decorations: Decoration[] = [];

        if (items.length === 0) return decorations;

        for (
          let leafIndex = 0;
          leafIndex < projection.leaves.length;
          leafIndex += 1
        ) {
          const leaf = projection.leaves[leafIndex];
          const covering: Array<
            Readonly<{
              end: number;
              finding: LintFinding;
              order: number;
              start: number;
            }>
          > = [];

          for (let order = 0; order < items.length; order += 1) {
            const item = items[order];
            const from = Math.max(item.start, leaf.start);
            const to = Math.min(item.end, leaf.end);

            if (from < to) {
              covering.push({
                end: to,
                finding: item.finding,
                order,
                start: from,
              });
            }
          }

          if (covering.length === 0) continue;

          const leafPath = [...path, ...leaf.relativePath];

          if (covering.length === 1) {
            const [single] = covering;

            decorations.push({
              attributes: {
                'data-lint-rule': single.finding.ruleId,
                'data-lint-severity': single.finding.severity,
              },
              key: `${single.finding.id}:${leafIndex}:0`,
              range: {
                anchor: { offset: single.start - leaf.start, path: leafPath },
                focus: { offset: single.end - leaf.start, path: leafPath },
              },
            });
            continue;
          }

          // Flatten overlapping findings on this leaf so higher severity wins
          // and every leaf stays on Plite's non-overlapping decoration fast path.
          const pointSet = new Set<number>();

          for (const span of covering) {
            pointSet.add(span.start);
            pointSet.add(span.end);
          }

          const points = [...pointSet].sort((a, b) => a - b);
          const merged: Array<{
            end: number;
            start: number;
            winner: LintFinding;
          }> = [];

          for (let i = 0; i < points.length - 1; i += 1) {
            const segStart = points[i];
            const segEnd = points[i + 1];
            let winner: (typeof covering)[number] | null = null;

            for (const span of covering) {
              if (span.start > segStart || span.end < segEnd) continue;
              if (
                !winner ||
                SEVERITY_RANK[span.finding.severity] >
                  SEVERITY_RANK[winner.finding.severity] ||
                (SEVERITY_RANK[span.finding.severity] ===
                  SEVERITY_RANK[winner.finding.severity] &&
                  span.order < winner.order)
              ) {
                winner = span;
              }
            }

            if (!winner) continue;

            const prev = merged.at(-1);

            if (
              prev &&
              prev.winner === winner.finding &&
              prev.end === segStart
            ) {
              prev.end = segEnd;
            } else {
              merged.push({
                end: segEnd,
                start: segStart,
                winner: winner.finding,
              });
            }
          }

          for (let segIndex = 0; segIndex < merged.length; segIndex += 1) {
            const seg = merged[segIndex];

            decorations.push({
              attributes: {
                'data-lint-rule': seg.winner.ruleId,
                'data-lint-severity': seg.winner.severity,
              },
              key: `${seg.winner.id}:${leafIndex}:${segIndex}`,
              range: {
                anchor: { offset: seg.start - leaf.start, path: leafPath },
                focus: { offset: seg.end - leaf.start, path: leafPath },
              },
            });
          }
        }

        return decorations;
      },
    },
    on: {
      commit: ({ commit }) => {
        documentChildren = commit.after.children;
        if (!store.get('active') || !commit.changed.has('document')) return;
        if (commit.changed.has('replace')) {
          reset(true);
          return;
        }

        let changed =
          commit.changed.has('structure') || commit.changed.has('root-order');
        const repaint: NodeKey[] = [];

        resolvingCommit = true;
        pruneDismissals();
        for (const key of commit.changed.nodeKeys('presence')) {
          if (entries.has(key) && !editor.read.nodes.get(key) && forget(key)) {
            changed = true;
          }
        }

        const blocks = new Map<NodeKey, readonly [Element, Path]>();
        const deep = changed || commit.changed.has('properties');

        for (const key of commit.changed.nodeKeys('node')) {
          const found = editor.read.nodes.get(key);

          if (!found) continue;

          const [node, path] = found;

          if (isTextBlock(editor.read, node)) {
            blocks.set(key, [node, path]);
          } else {
            if (entries.has(key) && forget(key)) {
              changed = true;
            }
            if (deep && ElementApi.isElement(node)) {
              const walk = (children: readonly Descendant[], parent: Path) => {
                children.forEach((child, index) => {
                  const childPath = [...parent, index];

                  if (isTextBlock(editor.read, child)) {
                    blocks.set(editor.key(child), [child, childPath]);
                  } else if (ElementApi.isElement(child)) {
                    walk(child.children, childPath);
                  }
                });
              };

              walk(node.children, path);
            }
          }
        }
        for (const [key, [block, path]] of blocks) {
          const previous = entries.get(key);
          const entry = resolve(editor.read, block, path, key);

          if (entry === previous) continue;
          if (!previous || entry.group !== previous.group) {
            changed ||=
              entry.items.length > 0 || (previous?.items.length ?? 0) > 0;
          }
          if (
            previous &&
            [...(accepted.get(key)?.values() ?? [])].some(
              (result) =>
                sameInput(result, previous.block, previous.text) &&
                !sameInput(result, entry.block, entry.text)
            )
          ) {
            repaint.push(key);
          }
        }
        resolvingCommit = false;
        for (const rule of waiting.keys()) pump(rule);
        if (changed) bump();
        publishFailure();
        if (repaint.length > 0) paint(repaint);
      },
    },
  };
});
