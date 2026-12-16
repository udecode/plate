import type { AnchorHandle, RangeAnchorHandle } from './anchors';
import {
  type ChunkedList,
  chunkedGet,
  chunkedToArray,
  getDocMainChunks,
} from './chunk-list';
import {
  getNodeAt,
  getProjectedNodeOrigin,
  isSafeObjectKey,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  sameValue,
} from './clone';
import {
  type AnyPlugin,
  type AnyPluginHandle,
  type CompiledKit,
  type ConfiguredPlugin,
  createKit,
  createStateStore,
  getPluginExtendFns,
  getPluginLineage,
  isConfiguredPlugin,
  type PluginContext,
  type PluginHandle,
  type PluginHandleAccess,
  type StateStore,
} from './plugins';
import {
  type CapabilityInstance,
  type CapabilitySlot,
  countWork,
  DOMHostPort,
  type DOMHostPortApi,
  HistoryReplayPort,
  type HistoryReplayPortApi,
  HOOK_BEFORE_COMMIT,
  HOOK_INTERCEPT_TX,
  HOOK_ON_COMMIT,
  HOOK_PREPARE_COMMIT,
  HOOK_PROJECT_READ,
  HtmlCodecPort,
  type PortToken,
  type SessionHost,
} from './ports';
import type { CompiledSchema } from './schema';
import {
  createDocumentSession,
  type DocumentSession,
  type InternalSession,
  isDocumentSession,
} from './session';
import { applyStep, getNodeAtDoc, mapPath, mapSelection } from './steps';
import { createTransactionHandle, type Transaction } from './transaction';
import { isTrustedRemoteActive } from './trusted-remote';
import type {
  Commit,
  CommitDraft,
  CommitMeta,
  Descendant,
  DocumentValue,
  ElementNode,
  HistoryEffectRegistration,
  HistoryReadSnapshot,
  HistoryReplayExtensions,
  NodeKey,
  Path,
  Point,
  ReadView,
  ReplayMeta,
  Selection,
  Step,
  TextNode,
} from './types';
import { isElementNode } from './types';

export type { Transaction } from './transaction';

const EMPTY_CHILDREN: readonly Descendant[] = Object.freeze([]);
const EMPTY_META: Readonly<Record<string, unknown>> = Object.freeze({});
const EMPTY_RECORDS: Readonly<
  Record<string, Readonly<Record<string, unknown>>>
> = Object.freeze({});
const EMPTY_ROOTS: Readonly<Record<string, readonly Descendant[]>> =
  Object.freeze({});
const DESTROYED_READ_VIEW: ReadView = Object.freeze({
  children: EMPTY_CHILDREN,
  meta: EMPTY_META,
  records: EMPTY_RECORDS,
  roots: EMPTY_ROOTS,
  selection: null,
  storedMarks: null,
});
const DESTROYED_DOC_VALUE: DocumentValue = Object.freeze({
  children: EMPTY_CHILDREN,
});

export interface ReadNodesOptions {
  readonly at?: Path | Selection | null;
  readonly match?: (node: Descendant, path: Path) => boolean;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly reverse?: boolean;
  readonly root?: string;
  readonly voids?: boolean;
  readonly [key: string]: unknown;
}

type ExtractPluginNode<T> =
  ResolveHandle<T> extends { readonly __nodeType?: infer N }
    ? N extends Descendant
      ? N
      : Descendant & Record<string, unknown>
    : Descendant & Record<string, unknown>;

export interface ReadNodesHelper {
  (options?: ReadNodesOptions): IterableIterator<readonly [Descendant, Path]>;
  readonly above: {
    <P extends { readonly key: string }>(options: {
      readonly at?: any;
      readonly match?: (node: any, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly root?: string;
      readonly type: P;
      readonly [key: string]: unknown;
    }):
      | readonly [ExtractPluginNode<P> & Record<string, unknown>, Path]
      | undefined;
    (options?: {
      readonly at?: any;
      readonly match?: (node: any, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly root?: string;
      readonly [key: string]: unknown;
    }): readonly [ElementNode & Record<string, unknown>, Path] | undefined;
  };
  readonly block: (options?: {
    readonly at?: any;
    readonly match?: (node: ElementNode, path: Path) => boolean;
    readonly mode?: 'all' | 'highest' | 'lowest';
    readonly root?: string;
  }) => readonly [ElementNode, Path] | undefined;
  readonly blocks: (options?: {
    readonly at?: any;
    readonly match?: (node: ElementNode, path: Path) => boolean;
    readonly mode?: 'all' | 'highest' | 'lowest';
    readonly root?: string;
    readonly [key: string]: unknown;
  }) => Array<readonly [ElementNode, Path]>;
  readonly byId: (
    id: string | undefined,
    root?: string
  ) =>
    | {
        readonly key: NodeKey;
        readonly node: ElementNode;
        readonly path: Path;
        readonly root?: string;
      }
    | undefined;
  readonly byType: (
    type:
      | string
      | { readonly key: string }
      | ReadonlyArray<string | { readonly key: string }>,
    options?: ReadNodesOptions
  ) => Array<{ readonly node: ElementNode; readonly path: Path }>;
  readonly children: (
    at?: Path | Selection,
    root?: string
  ) => readonly Descendant[];
  readonly elementReadOnly: (at?: any) => boolean;
  readonly entries: {
    <T extends Descendant>(options: {
      readonly at?: any;
      readonly match: (node: Descendant, path: Path) => node is T;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly reverse?: boolean;
      readonly root?: string;
      readonly [key: string]: unknown;
    }): IterableIterator<readonly [T, Path]>;
    <P extends { readonly key: string }>(options: {
      readonly at?: any;
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly reverse?: boolean;
      readonly root?: string;
      readonly type: P;
      readonly [key: string]: unknown;
    }): IterableIterator<
      readonly [ExtractPluginNode<P> & Record<string, unknown>, Path]
    >;
    (options?: ReadNodesOptions): IterableIterator<readonly [any, Path]>;
  };
  readonly first: (
    at?: Path | Selection
  ) => readonly [Descendant, Path] | undefined;
  readonly fragment: (at?: Path | Selection) => readonly Descendant[];
  readonly get: {
    <P extends { readonly key: string }>(
      at: Path | Selection | NodeKey | Descendant | string | undefined,
      opts: { readonly type: P; readonly [key: string]: unknown }
    ):
      | readonly [ExtractPluginNode<P> & Record<string, unknown>, Path]
      | undefined;
    <T extends ElementNode>(
      at: T,
      opts?: string | Record<string, unknown>
    ): readonly [T & Record<string, unknown>, Path] | undefined;
    (
      at?: Path | Point | Selection | NodeKey | Descendant | string,
      opts?: string | Record<string, unknown>
    ): readonly [Descendant & Record<string, unknown>, Path] | undefined;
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
    options?: Record<string, unknown>
  ) => IterableIterator<readonly [Descendant, Path]>;
  readonly next: (
    options?: Record<string, unknown>
  ) => readonly [Descendant, Path] | undefined;
  readonly parent: (
    at: Path | Descendant | NodeKey,
    root?: string
  ) => readonly [ElementNode, Path] | undefined;
  readonly path: (
    at: Path | Descendant | NodeKey | string,
    root?: string
  ) => Path | null;
  readonly previous: (
    options?: Record<string, unknown>
  ) => readonly [Descendant, Path] | undefined;
  readonly some: (options?: {
    readonly at?: any;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly mode?: 'all' | 'highest' | 'lowest';
    readonly root?: string;
    readonly [key: string]: unknown;
  }) => boolean;
  readonly string: (at?: Path | Selection, root?: string) => string;
  readonly toArray: (
    options?: ReadNodesOptions
  ) => Array<readonly [Descendant, Path]>;
}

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
  readonly isAcrossBlocks: () => boolean;
  readonly isAtBlockEnd: () => boolean;
  readonly isCollapsed: () => boolean;
  readonly isExpanded: () => boolean;
  readonly isValid: (selection?: any) => boolean;
  readonly intersects: (...args: any[]) => boolean;
  readonly nodeMode: () => string | boolean | null;
  readonly nodes: (
    opts?: Record<string, unknown>
  ) => Array<readonly [Descendant, Path]>;
  readonly range: () => {
    readonly anchor: Point;
    readonly focus: Point;
  } | null;
  readonly ranges: () => ReadonlyArray<{
    readonly anchor: Point;
    readonly focus: Point;
  }>;
  readonly value: () => Selection | null;
}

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
    };

export interface EditorUpdateHelper {
  <T = void>(
    fn: (tx: Transaction) => T
  ): T extends void ? Commit | boolean | null : T;
  (options: CommitMeta): EditorUpdateHelper;
  <T = void>(
    options: CommitMeta,
    fn: (tx: Transaction) => T
  ): T extends void ? Commit | boolean | null : T;
  readonly break: any;
  readonly command: any;
  readonly history: any;
  readonly marks: any;
  readonly nodes: any;
  readonly result: {
    <T>(fn: (tx: Transaction) => T): EditorUpdateResult<T>;
    <T>(options: CommitMeta, fn: (tx: Transaction) => T): EditorUpdateResult<T>;
  };
  readonly selection: any;
  readonly slice: any;
  readonly text: any;
  readonly value: any;
}

export interface EditorKeyHelper {
  (node?: Descendant | Path): string;
  readonly id: string;
}

export interface EditorReadView extends Omit<ReadView, 'root'> {
  readonly isFocused: () => boolean;
  readonly isReadOnly: () => boolean;
  readonly isViewing: () => boolean;
  readonly root: () => string | undefined;
}

/** Memoized read-only facade over the active projected document session. */
export interface EditorRead {
  <T>(fn: (state: EditorRead) => T): T;
  readonly blockAt: (index: number, root?: string) => Descendant | null;
  readonly blockCount: (root?: string) => number;
  readonly children: (root?: string) => readonly Descendant[];
  readonly chunks: (root?: string) => ChunkedList<Descendant> | null;
  readonly docVersion: () => number;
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
  readonly marks: () => Readonly<Record<string, unknown>> | null;
  readonly meta: () => Readonly<Record<string, unknown>>;
  readonly node: (at: Path, root?: string) => Descendant | null;
  readonly nodes: ReadNodesHelper;
  readonly persisted: () => any;
  readonly points: any;
  readonly ranges: any;
  readonly readOnly: () => boolean;
  readonly record: (collection: string, id: string) => unknown;
  readonly records: (() => Readonly<
    Record<string, Readonly<Record<string, unknown>>>
  >) & {
    readonly entries: (
      collection: any
    ) => ReadonlyArray<readonly [string, any]>;
    readonly get: (collection: any, id?: string) => any;
    readonly list: (collection: any) => readonly any[];
  };
  readonly revision: () => number;
  readonly root: (name: string) => readonly Descendant[];
  readonly roots: () => ReadonlyArray<{
    readonly owners: readonly any[];
    readonly root: string;
    readonly [key: string]: unknown;
  }>;
  readonly schema: CompiledSchema;
  readonly selection: ReadSelectionHelper;
  readonly selectionVersion: () => number;
  readonly text: any;
  readonly transfer: {
    readonly check: (...args: any[]) => {
      readonly admitted: boolean;
      readonly [key: string]: unknown;
    };
    readonly nodes: (options?: Record<string, unknown>) => readonly NodeKey[];
    readonly [key: string]: unknown;
  };
  readonly value: () => {
    readonly children: readonly ElementNode[];
    readonly meta?: DocumentValue['meta'];
    readonly records?: DocumentValue['records'];
    readonly roots?: DocumentValue['roots'];
    readonly [key: string]: unknown;
  };
  readonly version: () => number;
  readonly view: EditorReadView;
}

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

export interface DOMRangeLike {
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
  readonly [key: string]: unknown;
}

export interface DOMElementLike {
  readonly before: (...args: any[]) => void;
  readonly children: Iterable<DOMElementLike> & {
    readonly length: number;
    readonly [index: number]: DOMElementLike;
  };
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
  ) => Iterable<T> & { readonly length: number; readonly [index: number]: T };
  readonly remove: () => void;
  readonly scrollIntoView?: (arg?: any) => void;
  readonly [key: string]: unknown;
}

/** Host DOM type registry augmented by browser/React entrypoints (DOM-free in core). */
export interface EditorDomTypeRegistry {
  readonly __domRegistry?: never;
}

export type ResolvedDOMElement = EditorDomTypeRegistry extends {
  element: infer E;
}
  ? E
  : DOMElementLike;

export type ResolvedDOMRange = EditorDomTypeRegistry extends {
  range: infer R;
}
  ? R
  : DOMRangeLike;

type ResolveHandle<T> = T extends { readonly base: infer B } ? B : T;

type ExtractPluginApi<THandle> =
  ResolveHandle<THandle> extends {
    readonly of: (editor: any) => PluginHandleAccess<any, any, infer TApi, any>;
  }
    ? [TApi[keyof TApi]] extends [never]
      ? any
      : TApi & { readonly [method: string]: (...args: any[]) => any }
    : any;

type ExtractPluginCommands<THandle> =
  ResolveHandle<THandle> extends {
    readonly of: (
      editor: any
    ) => PluginHandleAccess<any, infer TCommands, any, any>;
  }
    ? [TCommands[keyof TCommands]] extends [never]
      ? any
      : TCommands & { readonly [command: string]: (...args: any[]) => any }
    : any;

type ExtractPluginOptions<THandle> =
  ResolveHandle<THandle> extends {
    readonly of: (
      editor: any
    ) => PluginHandleAccess<infer TOptions, any, any, any>;
  }
    ? [TOptions[keyof TOptions]] extends [never]
      ? any
      : TOptions & Record<string, unknown>
    : any;

type ExtractPluginState<THandle> =
  ResolveHandle<THandle> extends {
    readonly of: (
      editor: any
    ) => PluginHandleAccess<any, any, any, infer TState>;
  }
    ? [TState[keyof TState]] extends [never]
      ? any
      : string extends keyof TState
        ? any
        : TState
    : any;

export interface PluginInstanceAccess<
  THandle extends { readonly key: string } = { readonly key: string },
> {
  readonly api: ExtractPluginApi<THandle>;
  readonly commands: ExtractPluginCommands<THandle>;
  readonly do: ExtractPluginCommands<THandle>;
  readonly installed: boolean;
  readonly key: THandle['key'];
  readonly options: ExtractPluginOptions<THandle>;
  readonly read: ExtractPluginApi<THandle> &
    Omit<
      {
        readonly list: (...args: any[]) => readonly any[];
        readonly reviewOf: (node: any) => {
          readonly marks: ReadonlyArray<{
            readonly author: string;
            readonly kind: string;
            readonly [key: string]: unknown;
          }>;
          readonly [key: string]: unknown;
        };
      },
      keyof ExtractPluginApi<THandle>
    >;
  readonly rules: any;
  readonly schema: {
    readonly element: any;
    readonly mark: any;
    readonly property: any;
    readonly type: string;
  };
  readonly shortcuts: any;
  readonly slots: any;
  readonly state: StateStore<ExtractPluginState<THandle>>;
  readonly store: {
    readonly get: {
      (): ExtractPluginState<THandle>;
      <K extends keyof ExtractPluginState<THandle> & string>(
        key: K
      ): ExtractPluginState<THandle>[K];
      (key: string, ...args: any[]): any;
    };
    readonly set: {
      (
        updater: (
          current: ExtractPluginState<THandle> & Record<string, unknown>
        ) => any
      ): void;
      (key: string, value: any): void;
      (patch: Partial<ExtractPluginState<THandle>>): void;
    };
    readonly snapshot: () => ExtractPluginState<THandle>;
    readonly subscribe: (
      listener: (
        state: ExtractPluginState<THandle>,
        previous: ExtractPluginState<THandle>
      ) => void
    ) => () => void;
    readonly [key: string]: unknown;
  };
  readonly update: ((
    options?: Record<string, unknown>
  ) => ExtractPluginCommands<THandle>) &
    ExtractPluginCommands<THandle>;
  readonly viewStore: {
    readonly get: {
      (): ExtractPluginState<THandle>;
      <K extends keyof ExtractPluginState<THandle> & string>(
        key: K
      ): ExtractPluginState<THandle>[K];
      (key: string, ...args: any[]): any;
    };
    readonly set: {
      (
        updater: (
          current: ExtractPluginState<THandle> & Record<string, unknown>
        ) => any
      ): void;
      (key: string, value: any): void;
      (
        patch: Partial<ExtractPluginState<THandle>> | Record<string, unknown>
      ): void;
    };
    readonly snapshot: () => ExtractPluginState<THandle>;
    readonly subscribe: (
      listener: (
        state: ExtractPluginState<THandle>,
        previous: ExtractPluginState<THandle>
      ) => void
    ) => () => void;
    readonly [key: string]: unknown;
  };
  readonly [key: string]: unknown;
}

export { type Transaction as EditorCanTransaction } from './transaction';

export type EditorHtmlDiagnosticLike =
  | {
      readonly action?: string;
      readonly code: 'html-unsupported-content';
      readonly impact?: string;
      readonly kind?: string;
      readonly message: string;
      readonly model?: {
        readonly property?: string;
        readonly [key: string]: unknown;
      };
      readonly owner: string;
      readonly severity: 'error' | 'info' | 'warning';
      readonly source?: {
        readonly attribute?: string;
        readonly kind?: string;
        readonly tag?: string;
        readonly [key: string]: unknown;
      };
    }
  | {
      readonly action?: string;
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
      readonly impact?: string;
      readonly kind?: string;
      readonly message: string;
      readonly model?: {
        readonly property?: string;
        readonly [key: string]: unknown;
      };
      readonly owner?: string;
      readonly severity: 'error' | 'info' | 'warning';
      readonly source?: {
        readonly attribute?: string;
        readonly kind?: string;
        readonly tag?: string;
        readonly [key: string]: unknown;
      };
    };

export interface EditorDomApi {
  readonly blur: (...args: any[]) => void;
  readonly clipboard: any;
  readonly drag: any;
  readonly editable: (root?: string | null) => ResolvedDOMElement | null;
  readonly findEventRange: (...args: any[]) => any;
  readonly focus: (...args: any[]) => boolean;
  readonly isComposing: () => boolean;
  readonly isFocused: (...args: any[]) => boolean;
  readonly isReadOnly: () => boolean;
  readonly resolveDOMNode: <T = ResolvedDOMElement>(node: any) => T | null;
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
}

export interface EditorApi {
  readonly dom: EditorDomApi;
  readonly history: any;
  readonly html: {
    readonly parseDocument: (
      html: string,
      options?: Record<string, unknown>
    ) =>
      | {
          readonly data: DocumentValue;
          readonly diagnostics: readonly EditorHtmlDiagnosticLike[];
          readonly document: DocumentValue;
          readonly ok: true;
          readonly [key: string]: unknown;
        }
      | {
          readonly diagnostics: readonly EditorHtmlDiagnosticLike[];
          readonly ok: false;
          readonly [key: string]: unknown;
        };
    readonly parseSlice: (
      html: string,
      options?: Record<string, unknown>
    ) =>
      | {
          readonly data: any;
          readonly diagnostics: readonly EditorHtmlDiagnosticLike[];
          readonly ok: true;
          readonly slice: any;
          readonly [key: string]: unknown;
        }
      | {
          readonly diagnostics: readonly EditorHtmlDiagnosticLike[];
          readonly ok: false;
          readonly [key: string]: unknown;
        };
    readonly serialize: (options?: Record<string, unknown>) => {
      readonly data: string;
      readonly diagnostics: readonly EditorHtmlDiagnosticLike[];
      readonly ok: boolean;
      readonly [key: string]: unknown;
    };
    readonly [key: string]: unknown;
  };
  readonly localSync: any;
  readonly markdown: any;
  readonly react: any;
  readonly sync: any;
  readonly transfer: any;
  readonly [key: string]: unknown;
}

/** Scoped reader and transaction builder bound to a named document root. */
export interface RootScope {
  readonly api: EditorApi;
  readonly children: () => readonly Descendant[];
  readonly name: string;
  readonly node: (path: Path) => Descendant | null;
  readonly read: EditorRead;
  readonly tx: (
    fn: (tx: RootTransaction) => void,
    meta?: CommitMeta
  ) => Commit | null;
  readonly [key: string]: unknown;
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
  readonly setLeafMarks: (
    path: Path,
    marks: Readonly<Record<string, unknown>>
  ) => void;
  readonly setNodeProps: (
    path: Path,
    props: Readonly<Record<string, unknown>>
  ) => void;
  readonly splitNode: (
    path: Path,
    position: number,
    props?: Readonly<Record<string, unknown>>
  ) => void;
}

/** Unified headless editor instance managing transactions, sessions, plugins, and reads. */
export interface Editor<_T = any, _U = any> {
  readonly _resolvePlugin: (
    key: string,
    handle: AnyPluginHandle
  ) => PluginHandleAccess<any, any, any, any>;
  readonly anchor: <T = any>(
    target: any,
    options?: Record<string, unknown>
  ) => {
    readonly release: () => void;
    readonly resolve: (ed?: any) => T | null;
    readonly [key: string]: unknown;
  };
  readonly api: EditorApi;
  readonly applySteps: (
    steps: readonly Step[],
    meta: ReplayMeta
  ) => Commit | null;
  readonly attach: (lazyPlugins: readonly AnyPlugin[]) => void;
  readonly can: ((fn: (tx: Transaction) => void) => boolean) & {
    readonly command: (...args: any[]) => boolean;
  };
  readonly createAnchor: (point: Point, root?: string) => AnchorHandle;
  readonly createRangeAnchor: (
    anchor: Point,
    focus: Point,
    root?: string
  ) => RangeAnchorHandle;
  readonly destroy: () => void;
  readonly getPort: <T>(token: PortToken<T>) => T | undefined;
  readonly getSession: () => DocumentSession;
  readonly id: string;
  readonly key: EditorKeyHelper;
  readonly kit: CompiledKit;
  readonly lastCommit: () => Commit | null;
  readonly plugin: <THandle extends { readonly key: string }>(
    handle: THandle
  ) => PluginInstanceAccess<THandle>;
  readonly read: EditorRead;
  readonly root: (name?: string) => RootScope;
  readonly subscribe: (listener: (commit: Commit) => void) => () => void;
  readonly subscribeCommit: (listener: (commit: Commit) => void) => () => void;
  readonly swapSession: (next: DocumentSession) => DocumentSession;
  readonly tx: (
    fn: (tx: Transaction) => void,
    meta?: CommitMeta
  ) => Commit | null;
  readonly update: EditorUpdateHelper;
  readonly use: <THandle extends PluginHandle<any, any, any, any, any, any>>(
    handle: THandle
  ) => ReturnType<THandle['of']>;
  readonly userId?: string;
}

/** Optional editor creation settings including id, userId, and plugin overrides. */
export interface CreateEditorOptions {
  readonly id?: string;
  readonly overrides?: ReadonlyArray<ConfiguredPlugin<any>>;
  readonly userId?: string;
}

const BUILTIN_EDITOR_COMMANDS = new Set([
  'addMark',
  'delete',
  'deleteSlice',
  'deleteText',
  'insertBreak',
  'insertNodes',
  'insertText',
  'redo',
  'removeMark',
  'removeNodes',
  'replaceSlice',
  'select',
  'setNodes',
  'splitNodes',
  'toggleMark',
  'undo',
  'unwrapNodes',
  'wrapNodes',
]);

function attachMetadataAlias(doc: DocumentValue): DocumentValue {
  if (
    !doc.meta ||
    Object.keys(doc.meta).length === 0 ||
    Object.hasOwn(doc, 'metadata')
  ) {
    return doc;
  }
  const wrapped: Record<string, unknown> = {};
  Object.defineProperty(wrapped, 'children', {
    configurable: true,
    enumerable: true,
    get() {
      return doc.children;
    },
  });
  if (doc.roots !== undefined) wrapped.roots = doc.roots;
  if (doc.records !== undefined) wrapped.records = doc.records;
  wrapped.meta = doc.meta;
  Object.defineProperty(wrapped, 'metadata', {
    configurable: true,
    enumerable: false,
    value: doc.meta,
    writable: false,
  });
  return wrapped as DocumentValue;
}

function normalizeInitialMetadata(
  initial: DocumentSession | DocumentValue | readonly Descendant[]
): DocumentSession | DocumentValue | readonly Descendant[] {
  if (
    isDocumentSession(initial) ||
    Array.isArray(initial) ||
    !initial ||
    typeof initial !== 'object'
  ) {
    return initial;
  }
  const doc = initial as DocumentValue & {
    readonly metadata?: Readonly<Record<string, unknown>>;
  };
  if (doc.metadata && typeof doc.metadata === 'object' && !doc.meta) {
    return { ...doc, meta: doc.metadata };
  }
  return initial;
}

function validateTreeProperties(
  nodes: readonly Descendant[],
  validate: (node: ElementNode) => boolean,
  seen: Set<ElementNode>
): boolean {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (!seen.has(node)) {
      seen.add(node);
      if (!validate(node)) return false;
    }
    if (
      node.children.length > 0 &&
      !validateTreeProperties(node.children, validate, seen)
    ) {
      return false;
    }
  }
  return true;
}

interface DirtySchemaTarget {
  path: Path;
  root: string | undefined;
  subtree: boolean;
}

function validateStepsSchemaProps(
  steps: readonly Step[],
  afterValue: DocumentValue,
  schema: CompiledSchema
): boolean {
  if (!schema.hasPropertyValidators || !schema.validateNodeProps) return true;
  const validate = schema.validateNodeProps;
  const dirty: DirtySchemaTarget[] = [];

  for (const step of steps) {
    for (let i = dirty.length - 1; i >= 0; i -= 1) {
      const target = dirty[i];
      if (target.path.length === 0) {
        if (step.kind === 'rootOp' && step.root === target.root) {
          dirty.splice(i, 1);
        }
        continue;
      }
      if (
        step.kind === 'splitNode' &&
        step.root === target.root &&
        pathEquals(target.path, step.path)
      ) {
        dirty.push({
          path: [...step.path.slice(0, -1), (step.path.at(-1) ?? 0) + 1],
          root: target.root,
          subtree: target.subtree,
        });
        continue;
      }
      const nextPath = mapPath(target.path, step, target.root);
      if (nextPath === null) {
        dirty.splice(i, 1);
        continue;
      }
      if (
        step.kind === 'moveNode' &&
        step.fromRoot === target.root &&
        (pathEquals(target.path, step.from) ||
          pathIsAncestor(step.from, target.path))
      ) {
        target.root = step.toRoot;
      }
      target.path = nextPath;
    }

    if (step.kind === 'spliceChildren') {
      for (let j = 0; j < step.insert.length; j += 1) {
        dirty.push({
          path: [...step.path, step.index + j],
          root: step.root,
          subtree: true,
        });
      }
    } else if (step.kind === 'setProps') {
      dirty.push({
        path: step.path,
        root: step.root,
        subtree: false,
      });
    } else if (step.kind === 'splitNode') {
      dirty.push({
        path: [...step.path.slice(0, -1), (step.path.at(-1) ?? 0) + 1],
        root: step.root,
        subtree: false,
      });
    } else if (step.kind === 'rootOp' && step.op === 'create') {
      dirty.push({
        path: [],
        root: step.root,
        subtree: true,
      });
    }
  }

  const seen = new Set<ElementNode>();
  for (const target of dirty) {
    if (target.path.length === 0) {
      const rootNodes =
        target.root === undefined
          ? afterValue.children
          : afterValue.roots && Object.hasOwn(afterValue.roots, target.root)
            ? afterValue.roots[target.root]
            : [];
      if (!validateTreeProperties(rootNodes, validate, seen)) return false;
      continue;
    }
    const node = getNodeAtDoc(afterValue, target.path, target.root);
    if (!node || !isElementNode(node)) continue;
    if (target.subtree) {
      if (!validateTreeProperties([node], validate, seen)) return false;
    } else if (!seen.has(node)) {
      seen.add(node);
      if (!validate(node)) return false;
    }
  }
  return true;
}

function isMeaningfulDocStep(step: Step): boolean {
  if (step.kind === 'setSelection') return false;
  if (
    step.kind === 'setProps' ||
    step.kind === 'setLeafMarks' ||
    step.kind === 'setMeta'
  ) {
    for (const k of Object.keys(step.next)) {
      if (!sameValue(step.prev[k], step.next[k])) return true;
    }
    return false;
  }
  return true;
}

function resolveCommandName(cmd: unknown): string {
  if (typeof cmd === 'string') return cmd;
  if (cmd && typeof cmd === 'object') {
    const rec = cmd as Record<string, unknown>;
    if (typeof rec.name === 'string') return rec.name;
    if (typeof rec.key === 'string') return rec.key;
  }
  return typeof cmd === 'number' || typeof cmd === 'boolean' ? String(cmd) : '';
}

function getNodeId(node: Descendant): string | null {
  const { id } = node as { readonly id?: unknown };
  return typeof id === 'string' && id.length > 0 ? id : null;
}

function preserveProjectedNodeKeys(
  rawList: readonly Descendant[],
  projList: readonly Descendant[],
  preserve: (prev: object, next: object) => void
): void {
  if (rawList === projList) return;
  const rawSet = new Set<object>(rawList);
  const rawById = new Map<string, Descendant>();
  for (const r of rawList) {
    const rid = getNodeId(r);
    if (rid !== null && !rawById.has(rid)) rawById.set(rid, r);
  }
  const claimedRaw = new Set<object>();
  const sameLength = rawList.length === projList.length;

  for (let i = 0; i < projList.length; i += 1) {
    const p = projList[i];
    if (rawSet.has(p)) {
      claimedRaw.add(p);
      continue;
    }

    let matched: Descendant | undefined;
    const origin = getProjectedNodeOrigin(p);
    if (origin && rawSet.has(origin) && !claimedRaw.has(origin)) {
      matched = origin as Descendant;
    }

    if (!matched) {
      const pid = getNodeId(p);
      if (pid !== null) {
        const byId = rawById.get(pid);
        if (
          byId &&
          !claimedRaw.has(byId) &&
          isElementNode(byId) === isElementNode(p) &&
          (!isElementNode(byId) || !isElementNode(p) || byId.type === p.type)
        ) {
          matched = byId;
        }
      }
    }

    if (!matched && sameLength) {
      const r = rawList[i];
      const rid = getNodeId(r);
      const pid = getNodeId(p);
      if (
        !claimedRaw.has(r) &&
        (rid === null || pid === null || rid === pid) &&
        isElementNode(r) === isElementNode(p) &&
        (!isElementNode(r) || !isElementNode(p) || r.type === p.type)
      ) {
        matched = r;
      }
    }

    if (!matched) continue;
    claimedRaw.add(matched);
    preserve(matched, p);
    if (isElementNode(matched) && isElementNode(p)) {
      preserveProjectedNodeKeys(matched.children, p.children, preserve);
    }
  }
}

function kitToPluginInputs(kit: CompiledKit): AnyPlugin[] {
  return kit.pluginsOrdered.map((e) =>
    Object.keys(e.options).length > 0 ? e.handle.configure(e.options) : e.handle
  );
}

/** Creates an editor bound to a compiled kit and document session or value. */
export function createEditor(
  kit: CompiledKit,
  initial: DocumentSession | DocumentValue | readonly Descendant[],
  options?: CreateEditorOptions
): Editor {
  let activeKit =
    options?.overrides && options.overrides.length > 0
      ? createKit([...kitToPluginInputs(kit), ...options.overrides])
      : kit;

  const normalizedInitial = normalizeInitialMetadata(initial);
  let session: InternalSession = isDocumentSession(normalizedInitial)
    ? normalizedInitial
    : (createDocumentSession(
        normalizedInitial as DocumentValue | readonly Descendant[]
      ) as InternalSession);

  if (session.destroyed) {
    throw new Error(`Cannot attach destroyed DocumentSession "${session.id}"`);
  }

  const listeners = new Set<(commit: Commit) => void>();
  const pluginAccessCache = new Map<
    AnyPluginHandle,
    PluginHandleAccess<any, any, any, any>
  >();
  const optionOverrides = new Map<string, Record<string, unknown>>();
  if (options?.overrides) {
    for (const ov of options.overrides) {
      optionOverrides.set(ov.handle.key, {
        ...optionOverrides.get(ov.handle.key),
        ...(ov.options as Record<string, unknown>),
      });
    }
  }

  let destroyed = false;
  let lastCommitRef: Commit | null = null;
  let inCommitLock = false;
  let deliveringCommit = false;
  let dryRunDepth = 0;
  let readOnlyGuardDepth = 0;
  let activeDryRunner: ReturnType<typeof createTransactionHandle> | null = null;
  let activeUpdateTx: Transaction | null = null;
  const activatedPlugins = new Set<symbol>();
  const resolvingPlugins = new Set<AnyPluginHandle>();
  const resolvingPluginKeys = new Set<string>();
  const resolvingAccess = new Map<
    AnyPluginHandle,
    PluginHandleAccess<any, any, any, any>
  >();
  const pluginCleanups: Array<() => void> = [];
  const pluginBeforePublishHandlers: Array<
    (ctx: {
      readonly commit: CommitDraft;
      readonly draft: CommitDraft;
      readonly editor: Editor;
      readonly tx: Transaction | null;
    }) => unknown
  > = [];
  const pluginCommitHandlers: Array<(commit: Commit) => void> = [];
  const pluginInvariants: Array<{
    readonly check: (
      ctx: CommitDraft & {
        readonly document: DocumentValue;
        readonly draft: CommitDraft;
        readonly editor: Editor;
      }
    ) => unknown;
    readonly pluginKey: string;
  }> = [];
  const pluginCorrections: Array<{
    readonly correct?: (ctx: {
      readonly editor: Editor;
      readonly entry: readonly [Descendant, Path];
      readonly node: Descendant;
      readonly path: Path;
      readonly tx: Transaction;
    }) => void;
    readonly normalize?: (ctx: {
      readonly editor: Editor;
      readonly tx: Transaction;
    }) => void;
    readonly pluginKey: string;
  }> = [];
  const commandMiddlewares = new Map<
    string,
    Array<(ctx: Record<string, unknown>) => unknown>
  >();
  const readMiddlewares = new Map<
    string,
    Array<(ctx: Record<string, unknown>) => unknown>
  >();
  const pluginReadMeta = new WeakMap<
    AnyPluginHandle,
    {
      readonly getLiveReads: () => Record<string, unknown>;
      readonly readProxy: Record<string, unknown>;
      readonly slots: Record<string, unknown>;
      readonly updateMethods: Record<string, unknown>;
    }
  >();
  const viewFlags = {
    focused: false,
    readOnly: false,
    root: 'main',
    viewing: false,
  };
  const historyMetaStack: Array<{
    readonly merge?: boolean;
    readonly save?: boolean;
  }> = [];
  const admissionChecks = new Set<EditorAdmissionCheck>();
  const pendingDeliveries: Array<{
    readonly commit: Commit;
    readonly skipCapabilities?: boolean;
    readonly targetSession: InternalSession;
  }> = [];

  // Memoized ReadView & DocumentValue keyed by session, version, readEpoch, and kit.
  let cachedReadSession: InternalSession | null = null;
  let cachedReadVersion = -1;
  let cachedReadEpoch = -1;
  let cachedReadKit: CompiledKit | null = null;
  let cachedReadView: ReadView | null = null;
  let cachedDocValue: DocumentValue | null = null;

  const getOrderedCapabilities = (): ReadonlyArray<CapabilitySlot<any, any>> =>
    activeKit.capabilities;

  const getCapabilityInstance = (
    slot: CapabilitySlot<any, any>
  ): CapabilityInstance<any, any> | undefined =>
    session.capabilityInstances.get(slot.id);

  const notifyListeners = (commit: Commit): void => {
    let firstError: unknown;
    let hasError = false;
    for (const listener of [...listeners]) {
      try {
        listener(commit);
      } catch (error) {
        if (!hasError) {
          hasError = true;
          firstError = error;
        }
      }
    }
    if (hasError) throw firstError;
  };

  const makeChangedSet = (docChanged: boolean, selectionChanged: boolean) => {
    const keys = new Set<string>();
    if (docChanged) keys.add('document');
    if (selectionChanged) keys.add('selection');
    return {
      document: docChanged,
      has: (k: string) => keys.has(k),
      hasAny: (...ks: string[]) => ks.some((k) => keys.has(k)),
      nodeKeys: () => [],
      selection: selectionChanged,
    };
  };

  const sessionHost: SessionHost = {
    applySteps: (steps, meta) => applySteps(steps, meta),
    getPort: (token) => session.getPort(token),
    getValue: () => session.valueRef,
    invalidateRead: () => {
      cachedReadView = null;
      cachedDocValue = null;
      if (destroyed || session.destroyed || session.detached || inCommitLock) {
        return;
      }
      const viewCommit: Commit = {
        after: session.valueRef,
        before: session.valueRef,
        changed: makeChangedSet(false, false),
        changes: { empty: true },
        docChanged: false,
        meta: { origin: 'read:invalidate', save: false },
        selectionAfter: session.selection,
        selectionBefore: session.selection,
        selectionChanged: false,
        steps: [],
        tags: [],
        version: session.version,
      };
      notifyListeners(viewCommit);
    },
    registerPort: (token, impl) => session.registerPort(token, impl),
    userId: options?.userId,
  };

  if (session.detached) {
    session.resume(activeKit.capabilities, sessionHost);
  } else {
    session.mountCapabilities(activeKit.capabilities, sessionHost);
  }

  const projectReadView = (rawValue: DocumentValue): ReadView => {
    if ((activeKit.hookMask & HOOK_PROJECT_READ) === 0) {
      const mainChunks = getDocMainChunks(rawValue);
      const lazyView = {
        meta: rawValue.meta ?? EMPTY_META,
        records: rawValue.records ?? EMPTY_RECORDS,
        roots: rawValue.roots ?? EMPTY_ROOTS,
        selection: session.selection,
        storedMarks: session.storedMarks,
      } as ReadView;
      Object.defineProperty(lazyView, 'children', {
        configurable: true,
        enumerable: true,
        get() {
          return chunkedToArray(mainChunks);
        },
      });
      return lazyView;
    }
    let view: ReadView = {
      children: rawValue.children,
      meta: rawValue.meta ?? EMPTY_META,
      records: rawValue.records ?? EMPTY_RECORDS,
      roots: rawValue.roots ?? EMPTY_ROOTS,
      selection: session.selection,
      storedMarks: session.storedMarks,
    };
    const caps = getOrderedCapabilities();
    for (const cap of caps) {
      if ((cap.hookMask & HOOK_PROJECT_READ) === 0) continue;
      const inst = getCapabilityInstance(cap);
      if (inst?.projectRead) {
        view = inst.projectRead(view);
      }
    }
    preserveProjectedNodeKeys(
      rawValue.children,
      view.children,
      session.copyNodeKey
    );
    if (rawValue.roots && view.roots) {
      const viewRoots = view.roots;
      for (const rKey of Object.keys(viewRoots)) {
        if (
          Object.hasOwn(rawValue.roots, rKey) &&
          Object.hasOwn(viewRoots, rKey)
        ) {
          preserveProjectedNodeKeys(
            rawValue.roots[rKey],
            viewRoots[rKey],
            session.copyNodeKey
          );
        }
      }
    }
    return view;
  };

  const viewToDocumentValue = (v: ReadView): DocumentValue => {
    const hasMeta = Object.keys(v.meta).length > 0;
    return {
      children: v.children,
      ...(Object.keys(v.roots).length > 0 ? { roots: v.roots } : {}),
      ...(Object.keys(v.records).length > 0 ? { records: v.records } : {}),
      ...(hasMeta ? { meta: v.meta, metadata: v.meta } : {}),
    };
  };

  const getProjectedRead = (): ReadView => {
    if (destroyed || session.destroyed) {
      return DESTROYED_READ_VIEW;
    }
    if (
      cachedReadView !== null &&
      cachedReadSession === session &&
      cachedReadVersion === session.version &&
      cachedReadEpoch === session.readEpoch &&
      cachedReadKit === activeKit
    ) {
      return cachedReadView;
    }

    const view = projectReadView(session.valueRef);
    cachedReadSession = session;
    cachedReadVersion = session.version;
    cachedReadEpoch = session.readEpoch;
    cachedReadKit = activeKit;
    cachedReadView = view;
    cachedDocValue =
      (activeKit.hookMask & HOOK_PROJECT_READ) === 0
        ? attachMetadataAlias(session.valueRef)
        : viewToDocumentValue(view);
    return view;
  };

  const abortCapabilities = (targetSession: InternalSession): void => {
    for (const inst of targetSession.capabilityInstances.values()) {
      try {
        inst.onAbort?.();
      } catch {
        // isolate abort failures
      }
    }
  };

  const deliverOneCommit = (
    targetSession: InternalSession,
    commit: Commit,
    skipCapabilities = false
  ): void => {
    let firstError: unknown;
    let hasError = false;
    if (!skipCapabilities && (activeKit.hookMask & HOOK_ON_COMMIT) !== 0) {
      const caps = getOrderedCapabilities();
      for (const cap of caps) {
        if ((cap.hookMask & HOOK_ON_COMMIT) === 0) continue;
        const inst = targetSession.capabilityInstances.get(cap.id);
        if (!inst?.onCommit) continue;
        try {
          inst.onCommit(commit);
        } catch (error) {
          if (!hasError) {
            hasError = true;
            firstError = error;
          }
        }
      }
    }
    if (!skipCapabilities && pluginCommitHandlers.length > 0) {
      for (const handler of [...pluginCommitHandlers]) {
        try {
          handler(commit);
        } catch (error) {
          if (!hasError) {
            hasError = true;
            firstError = error;
          }
        }
      }
    }
    try {
      notifyListeners(commit);
    } catch (error) {
      if (!hasError) {
        hasError = true;
        firstError = error;
      }
    }
    if (hasError) throw firstError;
  };

  const deliverCommit = (
    targetSession: InternalSession,
    commit: Commit,
    skipCapabilities = false
  ): void => {
    if (deliveringCommit) {
      pendingDeliveries.push({ commit, skipCapabilities, targetSession });
      return;
    }
    deliveringCommit = true;
    let firstError: unknown;
    let hasError = false;
    try {
      try {
        deliverOneCommit(targetSession, commit, skipCapabilities);
      } catch (error) {
        hasError = true;
        firstError = error;
      }
      while (pendingDeliveries.length > 0) {
        if (destroyed) break;
        const next = pendingDeliveries.shift();
        if (!next) break;
        try {
          deliverOneCommit(
            next.targetSession,
            next.commit,
            next.skipCapabilities
          );
        } catch (error) {
          if (!hasError) {
            hasError = true;
            firstError = error;
          }
        }
      }
    } finally {
      deliveringCommit = false;
      pendingDeliveries.length = 0;
    }
    if (hasError) throw firstError;
  };

  const isSessionOwned = (target: InternalSession): boolean =>
    !destroyed &&
    !target.destroyed &&
    !target.detached &&
    target.getActiveHost() === sessionHost;

  const commitSteps = (
    targetSession: InternalSession,
    beforeValue: DocumentValue,
    afterValue: DocumentValue,
    beforeSel: Selection | null,
    afterSel: Selection | null,
    afterStoredMarks: Readonly<Record<string, unknown>> | null,
    steps: readonly Step[],
    meta: CommitMeta,
    onPublish?: () => void
  ): Commit | null => {
    if (!isSessionOwned(targetSession) || session !== targetSession) {
      abortCapabilities(targetSession);
      return null;
    }
    const docChanged =
      steps.some((s) => s.kind !== 'setSelection') &&
      afterValue !== beforeValue;
    const selectionChanged =
      afterSel !== beforeSel || steps.some((s) => s.kind === 'setSelection');
    const storedMarksChanged = afterStoredMarks !== targetSession.storedMarks;
    const hasFieldUpdates = Boolean(
      (meta as Record<string, unknown>).__hasFieldChanges
    );

    if (
      !docChanged &&
      !selectionChanged &&
      !storedMarksChanged &&
      !hasFieldUpdates
    ) {
      abortCapabilities(targetSession);
      return null;
    }

    const frozenSteps = Object.freeze(steps.slice());
    const draft: CommitDraft = {
      after: afterValue,
      before: beforeValue,
      meta,
      selectionAfter: afterSel,
      selectionBefore: beforeSel,
      steps: frozenSteps,
    };

    // Phase 1: readOnly gate, schema property validation & beforeCommit veto check (atomic rollback on refusal)
    const isReadOnly =
      targetSession.getPort(DOMHostPort)?.isReadOnly() ?? viewFlags.readOnly;
    if (
      docChanged &&
      isReadOnly &&
      meta.origin !== 'editor:init' &&
      meta.origin !== 'local-sync:hydrate' &&
      !isTrustedRemoteActive(targetSession)
    ) {
      countWork('commit.veto');
      abortCapabilities(targetSession);
      return null;
    }
    if (
      docChanged &&
      !validateStepsSchemaProps(frozenSteps, afterValue, activeKit.schema)
    ) {
      countWork('commit.veto');
      abortCapabilities(targetSession);
      return null;
    }
    if (admissionChecks.size > 0) {
      for (const check of [...admissionChecks]) {
        const res = check(draft);
        if (
          res === false ||
          (res && typeof res === 'object' && 'allow' in res && !res.allow)
        ) {
          countWork('commit.veto');
          abortCapabilities(targetSession);
          return null;
        }
      }
    }
    if (pluginInvariants.length > 0) {
      const invCtx = {
        ...draft,
        document: afterValue,
        draft,
        editor,
      };
      for (const inv of [...pluginInvariants]) {
        const res = inv.check(invCtx);
        if (
          res === false ||
          (res &&
            typeof res === 'object' &&
            (('ok' in res && (res as { ok?: unknown }).ok === false) ||
              ('allow' in res && (res as { allow?: unknown }).allow === false)))
        ) {
          countWork('commit.veto');
          abortCapabilities(targetSession);
          return null;
        }
      }
    }
    if ((activeKit.hookMask & HOOK_BEFORE_COMMIT) !== 0) {
      const caps = getOrderedCapabilities();
      for (const cap of caps) {
        if ((cap.hookMask & HOOK_BEFORE_COMMIT) === 0) continue;
        const inst = targetSession.capabilityInstances.get(cap.id);
        if (inst?.beforeCommit) {
          const admission = inst.beforeCommit(draft);
          if (!admission.allow) {
            countWork('commit.veto');
            abortCapabilities(targetSession);
            return null;
          }
        }
      }
    }

    if (!isSessionOwned(targetSession) || session !== targetSession) {
      abortCapabilities(targetSession);
      return null;
    }

    // Phase 2: prepareCommit & plugin beforePublish hooks run BEFORE mutating anchors so a throw or veto rolls back cleanly.
    if ((activeKit.hookMask & HOOK_PREPARE_COMMIT) !== 0) {
      const caps = getOrderedCapabilities();
      for (const cap of caps) {
        if ((cap.hookMask & HOOK_PREPARE_COMMIT) === 0) continue;
        const inst = targetSession.capabilityInstances.get(cap.id);
        inst?.prepareCommit?.(draft);
      }
    }
    if (pluginBeforePublishHandlers.length > 0) {
      for (const handler of [...pluginBeforePublishHandlers]) {
        const res = handler({
          commit: draft,
          draft,
          editor,
          tx: activeUpdateTx,
        });
        if (
          res === false ||
          (res &&
            typeof res === 'object' &&
            (('allow' in res && (res as { allow?: unknown }).allow === false) ||
              ('ok' in res && (res as { ok?: unknown }).ok === false)))
        ) {
          countWork('commit.veto');
          abortCapabilities(targetSession);
          return null;
        }
      }
    }

    if (!isSessionOwned(targetSession) || session !== targetSession) {
      abortCapabilities(targetSession);
      return null;
    }

    if (docChanged) {
      targetSession.anchors.mapSteps(frozenSteps);
    }

    // Publish atomically onto live session
    targetSession.valueRef = afterValue;
    targetSession.selection = afterSel;
    targetSession.storedMarks = afterStoredMarks;
    targetSession.version += 1;
    if (docChanged) targetSession.docVersion += 1;
    if (selectionChanged) targetSession.selectionVersion += 1;
    cachedReadView = null;
    cachedDocValue = null;
    countWork('commit.publish');

    const commit: Commit = {
      after: afterValue,
      before: beforeValue,
      changed: makeChangedSet(docChanged, selectionChanged),
      changes: { empty: !docChanged },
      docChanged,
      meta,
      selectionAfter: afterSel,
      selectionBefore: beforeSel,
      selectionChanged,
      steps: frozenSteps,
      tags: typeof meta.tags === 'string' ? [meta.tags] : (meta.tags ?? []),
      version: targetSession.version,
    };
    lastCommitRef = commit;

    // Release commit lock right after publish
    onPublish?.();

    deliverCommit(targetSession, commit);
    return commit;
  };

  function applySteps(steps: readonly Step[], meta: ReplayMeta): Commit | null {
    if (readOnlyGuardDepth > 0) return null;
    if (!isSessionOwned(session) || steps.length === 0) {
      return null;
    }
    if (dryRunDepth > 0 && activeDryRunner !== null) {
      for (const step of steps) {
        activeDryRunner.txHandle.pushStep(step);
      }
      return null;
    }
    if (inCommitLock) {
      throw new Error('Nested editor.applySteps() calls are not allowed');
    }
    const targetSession = session;
    const stagedTracker = targetSession.createStagedTracker();
    inCommitLock = true;
    let didCommit = false;
    try {
      const beforeValue = targetSession.valueRef;
      const beforeSel = targetSession.selection;
      let curValue = beforeValue;
      let curSel = beforeSel;

      for (const step of steps) {
        if (step.kind === 'setSelection') {
          curSel = step.next;
        } else {
          curValue = applyStep(curValue, step, stagedTracker);
          curSel = mapSelection(curSel, step);
        }
      }

      return commitSteps(
        targetSession,
        beforeValue,
        curValue,
        beforeSel,
        curSel,
        targetSession.storedMarks,
        steps,
        meta ?? {},
        () => {
          stagedTracker.commit();
          didCommit = true;
          inCommitLock = false;
        }
      );
    } catch (error) {
      if (!didCommit) abortCapabilities(targetSession);
      throw error;
    } finally {
      inCommitLock = false;
    }
  }

  function runTxNow(
    fn: (t: Transaction) => void,
    meta: CommitMeta
  ): Commit | null {
    if (readOnlyGuardDepth > 0) return null;
    if (!isSessionOwned(session)) return null;
    if (inCommitLock) {
      throw new Error('Nested editor.tx() calls are not allowed');
    }
    const targetSession = session;
    const stagedTracker = targetSession.createStagedTracker();
    inCommitLock = true;
    const beforeValue = targetSession.valueRef;
    const beforeSel = targetSession.selection;

    const runner = createTransactionHandle({
      beforeSel,
      beforeStoredMarks: targetSession.storedMarks,
      beforeValue,
      getNodeKey: targetSession.getNodeKey,
      onReplaceNode: stagedTracker,
      projectForRead:
        (activeKit.hookMask & HOOK_PROJECT_READ) !== 0
          ? (val) => viewToDocumentValue(projectReadView(val))
          : undefined,
      resolvePlugin: (handle) => {
        const inst = editor.plugin(handle);
        return { ...inst.api, ...inst.commands };
      },
      schema: activeKit.schema,
      stateFields: targetSession.stateFields,
    });

    let didCommit = false;
    const prevUpdateTx = activeUpdateTx;
    activeUpdateTx = runner.txHandle;
    try {
      if ((activeKit.hookMask & HOOK_INTERCEPT_TX) !== 0) {
        const caps = getOrderedCapabilities();
        const interceptors: Array<(t: Transaction, next: () => void) => void> =
          [];
        for (const cap of caps) {
          if ((cap.hookMask & HOOK_INTERCEPT_TX) === 0) continue;
          const inst = targetSession.capabilityInstances.get(cap.id);
          if (inst?.interceptTx) {
            interceptors.push(inst.interceptTx);
          }
        }
        let idx = 0;
        const dispatch = (): void => {
          if (idx < interceptors.length) {
            const current = interceptors[idx];
            idx += 1;
            current(runner.txHandle, dispatch);
          } else {
            fn(runner.txHandle);
          }
        };
        dispatch();
      } else {
        fn(runner.txHandle);
      }

      if (
        pluginCorrections.length > 0 &&
        meta.origin !== 'plugin:correction' &&
        runner.getSteps().some((s) => s.kind !== 'setSelection')
      ) {
        const MAX_CORRECTION_PASSES = 8;
        for (let pass = 0; pass < MAX_CORRECTION_PASSES; pass += 1) {
          const stepsBeforePass = runner.getSteps().length;
          const rootsToVisit: Array<string | undefined> = [undefined];
          const curRoots = runner.getCurValue().roots;
          if (curRoots) {
            for (const rName of Object.keys(curRoots)) {
              if (Object.hasOwn(curRoots, rName)) rootsToVisit.push(rName);
            }
          }
          for (const entry of [...pluginCorrections]) {
            if (entry.correct) {
              for (const rootName of rootsToVisit) {
                const queue: Array<{
                  path: Path;
                  root: string | undefined;
                } | null> = [];
                for (const [, p] of runner.txHandle.nodes.entries(
                  rootName !== undefined ? { root: rootName } : undefined
                )) {
                  queue.push({ path: p, root: rootName });
                }
                let stepCursor = runner.getSteps().length;
                for (let qIdx = 0; qIdx < queue.length; qIdx += 1) {
                  const allSteps = runner.getSteps();
                  if (allSteps.length > stepCursor) {
                    for (
                      let sIdx = stepCursor;
                      sIdx < allSteps.length;
                      sIdx += 1
                    ) {
                      const st = allSteps[sIdx];
                      for (let r = qIdx; r < queue.length; r += 1) {
                        const item = queue[r];
                        if (!item) continue;
                        const nextP = mapPath(item.path, st, item.root);
                        if (nextP === null) {
                          queue[r] = null;
                        } else {
                          const nextR =
                            st.kind === 'moveNode' &&
                            st.fromRoot === item.root &&
                            (pathEquals(item.path, st.from) ||
                              pathIsAncestor(st.from, item.path))
                              ? st.toRoot
                              : item.root;
                          queue[r] = { path: nextP, root: nextR };
                        }
                      }
                    }
                    stepCursor = allSteps.length;
                  }
                  const curItem = queue[qIdx];
                  if (!curItem) continue;
                  const liveNode = getNodeAtDoc(
                    runner.getCurValue(),
                    curItem.path,
                    curItem.root
                  );
                  if (!liveNode) continue;
                  entry.correct({
                    editor,
                    entry: [liveNode, curItem.path],
                    node: liveNode,
                    path: curItem.path,
                    ...(curItem.root !== undefined
                      ? { root: curItem.root }
                      : {}),
                    tx: runner.txHandle,
                  });
                }
              }
            }
            if (entry.normalize) {
              entry.normalize({ editor, tx: runner.txHandle });
            }
          }
          const addedSteps = runner.getSteps().slice(stepsBeforePass);
          if (!addedSteps.some(isMeaningfulDocStep)) {
            break;
          }
        }
      }

      runner.seal();

      const runnerFlags = runner.getHistoryFlags();
      const runnerTags = runner.getTags();
      const baseTags =
        typeof meta.tags === 'string'
          ? [meta.tags]
          : Array.isArray(meta.tags)
            ? [...meta.tags]
            : [];
      const mergedTags =
        runnerTags.length > 0
          ? Array.from(new Set([...baseTags, ...runnerTags]))
          : baseTags;
      let mergedSave = runnerFlags.save ?? meta.save;
      let mergedMerge = runnerFlags.merge;
      for (const scope of historyMetaStack) {
        if (scope.save === false) mergedSave = false;
        if (scope.merge === false) mergedMerge = false;
      }
      const effectiveMeta: CommitMeta & Record<string, unknown> = {
        ...meta,
        ...(mergedSave !== undefined ? { save: mergedSave } : {}),
        ...(mergedMerge !== undefined ? { merge: mergedMerge } : {}),
        ...(mergedTags.length > 0 ? { tags: mergedTags } : {}),
        ...(runner.hasFieldChanges() ? { __hasFieldChanges: true } : {}),
      };

      return commitSteps(
        targetSession,
        beforeValue,
        runner.getCurValue(),
        beforeSel,
        runner.getCurSel(),
        runner.getCurStoredMarks(),
        runner.getSteps(),
        effectiveMeta,
        () => {
          runner.applyStagedFields();
          stagedTracker.commit();
          didCommit = true;
          inCommitLock = false;
        }
      );
    } catch (error) {
      if (!didCommit) abortCapabilities(targetSession);
      throw error;
    } finally {
      activeUpdateTx = prevUpdateTx;
      runner.seal();
      inCommitLock = false;
    }
  }

  function tx(
    fn: (t: Transaction) => void,
    meta: CommitMeta = {}
  ): Commit | null {
    if (!isSessionOwned(session)) return null;
    if (dryRunDepth > 0 && activeDryRunner !== null) {
      const prevUpdateTx = activeUpdateTx;
      activeUpdateTx = activeDryRunner.txHandle;
      try {
        fn(activeDryRunner.txHandle);
      } finally {
        activeUpdateTx = prevUpdateTx;
      }
      return null;
    }
    return runTxNow(fn, meta);
  }

  const nodesIter = function* (
    opts?: ReadNodesOptions
  ): IterableIterator<readonly [Descendant, Path]> {
    const list = read.children(opts?.root);
    const entries: Array<readonly [Descendant, Path]> = [];
    const walk = (nodes: readonly Descendant[], prefix: Path) => {
      for (let i = 0; i < nodes.length; i += 1) {
        const item = nodes[i];
        const p = [...prefix, i];
        if (!opts?.match || opts.match(item, p)) {
          entries.push([item, p] as const);
        }
        if (isElementNode(item)) {
          walk(item.children, p);
        }
      }
    };
    walk(list, []);
    if (opts?.reverse) entries.reverse();
    for (const entry of entries) yield entry;
  };

  const readNodesHelper: ReadNodesHelper = Object.assign(nodesIter, {
    above: (opts?: ReadNodesOptions) => {
      const targetPath: Path | undefined = Array.isArray(opts?.at)
        ? opts.at
        : read.selection()?.kind === 'text'
          ? (read.selection() as { readonly anchor: Point }).anchor.path
          : undefined;
      if (!targetPath) return undefined;
      for (let len = targetPath.length; len >= 1; len -= 1) {
        const p = targetPath.slice(0, len);
        const n = read.node(p, opts?.root);
        if (n && isElementNode(n) && (!opts?.match || opts.match(n, p))) {
          return [n, p] as const;
        }
      }
      return undefined;
    },
    block: (opts?: {
      readonly at?: any;
      readonly match?: (node: ElementNode, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly root?: string;
    }) => readNodesHelper.blocks(opts)[0],
    blocks: (opts?: {
      readonly at?: any;
      readonly match?: (node: ElementNode, path: Path) => boolean;
      readonly mode?: 'all' | 'highest' | 'lowest';
      readonly root?: string;
    }) => {
      const out: Array<readonly [ElementNode, Path]> = [];
      for (const [n, p] of nodesIter({
        at: opts?.at,
        mode: opts?.mode,
        root: opts?.root,
      })) {
        if (isElementNode(n) && (!opts?.match || opts.match(n, p))) {
          out.push([n, p] as const);
        }
      }
      return out;
    },
    byId: (id: string | undefined, root?: string) => {
      if (!id) return undefined;
      for (const [node, path] of readNodesHelper.blocks({ root })) {
        if (node.id === id) {
          return { key: session.getNodeKey(node), node, path, root };
        }
      }
      return undefined;
    },
    byType: (
      type:
        | string
        | { readonly key: string }
        | ReadonlyArray<string | { readonly key: string }>,
      opts?: ReadNodesOptions
    ) => {
      const targetTypes = new Set(
        (Array.isArray(type) ? type : [type]).map((t) =>
          typeof t === 'string' ? t : t.key
        )
      );
      return readNodesHelper
        .blocks({
          ...opts,
          match: (n) => targetTypes.has(n.type),
        })
        .map(([node, path]) => ({ node, path }));
    },
    children: (at?: Path | Selection, root?: string) => {
      const path = Array.isArray(at) ? at : [];
      if (path.length === 0) return read.children(root);
      const parent = read.node(path, root);
      return parent && isElementNode(parent) ? parent.children : [];
    },
    elementReadOnly: () => false,
    entries: nodesIter as ReadNodesHelper['entries'],
    first: (at?: Path | Selection) => {
      const p = Array.isArray(at) ? at : [];
      const n = p.length === 0 ? read.children()[0] : read.node(p);
      return n ? ([n, p.length === 0 ? [0] : p] as const) : undefined;
    },
    fragment: () => read.children(),
    get: ((
      at?: Path | Selection | NodeKey | Descendant | string,
      opts?: string | Record<string, unknown>
    ) => {
      const root =
        typeof opts === 'string'
          ? opts
          : typeof opts?.root === 'string'
            ? opts.root
            : undefined;
      if (Array.isArray(at)) {
        const found = read.node(at, root);
        return found ? ([found, at] as const) : undefined;
      }
      if (typeof at === 'number' || typeof at === 'string') {
        for (const [n, p] of nodesIter({ root })) {
          if (String(session.getNodeKey(n)) === String(at)) {
            return [n, p] as const;
          }
        }
      }
      if (at && typeof at === 'object' && ('text' in at || 'children' in at)) {
        for (const [n, p] of nodesIter({ root })) {
          if (n === at) return [n, p] as const;
        }
      }
      return undefined;
    }) as ReadNodesHelper['get'],
    isContent: (node: Descendant) =>
      isElementNode(node) ? !activeKit.schema.isVoid(node.type) : true,
    isEmpty: (at?: Descendant | Path | Selection) => {
      if (!at) return read.children().length === 0;
      const node = Array.isArray(at)
        ? read.node(at)
        : 'children' in at || 'text' in at
          ? at
          : null;
      if (!node) return true;
      return !isElementNode(node)
        ? node.text.length === 0
        : readNodesHelper.string(Array.isArray(at) ? at : undefined).length ===
            0;
    },
    isInline: (node: Descendant) =>
      isElementNode(node) ? activeKit.schema.isInline(node.type) : false,
    isVoid: (node: Descendant) =>
      isElementNode(node) ? activeKit.schema.isVoid(node.type) : false,
    last: (_at?: Path | Selection) => {
      const kids = read.children();
      const idx = kids.length - 1;
      return idx >= 0 ? ([kids[idx], [idx]] as const) : undefined;
    },
    leaf: (at?: Path | Selection) => {
      const n = Array.isArray(at) ? read.node(at) : null;
      return n && !isElementNode(n) ? n : null;
    },
    levels: nodesIter,
    next: () => undefined,
    parent: (at: Path | Descendant | NodeKey, root?: string) => {
      const resolvedPath = Array.isArray(at)
        ? (at as Path)
        : readNodesHelper.path(at, root);
      if (!resolvedPath || resolvedPath.length <= 1) return undefined;
      const p = resolvedPath.slice(0, -1);
      const n = read.node(p, root);
      return n && isElementNode(n) ? ([n, p] as const) : undefined;
    },
    path: (at: Path | Descendant | NodeKey | string, root?: string) => {
      if (Array.isArray(at)) return at as Path;
      if (typeof at === 'number' || typeof at === 'string') {
        for (const [n, p] of nodesIter({ root })) {
          if (String(session.getNodeKey(n)) === String(at)) return p;
        }
        return null;
      }
      for (const [n, p] of nodesIter({ root })) {
        if (n === at) return p;
      }
      return null;
    },
    previous: () => undefined,
    some: (opts?: ReadNodesOptions) => {
      const iter = nodesIter(opts);
      return !iter.next().done;
    },
    string: (at?: Path | Selection, root?: string) => {
      const n = Array.isArray(at) ? read.node(at, root) : null;
      const collect = (node: Descendant): string =>
        isElementNode(node) ? node.children.map(collect).join('') : node.text;
      return n ? collect(n) : read.children(root).map(collect).join('\n');
    },
    toArray: (opts?: ReadNodesOptions) => Array.from(nodesIter(opts)),
  });

  const getOrderedSelectionEndpoints = (): {
    readonly end: Point;
    readonly root?: string;
    readonly start: Point;
  } | null => {
    const sel = getProjectedRead().selection;
    if (!sel || sel.kind !== 'text') return null;
    const cmp = pathCompare(sel.anchor.path, sel.focus.path);
    const anchorFirst =
      cmp < 0 || (cmp === 0 && sel.anchor.offset <= sel.focus.offset);
    return {
      end: anchorFirst ? sel.focus : sel.anchor,
      root: sel.root,
      start: anchorFirst ? sel.anchor : sel.focus,
    };
  };

  const comparePoints = (a: Point, b: Point): -1 | 0 | 1 => {
    const cmp = pathCompare(a.path, b.path);
    if (cmp !== 0) return cmp;
    if (a.offset < b.offset) return -1;
    if (a.offset > b.offset) return 1;
    return 0;
  };

  const isPathPrefixOrEqual = (prefix: Path, target: Path): boolean =>
    prefix.length <= target.length &&
    prefix.every((seg, i) => seg === target[i]);

  const readSelectionHelper: ReadSelectionHelper = Object.assign(
    () =>
      getProjectedRead().selection as
        | (Selection & {
            readonly anchor: Point;
            readonly focus: Point;
            readonly root?: string;
          })
        | null,
    {
      contains: (
        target: Path | Point | { readonly anchor: Point; readonly focus: Point }
      ) => {
        const ep = getOrderedSelectionEndpoints();
        if (!ep) return false;
        if (Array.isArray(target)) {
          return (
            pathCompare(ep.start.path, target) <= 0 &&
            pathCompare(target, ep.end.path) <= 0
          );
        }
        if ('anchor' in target && 'focus' in target) {
          const cmp = comparePoints(target.anchor, target.focus);
          const tStart = cmp <= 0 ? target.anchor : target.focus;
          const tEnd = cmp <= 0 ? target.focus : target.anchor;
          return (
            comparePoints(ep.start, tStart) <= 0 &&
            comparePoints(tEnd, ep.end) <= 0
          );
        }
        if ('path' in target && 'offset' in target) {
          return (
            comparePoints(ep.start, target) <= 0 &&
            comparePoints(target, ep.end) <= 0
          );
        }
        return false;
      },
      grid: () => {
        const sel = getProjectedRead().selection;
        return sel?.kind === 'grid' ? sel : null;
      },
      intersects: (
        target: Path | Point | { readonly anchor: Point; readonly focus: Point }
      ) => {
        const ep = getOrderedSelectionEndpoints();
        if (!ep) return false;
        if (Array.isArray(target)) {
          return (
            isPathPrefixOrEqual(target, ep.start.path) ||
            isPathPrefixOrEqual(target, ep.end.path) ||
            (pathCompare(ep.start.path, target) <= 0 &&
              pathCompare(target, ep.end.path) <= 0)
          );
        }
        if ('anchor' in target && 'focus' in target) {
          const cmp = comparePoints(target.anchor, target.focus);
          const tStart = cmp <= 0 ? target.anchor : target.focus;
          const tEnd = cmp <= 0 ? target.focus : target.anchor;
          return (
            comparePoints(ep.start, tEnd) <= 0 &&
            comparePoints(tStart, ep.end) <= 0
          );
        }
        if ('path' in target && 'offset' in target) {
          return (
            comparePoints(ep.start, target) <= 0 &&
            comparePoints(target, ep.end) <= 0
          );
        }
        return false;
      },
      isAcrossBlocks: () => {
        const ep = getOrderedSelectionEndpoints();
        if (!ep) return false;
        return ep.start.path[0] !== ep.end.path[0];
      },
      isAtBlockEnd: () => {
        const ep = getOrderedSelectionEndpoints();
        if (!ep) return false;
        const focusPath = ep.end.path;
        if (focusPath.length === 0) return false;
        const blockPath = focusPath.slice(0, 1);
        const block = read.node(blockPath, ep.root);
        if (!block || !isElementNode(block)) return false;
        // Check that focus is in the last text leaf of the block at its end offset.
        const lastLeaf = read.node(focusPath, ep.root);
        if (!lastLeaf || isElementNode(lastLeaf)) return false;
        if (ep.end.offset !== lastLeaf.text.length) return false;
        let cur: Descendant = block;
        for (let depth = 1; depth < focusPath.length; depth += 1) {
          if (!isElementNode(cur)) return false;
          if (focusPath[depth] !== cur.children.length - 1) return false;
          cur = cur.children[focusPath[depth]];
        }
        return true;
      },
      isCollapsed: () => {
        const sel = getProjectedRead().selection;
        if (!sel || sel.kind !== 'text') return true;
        return (
          sel.anchor.offset === sel.focus.offset &&
          sel.anchor.path.length === sel.focus.path.length &&
          sel.anchor.path.every((v, i) => v === sel.focus.path[i])
        );
      },
      isExpanded: () => !readSelectionHelper.isCollapsed(),
      isValid: () => getProjectedRead().selection !== null,
      nodeMode: () => getProjectedRead().selection?.kind === 'node',
      nodes: (opts?: Record<string, unknown>) =>
        Array.from(readNodesHelper(opts as ReadNodesOptions)),
      range: () => {
        const sel = getProjectedRead().selection;
        return sel?.kind === 'text'
          ? { anchor: sel.anchor, focus: sel.focus }
          : null;
      },
      ranges: () => {
        const sel = getProjectedRead().selection;
        return sel?.kind === 'text'
          ? [{ anchor: sel.anchor, focus: sel.focus }]
          : [];
      },
      value: () => getProjectedRead().selection,
    }
  );

  const getHistoryPort = ():
    | (HistoryReplayPortApi & HistoryReplayExtensions)
    | undefined => session.getPort(HistoryReplayPort);
  const getHistoryPending = (): 'redo' | 'undo' | null =>
    getHistoryPort()?.pending?.() ?? null;
  const readHistoryHelper = Object.assign(
    (): HistoryReadSnapshot =>
      getHistoryPort()?.getSnapshot?.() ?? {
        pending: getHistoryPending,
        redos: [],
        undos: [],
      },
    {
      canRedo: () => getHistoryPort()?.canRedo() ?? false,
      canUndo: () => getHistoryPort()?.canUndo() ?? false,
      hasRedo: () => getHistoryPort()?.canRedo() ?? false,
      hasUndo: () => getHistoryPort()?.canUndo() ?? false,
      pending: getHistoryPending,
    }
  );

  const runWithReadMiddleware = <T>(
    readName: string,
    input: unknown,
    baseFn: () => T
  ): T => {
    const list = readMiddlewares.get(readName);
    if (!list || list.length === 0) return baseFn();
    let idx = 0;
    const dispatch = (
      overrideInput?: unknown,
      hasOverride = false
    ): unknown => {
      const curInput = hasOverride ? overrideInput : input;
      if (idx < list.length) {
        const mw = list[idx];
        idx += 1;
        return mw({
          editor,
          input: curInput,
          next: (...nextArgs: unknown[]) =>
            nextArgs.length > 0 ? dispatch(nextArgs[0], true) : dispatch(),
          state: read,
        });
      }
      return baseFn();
    };
    return dispatch() as T;
  };

  const read: EditorRead = Object.assign(
    <T>(fn: (state: EditorRead) => T): T => fn(read),
    {
      blockAt: (index: number, root?: string) => {
        if (destroyed || session.destroyed) return null;
        if (
          (activeKit.hookMask & HOOK_PROJECT_READ) === 0 &&
          root === undefined
        ) {
          return chunkedGet(getDocMainChunks(session.valueRef), index) ?? null;
        }
        const list = read.children(root);
        return index >= 0 && index < list.length ? list[index] : null;
      },
      blockCount: (root?: string) => {
        if (destroyed || session.destroyed) return 0;
        if (
          (activeKit.hookMask & HOOK_PROJECT_READ) === 0 &&
          root === undefined
        ) {
          return getDocMainChunks(session.valueRef).length;
        }
        return read.children(root).length;
      },
      children: (root?: string) => {
        const base = () => {
          const v = getProjectedRead();
          if (root === undefined) return v.children;
          if (!isSafeObjectKey(root)) return EMPTY_CHILDREN;
          return Object.hasOwn(v.roots, root) ? v.roots[root] : EMPTY_CHILDREN;
        };
        return readMiddlewares.has('children')
          ? runWithReadMiddleware('children', root, base)
          : base();
      },
      chunks: (root?: string) => {
        if (destroyed || session.destroyed) return null;
        if (
          (activeKit.hookMask & HOOK_PROJECT_READ) === 0 &&
          root === undefined
        ) {
          return getDocMainChunks(session.valueRef);
        }
        return null;
      },
      docVersion: () => (destroyed ? 0 : session.docVersion),
      fragment: () => read.children(),
      getField: <T = unknown>(field: { readonly initial: () => T }): T =>
        session.stateFields.has(field)
          ? (session.stateFields.get(field) as T)
          : field.initial(),
      history: readHistoryHelper,
      index: <T>(
        index: { readonly compute?: (ctx: any, arg?: any) => T },
        arg?: any
      ): T => (index.compute ? index.compute(read, arg) : (undefined as T)),
      key: (at: Path | Descendant | string, root?: string) => {
        if (destroyed || session.destroyed) return null;
        if (typeof at === 'string') return null;
        const target = Array.isArray(at)
          ? read.node(at as Path, root)
          : (at as Descendant);
        return target ? session.getNodeKey(target) : null;
      },
      lastCommit: () => lastCommitRef,
      marks: () => getProjectedRead().storedMarks,
      meta: () => getProjectedRead().meta,
      node: (at: Path, root?: string) => {
        if (destroyed || session.destroyed) return null;
        if ((activeKit.hookMask & HOOK_PROJECT_READ) === 0) {
          return getNodeAtDoc(session.valueRef, at, root);
        }
        return getNodeAt(read.children(root), at);
      },
      nodes: readNodesHelper,
      persisted: () => read.value(),
      points: {
        end: () => null,
        start: () => null,
      },
      ranges: {},
      readOnly: () =>
        session.getPort(DOMHostPort)?.isReadOnly() ?? viewFlags.readOnly,
      record: (collection: string, id: string) => {
        if (!isSafeObjectKey(collection) || !isSafeObjectKey(id)) {
          return undefined;
        }
        const recs = getProjectedRead().records;
        if (!Object.hasOwn(recs, collection)) return undefined;
        const col = recs[collection];
        return col && Object.hasOwn(col, id) ? col[id] : undefined;
      },
      records: Object.assign(() => getProjectedRead().records, {
        entries: (collection: any) => {
          const key =
            typeof collection === 'string'
              ? collection
              : String(collection?.key ?? collection?.name ?? '');
          const recs = getProjectedRead().records;
          const col = Object.hasOwn(recs, key) ? recs[key] : undefined;
          return col ? Object.entries(col) : [];
        },
        get: (collection: any, id?: string) => {
          const key =
            typeof collection === 'string'
              ? collection
              : String(collection?.key ?? collection?.name ?? '');
          const recs = getProjectedRead().records;
          const col = Object.hasOwn(recs, key) ? recs[key] : undefined;
          if (id === undefined) return col;
          return col && Object.hasOwn(col, id) ? col[id] : undefined;
        },
        list: (collection: any) => {
          const key =
            typeof collection === 'string'
              ? collection
              : String(collection?.key ?? collection?.name ?? '');
          const recs = getProjectedRead().records;
          const col = Object.hasOwn(recs, key) ? recs[key] : undefined;
          return col ? Object.values(col) : [];
        },
      }),
      revision: () => (destroyed ? 0 : session.version),
      root: (name: string) => {
        if (!isSafeObjectKey(name)) {
          return undefined as unknown as readonly Descendant[];
        }
        const { roots } = getProjectedRead();
        return Object.hasOwn(roots, name)
          ? roots[name]
          : (undefined as unknown as readonly Descendant[]);
      },
      roots: () => {
        const { roots } = getProjectedRead();
        return Object.keys(roots).map((root) => ({ owners: [], root }));
      },
      get schema() {
        return activeKit.schema;
      },
      selection: readSelectionHelper,
      selectionVersion: () => (destroyed ? 0 : session.selectionVersion),
      text: {
        string: (at?: Path | Selection, root?: string) => {
          const base = () => readNodesHelper.string(at, root);
          return readMiddlewares.has('text.string')
            ? runWithReadMiddleware('text.string', { at, root }, base)
            : base();
        },
      },
      transfer: {
        check: (input?: unknown) => {
          const base = () => ({ admitted: true });
          return readMiddlewares.has('transfer.check')
            ? runWithReadMiddleware('transfer.check', input, base)
            : base();
        },
        nodes: (opts?: Record<string, unknown>) => {
          const base = () => [];
          return readMiddlewares.has('transfer.nodes')
            ? runWithReadMiddleware('transfer.nodes', opts, base)
            : base();
        },
      },
      value: () => {
        const base = () => {
          if (destroyed || session.destroyed) {
            return DESTROYED_DOC_VALUE as DocumentValue & {
              readonly children: readonly ElementNode[];
            };
          }
          getProjectedRead();
          return (cachedDocValue ?? DESTROYED_DOC_VALUE) as DocumentValue & {
            readonly children: readonly ElementNode[];
          };
        };
        return readMiddlewares.has('value')
          ? runWithReadMiddleware('value', undefined, base)
          : base();
      },
      version: () => (destroyed ? 0 : session.version),
      get view(): EditorReadView {
        const base = getProjectedRead();
        const domHost = session.getPort(DOMHostPort);
        return {
          ...base,
          isFocused: () => domHost?.isFocused() ?? viewFlags.focused,
          isReadOnly: () => domHost?.isReadOnly() ?? viewFlags.readOnly,
          isViewing: () => viewFlags.viewing,
          root: () => viewFlags.root,
        };
      },
    }
  );

  const initObjectFromSpec = (raw: unknown): Record<string, unknown> => {
    if (typeof raw === 'function') {
      const res = (raw as () => unknown)();
      return res && typeof res === 'object'
        ? (res as Record<string, unknown>)
        : {};
    }
    return raw && typeof raw === 'object'
      ? (raw as Record<string, unknown>)
      : {};
  };

  const getSessionPluginState = (
    activeHandle: AnyPluginHandle,
    entryOptions?: Record<string, unknown>
  ): StateStore<any> => {
    const lineage = getPluginLineage(activeHandle);
    let store = session.pluginStates.get(lineage);
    if (!store) {
      const baseInit = activeHandle.spec.stateFields
        ? activeHandle.spec.stateFields()
        : initObjectFromSpec(activeHandle.spec.initialState);
      const optInit = initObjectFromSpec(entryOptions?.initialState);
      store = createStateStore({ ...baseInit, ...optInit });
      session.pluginStates.set(lineage, store);
    }
    return store;
  };

  const getSessionPluginViewStore = (
    activeHandle: AnyPluginHandle,
    entryOptions?: Record<string, unknown>
  ): StateStore<Record<string, unknown>> => {
    const lineage = getPluginLineage(activeHandle);
    let store = session.pluginViewStores.get(lineage);
    if (!store) {
      const baseInit = initObjectFromSpec(
        activeHandle.spec.initialViewState ?? activeHandle.spec.viewState
      );
      const optInit = initObjectFromSpec(entryOptions?.initialViewState);
      store = createStateStore<Record<string, unknown>>({
        ...baseInit,
        ...optInit,
      });
      session.pluginViewStores.set(lineage, store);
    }
    return store;
  };

  const registerAroundMiddleware = (
    cmd: unknown,
    fn: (ctx: Record<string, unknown>) => unknown
  ) => {
    const command = resolveCommandName(cmd);
    return { __around: true as const, command, handler: fn };
  };

  const registerReadAroundMiddleware = (
    readTarget: unknown,
    fn: (ctx: Record<string, unknown>) => unknown
  ) => {
    const readKey = resolveCommandName(readTarget);
    return { __readAround: true as const, handler: fn, read: readKey };
  };

  const commitCommandMiddlewares = (rawResult: unknown): void => {
    if (!Array.isArray(rawResult)) return;
    for (const item of rawResult) {
      if (
        item &&
        typeof item === 'object' &&
        (item as { __around?: unknown }).__around === true &&
        typeof (item as { handler?: unknown }).handler === 'function'
      ) {
        const rawCmd = (item as { command?: unknown }).command;
        const cmd = typeof rawCmd === 'string' ? rawCmd : '';
        if (!cmd) continue;
        const list = commandMiddlewares.get(cmd) ?? [];
        list.push(
          (item as { handler: (ctx: Record<string, unknown>) => unknown })
            .handler
        );
        commandMiddlewares.set(cmd, list);
      }
    }
  };

  const commitReadMiddlewares = (rawResult: unknown): void => {
    if (!Array.isArray(rawResult)) return;
    for (const item of rawResult) {
      if (
        item &&
        typeof item === 'object' &&
        (item as { __readAround?: unknown }).__readAround === true &&
        typeof (item as { handler?: unknown }).handler === 'function'
      ) {
        const rawRead = (item as { read?: unknown }).read;
        const readKey = typeof rawRead === 'string' ? rawRead : '';
        if (!readKey) continue;
        const list = readMiddlewares.get(readKey) ?? [];
        list.push(
          (item as { handler: (ctx: Record<string, unknown>) => unknown })
            .handler
        );
        readMiddlewares.set(readKey, list);
      }
    }
  };

  const runWithCommandMiddleware = <T>(
    cmdName: string,
    input: unknown,
    baseFn: () => T
  ): T => {
    const list = commandMiddlewares.get(cmdName);
    if (!list || list.length === 0) return baseFn();
    let idx = 0;
    const dispatch = (): unknown => {
      if (idx < list.length) {
        const mw = list[idx];
        idx += 1;
        const next = Object.assign(() => dispatch(), {
          after: (cb?: (res: unknown) => unknown) => {
            const res = dispatch();
            return cb ? cb(res) : res;
          },
        });
        return mw({
          editor,
          input,
          next,
          state: {
            marks: () => read.marks(),
            nodes: read.nodes,
            roots: () => read.roots(),
            selection: read.selection,
            text: read.text,
            transaction: Object.assign(
              (fn: (t: Transaction) => void) => tx(fn),
              {
                extend: (_base: unknown, fn: (t: Transaction) => void) =>
                  tx(fn),
              }
            ),
          },
          tx: activeUpdateTx,
        });
      }
      return baseFn();
    };
    return dispatch() as T;
  };

  const registerLifecycleFromObject = (
    pluginKey: string,
    obj: Record<string, unknown>,
    ctx: Record<string, unknown>
  ): void => {
    const onObj =
      obj.on && typeof obj.on === 'object'
        ? (obj.on as Record<string, unknown>)
        : null;
    if (onObj && typeof onObj.commit === 'function') {
      const commitFn = onObj.commit as (c: Record<string, unknown>) => void;
      pluginCommitHandlers.push((commit) => {
        commitFn({ ...ctx, commit, editor });
      });
    }
    if (typeof obj.afterPublish === 'function') {
      const apFn = obj.afterPublish as (c: Record<string, unknown>) => void;
      pluginCommitHandlers.push((commit) => {
        apFn({ ...ctx, commit, editor });
      });
    }
    if (typeof obj.effects === 'function') {
      const effFn = obj.effects as (c: Record<string, unknown>) => unknown;
      pluginCommitHandlers.push((commit) => {
        effFn({
          ...ctx,
          afterPublish: (fn: (c: Record<string, unknown>) => void) => {
            if (typeof fn === 'function') fn({ ...ctx, commit, editor });
          },
          commit,
          editor,
        });
      });
    }
    if (Array.isArray(obj.invariants)) {
      for (const inv of obj.invariants) {
        if (typeof inv === 'function') {
          pluginInvariants.push({
            check: inv as (
              c: CommitDraft & {
                readonly document: DocumentValue;
                readonly draft: CommitDraft;
                readonly editor: Editor;
              }
            ) => unknown,
            pluginKey,
          });
        } else if (inv && typeof inv === 'object') {
          const rec = inv as Record<string, unknown>;
          const checkFn =
            typeof rec.check === 'function'
              ? rec.check
              : typeof rec.validate === 'function'
                ? rec.validate
                : typeof rec.invariant === 'function'
                  ? rec.invariant
                  : undefined;
          if (typeof checkFn === 'function') {
            pluginInvariants.push({
              check: checkFn as (
                c: CommitDraft & {
                  readonly document: DocumentValue;
                  readonly draft: CommitDraft;
                  readonly editor: Editor;
                }
              ) => unknown,
              pluginKey,
            });
          }
          if (typeof rec.correct === 'function') {
            pluginCorrections.push({
              correct: rec.correct as (c: any) => void,
              pluginKey,
            });
          }
        }
      }
    }
    if (typeof obj.readMiddleware === 'function') {
      const rawRm = (
        obj.readMiddleware as (c: Record<string, unknown>) => unknown
      )({
        ...ctx,
        around: registerReadAroundMiddleware,
        editor,
      });
      commitReadMiddlewares(rawRm);
    }
    if (Array.isArray(obj.corrections)) {
      for (const corr of obj.corrections) {
        if (
          corr &&
          typeof corr === 'object' &&
          typeof (corr as { correct?: unknown }).correct === 'function'
        ) {
          pluginCorrections.push({
            correct: (corr as { correct: (c: any) => void }).correct,
            pluginKey,
          });
        }
      }
    }
    if (typeof obj.normalize === 'function') {
      pluginCorrections.push({
        normalize: obj.normalize as (c: {
          readonly editor: Editor;
          readonly tx: Transaction;
        }) => void,
        pluginKey,
      });
    }
    if (typeof obj.activate === 'function') {
      const activateCtx: Record<string, unknown> = {
        ...ctx,
        acquire: (fn?: (...args: unknown[]) => unknown) => {
          if (typeof fn === 'function') {
            const release = fn();
            if (typeof release === 'function') {
              pluginCleanups.push(release as () => void);
            }
            return release;
          }
          return () => {};
        },
        afterPublish: (fn: (c: Record<string, unknown>) => void) => {
          if (typeof fn === 'function') {
            pluginCommitHandlers.push((commit) => {
              fn({ ...ctx, commit, editor });
            });
          }
        },
        beforePublish: (fn: (c: Record<string, unknown>) => unknown) => {
          if (typeof fn === 'function') {
            pluginBeforePublishHandlers.push((payload) =>
              fn({ ...ctx, ...payload })
            );
          }
        },
        onCleanup: (fn: () => void) => {
          if (typeof fn === 'function') {
            pluginCleanups.push(fn);
          }
        },
      };
      const cleanup = (obj.activate as (c: Record<string, unknown>) => unknown)(
        activateCtx
      );
      if (typeof cleanup === 'function') {
        pluginCleanups.push(cleanup as () => void);
      }
    }
  };

  const resolvePlugin = (
    key: string,
    handle: AnyPluginHandle
  ): PluginHandleAccess<any, any, any, any> => {
    const entry = activeKit.pluginsByKey.get(key);
    if (entry && getPluginLineage(entry.handle) !== getPluginLineage(handle)) {
      throw new Error(
        `Plugin handle mismatch for key "${key}": unrelated handle does not match the kit's plugin lineage`
      );
    }
    const activeHandle = entry ? entry.handle : handle;
    const cached = pluginAccessCache.get(activeHandle);
    if (cached) return cached;

    if (resolvingPlugins.has(activeHandle)) {
      const partial = resolvingAccess.get(activeHandle);
      if (partial) return partial;
    }

    const resolvedOptions = {
      ...(activeHandle.defaultOptions as Record<string, unknown>),
      ...entry?.options,
      ...optionOverrides.get(key),
    };
    const state: StateStore<any> = {
      get: ((k?: any) =>
        k === undefined
          ? getSessionPluginState(activeHandle, resolvedOptions).get()
          : getSessionPluginState(activeHandle, resolvedOptions).get(
              k
            )) as StateStore<any>['get'],
      set: ((k: any, v?: any) => {
        if (arguments.length === 1) {
          getSessionPluginState(activeHandle, resolvedOptions).set(k);
        } else {
          getSessionPluginState(activeHandle, resolvedOptions).set(k, v);
        }
      }) as StateStore<any>['set'],
      snapshot: () =>
        getSessionPluginState(activeHandle, resolvedOptions).snapshot(),
      subscribe: (listener) =>
        getSessionPluginState(activeHandle, resolvedOptions).subscribe(
          listener
        ),
    };
    const mergedApi: Record<string, unknown> = {};
    const mergedCommands: Record<string, unknown> = {};
    const inProgressAccess: PluginHandleAccess<any, any, any, any> = {
      api: mergedApi,
      do: mergedCommands,
      options: resolvedOptions,
      state,
    };

    resolvingPlugins.add(activeHandle);
    resolvingPluginKeys.add(key);
    resolvingAccess.set(activeHandle, inProgressAccess);

    try {
      const liveViewStore = getSessionPluginViewStore(
        activeHandle,
        resolvedOptions
      );
      const nodeType = activeHandle.spec.node?.type ?? activeHandle.key;
      const pluginSchemaObj = {
        element: activeKit.schema.element(nodeType) ?? {},
        mark: {},
        property: {},
        type: nodeType,
      };
      const ctx: PluginContext<any, any> = {
        editor,
        options: resolvedOptions,
        state,
      };
      if (activeHandle.spec.api) {
        const apiResult = activeHandle.spec.api(ctx);
        if (apiResult && typeof apiResult === 'object') {
          Object.assign(mergedApi, apiResult);
        }
      }
      if (typeof activeHandle.spec.commands === 'function') {
        const rawCmds = (
          activeHandle.spec.commands as unknown as (
            c: Record<string, unknown>
          ) => unknown
        )({
          ...ctx,
          api: mergedApi,
          around: registerAroundMiddleware,
          plugin: activeHandle,
          schema: pluginSchemaObj,
          store: state,
          viewStore: liveViewStore,
        });
        if (Array.isArray(rawCmds)) {
          commitCommandMiddlewares(rawCmds);
          for (const cmdProp of Object.keys(rawCmds)) {
            if (/^\d+$/.test(cmdProp)) continue;
            const val = (rawCmds as unknown as Record<string, unknown>)[
              cmdProp
            ];
            if (typeof val === 'function') mergedCommands[cmdProp] = val;
          }
        } else if (rawCmds && typeof rawCmds === 'object') {
          Object.assign(mergedCommands, rawCmds);
        }
      }

      const readFactories: Array<(c: Record<string, unknown>) => unknown> = [];
      if (typeof activeHandle.spec.read === 'function') {
        readFactories.push(activeHandle.spec.read);
      }
      if (typeof activeHandle.spec.reads === 'function') {
        const rawReads = (
          activeHandle.spec.reads as unknown as (
            c: Record<string, unknown>
          ) => unknown
        )({
          ...ctx,
          around: registerReadAroundMiddleware,
          editor,
        });
        if (Array.isArray(rawReads)) {
          commitReadMiddlewares(rawReads);
        } else if (rawReads && typeof rawReads === 'object') {
          readFactories.push(() => rawReads);
        }
      }

      const mergedUpdates: Record<string, unknown> = {};
      const txForwarder = new Proxy({} as Transaction, {
        get(_target, prop) {
          if (!activeUpdateTx) {
            throw new Error(
              `Plugin "${key}" update method accessed tx.${String(prop)} outside a transaction`
            );
          }
          const val = (
            activeUpdateTx as unknown as Record<PropertyKey, unknown>
          )[prop];
          return typeof val === 'function' ? val.bind(activeUpdateTx) : val;
        },
      });
      const wrapUpdateMethod =
        (fn: (...args: unknown[]) => unknown) =>
        (...args: unknown[]) => {
          if (activeUpdateTx) return fn(...args);
          let result: unknown;
          tx((t) => {
            const prev = activeUpdateTx;
            activeUpdateTx = t;
            try {
              result = fn(...args);
            } finally {
              activeUpdateTx = prev;
            }
          });
          return result;
        };
      const attachUpdateResult = (raw: unknown) => {
        if (!raw || typeof raw !== 'object') return;
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
          if (typeof v === 'function') {
            const wrapped = wrapUpdateMethod(
              v as (...args: unknown[]) => unknown
            );
            mergedUpdates[k] = wrapped;
            if (!(k in mergedCommands)) {
              mergedCommands[k] = wrapped;
            }
          } else {
            mergedUpdates[k] = v;
          }
        }
      };
      if (typeof activeHandle.spec.update === 'function') {
        attachUpdateResult(
          activeHandle.spec.update({
            api: mergedApi,
            editor,
            options: resolvedOptions,
            plugin: activeHandle,
            schema: pluginSchemaObj,
            state,
            store: state,
            tx: txForwarder,
            viewStore: liveViewStore,
          })
        );
      }

      const pluginSlots: Record<string, unknown> = {
        ...(activeHandle.spec.slots &&
        typeof activeHandle.spec.slots === 'object'
          ? activeHandle.spec.slots
          : {}),
        ...(resolvedOptions.slots && typeof resolvedOptions.slots === 'object'
          ? (resolvedOptions.slots as Record<string, unknown>)
          : {}),
      };

      const lineage = getPluginLineage(activeHandle);
      const shouldActivate = Boolean(entry) && !activatedPlugins.has(lineage);
      if (shouldActivate) {
        activatedPlugins.add(lineage);
        registerLifecycleFromObject(
          key,
          activeHandle.spec as unknown as Record<string, unknown>,
          {
            api: mergedApi,
            editor,
            options: resolvedOptions,
            plugin: activeHandle,
            schema: pluginSchemaObj,
            slots: pluginSlots,
            state,
            store: state,
            update: mergedUpdates,
            viewStore: liveViewStore,
          }
        );
      }

      const extendFns = getPluginExtendFns(activeHandle);
      if (extendFns.length > 0) {
        const extCtx = {
          api: mergedApi,
          editor,
          options: resolvedOptions,
          plugin: activeHandle,
          schema: pluginSchemaObj,
          slots: pluginSlots,
          state,
          store: state,
          update: mergedUpdates,
          viewStore: liveViewStore,
        };
        for (const extFn of extendFns) {
          const res = extFn(extCtx);
          if (!res || typeof res !== 'object') continue;
          if (typeof res.api === 'function') {
            const extraApi = res.api(extCtx);
            if (extraApi && typeof extraApi === 'object') {
              Object.assign(mergedApi, extraApi);
            }
          }
          if (typeof res.commands === 'function') {
            const extraCmds = (
              res.commands as unknown as (c: Record<string, unknown>) => unknown
            )({
              ...extCtx,
              around: registerAroundMiddleware,
              editor,
            });
            if (Array.isArray(extraCmds)) {
              commitCommandMiddlewares(extraCmds);
            } else if (extraCmds && typeof extraCmds === 'object') {
              Object.assign(mergedCommands, extraCmds);
            }
          }
          if (typeof res.read === 'function') {
            readFactories.push(
              res.read as unknown as (c: Record<string, unknown>) => unknown
            );
          }
          if (typeof res.reads === 'function') {
            const rawExtReads = (
              res.reads as unknown as (c: Record<string, unknown>) => unknown
            )({
              ...extCtx,
              around: registerReadAroundMiddleware,
              editor,
            });
            if (Array.isArray(rawExtReads)) {
              commitReadMiddlewares(rawExtReads);
            } else if (rawExtReads && typeof rawExtReads === 'object') {
              readFactories.push(() => rawExtReads);
            }
          }
          if (typeof res.update === 'function') {
            attachUpdateResult(
              (
                res.update as unknown as (c: Record<string, unknown>) => unknown
              )({
                ...extCtx,
                tx: txForwarder,
                view: liveViewStore,
              })
            );
          }
          if (res.slots && typeof res.slots === 'object') {
            Object.assign(pluginSlots, res.slots);
          }
          if (shouldActivate) {
            registerLifecycleFromObject(key, res, extCtx);
          }
        }
      }

      // Wrap commands so registered around() middleware can intercept them cleanly
      for (const cmdKey of Object.keys(mergedCommands)) {
        const rawFn = mergedCommands[cmdKey];
        if (typeof rawFn !== 'function') continue;
        mergedCommands[cmdKey] = (...args: unknown[]) => {
          if (
            commandMiddlewares.has(cmdKey) ||
            commandMiddlewares.has(`${key}.${cmdKey}`)
          ) {
            const mwKey = commandMiddlewares.has(`${key}.${cmdKey}`)
              ? `${key}.${cmdKey}`
              : cmdKey;
            return runWithCommandMiddleware(mwKey, args[0], () =>
              (rawFn as (...a: unknown[]) => unknown)(...args)
            );
          }
          return (rawFn as (...a: unknown[]) => unknown)(...args);
        };
      }

      // Build lazy, snapshot-synced spec.read evaluator (never freezes initial document!)
      let cachedReadVer = -1;
      let cachedReadEp = -1;
      let cachedReadState: unknown = null;
      let cachedReadSess: InternalSession | null = null;
      let cachedReadObj: Record<string, unknown> = {};

      const getLiveReads = (): Record<string, unknown> => {
        if (readFactories.length === 0) return cachedReadObj;
        const stSnap = state.snapshot();
        if (
          cachedReadSess === session &&
          cachedReadVer === session.version &&
          cachedReadEp === session.readEpoch &&
          cachedReadState === stSnap
        ) {
          return cachedReadObj;
        }
        const nextReads: Record<string, unknown> = {};
        const readCtx = {
          document: read.value(),
          editor,
          options: resolvedOptions,
          selection: read.selection(),
          state: stSnap,
          store: state,
        };
        for (const factory of readFactories) {
          const out = factory(readCtx);
          if (out && typeof out === 'object') {
            Object.assign(nextReads, out);
          }
        }
        cachedReadSess = session;
        cachedReadVer = session.version;
        cachedReadEp = session.readEpoch;
        cachedReadState = stSnap;
        cachedReadObj = nextReads;
        return nextReads;
      };

      const invokePluginReadWithMiddleware = (
        prop: string,
        fn: (...args: unknown[]) => unknown,
        args: unknown[]
      ): unknown => {
        const qualified = `${key}.${prop}`;
        if (readMiddlewares.has(qualified)) {
          return runWithReadMiddleware(qualified, args[0], () => fn(...args));
        }
        if (readMiddlewares.has(prop)) {
          return runWithReadMiddleware(prop, args[0], () => fn(...args));
        }
        return fn(...args);
      };

      const readBase: Record<string, unknown> = {
        list: () => [],
        reviewOf: () => ({ marks: [] }),
        ...mergedApi,
      };
      const readProxy: Record<string, unknown> = new Proxy(readBase, {
        get(target, prop) {
          if (typeof prop === 'string') {
            if (readFactories.length > 0) {
              const live = getLiveReads();
              if (Object.hasOwn(live, prop)) {
                const val = live[prop];
                if (typeof val === 'function') {
                  return (...args: unknown[]) => {
                    const fresh = getLiveReads()[prop];
                    const baseCall = (...a: unknown[]) =>
                      typeof fresh === 'function'
                        ? (fresh as (...x: unknown[]) => unknown)(...a)
                        : fresh;
                    return invokePluginReadWithMiddleware(prop, baseCall, args);
                  };
                }
                if (
                  readMiddlewares.has(`${key}.${prop}`) ||
                  readMiddlewares.has(prop)
                ) {
                  return invokePluginReadWithMiddleware(prop, () => val, []);
                }
                return val;
              }
            }
            const baseVal = Reflect.get(target, prop);
            if (
              typeof baseVal === 'function' &&
              (readMiddlewares.has(`${key}.${prop}`) ||
                readMiddlewares.has(prop))
            ) {
              return (...args: unknown[]) =>
                invokePluginReadWithMiddleware(
                  prop,
                  baseVal as (...a: unknown[]) => unknown,
                  args
                );
            }
            return baseVal;
          }
          return Reflect.get(target, prop);
        },
        getOwnPropertyDescriptor(target, prop) {
          if (typeof prop === 'string' && readFactories.length > 0) {
            const live = getLiveReads();
            if (Object.hasOwn(live, prop)) {
              return {
                configurable: true,
                enumerable: true,
                value: live[prop],
                writable: true,
              };
            }
          }
          return Reflect.getOwnPropertyDescriptor(target, prop);
        },
        has(target, prop) {
          if (typeof prop === 'string' && readFactories.length > 0) {
            const live = getLiveReads();
            if (Object.hasOwn(live, prop)) return true;
          }
          return Reflect.has(target, prop);
        },
        ownKeys(target) {
          if (readFactories.length === 0) return Reflect.ownKeys(target);
          const live = getLiveReads();
          return Array.from(
            new Set([...Reflect.ownKeys(target), ...Object.keys(live)])
          );
        },
      });

      if (readFactories.length > 0) {
        // Expose live wrappers on mergedApi for any key declared by spec.read and not shadowed by spec.api
        const initialReadKeys = Object.keys(getLiveReads());
        for (const rk of initialReadKeys) {
          if (!Object.hasOwn(mergedApi, rk)) {
            Object.defineProperty(mergedApi, rk, {
              configurable: true,
              enumerable: true,
              get() {
                const val = getLiveReads()[rk];
                if (typeof val === 'function') {
                  return (...args: unknown[]) => {
                    const fresh = getLiveReads()[rk];
                    const baseCall = (...a: unknown[]) =>
                      typeof fresh === 'function'
                        ? (fresh as (...x: unknown[]) => unknown)(...a)
                        : fresh;
                    return invokePluginReadWithMiddleware(rk, baseCall, args);
                  };
                }
                return val;
              },
            });
          }
        }
      }

      const access: PluginHandleAccess<any, any, any, any> = {
        api: mergedApi,
        do: mergedCommands,
        options: resolvedOptions,
        state,
      };
      const readMeta = {
        getLiveReads,
        readProxy,
        slots: pluginSlots,
        updateMethods: { ...mergedCommands, ...mergedUpdates },
      };
      pluginReadMeta.set(activeHandle, readMeta);
      pluginAccessCache.set(activeHandle, access);
      if (activeHandle !== handle) {
        pluginAccessCache.set(handle, access);
        pluginReadMeta.set(handle, readMeta);
      }
      return access;
    } finally {
      resolvingPlugins.delete(activeHandle);
      resolvingPluginKeys.delete(key);
      resolvingAccess.delete(activeHandle);
    }
  };

  const editorKeyId = options?.id ?? `ed_${session.id}`;
  const editorKey: EditorKeyHelper = Object.assign(
    (node?: Descendant | Path) => {
      if (!node) return editorKeyId;
      if (Array.isArray(node)) {
        const resolved = read.node(node);
        return resolved ? String(session.getNodeKey(resolved)) : editorKeyId;
      }
      return String(session.getNodeKey(node));
    },
    { id: editorKeyId }
  );
  const editorUpdate: EditorUpdateHelper = Object.assign(
    ((
      fnOrOptions: ((tx: Transaction) => void) | CommitMeta,
      maybeFn?: (tx: Transaction) => void
    ): Commit | EditorUpdateHelper | null => {
      if (typeof fnOrOptions === 'function') {
        return tx(fnOrOptions, {});
      }
      if (typeof maybeFn === 'function') {
        return tx(maybeFn, fnOrOptions);
      }
      return editorUpdate;
    }) as EditorUpdateHelper,
    {
      break: {},
      command: {},
      history: {
        withoutMerging: (fn: () => void) => {
          historyMetaStack.push({ merge: false });
          try {
            fn();
          } finally {
            historyMetaStack.pop();
          }
        },
        withoutSaving: (fn: () => void) => {
          historyMetaStack.push({ save: false });
          try {
            fn();
          } finally {
            historyMetaStack.pop();
          }
        },
      },
      marks: {
        set: (
          path: Path,
          marks: Readonly<Record<string, unknown>>,
          root?: string
        ) =>
          tx((t) => {
            t.setLeafMarks(path, marks, root);
          }),
      },
      nodes: {
        insert: (
          nodes: Descendant | readonly Descendant[],
          opts?: { readonly at?: Path | Descendant; readonly root?: string }
        ) =>
          tx((t) => {
            const list = Array.isArray(nodes) ? nodes : [nodes];
            const resolvedAt = Array.isArray(opts?.at)
              ? opts.at
              : opts?.at
                ? (read.nodes.path(opts.at, opts.root) ?? [0])
                : [0];
            t.insertNodes(
              resolvedAt.slice(0, -1),
              resolvedAt.at(-1) ?? 0,
              list,
              opts?.root
            );
          }),
        remove: (opts?: {
          readonly at?: Path | Descendant;
          readonly root?: string;
        }) =>
          tx((t) => {
            const resolvedAt = Array.isArray(opts?.at)
              ? opts.at
              : opts?.at
                ? read.nodes.path(opts.at, opts.root)
                : null;
            if (!resolvedAt || resolvedAt.length === 0) return;
            t.removeNodes(
              resolvedAt.slice(0, -1),
              resolvedAt.at(-1) ?? 0,
              1,
              opts?.root
            );
          }),
        set: (
          props: Readonly<Record<string, unknown>>,
          opts?: { readonly at?: Path | Descendant; readonly root?: string }
        ) =>
          tx((t) => {
            const resolvedAt = Array.isArray(opts?.at)
              ? opts.at
              : opts?.at
                ? read.nodes.path(opts.at, opts.root)
                : null;
            if (!resolvedAt) return;
            t.setNodeProps(resolvedAt, props, opts?.root);
          }),
        unset: (
          keys: string | readonly string[],
          opts?: { readonly at?: Path | Descendant; readonly root?: string }
        ) =>
          tx((t) => {
            const resolvedAt = Array.isArray(opts?.at)
              ? opts.at
              : opts?.at
                ? read.nodes.path(opts.at, opts.root)
                : null;
            if (!resolvedAt) return;
            t.nodes.unset(keys, { at: resolvedAt, root: opts?.root });
          }),
      },
      result: <T>(
        fnOrOptions: ((tx: Transaction) => T) | CommitMeta,
        maybeFn?: (tx: Transaction) => T
      ): EditorUpdateResult<T> => {
        let out!: T;
        let commit: Commit | null = null;
        if (typeof fnOrOptions === 'function') {
          commit = tx((t) => {
            out = fnOrOptions(t);
          }, {});
        } else if (typeof maybeFn === 'function') {
          commit = tx((t) => {
            out = maybeFn(t);
          }, fnOrOptions);
        }
        if (commit) {
          return { commit, status: 'committed', value: out };
        }
        return { commit: null, status: 'refused', value: out };
      },
      selection: {
        set: (selection: Selection | null) =>
          tx((t) => {
            t.setSelection(selection);
          }),
      },
      slice: {},
      text: {
        delete: (
          pathOrOpts?: Path | Record<string, unknown>,
          offset?: number,
          length?: number,
          root?: string
        ) =>
          runWithCommandMiddleware('delete', pathOrOpts, () =>
            tx((t) => {
              t.text.delete(pathOrOpts, offset, length, root);
            })
          ),
        insert: (
          pathOrText: Path | string,
          offsetOrOpts?: number | Record<string, unknown>,
          text?: string,
          root?: string
        ) =>
          runWithCommandMiddleware(
            'insertText',
            typeof pathOrText === 'string' ? pathOrText : text,
            () =>
              tx((t) => {
                t.text.insert(pathOrText, offsetOrOpts, text, root);
              })
          ),
      },
      value: {
        replace: (next: DocumentValue | readonly Descendant[]) =>
          tx((t) => {
            t.value.replace(next);
          }),
      },
    }
  );
  const getDomPort = (): DOMHostPortApi | undefined =>
    session.getPort(DOMHostPort);
  const escapeBasicHtml = (raw: string): string =>
    raw
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;');
  const serializeNodesToHtml = (nodes: readonly Descendant[]): string => {
    const codec = session.getPort(HtmlCodecPort);
    if (codec) return codec.serialize(nodes);
    const collect = (n: Descendant): string =>
      isElementNode(n)
        ? n.children.map(collect).join('')
        : escapeBasicHtml(n.text);
    return nodes.map((n) => `<p>${collect(n)}</p>`).join('');
  };
  const parseHtmlFallback = (html: string): readonly Descendant[] => {
    const codec = session.getPort(HtmlCodecPort);
    if (codec) return codec.parse(html);
    const stripped = html
      .replace(/<[^>]+>/gu, '')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&amp;', '&');
    return [{ children: [{ text: stripped }], type: 'paragraph' }];
  };

  let localSyncApiOverride: Record<string, unknown> | undefined;
  let markdownApiOverride: Record<string, unknown> | undefined;
  let syncApiOverride: Record<string, unknown> | undefined;
  const resolveInstalledPluginApi = (
    keys: readonly string[]
  ): Record<string, unknown> | undefined => {
    for (const key of keys) {
      const entry = activeKit.pluginsByKey.get(key);
      if (entry) {
        if (
          resolvingPlugins.has(entry.handle) ||
          resolvingPluginKeys.has(key)
        ) {
          return undefined;
        }
        return resolvePlugin(key, entry.handle).api as Record<string, unknown>;
      }
    }
    return undefined;
  };

  const editorApi: EditorApi = {
    deleteText: (
      pathOrOpts?: Path | Record<string, unknown>,
      offset?: number,
      length?: number,
      root?: string
    ) =>
      runWithCommandMiddleware('delete', pathOrOpts, () =>
        tx((t) => {
          t.text.delete(pathOrOpts, offset, length, root);
        })
      ),
    dom: {
      blur: () => {
        getDomPort()?.blur();
        viewFlags.focused = false;
      },
      clipboard: {},
      drag: {},
      editable: () => (getDomPort()?.editable() ?? null) as any,
      findEventRange: (event: unknown) =>
        (getDomPort()?.findEventRange(event) ?? null) as any,
      focus: (opts?: Record<string, unknown>) => {
        const host = getDomPort();
        if (host) {
          const ok = host.focus(opts);
          if (ok) viewFlags.focused = true;
          return ok;
        }
        viewFlags.focused = true;
        return true;
      },
      isComposing: () => getDomPort()?.isComposing() ?? false,
      isFocused: () => getDomPort()?.isFocused() ?? viewFlags.focused,
      isReadOnly: () => getDomPort()?.isReadOnly() ?? viewFlags.readOnly,
      resolveDOMNode: <T = any>(node: any): T =>
        (getDomPort()?.resolveDOMNode(node) ?? null) as T,
      resolveDOMPoint: (point: unknown) =>
        (getDomPort()?.resolveDOMPoint(point) ?? null) as any,
      resolveDOMRange: (range: unknown) =>
        (getDomPort()?.resolveDOMRange(range) ?? null) as any,
      resolveEventRange: (event: unknown) =>
        (getDomPort()?.resolveEventRange(event) ?? null) as any,
      resolveNode: (domNode: unknown) =>
        (getDomPort()?.resolveNode(domNode) ?? null) as any,
      resolvePoint: (domNode: unknown, offset = 0) =>
        (getDomPort()?.resolvePoint(domNode, offset) ?? null) as any,
      resolveRange: (domRange: unknown) =>
        (getDomPort()?.resolveRange(domRange) ?? null) as any,
      resolveRangeRect: (range: unknown) =>
        (getDomPort()?.resolveRangeRect(range) ?? null) as any,
      resolveWindow: () => (getDomPort()?.resolveWindow() ?? null) as any,
      reveal: (target?: unknown) => getDomPort()?.reveal(target) ?? false,
      root: () => (getDomPort()?.root() ?? null) as any,
      scroll: () => (getDomPort()?.scroll() ?? null) as any,
      scrollIntoView: (target?: unknown) =>
        getDomPort()?.scrollIntoView(target) ?? (() => {}),
      select: (target: unknown) => {
        const host = getDomPort();
        if (host) {
          host.select(target);
        } else if (
          target === null ||
          (typeof target === 'object' && target !== null && 'kind' in target)
        ) {
          tx((t) => {
            t.setSelection(target as Selection | null);
          });
        }
      },
      toDOMNode: (node: unknown) =>
        (getDomPort()?.toDOMNode(node) ?? null) as any,
      toDOMRange: (range: unknown) =>
        (getDomPort()?.toDOMRange(range) ?? null) as any,
      toEditorRange: (domRange: unknown) =>
        (getDomPort()?.toEditorRange(domRange) ?? null) as any,
      toNode: (domNode: unknown) =>
        (getDomPort()?.toNode(domNode) ?? null) as any,
      toPath: (domNode: unknown) => getDomPort()?.toPath(domNode) ?? null,
    },
    history: {
      canRedo: () => getHistoryPort()?.canRedo() ?? false,
      canUndo: () => getHistoryPort()?.canUndo() ?? false,
      pending: () => getHistoryPending(),
      record: (
        effect: unknown,
        value: unknown,
        opts?: Readonly<Record<string, unknown>>
      ) => {
        getHistoryPort()?.record?.(effect, value, opts);
      },
      redo: () => getHistoryPort()?.redo() ?? false,
      register: <T = any>(
        effect: unknown,
        opts: HistoryEffectRegistration<T>
      ) => getHistoryPort()?.register?.(effect, opts) ?? (() => {}),
      undo: () => getHistoryPort()?.undo() ?? false,
    },
    html: {
      parseDocument: (html = '') => {
        const children = parseHtmlFallback(
          typeof html === 'string' ? html : ''
        );
        const doc = { children };
        return {
          data: doc,
          diagnostics: [],
          document: doc,
          ok: true as const,
        };
      },
      parseSlice: (html = '') => {
        const content = parseHtmlFallback(typeof html === 'string' ? html : '');
        const slice = { content, openEnd: 0, openStart: 0 };
        return {
          data: slice,
          diagnostics: [],
          ok: true as const,
          slice,
        };
      },
      serialize: (
        input?: DocumentValue | readonly Descendant[] | Record<string, unknown>
      ) => {
        let nodes: readonly Descendant[];
        if (Array.isArray(input)) {
          nodes = input as readonly Descendant[];
        } else if (input && typeof input === 'object') {
          const rec = input as Record<string, unknown>;
          nodes = Array.isArray(rec.children)
            ? (rec.children as readonly Descendant[])
            : Array.isArray(rec.nodes)
              ? (rec.nodes as readonly Descendant[])
              : read.children();
        } else {
          nodes = read.children();
        }
        return {
          data: serializeNodesToHtml(nodes),
          diagnostics: [],
          ok: true,
        };
      },
    },
    get localSync(): EditorApi['localSync'] {
      return (localSyncApiOverride ??
        resolveInstalledPluginApi([
          'localSync',
          'local-sync',
        ])) as EditorApi['localSync'];
    },
    set localSync(value: EditorApi['localSync']) {
      localSyncApiOverride = value;
    },
    get markdown(): EditorApi['markdown'] {
      return (markdownApiOverride ??
        resolveInstalledPluginApi(['markdown'])) as EditorApi['markdown'];
    },
    set markdown(value: EditorApi['markdown']) {
      markdownApiOverride = value;
    },
    react: {},
    get sync(): EditorApi['sync'] {
      return (syncApiOverride ??
        resolveInstalledPluginApi(['sync', 'sync-react'])) as EditorApi['sync'];
    },
    set sync(value: EditorApi['sync']) {
      syncApiOverride = value;
    },
    transfer: {
      check: () => ({ admitted: !viewFlags.readOnly }),
      copy: (dataTransfer?: {
        setData?: (type: string, value: string) => void;
      }) => {
        const text = read.text.string();
        const html = serializeNodesToHtml(read.children());
        dataTransfer?.setData?.('text/plain', text);
        dataTransfer?.setData?.('text/html', html);
      },
      cut: (dataTransfer?: {
        setData?: (type: string, value: string) => void;
      }) => {
        editorApi.transfer.copy(dataTransfer);
        if (viewFlags.readOnly) return;
        const sel = read.selection();
        if (sel?.kind === 'text' && !read.selection.isCollapsed()) {
          const ep = getOrderedSelectionEndpoints();
          if (ep && pathCompare(ep.start.path, ep.end.path) === 0) {
            tx((t) => {
              t.deleteText(
                ep.start.path,
                ep.start.offset,
                ep.end.offset - ep.start.offset,
                ep.root
              );
              t.setSelection({
                anchor: ep.start,
                focus: ep.start,
                kind: 'text',
                ...(ep.root !== undefined ? { root: ep.root } : {}),
              });
            });
          }
        }
      },
      insertData: (dataTransfer?: { getData?: (type: string) => string }) => {
        if (viewFlags.readOnly || !dataTransfer?.getData) return;
        const html = dataTransfer.getData('text/html');
        const text = dataTransfer.getData('text/plain');
        const sel = read.selection();
        if (html) {
          const nodes = parseHtmlFallback(html);
          if (nodes.length > 0) {
            tx((t) => {
              const idx =
                sel?.kind === 'text'
                  ? (sel.anchor.path[0] ?? 0) + 1
                  : read.blockCount();
              t.insertNodes([], idx, nodes);
            });
            return;
          }
        }
        if (text) {
          tx((t) => {
            if (sel?.kind === 'text') {
              t.insertText(sel.anchor.path, sel.anchor.offset, text, sel.root);
            } else {
              t.insertNodes([], read.blockCount(), [
                { children: [{ text }], type: 'paragraph' },
              ]);
            }
          });
        }
      },
      paste: (dataTransfer?: { getData?: (type: string) => string }) => {
        editorApi.transfer.insertData(dataTransfer);
      },
    },
    insertNodes: (
      path: Path,
      index: number,
      nodes: readonly Descendant[],
      root?: string
    ) =>
      tx((t) => {
        t.insertNodes(path, index, nodes, root);
      }),
    insertText: (
      pathOrText: Path | string,
      offsetOrOpts?: number | Record<string, unknown>,
      text?: string,
      root?: string
    ) =>
      runWithCommandMiddleware(
        'insertText',
        typeof pathOrText === 'string' ? pathOrText : text,
        () =>
          tx((t) => {
            t.text.insert(pathOrText, offsetOrOpts, text, root);
          })
      ),
    removeNodes: (path: Path, index: number, count: number, root?: string) =>
      tx((t) => {
        t.removeNodes(path, index, count, root);
      }),
    setNodes: (
      path: Path,
      props: Readonly<Record<string, unknown>>,
      root?: string
    ) =>
      tx((t) => {
        t.setNodeProps(path, props, root);
      }),
    setSelection: (selection: Selection | null) =>
      tx((t) => {
        t.setSelection(selection);
      }),
  };

  const editor: Editor = {
    _resolvePlugin: resolvePlugin,
    anchor: <T = any>(target: any, _opts?: Record<string, unknown>) => {
      let released = false;
      const anchorVal =
        target &&
        typeof target === 'object' &&
        'anchor' in target &&
        'focus' in target
          ? session.anchors.createRange(
              target.anchor,
              target.focus,
              target.root
            )
          : target && typeof target === 'object' && 'path' in target
            ? session.anchors.createPoint(target, target.root)
            : null;
      return {
        release: () => {
          released = true;
          anchorVal?.destroy();
        },
        resolve: () => {
          if (released) return null;
          if (!anchorVal) return (target ?? null) as T | null;
          return (anchorVal.read() ?? null) as T | null;
        },
      };
    },
    api: editorApi,
    applySteps,
    attach: (lazyPlugins) => {
      if (!isSessionOwned(session) || lazyPlugins.length === 0) return;
      if (inCommitLock) {
        throw new Error('Cannot call editor.attach() inside a transaction');
      }
      const existing = kitToPluginInputs(activeKit);
      const reconfiguredCapIds = new Set<symbol>();
      const prevKit = activeKit;
      const nextKit = createKit([...existing, ...lazyPlugins]);
      for (const lp of lazyPlugins) {
        const handle = isConfiguredPlugin(lp) ? lp.handle : lp;
        if (isConfiguredPlugin(lp)) {
          optionOverrides.set(handle.key, {
            ...optionOverrides.get(handle.key),
            ...(lp.options as Record<string, unknown>),
          });
          if (handle.spec.capabilities) {
            const tempCaps =
              typeof handle.spec.capabilities === 'function'
                ? handle.spec.capabilities({
                    ...(handle.defaultOptions as Record<string, unknown>),
                    ...optionOverrides.get(handle.key),
                  })
                : handle.spec.capabilities;
            for (const c of tempCaps) reconfiguredCapIds.add(c.id);
          }
        }
      }
      activeKit = nextKit;
      // Invalidate all plugin access handles (including transitive deps) while preserving live session StateStores.
      pluginAccessCache.clear();
      cachedReadView = null;
      cachedDocValue = null;
      if (reconfiguredCapIds.size > 0) {
        const toReplace = activeKit.capabilities.filter((c) =>
          reconfiguredCapIds.has(c.id)
        );
        const toMount = activeKit.capabilities.filter(
          (c) => !reconfiguredCapIds.has(c.id)
        );
        session.mountCapabilities(toMount, sessionHost, false);
        session.mountCapabilities(toReplace, sessionHost, true);
      } else {
        session.mountCapabilities(activeKit.capabilities, sessionHost, false);
      }
      activateKitLifecyclePlugins(activeKit);

      // Compute exact affected node types for targeted DOM updates (never fake sessionSwapped).
      const affectedSet = new Set<string>();
      for (const [type, fn] of activeKit.domElementSpecs) {
        if (prevKit.domElementSpecs.get(type) !== fn) affectedSet.add(type);
      }
      for (const [type, entry] of activeKit.renderStaticByType) {
        if (prevKit.renderStaticByType.get(type)?.render !== entry.render) {
          affectedSet.add(type);
        }
      }
      for (const entry of activeKit.pluginsOrdered) {
        const prevEntry = prevKit.pluginsByKey.get(entry.key);
        if (!prevEntry || prevEntry.handle !== entry.handle) {
          affectedSet.add(entry.handle.spec.node?.type ?? entry.key);
        }
      }
      const hasNewLeafSpecs =
        activeKit.domLeafSpecs.length !== prevKit.domLeafSpecs.length ||
        activeKit.domLeafSpecs.some((fn, i) => prevKit.domLeafSpecs[i] !== fn);

      deliverCommit(
        session,
        {
          after: session.valueRef,
          before: session.valueRef,
          changed: makeChangedSet(false, false),
          changes: { empty: true },
          docChanged: false,
          kitChanged: {
            affectedNodeTypes: [...affectedSet],
            ...(hasNewLeafSpecs ? { hasNewLeafSpecs: true } : {}),
          },
          meta: { origin: 'kit:attach', save: false },
          selectionAfter: session.selection,
          selectionBefore: session.selection,
          selectionChanged: false,
          steps: [],
          tags: [],
          version: session.version,
        },
        true
      );
    },
    can: Object.assign(
      (fn: (tx: Transaction) => void) => {
        if (!isSessionOwned(session)) return false;
        dryRunDepth += 1;
        const prevDryRunner = activeDryRunner;
        try {
          const dryRunner = createTransactionHandle({
            beforeSel: session.selection,
            beforeStoredMarks: session.storedMarks,
            beforeValue: session.valueRef,
            getNodeKey: session.getNodeKey,
            onReplaceNode: () => {},
            resolvePlugin: (handle) => {
              const inst = editor.plugin(handle);
              return {
                ...inst.api,
                ...inst.commands,
                api: inst.api,
                commands: inst.commands,
                do: inst.do,
                update: inst.update,
              };
            },
            schema: activeKit.schema,
            stateFields: new Map(session.stateFields),
          });
          activeDryRunner = dryRunner;
          const prevUpdateTx = activeUpdateTx;
          activeUpdateTx = dryRunner.txHandle;
          try {
            fn(dryRunner.txHandle);
          } finally {
            activeUpdateTx = prevUpdateTx;
          }
          const steps = dryRunner.getSteps();
          if (steps.length === 0 && !dryRunner.hasFieldChanges()) {
            return false;
          }
          const afterValue = dryRunner.getCurValue();
          const docChanged =
            steps.some((s) => s.kind !== 'setSelection') &&
            afterValue !== session.valueRef;
          const isReadOnly =
            session.getPort(DOMHostPort)?.isReadOnly() ?? viewFlags.readOnly;
          if (docChanged && isReadOnly) {
            return false;
          }
          if (
            docChanged &&
            !validateStepsSchemaProps(steps, afterValue, activeKit.schema)
          ) {
            return false;
          }
          const draft: CommitDraft = {
            after: afterValue,
            before: session.valueRef,
            meta: { origin: 'dry-run', save: false },
            selectionAfter: dryRunner.getCurSel(),
            selectionBefore: session.selection,
            steps,
          };
          if (admissionChecks.size > 0) {
            for (const check of [...admissionChecks]) {
              const res = check(draft);
              if (
                res === false ||
                (res && typeof res === 'object' && 'allow' in res && !res.allow)
              ) {
                return false;
              }
            }
          }
          if (pluginInvariants.length > 0) {
            const invCtx = {
              ...draft,
              document: draft.after,
              draft,
              editor,
            };
            for (const inv of [...pluginInvariants]) {
              const res = inv.check(invCtx);
              if (
                res === false ||
                (res &&
                  typeof res === 'object' &&
                  (('ok' in res && (res as { ok?: unknown }).ok === false) ||
                    ('allow' in res &&
                      (res as { allow?: unknown }).allow === false)))
              ) {
                return false;
              }
            }
          }
          if ((activeKit.hookMask & HOOK_BEFORE_COMMIT) !== 0) {
            const caps = getOrderedCapabilities();
            for (const cap of caps) {
              if ((cap.hookMask & HOOK_BEFORE_COMMIT) === 0) continue;
              const inst = session.capabilityInstances.get(cap.id);
              if (inst?.beforeCommit) {
                const admission = inst.beforeCommit(draft);
                if (!admission.allow) {
                  return false;
                }
              }
            }
          }
          return true;
        } catch {
          return false;
        } finally {
          activeDryRunner = prevDryRunner;
          dryRunDepth -= 1;
        }
      },
      {
        command: (name: unknown) => {
          const cmdName = resolveCommandName(name);
          if (!cmdName) return false;
          if (viewFlags.readOnly && cmdName !== 'select') return false;
          if (cmdName === 'undo') {
            return session.getPort(HistoryReplayPort)?.canUndo() ?? false;
          }
          if (cmdName === 'redo') {
            return session.getPort(HistoryReplayPort)?.canRedo() ?? false;
          }
          if (BUILTIN_EDITOR_COMMANDS.has(cmdName)) return true;
          if (commandMiddlewares.has(cmdName)) return true;
          for (const entry of activeKit.pluginsOrdered) {
            const access = resolvePlugin(entry.key, entry.handle);
            const meta = pluginReadMeta.get(entry.handle);
            const cmds = access.do as Record<string, unknown>;
            const updates = meta?.updateMethods ?? cmds;
            if (
              typeof cmds[cmdName] === 'function' ||
              typeof updates[cmdName] === 'function'
            ) {
              return true;
            }
            if (cmdName.startsWith(`${entry.key}.`)) {
              const sub = cmdName.slice(entry.key.length + 1);
              if (
                typeof cmds[sub] === 'function' ||
                typeof updates[sub] === 'function'
              ) {
                return true;
              }
            }
          }
          return false;
        },
      }
    ),
    createAnchor: (point, root) => session.anchors.createPoint(point, root),
    createRangeAnchor: (anchor, focus, root) =>
      session.anchors.createRange(anchor, focus, root),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      for (const cleanup of pluginCleanups.splice(0)) {
        try {
          cleanup();
        } catch {
          // isolate plugin cleanup errors during destroy
        }
      }
      pluginBeforePublishHandlers.length = 0;
      pluginCommitHandlers.length = 0;
      pluginInvariants.length = 0;
      pluginCorrections.length = 0;
      commandMiddlewares.clear();
      readMiddlewares.clear();
      cachedReadView = null;
      cachedDocValue = null;
      cachedReadSession = null;
      cachedReadKit = null;
      lastCommitRef = null;
      listeners.clear();
      pluginAccessCache.clear();
      pendingDeliveries.length = 0;
      if (!session.detached && session.getActiveHost() === sessionHost) {
        session.destroy();
      }
    },
    getPort: (token) => session.getPort(token),
    getSession: () => session,
    id: editorKeyId,
    key: editorKey,
    get kit() {
      return activeKit;
    },
    lastCommit: () => lastCommitRef,
    plugin: <THandle extends { readonly key: string }>(
      handle: THandle
    ): PluginInstanceAccess<THandle> => {
      const installed = activeKit.pluginsByKey.has(handle.key);
      if (!installed) {
        const emptyState = createStateStore<Record<string, unknown>>({});
        const emptyUpdate = Object.assign(
          (_options?: Record<string, unknown>) => ({}),
          {}
        );
        const emptyViewStore = {
          get: (k?: string) => (k ? emptyState.get(k) : emptyState.snapshot()),
          set: (
            updater: ((current: any) => any) | Record<string, unknown> | string,
            value?: any
          ) => {
            if (typeof updater === 'function') {
              emptyState.set(updater);
            } else if (typeof updater === 'string') {
              emptyState.set(updater, value);
            } else {
              emptyState.set(updater);
            }
          },
          snapshot: () => emptyState.snapshot(),
          subscribe: (l: () => void) => emptyState.subscribe(l),
        };
        return {
          api: {} as ExtractPluginApi<THandle>,
          commands: {} as ExtractPluginCommands<THandle>,
          do: {} as ExtractPluginCommands<THandle>,
          installed: false,
          key: handle.key,
          options: {} as ExtractPluginOptions<THandle>,
          read: {
            list: () => [],
            reviewOf: () => ({ marks: [] }),
          } as unknown as PluginInstanceAccess<THandle>['read'],
          rules: {},
          schema: {
            element: {},
            mark: {},
            property: {},
            type: handle.key,
          },
          shortcuts: {},
          slots: {},
          state: emptyState as unknown as StateStore<
            ExtractPluginState<THandle>
          >,
          store:
            emptyState as unknown as PluginInstanceAccess<THandle>['store'],
          update: emptyUpdate as PluginInstanceAccess<THandle>['update'],
          viewStore:
            emptyViewStore as unknown as PluginInstanceAccess<THandle>['viewStore'],
        };
      }
      const rawHandle = handle as unknown as AnyPluginHandle;
      const entry = activeKit.pluginsByKey.get(handle.key);
      const activeHandle = entry ? entry.handle : rawHandle;
      const access =
        typeof rawHandle.of === 'function'
          ? rawHandle.of(editor)
          : resolvePlugin(handle.key, rawHandle);
      const liveViewStore = getSessionPluginViewStore(
        activeHandle,
        access.options as Record<string, unknown>
      );
      const meta = pluginReadMeta.get(activeHandle);
      const updateSurface =
        meta?.updateMethods ?? (access.do as Record<string, unknown>);
      const pluginUpdate = Object.assign(
        (_options?: Record<string, unknown>) => updateSurface,
        updateSurface
      );
      const pluginViewStore = {
        get: (k?: string) =>
          k === undefined ? liveViewStore.snapshot() : liveViewStore.get(k),
        set: (
          updater: ((current: any) => any) | Record<string, unknown> | string,
          value?: any
        ) => {
          if (typeof updater === 'function') {
            liveViewStore.set(updater);
          } else if (typeof updater === 'string') {
            liveViewStore.set(updater, value);
          } else {
            liveViewStore.set(updater);
          }
        },
        snapshot: () => liveViewStore.snapshot(),
        subscribe: (l: () => void) => liveViewStore.subscribe(l),
      };
      const nodeType = activeHandle.spec.node?.type ?? activeHandle.key;
      return {
        ...access,
        api: access.api as ExtractPluginApi<THandle>,
        commands: access.do as ExtractPluginCommands<THandle>,
        do: access.do as ExtractPluginCommands<THandle>,
        installed: true,
        key: handle.key,
        options: access.options as ExtractPluginOptions<THandle>,
        read: (meta?.readProxy ?? {
          list: () => [],
          reviewOf: () => ({ marks: [] }),
          ...access.api,
        }) as PluginInstanceAccess<THandle>['read'],
        rules: activeHandle.spec.rules ?? {},
        schema: {
          element: activeKit.schema.element(nodeType) ?? {},
          mark: {},
          property: {},
          type: nodeType,
        },
        shortcuts: activeHandle.spec.shortcuts ?? {},
        slots: meta?.slots ?? activeHandle.spec.slots ?? {},
        state: access.state as StateStore<ExtractPluginState<THandle>>,
        store: access.state as PluginInstanceAccess<THandle>['store'],
        update: pluginUpdate as PluginInstanceAccess<THandle>['update'],
        viewStore:
          pluginViewStore as unknown as PluginInstanceAccess<THandle>['viewStore'],
      };
    },
    read,
    root: (name = 'main'): RootScope => ({
      api: editorApi,
      children: () => read.root(name) ?? EMPTY_CHILDREN,
      name,
      node: (path) => read.node(path, name),
      read,
      tx: (fn, meta) =>
        tx((t) => {
          const scoped: RootTransaction = {
            deleteText: (p, off, len) => t.deleteText(p, off, len, name),
            insertNodes: (p, idx, nodes) => t.insertNodes(p, idx, nodes, name),
            insertText: (p, off, text) => t.insertText(p, off, text, name),
            joinNodes: (p) => t.joinNodes(p, name),
            moveNode: (from, to) => t.moveNode(from, to, name, name),
            removeNodes: (p, idx, count) => t.removeNodes(p, idx, count, name),
            setLeafMarks: (p, marks) => t.setLeafMarks(p, marks, name),
            setNodeProps: (p, props) => t.setNodeProps(p, props, name),
            splitNode: (p, pos, props) => t.splitNode(p, pos, props, name),
          };
          fn(scoped);
        }, meta),
    }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribeCommit: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    swapSession: (next) => {
      if (destroyed) return session;
      if (inCommitLock) {
        throw new Error(
          'Cannot call editor.swapSession() inside a transaction'
        );
      }
      if (!isDocumentSession(next)) {
        throw new Error('swapSession requires a valid DocumentSession');
      }
      if (next.destroyed) {
        throw new Error(
          `Cannot swap to destroyed DocumentSession "${next.id}"`
        );
      }
      if (next === session) return session;
      const nextHost = next.getActiveHost();
      if (nextHost !== null && nextHost !== sessionHost && !next.detached) {
        throw new Error(
          `DocumentSession "${next.id}" is already attached to another editor; detach() it first`
        );
      }
      const prev = session;
      const beforeValue = prev.valueRef;
      const beforeSel = prev.selection;
      // Resume the next session first so a throwing onResume leaves prev active and intact.
      next.resume(activeKit.capabilities, sessionHost);
      let detachErr: Error | undefined;
      if (
        !prev.detached &&
        !prev.destroyed &&
        prev.getActiveHost() === sessionHost
      ) {
        try {
          prev.detach();
        } catch (error) {
          detachErr = error instanceof Error ? error : new Error(String(error));
        }
      }
      session = next;
      pluginAccessCache.clear();
      cachedReadView = null;
      cachedDocValue = null;
      const swapCommit: Commit = {
        after: session.valueRef,
        before: beforeValue,
        changed: makeChangedSet(true, true),
        changes: { empty: false },
        docChanged: true,
        meta: { origin: 'session:swap', save: false },
        selectionAfter: session.selection,
        selectionBefore: beforeSel,
        selectionChanged: true,
        sessionSwapped: true,
        steps: [],
        tags: [],
        version: session.version,
      };
      lastCommitRef = swapCommit;
      deliverCommit(session, swapCommit, true);
      if (detachErr !== undefined) throw detachErr;
      return prev;
    },
    tx,
    update: editorUpdate,
    use: <THandle extends PluginHandle<any, any, any, any, any, any>>(
      handle: THandle
    ) => handle.of(editor) as ReturnType<THandle['of']>,
    userId: options?.userId,
  };

  EDITOR_INTERNALS.set(editor, {
    admissionChecks,
    isDryRun: () => dryRunDepth > 0,
    runReadOnlyGuarded: <T>(fn: () => T): T => {
      readOnlyGuardDepth += 1;
      try {
        return fn();
      } finally {
        readOnlyGuardDepth -= 1;
      }
    },
    setViewFlags: (patch) => {
      let changed = false;
      if (patch.focused !== undefined && viewFlags.focused !== patch.focused) {
        viewFlags.focused = patch.focused;
        changed = true;
      }
      if (
        patch.readOnly !== undefined &&
        viewFlags.readOnly !== patch.readOnly
      ) {
        viewFlags.readOnly = patch.readOnly;
        changed = true;
      }
      if (patch.viewing !== undefined && viewFlags.viewing !== patch.viewing) {
        viewFlags.viewing = patch.viewing;
        changed = true;
      }
      if (patch.root !== undefined && viewFlags.root !== patch.root) {
        viewFlags.root = patch.root;
        changed = true;
      }
      if (changed && !destroyed && !session.destroyed && !inCommitLock) {
        sessionHost.invalidateRead?.();
      }
    },
  });

  const activateKitLifecyclePlugins = (kitToScan: CompiledKit): void => {
    for (const entry of kitToScan.pluginsOrdered) {
      const { spec } = entry.handle;
      const hasLifecycle =
        typeof spec.activate === 'function' ||
        typeof spec.afterPublish === 'function' ||
        typeof spec.commands === 'function' ||
        typeof spec.effects === 'function' ||
        typeof spec.normalize === 'function' ||
        typeof spec.readMiddleware === 'function' ||
        typeof spec.reads === 'function' ||
        (spec.on !== undefined && typeof spec.on === 'object') ||
        (Array.isArray(spec.corrections) && spec.corrections.length > 0) ||
        (Array.isArray(spec.invariants) && spec.invariants.length > 0) ||
        getPluginExtendFns(entry.handle).length > 0;
      if (hasLifecycle) {
        resolvePlugin(entry.key, entry.handle);
      }
    }
  };
  activateKitLifecyclePlugins(activeKit);

  return editor;
}

/** Admission check predicate registered on an editor via `registerEditorAdmissionCheck`. */
export type EditorAdmissionCheck = (
  draft: CommitDraft
) => boolean | { readonly allow: boolean; readonly reason?: string } | void;

interface EditorInternalControls {
  readonly admissionChecks: Set<EditorAdmissionCheck>;
  readonly isDryRun: () => boolean;
  readonly runReadOnlyGuarded: <T>(fn: () => T) => T;
  readonly setViewFlags: (patch: {
    readonly focused?: boolean;
    readonly readOnly?: boolean;
    readonly root?: string;
    readonly viewing?: boolean;
  }) => void;
}

const EDITOR_INTERNALS = new WeakMap<Editor, EditorInternalControls>();

/** Executes `fn` while refusing any `tx` or `applySteps` mutations on `editor`. */
export function withEditorReadOnlyGuard<T>(editor: Editor, fn: () => T): T {
  const controls = EDITOR_INTERNALS.get(editor);
  return controls ? controls.runReadOnlyGuarded(fn) : fn();
}

/** Updates reactive view state flags (`focused`, `readOnly`, `viewing`, `root`) for an editor. */
export function setEditorViewState(
  editor: Editor,
  patch: {
    readonly focused?: boolean;
    readonly readOnly?: boolean;
    readonly root?: string;
    readonly viewing?: boolean;
  }
): void {
  EDITOR_INTERNALS.get(editor)?.setViewFlags(patch);
}

/** Returns the compiled schema for an editor's active kit. */
export function getCompiledEditorSchema(
  editor: Editor
): CompiledSchema & { readonly recordSets: ReadonlyMap<string, unknown> } {
  const base = editor.kit.schema;
  if ('recordSets' in base && base.recordSets instanceof Map) {
    return base as CompiledSchema & {
      readonly recordSets: ReadonlyMap<string, unknown>;
    };
  }
  return Object.assign({}, base, {
    recordSets: new Map<string, unknown>(),
  });
}

/** Returns true while the editor is executing inside an `editor.can(...)` dry-run probe. */
export function isEditorDryRun(editor: Editor): boolean {
  return EDITOR_INTERNALS.get(editor)?.isDryRun() ?? false;
}

/** Registers a commit admission check invoked on both real commits and `editor.can(...)` dry-runs. */
export function registerEditorAdmissionCheck(
  editor: Editor,
  check: EditorAdmissionCheck
): () => void {
  const controls = EDITOR_INTERNALS.get(editor);
  if (!controls) return () => {};
  controls.admissionChecks.add(check);
  return () => {
    controls.admissionChecks.delete(check);
  };
}
