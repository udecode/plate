import type {
  Doc,
  EditorState,
  NodeJSON,
  NodeKey,
  Point,
  Selection,
  Slice,
  Span,
  Transaction,
} from '../../model';
import { elementAt, isTextblock, widthOf } from '../../model/slice';
import type { InputIntent } from '../../view/types';

export const DEL = {
  kind: 'delete',
  backward: false,
} as const satisfies InputIntent;
export function required<T>(value: T | null | undefined): T {
  if (value == null) throw new RangeError('Missing view boundary');
  return value;
}
export function point(pos: number, root?: string, assoc: -1 | 1 = 1): Point {
  return root === undefined ? { pos, assoc } : { pos, root, assoc };
}
export function span(anchor: Point, focus = anchor): Span {
  return { anchor, focus };
}
export function ordered({ anchor, focus }: Span): Span {
  return anchor.pos <= focus.pos ? span(anchor, focus) : span(focus, anchor);
}
export function isSame(a: Span | null | undefined, b: Span) {
  return a?.anchor.pos === b.anchor.pos && a.focus.pos === b.focus.pos;
}
export function primary(sel: Selection | null) {
  return sel?.kind === 'text'
    ? sel.range
    : sel?.kind === 'multi-range'
      ? sel.ranges[sel.primary]
      : null;
}
export function select(tx: Transaction, range: Span) {
  tx.step({ kind: 'selection', value: { kind: 'text', range } });
}
/** Content that is whole at both ends. */
export function closed(children: readonly NodeJSON[]): Slice {
  return { value: { children }, openStart: 0, openEnd: 0 };
}
function inline(text: string, marks: EditorState['storedMarks'] = {}): Slice {
  return closed(text ? [{ ...marks, text }] : []);
}
/** The marks that text gets in place of a range: those of the text it replaces, or else of the text before it. */
function marksFor({ state }: Transaction, range: Span) {
  const { doc, storedMarks } = state;
  const { anchor, focus } = ordered(range);
  const { pos, root } = anchor;
  const siblings = block(state, anchor)?.node.children;
  for (const side of pos === focus.pos
    ? ([-1, 1] as const)
    : ([1, -1] as const)) {
    const index = doc.path(point(pos, root, side))?.path.at(-1);
    const node = index !== undefined && siblings?.[index];
    if (!node || node.children) continue;
    const { text: _, ...marks } = node;
    return { ...marks, ...storedMarks } as EditorState['storedMarks'];
  }
  return storedMarks;
}
/** The innermost element around a place. */
export function block(state: EditorState, at: Point) {
  const { key } = state.doc.resolve(at).at(-1) ?? {};
  return key ? elementAt(state, key) : null;
}
export function sameBlock(doc: Doc, range: Span) {
  const key = doc.resolve(range.anchor).at(-1)?.key;
  return key !== undefined && key === doc.resolve(range.focus).at(-1)?.key;
}

function replace(tx: Transaction, range: Span, insert: Slice) {
  tx.step({ kind: 'replace', range, insert, fit: 'fit' });
}
function withoutIds(n: NodeJSON): NodeJSON {
  if (!n.children) return n;
  const { id: _id, children, ...rest } = n;
  return { ...rest, children: children.map(withoutIds) };
}
/** Content to put in again. The blocks it was copied from can still be there, so it gets ids of its own. */
export function fresh({ value, ...rest }: Slice): Slice {
  return {
    ...rest,
    value: { ...value, children: value.children.map(withoutIds) },
  };
}

function insertAt(tx: Transaction, range: Span, insert: Slice, enter = false) {
  const { anchor: a, focus: b } = ordered(range);
  const { root } = a;
  const at = (pos: number) => point(pos, root);
  const { state } = tx;
  const { doc, schema } = state;
  const { nodes } = schema;
  const endOf = ({ key }: { key: NodeKey }) =>
    required(elementAt(state, key)).end;
  const l = doc.resolve(a);
  const r = doc.resolve(b);
  const left = l.at(-1);
  const right = r.at(-1);
  const different = left && right && left.key !== right.key;
  const crossing =
    different && (l.length !== r.length || l.at(-2)?.key !== r.at(-2)?.key);
  const { children } = insert.value;
  const blocks = children.some(
    (n) => n.type !== undefined && !nodes[n.type]?.inline
  );
  const all = a.pos === 0 && b.pos === doc.size(root);
  let start = a.pos;
  let caret = start;
  if (all && !blocks) {
    // A fitted empty root receives its filler only at publication.
    const type = Object.keys(nodes).find((key) => isTextblock(state, key));
    if (!type) {
      tx.refuse('missing-text-block');
      return;
    }
    const shell = { type, children } as NodeJSON;
    replace(tx, range, {
      ...insert,
      value: { ...insert.value, children: [shell] },
    });
    select(tx, span(at(widthOf(state, shell) - 1)));
    return;
  }
  if (crossing || (different && (enter || blocks))) {
    // Preserve wrappers on both sides when joining would cross list/table depth.
    let shared = 0;
    while (l[shared] && l[shared]?.key === r[shared]?.key) shared += 1;
    const edge = required(l[shared]);
    const end = endOf(edge) + 1;
    const before = required(r[shared]).start - 1;
    const trim = (lo: number, hi: number) => {
      if (lo < hi) replace(tx, span(at(lo), at(hi)), inline(''));
    };
    trim(right.start, b.pos);
    for (let i = r.length - 1; i > shared; i--) {
      trim(required(r[i - 1]).start, required(r[i]).start - 1);
    }
    trim(end, before);
    for (let i = shared; i < l.length; i++) {
      const frame = required(l[i]);
      const next = l[i + 1];
      trim(next ? endOf(next) + 1 : a.pos, endOf(frame));
    }
    start = blocks ? a.pos + l.length - shared : a.pos;
    caret = enter ? a.pos + l.length + r.length - 2 * shared : start;
    if (children.length) replace(tx, span(at(start)), insert);
  } else if (blocks && left && !all) {
    if (a.pos !== b.pos) replace(tx, range, inline(''));
    const end = endOf(left) - (b.pos - a.pos);
    if (start === left.start && end === start) {
      start -= 1;
      replace(tx, span(at(start), at(start + 2)), insert);
    } else {
      if (start !== end && start !== left.start) {
        tx.step({ kind: 'split', at: a, depth: 1, props: {} });
      }
      start += start === left.start ? -1 : 1;
      replace(tx, span(at(start)), insert);
    }
  } else {
    if (children.length || a.pos !== b.pos) replace(tx, range, insert);
    if (enter) {
      tx.step({ kind: 'split', at: a, depth: 1, props: {} });
      caret += 2;
    }
  }
  if (children.length) {
    caret = start + children.reduce((sum, n) => sum + widthOf(state, n), 0);
    if (blocks) {
      let last = children.at(-1);
      while (last?.children && !nodes[last.type]?.void) {
        caret -= 1;
        last = last.children.at(-1);
      }
    }
  }
  select(tx, span(point(Math.min(caret, tx.state.doc.size(root)), root, -1)));
}

/** Deletes across the edge of a block: joins it with the one next to it when both are of one type. */
function joinAt(tx: Transaction, at: Point, isBackward: boolean) {
  const { doc } = tx.state;
  const { pos, root } = at;
  const here = block(tx.state, at);
  const edge = isBackward ? here?.start : here?.end;
  const side = pos + (isBackward ? -1 : 1);
  if (pos !== edge || side < 1 || side >= doc.size(root)) return;
  const other = block(tx.state, point(pos + (isBackward ? -2 : 2), root));
  if (other?.node.type !== here?.node.type) return;
  tx.step({ kind: 'join', at: point(side, root), depth: 1, props: {} });
  select(tx, span(point(side - 1, root, -1)));
}
/** What the view does with input that the host leaves to it. */
export function apply(tx: Transaction, intent: InputIntent) {
  const range = primary(tx.state.selection);
  if (!range) return;
  const { anchor, focus } = ordered(range);
  if (intent.kind === 'paste') insertAt(tx, range, intent.slice);
  else if (intent.kind === 'break' && !intent.soft) {
    insertAt(tx, range, inline(''), true);
  } else if (intent.kind !== 'delete') {
    const text = intent.kind === 'break' ? '\n' : intent.text;
    insertAt(tx, range, inline(text, marksFor(tx, range)));
  } else if (anchor.pos !== focus.pos) insertAt(tx, range, inline(''));
  else joinAt(tx, anchor, intent.backward);
}
