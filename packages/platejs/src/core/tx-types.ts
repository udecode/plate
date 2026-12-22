import type { Command } from './command';
import type { ElementIdDraft } from './element-ids';
import type { CompiledExtensions } from './extension';
import type { CompiledKit, PluginHandleAccess } from './plugins';
import type { Reader } from './reader';
import type { CompiledSchema, SchemaIdentity } from './schema';
import type { StepNodeObserver } from './steps';
import type { ContentSlice } from './tree-api';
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

type Rec = Record<string, unknown>;
type ReadonlyRec = Readonly<Rec>;
type ExtraRec = { readonly [key: string]: unknown };
type BlockTarget = Path | Point | Selection | NodeKey | string;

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
  | NodeKey
  | Path
  | Point
  | Selection
  | string
  | null
  | undefined;

export type TxPathOpts = { readonly at?: Path; readonly root?: string };

interface TxNodeQueryOptions<
  TNode extends Descendant = Descendant,
> extends ExtraRec {
  readonly at?: NodeLocation;
  readonly match?: (node: TNode, path: Path) => boolean;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly reverse?: boolean;
  readonly root?: string;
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
        readonly key: NodeKey;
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
  readonly find: (
    options?: TxNodeQueryOptions
  ) => readonly [Descendant, Path] | undefined;
  readonly get: {
    <P extends { readonly key: string }>(
      at: NodeLocation,
      opts: ExtraRec & { readonly type: P }
    ): readonly [ExtractTxPluginNode<P>, Path] | undefined;
    (
      at?: NodeLocation,
      opts?: string | Rec
    ): readonly [Descendant, Path] | undefined;
  };
  readonly insert: (...args: any[]) => any;
  readonly merge: (options?: TxPathOpts & ExtraRec) => void;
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
  readonly toArray: (options?: Rec) => Array<readonly [Descendant, Path]>;
  readonly unset: (...args: any[]) => any;
  readonly unwrap: (...args: any[]) => any;
  readonly wrap: (...args: any[]) => any;
}

interface TxBlocksHelper extends ExtraRec {
  readonly duplicate: (
    opts?: ExtraRec & {
      readonly at?: BlockTarget;
      readonly root?: string;
      readonly select?: boolean;
    }
  ) => Path | false;
  readonly insert: (
    nodes: Descendant | readonly Descendant[],
    opts?: ExtraRec & {
      readonly after?: Path | NodeKey | string;
      readonly at?: BlockTarget;
      readonly before?: Path | NodeKey | string;
      readonly replaceEmpty?: boolean;
      readonly root?: string;
      readonly select?: boolean;
    }
  ) => Path | false;
  readonly reset: (opts?: {
    readonly at?: unknown;
    readonly root?: string;
    readonly unset?: string | readonly string[];
  }) => boolean;
  readonly set: (
    props: ReadonlyRec,
    opts?: {
      readonly at?: BlockTarget;
      readonly match?: (node: Descendant, path: Path) => boolean;
      readonly root?: string;
    }
  ) => boolean;
}

interface TxHistoryHelper extends ExtraRec {
  readonly isolate: () => void;
  readonly merge: () => void;
  readonly newBatch: () => void;
  readonly restore: (snapshot: unknown) => boolean;
  readonly skip: () => void;
  readonly withoutMerging: (fn: () => void) => void;
  readonly withoutSaving: (fn: () => void) => void;
}

/** A writable draft with step operations and the command domains installed by its kit. */
export interface Transaction extends Reader {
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
  readonly effects: { readonly emit: (type: unknown, value: unknown) => void };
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
      patch?: Rec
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
        readonly at: Path | Descendant | NodeKey | string;
        readonly root?: string;
        readonly slot: string;
      }>
    ) => any;
    readonly replace: (root: string, value: any) => any;
  };
  readonly run: <In, Out>(
    command: Command<In, Out>,
    ...input: [In] extends [void]
      ? []
      : undefined extends In
        ? [input?: In]
        : [input: In]
  ) => Out;
  readonly schema: CompiledSchema;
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
    readonly setNodes: (targets: readonly any[], options?: ReadonlyRec) => void;
  };
  readonly setField: <T>(
    field: { readonly initial: () => T },
    value: T
  ) => void;
  readonly setLeafMarks: (
    path: Path,
    marks: ReadonlyRec,
    root?: string
  ) => void;
  readonly setMeta: (patch: ReadonlyRec) => void;
  readonly setNodeProps: (
    path: Path,
    props: ReadonlyRec,
    root?: string
  ) => void;
  readonly setRecord: (collection: string, id: string, value: unknown) => void;
  readonly setSelection: (selection: Selection | null) => void;
  readonly setStoredMarks: (marks: ReadonlyRec | null) => void;
  readonly slice: {
    readonly delete: (options?: Rec) => any;
    readonly get: () => ContentSlice;
    readonly replace: (slice: any, options?: Rec) => any;
  };
  readonly splitLeaf: (path: Path, position: number, root?: string) => void;
  readonly splitNode: (
    path: Path,
    position: number,
    props?: ReadonlyRec,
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
    ) => Readonly<{ key: NodeKey; path: Path; root: string }> | null;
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
            readonly schema: SchemaIdentity;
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
  owner: string | undefined,
  path: Path
) => boolean | void;

export type TxOptions = {
  readonly beforeSel: Selection | null;
  readonly beforeStoredMarks: ReadonlyRec | null;
  readonly beforeValue: DocumentValue;
  readonly editor?: unknown;
  readonly extensions?: CompiledExtensions;
  readonly getNodeKey?: (node: object) => NodeKey;
  readonly hasNodeKey?: (node: object) => boolean;
  readonly ids?: ElementIdDraft;
  readonly isSuggesting?: () => boolean;
  readonly kit: CompiledKit;
  readonly maxLength?: number;
  readonly onReplaceNode: StepNodeObserver;
  readonly resolvePlugin?: (handle: {
    readonly handle?: { readonly key: string };
    readonly key?: string;
  }) => unknown;
  readonly session?: {
    readonly docVersion: number;
    readonly selectionVersion: number;
    readonly version: number;
  };
  readonly stateFields?: Map<object, unknown>;
};

export interface TxDraft {
  activeBagFns?: Set<unknown>;
  activeSchema: CompiledSchema;
  basePushStep?: Transaction['pushStep'];
  cmdState?: {
    readonly cursors: Map<object, number[]>;
    depth: number;
  };
  curSel: Selection | null;
  curStoredMarks: TxOptions['beforeStoredMarks'];
  curValue: DocumentValue;
  emittedEffects?: Array<{ readonly type: unknown; readonly value: unknown }>;
  hasInterceptors?: boolean;
  mergeFlag?: boolean;
  readonly operations: Pick<
    Transaction,
    'deleteText' | 'insertNodes' | 'joinNodes' | 'removeNodes' | 'schema'
  > & {
    readonly deleteExpandedTextRange: (
      anchor: Point,
      focus: Point,
      root?: string,
      unhang?: boolean
    ) => Point | null;
  };
  readonly params: TxOptions;
  pendingEmptyRepairForceSel?: Set<string>;
  reconfiguration?: readonly [unknown, unknown];
  recordedSteps: Step[];
  removedChildRootCandidates?: Set<string>;
  repairRequested?: boolean;
  replacementEnd?: number;
  replacing?: boolean;
  saveFlag?: boolean;
  sealed: boolean;
  stagedFields?: Map<object, unknown>;
  readonly txHandle: Transaction;
  txLookupCount?: number;
  txNodeIndex?: import('./node-index').TxNodeIndexMap;
  txTags?: Set<string>;
  valueReplaced?: boolean;
}

/** The ten operations shared by bare and extended transactions. */
export type TxCore = Pick<
  Transaction,
  | 'effects'
  | 'getField'
  | 'getValue'
  | 'pushStep'
  | 'setField'
  | 'setSelection'
  | 'setStoredMarks'
  | 'steps'
  | 'tags'
> & { readonly selection: () => Selection | null };
