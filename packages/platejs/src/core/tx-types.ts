import type { Command } from './command';
import type { ElementIdDraft } from './element-ids';
import type { CompiledPlugins } from './plugin-core';
import type { Reader } from './reader';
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

type Rec = Record<string, unknown>;
type ReadonlyRec = Readonly<Rec>;
type ExtraRec = { readonly [key: string]: unknown };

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

interface TxHistoryHelper extends ExtraRec {
  readonly isolate: () => void;
  readonly merge: () => void;
  readonly newBatch: () => void;
  readonly restore: (snapshot: unknown) => boolean;
  readonly skip: () => void;
  readonly withoutMerging: (fn: () => void) => void;
  readonly withoutSaving: (fn: () => void) => void;
}

/** Lean, bag-free transaction draft carrying core step ops, commands, effects, and state fields. */
export interface Transaction extends Reader {
  readonly children: (root?: string) => readonly Descendant[];
  readonly createRoot: (name: string, children?: readonly Descendant[]) => void;
  readonly deleteRecord: (collection: string, id: string) => void;
  readonly deleteRoot: (name: string) => void;
  readonly deleteText: (
    path: Path,
    offset: number,
    length: number,
    root?: string
  ) => void;
  readonly emit: <T>(effect: unknown, value: T) => void;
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
  readonly key: (node?: unknown) => string;
  readonly moveNode: (
    from: Path,
    to: Path,
    fromRoot?: string,
    toRoot?: string
  ) => void;
  readonly pushStep: (step: Step) => void;
  readonly removeNodes: (
    path: Path,
    index: number,
    count: number,
    root?: string
  ) => void;
  readonly run: <In, Out>(
    command: Command<In, Out>,
    ...input: [In] extends [void]
      ? []
      : undefined extends In
        ? [input?: In]
        : [input: In]
  ) => Out;
  readonly schema: CompiledSchema;
  readonly selection: () =>
    | (Selection & {
        readonly anchor?: Point;
        readonly focus?: Point;
        readonly root?: string;
      })
    | null;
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
  readonly splitLeaf: (path: Path, position: number, root?: string) => void;
  readonly splitNode: (
    path: Path,
    position: number,
    props?: ReadonlyRec,
    root?: string
  ) => void;
  readonly steps: readonly Step[];
  readonly tags: {
    readonly add: (tag: string) => void;
    readonly has?: (tag: string) => boolean;
  };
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
  readonly getNodeKey?: (node: object) => NodeKey;
  readonly hasNodeKey?: (node: object) => boolean;
  readonly ids?: ElementIdDraft;
  readonly isSuggesting?: () => boolean;
  readonly maxLength?: number;
  readonly onReplaceNode: StepNodeObserver;
  readonly plugins: CompiledPlugins;
  readonly schema: CompiledSchema;
  readonly session?: {
    readonly docVersion: number;
    readonly getLiveNodeByKey?: (key: NodeKey) => object | undefined;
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
    readonly active: Map<object, Set<unknown>>;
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
  >;
  readonly params: TxOptions;
  pendingEmptyRepairForceSel?: Set<string>;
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
  patchTxNodeIndex?: typeof import('./node-index').patchTxNodeIndex;
  txTags?: Set<string>;
  valueReplaced?: boolean;
  verbInterceptorDepth?: Map<(...args: any[]) => unknown, number>;
  verbInterceptors?: Map<
    (...args: any[]) => unknown,
    Array<(...args: any[]) => any>
  >;
}

/** Core transaction surface shared by raw and scoped transactions. */
export type TxCore = Pick<
  Transaction,
  | 'emit'
  | 'getField'
  | 'getValue'
  | 'pushStep'
  | 'selection'
  | 'setField'
  | 'setSelection'
  | 'setStoredMarks'
  | 'steps'
  | 'tags'
>;
