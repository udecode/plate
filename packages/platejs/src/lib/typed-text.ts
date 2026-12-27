import {
  type Commit,
  type Descendant,
  DOMHostPort,
  type Editor,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
  type Range,
  ReactInputPort,
} from '../core';
import { normalizeRoot } from '../core/step-validate';

export type TypedInsertion = Readonly<{
  caret: Point;
  insertStart: Point;
  length: number;
  range: Range;
  root?: string;
  text: string;
}>;

const TYPED_ORIGINS = new Set(['input:compositionEnd', 'input:insertText']);
const ptEq = (a: Point, b: Point) =>
  a.offset === b.offset && pathEquals(a.path, b.path);

function nodesAt(doc: Commit['before'], path: Path, root?: string) {
  let list: readonly Descendant[] | undefined =
    root !== undefined
      ? doc.roots && Object.hasOwn(doc.roots, root)
        ? doc.roots[root]
        : undefined
      : doc.children;
  for (const idx of path) {
    const cur = list?.[idx];
    if (!cur || !isElementNode(cur)) return null;
    list = cur.children;
  }
  return list ?? null;
}

function flatOf(children: readonly Descendant[], pt: Point | null) {
  const idx = pt ? (pt.path.at(-1) ?? -1) : -1;
  let text = '';
  let offset = -1;
  for (let i = 0; i < children.length; i += 1) {
    const c = children[i];
    if (!isTextNode(c)) {
      if (i === idx) return null;
      text += '\uFFFC';
      continue;
    }
    if (i === idx && pt) {
      if (pt.offset < 0 || pt.offset > c.text.length) return null;
      offset = text.length + pt.offset;
    }
    text += c.text;
  }
  return { offset, text };
}

function backPoint(
  children: readonly Descendant[],
  parentPath: Path,
  caret: Point,
  count: number
): Point | null {
  let rem = count;
  const start = caret.path.at(-1) ?? 0;
  for (let i = start; i >= 0; i -= 1) {
    const c = children[i];
    if (!c || !isTextNode(c)) return null;
    const end = i === start ? caret.offset : c.text.length;
    if (rem <= end) return { offset: end - rem, path: [...parentPath, i] };
    rem -= end;
  }
  return null;
}

export function extractTypedInsertion(
  commit: Commit,
  options?: Readonly<{
    allowNonCollapsedBefore?: boolean;
    origins?: ReadonlySet<string>;
  }>
): TypedInsertion | null {
  const origin = commit.meta?.origin;
  const sel = commit.selectionAfter;
  if (
    !origin ||
    !(options?.origins ?? TYPED_ORIGINS).has(origin) ||
    sel?.kind !== 'text' ||
    !ptEq(sel.anchor, sel.focus)
  ) {
    return null;
  }
  const sb = commit.selectionBefore;
  if (
    !options?.allowNonCollapsedBefore &&
    sb?.kind === 'text' &&
    !ptEq(sb.anchor, sb.focus)
  ) {
    return null;
  }
  const root = normalizeRoot(sel.root);
  const caret = sel.focus;
  if (commit.steps.length === 1) {
    const s = commit.steps[0];
    if (
      s.kind === 'spliceText' &&
      normalizeRoot(s.root) === root &&
      !s.removed.length &&
      s.insert.length > 0 &&
      pathEquals(s.path, caret.path) &&
      s.offset + s.insert.length === caret.offset
    ) {
      const insertStart: Point = { offset: s.offset, path: caret.path };
      return {
        caret,
        insertStart,
        length: s.insert.length,
        range: { anchor: insertStart, focus: caret },
        root,
        text: s.insert,
      };
    }
  }
  const parentPath = caret.path.slice(0, -1);
  const beforeCh = nodesAt(commit.before, parentPath, root);
  const afterCh = nodesAt(commit.after, parentPath, root);
  if (beforeCh && afterCh) {
    const sameParent =
      sb?.kind === 'text' &&
      normalizeRoot(sb.root) === root &&
      pathEquals(sb.anchor.path.slice(0, -1), parentPath) &&
      pathEquals(sb.focus.path.slice(0, -1), parentPath);
    const bf = flatOf(beforeCh, sameParent ? sb.anchor : null);
    const be =
      sameParent && !ptEq(sb.anchor, sb.focus)
        ? flatOf(beforeCh, sb.focus)
        : bf;
    const af = flatOf(afterCh, caret);
    if (bf && be && af && af.offset > 0) {
      const a0 = sameParent
        ? Math.min(bf.offset, be.offset)
        : af.offset - (af.text.length - bf.text.length);
      const a1 = sameParent ? Math.max(bf.offset, be.offset) : a0;
      const len = af.offset - a0;
      if (
        a0 >= 0 &&
        a1 >= a0 &&
        len > 0 &&
        (options?.allowNonCollapsedBefore || a1 === a0) &&
        af.text.length === bf.text.length - (a1 - a0) + len &&
        af.text.slice(0, a0) === bf.text.slice(0, a0) &&
        af.text.slice(af.offset) === bf.text.slice(a1)
      ) {
        const insertStart = backPoint(afterCh, parentPath, caret, len);
        if (insertStart) {
          return {
            caret,
            insertStart,
            length: len,
            range: { anchor: insertStart, focus: caret },
            root,
            text: af.text.slice(a0, af.offset),
          };
        }
      }
    }
  }
  if (!beforeCh && afterCh && caret.offset > 0) {
    const idx = caret.path.at(-1);
    const leaf = idx === undefined ? undefined : afterCh[idx];
    if (leaf && isTextNode(leaf)) {
      const insertStart: Point = { offset: 0, path: caret.path };
      return {
        caret,
        insertStart,
        length: caret.offset,
        range: { anchor: insertStart, focus: caret },
        root,
        text: leaf.text.slice(0, caret.offset),
      };
    }
  }
  return null;
}

/** Subscribes to typed-text notifications from mounted editables on `editor`. */
export function subscribeTypedText(
  editor: Editor,
  fn: (p: {
    readonly editable?: unknown;
    readonly range: Range;
    readonly text: string;
  }) => void
): () => void {
  const portSub = editor.getPort(ReactInputPort)?.subscribeTypedText;
  if (portSub) return portSub(fn);
  return editor.subscribeCommit((commit) => {
    if (editor.lastCommit()?.version !== commit.version) return;
    const inserted = extractTypedInsertion(commit);
    if (!inserted) return;
    const editable =
      editor.getPort(DOMHostPort)?.editable(inserted.root) ??
      editor.getPort(DOMHostPort)?.editable() ??
      undefined;
    fn({
      editable,
      range: inserted.range,
      text: inserted.text,
    });
  });
}
