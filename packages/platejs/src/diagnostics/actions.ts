import {
  allBlocks,
  type Block,
  byId,
  deleteRange,
  type Editor,
  elementOf,
  type ElementNode,
  insertText,
  type NodeKey,
  point,
  type Point,
  type Receipt,
  runsIn,
  select,
  span,
  type Span,
  textOf,
  type Transaction,
} from '../core';
import type {
  ApplyDiagnosticActionOptions,
  Diagnostic,
  DiagnosticAction,
  DiagnosticActionOutcome,
  DiagnosticActionRequest,
  DiagnosticBatchActionOutcome,
  DiagnosticPath,
  DiagnosticsController,
  DiagnosticTextQuoteAnchor,
  ResolvedDiagnosticTarget,
} from './types';

export const DIAGNOSTICS_CONTROLLERS = new WeakMap<
  Editor,
  DiagnosticsController
>();

export interface CollectedDiagnosticBlock {
  readonly block: ElementNode;
  readonly blockId?: string;
  readonly blockKey: NodeKey;
  readonly end: number;
  readonly path: DiagnosticPath;
  readonly root?: string;
  readonly start: number;
  readonly text: string;
}

export function comparePoints(a: Point, b: Point): number {
  const rootCmp = (a.root ?? '').localeCompare(b.root ?? '');
  if (rootCmp !== 0) return rootCmp;
  return a.pos - b.pos;
}

export function orderRangePoints(range: Span): readonly [Point, Point] {
  return comparePoints(range.anchor, range.focus) <= 0
    ? [range.anchor, range.focus]
    : [range.focus, range.anchor];
}

function resolveBlockOffsetToPoint(
  editor: Editor,
  blockStart: number,
  blockEnd: number,
  targetOffset: number,
  edge: 'end' | 'start',
  root?: string
): Point | null {
  let acc = 0;
  let lastTo = blockStart;
  let foundAny = false;
  for (const run of runsIn(editor.doc, span(blockStart, blockEnd, root))) {
    foundAny = true;
    const len = run.text.length;
    const nextAcc = acc + len;
    const match =
      edge === 'start' ? targetOffset < nextAcc : targetOffset <= nextAcc;
    if (match) {
      const clamped = Math.max(0, Math.min(len, targetOffset - acc));
      return point(run.from + clamped, root, edge === 'start' ? 1 : -1);
    }
    acc = nextAcc;
    lastTo = run.to;
  }
  if (!foundAny) return null;
  return point(lastTo, root, edge === 'start' ? 1 : -1);
}

function resolveBlockSpanRange(
  editor: Editor,
  blockStart: number,
  blockEnd: number,
  startOffset: number,
  endOffset: number,
  root?: string
): Span | null {
  const anchor = resolveBlockOffsetToPoint(
    editor,
    blockStart,
    blockEnd,
    startOffset,
    'start',
    root
  );
  const focus = resolveBlockOffsetToPoint(
    editor,
    blockStart,
    blockEnd,
    endOffset,
    'end',
    root
  );
  if (anchor && focus && comparePoints(anchor, focus) < 0) {
    return Object.freeze({ anchor, focus });
  }
  return null;
}

export function collectDiagnosticBlocks(
  editor: Editor,
  root?: string
): CollectedDiagnosticBlock[] {
  const out: CollectedDiagnosticBlock[] = [];
  for (const blk of allBlocks(editor, root)) {
    const blockId =
      typeof blk.node.id === 'string' && blk.node.id.length > 0
        ? blk.node.id
        : undefined;
    const path = editor.doc.path(point(blk.start, blk.root))?.path ?? [];
    out.push({
      block: blk.node,
      ...(blockId !== undefined ? { blockId } : {}),
      blockKey: blk.key,
      end: blk.end,
      path,
      ...(blk.root !== undefined ? { root: blk.root } : {}),
      start: blk.start,
      text: textOf(editor, blk.key),
    });
  }
  return out;
}

function resolveBlockForTarget(
  editor: Editor,
  blockKey: NodeKey | undefined,
  blockId: string | undefined,
  root?: string
): Block | null {
  if (blockKey !== undefined) {
    const found = elementOf(editor, blockKey);
    if (found) return found;
  }
  if (blockId !== undefined) {
    const key = byId(editor, blockId, root);
    if (key) return elementOf(editor, key);
  }
  return null;
}

/** Resolves a diagnostic's target anchor against the current editor document state. */
export function resolveDiagnosticTarget(
  editor: Editor,
  diagnostic: Diagnostic
): ResolvedDiagnosticTarget {
  const { target } = diagnostic;
  if (target.kind === 'range') {
    return {
      kind: 'range',
      range: target.range,
      ...(target.root !== undefined ? { root: target.root } : {}),
      status: 'exact',
      verifiedLive: true,
    };
  }
  if (target.kind === 'block-text') {
    const blk = resolveBlockForTarget(
      editor,
      target.blockKey,
      target.blockId,
      target.root
    );
    if (blk) {
      const text = textOf(editor, blk.key);
      let startOff = Math.max(0, Math.min(text.length, target.start));
      let endOff = Math.max(startOff, Math.min(text.length, target.end));
      let status: 'exact' | 'fuzzy' = 'exact';
      if (
        target.quote?.exact &&
        text.slice(startOff, endOff) !== target.quote.exact
      ) {
        const idx = text.indexOf(target.quote.exact);
        if (idx !== -1) {
          startOff = idx;
          endOff = idx + target.quote.exact.length;
          status = 'fuzzy';
        }
      }
      const range = resolveBlockSpanRange(
        editor,
        blk.start,
        blk.end,
        startOff,
        endOff,
        blk.root
      );
      if (range) {
        return {
          blockKey: blk.key,
          kind: 'range',
          range,
          ...(blk.root !== undefined ? { root: blk.root } : {}),
          status,
          verifiedLive: true,
        };
      }
    }
    return { kind: 'orphaned', status: 'orphaned', verifiedLive: false };
  }
  if (target.kind === 'quote' && target.anchor.exact.length > 0) {
    const blocks = collectDiagnosticBlocks(editor);
    for (const blk of blocks) {
      const idx = blk.text.indexOf(target.anchor.exact);
      if (idx === -1) continue;
      const range = resolveBlockSpanRange(
        editor,
        blk.start,
        blk.end,
        idx,
        idx + target.anchor.exact.length,
        blk.root
      );
      if (range) {
        return {
          blockKey: blk.blockKey,
          kind: 'range',
          range,
          ...(blk.root !== undefined ? { root: blk.root } : {}),
          status: 'fuzzy',
          verifiedLive: true,
        };
      }
    }
    return { kind: 'orphaned', status: 'orphaned', verifiedLive: false };
  }
  if (target.kind === 'document') {
    return {
      kind: 'document',
      ...(target.root !== undefined ? { root: target.root } : {}),
      status: 'exact',
      verifiedLive: true,
    };
  }
  if (target.kind === 'record') {
    return {
      ...(target.field !== undefined ? { field: target.field } : {}),
      kind: 'record',
      recordId: target.recordId,
      recordSet: target.recordSet,
      status: 'exact',
      verifiedLive: true,
    };
  }
  if (target.kind === 'node') {
    const blk = resolveBlockForTarget(
      editor,
      target.blockKey,
      target.nodeId,
      target.root
    );
    const resolvedPath =
      target.path ??
      (blk ? editor.doc.path(point(blk.start, blk.root))?.path : undefined);
    if (resolvedPath) {
      return {
        ...(blk
          ? { blockKey: blk.key }
          : target.blockKey !== undefined
            ? { blockKey: target.blockKey }
            : {}),
        kind: 'node',
        path: resolvedPath,
        ...(target.root !== undefined ? { root: target.root } : {}),
        status: 'exact',
        verifiedLive: true,
      };
    }
  }
  return { kind: 'orphaned', status: 'orphaned', verifiedLive: false };
}

/** Capture a resilient `TextQuoteAnchor` for a diagnostic span. */
export function captureDiagnosticQuote(
  _editor: Editor,
  diagnostic: Diagnostic
): DiagnosticTextQuoteAnchor | null {
  const { target } = diagnostic;
  if (target.kind === 'quote') return target.anchor;
  if (
    (target.kind === 'block-text' || target.kind === 'range') &&
    target.quote
  ) {
    return target.quote;
  }
  if (diagnostic.matchedText) {
    return Object.freeze({ exact: diagnostic.matchedText });
  }
  return null;
}

function resolveDiagnosticFromEditor(
  editor: Editor,
  diagnosticOrId: Diagnostic | string,
  options?: ApplyDiagnosticActionOptions
): Diagnostic | undefined {
  if (typeof diagnosticOrId !== 'string') return diagnosticOrId;
  const fromStore = options?.store?.get(diagnosticOrId);
  if (fromStore) return fromStore;

  return DIAGNOSTICS_CONTROLLERS.get(editor)?.store.get(diagnosticOrId);
}

function resolveActionForDiagnostic(
  diagnostic: Diagnostic,
  actionOrIndex?: DiagnosticAction | number | string
): DiagnosticAction | undefined {
  if (typeof actionOrIndex === 'number') {
    return diagnostic.actions[actionOrIndex];
  }
  if (typeof actionOrIndex === 'string') {
    return diagnostic.actions.find((a) => a.id === actionOrIndex);
  }
  if (actionOrIndex) {
    return actionOrIndex;
  }
  return diagnostic.actions.find((a) => a.isPreferred) ?? diagnostic.actions[0];
}

function validateDiagnosticAction(
  editor: Editor,
  diagnostic: Diagnostic,
  actionOrIndex: DiagnosticAction | number | string | undefined,
  options?: ApplyDiagnosticActionOptions
) {
  const action = resolveActionForDiagnostic(diagnostic, actionOrIndex);
  if (!action) {
    return {
      ok: false as const,
      outcome: {
        diagnosticId: diagnostic.id,
        reason: 'action-not-found',
        status: 'not-found',
      } satisfies DiagnosticActionOutcome,
    };
  }
  const resolved = resolveDiagnosticTarget(editor, diagnostic);
  if (resolved.kind === 'orphaned') {
    return {
      ok: false as const,
      outcome: {
        actionId: action.id,
        diagnosticId: diagnostic.id,
        reason: 'orphaned',
        status: 'stale',
      } satisfies DiagnosticActionOutcome,
    };
  }
  if (options?.canWrite && !options.canWrite(editor, resolved)) {
    return {
      ok: false as const,
      outcome: {
        actionId: action.id,
        diagnosticId: diagnostic.id,
        reason: 'write-denied',
        status: 'refused',
      } satisfies DiagnosticActionOutcome,
    };
  }
  return { action, ok: true as const, resolved };
}

function setCollapsedCaret(tx: Transaction, at: Point): void {
  select(tx, at);
}

function applyReplaceTextInTx(
  tx: Transaction,
  range: Span,
  replacement: string,
  root?: string
): boolean {
  const [start, end] = orderRangePoints(range);
  const rangeRoot = root ?? start.root;
  const targetSpan = span(start.pos, end.pos, rangeRoot);
  if (end.pos === start.pos && replacement.length === 0) return false;
  if (replacement.length > 0) {
    insertText(tx, replacement, targetSpan);
  } else {
    deleteRange(tx, targetSpan);
  }
  return true;
}

/** Applies a single diagnostic action against the editor and returns its outcome. */
export function applyDiagnosticAction(
  editor: Editor,
  diagnosticOrId: Diagnostic | string,
  actionOrIndex?: DiagnosticAction | number | string,
  options?: ApplyDiagnosticActionOptions
): DiagnosticActionOutcome {
  const diagnostic = resolveDiagnosticFromEditor(
    editor,
    diagnosticOrId,
    options
  );
  const diagnosticId =
    typeof diagnosticOrId === 'string' ? diagnosticOrId : diagnosticOrId.id;
  if (!diagnostic) {
    return {
      diagnosticId,
      reason: 'diagnostic-not-found',
      status: 'not-found',
    };
  }

  if (editor.readOnly) {
    return {
      diagnosticId: diagnostic.id,
      reason: 'read-only',
      status: 'read-only',
    };
  }

  const validated = validateDiagnosticAction(
    editor,
    diagnostic,
    actionOrIndex,
    options
  );
  if (!validated.ok) return validated.outcome;
  const { action, resolved } = validated;

  if (action.edit.kind === 'custom') {
    let ok = true;
    const customEdit = action.edit;
    const committed: Receipt | null = editor.update(
      (tx) => {
        const res = customEdit.apply({ diagnostic, editor, resolved, tx });
        if (res === false) ok = false;
      },
      { merge: false }
    );
    return ok && committed !== null
      ? { actionId: action.id, diagnosticId: diagnostic.id, status: 'applied' }
      : {
          actionId: action.id,
          diagnosticId: diagnostic.id,
          reason: 'declined',
          status: 'refused',
        };
  }

  if (resolved.kind === 'range') {
    const replacement = action.edit.text;
    const [start] = orderRangePoints(resolved.range);
    const rangeRoot = resolved.root ?? start.root;
    const committed: Receipt | null = editor.update(
      (tx) => {
        if (applyReplaceTextInTx(tx, resolved.range, replacement, rangeRoot)) {
          setCollapsedCaret(
            tx,
            point(start.pos + replacement.length, rangeRoot)
          );
        }
      },
      { merge: false }
    );
    if (committed !== null) {
      return {
        actionId: action.id,
        diagnosticId: diagnostic.id,
        status: 'applied',
      };
    }
  }

  return {
    actionId: action.id,
    diagnosticId: diagnostic.id,
    reason: 'no-op',
    status: 'refused',
  };
}

/** Applies multiple diagnostic actions in sequence and returns their batch summary. */
export function applyDiagnosticActions(
  editor: Editor,
  requests: readonly DiagnosticActionRequest[],
  options?: ApplyDiagnosticActionOptions
): DiagnosticBatchActionOutcome {
  if (requests.length === 0) {
    return { appliedCount: 0, outcomes: [], skippedCount: 0 };
  }
  if (editor.readOnly) {
    const outcomes: DiagnosticActionOutcome[] = requests.map((req) => ({
      diagnosticId: req.diagnosticId,
      reason: 'read-only',
      status: 'read-only',
    }));
    return { appliedCount: 0, outcomes, skippedCount: outcomes.length };
  }

  type PlannedItem = {
    readonly action: DiagnosticAction;
    readonly diagnostic: Diagnostic;
    readonly index: number;
    readonly resolved: ResolvedDiagnosticTarget;
  };
  type RangePlannedItem = PlannedItem & {
    readonly end: Point;
    readonly start: Point;
  };

  const outcomes = new Array<DiagnosticActionOutcome | undefined>(
    requests.length
  );
  const rangePlans: RangePlannedItem[] = [];
  const customPlans: PlannedItem[] = [];

  for (let i = 0; i < requests.length; i += 1) {
    const req = requests[i];
    const diagnostic = resolveDiagnosticFromEditor(
      editor,
      req.diagnosticId,
      options
    );
    if (!diagnostic) {
      outcomes[i] = {
        diagnosticId: req.diagnosticId,
        reason: 'diagnostic-not-found',
        status: 'not-found',
      };
      continue;
    }
    const validated = validateDiagnosticAction(
      editor,
      diagnostic,
      req.action,
      options
    );
    if (!validated.ok) {
      outcomes[i] = validated.outcome;
      continue;
    }
    const { action, resolved } = validated;
    if (action.edit.kind === 'custom') {
      customPlans.push({ action, diagnostic, index: i, resolved });
    } else if (resolved.kind === 'range') {
      const [start, end] = orderRangePoints(resolved.range);
      rangePlans.push({ action, diagnostic, end, index: i, resolved, start });
    } else {
      outcomes[i] = {
        actionId: action.id,
        diagnosticId: diagnostic.id,
        reason: 'no-op',
        status: 'refused',
      };
    }
  }

  // Sort range plans in reverse document order so later edits never shift earlier offsets.
  rangePlans.sort(
    (a, b) => comparePoints(b.start, a.start) || comparePoints(b.end, a.end)
  );

  const nonOverlappingRangePlans: RangePlannedItem[] = [];
  let prevStart: Point | null = null;
  let prevRoot: string | undefined;
  for (const plan of rangePlans) {
    const planRoot =
      plan.resolved.kind === 'range'
        ? (plan.resolved.root ?? plan.start.root)
        : undefined;
    if (
      prevStart !== null &&
      planRoot === prevRoot &&
      comparePoints(plan.end, prevStart) > 0
    ) {
      outcomes[plan.index] = {
        actionId: plan.action.id,
        diagnosticId: plan.diagnostic.id,
        reason: 'overlapping-batch-target',
        status: 'refused',
      };
      continue;
    }
    nonOverlappingRangePlans.push(plan);
    prevStart = plan.start;
    prevRoot = planRoot;
  }

  if (nonOverlappingRangePlans.length > 0 || customPlans.length > 0) {
    const appliedInTx = new Set<number>();
    const declinedInTx = new Set<number>();
    const committed: Receipt | null = editor.update(
      (tx) => {
        let lastCaret: Point | null = null;
        for (const plan of nonOverlappingRangePlans) {
          if (
            plan.action.edit.kind !== 'replace-text' ||
            plan.resolved.kind !== 'range'
          ) {
            continue;
          }
          const rangeRoot = plan.resolved.root ?? plan.start.root;
          const replacement = plan.action.edit.text;
          if (
            applyReplaceTextInTx(
              tx,
              plan.resolved.range,
              replacement,
              rangeRoot
            )
          ) {
            appliedInTx.add(plan.index);
            lastCaret = point(plan.start.pos + replacement.length, rangeRoot);
          }
        }
        for (const plan of customPlans) {
          if (plan.action.edit.kind !== 'custom') continue;
          const res = plan.action.edit.apply({
            diagnostic: plan.diagnostic,
            editor,
            resolved: plan.resolved,
            tx,
          });
          if (res === false) {
            declinedInTx.add(plan.index);
          } else {
            appliedInTx.add(plan.index);
          }
        }
        if (lastCaret) {
          setCollapsedCaret(tx, lastCaret);
        }
      },
      { merge: false }
    );

    for (const plan of [...nonOverlappingRangePlans, ...customPlans]) {
      if (declinedInTx.has(plan.index)) {
        outcomes[plan.index] = {
          actionId: plan.action.id,
          diagnosticId: plan.diagnostic.id,
          reason: 'declined',
          status: 'refused',
        };
      } else if (committed !== null && appliedInTx.has(plan.index)) {
        outcomes[plan.index] = {
          actionId: plan.action.id,
          diagnosticId: plan.diagnostic.id,
          status: 'applied',
        };
      } else {
        outcomes[plan.index] = {
          actionId: plan.action.id,
          diagnosticId: plan.diagnostic.id,
          reason: 'no-op',
          status: 'refused',
        };
      }
    }
  }

  const finalOutcomes: DiagnosticActionOutcome[] = outcomes.map(
    (o, i) =>
      o ?? {
        diagnosticId: requests[i].diagnosticId,
        reason: 'no-op',
        status: 'refused',
      }
  );
  const appliedCount = finalOutcomes.filter(
    (o) => o.status === 'applied'
  ).length;
  return {
    appliedCount,
    outcomes: finalOutcomes,
    skippedCount: finalOutcomes.length - appliedCount,
  };
}
