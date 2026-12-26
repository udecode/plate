import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  MAIN_ROOT_KEY,
  type Path,
  type Range,
  type SchemaIdentity,
  type Selection,
  isElementNode,
} from '../core';
import { TARGET_LOWER_SYMBOL, targetResolvers } from '../core/schema-targets';
import { isPlainRecord } from './migration-envelope.internal';

export type MigrationPropertyQuery = Readonly<{
  ancestors?: readonly string[];
  key: string;
  placement: 'element' | 'text';
  root?: string | null;
  type?: string;
}>;

export type CompiledMigrationPropertyValue = Readonly<{
  default?: unknown;
  generate?: () => unknown;
  generated?: boolean;
  kind: string;
  omitDefault?: boolean;
  required?: boolean;
  validate?: (value: unknown) => boolean;
  values?: readonly unknown[];
}>;

export type CompiledMigrationProperty = Readonly<{
  id: string;
  key: string | Readonly<{ kind: 'prefix'; prefix: string }>;
  owner: string;
  placement: 'element' | 'text';
  role?: 'content' | 'metadata';
  target: unknown;
  unique?: boolean;
  value: CompiledMigrationPropertyValue;
}>;

export type CompiledMigrationContent = Readonly<{
  allowedElementTypes: readonly string[];
  allowsText: boolean;
  allowsUnknownElements: boolean;
  default: Readonly<{ type: string }> | 'text' | null;
  max: number | null;
  min: number;
}>;

export type CompiledMigrationElement = Readonly<{
  behavior: Readonly<{
    contentMarks?: false;
    inline: boolean;
    object: boolean;
    void: boolean;
    voidKind: 'block' | 'inline' | null;
  }>;
  content: CompiledMigrationContent;
  contentRoots: Readonly<
    Record<
      string,
      Readonly<{
        content: CompiledMigrationContent;
        ownership: string;
      }>
    >
  >;
  groups: ReadonlySet<string>;
  type: string;
}>;

export type CompiledModelBinding = Readonly<{
  elementType?: string;
  family: string;
  name: string;
  propertyIds: readonly string[];
  propertyKey?: string;
}>;

export type CompiledRecordSetSpec = Readonly<{
  namedBy?: Readonly<{
    names: (record: Record<string, unknown>) => readonly string[];
    set: string;
  }>;
}>;

export type TextPropertyLookup = Readonly<{
  exact: ReadonlyMap<string, readonly CompiledMigrationProperty[]>;
  prefixes: ReadonlyArray<
    Readonly<{ prefix: string; propertyIds: readonly string[] }>
  >;
}>;

export interface MigrationSchemaConfig {
  readonly fingerprint?: string;
  readonly id?: string;
  readonly kind?: 'named';
  readonly overrides?: readonly unknown[];
  readonly properties?: Readonly<Record<string, unknown>> | readonly unknown[];
  readonly root?: unknown;
  readonly unknown?: 'preserve' | 'reject';
  readonly version?: number;
}

export interface MigrationSchemaIndex {
  readonly elementProperties: readonly CompiledMigrationProperty[];
  readonly elements: ReadonlyMap<string, CompiledMigrationElement>;
  readonly recordSets: ReadonlyMap<string, CompiledRecordSetSpec>;
  readonly schemaConfig?: MigrationSchemaConfig;
  readonly schemaIdentity: SchemaIdentity;
  readonly textProperties: readonly CompiledMigrationProperty[];
  readonly unknownPolicy: 'preserve' | 'reject';
}

export interface CompiledMigrationSchema {
  readonly assertDocument: (doc: DocumentValue) => DocumentValue;
  readonly element: (type: string) => CompiledMigrationElement | undefined;
  readonly fitDocument: (
    doc: DocumentValue,
    options?: Readonly<{ elementIds?: 'fill' | 'mint' }>
  ) => DocumentValue;
  readonly fitDocumentAndMapPositions: (
    doc: DocumentValue,
    options: Readonly<{
      elementIds?: 'fill' | 'mint';
      ranges?: readonly Range[];
      report?: boolean;
      selection?: Readonly<{ root: string; selection: NonNullable<Selection> }>;
    }>
  ) => Readonly<{
    document: DocumentValue;
    ranges: ReadonlyArray<Range | null>;
    repairs?: ReadonlyArray<{ code: string; impact: string }>;
    selection?: NonNullable<Selection>;
  }>;
  readonly fitDocumentWithReport: (
    doc: DocumentValue,
    options?: Readonly<{ elementIds?: 'fill' | 'mint' }>
  ) => Readonly<{
    document: DocumentValue;
    repairs: ReadonlyArray<{ code: string; impact: string }>;
  }>;
  readonly getVocabulary: () => Readonly<{ elements: readonly string[] }>;
  readonly hasAuthored: boolean;
  readonly identity: () => SchemaIdentity;
  readonly isInline: (typeOrNode: ElementNode | string) => boolean;
  readonly isOpaqueUnknownElement: (element: ElementNode) => boolean;
  readonly isVoid: (typeOrNode: ElementNode | string) => boolean;
  readonly landTextPropertiesAt: (
    marks: Readonly<Record<string, unknown>>,
    at: Readonly<{ path: Path; root: string; value: DocumentValue }>
  ) => Readonly<Record<string, unknown>>;
  readonly modelBindings: readonly CompiledModelBinding[];
  readonly property: {
    (query: MigrationPropertyQuery): CompiledMigrationProperty | null;
    (name: string): boolean;
  };
  readonly textPropertyLookup: TextPropertyLookup;
  readonly unknownPolicy: 'preserve' | 'reject';
  readonly verifyCompatiblePersistedLoad: <T>(
    sourceSchema: SchemaIdentity,
    run: () => Readonly<{
      completed: DocumentValue;
      fitted: DocumentValue;
      inputRecords?: DocumentValue['records'];
      repaired: DocumentValue;
      repairs?: ReadonlyArray<{ code: string; impact: string }>;
      result: T;
    }>
  ) => T;
}

export const defaultTextContent = (
  allowsUnknownElements: boolean
): CompiledMigrationContent => ({
  allowedElementTypes: [],
  allowsText: true,
  allowsUnknownElements,
  default: 'text',
  max: null,
  min: 1,
});

export const matchPropertyKey = (
  propKey: CompiledMigrationProperty['key'],
  key: string
): boolean =>
  typeof propKey === 'string'
    ? propKey === key
    : key.startsWith(propKey.prefix);

export const evaluateSchemaTarget = (
  targetSpec: unknown,
  type: string | undefined,
  groups: ReadonlySet<string>,
  ancestors: readonly string[],
  root: string | null,
  elementsMap: ReadonlyMap<string, CompiledMigrationElement>
): boolean => {
  if (!targetSpec || typeof targetSpec !== 'object') return true;
  const rec = targetSpec as Record<string, unknown>;

  switch (rec.kind) {
    case 'all':
    case 'anyElement': {
      return true;
    }
    case 'type': {
      return type !== undefined && rec.type === type;
    }
    case 'types':
    case 'elements': {
      return (
        type !== undefined &&
        Array.isArray(rec.types) &&
        rec.types.includes(type)
      );
    }
    case 'group': {
      return typeof rec.group === 'string' && groups.has(rec.group);
    }
    case 'root': {
      const targetRoot =
        typeof rec.root === 'string' ? rec.root : MAIN_ROOT_KEY;
      const effectiveRoot = root ?? MAIN_ROOT_KEY;

      return effectiveRoot === targetRoot;
    }
    case 'parent': {
      const parentType = ancestors[0];

      if (!parentType) return false;
      const parentEl = elementsMap.get(parentType);

      return evaluateSchemaTarget(
        rec.target ?? rec.inner,
        parentType,
        parentEl?.groups ?? new Set(['element']),
        ancestors.slice(1),
        root,
        elementsMap
      );
    }
    case 'not': {
      return !evaluateSchemaTarget(
        rec.target ?? rec.inner,
        type,
        groups,
        ancestors,
        root,
        elementsMap
      );
    }
    case 'and': {
      const list = Array.isArray(rec.targets) ? rec.targets : [];

      return list.every((child) =>
        evaluateSchemaTarget(child, type, groups, ancestors, root, elementsMap)
      );
    }
    case 'or': {
      const list = Array.isArray(rec.targets) ? rec.targets : [];

      return list.some((child) =>
        evaluateSchemaTarget(child, type, groups, ancestors, root, elementsMap)
      );
    }
    default: {
      return true;
    }
  }
};

const VALUE_KIND_CHECKERS: Readonly<
  Record<string, (value: unknown, values?: readonly unknown[]) => boolean>
> = {
  array: (value) => Array.isArray(value),
  boolean: (value) => typeof value === 'boolean',
  counter: (value) => typeof value === 'number' && Number.isFinite(value),
  enum: (value, values) =>
    Array.isArray(values) ? values.includes(value) : true,
  number: (value) => typeof value === 'number' && Number.isFinite(value),
  object: (value) => isPlainRecord(value),
  set: (value) => Array.isArray(value),
  string: (value) => typeof value === 'string',
};

export const validatePropertyValueStrict = (
  prop: CompiledMigrationProperty,
  value: unknown,
  keyLabel: string,
  nodeKind: 'element' | 'text'
): void => {
  const { kind, validate, values } = prop.value;
  const check = VALUE_KIND_CHECKERS[kind];

  if (check && !check(value, values)) {
    throw new Error(
      `Editor ${nodeKind} property "${keyLabel}" must be ${kind}.`
    );
  }
  if (validate && !validate(value)) {
    throw new Error(
      `Editor ${nodeKind} property "${keyLabel}" fails custom property validation.`
    );
  }
};

export const isValueValidForProperty = (
  prop: CompiledMigrationProperty,
  value: unknown
): boolean => {
  try {
    const keyLabel =
      typeof prop.key === 'string' ? prop.key : `${prop.key.prefix}*`;

    validatePropertyValueStrict(prop, value, keyLabel, prop.placement);

    return true;
  } catch {
    return false;
  }
};

export const lowerSchemaTargetSpec = (
  targetSpec: unknown,
  resolveRef: (ref: unknown) => string | undefined
): unknown => {
  if (!targetSpec || typeof targetSpec !== 'object') return targetSpec;
  const lowerFn =
    targetResolvers.get(targetSpec) ??
    (targetSpec as Record<PropertyKey, unknown>)[TARGET_LOWER_SYMBOL];

  if (typeof lowerFn === 'function') {
    return (lowerFn as (resolve: (s: unknown) => string | undefined) => object)(
      resolveRef
    );
  }
  if (!isPlainRecord(targetSpec)) return targetSpec;
  if (targetSpec.kind === 'parent' || targetSpec.kind === 'not') {
    const inner = targetSpec.target ?? targetSpec.inner;

    return {
      ...targetSpec,
      ...(targetSpec.target !== undefined
        ? { target: lowerSchemaTargetSpec(inner, resolveRef) }
        : {}),
      ...(targetSpec.inner !== undefined
        ? { inner: lowerSchemaTargetSpec(inner, resolveRef) }
        : {}),
    };
  }
  if (
    (targetSpec.kind === 'and' || targetSpec.kind === 'or') &&
    Array.isArray(targetSpec.targets)
  ) {
    return {
      ...targetSpec,
      targets: targetSpec.targets.map((t) =>
        lowerSchemaTargetSpec(t, resolveRef)
      ),
    };
  }

  return targetSpec;
};

export const parseRecordSets = (
  rawRecords: Record<string, unknown>,
  recordSets: Map<string, CompiledRecordSetSpec>
): void => {
  for (const [setName, rawSet] of Object.entries(rawRecords)) {
    const namedBy =
      isPlainRecord(rawSet) &&
      isPlainRecord(rawSet.namedBy) &&
      typeof rawSet.namedBy.set === 'string' &&
      typeof rawSet.namedBy.names === 'function'
        ? {
            names: rawSet.namedBy.names as (
              record: Record<string, unknown>
            ) => readonly string[],
            set: rawSet.namedBy.set,
          }
        : undefined;

    recordSets.set(setName, namedBy ? { namedBy } : {});
  }
};

export const collectAncestorTypes = (
  rootChildren: readonly Descendant[],
  path: Path
): readonly string[] => {
  const ancestors: string[] = [];
  let cur: readonly Descendant[] = rootChildren;

  for (let i = 0; i < path.length - 1; i += 1) {
    const node = cur[path[i]];

    if (!isElementNode(node)) break;
    ancestors.unshift(node.type);
    cur = node.children;
  }

  return ancestors;
};
