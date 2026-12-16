import {
  type AnyPlugin,
  type CompiledKit,
  createEditor,
  createKit,
  type Descendant,
  type DocumentValue,
  type Editor,
  type EditorJsonValue,
  isElementNode,
  isTextNode,
} from '../core';

export interface CompiledDocumentIR {
  readonly blockCount: number;
  readonly elementTypes: readonly string[];
  readonly textLength: number;
  readonly version: 1;
}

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

export type EditorPropertyTypes = Readonly<Record<string, unknown>>;

export type EditorSchemaContractEntry<TValue> = Readonly<{
  key: string;
  value: TValue;
}>;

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

export type EditorSchemaContractContentRoot = Readonly<{
  content: EditorSchemaContractContentProgram;
  ownership: 'inline' | 'shared' | 'unique' | (string & {});
  structure?: 'list' | 'set' | (string & {});
}>;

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

export type EditorSchemaContractElement = Readonly<{
  behavior: EditorSchemaContractElementBehavior;
  content: EditorSchemaContractContentProgram | null;
  contentRoots: ReadonlyArray<
    EditorSchemaContractEntry<EditorSchemaContractContentRoot>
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

export type EditorSchemaContractRoot = Readonly<{
  content: EditorSchemaContractContentProgram;
  name: string | null;
}>;

export type EditorSchemaContractPropertyDescriptor = Readonly<{
  default?: EditorJsonValue;
  generated?: boolean;
  item?: EditorSchemaContractPropertyDescriptor;
  kind:
    | 'boolean'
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

export type EditorSchemaContractProperty = Readonly<{
  descriptor: EditorSchemaContractPropertyDescriptor;
  exclusiveGroupIds: readonly string[];
  id: string;
  key: string | Readonly<{ prefix: string }>;
  lifecycle: Readonly<{
    unique?: boolean;
    [key: string]: unknown;
  }>;
  placement?: 'element' | 'text';
  role?: 'content' | 'metadata' | (string & {});
  [key: string]: unknown;
}>;

export type EditorSchemaContract = Readonly<{
  elements: Readonly<{
    byType: readonly EditorSchemaContractElement[];
    groups: ReadonlyArray<EditorSchemaContractEntry<readonly string[]>>;
  }>;
  fingerprint: string;
  formatVersion: number;
  identity: Readonly<Record<string, unknown>>;
  primaryRoot: EditorSchemaContractRoot;
  properties: Readonly<{
    byId: readonly EditorSchemaContractProperty[];
    textAllowedByParentType: ReadonlyArray<
      readonly [string, readonly string[]]
    >;
  }>;
  roots: readonly EditorSchemaContractRoot[];
  storageRevision?: 1 | 2 | 3 | 4;
  unknown: Readonly<Record<string, unknown>>;
  version?: 1;
}>;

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

export type EditorSchemaContractChange = Readonly<{
  from?: string;
  impact: 'compatible' | 'migration-required';
  kind: EditorSchemaContractChangeKind;
  path: string;
  to?: string;
}>;

export type EditorSchemaContractDiff = Readonly<{
  added?: readonly string[];
  changed?: readonly string[];
  changes: readonly EditorSchemaContractChange[];
  fromFingerprint: string;
  removed?: readonly string[];
  requiresMigration: boolean;
  toFingerprint: string;
}>;

export function isNominalPluginDescriptor(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { key?: unknown }).key === 'string' &&
    typeof (value as { configure?: unknown }).configure === 'function'
  );
}

const DEFAULT_CONTENT_PROGRAM: EditorSchemaContractContentProgram =
  Object.freeze({
    allowedElementTypes: [] as readonly string[],
    allowsText: true,
    allowsUnknownElements: false,
    defaultPlan: Object.freeze({ kind: 'text' as const }),
    max: null,
    min: 0,
  });

export function readEditorSchemaContract(
  plugins: readonly AnyPlugin[]
): EditorSchemaContract {
  const kit = createKit(plugins);
  const byType: EditorSchemaContractElement[] = [];
  for (const entry of kit.pluginsOrdered) {
    const { node } = entry.handle.spec;
    if (!node) continue;
    const type = node.type ?? entry.key;
    const isVoid = Boolean(node.void);
    const isInline = Boolean(node.inline);
    byType.push({
      behavior: {
        atom: isVoid,
        inline: isInline,
        isolating: false,
        markableVoid: false,
        object: isVoid,
        readOnly: false,
        selectable: true,
        void: isVoid,
        voidKind: isVoid ? (isInline ? 'inline' : 'block') : null,
      },
      content: node.content
        ? { ...DEFAULT_CONTENT_PROGRAM, expression: node.content }
        : DEFAULT_CONTENT_PROGRAM,
      contentRoots: [],
      construction: { materializedPropertyIds: [], propertyIds: [] },
      groups: [],
      ...(isInline ? { inline: true } : {}),
      propertyIds: [],
      slice: { preserveContext: false, replaceWhenCovered: false },
      type,
      ...(isVoid ? { void: true } : {}),
    });
  }
  const typesKey = byType
    .map((e) => e.type)
    .sort()
    .join(',');
  const primaryRoot: EditorSchemaContractRoot = {
    content: {
      ...DEFAULT_CONTENT_PROGRAM,
      allowedElementTypes: byType.map((e) => e.type),
      allowsText: false,
    },
    name: null,
  };
  return {
    elements: { byType, groups: [] },
    fingerprint: `vnext:${typesKey}`,
    formatVersion: 1,
    identity: {},
    primaryRoot,
    properties: { byId: [], textAllowedByParentType: [] },
    roots: [primaryRoot],
    storageRevision: 4,
    unknown: {},
    version: 1,
  };
}

export function diffEditorSchemaContracts(
  before: EditorSchemaContract,
  after: EditorSchemaContract
): EditorSchemaContractDiff {
  const beforeTypes = new Set(before.elements.byType.map((e) => e.type));
  const afterTypes = new Set(after.elements.byType.map((e) => e.type));
  const changes: EditorSchemaContractChange[] = [];
  const added: string[] = [];
  const removed: string[] = [];

  for (const t of afterTypes) {
    if (!beforeTypes.has(t)) {
      added.push(t);
      changes.push({
        impact: 'compatible',
        kind: 'element-added',
        path: `elements.${t}`,
        to: t,
      });
    }
  }
  for (const t of beforeTypes) {
    if (!afterTypes.has(t)) {
      removed.push(t);
      changes.push({
        from: t,
        impact: 'migration-required',
        kind: 'element-removed',
        path: `elements.${t}`,
      });
    }
  }
  return {
    added,
    changed: [],
    changes,
    fromFingerprint: before.fingerprint,
    removed,
    requiresMigration: changes.some((c) => c.impact === 'migration-required'),
    toFingerprint: after.fingerprint,
  };
}

export function compileEditor(
  plugins: readonly AnyPlugin[],
  initialValue?: DocumentValue | readonly Descendant[]
): {
  readonly contract: EditorSchemaContract;
  readonly create: (value?: DocumentValue | readonly Descendant[]) => Editor;
  readonly kit: CompiledKit;
} {
  const kit = createKit(plugins);
  const contract = readEditorSchemaContract(plugins);
  return {
    contract,
    create: (value) =>
      createEditor(
        kit,
        value ??
          initialValue ?? [{ children: [{ text: '' }], type: 'paragraph' }]
      ),
    kit,
  };
}
