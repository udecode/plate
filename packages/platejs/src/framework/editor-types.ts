import type {
  SchemaPropertyKey,
  EditorSchemaContractIdentity,
} from '../compiler';
import type {
  Range,
  Descendant,
  EditorDocumentRecords,
  ElementNode,
  Path,
  Commit,
  DocumentValue,
  Editor,
  TextNode,
  EditorJsonValue,
  Point,
  Transaction,
} from '../core';
import type { RootPluginHandle } from './plugin-definition';
import type { PropertyFieldOptions } from './schema';

/** Whether the current runtime executes on an Apple macOS/iOS platform. */
export const IS_APPLE: boolean =
  /*#__PURE__*/
  (() => {
    const nav = (
      globalThis as {
        readonly navigator?: {
          readonly platform?: string;
          readonly userAgent?: string;
        };
      }
    ).navigator;
    if (
      nav &&
      /(Mac|iPhone|iPod|iPad)/i.test(nav.platform || nav.userAgent || '')
    ) {
      return true;
    }
    return (
      typeof process !== 'undefined' &&
      typeof process?.platform === 'string' &&
      process.platform === 'darwin'
    );
  })();
/** Active editor selection, including text ranges and optional grid or root metadata. */
export type Selection =
  | import('../core').Selection
  | (Range & {
      readonly grid?: any;
      readonly kind?: string;
      readonly root?: string;
      readonly [key: string]: unknown;
    });

/** Read-only array of top-level document descendant nodes. */
export type Value = readonly Descendant[];
/** Stable identifier uniquely referencing a node in an editor document. */
export type NodeKey = import('../core').NodeKey | string;
/** Structured document payload holding children, metadata, records, and secondary roots. */
export type EditorDocumentValue<
  V extends readonly Descendant[] = Value,
  TRoots extends Readonly<Record<string, readonly Descendant[]>> = Readonly<
    Record<string, readonly Descendant[]>
  >,
> = {
  readonly children: V;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly records?: EditorDocumentRecords;
  readonly roots?: TRoots;
};
/** Accepted initial document input: node array, document value, or persisted envelope. */
export type InitialValue<
  V = Value,
  TRoots extends Readonly<Record<string, readonly Descendant[]>> = Readonly<
    Record<string, readonly Descendant[]>
  >,
> =
  | V
  | EditorDocumentValue<V extends readonly Descendant[] ? V : Value, TRoots>
  | PersistedDocument<V extends readonly Descendant[] ? V : Value, TRoots>;
/** Extracts the typed ElementNode union associated with a plugin handle. */
export type ElementOf<T> = T extends { readonly __nodeType?: infer N }
  ? N extends ElementNode
    ? N
    : ElementNode
  : ElementNode;
/** Produces an ElementNode narrowed to a plugin's node type or intersected with extra fields. */
export type ElementWith<T = Record<string, unknown>> = T extends {
  readonly __nodeType?: infer N;
}
  ? N extends ElementNode
    ? N
    : ElementNode
  : ElementNode & T;

/** Resolvable reference to a tracked document position with an explicit release handle. */
export type Anchor<T = any> = {
  readonly release: () => void;
  readonly resolve: (editor?: any) => T | null;
  readonly [key: string]: unknown;
};
/** Numeric or directional offset describing a position relative to an anchor. */
export type RelativeAnchorOffset =
  | number
  | Readonly<{
      readonly bottom?: number;
      readonly dx?: number;
      readonly dy?: number;
      readonly left?: number;
      readonly right?: number;
      readonly textAnchor?: any;
      readonly top?: number;
    }>;
/** Document node locator accepting either a tree Path or an ElementNode reference. */
export type NodeTarget = Path | ElementNode;
/** Minimal key or name handle identifying a registered plugin. */
export type PluginReference = {
  readonly key?: string;
  readonly name?: string;
};
/** Committed transaction summary optionally carrying the resulting document value. */
export type EditorCommit<V = Value> = Commit & {
  readonly value?: V;
};

/** Anonymous or named schema identifier with optional version and fingerprint. */
export type EditorSchemaIdentity =
  | Readonly<{
      readonly fingerprint?: string;
      readonly kind: 'anonymous';
      readonly version?: number;
      readonly [key: string]: unknown;
    }>
  | Readonly<{
      readonly fingerprint?: string;
      readonly kind: 'named';
      readonly name: string;
      readonly version?: number;
      readonly [key: string]: unknown;
    }>
  | Readonly<{
      readonly fingerprint?: string;
      readonly kind?: string;
      readonly name?: string;
      readonly version?: number;
      readonly [key: string]: unknown;
    }>;

/** Point-in-time snapshot of document children, selection, metadata, and version. */
export type EditorSnapshot<V = Value> = Readonly<{
  readonly children: V;
  readonly meta?: DocumentValue['meta'];
  readonly records?: DocumentValue['records'];
  readonly roots?: DocumentValue['roots'];
  readonly selection?: Selection | null;
  readonly version?: number;
}>;

/** Transaction instance or builder callback used to construct editor mutations. */
export type EditorTransactionSpecBuilder<TEditor = Editor> =
  | import('../core').Transaction
  | (((tx: import('../core').Transaction, editor: TEditor) => void) & {
      readonly nodes: import('../core').Transaction['nodes'];
      readonly selection: import('../core').Transaction['selection'];
      readonly [key: string]: unknown;
    });

/** Inferred top-level element list type for an editor plugin tuple. */
export type EditorValueFromPlugins<
  _TPlugins extends readonly unknown[] = readonly unknown[],
> = readonly ElementNode[];

/** Extracts the ElementNode union present within a descendant tuple or array. */
export type ElementIn<V extends readonly unknown[]> =
  V extends ReadonlyArray<infer TItem>
    ? Extract<TItem, ElementNode> extends never
      ? ElementNode
      : Extract<TItem, ElementNode>
    : ElementNode;

/** Parameterized headless plugin handle type with key, options, node, commands, API, and state. */
export type BasePlugin<
  TKeyOrConfig = string,
  TOptions = Record<string, unknown>,
  TNode extends ElementNode | TextNode = ElementNode,
  TCommands extends Record<string, (...args: any[]) => any> = Record<
    string,
    (...args: any[]) => any
  >,
  TApi extends object = Record<string, unknown>,
  TState extends object = Record<string, unknown>,
> = import('../core').PluginHandle<
  TKeyOrConfig extends string
    ? TKeyOrConfig
    : TKeyOrConfig extends { readonly name: infer N extends string }
      ? N
      : string,
  TOptions,
  TNode,
  TCommands,
  TApi,
  TState,
  TKeyOrConfig extends string
    ? { readonly key: TKeyOrConfig; readonly name: TKeyOrConfig }
    : TKeyOrConfig
>;

/** Swappable plugin compartment wrapper keyed under a compartment namespace. */
export type PluginCompartmentValue<
  TKey extends string = string,
  TInput = import('../core').AnyPlugin,
> = import('../core').AnyPlugin & {
  readonly __compartmentInput?: TInput;
  readonly key: `compartment:${TKey}`;
  readonly name: `compartment:${TKey}`;
};

/** Schema property descriptor for arbitrary JSON-serializable node attributes. */
export interface PropertyJsonDescriptor<
  TValue = EditorJsonValue,
  TOptions = PropertyFieldOptions | undefined,
> {
  readonly __valueType?: TValue;
  readonly kind: 'json';
  readonly opts?: TOptions;
  readonly [key: string]: unknown;
}

/** Schema property descriptor for deduplicated array or set node attributes. */
export interface PropertySetDescriptor<
  TItem = unknown,
  TOptions = PropertyFieldOptions | undefined,
> {
  readonly __valueType?: ReadonlyArray<
    TItem extends {
      readonly __valueType?: infer V;
    }
      ? V
      : TItem
  >;
  readonly item: TItem;
  readonly kind: 'set';
  readonly opts?: TOptions;
  readonly [key: string]: unknown;
}

/** Typed handle referencing a declared element or text property in a schema. */
export type SchemaPropertyHandle<
  TKey extends SchemaPropertyKey = SchemaPropertyKey,
  TValue = unknown,
  TPlacement extends 'element' | 'text' = 'element' | 'text',
> = Readonly<{
  readonly __valueType?: TValue;
  readonly id: string;
  readonly key: TKey;
  readonly kind: 'schema-property';
  readonly placement: TPlacement;
}>;

/** Union of element type names declared on a schema handle. */
export type SchemaElementTypes<TSchema = unknown> = TSchema extends {
  readonly __schemaElements?: infer E extends Record<string, unknown>;
}
  ? Extract<keyof E, string>
  : string;

/** Union of text mark property keys declared on a schema handle. */
export type SchemaTextPropertyKeys<TSchema = unknown> = TSchema extends {
  readonly __schemaTextProps?: infer P extends Record<string, unknown>;
}
  ? Extract<keyof P, string>
  : string;

/** Text node type permitted by an editor schema. */
export type SchemaText<_TSchema = unknown> = TextNode;

/** Element node type narrowed to one or all element types declared in a schema. */
export type SchemaElementFor<
  TSchema = unknown,
  TType extends string = SchemaElementTypes<TSchema>,
> = string extends TType
  ? ElementNode
  : TType extends string
    ? ElementNode & { readonly type: TType }
    : ElementNode;

/** Union of element and text nodes permitted by an editor schema. */
export type SchemaDescendant<TSchema = unknown> =
  | SchemaElementFor<TSchema>
  | SchemaText<TSchema>;

/** Plugin handle carrying a compiled editor schema and its element and mark types. */
export type EditorSchemaHandle<
  TElements extends Record<string, unknown> = Record<string, unknown>,
  TTextProps extends Record<string, unknown> = Record<string, unknown>,
> = RootPluginHandle & {
  readonly __schemaElements?: TElements;
  readonly __schemaTextProps?: TTextProps;
  readonly schema: Record<string, unknown>;
};

/** Any plugin instance accepted in a headless editor plugin array. */
export type BasePluginInput = import('../core').AnyPlugin;
/** Core transaction passed to plugin commands, rules, and mutation hooks. */
export type PluginTransaction = import('../core').Transaction;
/** Typed transaction context for applying updates against an editor document. */
export type EditorUpdateTransaction<
  _V = any,
  _TPlugins = any,
> = import('../core').Transaction;
/** Application-level schema metadata describing version, properties, and root rules. */
export type EditorApplicationSchema = Readonly<{
  readonly fingerprint?: string;
  readonly id: string;
  readonly kind?: 'anonymous' | 'named';
  readonly overrides?: any;
  readonly properties?: any;
  readonly root?: any;
  readonly version: number;
  readonly [key: string]: unknown;
}>;
/** Component renderer function signature for rendering document nodes. */
export type NodeComponent<TProps = any> = (props: TProps) => any;

/** Configuration options for creating a lensed or authored view over an editor. */
export interface EditorViewOptions {
  readonly authored?: {
    readonly intent?: unknown;
    readonly mode?: unknown;
    readonly preview?: unknown;
    readonly proposeOnly?: boolean;
    readonly [key: string]: unknown;
  };
  readonly authorId?: string;
  readonly lens?: unknown;
  readonly proposeOnly?: boolean;
  readonly readOnly?: boolean;
  readonly root?: string | null;
  readonly writePolicy?: 'propose-only' | (string & {});
  readonly [key: string]: unknown;
}

/** Location and selection options controlling where and how nodes are inserted. */
export interface NodeInsertOptions {
  readonly at?: import('../core').Location;
  readonly select?: boolean;
}

/** Range or widget decoration entry attaching attributes to rendered editor content. */
export type Decoration<_T = any> =
  | {
      readonly anchor?: Point;
      readonly attributes: DecorationAttributes;
      readonly focus?: Point;
      readonly key?: string;
      readonly kind?: 'mark';
      readonly range: Range;
      readonly [key: string]: unknown;
    }
  | {
      readonly anchor?: Point;
      readonly attributes?: DecorationAttributes;
      readonly focus?: Point;
      readonly key?: string;
      readonly kind: 'node' | 'widget';
      readonly range?: Range;
      readonly [key: string]: unknown;
    };

/** Read-only key-value attribute record applied by a decoration. */
export type DecorationAttributes = Readonly<Record<string, unknown>>;
/** Observer and reader descriptor that produces decorations for an editor. */
export type DecorationSource<TEditor = Editor, _TWidget = unknown> = {
  readonly getDecorations?: () => readonly unknown[];
  readonly id?: string;
  readonly observe?: (ctx: {
    readonly editor?: TEditor;
    readonly refresh: (opts?: any) => void;
    readonly store?: any;
  }) => any;
  readonly read: (ctx: {
    readonly editor: TEditor;
    readonly entry: readonly [Descendant, Path];
  }) => ReadonlyArray<Decoration<_TWidget>>;
  readonly subscribe?: (listener: () => void) => () => void;
};
/** JSON-serializable editor document value or descendant array. */
export type JsonEditorValue = DocumentValue | readonly Descendant[];
/** Decoration targeting an inline range to apply transient mark attributes. */
export type MarkDecoration = Extract<Decoration, { readonly kind?: 'mark' }> & {
  readonly mark?: string;
};

/** Pattern-matching rule that transforms typed or inserted text inside an editor. */
export interface BaseInputRule<TMatch = any> {
  readonly apply?: (
    ctx: {
      readonly editor: Editor;
      readonly decline: () => void;
      readonly next: (value?: unknown) => void;
      readonly tx: import('../core').Transaction;
      readonly [key: string]: unknown;
    },
    match: any
  ) => any;
  readonly followUp?: (
    this: BaseInputRule<TMatch>,
    ctx: { readonly editor: Editor; readonly tx: Transaction },
    match: NonNullable<TMatch>
  ) => unknown;
  readonly enabled?: (context: InsertDataInputRuleReadContext) => boolean;
  readonly match?: RegExp;
  readonly on?: 'break' | 'paste' | 'space' | (string & {});
  readonly resolve?: (
    context: InsertDataInputRuleReadContext
  ) => TMatch | undefined;
  readonly run?: (
    editor: Editor,
    match: RegExpMatchArray,
    point: Point,
    context?: ReturnType<typeof import('../core/input-rules').inputContext>
  ) => boolean | void;
  readonly target?: string;
  readonly trigger?: string | RegExp | readonly string[];
  readonly [key: string]: unknown;
}

/** Context passed to input rules evaluating pasted or inserted data. */
export interface InsertDataInputRuleReadContext {
  readonly isCollapsed?: boolean;
  readonly plugin: { readonly name: string };
  readonly getBlockEntry: () => readonly [ElementNode, Path] | undefined;
  readonly getBlockStartRange: () => Range;
  readonly getBlockStartText: () => string;
  readonly getCharBefore: () => string | undefined;
  readonly getCharAfter: () => string | undefined;
  readonly pointAt: (offset: number) => Point;
  readonly data: any;
  readonly editor: Editor & {
    plugin(key: string): import('../core').PluginInstanceAccess;
  };
  readonly point: Point;
  readonly text: string;
}
/** Visual marker style and optional label for a single list nesting depth. */
export type ListLevel = {
  readonly label?: string;
  readonly style: string;
};
/** Indexed map of list level definitions by depth. */
export type ListLevels = Readonly<Record<string, ListLevel>> & {
  readonly [index: number]: ListLevel;
};
/** Script mark mode selecting either subscript or superscript. */
export type ScriptValue = 'sub' | 'sup';
/** Text casing mode applied by formatting capitalization commands. */
export type TextCapitalization =
  | 'capitalize'
  | 'lowercase'
  | 'none'
  | 'title'
  | 'uppercase';

/** Versioned storage envelope wrapping an editor document value and format metadata. */
export interface PersistedDocument<
  TValue = Value,
  TRoots extends Readonly<Record<string, readonly Descendant[]>> = Readonly<
    Record<string, readonly Descendant[]>
  >,
> {
  readonly document: TValue extends readonly Descendant[]
    ? EditorDocumentValue<TValue, TRoots>
    : TValue;
  readonly format?: string;
  readonly meta?: Readonly<Record<string, unknown>>;
  readonly records?: EditorDocumentRecords;
  readonly roots?: TRoots;
  readonly schema: EditorSchemaContractIdentity;
  readonly selection?: Selection | null;
  readonly version?: number;
}

/** Diagnostic warning or error reported while serializing plain text. */
export interface PlainTextDiagnostic {
  readonly code: string;
  readonly message: string;
  readonly severity: 'error' | 'info' | 'warning';
}

/** Options controlling block separators, projection mode, and schema for plain-text export. */
export interface PlainTextDocumentOptions {
  readonly blockSeparator?: string;
  readonly plugins?: readonly any[];
  readonly projection?: 'accepted' | 'proposed' | 'raw';
  readonly schema?: EditorApplicationSchema;
}

/** Serialized plain-text string paired with any conversion diagnostics. */
export interface PlainTextSerializeResult {
  readonly data: string;
  readonly diagnostics: readonly PlainTextDiagnostic[];
}

/** Intermediate inline node representation used during DOCX import and export. */
export type DocxInline =
  | {
      readonly kind: 'text';
      readonly text: string;
      readonly [key: string]: unknown;
    }
  | {
      readonly instruction: string;
      readonly kind: 'wordField';
      readonly placeholder?: any;
      readonly [key: string]: unknown;
    }
  | {
      readonly kind:
        | 'bookmark'
        | 'break'
        | 'footnoteRef'
        | 'hyperlink'
        | 'image'
        | 'math'
        | 'tab';
      readonly [key: string]: unknown;
    };
/** Intermediate block node representation used during DOCX import and export. */
export interface DocxBlock {
  readonly captionCategory?: any;
  readonly children?: ReadonlyArray<DocxBlock | DocxInline>;
  readonly kind: string;
  readonly namedBookmark?: any;
  readonly placeholder?: any;
  readonly [key: string]: unknown;
}
/** Intermediate table row structure containing cell definitions for DOCX codecs. */
export interface DocxTableRow {
  readonly cells: ReadonlyArray<
    | DocxBlock
    | {
        readonly children: readonly DocxBlock[];
        readonly header?: boolean;
        readonly [key: string]: unknown;
      }
  >;
  readonly [key: string]: unknown;
}

/** Descriptor for a persistent or collaborative state field registered on an editor. */
export interface EditorStateField<T = unknown> {
  readonly collab?: 'local' | 'shared';
  readonly history?: 'ignore' | 'push';
  readonly initial: () => T;
  readonly key: string;
  readonly persist?: {
    readonly decode: (raw: unknown) => T;
    readonly encode: (value: T) => unknown;
    readonly version: number;
  };
}

/** Read-only query API for inspecting structured record collections in editor state. */
export interface EditorStateRecordsApi {
  readonly entries: (collection: any) => ReadonlyArray<readonly [string, any]>;
  readonly get: (collection: any, id?: string) => any;
  readonly list: (collection: any) => readonly any[];
}

/** Mutable API for creating, patching, and deleting records inside a transaction. */
export interface EditorTransactionRecordsApi {
  readonly delete: (collection: any, id: string) => void;
  readonly drop: (collection: any, id: string) => void;
  readonly entries: (collection: any) => ReadonlyArray<readonly [string, any]>;
  readonly get: (collection: any, id?: string) => any;
  readonly patch: (collection: any, id: string, patch?: any) => void;
  readonly put: (collection: any, id: string, value?: any) => void;
  readonly set: (collection: any, id: string, value?: any) => void;
}

/** Category of conflict detected when merging a document branch. */
export type EditorBranchConflictKind =
  | 'property'
  | 'record'
  | 'root'
  | 'structure'
  | 'text-overlap';
/** Resolution strategy selecting which side wins a branch merge conflict. */
export type EditorBranchConflictChoice =
  | 'base'
  | 'branch'
  | 'local'
  | 'main'
  | 'remote'
  | (string & {});
/** Details of a single conflict encountered while reconciling an editor branch. */
export interface EditorBranchConflict {
  readonly base?: unknown;
  readonly branch?: unknown;
  readonly id: string;
  readonly kind: EditorBranchConflictKind;
  readonly main?: unknown;
  readonly path: Path;
  readonly reason?: string;
  readonly [key: string]: unknown;
}
/** Isolated editor branch instance with its own document value and destroy handle. */
export interface EditorBranch extends Editor {
  readonly destroy: () => void;
  readonly id: string;
  readonly value: DocumentValue;
}

/** Minimal children payload accepted when constructing a document snapshot. */
export interface SnapshotInput {
  readonly children: readonly Descendant[];
}

/** Current state and document snapshot of an active speculative editing lane. */
export interface SpeculativeLaneSnapshot<TTail = any, _TMeta = any> {
  readonly active: boolean;
  readonly hypothesisTail?: TTail;
  readonly id: string;
  readonly status?: string;
  readonly value: DocumentValue;
  readonly [key: string]: unknown;
}

/** Handle for revising, committing, or aborting a speculative document edit lane. */
export interface SpeculativeLane {
  readonly abort: () => void;
  readonly commit: () => boolean;
  readonly revise: (...args: any[]) => any;
  readonly snapshot: () => SpeculativeLaneSnapshot;
  readonly [key: string]: unknown;
}
