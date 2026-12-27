import {
  AUTHORED_CAPABILITY_ID,
  preserveDocProjectedNodeKeys,
  runWithInternalReadOnlyBypass,
} from './commit-pipeline';
import { findEdgeTextPointIn } from './node-query';
import { getOrInit, isObj } from './plugin-utils';
import {
  AuthoredPolicyPort,
  type CapabilityInstance,
  type CapabilitySlot,
  HOOK_PROJECT_READ,
  type PortToken,
  type SessionHost,
  SyncPolicyPort,
} from './ports';
import { applyStep, getNodeAtDoc, mapSelection, sessionSteps } from './steps';
import { bindHostToSession } from './trusted-remote';
import type {
  Descendant,
  DocumentValue,
  ReadView,
  ReplayMeta,
  Selection,
  Step,
} from './types';
import { isElementNode } from './types';

const hasActiveReadProjection = (
  caps: ReadonlyArray<CapabilitySlot<any, any>>,
  mask: number,
  getPort: <T>(t: PortToken<T>) => T | undefined
): boolean =>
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
  );

const isProj = (c: CapabilitySlot<any, any>, sk?: ReadonlySet<symbol>) =>
  (c.hookMask & HOOK_PROJECT_READ) !== 0 && !sk?.has(c.id);
const activeProj =
  /*#__PURE__*/
  new WeakMap<object, Set<symbol>>();

export function runReadProjectionCaps(
  session: import('./session').InternalSession,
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
  session: import('./session').InternalSession,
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

type CapSessionAdapter = import('./session').InternalSession;

class SlotHost implements SessionHost {
  readonly steps = sessionSteps;
  private readonly s: CapSessionAdapter;
  private readonly o: symbol;
  constructor(s: CapSessionAdapter, o: symbol) {
    this.s = s;
    this.o = o;
    bindHostToSession(this, s);
  }
  applySteps(steps: readonly Step[], meta: ReplayMeta) {
    const h = this.s.detached ? null : this.s.host;
    return !h
      ? null
      : meta?.origin === 'local-sync:hydrate'
        ? runWithInternalReadOnlyBypass(this.s as any, () =>
            h.applySteps(steps, meta)
          )
        : h.applySteps(steps, meta);
  }
  canMutate() {
    return !this.s.detached && (this.s.host?.canMutate?.() ?? true);
  }
  emitEffectCommit(
    p: Parameters<NonNullable<SessionHost['emitEffectCommit']>>[0]
  ) {
    if (!this.s.detached) this.s.host?.emitEffectCommit?.(p);
  }
  getEditor() {
    return this.s.host?.getEditor?.();
  }
  getPort<T>(t: PortToken<T>) {
    return this.s.getPort(t);
  }
  getSchemaIdentity() {
    return this.s.host?.getSchemaIdentity?.();
  }
  getSelection() {
    return this.s.selection;
  }
  getValue() {
    return this.s.valueRef;
  }
  invalidateRead() {
    this.s.invalidateRead();
    this.s.host?.invalidateRead?.();
  }
  isDryRun() {
    return this.s.host?.isDryRun?.() ?? false;
  }
  isInTransaction() {
    return Boolean(this.s.host?.isInTransaction?.());
  }
  projectOtherReadCaps(v: ReadView, id: symbol) {
    const h = this.s.host as any;
    const caps = h?.getCapabilities?.();
    return caps
      ? runReadProjectionCaps(this.s, v, caps, new Set([id]))
      : (h?.projectOtherReadCaps?.(v, id) ?? v);
  }
  registerPort<T>(t: PortToken<T>, impl: T) {
    this.s.regOwnedPort(this.o, t, impl);
  }
  reportError(err: unknown) {
    return this.s.host?.reportError?.(err);
  }
  get userId() {
    return this.s.host?.userId;
  }
}

function mountSessionCapabilities(
  s: import('./session').InternalSession,
  slots: readonly CapabilitySlot[],
  replace = false
): void {
  const caps = s.capabilityInstances;
  for (const slot of slots) {
    if (!replace && caps.has(slot.id)) continue;
    const prev = caps.get(slot.id);
    const saved: Array<readonly [symbol, unknown]> = [];
    if (prev && replace) s.rmOwnedPorts(slot.id, saved);
    let inst: CapabilityInstance<unknown>;
    try {
      inst = slot.createSessionState(new SlotHost(s, slot.id));
    } catch (error) {
      s.rmOwnedPorts(slot.id);
      s.restoreOwnedPorts(slot.id, saved);
      throw error;
    }
    caps.set(slot.id, inst);
    if (prev && replace) {
      try {
        prev.onDestroy?.();
      } catch {
        // Ignore teardown errors when replacing a capability instance.
      }
    }
  }
}

function recoverRemoteReplay(
  s: import('./session').InternalSession,
  schema: import('./schema').CompiledSchema,
  bv: DocumentValue,
  cv0: DocumentValue,
  bs: Selection | null,
  cs0: Selection | null,
  steps: readonly Step[],
  prep: Step[],
  st: import('./session').StagedNodeTracker,
  ids: import('./element-ids').ElementIdDraft | undefined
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
          (p, r) => getNodeAtDoc(cv, p, r),
          () => cv.children,
          [oi],
          false
        );
        if (pt) cs = { anchor: pt, focus: pt, kind: 'text' };
      }
    }
  }
  const repFn = ids
    ? ((s.getPort(AuthoredPolicyPort) as any)?.decisionRepairs ??
      (s.getPort(SyncPolicyPort) as any)?.decisionRepairs)
    : undefined;
  if (ids && repFn) {
    for (const rep of repFn(cv, steps, schema, ids)) {
      cv = applyStep(cv, rep, st);
      cs = mapSelection(cs, rep);
      prep.push(rep);
    }
  }
  return [cv, cs];
}

export const CAPABILITY_RUNTIME =
  /*#__PURE__*/
  Object.freeze({
    hasActiveReadProjection,
    mountSessionCapabilities,
    projectSessionReadView,
    recoverRemoteReplay,
    runReadProjectionCaps,
  });
export type CapabilityRuntime = typeof CAPABILITY_RUNTIME;
