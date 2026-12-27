import { snapshotReader } from './chunk-list';
import {
  getProjectedNodeOrigin,
  isSafeObjectKey,
  pathEquals,
  pathStartsWith,
  sameValue,
} from './clone';
import type {
  CoreEditorViewScope,
  Editor,
  EditorAdmissionCheck,
} from './editor-types';
import type { CompiledPlugins } from './plugin-core';
import { isObj, nonEmptyString } from './plugin-utils';
import type { CapabilitySlot } from './ports';
import type { CompiledSchema } from './schema';
import {
  DESTROYED_DOC_VALUE,
  type InternalSession,
  isDocumentSession,
} from './session';
import { advanceTarget } from './step-mapping';
import { getNodeAtDoc } from './steps';
import { walkProto } from './surface-runtime';
import type { RootVisitor, Transaction, TxDraft } from './tx-types';
import type {
  Commit,
  CommitDraft,
  CommitMeta,
  Descendant,
  DocumentValue,
  NodeKey,
  Path,
  ReadView,
  Selection,
  Step,
} from './types';
import { isElementNode } from './types';

export { runReadProjectionCaps } from './capability-runtime';
export { findElement } from './schema';
export { DESTROYED_DOC_VALUE };
export {
  type EditorSurfaceRuntime,
  getSurfaceRuntime,
  SURFACE_RUNTIMES,
} from './surface-runtime';

export const AUTHORED_CAPABILITY_ID =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.authored');

const { entries: objEntries, freeze, hasOwn, keys: objKeys } = Object;
const isEmpty = (o: object | undefined) => !o || !objKeys(o).length;
const defMeta = (d: Record<string, unknown>, value: unknown) =>
  Object.defineProperty(d, 'metadata', {
    configurable: true,
    enumerable: false,
    value,
    writable: false,
  });

export function viewToDocumentValue(v: ReadView): DocumentValue {
  const d: Record<string, unknown> = { children: v.children };
  if (!isEmpty(v.roots)) d.roots = v.roots;
  if (!isEmpty(v.records)) d.records = v.records;
  if (!isEmpty(v.meta)) {
    d.meta = v.meta;
    defMeta(d, v.meta);
  }
  return d as unknown as DocumentValue;
}

const idOf = (n: Descendant) =>
  nonEmptyString((n as { readonly id?: unknown }).id) ?? null;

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
export const EMPTY_CHILDREN: readonly Descendant[] =
  /*#__PURE__*/
  freeze([]);
export const EMPTY_STEPS: readonly Step[] =
  EMPTY_CHILDREN as unknown as readonly Step[];
export const EMPTY_META: Readonly<Record<string, unknown>> =
  /*#__PURE__*/
  freeze({});
export const EMPTY_RECORDS: ReadView['records'] =
  EMPTY_META as ReadView['records'];
export const EMPTY_ROOTS: Readonly<Record<string, readonly Descendant[]>> =
  EMPTY_META as Readonly<Record<string, readonly Descendant[]>>;
export const DESTROYED_READ_VIEW: ReadView =
  /*#__PURE__*/
  freeze({
    children: EMPTY_CHILDREN,
    meta: EMPTY_META,
    records: EMPTY_RECORDS,
    roots: EMPTY_ROOTS,
    selection: null,
    storedMarks: null,
  });

const unwrap = <T extends object>(
  start: T,
  step: (c: T) => T | undefined
): T => {
  let cur = start;
  for (let i = 0; i < 16; i += 1) {
    const nx = step(cur);
    if (!nx || nx === cur) break;
    cur = nx;
  }
  return cur;
};

export const unwrapParentEditor = (ed: Editor): Editor =>
  unwrap(ed, (c) => EDITOR_INTERNALS.get(c)?.parentEditor);

export const unwrapProjectionOrigin = (node: object): object =>
  unwrap(node, getProjectedNodeOrigin);

interface EditorViewStatePatch {
  readonly focused?: boolean;
  readonly readOnly?: boolean;
  readonly root?: string;
  readonly viewing?: boolean;
}

export interface TxProjectorContext {
  readonly projectView: (
    doc: DocumentValue,
    sel: Selection | null,
    storedMarks: Readonly<Record<string, unknown>> | null
  ) => ReadView;
  readonly txEditor?: Editor;
  readonly wrap: ProjectedTxWrapper;
}

export type ProjectedTxWrapper = (
  rawTx: Transaction,
  getRawValue: () => DocumentValue,
  getRawSel: () => Selection | null,
  getRawStoredMarks: () => Readonly<Record<string, unknown>> | null,
  projectView: TxProjectorContext['projectView'],
  session: Pick<InternalSession, 'getNodeKey' | 'hasNodeKey'>,
  txEditor?: Editor
) => Transaction;

export interface EditorInternalControls {
  readonly activeEffectCount?: () => number | undefined;
  readonly admissionChecks: Set<EditorAdmissionCheck>;
  readonly admitStandaloneChange?: (meta: CommitMeta) => boolean;
  readonly idService?: typeof import('./element-ids').elementIdServices;
  readonly getActiveProjectionMode?: () => 'accepted' | 'proposed' | undefined;
  readonly getActiveTransaction?: () => Transaction | null;
  readonly getCapabilities?: () => ReadonlyArray<CapabilitySlot<any, any>>;
  readonly getCapRuntime?: () =>
    | import('./capability-runtime').CapabilityRuntime
    | undefined;
  readonly getHookMask?: () => number;
  readonly getLastRefusal?: () => unknown;
  readonly getPlugins: () => CompiledPlugins;
  readonly getRawSession: () => InternalSession;
  readonly getSchema: () => CompiledSchema;
  readonly getSchemaConfig?: () =>
    | import('./schema').SchemaIdentityConfig
    | undefined;
  readonly getStoredMarks?: () => Readonly<Record<string, unknown>> | null;
  readonly getViewFlags: () => EditorViewStatePatch;
  readonly getViewScopeChain?: () => readonly CoreEditorViewScope[];
  readonly historyMetaStack?: Array<{
    readonly merge?: boolean;
    readonly save?: boolean;
  }>;
  readonly isDestroyed: () => boolean;
  readonly isDryRun: () => boolean;
  readonly isReadOnly?: (ignoreHost?: unknown) => boolean;
  readonly isReadOnlyGuarded: () => boolean;
  readonly isView?: boolean;
  readonly notifyViewState?: () => void;
  readonly parentEditor?: Editor;
  readonly projectRawReadView: (skipCapIds?: ReadonlySet<symbol>) => ReadView;
  readonly queuedCommits?: () => readonly Commit[];
  reactViewHost?: unknown;
  readonly registerAdmissionCheck?: (check: EditorAdmissionCheck) => () => void;
  readonly retireView?: () => void;
  retiring?: boolean;
  readonly runReadOnlyGuarded: <T>(fn: () => T) => T;
  readonly runReadTransaction: <T>(
    source: Editor,
    fn: (tx: Transaction) => T
  ) => T;
  readonly runWithAdmissionCheck: <T>(
    check: EditorAdmissionCheck,
    fn: () => T
  ) => T;
  readonly runWithTxProjector: <T>(
    projector: TxProjectorContext,
    fn: () => T
  ) => T;
  readonly setViewFlags: (patch: EditorViewStatePatch) => void;
  readonly subscribeChange: (
    event: 'nodeChange' | 'textChange',
    listener: (commit: Commit) => void
  ) => () => void;
  readonly subscribeViewState: (listener: () => void) => () => void;
}

export const resultSessions =
  /*#__PURE__*/
  new WeakSet<object>();
export const localAnnotationChecks =
  /*#__PURE__*/
  new WeakMap<Editor, (draft: CommitDraft) => boolean>();
export const EDITOR_INTERNALS =
  /*#__PURE__*/
  new WeakMap<Editor, EditorInternalControls>();
const roBypass =
  /*#__PURE__*/
  new WeakSet<object>();

export function runWithInternalReadOnlyBypass<T>(
  target: Editor | InternalSession,
  fn: () => T
): T {
  const key: object = isDocumentSession(target)
    ? target
    : (EDITOR_INTERNALS.get(target)?.getRawSession() ?? target);
  if (roBypass.has(key)) return fn();
  roBypass.add(key);
  try {
    return fn();
  } finally {
    roBypass.delete(key);
  }
}
export const isInternalReadOnlyBypassActive = (s: InternalSession) =>
  roBypass.has(s);

export const scopedPathKey = (root: string | undefined, path: Path): string =>
  `${root ?? ''}:${path.join(',')}`;
export const nextSiblingPath = (path: Path, delta = 1): Path => [
  ...path.slice(0, -1),
  (path.at(-1) ?? 0) + delta,
];
export const getDocRootNodes = (
  doc: Pick<DocumentValue, 'children' | 'roots'>,
  root: string | undefined
): readonly Descendant[] =>
  root === undefined
    ? doc.children
    : isSafeObjectKey(root) && doc.roots && Object.hasOwn(doc.roots, root)
      ? doc.roots[root]
      : EMPTY_CHILDREN;

export function attachMetadataAlias(doc: DocumentValue): DocumentValue {
  const { meta } = doc;
  if (!meta || !objKeys(meta).length || hasOwn(doc, 'metadata')) return doc;
  const w: Record<string, unknown> = { meta };
  Object.defineProperty(w, 'children', {
    configurable: true,
    enumerable: true,
    get: snapshotReader(() => doc.children),
  });
  if (doc.roots !== undefined) w.roots = doc.roots;
  if (doc.records !== undefined) w.records = doc.records;
  defMeta(w, meta);
  return w as unknown as DocumentValue;
}

export function mapInitialTrees(
  init: DocumentValue | readonly Descendant[],
  fn: (nodes: readonly Descendant[]) => readonly Descendant[],
  skipBad = false
): DocumentValue | readonly Descendant[] {
  if (Array.isArray(init)) return fn(init);
  if (!isObj(init) || !('children' in init)) return init;
  const doc = init as DocumentValue;
  const ch = fn(doc.children);
  let roots: Record<string, readonly Descendant[]> | undefined;
  if (isObj(doc.roots)) {
    for (const [k, l] of objEntries(doc.roots)) {
      if (skipBad && !Array.isArray(l)) continue;
      const nx = fn(l);
      if (nx !== l) (roots ??= { ...doc.roots })[k] = nx;
    }
  }
  return ch === doc.children && !roots
    ? doc
    : { ...doc, children: ch, ...(roots && { roots }) };
}

function visitRootRefs(
  nodes: readonly Descendant[],
  visit: RootVisitor,
  owner?: string,
  incContent = false,
  pre: Path = []
): boolean {
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (!isElementNode(n)) continue;
    const p = [...pre, i];
    for (const refs of incContent
      ? [n.childRoots, n.contentRoots]
      : [n.childRoots]) {
      if (!isObj(refs)) continue;
      for (const [sl, ref] of objEntries(refs)) {
        if (typeof ref === 'string' && visit(ref, n, sl, owner, p)) return true;
      }
    }
    if (
      n.children.length &&
      visitRootRefs(n.children, visit, owner, incContent, p)
    ) {
      return true;
    }
  }
  return false;
}

export const visitAllRootRefs = (
  nodes: readonly Descendant[],
  roots: Readonly<Record<string, unknown>> | undefined,
  visit: RootVisitor,
  incContent = false
): boolean =>
  visitRootRefs(nodes, visit, undefined, incContent) ||
  Boolean(
    roots &&
    objEntries(roots).some(
      ([nm, l]) => Array.isArray(l) && visitRootRefs(l, visit, nm, incContent)
    )
  );

export function findRootOwner(
  doc: Pick<DocumentValue, 'children' | 'roots'>,
  rootName: string
): { ownerType: string; slot: string } | null {
  let found: { ownerType: string; slot: string } | null = null;
  visitAllRootRefs(doc.children, doc.roots, (ref, n, slot, owner) => {
    if (owner === rootName || ref !== rootName) return false;
    found = { ownerType: n.type, slot };
    return true;
  });
  return found;
}

type DirtyTarget = [path: Path, root: string | undefined, subtree: boolean];
export function mapDirtyTargetsAcrossStep(
  dirty: DirtyTarget[],
  step: Step,
  splitT = true
): boolean {
  const k = step.kind;
  if (
    !dirty.length ||
    (k !== 'spliceChildren' &&
      k !== 'splitNode' &&
      k !== 'joinNodes' &&
      k !== 'moveNode' &&
      k !== 'rootOp')
  ) {
    return false;
  }
  let mv = false;
  for (let i = dirty.length - 1; i >= 0; i -= 1) {
    const t = dirty[i];
    if (
      k === 'moveNode' &&
      t[2] &&
      t[1] === step.fromRoot &&
      pathStartsWith(step.from, t[0])
    ) {
      mv = true;
    }
    if (!t[0].length) {
      if (k === 'rootOp' && step.root === t[1]) dirty.splice(i, 1);
    } else if (
      splitT &&
      k === 'splitNode' &&
      step.root === t[1] &&
      pathEquals(t[0], step.path)
    ) {
      dirty.push([nextSiblingPath(step.path), t[1], t[2]]);
    } else if (!advanceTarget(t, step)) dirty.splice(i, 1);
  }
  return mv;
}

export const inputSteps =
  /*#__PURE__*/
  new WeakMap<object, () => readonly Step[]>();
export const pendingInputCommits =
  /*#__PURE__*/
  new WeakMap<Step, (commit: Commit) => void>();

export function isMeaningfulDocStep(s: Step): boolean {
  if (s.kind === 'setSelection') return false;
  if (
    s.kind === 'setProps' ||
    s.kind === 'setLeafMarks' ||
    s.kind === 'setMeta'
  ) {
    return (
      objKeys(s.next).some((k) => !sameValue(s.prev[k], s.next[k])) ||
      objKeys(s.prev).some((k) => !hasOwn(s.next, k) && s.prev[k] !== undefined)
    );
  }
  return (
    s.kind !== 'spliceText' || Boolean(s.insert.length || s.removed.length)
  );
}

const STEP_KEYS =
  /*#__PURE__*/
  new WeakMap<Step, readonly [object, number, ReadonlySet<NodeKey>]>();

function addKeys(
  step: Step,
  doc: DocumentValue,
  getK: (n: object) => NodeKey,
  out: Set<NodeKey>,
  tail?: readonly Step[]
): void {
  const add = (p: Path, r?: string) => {
    const t: [Path, string | undefined] = [p, r];
    if (tail && !tail.every((nx) => advanceTarget(t, nx))) return;
    const n = t[0].length ? getNodeAtDoc(doc, t[0], t[1]) : null;
    if (n) out.add(getK(n));
  };
  if (step.kind === 'moveNode') add(step.to, step.toRoot);
  else if (step.kind === 'spliceChildren') {
    add(step.path, step.root);
    for (let i = 0; i < step.insert.length; i += 1) {
      add([...step.path, step.index + i], step.root);
    }
  } else if (step.kind === 'joinNodes') {
    if ((step.path.at(-1) ?? 0) > 0) {
      add(nextSiblingPath(step.path, -1), step.root);
    }
  } else if ('path' in step) {
    add(step.path, step.root);
    if (step.kind === 'splitNode') add(nextSiblingPath(step.path), step.root);
  }
}

export function captureStepNodeKeys(draft: TxDraft, step: Step): void {
  const { getNodeKey, onReplaceNode, session } = draft.params;
  if (
    typeof onReplaceNode !== 'object' ||
    !session ||
    !getNodeKey ||
    !isMeaningfulDocStep(step)
  ) {
    return;
  }
  const ks = new Set<NodeKey>();
  addKeys(step, draft.curValue, getNodeKey, ks);
  if (ks.size) STEP_KEYS.set(step, [session, session.version, ks]);
}

export function collectChangedNodeKeys(
  session: InternalSession,
  steps: readonly Step[],
  after: DocumentValue
): NodeKey[] {
  if (!steps.length) return [];
  const seen = new Set<NodeKey>();
  const bv = session.version - 1;
  for (let i = 0; i < steps.length; i += 1) {
    const s = steps[i];
    if (!isMeaningfulDocStep(s)) continue;
    const cap = STEP_KEYS.get(s);
    if (cap && cap[0] === session && cap[1] === bv) {
      for (const k of cap[2]) seen.add(k);
    } else {
      addKeys(s, after, (n) => session.getNodeKey(n), seen, steps.slice(i + 1));
    }
  }
  return [...seen];
}

export function getRawDocumentValue(editor: Editor): DocumentValue {
  const c = walkProto(EDITOR_INTERNALS, editor);
  return c
    ? c.isDestroyed()
      ? DESTROYED_DOC_VALUE
      : c.getRawSession().valueRef
    : editor['~state'].doc;
}
export const getRawSession = (editor: Editor): object =>
  walkProto(EDITOR_INTERNALS, editor)?.getRawSession() ?? editor.getSession();

export interface BranchSourceMeta {
  readonly baseValue?: DocumentValue;
  readonly isProjectedView: boolean;
  readonly sourceSessionId: string;
}
const BRANCH_META =
  /*#__PURE__*/
  new WeakMap<Editor, BranchSourceMeta>();
export const setBranchSourceMeta = (b: Editor, m: BranchSourceMeta): void => {
  BRANCH_META.set(b, m);
};
export const getBranchSourceMeta = (b: Editor): BranchSourceMeta | undefined =>
  BRANCH_META.get(b);
export const clearBranchSourceMeta = (b: Editor): void => {
  BRANCH_META.delete(b);
};

export const SPECULATIVE_TX_HOOKS =
  /*#__PURE__*/
  new WeakMap<
    object,
    Readonly<{
      captureCommitToken: (draft?: object) => number;
      commitStandalone: (draft?: object) => boolean;
      hasPending: (draft?: object) => boolean;
      onAbort: (draft?: object) => void;
      onCommit: (
        token: number,
        commit?: Commit
      ) => Array<() => void> | undefined;
      onDestroy: (editor: Editor) => void;
      onSwap: (editor: Editor) => void;
    }>
  >();

const ACTIVE_VIEW_ACTORS =
  /*#__PURE__*/
  new WeakMap<Editor, Editor[]>();

export function withActiveViewActor<T>(
  root: Editor,
  view: Editor,
  fn: () => T
): T {
  let stack = ACTIVE_VIEW_ACTORS.get(root);
  if (!stack) ACTIVE_VIEW_ACTORS.set(root, (stack = []));
  stack.push(view);
  try {
    return fn();
  } finally {
    stack.pop();
    if (!stack.length) ACTIVE_VIEW_ACTORS.delete(root);
  }
}

export const peekActiveViewActor = (root: Editor): Editor | undefined =>
  ACTIVE_VIEW_ACTORS.get(root)?.at(-1);

export const VIEW_CARET_HOOKS: {
  onCommit?: (rootEditor: Editor, commit: Commit) => void;
  onPlace?: (editor: Editor, selection: Selection) => void;
  unregister?: (rootEd: Editor, view: Editor) => void;
  withActor?: <T>(view: Editor, fn: () => T) => T;
} = {};
