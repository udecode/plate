import { cloneValue, getOwn, isSafeObjectKey } from './clone';
import * as CP from './commit-pipeline';
import * as CE from './content-expression';
import type { SchemaContribution } from './facets';
import { normalizeInitialRecords } from './persistence';
import * as U from './plugin-utils';
import { words } from './render-values';
import * as S from './schema';
import { TARGET_LOWER_SYMBOL, targetResolvers } from './schema-targets';
import { settleSetRootSelection } from './set-root-storage';
import { getNodeAtDoc } from './steps';
import type { TxDraft } from './tx-types';
import type * as T from './types';
import { isElementNode, isTextNode } from './types';

const STRUCTURAL =
  /*#__PURE__*/
  words('column summary tableCell tableHeader tableRow td th tr');

const { entries, freeze, fromEntries, hasOwn, keys } = Object;
const {
  asArr,
  asObject: asO,
  asString: asS,
  failErr,
  getOrInit,
  isFunction: isFn,
  isObj,
  isPlainObj,
  isString: isS,
  nonEmptyString: neS,
} = U;
type Obj = Record<string, unknown>;
type PList = Obj[];
type PMap = Readonly<Obj>;
const KW =
  /*#__PURE__*/
  new Set(['block', 'inline', 'none', 'text']);
const sym = <V>(o: unknown, s: symbol) =>
  isObj(o)
    ? ((o as Record<PropertyKey, unknown>)[s] as V | undefined)
    : undefined;
const pDesc = (r: Obj) =>
  r.placement === 'element' || r.placement === 'text' ? (asO(r.value) ?? r) : r;
const CHECKS: Record<string, (v: unknown, d: Obj) => boolean> = {
  array: Array.isArray,
  boolean: (v) => typeof v === 'boolean',
  enum: (v, d) => !Array.isArray(d.values) || d.values.includes(v),
  number: Number.isFinite,
  object: isPlainObj,
  string: isS,
};
function valProp(raw: unknown, v: unknown): boolean {
  if (!isObj(raw)) return true;
  const d = pDesc(raw);
  const o = asO(d.opts) ?? d;
  if (v === undefined) return !(o.required === true || d.required === true);
  const chk = isS(d.kind) ? getOwn(CHECKS, d.kind) : undefined;
  if (chk && !chk(v, d)) return false;
  const fn = [d.opts, o.validate, d.validate].find(isFn);
  return !fn || Boolean(fn(v));
}
const propDef = (raw: unknown) => {
  if (!isObj(raw)) return undefined;
  const d = pDesc(raw);
  return (
    getOwn(d, 'default') ??
    getOwn(asO(d.opts), 'default') ??
    getOwn(raw, 'default')
  );
};
function normalizePropertiesList(
  raw: unknown,
  exp = false
): readonly unknown[] | undefined {
  if (!exp && Array.isArray(raw)) return raw;
  if (!isObj(raw)) return undefined;
  const out: unknown[] = [];
  for (const [k, d] of entries(raw)) {
    if (!isObj(d) || (exp && !d.placement)) continue;
    const isP = d.placement === 'element' || d.placement === 'text';
    out.push(
      isP
        ? neS(d.key)
          ? d
          : { ...d, key: k }
        : { key: k, placement: 'element', value: d }
    );
  }
  return out.length ? out : undefined;
}
const normalizeMarkProperty = (m: PMap, fallback: string) => ({
  key: asS(m.key) || fallback,
  lifecycle: {
    inclusive: m.inclusive !== false,
    split: asS(m.split) ?? 'preserve',
    typeChange: asS(m.typeChange) ?? 'preserve-if-allowed',
  },
  placement: 'text' as const,
  value: asO(m.property) ?? (m.kind ? m : { kind: 'boolean' }),
});
export interface CompiledSchemaInputs {
  readonly aliases: ReadonlyMap<string, string>;
  readonly authoringError?: string;
  readonly defs: readonly S.NodeSchema[];
  readonly inlineRepair?: S.InlineRepairHooks;
  readonly recordSetNames: ReadonlySet<string>;
  readonly recordSetPrefixes: readonly string[];
  readonly schemaConfig?: S.SchemaIdentityConfig;
}
const unwrapDef = (s: unknown) => {
  let c = s;
  while (isObj(c)) {
    if (isObj(c.definition)) return c.definition;
    const inner = asO(c.base) ?? asO(c.handle);
    if (!inner) break;
    c = inner;
  }
  return c;
};
function ruleMeta(raw: unknown): Partial<S.NodeSchema> {
  if (isS(raw)) return { content: raw };
  if (!isObj(raw)) return {};
  if (Array.isArray(raw.prefix) && raw.prefix.length) {
    const p = S.contentPrefix(raw.prefix);
    const r = ruleMeta(raw.remainder);
    return p.length ? { ...r, contentPrefix: p } : r;
  }
  const a = asO(raw.allowed) ?? raw;
  let content = S.contentExpression(a);
  let excludedChildren: string[] | undefined;
  if (Array.isArray(a.rules)) {
    if (a.kind === 'all') {
      const pos = a.rules.filter((r) => isObj(r) && r.kind !== 'not');
      if (pos.length === 1) ({ content } = ruleMeta(pos[0]));
      const ex = CE.extractExcludedContentTypes(a);
      if (ex.size) excludedChildren = [...ex];
    } else if (a.kind === 'any') {
      const toks = a.rules
        .map((r) => (isObj(r) ? S.contentToken(r) : undefined))
        .filter(isS);
      if (toks.length) content = toks.join(' | ');
    }
  }
  return {
    content,
    contentMax: S.contentLimit(raw.max),
    contentMin: S.contentLimit(raw.min),
    defaultChild: asS(asO(raw.default)?.type),
    excludedChildren,
  };
}
function rawToNode(pk: string, raw: Obj | null): S.NodeSchema | null {
  const el = asO(raw?.element);
  if (!el) return null;
  const out: Obj = {};
  for (const [k, v] of entries(ruleMeta(el.content))) {
    if (v !== undefined) out[k] = v;
  }
  for (const k of ['isolating', 'object', 'readOnly'] as const) {
    if (el[k] === true) out[k] = true;
  }
  for (const k of ['blockContent', 'selectable'] as const) {
    if (typeof el[k] === 'boolean') out[k] = el[k];
  }
  for (const k of ['slice', 'structure'] as const) {
    if (isObj(el[k])) out[k] = el[k];
  }
  const ev = el.void;
  if (
    el.inline === true ||
    ev === 'inline' ||
    ev === 'markable-inline' ||
    el.kind === 'inline'
  ) {
    out.inline = true;
  }
  if (ev === 'markable-inline') out.markableVoid = true;
  if (ev === true || isS(ev) || el.kind === 'void') out.void = true;
  if (isS(el.group)) out.group = el.group;
  const gs = Array.isArray(el.groups) ? el.groups.filter(isS) : undefined;
  if (gs?.length) out.groups = gs;
  const cr = Array.isArray(raw?.contentRoots)
    ? fromEntries(
        raw.contentRoots.filter((r) => isS(r?.slot)).map((r) => [r.slot, r])
      )
    : asO(el.contentRoots);
  if (cr) out.contentRoots = cr;
  const ep = asO(el.properties);
  const sp = asO(raw?.properties);
  if (ep || sp) {
    const clean =
      sp &&
      fromEntries(entries(sp).filter(([, v]) => !isObj(v) || !v.placement));
    out.properties = { ...clean, ...ep };
  }
  out.type = asS(el.type) ?? pk;
  return out as unknown as S.NodeSchema;
}
export function collectSchemaContributions(
  items: readonly SchemaContribution[],
  explicitSchema?: S.SchemaIdentityConfig,
  pluginKeys?: ReadonlySet<string>,
  pluginOptions?: ReadonlyMap<string, PMap>,
  pluginDefs?: ReadonlyMap<string, unknown>
): CompiledSchemaInputs {
  const defs: S.NodeSchema[] = [];
  const aliases = new Map<string, string>();
  const nodeOwners = new Map<string, string>();
  const recordSetNames = new Set(['shared-state', 'record-meta']);
  const recordSetPrefixes: string[] = [];
  let authoringError: string | undefined;
  let inlineRepair: S.InlineRepairHooks | undefined;
  const draft: Obj = { ...explicitSchema };
  let merged = explicitSchema !== undefined;
  const recordSets: Obj = Object.create(null);
  const owners = new Map<string, string>();
  const claim = (id: string, pk: string, label: string) => {
    const prev = owners.get(id);
    if (prev && prev !== pk) {
      failErr(`Duplicate ${label} from "${prev}" and "${pk}".`);
    }
    owners.set(id, pk);
  };
  const checkSrc = (s: unknown, label: string) => {
    const sk = isObj(s) ? asS(s.key) : undefined;
    if (sk && pluginKeys && !pluginKeys.has(sk) && sk !== 'paragraph') {
      failErr(`Schema ${label} missing plugin "${sk}".`);
    }
    if (sk && pluginDefs && isObj(s)) {
      const inst = pluginDefs.get(sk);
      const cand = unwrapDef(s);
      if (inst && cand && inst !== cand) {
        failErr(`Schema ${label} family mismatch "${sk}".`);
      }
    }
    return sk;
  };
  const overrides = new Map<string, string>();
  for (const ov of asArr(draft.overrides)) {
    const args = asO(ov)?.args;
    if (!Array.isArray(args)) continue;
    const sk = checkSrc(args[0], 'override');
    const elT = asO(asO(args[1])?.element)?.type;
    if (sk && isS(elT)) overrides.set(sk, elT);
  }
  const alias = (k: string) => overrides.get(k) ?? aliases.get(k);
  const lower = (t: unknown): unknown => {
    if (!isObj(t)) return t;
    const fn = targetResolvers.get(t) ?? sym(t, TARGET_LOWER_SYMBOL);
    if (isFn(fn)) {
      return fn((s: unknown) => {
        const sk = checkSrc(s, 'relationship');
        return sk ? alias(sk) : undefined;
      });
    }
    if (Array.isArray(t.targets)) {
      return { ...t, targets: t.targets.map(lower) };
    }
    if (Array.isArray(t.rules)) return { ...t, rules: t.rules.map(lower) };
    if (!isObj(t.target)) return t;
    const l = lower(t.target);
    return { ...t, ...(isObj(t.inner) && { inner: l }), target: l };
  };
  if (draft.properties !== undefined) {
    draft.properties = normalizePropertiesList(draft.properties);
  }
  const regNode = (node: S.NodeSchema, pk: string) => {
    const ren = overrides.get(pk);
    const res = ren ? { ...node, type: ren } : node;
    const prev = nodeOwners.get(res.type);
    if (prev !== undefined && prev !== pk) {
      failErr(`Duplicate node type "${res.type}" ("${prev}" / "${pk}")`);
    }
    nodeOwners.set(res.type, pk);
    aliases.set(pk, res.type);
    defs.push(res);
  };
  const pushProp = (e: Obj, pre = false) => {
    const cur = asArr(draft.properties);
    draft.properties = pre ? [e, ...cur] : [...cur, e];
    merged = true;
  };
  const evalFn = (fn: (c: Obj) => unknown, pk: string) => {
    const o = pluginOptions?.get(pk) ?? {};
    const withK = <R>(r: unknown, f: (k: string) => R) => {
      const k = isS(r) ? r : isObj(r) ? (asS(r.key) ?? asS(r.name)) : undefined;
      return k ? f(k) : undefined;
    };
    const ref = (r: unknown) =>
      withK(r, (k) =>
        !pluginKeys || pluginKeys.has(k) ? (alias(k) ?? k) : undefined
      );
    try {
      return (
        asO(
          fn({
            initialState: asO(o.initialState) ?? {},
            name: pk,
            options: o,
            plugins: {
              blockContent: () => ({ allowed: { kind: 'openBlocks' } }),
              elementType: ref,
              has: (r: unknown) => Boolean(withK(r, (k) => pluginKeys?.has(k))),
              inlineContent: () => ({ allowed: { kind: 'inline' } }),
              options: (r: unknown) => withK(r, (k) => pluginOptions?.get(k)),
              targetType: ref,
              type: ref,
              types: (refs?: readonly unknown[]) =>
                (refs ?? []).map(ref).filter(isS),
            },
            targetElementTypes: asArr(o.targetPlugins).map((p: any) =>
              isS(p) ? p : (alias(p?.key) ?? p?.key ?? '')
            ),
          })
        ) ?? null
      );
    } catch (error) {
      if (error instanceof S.EditorSchemaValidationError) throw error;
      return null;
    }
  };
  for (const it of items) {
    inlineRepair ??= sym<S.InlineRepairHooks>(it, S.INLINE_REPAIR_HOOKS);
    if (it.kind === 'node') regNode(it.node, it.pluginKey ?? it.node.type);
    else if (it.kind === 'mark') {
      pushProp(normalizeMarkProperty(it.schema ?? {}, it.key));
    } else if (it.kind === 'property') {
      pushProp(
        { ...it.property, key: it.key, placement: it.placement ?? 'element' },
        true
      );
    } else if (it.kind === 'recordSet') {
      for (const n of it.names ?? []) recordSetNames.add(n);
      for (const p of it.prefixes ?? []) recordSetPrefixes.push(p);
    } else if (it.kind === 'raw') {
      const scb = sym<S.StorageContractBuilder>(it, S.STORAGE_CONTRACT_BUILDER);
      if (scb && !sym(draft, S.STORAGE_CONTRACT_BUILDER)) {
        (draft as Record<PropertyKey, unknown>)[S.STORAGE_CONTRACT_BUILDER] =
          scb;
      }
      const pk = it.pluginKey ?? '<schema>';
      const raw = isFn(it.schema)
        ? evalFn(it.schema as (c: Obj) => unknown, pk)
        : (asO(it.schema) ?? null);
      if (!raw) continue;
      if (authoringError === undefined && isS(raw.authoringError)) {
        ({ authoringError } = raw);
      }
      const node = rawToNode(pk, raw);
      if (node) regNode(node, pk);
      for (const [name, set] of entries(asO(raw.records) ?? {})) {
        if (hasOwn(recordSets, name)) {
          failErr(`Duplicate record set "${name}".`);
        }
        recordSets[name] = set;
        recordSetNames.add(name);
      }
      if (isObj(raw.roots)) {
        for (const name of keys(raw.roots)) {
          if (!name || name === 'main') failErr('Invalid named root.');
          claim(`root:${name}`, pk, `named root "${name}"`);
        }
        draft.roots = { ...asO(draft.roots), ...raw.roots };
        merged = true;
      }
      for (const [t, el] of entries(asO(raw.elements) ?? {})) {
        if (!isObj(el) || nodeOwners.has(t)) continue;
        const def = rawToNode(t, { element: { ...el, type: t } });
        if (def) regNode(def, t);
      }
      for (const patch of asArr(raw.overrides)) {
        const p = asO(patch);
        if (p?.kind === 'element' && p.type && p.type !== p.source) {
          U.failType(`Cannot rename plugin element ${String(p.source)}`);
        }
      }
      if (!node && isObj(raw.mark)) {
        pushProp(normalizeMarkProperty(raw.mark, pk));
      }
      const nextP = normalizePropertiesList(raw.properties, Boolean(node));
      if (nextP) {
        for (const p of nextP) {
          if (isObj(p) && p.placement === 'element' && isS(p.key)) {
            claim(
              `prop:${p.key}:${JSON.stringify(p.target)}`,
              pk,
              'element property'
            );
          }
        }
        draft.properties = [...nextP, ...asArr(draft.properties)];
        merged = true;
      }
      for (const f of ['id', 'version', 'unknown', 'root'] as const) {
        const v = raw[f];
        if (draft[f] !== undefined || v === undefined) continue;
        if (
          (f === 'id' && !isS(v)) ||
          (f === 'version' && typeof v !== 'number')
        ) {
          continue;
        }
        draft[f] = v;
        merged = true;
      }
    }
  }
  if (isObj(draft.root)) {
    const def = asO(draft.root.default);
    const dt = asS(def?.type);
    const rt = dt ? (alias(dt) ?? dt) : undefined;
    draft.root = {
      ...draft.root,
      allowed: lower(draft.root.allowed),
      ...(def && rt && rt !== dt && { default: { ...def, type: rt } }),
    };
  }
  if (Array.isArray(draft.properties)) {
    draft.properties = draft.properties.map((p) =>
      p?.target ? { ...p, target: lower(p.target) } : p
    );
  }
  if (keys(recordSets).length) {
    draft.records = { ...recordSets, ...asO(draft.records) };
    merged = true;
  }
  for (const k of keys(asO(draft.records) ?? {})) recordSetNames.add(k);
  return {
    aliases,
    ...(authoringError !== undefined && { authoringError }),
    defs,
    ...(inlineRepair && { inlineRepair }),
    recordSetNames,
    recordSetPrefixes,
    ...(merged && { schemaConfig: draft }),
  };
}
const exprRule = (raw: unknown): CE.ParsedContentRule | null => {
  if (isS(raw)) return CE.parseContentExpression(raw);
  if (!isObj(raw) || asArr(raw.prefix).length) return null;
  const expr = S.contentExpression(asO(raw.allowed) ?? raw);
  return expr === undefined ? null : CE.parseContentExpression(expr);
};
function matchTargetExpr(
  base: S.CompiledSchema,
  map: Map<string, S.NodeSchema>,
  allows: (p: string, c: string) => boolean,
  t: unknown,
  el: string,
  pt?: string
): boolean {
  if (!isObj(t)) return true;
  const k = t.kind;
  const sub = () => t.inner ?? t.target ?? t.rule;
  if (k === 'type') return t.type === el;
  if (k === 'types' || k === 'elements') {
    return Array.isArray(t.types) && t.types.includes(el);
  }
  if (k === 'group') {
    return isS(t.group) && base.isElementTypeInGroup(el, t.group);
  }
  if (k === 'not') return !matchTargetExpr(base, map, allows, sub(), el, pt);
  if (k === 'and' || k === 'or' || k === 'any') {
    const list = Array.isArray(t.targets) ? t.targets : asArr(t.rules);
    return list[k === 'and' ? 'every' : 'some']((x) =>
      matchTargetExpr(base, map, allows, x, el, pt)
    );
  }
  if (k !== 'parent') return true;
  const s = sub();
  if (pt !== undefined) {
    return pt !== 'root' && matchTargetExpr(base, map, allows, s, pt);
  }
  return [...map.keys()].some(
    (p) => allows(p, el) && matchTargetExpr(base, map, allows, s, p)
  );
}
function withUnknownHint(error: unknown): never {
  if (error instanceof S.EditorSchemaValidationError) {
    const d0 = error.diagnostics[0] as
      | { code?: string; message?: string; nodeType?: string }
      | undefined;
    if (
      d0?.code === 'unknown-element' &&
      (d0.nodeType === 'p' || d0.nodeType === 'paragraph')
    ) {
      const hint =
        d0.nodeType === 'p'
          ? ' Use "paragraph" instead of "p" (renamed in v54; migrate legacy values with migrateV54).'
          : ' Ensure ParagraphPlugin (or a "paragraph" element) is registered in the editor schema.';
      if (!(d0.message ?? '').includes(hint)) {
        const msg = `${d0.message ?? ''}${hint}`;
        throw new S.EditorSchemaValidationError(
          `Persisted document does not match current schema: ${msg}`,
          [{ ...d0, message: msg }]
        );
      }
    }
  }
  throw error;
}
function buildIdentity(
  base: S.CompiledSchema,
  defs: readonly S.NodeSchema[],
  map: Map<string, S.NodeSchema>,
  cfg?: S.SchemaIdentityConfig,
  buildSC?: S.StorageContractBuilder
): S.CompiledSchemaIdentity {
  const b =
    buildSC ??
    sym<S.StorageContractBuilder>(cfg, S.STORAGE_CONTRACT_BUILDER) ??
    asArr(cfg?.properties)
      .map((x) => sym<S.StorageContractBuilder>(x, S.STORAGE_CONTRACT_BUILDER))
      .find(Boolean);
  const { elements } = base.getVocabulary();
  const named = S.isNamedSchemaConfig(cfg);
  const flat = defs.every((d) => keys(d).every((k) => k === 'type'));
  const contract = !named && cfg && b ? b(map, cfg, flat) : undefined;
  let fp =
    neS(cfg?.fingerprint) ??
    (contract ? S.fnv1a64SchemaHex(contract) : undefined);
  if (!fp) {
    const bfp = S.computeSchemaFingerprint(elements, cfg);
    const objs = defs
      .filter((d) => d.object === true)
      .map((d) => d.type)
      .sort();
    fp = objs.length ? S.fnv1a64SchemaHex(`${bfp}|obj:${objs.join(',')}`) : bfp;
  }
  const idVal: S.SchemaIdentity = freeze(
    named
      ? {
          fingerprint: fp,
          id: cfg.id,
          kind: 'named' as const,
          version: S.schemaVersion(cfg),
        }
      : {
          elements,
          fingerprint: fp,
          id: 'default',
          kind: 'derived' as const,
          version: 1,
        }
  );
  return Object.assign(() => idVal, idVal);
}
/** Compiles node schema definitions into an O(1) CompiledSchema lookup. */
export function compileSchema(
  defs: readonly S.NodeSchema[],
  cfg?: S.SchemaIdentityConfig,
  aliases?: ReadonlyMap<string, string>,
  buildSC?: S.StorageContractBuilder,
  inlineRepair?: S.InlineRepairHooks
): S.CompiledSchema {
  const dedup = new Map<string, S.NodeSchema>();
  const groups = new Set([
    'block',
    'core:block-content',
    'inline',
    'textBlock',
  ]);
  for (const d of defs) {
    dedup.set(d.type, d);
    if (isS(d.group)) {
      for (const g of d.group.split(/\s+/)) if (g) groups.add(g);
    }
    for (const g of asArr(d.groups)) if (isS(g) && g) groups.add(g);
  }
  const orig = new Map<string, S.NodeSchema>();
  const pMaps = new Map<string, PMap>();
  const baseItems: SchemaContribution[] = [];
  let hasCR = false;
  for (const d of dedup.values()) {
    let node = d;
    if (d.contentRoots) hasCR = true;
    if (aliases?.size && isS(d.content)) {
      const nx = d.content.replace(/[a-zA-Z_][a-zA-Z0-9_:-]*/g, (t) =>
        KW.has(t) || groups.has(t) || dedup.has(t) ? t : (aliases.get(t) ?? t)
      );
      if (nx !== d.content) node = { ...node, content: nx };
    }
    if (d.properties && keys(d.properties).length) {
      pMaps.set(d.type, d.properties);
      const { properties: _p, ...rest } = node;
      node = rest;
    }
    if (node !== d) orig.set(d.type, d);
    baseItems.push({
      ...(!baseItems.length &&
        inlineRepair && { [S.INLINE_REPAIR_HOOKS]: inlineRepair }),
      kind: 'node',
      node,
    });
  }
  const rawRoot = asO(cfg?.root);
  const rootRule = exprRule(rawRoot);
  const namedRules = new Map<string, CE.ParsedContentRule>();
  for (const [k, sp] of entries(asO(cfg?.roots) ?? {})) {
    const c = asO(sp)?.content;
    const r = exprRule(c === undefined ? sp : c);
    if (r) namedRules.set(k, r);
  }
  const deferRoot = Boolean(rootRule) || namedRules.size > 0 || hasCR;
  const base = compileBaseSchema(
    baseItems,
    cfg?.unknown !== undefined ? { unknown: cfg.unknown } : undefined,
    deferRoot
  );
  const map = base.nodes as Map<string, S.NodeSchema>;
  for (const [t, o] of orig) map.set(t, o);
  const rKey = (x: unknown): string | undefined => {
    const d = S.resolveTypeName(x);
    if (isS(x)) return map.has(x) ? x : (aliases?.get(x) ?? x);
    if (d && map.has(d)) return d;
    if (!isObj(x)) return undefined;
    const k = asS(x.key);
    return (
      (k !== undefined ? aliases?.get(k) : undefined) ?? (rKey(x.handle) || k)
    );
  };
  const matchR = (r: CE.ParsedContentRule, t: string) => {
    if (t === 'text') return r.allowText;
    const d = map.get(t);
    const inl = d?.inline === true;
    return (
      r.explicitTokens.has(t) ||
      (r.allowBlocks &&
        !inl &&
        base.isElementTypeInGroup(t, 'core:block-content')) ||
      (r.allowInline && inl) ||
      Boolean(d?.group?.split(/\s+/).some((g) => r.explicitTokens.has(g)))
    );
  };
  const allows = (p: string, c: string) =>
    p === 'root' && rootRule
      ? matchR(rootRule, c)
      : base.allowsElementType(p, c);
  const matchT = (t: unknown, el: string, pt?: string) =>
    matchTargetExpr(base, map, allows, t, el, pt);
  const txtProps = new Map<string, PList>();
  const elProps = new Map<string, PList>();
  const sProps = asArr(cfg?.properties);
  if (sProps.length) {
    for (const p of sProps) {
      if (!isObj(p) || !isS(p.key)) continue;
      if (p.placement === 'text') getOrInit(txtProps, p.key, () => []).push(p);
      if (p.placement !== 'element') continue;
      getOrInit(elProps, p.key, () => []).push(p);
      for (const [t, d] of map) {
        if (!matchT(p.target, t)) continue;
        const properties = { ...pMaps.get(t), [p.key]: p };
        pMaps.set(t, properties);
        map.set(t, { ...d, properties });
      }
    }
    for (const { properties, type } of defs) {
      if (!properties) continue;
      for (const [k, d] of entries(properties)) {
        elProps.get(k)?.push({ ...asO(d), target: { kind: 'type', type } });
      }
    }
  }
  const pDefs = new Map<string, ReadonlyArray<readonly [string, unknown]>>();
  for (const [t, ps] of pMaps) {
    const es = entries(ps).flatMap(([k, d]) => {
      const v = k === 'type' || k === 'children' ? undefined : propDef(d);
      return v !== undefined ? ([[k, v]] as const) : [];
    });
    if (es.length) pDefs.set(t, es);
  }
  const hasDefaults = pDefs.size > 0;
  const applyDef = <D extends T.Descendant>(n: D): D => {
    const ds = hasDefaults && isElementNode(n) ? pDefs.get(n.type) : undefined;
    if (!ds) return n;
    let patch: Obj | null = null;
    for (const [k, raw] of ds) {
      if (getOwn(n, k) !== undefined) continue;
      patch ??= { ...n };
      patch[k] = cloneValue(isFn(raw) ? raw() : raw);
    }
    return (patch ?? n) as D;
  };
  const hasPV = pMaps.size > 0 || elProps.size > 0;
  const badTgt = (ds: readonly Obj[], v: unknown, t: string, pt?: string) => {
    const hits = ds.filter((p) => matchT(p.target, t, pt));
    return hits.length && !hits.some((p) => valProp(p, v)) ? hits[0] : null;
  };
  const badProp = (n: T.ElementNode, pt?: string, chkT = false) => {
    if (chkT) {
      for (const [k, ds] of elProps) {
        if (
          getOwn(n, k) !== undefined &&
          !ds.some((p) => matchT(p.target, n.type, pt))
        ) {
          return { prop: k, target: true };
        }
      }
    }
    const ps = hasPV ? pMaps.get(n.type) : undefined;
    if (!ps) return null;
    for (const [k, d] of entries(ps)) {
      const v = getOwn(n, k);
      const ds = elProps.get(k);
      if (ds ? badTgt(ds, v, n.type, pt) !== null : !valProp(d, v)) {
        return {
          kind: (d as { value?: { kind?: string } } | undefined)?.value?.kind,
          prop: k,
        };
      }
    }
    return null;
  };
  const valRec = (col: string, val: unknown) => {
    const sets = asO(cfg?.records);
    if (!sets || !hasOwn(sets, col) || val === undefined) return;
    const set = asO(asO(sets[col])?.spec);
    const fields = asO(set?.fields);
    if (!fields) return;
    if (!isPlainObj(val)) S.schemaError('Expected record object.');
    for (const [k, f] of entries(fields)) {
      if (!valProp(f, val[k])) {
        S.schemaError(`Invalid record field "${col}.${k}".`);
      }
    }
    if (
      set?.unknownFields === 'reject' &&
      keys(val).some((k) => !hasOwn(fields, k))
    ) {
      S.schemaError('Unknown record field.');
    }
  };
  const extraWalk = txtProps.size > 0 || hasPV || deferRoot;
  const validate = (
    doc: unknown,
    opts?: PMap,
    frag = false
  ): T.DocumentValue => {
    let valid: T.DocumentValue;
    try {
      if (frag) {
        base.assertFragment(doc as readonly T.Descendant[]);
        valid = Array.isArray(doc)
          ? { children: doc }
          : (doc as T.DocumentValue);
      } else valid = base.assertDocument(doc, opts);
    } catch (error) {
      withUnknownHint(error);
    }
    if (extraWalk) {
      const owned = new Map<string, CE.ParsedContentRule>();
      if (hasCR && isObj(valid.roots)) {
        CP.visitAllRootRefs(valid.children, valid.roots, (root, owner, sl) => {
          const rs = base.getElementContentRoots(owner.type);
          const cr = exprRule(asO(getOwn(rs, sl))?.content);
          if (cr) owned.set(root, cr);
          return false;
        });
      }
      const chk = (
        nodes: readonly T.Descendant[],
        pt: string,
        rr?: CE.ParsedContentRule
      ) => {
        for (const n of nodes) {
          if (!isElementNode(n)) {
            for (const [k, ds] of txtProps) {
              if (!hasOwn(n, k)) continue;
              const bad = badTgt(ds, n[k], pt);
              if (bad) {
                S.schemaError(
                  `Invalid text property "${k}". Expected ${(bad.value as { kind?: string })?.kind ?? 'a valid value'}.`
                );
              }
            }
            continue;
          }
          const t = n.type;
          if (
            pt === 'root' &&
            map.has(t) &&
            (rr ? !matchR(rr, t) : !allows('root', t))
          ) {
            S.schemaError(`Root cannot contain "${t}".`);
          }
          const bad = badProp(n, pt, true);
          if (bad) {
            const exp = bad.kind ? ` Expected ${bad.kind}.` : '';
            S.schemaError(
              bad.target
                ? `Element property "${bad.prop}" cannot target element "${t}".`
                : `Editor element property "${bad.prop}" fails custom property validation.${exp}`
            );
          }
          if (n.children.length) chk(n.children, t);
        }
      };
      chk(valid.children, frag ? 'fragment' : 'root');
      for (const [rk, rn] of entries(asO(valid.roots) ?? {})) {
        if (Array.isArray(rn)) {
          chk(rn, 'root', owned.get(rk) ?? namedRules.get(rk));
        }
      }
    }
    S.validateRecordSets(valid.records, valRec);
    return valid;
  };
  const rcFn = sym<(r: Obj) => S.CompiledRootConstraint | undefined>(
    rawRoot,
    S.ROOT_PREFIX_REPAIR
  );
  const rc = rawRoot && rcFn ? rcFn(rawRoot) : undefined;
  const rMax = S.contentLimit(rawRoot?.max);
  const expMin = S.contentLimit(rawRoot?.min) ?? 0;
  const rMin = rc
    ? Math.max(expMin, rc.prefix.length + rc.remainderMin)
    : rawRoot
      ? expMin
      : undefined;
  const schema: S.CompiledSchema = {
    ...base,
    allowsElementType: allows,
    applyNodePropertyDefaults: applyDef,
    assertDocument: validate,
    assertFragment: (n) => {
      validate(n, undefined, true);
    },
    canInsert: (p, c, root) => {
      const r = p === 'root' && root ? namedRules.get(root) : undefined;
      return r ? matchR(r, c) : allows(p, c);
    },
    canPlace: (nodes, o) => {
      const pt = S.resolveTypeName(o?.parentType ?? o?.parent);
      if (pt !== 'root' || !rootRule) return base.canPlace(nodes, o);
      return asArr(nodes).every((x) => {
        if (isTextNode(x)) return true;
        const t = S.resolveTypeName(x);
        return !(t || isS(x)) || matchR(rootRule, t ?? '');
      });
    },
    create: (x, props = {}) => {
      const t = rKey(x);
      if (!t || (!map.has(t) && t !== 'paragraph')) {
        S.schemaError('Unknown element type');
      }
      const el = base.create(t, props);
      return hasDefaults
        ? (S.applyTreePropertyDefaults([el], schema)[0] as T.ElementNode)
        : el;
    },
    createDefaultChild: (pt?: string | T.ElementNode) => {
      const p = S.resolveTypeName(pt);
      const ch = base.createDefaultChild(pt);
      return hasDefaults &&
        p &&
        p !== 'root' &&
        isElementNode(ch) &&
        map.has(ch.type) &&
        ch.type !== p
        ? S.applyTreePropertyDefaults([ch], schema)[0]
        : ch;
    },
    element: (x) => base.element(rKey(x)),
    findForbiddenContentRootType: (owner, slot, nodes, depth = 0) => {
      const sp = asO(getOwn(base.getElementContentRoots(owner), slot));
      if (!sp) return null;
      const c = depth === 0 ? exprRule(sp.content) : null;
      if (c) {
        for (const n of nodes) {
          if (isElementNode(n) && !matchR(c, n.type)) return n.type;
        }
      }
      const ex = sym<ReadonlySet<string>>(sp.content, S.EXCLUDED_CONTENT_TYPES);
      return ex?.size
        ? S.findElement(nodes, (n) => (ex.has(n.type) ? n.type : null))
        : null;
    },
    ...(cfg?.roots ? { hasNamedRoots: true } : {}),
    hasPropertyDefaults: hasDefaults,
    hasPropertyValidators: hasPV,
    identity: buildIdentity(base, defs, map, cfg, buildSC),
    property: (
      q: string | Readonly<{ key?: string; placement?: string; type?: string }>,
      pn?: string
    ) => {
      if (isS(q) && pn !== undefined) return getOwn(pMaps.get(q), pn);
      const o = isS(q) ? undefined : q;
      const k = isS(q) ? q : neS(o?.key);
      if (k === undefined) return undefined;
      if (
        o?.placement === 'text' ||
        (o?.placement !== 'element' && txtProps.has(k))
      ) {
        return txtProps.get(k)?.at(-1);
      }
      if (o?.placement === 'element' && isS(o.type)) {
        const ot = o.type;
        return (
          getOwn(pMaps.get(ot), k) ??
          elProps.get(k)?.find((p) => matchT(p.target, ot)) ??
          null
        );
      }
      for (const ps of pMaps.values()) {
        const v = getOwn(ps, k);
        if (v !== undefined) return v;
      }
      return undefined;
    },
    ...(rc && { rootConstraint: rc }),
    ...(rMax !== undefined && { rootMax: rMax }),
    ...(rMin !== undefined && { rootMin: rMin }),
    ...(hasCR && { settleSetRootSelection }),
    ...(cfg?.unknown !== undefined && { unknown: cfg.unknown }),
    validateNodeProps: (n, rep) => {
      const bad = badProp(n);
      if (bad) rep?.(bad.prop);
      return !bad;
    },
    validateRecord: valRec,
  };
  return schema;
}
const EXTRA_ALIASES =
  /*#__PURE__*/
  U.parsePairs(
    'a:link|codeLine:codeBlock|footnoteReference:footnote|hr:horizontalRule|image:img|img:image|p:paragraph|tableCell:td th|tableHeaderCell:th td|tableRow:tr|td:tableCell|th:tableHeaderCell tableCell td|tr:tableRow',
    '|'
  );
function hasNamedAlias(s: S.CompiledSchema, t: string) {
  if (/^h[1-6]$/.test(t)) return Boolean(s.element('heading'));
  const alt = t.includes('_')
    ? t.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
    : t.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
  const ex = getOwn(EXTRA_ALIASES, t) ?? getOwn(EXTRA_ALIASES, alt);
  return Boolean(
    ex?.split(' ').some((a) => s.element(a)) || (alt !== t && s.element(alt))
  );
}
function validateCommitSchemaSteps(
  schema: S.CompiledSchema,
  cfg: S.SchemaIdentityConfig | undefined,
  after: T.DocumentValue,
  steps: readonly T.Step[],
  origin: string | undefined,
  isHistory: boolean,
  isRemote = false
): Error | null {
  const id = schema.identity();
  const chkNamed =
    id.kind === 'named' &&
    !isRemote &&
    origin !== 'migrations:load' &&
    !isHistory;
  const findForb = schema.findForbiddenContentRootType;
  const roots = cfg?.roots;
  const undecl = ({ type: t }: T.ElementNode) =>
    t === 'paragraph' ||
    t === 'p' ||
    schema.element(t) ||
    hasNamedAlias(schema, t)
      ? null
      : t;
  for (const s of steps) {
    if (
      findForb &&
      roots &&
      s.kind === 'rootOp' &&
      s.op === 'create' &&
      !hasOwn(roots, s.root) &&
      !CP.findRootOwner(after, s.root)
    ) {
      return new Error(`Unowned content root ${s.root}`);
    }
    if (s.kind !== 'spliceChildren' || !s.insert.length) continue;
    if (chkNamed) {
      const u = S.findElement(s.insert, undecl);
      if (u !== null) {
        return new Error(
          `Undeclared element type "${u}" is not permitted in named schema "${id.id}".`
        );
      }
    }
    if (findForb && isS(s.root)) {
      const o = CP.findRootOwner(after, s.root);
      const bad = o && findForb(o.ownerType, o.slot, s.insert, s.path.length);
      if (bad) {
        return new S.EditorSchemaValidationError(
          `Content root "${o.slot}" of "${o.ownerType}" cannot contain "${bad}"`
        );
      }
    }
  }
  return null;
}
const pickPolicy = (r: Obj, k: string) => {
  const v = asO(r.value);
  return (
    r[k] ??
    asO(r.lifecycle)?.[k] ??
    v?.[k] ??
    asO(v?.opts)?.[k] ??
    asO(r.opts)?.[k]
  );
};
export function applyCopyPropertyPolicies(
  d: TxDraft,
  list: readonly T.Descendant[]
): T.Descendant[] {
  return list.map((n) => {
    if (!isElementNode(n)) return n;
    const copy = { ...n };
    const ps = (
      d.activeSchema.element(n.type) as { properties?: Obj } | undefined
    )?.properties;
    for (const k of new Set([...keys(ps ?? {}), ...keys(n)])) {
      if (k === 'type' || k === 'children') continue;
      if (ps && hasOwn(ps, k)) {
        const rec = asO(ps[k]);
        if (!rec || !isSafeObjectKey(k) || pickPolicy(rec, 'copy') !== 'drop') {
          continue;
        }
        const gen = pickPolicy(rec, 'generate');
        if (isFn(gen)) copy[k] = gen();
        else delete copy[k];
      } else if (
        d.activeSchema.property({ key: k, placement: 'element', type: n.type })
          ?.lifecycle?.copy === 'drop'
      ) {
        delete copy[k];
      }
    }
    copy.children = applyCopyPropertyPolicies(d, n.children);
    return copy;
  });
}
function fillMissingContentRoots(
  doc: T.DocumentValue | readonly T.Descendant[],
  schema: S.CompiledSchema
): T.DocumentValue | readonly T.Descendant[] {
  const empty = (): readonly T.Descendant[] => [
    { children: [{ text: '' }], type: 'paragraph' },
  ];
  const base: T.DocumentValue = Array.isArray(doc)
    ? { children: doc as readonly T.Descendant[] }
    : isObj(doc) && 'children' in doc
      ? (doc as T.DocumentValue)
      : { children: empty() };
  const existing = base.roots ?? {};
  const missing: Record<string, readonly T.Descendant[]> = {};
  CP.visitAllRootRefs(base.children, existing, (k, n, sl) => {
    if (
      isSafeObjectKey(k) &&
      hasOwn(schema.getElementContentRoots(n.type), sl) &&
      !hasOwn(existing, k) &&
      !hasOwn(missing, k)
    ) {
      missing[k] = empty();
    }
    return false;
  });
  return keys(missing).length
    ? { ...base, roots: { ...existing, ...missing } }
    : doc;
}
function validateStepsSchemaProps(
  steps: readonly T.Step[],
  after: T.DocumentValue,
  schema: S.CompiledSchema,
  report?: (property: string) => void
): boolean {
  const val = schema.hasPropertyValidators
    ? schema.validateNodeProps
    : undefined;
  if (!val) return true;
  const dirty: Array<[T.Path, string | undefined, boolean]> = [];
  for (const s of steps) {
    const sub = CP.mapDirtyTargetsAcrossStep(dirty, s);
    if (s.kind === 'setProps') dirty.push([s.path, s.root, false]);
    else if (s.kind === 'spliceChildren') {
      for (let j = 0; j < s.insert.length; j += 1) {
        dirty.push([[...s.path, s.index + j], s.root, true]);
      }
    } else if (s.kind === 'splitNode') {
      dirty.push([CP.nextSiblingPath(s.path), s.root, false]);
    } else if (s.kind === 'moveNode' && (s.fromRoot !== s.toRoot || sub)) {
      dirty.push([s.to, s.toRoot, true]);
    } else if (s.kind === 'rootOp' && s.op === 'create') {
      dirty.push([[], s.root, true]);
    }
  }
  const seen = new Set<T.ElementNode>();
  const bad = (n: T.ElementNode) =>
    seen.has(n) ? null : (seen.add(n), val(n, report) ? null : n);
  for (const [p, r, sub] of dirty) {
    if (!p.length) {
      if (S.findElement(CP.getDocRootNodes(after, r), bad)) return false;
      continue;
    }
    const n = getNodeAtDoc(after, p, r);
    if (
      isElementNode(n) &&
      (bad(n) || (sub && S.findElement(n.children, bad)))
    ) {
      return false;
    }
  }
  return true;
}
function compileBaseSchema(
  items: readonly SchemaContribution[],
  explicit?: S.SchemaIdentityConfig,
  skipRootCheck = false
): S.CompiledSchema {
  const map = new Map<string, S.NodeSchema>();
  const aliases = new Map<string, string>();
  const owners = new Map<string, string>();
  const groups = new Map<string, Set<string>>();
  const byType = new Map<string, string[]>();
  const struct = new Set<string>();
  const rules = new Map<string, CE.ParsedContentRule>();
  let inlRep: S.InlineRepairHooks | undefined;
  let hasInl = false;

  const addG = (g: string, t: string) => {
    const s = getOrInit(groups, g, () => new Set());
    if (!s.has(t)) {
      s.add(t);
      getOrInit(byType, t, () => []).push(g);
    }
  };

  for (const it of items) {
    inlRep ??= sym<S.InlineRepairHooks>(it, S.INLINE_REPAIR_HOOKS);
    if (it.kind !== 'node') continue;
    const d = it.node;
    const pk = it.pluginKey ?? d.type;
    const prev = owners.get(d.type);
    if (prev !== undefined && prev !== pk) {
      failErr(`Duplicate node type "${d.type}" ("${prev}" / "${pk}")`);
    }
    owners.set(d.type, pk);
    aliases.set(pk, d.type);
    map.set(d.type, d);
    const isSt =
      d.blockContent === false ||
      (d.blockContent !== true && STRUCTURAL.has(d.type));
    if (isSt) struct.add(d.type);
    if (d.inline === true) {
      hasInl = true;
      addG('inline', d.type);
    } else {
      addG('block', d.type);
      if (!isSt) addG('core:block-content', d.type);
      if (d.void !== true && !d.content) addG('textBlock', d.type);
    }
    for (const g of [
      ...(isS(d.group) ? d.group.split(/\s+/) : []),
      ...asArr(d.groups),
    ]) {
      if (isS(g) && g) addG(g, d.type);
    }
    if (
      isS(d.content) ||
      d.contentMin !== undefined ||
      d.contentMax !== undefined
    ) {
      const r = CE.parseContentExpression(d.content ?? 'block inline');
      rules.set(d.type, {
        ...r,
        max: d.contentMax ?? r.max,
        min: d.contentMin ?? r.min,
      });
      if (
        !d.inline &&
        !d.void &&
        (r.allowText || r.allowInline) &&
        !r.allowBlocks &&
        !r.explicitTokens.size
      ) {
        addG('textBlock', d.type);
      }
    }
  }
  if (!map.has('paragraph')) {
    for (const g of ['block', 'core:block-content', 'textBlock']) {
      addG(g, 'paragraph');
    }
  }

  const tOf = (x: T.ElementNode | string) => (isS(x) ? x : (x?.type ?? ''));
  const isInl = (x: T.ElementNode | string) => map.get(tOf(x))?.inline === true;
  const isVd = (x: T.ElementNode | string) => map.get(tOf(x))?.void === true;

  const matchR = (r: CE.ParsedContentRule, t: string): boolean => {
    if (t === 'text') return r.allowText;
    const d = map.get(t);
    const inl = d?.inline === true;
    return (
      r.explicitTokens.has(t) ||
      (r.allowBlocks && !inl && !struct.has(t)) ||
      (r.allowInline && inl) ||
      Boolean(d?.group?.split(/\s+/).some((g) => r.explicitTokens.has(g)))
    );
  };

  const rootRule = exprRule(explicit?.root);
  const allows = (p: string, c: string): boolean => {
    if (p === 'root') return rootRule ? matchR(rootRule, c) : !struct.has(c);
    const d = map.get(p);
    if (!d) return true;
    if (d.void === true || d.excludedChildren?.includes(c)) return false;
    if (d.contentPrefix?.some((s) => s.type === c)) return true;
    const r = rules.get(p);
    return !r || matchR(r, c);
  };

  const rKey = (x: unknown): string | undefined => {
    const d = S.resolveTypeName(x);
    if (isS(x)) return map.has(x) ? x : (aliases.get(x) ?? x);
    if (d && map.has(d)) return d;
    if (!isObj(x)) return undefined;
    const k = asS(x.key);
    return (k ? aliases.get(k) : undefined) ?? (rKey(x.handle) || k);
  };

  const beh: S.CompiledSchema['getElementBehavior'] = (x) => {
    const d = map.get(tOf(x));
    const v = Boolean(d?.void);
    const inl = Boolean(d?.inline);
    const mv = Boolean(d?.markableVoid);
    return {
      atom: v,
      inline: inl,
      markableVoid: mv,
      readOnly: Boolean(d?.readOnly),
      selectable: d?.selectable !== false,
      void: v,
      voidKind: v
        ? mv
          ? 'markable-inline'
          : inl
            ? 'inline'
            : 'block'
        : undefined,
    };
  };

  const isBlkC = (x?: T.ElementNode | string): boolean => {
    if (x === undefined) return true;
    const t = tOf(x);
    const d = map.get(t);
    if (!d) return true;
    if (d.blockContent === false || d.void === true) return false;
    const r = rules.get(t);
    return !r
      ? !isInl(t)
      : r.allowBlocks ||
          [...r.explicitTokens].some((tok) => {
            const e = map.get(tok);
            return e ? e.inline !== true : tok !== 'inline';
          });
  };

  const defChildT = (p: string): string | null => {
    const d = map.get(p);
    if (d?.defaultChild === 'text') return null;
    let t = d?.defaultChild;
    if (!t) {
      const r = rules.get(p);
      if (!r || (r.allowText && !r.allowBlocks)) return null;
      const tok = r.firstConcreteToken;
      if (tok) t = groups.get(tok)?.values().next().value ?? tok;
    }
    return t || 'paragraph';
  };

  const mkEl = (
    t: string,
    p: Readonly<Record<string, unknown>>,
    anc: readonly string[]
  ): T.ElementNode => {
    if (anc.includes(t)) S.schemaError(`Recursive default child "${t}".`);
    const nx = [...anc, t];
    const ch: T.Descendant[] = (map.get(t)?.contentPrefix ?? []).map((s) =>
      mkEl(s.type, s.properties, nx)
    );
    for (
      let i = 0, m = rules.get(t)?.min ?? (ch.length ? 0 : 1);
      i < m;
      i += 1
    ) {
      const ct = defChildT(t);
      ch.push(ct ? mkEl(ct, {}, nx) : { text: '' });
    }
    return { ...p, children: ch, type: t };
  };

  const valDoc = (
    doc: unknown,
    opts?: Readonly<Record<string, unknown>>,
    frag = false
  ): T.DocumentValue => {
    const c = Array.isArray(doc)
      ? { children: doc }
      : isObj(doc) && isObj(doc.document) && !Array.isArray(doc.children)
        ? doc.document
        : doc;
    if (!isPlainObj(c) || !Array.isArray(c.children)) {
      failErr('Invalid document: expected "children" array');
    }
    const pol = (v: unknown) => asO(v)?.elements ?? v;
    const ps = new Set(
      [opts?.unknown, opts?.unknownElements, explicit?.unknown].map(pol)
    );
    const allowU = !ps.has('reject') && (ps.has('preserve') || !map.size);
    const sp = opts?.strictParagraph === true;
    const valid = c as T.DocumentValue;
    const st: number[] = [];
    const chk = (
      nodes: readonly T.Descendant[],
      pt: string,
      rk: string | null = null
    ): void => {
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        if (!isElementNode(n)) continue;
        const { children, type } = n;
        const d = map.get(type);
        if (!allowU && (sp || type !== 'paragraph') && !d) {
          const path = [...st, i];
          const hint =
            type === 'p'
              ? ' Use "paragraph" instead of "p" (renamed in v54; migrate legacy values with migrateV54).'
              : type === 'paragraph'
                ? ' Ensure ParagraphPlugin (or a "paragraph" element) is registered in the editor schema.'
                : '';
          const msg = `Unknown editor element type "${type}" at [${path.join(',')}].${hint}`;
          throw new S.EditorSchemaValidationError(
            `Persisted document does not match current schema: ${msg}`,
            [
              {
                code: 'unknown-element',
                message: msg,
                nodeType: type,
                path,
                root: rk,
              },
            ]
          );
        }
        if (!skipRootCheck && pt === 'root' && d && !allows('root', type)) {
          S.schemaError(`Root cannot contain "${type}".`);
        }
        const pre = d?.contentPrefix ?? [];
        const r = rules.get(type);
        const min = pre.length + (r?.min ?? 0);
        if (children.length < min) {
          S.schemaError(`"${type}" requires at least ${min} children.`);
        }
        if (r?.max !== undefined && children.length > pre.length + r.max) {
          S.schemaError(
            `"${type}" allows at most ${pre.length + r.max} children.`
          );
        }
        const ex = d?.excludedChildren;
        if (
          frag ||
          d?.slice?.plainText ||
          pre.length ||
          ex ||
          d?.contentMin !== undefined
        ) {
          for (let j = 0; j < children.length; j += 1) {
            const ch = children[j];
            const ct = isElementNode(ch) ? ch.type : 'text';
            const isEx = ex?.includes(ct);
            if (
              allowU &&
              (d?.contentMin === undefined || r?.allowInline) &&
              j >= pre.length &&
              !isEx &&
              isElementNode(ch) &&
              !map.has(ct)
            ) {
              continue;
            }
            const sl = pre[j];
            if (sl ? sl.type !== ct : isEx || (r && !matchR(r, ct))) {
              S.schemaError(`"${type}" cannot contain "${ct}" at ${j}.`);
            }
          }
        }
        if (children.length) {
          st.push(i);
          chk(children, type, rk);
          st.pop();
        }
      }
    };
    chk(valid.children, frag ? 'fragment' : 'root');
    if (isObj(valid.roots)) {
      for (const [k, v] of entries(valid.roots)) {
        S.assertValidRootKey(k);
        if (Array.isArray(v)) chk(v, 'root', k);
      }
    }
    return valid;
  };

  const vocab = freeze({
    elements: freeze(
      map.has('paragraph') ? [...map.keys()] : ['paragraph', ...map.keys()]
    ),
    groups: freeze(
      fromEntries([...groups].map(([k, v]) => [k, freeze([...v])]))
    ),
    nodes: map,
  });
  const named = S.isNamedSchemaConfig(explicit);
  let fp = neS(explicit?.fingerprint);
  if (!fp) {
    const baseFp = S.computeSchemaFingerprint(vocab.elements, explicit);
    const objs = [...map.values()]
      .filter((d) => d.object === true)
      .map((d) => d.type)
      .sort();
    fp = objs.length
      ? S.fnv1a64SchemaHex(`${baseFp}|obj:${objs.join(',')}`)
      : baseFp;
  }
  const idVal: S.SchemaIdentity = freeze(
    named
      ? {
          fingerprint: fp,
          id: explicit.id,
          kind: 'named' as const,
          version: S.schemaVersion(explicit),
        }
      : {
          elements: vocab.elements,
          fingerprint: fp,
          id: 'default',
          kind: 'derived' as const,
          version: 1,
        }
  );
  const identity: S.CompiledSchemaIdentity = Object.assign(() => idVal, idVal);
  const info = new Map<string, Record<string, unknown>>();

  return {
    allowsElementType: allows,
    assertDocument: valDoc,
    assertFragment: (n) => {
      valDoc(n, undefined, true);
    },
    canInsert: allows,
    canPlace: (nodes, o) => {
      const pt = S.resolveTypeName(o?.parentType ?? o?.parent);
      if (!pt) return true;
      const list = asArr(nodes);
      const r = rules.get(pt);
      const par = isElementNode(o?.parent) ? o.parent : null;
      if (r && par) {
        const len = par.children.length;
        const nx = len - (o?.replace ? 1 : 0) + list.length;
        if (
          (r.max !== undefined && nx > r.max) ||
          (r.min !== undefined && nx < len && nx < r.min)
        ) {
          return false;
        }
      }
      return list.every((x) => {
        if (isTextNode(x)) return !r || r.allowText || r.allowInline;
        const ct = S.resolveTypeName(x);
        return !(ct || isS(x)) || allows(pt, ct ?? '');
      });
    },
    canWrap: (w, c) => {
      const wt = S.resolveTypeName(w);
      return Boolean(
        wt &&
        !isVd(wt) &&
        (c === undefined
          ? !isInl(wt)
          : asArr(c).every((x) => {
              const ct = S.resolveTypeName(x);
              return !ct || allows(wt, ct);
            }))
      );
    },
    create: (x, p = {}) => {
      const t = rKey(x);
      if (!t || (!map.has(t) && t !== 'paragraph')) {
        S.schemaError('Unknown element type');
      }
      return mkEl(t, p, []);
    },
    createDefaultChild: (pt) => {
      const p = S.resolveTypeName(pt);
      const ct = !p || p === 'root' ? 'paragraph' : defChildT(p);
      if (!ct) return { text: '' };
      if (p && p !== 'root' && map.has(ct) && ct !== p) {
        try {
          return mkEl(ct, {}, [p]);
        } catch {
          // Fall back to an empty element when default-child expansion recurses.
        }
      }
      return { children: [{ text: '' }], type: ct };
    },
    element: (x) => {
      const t = rKey(x);
      const d = t ? map.get(t) : undefined;
      if (!t || !d) return undefined;
      return getOrInit(info, t, () =>
        freeze({
          ...d,
          behavior: beh(t),
          content: freeze({
            allowedElementTypes: freeze([
              ...(d.defaultChild === 'paragraph' && !map.has('paragraph')
                ? ['paragraph']
                : []),
              ...[...map.keys()].filter((k) => allows(t, k)),
            ]),
            allowsText: rules.get(t)?.allowText ?? !isBlkC(t),
            ...(d.defaultChild && { default: { type: d.defaultChild } }),
            ...(d.content !== undefined && { expression: d.content }),
            ...(d.contentMax !== undefined && { max: d.contentMax }),
            ...(d.contentMin !== undefined && { min: d.contentMin }),
          }),
          groups: freeze(byType.get(t) ?? []),
        })
      );
    },
    getElementBehavior: beh,
    getElementContentRoots: ((x: T.ElementNode | string) => {
      const cr = map.get(tOf(x))?.contentRoots;
      const out: Record<string, unknown> = Array.isArray(cr)
        ? fromEntries(cr.map((s) => [s, s]))
        : isObj(cr)
          ? { ...cr }
          : {};
      if (isObj(x) && isObj(x.childRoots)) {
        for (const [k, v] of entries(x.childRoots)) {
          if (v !== undefined) out[k] = v;
        }
      }
      return out;
    }) as S.CompiledSchema['getElementContentRoots'],
    getElementSlicePolicy: (x) => {
      const s = map.get(tOf(x))?.slice;
      const pc = Boolean(s?.preserveContext);
      return {
        endMatter: Boolean(s?.endMatter),
        plainText: Boolean(s?.plainText),
        preserveContext: pc,
        replaceWhenCovered: s?.replaceWhenCovered ?? !pc,
      };
    },
    getVocabulary: () => vocab,
    hasPropertyDefaults: false,
    hasPropertyValidators: false,
    identity,
    ...(hasInl && inlRep && { inlineRepair: inlRep }),
    isBlock: (x) => !isInl(x),
    isBlockContent: isBlkC,
    isElementTypeInGroup: (t, g) => groups.get(g)?.has(t) ?? false,
    isInline: isInl,
    isObject: (x) => map.get(tOf(x))?.object === true,
    isVoid: isVd,
    nodes: map,
    property: () => undefined,
    ...(explicit?.unknown !== undefined && { unknown: explicit.unknown }),
  };
}

/** Canonical schema compiler shared by all editors and compilers. */
export function compileBorderSchema(
  items: readonly SchemaContribution[],
  explicitSchema?: S.SchemaIdentityConfig,
  pluginKeys?: ReadonlySet<string>,
  pluginOptions?: ReadonlyMap<string, PMap>,
  pluginDefs?: ReadonlyMap<string, unknown>
): S.SchemaBorderResult {
  const r = collectSchemaContributions(
    items,
    explicitSchema,
    pluginKeys,
    pluginOptions,
    pluginDefs
  );
  const s = compileSchema(
    r.defs,
    r.schemaConfig,
    r.aliases,
    undefined,
    r.inlineRepair
  );
  return {
    aliases: r.aliases,
    ...(r.authoringError !== undefined && { authoringError: r.authoringError }),
    fillMissingContentRoots,
    normalizeInitialRecords: (d, u) =>
      normalizeInitialRecords(d, r.recordSetNames, r.recordSetPrefixes, u),
    schema: s,
    ...(r.schemaConfig !== undefined && { schemaConfig: r.schemaConfig }),
    validateCommitSteps: (a, st, o, h, rem) =>
      validateCommitSchemaSteps(s, r.schemaConfig, a, st, o, h, rem),
    validateStepsProps: (st, a, rep) => validateStepsSchemaProps(st, a, s, rep),
  };
}
