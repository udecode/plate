import {
  compilePlugins,
  compileSchema,
  computeSchemaFingerprint,
  schemaFacet,
  type CompiledPlugins,
  type Plugin,
  type SchemaIdentity,
} from '../core';
import { defineBuiltinPlugin } from '../core/plugin';
import {
  BUILTIN_PLUGIN,
  EMPTY_COMPILED_PLUGINS,
  PLUGIN_NODE,
} from '../core/plugin-core';
import { TARGET_LOWER_SYMBOL, targetResolvers } from '../core/schema-targets';
import { collectSchemaContributions } from '../core/validate';
import { isPlainRecord } from './envelope.internal';
import {
  BUILTINS,
  textContent,
  type BIPlugin,
  type BIProp,
  type ContentRule,
  type ElementRule,
  type MigrationSchema,
  type MigrationSchemaConfig,
  type ModelBinding,
  type PropertyRule,
  type PropertyValue,
  type RecordSetRule,
} from './schema-builtins.internal';
import { createSchemaRuntime } from './schema-fit.internal';

export {
  BOARD_SHAPES_SLOT,
  BOARD_STROKE_REACH,
  collectAncestorTypes,
  parseLegacyDateValue,
  validateProperty,
  type BoardPlace,
  type BoardStyleSize,
  type MigrationSchema,
  type MigrationSchemaConfig,
  type PropertyRule,
} from './schema-builtins.internal';

type Dict = Record<string, unknown>;
type DefLike = Readonly<{
  readonly [BUILTIN_PLUGIN]?: boolean;
  readonly [PLUGIN_NODE]?: unknown;
  readonly key?: string;
  readonly spec?: Readonly<{
    readonly build?: (ctx: { readonly options: Dict }) => readonly unknown[];
    readonly key?: string;
    readonly options?: Dict;
  }>;
}>;
type Entry = Readonly<{
  hasExplicit: boolean;
  isBuiltIn: boolean;
  key: string;
  nodeType?: string;
  options: Dict;
  rawSchemas: readonly unknown[];
}>;

const ne = (v: unknown): string | undefined =>
  typeof v === 'string' && v ? v : undefined;
const asRec = (v: unknown): Dict | undefined =>
  isPlainRecord(v) ? v : undefined;
const asFn = (v: unknown) =>
  typeof v === 'function' ? (v as (...a: unknown[]) => unknown) : undefined;
const keySpec = (raw: unknown, fb: string): PropertyRule['key'] =>
  typeof raw === 'string'
    ? raw
    : isPlainRecord(raw) && typeof raw.prefix === 'string'
      ? { kind: 'prefix', prefix: raw.prefix }
      : fb;

const refKey = (ref: unknown): string | undefined => {
  if (typeof ref === 'string') return ref || undefined;
  if (!ref || typeof ref !== 'object') return undefined;
  const r = ref as Record<PropertyKey, unknown>;
  if (r[PLUGIN_NODE] === 'configured') {
    return ne((r.definition as DefLike | undefined)?.key);
  }
  return ne(r.key) ?? (typeof r.base === 'object' ? refKey(r.base) : undefined);
};

const collectFacets = (
  node: unknown,
  out: unknown[],
  onType: (t: string) => void
): void => {
  if (Array.isArray(node)) {
    for (const c of node) collectFacets(c, out, onType);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const n = node as Record<PropertyKey, unknown>;
  if (n[PLUGIN_NODE] !== 'facet' || n.facet !== schemaFacet) return;
  const v = n.value as Dict | undefined;
  if (!v) return;
  if (v.kind === 'raw' && v.schema !== undefined) out.push(v.schema);
  else if (v.kind === 'node' && isPlainRecord(v.node)) {
    const t = ne(v.node.type);
    if (t) onType(t);
    out.push({ element: v.node });
  } else if (v.kind === 'mark' && typeof v.key === 'string') {
    const m = asRec(v.schema) ?? {};
    const prop = asRec(m.property) ?? (m.kind ? m : { kind: 'boolean' });
    out.push({
      mark: {
        key: v.key,
        property: prop,
        ...(m.role !== undefined ? { role: m.role } : {}),
        ...(m.target !== undefined ? { target: m.target } : {}),
      },
    });
  } else if (v.kind === 'property' && typeof v.key === 'string') {
    out.push({
      properties: {
        [v.key]: {
          ...asRec(v.property),
          key: v.key,
          placement: v.placement ?? 'element',
        },
      },
    });
  } else if (v.kind === 'recordSet' && Array.isArray(v.names)) {
    const recs = Object.fromEntries(
      v.names.filter(ne).map((name) => [name, {}])
    );
    if (Object.keys(recs).length) out.push({ records: recs });
  }
};

const pluginType = (item: unknown): string | undefined => {
  if (typeof item === 'string') return item;
  if (!item || typeof item !== 'object') return undefined;
  const r = item as Record<PropertyKey, unknown>;
  const cfg = r[PLUGIN_NODE] === 'configured';
  const def = (cfg ? r.definition : typeof r.base === 'object' ? r.base : r) as
    | DefLike
    | undefined;
  const k = refKey(item);
  const co = cfg ? asRec(r.options) : undefined;
  const ot = ne(co?.type ?? def?.spec?.options?.type);
  if (ot) return ot;
  if (k && Object.hasOwn(BUILTINS, k)) return BUILTINS[k].element?.type ?? k;
  const build = def?.spec?.build;
  if (build) {
    const raw: unknown[] = [];
    let nt: string | undefined;
    collectFacets(
      build({ options: { ...def?.spec?.options, ...co } }),
      raw,
      (t) => {
        nt ??= t;
      }
    );
    for (const s of raw) {
      const t = ne(asRec(asRec(s)?.element)?.type);
      if (t) return t;
    }
    if (nt) return nt;
  }
  return k;
};

const lowerTarget = (
  spec: unknown,
  res: (ref: unknown) => string | undefined
): unknown => {
  if (!spec || typeof spec !== 'object') return spec;
  const fn = asFn(
    targetResolvers.get(spec) ??
      (spec as Record<PropertyKey, unknown>)[TARGET_LOWER_SYMBOL]
  );
  if (fn) return fn(res);
  if (!isPlainRecord(spec)) return spec;
  if (spec.kind === 'parent' || spec.kind === 'not') {
    const inn = lowerTarget(spec.target ?? spec.inner, res);
    return {
      ...spec,
      ...(spec.target !== undefined ? { target: inn } : {}),
      ...(spec.inner !== undefined ? { inner: inn } : {}),
    };
  }
  return (spec.kind === 'and' || spec.kind === 'or') &&
    Array.isArray(spec.targets)
    ? { ...spec, targets: spec.targets.map((t) => lowerTarget(t, res)) }
    : spec;
};

const parseProp = (raw: unknown): PropertyValue => {
  if (!raw || typeof raw !== 'object') return { kind: 'json' };
  const r = raw as Dict;
  const o = asRec(r.opts);
  const val = (asFn(r.opts) ?? asFn(o?.validate) ?? asFn(r.validate)) as
    | ((v: unknown) => boolean)
    | undefined;
  const gen = asFn(o?.generate) ?? asFn(r.generate);
  const hasDef = Object.hasOwn(r, 'default');
  const hasODef = Boolean(o && Object.hasOwn(o, 'default'));
  return {
    ...(hasDef
      ? { default: r.default }
      : hasODef
        ? { default: o?.default }
        : {}),
    ...(gen ? { generate: gen, generated: true } : {}),
    ...(r.generated === true ? { generated: true } : {}),
    kind: typeof r.kind === 'string' ? r.kind : 'json',
    omitDefault: Boolean(r.omitDefault ?? o?.omitDefault),
    required: Boolean(r.required ?? o?.required),
    ...(val ? { validate: val } : {}),
    ...(Array.isArray(r.values) ? { values: r.values } : {}),
  };
};

const parseContent = (raw: unknown, blocks: readonly string[]): ContentRule => {
  if (!raw || typeof raw !== 'object') return textContent(true);
  const spec = raw as Dict;
  let allowsText = false;
  let allowsUnknown = false;
  const types = new Set<string>();
  const addBlocks = () => {
    for (const t of blocks) types.add(t);
  };
  const add = (rule: unknown) => {
    if (!rule || typeof rule !== 'object') return;
    const r = rule as Dict;
    const k = r.kind;
    if (k === 'text') allowsText = true;
    else if (k === 'type' && typeof r.type === 'string') types.add(r.type);
    else if (k === 'types' || k === 'elements') {
      const list = Array.isArray(r.types)
        ? r.types
        : Array.isArray(r.elements)
          ? r.elements
          : [];
      for (const t of list) if (typeof t === 'string') types.add(t);
    } else if (k === 'openBlocks') {
      allowsUnknown = true;
      addBlocks();
    } else if (k === 'group') {
      if (r.open === true) allowsUnknown = true;
      if (r.group === 'block') addBlocks();
    } else if (k === 'any' || k === 'or' || k === 'all') {
      if (Array.isArray(r.rules)) for (const c of r.rules) add(c);
      if (k !== 'all' && Array.isArray(r.targets)) {
        for (const c of r.targets) add(c);
      }
    }
  };
  add(asRec(spec.allowed) ?? spec);
  const od =
    spec.default && typeof spec.default === 'object'
      ? pluginType(spec.default)
      : undefined;
  const first = [...types][0];
  const def: ContentRule['default'] =
    spec.default === 'text'
      ? 'text'
      : typeof spec.default === 'string'
        ? { type: spec.default }
        : od
          ? { type: od }
          : spec.default && typeof spec.default === 'object'
            ? null
            : allowsText
              ? 'text'
              : first
                ? { type: first }
                : null;
  return {
    allowedElementTypes: [...types],
    allowsText,
    allowsUnknownElements: allowsUnknown,
    default: def,
    max: typeof spec.max === 'number' ? spec.max : null,
    min: typeof spec.min === 'number' ? spec.min : 0,
  };
};

const normTargets = (tp: unknown): readonly string[] | undefined =>
  Array.isArray(tp)
    ? tp.map(pluginType).filter((t): t is string => Boolean(t))
    : undefined;

const register = (
  entries: readonly Entry[],
  overrides: ReadonlyMap<string, string>,
  cfg?: MigrationSchemaConfig
) => {
  const elements = new Map<string, ElementRule>();
  const elementProperties: PropertyRule[] = [];
  const textProperties: PropertyRule[] = [];
  const recordSets = new Map<string, RecordSetRule>();
  const modelBindings = new Map<string, ModelBinding>();
  const byFamily = new Map<string, ModelBinding>();
  let seq = 0;

  const addProp = (
    owner: string,
    pl: PropertyRule['placement'],
    key: PropertyRule['key'],
    value: PropertyValue,
    target: unknown,
    role?: unknown,
    unique?: unknown
  ) => {
    seq += 1;
    const id = `${owner}:${pl}:${typeof key === 'string' ? key : key.prefix}:${seq}`;
    (pl === 'text' ? textProperties : elementProperties).push({
      id,
      key,
      owner,
      placement: pl,
      ...(role === 'metadata' || role === 'content' ? { role } : {}),
      target,
      ...(unique === true ? { unique: true } : {}),
      value,
    });
    return id;
  };

  const regProps = (
    owner: string,
    specs: readonly BIProp[],
    tgt: (s: BIProp) => unknown
  ) =>
    specs.map((s) =>
      addProp(
        owner,
        s.placement,
        s.key,
        {
          ...(s.default !== undefined ? { default: s.default } : {}),
          kind: s.kind,
          omitDefault: s.omitDefault,
          required: s.required,
          ...(s.validate ? { validate: s.validate } : {}),
          ...(s.values ? { values: s.values } : {}),
        },
        tgt(s),
        s.role,
        s.unique
      )
    );

  const biTarget = (p: BIProp, tTypes?: readonly string[]) =>
    p.placement !== 'element'
      ? null
      : tTypes
        ? { kind: 'types', types: tTypes }
        : p.targetTypes === 'all-blocks'
          ? { group: 'block', kind: 'group' }
          : p.targetTypes === 'all-elements'
            ? { kind: 'all' }
            : Array.isArray(p.targetTypes)
              ? { kind: 'types', types: p.targetTypes }
              : null;

  const regBI = (
    name: string,
    meta: BIPlugin,
    ovType?: string,
    tTypes?: readonly string[]
  ) => {
    const rt = ovType ?? meta.element?.type;
    const ids: string[] = [];
    if (meta.element && rt) {
      const e = meta.element;
      elements.set(rt, {
        behavior: {
          ...(e.contentMarks === false ? { contentMarks: false } : {}),
          inline: e.inline === true,
          object: e.object === true,
          void: e.void === true,
          voidKind: e.voidKind ?? null,
        },
        content: e.content ?? textContent(false),
        contentRoots: e.contentRoots ?? {},
        groups: new Set(e.groups ?? ['element']),
        type: rt,
      });
      ids.push(
        ...regProps(rt, e.properties ?? [], () => ({ kind: 'type', type: rt }))
      );
    }
    if (meta.properties) {
      ids.push(
        ...regProps(meta.family, meta.properties, (p) => biTarget(p, tTypes))
      );
    }
    byFamily.set(meta.family, {
      ...(meta.element ? { elementType: rt } : {}),
      family: meta.family,
      name,
      propertyIds: ids,
      ...(meta.propertyKey ? { propertyKey: meta.propertyKey } : {}),
    });
  };

  if (!entries.some((e) => e.key === 'paragraph')) {
    regBI('paragraph', BUILTINS.paragraph);
  }
  const isBI = (e: Entry) =>
    Object.hasOwn(BUILTINS, e.key) && (e.isBuiltIn || !e.hasExplicit);
  const present = new Set(entries.map((e) => e.key));
  const bis = entries.filter(isBI);
  for (const e of bis) {
    for (const dep of BUILTINS[e.key].autoDependencies ?? []) {
      if (!present.has(dep) && BUILTINS[dep]) {
        present.add(dep);
        regBI(dep, BUILTINS[dep]);
      }
    }
  }
  for (const e of bis) {
    const meta = BUILTINS[e.key];
    regBI(
      e.key,
      meta,
      overrides.get(e.key) ?? e.nodeType ?? meta.element?.type,
      normTargets(e.options.targetPlugins)
    );
  }

  const byKey = new Map(entries.map((e) => [e.key, e] as const));
  const resType = (ref: unknown, fb: boolean): string | undefined => {
    const k = refKey(ref);
    if (!k) return fb ? pluginType(ref) : undefined;
    return (
      overrides.get(k) ??
      byKey.get(k)?.nodeType ??
      BUILTINS[k]?.element?.type ??
      (fb ? pluginType(ref) : undefined) ??
      k
    );
  };
  const resTarget = (spec: unknown) =>
    lowerTarget(spec, (r) => resType(r, true));

  const regDecl = (
    list: ReadonlyArray<readonly [string, unknown]>,
    owner: string,
    ids?: string[],
    type?: string
  ) => {
    for (const [name, raw] of list) {
      const rule = type ? { value: raw } : raw;
      if (!isPlainRecord(rule)) continue;
      const pl = rule.placement === 'text' ? 'text' : 'element';
      const key = keySpec(rule.key, name);
      if (pl === 'element' && key === 'id') {
        throw new Error(
          `${ids ? `Plugin "${owner}"` : 'Application schema'} cannot declare reserved key "id" as an element property.`
        );
      }
      const target = type
        ? { kind: 'type', type }
        : resTarget(rule.target ?? null);
      const id = addProp(
        owner,
        pl,
        key,
        parseProp(rule.value ?? rule),
        target,
        rule.role,
        rule.unique
      );
      ids?.push(id);
    }
  };

  const blocks = [...elements.values()]
    .filter((e) => !e.behavior.inline)
    .map((e) => e.type);
  const resFalse = (r: unknown) => resType(r, false);

  for (const entry of entries) {
    if (isBI(entry)) continue;
    const ids: string[] = [];
    let elType: string | undefined;
    let regAny = false;
    const ctx = entry.rawSchemas.some((s) => typeof s === 'function')
      ? {
          name: entry.key,
          options: entry.options,
          plugins: {
            blockContent: (opts?: Readonly<Dict>) => ({
              ...opts,
              allowed: { kind: 'openBlocks' },
            }),
            elementType: resFalse,
            has: (r: unknown) =>
              Boolean(refKey(r) && byKey.has(refKey(r) ?? '')),
            options: (r: unknown) => byKey.get(refKey(r) ?? '')?.options,
            targetType: resFalse,
            type: resFalse,
            types: (...refs: readonly unknown[]) =>
              refs.map(resFalse).filter((t): t is string => Boolean(t)),
          },
          targetElementTypes: normTargets(entry.options.targetPlugins) ?? [],
        }
      : undefined;

    for (const item of entry.rawSchemas) {
      const fn = asFn(item);
      const raw = asRec(fn ? fn(ctx) : item);
      if (!raw) continue;
      let it: string | undefined;
      const el = asRec(raw.element);
      if (el) {
        const rt = ne(el.type);
        it =
          (rt === undefined || rt === entry.nodeType
            ? overrides.get(entry.key)
            : undefined) ??
          rt ??
          entry.nodeType ??
          entry.key;
        elType ??= it;
        regAny = true;
        const vk: 'block' | 'inline' | null =
          el.void === 'inline' || el.void === 'block'
            ? el.void
            : el.void === true
              ? el.inline === true
                ? 'inline'
                : 'block'
              : null;
        const inline = el.inline === true || vk === 'inline';
        const groups = new Set<string>([
          'element',
          inline ? 'inline' : 'block',
        ]);
        if (typeof el.group === 'string') {
          for (const g of el.group.split(/\s+/)) if (g) groups.add(g);
        }
        if (Array.isArray(el.groups)) {
          for (const g of el.groups) if (typeof g === 'string') groups.add(g);
        }
        const contentRoots: Record<
          string,
          Readonly<{ content: ContentRule; ownership: string }>
        > = {};
        for (const [slot, cr] of Object.entries(asRec(el.contentRoots) ?? {})) {
          if (isPlainRecord(cr)) {
            contentRoots[slot] = {
              content: parseContent(cr.content, blocks),
              ownership:
                typeof cr.ownership === 'string' ? cr.ownership : 'exclusive',
            };
          }
        }
        elements.set(it, {
          behavior: {
            ...(el.contentMarks === false ? { contentMarks: false } : {}),
            inline,
            object: el.object === true,
            void: vk !== null,
            voidKind: vk,
          },
          content: el.content
            ? parseContent(el.content, blocks)
            : textContent(vk === null),
          contentRoots,
          groups,
          type: it,
        });
        const ep = asRec(el.properties);
        if (ep) regDecl(Object.entries(ep), entry.key, ids, it);
      }
      for (const cr of Array.isArray(raw.contentRoots)
        ? raw.contentRoots
        : []) {
        if (!isPlainRecord(cr)) continue;
        const slot = typeof cr.slot === 'string' ? cr.slot : entry.key;
        const tt = ne(asRec(cr.target)?.type) ?? it ?? elType;
        const tel = tt ? elements.get(tt) : undefined;
        if (tel && tt) {
          elements.set(tt, {
            ...tel,
            contentRoots: {
              ...tel.contentRoots,
              [slot]: {
                content: parseContent(cr.content, blocks),
                ownership:
                  typeof cr.ownership === 'string' ? cr.ownership : 'exclusive',
              },
            },
          });
        }
      }
      if (raw.mark !== undefined) {
        const m = asRec(raw.mark);
        const w = Boolean(m && Object.hasOwn(m, 'property'));
        ids.push(
          addProp(
            entry.key,
            'text',
            keySpec(w ? m?.key : undefined, entry.key),
            parseProp(w ? m?.property : raw.mark),
            w ? resTarget(m?.target ?? null) : null,
            w ? m?.role : undefined
          )
        );
      }
      const rp = asRec(raw.properties);
      if (rp) regDecl(Object.entries(rp), entry.key, ids);
      for (const [name, v] of Object.entries(asRec(raw.records) ?? {})) {
        const nb = asRec(asRec(v)?.namedBy);
        const set = nb && typeof nb.set === 'string' ? nb.set : undefined;
        const names = nb ? asFn(nb.names) : undefined;
        recordSets.set(
          name,
          set && names
            ? {
                namedBy: {
                  names: names as (r: Dict) => readonly string[],
                  set,
                },
              }
            : {}
        );
      }
    }
    if (!regAny && entry.nodeType) {
      elType = entry.nodeType;
      elements.set(elType, {
        behavior: { inline: false, object: false, void: false, voidKind: null },
        content: textContent(true),
        contentRoots: {},
        groups: new Set(['block', 'element']),
        type: elType,
      });
    }
    if (entry.hasExplicit) byFamily.delete(entry.key);
    if (entry.key) {
      modelBindings.set(`custom:${entry.key}`, {
        ...(elType ? { elementType: elType } : {}),
        family: `custom:${entry.key}`,
        name: entry.key,
        propertyIds: ids,
      });
    }
  }
  for (const [f, b] of byFamily) modelBindings.set(f, b);
  if (cfg?.properties) {
    const pairs = Array.isArray(cfg.properties)
      ? cfg.properties.map((v, i) => [String(i), v] as const)
      : Object.entries(cfg.properties);
    regDecl(pairs, 'schema');
  }
  return {
    elementProperties,
    elements,
    modelBindings,
    recordSets,
    textProperties,
  };
};

export const schemaFingerprint = (opts: {
  readonly compiledPlugins?: CompiledPlugins;
  readonly elementTypes?: readonly string[];
  readonly plugins?: readonly unknown[];
  readonly schemaConfig?: Readonly<{
    fingerprint?: string;
    id?: string;
    root?: unknown;
    unknown?: 'preserve' | 'reject';
    version?: number;
  }>;
}): string => {
  const { compiledPlugins, elementTypes, plugins, schemaConfig } = opts;
  if (plugins?.length) {
    try {
      const c = compiledPlugins ?? compilePlugins(plugins as readonly Plugin[]);
      const col = collectSchemaContributions(
        c.getFacet(schemaFacet),
        schemaConfig,
        c.pluginKeys,
        c.pluginOptions
      );
      const fp = compileSchema(
        col.defs,
        col.schemaConfig,
        col.aliases
      ).identity().fingerprint;
      if (fp !== undefined) return fp;
    } catch {
      // Static fallback when plugin schemas cannot be fully compiled.
    }
  }
  const seen = new Set<string>();
  const types: string[] = [];
  const visit = (item: unknown): void => {
    if (!item) return;
    if (Array.isArray(item)) {
      for (const c of item) visit(c);
      return;
    }
    if (typeof item !== 'object') return;
    const r = item as Dict;
    const h = asRec(r.handle) ?? r;
    const s = asRec(h.spec) ?? h;
    const key = ne(s.key) ?? '';
    if (key) {
      if (seen.has(key)) return;
      seen.add(key);
    }
    if (Array.isArray(s.dependencies)) for (const d of s.dependencies) visit(d);
    const el = asRec(asRec(s.schema)?.element);
    const node = asRec(s.node);
    if (!node && !el) return;
    const t = ne(el?.type) ?? ne(node?.type) ?? key;
    if (t) types.push(t);
  };
  if (!elementTypes) visit(plugins);
  return computeSchemaFingerprint(elementTypes ?? types, schemaConfig);
};

const DEFAULT_KEYS =
  'paragraph heading blockquote codeBlock link horizontalRule callout columnGroup column date details detailsSummary footnote footnoteDefinition image video audio file mediaEmbed mention table tableRow tableCell toc equation inlineEquation script indent list textAlign lineHeight color backgroundColor fontFamily fontSize bold italic underline strikethrough code highlight kbd'.split(
    ' '
  );
let cachedDefaults: readonly Plugin[] | undefined;
export const defaultPlugins = (): readonly Plugin[] =>
  (cachedDefaults ??= DEFAULT_KEYS.map((key) =>
    defineBuiltinPlugin({ build: () => [], key })
  ));

export const compileMigrationSchema = (
  plugins: readonly unknown[] | undefined,
  cfg?: MigrationSchemaConfig
): MigrationSchema => {
  const unknownPolicy: 'preserve' | 'reject' =
    cfg?.unknown === 'reject' ? 'reject' : 'preserve';
  const compiledPlugins = plugins?.length
    ? compilePlugins(plugins as readonly Plugin[])
    : EMPTY_COMPILED_PLUGINS;
  const overrides = new Map<string, string>();
  for (const raw of Array.isArray(cfg?.overrides) ? cfg.overrides : []) {
    if (!isPlainRecord(raw) || raw.kind !== 'override') continue;
    const args = Array.isArray(raw.args) ? raw.args : [];
    const tk = refKey(args[0]);
    const t = ne(asRec(asRec(args[1])?.element)?.type);
    if (tk && t) overrides.set(tk, t);
  }
  const entries: Entry[] = [];
  for (const key of compiledPlugins.pluginOrder) {
    const def = compiledPlugins.pluginDefs?.get(key) as DefLike | undefined;
    const options: Dict = { ...compiledPlugins.pluginOptions.get(key) };
    const rawSchemas: unknown[] = [];
    let nodeType = ne(options.type);
    if (def?.spec?.build) {
      collectFacets(def.spec.build({ options }), rawSchemas, (t) => {
        nodeType ??= t;
      });
    }
    entries.push({
      hasExplicit: rawSchemas.length > 0,
      isBuiltIn: Boolean(def && BUILTIN_PLUGIN in def),
      key,
      nodeType,
      options,
      rawSchemas,
    });
  }
  if (plugins?.length) {
    const bare: unknown[] = [];
    let nt: string | undefined;
    collectFacets(plugins, bare, (t) => {
      nt ??= t;
    });
    if (bare.length) {
      entries.push({
        hasExplicit: true,
        isBuiltIn: false,
        key: '',
        nodeType: nt,
        options: {},
        rawSchemas: bare,
      });
    }
  }
  const reg = register(entries, overrides, cfg);
  const { id, root, unknown, version } = cfg ?? {};
  const fp =
    cfg?.fingerprint ??
    schemaFingerprint({
      compiledPlugins,
      elementTypes: [...reg.elements.keys()],
      plugins,
      schemaConfig: cfg
        ? {
            ...(id !== undefined ? { id } : {}),
            ...(root !== undefined ? { root } : {}),
            ...(unknown !== undefined ? { unknown } : {}),
            ...(version !== undefined ? { version } : {}),
          }
        : undefined,
    });
  const schemaIdentity: SchemaIdentity =
    cfg?.id && typeof cfg.version === 'number'
      ? Object.freeze({
          fingerprint: fp,
          id: cfg.id,
          kind: 'named' as const,
          version: cfg.version,
        })
      : Object.freeze({ fingerprint: fp, kind: 'derived' as const });
  return createSchemaRuntime(
    { ...reg, schemaConfig: cfg, schemaIdentity, unknownPolicy },
    compiledPlugins.pluginKeys.has('authored'),
    reg.modelBindings
  );
};
