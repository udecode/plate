import { getProjectedNodeOrigin } from './clone-extra';
import { getOrInit, isObj, nonEmptyString } from './plugin-utils';
import {
  AuthoredPolicyPort,
  type CapabilitySlot,
  HOOK_PROJECT_READ,
  type PortToken,
  READ_PROJECTION_RUNNER,
} from './ports';
import type { InternalSession } from './session';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  type ReadView,
} from './types';

const { entries: objEntries, keys: objKeys } = Object;
const AUTHORED_CAPABILITY_ID =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.authored');

const isEmpty = (o: object | undefined) => !o || !objKeys(o).length;
const idOf = (n: Descendant) =>
  nonEmptyString((n as { readonly id?: unknown }).id) ?? null;

export function viewToDocumentValue(v: ReadView): DocumentValue {
  const d: Record<string, unknown> = { children: v.children };
  if (!isEmpty(v.roots)) d.roots = v.roots;
  if (!isEmpty(v.records)) d.records = v.records;
  if (!isEmpty(v.meta)) {
    d.meta = v.meta;
    Object.defineProperty(d, 'metadata', {
      configurable: true,
      enumerable: false,
      value: v.meta,
      writable: false,
    });
  }
  return d as unknown as DocumentValue;
}

function presKeys(
  raw: readonly Descendant[],
  proj: readonly Descendant[],
  copy: (a: object, b: object) => void
): void {
  if (raw === proj) return;
  const rSet = new Set<object>(raw);
  const byId = new Map<string, Descendant>();
  for (const r of raw) {
    const id = idOf(r);
    if (id && !byId.has(id)) byId.set(id, r);
  }
  const cl = new Set<object>();
  const same = raw.length === proj.length;
  const ok = (a: Descendant, b: Descendant) =>
    !cl.has(a) &&
    isElementNode(a) === isElementNode(b) &&
    (!isElementNode(a) || a.type === b.type);
  for (let i = 0; i < proj.length; i += 1) {
    const p = proj[i];
    if (rSet.has(p)) {
      cl.add(p);
      continue;
    }
    const o = getProjectedNodeOrigin(p);
    const pid = idOf(p);
    const bid = pid ? byId.get(pid) : undefined;
    let m: Descendant | undefined =
      o && rSet.has(o) && !cl.has(o)
        ? (o as Descendant)
        : bid && ok(bid, p)
          ? bid
          : undefined;
    if (!m && same) {
      const r = raw[i];
      const rid = idOf(r);
      if ((!rid || !pid || rid === pid) && ok(r, p)) m = r;
    }
    if (!m) continue;
    cl.add(m);
    copy(m, p);
    if (isElementNode(m) && isElementNode(p)) {
      presKeys(m.children, p.children, copy);
    }
  }
}

export function preserveDocProjectedNodeKeys(
  raw: DocumentValue,
  view: ReadView,
  copy: (a: object, b: object) => void
): void {
  presKeys(raw.children, view.children, copy);
  if (raw.roots && view.roots) {
    for (const [k, ch] of objEntries(view.roots)) {
      if (Object.hasOwn(raw.roots, k)) presKeys(raw.roots[k], ch, copy);
    }
  }
}

const isProj = (c: CapabilitySlot<any, any>, sk?: ReadonlySet<symbol>) =>
  (c.hookMask & HOOK_PROJECT_READ) !== 0 && !sk?.has(c.id);
const activeProj =
  /*#__PURE__*/
  new WeakMap<object, Set<symbol>>();

export function hasActiveReadProjection(
  caps: ReadonlyArray<CapabilitySlot<any, any>>,
  mask: number,
  getPort: <T>(t: PortToken<T>) => T | undefined
): boolean {
  return (
    (mask & HOOK_PROJECT_READ) !== 0 &&
    caps.some(
      (c) =>
        (c.hookMask & HOOK_PROJECT_READ) !== 0 &&
        (c.id !== AUTHORED_CAPABILITY_ID ||
          (
            getPort(AuthoredPolicyPort) as
              | { readonly getViewMode?: () => string }
              | undefined
          )?.getViewMode?.() !== 'raw')
    )
  );
}

export function runReadProjectionCaps(
  session: InternalSession,
  view: ReadView,
  caps: ReadonlyArray<CapabilitySlot<any, any>>,
  skip?: ReadonlySet<symbol>
): ReadView {
  if (!isObj(session) || !session.capabilityInstances) return view;
  const act = getOrInit(activeProj, session, () => new Set<symbol>());
  let cur = view;
  for (const c of caps) {
    if (act.has(c.id) || !isProj(c, skip)) continue;
    const inst = session.capabilityInstances.get(c.id);
    if (!inst?.projectRead) continue;
    act.add(c.id);
    try {
      cur = inst.projectRead(cur);
    } finally {
      act.delete(c.id);
    }
  }
  return cur;
}

function projectSessionReadView(
  session: InternalSession,
  raw: DocumentValue,
  caps: ReadonlyArray<CapabilitySlot<any, any>>,
  mask: number,
  skip?: ReadonlySet<symbol>
): ReadView {
  const base = {
    meta: raw.meta ?? {},
    records: raw.records ?? {},
    roots: raw.roots ?? {},
    selection: session.selection,
    storedMarks: session.storedMarks,
  };
  if ((mask & HOOK_PROJECT_READ) === 0 || !caps.some((c) => isProj(c, skip))) {
    return Object.defineProperty(base as ReadView, 'children', {
      configurable: true,
      enumerable: true,
      get: () => raw.children,
    });
  }
  const view = runReadProjectionCaps(
    session,
    { ...base, children: raw.children },
    caps,
    skip
  );
  preserveDocProjectedNodeKeys(raw, view, (a, b) => session.copyNodeKey(a, b));
  return view;
}

const READ_PROJECTION_API =
  /*#__PURE__*/
  Object.freeze({
    hasActiveReadProjection,
    projectSessionReadView,
    runReadProjectionCaps,
    viewToDocumentValue,
  });

export type ReadProjectionApi = typeof READ_PROJECTION_API;

export function withReadProjection<T extends CapabilitySlot<any, any>>(
  slot: T
): T {
  return Object.defineProperty(slot, READ_PROJECTION_RUNNER, {
    configurable: true,
    enumerable: false,
    value: READ_PROJECTION_API,
  });
}
