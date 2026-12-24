import type { ChunkedList } from './chunk-list';
import type { Extension } from './facet';
import type {
  AnyPluginHandle,
  CompiledKit,
  ConfiguredPlugin,
  PluginHandleAccess,
  StateStore,
} from './plugins';
import type { EditorLensPort } from './ports';
import type { Reader } from './reader';
import type {
  CompiledSchema,
  SchemaIdentity,
  SchemaIdentityConfig,
} from './schema';
import type { PluginDataTransferFormatDeclaration } from './transfer-formats';
import type { Transaction } from './tx';
import type {
  Commit,
  CommitDraft,
  CommitMeta,
  Descendant,
  DocumentValue,
  EditorHistoryApi,
  ElementNode,
  HistoryReadSnapshot,
  NodeKey,
  Path,
  Point,
  ReadView,
  Selection,
  TextNode,
} from './types';

export type { Editor } from './editor';
export type { Transaction } from './tx';
export { type Transaction as EditorCanTransaction } from './tx';

type Rec = Record<string, unknown>;
type ExtraRec = { readonly [key: string]: unknown };
type AnyFn = (...args: any[]) => any;
type NodeListLike<T> = Iterable<T> & {
  readonly length: number;
  readonly [index: number]: T;
};
type RangePair = { readonly anchor: Point; readonly focus: Point };
type NodeMode = 'all' | 'highest' | 'lowest';
type BaseNodeQuery<TNode = any> = ExtraRec & {
  readonly at?: any;
  readonly match?: (node: TNode, path: Path) => boolean;
  readonly mode?: NodeMode;
  readonly root?: string;
};

/** Traversal options for querying nodes through the editor read helper. */
export interface ReadNodesOptions extends ExtraRec {
  readonly at?: Path | Selection | null;
  readonly match?: (node: Descendant, path: Path) => boolean;
  readonly mode?: NodeMode;
  readonly reverse?: boolean;
  readonly root?: string;
  readonly voids?: boolean;
}

type ResolveHandle<T> = T extends { readonly handle: infer H }
  ? ResolveHandle<H>
  : T extends { readonly base: infer B }
    ? ResolveHandle<B>
    : T;

/** Extracts the node type associated with a plugin handle or element definition. */
export type ExtractPluginNode<T> =
  ResolveHandle<T> extends { readonly __nodeType?: infer N }
    ? N extends Descendant
      ? N
      : Descendant & Rec
    : Descendant & Rec;

type GetAtArg = Path | Selection | NodeKey | Descendant | string | undefined;

/** Read-only node traversal and ancestor lookup helpers on an editor. */
export interface ReadNodesHelper {
  (options?: ReadNodesOptions): IterableIterator<readonly [Descendant, Path]>;
  readonly above: {
    <P extends { readonly key: string }>(
      options: BaseNodeQuery & { readonly type: P }
    ): readonly [ExtractPluginNode<P> & Rec, Path] | undefined;
    (options?: BaseNodeQuery): readonly [ElementNode & Rec, Path] | undefined;
  };
  readonly block: (
    options?: Omit<BaseNodeQuery<ElementNode>, never>
  ) => readonly [ElementNode, Path] | undefined;
  readonly blocks: (
    options?: BaseNodeQuery<ElementNode>
  ) => Array<readonly [ElementNode, Path]>;
  readonly byId: (
    id: string | undefined,
    root?: string
  ) => {
    readonly key: NodeKey;
    readonly node: ElementNode;
    readonly path: Path;
    readonly root?: string;
  } | null;
  readonly byType: (
    type:
      | string
      | { readonly key: string }
      | ReadonlyArray<string | { readonly key: string }>,
    options?: ReadNodesOptions
  ) => Array<{ readonly node: ElementNode; readonly path: Path }>;
  readonly children: (
    at?: Path | Selection | string,
    root?: string
  ) => readonly Descendant[];
  readonly elementReadOnly: (at?: any) => boolean;
  readonly entries: {
    <T extends Descendant>(
      options: BaseNodeQuery<Descendant> & {
        readonly match: (node: Descendant, path: Path) => node is T;
        readonly reverse?: boolean;
      }
    ): IterableIterator<readonly [T, Path]>;
    <P extends { readonly key: string }>(
      options: BaseNodeQuery<Descendant> & {
        readonly reverse?: boolean;
        readonly type: P;
      }
    ): IterableIterator<readonly [ExtractPluginNode<P> & Rec, Path]>;
    (options?: ReadNodesOptions): IterableIterator<readonly [any, Path]>;
  };
  readonly find: (
    options?: ReadNodesOptions
  ) => readonly [Descendant, Path] | undefined;
  readonly first: (
    at?: Path | Selection
  ) => readonly [Descendant, Path] | undefined;
  readonly fragment: (at?: Path | Selection) => readonly Descendant[];
  readonly get: {
    <T extends Descendant>(
      at: GetAtArg | Point,
      opts: {
        readonly match: (node: Descendant, path: Path) => node is T;
        readonly root?: string;
      }
    ): readonly [T, Path] | undefined;
    <P extends { readonly key: string }>(
      at: GetAtArg,
      opts: ExtraRec & { readonly type: P }
    ): readonly [ExtractPluginNode<P> & Rec, Path] | undefined;
    <T extends ElementNode>(
      at: T,
      opts?: string | Rec
    ): readonly [T & Rec, Path] | undefined;
    (
      at?: GetAtArg | Point,
      opts?: string | Rec
    ): readonly [Descendant & Rec, Path] | undefined;
  };
  readonly isContent: (node: Descendant) => boolean;
  readonly isEmpty: (at?: Descendant | Path | Selection) => boolean;
  readonly isInline: (node: Descendant) => boolean;
  readonly isVoid: (node: Descendant) => boolean;
  readonly last: (
    at?: Path | Selection
  ) => readonly [Descendant, Path] | undefined;
  readonly leaf: (at?: Path | Selection) => TextNode | null;
  readonly levels: (
    opts?: Rec
  ) => IterableIterator<readonly [Descendant, Path]>;
  readonly next: (opts?: Rec) => readonly [Descendant, Path] | undefined;
  readonly parent: (
    at: Path | Descendant | NodeKey,
    root?: string
  ) => readonly [ElementNode, Path] | undefined;
  readonly path: (
    at: Path | Descendant | NodeKey | string,
    root?: string
  ) => Path | null;
  readonly previous: (opts?: Rec) => readonly [Descendant, Path] | undefined;
  readonly some: (options?: BaseNodeQuery<Descendant>) => boolean;
  readonly string: (at?: Path | Selection, root?: string) => string;
  readonly toArray: (
    options?: ReadNodesOptions
  ) => Array<readonly [Descendant, Path]>;
}

/** Read-only selection inspection helpers on an editor. */
export interface ReadSelectionHelper {
  ():
    | (Selection & {
        readonly anchor: Point;
        readonly focus: Point;
        readonly root?: string;
      })
    | null;
  readonly anchor?: Point;
  readonly focus?: Point;
  readonly contains: (...args: any[]) => boolean;
  readonly grid: (...args: any[]) => any;
  readonly intersects: (...args: any[]) => boolean;
  readonly isAcrossBlocks: () => boolean;
  readonly isAtBlockEnd: () => boolean;
  readonly isCollapsed: () => boolean;
  readonly isExpanded: () => boolean;
  readonly isValid: (selection?: any) => boolean;
  readonly nodeMode: () => string | boolean | null;
  readonly nodes: (opts?: Rec) => Array<readonly [Descendant, Path]>;
  readonly range: () => RangePair | null;
  readonly ranges: () => readonly RangePair[];
  readonly value: () => Selection | null;
}

/** Outcome union returned when running an editor update transaction. */
export type EditorUpdateResult<T> =
  | {
      readonly commit?: Commit | null;
      readonly status: 'committed';
      readonly value: T;
    }
  | {
      readonly commit?: null;
      readonly reason?: string;
      readonly refusal?: any;
      readonly status: 'refused';
      readonly value?: T;
    }
  | { readonly commit?: null; readonly status: 'unchanged'; readonly value: T };

type SyncUpdateNamespace = ((...args: any[]) => Commit | boolean | null) &
  Readonly<Record<string, (...args: any[]) => Commit | boolean | null>>;

/** Schedule work that needs the commit produced by this update. */
export interface UpdateContext {
  readonly afterCommit: (callback: (commit: Commit) => void) => void;
}

/** Callable transaction runner and namespace of synchronous editor mutations. */
export interface EditorUpdateHelper {
  <T = void>(
    fn: (tx: Transaction, context: UpdateContext) => T
  ): [T] extends [void] ? Commit | boolean | null : T;
  (options: CommitMeta): EditorUpdateHelper;
  <T = void>(
    options: CommitMeta,
    fn: (tx: Transaction, context: UpdateContext) => T
  ): [T] extends [void] ? Commit | boolean | null : T;
  readonly authored: SyncUpdateNamespace;
  readonly blocks: Pick<
    Transaction['blocks'],
    'duplicate' | 'insert' | 'reset' | 'set'
  >;
  readonly break: SyncUpdateNamespace;
  readonly command: SyncUpdateNamespace;
  readonly dom: {
    readonly autoScroll: (fn: (tx: Transaction) => unknown) => unknown;
  };
  readonly history: any;
  readonly marks: SyncUpdateNamespace;
  readonly nodes: SyncUpdateNamespace;
  readonly plugins: ExtraRec & {
    readonly install: (...plugins: any[]) => any;
    readonly reconfigure: (slotOrPlugin: any, next?: any) => any;
  };
  readonly result: {
    <T>(fn: (tx: Transaction) => T): EditorUpdateResult<T>;
    <T>(options: CommitMeta, fn: (tx: Transaction) => T): EditorUpdateResult<T>;
  };
  readonly selection: SyncUpdateNamespace;
  readonly slice: SyncUpdateNamespace;
  readonly text: SyncUpdateNamespace;
  readonly value: SyncUpdateNamespace;
}

/** Helper resolving stable node keys and the editor instance identifier. */
export interface EditorKeyHelper {
  (node?: Descendant | Path): string;
  readonly id: string;
}

/** Read-only snapshot view exposing focus, read-only, viewing, and root state. */
export interface EditorReadView extends Omit<ReadView, 'root'> {
  readonly isFocused: () => boolean;
  readonly isReadOnly: () => boolean;
  readonly isViewing: () => boolean;
  readonly root: () => string | undefined;
}

/** Memoized read-only facade over the active projected document session. */
export interface EditorRead extends Reader {
  <T>(fn: (state: EditorRead) => T): T;
  /** Run a synchronous draft against this view and discard all of its writes. */
  readonly transaction: <T>(fn: (tx: Transaction) => T) => T;
  readonly authored?: any;
  readonly blockAt: (index: number, root?: string) => Descendant | null;
  readonly blockCount: (root?: string) => number;
  readonly board?: any;
  readonly children: (
    root?: string
  ) => ReadonlyArray<ElementNode & { readonly children: readonly any[] }>;
  readonly chunks: (root?: string) => ChunkedList<Descendant> | null;
  readonly docVersion: () => number;
  readonly footnote?: any;
  readonly fragment: (options?: any) => readonly Descendant[];
  readonly getField: <T = any>(field: { readonly initial: () => T }) => T;
  readonly history: (() => HistoryReadSnapshot) & {
    readonly canRedo: () => boolean;
    readonly canUndo: () => boolean;
    readonly hasRedo: () => boolean;
    readonly hasUndo: () => boolean;
    readonly pending: () => 'redo' | 'undo' | null;
  };
  readonly index: <T>(
    index: { readonly compute?: (ctx: any, arg?: any) => T },
    arg?: any
  ) => T;
  readonly key: (
    at: Path | Descendant | string,
    root?: string
  ) => NodeKey | null;
  readonly lastCommit: () => Commit | null;
  readonly marks: () => Readonly<Rec> | null;
  readonly meta: () => Readonly<Rec>;
  readonly node: (at: Path, root?: string) => Descendant | null;
  readonly nodes: ReadNodesHelper;
  readonly persisted: (options?: { readonly selection?: boolean }) => {
    readonly document: DocumentValue & {
      readonly children: ReadonlyArray<
        ElementNode & { readonly children: readonly any[] }
      >;
    };
    readonly schema: SchemaIdentity;
    readonly selection?: Selection | null;
  };
  readonly points: any;
  readonly ranges: any;
  readonly readOnly: () => boolean;
  readonly record: (collection: string, id: string) => unknown;
  readonly records: (() => Readonly<
    Record<string, Readonly<Record<string, Readonly<Rec>>>>
  >) & {
    readonly entries: (
      collection: any
    ) => ReadonlyArray<readonly [string, any]>;
    readonly get: (collection: any, id?: string) => any;
    readonly list: (collection: any) => readonly any[];
  };
  readonly revision: () => number;
  readonly root: (name: string) => readonly Descendant[];
  readonly roots: () => ReadonlyArray<
    ExtraRec & { readonly owners: readonly any[]; readonly root: string }
  >;
  readonly schema: CompiledSchema;
  readonly selection: ReadSelectionHelper;
  readonly selectionVersion: () => number;
  readonly slice: {
    readonly export: (options?: {
      readonly at?: Selection;
    }) => import('./tree-api').ContentSlice;
    readonly fitContent: (
      slice: any,
      options?: {
        readonly parent?: ElementNode | string;
        readonly parentType?: string;
      }
    ) => readonly Descendant[];
  };
  readonly text: any;
  readonly transfer: ExtraRec & {
    readonly check: (
      ...args: any[]
    ) => ExtraRec & { readonly admitted: boolean };
    readonly nodes: (options?: Rec) => readonly NodeKey[];
  };
  readonly unique: {
    readonly holder: (
      property: string,
      value: unknown,
      opts?: { readonly root?: string }
    ) => Readonly<{ key: NodeKey; path: Path; root: string }> | null;
  };
  readonly value: () => ExtraRec & {
    readonly children: readonly ElementNode[];
    readonly meta?: DocumentValue['meta'];
    readonly records?: DocumentValue['records'];
    readonly roots?: DocumentValue['roots'];
  };
  readonly version: () => number;
  readonly view: EditorReadView;
}

/** Minimal structural representation of a browser `DOMRect`. */
export interface DOMRectLike {
  readonly bottom: number;
  readonly height: number;
  readonly left: number;
  readonly right: number;
  readonly toJSON: () => any;
  readonly top: number;
  readonly width: number;
  readonly x: number;
  readonly y: number;
}

/** Minimal structural representation of a browser `Range`. */
export interface DOMRangeLike extends ExtraRec {
  readonly END_TO_END: number;
  readonly END_TO_START: number;
  readonly START_TO_END: number;
  readonly START_TO_START: number;
  readonly cloneContents: () => any;
  readonly cloneRange: () => any;
  readonly collapse: (toStart?: boolean) => void;
  readonly collapsed: boolean;
  readonly commonAncestorContainer: any;
  readonly compareBoundaryPoints: (how: number, sourceRange: any) => number;
  readonly comparePoint: (node: any, offset: number) => number;
  readonly createContextualFragment: (fragment: string) => any;
  readonly deleteContents: () => void;
  readonly detach: () => void;
  readonly endContainer: any;
  readonly endOffset: number;
  readonly extractContents: () => any;
  readonly getBoundingClientRect: () => DOMRectLike;
  readonly getClientRects: () => readonly DOMRectLike[];
  readonly insertNode: (node: any) => void;
  readonly intersectsNode: (node: any) => boolean;
  readonly isPointInRange: (node: any, offset: number) => boolean;
  readonly selectNode: (node: any) => void;
  readonly selectNodeContents: (node: any) => void;
  readonly setEnd: (node: any, offset: number) => void;
  readonly setEndAfter: (node: any) => void;
  readonly setEndBefore: (node: any) => void;
  readonly setStart: (node: any, offset: number) => void;
  readonly setStartAfter: (node: any) => void;
  readonly setStartBefore: (node: any) => void;
  readonly startContainer: any;
  readonly startOffset: number;
  readonly surroundContents: (newParent: any) => void;
}

/** Minimal structural representation of a browser `Element`. */
export interface DOMElementLike extends ExtraRec {
  readonly before: AnyFn;
  readonly children: NodeListLike<DOMElementLike>;
  readonly closest: <T = DOMElementLike>(selector: string) => T | null;
  readonly dataset?: Record<string, string | undefined>;
  readonly elements?: Iterable<any>;
  readonly firstChild?: any;
  readonly getAttribute: (name: string) => string | null;
  readonly getBoundingClientRect: () => DOMRectLike;
  readonly hasAttribute: (name: string) => boolean;
  readonly id?: string;
  readonly ownerDocument?: any;
  readonly querySelector: <T = DOMElementLike>(selector: string) => T | null;
  readonly querySelectorAll: <T = DOMElementLike>(
    selector: string
  ) => NodeListLike<T>;
  readonly remove: () => void;
  readonly scrollIntoView?: (arg?: any) => void;
}

/** Host DOM type registry augmented by browser/React entrypoints (DOM-free in core). */
export interface EditorDomTypeRegistry {
  readonly __domRegistry?: never;
}

/** Resolved DOM element type from the ambient editor DOM type registry. */
export type ResolvedDOMElement = EditorDomTypeRegistry extends {
  element: infer E;
}
  ? E
  : DOMElementLike;

/** Resolved DOM range type from the ambient editor DOM type registry. */
export type ResolvedDOMRange = EditorDomTypeRegistry extends { range: infer R }
  ? R
  : DOMRangeLike;

type PluginAccessOf<THandle> =
  ResolveHandle<THandle> extends {
    readonly of: (
      editor: any
    ) => infer A extends PluginHandleAccess<any, any, any, any>;
  }
    ? A
    : never;

type ExtractMember<
  THandle,
  K extends keyof PluginHandleAccess<any, any, any, any>,
  TFallback = Rec,
> = [PluginAccessOf<THandle>] extends [never]
  ? any
  : PluginAccessOf<THandle>[K] extends infer V
    ? [V[keyof V]] extends [never]
      ? any
      : V & TFallback
    : any;

/** Extracts the typed API surface exposed by a plugin handle. */
export type ExtractPluginApi<THandle> = ExtractMember<
  THandle,
  'api',
  Readonly<Record<string, AnyFn>>
>;

/** Extracts the typed commands map exposed by a plugin handle. */
export type ExtractPluginCommands<THandle> = ExtractMember<
  THandle,
  'do',
  Readonly<Record<string, AnyFn>>
>;

/** Extracts the typed options record declared by a plugin handle. */
export type ExtractPluginOptions<THandle> = ExtractMember<THandle, 'options'>;

/** Extracts the typed state record declared by a plugin handle. */
export type ExtractPluginState<THandle> = [PluginAccessOf<THandle>] extends [
  never,
]
  ? any
  : PluginAccessOf<THandle>['state'] extends StateStore<infer TState>
    ? [TState[keyof TState]] extends [never]
      ? any
      : string extends keyof TState
        ? any
        : TState
    : any;

interface PluginStoreView<TState> extends ExtraRec {
  readonly get: {
    (): TState;
    <K extends keyof TState & string>(key: K): TState[K];
    (key: string, ...args: any[]): any;
  };
  readonly set: {
    (updater: (current: TState & Rec) => any): void;
    (key: string, value: any): void;
    (patch: Partial<TState> | Rec): void;
  };
  readonly snapshot: () => TState;
  readonly subscribe: (
    listener: (state: TState, previous: TState) => void
  ) => () => void;
}

/** Runtime accessor for a plugin's options, state, commands, and API on an editor. */
export interface PluginInstanceAccess<
  THandle extends {
    readonly handle?: { readonly key: string };
    readonly key?: string;
  } = { readonly key: string },
> {
  readonly api: ExtractPluginApi<THandle>;
  readonly commands: ExtractPluginCommands<THandle>;
  readonly component?: unknown;
  readonly contributions: readonly unknown[];
  readonly dataTransferFormats: readonly PluginDataTransferFormatDeclaration[];
  readonly do: ExtractPluginCommands<THandle>;
  readonly initialState: ExtractPluginState<THandle>;
  readonly inject: Readonly<{
    isBlock?: boolean;
    isElement?: boolean;
    isLeaf?: boolean;
    nodeProps?: unknown;
  }>;
  readonly installed: boolean;
  readonly key: string;
  readonly name: string;
  readonly on: Readonly<Rec>;
  readonly options: ExtractPluginOptions<THandle>;
  readonly read: ExtractPluginApi<THandle> &
    Omit<
      {
        readonly list: (...args: any[]) => readonly any[];
        readonly reviewOf: (node: any) => ExtraRec & {
          readonly marks: ReadonlyArray<
            ExtraRec & { readonly author: string; readonly kind: string }
          >;
        };
      },
      keyof ExtractPluginApi<THandle>
    >;
  readonly rules: any;
  readonly schema: {
    readonly element: any;
    readonly key?: string;
    readonly mark: any;
    readonly property: any;
    readonly type: string;
  };
  readonly shortcuts: any;
  readonly slots: any;
  readonly state: StateStore<ExtractPluginState<THandle>>;
  readonly store: PluginStoreView<ExtractPluginState<THandle>>;
  readonly targetPlugins: ReadonlyArray<{ readonly name: string }>;
  readonly update: ((options?: Rec) => ExtractPluginCommands<THandle>) &
    ExtractPluginCommands<THandle>;
  readonly viewStore: PluginStoreView<ExtractPluginState<THandle>>;
}

interface EditorHtmlDiagnosticBase {
  readonly action?: string;
  readonly impact?: string;
  readonly kind?: string;
  readonly message: string;
  readonly model?: ExtraRec & { readonly property?: string };
  readonly severity: 'error' | 'info' | 'warning';
  readonly source?: ExtraRec & {
    readonly attribute?: string;
    readonly kind?: string;
    readonly tag?: string;
  };
}

/** Diagnostic record emitted when parsing or validating editor HTML. */
export type EditorHtmlDiagnosticLike =
  | (EditorHtmlDiagnosticBase & {
      readonly code: 'html-unsupported-content';
      readonly owner: string;
    })
  | (EditorHtmlDiagnosticBase & {
      readonly code?:
        | 'authored-lossy-projection'
        | 'authored-uncorrected'
        | 'html-invalid-source'
        | 'html-limit-exceeded'
        | 'html-multiple-editor-roots'
        | 'html-parser-recovery'
        | 'html-schema-invalid'
        | 'html-schema-repair'
        | 'html-unsafe-content'
        | 'html-unsupported-metadata'
        | 'html-unsupported-root';
      readonly owner?: string;
    });

/** DOM interaction, focus, selection, and coordinate resolution API on an editor. */
export interface EditorDomApi {
  readonly blur: (...args: any[]) => void;
  readonly clipboard: any;
  readonly deselect: () => void;
  readonly drag: any;
  readonly editable: (root?: string | null) => ResolvedDOMElement | null;
  readonly findEventRange: (...args: any[]) => any;
  readonly focus: (...args: any[]) => boolean;
  readonly isComposing: () => boolean;
  readonly isFocused: (...args: any[]) => boolean;
  readonly isReadOnly: () => boolean;
  readonly resolveDOMNode: {
    <T = ResolvedDOMElement>(node: unknown): T | null;
    (node: unknown): ResolvedDOMElement | null;
  };
  readonly resolveDOMPoint: (...args: any[]) => any;
  readonly resolveDOMRange: (range: any) => ResolvedDOMRange | null;
  readonly resolveEventRange: (...args: any[]) => any;
  readonly resolveNode: (...args: any[]) => any;
  readonly resolvePoint: (...args: any[]) => any;
  readonly resolveRange: (...args: any[]) => any;
  readonly resolveRangeRect: (...args: any[]) => DOMRectLike | null;
  readonly resolveWindow: (...args: any[]) => any;
  readonly reveal: (...args: any[]) => boolean;
  readonly root: (root?: string | null) => ResolvedDOMElement | null;
  readonly scroll: any;
  readonly scrollIntoView: (...args: any[]) => () => void;
  readonly select: (...args: any[]) => void;
  readonly toDOMNode: (...args: any[]) => ResolvedDOMElement | null;
  readonly toDOMRange: (...args: any[]) => ResolvedDOMRange | null;
  readonly toEditorRange: (...args: any[]) => any;
  readonly toNode: (...args: any[]) => Descendant | null;
  readonly toPath: (...args: any[]) => Path | null;
  readonly visibleRect: (element: ResolvedDOMElement) => DOMRectLike | null;
}

type EditorHtmlParseResult<TExtra extends Rec> =
  | (ExtraRec & {
      readonly diagnostics: readonly EditorHtmlDiagnosticLike[];
      readonly ok: true;
    } & TExtra)
  | (ExtraRec & {
      readonly diagnostics: readonly EditorHtmlDiagnosticLike[];
      readonly ok: false;
    });

/** Top-level built-in API namespaces attached to an editor instance. */
export interface EditorApi extends ExtraRec {
  readonly dom: EditorDomApi;
  readonly history: EditorHistoryApi;
  readonly html: ExtraRec & {
    readonly parse: (html: string, options?: any) => any;
    readonly parseDocument: (
      html: string,
      options?: Rec
    ) => EditorHtmlParseResult<{
      readonly data: DocumentValue;
      readonly document: DocumentValue;
    }>;
    readonly parseSlice: (
      html: string,
      options?: Rec
    ) => EditorHtmlParseResult<{ readonly data: any; readonly slice: any }>;
    readonly serialize: (options?: Rec) => ExtraRec & {
      readonly data: string;
      readonly diagnostics: readonly EditorHtmlDiagnosticLike[];
      readonly ok: boolean;
    };
  };
  readonly localSync: any;
  readonly markdown: any;
  readonly react: any;
  readonly sync: any;
  readonly transfer: any;
}

/** Runtime plugin metadata slots shared by Editor and RootScope. */
export interface EditorRuntimeMeta {
  readonly _runtimeContentAttributes?: ReadonlyArray<{
    readonly attributes: Readonly<Rec>;
    readonly pluginKey: string;
  }>;
  readonly _runtimeDecorators?: ReadonlyArray<{
    readonly decorate: unknown;
    readonly pluginKey: string;
  }>;
  readonly _runtimeShortcuts?: CompiledKit['shortcuts'];
}

/** Scoped reader and transaction builder bound to a named document root. */
export interface RootScope extends EditorRuntimeMeta, ExtraRec {
  readonly api: EditorApi;
  readonly children: () => readonly Descendant[];
  readonly name: string;
  readonly node: (path: Path) => Descendant | null;
  readonly read: EditorRead;
  readonly tx: (
    fn: (tx: RootTransaction) => void,
    meta?: CommitMeta
  ) => Commit | null;
}

/** Transaction methods scoped to a single named document root. */
export interface RootTransaction {
  readonly deleteText: (path: Path, offset: number, length: number) => void;
  readonly insertNodes: (
    path: Path,
    index: number,
    nodes: readonly Descendant[]
  ) => void;
  readonly insertText: (path: Path, offset: number, text: string) => void;
  readonly joinNodes: (path: Path) => void;
  readonly moveNode: (from: Path, to: Path) => void;
  readonly removeNodes: (path: Path, index: number, count: number) => void;
  readonly setLeafMarks: (path: Path, marks: Readonly<Rec>) => void;
  readonly setNodeProps: (path: Path, props: Readonly<Rec>) => void;
  readonly splitNode: (
    path: Path,
    position: number,
    props?: Readonly<Rec>
  ) => void;
}

/** Optional editor creation settings including id, userId, extensions, and plugin overrides. */
export interface CreateEditorOptions {
  readonly clonePluginOptions?: boolean;
  readonly extensions?: readonly Extension[];
  readonly id?: string;
  readonly lifecycleErrorSink?: (error: unknown) => void;
  readonly maxLength?: number;
  readonly overrides?: ReadonlyArray<ConfiguredPlugin<any>>;
  readonly projectTransaction?: import('./commit-pipeline').ProjectedTxWrapper;
  readonly schema?: SchemaIdentityConfig;
  readonly skipPluginActivation?: boolean;
  readonly unknownRecords?: 'omit' | 'reject';
  readonly userId?: string;
}

/** Admission check predicate registered on an editor via `registerEditorAdmissionCheck`. */
export type EditorAdmissionCheck = (
  draft: CommitDraft
) => boolean | { readonly allow: boolean; readonly reason?: string } | void;

/** Scope configuration used when creating a scoped read or view proxy over an editor. */
export interface CoreEditorViewScope {
  readonly lens?: EditorLensPort & {
    readonly capabilityId?: symbol;
    readonly plugin?: AnyPluginHandle;
  };
  readonly projectAuthored?: (
    value: DocumentValue,
    mode: 'accepted' | 'proposed'
  ) => DocumentValue;
  readonly projectionMode?: 'accepted' | 'proposed';
  readonly projectTransaction?: import('./commit-pipeline').ProjectedTxWrapper;
  readonly rawOptions?: Rec;
  readonly readOnly?: boolean;
  readonly root?: string;
  readonly userId?: string;
}
