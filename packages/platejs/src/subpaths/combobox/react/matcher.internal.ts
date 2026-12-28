import {
  type Commit,
  type Editor,
  isElementNode,
  isTextNode,
  LockPolicyPort,
  mapPoint,
  marksGet,
  nodeGet,
  type Path,
  pathEquals,
  pathStartsWith,
  type Point,
  selectionIsCollapsed,
  type Step,
  type TextNode,
} from '../../../core';
import { comparePoints } from '../../../core/clone';
import { hasInputRuleVeto } from '../../../core/input-rules';
import { normalizeRoot } from '../../../core/step-validate';
import {
  extractTypedInsertion as extractCoreTypedInsertion,
  type TypedInsertion,
} from '../../../lib/typed-text';

export type { TypedInsertion };

export type ComboboxPolicy = Readonly<{
  label: string;
  maxQueryLength: number;
  queryPattern: RegExp | null;
  trigger: string | readonly string[];
  triggerPreviousCharPattern: RegExp | null;
  triggerQuery: ((editor: Editor) => boolean) | null;
  triggers: readonly string[];
}>;

export type TrackedRange = Readonly<{
  anchor: Point;
  focus: Point;
  root?: string;
}>;

export const DEFAULT_PREVIOUS_CHAR_PATTERN = /^\s?$/;
export const DEFAULT_MAX_QUERY_LENGTH = 75;
const TYPED_ORIGINS = new Set([
  'combobox:trigger',
  'input:compositionEnd',
  'input:insertText',
]);

const DEFAULT_VETO_ELEMENT_TYPES = new Set(
  'code-block code-line codeBlock codeLine code_block code_line'.split(' ')
);

export const normalizeTriggers = (
  t: string | readonly string[]
): readonly string[] =>
  typeof t === 'string' ? (t ? [t] : []) : t.filter(Boolean);

export const sameStringList = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

export const stateless = (p: RegExp): RegExp =>
  p.global || p.sticky ? new RegExp(p.source, p.flags.replace(/[gy]/g, '')) : p;

export const pointEquals = (a: Point, b: Point): boolean =>
  a.offset === b.offset && pathEquals(a.path, b.path);

export const rangeEdges = (
  r: Readonly<{ anchor: Point; focus: Point }>
): [Point, Point] =>
  comparePoints(r.anchor, r.focus) <= 0
    ? [r.anchor, r.focus]
    : [r.focus, r.anchor];

export function mapTrackedRange(
  range: TrackedRange,
  step: Step,
  mode: 'empty-trigger' | 'extent' | 'trigger',
  emptyTrigger = false
): TrackedRange | null {
  const { root } = range;
  const [start, end] = rangeEdges(range);
  if (mode === 'empty-trigger') {
    const stepRoot = 'root' in step ? normalizeRoot(step.root) : undefined;
    if (
      stepRoot === root &&
      ((step.kind === 'joinNodes' && pathStartsWith(start.path, step.path)) ||
        (step.kind === 'spliceText' &&
          step.removed.length > 0 &&
          pathEquals(step.path, start.path) &&
          step.offset < start.offset &&
          step.offset + step.removed.length >= start.offset))
    ) {
      return null;
    }
  } else if (mode === 'trigger' && step.kind === 'spliceText') {
    if (normalizeRoot(step.root) !== root) return range;
    if (step.removed.length > 0) {
      const samePath = pathEquals(start.path, end.path);
      const hitsStart =
        pathEquals(step.path, start.path) &&
        step.offset + step.removed.length > start.offset &&
        (!samePath || step.offset < end.offset);
      const hitsEnd =
        !samePath &&
        pathEquals(step.path, end.path) &&
        step.offset < end.offset;
      if (hitsStart || hitsEnd) return null;
    }
  }
  const nextStart = mapPoint(
    start,
    step,
    root,
    mode === 'empty-trigger' || (mode === 'extent' && emptyTrigger) ? -1 : 1
  );
  const nextEnd = mapPoint(end, step, root, mode === 'extent' ? 1 : -1);
  if (!nextStart || !nextEnd) return null;
  if (mode === 'trigger') {
    return step.kind === 'spliceText' && comparePoints(nextStart, nextEnd) >= 0
      ? null
      : { anchor: nextStart, focus: nextEnd, root };
  }
  return {
    anchor: nextStart,
    focus:
      mode === 'extent' && comparePoints(nextEnd, nextStart) < 0
        ? nextStart
        : nextEnd,
    root,
  };
}

export function isComboboxQuery(
  query: string,
  policy: ComboboxPolicy
): boolean {
  if (query.length > policy.maxQueryLength || /^\s/.test(query)) return false;
  const pattern = policy.queryPattern ? stateless(policy.queryPattern) : null;
  for (const ch of query) {
    if (ch === '\n' || ch === '\r' || (pattern && !pattern.test(ch))) {
      return false;
    }
  }
  return true;
}

/** Walks text leaves across `[start..end]` under a shared parent; returns false if aborted or non-text. */
export function walkSiblingLeafSlices(
  editor: Editor,
  start: Point,
  end: Point,
  root: string | undefined,
  visit: (
    leaf: TextNode,
    index: number,
    from: number,
    to: number
  ) => boolean | void
): boolean {
  const parent = start.path.slice(0, -1);
  if (
    !pathEquals(parent, end.path.slice(0, -1)) ||
    comparePoints(start, end) > 0
  ) {
    return false;
  }
  const first = start.path.at(-1) ?? 0;
  const last = end.path.at(-1) ?? 0;
  for (let i = first; i <= last; i += 1) {
    const node = nodeGet(editor, [...parent, i], root);
    if (!node || !isTextNode(node)) return false;
    const from = i === first ? start.offset : 0;
    const to = i === last ? end.offset : node.text.length;
    if (to < from || from < 0 || to > node.text.length) return false;
    if (visit(node, i, from, to) === false) return false;
  }
  return true;
}

export function findTypedTrigger(
  editor: Editor,
  ins: Readonly<{ caret: Point; length: number; root?: string }>,
  policy: ComboboxPolicy
): { readonly range: TrackedRange; readonly text: string } | null {
  const triggers =
    policy.triggers.length > 0
      ? policy.triggers
      : normalizeTriggers(policy.trigger);
  if (!triggers.length) return null;
  const maxLen = triggers.reduce((m, t) => Math.max(m, t.length), 0);
  const previousCharSlot = 1;
  const want = ins.length + maxLen + previousCharSlot;
  const parent = ins.caret.path.slice(0, -1);
  const leaves: Array<{ path: Path; start: number; text: string }> = [];
  let got = 0;
  for (let i = ins.caret.path.at(-1) ?? 0; i >= 0 && got < want; i -= 1) {
    const path = [...parent, i];
    const node = nodeGet(editor, path, ins.root);
    if (!node || !isTextNode(node)) break;
    const end = leaves.length ? node.text.length : ins.caret.offset;
    const start = Math.max(0, end - (want - got));
    leaves.push({ path, start, text: node.text.slice(start, end) });
    got += end - start;
  }
  leaves.reverse();
  const full = leaves.map((l) => l.text).join('');
  const typedFrom = Math.max(0, full.length - ins.length);
  const prevPat = policy.triggerPreviousCharPattern
    ? stateless(policy.triggerPreviousCharPattern)
    : null;

  let best: { end: number; start: number; text: string } | null = null;
  for (const trig of triggers) {
    for (let from = full.length; from >= 0;) {
      const start = full.lastIndexOf(trig, from);
      const end = start + trig.length;
      if (start === -1 || end <= typedFrom) break;
      if (!prevPat || prevPat.test(start > 0 ? full[start - 1] : '')) {
        if (
          !best ||
          start > best.start ||
          (start === best.start && end > best.end)
        ) {
          best = { end, start, text: trig };
        }
        break;
      }
      from = start - 1;
    }
  }
  if (!best) return null;
  const pointAt = (off: number, isEnd: boolean): Point => {
    let rem = off;
    for (const l of leaves) {
      if (
        isEnd ? l.text.length > 0 && rem <= l.text.length : rem < l.text.length
      ) {
        return { offset: l.start + rem, path: l.path };
      }
      rem -= l.text.length;
    }
    return ins.caret;
  };
  return {
    range: {
      anchor: pointAt(best.start, false),
      focus: pointAt(best.end, true),
      root: ins.root,
    },
    text: best.text,
  };
}

export function readComboboxQuery(
  editor: Editor,
  trigger: TrackedRange,
  triggerText: string,
  caret: Point,
  typedExtent: TrackedRange,
  policy: ComboboxPolicy,
  caretRoot?: string,
  insertedTriggerText = triggerText
): string | null {
  const [triggerStart, triggerEnd] = rangeEdges(trigger);
  const [, typedEnd] = rangeEdges(typedExtent);
  const triggers =
    policy.triggers.length > 0
      ? policy.triggers
      : normalizeTriggers(policy.trigger);
  if (
    !triggers.includes(triggerText) ||
    trigger.root !== caretRoot ||
    comparePoints(caret, triggerEnd) < 0 ||
    comparePoints(caret, typedEnd) > 0
  ) {
    return null;
  }
  const endLeaf = triggerEnd.path.at(-1) ?? 0;
  const maxTotal = insertedTriggerText.length + policy.maxQueryLength;
  let total = 0;
  let trigLen = 0;
  const parts: string[] = [];
  const ok = walkSiblingLeafSlices(
    editor,
    triggerStart,
    caret,
    caretRoot,
    (leaf, i, from, to) => {
      total += to - from;
      if (total > maxTotal) return false;
      if (i < endLeaf) trigLen += to - from;
      else if (i === endLeaf) trigLen += triggerEnd.offset - from;
      parts.push(leaf.text.slice(from, to));
      return undefined;
    }
  );
  if (!ok) return null;
  const run = parts.join('');
  const q = run.slice(trigLen);
  return run.slice(0, trigLen) === insertedTriggerText &&
    isComboboxQuery(q, policy)
    ? q
    : null;
}

export function hasComboboxVetoAt(
  editor: Editor,
  start: Point,
  end: Point,
  root?: string
): boolean {
  const parentPath = start.path.slice(0, -1);
  const lockPort = editor.getPort(LockPolicyPort);
  if (
    lockPort &&
    (lockPort.isRootLocked(root) ||
      (parentPath.length > 0 && lockPort.isPathLocked(parentPath, root)))
  ) {
    return true;
  }
  for (let d = 1; d <= parentPath.length; d += 1) {
    const anc = nodeGet(editor, parentPath.slice(0, d), root);
    if (!anc || !isElementNode(anc)) continue;
    if (
      DEFAULT_VETO_ELEMENT_TYPES.has(anc.type) ||
      hasInputRuleVeto(editor, anc.type) ||
      editor.state.schema.getElementBehavior(anc).readOnly ||
      (anc as Record<string, unknown>).locked === true
    ) {
      return true;
    }
  }
  if (
    selectionIsCollapsed(editor) &&
    hasInputRuleVeto(editor, marksGet(editor))
  ) {
    return true;
  }
  if (comparePoints(start, end) < 0) {
    let vetoed = false;
    walkSiblingLeafSlices(editor, start, end, root, (leaf, _i, from, to) => {
      if (to > from && hasInputRuleVeto(editor, leaf)) {
        vetoed = true;
        return false;
      }
      return undefined;
    });
    if (vetoed) return true;
  }
  return false;
}

export function extractComboboxTypedInsertion(
  commit: Commit
): TypedInsertion | null {
  const origin = commit.meta?.origin;
  return extractCoreTypedInsertion(commit, {
    allowNonCollapsedBefore: origin === 'combobox:trigger',
    origins: TYPED_ORIGINS,
  });
}
