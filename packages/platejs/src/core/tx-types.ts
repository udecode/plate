import type { ElementIdDraft } from './element-ids';
import type { PluginHandleAccess } from './plugins';
import type { CompiledSchema } from './schema';
import type { StepNodeObserver } from './steps';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  NodeKey,
  Path,
  Point,
  Selection,
  Step,
} from './types';

type ResolveTxHandle<T> = T extends { readonly handle: infer H }
  ? ResolveTxHandle<H>
  : T extends { readonly base: infer B }
    ? ResolveTxHandle<B>
    : T;

export type ExtractTxPluginAccess<THandle> =
  ResolveTxHandle<THandle> extends {
    readonly of: (
      editor: any
    ) => PluginHandleAccess<any, infer TCommands, infer TApi, any>;
  }
    ? ([TCommands[keyof TCommands]] extends [never]
        ? any
        : TCommands & { readonly [command: string]: (...args: any[]) => any }) &
        ([TApi[keyof TApi]] extends [never]
          ? any
          : TApi & { readonly [method: string]: (...args: any[]) => any })
    : any;

type ExtractTxPluginNode<T> =
  ResolveTxHandle<T> extends { readonly __nodeType?: infer N }
    ? N extends Descendant
      ? N
      : Descendant
    : Descendant;

export type RecordCollectionRef =
  | string
  | { readonly key?: string; readonly name?: string };

export type NodeLocation =
  | Descendant
  | import('./types').NodeKey
  | Path
  | Point
  | Selection
  | string
  | null
  | undefined;

export type TxPathOpts = { readonly at?: Path; readonly root?: string };

export interface TxNodeQueryOptions<TNode extends Descendant = Descendant> {
  readonly at?: NodeLocation;
  readonly match?: (node: TNode, path: Path) => boolean;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly reverse?: boolean;
  readonly root?: string;
  readonly [key: string]: unknown;
}

export interface TxNodesHelper {
  readonly above: {
    <P extends { readonly key: string }>(
      options: TxNodeQueryOptions & { readonly type: P }
    ): readonly [ExtractTxPluginNode<P>, Path] | undefined;
    (options?: TxNodeQueryOptions): readonly [ElementNode, Path] | undefined;
  };
  readonly block: (
    options?: TxNodeQueryOptions<ElementNode>
  ) => readonly [ElementNode, Path] | undefined;
  readonly blocks: (
    options?: TxNodeQueryOptions<ElementNode>
  ) => Array<readonly [ElementNode, Path]>;
  readonly byId: (
    id: string,
    root?: string
  ) =>
    | {
        readonly key: import('./types').NodeKey;
        readonly node: ElementNode;
        readonly path: Path;
        readonly root?: string;
      }
    | undefined;
  readonly entries: {
    <T extends Descendant>(
      options: TxNodeQueryOptions & {
        readonly match: (node: Descendant, path: Path) => node is T;
      }
    ): IterableIterator<readonly [T, Path]>;
    <P extends { readonly key: string }>(
      options: TxNodeQueryOptions & { readonly type: P }
    ): IterableIterator<readonly [ExtractTxPluginNode<P>, Path]>;
    (options?: TxNodeQueryOptions): IterableIterator<readonly [any, Path]>;
  };
  readonly find: (options?: {
    readonly at?: NodeLocation;
    readonly match?: (node: Descendant, path: Path) => boolean;
    readonly mode?: 'all' | 'highest' | 'lowest';
    readonly reverse?: boolean;
    readonly root?: string;
    readonly [key: string]: unknown;
  }) => readonly [Descendant, Path] | undefined;
  readonly get: {
    <P extends { readonly key: string }>(
      at: NodeLocation,
      opts: { readonly type: P; readonly [key: string]: unknown }
    ): readonly [ExtractTxPluginNode<P>, Path] | undefined;
    (
      at?: NodeLocation,
      opts?: string | Record<string, unknown>
    ): readonly [Descendant, Path] | undefined;
  };
  readonly insert: (...args: any[]) => any;
  readonly merge: (options?: {
    readonly at?: Path;
    readonly root?: string;
    readonly [key: string]: unknown;
  }) => void;
  readonly move: (...args: any[]) => any;
  readonly remove: (...args: any[]) => any;
  readonly replace: (...args: any[]) => any;
  readonly replaceChildren: (
    nodes: readonly Descendant[],
    options?: {
      readonly at?: NodeLocation;
      readonly count?: number;
      readonly index?: number;
      readonly preserveKeys?: boolean;
      readonly root?: string;
    }
  ) => void;
  readonly set: (...args: any[]) => any;
  readonly some: (options?: TxNodeQueryOptions) => boolean;
  readonly split: (...args: any[]) => any;
  readonly toArray: (
    options?: Record<string, unknown>
  ) => Array<readonly [Descendant, Path]>;
  readonly unset: (...args: any[]) => any;
  readonly unwrap: (...args: any[]) => any;
  readonly wrap: (...args: any[]) => any;
}

interface TxBlocksHelper {
  readonly duplicate: (opts?: {
    readonly at?: Path | Point | Selection | NodeKey | string;
    readonly root?: string;
    readonly select?: boolean;
    readonly [key: string]: unknown;
  }) => Path | false;
  readonly insert: (
    nodes: Descendant | readonly Descendant[],
    opts?: {
      readonly after?: Path | NodeKey | string;
      readonly at?: Path | Point | Selection | NodeKey | string;
      readonly before?: Path | NodeKey | string;
      readonly replaceEmpty?: boolean;
      readonly root?: string;
      readonly select?: boolean;
      readonly [key: string]: unknown;
    }
  ) => Path | false;
  readonly reset: (opts?: {
    readonly at?: unknown;
    readonly root?: string;
    readonly unset?: string | readonly string[];
  }) => boolean;
  readonly set: (
    props: Readonly<Record<string, unknown>>,
    opts?: {
      readonly at?: Path | Point | Selection | NodeKey | string;
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly root?: string;
    }
  ) => boolean;
  readonly [key: string]: unknown;
}

interface TxHistoryHelper {
  readonly isolate: () => void;
  readonly merge: () => void;
  readonly newBatch: () => void;
  readonly restore: (snapshot: unknown) => boolean;
  readonly skip: () => void;
  readonly withoutMerging: (fn: () => void) => void;
  readonly withoutSaving: (fn: () => void) => void;
  readonly [key: string]: unknown;
}

/** A writable draft with step operations and the command domains installed by its kit. */
export interface Transaction {
  readonly anchor: any;
  readonly authored: any;
  readonly blocks: TxBlocksHelper;
  readonly break: any;
  readonly children: (root?: string) => readonly Descendant[];
  readonly command: any;
  readonly createRoot: (name: string, children?: readonly Descendant[]) => void;
  readonly deleteRecord: (collection: string, id: string) => void;
  readonly deleteRoot: (name: string) => void;
  readonly deleteText: (
    path: Path,
    offset: number,
    length: number,
    root?: string
  ) => void;
  readonly dom: any;
  readonly effects: {
    readonly emit: (type: unknown, value: unknown) => void;
  };
  readonly getField: <T>(field: { readonly initial: () => T }) => T;
  readonly getValue: () => DocumentValue;
  readonly history: TxHistoryHelper;
  readonly insertNode: (path: Path, node: Descendant, root?: string) => void;
  readonly insertNodes: (
    path: Path,
    index: number,
    nodes: readonly Descendant[],
    root?: string
  ) => void;
  readonly insertText: (
    path: Path,
    offset: number,
    text: string,
    root?: string
  ) => void;
  readonly joinNodes: (path: Path, root?: string) => void;
  readonly key: (...args: any[]) => any;
  readonly marks: any;
  readonly moveNode: (
    from: Path,
    to: Path,
    fromRoot?: string,
    toRoot?: string
  ) => void;
  readonly nodes: TxNodesHelper;
  readonly plugin: <
    THandle extends {
      readonly handle?: { readonly key: string };
      readonly key?: string;
    },
  >(
    handle: THandle
  ) => ExtractTxPluginAccess<THandle>;
  readonly plugins: any;
  readonly points: any;
  readonly pushStep: (step: Step) => void;
  readonly ranges: any;
  readonly records: {
    readonly delete: (collection: RecordCollectionRef, id: string) => void;
    readonly drop: (collection: RecordCollectionRef, id: string) => void;
    readonly entries: (
      collection: RecordCollectionRef
    ) => ReadonlyArray<readonly [string, any]>;
    readonly get: (collection: RecordCollectionRef, id?: string) => any;
    readonly has: (collection: RecordCollectionRef, id: string) => boolean;
    readonly patch: (
      collection: RecordCollectionRef,
      id: string,
      patch?: Record<string, unknown>
    ) => void;
    readonly put: (
      collection: RecordCollectionRef,
      id: string,
      value?: unknown
    ) => void;
    readonly set: (
      collection: RecordCollectionRef,
      id: string,
      value?: unknown
    ) => void;
  };
  readonly removeNodes: (
    path: Path,
    index: number,
    count: number,
    root?: string
  ) => void;
  readonly roots: {
    readonly create: (root: string, value: any) => any;
    readonly delete: (root: string) => any;
    readonly fork: (
      root: string,
      options: Readonly<{
        readonly at: Path | Descendant | import('./types').NodeKey | string;
        readonly root?: string;
        readonly slot: string;
      }>
    ) => any;
    readonly replace: (root: string, value: any) => any;
  };
  readonly schema: import('./schema').CompiledSchema;
  readonly selection: (() =>
    | (Selection & {
        readonly anchor: Point;
        readonly focus: Point;
        readonly root?: string;
      })
    | null) & {
    readonly collapse: (...args: any[]) => any;
    readonly move: (...args: any[]) => any;
    readonly nodeMode?: () => string | null;
    readonly select: (...args: any[]) => any;
    readonly set: (...args: any[]) => any;
    readonly setNodes: (
      targets: readonly any[],
      options?: Readonly<Record<string, unknown>>
    ) => void;
  };
  readonly setField: <T>(
    field: { readonly initial: () => T },
    value: T
  ) => void;
  readonly setLeafMarks: (
    path: Path,
    marks: Readonly<Record<string, unknown>>,
    root?: string
  ) => void;
  readonly setMeta: (patch: Readonly<Record<string, unknown>>) => void;
  readonly setNodeProps: (
    path: Path,
    props: Readonly<Record<string, unknown>>,
    root?: string
  ) => void;
  readonly setRecord: (collection: string, id: string, value: unknown) => void;
  readonly setSelection: (selection: Selection | null) => void;
  readonly setStoredMarks: (
    marks: Readonly<Record<string, unknown>> | null
  ) => void;
  readonly slice: {
    readonly delete: (options?: Record<string, unknown>) => any;
    readonly get: () => import('./tree-api').ContentSlice;
    readonly replace: (slice: any, options?: Record<string, unknown>) => any;
  };
  readonly splitLeaf: (path: Path, position: number, root?: string) => void;
  readonly splitNode: (
    path: Path,
    position: number,
    props?: Readonly<Record<string, unknown>>,
    root?: string
  ) => void;
  readonly steps: readonly Step[];
  readonly table: any;
  readonly tags: {
    readonly add: (tag: string) => void;
    readonly has?: (tag: string) => boolean;
  };
  readonly text: any;
  readonly unique: {
    readonly holder: (
      property: string,
      value: unknown,
      opts?: { readonly root?: string }
    ) => Readonly<{
      key: import('./types').NodeKey;
      path: Path;
      root: string;
    }> | null;
  };
  readonly value: (() => DocumentValue) & {
    readonly get: () => DocumentValue;
    readonly repair: () => void;
    readonly replace: (
      nextChildren:
        | DocumentValue
        | readonly Descendant[]
        | {
            readonly document: DocumentValue;
            readonly schema: import('./schema').SchemaIdentity;
            readonly selection?: Selection | null;
          },
      options?: { readonly records: 'replace' }
    ) => void;
  };
  readonly view: any;
}

export type RootVisitor = (
  ref: string,
  node: ElementNode,
  slot: string,
  owner?: string
) => boolean | void;

export interface TransactionRunnerState {
  readonly getReconfiguration: () => readonly [unknown, unknown] | undefined;
  readonly applyStagedFields: () => void;
  readonly gcOrphanedChildRoots: () => void;
  readonly getCurSel: () => Selection | null;
  readonly getCurStoredMarks: () => Readonly<Record<string, unknown>> | null;
  readonly getCurValue: () => DocumentValue;
  readonly getEffects: () => ReadonlyArray<{
    readonly type: unknown;
    readonly value: unknown;
  }>;
  readonly getHistoryFlags: () => {
    readonly merge?: boolean;
    readonly save?: boolean;
  };
  readonly getSteps: () => readonly Step[];
  readonly getTags: () => readonly string[];
  readonly hasFieldChanges: () => boolean;
  readonly isRepairRequested: () => boolean;
  readonly isValueReplace: () => boolean;
  readonly isPureReplacement: () => boolean;
  readonly repairEmptyElements: () => void;
  readonly repairInlineBoundaries: () => void;
  readonly repairRootPrefix: () => void;
  readonly seal: () => void;
  readonly txHandle: Transaction;
}

export type TxOptions = {
  readonly surfaces: import('./plugins').CompiledKit['surfaces'];
  readonly beforeSel: Selection | null;
  readonly ids?: ElementIdDraft;
  readonly beforeStoredMarks: Readonly<Record<string, unknown>> | null;
  readonly beforeValue: DocumentValue;
  readonly editor?: unknown;
  readonly getNodeKey?: (node: object) => import('./types').NodeKey;
  readonly kit: import('./plugins').CompiledKit;
  readonly isSuggesting?: () => boolean;
  readonly maxLength?: number;
  readonly onReplaceNode: StepNodeObserver;
  readonly projectForRead?: (value: DocumentValue) => DocumentValue;
  readonly resolvePlugin?: (handle: {
    readonly handle?: { readonly key: string };
    readonly key?: string;
  }) => unknown;
  readonly schema?: CompiledSchema;
  readonly stateFields?: Map<object, unknown>;
};

export interface TxDraft {
  readonly operations: Pick<
    Transaction,
    'deleteText' | 'insertNodes' | 'joinNodes' | 'removeNodes' | 'schema'
  >;
  readonly params: TxOptions;
  readonly txHandle: Transaction;
  curValue: DocumentValue;
  curSel: Selection | null;
  curStoredMarks: TxOptions['beforeStoredMarks'];
  recordedSteps: Step[];
  stagedFields: Map<object, unknown> | null;
  reconfiguration: readonly [unknown, unknown] | undefined;
  emittedEffects: Array<{
    readonly type: unknown;
    readonly value: unknown;
  }> | null;
  txTags: Set<string> | null;
  removedChildRootCandidates: Set<string> | null;
  saveFlag: boolean | undefined;
  mergeFlag: boolean | undefined;
  replacing: boolean;
  valueReplaced: boolean;
  replacementEnd: number;
  repairRequested: boolean;
  sealed: boolean;
  activeSchema: CompiledSchema;
  pendingEmptyRepairForceSel: Set<string>;
}

/** The ten operations shared by bare and extended transactions. */
export type TxCore = Pick<
  Transaction,
  | 'pushStep'
  | 'getValue'
  | 'getField'
  | 'setField'
  | 'steps'
  | 'effects'
  | 'tags'
  | 'setStoredMarks'
  | 'setSelection'
> & { readonly selection: () => Selection | null };
