import type { DocumentChange, JsonEditorValue } from '../core/document-change';
import type { AnyEditor } from './editor';
import type { EditorJsonValue } from './json';
import type { EditorSchemaIdentity } from './schema';

/** Machine-readable error codes thrown by schema-lens construction, graph routing, and translation. */
export type SchemaLensErrorCode =
  | 'ambiguous-path'
  | 'ambiguous-version'
  | 'duplicate-version'
  | 'field-collision'
  | 'id-collision'
  | 'invalid-conversion'
  | 'invalid-lens'
  | 'invalid-target'
  | 'missing-version'
  | 'no-path'
  | 'unwrap-mismatch';

/** Target selector for field-level schema-lens combinators (`renameField`, `convertValue`). */
export type SchemaFieldTarget =
  | Readonly<{
      element: string | readonly string[];
      mark?: never;
      recordSet?: never;
    }>
  | Readonly<{
      element?: never;
      mark: true;
      recordSet?: never;
    }>
  | Readonly<{
      element?: never;
      mark?: never;
      recordSet: string;
    }>;

/** Target selector for `defaultField` (element properties and `#1` record fields). */
export type SchemaDefaultFieldTarget =
  | Readonly<{
      element: string | readonly string[];
      recordSet?: never;
    }>
  | Readonly<{
      element?: never;
      recordSet: string;
    }>;

/** Configuration for `renameField`. */
export type RenameFieldSpec = SchemaFieldTarget &
  Readonly<{
    from: string;
    to: string;
  }>;

/** Backward handling mode for `defaultField` when projecting from newer to older schemas. */
export type DefaultFieldBackwardMode = 'elide-default' | 'preserve' | 'strip';

/** Configuration for `defaultField`. */
export type DefaultFieldSpec = SchemaDefaultFieldTarget &
  Readonly<{
    /**
     * How backward translation (`new -> old`) handles `field`.
     * - `'strip'` (default, Cambria `addProperty`): removes `field` for older schemas that do not declare it.
     * - `'elide-default'`: removes `field` only when equal to `value`, preserving non-default values.
     * - `'preserve'`: keeps `field` unchanged on backward translation.
     */
    backward?: DefaultFieldBackwardMode;
    field: string;
    value: EditorJsonValue;
  }>;

/** Configuration for `wrapNode`. */
export type WrapNodeSpec = Readonly<{
  element: string;
  wrapper: string;
  wrapperProps?: Readonly<Record<string, EditorJsonValue>>;
}>;

/** Configuration for `convertValue`. */
export type ConvertValueSpec = SchemaFieldTarget &
  Readonly<{
    backward: (value: EditorJsonValue) => EditorJsonValue;
    field: string;
    forward: (value: EditorJsonValue) => EditorJsonValue;
    /**
     * When targeting a `#1` `recordSet`, set `true` to map `forward`/`backward`
     * over each item of a set-valued (`property.set`) field rather than the whole
     * scalar field value (default `false`).
     */
    set?: boolean;
  }>;

/** Configuration for `renameElement`. */
export type RenameElementSpec = Readonly<{
  from: string;
  to: string;
}>;

/** Configuration for `renameRecordSet`. */
export type RenameRecordSetSpec = Readonly<{
  from: string;
  to: string;
}>;

/** Opaque handle representing a composable, reversible Cambria-style schema lens. */
export type SchemaLens = Readonly<{
  readonly name?: string;
  readonly '~schemaLens.handle': true;
}>;

/** Options for `translateDocumentChangeWithSchemaLens`. */
export type TranslateDocumentChangeWithSchemaLensOptions = Readonly<{
  /** Document before `change` in the source schema. */
  base: JsonEditorValue;
  /** Canonical V4 `DocumentChange` in the source schema. */
  change: DocumentChange;
  /** Schema lens mapping source schema to target schema. */
  lens: SchemaLens;
  /**
   * Optional authoritative document before `change` in the target schema.
   * Preserves target-only fields, wrapper IDs, and sibling nodes outside the lens domain.
   */
  targetBase?: JsonEditorValue;
}>;

/** Version node descriptor registered in `defineSchemaLensGraph`. */
export type SchemaVersionInput =
  | Readonly<{
      createEditor: () => AnyEditor;
      id: string;
      identity?: never;
      schema?: never;
    }>
  | Readonly<{
      createEditor?: never;
      id: string;
      identity?: EditorSchemaIdentity;
      schema: string;
    }>;

/** Directed reversible edge connecting two schema versions in `defineSchemaLensGraph`. */
export type SchemaLensEdge = Readonly<{
  from: string;
  lens: SchemaLens;
  to: string;
}>;

/** Resolved metadata for one schema version registered in a `SchemaLensGraph`. */
export type ResolvedSchemaVersion = Readonly<{
  id: string;
  identity: EditorSchemaIdentity | null;
  schema: string;
}>;

/** Immutable cycle-free graph of schema versions and reversible `SchemaLens` edges. */
export type SchemaLensGraph = Readonly<{
  has: (ref: string | EditorSchemaIdentity) => boolean;
  resolve: (
    from: string | EditorSchemaIdentity,
    to: string | EditorSchemaIdentity
  ) => SchemaLens | null;
  version: (ref: string | EditorSchemaIdentity) => ResolvedSchemaVersion | null;
  versions: () => readonly ResolvedSchemaVersion[];
  readonly '~schemaLensGraph.handle': true;
}>;
