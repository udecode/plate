import {
  blockOf,
  chainAt,
  type Editor,
  ends,
  facet,
  isCollapsed,
  marksAt,
  point,
  type Point,
  type Receipt,
  runsIn,
  span,
  type Span,
  textOf,
} from '../../../core';
import { inputRuleVetoFacet } from '../../../core/input-rules';

export type ComboboxPolicy = Readonly<{
  label: string;
  maxQueryLength: number;
  queryPattern: RegExp | null;
  trigger: string | readonly string[];
  triggerPreviousCharPattern: RegExp | null;
  triggerQuery: ((editor: Editor) => boolean) | null;
  triggers: readonly string[];
}>;

export const DEFAULT_PREVIOUS_CHAR_PATTERN = /^\s?$/;
export const DEFAULT_MAX_QUERY_LENGTH = 75;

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
  a.pos === b.pos && a.root === b.root;

export const rangeEdges = (r: Span): [Point, Point] =>
  r.anchor.pos <= r.focus.pos ? [r.anchor, r.focus] : [r.focus, r.anchor];

export function mapTrackedRange(
  range: Span,
  receipt: Receipt,
  mode: 'empty-trigger' | 'extent' | 'trigger'
): Span | null {
  const [start, end] = rangeEdges(range);
  const startAssoc: -1 | 1 = mode === 'empty-trigger' ? -1 : 1;
  const endAssoc: -1 | 1 = mode === 'extent' ? 1 : -1;
  const nextStart =
    receipt.map(point(start.pos, start.root, startAssoc)).pieces[0]?.anchor ??
    null;
  const nextEnd =
    receipt.map(point(end.pos, end.root, endAssoc)).pieces[0]?.anchor ?? null;
  if (!nextStart || !nextEnd) return null;
  if (mode === 'trigger' && nextStart.pos >= nextEnd.pos) return null;
  return {
    anchor: nextStart,
    focus: nextEnd.pos < nextStart.pos ? nextStart : nextEnd,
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

export function findTypedTrigger(
  editor: Editor,
  caret: Point,
  insertedLength: number,
  policy: ComboboxPolicy
): { readonly range: Span; readonly text: string } | null {
  const triggers =
    policy.triggers.length > 0
      ? policy.triggers
      : normalizeTriggers(policy.trigger);
  if (!triggers.length) return null;
  const block = blockOf(editor, caret);
  if (!block || caret.pos < block.start || caret.pos > block.end) return null;

  const beforeText = textOf(editor, span(block.start, caret.pos, block.root));
  const typedFrom = Math.max(0, beforeText.length - insertedLength);
  const prevPat = policy.triggerPreviousCharPattern
    ? stateless(policy.triggerPreviousCharPattern)
    : null;

  let best: { end: number; start: number; text: string } | null = null;
  for (const trig of triggers) {
    for (let from = beforeText.length; from >= 0;) {
      const start = beforeText.lastIndexOf(trig, from);
      const end = start + trig.length;
      if (start === -1 || end <= typedFrom) break;
      const prevChar = start > 0 ? (beforeText[start - 1] ?? '') : '';
      if (!prevPat || prevPat.test(prevChar)) {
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
  let textOffset = 0;
  let startPos = block.start + best.start;
  let endPos = block.start + best.end;
  let foundStart = false;
  let foundEnd = false;
  for (const run of runsIn(
    editor.state.doc,
    span(block.start, caret.pos, block.root)
  )) {
    const runLen = run.text.length;
    if (!foundStart && best.start <= textOffset + runLen) {
      startPos = run.from + (best.start - textOffset);
      foundStart = true;
    }
    if (!foundEnd && best.end <= textOffset + runLen) {
      endPos = run.from + (best.end - textOffset);
      foundEnd = true;
      break;
    }
    textOffset += runLen;
  }
  return {
    range: span(startPos, endPos, block.root),
    text: best.text,
  };
}

export function readComboboxQuery(
  editor: Editor,
  trigger: Span,
  triggerText: string,
  caret: Point,
  typedExtent: Span,
  policy: ComboboxPolicy,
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
    triggerStart.root !== caret.root ||
    caret.pos < triggerEnd.pos ||
    caret.pos > typedEnd.pos
  ) {
    return null;
  }
  const block = blockOf(editor, triggerStart);
  if (!block || caret.pos > block.end) return null;

  const maxTotal = insertedTriggerText.length + policy.maxQueryLength;
  if (caret.pos - triggerStart.pos > maxTotal) return null;

  const run = textOf(
    editor,
    span(triggerStart.pos, caret.pos, triggerStart.root)
  );
  const trigLen = triggerEnd.pos - triggerStart.pos;
  const q = run.slice(trigLen);
  return run.slice(0, trigLen) === insertedTriggerText &&
    isComboboxQuery(q, policy)
    ? q
    : null;
}

export function hasComboboxVetoAt(editor: Editor, range: Span): boolean {
  const { from, root } = ends(range);
  const at = point(from, root);
  const vetoes = facet(editor.state, inputRuleVetoFacet);
  const vetoElements = new Set(DEFAULT_VETO_ELEMENT_TYPES);
  const vetoMarks = new Set(['code']);
  for (const veto of vetoes) {
    if (veto.element) vetoElements.add(veto.element);
    if (veto.mark) vetoMarks.add(veto.mark);
  }
  for (const anc of chainAt(editor, at)) {
    if (vetoElements.has(anc.node.type)) return true;
    const rec = anc.node as Readonly<Record<string, unknown>>;
    if (rec.locked === true) return true;
  }
  const hasVetoMark = (marks: Readonly<Record<string, unknown>>): boolean => {
    for (const mark of vetoMarks) {
      if ((marks[mark] ?? null) !== null && marks[mark] !== false) return true;
    }
    return false;
  };
  if (hasVetoMark(marksAt(editor.state, at))) return true;
  if (!isCollapsed(range)) {
    if (hasVetoMark(marksAt(editor.state, range.focus))) return true;
    for (const run of runsIn(editor.state.doc, range)) {
      if (hasVetoMark(run.marks)) return true;
    }
  }
  return false;
}
