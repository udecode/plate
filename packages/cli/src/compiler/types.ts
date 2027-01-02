import type { Json } from 'platejs/core';

import type { EditorPropertyTypes } from './property-types';
import type {
  EditorSchemaContractIdentity,
  SchemaPropertyKey,
  SchemaTarget,
} from './schema-targets';

export type { EditorPropertyTypes } from './property-types';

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
        properties?: Readonly<Record<string, Json>>;
        type: string;
      }>
    | Readonly<{ kind: 'text' }>
    | null;
  expression?: string;
  max: number | null;
  min: number;
  prefix?: ReadonlyArray<
    Readonly<{
      properties: Readonly<Record<string, Json>>;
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
  default?: Json;
  generated?: boolean;
  item?: EditorSchemaContractPropertyDescriptor;
  kind:
    | 'array'
    | 'boolean'
    | 'counter'
    | 'enum'
    | 'json'
    | 'number'
    | 'object'
    | 'set'
    | 'string'
    | (string & {});
  omitDefault?: boolean;
  required?: boolean;
  validationVersion?: number;
  values?: readonly Json[];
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
