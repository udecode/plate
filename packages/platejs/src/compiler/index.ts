import {
  type CompiledPlugins,
  compilePlugins,
  compileSchema,
  createEditor,
  type Descendant,
  type DocumentValue,
  type Editor,
  type EditorJsonValue,
  isElementNode,
  isPlugin,
  isTextNode,
  type NodeSchema,
  type Plugin,
  schemaFacet,
} from '../core';
import { parseContentExpression } from '../core/content-expression';
import { EditorSchemaValidationError } from '../core/schema';
import {
  computeSchemaPropertyId,
  type EditorSchemaContractIdentity,
  type SchemaPropertyKey,
  type SchemaTarget,
} from '../core/schema-targets';
import { collectSchemaContributions } from '../core/validate';

export {
  computeSchemaPropertyId,
  type EditorSchemaContractIdentity,
  type SchemaPropertyKey,
  type SchemaTarget,
} from '../core/schema-targets';

/** Compact intermediate representation summarizing a compiled document's structure. */
export interface CompiledDocumentIR {
  readonly blockCount: number;
  readonly elementTypes: readonly string[];
  readonly textLength: number;
  readonly version: 1;
}

/** Compiles a document value or node list into a summary intermediate representation. */
export function compileDocumentIR(
  source: DocumentValue | readonly Descendant[]
): CompiledDocumentIR {
  const children = Array.isArray(source)
    ? source
    : (source as DocumentValue).children;
  const types = new Set<string>();
  let textLength = 0;

  const walk = (nodes: readonly Descendant[]) => {
    for (const n of nodes) {
      if (isTextNode(n)) {
        textLength += n.text.length;
      } else if (isElementNode(n)) {
        types.add(n.type);
        walk(n.children);
      }
    }
  };
  walk(children);

  return {
    blockCount: children.length,
    elementTypes: [...types].sort(),
    textLength,
    version: 1,
  };
}

// Constrained compiler type projections for `plate generate` materialization

type UnionToIntersection<U> = (U extends any ? (k: U) => void : never) extends (
  k: infer I
) => void
  ? I
  : never;

type PropertyDescriptorValue<D> = D extends {
  readonly kind: 'set';
  readonly item: infer I;
}
  ? ReadonlyArray<PropertyDescriptorValue<I>>
  : D extends { readonly __valueType?: infer V }
    ? [V] extends [never]
      ? EditorJsonValue
      : unknown extends V
        ? D extends { readonly kind: 'json' }
          ? EditorJsonValue
          : V
        : V
    : D extends { readonly kind: 'string' }
      ? string
      : D extends { readonly kind: 'number' }
        ? number
        : D extends { readonly kind: 'boolean' }
          ? boolean
          : D extends {
                readonly kind: 'enum';
                readonly values: ReadonlyArray<infer E>;
              }
            ? E
            : D extends { readonly kind: 'json' }
              ? EditorJsonValue
              : unknown;

type UnwrapPluginConfig<P> = P extends { readonly handle: infer H }
  ? UnwrapPluginConfig<H>
  : P extends { readonly __pluginConfig?: infer C }
    ? NonNullable<C>
    : never;

type CollectPluginConfigs<
  TPlugins,
  TDepth extends readonly unknown[] = [],
> = TDepth['length'] extends 6
  ? never
  : TPlugins extends ReadonlyArray<infer P>
    ? UnwrapPluginConfig<P> extends infer C
      ?
          | C
          | (C extends { readonly dependencies?: readonly unknown[] }
              ? CollectPluginConfigs<
                  NonNullable<C['dependencies']>,
                  [...TDepth, 1]
                >
              : never)
          | (C extends { readonly requires?: readonly unknown[] }
              ? CollectPluginConfigs<NonNullable<C['requires']>, [...TDepth, 1]>
              : never)
      : never
    : never;

type PluginConfigName<C> = C extends { readonly name: infer N extends string }
  ? N
  : C extends { readonly key: infer K extends string }
    ? K
    : never;

type PluginConfigElementType<C> = C extends {
  readonly schema: { readonly element: infer E };
}
  ? E extends { readonly type: infer T extends string }
    ? T
    : PluginConfigName<C>
  : never;

type PropertyEntryRecord<TProps, TPlacement extends 'element' | 'text'> =
  TProps extends Readonly<Record<string, unknown>>
    ? {
        [K in keyof TProps & string]: TProps[K] extends {
          readonly placement: TPlacement;
          readonly value: infer V;
        }
          ? {
              readonly key: TProps[K] extends { readonly key: infer PK }
                ? PK
                : K;
              readonly target: TProps[K] extends { readonly target: infer TT }
                ? TT
                : null;
              readonly value: PropertyDescriptorValue<V>;
            }
          : never;
      }[keyof TProps & string]
    : never;

type ElementOwnPropertyEntries<C> = C extends {
  readonly schema: {
    readonly element: {
      readonly properties: infer P extends Readonly<Record<string, unknown>>;
    };
  };
}
  ? {
      [K in keyof P & string]: {
        readonly key: K;
        readonly target: Readonly<{
          kind: 'type';
          type: PluginConfigElementType<C>;
        }>;
        readonly value: PropertyDescriptorValue<P[K]>;
      };
    }[keyof P & string]
  : never;

type PluginMarkPropertyEntries<C> = C extends {
  readonly schema: { readonly mark: infer M };
}
  ? {
      readonly key: PluginConfigName<C>;
      readonly target: null;
      readonly value: PropertyDescriptorValue<M>;
    }
  : never;

type PluginSchemaPropertyEntries<
  C,
  TPlacement extends 'element' | 'text',
> = C extends {
  readonly schema: {
    readonly properties: infer P extends Readonly<Record<string, unknown>>;
  };
}
  ? PropertyEntryRecord<P, TPlacement>
  : never;

type OwnedElementEntries<C> =
  | ElementOwnPropertyEntries<C>
  | PluginSchemaPropertyEntries<C, 'element'>;

type OwnedTextEntries<C> =
  | PluginMarkPropertyEntries<C>
  | PluginSchemaPropertyEntries<C, 'text'>;

type TargetMatchesType<TTarget, TType extends string> = TTarget extends null
  ? true
  : TTarget extends undefined
    ? true
    : TTarget extends { readonly kind: 'type'; readonly type: infer T }
      ? TType extends T
        ? true
        : false
      : TTarget extends {
            readonly kind: 'types';
            readonly types: ReadonlyArray<infer T>;
          }
        ? TType extends T
          ? true
          : false
        : TTarget extends {
              readonly kind: 'and';
              readonly targets: ReadonlyArray<infer Child>;
            }
          ? false extends TargetMatchesType<Child, TType>
            ? false
            : true
          : true;

type FilterEntriesForType<TEntries, TType extends string> = TEntries extends {
  readonly target: infer TT;
}
  ? TargetMatchesType<TT, TType> extends true
    ? TEntries
    : never
  : never;

type EntryValue<E> = E extends { readonly value: infer V } ? V : never;

type ExactEntriesToRecord<TEntries> = [
  Extract<TEntries, { readonly key: string }>,
] extends [never]
  ? Readonly<Record<never, never>>
  : {
      readonly [
        K in Extract<TEntries, { readonly key: string }>['key']
      ]?: EntryValue<Extract<TEntries, { readonly key: K }>>;
    };

type PrefixEntriesToRecord<TEntries> = [
  Extract<TEntries, { readonly key: { readonly prefix: string } }>,
] extends [never]
  ? Readonly<Record<never, never>>
  : {
      readonly [
        P in Extract<
          TEntries,
          { readonly key: { readonly prefix: string } }
        >['key']['prefix']
      ]: EntryValue<
        Extract<TEntries, { readonly key: { readonly prefix: P } }>
      >;
    };

type ApplicationSchemaPropertyTypes<TSchema> = TSchema extends {
  readonly properties: infer TProperties extends Readonly<
    Record<string, unknown>
  >;
}
  ? {
      readonly [TLocalId in keyof TProperties]: TProperties[TLocalId] extends {
        readonly value: infer TDescriptor;
      }
        ? PropertyDescriptorValue<TDescriptor>
        : never;
    }
  : Readonly<Record<never, never>>;

type AllConfigByName<TConfigs, TName extends string> = Extract<
  TConfigs,
  { readonly name: TName } | { readonly key: TName }
>;

type CollapseRecord<T> = [T] extends [never]
  ? Readonly<Record<never, never>>
  : T;

/** Derived map of typed element, text, and application schema properties for plugins. */
export type EditorPropertyTypes<
  TPlugins extends readonly unknown[] = readonly unknown[],
  TSchema = undefined,
> =
  CollectPluginConfigs<TPlugins> extends infer TConfigs
    ? Readonly<{
        application: ApplicationSchemaPropertyTypes<TSchema>;
        elementPrefixes: {
          readonly [
            TType in PluginConfigElementType<TConfigs>
          ]: PrefixEntriesToRecord<
            FilterEntriesForType<OwnedElementEntries<TConfigs>, TType>
          >;
        };
        elements: {
          readonly [TName in PluginConfigName<TConfigs>]: CollapseRecord<
            ExactEntriesToRecord<
              | ElementOwnPropertyEntries<AllConfigByName<TConfigs, TName>>
              | FilterEntriesForType<
                  OwnedElementEntries<TConfigs>,
                  PluginConfigElementType<AllConfigByName<TConfigs, TName>>
                >
            >
          >;
        };
        ownerPrefixes: {
          readonly [TName in PluginConfigName<TConfigs>]: PrefixEntriesToRecord<
            OwnedElementEntries<AllConfigByName<TConfigs, TName>>
          >;
        };
        owners: {
          readonly [TName in PluginConfigName<TConfigs>]: ExactEntriesToRecord<
            OwnedElementEntries<AllConfigByName<TConfigs, TName>>
          >;
        };
        text: ExactEntriesToRecord<OwnedTextEntries<TConfigs>>;
        textByParent: {
          readonly [
            TType in PluginConfigElementType<TConfigs>
          ]: ExactEntriesToRecord<
            FilterEntriesForType<OwnedTextEntries<TConfigs>, TType>
          >;
        };
        textOwnerPrefixes: {
          readonly [TName in PluginConfigName<TConfigs>]: PrefixEntriesToRecord<
            OwnedTextEntries<AllConfigByName<TConfigs, TName>>
          >;
        };
        textOwners: {
          readonly [TName in PluginConfigName<TConfigs>]: ExactEntriesToRecord<
            OwnedTextEntries<AllConfigByName<TConfigs, TName>>
          >;
        };
        textPrefixesByParent: {
          readonly [
            TType in PluginConfigElementType<TConfigs>
          ]: PrefixEntriesToRecord<
            FilterEntriesForType<OwnedTextEntries<TConfigs>, TType>
          >;
        };
      }>
    : never;

// Keep UnionToIntersection referenced only if needed in future extensions.
/** Internal compiler helper alias retaining union-to-intersection type support. */
type _KeepCompilerHelper = UnionToIntersection<never>;
export type { _KeepCompilerHelper as __CompilerInternalKeep };

// Schema Contract types

/** Key-value entry stored in a canonical editor schema contract table. */
export type EditorSchemaContractEntry<TValue> = Readonly<{
  key: string;
  value: TValue;
}>;

/** Compiled content model rules governing allowed children of an element or root. */
export type EditorSchemaContractContentProgram = Readonly<{
  allowedElementTypes: readonly string[];
  allowsText: boolean;
  allowsUnknownElements: boolean;
  defaultPlan:
    | Readonly<{
        kind: 'element';
        properties?: Readonly<Record<string, EditorJsonValue>>;
        type: string;
      }>
    | Readonly<{ kind: 'text' }>
    | null;
  expression?: string;
  max: number | null;
  min: number;
  prefix?: ReadonlyArray<
    Readonly<{
      properties: Readonly<Record<string, EditorJsonValue>>;
      type: string;
    }>
  >;
  remainder?: EditorSchemaContractContentProgram;
}>;

/** Contract description of a named content root owned by an element. */
export type EditorSchemaContractContentRoot = Readonly<{
  content: EditorSchemaContractContentProgram;
  ownership: 'exclusive' | 'inline' | 'shared' | 'unique' | (string & {});
  structure?: 'list' | 'set' | (string & {});
}>;

/** Behavioral flags describing how an element behaves during editing and selection. */
export type EditorSchemaContractElementBehavior = Readonly<{
  atom: boolean;
  contentMarks?: false;
  inline: boolean;
  isolating: boolean;
  markableVoid: boolean;
  object: boolean;
  ownsExit?: true;
  readOnly: boolean;
  selectable: boolean;
  void: boolean;
  voidKind: 'block' | 'inline' | boolean | null;
}>;

/** Canonical schema contract definition for a single element type. */
export type EditorSchemaContractElement = Readonly<{
  behavior: EditorSchemaContractElementBehavior;
  content: EditorSchemaContractContentProgram | null;
  contentRoots: ReadonlyArray<
    readonly [string, EditorSchemaContractContentRoot]
  >;
  construction: Readonly<{
    materializedPropertyIds: readonly string[];
    propertyIds: readonly string[];
  }>;
  groups: readonly string[];
  inline?: boolean;
  properties?: EditorPropertyTypes;
  propertyIds: readonly string[];
  slice: Readonly<{
    endMatter?: boolean;
    plainText?: boolean;
    preserveContext: boolean;
    replaceWhenCovered: boolean;
  }>;
  structure?: Readonly<Record<string, unknown>>;
  type: string;
  void?: boolean;
}>;

/** Canonical schema contract definition for a document root container. */
export type EditorSchemaContractRoot = Readonly<{
  content: EditorSchemaContractContentProgram;
  name: string | null;
}>;

/** Value descriptor specifying type, defaults, and constraints for a schema property. */
export type EditorSchemaContractPropertyDescriptor = Readonly<{
  default?: EditorJsonValue;
  generated?: boolean;
  item?: EditorSchemaContractPropertyDescriptor;
  kind:
    | 'boolean'
    | 'counter'
    | 'enum'
    | 'json'
    | 'number'
    | 'set'
    | 'string'
    | (string & {});
  omitDefault?: boolean;
  required?: boolean;
  validationVersion?: number;
  values?: readonly EditorJsonValue[];
  [key: string]: unknown;
}>;

/** Canonical schema contract definition for an element or text property. */
export type EditorSchemaContractProperty = Readonly<{
  descriptor: EditorSchemaContractPropertyDescriptor;
  exclusiveGroupIds: readonly string[];
  id: string;
  key: SchemaPropertyKey;
  lifecycle: Readonly<{
    unique?: boolean;
    [key: string]: unknown;
  }>;
  owner: string;
  placement: 'element' | 'text';
  role?: 'content' | 'metadata' | (string & {});
  target: SchemaTarget | null;
  [key: string]: unknown;
}>;

/** Canonical serialized contract describing an editor's elements, roots, and properties. */
export type EditorSchemaContract = Readonly<{
  elements: Readonly<{
    byType: readonly EditorSchemaContractElement[];
    groups: ReadonlyArray<EditorSchemaContractEntry<readonly string[]>>;
  }>;
  fingerprint: string;
  formatVersion: number;
  identity: EditorSchemaContractIdentity;
  primaryRoot: EditorSchemaContractRoot;
  properties: Readonly<{
    byId: readonly EditorSchemaContractProperty[];
    textAllowedByParentType: ReadonlyArray<
      readonly [string, readonly string[]]
    >;
  }>;
  roots: readonly EditorSchemaContractRoot[];
  storageRevision?: 1 | 2 | 3 | 4;
  unknown: 'preserve' | 'reject' | Readonly<Record<string, unknown>>;
  version?: 1;
}>;

/** Category classifying a structural change between two editor schema contracts. */
export type EditorSchemaContractChangeKind =
  | 'element-added'
  | 'element-changed'
  | 'element-content-expanded'
  | 'element-content-restricted'
  | 'element-removed'
  | 'element-renamed'
  | 'property-added'
  | 'property-changed'
  | 'property-removed'
  | 'property-renamed'
  | 'property-required'
  | 'root-added'
  | 'root-changed'
  | 'root-content-expanded'
  | 'root-content-restricted'
  | 'root-removed'
  | 'storage-revision-changed'
  | 'unknown-policy-expanded'
  | 'unknown-policy-restricted';

/** Individual difference entry recorded when comparing two editor schema contracts. */
export type EditorSchemaContractChange = Readonly<{
  from?: string;
  impact: 'compatible' | 'migration-required';
  kind: EditorSchemaContractChangeKind;
  path: string;
  to?: string;
}>;

/** Structured diff comparing two editor schema contracts and flagging migration needs. */
export type EditorSchemaContractDiff = Readonly<{
  added?: readonly string[];
  changed?: readonly string[];
  changes: readonly EditorSchemaContractChange[];
  fromFingerprint: string;
  removed?: readonly string[];
  requiresMigration: boolean;
  toFingerprint: string;
}>;

/** Summary binding linking a compiled plugin name to its key and type. */
export type CompiledPluginBinding = Readonly<{
  key?: string;
  name: string;
  type?: string;
}>;

// Deterministic hashing & canonical property ID helpers

/** Checks whether a value is a nominal or configured Plate plugin descriptor. */
export function isNominalPluginDescriptor(value: unknown): boolean {
  if (isPlugin(value)) return true;
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as {
    readonly __configured?: unknown;
    readonly configure?: unknown;
    readonly handle?: unknown;
    readonly key?: unknown;
  };
  if (typeof rec.key === 'string' && typeof rec.configure === 'function') {
    return true;
  }
  if (rec.__configured === true && isNominalPluginDescriptor(rec.handle)) {
    return true;
  }
  return false;
}

// Schema compilation

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function resolveSourceElementType(source: unknown): string {
  if (typeof source === 'string') return source;
  if (!isRecord(source)) return '';
  if (source.__configured === true && isRecord(source.handle)) {
    return resolveSourceElementType(source.handle);
  }
  const spec = isRecord(source.spec) ? source.spec : null;
  const specSchema = spec && isRecord(spec.schema) ? spec.schema : null;
  const specElement =
    specSchema && isRecord(specSchema.element) ? specSchema.element : null;
  if (typeof specElement?.type === 'string') return specElement.type;
  const specNode = spec && isRecord(spec.node) ? spec.node : null;
  if (typeof specNode?.type === 'string') return specNode.type;
  const directNode = isRecord(source.node) ? source.node : null;
  if (typeof directNode?.type === 'string') return directNode.type;
  if (typeof source.type === 'string') return source.type;
  if (typeof source.key === 'string') return source.key;
  if (typeof source.name === 'string') return source.name;
  return '';
}

function normalizeSchemaTarget(raw: unknown): SchemaTarget | null {
  if (!isRecord(raw) || typeof raw.kind !== 'string') return null;
  switch (raw.kind) {
    case 'all': {
      return null;
    }
    case 'type': {
      return typeof raw.type === 'string'
        ? { kind: 'type', type: raw.type }
        : null;
    }
    case 'types': {
      return Array.isArray(raw.types)
        ? {
            kind: 'types',
            types: raw.types.filter((t): t is string => typeof t === 'string'),
          }
        : null;
    }
    case 'group': {
      return typeof raw.group === 'string'
        ? { group: raw.group, kind: 'group' }
        : null;
    }
    case 'root': {
      return {
        kind: 'root',
        root: typeof raw.root === 'string' ? raw.root : 'main',
      };
    }
    case 'parent':
    case 'not': {
      const inner = normalizeSchemaTarget(raw.target ?? raw.inner);
      return inner ? { kind: raw.kind, target: inner } : null;
    }
    case 'and':
    case 'or': {
      const list = Array.isArray(raw.targets)
        ? raw.targets
            .map(normalizeSchemaTarget)
            .filter((t): t is SchemaTarget => t !== null)
        : [];
      return list.length > 0 ? { kind: raw.kind, targets: list } : null;
    }
    default: {
      return null;
    }
  }
}

function canTargetMatchElement(
  target: SchemaTarget | null,
  elementType: string,
  elementGroups: ReadonlySet<string>
): boolean {
  if (!target) return true;
  switch (target.kind) {
    case 'type': {
      return target.type === elementType;
    }
    case 'types': {
      return target.types.includes(elementType);
    }
    case 'group': {
      return elementGroups.has(target.group);
    }
    case 'root':
    case 'parent': {
      return true;
    }
    case 'not': {
      const inner = target.target;
      if (inner.kind === 'type') return inner.type !== elementType;
      if (inner.kind === 'types') return !inner.types.includes(elementType);
      if (inner.kind === 'group') return !elementGroups.has(inner.group);
      return true;
    }
    case 'and': {
      return target.targets.every((child) =>
        canTargetMatchElement(child, elementType, elementGroups)
      );
    }
    case 'or': {
      return target.targets.some((child) =>
        canTargetMatchElement(child, elementType, elementGroups)
      );
    }
    default: {
      return true;
    }
  }
}

function normalizePropertyKey(
  rawKey: unknown,
  fallbackKey: string
): SchemaPropertyKey {
  if (typeof rawKey === 'string' && rawKey.length > 0) return rawKey;
  if (isRecord(rawKey) && typeof rawKey.prefix === 'string') {
    return { kind: 'prefix', prefix: rawKey.prefix };
  }
  return fallbackKey;
}

function normalizePropertyDescriptor(
  raw: unknown
): EditorSchemaContractPropertyDescriptor {
  if (!isRecord(raw)) {
    return { kind: 'json', omitDefault: false, required: false };
  }
  const opts = isRecord(raw.opts) ? raw.opts : null;
  const kind = typeof raw.kind === 'string' ? raw.kind : 'json';
  const defaultValue =
    'default' in raw
      ? raw.default
      : opts && 'default' in opts
        ? opts.default
        : undefined;
  const generated = Boolean(
    raw.generated === true ||
    typeof raw.generate === 'function' ||
    (opts && typeof opts.generate === 'function')
  );
  const omitDefault = Boolean(raw.omitDefault ?? opts?.omitDefault ?? false);
  const required = Boolean(raw.required ?? opts?.required ?? false);
  const validationVersion =
    typeof raw.validationVersion === 'number'
      ? raw.validationVersion
      : typeof opts?.validationVersion === 'number'
        ? opts.validationVersion
        : kind !== 'enum' &&
            (typeof raw.validate === 'function' ||
              typeof opts?.validate === 'function')
          ? 1
          : undefined;
  const item =
    kind === 'set' && raw.item !== undefined
      ? normalizePropertyDescriptor(raw.item)
      : undefined;
  const values = Array.isArray(raw.values) ? [...raw.values] : undefined;

  return {
    ...(defaultValue !== undefined
      ? { default: defaultValue as EditorJsonValue }
      : {}),
    ...(generated ? { generated: true } : {}),
    ...(item ? { item } : {}),
    kind,
    omitDefault,
    required,
    ...(validationVersion !== undefined ? { validationVersion } : {}),
    ...(values ? { values: values as readonly EditorJsonValue[] } : {}),
  };
}

interface ContentCompileEnv {
  readonly allElementTypes: readonly string[];
  readonly blockElementTypes: readonly string[];
  readonly groupsMap: ReadonlyMap<string, readonly string[]>;
  readonly unknownPolicy: 'preserve' | 'reject';
}

function evaluateContentAllowed(
  rule: unknown,
  env: ContentCompileEnv
): {
  readonly allowedElementTypes: string[];
  readonly allowsText: boolean;
  readonly allowsUnknownElements: boolean;
} {
  if (!isRecord(rule) || typeof rule.kind !== 'string') {
    return {
      allowedElementTypes: [],
      allowsText: true,
      allowsUnknownElements: false,
    };
  }
  switch (rule.kind) {
    case 'text': {
      return {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
      };
    }
    case 'type': {
      return {
        allowedElementTypes: typeof rule.type === 'string' ? [rule.type] : [],
        allowsText: false,
        allowsUnknownElements: false,
      };
    }
    case 'types': {
      return {
        allowedElementTypes: Array.isArray(rule.types)
          ? rule.types.filter((t): t is string => typeof t === 'string')
          : [],
        allowsText: false,
        allowsUnknownElements: false,
      };
    }
    case 'element': {
      const t =
        typeof rule.type === 'string'
          ? rule.type
          : Array.isArray(rule.args)
            ? resolveSourceElementType(rule.args[0])
            : '';
      return {
        allowedElementTypes: t ? [t] : [],
        allowsText: false,
        allowsUnknownElements: false,
      };
    }
    case 'elements': {
      const list = Array.isArray(rule.elements)
        ? rule.elements.filter((t): t is string => typeof t === 'string')
        : Array.isArray(rule.types)
          ? rule.types.filter((t): t is string => typeof t === 'string')
          : [];
      return {
        allowedElementTypes: list,
        allowsText: false,
        allowsUnknownElements: false,
      };
    }
    case 'group': {
      const groupName = typeof rule.group === 'string' ? rule.group : '';
      const members = env.groupsMap.get(groupName) ?? [];
      return {
        allowedElementTypes: [...members],
        allowsText: false,
        allowsUnknownElements: Boolean(
          rule.open === true && env.unknownPolicy === 'preserve'
        ),
      };
    }
    case 'openBlocks': {
      return {
        allowedElementTypes: [...env.blockElementTypes],
        allowsText: false,
        allowsUnknownElements: env.unknownPolicy === 'preserve',
      };
    }
    case 'any': {
      const subRules = Array.isArray(rule.rules)
        ? rule.rules
        : Array.isArray(rule.args)
          ? rule.args
          : [];
      const types = new Set<string>();
      let allowsText = false;
      let allowsUnknownElements = false;
      for (const sub of subRules) {
        const inner = isRecord(sub) && 'allowed' in sub ? sub.allowed : sub;
        const res = evaluateContentAllowed(inner, env);
        for (const t of res.allowedElementTypes) types.add(t);
        if (res.allowsText) allowsText = true;
        if (res.allowsUnknownElements) allowsUnknownElements = true;
      }
      return {
        allowedElementTypes: [...types].sort(),
        allowsText,
        allowsUnknownElements,
      };
    }
    case 'all': {
      const subRules = Array.isArray(rule.rules)
        ? rule.rules
        : Array.isArray(rule.args)
          ? rule.args
          : [];
      if (subRules.length === 0) {
        return {
          allowedElementTypes: [],
          allowsText: false,
          allowsUnknownElements: false,
        };
      }
      let acc: {
        allowedElementTypes: string[];
        allowsText: boolean;
        allowsUnknownElements: boolean;
      } | null = null;
      for (const sub of subRules) {
        const inner = isRecord(sub) && 'allowed' in sub ? sub.allowed : sub;
        const res = evaluateContentAllowed(inner, env);
        if (!acc) {
          acc = res;
        } else {
          const set = new Set(res.allowedElementTypes);
          acc = {
            allowedElementTypes: acc.allowedElementTypes.filter((t) =>
              set.has(t)
            ),
            allowsText: acc.allowsText && res.allowsText,
            allowsUnknownElements:
              acc.allowsUnknownElements && res.allowsUnknownElements,
          };
        }
      }
      return (
        acc ?? {
          allowedElementTypes: [],
          allowsText: false,
          allowsUnknownElements: false,
        }
      );
    }
    case 'not': {
      const inner = isRecord(rule.rule)
        ? rule.rule
        : Array.isArray(rule.args)
          ? rule.args[0]
          : null;
      const excluded = evaluateContentAllowed(
        isRecord(inner) && 'allowed' in inner ? inner.allowed : inner,
        env
      );
      const excludedSet = new Set(excluded.allowedElementTypes);
      return {
        allowedElementTypes: env.allElementTypes.filter(
          (t) => !excludedSet.has(t)
        ),
        allowsText: !excluded.allowsText,
        allowsUnknownElements: false,
      };
    }
    case 'never': {
      return {
        allowedElementTypes: [],
        allowsText: false,
        allowsUnknownElements: false,
      };
    }
    default: {
      return {
        allowedElementTypes: [],
        allowsText: true,
        allowsUnknownElements: false,
      };
    }
  }
}

function compileDefaultPlan(
  rawDefault: unknown,
  allowedElementTypes: readonly string[],
  allowsText: boolean
): EditorSchemaContractContentProgram['defaultPlan'] {
  if (rawDefault === 'text') return { kind: 'text' };
  if (isRecord(rawDefault) && typeof rawDefault.type === 'string') {
    const props = isRecord(rawDefault.properties)
      ? (rawDefault.properties as Readonly<Record<string, EditorJsonValue>>)
      : undefined;
    return {
      kind: 'element',
      ...(props ? { properties: props } : {}),
      type: rawDefault.type,
    };
  }
  if (allowsText) return { kind: 'text' };
  if (allowedElementTypes.length > 0) {
    return { kind: 'element', type: allowedElementTypes[0] };
  }
  return null;
}

function compileContentProgram(
  rawContent: unknown,
  env: ContentCompileEnv,
  node?: NodeSchema
): EditorSchemaContractContentProgram {
  const slots = isRecord(rawContent) ? rawContent.prefix : node?.contentPrefix;
  const rawPrefix = Array.isArray(slots)
    ? slots
        .map((slot) => {
          if (!isRecord(slot)) return null;
          const type =
            typeof slot.type === 'string'
              ? slot.type
              : resolveSourceElementType(slot.element);
          if (!type) return null;
          const properties = isRecord(slot.properties)
            ? (slot.properties as Readonly<Record<string, EditorJsonValue>>)
            : {};
          return { properties, type };
        })
        .filter(
          (
            slot
          ): slot is {
            properties: Readonly<Record<string, EditorJsonValue>>;
            type: string;
          } => slot !== null
        )
    : undefined;

  if (typeof rawContent === 'string') {
    const rule = parseContentExpression(rawContent);
    const allowed = new Set<string>();
    if (rule.allowBlocks) {
      for (const type of env.blockElementTypes) allowed.add(type);
    }
    if (rule.allowInline) {
      for (const type of env.groupsMap.get('inline') ?? []) allowed.add(type);
    }
    for (const token of rule.explicitTokens) {
      if (env.allElementTypes.includes(token)) allowed.add(token);
      for (const type of env.groupsMap.get(token) ?? []) allowed.add(type);
    }
    for (const type of node?.excludedChildren ?? []) allowed.delete(type);
    const allowedElementTypes = [...allowed].sort();
    const defaultType =
      node?.defaultChild ??
      (allowed.has('paragraph') ? 'paragraph' : undefined);
    const program = {
      allowedElementTypes,
      allowsText: rule.allowText,
      allowsUnknownElements: false,
      defaultPlan: compileDefaultPlan(
        defaultType && allowed.has(defaultType) && !rule.allowText
          ? { type: defaultType }
          : undefined,
        allowedElementTypes,
        rule.allowText
      ),
      expression: rawContent,
      max: node?.contentMax ?? rule.max ?? null,
      min:
        node?.contentMin ??
        rule.min ??
        (rawContent.trimEnd().endsWith('+') ? 1 : 0),
    };
    if (!rawPrefix?.length) return program;
    return {
      ...program,
      prefix: rawPrefix,
      remainder: program,
    };
  }
  if (!isRecord(rawContent)) {
    return {
      allowedElementTypes: [],
      allowsText: true,
      allowsUnknownElements: false,
      defaultPlan: { kind: 'text' },
      max: null,
      min: 0,
    };
  }

  const compiledRemainder =
    rawPrefix && rawPrefix.length > 0 && rawContent.remainder !== undefined
      ? compileContentProgram(rawContent.remainder, env)
      : undefined;

  const allowedSource =
    'allowed' in rawContent ? rawContent.allowed : rawContent;
  const evaluated = evaluateContentAllowed(allowedSource, env);
  const allowedElementTypes = [
    ...new Set(evaluated.allowedElementTypes),
  ].sort();
  const min =
    typeof rawContent.min === 'number' && Number.isSafeInteger(rawContent.min)
      ? rawContent.min
      : 0;
  const max =
    typeof rawContent.max === 'number' && Number.isSafeInteger(rawContent.max)
      ? rawContent.max
      : null;

  return {
    allowedElementTypes,
    allowsText: evaluated.allowsText,
    allowsUnknownElements: evaluated.allowsUnknownElements,
    defaultPlan: compileDefaultPlan(
      rawContent.default,
      allowedElementTypes,
      evaluated.allowsText
    ),
    max,
    min,
    ...(rawPrefix && rawPrefix.length > 0 ? { prefix: rawPrefix } : {}),
    ...(compiledRemainder ? { remainder: compiledRemainder } : {}),
  };
}

interface RawPluginElementDraft {
  readonly pluginName: string;
  readonly rawElement: Record<string, unknown> | null;
  readonly rawNode: Record<string, unknown> | null;
  readonly type: string;
}

function buildContractFromPlugins(
  plugins: readonly Plugin[],
  schemaConfig?: {
    readonly id?: string;
    readonly overrides?: readonly unknown[];
    readonly properties?: Readonly<Record<string, unknown>>;
    readonly root?: unknown;
    readonly unknown?: 'preserve' | 'reject';
    readonly version?: number;
    readonly [key: string]: unknown;
  }
): {
  readonly bindings: readonly CompiledPluginBinding[];
  readonly contract: EditorSchemaContract;
  readonly plugins: CompiledPlugins;
} {
  // Validate application schema root contract up front (matches CLI contract).
  if (
    schemaConfig &&
    'root' in schemaConfig &&
    schemaConfig.root !== undefined
  ) {
    const rawRoot = schemaConfig.root;
    if (
      rawRoot === null ||
      !isRecord(rawRoot) ||
      (!(
        Array.isArray(rawRoot.prefix) &&
        rawRoot.prefix.length > 0 &&
        rawRoot.min === undefined
      ) &&
        (typeof rawRoot.min !== 'number' ||
          !Number.isSafeInteger(rawRoot.min) ||
          rawRoot.min < 1))
    ) {
      throw new Error(
        'Editor application schema root min must be a positive integer.'
      );
    }
  }

  const compiledPlugins = compilePlugins(plugins);
  const schemaItems = compiledPlugins.getFacet(schemaFacet);
  const collected = collectSchemaContributions(
    schemaItems,
    schemaConfig && typeof schemaConfig === 'object' ? schemaConfig : undefined,
    compiledPlugins.pluginKeys,
    compiledPlugins.pluginOptions
  );
  if (collected.authoringError) {
    throw new EditorSchemaValidationError(collected.authoringError);
  }
  const compiledSchema = compileSchema(
    collected.defs,
    collected.schemaConfig,
    collected.aliases
  );
  const unknownPolicy: 'preserve' | 'reject' =
    schemaConfig?.unknown === 'reject' ? 'reject' : 'preserve';

  const effectiveSchemas = new Map<string, Record<string, unknown>>();
  const rawNodesByPlugin = new Map<string, Record<string, unknown>>();
  const mergeSchemaFor = (key: string, patch: Record<string, unknown>) => {
    const prev = effectiveSchemas.get(key) ?? {};
    const next = { ...prev, ...patch };
    if (isRecord(prev.properties) && isRecord(patch.properties)) {
      next.properties = { ...prev.properties, ...patch.properties };
    }
    effectiveSchemas.set(key, next);
  };
  for (const item of schemaItems) {
    if (item.kind === 'node') {
      const pKey = item.pluginKey ?? item.node.type;
      rawNodesByPlugin.set(
        pKey,
        item.node as unknown as Record<string, unknown>
      );
    } else if (item.kind === 'mark') {
      mergeSchemaFor(item.key, {
        mark: { key: item.key, ...item.schema },
      });
    } else if (item.kind === 'property') {
      const pKey = item.pluginKey ?? item.key;
      mergeSchemaFor(pKey, {
        properties: {
          [item.key]: {
            ...item.property,
            key: item.key,
            placement: item.placement ?? 'element',
          },
        },
      });
    } else if (item.kind === 'raw') {
      const pKey = item.pluginKey ?? '<schema>';
      let raw: Record<string, unknown> | null = null;
      if (typeof item.schema === 'function') {
        try {
          const opts = compiledPlugins.pluginOptions.get(pKey) ?? {};
          const res = (
            item.schema as (ctx: Record<string, unknown>) => unknown
          )({
            initialState: isRecord(opts.initialState) ? opts.initialState : {},
            name: pKey,
            options: opts,
            plugins: {
              blockContent: () => ({ allowed: { kind: 'openBlocks' } }),
              inlineContent: () => ({ allowed: { kind: 'inline' } }),
              options: (k: string) => compiledPlugins.pluginOptions.get(k),
              targetType: (k: string) =>
                compiledPlugins.pluginKeys.has(k)
                  ? (collected.aliases.get(k) ?? k)
                  : undefined,
            },
            targetElementTypes: Array.isArray(opts.targetPlugins)
              ? opts.targetPlugins.map((p: any) =>
                  typeof p === 'string'
                    ? p
                    : (collected.aliases.get(p?.key) ?? p?.key ?? '')
                )
              : [],
          });
          raw = isRecord(res) ? res : null;
        } catch {
          raw = null;
        }
      } else if (isRecord(item.schema)) {
        raw = item.schema;
      }
      if (raw) mergeSchemaFor(pKey, raw);
    }
  }

  // First pass: discover all declared elements + implicit core paragraph if absent.
  const elementDrafts: RawPluginElementDraft[] = [];
  const declaredTypes = new Set<string>();
  const pluginElementType = new Map<string, string>();
  let hasParagraph = false;

  const pluginOrder = new Set<string>([
    ...compiledPlugins.pluginOrder,
    ...effectiveSchemas.keys(),
    ...rawNodesByPlugin.keys(),
  ]);
  for (const pluginKey of pluginOrder) {
    const effSchema = effectiveSchemas.get(pluginKey);
    const rawElement =
      effSchema && isRecord(effSchema.element) ? effSchema.element : null;
    const rawNode = rawNodesByPlugin.get(pluginKey) ?? null;
    const declare = (
      type: string,
      element: Record<string, unknown> | null,
      node: Record<string, unknown> | null
    ) => {
      if (declaredTypes.has(type)) return;
      if (type === 'paragraph') hasParagraph = true;
      declaredTypes.add(type);
      if (!pluginElementType.has(pluginKey)) {
        pluginElementType.set(pluginKey, type);
      }
      elementDrafts.push({
        pluginName: pluginKey,
        rawElement: element,
        rawNode: node,
        type,
      });
    };
    if (rawElement || rawNode) {
      declare(
        typeof rawElement?.type === 'string'
          ? rawElement.type
          : typeof rawNode?.type === 'string'
            ? rawNode.type
            : pluginKey,
        rawElement,
        rawNode
      );
    }
    if (isRecord(effSchema?.elements)) {
      for (const [type, element] of Object.entries(effSchema.elements)) {
        if (isRecord(element)) declare(type, element, null);
      }
    }
  }

  if (!hasParagraph) {
    declaredTypes.add('paragraph');
    pluginElementType.set('paragraph', 'paragraph');
    elementDrafts.push({
      pluginName: 'paragraph',
      rawElement: {
        content: {
          allowed: {
            kind: 'any',
            rules: [
              { kind: 'text' },
              { group: 'inline', kind: 'group', open: true },
            ],
          },
          default: 'text',
          min: 1,
        },
        type: 'paragraph',
      },
      rawNode: null,
      type: 'paragraph',
    });
  }

  // Collect element classification (inline/block/groups) before compiling content rules.
  const allElementTypes: string[] = [];
  const blockElementTypes: string[] = [];
  const groupsAccumulator = new Map<string, Set<string>>();
  const elementMetaMap = new Map<
    string,
    {
      readonly groups: readonly string[];
      readonly inline: boolean;
      readonly isVoid: boolean;
      readonly voidKind: 'block' | 'inline' | null;
    }
  >();

  const STRUCTURAL_SUBBLOCK_TYPES = new Set([
    'column',
    'summary',
    'tableCell',
    'tableHeader',
    'tableRow',
    'td',
    'th',
    'tr',
  ]);
  for (const draft of elementDrafts) {
    const rawEl = draft.rawElement;
    const { rawNode } = draft;
    const rawVoid = rawEl?.void ?? rawNode?.void;
    const isVoid = rawVoid === true || typeof rawVoid === 'string';
    const isInline =
      rawEl?.inline === true ||
      rawNode?.inline === true ||
      rawVoid === 'inline' ||
      rawVoid === 'markable-inline';
    const voidKind: 'block' | 'inline' | null = isVoid
      ? isInline
        ? 'inline'
        : 'block'
      : null;

    const isStructuralSubblock =
      rawEl?.blockContent !== true &&
      rawNode?.blockContent !== true &&
      STRUCTURAL_SUBBLOCK_TYPES.has(draft.type);
    const isBlockContent =
      !isInline &&
      !isStructuralSubblock &&
      rawEl?.blockContent !== false &&
      rawNode?.blockContent !== false;
    const groupSet = new Set<string>();
    if (isInline) {
      groupSet.add('inline');
    } else if (isBlockContent) {
      groupSet.add('block');
    }
    if (Array.isArray(rawEl?.groups)) {
      for (const g of rawEl.groups) {
        if (typeof g === 'string' && g.length > 0) groupSet.add(g);
      }
    }
    if (typeof rawNode?.group === 'string' && rawNode.group.length > 0) {
      for (const group of rawNode.group.split(/\s+/)) {
        if (group) groupSet.add(group);
      }
    }
    const groups = [...groupSet].sort();
    for (const g of groups) {
      const set = groupsAccumulator.get(g) ?? new Set<string>();
      set.add(draft.type);
      groupsAccumulator.set(g, set);
    }

    allElementTypes.push(draft.type);
    if (isBlockContent) blockElementTypes.push(draft.type);
    elementMetaMap.set(draft.type, {
      groups,
      inline: isInline,
      isVoid,
      voidKind,
    });
  }

  allElementTypes.sort();
  blockElementTypes.sort();

  const groupsMap = new Map<string, readonly string[]>();
  const contractGroups: Array<EditorSchemaContractEntry<readonly string[]>> =
    [];
  for (const groupKey of [...groupsAccumulator.keys()].sort()) {
    const types = [...(groupsAccumulator.get(groupKey) ?? [])].sort();
    groupsMap.set(groupKey, types);
    contractGroups.push({ key: groupKey, value: types });
  }

  const compileEnv: ContentCompileEnv = {
    allElementTypes,
    blockElementTypes,
    groupsMap,
    unknownPolicy,
  };

  // Second pass: collect all properties (element-owned, plugin marks, plugin properties, app properties).
  const propertiesById: EditorSchemaContractProperty[] = [];
  const seenPropertyIds = new Set<string>();
  const elementPropertyIds = new Map<string, string[]>();
  const elementMaterializedIds = new Map<string, string[]>();
  const pluginPropertyKey = new Map<string, string>();

  const registerProperty = (prop: EditorSchemaContractProperty): void => {
    if (seenPropertyIds.has(prop.id)) return;
    seenPropertyIds.add(prop.id);
    propertiesById.push(prop);
  };

  const attachElementProperty = (
    elType: string,
    prop: EditorSchemaContractProperty
  ): void => {
    const ids = elementPropertyIds.get(elType) ?? [];
    if (!ids.includes(prop.id)) ids.push(prop.id);
    elementPropertyIds.set(elType, ids);

    if (
      prop.descriptor.default !== undefined ||
      prop.descriptor.generated === true
    ) {
      const mat = elementMaterializedIds.get(elType) ?? [];
      if (!mat.includes(prop.id)) mat.push(prop.id);
      elementMaterializedIds.set(elType, mat);
    }
  };

  // 2a. Element-owned properties
  for (const draft of elementDrafts) {
    const rawProps = isRecord(draft.rawElement?.properties)
      ? draft.rawElement.properties
      : isRecord(draft.rawNode?.properties)
        ? draft.rawNode.properties
        : null;
    if (!rawProps) continue;

    for (const [propKey, rawDesc] of Object.entries(rawProps)) {
      if (propKey === draft.pluginName) {
        pluginPropertyKey.set(draft.pluginName, propKey);
      }
      const target: SchemaTarget = { kind: 'type', type: draft.type };
      const descriptor = normalizePropertyDescriptor(
        isRecord(rawDesc) &&
          rawDesc.placement === 'element' &&
          isRecord(rawDesc.value)
          ? rawDesc.value
          : rawDesc
      );
      const id = computeSchemaPropertyId({
        key: propKey,
        placement: 'element',
        target,
      });
      const prop: EditorSchemaContractProperty = {
        descriptor,
        exclusiveGroupIds: [],
        id,
        key: propKey,
        lifecycle: {},
        owner: draft.pluginName,
        placement: 'element',
        target,
      };
      registerProperty(prop);
      attachElementProperty(draft.type, prop);
    }
  }

  // 2b. Plugin-level marks and schema.properties
  for (const pluginKey of pluginOrder) {
    const effSchema = effectiveSchemas.get(pluginKey);
    if (!effSchema) continue;

    if (isRecord(effSchema.mark)) {
      const { mark } = effSchema;
      const key =
        typeof mark.key === 'string' && mark.key ? mark.key : pluginKey;
      pluginPropertyKey.set(pluginKey, key);
      const descriptor = normalizePropertyDescriptor(
        mark.property ?? (mark.kind ? mark : { kind: 'boolean' })
      );
      const id = computeSchemaPropertyId({
        key,
        placement: 'text',
        target: null,
      });
      registerProperty({
        descriptor,
        exclusiveGroupIds: [],
        id,
        key,
        lifecycle: {},
        owner: pluginKey,
        placement: 'text',
        role: 'content',
        target: null,
      });
    }

    if (isRecord(effSchema.properties)) {
      for (const [localId, rawProp] of Object.entries(effSchema.properties)) {
        if (!isRecord(rawProp)) continue;
        const placement: 'element' | 'text' =
          rawProp.placement === 'text' ? 'text' : 'element';
        const key = normalizePropertyKey(rawProp.key, localId);
        if (typeof key === 'string' && key === pluginKey) {
          pluginPropertyKey.set(pluginKey, key);
        }
        const target = normalizeSchemaTarget(rawProp.target);
        const descriptor = normalizePropertyDescriptor(
          rawProp.value ?? rawProp
        );
        const role =
          typeof rawProp.role === 'string'
            ? rawProp.role
            : placement === 'text'
              ? 'content'
              : undefined;
        const id = computeSchemaPropertyId({ key, placement, target });
        const prop: EditorSchemaContractProperty = {
          descriptor,
          exclusiveGroupIds: Array.isArray(rawProp.exclusiveGroupIds)
            ? rawProp.exclusiveGroupIds.filter(
                (v): v is string => typeof v === 'string'
              )
            : [],
          id,
          key,
          lifecycle: isRecord(rawProp.lifecycle) ? rawProp.lifecycle : {},
          owner: pluginKey,
          placement,
          ...(role !== undefined ? { role } : {}),
          target,
        };
        registerProperty(prop);
        if (placement === 'element') {
          for (const draft of elementDrafts) {
            const meta = elementMetaMap.get(draft.type);
            const groupSet = new Set(meta?.groups);
            if (canTargetMatchElement(target, draft.type, groupSet)) {
              attachElementProperty(draft.type, prop);
            }
          }
        }
      }
    }
  }

  // 2c. Application schema properties
  const applicationName =
    typeof schemaConfig?.id === 'string' && schemaConfig.id.length > 0
      ? schemaConfig.id
      : 'editor';
  const applicationOwner = `schema:application:${applicationName}`;

  if (schemaConfig && isRecord(schemaConfig.properties)) {
    for (const [localId, rawProp] of Object.entries(schemaConfig.properties)) {
      if (!isRecord(rawProp)) continue;
      const placement: 'element' | 'text' =
        rawProp.placement === 'text' ? 'text' : 'element';
      const key = normalizePropertyKey(rawProp.key, localId);
      const target = normalizeSchemaTarget(rawProp.target);
      const descriptor = normalizePropertyDescriptor(rawProp.value ?? rawProp);
      const role =
        typeof rawProp.role === 'string'
          ? rawProp.role
          : placement === 'text'
            ? 'content'
            : undefined;
      const id = computeSchemaPropertyId({ key, placement, target });
      const prop: EditorSchemaContractProperty = {
        descriptor,
        exclusiveGroupIds: Array.isArray(rawProp.exclusiveGroupIds)
          ? rawProp.exclusiveGroupIds.filter(
              (v): v is string => typeof v === 'string'
            )
          : [],
        id,
        key,
        lifecycle: isRecord(rawProp.lifecycle) ? rawProp.lifecycle : {},
        owner: applicationOwner,
        placement,
        ...(role !== undefined ? { role } : {}),
        target,
      };
      registerProperty(prop);
      if (placement === 'element') {
        for (const draft of elementDrafts) {
          const meta = elementMetaMap.get(draft.type);
          const groupSet = new Set(meta?.groups);
          if (canTargetMatchElement(target, draft.type, groupSet)) {
            attachElementProperty(draft.type, prop);
          }
        }
      }
    }
  }

  // Third pass: compile elements + contentRoots + textAllowedByParentType
  const byType: EditorSchemaContractElement[] = [];
  const textAllowedByParentType: Array<readonly [string, readonly string[]]> =
    [];

  const sortedDrafts = [...elementDrafts].sort((a, b) =>
    a.type.localeCompare(b.type)
  );
  for (const draft of sortedDrafts) {
    const meta = elementMetaMap.get(draft.type);
    if (!meta) continue;
    const rawEl = draft.rawElement;
    const { rawNode } = draft;
    const contentMarksDisabled =
      rawEl?.contentMarks === false ||
      (Array.isArray(rawNode?.marks) && rawNode.marks.length === 0);

    const content: EditorSchemaContractContentProgram = meta.isVoid
      ? {
          allowedElementTypes: [],
          allowsText: true,
          allowsUnknownElements: false,
          defaultPlan: { kind: 'text' },
          max: 1,
          min: 1,
        }
      : compileContentProgram(
          rawEl?.content ?? rawNode?.content,
          compileEnv,
          compiledSchema.nodes.get(draft.type)
        );

    const contentRoots: Array<
      readonly [string, EditorSchemaContractContentRoot]
    > = [];
    if (isRecord(rawEl?.contentRoots)) {
      for (const slotName of Object.keys(rawEl.contentRoots).sort()) {
        const rawSlot = rawEl.contentRoots[slotName];
        if (!isRecord(rawSlot)) continue;
        contentRoots.push([
          slotName,
          {
            content: compileContentProgram(rawSlot.content, compileEnv),
            ownership:
              typeof rawSlot.ownership === 'string'
                ? rawSlot.ownership
                : 'exclusive',
            ...(typeof rawSlot.structure === 'string'
              ? { structure: rawSlot.structure }
              : {}),
          },
        ]);
      }
    }

    const propIds = (elementPropertyIds.get(draft.type) ?? []).slice().sort();
    const materializedIds = (elementMaterializedIds.get(draft.type) ?? [])
      .slice()
      .sort();

    const behavior: EditorSchemaContractElementBehavior = {
      atom: Boolean(rawEl?.atom ?? meta.isVoid),
      ...(contentMarksDisabled ? { contentMarks: false as const } : {}),
      inline: meta.inline,
      isolating: Boolean(rawEl?.isolating ?? false),
      markableVoid: Boolean(rawEl?.markableVoid ?? false),
      object: Boolean(rawEl?.object ?? meta.isVoid),
      ...(rawEl?.ownsExit === true ? { ownsExit: true as const } : {}),
      readOnly: Boolean(rawEl?.readOnly ?? false),
      selectable: rawEl?.selectable !== false,
      void: meta.isVoid,
      voidKind: meta.voidKind,
    };

    const rawSlice = isRecord(rawEl?.slice) ? rawEl.slice : null;
    byType.push({
      behavior,
      content,
      contentRoots,
      construction: {
        materializedPropertyIds: materializedIds,
        propertyIds: propIds,
      },
      groups: meta.groups,
      ...(meta.inline ? { inline: true } : {}),
      propertyIds: propIds,
      slice: {
        ...(rawSlice?.endMatter === true ? { endMatter: true } : {}),
        ...(rawSlice?.plainText === true ? { plainText: true } : {}),
        preserveContext: Boolean(rawSlice?.preserveContext ?? false),
        replaceWhenCovered: Boolean(rawSlice?.replaceWhenCovered ?? false),
      },
      type: draft.type,
      ...(meta.isVoid ? { void: true } : {}),
    });

    if (content.allowsText) {
      const groupSet = new Set(meta.groups);
      const allowedTextIds: string[] = [];
      for (const prop of propertiesById) {
        if (prop.placement !== 'text') continue;
        if (contentMarksDisabled && prop.role !== 'metadata') continue;
        if (!canTargetMatchElement(prop.target, draft.type, groupSet)) continue;
        allowedTextIds.push(prop.id);
      }
      textAllowedByParentType.push([draft.type, allowedTextIds]);
    }
  }

  // Fourth pass: compile primaryRoot + named roots
  const primaryRoot: EditorSchemaContractRoot =
    schemaConfig && isRecord(schemaConfig.root)
      ? {
          content: compileContentProgram(schemaConfig.root, compileEnv),
          name: null,
        }
      : {
          content: {
            allowedElementTypes: blockElementTypes,
            allowsText: false,
            allowsUnknownElements: unknownPolicy === 'preserve',
            defaultPlan: blockElementTypes.includes('paragraph')
              ? { kind: 'element', type: 'paragraph' }
              : blockElementTypes[0]
                ? { kind: 'element', type: blockElementTypes[0] }
                : null,
            max: null,
            min: 1,
          },
          name: null,
        };

  const namedRootsMap = new Map<string, EditorSchemaContractRoot>();
  for (const pluginKey of pluginOrder) {
    const effSchema = effectiveSchemas.get(pluginKey);
    if (!effSchema || !isRecord(effSchema.roots)) continue;
    for (const [rootName, rawRootContent] of Object.entries(effSchema.roots)) {
      namedRootsMap.set(rootName, {
        content: compileContentProgram(rawRootContent, compileEnv),
        name: rootName,
      });
    }
  }
  const roots: EditorSchemaContractRoot[] = [
    primaryRoot,
    ...[...namedRootsMap.keys()].sort().flatMap((name) => {
      const rootEntry = namedRootsMap.get(name);
      return rootEntry ? [rootEntry] : [];
    }),
  ];

  // Fifth pass: bindings array
  const bindings: CompiledPluginBinding[] = [];
  const seenBindingNames = new Set<string>();
  for (const name of compiledPlugins.pluginOrder) {
    if (seenBindingNames.has(name)) continue;
    seenBindingNames.add(name);
    const type = pluginElementType.get(name);
    const key = pluginPropertyKey.get(name);
    if (type !== undefined || key !== undefined) {
      bindings.push(
        Object.freeze({
          ...(key !== undefined ? { key } : {}),
          name,
          ...(type !== undefined ? { type } : {}),
        })
      );
    }
  }
  if (
    !seenBindingNames.has('paragraph') &&
    pluginElementType.has('paragraph')
  ) {
    bindings.push(
      Object.freeze({
        name: 'paragraph',
        type: 'paragraph',
      })
    );
  }

  // Sixth pass: deterministic fingerprint unified with createEditor schema identity
  const elementsPayload = { byType, groups: contractGroups };
  const propertiesPayload = {
    byId: propertiesById,
    textAllowedByParentType,
  };
  const schemaIdentity = compiledSchema.identity();
  const { fingerprint } = schemaIdentity;

  const identity: EditorSchemaContractIdentity =
    schemaConfig &&
    typeof schemaConfig.id === 'string' &&
    schemaConfig.id.length > 0 &&
    typeof schemaConfig.version === 'number'
      ? {
          fingerprint,
          id: schemaConfig.id,
          kind: 'named',
          version: schemaConfig.version,
        }
      : {
          ...(schemaIdentity.elements
            ? { elements: schemaIdentity.elements }
            : {}),
          fingerprint,
          id: 'default',
          kind: 'derived',
          version: 1,
        };

  const contract: EditorSchemaContract = {
    elements: elementsPayload,
    fingerprint: fingerprint ?? '',
    formatVersion: 1,
    identity,
    primaryRoot,
    properties: propertiesPayload,
    roots,
    storageRevision: 4,
    unknown: unknownPolicy,
    version: 1,
  };

  return {
    bindings: Object.freeze(bindings),
    contract,
    plugins: compiledPlugins,
  };
}

function parseJsonSchemaContract(input: unknown): EditorSchemaContract | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const rec = input as Record<string, unknown>;
  if (
    typeof rec.fingerprint !== 'string' ||
    typeof rec.formatVersion !== 'number' ||
    !rec.elements ||
    typeof rec.elements !== 'object' ||
    !Array.isArray((rec.elements as { byType?: unknown }).byType) ||
    !rec.primaryRoot ||
    typeof rec.primaryRoot !== 'object' ||
    !rec.properties ||
    typeof rec.properties !== 'object' ||
    !Array.isArray((rec.properties as { byId?: unknown }).byId) ||
    !Array.isArray(rec.roots)
  ) {
    return null;
  }
  const rawIdentity = rec.identity;
  let identity: EditorSchemaContractIdentity;
  if (
    rawIdentity &&
    typeof rawIdentity === 'object' &&
    (rawIdentity as { kind?: unknown }).kind === 'named' &&
    typeof (rawIdentity as { id?: unknown }).id === 'string' &&
    typeof (rawIdentity as { version?: unknown }).version === 'number'
  ) {
    const named = rawIdentity as {
      readonly fingerprint?: string;
      readonly id: string;
      readonly kind: 'named';
      readonly version: number;
    };
    identity = {
      ...(typeof named.fingerprint === 'string'
        ? { fingerprint: named.fingerprint }
        : {}),
      id: named.id,
      kind: 'named',
      version: named.version,
    };
  } else if (
    !rawIdentity ||
    (typeof rawIdentity === 'object' &&
      ((rawIdentity as { kind?: unknown }).kind === 'anonymous' ||
        (rawIdentity as { kind?: unknown }).kind === 'derived' ||
        (rawIdentity as { kind?: unknown }).kind === undefined))
  ) {
    const rawRec =
      rawIdentity && typeof rawIdentity === 'object'
        ? (rawIdentity as {
            readonly elements?: unknown;
            readonly fingerprint?: unknown;
            readonly id?: unknown;
            readonly kind?: unknown;
            readonly version?: unknown;
          })
        : undefined;
    const anonFp =
      typeof rawRec?.fingerprint === 'string' ? rawRec.fingerprint : undefined;
    const rawKind = rawRec?.kind === 'derived' ? 'derived' : 'anonymous';
    identity = {
      ...(Array.isArray(rawRec?.elements)
        ? {
            elements: rawRec.elements.filter(
              (el): el is string => typeof el === 'string'
            ),
          }
        : {}),
      ...(anonFp !== undefined ? { fingerprint: anonFp } : {}),
      ...(typeof rawRec?.id === 'string' ? { id: rawRec.id } : {}),
      kind: rawKind,
      ...(typeof rawRec?.version === 'number'
        ? { version: rawRec.version }
        : {}),
    };
  } else {
    return null;
  }
  return {
    ...(rec as unknown as EditorSchemaContract),
    identity,
  };
}

/** Extracts the compiled schema contract from a list of editor plugins. */
export function readEditorSchemaContract(
  plugins: readonly Plugin[]
): EditorSchemaContract;
/** Extracts the compiled schema contract from an editor or plugin input. */
export function readEditorSchemaContract(
  input: unknown
): EditorSchemaContract | null;
export function readEditorSchemaContract(
  input: unknown
): EditorSchemaContract | null {
  if (Array.isArray(input)) {
    return buildContractFromPlugins(input as readonly Plugin[]).contract;
  }
  return parseJsonSchemaContract(input);
}

/** Compares two editor schema contracts and reports compatible or breaking changes. */
export function diffEditorSchemaContracts(
  before: EditorSchemaContract,
  after: EditorSchemaContract
): EditorSchemaContractDiff {
  const beforeEls = new Map(before.elements.byType.map((e) => [e.type, e]));
  const afterEls = new Map(after.elements.byType.map((e) => [e.type, e]));
  const changes: EditorSchemaContractChange[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];

  for (const [type, afterEl] of afterEls) {
    const beforeEl = beforeEls.get(type);
    if (!beforeEl) {
      added.push(type);
      changes.push({
        impact: 'compatible',
        kind: 'element-added',
        path: `elements.${type}`,
        to: type,
      });
    } else if (JSON.stringify(beforeEl) !== JSON.stringify(afterEl)) {
      changed.push(type);
      const beforeContent = JSON.stringify(beforeEl.content);
      const afterContent = JSON.stringify(afterEl.content);
      if (beforeContent !== afterContent) {
        changes.push({
          impact: 'migration-required',
          kind: 'element-content-restricted',
          path: `elements.${type}.content`,
        });
      } else if (
        JSON.stringify(beforeEl.behavior) !== JSON.stringify(afterEl.behavior)
      ) {
        changes.push({
          impact: 'compatible',
          kind: 'element-changed',
          path: `elements.${type}.behavior`,
        });
      }
    }
  }
  for (const type of beforeEls.keys()) {
    if (!afterEls.has(type)) {
      removed.push(type);
      changes.push({
        from: type,
        impact: 'migration-required',
        kind: 'element-removed',
        path: `elements.${type}`,
      });
    }
  }

  const beforeProps = new Map(before.properties.byId.map((p) => [p.id, p]));
  const afterProps = new Map(after.properties.byId.map((p) => [p.id, p]));

  for (const [id, afterProp] of afterProps) {
    const beforeProp = beforeProps.get(id);
    if (!beforeProp) {
      const isRequiredWithoutDefault =
        Boolean(afterProp.descriptor.required) &&
        afterProp.descriptor.default === undefined &&
        afterProp.descriptor.generated !== true;
      changes.push({
        impact: isRequiredWithoutDefault ? 'migration-required' : 'compatible',
        kind: isRequiredWithoutDefault ? 'property-required' : 'property-added',
        path: `properties.${id}`,
        to: id,
      });
    } else if (JSON.stringify(beforeProp) !== JSON.stringify(afterProp)) {
      const becameRequired =
        !beforeProp.descriptor.required &&
        Boolean(afterProp.descriptor.required);
      const kindChanged =
        beforeProp.descriptor.kind !== afterProp.descriptor.kind;
      changes.push({
        impact:
          becameRequired || kindChanged ? 'migration-required' : 'compatible',
        kind: becameRequired ? 'property-required' : 'property-changed',
        path: `properties.${id}`,
      });
    }
  }
  for (const id of beforeProps.keys()) {
    if (!afterProps.has(id)) {
      changes.push({
        from: id,
        impact: 'migration-required',
        kind: 'property-removed',
        path: `properties.${id}`,
      });
    }
  }

  const beforeRoots = new Map(
    before.roots.map((r) => [r.name ?? '__primary__', r])
  );
  const afterRoots = new Map(
    after.roots.map((r) => [r.name ?? '__primary__', r])
  );
  for (const [name, afterRoot] of afterRoots) {
    const beforeRoot = beforeRoots.get(name);
    if (!beforeRoot) {
      changes.push({
        impact: 'compatible',
        kind: 'root-added',
        path: `roots.${name}`,
        to: name,
      });
    } else if (JSON.stringify(beforeRoot) !== JSON.stringify(afterRoot)) {
      changes.push({
        impact: 'migration-required',
        kind: 'root-changed',
        path: `roots.${name}`,
      });
    }
  }
  for (const name of beforeRoots.keys()) {
    if (!afterRoots.has(name)) {
      changes.push({
        from: name,
        impact: 'migration-required',
        kind: 'root-removed',
        path: `roots.${name}`,
      });
    }
  }

  if (before.unknown !== after.unknown) {
    const formatUnknownPolicy = (value: unknown): string =>
      typeof value === 'string'
        ? value
        : value === undefined
          ? 'undefined'
          : JSON.stringify(value);
    changes.push({
      from: formatUnknownPolicy(before.unknown),
      impact: after.unknown === 'reject' ? 'migration-required' : 'compatible',
      kind:
        after.unknown === 'reject'
          ? 'unknown-policy-restricted'
          : 'unknown-policy-expanded',
      path: 'unknown',
      to: formatUnknownPolicy(after.unknown),
    });
  }

  return {
    added,
    changed,
    changes,
    fromFingerprint: before.fingerprint,
    removed,
    requiresMigration: changes.some((c) => c.impact === 'migration-required'),
    toFingerprint: after.fingerprint,
  };
}

/** Compiled editor bundle containing its plugins, schema contract, bindings, and factory. */
export interface CompiledEditorResult {
  readonly bindings: readonly CompiledPluginBinding[];
  readonly contract: EditorSchemaContract;
  readonly create: (value?: DocumentValue | readonly Descendant[]) => Editor;
  readonly plugins: CompiledPlugins;
  readonly schema: EditorSchemaContract;
}

/** Compiles a plugin list and optional initial value into a reusable editor factory. */
export function compileEditor(
  plugins: readonly Plugin[],
  initialValue?: DocumentValue | readonly Descendant[]
): CompiledEditorResult;
/** Compiles an options object with plugins and optional schema into a reusable editor factory. */
export function compileEditor(options: {
  readonly initialValue?: DocumentValue | readonly Descendant[];
  readonly plugins: readonly Plugin[];
  readonly schema?: any;
}): CompiledEditorResult;
export function compileEditor(
  pluginsOrOptions:
    | readonly Plugin[]
    | {
        readonly initialValue?: DocumentValue | readonly Descendant[];
        readonly plugins: readonly Plugin[];
        readonly schema?: any;
      },
  initialValueArg?: DocumentValue | readonly Descendant[]
): CompiledEditorResult {
  const isOptionsObj =
    !Array.isArray(pluginsOrOptions) &&
    typeof pluginsOrOptions === 'object' &&
    pluginsOrOptions !== null &&
    'plugins' in pluginsOrOptions;
  const plugins = isOptionsObj
    ? pluginsOrOptions.plugins
    : (pluginsOrOptions as readonly Plugin[]);
  const initialValue = isOptionsObj
    ? (pluginsOrOptions.initialValue ?? initialValueArg)
    : initialValueArg;
  const schemaConfig = isOptionsObj ? pluginsOrOptions.schema : undefined;
  const {
    bindings,
    contract,
    plugins: compiledPlugins,
  } = buildContractFromPlugins(plugins, schemaConfig);
  const resolvedSchema =
    schemaConfig && typeof schemaConfig === 'object'
      ? { ...schemaConfig, fingerprint: contract.fingerprint }
      : undefined;
  return {
    bindings,
    contract,
    create: (value) =>
      createEditor({
        initialValue: value ??
          initialValue ?? [{ children: [{ text: '' }], type: 'paragraph' }],
        plugins,
        ...(resolvedSchema ? { schema: resolvedSchema } : {}),
      }),
    plugins: compiledPlugins,
    schema: contract,
  };
}
