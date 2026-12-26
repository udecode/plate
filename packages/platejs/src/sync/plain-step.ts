import {
  assertSafeObjectKey,
  cloneValue,
  createNullProtoRecord,
  getNodeAt,
  getOwn,
  isSafeObjectKey,
  pathEquals,
  sameValue,
} from '../core/clone';
import { failErr as fail, isString } from '../core/plugin-utils';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Step,
} from '../core/types';

const { hasOwn, keys: objKeys } = Object;
const nonEmpty = <T extends Record<string, unknown>>(o: T): T | undefined =>
  objKeys(o).length ? o : undefined;
const cpNull = <T>(src?: Readonly<Record<string, T>>): Record<string, T> =>
  Object.assign(createNullProtoRecord<T>(), src);
const check = (ok: boolean, msg: string) => {
  if (!ok) fail(msg);
};
const assertIdx = (v: number, min: number, max: number) =>
  check(Number.isSafeInteger(v) && v >= min && v <= max, `Invalid index ${v}`);
const withDoc = (
  v: DocumentValue,
  p: Partial<DocumentValue>
): DocumentValue => {
  const o: Record<string, unknown> = { children: p.children ?? v.children };
  for (const k of ['roots', 'records', 'meta'] as const) {
    const val = k in p ? p[k] : v[k];
    if (val) o[k] = val;
  }
  return o as unknown as DocumentValue;
};
const rootList = (v: DocumentValue, r?: string) =>
  r === undefined
    ? v.children
    : (assertSafeObjectKey(r, 'root'),
      getOwn(v.roots, r) ?? fail(`Unknown root "${r}"`));

export const getPlainNodeAt = (
  v: DocumentValue,
  path: Path,
  r?: string
): Descendant | null => {
  if (!path.length) return null;
  const list =
    r === undefined
      ? v.children
      : isSafeObjectKey(r)
        ? getOwn(v.roots, r)
        : undefined;
  return list ? getNodeAt(list, path) : null;
};

const replaceInRoot = (
  v: DocumentValue,
  r: string | undefined,
  path: Path,
  upd: (t: Descendant) => Descendant
): DocumentValue => {
  check(path.length > 0, 'Invalid path');
  const d = path.length;
  const st: Array<readonly Descendant[]> = [rootList(v, r)];
  for (let i = 0; i < d - 1; i += 1) {
    const p = st[i][path[i]];
    check(isElementNode(p), 'Expected element');
    st.push((p as ElementNode).children);
  }
  const tgt = st[d - 1][path[d - 1]];
  check(Boolean(tgt), 'Missing node');
  let cur = upd(tgt);
  for (let i = d - 1; ; i -= 1) {
    const nx = st[i].slice();
    nx[path[i]] = cur;
    if (!i) {
      return withDoc(
        v,
        r === undefined ? { children: nx } : { roots: { ...v.roots, [r]: nx } }
      );
    }
    cur = { ...(st[i - 1][path[i - 1]] as ElementNode), children: nx };
  }
};

const spliceInRoot = (
  v: DocumentValue,
  r: string | undefined,
  path: Path,
  idx: number,
  del: number,
  ins: readonly Descendant[],
  exp?: readonly Descendant[],
  dedup = false
): DocumentValue => {
  const sp = (list: readonly Descendant[]) => {
    assertIdx(idx, 0, list.length);
    assertIdx(del, 0, list.length - idx);
    if (exp) {
      for (let i = 0; i < del && i < exp.length; i += 1) {
        check(sameValue(list[idx + i], exp[i]), 'Stale spliceChildren');
      }
    }
    return list
      .slice(0, idx)
      .concat(
        dedup && ins.length ? ins.map((x) => cloneValue(x)) : ins,
        list.slice(idx + del)
      );
  };
  if (path.length) {
    return replaceInRoot(v, r, path, (n) => {
      check(isElementNode(n), 'Expected element');
      return { ...n, children: sp((n as ElementNode).children) };
    });
  }
  const nx = sp(rootList(v, r));
  return withDoc(
    v,
    r === undefined ? { children: nx } : { roots: { ...v.roots, [r]: nx } }
  );
};

const patchRec = <T extends Record<string, unknown>>(
  base: T,
  prev: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>,
  mode?: 'element' | 'text'
): T => {
  const out: Record<string, unknown> = { ...base };
  const skip = (k: string) =>
    !isSafeObjectKey(k) ||
    (mode !== undefined && (k === 'children' || k === 'text'));
  for (const k of objKeys(prev)) {
    if (
      !skip(k) &&
      !(mode !== undefined && k === 'type') &&
      (!hasOwn(next, k) || next[k] === undefined)
    ) {
      delete out[k];
    }
  }
  for (const k of objKeys(next)) {
    if (skip(k)) continue;
    const val = next[k];
    if (mode !== undefined && k === 'type') {
      if (mode === 'element' && isString(val) && val) out.type = val;
    } else if (val === undefined) delete out[k];
    else out[k] = cloneValue(val);
  }
  return out as T;
};

function applyPlainStep(v: DocumentValue, s: Step): DocumentValue {
  switch (s.kind) {
    case 'setProps':
    case 'setLeafMarks':
    case 'spliceText': {
      return replaceInRoot(v, s.root, s.path, (n) => {
        if (s.kind !== 'spliceText') {
          check(s.kind !== 'setLeafMarks' || isTextNode(n), 'Expected text');
          return patchRec(
            n,
            s.prev,
            s.next,
            s.kind === 'setProps' && isElementNode(n) ? 'element' : 'text'
          );
        }
        check(isTextNode(n), 'Expected text');
        const t = (n as { text: string }).text;
        const rl = s.removed.length;
        assertIdx(s.offset, 0, t.length - rl);
        check(
          !rl || t.slice(s.offset, s.offset + rl) === s.removed,
          'Stale spliceText'
        );
        return {
          ...n,
          text: t.slice(0, s.offset) + s.insert + t.slice(s.offset + rl),
        };
      });
    }
    case 'spliceChildren': {
      return spliceInRoot(
        v,
        s.root,
        s.path,
        s.index,
        s.removed.length,
        s.insert,
        s.removed,
        true
      );
    }
    case 'moveNode': {
      const n = getPlainNodeAt(v, s.from, s.fromRoot);
      if (!n) throw new Error('Missing move node');
      const fromIdx = s.from.at(-1);
      const toIdx = s.to.at(-1);
      if (fromIdx === undefined || toIdx === undefined) {
        throw new Error('Invalid move path');
      }
      if (s.fromRoot === s.toRoot && pathEquals(s.from, s.to)) return v;
      return spliceInRoot(
        spliceInRoot(v, s.fromRoot, s.from.slice(0, -1), fromIdx, 1, []),
        s.toRoot,
        s.to.slice(0, -1),
        toIdx,
        0,
        [n]
      );
    }
    case 'splitNode': {
      const n = getPlainNodeAt(v, s.path, s.root);
      if (!n) throw new Error('Missing split node');
      const splitIdx = s.path.at(-1);
      if (splitIdx === undefined) throw new Error('Invalid split path');
      const rp = (s.props ? cloneValue(s.props) : {}) as Record<
        string,
        unknown
      >;
      let pair: Descendant[];
      if (isTextNode(n)) {
        assertIdx(s.position, 0, n.text.length);
        check(
          !hasOwn(rp, 'type') && !hasOwn(rp, 'children'),
          'Invalid splitNode'
        );
        pair = [
          { ...n, text: n.text.slice(0, s.position) },
          { ...rp, text: n.text.slice(s.position) },
        ];
      } else {
        const el = n;
        assertIdx(s.position, 0, el.children.length);
        pair = [
          { ...el, children: el.children.slice(0, s.position) },
          {
            ...rp,
            children: el.children.slice(s.position),
            type: isString(rp.type) ? rp.type : el.type,
          },
        ];
      }
      return spliceInRoot(v, s.root, s.path.slice(0, -1), splitIdx, 1, pair);
    }
    case 'joinNodes': {
      const pp = s.path.slice(0, -1);
      const idx = s.path.at(-1);
      if (idx === undefined || idx <= 0) throw new Error('Cannot join at 0');
      const a = getPlainNodeAt(v, [...pp, idx - 1], s.root);
      const b = getPlainNodeAt(v, s.path, s.root);
      check(Boolean(a && b), 'Missing join nodes');
      const txt = isTextNode(a) && isTextNode(b);
      check(txt || (isElementNode(a) && isElementNode(b)), 'Mismatched join');
      const len = txt ? a.text.length : (a as ElementNode).children.length;
      assertIdx(s.position, len, len);
      const m: Descendant = txt
        ? { ...a, text: a.text + b.text }
        : {
            ...(a as ElementNode),
            children: [
              ...(a as ElementNode).children,
              ...(b as ElementNode).children,
            ],
          };
      return spliceInRoot(v, s.root, pp, idx - 1, 2, [m]);
    }
    case 'rootOp': {
      check(s.root !== 'main', 'Reserved root');
      assertSafeObjectKey(s.root, 'root');
      const nr = cpNull(v.roots);
      if (s.op === 'create') {
        nr[s.root] = (s.next ?? []).map((x) => cloneValue(x));
      } else {
        delete nr[s.root];
      }
      return withDoc(v, { roots: nonEmpty(nr) });
    }
    case 'recordOp': {
      assertSafeObjectKey(s.collection, 'record');
      check(isString(s.id), 'Expected record id');
      const col = getOwn(v.records, s.collection);
      if (s.next === undefined && (!col || !hasOwn(col, s.id))) return v;
      const nc = cpNull(col);
      if (s.next === undefined) delete nc[s.id];
      else nc[s.id] = cloneValue(s.next) as Readonly<Record<string, unknown>>;
      const nr = cpNull(v.records);
      if (nonEmpty(nc)) nr[s.collection] = nc;
      else delete nr[s.collection];
      return withDoc(v, { records: nonEmpty(nr) });
    }
    case 'setMeta': {
      return withDoc(v, {
        meta: nonEmpty(patchRec({ ...v.meta }, s.prev, s.next)),
      });
    }
    default: {
      return v;
    }
  }
}

export const applyPlainSteps = (
  v: DocumentValue,
  steps: readonly Step[]
): DocumentValue => steps.reduce(applyPlainStep, v);
