import type { Schema } from '../kernel/model';
import { defineFacet } from './facet';
import type { CompiledPlugins } from './plugin';
import type { Json, NodeJSON } from './types';

/** What a property of an element or a mark may hold. */
export interface PropertySchema {
  readonly kind?:
    | 'string'
    | 'number'
    | 'boolean'
    | 'array'
    | 'object'
    | 'json'
    | 'enum';
  readonly values?: readonly string[];
  readonly required?: boolean;
  /** Types of the elements that can have it. All of them when omitted. */
  readonly targets?: readonly string[];
  /** Types of elements that cannot have it. */
  readonly exclude?: readonly string[];
  /** When true, initial documents fail creation if this property fails validation. */
  readonly strictInitial?: boolean;
  readonly validate?: (value: unknown) => boolean;
}
/** What an element may hold and how edits treat it. */
export interface NodeSchema {
  readonly type: string;
  /**
   * An expression over types and groups, such as `block+` or `(text|inline)*`. A name that no plugin defines drops out
   * of a choice. Text and inline elements when omitted.
   */
  readonly content?: string;
  /** Groups it belongs to, separated by spaces. `inline` or `block` when omitted. An empty text is no group. */
  readonly group?: string;
  readonly inline?: boolean;
  readonly void?: boolean;
  /** Edits at its edges do not reach out of it, as in a table cell. */
  readonly isolating?: boolean;
  /** Marks that its text can have. All of them when omitted. */
  readonly marks?: readonly string[];
  /** Properties of an element that a repair makes. */
  readonly defaults?: Readonly<Record<string, Json>>;
  readonly properties?: Readonly<Record<string, PropertySchema>>;
  /** False keeps a click from selecting it as a whole. */
  readonly selectable?: boolean;
  readonly pluginKey?: string;
}
/** Schema definition for a text mark property and its value or set storage mode. */
export interface MarkSchema extends PropertySchema {
  /** `set` lets several values stand on the same text, as for comments. */
  readonly holds?: 'value' | 'set';
}
/** Allowlist of exact names or prefixes for document record collections. */
export interface RecordSchema {
  readonly names?: readonly string[];
  readonly prefixes?: readonly string[];
}
/** Declarative schema contribution describing elements, marks, properties, records, and roots. */
export interface SchemaDefinition {
  /** The element of the plugin itself. Its type is that of the plugin when omitted. */
  readonly element?: Omit<NodeSchema, 'type'> & { readonly type?: string };
  readonly elements?: Readonly<Record<string, Omit<NodeSchema, 'type'>>>;
  readonly marks?: Readonly<Record<string, MarkSchema>>;
  /** Properties of elements. */
  readonly properties?: Readonly<Record<string, PropertySchema>>;
  /** Collections of records the document may have. Without any, all are allowed. */
  readonly records?: RecordSchema;
  /** What the document holds. `block+` when omitted. */
  readonly root?: string;
  /** What other roots hold, as the shapes of a board. The kernel lets each root have what any of them can. */
  readonly roots?: Readonly<Record<string, string>>;
  /** How the schema treats undeclared element types and marks. `'preserve'` keeps unknown nodes intact. */
  readonly unknown?: 'reject' | 'preserve';
}
export type SchemaInput =
  | SchemaDefinition
  | ((
      context: Readonly<{ typeOf: (pluginKey: string) => string | undefined }>
    ) => SchemaDefinition);
/** The schemas of all plugins as one. */
export interface EditorSchema {
  readonly nodes: ReadonlyMap<string, NodeSchema>;
  readonly marks: ReadonlyMap<string, MarkSchema>;
  /** Properties of elements by name. The first one for a type of element counts. */
  readonly properties: ReadonlyMap<string, readonly PropertySchema[]>;
  /** Without any, all collections are allowed. */
  readonly records: readonly RecordSchema[];
  /** `block+` when omitted. */
  readonly root?: string | undefined;
  readonly roots: Readonly<Record<string, string>>;
  /** The same in the words of the kernel. */
  kernel(schema: EditorSchema): KernelParts;
  /**
   * The properties and marks of a node that are not allowed, and those that it misses. `only` names the ones to look at.
   */
  invalid(
    schema: EditorSchema,
    node: NodeJSON,
    only?: readonly string[]
  ): readonly string[];
}
type KernelParts = Omit<Schema, 'id' | 'rules'>;
/** The schema while the plugins add to it. */
export interface SchemaDraft extends EditorSchema {
  readonly nodes: Map<string, NodeSchema>;
  readonly marks: Map<string, MarkSchema>;
  readonly properties: Map<string, readonly PropertySchema[]>;
  readonly records: RecordSchema[];
  root?: string | undefined;
  roots: Readonly<Record<string, string>>;
  kernel: EditorSchema['kernel'];
  invalid: EditorSchema['invalid'];
}

/** What an element holds when its schema does not say. */
export const CONTENT = '(text|inline)*';
export const PARAGRAPH = 'paragraph';
export const ROOT = 'block+';

/** What the documents of an editor may hold. `schemaContribution` adds to it. */
export const schemaFacet =
  /*#__PURE__*/
  defineFacet<
    (draft: SchemaDraft, plugins: CompiledPlugins) => void,
    EditorSchema
  >('schema', (entries, plugins) => {
    const draft: SchemaDraft = {
      // A repair takes the first block type that fits, and that should be a paragraph.
      nodes: new Map([[PARAGRAPH, { type: PARAGRAPH }]]),
      marks: new Map(),
      properties: new Map(),
      records: [],
      roots: {},
      // Paragraphs alone need no conversion.
      kernel: () => ({
        nodes: { [PARAGRAPH]: { group: 'block', content: 'text*' } },
        marks: {},
        roots: { primary: ROOT, named: {} },
        validate: () => [],
      }),
      invalid: () => [],
    };
    for (const add of entries) add(draft, plugins);
    return draft;
  });
