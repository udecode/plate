import {
  applyStep,
  type CommitAdmission,
  type CommitDraft,
  type Descendant,
  type DocumentValue,
  getNodeAt,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Step,
} from '../core';
import { isPlainRecord } from '../core/step-validate';
import {
  inlineRunEnd,
  isInlineFlowNode,
  mergeDisjointSpans,
} from './text-mask';
import type {
  EditorLensBlockContext,
  LensDefinition,
  RecordLensHandle,
} from './types';

export function isRootAllowed(
  definition: LensDefinition<any>,
  rootName: string,
  prepared?: unknown
): boolean {
  try {
    if (typeof definition.roots === 'function') {
      return Boolean(definition.roots(rootName));
    }
    if (definition.roots && typeof definition.roots.allow === 'function') {
      return Boolean(definition.roots.allow(rootName, { prepared }));
    }
    return true;
  } catch {
    return false;
  }
}

export function findBlockParent(
  blocks: readonly Descendant[],
  id: string
): number {
  let index = -1;
  for (const [i, node] of blocks.entries()) {
    if (node.id !== id || !isElementNode(node)) continue;
    if (index >= 0) return -1;
    index = i;
  }
  return index;
}

function relativeStep(step: Step, parent: number): Step | null {
  switch (step.kind) {
    case 'recordOp':
    case 'setMeta':
    case 'setSelection': {
      return step;
    }
    case undefined:
    case 'rootOp': {
      return null;
    }
    case 'moveNode': {
      if (
        step.fromRoot ||
        step.toRoot ||
        step.from[0] !== parent ||
        step.to[0] !== parent ||
        step.from.length < 2 ||
        step.to.length < 2
      ) {
        return null;
      }
      return { ...step, from: step.from.slice(1), to: step.to.slice(1) };
    }
    default: {
      if (
        step.root ||
        step.path[0] !== parent ||
        (step.path.length === 1 && step.kind !== 'spliceChildren')
      ) {
        return null;
      }
      return { ...step, path: step.path.slice(1) };
    }
  }
}

export function computeSelectedIndices(
  definition: LensDefinition<any>,
  blocks: readonly Descendant[],
  root: string,
  prepared?: unknown
): Set<number> | null {
  const hasBlocks = definition.blocks !== undefined;
  const hasElementsWhere =
    definition.elements && typeof definition.elements.where === 'function';
  if (!hasBlocks && !hasElementsWhere) return null;
  try {
    let selected: Set<number> | null = null;
    if (typeof definition.blocks === 'function') {
      const pred = definition.blocks;
      selected = new Set<number>();
      for (let i = 0; i < blocks.length; i += 1) {
        if (pred(blocks[i])) selected.add(i);
      }
    } else if (definition.blocks && typeof definition.blocks === 'object') {
      if (typeof definition.blocks.select === 'function') {
        const indices = definition.blocks.select(blocks, { prepared, root });
        selected = new Set<number>();
        for (const idx of indices) {
          if (Number.isInteger(idx) && idx >= 0 && idx < blocks.length) {
            selected.add(idx);
          }
        }
      } else if (typeof definition.blocks.where === 'function') {
        selected = new Set<number>();
        for (let i = 0; i < blocks.length; i += 1) {
          if (
            definition.blocks.where(blocks[i], {
              path: [i],
              prepared,
              root,
            })
          ) {
            selected.add(i);
          }
        }
      }
    }
    if (hasElementsWhere && definition.elements?.where) {
      const next = new Set<number>();
      for (let i = 0; i < blocks.length; i += 1) {
        if (selected !== null && !selected.has(i)) continue;
        if (
          definition.elements.where(blocks[i], {
            path: [i],
            prepared,
            root,
          })
        ) {
          next.add(i);
        }
      }
      selected = next;
    }
    return selected;
  } catch {
    return new Set<number>();
  }
}

function isPathHiddenByElementsWhere(
  definition: LensDefinition<any>,
  blocks: readonly Descendant[],
  path: readonly unknown[],
  root: string,
  prepared?: unknown
): boolean {
  if (!definition.elements || typeof definition.elements.where !== 'function') {
    return false;
  }
  const { where } = definition.elements;
  let curNodes = blocks;
  const prefix: number[] = [];
  for (const idx of path) {
    if (typeof idx !== 'number' || !Number.isInteger(idx)) return false;
    const node = curNodes[idx];
    if (!node || !isElementNode(node)) return false;
    prefix.push(idx);
    try {
      if (!where(node, { path: [...prefix], prepared, root })) return true;
    } catch {
      return true;
    }
    curNodes = node.children;
  }
  return false;
}

function getRootBlocksByOptRoot(
  value: DocumentValue,
  root: string | undefined
): readonly Descendant[] {
  if (root === undefined) return value.children;
  if (
    value.roots &&
    isSafeObjectKey(root) &&
    Object.hasOwn(value.roots, root)
  ) {
    return value.roots[root];
  }
  return [];
}

function safeBlockGuard(
  fn: ((node: any, ctx: EditorLensBlockContext) => boolean) | undefined,
  node: Descendant | undefined,
  root: string
): boolean {
  if (!fn) return true;
  if (!node) return false;
  try {
    return Boolean(fn(node, { root }));
  } catch {
    return false;
  }
}

type TextPosition = {
  readonly path: readonly number[];
  readonly offset: number;
  readonly gap?: boolean;
};

function collectRuns(
  blocks: readonly Descendant[],
  index: number,
  range?: TextPosition,
  rootCount?: number
) {
  const block = blocks[index];
  type Run = { text: string; offset?: number };
  const runs: Run[] = [];
  const collect = (
    nodes: readonly Descendant[],
    depth: number,
    inline?: Run,
    start = 0,
    end = nodes.length
  ) => {
    let run = inline;
    for (let i = start; i <= end; i++) {
      const onPath = range && depth >= 0 && range.path[depth] === i;
      const target = onPath && depth === range.path.length - 1;
      if (target && range.gap) {
        if (!run) {
          run = { text: '' };
          runs.push(run);
        }
        run.offset = run.text.length;
      }
      if (i === end) break;
      const node = nodes[i];
      const next = onPath ? depth + 1 : -1;
      if (!isTextNode(node) && !isInlineFlowNode(node)) {
        collect(node.children, next);
        run = inline;
        continue;
      }
      if (!run) {
        run = { text: '' };
        runs.push(run);
      }
      if (target) run.offset = run.text.length + range.offset;
      if (isTextNode(node)) run.text += node.text;
      else collect(node.children, next, run);
    }
  };

  if (
    rootCount === undefined &&
    isElementNode(block) &&
    !isInlineFlowNode(block)
  ) {
    collect(block.children, 1);
  } else {
    let start = index;
    while (start > 0 && isInlineFlowNode(blocks[start - 1])) start -= 1;
    collect(
      blocks,
      0,
      undefined,
      start,
      inlineRunEnd(blocks, index + (rootCount ?? 0))
    );
  }
  return runs;
}

function overlapsSpan(
  span: { start: number; end: number },
  offset: number,
  deleteLength: number
) {
  return deleteLength > 0
    ? offset < span.end && offset + deleteLength > span.start
    : offset >= span.start && offset <= span.end;
}

function rangeOverlapsMaskedSpan(
  definition: LensDefinition<any>,
  blocks: readonly Descendant[],
  index: number,
  range?: TextPosition & { readonly deleteLength: number }
): boolean {
  const mask = definition.text?.mask;
  if (!mask || !blocks[index]) return false;
  try {
    for (const { text, offset } of collectRuns(blocks, index, range)) {
      if (range && offset === undefined) continue;
      const spans = mergeDisjointSpans(mask(text), text.length, '');
      for (const span of spans) {
        if (!range || offset === undefined) return true;
        if (overlapsSpan(span, offset, range.deleteLength)) return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

function changesMaskedSpans(
  definition: LensDefinition<any>,
  before: readonly Descendant[],
  after: readonly Descendant[],
  step: Extract<Step, { kind: 'spliceText' | 'spliceChildren' }>
): boolean {
  const mask = definition.text?.mask;
  if (!mask) return false;
  const root = step.kind === 'spliceChildren' && step.path.length === 0;
  const index = root ? step.index : step.path[0];
  const range =
    step.kind === 'spliceText'
      ? step
      : { path: [...step.path, step.index], offset: 0, gap: true };

  const read = (
    blocks: readonly Descendant[],
    count: number,
    position?: TextPosition
  ) => {
    const runs = collectRuns(blocks, index, position, root ? count : undefined);
    let length = 0;
    let offset: number | undefined;
    const spans = [];
    for (const run of runs) {
      if (run.offset !== undefined) offset = length + run.offset;
      for (const span of mergeDisjointSpans(
        mask(run.text),
        run.text.length,
        definition.text?.replacement ?? '[REDACTED]'
      )) {
        if (
          !root &&
          run.offset !== undefined &&
          overlapsSpan(span, run.offset, step.removed.length)
        ) {
          return null;
        }
        spans.push({
          start: length + span.start,
          end: length + span.end,
          replacement: span.replacement,
        });
      }
      length += run.text.length;
    }
    return { length, offset, spans };
  };
  try {
    const prev = read(before, step.removed.length, range);
    if (!prev || prev.offset === undefined) return true;
    if (
      prev.spans.length &&
      !root &&
      step.kind === 'spliceChildren' &&
      (step.removed.length > 0 ||
        step.insert.length === 0 ||
        step.insert.some(
          (node) => !isTextNode(node) || blockHasMaskedText(definition, node)
        ))
    ) {
      return true;
    }
    const next = read(after, step.insert.length);
    if (!next || prev.spans.length !== next.spans.length) return true;
    if (!prev.spans.length) return false;
    const { offset } = prev;
    const removed = root
      ? collectRuns(step.removed, 0, undefined, step.removed.length).reduce(
          (length, run) => length + run.text.length,
          0
        )
      : 0;
    const delta = next.length - prev.length;
    return prev.spans.some((span, i) => {
      if (root && overlapsSpan(span, offset, removed)) {
        return true;
      }
      const shift = span.start >= offset ? delta : 0;
      const mapped = next.spans[i];
      return (
        span.start + shift !== mapped.start ||
        span.end + shift !== mapped.end ||
        span.replacement !== mapped.replacement
      );
    });
  } catch {
    return true;
  }
}

function positionStrictlyInsideMaskedSpan(
  definition: LensDefinition<any>,
  blocks: readonly Descendant[],
  index: number,
  range: TextPosition
): boolean {
  const mask = definition.text?.mask;
  if (!mask || !blocks[index]) return false;
  try {
    for (const { text, offset } of collectRuns(blocks, index, range)) {
      if (offset === undefined) continue;
      const spans = mergeDisjointSpans(mask(text), text.length, '');
      for (const span of spans) {
        if (offset > span.start && offset < span.end) return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

function sameBlockMaskedRuns(
  definition: LensDefinition<any>,
  beforeBlocks: readonly Descendant[],
  afterBlocks: readonly Descendant[],
  blockIdx: number
): boolean {
  const mask = definition.text?.mask;
  if (!mask) return true;
  const replacement = definition.text?.replacement ?? '[REDACTED]';
  try {
    const beforeRuns = collectRuns(beforeBlocks, blockIdx);
    const afterRuns = collectRuns(afterBlocks, blockIdx);
    if (beforeRuns.length !== afterRuns.length) return false;
    for (let i = 0; i < beforeRuns.length; i += 1) {
      if (beforeRuns[i].text !== afterRuns[i].text) return false;
      const beforeSpans = mergeDisjointSpans(
        mask(beforeRuns[i].text),
        beforeRuns[i].text.length,
        replacement
      );
      const afterSpans = mergeDisjointSpans(
        mask(afterRuns[i].text),
        afterRuns[i].text.length,
        replacement
      );
      if (beforeSpans.length !== afterSpans.length) return false;
      for (let j = 0; j < beforeSpans.length; j += 1) {
        if (
          beforeSpans[j].start !== afterSpans[j].start ||
          beforeSpans[j].end !== afterSpans[j].end ||
          beforeSpans[j].replacement !== afterSpans[j].replacement
        ) {
          return false;
        }
      }
    }
    return true;
  } catch {
    return false;
  }
}

function isAllowedMaskedLeafFormatStep(
  definition: LensDefinition<any>,
  beforeBlocks: readonly Descendant[],
  blockIdx: number,
  step: Step
): boolean {
  if (step.kind === 'setLeafMarks') {
    const target = getNodeAt(beforeBlocks, step.path);
    if (!isTextNode(target)) return false;
    return target.text.length > 0
      ? !rangeOverlapsMaskedSpan(definition, beforeBlocks, blockIdx, {
          deleteLength: target.text.length,
          offset: 0,
          path: step.path,
        })
      : !positionStrictlyInsideMaskedSpan(definition, beforeBlocks, blockIdx, {
          offset: 0,
          path: step.path,
        });
  }
  if (step.kind === 'splitNode' && step.path.length > 1) {
    const target = getNodeAt(beforeBlocks, step.path);
    if (!isTextNode(target)) return false;
    return !positionStrictlyInsideMaskedSpan(
      definition,
      beforeBlocks,
      blockIdx,
      {
        offset: step.position,
        path: step.path,
      }
    );
  }
  if (step.kind === 'joinNodes' && step.path.length > 1) {
    const idx = step.path.at(-1);
    const parent = getNodeAt(beforeBlocks, step.path.slice(0, -1));
    return Boolean(
      isElementNode(parent) &&
      idx !== undefined &&
      idx > 0 &&
      isTextNode(parent.children[idx - 1]) &&
      isTextNode(parent.children[idx])
    );
  }
  return false;
}

export function blockHasMaskedText(
  definition: LensDefinition<any>,
  block: Descendant | undefined
): boolean {
  return !!block && rangeOverlapsMaskedSpan(definition, [block], 0);
}

const deny = (
  code: string,
  lensName: string,
  extra?: string
): CommitAdmission => ({
  allow: false,
  reason:
    extra !== undefined
      ? `${code}:${lensName}:${extra}`
      : `${code}:${lensName}`,
});

function checkStepRootAccess(
  definition: LensDefinition<any>,
  step: Step,
  lensName: string,
  prepared?: unknown
): CommitAdmission | null {
  const check = (r: string | undefined) => {
    if (r === 'main') return deny('lens-root-reserved-main', lensName);
    const name = r ?? 'main';
    return isRootAllowed(definition, name, prepared)
      ? null
      : deny('lens-root-denied', lensName, name);
  };
  if (step.kind === 'rootOp') {
    if (step.root === 'main') return deny('lens-root-reserved-main', lensName);
    if (!definition.roots) return null;
    if (typeof definition.roots === 'function') {
      return deny('lens-root-op-denied', lensName, step.root);
    }
    if (step.op === 'create' && definition.roots.allowCreate !== true) {
      return deny('lens-root-create-denied', lensName, step.root);
    }
    if (step.op === 'delete' && definition.roots.allowDelete !== true) {
      return deny('lens-root-delete-denied', lensName, step.root);
    }
    return check(step.root);
  }
  if (step.kind === 'moveNode') {
    return check(step.fromRoot) ?? check(step.toRoot);
  }
  if (
    step.kind === 'spliceText' ||
    step.kind === 'setLeafMarks' ||
    step.kind === 'spliceChildren' ||
    step.kind === 'splitNode' ||
    step.kind === 'joinNodes' ||
    step.kind === 'setProps'
  ) {
    return check(step.root);
  }
  return null;
}

function checkRecordStep(
  definition: LensDefinition<any>,
  setMap: ReadonlyMap<string, RecordLensHandle>,
  curDoc: DocumentValue,
  step: Extract<Step, { readonly kind: 'recordOp' }>,
  lensName: string,
  prepared?: unknown
): CommitAdmission | null {
  if (step.collection === 'suggestions') {
    for (const sug of [step.next, curDoc.records?.suggestions?.[step.id]]) {
      if (!sug || !isPlainRecord(sug) || !Array.isArray(sug.path)) continue;
      const sugRoot = typeof sug.root === 'string' ? sug.root : undefined;
      const sugRootName = sugRoot ?? 'main';
      if (!isRootAllowed(definition, sugRootName, prepared)) {
        return deny('lens-suggestion-root-denied', lensName, sugRootName);
      }
      const blocks = getRootBlocksByOptRoot(curDoc, sugRoot);
      const blockIdx = sug.path[0];
      if (typeof blockIdx !== 'number') continue;
      const selected = computeSelectedIndices(
        definition,
        blocks,
        sugRootName,
        prepared
      );
      if (
        (selected && !selected.has(blockIdx)) ||
        isPathHiddenByElementsWhere(
          definition,
          blocks,
          sug.path,
          sugRootName,
          prepared
        )
      ) {
        return deny('lens-suggestion-block-hidden', lensName);
      }
      if (rangeOverlapsMaskedSpan(definition, blocks, blockIdx)) {
        const leaf = getNodeAt(blocks, sug.path as readonly number[]);
        const delLen =
          sug.kind === 'delete' && typeof sug.text === 'string'
            ? sug.text.length
            : 0;
        const safe =
          leaf !== undefined &&
          isTextNode(leaf) &&
          typeof sug.offset === 'number' &&
          Number.isFinite(sug.offset) &&
          !rangeOverlapsMaskedSpan(definition, blocks, blockIdx, {
            deleteLength: delLen,
            offset: sug.offset,
            path: sug.path,
          });
        if (!safe) return deny('lens-suggestion-masked-block', lensName);
      }
    }
  }
  if (!definition.records) return null;
  const existing = curDoc.records?.[step.collection]?.[step.id];
  const checkPred = (fn: (val: unknown) => boolean) => {
    try {
      if (
        (existing !== undefined && !fn(existing)) ||
        (step.next !== undefined && !fn(step.next))
      ) {
        return deny('lens-record-where-denied', lensName, step.collection);
      }
    } catch {
      return deny('lens-record-where-denied', lensName, step.collection);
    }
    return null;
  };
  if (typeof definition.records === 'function') {
    const pred = definition.records;
    return checkPred((val) => pred(step.collection, step.id, val));
  }
  const defaultAccess = definition.records.defaultAccess ?? 'deny';
  const handle = setMap.get(step.collection);
  if (handle) {
    if (handle.readOnly) {
      return deny('lens-record-read-only', lensName, step.collection);
    }
    if (handle.spec.where) {
      const w = handle.spec.where;
      const err = checkPred((val) => w(val, step.id));
      if (err) return err;
    }
    if (handle.spec.fields) {
      const allowed = new Set(handle.spec.fields);
      if (step.next !== undefined) {
        if (!isPlainRecord(step.next)) {
          return deny('lens-record-field-denied', lensName, step.collection);
        }
        for (const key of Object.keys(step.next)) {
          if (!allowed.has(key)) {
            return deny(
              'lens-record-field-denied',
              lensName,
              `${step.collection}:${key}`
            );
          }
        }
      }
      if (isPlainRecord(existing)) {
        for (const key of Object.keys(existing)) {
          if (!allowed.has(key)) {
            return deny(
              'lens-record-hidden-field-wipe',
              lensName,
              `${step.collection}:${key}`
            );
          }
        }
      }
    }
    return null;
  }
  return defaultAccess === 'deny' || defaultAccess === 'read-only'
    ? deny('lens-record-denied', lensName, step.collection)
    : null;
}

function checkStateFieldKeys(
  definition: LensDefinition<any>,
  keys: readonly string[],
  lensName: string
): CommitAdmission | null {
  const sf = definition.stateFields;
  if (!sf || sf === 'allow') return null;
  if (!Array.isArray(sf)) return deny('lens-state-fields-denied', lensName);
  const bad = keys.find((k) => !sf.includes(k));
  return bad ? deny('lens-state-field-denied', lensName, bad) : null;
}

/**
 * Evaluates all declarative lens write rules step-by-step against the evolving
 * document state so multi-step index shifts, hidden blocks, masked text,
 * joinNodes/splitNode/moveNode/rootOp, record filters, and stateFields cannot bypass confinement.
 */
export function evaluateLensWriteAdmission(params: {
  readonly definition: LensDefinition<any>;
  readonly draft: CommitDraft;
  readonly hasExplicitBlockGuards: boolean;
  readonly lensName: string;
  readonly projectNodes: (
    nodes: readonly Descendant[],
    root?: string
  ) => readonly Descendant[];
  readonly setMap: ReadonlyMap<string, RecordLensHandle>;
}): CommitAdmission {
  const {
    definition,
    draft,
    hasExplicitBlockGuards,
    lensName,
    projectNodes,
    setMap,
  } = params;
  const blocksSpec =
    typeof definition.blocks === 'object' && definition.blocks !== null
      ? definition.blocks
      : null;
  const blocksReadOnly = blocksSpec?.readOnly === true;
  const effectiveCanRemove =
    blocksSpec?.canRemove ?? blocksSpec?.writable ?? undefined;
  const effectiveWritable = blocksSpec?.writable;
  const isFilteredWithoutGuards = (
    blocks: readonly Descendant[],
    rName: string
  ): boolean =>
    !hasExplicitBlockGuards &&
    !definition.allowWrite &&
    (definition.text?.mask !== undefined ||
      definition.blocks !== undefined ||
      (typeof definition.projectNodes === 'function' &&
        projectNodes(blocks, rName).length !== blocks.length));

  let curDoc: DocumentValue = draft.before;
  let { steps } = draft;
  let prepareDoc = (doc: DocumentValue): unknown => definition.prepare?.(doc);
  if (blocksSpec?.hoist !== undefined) {
    const index = findBlockParent(curDoc.children, blocksSpec.hoist);
    const parent = curDoc.children[index];
    const denied = {
      allow: false,
      reason: `lens-outside-subtree:${lensName}`,
    } as const;
    if (
      !parent ||
      !isElementNode(parent) ||
      isPathHiddenByElementsWhere(
        definition,
        curDoc.children,
        [index],
        'main',
        definition.prepare?.(curDoc)
      )
    ) {
      return denied;
    }
    const scoped: Step[] = [];
    for (const step of steps) {
      const inner = relativeStep(step, index);
      if (!inner) return denied;
      scoped.push(inner);
    }
    steps = scoped;
    if (definition.prepare) {
      // Predicates see the same enclosing document as the read projection.
      prepareDoc = (doc) => {
        const children = [...draft.before.children];
        children[index] = { ...parent, children: doc.children };
        return definition.prepare?.({ ...doc, children });
      };
    }
    curDoc = { ...curDoc, children: parent.children };
  }

  const canInsertBlocks = (
    doc: DocumentValue,
    root: string | undefined,
    index: number,
    count: number
  ) => {
    if (!count || (!definition.blocks && !definition.elements?.where)) {
      return true;
    }
    const blocks = getRootBlocksByOptRoot(doc, root);
    const name = root ?? 'main';
    const selected = blocksSpec?.canInsert
      ? null
      : computeSelectedIndices(definition, blocks, name, prepareDoc(doc));
    const guard = blocksSpec?.canInsert ?? effectiveWritable;
    for (let i = index; i < index + count; i++) {
      if (selected && !selected.has(i)) return false;
      if (!safeBlockGuard(guard, blocks[i], name)) return false;
    }
    return true;
  };

  const fail = (code: string) => deny(code, lensName);
  const tryApply = (doc: DocumentValue, step: Step): DocumentValue | null => {
    try {
      return applyStep(doc, step);
    } catch {
      return null;
    }
  };
  const checkRemovableRange = (
    blocks: readonly Descendant[],
    selected: Set<number> | null,
    start: number,
    count: number,
    rootName: string,
    fallback?: readonly Descendant[]
  ): CommitAdmission | null => {
    for (let k = 0; k < count; k += 1) {
      const idx = start + k;
      if (selected && !selected.has(idx)) {
        return fail('lens-hidden-block-write');
      }
      if (blockHasMaskedText(definition, blocks[idx])) {
        return fail('lens-masked-block-write');
      }
      if (
        !safeBlockGuard(
          effectiveCanRemove,
          blocks[idx] ?? fallback?.[k],
          rootName
        )
      ) {
        return fail('lens-block-remove-denied');
      }
    }
    return null;
  };

  for (const step of steps) {
    if (step.kind === 'setSelection') continue;
    const preparedCur = prepareDoc(curDoc);

    if (step.kind === 'setMeta' || step.kind === 'recordOp') {
      const isShared =
        step.kind === 'recordOp' &&
        (step.collection === 'shared-state' ||
          step.collection === 'v4.registers');
      let denied =
        step.kind === 'setMeta'
          ? checkStateFieldKeys(
              definition,
              [...Object.keys(step.prev), ...Object.keys(step.next)],
              lensName
            )
          : isShared
            ? checkStateFieldKeys(definition, [step.id], lensName)
            : null;
      if (
        !denied &&
        step.kind === 'recordOp' &&
        (!isShared ||
          setMap.has(step.collection) ||
          typeof definition.records === 'function')
      ) {
        denied = checkRecordStep(
          definition,
          setMap,
          curDoc,
          step,
          lensName,
          preparedCur
        );
      }
      if (denied) return denied;
      const next = tryApply(curDoc, step);
      if (!next) return fail('lens-step-apply-failed');
      curDoc = next;
      continue;
    }

    if (blocksReadOnly) return fail('lens-blocks-read-only');
    const rootDenied = checkStepRootAccess(
      definition,
      step,
      lensName,
      preparedCur
    );
    if (rootDenied) return rootDenied;

    if (step.kind === 'rootOp') {
      const prevBlocks = getRootBlocksByOptRoot(curDoc, step.root);
      const nextBlocks = step.next ?? [];
      if (
        isFilteredWithoutGuards(prevBlocks, step.root) ||
        (step.op === 'create' && isFilteredWithoutGuards(nextBlocks, step.root))
      ) {
        return fail('lens-filtered-write');
      }
      if (step.op === 'delete' || prevBlocks.length > 0) {
        const err = checkRemovableRange(
          prevBlocks,
          computeSelectedIndices(definition, prevBlocks, step.root),
          0,
          prevBlocks.length,
          step.root
        );
        if (err) return err;
      }
      if (
        step.op === 'create' &&
        nextBlocks.some((b) => blockHasMaskedText(definition, b))
      ) {
        return fail('lens-masked-block-write');
      }
      const next = tryApply(curDoc, step);
      if (!next) return fail('lens-step-apply-failed');
      curDoc = next;
      if (
        step.op === 'create' &&
        !canInsertBlocks(curDoc, step.root, 0, nextBlocks.length)
      ) {
        return fail('lens-block-insert-denied');
      }
      continue;
    }

    if (step.kind === 'moveNode') {
      const fromOpt = step.fromRoot;
      const toOpt = step.toRoot;
      const fromName = fromOpt ?? 'main';
      const toName = toOpt ?? 'main';
      const fromBlocks = getRootBlocksByOptRoot(curDoc, fromOpt);
      const toBlocks = getRootBlocksByOptRoot(curDoc, toOpt);
      const fromIdx = step.from[0];
      const movedRootBlock =
        typeof fromIdx === 'number' ? fromBlocks[fromIdx] : undefined;
      const fromSel = computeSelectedIndices(
        definition,
        fromBlocks,
        fromName,
        preparedCur
      );
      if (
        isFilteredWithoutGuards(fromBlocks, fromName) ||
        (fromName !== toName && isFilteredWithoutGuards(toBlocks, toName))
      ) {
        return fail('lens-filtered-write');
      }
      if (
        (fromSel && !fromSel.has(fromIdx)) ||
        isPathHiddenByElementsWhere(
          definition,
          fromBlocks,
          step.from,
          fromName,
          preparedCur
        )
      ) {
        return fail('lens-hidden-block-write');
      }
      if (blockHasMaskedText(definition, movedRootBlock)) {
        return fail('lens-masked-block-write');
      }
      if (step.from.length === 1) {
        if (!safeBlockGuard(effectiveCanRemove, movedRootBlock, fromName)) {
          return fail('lens-block-remove-denied');
        }
      } else if (!safeBlockGuard(effectiveWritable, movedRootBlock, fromName)) {
        return fail('lens-block-not-writable');
      }

      if (step.to.length > 1) {
        const parent = step.to.slice(0, -1);
        const depth = step.from.length - 1;
        if (
          fromName === toName &&
          depth < parent.length &&
          step.from.slice(0, depth).every((idx, i) => parent[i] === idx) &&
          step.from[depth] <= parent[depth]
        ) {
          parent[depth] += 1;
        }
        const origDestIdx = parent[0];
        const destBlock =
          typeof origDestIdx === 'number' ? toBlocks[origDestIdx] : undefined;
        const toSel = computeSelectedIndices(
          definition,
          toBlocks,
          toName,
          preparedCur
        );
        if (
          (toSel && !toSel.has(origDestIdx)) ||
          isPathHiddenByElementsWhere(
            definition,
            toBlocks,
            parent,
            toName,
            preparedCur
          )
        ) {
          return fail('lens-hidden-block-write');
        }
        if (blockHasMaskedText(definition, destBlock)) {
          return fail('lens-masked-block-write');
        }
        if (!safeBlockGuard(effectiveWritable, destBlock, toName)) {
          return fail('lens-block-not-writable');
        }
      }

      const nextDoc = tryApply(curDoc, step);
      if (!nextDoc) return fail('lens-step-apply-failed');

      if (step.from.length > 1 && typeof fromIdx === 'number') {
        const srcAfterBlocks = getRootBlocksByOptRoot(nextDoc, fromOpt);
        const srcAfterIdx =
          fromOpt === toOpt &&
          step.to.length === 1 &&
          typeof step.to[0] === 'number' &&
          step.to[0] <= fromIdx
            ? fromIdx + 1
            : fromIdx;
        if (blockHasMaskedText(definition, srcAfterBlocks[srcAfterIdx])) {
          return fail('lens-masked-block-write');
        }
      }
      const destBlocks = getRootBlocksByOptRoot(nextDoc, toOpt);
      if (
        definition.elements?.where &&
        isPathHiddenByElementsWhere(
          definition,
          destBlocks,
          step.to,
          toName,
          prepareDoc(nextDoc)
        )
      ) {
        return fail('lens-hidden-block-write');
      }
      if (
        step.to.length === 1 &&
        !canInsertBlocks(nextDoc, toOpt, step.to[0], 1)
      ) {
        return fail('lens-block-insert-denied');
      }
      if (blockHasMaskedText(definition, destBlocks[step.to[0]])) {
        return fail('lens-masked-block-write');
      }
      curDoc = nextDoc;
      continue;
    }

    if (step.kind === undefined) return fail('lens-unsupported-step');

    const optRoot = step.root;
    const rootName = optRoot ?? 'main';
    const beforeBlocks = getRootBlocksByOptRoot(curDoc, optRoot);
    const selectedBefore = computeSelectedIndices(
      definition,
      beforeBlocks,
      rootName,
      preparedCur
    );
    if (isFilteredWithoutGuards(beforeBlocks, rootName)) {
      return fail('lens-filtered-write');
    }

    if (step.kind === 'spliceChildren' && step.path.length === 0) {
      const remErr = checkRemovableRange(
        beforeBlocks,
        selectedBefore,
        step.index,
        step.removed.length,
        rootName,
        step.removed
      );
      if (remErr) return remErr;
      if (step.insert.some((b) => blockHasMaskedText(definition, b))) {
        return fail('lens-masked-block-write');
      }
      const next = tryApply(curDoc, step);
      if (!next) return fail('lens-step-apply-failed');
      curDoc = next;
      if (!canInsertBlocks(curDoc, optRoot, step.index, step.insert.length)) {
        return fail('lens-block-insert-denied');
      }
      if (
        changesMaskedSpans(
          definition,
          beforeBlocks,
          getRootBlocksByOptRoot(curDoc, optRoot),
          step
        )
      ) {
        return fail('lens-masked-block-write');
      }
      continue;
    }

    const blockIdx = step.path[0];
    const targetBefore =
      typeof blockIdx === 'number' ? beforeBlocks[blockIdx] : undefined;
    if (
      (selectedBefore &&
        typeof blockIdx === 'number' &&
        !selectedBefore.has(blockIdx)) ||
      isPathHiddenByElementsWhere(
        definition,
        beforeBlocks,
        step.path,
        rootName,
        preparedCur
      )
    ) {
      return fail('lens-hidden-block-write');
    }
    if (
      step.kind === 'spliceChildren' &&
      step.path.length >= 1 &&
      step.removed.length > 0
    ) {
      for (let k = 0; k < step.removed.length; k += 1) {
        if (
          isPathHiddenByElementsWhere(
            definition,
            beforeBlocks,
            [...step.path, step.index + k],
            rootName,
            preparedCur
          )
        ) {
          return fail('lens-hidden-block-write');
        }
      }
    }
    const allowMaskedLeafFormat = isAllowedMaskedLeafFormatStep(
      definition,
      beforeBlocks,
      blockIdx,
      step
    );
    if (
      step.kind !== 'spliceText' &&
      step.kind !== 'spliceChildren' &&
      !allowMaskedLeafFormat &&
      rangeOverlapsMaskedSpan(definition, beforeBlocks, blockIdx)
    ) {
      return fail('lens-masked-block-write');
    }
    if (step.kind === 'joinNodes' && step.path.length > 1) {
      const prevIdx = (step.path.at(-1) ?? 0) - 1;
      if (
        prevIdx >= 0 &&
        isPathHiddenByElementsWhere(
          definition,
          beforeBlocks,
          [...step.path.slice(0, -1), prevIdx],
          rootName,
          preparedCur
        )
      ) {
        return fail('lens-hidden-block-write');
      }
    }

    if (step.kind === 'joinNodes' && step.path.length === 1) {
      const prevIdx = blockIdx - 1;
      const prevBlock = prevIdx >= 0 ? beforeBlocks[prevIdx] : undefined;
      if (selectedBefore && !selectedBefore.has(prevIdx)) {
        return fail('lens-hidden-block-write');
      }
      if (blockHasMaskedText(definition, prevBlock)) {
        return fail('lens-masked-block-write');
      }
      if (!safeBlockGuard(effectiveWritable, prevBlock, rootName)) {
        return fail('lens-block-not-writable');
      }
      if (!safeBlockGuard(effectiveCanRemove, targetBefore, rootName)) {
        return fail('lens-block-remove-denied');
      }
      const nextDoc = tryApply(curDoc, step);
      if (!nextDoc) return fail('lens-step-apply-failed');
      if (
        blockHasMaskedText(
          definition,
          getRootBlocksByOptRoot(nextDoc, optRoot)[prevIdx]
        )
      ) {
        return fail('lens-masked-block-write');
      }
      curDoc = nextDoc;
      continue;
    }

    if (!safeBlockGuard(effectiveWritable, targetBefore, rootName)) {
      return fail('lens-block-not-writable');
    }
    const nextDoc = tryApply(curDoc, step);
    if (!nextDoc) return fail('lens-step-apply-failed');

    const afterBlocks = getRootBlocksByOptRoot(nextDoc, optRoot);
    const targetAfter =
      typeof blockIdx === 'number' ? afterBlocks[blockIdx] : undefined;
    if (
      step.kind === 'spliceText' || step.kind === 'spliceChildren'
        ? changesMaskedSpans(definition, beforeBlocks, afterBlocks, step)
        : allowMaskedLeafFormat
          ? !sameBlockMaskedRuns(
              definition,
              beforeBlocks,
              afterBlocks,
              blockIdx
            )
          : rangeOverlapsMaskedSpan(definition, afterBlocks, blockIdx)
    ) {
      return fail('lens-masked-block-write');
    }
    if (step.kind === 'setProps' && step.path.length === 1) {
      if (!safeBlockGuard(effectiveWritable, targetAfter, rootName)) {
        return fail('lens-block-not-writable');
      }
      const selectedAfter = computeSelectedIndices(
        definition,
        afterBlocks,
        rootName,
        prepareDoc(nextDoc)
      );
      if (selectedAfter && !selectedAfter.has(blockIdx)) {
        return fail('lens-hidden-block-write');
      }
    }
    if (step.kind === 'splitNode' && step.path.length === 1) {
      if (!canInsertBlocks(nextDoc, optRoot, blockIdx + 1, 1)) {
        return fail('lens-block-insert-denied');
      }
      if (blockHasMaskedText(definition, afterBlocks[blockIdx + 1])) {
        return fail('lens-masked-block-write');
      }
    }
    curDoc = nextDoc;
  }

  if (definition.allowWrite) {
    return definition.allowWrite(draft);
  }
  return { allow: true };
}
