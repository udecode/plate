import type {
  Commit,
  Descendant,
  DocumentValue,
  Editor,
  EditorDocumentRecords,
  EditorJsonValue,
  ElementNode,
  Path,
  Plugin,
  PluginHandle,
  Point,
  Range,
  TextNode,
  Transaction,
} from './index';
import type { PropertyFieldOptions } from './schema-dsl';
import type {
  EditorSchemaContractIdentity,
  SchemaPropertyKey,
} from './schema-targets';

type Rec = Record<string, unknown>;
type ReadonlyRec = Readonly<Rec>;
type ExtraRec = { readonly [key: string]: unknown };
type RootsMap = Readonly<Record<string, readonly Descendant[]>>;

declare const process: { readonly platform?: string } | undefined;

/** Whether the current runtime executes on an Apple macOS/iOS platform. */
export const IS_APPLE: boolean =
  /*#__PURE__*/
  (() => {
    const nav = (
      globalThis as {
        readonly navigator?: { platform?: string; userAgent?: string };
      }
    ).navigator;
    return nav
      ? /(Mac|iPhone|iPod|iPad)/i.test(nav.platform || nav.userAgent || '')
      : typeof process === 'object' && process?.platform === 'darwin';
  })();

/** Active editor selection, including text ranges and optional grid or root metadata. */
export type Selection =
  | import('./index').Selection
  | (ExtraRec &
      Range & {
        readonly grid?: any;
        readonly kind?: string;
        readonly root?: string;
      });

/** Read-only array of top-level document descendant nodes. */
export type Value = readonly Descendant[];
/** Stable identifier uniquely referencing a node in an editor document. */
export type NodeKey = import('./index').NodeKey | string;
/** Structured document payload holding children, metadata, records, and secondary roots. */
export type EditorDocumentValue<
  V extends readonly Descendant[] = Value,
  TRoots extends RootsMap = RootsMap,
> = {
  readonly children: V;
  readonly meta?: ReadonlyRec;
  readonly records?: EditorDocumentRecords;
  readonly roots?: TRoots;
};
/** Accepted initial document input: node array, document value, or persisted envelope. */
export type InitialValue<V = Value, TRoots extends RootsMap = RootsMap> =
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
export type ElementWith<T = Rec> = T extends { readonly __nodeType?: infer N }
  ? N extends ElementNode
    ? N
    : ElementNode
  : ElementNode & T;

/** Resolvable reference to a tracked document position with an explicit release handle. */
export type Anchor<T = any> = ExtraRec & {
  readonly release: () => void;
  readonly resolve: (editor?: any) => T | null;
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
/** Plugin node, handle, or array accepted anywhere a plugin reference is expected. */
export type PluginReference = Plugin | readonly Plugin[];
/** Committed transaction summary optionally carrying the resulting document value. */
export type EditorCommit<V = Value> = Commit & { readonly value?: V };

type SchemaIdentityBase = Readonly<
  ExtraRec & { readonly fingerprint?: string; readonly version?: number }
>;

/** Anonymous or named schema identifier with optional version and fingerprint. */
export type EditorSchemaIdentity =
  | (SchemaIdentityBase & Readonly<{ readonly kind: 'anonymous' }>)
  | (SchemaIdentityBase &
      Readonly<{ readonly kind: 'named'; readonly name: string }>)
  | (SchemaIdentityBase &
      Readonly<{ readonly kind?: string; readonly name?: string }>);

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
  | Transaction
  | ((tx: Transaction, editor: TEditor) => void);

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

/** Parameterized headless plugin handle type with key and options. */
export type BasePlugin<
  TKeyOrConfig = string,
  TOptions extends object = Rec,
  _TNode extends ElementNode | TextNode = ElementNode,
  _TCommands extends Record<string, (...args: any[]) => any> = Record<
    string,
    (...args: any[]) => any
  >,
  _TApi extends object = Rec,
  _TState extends object = Rec,
> = PluginHandle<TOptions> &
  (TKeyOrConfig extends object
    ? { readonly __pluginConfig?: TKeyOrConfig }
    : unknown);

/** Swappable plugin compartment wrapper keyed under a compartment namespace. */
export type PluginCompartmentValue<
  TKey extends string = string,
  TInput = Plugin,
> = Plugin & {
  readonly __compartmentInput?: TInput;
  readonly key: `compartment:${TKey}`;
  readonly name: `compartment:${TKey}`;
};

/** Schema property descriptor for arbitrary JSON-serializable node attributes. */
export interface PropertyJsonDescriptor<
  TValue = EditorJsonValue,
  TOptions = PropertyFieldOptions | undefined,
> extends ExtraRec {
  readonly __valueType?: TValue;
  readonly kind: 'json';
  readonly opts?: TOptions;
}

/** Schema property descriptor for deduplicated array or set node attributes. */
export interface PropertySetDescriptor<
  TItem = unknown,
  TOptions = PropertyFieldOptions | undefined,
> extends ExtraRec {
  readonly __valueType?: ReadonlyArray<
    TItem extends { readonly __valueType?: infer V } ? V : TItem
  >;
  readonly item: TItem;
  readonly kind: 'set';
  readonly opts?: TOptions;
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
  readonly __schemaElements?: infer E extends Rec;
}
  ? Extract<keyof E, string>
  : string;

/** Union of text mark property keys declared on a schema handle. */
export type SchemaTextPropertyKeys<TSchema = unknown> = TSchema extends {
  readonly __schemaTextProps?: infer P extends Rec;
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
  TElements extends Rec = Rec,
  TTextProps extends Rec = Rec,
> = PluginHandle<any> & {
  readonly __schemaElements?: TElements;
  readonly __schemaTextProps?: TTextProps;
  readonly schema: Rec;
};

/** Any plugin instance accepted in a headless editor plugin array. */
export type BasePluginInput = Plugin | readonly Plugin[];
/** Core transaction passed to plugin commands, rules, and mutation hooks. */
export type PluginTransaction = import('./index').Transaction;
/** Typed transaction context for applying updates against an editor document. */
export type EditorUpdateTransaction<_V = any, _TPlugins = any> = Transaction;
/** Application-level schema metadata describing version, properties, and root rules. */
export type EditorApplicationSchema = Readonly<
  ExtraRec & {
    readonly fingerprint?: string;
    readonly id: string;
    readonly kind?: 'anonymous' | 'named';
    readonly overrides?: any;
    readonly properties?: any;
    readonly root?: any;
    readonly version: number;
  }
>;
/** Component renderer function signature for rendering document nodes. */
export type NodeComponent<TProps = any> = (props: TProps) => any;

/** Configuration options for creating a lensed or authored view over an editor. */
export interface EditorViewOptions extends ExtraRec {
  readonly authored?: ExtraRec & {
    readonly intent?: unknown;
    readonly mode?: unknown;
    readonly preview?: unknown;
    readonly proposeOnly?: boolean;
  };
  readonly authorId?: string;
  readonly lens?: unknown;
  readonly proposeOnly?: boolean;
  readonly readOnly?: boolean;
  readonly root?: string | null;
  readonly writePolicy?: 'propose-only' | (string & {});
}

/** Location and selection options controlling where and how nodes are inserted. */
export interface NodeInsertOptions {
  readonly at?: import('./index').Location;
  readonly select?: boolean;
}

type DecorationBase = ExtraRec & {
  readonly anchor?: Point;
  readonly attributes?: DecorationAttributes;
  readonly focus?: Point;
  readonly key?: string;
  readonly range?: Range;
};

type StructuralDecorationFields<TWidget = any> = DecorationBase & {
  readonly as?: 'div' | 'li' | 'span' | 'tr';
  readonly block?: boolean;
  readonly render?: () => TWidget;
  readonly side?: number;
  readonly value?: unknown;
};

/** Inline mark decoration attaching attributes to a document text range. */
export type MarkDecoration = DecorationBase & {
  readonly attributes: DecorationAttributes;
  readonly className?: string;
  readonly kind?: 'mark';
  readonly mark?: string;
  readonly range: Range;
};

/** Block or element node decoration attaching attributes to an element host. */
export type NodeDecoration = DecorationBase & {
  readonly at?: Path;
  readonly kind: 'node';
};

/** Inline or block widget decoration inserting rendered UI at a point or path. */
export type WidgetDecoration<TWidget = any> =
  StructuralDecorationFields<TWidget> & {
    readonly at?: Path | Point;
    readonly kind: 'widget';
  };

/** Inline replacement or block fold decoration substituting a range with hidden or custom UI. */
export type ReplaceDecoration<TWidget = any> =
  StructuralDecorationFields<TWidget> & {
    readonly atomic?: boolean;
    readonly copyPolicy?: 'exclude' | 'model';
    readonly from?: Path;
    readonly kind: 'replace';
    readonly to?: Path;
  };

/** Range, node, widget, or replace decoration entry attaching attributes or UI to rendered editor content. */
export type Decoration<TWidget = any> =
  | MarkDecoration
  | NodeDecoration
  | ReplaceDecoration<TWidget>
  | WidgetDecoration<TWidget>;

/** Read-only key-value attribute record applied by a decoration. */
export type DecorationAttributes = Readonly<Record<string, unknown>>;
/** Observer and reader descriptor that produces decorations for an editor. */
export type DecorationSource<TEditor = Editor, TWidget = any> = {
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
  }) => ReadonlyArray<Decoration<TWidget>>;
  readonly subscribe?: (listener: () => void) => () => void;
};
/** JSON-serializable editor document value or descendant array. */
export type JsonEditorValue = DocumentValue | readonly Descendant[];

/** Pattern-matching rule that transforms typed or inserted text inside an editor. */
export interface BaseInputRule<TMatch = any> extends ExtraRec {
  readonly apply?: (
    ctx: ExtraRec & {
      readonly decline: () => void;
      readonly editor: Editor;
      readonly next: (value?: unknown) => void;
      readonly tx: Transaction;
    },
    match: any
  ) => any;
  readonly enabled?: (context: InsertDataInputRuleReadContext) => boolean;
  readonly followUp?: (
    this: BaseInputRule<TMatch>,
    ctx: { readonly editor: Editor; readonly tx: Transaction },
    match: NonNullable<TMatch>
  ) => unknown;
  readonly match?: RegExp;
  readonly on?: 'break' | 'paste' | 'space' | (string & {});
  readonly resolve?: (
    context: InsertDataInputRuleReadContext
  ) => TMatch | undefined;
  readonly run?: (
    editor: Editor,
    match: RegExpMatchArray,
    point: Point,
    context?: ReturnType<typeof import('./input-rules').inputContext>
  ) => boolean | void;
  readonly target?: string;
  readonly trigger?: string | RegExp | readonly string[];
}

/** Context passed to input rules evaluating pasted or inserted data. */
export interface InsertDataInputRuleReadContext {
  readonly data: any;
  readonly editor: Editor;
  readonly getBlockEntry: () => readonly [ElementNode, Path] | undefined;
  readonly getBlockStartRange: () => Range;
  readonly getBlockStartText: () => string;
  readonly getCharAfter: () => string | undefined;
  readonly getCharBefore: () => string | undefined;
  readonly isCollapsed?: boolean;
  readonly plugin: { readonly key?: string; readonly name: string };
  readonly point: Point;
  readonly pointAt: (offset: number) => Point;
  readonly text: string;
}
/** Visual marker style and optional label for a single list nesting depth. */
export type ListLevel = Readonly<{
  label?: string;
  restartAfter?: number;
  start?: number;
  style?: string;
}>;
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
  TRoots extends RootsMap = RootsMap,
> {
  readonly document: TValue extends readonly Descendant[]
    ? EditorDocumentValue<TValue, TRoots>
    : TValue;
  readonly format?: string;
  readonly meta?: ReadonlyRec;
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
  | (ExtraRec & { readonly kind: 'text'; readonly text: string })
  | (ExtraRec & {
      readonly instruction: string;
      readonly kind: 'wordField';
      readonly placeholder?: any;
    })
  | (ExtraRec & {
      readonly kind:
        | 'bookmark'
        | 'break'
        | 'footnoteRef'
        | 'hyperlink'
        | 'image'
        | 'math'
        | 'tab';
    });
/** Intermediate block node representation used during DOCX import and export. */
export interface DocxBlock extends ExtraRec {
  readonly captionCategory?: any;
  readonly children?: ReadonlyArray<DocxBlock | DocxInline>;
  readonly kind: string;
  readonly namedBookmark?: any;
  readonly placeholder?: any;
}
/** Intermediate table row structure containing cell definitions for DOCX codecs. */
export interface DocxTableRow extends ExtraRec {
  readonly cells: ReadonlyArray<
    | DocxBlock
    | (ExtraRec & {
        readonly children: readonly DocxBlock[];
        readonly header?: boolean;
      })
  >;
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
export interface EditorBranchConflict extends ExtraRec {
  readonly base?: unknown;
  readonly branch?: unknown;
  readonly id: string;
  readonly kind: EditorBranchConflictKind;
  readonly main?: unknown;
  readonly path: Path;
  readonly reason?: string;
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

/** Target point or block anchor attached to a speculative editing lane. */
export type SpeculativeLaneAnchor =
  | Readonly<{
      association?: 'backward' | 'forward';
      at: Point;
      deletion?: 'drop' | 'keep';
      kind: 'point';
      nodeKey?: NodeKey | null;
      root?: string;
      side?: number;
    }>
  | Readonly<{ at: Path; kind: 'block'; root?: string }>
  | Readonly<{ from: Path; kind: 'blocks'; root?: string; to: Path }>;

/** Current state snapshot of a speculative editing lane. */
export interface SpeculativeLaneSnapshot<
  TTail = any,
  TMeta = Record<string, unknown>,
> extends ExtraRec {
  readonly active: boolean;
  readonly anchor?: SpeculativeLaneAnchor;
  readonly hypothesisTail: TTail;
  readonly id: string;
  readonly meta: TMeta;
  readonly stablePrefix?: TTail;
  readonly status: 'aborted' | 'active' | 'committed' | 'stale';
}

/** Handle for revising, promoting, committing, or aborting a speculative lane. */
export interface SpeculativeLane<
  TTail = any,
  TMeta = Record<string, unknown>,
> extends ExtraRec {
  readonly abort: (opts?: {
    readonly meta?: Partial<TMeta>;
    readonly tx?: object;
  }) => SpeculativeLaneSnapshot<TTail, TMeta>;
  readonly commit: (opts?: {
    readonly meta?: Partial<TMeta>;
    readonly tx?: object;
  }) => SpeculativeLaneSnapshot<TTail, TMeta>;
  readonly promote: (opts: {
    readonly apply: (
      targetTx: any,
      ctx: Readonly<{ payload: TTail }>
    ) => unknown;
    readonly history?: string;
    readonly selection?: string;
    readonly tx: object;
  }) => Readonly<{ status: 'aborted' | 'staged' }>;
  readonly revise: (
    patch:
      | string
      | Readonly<{
          readonly anchor?: SpeculativeLaneAnchor;
          readonly hypothesisTail?: TTail;
          readonly meta?: Partial<TMeta>;
          readonly stablePrefix?: TTail;
        }>,
    opts?: { readonly tx?: object }
  ) => SpeculativeLaneSnapshot<TTail, TMeta>;
  readonly snapshot: (tx?: object) => SpeculativeLaneSnapshot<TTail, TMeta>;
  readonly subscribe: (
    listener: (snap: SpeculativeLaneSnapshot<TTail, TMeta>) => void
  ) => () => void;
}
