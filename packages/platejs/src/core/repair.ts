import { chunkedGet, getDocMainChunks } from './chunk-list';
import { cloneValue } from './clone';
import {
  mapDirtyTargetsAcrossStep,
  mapInitialTrees,
  scopedPathKey,
} from './commit-pipeline';
import { isString } from './plugin-utils';
import {
  type CompiledSchema,
  mapElements,
  normalizeElementChildren,
} from './schema';
import type { RawPath } from './scope-coords';
import { advanceTarget } from './step-mapping';
import { normalizeRoot } from './step-validate';
import {
  childrenAt,
  findEdgeTextPoint,
  getNode,
  getRootChildren,
  insertNodes,
} from './tx-operations';
import { setCollapsedSelection } from './tx-selection';
import type { TxDraft } from './tx-types';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
} from './types';

export const normalizeInlineDoc = (
  doc: DocumentValue | readonly Descendant[],
  schema: CompiledSchema
): DocumentValue | readonly Descendant[] =>
  mapInitialTrees(
    doc,
    (nodes) =>
      mapElements(nodes, (n) => {
        if (schema.isVoid(n.type) || !n.children.length) return n;
        const c = normalizeElementChildren(n.children, schema, true);
        return c === n.children ? n : { ...n, children: c };
      }),
    true
  );

const parentOf = (p: Path) => p.slice(0, -1);
export const isInline = (d: TxDraft, n: unknown): n is ElementNode =>
  isElementNode(n) && d.activeSchema.isInline(n.type);
export const createDefaultChildForElement = (
  d: TxDraft,
  parentType: string
): Descendant => {
  const c = d.activeSchema.createDefaultChild(parentType) as
    | Descendant
    | undefined;
  return c && (isTextNode(c) || isElementNode(c)) ? c : { text: '' };
};

export const repairEmptyElements = (d: TxDraft): void => {
  const tgts = new Map<string, readonly [Path, string | undefined, boolean]>();
  const steps = d.recordedSteps;
  for (let i = 0; i < steps.length; i += 1) {
    const s = steps[i];
    const mv = s.kind === 'moveNode';
    if (!mv && (s.kind !== 'spliceChildren' || !s.removed.length)) continue;
    const p = mv ? parentOf(s.from) : s.path;
    if (!p.length) continue;
    const r = normalizeRoot(mv ? s.fromRoot : s.root);
    const fs = d.pendingEmptyRepairForceSel?.has(scopedPathKey(r, p)) ?? false;
    const m: [Path, string | undefined] = [p, r];
    let ok = true;
    for (let j = i + 1; ok && j < steps.length; j += 1) {
      ok = advanceTarget(m, steps[j]);
    }
    if (ok && m[0].length) {
      const k = scopedPathKey(m[1], m[0]);
      if (!tgts.has(k)) tgts.set(k, [m[0], m[1], fs]);
    }
  }
  d.pendingEmptyRepairForceSel?.clear();
  for (const [pp, root, fs] of tgts.values()) {
    const rp = pp as RawPath;
    const nr = normalizeRoot(root);
    const par = getNode(d, rp, nr);
    if (
      !isElementNode(par) ||
      d.activeSchema.isVoid(par.type) ||
      d.activeSchema.nodes.get(par.type)?.contentMin === 0 ||
      par.children.length
    ) {
      continue;
    }
    insertNodes(d, rp, 0, [createDefaultChildForElement(d, par.type)], nr);
    if (fs || d.curSel === null) {
      const cp = [...rp, 0] as unknown as RawPath;
      setCollapsedSelection(
        d,
        findEdgeTextPoint(d, cp, false, nr) ?? { offset: 0, path: cp },
        nr
      );
    }
  }
};

export const repairInlineBoundaries = (d: TxDraft): void => {
  if (!d.recordedSteps.length) return;
  type Tgt = [Path, string | undefined, boolean];
  const tgts: Tgt[] = [];
  const push = (p: Path, r: string | undefined, rec = false) =>
    tgts.push([p, normalizeRoot(r), rec]);
  const nonVoid = (n: unknown): n is ElementNode =>
    isElementNode(n) && !d.activeSchema.isVoid(n.type);
  for (const s of d.recordedSteps) {
    mapDirtyTargetsAcrossStep(tgts, s, false);
    const k = s.kind;
    if (k === 'spliceChildren') {
      if (s.path.length) push(s.path, s.root);
      s.insert.forEach((x, j) => {
        if (nonVoid(x)) push([...s.path, s.index + j], s.root, true);
      });
    } else if (k === 'splitNode' || k === 'joinNodes') {
      const sp = k === 'splitNode';
      const par = parentOf(s.path);
      const i = s.path.at(-1);
      if (s.path.length > 1) push(par, s.root);
      if (sp) push(s.path, s.root);
      if (i !== undefined && (sp || i > 0)) {
        push([...par, i + (sp ? 1 : -1)], s.root);
      }
    } else if (k === 'moveNode') {
      if (s.from.length > 1) push(parentOf(s.from), s.fromRoot);
      if (s.to.length > 1) push(parentOf(s.to), s.toRoot);
      push(s.to, s.toRoot, true);
    } else if (k === 'rootOp' && s.op === 'create') {
      push([], s.root, true);
    }
  }
  const byK = new Map<string, Tgt>();
  for (const t of tgts) {
    const k = scopedPathKey(t[1], t[0]);
    if (!byK.get(k)?.[2]) byK.set(k, t);
  }
  const go = (p: RawPath, nr: string | undefined, rec: boolean): void => {
    const live = p.length ? getNode(d, p, nr) : null;
    if (p.length && !nonVoid(live)) return;
    const init = isElementNode(live) ? live.children : getRootChildren(d, nr);
    if (rec) {
      init.forEach(
        (c, i) => nonVoid(c) && go([...p, i] as unknown as RawPath, nr, true)
      );
    }
    if (!p.length || !init.length) return;
    const ch = rec ? childrenAt(d, p, nr) : init;
    for (let i = ch.length - 1; i >= 0; i -= 1) {
      if (!isInline(d, ch[i])) continue;
      if (i === ch.length - 1) insertNodes(d, p, i + 1, [{ text: '' }], nr);
      if (!isTextNode(ch[i - 1])) insertNodes(d, p, i, [{ text: '' }], nr);
    }
  };
  for (const t of [...byK.values()].sort((a, b) => b[0].length - a[0].length)) {
    go(t[0] as RawPath, normalizeRoot(t[1]), t[2]);
  }
};

const TBL_RE =
  /^(?:grid|t[dh]|tr|table(?:_grid|-(?:cell|header|row)|(?:Cell|Header(?:Cell)?|Row))?)$/;

export const repairRootPrefix = (d: TxDraft): void => {
  const con = d.activeSchema.rootConstraint;
  if (
    !con?.prefix.length ||
    !d.recordedSteps.some(
      (s) =>
        !/^(?:recordOp|setLeafMarks|setMeta|setSelection|spliceText)$/.test(
          s.kind ?? ''
        ) &&
        (!('root' in s) || !s.root || s.root === 'main')
    )
  ) {
    return;
  }
  const mk = (
    type: string,
    props?: Readonly<Record<string, unknown>>
  ): ElementNode => ({
    ...(props ? cloneValue(props) : {}),
    children: [createDefaultChildForElement(d, type)],
    type,
  });
  const bef = getDocMainChunks(d.params.beforeValue);
  const vacId = (idx: number): string | undefined => {
    const p = chunkedGet(bef, idx);
    if (!isElementNode(p) || !isString(p.id) || !p.id) return undefined;
    const cur = getDocMainChunks(d.curValue);
    for (let j = 0; j < cur.length; j += 1) {
      const n = chunkedGet(cur, j);
      if (isElementNode(n) && n.id === p.id) return undefined;
    }
    return p.id;
  };
  const lock = (t: string) => d.activeSchema.isVoid(t) || TBL_RE.test(t);
  con.prefix.forEach((slot, i) => {
    if (!slot) return;
    const ch = chunkedGet(getDocMainChunks(d.curValue), i);
    if (
      isElementNode(ch) &&
      ch.type === slot.type &&
      !Object.entries(slot.properties).some(([k, v]) => !Object.is(ch[k], v))
    ) {
      return;
    }
    const rem = d.recordedSteps.some(
      (s) =>
        s.kind === 'spliceChildren' &&
        !s.path.length &&
        (!s.root || s.root === 'main') &&
        s.index <= i &&
        s.removed.length > s.insert.length
    );
    const vid = vacId(i);
    if (
      !rem &&
      vid === undefined &&
      isElementNode(ch) &&
      !lock(ch.type) &&
      !lock(slot.type)
    ) {
      d.txHandle.setNodeProps([i], { ...slot.properties, type: slot.type });
    } else {
      d.txHandle.insertNodes([], i, [
        mk(
          slot.type,
          vid !== undefined ? { ...slot.properties, id: vid } : slot.properties
        ),
      ]);
    }
  });
  const tgt = con.prefix.length + con.remainderMin;
  const len = getDocMainChunks(d.curValue).length;
  if (con.remainderMin > 0 && len < tgt) {
    const def = con.remainderDefault ?? { type: 'paragraph' };
    d.txHandle.insertNodes(
      [],
      len,
      Array.from({ length: tgt - len }, () => mk(def.type, def.properties))
    );
  }
};
