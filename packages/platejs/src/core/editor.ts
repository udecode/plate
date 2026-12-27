import {
  CAPABILITY_RUNTIME,
  type CapabilityRuntime,
} from './capability-runtime';
import { isSnapshotReader } from './chunk-list';
import { isSafeObjectKey, pathStartsWith } from './clone';
import {
  attachMetadataAlias,
  AUTHORED_CAPABILITY_ID,
  DESTROYED_DOC_VALUE,
  DESTROYED_READ_VIEW,
  EDITOR_INTERNALS,
  type EditorInternalControls,
  type EditorSurfaceRuntime,
  EMPTY_META,
  EMPTY_RECORDS,
  EMPTY_ROOTS,
  getBranchSourceMeta,
  getDocRootNodes,
  inputSteps,
  isInternalReadOnlyBypassActive,
  isMeaningfulDocStep,
  localAnnotationChecks,
  mapInitialTrees,
  pendingInputCommits,
  SPECULATIVE_TX_HOOKS,
  SURFACE_RUNTIMES,
  type TxProjectorContext,
  VIEW_CARET_HOOKS,
  viewToDocumentValue,
} from './commit-pipeline';
import { readEditorOptions } from './editor-options';
import type {
  CreateEditorOptions,
  Editor,
  EditorAdmissionCheck,
  EditorKeyHelper,
  UpdateContext,
} from './editor-types';
import type { ElementIdDraft, elementIdServices } from './element-ids';
import { FACET_RUNNER, type Plugin } from './facet';
import type {
  InvariantEntry,
  PluginLifecycle,
  SchemaContribution,
} from './facets';
import {
  HISTORY_COORDINATORS,
  type HistoryCoordinatorBinding,
} from './history-coordinator-binding';
import { findEdgeTextPointIn } from './node-query';
import {
  assertEnvelopeSchema,
  DEFAULT_RECORD_SETS,
  isStoredSchemaIdentity,
  normalizeInitialRecords,
  validateSharedStateRecords,
} from './persistence';
import { compilePlugins, compilePluginsInternal } from './plugin';
import {
  type CompiledPlugins,
  SET_PLUGINS_SYMBOL,
  setPluginAliases,
} from './plugin-core';
import { getPluginStore, resetPluginStores } from './plugin-stores';
import * as U from './plugin-utils';
import {
  AuthoredPolicyPort,
  type CapabilityInstance,
  type CapabilitySlot,
  countWork,
  DOMHostPort,
  HistoryReplayPort,
  HOOK_BEFORE_COMMIT,
  HOOK_INTERCEPT_TX,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  HOOK_PROJECT_READ,
  HOOK_REWRITE_COMMIT,
  type PortToken,
  SyncPolicyPort,
} from './ports';
import {
  buildCommit,
  type CommitSummaryFlags,
  isRefusalError,
  resolveCommitTags,
  runEditorUpdate,
} from './publish';
import {
  type EditorState,
  type ReaderCacheEntry,
  type ReadState,
  readStateOf,
  readSurfaceChunks,
  readSurfaceField,
  resolveReaderEntry,
  snapshotReaderEntry,
} from './reader';
import { repairEmptyElements } from './repair';
import {
  applyTreePropertyDefaults,
  assertValidRootKey,
  type CompiledSchema,
  mapElements,
  type SchemaBorderResult,
  schemaError,
  type SchemaIdentityConfig,
} from './schema';
import { resolveSelectionRoot } from './selection-root';
import {
  bestEffort,
  createDocumentSession,
  type DocumentSession,
  type InternalSession,
  type InternalSessionHost,
  isDocumentSession,
  runCollectingFirstError,
  type StagedNodeTracker,
} from './session';
import { normalizeMappedRoot } from './step-mapping';
import { isValidSelectionValue, normalizeRoot } from './step-validate';
import { applyStep, getNodeAtDoc, mapPoint, mapSelection } from './steps';
import { withOrderTreeIndexSuppressed } from './storage/count-tree';
import {
  consumeTrustedEditorInitForCommit,
  isTrustedInternalOriginActive,
  isTrustedRemoteActive,
  runWithTrustedEditorInit,
} from './trusted-remote';
import {
  bindTxForInterceptors,
  createTransactionHandle,
  type Transaction,
} from './tx';
import { gcOrphanedChildRoots } from './tx-operations';
import type { TxDraft } from './tx-types';
import type {
  Commit,
  CommitDraft,
  CommitEffect,
  CommitMeta,
  Descendant,
  DocumentValue,
  ElementNode,
  NodeKey,
  Path,
  Point,
  ReadView,
  ReplayMeta,
  Selection,
  Step,
} from './types';
import { isElementNode, isTextNode } from './types';
import { compileBorderSchema } from './validate-border';

export type { Editor, Transaction } from './editor-types';

const { entries, freeze, hasOwn, keys } = Object;
const {
  failErr: fail,
  failType,
  getOrInit,
  isFunction: isFn,
  isObj,
  isPlainObj,
  isPlainRecord,
  isString,
} = U;
const EMPTY: readonly never[] =
  /*#__PURE__*/
  freeze([]);
const noop = () => {};
const F_FOC = 1;
const F_RO = 2;
const F_RO_S = 4;
const F_VW = 8;
const F_VW_S = 16;
const F_DYING = 32;
const F_DEAD = 64;
const F_TX = 128;
const F_DLV = 256;
const isRefused = (r: unknown) =>
  r === false || (isObj(r) && (r.allow === false || r.ok === false));
const normTags = (t: unknown): readonly string[] =>
  isString(t) ? [t] : Array.isArray(t) ? t : EMPTY;
const getInt = (ed: Editor) => EDITOR_INTERNALS.get(ed);
const isEnv = (v: unknown): v is { document: unknown; selection?: unknown } =>
  isPlainObj(v) && 'document' in v;
const unwrapDoc = (v: unknown) =>
  (isEnv(v) && v.document ? v.document : v) as
    | DocumentValue
    | readonly Descendant[]
    | undefined;

type ViewPatch = {
  readonly focused?: boolean;
  readonly readOnly?: boolean;
  readonly root?: string;
  readonly viewing?: boolean;
};

interface Runtime {
  readonly ad: ReadonlyArray<CapabilitySlot<any, any>>;
  readonly ae?: string;
  readonly bp: boolean;
  readonly cfg?: SchemaIdentityConfig;
  readonly cl: ReadonlyArray<
    (ctx: { readonly commit: Commit; readonly editor: Editor }) => void
  >;
  readonly co: readonly unknown[];
  readonly cor?: (
    r: TxDraft,
    e: Editor,
    c: readonly any[],
    f?: boolean
  ) => void;
  readonly cr?: CapabilityRuntime;
  readonly cs: ReadonlyArray<CapabilitySlot<any, any>>;
  readonly fr?: SchemaBorderResult['fillMissingContentRoots'];
  readonly hm: number;
  readonly ic: ReadonlyArray<CapabilitySlot<any, any>>;
  readonly ir: boolean;
  readonly iv: readonly InvariantEntry[];
  readonly lc: readonly PluginLifecycle[];
  readonly nr?: SchemaBorderResult['normalizeInitialRecords'];
  readonly ob: ReadonlyArray<CapabilitySlot<any, any>>;
  readonly pj: ReadonlyArray<CapabilitySlot<any, any>>;
  readonly pl: CompiledPlugins;
  readonly pr: ReadonlyArray<CapabilitySlot<any, any>>;
  readonly rw: ReadonlyArray<CapabilitySlot<any, any>>;
  readonly sc: CompiledSchema;
  readonly vc?: SchemaBorderResult['validateCommitSteps'];
  readonly vp?: SchemaBorderResult['validateStepsProps'];
}

const RT_CACHE =
  /*#__PURE__*/
  new WeakMap<object, unknown>();
const RT_SEP = {};

function buildRuntime(
  pl: CompiledPlugins,
  explicitSchema?: SchemaIdentityConfig
): Runtime {
  let schemaItems: readonly SchemaContribution[] = EMPTY;
  let cs: ReadonlyArray<CapabilitySlot<any, any>> = EMPTY;
  let cr: CapabilityRuntime | undefined;
  let co: readonly unknown[] = EMPTY;
  let cor: Runtime['cor'];
  let lc: readonly PluginLifecycle[] = EMPTY;
  let iv: readonly InvariantEntry[] = EMPTY;
  let cl: Runtime['cl'] = EMPTY;
  let ir = false;
  for (const [tok, vals] of pl.facetValues) {
    const nm = tok.name;
    if (!nm.startsWith('platejs:')) continue;
    const k = nm.slice(8);
    const run = (tok as unknown as Record<symbol, any>)[FACET_RUNNER];
    if (k === 'schema') schemaItems = pl.getFacet(tok);
    else if (k === 'capability') {
      cs = pl.getFacet(tok);
      cr = run ?? CAPABILITY_RUNTIME;
    } else if (k === 'lifecycle') lc = pl.getFacet(tok);
    else if (k === 'invariant') iv = pl.getFacet(tok);
    else if (k === 'commitListener') cl = pl.getFacet(tok);
    else if (k === 'correction') {
      co = pl.getFacet(tok);
      cor = run;
    } else if (k === 'inputRule' && vals.length) ir = true;
  }
  const res = compileBorderSchema(
    schemaItems,
    explicitSchema,
    pl.pluginKeys,
    pl.pluginOptions,
    pl.pluginDefs
  );
  if (res.aliases.size) setPluginAliases(pl, res.aliases);
  let hm = 0;
  for (const c of cs) hm |= c.hookMask;
  const by = (m: number) =>
    hm & m ? cs.filter((s) => (s.hookMask & m) !== 0) : EMPTY;
  return freeze({
    ad: by(HOOK_BEFORE_COMMIT),
    ae: res.authoringError,
    bp: lc.some((l) => Boolean(l.beforePublish)),
    cfg: res.schemaConfig,
    cl,
    co,
    cor,
    cr,
    cs,
    fr: res.fillMissingContentRoots,
    hm,
    ic: by(HOOK_INTERCEPT_TX),
    ir,
    iv,
    lc,
    nr: res.normalizeInitialRecords,
    ob: by(HOOK_ON_COMMIT),
    pj: by(HOOK_PROJECT_READ),
    pl,
    pr: by(HOOK_PREPARE_COMMIT),
    rw: by(HOOK_REWRITE_COMMIT),
    sc: res.schema,
    vc: res.validateCommitSteps,
    vp: res.validateStepsProps,
  });
}

function defaultChildren(rt: Runtime) {
  const rule = isPlainRecord(rt.cfg?.root) ? rt.cfg.root : {};
  const seed = isPlainRecord(rule.default) ? rule.default : {};
  let { allowed } = rule;
  while (
    isPlainRecord(allowed) &&
    allowed.kind === 'not' &&
    isPlainRecord(allowed.rule) &&
    allowed.rule.kind === 'not'
  ) {
    allowed = allowed.rule.rule;
  }
  const tgt =
    seed.type ??
    (isPlainRecord(allowed)
      ? (allowed.type ??
        (Array.isArray(allowed.types) ? allowed.types[0] : undefined))
      : undefined);
  const type = isString(tgt)
    ? tgt
    : (rt.sc.createDefaultChild('root') as { type: string }).type;
  const pre = rt.sc.rootConstraint?.prefix;
  const props = isPlainRecord(seed.properties) ? seed.properties : {};
  return Array.from({ length: rt.sc.rootMin ?? 1 }, (_, i) =>
    rt.sc.create(pre?.[i]?.type ?? type, pre?.[i]?.properties ?? props)
  );
}

function checkInitFields(input: unknown) {
  if (!isPlainRecord(input)) return;
  if ('children' in input) {
    const descs = Object.getOwnPropertyDescriptors(input);
    for (const [k, d] of entries(descs)) {
      if (
        (k === 'children' && d.enumerable && isSnapshotReader(d.get)) ||
        (k === 'metadata' &&
          !d.enumerable &&
          d.value !== undefined &&
          d.value === descs.meta?.value)
      ) {
        continue;
      }
      if (!d.enumerable || !('value' in d)) {
        failType('Plate initialValue must encode to JSON-compatible data.');
      }
      if (k === 'selection' || k === 'document') {
        failType(
          `Plate initialValue field "${k}" is not supported.${k === 'selection' ? ' Pass the initialSelection option instead.' : ''}`
        );
      }
    }
  } else if (
    'document' in input &&
    'schema' in input &&
    !isStoredSchemaIdentity(input.schema)
  ) {
    failType('Persisted document schema is not a schema identity.');
  }
}

const isSafeJson = (v: unknown, d = 0): boolean =>
  d <= 64 &&
  (v == null ||
    typeof v === 'boolean' ||
    isString(v) ||
    (U.isNumber(v)
      ? Number.isFinite(v)
      : isObj(v) &&
        (Array.isArray(v)
          ? v.every((x, i) => hasOwn(v, i) && isSafeJson(x, d + 1))
          : isPlainRecord(v) &&
            keys(v).every(
              (k) => isSafeObjectKey(k) && isSafeJson(v[k], d + 1)
            ))));

const edgeLeaf = (
  doc: DocumentValue,
  base: Path,
  edge: 'start' | 'end',
  root?: string
): Point | null =>
  findEdgeTextPointIn(
    (p, r) => getNodeAtDoc(doc, p, r),
    (r) => getDocRootNodes(doc, r),
    base,
    edge === 'end',
    normalizeRoot(root)
  );

function fitSel(editor: Editor, input: unknown): Selection | null {
  if (!isSafeJson(input)) {
    failType('editor selection must encode to JSON-compatible data.');
  }
  if (!isValidSelectionValue(input)) {
    const k = isPlainRecord(input) ? input.kind : undefined;
    failType(
      `Invalid ${k === 'node' || k === 'text' ? `${k} ` : ''}editor selection.`
    );
  }
  const sel = input as Selection | null;
  if (!sel || !('anchor' in sel)) return sel;
  if (sel.anchor.root !== sel.focus.root) {
    failType('Cannot target multiple editor roots in one range.');
  }
  const root = resolveSelectionRoot(sel);
  const { doc } = readStateOf(editor);
  if (root && root !== 'main' && !hasOwn(doc.roots ?? {}, root)) {
    failType(
      root in Object.prototype
        ? 'Invalid text editor selection.'
        : 'Initial selection cannot be mapped through schema fitting.'
    );
  }
  const fit = (pt: Point) => {
    const n = getNodeAtDoc(doc, pt.path, normalizeRoot(root));
    return isTextNode(n)
      ? { ...pt, offset: Math.min(pt.offset, n.text.length) }
      : edgeLeaf(doc, pt.path, 'start', root);
  };
  const a = fit(sel.anchor);
  const f = fit(sel.focus);
  return a && f ? { ...sel, anchor: a, focus: f, kind: 'text' } : null;
}

function normInitDoc(
  input: DocumentValue | readonly Descendant[],
  rt: Runtime,
  unkRecs?: 'omit' | 'reject'
): DocumentValue | readonly Descendant[] {
  let doc = input;
  if (isPlainObj(doc)) {
    if (isObj(doc.roots)) {
      for (const k of keys(doc.roots)) assertValidRootKey(k);
    }
    if ('children' in doc) {
      if (rt.nr) doc = rt.nr(doc as DocumentValue, unkRecs);
      else if (unkRecs) {
        doc = normalizeInitialRecords(
          doc as DocumentValue,
          DEFAULT_RECORD_SETS,
          EMPTY,
          unkRecs
        );
      }
    }
  }
  const { sc: schema } = rt;
  if (rt.fr && [...schema.nodes.values()].some((d) => d.contentRoots)) {
    doc = rt.fr(doc, schema);
  }
  const defs = schema.hasPropertyDefaults && schema.applyNodePropertyDefaults;
  const inl = schema.inlineRepair?.normalize;
  if (!defs && !inl) return doc;
  return mapInitialTrees(
    doc,
    (nodes) => {
      const nx = defs ? applyTreePropertyDefaults(nodes, schema) : nodes;
      return inl
        ? mapElements(nx, (n) => {
            if (schema.isVoid(n.type) || !n.children.length) return n;
            const c = inl(n.children, schema, true);
            return c === n.children ? n : { ...n, children: c };
          })
        : nx;
    },
    true
  );
}

/** Returns the active HistoryCoordinator binding for an editor (or its parent view editor), if any. */
export function getEditorHistoryCoordinator(
  editor: Editor
): HistoryCoordinatorBinding | null {
  const p = getInt(editor)?.parentEditor;
  return (
    (
      HISTORY_COORDINATORS.get(editor) ??
      (p ? HISTORY_COORDINATORS.get(p) : undefined)
    )?.binding ?? null
  );
}

const eachCap = (
  s: InternalSession,
  slots: ReadonlyArray<CapabilitySlot<any, any>>,
  fn: (i: CapabilityInstance<unknown>) => boolean | void
): boolean => {
  for (const slot of slots) {
    const inst = s.capabilityInstances.get(slot.id);
    if (inst && fn(inst) === false) return false;
  }
  return true;
};

const isDead = (e: CoreEditor) => (e._f & F_DEAD) !== 0 || e._s.destroyed;
const isOwned = (e: CoreEditor, t: InternalSession) =>
  !(e._f & F_DEAD) && !t.destroyed && !t.detached && t.getActiveHost() === e;
const clrCache = (e: CoreEditor) => {
  e._rc = undefined;
  e._ec = undefined;
};
const noTx = (e: CoreEditor, op: string) => {
  if (e._f & F_TX) fail(`${op} in tx`);
};
const reject = (e: CoreEditor, r: unknown): false => {
  e._lr = r;
  return false;
};
const roBlocked = (e: CoreEditor, s: InternalSession, g = false) =>
  (e.isReadOnly() || (g && e._gd > 0)) &&
  !isInternalReadOnlyBypassActive(s) &&
  !isTrustedRemoteActive(s);
const getIdIdx = (e: CoreEditor, s: InternalSession) => {
  const svc = e._x.idSvc;
  return svc
    ? getOrInit((e._x.id ??= new WeakMap()), s, () =>
        svc.createElementIdIndex(s.valueRef)
      )
    : undefined;
};

const rawReadView = (s: InternalSession, raw: DocumentValue): ReadView =>
  Object.defineProperty(
    {
      meta: raw.meta ?? EMPTY_META,
      records: raw.records ?? EMPTY_RECORDS,
      roots: raw.roots ?? EMPTY_ROOTS,
      selection: s.selection,
      storedMarks: s.storedMarks,
    } as ReadView,
    'children',
    { configurable: true, enumerable: true, get: () => raw.children }
  );

function getProjRead(e: CoreEditor): ReadView {
  if (isDead(e)) return DESTROYED_READ_VIEW;
  const { _r: r, _rc: rc, _s: s } = e;
  if (
    rc &&
    rc.s === s &&
    rc.v === s.version &&
    rc.ep === s.readEpoch &&
    rc.p === r.pl
  ) {
    return rc.view;
  }
  const proj = (r.hm & HOOK_PROJECT_READ) !== 0 && r.cr;
  const view = proj
    ? proj.projectSessionReadView(s, s.valueRef, r.pj, r.hm)
    : rawReadView(s, s.valueRef);
  e._rc = {
    doc: proj ? viewToDocumentValue(view) : attachMetadataAlias(s.valueRef),
    ep: s.readEpoch,
    p: r.pl,
    s,
    v: s.version,
    view,
  };
  return view;
}

const getEntry = (e: CoreEditor): ReaderCacheEntry =>
  (e._ec = resolveReaderEntry(
    e._ec,
    e,
    e._s,
    e._r.sc,
    e._r.pl,
    (e._x.gf ??= (f) => readSurfaceField(e, e._s, f)),
    (e._x.gc ??= (rt) => readSurfaceChunks(e, e._s, rt))
  ));

function setFlags(e: CoreEditor, p: ViewPatch) {
  let ch = false;
  const flip = (bit: number, sb: number, v: boolean | undefined) => {
    const nx = Boolean(v);
    if (((e._f & bit) !== 0) !== nx) ch = true;
    e._f =
      v === undefined
        ? e._f & ~(bit | sb)
        : nx
          ? e._f | bit | sb
          : (e._f & ~bit) | sb;
  };
  if (
    p.focused !== undefined &&
    ((e._f & F_FOC) !== 0) !== Boolean(p.focused)
  ) {
    e._f ^= F_FOC;
    ch = true;
  }
  if ('readOnly' in p) flip(F_RO, F_RO_S, p.readOnly);
  if ('viewing' in p) flip(F_VW, F_VW_S, p.viewing);
  if ('root' in p) {
    const nx = normalizeMappedRoot(p.root);
    if (e._x.vr !== nx) {
      e._x.vr = nx;
      ch = true;
    }
  }
  if (!ch) return;
  if (!isDead(e) && !e._s.detached && !(e._f & F_TX)) invRead(e);
  else {
    clrCache(e);
    e.notifyViewState();
  }
}

const makeCommit = (
  e: CoreEditor,
  metaOrOrigin: string | CommitMeta,
  ov: Partial<Commit>,
  flags?: CommitSummaryFlags
): Commit =>
  buildCommit(
    e._s.valueRef,
    e._s.selection,
    e._s.version,
    metaOrOrigin,
    ov,
    flags
  );

function invRead(e: CoreEditor) {
  clrCache(e);
  if (isDead(e) || e._s.detached || (e._f & F_TX) !== 0) return;
  const c = makeCommit(e, 'read:invalidate', {}, { hasFieldUpdates: true });
  e.notifyViewState();
  if (e._x.ln?.size) {
    countWork('subscriber.visit', e._x.ln.size);
    runCollectingFirstError([...e._x.ln], (l) => l(c));
  }
}

const abortCaps = (s: InternalSession, txDraft?: object) => {
  SPECULATIVE_TX_HOOKS.get(s)?.onAbort(txDraft);
  for (const inst of s.capabilityInstances.values()) {
    bestEffort(() => inst.onAbort?.());
  }
};

function deliverCommit(
  e: CoreEditor,
  s: InternalSession,
  commit: Commit,
  skipCaps = false,
  txDraft?: object
) {
  e._x.pd ??= [];
  const q = e._x.pd;
  q.push({
    c: commit,
    s,
    sc: skipCaps,
    t: SPECULATIVE_TX_HOOKS.get(s)?.captureCommitToken(txDraft) ?? 0,
  });
  if (e._f & F_DLV) return;
  e._f |= F_DLV;
  try {
    let err: [unknown] | undefined;
    while (q.length && !(e._f & F_DEAD)) {
      const d = q.shift();
      if (!d) break;
      const { cl, lc, ob } = e._r;
      try {
        const cbs: Array<(c: Commit) => void> = [
          ...(SPECULATIVE_TX_HOOKS.get(d.s)?.onCommit(d.t, d.c) ?? EMPTY),
        ];
        const addLc = (k: 'onCommit' | 'onNodeChange' | 'onTextChange') => {
          for (const l of lc) {
            if (l[k]) cbs.push((c) => l[k]?.({ commit: c, editor: e }));
          }
        };
        const addSet = (set?: Set<(c: Commit) => void>) => {
          if (set?.size) {
            countWork('subscriber.visit', set.size);
            cbs.push(...set);
          }
        };
        if (!d.sc) {
          eachCap(d.s, ob, (i) => {
            if (i.onCommit) cbs.push(i.onCommit);
          });
          addLc('onCommit');
          for (const fn of cl) cbs.push((c) => fn({ commit: c, editor: e }));
        }
        if (d.c.changed.hasAny('structure', 'properties')) {
          addLc('onNodeChange');
          addSet(e._x.nc);
        }
        if (d.c.changed.has('text')) {
          addLc('onTextChange');
          addSet(e._x.tc);
        }
        addSet(e._x.ln);
        if (cbs.length) {
          runCollectingFirstError(cbs, (cb) => {
            try {
              cb(d.c);
            } catch (error) {
              if (!e._x.es) throw error;
              e._x.es(error);
            }
          });
        }
        if (!d.sc && !(e._f & F_DEAD) && lc.length) {
          runCollectingFirstError(lc, (l) =>
            l.afterPublish?.({ commit: d.c, editor: e })
          );
        }
      } catch (error) {
        err ??= [error];
      }
    }
    if (err) throw err[0];
  } finally {
    e._f &= ~F_DLV;
    q.length = 0;
  }
}

const pubStandalone = (
  e: CoreEditor,
  meta: string | CommitMeta,
  ov: Partial<Commit>
) => deliverCommit(e, e._s, (e._lc = makeCommit(e, meta, ov)), true);

function admitDraft(
  e: CoreEditor,
  s: InternalSession,
  draft: CommitDraft,
  docCh: boolean,
  mutCh: boolean,
  g: boolean
): boolean {
  const { _r: r } = e;
  if (
    mutCh &&
    roBlocked(e, s, g) &&
    !(docCh && e.canAnnotate() && localAnnotationChecks.get(e)?.(draft))
  ) {
    return reject(e, { allow: false, reason: 'read-only' });
  }
  if (docCh && g && r.vp && !r.vp(draft.steps, draft.after)) {
    return reject(e, { allow: false, reason: 'schema-validation' });
  }
  e._lr = undefined;
  for (const list of [e._x.ac, e._x.sa]) {
    if (!list) continue;
    for (const chk of [...list]) {
      const res = chk(draft);
      if (isRefused(res)) return reject(e, res);
    }
  }
  if (r.iv.length) {
    const ctx = { ...draft, document: draft.after, draft, editor: e };
    for (const inv of r.iv) {
      try {
        const res = inv.check(ctx);
        if (isRefused(res)) return reject(e, res);
      } catch (error) {
        if (isRefusalError(error)) return reject(e, error.refusal);
        throw error;
      }
    }
  }
  return eachCap(s, r.ad, (inst) => {
    if (!inst.beforeCommit) return true;
    const res = inst.beforeCommit(draft);
    return res.allow ? true : reject(e, res.refusal ?? res);
  });
}

function preserveRewrittenNodeKeys(
  prevDoc: DocumentValue,
  nextDoc: DocumentValue,
  origKeys: {
    readonly getNodeKey?: (node: object) => NodeKey;
    readonly hasNodeKey?: (node: object) => boolean;
  },
  st: StagedNodeTracker
): void {
  const assign = st.assignNodeKey;
  const { getNodeKey, hasNodeKey } = origKeys;
  if (!assign || !getNodeKey || !hasNodeKey) return;
  const walk = (
    doc: DocumentValue,
    fn: (n: ElementNode, rk: string) => void
  ): void => {
    const go = (ns: readonly Descendant[], rk: string): void => {
      for (const n of ns) {
        if (isElementNode(n)) {
          fn(n, rk);
          go(n.children, rk);
        }
      }
    };
    go(doc.children, '');
    if (doc.roots) for (const [rk, rn] of entries(doc.roots)) go(rn, rk);
  };
  const owned = new Set<NodeKey>();
  walk(nextDoc, (n) => {
    if (st.hasNodeKey(n)) owned.add(st.getNodeKey(n));
  });
  const byId = new Map<string, NodeKey>();
  const bySig = new Map<string, NodeKey[]>();
  walk(prevDoc, (n, rk) => {
    const k = hasNodeKey(n) ? getNodeKey(n) : undefined;
    if (k === undefined || owned.has(k)) return;
    if (typeof n.id === 'string' && n.id) {
      if (!byId.has(n.id)) byId.set(n.id, k);
    } else {
      getOrInit(bySig, `${rk}\0${n.type}`, () => []).push(k);
    }
  });
  if (!byId.size && !bySig.size) return;
  walk(nextDoc, (n, rk) => {
    if (st.hasNodeKey(n)) return;
    let k = typeof n.id === 'string' && n.id ? byId.get(n.id) : undefined;
    if (k === undefined && !(typeof n.id === 'string' && n.id)) {
      const list = bySig.get(`${rk}\0${n.type}`);
      if (list) {
        while (list.length > 0 && (k === undefined || owned.has(k))) {
          k = list.shift();
        }
      }
    }
    if (k !== undefined && !owned.has(k)) {
      owned.add(k);
      assign(n, k);
    }
  });
}

function runRewriteCommit(
  e: CoreEditor,
  s: InternalSession,
  bv: DocumentValue,
  av: DocumentValue,
  bs: Selection | null,
  as: Selection | null,
  am: Readonly<Record<string, unknown>> | null,
  steps: readonly Step[],
  meta: CommitMeta,
  pureRep: boolean,
  ids?: ElementIdDraft,
  dry = false,
  origKeys?: {
    readonly getNodeKey?: (node: object) => NodeKey;
    readonly hasNodeKey?: (node: object) => boolean;
  }
):
  | {
      readonly am: Readonly<Record<string, unknown>> | null;
      readonly as: Selection | null;
      readonly av: DocumentValue;
      readonly ids?: ElementIdDraft;
      readonly rewrote: boolean;
      readonly st?: StagedNodeTracker;
      readonly steps: readonly Step[];
    }
  | { readonly refused: true } {
  const { rw } = e._r;
  if (!rw.length) return { am, as, av, rewrote: false, steps };
  let curSteps = steps;
  let curAv = av;
  let curAs = as;
  let curAm = am;
  let rewrote = false;
  let st: StagedNodeTracker | undefined;
  let rwIds: ElementIdDraft | undefined;
  for (const slot of rw) {
    const res = s.capabilityInstances.get(slot.id)?.rewriteCommit?.({
      ...(pureRep && { replaced: true }),
      after: curAv,
      before: bv,
      meta,
      selectionAfter: curAs,
      selectionBefore: bs,
      steps: curSteps,
    });
    if (!res) continue;
    if (res.allow === false) {
      reject(e, res.refusal ?? res);
      return { refused: true };
    }
    rewrote = true;
    curSteps = res.steps;
    if ('selectionAfter' in res) curAs = res.selectionAfter ?? null;
    if ('storedMarksAfter' in res) curAm = res.storedMarksAfter ?? null;
    if (res.after !== undefined && dry) {
      curAv = res.after;
    } else {
      st = dry ? undefined : s.createStagedTracker();
      rwIds = !dry && ids ? getIdIdx(e, s)?.(true) : undefined;
      let nextVal = bv;
      const out: Step[] = [];
      for (const raw of curSteps) {
        const p = rwIds ? rwIds.prepare(nextVal, raw) : raw;
        out.push(p);
        if (p.kind !== 'setSelection') {
          nextVal = applyStep(nextVal, p, st ?? noop);
        }
      }
      if (st && origKeys) {
        preserveRewrittenNodeKeys(av, nextVal, origKeys, st);
      }
      curSteps = out;
      curAv = nextVal;
    }
  }
  return {
    am: curAm,
    as: curAs,
    av: curAv,
    ids: rwIds,
    rewrote,
    st,
    steps: curSteps,
  };
}

function commitSteps(
  e: CoreEditor,
  s: InternalSession,
  bv: DocumentValue,
  av: DocumentValue,
  bs: Selection | null,
  as: Selection | null,
  am: Readonly<Record<string, unknown>> | null,
  steps: readonly Step[],
  meta: CommitMeta,
  onPub?: () => void,
  bpTx?: Transaction,
  xTags?: Set<string>,
  replaced = false,
  pureRep = false,
  dirtyFieldKeys?: readonly string[],
  txDraft?: object,
  ids?: ElementIdDraft
): Commit | null {
  const { _r: r } = e;
  const owned = () => isOwned(e, s) && e._s === s;
  const abort = (): null => {
    abortCaps(s, txDraft);
    return null;
  };
  const veto = (): null => {
    countWork('commit.veto');
    return abort();
  };
  if (!owned()) return abort();
  let curSteps = steps;
  let curAv = av;
  let curAs = as;
  let curAm = am;
  let rewriteSt: StagedNodeTracker | undefined;
  let activeIds = ids;
  let docCh = curSteps.some(isMeaningfulDocStep) && curAv !== bv;
  let selCh = curAs !== bs || curSteps.some((x) => x.kind === 'setSelection');
  let mkCh = curAm !== s.storedMarks;
  const fldCh = Boolean((meta as Record<string, unknown>).__hasFieldChanges);
  const fx = Array.isArray(meta.effects) ? meta.effects : EMPTY;
  const valRep =
    replaced || Boolean(xTags?.has('replace') || xTags?.has('value:replace'));
  const bTags = normTags(meta.tags);
  const effMeta = xTags?.size
    ? { ...meta, tags: [...new Set([...bTags, ...xTags])] }
    : meta;
  const mkDraft = (st: readonly Step[], rep?: boolean): CommitDraft => ({
    ...(rep && { replaced: true }),
    after: curAv,
    before: bv,
    meta: effMeta,
    selectionAfter: curAs,
    selectionBefore: bs,
    steps: st,
  });
  if (!docCh && !selCh && !mkCh && !fldCh && !fx.length && !valRep) {
    const specHooks = txDraft ? SPECULATIVE_TX_HOOKS.get(s) : undefined;
    if (txDraft && specHooks?.hasPending(txDraft)) {
      if (roBlocked(e, s, false)) return abort();
      if (!admitDraft(e, s, mkDraft(EMPTY), false, true, false)) return veto();
      if (!owned()) return abort();
      abortCaps(s);
      onPub?.();
      e._tr = undefined;
      specHooks.commitStandalone(txDraft);
      return null;
    }
    return abort();
  }
  if (r.rw.length) {
    const rw = runRewriteCommit(
      e,
      s,
      bv,
      curAv,
      bs,
      curAs,
      curAm,
      curSteps,
      effMeta,
      pureRep,
      ids,
      false,
      (txDraft as TxDraft | undefined)?.params
    );
    if ('refused' in rw) return veto();
    if (rw.rewrote) {
      curSteps = rw.steps;
      curAv = rw.av;
      curAs = rw.as;
      curAm = rw.am;
      rewriteSt = rw.st;
      if (rw.ids) activeIds = rw.ids;
      docCh = curSteps.some(isMeaningfulDocStep) && curAv !== bv;
      selCh = curAs !== bs || curSteps.some((x) => x.kind === 'setSelection');
      mkCh = curAm !== s.storedMarks;
      if (!docCh && !selCh && !mkCh && !fldCh && !fx.length && !valRep) {
        return abort();
      }
    }
  }
  const fSteps = freeze(curSteps.slice());
  const draft = mkDraft(fSteps, pureRep);
  const isRem = meta.origin === 'sync:remote' && isTrustedRemoteActive(s);
  const isHist =
    (meta.origin === 'history:undo' || meta.origin === 'history:redo') &&
    isTrustedInternalOriginActive(s, meta.origin);
  if (docCh) {
    const err = r.vc?.(curAv, fSteps, meta.origin, isHist, isRem);
    if (err) {
      veto();
      throw err;
    }
    if (r.vp) {
      const thr = !(
        isRem ||
        (meta.origin === 'sync:selective-undo' && isTrustedRemoteActive(s))
      );
      let bad: string | undefined;
      if (!r.vp(fSteps, curAv, thr ? (p) => (bad = p) : undefined)) {
        veto();
        if (thr) {
          schemaError(
            bad
              ? `Editor element property "${bad}" fails custom property validation.`
              : 'Invalid node properties.'
          );
        }
        return null;
      }
    }
  }
  if (!admitDraft(e, s, draft, docCh, docCh || mkCh || fldCh, false)) {
    return veto();
  }
  if (!owned()) return abort();
  eachCap(s, r.pr, (i) => {
    i.prepareCommit?.(draft);
  });
  for (const lc of r.lc) {
    if (!lc.beforePublish) continue;
    const res = lc.beforePublish({
      commit: draft,
      draft,
      editor: e,
      tx: bpTx ?? null,
    });
    if (isRefused(res)) {
      e._lr = res;
      return veto();
    }
  }
  if (!owned()) return abort();
  if (docCh) {
    if (s.mapAnchorSteps) s.mapAnchorSteps(fSteps);
    else s.anchors.mapSteps(fSteps);
  }
  s.valueRef = curAv;
  s.selection = curAs;
  s.storedMarks = curAm;
  s.version += 1;
  if (docCh) s.docVersion += 1;
  if (selCh) s.selectionVersion += 1;
  clrCache(e);
  countWork('commit.publish');
  const rawTags =
    isHist || xTags?.size
      ? [
          ...new Set([
            ...(isHist ? ['semantic-command', 'history-skip', 'historic'] : []),
            ...bTags,
            ...(xTags ?? []),
          ]),
        ]
      : meta.tags === undefined
        ? EMPTY
        : [...bTags];
  const tags = resolveCommitTags(meta, rawTags, isHist);
  onPub?.();
  activeIds?.commit();
  rewriteSt?.commit();
  const commit = makeCommit(
    e,
    meta,
    {
      ...draft,
      docChanged: docCh,
      effects: fx,
      meta: tags.length ? { ...meta, tags } : meta,
      selectionChanged: selCh,
      tags,
      version: s.version,
    },
    {
      afterValue: curAv,
      dirtyFieldKeys,
      hasFieldUpdates: fldCh,
      replaced: valRep,
      session: s,
      storedMarksChanged: mkCh,
    }
  );
  if (meta.origin === 'editor:init') {
    consumeTrustedEditorInitForCommit(s, commit);
  }
  e._lc = commit;
  VIEW_CARET_HOOKS.onCommit?.(e, commit);
  deliverCommit(e, s, commit, false, txDraft);
  if (commit.tags.includes('paste')) {
    for (const st of commit.steps) {
      const cb = pendingInputCommits.get(st);
      if (cb) {
        pendingInputCommits.delete(st);
        cb(commit);
      }
    }
  }
  return commit;
}

function runLocked(
  e: CoreEditor,
  msg: string,
  body: (
    s: InternalSession,
    st: StagedNodeTracker,
    mark: () => void
  ) => Commit | null,
  fin?: () => void,
  getDraft?: () => object | undefined
): Commit | null {
  if (e._f & F_TX) fail(msg);
  const s = e._s;
  const st = s.createStagedTracker();
  e._f |= F_TX;
  let ok = false;
  try {
    return body(s, st, () => {
      st.commit();
      ok = true;
      e._f &= ~F_TX;
    });
  } catch (error) {
    if (!ok) abortCaps(s, getDraft?.());
    throw error;
  } finally {
    fin?.();
    e._f &= ~F_TX;
  }
}

function guardWrite(
  e: CoreEditor,
  label: string,
  nested: (t: Transaction) => void,
  isSteps = false,
  blocked?: () => boolean
): boolean {
  const pick = (r: TxDraft, u?: Transaction | null) =>
    isSteps ? r.txHandle : (u ?? r.txHandle);
  if (!isOwned(e, e._s) || (isSteps && e._gd > 0)) return false;
  if (e._dd > 0) {
    const { dr, du } = e._x;
    if (!dr) return fail(`${label}() in editor.can()`);
    nested(pick(dr, du));
    return false;
  }
  if (e._gd > 0) return false;
  if (blocked?.()) {
    countWork('commit.veto');
    return false;
  }
  if ((e._f & F_TX) !== 0 && e._tr) {
    nested(pick(e._tr, e._ut));
    return false;
  }
  return true;
}

const withUt = <T>(e: CoreEditor, tx: Transaction, fn: () => T): T => {
  const p = e._ut;
  e._ut = tx;
  try {
    return fn();
  } finally {
    e._ut = p;
  }
};

const withDry = <T>(
  e: CoreEditor,
  r: TxDraft,
  u: Transaction,
  fn: () => T
): T => {
  const { _x: x } = e;
  const [pr, pu] = [x.dr, x.du];
  e._dd += 1;
  x.dr = r;
  x.du = u;
  try {
    return withOrderTreeIndexSuppressed(fn);
  } finally {
    r.sealed = true;
    x.dr = pr;
    x.du = pu;
    e._dd -= 1;
  }
};

function prepTx(
  e: CoreEditor,
  s: InternalSession,
  rep: StagedNodeTracker | typeof noop,
  fields: Map<object, unknown>,
  ids?: ElementIdDraft,
  src?: Editor
) {
  const { _r: r } = e;
  const ss = src ? readStateOf(src) : undefined;
  const beforeValue = ss ? ss.doc : s.valueRef;
  const beforeSel = ss ? ss.selection : s.selection;
  let proj: TxProjectorContext | undefined;
  if (
    !src &&
    !(
      isInternalReadOnlyBypassActive(s) &&
      !e._x.tp?.length &&
      r.pj.every((c) => c.id === AUTHORED_CAPABILITY_ID)
    )
  ) {
    proj = e._x.tp?.length
      ? e._x.tp.at(-1)
      : (r.hm & HOOK_PROJECT_READ) !== 0 && r.cr
        ? (s.getPort(AuthoredPolicyPort) as any)?.createTxProjector?.(
            s,
            r.pj,
            r.cr.runReadProjectionCaps
          )
        : undefined;
  }
  const isT = !isFn(rep);
  const getNodeKey = isT ? rep.getNodeKey : (n: object) => s.getNodeKey(n);
  const hasNodeKey = isT ? rep.hasNodeKey : (n: object) => s.hasNodeKey(n);
  const runner = createTransactionHandle({
    beforeSel,
    beforeStoredMarks: ss ? ss.storedMarks : s.storedMarks,
    beforeValue,
    editor: src ?? e,
    getNodeKey,
    hasNodeKey,
    ids,
    isSuggesting: () =>
      s.getPort(AuthoredPolicyPort)?.getView().intent === 'propose',
    maxLength: e._x.ml,
    onReplaceNode: rep,
    plugins: r.pl,
    schema: r.sc,
    session: s,
    stateFields: fields,
  });
  const userTx = proj
    ? proj.wrap(
        runner.txHandle,
        () => runner.curValue,
        () => runner.curSel,
        () => runner.curStoredMarks,
        proj.projectView,
        { getNodeKey, hasNodeKey },
        proj.txEditor
      )
    : runner.txHandle;
  return {
    beforeSel,
    beforeValue,
    hasViewProj: Boolean(proj?.txEditor),
    runner,
    userTx,
  };
}

function finalizeMeta(
  e: CoreEditor,
  r: TxDraft,
  s: InternalSession,
  base: CommitMeta,
  tags?: Set<string>,
  applyHist = false
): Record<string, unknown> {
  const p: Record<string, unknown> = {};
  if (applyHist) {
    const h = (base as { readonly history?: unknown }).history;
    let save =
      r.saveFlag ??
      (h === 'skip' || tags?.has('history-skip') ? false : base.save);
    let merge =
      r.mergeFlag ??
      (h === 'new-batch' || h === 'isolate'
        ? false
        : h === 'merge' || tags?.has('history-merge')
          ? true
          : base.merge);
    for (const m of e._x.hm ?? EMPTY) {
      if (m.save === false) save = false;
      const mm = m.merge;
      if (mm === false || (mm === true && merge === undefined)) merge = mm;
    }
    if (save !== undefined && save !== base.save) p.save = save;
    if (
      merge !== undefined &&
      merge !== (base as Record<string, unknown>).merge
    ) {
      p.merge = merge;
    }
  }
  if (r.emittedEffects?.length) {
    p.effects = [
      ...(Array.isArray(base.effects) ? base.effects : EMPTY),
      ...r.emittedEffects,
    ];
  }
  if (r.stagedFields?.size) p.__hasFieldChanges = true;
  if (r.curStoredMarks !== s.storedMarks) p.__hasStoredMarksChange = true;
  return keys(p).length ? { ...base, ...p } : base;
}

function runTxBody(
  e: CoreEditor,
  s: InternalSession,
  r: TxDraft,
  u: Transaction,
  fn: (t: Transaction) => void,
  noInt: boolean,
  dry = false,
  noCorr = noInt
): boolean {
  const { _r: rt } = e;
  return withUt(e, u, () => {
    const ints: Array<(t: Transaction, next: () => void) => void> = [];
    if (!noInt && rt.ic.length) {
      eachCap(s, rt.ic, (i) => {
        if (i.interceptTx) ints.push(i.interceptTx);
      });
    }
    r.hasInterceptors = ints.length > 0;
    if (!ints.length) fn(u);
    else {
      bindTxForInterceptors(r.txHandle);
      let i = 0;
      const go = (): void => {
        if (i < ints.length) {
          const h = ints[i];
          i += 1;
          h(r.txHandle, go);
        } else {
          fn(u);
        }
      };
      go();
    }
    const pureRep = !dry && r.recordedSteps.length === r.replacementEnd;
    if (!noCorr) {
      if (rt.co.length) {
        rt.cor?.(r, e, rt.co, !dry && r.repairRequested);
      }
      repairEmptyElements(r);
      rt.sc.inlineRepair?.repair(r);
      rt.sc.rootConstraint?.repair?.(r);
    }
    gcOrphanedChildRoots(r);
    return pureRep;
  });
}

function execTx(
  e: CoreEditor,
  fn: (t: Transaction) => void,
  meta: CommitMeta = {}
): Commit | null {
  if (!guardWrite(e, 'editor.tx', (t) => withUt(e, t, () => fn(t)))) {
    return null;
  }
  e._lr = undefined;
  let ref: TxDraft | undefined;
  return runLocked(
    e,
    'Nested editor.tx()',
    (s, st, mark) => {
      const { _r: rt } = e;
      const ids = getIdIdx(
        e,
        s
      )?.(
        meta.origin?.startsWith('authored:') || meta.origin === 'sync:remote'
      );
      const { beforeSel, beforeValue, hasViewProj, runner, userTx } = prepTx(
        e,
        s,
        st,
        s.stateFields,
        ids
      );
      if (meta.tags?.length) runner.txTags = new Set(normTags(meta.tags));
      ref = runner;
      e._tr = runner;
      if (rt.ir) inputSteps.set(s, () => runner.recordedSteps);
      const bypass = meta.origin === 'sync:remote' && isTrustedRemoteActive(s);
      let pureRep: boolean;
      try {
        pureRep = runTxBody(
          e,
          s,
          runner,
          userTx,
          fn,
          bypass ||
            meta.origin === 'authored:accept' ||
            meta.origin === 'authored:reject',
          false,
          bypass
        );
      } catch (error) {
        const code =
          error instanceof Error
            ? U.asString((error as Error & { readonly code?: unknown }).code)
            : undefined;
        if (!hasViewProj && code?.startsWith('lens-')) {
          abortCaps(s, runner);
          reject(e, { allow: false, reason: code });
          return null;
        }
        SPECULATIVE_TX_HOOKS.get(s)?.onAbort(runner);
        throw error;
      }
      e._tr = undefined;
      const xTags =
        runner.txTags?.size || rt.bp ? new Set(runner.txTags) : undefined;
      const effMeta = finalizeMeta(e, runner, s, meta, xTags, true);
      runner.sealed = true;
      const bpTx =
        rt.bp && xTags
          ? Object.create(userTx, {
              tags: {
                value: {
                  add: (t: string) => xTags.add(t),
                  has: (t: string) => xTags.has(t),
                },
              },
            })
          : undefined;
      return commitSteps(
        e,
        s,
        beforeValue,
        runner.curValue,
        beforeSel,
        runner.curSel,
        runner.curStoredMarks,
        runner.recordedSteps,
        effMeta,
        () => {
          if (runner.stagedFields) {
            for (const [f, v] of runner.stagedFields) s.stateFields.set(f, v);
          }
          mark();
        },
        bpTx,
        xTags,
        runner.valueReplaced,
        pureRep,
        runner.dirtyFieldKeys ? [...runner.dirtyFieldKeys] : undefined,
        runner,
        ids
      );
    },
    () => {
      e._tr = undefined;
      inputSteps.delete(e._s);
      if (ref) ref.sealed = true;
    },
    () => ref
  );
}

function execApplySteps(
  e: CoreEditor,
  steps: readonly Step[],
  meta?: ReplayMeta
): Commit | null {
  if (
    !steps.length ||
    !guardWrite(
      e,
      'applySteps',
      (t) => {
        for (const s of steps) t.pushStep(s);
      },
      true,
      () => steps.some(isMeaningfulDocStep) && roBlocked(e, e._s)
    )
  ) {
    return null;
  }
  return runLocked(e, 'Nested editor.applySteps()', (s, st, mark) => {
    const bv = s.valueRef;
    const bs = s.selection;
    const isRem = meta?.origin === 'sync:remote';
    const assoc: -1 | 1 = isRem ? -1 : 1;
    let cv = bv;
    let cs = bs;
    const ids = getIdIdx(
      e,
      s
    )?.(meta?.origin?.startsWith('authored:') || isRem);
    const prep: Step[] = [];
    const reloc = (
      pt: Point,
      step: Extract<Step, { readonly kind: 'spliceChildren' }>,
      root?: string
    ): Point | null => {
      const m = mapPoint(pt, step, root);
      if (
        m ||
        pt.path.length !== step.path.length + 1 ||
        !pathStartsWith(pt.path, step.path) ||
        !isTextNode(step.removed[pt.path[step.path.length] - step.index])
      ) {
        return m;
      }
      for (const i of [step.index - 1, step.index]) {
        const p = i >= 0 ? [...step.path, i] : null;
        const n = p && getNodeAtDoc(cv, p, root);
        if (p && isTextNode(n)) {
          return { offset: i === step.index ? 0 : n.text.length, path: p };
        }
      }
      return null;
    };
    for (const raw of steps) {
      const step = ids?.prepare(cv, raw) ?? raw;
      prep.push(step);
      if (step.kind === 'setSelection') {
        cs = step.next;
        continue;
      }
      const ps = cs;
      cv = applyStep(cv, step, st);
      let ns = mapSelection(ps, step, assoc);
      if (
        !ns &&
        ps?.kind === 'text' &&
        step.kind === 'spliceChildren' &&
        step.removed.length &&
        step.path.length &&
        step.root === ps.root
      ) {
        const a = reloc(ps.anchor, step, ps.root);
        const f = a && reloc(ps.focus, step, ps.root);
        if (a && f) ns = { ...ps, anchor: a, focus: f };
      }
      cs = ns;
    }
    if (isRem && e._r.cr) {
      [cv, cs] = e._r.cr.recoverRemoteReplay(
        s,
        e._r.sc,
        bv,
        cv,
        bs,
        cs,
        steps,
        prep,
        st,
        ids
      );
    }
    return commitSteps(
      e,
      s,
      bv,
      cv,
      bs,
      cs,
      s.storedMarks,
      prep,
      meta ?? {},
      () => {
        mark();
      },
      undefined,
      undefined,
      false,
      false,
      undefined,
      undefined,
      ids
    );
  });
}

function execCan(e: CoreEditor, fn: (tx: Transaction) => unknown): boolean {
  const { _s: s } = e;
  if (!isOwned(e, s)) return false;
  let res: unknown;
  let dryRunner: TxDraft | undefined;
  try {
    const { runner, userTx } = prepTx(e, s, noop, new Map(s.stateFields));
    dryRunner = runner;
    return withDry(e, runner, userTx, () => {
      runTxBody(e, s, runner, userTx, (t) => (res = fn(t)), false, true);
      let steps: readonly Step[] = freeze(runner.recordedSteps.slice());
      const dm = finalizeMeta(e, runner, s, { origin: 'dry-run', save: false });
      const fm = Boolean(dm.__hasFieldChanges || dm.__hasStoredMarksChange);
      if (!steps.length && !fm) return res === true;
      let after = runner.curValue;
      let selAfter = runner.curSel;
      if (e._r.rw.length) {
        const rw = runRewriteCommit(
          e,
          s,
          s.valueRef,
          after,
          s.selection,
          selAfter,
          runner.curStoredMarks,
          steps,
          dm,
          false,
          undefined,
          true
        );
        if ('refused' in rw) return false;
        if (rw.rewrote) {
          steps = freeze(rw.steps.slice());
          after = rw.av;
          selAfter = rw.as;
        }
      }
      const docCh = steps.some(isMeaningfulDocStep) && after !== s.valueRef;
      return admitDraft(
        e,
        s,
        {
          after,
          before: s.valueRef,
          meta: dm,
          selectionAfter: selAfter,
          selectionBefore: s.selection,
          steps,
        },
        docCh,
        docCh || fm,
        true
      );
    });
  } catch (error) {
    if (isRefusalError(error)) e._lr = error.refusal;
    return false;
  } finally {
    if (dryRunner) SPECULATIVE_TX_HOOKS.get(s)?.onAbort(dryRunner);
    if (!(e._f & F_TX) && !e._dd) abortCaps(s);
  }
}

function syncLifecycles(e: CoreEditor, rt: Runtime) {
  const { lc: lcs } = rt;
  if (!lcs.length && !e._x.lf?.size) return;
  e._x.lf ??= new Map();
  const clean = e._x.lf;
  const act = new Set<object>(lcs);
  for (const [lc, fn] of [...clean]) {
    if (!act.has(lc)) {
      clean.delete(lc);
      bestEffort(fn);
    }
  }
  const getStore = <T extends object = Record<string, unknown>>(
    p: string | { readonly key: string }
  ) => getPluginStore<T>(e, p);
  for (const lc of lcs) {
    if (lc.mount && !clean.has(lc)) {
      const fn = lc.mount({ editor: e, getStore });
      clean.set(lc, isFn(fn) ? fn : noop);
    }
  }
}

function applyPlugins(
  e: CoreEditor,
  nextPlugins: CompiledPlugins,
  origin: 'kit:attach' | 'kit:reconfigure'
): Commit | null {
  const { _r: prev, _s: s } = e;
  const next = buildRuntime(nextPlugins, e._x.xs);
  const pIds = new Set(s.capabilityInstances.keys());
  const nIds = new Set(next.cs.map((c) => c.id));
  const rmIds = [...pIds].filter((id) => !nIds.has(id));
  try {
    for (const id of rmIds) s.removeCapability(id);
    e._r = next;
    clrCache(e);
    s.mountCapabilities(
      next.cs.filter((c) => !pIds.has(c.id)),
      e,
      false,
      next.cr
    );
    syncLifecycles(e, next);
  } catch (error) {
    e._r = prev;
    clrCache(e);
    for (const id of [...s.capabilityInstances.keys()]) {
      if (!pIds.has(id)) s.removeCapability(id);
    }
    const rest = prev.cs.filter((c) => rmIds.includes(c.id));
    if (rest.length) {
      bestEffort(() => s.mountCapabilities(rest, e, true, prev.cr));
    }
    bestEffort(() => syncLifecycles(e, prev));
    throw error;
  }
  const aff = new Set<string>();
  const [pp, np] = [prev.pl, next.pl];
  let newLeaf = false;
  for (const tok of new Set([
    ...pp.facetValues.keys(),
    ...np.facetValues.keys(),
  ])) {
    const k = tok.name.startsWith('platejs:') ? tok.name.slice(8) : '';
    if (k === 'domElementSpec' || k === 'renderStatic' || k === 'component') {
      const pm = pp.getFacet(tok) as ReadonlyMap<string, any>;
      for (const [t, v] of np.getFacet(tok) as ReadonlyMap<string, any>) {
        if (
          (k === 'renderStatic' ? pm.get(t)?.render : pm.get(t)) !==
          (k === 'renderStatic' ? v?.render : v)
        ) {
          aff.add(t);
          if (k === 'component' && !next.sc.element(t)) newLeaf = true;
        }
      }
    } else if (k === 'domLeafSpec' || k === 'inject') {
      const [a, b] = [np.getFacet(tok), pp.getFacet(tok)] as [
        readonly unknown[],
        readonly unknown[],
      ];
      if (a.length !== b.length || a.some((v, i) => b[i] !== v)) newLeaf = true;
    }
  }
  for (const k of new Set([...pp.pluginKeys, ...np.pluginKeys])) {
    if (
      pp.pluginKeys.has(k) !== np.pluginKeys.has(k) ||
      pp.pluginOptions.get(k) !== np.pluginOptions.get(k)
    ) {
      aff.add(k);
    }
  }
  const c = makeCommit(e, origin, {
    kitChanged: {
      affectedNodeTypes: [...aff],
      ...(newLeaf && { hasNewLeafSpecs: true }),
    },
  });
  if (origin === 'kit:reconfigure') e._lc = c;
  deliverCommit(e, s, c, true);
  return c;
}

function execSwap(e: CoreEditor, nextArg: DocumentSession) {
  if (e._f & F_DEAD) return e._s;
  noTx(e, 'editor.swapSession()');
  if (!isDocumentSession(nextArg)) fail('Invalid DocumentSession');
  const next = nextArg as InternalSession;
  const prev = e._s;
  if (next === prev && !next.destroyed) return prev;
  const dom = prev.getPort(DOMHostPort);
  const [bv, bs] = [prev.valueRef, prev.selection];
  next.resume(e._r.cs, e, e._r.cr);
  if (dom) {
    prev.unregisterPort(DOMHostPort, dom);
    next.replacePort(DOMHostPort, dom);
  }
  e._s = next;
  clrCache(e);
  resetPluginStores(e);
  SPECULATIVE_TX_HOOKS.get(prev)?.onSwap(e);
  let err: Error | undefined;
  if (isOwned(e, prev)) {
    try {
      prev.detach();
    } catch (error) {
      err = error instanceof Error ? error : new Error(String(error));
    }
  }
  pubStandalone(e, 'session:swap', {
    before: bv,
    docChanged: true,
    selectionBefore: bs,
    selectionChanged: true,
    sessionSwapped: true,
  });
  if (err) throw err;
  return prev;
}

function execDestroy(e: CoreEditor) {
  if (e._f & (F_DEAD | F_DYING)) return;
  e._f |= F_DYING;
  const c = HISTORY_COORDINATORS.get(e);
  if (c) {
    c.detach?.();
    c.detach = undefined;
    c.binding = null;
  }
  const { _x: x } = e;
  if (x.lf?.size) {
    for (const fn of [...x.lf.values()].reverse()) bestEffort(fn);
    x.lf.clear();
  }
  e._f = (e._f & ~F_DYING) | F_DEAD;
  clrCache(e);
  e._lc = undefined;
  for (const set of [x.ln, x.nc, x.tc, x.vs]) set?.clear();
  if (x.pd) x.pd.length = 0;
  if (!e._s.detached && e._s.getActiveHost() === e) e._s.destroy();
}

const pushRun = <T, R>(arr: T[], x: T, fn: () => R): R => {
  arr.push(x);
  try {
    return fn();
  } finally {
    arr.pop();
  }
};

const OWN_STATE_PROPS: PropertyDescriptorMap = {
  state: {
    configurable: true,
    enumerable: true,
    get(this: CoreEditor): EditorState {
      return snapshotReaderEntry(getEntry(this));
    },
  },
  '~state': {
    configurable: true,
    enumerable: false,
    get(this: CoreEditor): ReadState {
      return getEntry(this).live;
    },
  },
};

interface CoreBag {
  ac?: Set<EditorAdmissionCheck>;
  bs?: (listener: (commit: Commit) => void) => () => void;
  dr?: TxDraft;
  du?: Transaction;
  es?: (error: unknown) => void;
  gc?: ReadState['getChunks'];
  gf?: ReadState['getField'];
  hm?: Array<{ readonly merge?: boolean; readonly save?: boolean }>;
  id?: WeakMap<
    InternalSession,
    ReturnType<typeof elementIdServices.createElementIdIndex>
  >;
  idSvc?: typeof elementIdServices;
  kh?: EditorKeyHelper;
  lf?: Map<object, () => void>;
  ln?: Set<(c: Commit) => void>;
  ml?: number;
  nc?: Set<(c: Commit) => void>;
  pd?: Array<{
    readonly c: Commit;
    readonly s: InternalSession;
    readonly sc: boolean;
    readonly t: number;
  }>;
  sa?: EditorAdmissionCheck[];
  tc?: Set<(c: Commit) => void>;
  tp?: TxProjectorContext[];
  vr?: string;
  vs?: Set<() => void>;
  xs?: SchemaIdentityConfig;
}

/** Class-based flat-slot Plate core microkernel. */
class CoreEditor
  implements
    Editor,
    EditorSurfaceRuntime,
    EditorInternalControls,
    InternalSessionHost
{
  readonly state!: EditorState;
  readonly '~state'!: ReadState;
  readonly id: string;
  readonly userId!: string;
  _r: Runtime;
  _s: InternalSession;
  _f = 0;
  _dd = 0;
  _gd = 0;
  _tr?: TxDraft;
  _ut?: Transaction;
  _lc?: Commit;
  _lr?: unknown;
  _rc?: {
    doc: DocumentValue;
    ep: number;
    p: CompiledPlugins;
    s: InternalSession;
    v: number;
    view: ReadView;
  };
  _ec?: ReaderCacheEntry;
  readonly _x: CoreBag;

  constructor(
    rt: Runtime,
    s: InternalSession,
    opts: CreateEditorOptions,
    idSvc?: typeof elementIdServices
  ) {
    this._r = rt;
    this._s = s;
    this.id = opts.id ?? `ed_${s.id}`;
    this._x = {
      es: opts.lifecycleErrorSink,
      idSvc,
      ml: opts.maxLength,
      xs: opts.schema,
    };
    Object.defineProperties(this, {
      ...OWN_STATE_PROPS,
      userId: {
        configurable: false,
        enumerable: true,
        value: opts.userId || 'local',
        writable: false,
      },
    });
    if (idSvc) getIdIdx(this, s);
    if (s.detached) s.resume(rt.cs, this, rt.cr);
    else s.mountCapabilities(rt.cs, this, false, rt.cr);
    EDITOR_INTERNALS.set(this, this);
    SURFACE_RUNTIMES.set(this, this);
  }

  get idService() {
    return this._x.idSvc;
  }
  get admissionChecks() {
    return (this._x.ac ??= new Set());
  }
  get historyMetaStack() {
    return (this._x.hm ??= []);
  }
  get key(): EditorKeyHelper {
    return (this._x.kh ??= Object.assign(
      (n?: Descendant | Path) => {
        if (!n) return this.id;
        const t = Array.isArray(n)
          ? getNodeAtDoc(getEntry(this).live.doc, n)
          : n;
        return t ? String(this._s.getNodeKey(t)) : (null as unknown as string);
      },
      { id: this.id }
    ));
  }
  private _sub<T>(k: 'ln' | 'nc' | 'tc' | 'vs', l: T) {
    return U.makeSub((this._x[k] ??= new Set()) as Set<T>)(l);
  }
  get subscribe() {
    return (this._x.bs ??= (l) => this._sub('ln', l));
  }
  [SET_PLUGINS_SYMBOL](next: CompiledPlugins) {
    if (isDead(this)) return;
    noTx(this, 'setPlugins()');
    if (
      !this.admitStandaloneChange({ origin: 'kit:reconfigure', save: false })
    ) {
      abortCaps(this._s);
      return;
    }
    applyPlugins(this, next, 'kit:reconfigure');
  }
  canMutate() {
    return !this.isWriteBlocked() && !this._dd;
  }
  emitEffectCommit(p: {
    readonly effects?: readonly CommitEffect[];
    readonly meta?: CommitMeta;
    readonly tags?: readonly string[];
  }) {
    if (!isDead(this) && !this._s.detached) {
      pubStandalone(this, p.meta ?? { origin: 'history:effect', save: false }, {
        effects: p.effects ?? EMPTY,
        tags: p.tags ?? EMPTY,
      });
    }
  }
  getSchemaIdentity() {
    return this._r.sc.identity();
  }
  invalidateRead() {
    invRead(this);
  }
  isInTransaction() {
    return (this._f & F_TX) !== 0 || Boolean(this._tr);
  }
  reportError(err: unknown) {
    return this._x.es ? (this._x.es(err), true) : false;
  }
  isDestroyed() {
    return (this._f & (F_DYING | F_DEAD)) !== 0 || this._s.destroyed;
  }
  isDead() {
    return isDead(this);
  }
  isDryRun() {
    return this._dd > 0;
  }
  isReadOnlyGuarded() {
    return this._gd > 0;
  }
  getEditor(): Editor {
    return this;
  }
  getDocValue() {
    if (isDead(this)) return DESTROYED_DOC_VALUE;
    getProjRead(this);
    return this._rc?.doc ?? this._s.valueRef;
  }
  getProjectedRead() {
    return getProjRead(this);
  }
  getRawSession() {
    return this._s;
  }
  getSession() {
    return this._s;
  }
  getPort<T>(t: PortToken<T>) {
    return this._s.getPort(t);
  }
  getHistoryPort() {
    return this._s.getPort(HistoryReplayPort);
  }
  getLastCommit() {
    return this._lc ?? null;
  }
  lastCommit() {
    return this._lc ?? null;
  }
  getLastRefusal() {
    return this._lr;
  }
  getPlugins() {
    return this._r.pl;
  }
  getSchema() {
    return this._r.sc;
  }
  getSchemaConfig() {
    return this._r.cfg;
  }
  getCapabilities() {
    return this._r.cs;
  }
  getCapRuntime() {
    return this._r.cr;
  }
  getHookMask() {
    return this._r.hm;
  }
  getActiveTransaction() {
    return this._ut ?? this._tr?.txHandle ?? null;
  }
  getRawActiveTransaction() {
    return this._tr?.txHandle ?? null;
  }
  getStoredMarks() {
    return this._tr ? this._tr.curStoredMarks : this._s.storedMarks;
  }
  activeEffectCount() {
    return this._tr ? (this._tr.emittedEffects?.length ?? 0) : undefined;
  }
  queuedCommits() {
    return this._x.pd?.map((d) => d.c) ?? EMPTY;
  }
  rootName() {
    return this._x.vr;
  }
  isFocused() {
    return this._s.getPort(DOMHostPort)?.isFocused() ?? (this._f & F_FOC) !== 0;
  }
  setFocused(f: boolean) {
    setFlags(this, { focused: f });
  }
  isViewing() {
    return (this._f & F_VW) !== 0;
  }
  isReadOnly(ign?: unknown) {
    const h = this._s.getPort(DOMHostPort);
    return Boolean(
      (h && h !== ign && h.isReadOnly()) || (this._f & (F_RO | F_VW)) !== 0
    );
  }
  isWriteBlocked() {
    return isDead(this) || this.isReadOnly() || this._gd > 0;
  }
  isProjected() {
    return (
      this._r.cr?.hasActiveReadProjection(this._r.cs, this._r.hm, (t) =>
        this._s.getPort(t)
      ) ?? false
    );
  }
  canAnnotate() {
    return (
      (this._f & (F_RO | F_VW | F_DEAD)) === F_RO &&
      !this._s.destroyed &&
      !this._gd &&
      !getBranchSourceMeta(this) &&
      !this._s.getPort(SyncPolicyPort) &&
      localAnnotationChecks.has(this)
    );
  }
  getViewFlags() {
    return {
      focused: (this._f & F_FOC) !== 0,
      readOnly: (this._f & F_RO_S) !== 0 ? (this._f & F_RO) !== 0 : undefined,
      root: this._x.vr,
      viewing: (this._f & F_VW_S) !== 0 ? (this._f & F_VW) !== 0 : undefined,
    };
  }
  notifyViewState() {
    if (this._x.vs?.size) for (const l of [...this._x.vs]) l();
  }
  setViewFlags(p: ViewPatch) {
    setFlags(this, p);
  }
  subscribeChange(ev: 'nodeChange' | 'textChange', l: (c: Commit) => void) {
    return this._sub(ev === 'nodeChange' ? 'nc' : 'tc', l);
  }
  subscribeViewState(l: () => void) {
    return this._sub('vs', l);
  }
  subscribeCommit(
    l: (c: Commit) => void,
    o?: { readonly catchUpFromVersion: number }
  ) {
    const u = this.subscribe(l);
    if (o && this._lc && this._lc.version > o.catchUpFromVersion) {
      try {
        l(this._lc);
      } catch (error) {
        u();
        throw error;
      }
    }
    return u;
  }
  runReadOnlyGuarded<T>(fn: () => T): T {
    this._gd += 1;
    try {
      return fn();
    } finally {
      this._gd -= 1;
    }
  }
  runWithAdmissionCheck<T>(c: EditorAdmissionCheck, fn: () => T): T {
    return pushRun((this._x.sa ??= []), c, fn);
  }
  runWithTxProjector<T>(p: TxProjectorContext, fn: () => T): T {
    return pushRun((this._x.tp ??= []), p, fn);
  }
  projectRawReadView(skip?: ReadonlySet<symbol>) {
    if (isDead(this)) return DESTROYED_READ_VIEW;
    const r = this._r;
    return r.cr
      ? r.cr.projectSessionReadView(this._s, this._s.valueRef, r.pj, r.hm, skip)
      : rawReadView(this._s, this._s.valueRef);
  }
  admitStandaloneChange(meta: CommitMeta) {
    return admitDraft(
      this,
      this._s,
      {
        after: this._s.valueRef,
        before: this._s.valueRef,
        meta,
        selectionAfter: this._s.selection,
        selectionBefore: this._s.selection,
        steps: EMPTY,
      },
      false,
      true,
      true
    );
  }
  tx(fn: (t: Transaction) => void, meta?: CommitMeta) {
    return execTx(this, fn, meta);
  }
  update(
    a: ((tx: Transaction, ctx: UpdateContext) => unknown) | CommitMeta,
    b?: ((tx: Transaction, ctx: UpdateContext) => unknown) | CommitMeta
  ): any {
    return runEditorUpdate(
      a,
      b,
      (fn, m) => execTx(this, fn, m),
      () => this.isWriteBlocked() || this._lr !== undefined,
      () => !this.isWriteBlocked() || this.canAnnotate()
    );
  }
  applySteps(steps: readonly Step[], meta?: ReplayMeta) {
    return execApplySteps(this, steps, meta);
  }
  can(fn: (tx: Transaction) => unknown) {
    return execCan(this, fn);
  }
  runReadTransaction<T>(src: Editor, fn: (tx: Transaction) => T): T {
    const { runner, userTx } = prepTx(
      this,
      this._s,
      this._s.createStagedTracker(),
      new Map(this._s.stateFields),
      undefined,
      src
    );
    return withDry(this, runner, userTx, () =>
      withUt(this, userTx, () => {
        const v = fn(userTx);
        if (U.isPromiseLike(v)) {
          failType('Transaction authors must be synchronous');
        }
        return v;
      })
    );
  }
  createAnchor(pt: Point, root?: string) {
    return this._s.anchors.createPoint(pt, root);
  }
  createRangeAnchor(a: Point, f: Point, root?: string) {
    return this._s.anchors.createRange(a, f, root);
  }
  anchor<T = any>(target: any, opts?: { readonly root?: string }) {
    let rel = false;
    const root =
      opts?.root ??
      (isObj(target)
        ? resolveSelectionRoot(target as unknown as Selection)
        : undefined);
    const a = !isObj(target)
      ? null
      : 'anchor' in target && 'focus' in target
        ? this.createRangeAnchor(
            target.anchor as Point,
            target.focus as Point,
            root
          )
        : 'path' in target
          ? this.createAnchor(target as unknown as Point, root)
          : null;
    const resolveCurrent = () => {
      const raw = rel ? null : a ? a.read() : target;
      if (!raw || !root || root === 'main' || !isObj(raw)) return raw as T;
      return (
        isObj(raw.anchor) && isObj(raw.focus)
          ? {
              ...raw,
              anchor: { ...raw.anchor, root },
              focus: { ...raw.focus, root },
            }
          : 'path' in raw
            ? { ...raw, root }
            : raw
      ) as T;
    };
    return {
      release: () => {
        const finalValue = resolveCurrent();
        rel = true;
        a?.destroy();
        return finalValue;
      },
      resolve: resolveCurrent,
    };
  }
  attach(lazy: Plugin | readonly Plugin[]) {
    const list = Array.isArray(lazy) ? lazy : [lazy];
    if (!isOwned(this, this._s) || !list.length) return;
    noTx(this, 'editor.attach()');
    applyPlugins(
      this,
      compilePlugins([...this._r.pl.rawPlugins, ...list]),
      'kit:attach'
    );
  }
  install(...plugins: readonly Plugin[]) {
    if (plugins.length) this.attach(plugins);
    let dead = false;
    return () => {
      if (dead || isDead(this)) return;
      noTx(this, 'install() disposer');
      dead = true;
      const rem = this._r.pl.rawPlugins.slice();
      for (const p of plugins) {
        const i = rem.lastIndexOf(p);
        if (i !== -1) rem.splice(i, 1);
      }
      if (rem.length !== this._r.pl.rawPlugins.length) {
        applyPlugins(this, compilePlugins(rem), 'kit:reconfigure');
      }
    };
  }
  swapSession(next: DocumentSession) {
    return execSwap(this, next);
  }
  destroy() {
    execDestroy(this);
  }
}

/** @internal Package-only construction presets kept off public `CreateEditorOptions`. */
export interface CreateEditorPreset {
  readonly assertAuthoring?: boolean;
  readonly defaultPlugins?: readonly Plugin[];
  readonly elementIdServices?: typeof elementIdServices;
  readonly preValidated?: boolean;
  readonly session?: DocumentSession;
}

/** @internal Shared editor constructor with package-only defaults and session adoption. */
export function createEditorInternal(
  options?: CreateEditorOptions,
  preset?: CreateEditorPreset
): Editor {
  const ownP = <K extends keyof CreateEditorPreset>(k: K) =>
    preset && hasOwn(preset, k) ? preset[k] : undefined;
  const opts = ownP('preValidated')
    ? (options ?? {})
    : readEditorOptions(options);
  const {
    initialSelection,
    initialValue,
    plugins,
    readOnly,
    schema,
    unknownRecords,
  } = opts;
  if (schema) {
    const { id, root, version } = schema;
    if ((id === undefined) !== (version === undefined)) {
      failType('Editor schema lineage requires both id and version.');
    }
    if (
      root !== undefined &&
      (!isPlainRecord(root) ||
        (!(
          Array.isArray(root.prefix) &&
          root.prefix.length &&
          root.min === undefined
        ) &&
          (!Number.isSafeInteger(root.min) || (root.min as number) < 1)))
    ) {
      failType(
        'Editor application schema root min must be a positive integer.'
      );
    }
  }
  const userPlugins = plugins ?? EMPTY;
  const defaultPlugins = ownP('defaultPlugins') ?? EMPTY;
  const mkRt = () =>
    buildRuntime(compilePluginsInternal(userPlugins, defaultPlugins), schema);
  let rt: Runtime;
  if (!schema && userPlugins.every((p) => isObj(p) && !Array.isArray(p))) {
    const step = (m: WeakMap<object, unknown>, k: object) =>
      getOrInit(m, k, () => new WeakMap()) as WeakMap<object, unknown>;
    let slot = RT_CACHE;
    for (const p of defaultPlugins) slot = step(slot, p);
    slot = step(slot, RT_SEP);
    for (const p of userPlugins) slot = step(slot, p);
    rt = getOrInit(slot, RT_CACHE, mkRt) as Runtime;
  } else {
    rt = mkRt();
  }
  if (ownP('assertAuthoring') && rt.ae) schemaError(rt.ae);
  const idSvc =
    rt.sc.unknown === 'reject' && !rt.sc.property?.('id')
      ? undefined
      : ownP('elementIdServices');
  const prepDoc = (raw: unknown) => {
    if (isDocumentSession(raw)) {
      failType('Use editor.swapSession() instead of initialValue.');
    }
    checkInitFields(raw);
    assertEnvelopeSchema(raw, rt.sc.identity());
    let doc: DocumentValue | readonly Descendant[] =
      unwrapDoc(raw) ?? defaultChildren(rt);
    if (isPlainObj(doc)) validateSharedStateRecords(doc.records);
    if (Array.isArray(doc)) {
      if (!doc.length) {
        if (rt.sc.rootMin !== 0) {
          failType(
            'initialValue must contain at least one primary-root element'
          );
        }
        doc = { children: [] };
      } else if (doc.every(isTextNode)) {
        doc = [{ children: doc, type: 'paragraph' }];
      }
    }
    const fitted = normInitDoc(doc, rt, unknownRecords);
    const filled = idSvc
      ? Array.isArray(fitted)
        ? idSvc.fillElementIds({ children: fitted }).children
        : idSvc.fillElementIds(fitted as DocumentValue)
      : fitted;
    rt.sc.assertDocument(
      filled,
      rt.sc.unknown === 'reject'
        ? { strictParagraph: true, unknown: 'reject' }
        : !rt.sc.unknown && rt.pl.pluginKeys.has('override')
          ? { unknown: 'reject' }
          : { unknown: 'preserve' }
    );
    return { envSel: isEnv(raw) ? raw.selection : undefined, filled };
  };
  const isCb = isFn(initialValue);
  const presetSession = ownP('session');
  const direct = presetSession
    ? undefined
    : prepDoc(isCb ? undefined : initialValue);
  let envSel = direct?.envSel;
  const session = (presetSession ??
    createDocumentSession(
      direct ? direct.filled : defaultChildren(rt)
    )) as InternalSession;
  if (session.destroyed) fail(`Destroyed session "${session.id}"`);
  const editor = new CoreEditor(rt, session, opts, idSvc);
  const initTx = (fn: Parameters<Editor['tx']>[0]) =>
    runWithTrustedEditorInit(session, () =>
      execTx(editor, fn, { origin: 'editor:init', save: false })
    );
  try {
    syncLifecycles(editor, rt);
    if (isCb) {
      const rawFn = initialValue({ editor, schema: rt.sc });
      if (U.isPromiseLike(rawFn)) {
        (rawFn as PromiseLike<unknown>).then(undefined, noop);
        failType('initialValue callback must be synchronous.');
      }
      if (rawFn !== undefined) {
        const { envSel: cbSel, filled } = prepDoc(rawFn);
        envSel = cbSel;
        initTx((t) => {
          const arr = Array.isArray(filled);
          const nodes = arr ? filled : (filled as DocumentValue).children;
          const len = t.children().length;
          if (len) t.removeNodes([], 0, len);
          if (nodes.length) t.insertNodes([], 0, nodes);
          if (arr || !isObj(filled)) return;
          const { meta, records, roots } = filled as DocumentValue;
          if (meta) t.setMeta(meta);
          for (const [k, v] of entries(roots ?? {})) {
            if (Array.isArray(v)) t.createRoot(k, v);
          }
          for (const [c, rec] of entries(records ?? {})) {
            if (isObj(rec)) {
              for (const [id, v] of entries(rec)) t.setRecord(c, id, v);
            }
          }
        });
      }
    }
    const initSel = initialSelection !== undefined ? initialSelection : envSel;
    if (initSel === 'start' || initSel === 'end') {
      const pt = edgeLeaf(readStateOf(editor).doc, [], initSel);
      if (pt) {
        initTx((t) => t.setSelection({ anchor: pt, focus: pt, kind: 'text' }));
      }
    } else if (initSel !== undefined) {
      const fSel = fitSel(editor, initSel);
      const cmd = rt.pl.builtinCommands?.get('initializeSelection');
      initTx((t) => (cmd ? t.run(cmd, fSel) : t.setSelection(fSel)));
    }
  } catch (error) {
    execDestroy(editor);
    throw error;
  }
  if (readOnly !== undefined) setFlags(editor, { readOnly });
  return editor;
}

/** Creates a headless Plate editor configured with unified AX `plugins`. */
export function createEditor(options?: CreateEditorOptions): Editor {
  return createEditorInternal(options);
}

/** Executes `fn` while refusing any `tx` or `applySteps` mutations on `editor`. */
export const withEditorReadOnlyGuard = <T>(editor: Editor, fn: () => T): T =>
  getInt(editor)?.runReadOnlyGuarded(fn) ?? fn();
/** Updates reactive view state flags (`focused`, `readOnly`, `viewing`, `root`) for an editor. */
export const setEditorViewState = (editor: Editor, patch: ViewPatch): void => {
  getInt(editor)?.setViewFlags(patch);
};
/** Sets an editor or editor view's read-only flag and notifies view-state subscribers. */
export const setEditorReadOnly = (editor: Editor, readOnly: boolean): void =>
  setEditorViewState(editor, { readOnly });
/** Sets an editor or editor view's viewing flag and notifies view-state subscribers. */
export const setEditorViewing = (editor: Editor, viewing: boolean): void =>
  setEditorViewState(editor, { viewing });
/** Reads an editor or editor view's explicit read-only state if set. */
export const getEditorReadOnlyState = (editor: Editor): boolean | undefined =>
  getInt(editor)?.getViewFlags().readOnly;
/** Reads an editor or editor view's explicit viewing state if set. */
export const getEditorViewingState = (editor: Editor): boolean | undefined =>
  getInt(editor)?.getViewFlags().viewing;
/** Subscribes to reactive view state changes (readOnly, viewing, focused, root). */
export const subscribeEditorViewState = (
  editor: Editor,
  listener: () => void
): (() => void) => getInt(editor)?.subscribeViewState(listener) ?? noop;
/** Returns the compiled schema for an editor. */
export function getCompiledEditorSchema(
  editor: Editor
): CompiledSchema & { readonly recordSets: ReadonlyMap<string, unknown> } {
  const b = readStateOf(editor).schema;
  return 'recordSets' in b && b.recordSets instanceof Map
    ? (b as CompiledSchema & {
        readonly recordSets: ReadonlyMap<string, unknown>;
      })
    : { ...b, recordSets: new Map<string, unknown>() };
}
/** Returns true while the editor is executing inside an `editor.can(...)` dry-run probe. */
export const isEditorDryRun = (editor: Editor): boolean =>
  getInt(editor)?.isDryRun() ?? false;
/** Returns the active selection on `editor`, or `null`. */
export const getEditorSelection = (editor: Editor) =>
  readStateOf(editor).selection;
