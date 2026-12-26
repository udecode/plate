import { getNodeAt, getOwn, isSafeObjectKey } from './clone';
import type { ElementIdDraft } from './element-ids';
import { findEdgeTextPointIn } from './node-query';
import type { CompiledSchema } from './schema';
import type { StagedNodeTracker } from './session';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  type Path,
  type Selection,
  type Step,
} from './types';

const plainNodeAt = (
  doc: DocumentValue,
  path: Path,
  root?: string
): Descendant | null => {
  if (!path.length) return null;
  const list =
    root !== undefined
      ? isSafeObjectKey(root)
        ? getOwn(doc.roots, root)
        : undefined
      : doc.children;
  return list ? getNodeAt(list, path) : null;
};

export function decisionRepairs(
  doc: DocumentValue,
  steps: readonly Step[],
  schema: CompiledSchema,
  draft?: ElementIdDraft,
  createIndex?: (d: DocumentValue) => (det: boolean) => ElementIdDraft
) {
  const repairs: Step[] = [];
  if (
    !steps.some(
      (s) => s.kind === 'recordOp' && s.collection === 'authored-verdicts'
    )
  ) {
    return repairs;
  }
  let ids = draft;
  const seen = new Set<ElementNode>();
  for (const s of steps) {
    if (s.kind !== 'spliceChildren' || !s.path.length || !s.removed.length) {
      continue;
    }
    const p = plainNodeAt(doc, s.path, s.root);
    if (!isElementNode(p) || seen.has(p)) continue;
    seen.add(p);
    const min = schema.element(p.type)?.contentMin ?? 0;
    if (p.children.length >= min) continue;
    ids ??= createIndex?.(doc)(true);
    const insert = Array.from({ length: min - p.children.length }, () =>
      schema.createDefaultChild(p.type)
    );
    const step: Step = {
      index: p.children.length,
      insert,
      kind: 'spliceChildren',
      path: s.path,
      removed: [],
      ...(s.root && { root: s.root }),
    };
    repairs.push(ids ? ids.prepare(doc, step) : step);
  }
  return repairs;
}

export function recoverRemoteReplay(
  schema: CompiledSchema,
  bv: DocumentValue,
  cv0: DocumentValue,
  bs: Selection | null,
  cs0: Selection | null,
  steps: readonly Step[],
  prep: Step[],
  st: StagedNodeTracker,
  ids: ElementIdDraft | undefined,
  stepOps: {
    readonly applyStep: (
      doc: DocumentValue,
      step: Step,
      tracker?: StagedNodeTracker
    ) => DocumentValue;
    readonly getNodeAtDoc: (
      doc: DocumentValue,
      path: Path,
      root?: string
    ) => Descendant | null;
    readonly mapSelection: (
      sel: Selection | null,
      step: Step
    ) => Selection | null;
  }
): readonly [DocumentValue, Selection | null] {
  let cv = cv0;
  let cs = cs0;
  const pr = !cs && bs && 'root' in bs ? bs.root : undefined;
  if (pr) {
    const owns = (n: Descendant) =>
      isElementNode(n) && Object.values(n.childRoots ?? {}).includes(pr);
    const oi = bv.children.findIndex(owns);
    const ow = bv.children[oi];
    if (isElementNode(ow) && schema.isVoid(ow.type)) {
      const idx = cv.children.findIndex(owns);
      if (idx !== -1) cs = { kind: 'node', mode: 'block', paths: [[idx]] };
      else {
        const pt = findEdgeTextPointIn(
          (p, r) => stepOps.getNodeAtDoc(cv, p, r),
          () => cv.children,
          [oi],
          false
        );
        if (pt) cs = { anchor: pt, focus: pt, kind: 'text' };
      }
    }
  }
  if (ids) {
    for (const rep of decisionRepairs(cv, steps, schema, ids)) {
      cv = stepOps.applyStep(cv, rep, st);
      cs = stepOps.mapSelection(cs, rep);
      prep.push(rep);
    }
  }
  return [cv, cs];
}
