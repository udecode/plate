import {
  type Block,
  blocksIn,
  byId,
  deleteRange,
  type Editor,
  type EditorState,
  elementOf,
  ends,
  insertText,
  type NodeKey,
  point,
  type Point,
  select,
  type Span,
  span,
  textOf,
  type Transaction,
} from '../../core';
import { hostOf, type PluginHost } from '../../core/reader';
import { selectionRoot } from '../../core/tree-selection';
import { compareEdges, given, isTouching, project } from './shared';
import type {
  ApplyDiagnosticActionOptions,
  Diagnostic,
  DiagnosticAction,
  DiagnosticActionOutcome,
  DiagnosticActionRequest,
  DiagnosticActionWriteGuard,
  DiagnosticBatchActionOutcome,
  DiagnosticRangeTarget,
  DiagnosticsController,
  DiagnosticTextQuoteAnchor,
  ResolvedDiagnosticTarget,
} from './types';

export const DIAGNOSTICS_CONTROLLERS =
  /*#__PURE__*/
  new WeakMap<PluginHost['stores'], DiagnosticsController>();

/** Where the controllers of an editor let actions write. Each one that has a guard has a say. */
export const WRITE_GUARDS =
  /*#__PURE__*/
  new WeakMap<
    PluginHost['stores'],
    Map<DiagnosticsController, DiagnosticActionWriteGuard>
  >();

/** The name of a root as the document has it, where the main one has none. */
export const nameOf = (root?: string) => (root === 'main' ? undefined : root);
/** The range of a target in the root that the target names, or null when the two name different ones. */
export function rangeOn({ range, root }: DiagnosticRangeTarget): Span | null {
  const { anchor, focus } = range;
  const own = nameOf(anchor.root);
  const isOther =
    root !== undefined && anchor.root !== undefined && own !== nameOf(root);
  if (isOther || own !== nameOf(focus.root)) return null;
  const name = own ?? nameOf(root);
  return anchor.root === name && focus.root === name
    ? range
    : {
        anchor: point(anchor.pos, name, anchor.assoc),
        focus: point(focus.pos, name, focus.assoc),
      };
}

type ResolvedRange = Extract<ResolvedDiagnosticTarget, { kind: 'range' }>;
const resolvedAt = (
  range: Span,
  status: ResolvedRange['status'],
  blockKey?: NodeKey
): ResolvedRange =>
  given({
    blockKey,
    kind: 'range',
    range,
    root: selectionRoot(range),
    status,
    verifiedLive: true,
  });
/** The places of a quote in some blocks. In one block, the words around the quote choose between equal places. */
function* placesOf(
  state: EditorState,
  blocks: readonly Block[],
  { exact, prefix = '', suffix = '' }: DiagnosticTextQuoteAnchor
): Generator<ResolvedRange> {
  if (!exact) return;
  for (const block of blocks) {
    const { spanOf, text } = project(state, block);
    const all: number[] = [];
    for (let at = text.indexOf(exact); at !== -1;) {
      all.push(at);
      at = text.indexOf(exact, at + 1);
    }
    const near = all.filter(
      (at) =>
        text.slice(0, at).endsWith(prefix) &&
        text.startsWith(suffix, at + exact.length)
    );
    for (const at of near.length ? near : all) {
      const range = spanOf(at, at + exact.length);
      if (range) yield resolvedAt(range, 'fuzzy', block.key);
    }
  }
}
/** The only place of a quote. With several, nothing says which one is meant. */
const onlyOf = (places: Iterable<ResolvedRange>): ResolvedDiagnosticTarget => {
  const [first, second] = places;
  return first && !second ? first : ORPHANED;
};

const ORPHANED: ResolvedDiagnosticTarget = {
  kind: 'orphaned',
  status: 'orphaned',
  verifiedLive: false,
};
const EXACT = { status: 'exact', verifiedLive: true } as const;

/**
 * Resolves a diagnostic's target anchor against the current editor document state. One that quotes its text is orphaned
 * once other text stands there and the quote has no other single place.
 */
export function resolveDiagnosticTarget(
  editor: Editor,
  diagnostic: Diagnostic
): ResolvedDiagnosticTarget {
  const { target } = diagnostic;
  const quote = captureDiagnosticQuote(editor, diagnostic);
  const blockOf = (
    { blockKey, root }: Readonly<{ blockKey?: NodeKey; root?: string }>,
    id?: string
  ) => {
    const named = id === undefined ? null : byId(editor, id, nameOf(root));
    return (
      (blockKey !== undefined && elementOf(editor, blockKey)) ||
      (named && elementOf(editor, named)) ||
      null
    );
  };
  switch (target.kind) {
    case 'document': {
      return given({ kind: target.kind, root: target.root, ...EXACT });
    }
    case 'range': {
      const range = rangeOn(target);
      const { root, to } = range ? ends(range) : { to: 0 };
      if (!range || to > editor.doc.size(root)) return ORPHANED;
      return !quote?.exact || textOf(editor, range) === quote.exact
        ? resolvedAt(range, 'exact')
        : onlyOf(
            placesOf(
              editor.state,
              blocksIn(editor, span(0, editor.doc.size(root), root)),
              quote
            )
          );
    }
    case 'record': {
      const { field, kind, recordId, recordSet } = target;
      return given({ field, kind, recordId, recordSet, ...EXACT });
    }
    case 'node': {
      const block = blockOf(target, target.nodeId);
      const path =
        target.path ??
        (block && editor.doc.path(point(block.start, block.root))?.path);
      return path
        ? given({
            blockKey: block?.key ?? target.blockKey,
            kind: target.kind,
            path,
            root: target.root,
            ...EXACT,
          })
        : ORPHANED;
    }
    case 'quote': {
      const [first] = placesOf(
        editor.state,
        blocksIn(editor, span(0, editor.doc.size())),
        target.anchor
      );
      return first ?? ORPHANED;
    }
    case 'block-text': {
      const block = blockOf(target, target.blockId);
      if (!block) return ORPHANED;
      const { end, start } = target;
      const { spanOf, text } = project(editor.state, block);
      if (quote?.exact && text.slice(start, end) !== quote.exact) {
        return onlyOf(placesOf(editor.state, [block], quote));
      }
      const range = spanOf(start, end);
      return range ? resolvedAt(range, 'exact', block.key) : ORPHANED;
    }
    default: {
      return ORPHANED;
    }
  }
}

/** Capture a resilient `TextQuoteAnchor` for a diagnostic span. */
export function captureDiagnosticQuote(
  _editor: Editor,
  { matchedText, target }: Diagnostic
): DiagnosticTextQuoteAnchor | null {
  if (target.kind === 'quote') return target.anchor;
  if ('quote' in target && target.quote) return target.quote;
  return matchedText ? Object.freeze({ exact: matchedText }) : null;
}

type Refusal = Extract<DiagnosticActionOutcome, { reason: unknown }>;
const STATUS: Partial<Record<Refusal['reason'], Refusal['status']>> = {
  'action-not-found': 'not-found',
  'diagnostic-not-found': 'not-found',
  orphaned: 'stale',
  'read-only': 'read-only',
};
const refuse = (
  diagnosticId: string,
  reason: Refusal['reason'],
  actionId?: string
): DiagnosticActionOutcome =>
  given({
    actionId,
    diagnosticId,
    reason,
    status: STATUS[reason] ?? 'refused',
  });

type Wanted = DiagnosticAction | number | string | undefined;
const actionOf = ({ actions }: Diagnostic, wanted: Wanted) =>
  typeof wanted === 'number'
    ? actions[wanted]
    : typeof wanted === 'string'
      ? actions.find(({ id }) => id === wanted)
      : (wanted ?? actions.find((each) => each.isPreferred) ?? actions[0]);

interface Plan {
  readonly action: DiagnosticAction;
  readonly id: string;
  readonly index: number;
}
/** Runs actions in one update, and says for each what came of it. */
function applyAll(
  editor: Editor,
  requests: ReadonlyArray<
    Readonly<{ asked: Diagnostic | string; wanted: Wanted }>
  >,
  options: ApplyDiagnosticActionOptions = {}
): DiagnosticActionOutcome[] {
  const outcomes: DiagnosticActionOutcome[] = [];
  const texts: Array<
    Plan & Readonly<{ edges: ReturnType<typeof ends>; text: string }>
  > = [];
  const customs: Array<Plan & Readonly<{ run: (tx: Transaction) => unknown }>> =
    [];
  const { stores } = hostOf(editor);
  const guards = [
    ...(WRITE_GUARDS.get(stores)?.values() ?? []),
    ...(options.canWrite ? [options.canWrite] : []),
  ];
  for (const [index, { asked, wanted }] of requests.entries()) {
    const id = typeof asked === 'string' ? asked : asked.id;
    const diagnostic =
      typeof asked === 'string'
        ? (options.store?.get(id) ??
          DIAGNOSTICS_CONTROLLERS.get(stores)?.store.get(id))
        : asked;
    const action = diagnostic && actionOf(diagnostic, wanted);
    if (!diagnostic || !action || editor.readOnly) {
      const reason = !diagnostic
        ? 'diagnostic-not-found'
        : editor.readOnly
          ? 'read-only'
          : 'action-not-found';
      outcomes[index] = refuse(id, reason);
      continue;
    }
    const plan = { action, id, index };
    const { edit } = action;
    const resolved = resolveDiagnosticTarget(editor, diagnostic);
    if (resolved.kind === 'orphaned') {
      outcomes[index] = refuse(id, 'orphaned', action.id);
    } else if (!guards.every((canWrite) => canWrite(editor, resolved))) {
      outcomes[index] = refuse(id, 'write-denied', action.id);
    } else if (edit.kind === 'custom') {
      const run = (tx: Transaction) =>
        edit.apply({ diagnostic, editor, resolved, tx });
      customs.push({ ...plan, run });
    } else if (resolved.kind === 'range') {
      texts.push({ ...plan, edges: ends(resolved.range), text: edit.text });
    } else outcomes[index] = refuse(id, 'no-op', action.id);
  }
  // The last one in the document goes first, so that no edit moves the place of another.
  texts.sort((a, b) => compareEdges(b.edges, a.edges));
  let next: (typeof texts)[number]['edges'] | undefined;
  for (const { action, edges, id, index } of texts) {
    if (next && isTouching(edges, next) && edges.to !== next.from) {
      outcomes[index] = refuse(id, 'overlapping-batch-target', action.id);
    } else next = edges;
  }
  const done = new Set<number>();
  const isCommitted =
    (texts.length > 0 || customs.length > 0) &&
    editor.update(
      (tx) => {
        let caret: Point | null = null;
        for (const { edges, index, text } of texts) {
          const { from, root, to } = edges;
          if (outcomes[index] || (from === to && !text)) continue;
          if (text) insertText(tx, text, span(from, to, root));
          else deleteRange(tx, span(from, to, root));
          caret = point(from + text.length, root);
          done.add(index);
        }
        for (const { index, run } of customs) {
          if (run(tx) !== false) done.add(index);
        }
        if (caret) select(tx, caret);
      },
      { merge: false }
    ) !== null;
  const settle = (plans: readonly Plan[], reason: Refusal['reason']) => {
    for (const { action, id, index } of plans) {
      outcomes[index] ??=
        isCommitted && done.has(index)
          ? { actionId: action.id, diagnosticId: id, status: 'applied' }
          : refuse(id, reason, action.id);
    }
  };
  settle(texts, 'no-op');
  settle(customs, 'declined');
  return outcomes;
}

/** Applies a single diagnostic action against the editor and returns its outcome. */
export const applyDiagnosticAction = (
  editor: Editor,
  diagnosticOrId: Diagnostic | string,
  actionOrIndex?: DiagnosticAction | number | string,
  options?: ApplyDiagnosticActionOptions
): DiagnosticActionOutcome =>
  applyAll(
    editor,
    [{ asked: diagnosticOrId, wanted: actionOrIndex }],
    options
  )[0];

/** Applies multiple diagnostic actions in sequence and returns their batch summary. */
export function applyDiagnosticActions(
  editor: Editor,
  requests: readonly DiagnosticActionRequest[],
  options?: ApplyDiagnosticActionOptions
): DiagnosticBatchActionOutcome {
  const outcomes = editor.readOnly
    ? requests.map(({ diagnosticId }) => refuse(diagnosticId, 'read-only'))
    : applyAll(
        editor,
        requests.map(({ action, diagnosticId }) => ({
          asked: diagnosticId,
          wanted: action,
        })),
        options
      );
  const appliedCount = outcomes.filter((o) => o.status === 'applied').length;
  return {
    appliedCount,
    outcomes,
    skippedCount: outcomes.length - appliedCount,
  };
}
