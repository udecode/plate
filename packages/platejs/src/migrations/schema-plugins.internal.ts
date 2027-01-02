import {
  type CompiledPlugins,
  compilePlugins,
  definePlugin,
  type EditorSchema,
  type NodeSchema,
  type Plugin,
  type PropertySchema,
  schemaFacet,
} from '../core';
import { fnv1a64Hex, type SchemaIdentity } from './detached.internal';
import { isPlainRecord } from './envelope.internal';
import {
  type BIPlugin,
  type BIProp,
  BUILTINS,
  type ContentRule,
  type ElementRule,
  type MigrationSchema,
  type MigrationSchemaConfig,
  type ModelBinding,
  type PropertyRule,
  type PropertyValue,
  type RecordSetRule,
  textContent,
} from './schema-builtins.internal';
import { createSchemaRuntime } from './schema-fit.internal';

export {
  BOARD_SHAPES_SLOT,
  BOARD_STROKE_REACH,
  type BoardPlace,
  type BoardStyleSize,
  collectAncestorTypes,
  type MigrationSchema,
  type MigrationSchemaConfig,
  parseLegacyDateValue,
  type PropertyRule,
} from './schema-builtins.internal';

type Dict = Record<string, unknown>;

const ne = (v: unknown): string | undefined =>
  typeof v === 'string' && v ? v : undefined;
const asRec = (v: unknown): Dict | undefined =>
  isPlainRecord(v) ? v : undefined;
const asFn = (v: unknown) =>
  typeof v === 'function' ? (v as (...a: unknown[]) => unknown) : undefined;

const refKey = (ref: unknown): string | undefined => {
  if (typeof ref === 'string') return ref || undefined;
  if (!ref || typeof ref !== 'object') return undefined;
  const r = ref as Record<PropertyKey, unknown>;
  return ne(r.key) ?? (typeof r.base === 'object' ? refKey(r.base) : undefined);
};

const pluginType = (item: unknown): string | undefined => {
  if (typeof item === 'string') return item;
  if (!item || typeof item !== 'object') return undefined;
  const k = refKey(item);
  if (k && Object.hasOwn(BUILTINS, k)) return BUILTINS[k].element?.type ?? k;
  return k;
};

const normTargets = (tp: unknown): readonly string[] | undefined =>
  Array.isArray(tp)
    ? tp.map(pluginType).filter((t): t is string => Boolean(t))
    : undefined;

const parseContentExpr = (
  expr: string | undefined,
  blocks: readonly string[]
): ContentRule => {
  if (expr === undefined) return textContent(true);
  const tokens: readonly string[] =
    expr.match(/[A-Za-z_][A-Za-z0-9_-]*/g) ?? [];
  const allowsText = tokens.includes('text');
  const allowsBlock = tokens.includes('block');
  const types = new Set<string>();
  if (allowsBlock) {
    for (const b of blocks) types.add(b);
  }
  for (const tok of tokens) {
    if (tok !== 'text' && tok !== 'inline' && tok !== 'block') types.add(tok);
  }
  const min = expr.includes('+') ? 1 : 0;
  const first = [...types][0];
  return {
    allowedElementTypes: [...types],
    allowsText,
    allowsUnknownElements: allowsBlock,
    default: allowsText ? 'text' : first ? { type: first } : null,
    max: null,
    min,
  };
};

const propSchemaToValue = (prop: PropertySchema): PropertyValue => ({
  kind: prop.kind ?? 'json',
  omitDefault: false,
  required: Boolean(prop.required),
  ...(prop.validate ? { validate: prop.validate } : {}),
  ...(prop.values ? { values: prop.values } : {}),
});

const register = (
  compiledPlugins: CompiledPlugins,
  editorSchema: EditorSchema,
  overrides: ReadonlyMap<string, string>,
  cfg?: MigrationSchemaConfig
) => {
  const elements = new Map<string, ElementRule>();
  const elementProperties: PropertyRule[] = [];
  const textProperties: PropertyRule[] = [];
  const recordSets = new Map<string, RecordSetRule>();
  const modelBindings = new Map<string, ModelBinding>();
  const byFamily = new Map<string, ModelBinding>();
  /** The ids of each built-in family, by the names of the properties that it puts on the elements of others. */
  const sharedIds = new Map<string, string[]>();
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
    for (const { key, placement } of meta.properties ?? []) {
      if (placement === 'element' && typeof key === 'string') {
        sharedIds.set(key, ids);
      }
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

  const pluginKeys = [...compiledPlugins.keys];
  if (!compiledPlugins.keys.has('paragraph')) {
    regBI('paragraph', BUILTINS.paragraph);
  }
  const present = new Set(pluginKeys);
  for (const key of pluginKeys) {
    if (!Object.hasOwn(BUILTINS, key)) continue;
    for (const dep of BUILTINS[key].autoDependencies ?? []) {
      if (!present.has(dep) && BUILTINS[dep]) {
        present.add(dep);
        regBI(dep, BUILTINS[dep]);
      }
    }
  }
  for (const key of pluginKeys) {
    if (!Object.hasOwn(BUILTINS, key)) continue;
    const meta = BUILTINS[key];
    const opts = (compiledPlugins.options.get(key) ?? {}) as Dict;
    const optType = ne(opts.type);
    regBI(
      key,
      meta,
      overrides.get(key) ?? optType ?? meta.element?.type,
      normTargets(opts.targetPlugins)
    );
  }

  const blocks = [...elements.values()]
    .filter((e) => !e.behavior.inline)
    .map((e) => e.type);

  const registerNodeSchema = (type: string, nodeSpec: NodeSchema) => {
    const owner = nodeSpec.pluginKey ?? type;
    const resolvedType = overrides.get(owner) ?? type;
    const existing = elements.get(resolvedType);
    const inline = nodeSpec.inline === true;
    const isVoid = nodeSpec.void === true;
    const groups = new Set<string>([
      'element',
      inline ? 'inline' : 'block',
      ...(nodeSpec.group ? nodeSpec.group.split(/\s+/).filter(Boolean) : []),
    ]);
    if (!existing || !Object.hasOwn(BUILTINS, owner)) {
      elements.set(resolvedType, {
        behavior: {
          ...(nodeSpec.marks && nodeSpec.marks.length === 0
            ? { contentMarks: false }
            : {}),
          inline,
          object: false,
          void: isVoid,
          voidKind: isVoid ? (inline ? 'inline' : 'block') : null,
        },
        content: isVoid
          ? textContent(false)
          : parseContentExpr(nodeSpec.content, blocks),
        contentRoots: existing?.contentRoots ?? {},
        groups,
        type: resolvedType,
      });
    }
    const ids: string[] = [];
    for (const [propKey, propSpec] of Object.entries(
      nodeSpec.properties ?? {}
    )) {
      if (propKey === 'id') {
        throw new Error(
          `Plugin "${owner}" cannot declare reserved key "id" as an element property.`
        );
      }

      ids.push(
        addProp(owner, 'element', propKey, propSchemaToValue(propSpec), {
          kind: 'type',
          type: resolvedType,
        })
      );
    }
    if (!Object.hasOwn(BUILTINS, owner)) {
      modelBindings.set(`custom:${owner}`, {
        elementType: resolvedType,
        family: `custom:${owner}`,
        name: owner,
        propertyIds: ids,
      });
    }
  };

  for (const [type, nodeSpec] of editorSchema.nodes) {
    registerNodeSchema(type, nodeSpec);
  }
  for (const [markKey, markSpec] of editorSchema.marks) {
    if (Object.hasOwn(BUILTINS, markKey)) continue;
    addProp(markKey, 'text', markKey, propSchemaToValue(markSpec), null);
  }
  const builtInTypes = new Set(
    [...byFamily.values()].map((b) => b.elementType)
  );
  for (const [propKey, specs] of editorSchema.properties) {
    if (propKey === 'id') {
      throw new Error(
        'Application schema cannot declare reserved key "id" as an element property.'
      );
    }

    for (const spec of specs) {
      const id = addProp(
        'schema',
        'element',
        propKey,
        propSchemaToValue(spec),
        spec.targets ? { kind: 'types', types: spec.targets } : null
      );
      // A built-in plugin declares its properties here once more, and the last rule for a property is the one that counts.
      if (!spec.targets || spec.targets.some((t) => builtInTypes.has(t))) {
        sharedIds.get(propKey)?.push(id);
      }
    }
  }
  for (const rec of editorSchema.records) {
    for (const name of rec.names ?? []) {
      recordSets.set(name, {});
    }
  }

  for (const [f, b] of byFamily) modelBindings.set(f, b);

  if (cfg?.properties) {
    const pairs = Array.isArray(cfg.properties)
      ? cfg.properties.map((v, i) => [String(i), v] as const)
      : Object.entries(cfg.properties);
    for (const [name, raw] of pairs) {
      if (!isPlainRecord(raw)) continue;
      const pl = raw.placement === 'text' ? 'text' : 'element';
      const key =
        typeof raw.key === 'string'
          ? raw.key
          : isPlainRecord(raw.key) && typeof raw.key.prefix === 'string'
            ? { kind: 'prefix' as const, prefix: raw.key.prefix }
            : name;
      if (pl === 'element' && key === 'id') {
        throw new Error(
          'Application schema cannot declare reserved key "id" as an element property.'
        );
      }

      const val = asRec(raw.value) ?? raw;
      const validate = asFn(val.validate) as
        | ((v: unknown) => boolean)
        | undefined;
      addProp(
        'schema',
        pl,
        key,
        {
          ...(Object.hasOwn(val, 'default') ? { default: val.default } : {}),
          kind: typeof val.kind === 'string' ? val.kind : 'json',
          omitDefault: Boolean(val.omitDefault),
          required: Boolean(val.required),
          ...(validate ? { validate } : {}),
          ...(Array.isArray(val.values) ? { values: val.values } : {}),
        },
        raw.target ?? null,
        raw.role,
        raw.unique
      );
    }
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
  const compiled =
    compiledPlugins ??
    (plugins ? compilePlugins(plugins as readonly Plugin[]) : undefined);
  const schema = compiled?.getFacet(schemaFacet);
  let types: string[];
  if (elementTypes) {
    types = [...new Set(elementTypes)].sort();
  } else {
    const collected = new Set<string>(schema?.nodes.keys());
    if (compiled) {
      for (const key of compiled.keys) {
        if (Object.hasOwn(BUILTINS, key)) {
          const el = BUILTINS[key].element?.type;
          if (el) collected.add(el);
        }
      }
    }
    types = [...collected].sort();
  }
  const specs = types.map((t) => {
    const s = schema?.nodes.get(t);
    return s
      ? [
          t,
          s.group ?? (s.inline ? 'inline' : 'block'),
          s.content ?? '',
          s.void ? 1 : 0,
          s.inline ? 1 : 0,
        ]
      : [t];
  });
  const { id, root, unknown, version } = schemaConfig ?? {};
  const payload = JSON.stringify({ id, root, specs, unknown, version });
  return `fnv1a64:${fnv1a64Hex(payload)}`;
};

const DEFAULT_KEYS =
  'paragraph heading blockquote codeBlock link horizontalRule callout columnGroup column date details detailsSummary footnote footnoteDefinition image video audio file mediaEmbed mention table tableRow tableCell toc equation inlineEquation script indent list textAlign lineHeight color backgroundColor fontFamily fontSize bold italic underline strikethrough code highlight kbd'.split(
    ' '
  );

let cachedDefaults: readonly Plugin[] | undefined;
export const defaultPlugins = (): readonly Plugin[] =>
  (cachedDefaults ??= DEFAULT_KEYS.map((key) =>
    definePlugin({ build: () => [], key })
  ));

export const compileMigrationSchema = (
  plugins: readonly unknown[] | undefined,
  cfg?: MigrationSchemaConfig
): MigrationSchema => {
  const unknownPolicy: 'preserve' | 'reject' =
    cfg?.unknown === 'reject' ? 'reject' : 'preserve';
  const compiledPlugins = compilePlugins((plugins ?? []) as readonly Plugin[]);
  const editorSchema = compiledPlugins.getFacet(schemaFacet);
  const overrides = new Map<string, string>();
  for (const raw of Array.isArray(cfg?.overrides) ? cfg.overrides : []) {
    if (!isPlainRecord(raw) || raw.kind !== 'override') continue;
    const args = Array.isArray(raw.args) ? raw.args : [];
    const tk = refKey(args[0]);
    const t = ne(asRec(asRec(args[1])?.element)?.type);
    if (tk && t) overrides.set(tk, t);
  }
  const reg = register(compiledPlugins, editorSchema, overrides, cfg);
  const fp =
    cfg?.fingerprint ??
    schemaFingerprint({
      compiledPlugins,
      elementTypes: [...reg.elements.keys()],
      schemaConfig: cfg,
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
    compiledPlugins.keys.has('authored'),
    reg.modelBindings
  );
};
