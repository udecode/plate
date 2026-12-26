import {
  type Commit,
  type Descendant,
  type Editor,
  type ElementNode,
  historyWithoutMerging,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
  type Range,
  type Transaction,
  childrenGet,
  nodeKey,
  nodesGet,
  textDeleteAt,
  textInsertAt,
} from '../core';
import { comparePoints } from '../core/clone';
import type {
  ApplyDiagnosticActionOptions,
  Diagnostic,
  DiagnosticAction,
  DiagnosticActionOutcome,
  DiagnosticActionRequest,
  DiagnosticBatchActionOutcome,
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
  readonly path: Path;
  readonly root?: string;
  readonly text: string;
}

export function orderRangePoints(range: Range): readonly [Point, Point] {
  return comparePoints(range.anchor, range.focus) <= 0
    ? [range.anchor, range.focus]
    : [range.focus, range.anchor];
}

function collectBlockPlainText(node: Descendant): string {
  if (isTextNode(node)) return node.text;
  let out = '';
  for (const child of node.children) {
    out += collectBlockPlainText(child);
  }
  return out;
}

function collectTextLeaves(
  nodes: readonly Descendant[],
  prefix: Path
): Array<{ readonly len: number; readonly path: Path }> {
  const leaves: Array<{ readonly len: number; readonly path: Path }> = [];
  const walk = (list: readonly Descendant[], pathPrefix: Path): void => {
    for (let i = 0; i < list.length; i += 1) {
      const child = list[i];
      const p = [...pathPrefix, i];
      if (isTextNode(child)) {
        leaves.push({ len: child.text.length, path: p });
      } else if (isElementNode(child)) {
        walk(child.children, p);
      }
    }
  };
  walk(nodes, prefix);
  return leaves;
}

function resolveBlockOffsetToPoint(
  block: ElementNode,
  blockPath: Path,
  targetOffset: number,
  edge: 'end' | 'start',
  root?: string
): Point | null {
  const leaves = collectTextLeaves(block.children, blockPath);
  if (leaves.length === 0) return null;
  let acc = 0;
  for (let i = 0; i < leaves.length; i += 1) {
    const leaf = leaves[i];
    const nextAcc = acc + leaf.len;
    const isLast = i === leaves.length - 1;
    const match =
      edge === 'start'
        ? targetOffset < nextAcc || (isLast && targetOffset <= nextAcc)
        : targetOffset <= nextAcc;
    if (match) {
      const clamped = Math.max(0, Math.min(leaf.len, targetOffset - acc));
      return {
        offset: clamped,
        path: leaf.path,
        ...(root !== undefined ? { root } : {}),
      };
    }
    acc = nextAcc;
  }
  const last = leaves.at(-1);
  if (!last) return null;
  return {
    offset: last.len,
    path: last.path,
    ...(root !== undefined ? { root } : {}),
  };
}

function resolveBlockSpanRange(
  block: ElementNode,
  path: Path,
  startOffset: number,
  endOffset: number,
  root?: string
): Range | null {
  const anchor = resolveBlockOffsetToPoint(
    block,
    path,
    startOffset,
    'start',
    root
  );
  const focus = resolveBlockOffsetToPoint(block, path, endOffset, 'end', root);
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
  const { schema } = editor.state;
  const isInlineEl = (node: ElementNode): boolean =>
    Boolean(schema?.isInline(node.type));
  const isVoidEl = (node: ElementNode): boolean =>
    Boolean(schema?.isVoid(node.type));
  const rootChildren = childrenGet(editor, root);

  const walk = (list: readonly Descendant[], prefix: Path): void => {
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (!isElementNode(item)) continue;
      const p = [...prefix, i];
      if (isVoidEl(item)) continue;
      const hasBlockChild = item.children.some(
        (c) => isElementNode(c) && !isInlineEl(c)
      );
      if (hasBlockChild) {
        walk(item.children, p);
      } else {
        const key = nodeKey(editor, item, root) ?? `path:${p.join(',')}`;
        const blockId =
          typeof item.id === 'string' && item.id.length > 0
            ? item.id
            : undefined;
        out.push({
          block: item,
          ...(blockId !== undefined ? { blockId } : {}),
          blockKey: key,
          path: p,
          ...(root !== undefined ? { root } : {}),
          text: collectBlockPlainText(item),
        });
      }
    }
  };
  walk(rootChildren, []);
  return out;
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
    const entry =
      nodesGet(editor, target.blockKey, target.root) ??
      (target.blockId !== undefined
        ? nodesGet(editor, target.blockId, target.root)
        : undefined);
    if (entry && isElementNode(entry[0])) {
      const [block, path] = entry;
      const text = collectBlockPlainText(block);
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
        block,
        path,
        startOff,
        endOff,
        target.root
      );
      if (range) {
        return {
          blockKey: target.blockKey,
          kind: 'range',
          range,
          ...(target.root !== undefined ? { root: target.root } : {}),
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
        blk.block,
        blk.path,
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
    const resolvedPath =
      target.path ??
      (target.blockKey !== undefined
        ? nodesGet(editor, target.blockKey, target.root)?.[1]
        : undefined) ??
      (target.nodeId !== undefined
        ? nodesGet(editor, target.nodeId, target.root)?.[1]
        : undefined);
    if (resolvedPath) {
      return {
        ...(target.blockKey !== undefined ? { blockKey: target.blockKey } : {}),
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

function setCollapsedCaret(tx: Transaction, point: Point, root?: string): void {
  tx.setSelection({
    anchor: point,
    focus: point,
    kind: 'text',
    ...(root !== undefined ? { root } : {}),
  });
}

function applyReplaceTextInTx(
  tx: Transaction,
  range: Range,
  replacement: string,
  root?: string
): boolean {
  const [start, end] = orderRangePoints(range);
  const rangeRoot = root ?? start.root;
  if (pathEquals(start.path, end.path)) {
    const len = end.offset - start.offset;
    if (len > 0) {
      textDeleteAt(
        tx,
        { offset: start.offset, path: start.path },
        len,
        rangeRoot
      );
    }
    if (replacement.length > 0) {
      textInsertAt(
        tx,
        { offset: start.offset, path: start.path },
        replacement,
        rangeRoot
      );
    }
    return len > 0 || replacement.length > 0;
  }

  const rootChildren = rangeRoot ? tx.children(rangeRoot) : tx.children();
  const leaves = collectTextLeaves(rootChildren, []);

  let mutated = false;
  for (let i = leaves.length - 1; i >= 0; i -= 1) {
    const leaf = leaves[i];
    const cmpStart = pathCompare(leaf.path, start.path);
    const cmpEnd = pathCompare(leaf.path, end.path);
    if (cmpStart < 0 || cmpEnd > 0) continue;
    const segStart = cmpStart === 0 ? start.offset : 0;
    const segEnd = cmpEnd === 0 ? end.offset : leaf.len;
    if (segEnd > segStart) {
      textDeleteAt(
        tx,
        { offset: segStart, path: leaf.path },
        segEnd - segStart,
        rangeRoot
      );
      mutated = true;
    }
  }
  if (replacement.length > 0) {
    textInsertAt(
      tx,
      { offset: start.offset, path: start.path },
      replacement,
      rangeRoot
    );
    mutated = true;
  }
  return mutated;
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

  if (editor?.state.readOnly) {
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
    let committed: Commit | null = null;
    const customEdit = action.edit;
    historyWithoutMerging(editor, () => {
      committed = editor.tx(
        (tx) => {
          const res = customEdit.apply({ diagnostic, editor, resolved, tx });
          if (res === false) ok = false;
        },
        { merge: false }
      );
    });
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
    let committed: Commit | null = null;
    historyWithoutMerging(editor, () => {
      committed = editor.tx(
        (tx) => {
          if (
            applyReplaceTextInTx(tx, resolved.range, replacement, rangeRoot)
          ) {
            setCollapsedCaret(
              tx,
              {
                offset: start.offset + replacement.length,
                path: start.path,
                ...(rangeRoot !== undefined ? { root: rangeRoot } : {}),
              },
              rangeRoot
            );
          }
        },
        { merge: false }
      );
    });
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
  if (editor?.state.readOnly) {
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
    let committed: Commit | null = null;
    historyWithoutMerging(editor, () => {
      committed = editor.tx(
        (tx) => {
          let lastCaret: {
            readonly point: Point;
            readonly root?: string;
          } | null = null;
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
              lastCaret = {
                point: {
                  offset: plan.start.offset + replacement.length,
                  path: plan.start.path,
                  ...(rangeRoot !== undefined ? { root: rangeRoot } : {}),
                },
                root: rangeRoot,
              };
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
            setCollapsedCaret(tx, lastCaret.point, lastCaret.root);
          }
        },
        { merge: false }
      );
    });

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
