import type {
  Ancestor,
  Descendant,
  DescendantIn,
  Element,
  ElementIn,
  ElementOf,
  ElementOrTextIn,
  Location,
  Node,
  NodeEntry,
  NodeIn,
  NodeProps,
  Path,
  Point,
  Range,
  ReadAncestor,
  ReadDescendant,
  ReadElement,
  ReadNode,
  Span,
  Text,
} from '..';
import type {
  Anchor,
  AnchorOptions,
  AnchorValue,
  ReadonlyAnchor,
} from '../core/anchor';
import type { DocumentChange } from '../core/change/document-change';
import { defineCommand as defineEditorCommand } from '../core/command-definition';
import { dispatchCommand } from '../core/command-registry';
import { editorCommands } from '../core/editor-commands';
import { isEditorNodeSelectable } from '../core/editor-read-execution';
import {
  getEditorRuntime,
  getEditorRuntimeOwner,
  getEditorSchema,
} from '../core/editor-runtime';
import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import type { PluginCompartment } from '../core/plugin-compartment';
import { getPluginRegistry as getInternalPluginRegistry } from '../core/plugin-registry';
import {
  getCurrentSelection,
  getCurrentSelectionRoot,
  getEditorUpdateRoot,
  isInTransaction,
  replaceSnapshot,
  withEditorUpdateRoot,
  withEditorUpdateRootChildren,
} from '../core/public-state';
import type {
  EditorSchemaPluginProvider,
  SchemaDescendantInValue,
} from '../core/schema-source.internal';
import type { TxOnlyMethod } from '../core/tx-only';
import { addMark as executeAddMarkCommand } from '../editor/add-mark';
import { deleteBackward as executeDeleteBackwardCommand } from '../editor/delete-backward';
import { deleteForward as executeDeleteForwardCommand } from '../editor/delete-forward';
import { deleteSlice as executeDeleteSliceCommand } from '../editor/delete-slice';
import { insertBreak as executeInsertBreakCommand } from '../editor/insert-break';
import { insertSoftBreak as executeInsertSoftBreakCommand } from '../editor/insert-soft-break';
import { insertText as executeInsertTextCommand } from '../editor/insert-text';
import { isEditor as isEditorValue } from '../editor/is-editor';
import { removeMark as executeRemoveMarkCommand } from '../editor/remove-mark';
import { toggleMark as executeToggleMarkCommand } from '../editor/toggle-mark';
import { getLocationRoot } from '../internal/root-location';
import {
  liftNodes as executeLiftNodes,
  mergeNodes as executeMergeNodes,
  moveNodes as executeMoveNodes,
  replaceChildren as executeReplaceChildren,
  splitNodes as executeSplitNodes,
  unsetNodes as executeUnsetNodes,
  unwrapNodes as executeUnwrapNodes,
  wrapNodes as executeWrapNodes,
} from '../transforms-node';
import {
  deselect as executeDeselect,
  setPoint as executeSetPoint,
} from '../transforms-selection';
import { move as executeMoveCommand } from '../transforms-selection/move';
import { deleteText as executeDeleteText } from '../transforms-text/delete-text';
import type {
  LeafEdge,
  MaximizeMode,
  RangeMode,
  SelectionMode,
  TextDirection,
  TextUnit,
  TextUnitAdjustment,
} from '../types/types';
import type { EditorBranch, EditorBranchOptions } from './branch';
import type { EditorIndexReader } from './index-engine';
import type { EditorJsonValue } from './json';
import type { EditorLens } from './lens';
import type { NodeMatch, NodeTypeSelector } from './node';
import type {
  EditorSchemaDeclaration,
  EditorSchemaDelta,
  EditorSchemaElement,
  EditorSchemaIdentity,
  EditorSchemaProperty,
  EditorSchemaPropertyQuery,
  EditorSchemaSource,
  RecordPatchDeltaOfSpec,
  RecordPutInputOfSpec,
  RecordSetHandle,
  RecordValueOfSpec,
  SchemaElementConstructionPropertiesFor,
  SchemaElementFor,
  SchemaElementHandle,
  SchemaElementTypes,
  SchemaPropertyHandle,
  SchemaRecordScope,
  SchemaRecordSet,
  SchemaValueFromPlugins,
} from './schema';
import type {
  EditorSelection,
  GridCellSelection,
  NodeSelection,
  NodeSelectionMode,
  ResolvedGridSelection,
  Selection,
} from './selection';
import { SelectionApi } from './selection';
import type {
  BlockDuplicateOptions,
  NodeInsertNodesOptions,
  NodeLiftNodesOptions,
  NodeMergeNodesOptions,
  NodeMoveNodesOptions,
  NodeMutationMethods,
  NodeRemoveNodesOptions,
  NodeReplaceChildrenOptions,
  NodeSetNodesOptions,
  NodeSplitNodesOptions,
  NodeUnsetNodesOptions,
  NodeUnwrapNodesOptions,
  NodeWrapNodesOptions,
} from './transforms/node';
import type {
  SelectionCollapseOptions,
  SelectionMoveOptions,
  SelectionMutationMethods,
  SelectionSetPointOptions,
} from './transforms/selection';
import type {
  TextDeleteOptions,
  TextInsertFragmentOptions,
  TextInsertTextOptions,
  TextMutationMethods,
} from './transforms/text';

export type { Selection } from './selection';

/**
 * The `Editor` interface exposes the runtime API of an editor. Document
 * state is read through editor methods and mutated through `editor.update`.
 */
export type Value = readonly Element[];

/** Stored root child list returned by editor readers, where every element holds a required string `id`. */
export type ReadValue<V extends Value = Value> = ReadonlyArray<
  ReadElement<V[number]>
>;

type NodePropertyEntryIn<V extends Value> =
  NodeIn<V> extends infer TNode
    ? TNode extends Descendant
      ? {
          [TKey in Extract<keyof NodeProps<TNode>, string>]: Readonly<{
            key: TKey;
            value: NodeProps<TNode>[TKey];
          }>;
        }[Extract<keyof NodeProps<TNode>, string>]
      : never
    : never;

type NodePropertyKeyIn<V extends Value> = NodePropertyEntryIn<V>['key'];

type WithNodeKeyTarget<TOptions extends { at?: Location | NodeSelection }> =
  Omit<TOptions, 'at'> & {
    at?: ElementIdTarget | Location | NodeKey | NodeSelection;
  };

type NodePropertyPatch<TProps> = TProps extends unknown
  ? {
      [TKey in keyof TProps]?: TProps[TKey] | undefined;
    }
  : never;

type EditorNodeSetObject<V extends Value> = {
  <const TType extends NodeTypeSelector>(
    props: NodePropertyPatch<NodeProps<NodeForTypeSelector<TType>>>,
    options: WithNodeKeyTarget<
      NodeSetNodesOptions<NodeForTypeSelector<TType>, TType>
    > & { type: TType }
  ): void;
  <T extends Descendant>(
    props: NodePropertyPatch<NodeProps<NoInfer<T>>>,
    options: Omit<NodeSetNodesOptions<T>, 'at'> & { at: T }
  ): void;
  (
    props: [Value] extends [V]
      ? NodePropertyPatch<Omit<Element, 'children'>>
      : never,
    options?: WithNodeKeyTarget<NodeSetNodesOptions<Element>>
  ): void;
  (
    props: NodePropertyPatch<NodeProps<NodeIn<V>>>,
    options?: WithNodeKeyTarget<NodeSetNodesOptions<NodeIn<V>>>
  ): void;
};

type EditorBlockSetOptions<
  T extends Element,
  TType extends NodeTypeSelector | undefined = NodeTypeSelector | undefined,
> = {
  at?: NodeSelectionTarget;
  match?: NodeMatch<T>;
  mode?: MaximizeMode;
  type?: TType;
  voids?: boolean;
};

/**
 * Where `tx.blocks.insert` lands blocks: after a block, before one, or at an
 * exact path, one of the three. With none, the blocks land after the
 * selection's block, or at the end of the root without a selection.
 */
export type BlockInsertOptions<
  TAfter extends NodeSelectionTarget = NodeSelectionTarget,
> = (
  | {
      after?: TAfter;
      at?: never;
      before?: never;
      /**
       * Replace the empty editable text block the blocks land after, instead
       * of keeping it.
       */
      replaceEmpty?: boolean;
    }
  | { after?: never; at?: never; before: NodeTarget; replaceEmpty?: never }
  | {
      after?: never;
      /** Insert at this exact path, a slot among its parent's children. */
      at: Path;
      before?: never;
      replaceEmpty?: never;
    }
) & { select?: boolean; voids?: boolean };

export type EditorTransactionBlocksApi<V extends Value = Value> = {
  /**
   * Copy the target blocks, with the roots they own, and insert the copies
   * after the last of them. The copies pass through the `slice.export` read
   * over a block node selection of the blocks, then the `slice.landing` read
   * with intent `copy` and a `beside` target, so plugins shape what lands.
   * Changes nothing when a copy is not allowed at its place.
   */
  duplicate: {
    <const TType extends NodeTypeSelector>(
      options: Omit<
        BlockDuplicateOptions<NodeForTypeSelector<TType>, TType>,
        'at'
      > & {
        at?: NodeSelectionTarget;
        type: TType;
      }
    ): void;
    (
      options?: Omit<BlockDuplicateOptions<ElementOf<V[number]>>, 'at'> & {
        at?: NodeSelectionTarget;
      }
    ): void;
  };
  /**
   * Insert blocks where `options` places them and return the keys of the
   * top-level blocks that landed, in order. Each key resolves its block from
   * any root. The keys leave out a block the editor's length limit dropped. A
   * block that is live in another root lands under its source's key. Returns
   * `undefined` and changes nothing when the blocks do not fit the landing
   * parent's content, such as a parent at its child limit, when an `after` or
   * `before` target does not resolve, or when the length limit admits none of
   * them. An `at` path past its parent's last child, more than one placement,
   * or `replaceEmpty` beside `before` or `at` throws.
   */
  insert: <T extends ElementIn<V>>(
    nodes: T | readonly T[],
    options?: BlockInsertOptions
  ) => readonly [NodeKey, ...NodeKey[]] | undefined;
  /**
   * Reset blocks to the immediate parent or root schema default, keeping the
   * properties a type change preserves and removing the `unset` properties
   * that default does not set. Returns `false` and changes nothing when any
   * block has no default it can become: its parent or root declares no
   * element default, the default lacks a required property nothing supplies,
   * its type change leaves the block's content without one, or the default is
   * not allowed at the block's position.
   */
  reset: (options?: {
    at?: NodeSelectionTarget;
    unset?: string | readonly string[] | SchemaPropertyHandle;
  }) => boolean;
  /**
   * Set props on every target block, all or nothing. A function patch is
   * called once per block before any block changes. Returns `false` and
   * changes nothing when no block is targeted, a patch is not allowed at its
   * block's position, or every block already matches its patch.
   */
  set: (
    props:
      | NodePropertyPatch<NodeProps<ElementOf<V[number]>>>
      | ((
          node: Readonly<ElementOf<V[number]>>
        ) => NodePropertyPatch<NodeProps<ElementOf<V[number]>>>),
    options?: EditorBlockSetOptions<ElementOf<V[number]>>
  ) => boolean;
  /**
   * Set `props` on every target block, or, when any target already has them,
   * reset every target as `reset` does. With `wrap`, wrap the targets in a
   * `props` element or unwrap them from one. Returns `false` and changes
   * nothing when any target cannot take the change, and `false` when nothing
   * changed.
   */
  toggle: (
    props: NodePropertyPatch<NodeProps<ElementOf<V[number]>>> & {
      type: string;
    },
    options?: EditorBlockToggleOptions
  ) => boolean;
};

export type EditorNodeUnsetOptions<
  T extends Node,
  TType extends NodeTypeSelector | undefined = NodeTypeSelector | undefined,
> = {
  at?: NodeSelectionTarget;
  match?(node: T, path: Path): boolean;
  type?: TType;
  mode?: MaximizeMode;
  hanging?: boolean;
  split?: boolean;
  voids?: boolean;
};

type ValueDescendant<V extends Value> = [SchemaDescendantInValue<V>] extends [
  never,
]
  ? Extract<DescendantIn<V>, Descendant>
  : Extract<SchemaDescendantInValue<V>, Descendant>;

type ValueElement<V extends Value> = Extract<ValueDescendant<V>, Element>;

type ValueText<V extends Value> = Extract<ValueDescendant<V>, Text>;

type ValueTreeNode<_V extends Value> = Node;

type NodeForSelectorItem<TItem> =
  TItem extends SchemaElementHandle<infer TSchema, infer TElementType>
    ? TSchema extends EditorSchemaSource
      ? SchemaElementFor<
          TSchema,
          Extract<TElementType, SchemaElementTypes<TSchema>>
        >
      : never
    : TItem extends string
      ? string extends TItem
        ? Element
        : Element & { type: TItem }
      : never;

/** The element selected by a persisted type or raw schema element handle. */
export type NodeForTypeSelector<TType extends NodeTypeSelector> =
  TType extends ReadonlyArray<infer TItem>
    ? NodeForSelectorItem<TItem>
    : NodeForSelectorItem<TType>;

type NodeInsertSplitTarget<
  V extends Value,
  TType extends NodeTypeSelector | undefined,
> = undefined extends TType
  ? NodeIn<V>
  : NodeForTypeSelector<Extract<TType, NodeTypeSelector>>;

export type RootKey = string;

/** A named secondary root. Literal `main` is never a public root argument. */
export type NamedRootKey<TRoot extends RootKey = RootKey> = TRoot extends 'main'
  ? never
  : TRoot;

/** An element that owns a named root, at its place in the document. */
export type EditorRootOwner = Readonly<{
  path: Path;
  /** The owner's root, absent when the owner is on the page. */
  root?: NamedRootKey;
  /** The owner's `contentRoots` slot that names the root. */
  slot: string;
}>;

/** A named root with the elements that own it, as `read.roots()` lists it. */
export type EditorRootEntry = Readonly<{
  /** The elements that own the root, in reading order. */
  owners: readonly EditorRootOwner[];
  root: NamedRootKey;
  /**
   * The path of the page element that holds the root through its first
   * owners, or `null` when no chain of owners reaches the page.
   */
  top: Path | null;
}>;

/**
 * Keyed data a plugin keeps beside the document's children, by record set and
 * then by record id. Records have no position, so no read of `children` or
 * `roots` meets them, and a set never drops a record while people edit.
 */
export type EditorDocumentRecords = Readonly<
  Record<string, Readonly<Record<string, Readonly<Record<string, unknown>>>>>
>;

export type EditorDocumentRoots<TRoots> = object & {
  readonly [Symbol.iterator]?: never;
} & {
  readonly [K in keyof TRoots]: Value;
};

type EditorDocumentRootsShape<TRoots> = {
  readonly [K in keyof TRoots]: TRoots[K];
};

export type EditorDocumentValue<
  V extends Value = Value,
  TRoots extends EditorDocumentRoots<TRoots> = Readonly<Record<RootKey, V>>,
> = Readonly<{
  children: V;
  meta?: Readonly<Record<string, unknown>>;
  /** Omitted when no record set holds a record. */
  records?: EditorDocumentRecords;
  roots?: EditorDocumentRootsShape<TRoots>;
}>;

/** Schema-owned structural document content, excluding state-field metadata. */
export type EditorSchemaDocumentValue<
  V extends Value = Value,
  TRoots extends EditorDocumentRoots<TRoots> = Readonly<Record<RootKey, V>>,
> = Readonly<{
  children: V;
  roots?: EditorDocumentRootsShape<TRoots>;
}>;

export type InitialValue<
  V extends Value = Value,
  TRoots extends EditorDocumentRoots<TRoots> = Readonly<Record<RootKey, V>>,
> = V | EditorDocumentValue<V, TRoots> | PersistedDocument<V, TRoots>;

/**
 * An element's stored `id` as a target. An object is one only when `id` is
 * its one key, so a live element that carries an `id` stays a node.
 */
export type ElementIdTarget = Readonly<{ id: string }>;

/** An element found by its stored `id`, read from the state that found it. */
export type EditorElementEntry<TElement extends Element = Element> = Readonly<{
  key: NodeKey;
  node: TElement;
  path: Path;
  /** The element's named root, absent in the primary document. */
  root?: NamedRootKey;
}>;

/** A document location, node key or live node a text command lands at. */
export type TextTarget<N extends Descendant = Descendant> =
  | Location
  | N
  | NodeKey;

/** A document location, node key, live node or element id to resolve. */
export type NodeTarget<N extends Descendant = Descendant> =
  | TextTarget<N>
  | ([Extract<N, Element>] extends [never] ? never : ElementIdTarget);

export type EditorReplaceChildrenOptions = Omit<
  NodeReplaceChildrenOptions,
  'at'
> &
  (
    | {
        at: Path;
        /** Named root the path addresses. Omit for this editor's or view's root. */
        root?: NamedRootKey;
      }
    | { at: Exclude<NodeTarget<Element>, Path>; root?: never }
  );

/** Options for replacing exactly one node with zero or more nodes. */
export type EditorReplaceNodeOptions = {
  at: Descendant | ElementIdTarget | NodeKey | Path;
  select?: boolean;
};

type NodeSelectionTarget<TNode extends Descendant = Descendant> =
  | NodeSelection
  | NodeTarget<TNode>;

/**
 * Options whose `at` takes every node target: a location, a node key, a live
 * node or an element id, beside any other target the options already take.
 */
export type WithNodeTarget<
  TOptions,
  TNode extends Descendant = Descendant,
> = Omit<TOptions, 'at'> & {
  at?: NodeTarget<TNode> | TOptions['at' & keyof TOptions];
};

type WithTextTarget<
  TOptions extends { at?: Location },
  TNode extends Descendant = Descendant,
> = Omit<TOptions, 'at'> & {
  at?: TextTarget<TNode>;
};

type WithNodeTargetOrSpan<
  TOptions extends { at?: Location | NodeSelection | Span },
  TNode extends Descendant = Descendant,
> = Omit<TOptions, 'at'> & {
  at?: NodeSelectionTarget<TNode> | Span;
};

export type EditorNodesReadOptions<
  T extends Node,
  TType extends NodeTypeSelector | undefined = NodeTypeSelector | undefined,
> = WithNodeTargetOrSpan<EditorNodesOptions<T, TType>>;

type EditorBlocksReadOptions<
  T extends Node,
  TType extends NodeTypeSelector | undefined = NodeTypeSelector | undefined,
> = Omit<EditorNodesReadOptions<T, TType>, 'pass' | 'universal'> & {
  /**
   * `'full'` reads only the blocks whose whole content the target covers, at
   * every depth unless `mode` says otherwise. A path covers its block and
   * every block inside it. A range covers a block with content when it runs
   * from the block's start to its end, so one that ends at its start does
   * not. An empty block counts as covered when a range reaches its start, a
   * block that holds blocks is covered when each of them is, and a collapsed
   * range covers none. `mode` then picks among the covered blocks.
   */
  coverage?: 'full';
};

export type EditorNodeGetOptions<
  T extends Node,
  TType extends NodeTypeSelector | undefined = NodeTypeSelector | undefined,
> = {
  match?: NodeMatch<T>;
  type?: TType;
};

export type StateFieldHistoryPolicy = 'push' | 'skip';

/** Result of replaying one live-session history effect. */
export type EditorEffectHistoryReplayResult<TValue = unknown> =
  | Readonly<{ status: 'applied'; value: TValue }>
  | Readonly<{ reason: string; status: 'blocked' }>;

/** What History hands a session effect's replay beside the step's value. */
export type EditorEffectHistoryReplayContext<TValue = unknown> = Readonly<{
  /** The step's first write, until an undo of the step applies. */
  firstWrite: Promise<EditorEffectHistoryReplayResult<TValue>> | null;
}>;

/** Policy when a selective or peer undo targets an element whose parent was deleted. */
export type HistoryMissingParentPolicy = 'block' | 'skip';

/** Scope filter selecting matching entries in a single-editor or workspace history ledger. */
export type HistoryScopeFilter = Readonly<{
  authors?: readonly string[];
  ignoredOrigins?: readonly string[];
  origins?: readonly string[];
}>;

/** Options for scoped `editor.api.history.undo` / `redo` calls. */
export type HistoryReplayOptions = HistoryScopeFilter &
  Readonly<{
    onMissingParent?: HistoryMissingParentPolicy;
  }>;

/** Discriminated selector for one-shot `editor.api.history.revert`. */
export type HistoryRevertTarget =
  | Readonly<{ author: string; kind: 'author' }>
  | Readonly<{ kind: 'origin'; origin: string }>
  | Readonly<{ kind: 'stepIds'; stepIds: readonly string[] }>
  | Readonly<{ kind: 'txId'; txId: string }>;

/** Options for `editor.api.history.revert` and `WorkspaceUndoManager.revert`. */
export type HistoryRevertOptions = Readonly<{
  onMissingParent?: HistoryMissingParentPolicy;
  revertAuthor?: string;
  revertOrigin?: string;
}>;

/** Lightweight public summary of one recorded history batch. */
export type HistoryEntrySummary = Readonly<{
  author?: string;
  id: string;
  origin?: string;
  timestamp?: number;
  txId?: string;
}>;

/** Final outcome of a replay that waited on its effect owner or failed. */
export type HistorySettlement =
  | Readonly<{ status: 'applied'; truncated?: boolean }>
  | Readonly<{
      missingParents?: readonly string[];
      reason: string;
      status: 'blocked';
    }>
  | Readonly<{ status: 'failed' }>;

/** Outcome of an undo, redo, or revert that has finished. */
export type HistoryOutcome =
  | HistorySettlement
  | Readonly<{ status: 'busy' | 'empty' }>;

/**
 * Result of one undo or redo call. A document batch has already applied or
 * failed when the call returns; only a batch whose effect owner is still
 * working returns `pending`.
 */
export type HistoryResult =
  | HistoryOutcome
  | Readonly<{
      /** Resolves once the effect owner finishes. Never rejects. */
      settled: Promise<HistorySettlement>;
      status: 'pending';
    }>;

/** Options for one `editor.api.history.record` call. */
export type HistoryRecordOptions<TValue = unknown> = Readonly<{
  /**
   * The owner's first write of the step while it still runs, resolved to the
   * replay result. Until it settles, unless another replay waits on its owner,
   * the redo steps this record would clear stay in `read.history().redos`,
   * `hasRedo()` reads false, and redo replays nothing. Only a `blocked` answer takes the step back; `applied` or a
   * rejection keeps it.
   */
  firstWrite?: Promise<EditorEffectHistoryReplayResult<TValue>>;
}>;

/**
 * `recorded` when the step is on undo, or `blocked` with `read-only` for a
 * read-only view or the reason a guard refused the record's update.
 */
export type HistoryRecordResult =
  | Readonly<{ reason: string; status: 'blocked' }>
  | Readonly<{ status: 'recorded' }>;

export type HistoryApi = {
  /**
   * Record one session step, whose effect History replays through its owner,
   * in its own update. Throws inside an update, for an effect without a
   * replay owner, and for a first write that is not a promise.
   */
  record: <TValue>(
    effect: EditorEffectType<TValue, 'session'>,
    value: NoInfer<TValue>,
    options?: HistoryRecordOptions<NoInfer<TValue>>
  ) => HistoryRecordResult;
  /** Replay the current redo batch (or newest matching scoped batch) as one complete editor update. */
  redo: (options?: HistoryReplayOptions) => HistoryResult;
  /** Surgically revert all matching entries in one atomic commit without unwinding unrelated work. */
  revert: (
    target: HistoryRevertTarget,
    options?: HistoryRevertOptions
  ) => HistoryResult;
  /** Replay the current undo batch (or newest matching scoped batch) as one complete editor update. */
  undo: (options?: HistoryReplayOptions) => HistoryResult;
};

export type StateFieldInitial<TValue> = TValue | (() => TValue);

/** Versioned persistence for one live editor value. */
export type EditorValuePersistence<
  TValue = unknown,
  TEncoded extends EditorJsonValue = EditorJsonValue,
> = Readonly<{
  decode: (value: unknown) => TValue;
  encode: (value: TValue) => TEncoded;
  legacyDecoders?: Readonly<Record<number, (value: unknown) => TValue>>;
  /** Current positive integer envelope version. */
  version: number;
}>;

/** JSON envelope produced by versioned editor value persistence. */
export type SerializedEditorValue<
  TEncoded extends EditorJsonValue = EditorJsonValue,
> = Readonly<{
  value: TEncoded;
  version: number;
}>;

/** JSON envelope for one typed editor effect. */
export type SerializedEditorEffect<
  TEncoded extends EditorJsonValue = EditorJsonValue,
> = SerializedEditorValue<TEncoded> &
  Readonly<{
    key: string;
  }>;

/** JSON envelope for one installed editor selection kind. */
export type SerializedEditorSelection<
  TEncoded extends EditorJsonValue = EditorJsonValue,
> = SerializedEditorValue<TEncoded> &
  Readonly<{
    kind: string;
  }>;

/** Descriptor for a local editor state field stored in `meta` (when persisted) or memory. */
export type LocalStateFieldDescriptor<
  TValue = unknown,
  TEncoded extends EditorJsonValue = EditorJsonValue,
> = Readonly<{
  collab?: 'local';
  /** Suppresses transitions whose stored values are semantically equal. */
  compare?: (left: TValue, right: TValue) => boolean;
  history?: StateFieldHistoryPolicy;
  key: string;
  persist?: EditorValuePersistence<TValue, TEncoded>;
  reduce?: (value: TValue, effect: EditorEffect) => TValue;
}> &
  ([undefined] extends [TValue]
    ? Readonly<{ initial?: StateFieldInitial<TValue> }>
    : Readonly<{ initial: StateFieldInitial<TValue> }>);

/** Descriptor for a collaborative shared state field stored in `records['shared-state']`. */
export type SharedStateFieldDescriptor<
  TValue = unknown,
  TEncoded extends EditorJsonValue = EditorJsonValue,
> = Readonly<{
  collab: 'shared';
  /** Suppresses transitions whose stored values are semantically equal. */
  compare?: (left: TValue, right: TValue) => boolean;
  history?: StateFieldHistoryPolicy;
  key: string;
  persist: EditorValuePersistence<TValue, TEncoded>;
  reduce?: never;
}> &
  ([undefined] extends [TValue]
    ? Readonly<{ initial?: StateFieldInitial<TValue> }>
    : Readonly<{ initial: StateFieldInitial<TValue> }>);

/** Descriptor passed to `defineStateField` for a local or collaborative shared field. */
export type StateFieldDescriptor<
  TValue = unknown,
  TEncoded extends EditorJsonValue = EditorJsonValue,
> =
  | LocalStateFieldDescriptor<TValue, TEncoded>
  | SharedStateFieldDescriptor<TValue, TEncoded>;

export type StateFieldValueInput<TValue> =
  | TValue
  | ((previous: TValue) => TValue);

export type StateFieldTransition<TValue> = Readonly<{
  previousValue: TValue;
  value: TValue;
}>;

declare class PrivateStateFieldBrand<TValue> {
  protected get stateFieldValue(): (value: TValue) => TValue;
}

/** Opaque installable handle for one typed editor state field. */
export type EditorStateField<TValue = unknown> = PluginReference &
  Readonly<{
    key: string;
  }> &
  PrivateStateFieldBrand<TValue>;

/**
 * How History treats an effect: `push` and `skip` effects ride along with the
 * update that emits them, and `session` effects record through
 * `editor.api.history.record`.
 */
export type EditorEffectHistoryKind = StateFieldHistoryPolicy | 'session';

declare class PrivateEffectTypeBrand<
  TValue,
  THistory extends EditorEffectHistoryKind,
> {
  protected get effectHistory(): () => THistory;
  protected get effectValue(): (value: TValue) => TValue;
}

/**
 * Opaque handle for one typed editor effect.
 *
 * `THistory` says how History treats the effect: `session` effects record
 * through `editor.api.history.record`, and the others emit through
 * `tx.effects.emit`.
 */
export type EditorEffectType<
  TValue = any,
  THistory extends EditorEffectHistoryKind = EditorEffectHistoryKind,
> = Readonly<{
  key: string;
}> &
  PrivateEffectTypeBrand<TValue, THistory>;

export type EditorEffect<
  TValue = any,
  THistory extends EditorEffectHistoryKind = EditorEffectHistoryKind,
> = Readonly<{
  type: EditorEffectType<TValue, THistory>;
  value: TValue;
}>;

declare class PrivateUpdateAnnotationBrand<TValue> {
  protected get updateAnnotationValue(): (value: TValue) => TValue;
}

/** Opaque handle for one typed editor update annotation. */
export type EditorUpdateAnnotation<TValue = unknown> = Readonly<{
  key: string;
}> &
  PrivateUpdateAnnotationBrand<TValue>;

export type EditorTransactionEffectsApi = {
  all: () => readonly EditorEffect[];
  /**
   * Emit a `push` or `skip` effect in this update. A session effect records
   * through `editor.api.history.record`.
   */
  emit: <TValue>(
    type: EditorEffectType<TValue, StateFieldHistoryPolicy>,
    value: NoInfer<TValue>
  ) => void;
};

export type PluginMigrationContext = Readonly<{
  /** Immutable structural document before candidate configuration publication. */
  document: EditorSchemaDocumentValue;
  /** Candidate schema that validates the returned document. */
  next: EditorStateSchemaApi;
}>;

export type PluginReconfigureOptions = Readonly<{
  /**
   * Return the complete structural document to publish with the candidate.
   *
   * When schema identity stays equal, rebound validators check the current
   * document first, no-op publications and retained-dependency uninstalls skip
   * `migrate`, equal-schema `migrate` is refused in Suggesting mode, and
   * equal-schema migration commits are tagged `history-skip` so prior undo
   * entries map through the migration instead of pushing it onto undo. Omit
   * `migrate` only when the current document already validates under the
   * candidate schema. Live reconfiguration never fills schema defaults
   * implicitly.
   */
  migrate?: (context: PluginMigrationContext) => EditorSchemaDocumentValue;
}>;

export type EditorTransactionPluginsApi = {
  /** Whether the current editor has this plugin name or descriptor installed. */
  has: (plugin: PluginReference | string) => boolean;
  /** Replace one named plugin compartment when the surrounding update commits. */
  reconfigure: (
    compartment: PluginCompartment,
    input: PluginInput,
    options?: PluginReconfigureOptions
  ) => void;
};

export type EditorTransactionAnnotationsApi = {
  get: <TValue>(
    annotation: EditorUpdateAnnotation<TValue>
  ) => TValue | undefined;
  set: <TValue>(
    annotation: EditorUpdateAnnotation<TValue>,
    value: NoInfer<TValue>
  ) => void;
};

type BivariantMethod<TArgs extends readonly unknown[], TResult> = {
  bivarianceHack(...args: TArgs): TResult;
}['bivarianceHack'];

type BivariantFunction<TFn> = TFn extends (
  ...args: infer TArgs
) => infer TResult
  ? BivariantMethod<TArgs, TResult>
  : never;

declare const editorGenericMethod: unique symbol;

/**
 * Preserve a generic plugin method through editor projections.
 *
 * @internal
 */
export type EditorGenericMethod<TMethod extends (...args: never[]) => unknown> =
  undefined extends ReturnType<TMethod>
    ? TMethod & Readonly<{ [editorGenericMethod]: true }>
    : never;

export type EditorStateValueApi<V extends Value = Value> =
  () => EditorDocumentValue<ReadValue<V>>;

/** Canonical selection or document-edge keyword accepted in persisted documents and editor options. */
export type PersistedSelection<
  TSelection extends EditorSelection = EditorSelection,
> = Selection<TSelection> | 'end' | 'start';

/** Application persistence envelope for one complete external document. */
export type PersistedDocument<
  V extends Value = Value,
  TRoots extends EditorDocumentRoots<TRoots> = Readonly<Record<RootKey, V>>,
> = Readonly<{
  document: EditorDocumentValue<V, TRoots>;
  schema: EditorSchemaIdentity;
  selection?: PersistedSelection;
}>;

/** Options for `tx.value.replace(...)` controlling how document records reconcile with the incoming snapshot. */
export type ValueReplaceOptions = Readonly<{
  /**
   * How document records are reconciled during replacement.
   * `'merge'` (default) adds records from `input` without removing existing records.
   * `'replace'` replaces all non-retained record sets to match `input` exactly and
   * throws when bound to a shared room.
   */
  records?: 'merge' | 'replace';
}>;

export type EditorTransactionValueApi<V extends Value = Value> =
  EditorStateValueApi<V> & {
    /**
     * Load a complete document and its metadata, resetting local history.
     * A root-bound view instead authors a replacement of its own root;
     * load document metadata through the complete editor.
     */
    replace: (input: SnapshotInput<V>, options?: ValueReplaceOptions) => void;
  };

export type EditorUpdateValueApi<V extends Value = Value> =
  EditorStateValueApi<V> & {
    /**
     * Repair every document root with the installed corrections.
     *
     * This maintenance task starts its own history-skipped update and
     * cannot run inside another update.
     */
    repair: () => void;
    /**
     * Load a complete document and its metadata, resetting local history.
     * A root-bound view instead authors a replacement of its own root;
     * load document metadata through the complete editor.
     */
    replace: (input: SnapshotInput<V>, options?: ValueReplaceOptions) => void;
  };

export type EditorSelectionSetNodesOptions = Readonly<
  {
    /** `object` picks one object itself; defaults to `block`. */
    mode?: NodeSelectionMode;
  } & (
    | { anchor?: never; focus?: never }
    | {
        /** First exact selected node in the user's selection direction. */
        anchor: Descendant | NodeKey | Path;
        /** Active exact selected node in the user's selection direction. */
        focus: Descendant | NodeKey | Path;
      }
  )
>;

export type EditorSelectionBlockOptions = {
  /** The range the query tests in place of the selection. */
  at?: TextTarget | null;
  match?: NodeMatch<Element>;
  type?: NodeTypeSelector;
};

export type EditorStateSelectionApi<
  TSelection extends EditorSelection = EditorSelection,
  V extends Value = Value,
> = (() => Range | null) & {
  contains: (target: NodeTarget) => boolean;
  /** Resolve the span-closed 2D cell footprint of the active (or supplied) `GridCellSelection`. */
  grid: (selection?: GridCellSelection) => ResolvedGridSelection | null;
  intersects: (target: NodeTarget) => boolean;
  isAcrossBlocks: (options?: EditorSelectionBlockOptions) => boolean;
  isAtBlockEnd: (options?: EditorSelectionBlockOptions) => boolean;
  isAtBlockStart: (options?: EditorSelectionBlockOptions) => boolean;
  /** Whether the active representative range is collapsed. */
  isCollapsed: () => boolean;
  /** Whether the active representative range is expanded. */
  isExpanded: () => boolean;
  isValid: (value: unknown) => value is Selection<TSelection>;
  isWithinBlock: (options?: EditorSelectionBlockOptions) => boolean;
  /** How the current node selection was made, or `null` without one. */
  nodeMode: () => NodeSelectionMode | null;
  /** Exact live entries in the current node or grid selection. */
  nodes: () => ReadonlyArray<NodeEntry<ReadDescendant<ValueDescendant<V>>>>;
  ranges: () => readonly Range[];
  /** Return the complete semantic selection (`TextSelection`, `NodeSelection`, `MultiRangeSelection`, `GridCellSelection`, or `null`), preserving root metadata. */
  value: () => Selection<TSelection>;
};

export type EditorStateViewApi = {
  isComposing: () => boolean;
  isFocused: () => boolean;
  isReadOnly: () => boolean;
  /**
   * Whether this view's editor root is in Viewing, set through
   * `setEditorViewing` or by a lock on the outermost view. A nested view's own
   * lock makes it read-only without putting its editor root in Viewing. An
   * editor that no editor root shows, such as the one `createEditor` returns,
   * is in Viewing exactly while it is locked.
   */
  isViewing: () => boolean;
  /** Named view root, or `undefined` for the primary document. */
  root: () => NamedRootKey | undefined;
};

/** Where the node that holds one value of a `unique` property sits. */
export type EditorUniqueHolder = Readonly<{
  key: NodeKey;
  path: Path;
  root: RootKey;
}>;

export type EditorStateUniqueApi = Readonly<{
  /**
   * Find the node that holds `value` of the `unique` property `property` in
   * the current state, without a scan. An update's draft, a command frame and
   * a child transaction each answer from their own document. When such a state
   * gave the value to a second node, it reads the node that held the value in
   * the state around it, the stored document for an update, while that node
   * still holds it. In an editor whose elements store ids, `holder('id', …)`
   * throws: `nodes.byId` finds an element by its id.
   */
  holder: (property: string, value: unknown) => EditorUniqueHolder | null;
}>;

export type EditorFragmentReadOptions = {
  at?: Range;
  unwrap?: readonly string[];
};

export type EditorStateFragmentApi<V extends Value = Value> = (
  options?: EditorFragmentReadOptions
) => ReadonlyArray<ReadDescendant<DescendantIn<V>>>;

export type EditorSliceReadOptions = Readonly<{
  at?: GridCellSelection | NodeSelection | Range;
}>;

export type EditorStateSliceApi<V extends Value = Value> = {
  /** Read the selection slice and apply every external export projection. */
  export: (options?: EditorSliceReadOptions) => ContentSlice<V>;
  /** Build an atomic replacement transaction without publishing it. */
  fit: (
    slice: ContentSlice,
    options?: WithTextTarget<TextInsertFragmentOptions, DescendantIn<V>>
  ) => false | TransactionSpec;
  /** Fit immutable slice content against one detached parent without publishing. */
  fitContent: <TRoot extends RootKey>(
    slice: ContentSlice,
    options: Readonly<{
      parent: Element;
      /** Named secondary-root context. Omit for the primary root. */
      root?: NamedRootKey<TRoot>;
    }>
  ) => ReadonlyArray<DescendantIn<V>> | null;
  /** Read one immutable slice with structural openness preserved. */
  get: (options?: EditorSliceReadOptions) => ContentSlice<V>;
};

type EditorSelectionLocation =
  | Path
  | Point
  | (Range & Readonly<{ kind?: never }>);

/** What a selection write takes: a selection, or a path, point or range to select. */
export type EditorSelectionTarget<
  TSelection extends EditorSelection = EditorSelection,
> = TSelection | EditorSelectionLocation;

export type EditorTransactionSelectionApi<
  TSelection extends EditorSelection = EditorSelection,
  V extends Value = Value,
> = EditorStateSelectionApi<TSelection, V> & {
  collapse: (options?: SelectionCollapseOptions) => void;
  move: (options?: SelectionMoveOptions) => void;
  set: BivariantMethod<
    [target: EditorSelectionTarget<TSelection> | null],
    void
  >;
  /** Select exact live nodes. An empty collection clears the selection. */
  setNodes: (
    targets: ReadonlyArray<Descendant | NodeKey | Path>,
    options?: EditorSelectionSetNodesOptions
  ) => void;
  setPoint: (props: Partial<Point>, options?: SelectionSetPointOptions) => void;
};

/** A mapped location whose lifetime is limited to one transaction callback. */
export type EditorTransactionAnchor<TValue extends AnchorValue> = Readonly<{
  resolve: () => TValue | null;
}>;

export type EditorTransactionAnchorApi = <
  TValue extends AnchorValue,
  const TRoot extends RootKey,
>(
  value: TValue,
  options: AnchorOptions<TValue, TRoot>
) => EditorTransactionAnchor<TValue>;

export type EditorStateMarksApi<V extends Value = Value> =
  () => EditorMarks<V> | null;

export type EditorToggleMarkOptions = {
  /** Collapse the resulting selection in the same command commit. */
  collapse?: boolean | SelectionCollapseOptions;
};

export type EditorBlockToggleOptions = {
  at?: NodeSelectionTarget;
  voids?: boolean;
  wrap?: boolean;
};

export type EditorToggleBlockOptions = EditorBlockToggleOptions & {
  /** Collapse the resulting selection in the same command commit. */
  collapse?: boolean | SelectionCollapseOptions;
};

export type EditorTransactionMarksApi<V extends Value = Value> =
  EditorStateMarksApi<V> & {
    add: (key: string, value: unknown) => void;
    remove: (key: string) => void;
    set: (marks: EditorMarks<V> | null) => void;
    toggle: (key: string, value?: unknown) => void;
  };

export type EditorCanonicalUpdateTag =
  | 'history-isolate'
  | 'history-push'
  | 'history-merge'
  | 'history-skip'
  | 'historic'
  | 'paste'
  | 'collaboration'
  | 'collaboration-snapshot'
  | 'sync-admit'
  | 'skip-collab'
  | 'skip-dom-selection'
  | 'skip-scroll-into-view'
  | 'skip-selection-focus'
  | 'native-text-input'
  | 'semantic-command'
  | 'focus'
  | 'composition-start'
  | 'composition-end';

export type EditorUpdateTag = EditorCanonicalUpdateTag | (string & {});

export type EditorUpdateTagInput = EditorUpdateTag | readonly EditorUpdateTag[];

/** Semantic policy applied to one editor update. */
export type EditorUpdatePolicy = Readonly<{
  /** Optional author attribution carried on the commit and recorded into history. */
  author?: string;
  /** History behavior. Requires an installed History plugin. */
  history?: 'isolate' | 'merge' | 'new-batch' | 'skip';
  /** Optional origin label for undo scoping, trigger loop fencing, and replay. */
  origin?: string;
  /** Tags applied in input order before the semantic history mode. */
  tags?: EditorUpdateTagInput;
}>;

export type EditorTransactionChangesApi = {
  /** Apply one canonical document change to the active transaction draft. */
  apply: (change: DocumentChange) => void;
};

export type EditorTransactionRootsApi<V extends Value = Value> =
  (() => readonly EditorRootEntry[]) & {
    create: <TRoot extends RootKey>(
      root: NamedRootKey<TRoot>,
      children: V
    ) => void;
    delete: <TRoot extends RootKey>(root: NamedRootKey<TRoot>) => void;
    /**
     * Give the element at `at` its own root named `root` from the root its
     * `slot` shows. When another surviving element still holds the old root,
     * exclusive content roots inside it get copies of their own, shared ones
     * stay linked, and a caret shown through this element's slot moves into the
     * copy at the same path and offset. When no other surviving element holds
     * the old root, the root moves to `root` without renewing unique ids and its
     * caret follows. Throws without changing the document if `root` is invalid
     * or already exists, `at` is not an element, or `slot` holds no declared
     * content root.
     */
    fork: <TRoot extends RootKey>(
      root: NamedRootKey<TRoot>,
      options: Readonly<{ at: NodeTarget; slot: string }>
    ) => void;
    replace: <TRoot extends RootKey>(
      root: NamedRootKey<TRoot>,
      children: V
    ) => void;
  };

/** Field-level delta applied to a mutable record via `tx.records.patch`. */
export type RecordPatchDelta = Readonly<{
  add?: Readonly<Record<string, readonly unknown[]>>;
  remove?: Readonly<Record<string, readonly unknown[]>>;
  set?: Readonly<Record<string, unknown>>;
  unset?: readonly string[];
}>;

/** Read keyed records from a document or session record set. */
export type EditorStateRecordsApi = {
  /** Number of records currently stored in `set`. */
  count: (set: string | RecordSetHandle) => number;
  /** Every `[id, record]` pair in `set`, in id order. */
  entries: {
    <TSpec extends SchemaRecordSet>(
      set: RecordSetHandle<string, TSpec>
    ): ReadonlyArray<readonly [string, RecordValueOfSpec<TSpec>]>;
    (
      set: string
    ): ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>]>;
  };
  /** Read one record by `id`, or `undefined` when absent. */
  get: {
    <TSpec extends SchemaRecordSet>(
      set: RecordSetHandle<string, TSpec>,
      id: string
    ): RecordValueOfSpec<TSpec> | undefined;
    (set: string, id: string): Readonly<Record<string, unknown>> | undefined;
  };
  /** Whether `id` currently exists in `set`. */
  has: (set: string | RecordSetHandle, id: string) => boolean;
  /** Every record id in `set`, in id order. */
  ids: (set: string | RecordSetHandle) => readonly string[];
  /**
   * Every `[id, record]` pair in `set`, ordered by its declared `orderField`
   * using UTF-16 code-unit order and tie-broken by `id` (records missing the
   * order key sort last).
   */
  ordered: {
    <TSpec extends SchemaRecordSet>(
      set: RecordSetHandle<string, TSpec>
    ): ReadonlyArray<readonly [string, RecordValueOfSpec<TSpec>]>;
    (
      set: string
    ): ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>]>;
  };
};

/** Write keyed records into a record set a plugin declares. */
export type EditorUpdateRecordsApi = {
  /** Drop `id` from `set`; a set without `id` stays as it is. */
  drop: (set: string | RecordSetHandle, id: string) => void;
  /**
   * Apply a field-level delta (`set`, `unset`, `add`, `remove`) to an existing
   * record in a `mutable: true` record set. Throws if `set` is not mutable or
   * `id` does not exist.
   */
  patch: {
    <TSpec extends SchemaRecordSet>(
      set: RecordSetHandle<string, TSpec>,
      id: string,
      delta: RecordPatchDeltaOfSpec<TSpec>
    ): void;
    (set: string, id: string, delta: RecordPatchDelta): void;
  };
  /**
   * Put `record` under `id` in `set`. Immutable sets refuse overwriting an id
   * that holds other content; mutable sets replace the record and materialize
   * declared field defaults and generators.
   */
  put: {
    <TSpec extends SchemaRecordSet>(
      set: RecordSetHandle<string, TSpec>,
      id: string,
      record: RecordPutInputOfSpec<TSpec>
    ): void;
    (set: string, id: string, record: Readonly<Record<string, unknown>>): void;
  };
};

/** Read and write keyed records inside an active transaction. */
export type EditorTransactionRecordsApi = EditorStateRecordsApi &
  EditorUpdateRecordsApi;

/** Inspect and extend the final tag set of the active update. */
export type EditorTransactionTagsApi = {
  add: (tag: EditorUpdateTag) => void;
  has: (tag: EditorUpdateTag) => boolean;
};

export type EditorStateNodesApi<V extends Value = Value> = {
  above: {
    <TGuard extends Ancestor>(
      options: WithNodeTarget<EditorAboveOptions<Ancestor, undefined>> & {
        match: (node: Ancestor, path: Path) => node is TGuard;
      }
    ): NodeEntry<ReadAncestor<TGuard>> | undefined;
    <const TType extends NodeTypeSelector>(
      options: WithNodeTarget<
        EditorAboveOptions<NodeForTypeSelector<TType>, TType>
      > & { type: TType }
    ): NodeEntry<ReadElement<NodeForTypeSelector<TType>>> | undefined;
    (
      options?: WithNodeTarget<EditorAboveOptions<Ancestor>>
    ): NodeEntry<ReadAncestor> | undefined;
  };
  block: {
    <TGuard extends ValueElement<V>>(
      options: WithNodeTarget<
        EditorBlockOptions<ValueElement<V>, undefined>
      > & {
        match: (node: ValueElement<V>, path: Path) => node is TGuard;
      }
    ): NodeEntry<ReadElement<TGuard>> | undefined;
    <const TType extends NodeTypeSelector>(
      options: WithNodeTarget<
        EditorBlockOptions<NodeForTypeSelector<TType>, TType>
      > & { type: TType }
    ): NodeEntry<ReadElement<NodeForTypeSelector<TType>>> | undefined;
    (
      options?: WithNodeTarget<EditorBlockOptions<ValueElement<V>>>
    ): NodeEntry<ReadElement<ValueElement<V>>> | undefined;
  };
  /** Read every schema block relevant to the target or active selection. */
  blocks: {
    <TGuard extends ValueElement<V>>(
      options: EditorBlocksReadOptions<ValueElement<V>, undefined> & {
        match: (node: ValueElement<V>, path: Path) => node is TGuard;
      }
    ): ReadonlyArray<NodeEntry<ReadElement<TGuard>>>;
    <const TType extends NodeTypeSelector>(
      options: EditorBlocksReadOptions<NodeForTypeSelector<TType>, TType> & {
        type: TType;
      }
    ): ReadonlyArray<NodeEntry<ReadElement<NodeForTypeSelector<TType>>>>;
    (
      options?: EditorBlocksReadOptions<ValueElement<V>>
    ): ReadonlyArray<NodeEntry<ReadElement<ValueElement<V>>>>;
  };
  /**
   * Find the element whose stored `id` is `id` in the current state, with its
   * key, node, path and named root. An update's draft, a command frame, a child
   * transaction, a document view and a preview each answer from their own
   * document, except that a view read while a command runs answers from the
   * command's state. A view bound to a named root finds only elements of that
   * root.
   */
  byId: (id: string) => EditorElementEntry<ReadElement<ValueElement<V>>> | null;
  children: (
    at?: NodeTarget
  ) => ReadonlyArray<ReadDescendant<ValueDescendant<V>>>;
  elementReadOnly: (
    options?: WithNodeTarget<EditorElementReadOnlyOptions>
  ) => NodeEntry<ReadElement> | undefined;
  first: (at: NodeTarget) => NodeEntry<ReadNode> | undefined;
  get: {
    <TGuard extends ValueTreeNode<V>>(
      at: NodeTarget,
      options: EditorNodeGetOptions<ValueTreeNode<V>, undefined> & {
        match: (node: ValueTreeNode<V>, path: Path) => node is TGuard;
      }
    ): NodeEntry<ReadNode<TGuard>> | undefined;
    <const TType extends NodeTypeSelector>(
      at: NodeTarget,
      options: EditorNodeGetOptions<NodeForTypeSelector<TType>, TType> & {
        type: TType;
      }
    ): NodeEntry<ReadElement<NodeForTypeSelector<TType>>> | undefined;
    <TNode extends Descendant>(
      at: TNode
    ): NodeEntry<ReadNode<TNode>> | undefined;
    (
      at: ElementIdTarget | Location | NodeKey,
      options?: EditorNodeGetOptions<ValueTreeNode<V>>
    ): NodeEntry<ReadNode> | undefined;
  };
  /**
   * Whether a node is content. A capability that keeps non-content nodes in
   * the document, such as struck suggestions, answers false for them, so code
   * that derives a value from children or the document can skip them while
   * keeping each child's real path. Without one, every node is content.
   */
  isContent: (node: Node) => boolean;
  isSelectable: (element: Node) => boolean;
  isEmpty: (element: Element) => boolean;
  last: (
    at: NodeTarget,
    options?: EditorLastOptions
  ) => NodeEntry<ReadNode> | undefined;
  leaf: (
    at: NodeTarget<Text>,
    options?: EditorLeafOptions
  ) => NodeEntry<ValueText<V>> | undefined;
  levels: {
    <TGuard extends ValueTreeNode<V>>(
      options: WithNodeTarget<
        EditorLevelsOptions<ValueTreeNode<V>, undefined>
      > & {
        match: (node: ValueTreeNode<V>, path: Path) => node is TGuard;
      }
    ): Generator<NodeEntry<ReadNode<TGuard>>, void, undefined>;
    <const TType extends NodeTypeSelector>(
      options: WithNodeTarget<
        EditorLevelsOptions<NodeForTypeSelector<TType>, TType>
      > & { type: TType }
    ): Generator<
      NodeEntry<ReadElement<NodeForTypeSelector<TType>>>,
      void,
      undefined
    >;
    (
      options?: WithNodeTarget<EditorLevelsOptions<ValueTreeNode<V>>>
    ): Generator<NodeEntry<ReadNode>, void, undefined>;
  };
  /**
   * Resolve a path in this editor/view root. A `NodeKey` owned by another root
   * returns `undefined`; create that root's view because `Path` has no root.
   */
  path: (at: NodeTarget, options?: EditorPathOptions) => Path | undefined;
  entries: {
    <TGuard extends ValueTreeNode<V>>(
      options: EditorNodesReadOptions<ValueTreeNode<V>, undefined> & {
        match: (node: ValueTreeNode<V>, path: Path) => node is TGuard;
      }
    ): Generator<NodeEntry<ReadNode<TGuard>>, void, undefined>;
    <const TType extends NodeTypeSelector>(
      options: EditorNodesReadOptions<NodeForTypeSelector<TType>, TType> & {
        type: TType;
      }
    ): Generator<
      NodeEntry<ReadElement<NodeForTypeSelector<TType>>>,
      void,
      undefined
    >;
    (
      options?: EditorNodesReadOptions<ValueTreeNode<V>>
    ): Generator<NodeEntry<ReadNode>, void, undefined>;
  };
  find: {
    <TGuard extends ValueTreeNode<V>>(
      options: EditorNodesReadOptions<ValueTreeNode<V>> & {
        match: (node: ValueTreeNode<V>, path: Path) => node is TGuard;
        type?: undefined;
      }
    ): NodeEntry<ReadNode<TGuard>> | undefined;
    <const TType extends NodeTypeSelector>(
      options: EditorNodesReadOptions<NodeForTypeSelector<TType>, TType> & {
        type: TType;
      }
    ): NodeEntry<ReadElement<NodeForTypeSelector<TType>>> | undefined;
    (
      options?: EditorNodesReadOptions<ValueTreeNode<V>>
    ): NodeEntry<ReadNode> | undefined;
  };
  some: {
    <const TType extends NodeTypeSelector>(
      options: EditorNodesReadOptions<NodeForTypeSelector<TType>, TType> & {
        type: TType;
      }
    ): boolean;
    (options?: EditorNodesReadOptions<ValueTreeNode<V>>): boolean;
  };
  toArray: {
    <TGuard extends ValueTreeNode<V>>(
      options: EditorNodesReadOptions<ValueTreeNode<V>, undefined> & {
        match: (node: ValueTreeNode<V>, path: Path) => node is TGuard;
      }
    ): ReadonlyArray<NodeEntry<ReadNode<TGuard>>>;
    <const TType extends NodeTypeSelector>(
      options: EditorNodesReadOptions<NodeForTypeSelector<TType>, TType> & {
        type: TType;
      }
    ): ReadonlyArray<NodeEntry<ReadElement<NodeForTypeSelector<TType>>>>;
    (
      options?: EditorNodesReadOptions<ValueTreeNode<V>>
    ): ReadonlyArray<NodeEntry<ReadNode>>;
  };
  next: {
    <TGuard extends ValueDescendant<V>>(
      options: WithNodeTarget<EditorNextOptions<ValueDescendant<V>>> & {
        match: (node: ValueDescendant<V>, path: Path) => node is TGuard;
      }
    ): NodeEntry<ReadDescendant<TGuard>> | undefined;
    <const TType extends NodeTypeSelector>(
      options: WithNodeTarget<
        EditorNextOptions<NodeForTypeSelector<TType>, TType>
      > & { type: TType }
    ): NodeEntry<ReadElement<NodeForTypeSelector<TType>>> | undefined;
    (
      options?: WithNodeTarget<EditorNextOptions<ValueDescendant<V>>>
    ): NodeEntry<ReadDescendant<ValueDescendant<V>>> | undefined;
  };
  parent: {
    <TGuard extends Ancestor>(
      at: NodeTarget,
      options: EditorParentOptions<Ancestor, undefined> & {
        match: (node: Ancestor, path: Path) => node is TGuard;
      }
    ): NodeEntry<ReadAncestor<TGuard>> | undefined;
    <const TType extends NodeTypeSelector>(
      at: NodeTarget,
      options: EditorParentOptions<NodeForTypeSelector<TType>, TType> & {
        type: TType;
      }
    ): NodeEntry<ReadElement<NodeForTypeSelector<TType>>> | undefined;
    (
      at: NodeTarget,
      options?: EditorParentOptions
    ): NodeEntry<ReadAncestor> | undefined;
  };
  previous: {
    <TGuard extends ValueTreeNode<V>>(
      options: WithNodeTarget<
        EditorPreviousOptions<ValueTreeNode<V>, undefined>
      > & {
        match: (node: ValueTreeNode<V>, path: Path) => node is TGuard;
      }
    ): NodeEntry<ReadNode<TGuard>> | undefined;
    <const TType extends NodeTypeSelector>(
      options: WithNodeTarget<
        EditorPreviousOptions<NodeForTypeSelector<TType>, TType>
      > & { type: TType }
    ): NodeEntry<ReadElement<NodeForTypeSelector<TType>>> | undefined;
    (
      options?: WithNodeTarget<EditorPreviousOptions<ValueTreeNode<V>>>
    ): NodeEntry<ReadNode> | undefined;
  };
  /**
   * Deterministic fingerprint of the stored element with `id` and every
   * content root reachable from its `childRoots`, or `null` if missing or
   * outside a named-root view. Always hashes stored state even on preview
   * views and before/after unrecorded writes inside a transaction.
   */
  revision: (id: string) => string | null;
  void: (
    options?: WithNodeTarget<EditorVoidOptions>
  ) => NodeEntry<ReadElement> | undefined;
};

export type EditorTransactionNodesApi<V extends Value = Value> =
  EditorStateNodesApi<V> & {
    insert: {
      <
        T extends ElementOrTextIn<V>,
        const TType extends NodeTypeSelector | undefined,
      >(
        nodes: T | readonly T[],
        options: WithNodeTarget<
          NodeInsertNodesOptions<NodeInsertSplitTarget<V, TType>, TType>
        > & {
          split: NodeInsertNodesOptions<
            NodeInsertSplitTarget<V, TType>,
            TType
          >['split'] & { type: TType };
        }
      ): void;
      <T extends ElementOrTextIn<V>>(
        nodes: T | readonly T[],
        options?: WithNodeTarget<NodeInsertNodesOptions<NodeIn<V>>>
      ): void;
    };
    lift: {
      <const TType extends NodeTypeSelector>(options: {
        at?: NodeSelectionTarget;
        match?: NodeMatch<NodeForTypeSelector<TType>>;
        mode?: MaximizeMode;
        type: TType;
        voids?: boolean;
      }): void;
      (options?: {
        at?: NodeSelectionTarget;
        match?: NodeMatch<NodeIn<V>>;
        mode?: MaximizeMode;
        type?: NodeTypeSelector;
        voids?: boolean;
      }): void;
    };
    merge: {
      <const TType extends NodeTypeSelector>(options: {
        at?: NodeSelectionTarget;
        match?: NodeMatch<NodeForTypeSelector<TType>>;
        mode?: RangeMode;
        hanging?: boolean;
        type: TType;
        voids?: boolean;
      }): void;
      (options?: {
        at?: NodeSelectionTarget;
        match?: NodeMatch<NodeIn<V>>;
        mode?: RangeMode;
        hanging?: boolean;
        type?: NodeTypeSelector;
        voids?: boolean;
      }): void;
    };
    move: {
      <const TType extends NodeTypeSelector>(options: {
        at?: NodeSelectionTarget;
        match?: NodeMatch<NodeForTypeSelector<TType>>;
        mode?: MaximizeMode;
        to: Path;
        type: TType;
        voids?: boolean;
      }): void;
      (options: {
        at?: NodeSelectionTarget;
        match?: NodeMatch<NodeIn<V>>;
        mode?: MaximizeMode;
        to: Path;
        type?: NodeTypeSelector;
        voids?: boolean;
      }): void;
    };
    remove: {
      <const TType extends NodeTypeSelector>(options: {
        at?: NodeSelectionTarget;
        match?: NodeMatch<NodeForTypeSelector<TType>>;
        mode?: MaximizeMode;
        hanging?: boolean;
        type: TType;
        voids?: boolean;
      }): void;
      (options?: {
        at?: NodeSelectionTarget;
        match?: NodeMatch<NodeIn<V>>;
        mode?: MaximizeMode;
        hanging?: boolean;
        type?: NodeTypeSelector;
        voids?: boolean;
      }): void;
    };
    replace: <T extends ElementOrTextIn<V>>(
      nodes: T | readonly T[],
      options: EditorReplaceNodeOptions
    ) => boolean;
    replaceChildren: (
      children: ReadonlyArray<ElementOrTextIn<V>>,
      options: EditorReplaceChildrenOptions
    ) => void;
    set: EditorNodeSetObject<V>;
    split: {
      <const TType extends NodeTypeSelector>(options: {
        at?: NodeTarget;
        match?: NodeMatch<NodeForTypeSelector<TType>>;
        mode?: RangeMode;
        always?: boolean;
        height?: number;
        position?: number;
        type: TType;
        voids?: boolean;
      }): void;
      (options?: {
        at?: NodeTarget;
        match?: NodeMatch<NodeIn<V>>;
        mode?: RangeMode;
        always?: boolean;
        height?: number;
        position?: number;
        type?: NodeTypeSelector;
        voids?: boolean;
      }): void;
    };
    unset: {
      <
        const TKey extends NodePropertyKeyIn<V>,
        const TType extends NodeTypeSelector,
      >(
        props: TKey | readonly TKey[],
        options: EditorNodeUnsetOptions<NodeForTypeSelector<TType>, TType> & {
          type: TType;
        }
      ): void;
      <const TKey extends NodePropertyKeyIn<V>>(
        props: TKey | readonly TKey[],
        options?: EditorNodeUnsetOptions<NodeIn<V>>
      ): void;
      <const TType extends NodeTypeSelector>(
        property: SchemaPropertyHandle<string>,
        options: EditorNodeUnsetOptions<NodeForTypeSelector<TType>, TType> & {
          type: TType;
        }
      ): void;
      (
        property: SchemaPropertyHandle<string>,
        options?: EditorNodeUnsetOptions<NodeIn<V>>
      ): void;
      <TKey extends string, const TType extends NodeTypeSelector>(
        property: string extends TKey ? TKey | readonly TKey[] : never,
        options: EditorNodeUnsetOptions<NodeForTypeSelector<TType>, TType> & {
          type: TType;
        }
      ): void;
      <TKey extends string>(
        property: string extends TKey ? TKey | readonly TKey[] : never,
        options?: EditorNodeUnsetOptions<NodeIn<V>>
      ): void;
    };
    unwrap: {
      <const TType extends NodeTypeSelector>(options: {
        at?: NodeSelectionTarget;
        match?: NodeMatch<NodeForTypeSelector<TType>>;
        mode?: MaximizeMode;
        split?: boolean;
        type: TType;
        voids?: boolean;
      }): boolean;
      (options?: {
        at?: NodeSelectionTarget;
        match?: NodeMatch<NodeIn<V>>;
        mode?: MaximizeMode;
        split?: boolean;
        type?: NodeTypeSelector;
        voids?: boolean;
      }): boolean;
    };
    wrap: {
      <const TType extends NodeTypeSelector>(
        element: ElementIn<V>,
        options: {
          at?: NodeSelectionTarget;
          match?: NodeMatch<NodeForTypeSelector<TType>>;
          mode?: MaximizeMode;
          /** Unwrap existing wrappers of the same type atomically per block before wrapping. */
          replace?: boolean;
          split?: boolean;
          type: TType;
          voids?: boolean;
        }
      ): boolean;
      (
        element: ElementIn<V>,
        options?: {
          at?: NodeSelectionTarget;
          match?: NodeMatch<NodeIn<V>>;
          mode?: MaximizeMode;
          /** Unwrap existing wrappers of the same type atomically per block before wrapping. */
          replace?: boolean;
          split?: boolean;
          type?: NodeTypeSelector;
          voids?: boolean;
        }
      ): boolean;
    };
  };

export type EditorStatePointsApi = {
  after: (at: NodeTarget, options?: EditorAfterOptions) => Point | undefined;
  before: (at: NodeTarget, options?: EditorBeforeOptions) => Point | undefined;
  end: (at: NodeTarget) => Point | undefined;
  get: (at: NodeTarget, options?: EditorPointOptions) => Point | undefined;
  isEdge: (point: Point, at: NodeTarget) => boolean;
  isEnd: (point: Point, at: NodeTarget) => boolean;
  isStart: (point: Point, at: NodeTarget) => boolean;
  isWordEnd: (point: Point) => boolean;
  positions: (
    options?: WithNodeTarget<EditorPositionsOptions>
  ) => Generator<Point, void, undefined>;
  start: (at: NodeTarget) => Point | undefined;
};

export type EditorStateRangesApi = {
  edges: (at: NodeTarget) => readonly [Point, Point] | undefined;
  fromEntries: (entries: readonly NodeEntry[]) => Range | undefined;
  get: (at: NodeTarget, to?: Location) => Range | undefined;
  /**
   * Whether a range covers nothing a reader sees: no letter, and no void
   * element such as a mention wholly inside it. A collapsed range is empty,
   * and so is one that crosses only the edges of text leaves or containers.
   */
  isEmpty: (range: Range) => boolean;
  unhang: (range: Range, options?: EditorUnhangRangeOptions) => Range;
};

export type EditorStateTextApi = {
  /** Return text at a target, or at the current selection when omitted. */
  string: (at?: NodeSelectionTarget, options?: EditorStringOptions) => string;
};

export type EditorTransactionSliceApi<V extends Value = Value> = Pick<
  EditorStateSliceApi<V>,
  'get'
> & {
  /** Delete the selected or targeted slice content in the given direction. */
  delete: (
    options?: WithTextTarget<EditorSliceDeletionOptions, DescendantIn<V>>
  ) => void;
  /**
   * Fit and atomically replace content at the transaction target.
   *
   * Returns `false` without mutating when the target cannot be resolved, is a
   * protected void, or the compiled schema cannot fit a well-formed slice.
   * Malformed slice shapes are programmer errors and throw.
   */
  replace: (
    slice: ContentSlice,
    options?: WithTextTarget<TextInsertFragmentOptions, DescendantIn<V>>
  ) => boolean;
};

export type EditorBreakExitOptions = {
  /** Land before the exited structure instead of after it. */
  before?: boolean;
  /**
   * Which levels may be exited: the selected block when it owns its exit, then
   * its ancestors. The selected block stays the last resort.
   */
  match?: (node: Element, path: Path) => boolean;
};

export type EditorTransactionBreakApi = {
  /**
   * Leave the nearest structure around a collapsed selection or single-block
   * `NodeSelection`. The selected block is that structure when it owns its
   * exit, as a void, an object or an `ownsExit` text block does, and its
   * parent can build a default beside it that does not put the caret in
   * another block that owns its exit. Otherwise it is the nearest ancestor
   * (including a selected non-textBlock container itself) that is a root child
   * or sits in a parent that declares no content or whose content after any
   * leading prefix admits a text block, skipping one that is not a root child
   * when its landing would put the caret back in its own type; with none, it
   * is the selected block. Inserts and selects the default that the
   * structure's parent declares at the landing position. Returns whether a
   * block landed; false changes nothing, as when the destination parent or
   * owning root is read-only, that parent declares no content, its default
   * needs a property nobody supplies, or that default ends without text.
   */
  exit: (options?: EditorBreakExitOptions) => boolean;
  insert: () => void;
  insertSoft: () => void;
};

export type EditorTransactionTextApi = EditorStateTextApi & {
  delete: (options?: WithTextTarget<TextDeleteOptions>) => void;
  deleteBackward: (options?: EditorDirectedDeletionOptions) => void;
  deleteForward: (options?: EditorDirectedDeletionOptions) => void;
  insert: (
    text: string,
    options?: WithTextTarget<TextInsertTextOptions>
  ) => void;
};

/** Concrete registered schema targets available to DataTransfer formats. */
export type EditorSchemaVocabulary = Readonly<{
  elementTypes: readonly string[];
  groupNames: readonly string[];
  propertyIds: readonly string[];
  rootNames: readonly string[];
}>;

type WithoutInternalPrimaryRoot<TQuery> = TQuery extends {
  readonly root?: infer TRoot;
}
  ? string extends Exclude<TRoot, null | undefined>
    ? unknown
    : 'main' extends Exclude<TRoot, null | undefined>
      ? Readonly<{ root?: never }>
      : unknown
  : unknown;

export type EditorSchemaCreate = {
  <
    TSchema extends EditorSchemaSource,
    TType extends SchemaElementTypes<TSchema>,
  >(
    element: SchemaElementHandle<TSchema, TType>,
    ...properties: {} extends SchemaElementConstructionPropertiesFor<
      TSchema,
      TType
    >
      ? [properties?: SchemaElementConstructionPropertiesFor<TSchema, TType>]
      : [properties: SchemaElementConstructionPropertiesFor<TSchema, TType>]
  ): SchemaElementFor<TSchema, TType>;
  (type: string, properties?: Readonly<Record<string, unknown>>): Element;
};

export type EditorSchemaPropertyReadOptions = Readonly<{
  /** Immediate parent first. Required to apply targeted text-property defaults. */
  ancestors?: readonly Element[];
  /** Parent element for a text-property target. */
  parent?: Element;
  /** Omission addresses the implicit primary root. */
  root?: RootKey;
}>;

export type EditorSchemaReadProperty = {
  <TValue>(
    node: Element | Text,
    property: SchemaPropertyHandle<string, TValue>,
    options?: EditorSchemaPropertyReadOptions
  ): TValue | undefined;
  (
    node: Element | Text,
    property: string,
    options?: EditorSchemaPropertyReadOptions
  ): unknown;
};

export type EditorSchemaGetProperty = {
  (property: SchemaPropertyHandle): EditorSchemaProperty | null;
  <const TQuery extends EditorSchemaPropertyQuery>(
    query: TQuery & WithoutInternalPrimaryRoot<TQuery>
  ): EditorSchemaProperty | null;
};

export type EditorStateSchemaApi<V extends Value = Value> = {
  /** Whether one child element type is accepted directly by one parent type. */
  allowsElementType: (parentType: string, childType: string) => boolean;
  /** Create one valid canonical element with every required default child. */
  create: EditorSchemaCreate;
  /** Copy one node through its compiled property lifecycle. */
  copy: <TNode extends Descendant>(
    node: TNode,
    options: Readonly<{ at: Path; root?: NamedRootKey }>
  ) => TNode;
  /**
   * Whether `nodes` can land at the slot `at` ends in, the rule
   * `tx.blocks.insert` enforces. With `replace`, the nodes take the place of
   * the child at `at` instead. The parent's content prefix, its `max` and the
   * children after the move are checked against the root's current document;
   * the nodes' own children are not. A parent without declared `content`
   * takes any nodes, and a missing parent refuses. Omit `root` for the
   * primary root.
   */
  canPlace: <TRoot extends RootKey>(
    nodes: readonly Descendant[],
    options: Readonly<{
      at: Path;
      replace?: boolean;
      root?: NamedRootKey<TRoot>;
    }>
  ) => boolean;
  /**
   * Whether `element` can wrap the target location (or current selection when
   * `at` is omitted) without violating schema content, non-writable guards, or
   * write vetoes. On collapsed targets, tests whether an inline `element` can
   * land in the containing block.
   */
  canWrap: <TRoot extends RootKey>(
    element: Element,
    options?: Readonly<{
      at?: Location;
      replace?: boolean;
      root?: NamedRootKey<TRoot>;
      split?: boolean;
    }>
  ) => boolean;
  /**
   * Create the default child that the parent of `at` declares for the slot
   * `at` ends in. A one-step path names a slot of the root. The parent and its
   * ancestors are read from the root's current document; the slot need not
   * exist. A parent without declared `content`, such as an undeclared element
   * type, yields the root's default child for the root slot holding it, built
   * as a root child. Returns null when the parent is missing or the deciding
   * `content` has no default child for that slot. Omit `root` for the primary
   * root.
   */
  createDefaultChild: <TRoot extends RootKey>(
    options: Readonly<{ at: Path; root?: NamedRootKey<TRoot> }>
  ) => Descendant | null;
  /** Semantic resources changed by the current configuration publication. */
  delta: () => EditorSchemaDelta | null;
  /** Read immutable compiled facts for one declared element type. */
  element: (type: string) => EditorSchemaElement | null;
  /** Fit one external document through the candidate schema without publishing it. */
  fitDocument: <
    TValue extends Value,
    TRoots extends EditorDocumentRoots<TRoots> = Readonly<
      Record<RootKey, TValue>
    >,
  >(
    value: EditorDocumentValue<TValue, TRoots>
  ) => EditorDocumentValue<V>;
  findWrapping: (
    parent: Element,
    child: Descendant
  ) => readonly string[] | null;
  getElementBehavior: (element: Element) => EditorElementBehavior;
  /** Resolve every named document root projected by an element, keyed by slot. */
  getElementContentRoots: (
    element: Element
  ) => Readonly<Record<string, NamedRootKey>>;
  /** Read one stored or defaulted property through its schema identity. */
  getProperty: EditorSchemaReadProperty;
  /** Compiled open-slice boundary behavior for one element. */
  getElementSlicePolicy: (element: Element) => EditorElementSlicePolicy;
  /** Return the immutable compiled schema vocabulary. */
  getVocabulary: () => EditorSchemaVocabulary;
  /** Whether the schema declares any element-owned document roots. */
  hasContentRoots: () => boolean;
  /** Stable persisted identity for the current compiled schema. */
  identity: () => EditorSchemaIdentity;
  isAtom: (element: Node) => boolean;
  isBlock: (element: Node) => boolean;
  /** Test one compiled, transitive schema group membership. */
  isElementTypeInGroup: (type: string, group: string) => boolean;
  isInline: (element: Node) => boolean;
  isIsolating: (element: Node) => boolean;
  isObject: (element: Node) => boolean;
  isReadOnly: (element: Node) => boolean;
  isSelectable: (element: Node) => boolean;
  isVoid: (element: Node) => boolean;
  isMarkableVoid: (element: Node) => boolean;
  /**
   * Resolve one compiled property declaration for an exact runtime context.
   * Omitting `type` succeeds only when the key has one unambiguous declaration.
   */
  property: EditorSchemaGetProperty;
  /**
   * Validate an external document against the compiled schema.
   *
   * Throws `EditorSchemaValidationError` with immutable root/path/property
   * diagnostics on failure.
   */
  assertDocument(value: unknown): asserts value is EditorDocumentValue<V>;
  /**
   * Validate an external fragment against the compiled schema.
   *
   * Throws `EditorSchemaValidationError` with immutable path/property
   * diagnostics on failure.
   */
  assertFragment(
    children: unknown
  ): asserts children is ReadonlyArray<DescendantIn<V>>;
};

/** Immutable open document content carried across host and insertion boundaries. */
export type ContentSlice<V extends Value = Value> = Readonly<{
  content: ReadonlyArray<DescendantIn<V>>;
  openEnd: number;
  openStart: number;
  /** Detached secondary roots referenced by the slice content. */
  roots?: Readonly<Record<RootKey, ReadonlyArray<DescendantIn<V>>>>;
}>;

export type EditorStateRuntimeApi<V extends Value = Value> = {
  snapshot: () => EditorSnapshot<V>;
};

export type EditorElementBehavior = Readonly<{
  atom: boolean;
  /**
   * Whether direct text children admit `role: 'content'` text properties
   * (formatting marks). Defaults to `true`; `role: 'metadata'` text
   * properties remain allowed even when `false`.
   */
  contentMarks: boolean;
  inline: boolean;
  isolating: boolean;
  markableVoid: boolean;
  object: boolean;
  /**
   * Whether the element owns its exit, which every void and object does, as
   * does a text block that declares `ownsExit`. `tx.break.exit` treats a
   * selected block that owns its exit as a structure of its own.
   */
  ownsExit: boolean;
  readOnly: boolean;
  selectable: boolean;
  void: boolean;
}>;

export type EditorElementSlicePolicy = Readonly<{
  endMatter: boolean;
  plainText: boolean;
  preserveContext: boolean;
  replaceWhenCovered: boolean;
}>;

declare const editorSelectionCapability: unique symbol;

type EditorSelectionCapability<TSelection extends EditorSelection> =
  EditorSelection extends TSelection
    ? {}
    : Readonly<{
        /**
         * Keep concrete installed selection capabilities invariant.
         *
         * @internal
         */
        [editorSelectionCapability]?: (selection: TSelection) => TSelection;
      }>;

export type EditorCoreStateView<
  V extends Value = Value,
  TSelection extends EditorSelection = EditorSelection,
> = {
  /**
   * Read the primary document children without cloning the full serializable
   * document value. Treat the returned nodes as read-only live state.
   */
  children: () => ReadValue<V>;
  fragment: EditorStateFragmentApi<V>;
  getField: <TValue>(field: EditorStateField<TValue>) => TValue;
  /** Read a demand-driven incremental reactive index defined with `defineIndex`. */
  index: EditorIndexReader;
  lastCommit: () => EditorCommit<V> | null;
  /** Return the stable runtime key for a live node or location. */
  key: EditorKeyApi;
  marks: EditorStateMarksApi<V>;
  nodes: EditorStateNodesApi<V>;
  /** Read the complete persisted envelope `{ document, schema, selection? }`. */
  persisted: (
    options?: Readonly<{ selection?: boolean }>
  ) => PersistedDocument<ReadValue<V>>;
  points: EditorStatePointsApi;
  ranges: EditorStateRangesApi;
  /** Read keyed records from document or session record sets. */
  records: EditorStateRecordsApi;
  /**
   * Deterministic fingerprint of the stored document (`children`, persisted
   * `meta`, `records`, and named `roots`). Reload-stable and unaffected by
   * preview projections.
   */
  revision: () => string;
  /**
   * Read a named secondary root. Use `children()` for the primary document.
   */
  root: <TRoot extends RootKey>(root: NamedRootKey<TRoot>) => ReadValue<V>;
  /**
   * List every named root in reading order, a root right after its first
   * owner's place, with the elements that own it. Roots no chain of owners
   * reaches from the page come last: each root no other root owns, in key
   * order, then the roots it owns. Any root left, which only a ring of owners
   * reaches, follows the same way.
   */
  roots: () => readonly EditorRootEntry[];
  runtime: EditorStateRuntimeApi<V>;
  schema: EditorStateSchemaApi<V>;
  selection: EditorStateSelectionApi<TSelection, V>;
  slice: EditorStateSliceApi<V>;
  text: EditorStateTextApi;
  unique: EditorStateUniqueApi;
  value: EditorStateValueApi<V>;
  view: EditorStateViewApi;
};

type EditorStateTransactionBuilder<
  V extends Value,
  TPlugins extends readonly unknown[],
> = 0 extends 1 & V ? any : EditorTransactionSpecBuilder<V, TPlugins>;

export type EditorStateView<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> = EditorCoreStateView<V> &
  EditorInstalledReadGroups<V, TPlugins> &
  EditorSelectionCapability<EditorSelection> & {
    /**
     * Build an immutable transaction without mutating or publishing editor
     * state. An empty spec represents an intentionally handled no-op.
     */
    transaction: ((
      fn: (transaction: EditorStateTransactionBuilder<V, TPlugins>) => void
    ) => TransactionSpec) & {
      /** Continue building from a delegated spec without publishing either step. */
      extend: (
        base: TransactionSpec,
        fn: (transaction: EditorStateTransactionBuilder<V, TPlugins>) => void
      ) => TransactionSpec;
    };
  };

export type EditorCoreUpdateTransaction<
  V extends Value = Value,
  TSelection extends EditorSelection = EditorSelection,
> = Omit<
  EditorCoreStateView<V, TSelection>,
  | 'marks'
  | 'nodes'
  | 'persisted'
  | 'records'
  | 'roots'
  | 'selection'
  | 'slice'
  | 'text'
  | 'value'
> & {
  /** Track a location from the current draft until this transaction ends. */
  anchor: EditorTransactionAnchorApi;
  annotations: EditorTransactionAnnotationsApi;
  blocks: EditorTransactionBlocksApi<V>;
  break: EditorTransactionBreakApi;
  changes: EditorTransactionChangesApi;
  effects: EditorTransactionEffectsApi;
  plugins: EditorTransactionPluginsApi;
  fragment: EditorStateFragmentApi<V>;
  marks: EditorTransactionMarksApi<V>;
  nodes: EditorTransactionNodesApi<V>;
  records: EditorTransactionRecordsApi;
  roots: EditorTransactionRootsApi<V>;
  slice: EditorTransactionSliceApi<V>;
  selection: EditorTransactionSelectionApi<TSelection, V>;
  setField: <TValue>(
    field: EditorStateField<TValue>,
    value: StateFieldValueInput<NoInfer<TValue>>
  ) => void;
  tags: EditorTransactionTagsApi;
  text: EditorTransactionTextApi;
  value: EditorTransactionValueApi<V>;
};

export type EditorUpdateTransaction<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> = EditorCoreUpdateTransaction<V> & {
  /** Dispatch a typed semantic command inside this active update. */
  command: EditorCommandDispatch<BaseEditor<V, TPlugins>>;
  /**
   * Select an installed plugin's group without leaving this transaction.
   * Prefer direct named groups when the editor type carries the complete graph.
   */
  plugin: EditorTransactionPluginPortal<
    V,
    EditorInstalledTransactionGroups<V, TPlugins>
  >;
} & EditorInstalledTransactionGroups<V, TPlugins> &
  EditorSelectionCapability<EditorSelection>;

/** Pure transaction builder available while producing a command spec. */
export type EditorTransactionSpecBuilder<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> = Omit<EditorCoreUpdateTransaction<V>, 'plugins' | 'key'> &
  Readonly<{
    /**
     * Return the key for a node or location in this draft. A node the draft
     * created carries a prepared key, which becomes its live key when the
     * editor adopts this draft.
     */
    key: EditorKeyApi;
    plugin: EditorSpecTransactionPluginPortal<
      V,
      PluginUpdateMethods<EditorInstalledTransactionGroups<V, TPlugins>>
    >;
  }> &
  PluginUpdateMethods<EditorInstalledTransactionGroups<V, TPlugins>> &
  EditorSelectionCapability<EditorSelection>;

/** Dry-run transaction builder available inside `editor.can(fn)`. */
export type EditorCanTransaction<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> = EditorTransactionSpecBuilder<V, TPlugins> & {
  /** Dispatch a typed semantic command inside this dry-run check. */
  command: EditorCommandDispatch<BaseEditor<V, TPlugins>>;
};

type EditorCanCallbackTransaction<
  V extends Value,
  TPlugins extends readonly unknown[],
> = 0 extends 1 & V ? any : EditorCanTransaction<V, TPlugins>;

/**
 * Read-safe, side-effect-free transaction and command preflight API.
 *
 * Tests whether a transaction callback or semantic command would be admitted
 * against the last committed editor state without mutating document state,
 * caches, or listeners. Never joins an active update, and returns `false`
 * while the view is read-only.
 */
export type EditorCan<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> = {
  (
    fn: (tx: EditorCanCallbackTransaction<V, TPlugins>) => boolean | void
  ): boolean;
  /** Check whether a typed semantic command would be admitted against the current editor state. */
  command: EditorCommandDispatch<BaseEditor<V, TPlugins>>;
};

export type EditorReadMethods<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> = Omit<EditorCoreStateView<V>, 'key'> &
  EditorInstalledReadGroups<V, TPlugins>;

export type EditorRead<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> = (<T>(fn: (state: EditorStateView<V, TPlugins>) => T) => T) &
  EditorReadMethods<V, TPlugins>;

type NonPlainRecord =
  | readonly unknown[]
  | Date
  | RegExp
  | ReadonlyMap<never, unknown>
  | ReadonlySet<never>
  | WeakMap<never, never>
  | WeakSet<never>
  | PromiseLike<unknown>;

type TxOnlyFn = TxOnlyMethod<(...args: never[]) => unknown>;

type StripTxOnlyMember<T> =
  IsAny<T> extends true
    ? T
    : [T] extends [never]
      ? never
      : [Extract<T, TxOnlyFn>] extends [never]
        ? StripTxOnly<T>
        : StripTxOnly<Exclude<T, TxOnlyFn>> | undefined;

type StripTxOnlyObject<T> = {
  [
    K in keyof T as IsAny<T[K]> extends true
      ? K
      : [T[K]] extends [never]
        ? K
        : [T[K]] extends [TxOnlyFn]
          ? never
          : K
  ]: StripTxOnlyMember<T[K]>;
};

type StripTxOnlyGenericOverlay<T> = {
  [
    K in keyof T as IsAny<T[K]> extends true
      ? never
      : [T[K]] extends [never]
        ? never
        : [T[K]] extends [TxOnlyFn]
          ? K
          : [Extract<T[K], TxOnlyFn>] extends [never]
            ? T[K] extends NonPlainRecord
              ? never
              : T[K] extends object
                ? string extends keyof T[K]
                  ? never
                  : K
                : never
            : K
  ]: [T[K]] extends [TxOnlyFn]
    ? never
    : [Extract<T[K], TxOnlyFn>] extends [never]
      ? StripTxOnly<T[K]>
      : StripTxOnly<Exclude<T[K], TxOnlyFn>> | undefined;
};

type IsNonGenericCallable<T extends (...args: never[]) => unknown> = ((
  ...args: Parameters<T>
) => ReturnType<T>) & {
  [K in keyof T]: T[K];
} extends T
  ? true
  : false;

type StripTxOnlyCallable<
  T extends (...args: never[]) => unknown,
  TBivariant extends boolean = false,
> =
  Exclude<keyof T, symbol> extends never
    ? TBivariant extends true
      ? T extends EditorGenericMethod<(...args: never[]) => unknown>
        ? T
        : IsNonGenericCallable<T> extends true
          ? BivariantFunction<T>
          : T
      : T
    : T extends EditorGenericMethod<(...args: never[]) => unknown>
      ? T & StripTxOnlyGenericOverlay<Omit<T, symbol>>
      : IsNonGenericCallable<T> extends true
        ? BivariantFunction<T> & StripTxOnlyObject<Omit<T, symbol>>
        : T & StripTxOnlyGenericOverlay<Omit<T, symbol>>;

/** @internal */
export type StripTxOnly<T> =
  IsAny<T> extends true
    ? T
    : [T] extends [never]
      ? never
      : [T] extends [TxOnlyFn]
        ? Readonly<Record<never, never>>
        : T extends (...args: never[]) => unknown
          ? StripTxOnlyCallable<T>
          : T extends NonPlainRecord
            ? T
            : T extends object
              ? string extends keyof T
                ? T
                : StripTxOnlyObject<T>
              : T;

type EditorBivariantMethods<T> = {
  [
    K in keyof T as IsAny<T[K]> extends true
      ? K
      : [T[K]] extends [never]
        ? K
        : [T[K]] extends [TxOnlyFn]
          ? never
          : K
  ]: IsAny<T[K]> extends true
    ? T[K]
    : [T[K]] extends [never]
      ? never
      : [Extract<T[K], TxOnlyFn>] extends [never]
        ? T[K] extends (...args: never[]) => unknown
          ? StripTxOnlyCallable<T[K], true>
          : StripTxOnly<T[K]>
        : StripTxOnly<Exclude<T[K], TxOnlyFn>> | undefined;
};

type DirectCallable<T> = T extends (...args: infer TArgs) => infer TResult
  ? Exclude<keyof T, symbol> extends never
    ? BivariantMethod<TArgs, TResult | undefined>
    : BivariantMethod<TArgs, TResult | undefined> &
        EditorDirectMethods<Omit<T, symbol>>
  : never;

type EditorDirectObjectMethods<T> = [T] extends [
  TxOnlyMethod<(...args: never[]) => unknown>,
]
  ? Readonly<Record<never, never>>
  : {
      [
        K in Exclude<keyof T, symbol> as T[K] extends TxOnlyMethod<
          (...args: never[]) => unknown
        >
          ? never
          : K
      ]: T[K] extends EditorGenericMethod<(...args: never[]) => unknown>
        ? T[K]
        : T[K] extends (...args: never[]) => unknown
          ? DirectCallable<T[K]>
          : T[K] extends object
            ? EditorDirectMethods<T[K]>
            : T[K];
    };

type EditorDirectMethods<T> = [T] extends [
  TxOnlyMethod<(...args: never[]) => unknown>,
]
  ? Readonly<Record<never, never>>
  : [T] extends [EditorGenericMethod<(...args: never[]) => unknown>]
    ? T
    : [T] extends [(...args: never[]) => unknown]
      ? DirectCallable<T>
      : EditorDirectObjectMethods<T>;

/** Structured outcome returned by `editor.update.result(...)`. */
export type EditorUpdateResult<R = void> =
  | Readonly<{ status: 'committed'; value: R }>
  | Readonly<{ status: 'unchanged'; value: R }>
  | Readonly<{ refusal: unknown; status: 'refused' }>;

export type EditorCoreUpdateMethods<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> = {
  blocks: EditorDirectMethods<EditorTransactionBlocksApi<V>>;
  break: EditorDirectMethods<EditorTransactionBreakApi>;
  changes: EditorDirectMethods<EditorTransactionChangesApi>;
  /** Dispatch a typed semantic command in one update. */
  command: EditorDirectCommandDispatch<BaseEditor<V, TPlugins>>;
  effects: Pick<EditorTransactionEffectsApi, 'emit'>;
  plugins: EditorDirectMethods<
    Pick<EditorTransactionPluginsApi, 'reconfigure'>
  >;
  marks: EditorDirectMethods<
    Pick<EditorTransactionMarksApi<V>, 'add' | 'remove' | 'set' | 'toggle'>
  >;
  nodes: EditorDirectMethods<
    Pick<
      EditorTransactionNodesApi<V>,
      | 'insert'
      | 'lift'
      | 'merge'
      | 'move'
      | 'remove'
      | 'replace'
      | 'replaceChildren'
      | 'split'
      | 'unwrap'
      | 'wrap'
    >
  > &
    Pick<EditorTransactionNodesApi<V>, 'set' | 'unset'>;
  records: EditorUpdateRecordsApi;
  roots: EditorDirectMethods<
    Pick<EditorTransactionRootsApi<V>, 'create' | 'delete' | 'fork' | 'replace'>
  >;
  slice: EditorDirectMethods<
    Pick<EditorTransactionSliceApi<V>, 'delete' | 'replace'>
  >;
  selection: EditorDirectMethods<
    Pick<
      EditorTransactionSelectionApi,
      'collapse' | 'move' | 'set' | 'setNodes' | 'setPoint'
    >
  >;
  setField: EditorCoreUpdateTransaction<V>['setField'];
  text: EditorDirectMethods<
    Pick<
      EditorTransactionTextApi,
      'delete' | 'deleteBackward' | 'deleteForward' | 'insert'
    >
  >;
  value: EditorDirectMethods<
    Pick<EditorUpdateValueApi<V>, 'repair' | 'replace'>
  >;
};

type PluginUpdateMethods<TGroups> = {
  [K in keyof TGroups]: TGroups[K] extends TxOnlyFn
    ? Readonly<Record<never, never>>
    : TGroups[K] extends (...args: never[]) => unknown
      ? StripTxOnlyCallable<TGroups[K], true>
      : TGroups[K] extends object
        ? EditorBivariantMethods<TGroups[K]>
        : TGroups[K];
};

type DirectPluginUpdateMethods<TGroups> = {
  [K in keyof TGroups]: TGroups[K] extends TxOnlyMethod<
    (...args: never[]) => unknown
  >
    ? Readonly<Record<never, never>>
    : TGroups[K] extends object
      ? EditorDirectMethods<TGroups[K]>
      : TGroups[K];
};

/**
 * A plugin's update methods called directly. Each call opens its own update,
 * returning `undefined` if refused; transaction-only controls are excluded.
 *
 * @internal
 */
export type EditorDirectUpdate<TMethods> = EditorDirectObjectMethods<TMethods> &
  ((policy: EditorUpdatePolicy) => EditorDirectObjectMethods<TMethods>);

type EditorAvailableUpdatePolicy<TTxGroups> = Readonly<
  Omit<EditorUpdatePolicy, 'history'> &
    (string extends keyof TTxGroups
      ? { history?: never }
      : 'history' extends keyof TTxGroups
        ? Pick<EditorUpdatePolicy, 'history'>
        : { history?: never })
>;

// Keep the `0 extends 1 & V` guard while `EditorUpdate['result']` is a
// property object rather than a bivariant method so `Editor<SchemaValue>` stays
// assignable to `Editor<any, any>`.
type EditorUpdateResultTransaction<
  V extends Value,
  TPlugins extends readonly unknown[],
> = 0 extends 1 & V ? any : EditorUpdateTransaction<V, TPlugins>;

export type EditorUpdateMethods<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> = EditorCoreUpdateMethods<V, TPlugins> &
  DirectPluginUpdateMethods<EditorInstalledUpdateGroups<V, TPlugins>>;

export type EditorUpdate<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> = {
  <R = void>(
    fn: (
      transaction: EditorUpdateTransaction<V, TPlugins>,
      context: EditorUpdateContext<BaseEditor<V, TPlugins>>
    ) => R
  ): R | undefined;
  <R = void>(
    policy: EditorAvailableUpdatePolicy<
      EditorInstalledUpdateGroups<V, TPlugins>
    >,
    fn: (
      transaction: EditorUpdateTransaction<V, TPlugins>,
      context: EditorUpdateContext<BaseEditor<V, TPlugins>>
    ) => R
  ): R | undefined;
  (
    policy: EditorAvailableUpdatePolicy<
      EditorInstalledUpdateGroups<V, TPlugins>
    >
  ): EditorUpdateMethods<V, TPlugins>;
  /**
   * Run an update and return a structured `committed`, `unchanged`, or
   * `refused` outcome without publishing refusals to UI listeners.
   */
  result: {
    <R = void>(
      fn: (
        transaction: EditorUpdateResultTransaction<V, TPlugins>,
        context: EditorUpdateContext<BaseEditor<V, TPlugins>>
      ) => R
    ): EditorUpdateResult<R>;
    <R = void>(
      policy: EditorAvailableUpdatePolicy<
        EditorInstalledUpdateGroups<V, TPlugins>
      >,
      fn: (
        transaction: EditorUpdateResultTransaction<V, TPlugins>,
        context: EditorUpdateContext<BaseEditor<V, TPlugins>>
      ) => R
    ): EditorUpdateResult<R>;
  };
} & EditorCoreUpdateMethods<V, TPlugins> &
  DirectPluginUpdateMethods<EditorInstalledUpdateGroups<V, TPlugins>>;

export type EditorUpdateContext<TEditor = Editor> = {
  afterCommit: (handler: EditorCommitHandler<TEditor>) => void;
};

export interface BaseEditor<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> {
  api: Readonly<EditorCoreApiGroups & EditorInstalledApiGroups<TPlugins>>;
  /** Create a live location that rebases across document changes. */
  anchor: EditorAnchorApi;
  /** Create an isolated, writable copy-on-write branch of this editor's document and plugins. */
  branch: <TEditor extends EditorRuntimeCarrier>(
    this: TEditor,
    options?: EditorBranchOptions<ValueOf<TEditor>>
  ) => EditorBranch<TEditor>;
  /** Check whether a transaction callback or semantic command would be admitted without mutating state. */
  can: EditorCan<V, TPlugins>;
  /** Stable logical identity for this editor instance. */
  id: string;
  plugin: <const TPlugin extends PluginReference>(
    plugin: TPlugin
  ) => PluginPortal<TPlugin, V>;
  /** Return the stable runtime key for a live node or location. */
  key: EditorKeyApi;
  read: EditorRead<V, TPlugins>;
  subscribeCommit: (listener: EditorCommitListener<V>) => () => void;
  update: EditorUpdate<V, TPlugins>;
  /**
   * Add plugins to this live editor in a commit of their own, and return a
   * function that removes, in another commit, each plugin this call added that
   * nothing else still holds. Both throw while an editor update or read is
   * open; inside an update, change plugins with `tx.plugins.reconfigure` on a
   * plugin compartment.
   */
  install: (
    plugin: PluginInput,
    options?: PluginReconfigureOptions
  ) => (options?: PluginReconfigureOptions) => void;
  /**
   * End this editor's runtime: release every plugin's acquired resources
   * and run every plugin cleanup with reason `remove`. Afterwards `update`
   * and `install` throw and an uninstall handle does nothing. Idempotent.
   * A `useEditor` editor is ended by its component; call this only for an
   * editor you created with `createEditor`.
   */
  destroy: () => void;
}

/** Update policy available for a specific editor's installed plugins. */
export type EditorUpdatePolicyFor<TEditor extends BaseEditor<any, any>> =
  TEditor extends BaseEditor<infer V, infer TPlugins extends readonly unknown[]>
    ? EditorAvailableUpdatePolicy<EditorInstalledUpdateGroups<V, TPlugins>>
    : never;

export type EditorViewOptions<TRoot extends RootKey = RootKey> = {
  /**
   * How this view treats suggestions. An `intent` view edits the document
   * with its review marks: `edit` applies writes as written and `propose`
   * records them as suggestions. A `preview` view reads the document with
   * every pending change accepted (`proposed`) or rejected (`accepted`) and
   * throws on a plain edit, though some other writes still change the
   * document, such as an update that makes a decision, undo and redo, and
   * remote collaboration changes. Outside a transaction, its
   * `read.selection()` names places of that preview.
   */
  authored?:
    | Readonly<{ intent: 'edit' | 'propose'; preview?: never }>
    | Readonly<{ intent?: never; preview: 'accepted' | 'proposed' }>;
  /**
   * Author of every recorded write through this view, such as an AI's
   * suggestions in a person's editor. Omit it to keep the source view's
   * author, or the editor's when no view names one. It is fixed for the
   * life of the view, and a non-empty string without a NUL character,
   * because authored changes store it.
   */
  authorId?: string;
  /**
   * Immutable document the view reads instead of the source editor's value.
   * Reads, plugin reads and plugin APIs resolve against it through the source
   * editor's schema and plugins. The view is read-only, has no selection or
   * last commit, and never notifies subscribers. The document must satisfy the
   * source editor's schema.
   */
  document?: EditorDocumentValue;
  /**
   * Bidirectional view lens projecting and confining reads and writes over
   * document roots, blocks, subtrees, and typed records.
   */
  lens?: EditorLens;
  readOnly?: boolean;
  /** Named secondary root. Omit for the primary document. */
  root?: NamedRootKey<TRoot>;
  /**
   * Confine this headless view to recording suggestions for its pinned author
   * out of human undo, blocking direct writes, history mutations, and mounting
   * in a DOM/React surface. Inherited monotonically by derived views.
   */
  writePolicy?: 'propose-only';
};

export type EditorView<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> = BaseEditor<V, TPlugins> & {
  /** Named view root, or `undefined` for the primary document. */
  readonly root: NamedRootKey | undefined;
};

export type Editor<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> = BaseEditor<V, TPlugins>;

/**
 * Existential editor boundary for runtime registries.
 *
 * @internal
 */
export type AnyEditor<
  V extends Value = any,
  TPlugins extends readonly unknown[] = any,
> = BaseEditor<V, TPlugins>;

export type CreateEditorOptions<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> = {
  plugins?: TPlugins;
  /** Stable logical identity for this editor instance. */
  id?: string;
  initialSelection?: PersistedSelection;
  initialValue?: InitialValue<V, Readonly<Record<RootKey, Value>>>;
  /**
   * Receives errors the editor catches so they cannot stop it: throws from
   * plugin lifecycle observers, history replays and their handlers,
   * data-transfer formats, external text adapters and pagination, and reports
   * from the `renderElement` check. With no sink, each one goes to
   * `reportError` as one `Error` that names its source, or to `console.error`
   * where `reportError` does not exist.
   */
  lifecycleErrorSink?: EditorLifecycleErrorSink<Editor<V, TPlugins>>;
  maxLength?: number;
  readOnly?: boolean;
};

/** Default document value inferred from complete installed schema plugins. */
export type EditorValueFromPlugins<TPlugins extends readonly unknown[]> = [
  SchemaValueFromPlugins<EditorResolvedInstalledPlugins<TPlugins>>,
] extends [never]
  ? Value
  : SchemaValueFromPlugins<
        EditorResolvedInstalledPlugins<TPlugins>
      > extends infer V extends Value
    ? V
    : Value;

type IsAny<T> = 0 extends 1 & T ? true : false;

declare const EDITOR_VALUE_TYPE: unique symbol;
declare const EDITOR_NODE_TYPES: unique symbol;

/**
 * Deferred exact-node witness for hosts with a broad runtime editor.
 *
 * @internal
 */
export interface EditorNodeTypeProvider<
  TElementFactory extends () => Element = () => Element,
  TTextFactory extends () => Text = () => Text,
> {
  readonly [EDITOR_NODE_TYPES]: Readonly<{
    element: TElementFactory;
    text: TTextFactory;
  }>;
}

/**
 * Deferred exact-value witness for hosts with a broad runtime editor.
 *
 * @internal
 */
export interface EditorValueTypeProvider<
  TValueFactory extends () => Value = () => Value,
> {
  readonly [EDITOR_VALUE_TYPE]: TValueFactory;
}

export type ValueOf<E> =
  E extends EditorValueTypeProvider<infer TValueFactory>
    ? ReturnType<TValueFactory> extends infer TProvidedValue
      ? IsAny<TProvidedValue> extends true
        ? Value
        : TProvidedValue extends Value
          ? TProvidedValue
          : Value
      : Value
    : E extends BaseEditor<infer V, any>
      ? IsAny<V> extends true
        ? Value
        : V extends Value
          ? V
          : Value
      : Value;

export type PluginsOf<E> =
  E extends BaseEditor<any, infer TPlugins extends readonly unknown[]>
    ? TPlugins
    : readonly [];

export type EditorMarks<V extends Value = Value> = Partial<
  Omit<ValueText<V>, 'text'>
>;

export type EditorMarksOf<E extends BaseEditor<any, any> = Editor> =
  EditorMarks<ValueOf<E>>;

/** Opaque identity for one descendant inside one editor runtime. */
export type NodeKey = string & {
  readonly '~nodeKey': true;
};

export type SnapshotIndex = Readonly<{
  /** Materialize the lazy index and return stable, frozen node-key/path pairs. */
  entries: () => ReadonlyArray<readonly [NodeKey, Path]>;
  /** Return the node key at a snapshot path, or `null` when absent. */
  keyAt: (path: Path) => NodeKey | null;
  /** Return the snapshot path for a node key, or `null` when absent. */
  pathOf: (nodeKey: NodeKey) => Path | null;
}>;

export type EditorSnapshot<V extends Value = Value> = Readonly<{
  children: ReadValue<V>;
  index: SnapshotIndex;
  selection: Selection;
  version: number;
}>;

export type SnapshotInput<V extends Value = Value> =
  | PersistedDocument<V>
  | Readonly<{
      children: V | readonly Descendant[];
      meta?: Readonly<Record<string, unknown>>;
      /** Omitted, the editor's records stay as they are. */
      records?: EditorDocumentRecords;
      roots?: Readonly<Record<RootKey, V | readonly Descendant[]>>;
      selection?: PersistedSelection;
    }>;

export type EditorTransaction<V extends Value = Value> = {
  readonly children: ReadValue<V>;
  getModelSelection: () => Selection;
  /** Effective marks at the draft selection, including inherited leaf marks. */
  getSelectionMarks: () => EditorMarks<V> | null;
  readonly marks: EditorMarks<V> | null;
  resolveTarget: (options?: {
    at?: Location | NodeSelection;
  }) => Location | NodeSelection | null;
  readonly selection: Selection;
  setMarks: (marks: EditorMarks<V> | null) => void;
  setSelection: (selection: Selection) => void;
};

export type TargetFreshnessRequest = {
  fallback: Selection;
  reason: 'implicit-target';
};

export type EditorTargetRuntime = {
  resolveImplicitTarget: (
    editor: Editor,
    request: TargetFreshnessRequest
  ) => Selection;
};

declare const TRANSACTION_SPEC_TYPE: unique symbol;

export interface TransactionSpec<TRoot extends RootKey = RootKey> {
  /**
   * Opaque proof that this spec was built by the owning editor.
   *
   * @internal
   */
  readonly [TRANSACTION_SPEC_TYPE]: true;
  readonly annotations: ReadonlyArray<
    Readonly<{
      type: EditorUpdateAnnotation;
      value: unknown;
    }>
  >;
  readonly changes: DocumentChange;
  readonly effects: readonly EditorEffect[];
  readonly kind: 'transaction';
  readonly selection?: Readonly<{
    /** Named selection root. Omitted for the primary document. */
    root?: NamedRootKey<TRoot>;
    value: Selection;
  }>;
  readonly tags: readonly EditorUpdateTag[];
}

export type EditorCommandResult = false | TransactionSpec;

/** @internal */
export declare const editorStateViewTypes: unique symbol;

/**
 * Deferred state-view carrier for editor layers with richer transactions.
 *
 * @internal
 */
export interface EditorStateViewProvider<TStateFactory extends () => unknown> {
  readonly [editorStateViewTypes]: TStateFactory;
}

/**
 * Deferred update-transaction carrier for layered editor types.
 *
 * @internal
 */
/** @internal */
export declare const editorUpdateTransactionTypes: unique symbol;

export interface EditorUpdateTransactionProvider<
  TTransactionFactory extends () => unknown,
> {
  readonly [editorUpdateTransactionTypes]: TTransactionFactory;
}

/**
 * Resolve a layered editor's exact live update transaction.
 *
 * @internal
 */
export type EditorUpdateTransactionOf<TEditor> =
  TEditor extends EditorUpdateTransactionProvider<infer TTransactionFactory>
    ? ReturnType<TTransactionFactory>
    : EditorUpdateTransaction<ValueOf<TEditor>, PluginsOf<TEditor>>;

type EditorStateViewOf<TEditor> =
  TEditor extends EditorStateViewProvider<infer TStateFactory>
    ? ReturnType<TStateFactory>
    : EditorStateView<ValueOf<TEditor>, PluginsOf<TEditor>>;

export type EditorCommandContext<Input, TEditor = Editor> = {
  input: Readonly<Input>;
  state: EditorStateViewOf<TEditor>;
  /** Frozen semantic tags visible across the active update/spec stack. */
  tags: readonly EditorUpdateTag[];
};

/**
 * Where a command's stored targets land in the document it decides on. A
 * point lands where typing there would land, a range keeps content at its
 * edges out, and a path or a span's paths land on their nodes' paths. A node
 * or node key names its node in both documents, so it stays as given. An
 * element id lands as the key of the element that holds it there. Every other
 * target keeps its kind, and `location` returns null when it has no place
 * there.
 */
export type EditorCommandPlace = Readonly<{
  location: <T extends NodeTarget | NodeSelection | Span>(
    at: T
  ) => PlacedTarget<T> | null;
}>;

/** A target as a command place gives it back: an element id as a node key. */
export type PlacedTarget<T> = T extends ElementIdTarget
  ? Exclude<keyof T, 'id'> extends never
    ? NodeKey
    : T
  : T;

export type EditorCommandContinuation<Input> = ((
  ...input: [] | [input: Input]
) => EditorCommandResult) & {
  /** Run downstream against the immutable state produced by the prefix. */
  after: (
    prefix: TransactionSpec,
    ...input: [] | [input: Input]
  ) => EditorCommandResult;
};

export type EditorCommandHandler<Input, TEditor = Editor> = (
  context: EditorCommandContext<Input, TEditor>
) => EditorCommandResult;

export type EditorCommandAroundHandler<Input, TEditor = Editor> = (
  context: EditorCommandContext<Input, TEditor> & {
    next: EditorCommandContinuation<Input>;
  }
) => EditorCommandResult;

/** @internal */
export declare const editorCommandRegistrationTypes: unique symbol;

export type EditorCommandRegistration<TEditor = Editor> = Readonly<{
  [editorCommandRegistrationTypes]: (
    capabilities: EditorCommandCapabilities<TEditor>
  ) => void;
}>;

export type PluginCommandContext<
  TEditor extends BaseEditor<any, any> = Editor,
> = Readonly<{
  /** Register ordinary conditional behavior. `false` falls through. */
  handle: <TCommand extends EditorCommandDescriptor>(
    command: CompatibleEditorCommand<TEditor, TCommand>,
    handler: EditorCommandHandler<EditorCommandInput<TCommand>, TEditor>
  ) => EditorCommandRegistration<TEditor>;
  /**
   * Register input rewriting or downstream spec composition. Delegate with
   * `next()` or `next.after()`; returning `false` rejects the command.
   */
  around: <TCommand extends EditorCommandDescriptor>(
    command: CompatibleEditorCommand<TEditor, TCommand>,
    handler: EditorCommandAroundHandler<EditorCommandInput<TCommand>, TEditor>
  ) => EditorCommandRegistration<TEditor>;
}>;

/** @internal */
export declare const editorReadTypes: unique symbol;

type PrivateEditorReadTypes<Input, Result, TEditor> = Readonly<{
  [editorReadTypes]: Readonly<{
    editor: TEditor;
    input: Input;
    result: Result;
  }>;
}>;

export type EditorReadDescriptor<
  Input = void,
  Result = unknown,
  TEditor extends BaseEditor<any, any> = Editor,
> = Readonly<{
  /** Stable configuration and diagnostics identity. */
  id: string;
}> &
  PrivateEditorReadTypes<Input, Result, TEditor>;

export type EditorReadInput<TRead extends EditorReadDescriptor<any, any, any>> =
  TRead extends PrivateEditorReadTypes<infer Input, any, any> ? Input : never;

export type EditorReadResult<
  TRead extends EditorReadDescriptor<any, any, any>,
> =
  TRead extends PrivateEditorReadTypes<any, infer Result, any> ? Result : never;

export type EditorReadRequiredEditor<
  TRead extends EditorReadDescriptor<any, any, any>,
> =
  TRead extends PrivateEditorReadTypes<any, any, infer TEditor>
    ? TEditor
    : never;

export type EditorReadCapabilities<TEditor> =
  TEditor extends BaseEditor<
    infer V extends Value,
    infer TPlugins extends readonly unknown[]
  >
    ? Readonly<{
        state: EditorInstalledReadGroups<V, TPlugins>;
        value: V;
      }>
    : never;

type IsDefaultEditor<TEditor> = [PluginsOf<TEditor>] extends [readonly []]
  ? [Value] extends [ValueOf<TEditor>]
    ? [ValueOf<TEditor>] extends [Value]
      ? true
      : false
    : false
  : false;

export type CompatibleEditorRead<
  TEditor,
  TRead extends EditorReadDescriptor<any, any, any>,
> =
  IsDefaultEditor<EditorReadRequiredEditor<TRead>> extends true
    ? TRead
    : EditorReadCapabilities<TEditor> extends EditorReadCapabilities<
          EditorReadRequiredEditor<TRead>
        >
      ? TRead
      : never;

export type EditorReadContinuation<Input, Result> = (
  ...input: [] | [input: Input]
) => Result;

export type EditorReadContext<
  Input,
  Result,
  TEditor extends BaseEditor<any, any> = Editor,
> = Readonly<{
  editor: TEditor;
  input: Readonly<Input>;
  next: EditorReadContinuation<Input, Result>;
  state: EditorStateView<ValueOf<TEditor>, PluginsOf<TEditor>>;
}>;

export type EditorReadAroundHandler<
  Input,
  Result,
  TEditor extends BaseEditor<any, any> = Editor,
> = (context: EditorReadContext<Input, Result, TEditor>) => Result;

/** @internal */
export declare const editorReadRegistrationTypes: unique symbol;

export type EditorReadRegistration<TEditor = Editor> = Readonly<{
  [editorReadRegistrationTypes]: (
    capabilities: EditorReadCapabilities<TEditor>
  ) => void;
}>;

export type PluginReadContext<TEditor extends BaseEditor<any, any> = Editor> =
  Readonly<{
    around: <TRead extends EditorReadDescriptor<any, any, any>>(
      read: CompatibleEditorRead<TEditor, TRead>,
      handler: EditorReadAroundHandler<
        EditorReadInput<TRead>,
        EditorReadResult<TRead>,
        TEditor
      >
    ) => EditorReadRegistration<TEditor>;
  }>;

export type PluginReadMiddlewareFactory<
  TEditor extends BaseEditor<any, any> = Editor,
> = BivariantMethod<
  [context: PluginReadContext<TEditor>],
  ReadonlyArray<EditorReadRegistration<TEditor>>
>;

/** @internal */
export declare const editorCommandTypes: unique symbol;

type PrivateEditorCommandTypes<Input, TEditor> = Readonly<{
  [editorCommandTypes]: Readonly<{
    editor: TEditor;
    input: Input;
  }>;
}>;

export type EditorCommand<
  Input = void,
  TEditor extends BaseEditor<any, any> | undefined = undefined,
> = Readonly<{
  /** Stable configuration and diagnostics identity. */
  id: string;
}> &
  PrivateEditorCommandTypes<
    Input,
    [TEditor] extends [undefined] ? Editor : Exclude<TEditor, undefined>
  >;

/** Minimal descriptor shape shared by every semantic editor command. */
export type EditorCommandDescriptor = Readonly<{
  id: string;
}> &
  PrivateEditorCommandTypes<any, any>;

/** Input accepted by one semantic command descriptor. */
export type EditorCommandInput<TCommand extends EditorCommandDescriptor> =
  TCommand extends PrivateEditorCommandTypes<infer Input, any> ? Input : never;

/**
 * Editor capability required by one semantic command descriptor.
 *
 * @internal
 */
export type EditorCommandRequiredEditor<
  TCommand extends EditorCommandDescriptor,
> =
  TCommand extends PrivateEditorCommandTypes<any, infer TEditor>
    ? TEditor
    : never;

/**
 * Pure capabilities visible while building a semantic command.
 *
 * @internal
 */
export type EditorCommandCapabilities<TEditor> =
  TEditor extends BaseEditor<
    infer V extends Value,
    infer TPlugins extends readonly unknown[]
  >
    ? Readonly<{
        state: EditorInstalledReadGroups<V, TPlugins>;
        transaction: PluginUpdateMethods<
          EditorInstalledUpdateGroups<V, TPlugins>
        >;
        value: V;
      }>
    : never;

/** A command accepted only when the actual editor meets its requirements. */
export type CompatibleEditorCommand<
  TEditor,
  TCommand extends EditorCommandDescriptor,
> =
  IsDefaultEditor<EditorCommandRequiredEditor<TCommand>> extends true
    ? TCommand
    : EditorCommandCapabilities<TEditor> extends EditorCommandCapabilities<
          EditorCommandRequiredEditor<TCommand>
        >
      ? TCommand
      : never;

export type EditorCommandDispatch<TEditor = Editor> = <
  TCommand extends EditorCommandDescriptor,
>(
  command: TCommand & CompatibleEditorCommand<TEditor, TCommand>,
  ...input: [EditorCommandInput<TCommand>] extends [void]
    ? [] | [input: EditorCommandInput<TCommand>]
    : [input: EditorCommandInput<TCommand>]
) => boolean;

/**
 * Dispatch a command in its own update. It answers `undefined` when the editor
 * refuses that update.
 */
export type EditorDirectCommandDispatch<TEditor = Editor> = <
  TCommand extends EditorCommandDescriptor,
>(
  command: TCommand & CompatibleEditorCommand<TEditor, TCommand>,
  ...input: [EditorCommandInput<TCommand>] extends [void]
    ? [] | [input: EditorCommandInput<TCommand>]
    : [input: EditorCommandInput<TCommand>]
) => boolean | undefined;

export type EditorCorrectionTransaction<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> = Pick<
  EditorCoreUpdateTransaction<V>,
  | 'anchor'
  | 'blocks'
  | 'break'
  | 'fragment'
  | 'marks'
  | 'nodes'
  | 'schema'
  | 'selection'
  | 'slice'
  | 'tags'
  | 'text'
> &
  EditorInstalledTransactionGroups<V, TPlugins> & {
    value: EditorStateValueApi<V>;
  };

export type EditorCorrectionEvent = 'children' | 'content' | 'properties';

export type EditorCorrectionQuery<TNode extends Node = Node> =
  | 'root'
  | Readonly<{
      match?(node: TNode, path: Path): boolean;
      type?: NodeTypeSelector;
    }>;

export type EditorCorrectionContext<
  TEditor extends BaseEditor<any, any> = Editor,
> = {
  editor: TEditor;
  entry: NodeEntry;
  tx: EditorCorrectionTransaction<ValueOf<TEditor>, PluginsOf<TEditor>>;
};

export type EditorCorrection<TEditor extends BaseEditor<any, any> = Editor> = {
  correct: (context: EditorCorrectionContext<TEditor>) => void;
  event: EditorCorrectionEvent;
  query?: EditorCorrectionQuery;
};

export type PluginReadFactoryContext<
  TEditor extends BaseEditor<any, any> = Editor,
> = Readonly<{
  editor: TEditor;
  state: EditorStateView<ValueOf<TEditor>, PluginsOf<TEditor>>;
}>;

export type EditorReadMethodRecord = Readonly<{
  [key: string]: EditorReadMethodTree;
}>;

export type EditorReadMethodTree =
  | ((...args: any[]) => unknown)
  | EditorReadMethodRecord;

export type PluginUpdateFactoryContext<
  TEditor extends BaseEditor<any, any> = Editor,
> = Readonly<{
  context: EditorUpdateContext<TEditor>;
  editor: TEditor;
  tx: EditorUpdateTransaction<ValueOf<TEditor>, PluginsOf<TEditor>>;
}>;

export type PluginReadFactory<
  TEditor extends BaseEditor<any, any> = Editor,
  TResult extends EditorReadMethodTree = EditorReadMethodTree,
> = BivariantMethod<[context: PluginReadFactoryContext<TEditor>], TResult>;

export type PluginUpdateFactory<
  TEditor extends BaseEditor<any, any> = Editor,
  TResult = unknown,
> = BivariantMethod<[context: PluginUpdateFactoryContext<TEditor>], TResult>;

/**
 * Runtime storage keyed by the owning plugin name.
 *
 * @internal
 */
export type PluginApiMap = Record<string, unknown>;

export type PluginCandidateEditor<
  TEditor extends BaseEditor<any, any> = Editor,
> = TEditor & {
  plugin: TEditor['plugin'];
};

declare const PLUGIN_REQUIRED_EDITOR: unique symbol;

export type PluginPoint<TValue> = Readonly<{
  id: string;
  of: (value: TValue) => PluginContribution<TValue>;
}>;

/** Contextual installation requirement for one opaque plugin contribution. */
export type PluginContributionInput<TRequiredEditor = unknown> = Readonly<{
  point: Readonly<{ id: string }>;
  /**
   * Contravariant proof of the editor capabilities this value needs.
   *
   * @internal
   */
  [PLUGIN_REQUIRED_EDITOR]?: (editor: TRequiredEditor) => void;
}>;

export type PluginContribution<
  TValue,
  TRequiredEditor = unknown,
> = PluginContributionInput<TRequiredEditor> &
  Readonly<{
    point: PluginPoint<TValue>;
  }>;

/**
 * Resolve host APIs against one stable plugin candidate.
 * API-factory results become visible only after every factory has resolved.
 */
export type PluginApiFactoryContext<
  TEditor extends BaseEditor<any, any> = Editor,
> = Readonly<{
  editor: PluginCandidateEditor<TEditor>;
  getContributions: <TValue>(
    point: PluginPoint<TValue>
  ) => ReadonlyArray<Readonly<TValue>>;
  /** Named view root, or `undefined` for the primary document. */
  root: NamedRootKey | undefined;
}>;

export type PluginApiFactory<
  TEditor extends BaseEditor<any, any> = Editor,
  TResult = unknown,
> = BivariantMethod<[context: PluginApiFactoryContext<TEditor>], TResult>;

export type PluginPortal<TPlugin, V extends Value = Value> = Readonly<{
  api: EditorApiValueFromPlugin<TPlugin>;
  /** Whether this exact descriptor or an adopted descendant is installed. */
  installed: boolean;
  read: EditorReadValueFromPlugin<V, TPlugin>;
  update: EditorDirectUpdate<EditorUpdateValueFromPlugin<V, TPlugin>>;
}>;

export type EditorAnchorApi = <
  TValue extends AnchorValue,
  const TRoot extends RootKey,
>(
  value: TValue,
  options: AnchorOptions<TValue, TRoot>
) => Anchor<TValue>;

export type EditorKeyApi = {
  (node: Descendant): NodeKey;
  (at: Location): NodeKey | null;
};

export type EditorCoreApiGroups = Record<never, never>;

export type PluginCleanupContext = Readonly<{
  reason: 'remove' | 'replace' | 'rollback';
}>;

export type PluginActivationContext = Readonly<{
  /**
   * Register `take`, which claims something outside the editor, such as a
   * listener on a shared document or a network channel, and returns its
   * release. Activation can run in a React render that never commits, so
   * keep `activate` in memory and claim outside resources only here. On an
   * editor from `createEditor`, or a component's editor after React commits
   * it, `take` runs during publication once every `beforePublish` has
   * passed, and a throw rolls the publication back. On a component's editor
   * before that commit, `take` runs at the commit. Each release runs once:
   * when the component unmounts, when the editor is destroyed, or when the
   * plugin is removed, replaced or rolled back. `take` and its release must
   * be synchronous and must not update the editor.
   */
  acquire: (take: () => (context: PluginCleanupContext) => void) => void;
  afterPublish: (callback: () => void) => void;
  /**
   * Initialize against the final document before publication becomes permanent.
   * Must be synchronous. Throwing aborts publication and runs activation cleanup.
   * Document writes are forbidden; take outside resources with `acquire`.
   */
  beforePublish: (callback: () => void) => void;
  pluginName: string;
  /**
   * Drop in-memory state when the plugin is removed, replaced or rolled back,
   * or when the editor is destroyed.
   */
  onCleanup: (cleanup: (context: PluginCleanupContext) => void) => void;
  /** Named view root, or `undefined` for the primary document. */
  root: NamedRootKey | undefined;
  schema: EditorStateSchemaApi;
  signal: AbortSignal;
}>;

export type EditorLifecycleError<TEditor = Editor> =
  | Readonly<{
      cause: unknown;
      editor: TEditor;
      phase: 'cleanup' | 'measure' | 'publish';
      source: 'pagination';
    }>
  | Readonly<{
      cause: unknown;
      editor: TEditor;
      phase:
        | 'mount'
        | 'update'
        | 'focus'
        | 'offsetAt'
        | 'scrollIntoView'
        | 'destroy';
      source: 'external-text';
    }>
  | Readonly<{
      cause: unknown;
      editor: TEditor;
      pluginName: string;
      phase:
        | 'after-commit'
        | 'afterPublish'
        | 'cleanup'
        | 'commit-listener'
        | 'node-change-listener'
        | 'snapshot-listener'
        | 'source-listener'
        | 'text-change-listener';
    }>
  | Readonly<{
      cause: unknown;
      editor: TEditor;
      pluginName: string;
      mimeType: string;
      key: string;
      phase: 'accept' | 'decode' | 'encode';
      source: 'data-transfer-format';
    }>
  | Readonly<{
      cause: unknown;
      direction: 'redo' | 'undo';
      editor: TEditor;
      /**
       * `replay` when the replay could not finish; `observer` when a step
       * after its outcome threw, such as `onHistoryReplay` or focus repair.
       */
      phase: 'observer' | 'replay';
      source: 'history';
    }>
  | Readonly<{
      cause: unknown;
      editor: TEditor;
      /**
       * A session step's first write rejected or answered malformed, its
       * settlement commit threw, or its record faulted after History
       * published the step.
       */
      phase: 'apply';
      source: 'history';
    }>
  | Readonly<{
      cause: Error;
      /** The editable child the renderer left without DOM or a DOM coverage boundary. */
      childPath: Path;
      editor: TEditor;
      /** The element whose `renderElement` omitted the child. */
      element: Element;
      path: Path;
      /**
       * `commit` from the development check after an element renders;
       * `selection-export` from a failed post-commit selection export.
       */
      phase: 'commit' | 'selection-export';
      source: 'render-element';
    }>;

export type EditorLifecycleErrorSink<TEditor = Editor> = (
  error: EditorLifecycleError<TEditor>
) => void;

export type PluginCandidateContext<
  TEditor extends BaseEditor<any, any> = Editor,
> = PluginApiFactoryContext<TEditor> &
  Readonly<{
    name: string;
    schema: EditorStateSchemaApi<ValueOf<TEditor>>;
  }>;

export type EditorCommitContext<TEditor = Editor> = {
  commit: EditorCommit<ValueOf<TEditor>>;
  editor: TEditor;
  snapshot: EditorSnapshot<ValueOf<TEditor>>;
};

export type EditorCommitHandler<TEditor = Editor> = (
  context: EditorCommitContext<TEditor>
) => void;

export type EditorTransactionChangeContext<TEditor = Editor> = Readonly<{
  after: EditorDocumentValue<ValueOf<TEditor>>;
  before: EditorDocumentValue<ValueOf<TEditor>>;
  change: DocumentChange;
  /** Lazy final-coordinate document-change queries for this transaction step. */
  changed: EditorTransactionChanged;
  editor: TEditor;
  selectionAfter: Selection;
  selectionAfterRoot: NamedRootKey | undefined;
  selectionBefore: Selection;
  selectionBeforeRoot: NamedRootKey | undefined;
  tx: EditorUpdateTransaction<ValueOf<TEditor>, PluginsOf<TEditor>>;
}>;

export type EditorTransactionChangeHandler<TEditor = Editor> = (
  context: EditorTransactionChangeContext<TEditor>
) => void;

export type EditorNodeChangeKind = 'insert' | 'move' | 'remove' | 'update';

export type EditorNodeChangeContext<TEditor = Editor> = {
  commit: EditorCommit<ValueOf<TEditor>>;
  editor: TEditor;
  kind: EditorNodeChangeKind;
  node: DescendantIn<ValueOf<TEditor>> | null;
  path: Path;
  previousPath: Path | null;
  previousNode: DescendantIn<ValueOf<TEditor>> | null;
  /** Named changed root, or `undefined` for the primary document. */
  root: NamedRootKey | undefined;
};

export type EditorTextChangeContext<TEditor = Editor> = {
  commit: EditorCommit<ValueOf<TEditor>>;
  editor: TEditor;
  node: DescendantIn<ValueOf<TEditor>> | null;
  path: Path;
  previousPath: Path;
  previousText: string;
  /** Named changed root, or `undefined` for the primary document. */
  root: NamedRootKey | undefined;
  text: string;
};

export type EditorNodeChangeHandler<TEditor = Editor> = (
  context: EditorNodeChangeContext<TEditor>
) => void;

export type EditorTextChangeHandler<TEditor = Editor> = (
  context: EditorTextChangeContext<TEditor>
) => void;

export type PluginChangeHandlers<TEditor = Editor> = Readonly<{
  commit?: EditorCommitHandler<TEditor>;
  nodeChange?: EditorNodeChangeHandler<TEditor>;
  textChange?: EditorTextChangeHandler<TEditor>;
  transactionChange?: EditorTransactionChangeHandler<TEditor>;
}>;

export type PluginSchemaFactoryContext = Readonly<{
  name: string;
}>;

export type PluginSchemaFactory = (
  context: PluginSchemaFactoryContext
) => EditorSchemaDeclaration;

// Non-exported `declare class` brands use getters, not fields: Playwright's
// Babel runs its class-field transform on them before stripping them, and
// throws on any field there.

/**
 * Erased runtime descriptor reference. Exact author capabilities live only in
 * `Plugin<D>`'s private invariant witness.
 */
declare class PrivatePluginReferenceBrand {
  protected get pluginReference(): true;
}

export type PluginReference = Readonly<{
  enabled?: boolean;
  name: string;
}> &
  PrivatePluginReferenceBrand;

type PluginShallowReference = Readonly<{
  enabled?: boolean;
  name: string;
}>;

export type PluginDefinition = Readonly<{
  api?: unknown;
  activate?: true;
  commands?: true;
  conflicts?: readonly PluginShallowReference[];
  contributions?: true;
  corrections?: true;
  dependencies?: readonly PluginShallowReference[];
  effectTypes?: true;
  enabled?: boolean;
  name: string;
  on?: true;
  read?: unknown;
  readMiddleware?: true;
  schema?: EditorSchemaDeclaration;
  stateFields?: true;
  update?: unknown;
  validate?: true;
}>;

declare class PrivatePluginWitness<TWitness> {
  protected get witness(): TWitness;
}

type PluginWitnessOf<TPlugin> =
  TPlugin extends PrivatePluginWitness<infer TWitness> ? TWitness : never;

type PluginCapabilityOf<TPlugin> = TPlugin extends unknown
  ? [PluginWitnessOf<TPlugin>] extends [never]
    ? TPlugin extends PluginDefinition
      ? TPlugin
      : never
    : PluginWitnessOf<TPlugin> extends {
          capability: infer TCapability;
        }
      ? TCapability
      : never
  : never;

type PluginInternalDefinitionOf<TPlugin> = TPlugin extends unknown
  ? [PluginWitnessOf<TPlugin>] extends [never]
    ? never
    : PluginWitnessOf<TPlugin> extends {
          internalDefinition: (
            definition: infer TDefinition
          ) => infer TDefinition;
        }
      ? TDefinition
      : never
  : never;

type PluginDependencyReferences<TInput> = TInput extends readonly unknown[]
  ? {
      readonly [TIndex in keyof TInput]: PluginShallowReferenceOf<
        TInput[TIndex]
      >;
    }
  : never;

type PluginPublicDefinition<TDefinition> = Readonly<{
  [TKey in keyof TDefinition]: TKey extends 'conflicts' | 'dependencies'
    ? PluginDependencyReferences<TDefinition[TKey]>
    : TDefinition[TKey];
}>;

export type DefinitionOf<TPlugin> = TPlugin extends unknown
  ? PluginWitnessOf<TPlugin> extends {
      definition: (definition: infer TDefinition) => infer TDefinition;
    }
    ? TDefinition
    : never
  : never;

type PluginCapabilityFromPublicDefinition<TDefinition> = Readonly<
  Pick<
    TDefinition,
    Extract<
      keyof TDefinition,
      'api' | 'enabled' | 'name' | 'read' | 'schema' | 'update'
    >
  >
>;

type PluginCapabilityDefinition<TDefinition> =
  PluginCapabilityFromPublicDefinition<PluginPublicDefinition<TDefinition>>;

/** Shallow public reference to an plugin dependency. */
export interface PluginDependencyReference extends PrivatePluginReferenceBrand {
  readonly enabled?: boolean;
  readonly name: string;
}

type PluginDependencyContract = Readonly<{
  direct: PluginDefinition;
  installed: unknown;
}>;

declare class PrivatePluginDependencyWitness<TContract> {
  protected get dependencyContract(): TContract;
}

/**
 * Named declaration carrier for one finite dependency contract.
 *
 */
export interface PluginDependencyContractReference<
  in out TContract extends PluginDependencyContract,
>
  extends
    PluginDependencyReference,
    PrivatePluginDependencyWitness<TContract> {}

type PluginDependencyContractOf<TReference> =
  TReference extends PrivatePluginDependencyWitness<
    infer TContract extends PluginDependencyContract
  >
    ? TContract
    : never;

type PluginShallowReferenceFromDefinition<TDefinition> = Readonly<{
  name: TDefinition extends {
    name: infer TName extends string;
  }
    ? TName
    : string;
}> &
  (TDefinition extends {
    enabled: infer TEnabled extends boolean;
  }
    ? Readonly<{ enabled: TEnabled }>
    : Readonly<Record<never, never>>) &
  PrivatePluginReferenceBrand;

type PluginShallowReferenceOf<TReference> =
  PluginDependencyContractOf<TReference> extends infer TContract
    ? TContract extends PluginDependencyContract
      ? PluginShallowReferenceFromDefinition<TContract['direct']>
      : PluginShallowReferenceFromDefinition<TReference>
    : PluginShallowReferenceFromDefinition<TReference>;

type PluginInstalledFromReference<TReference> =
  PluginDependencyContractOf<TReference> extends infer TContract
    ? TContract extends PluginDependencyContract
      ? TContract['installed']
      : never
    : never;

type PluginDirectFromReference<TReference> =
  PluginDependencyContractOf<TReference> extends infer TContract
    ? TContract extends PluginDependencyContract
      ? TContract['direct']
      : never
    : never;

type PluginRequirementNames<TRequirement> = TRequirement extends unknown
  ? TRequirement extends { name: infer TName extends PropertyKey }
    ? TName
    : never
  : never;

type PluginExcludeRequirementNames<
  TRequirement,
  TNames extends PropertyKey,
> = TRequirement extends unknown
  ? TRequirement extends { name: infer TName extends PropertyKey }
    ? TName extends TNames
      ? never
      : TRequirement
    : TRequirement
  : never;

type PluginRequirementsFromReferences<TReferences extends readonly unknown[]> =
  number extends TReferences['length']
    ? PluginInstalledFromReference<TReferences[number]>
    : TReferences extends readonly [
          ...infer TPrevious extends readonly unknown[],
          infer TLast,
        ]
      ? PluginInstalledFromReference<TLast> extends infer TInstalledLast
        ?
            | TInstalledLast
            | PluginExcludeRequirementNames<
                PluginRequirementsFromReferences<TPrevious>,
                PluginRequirementNames<PluginDirectFromReference<TLast>>
              >
        : never
      : never;

type PluginRequirementsOf<TPlugin> = TPlugin extends unknown
  ? [PluginDependencyContractOf<TPlugin>] extends [never]
    ? PluginInternalDefinitionOf<TPlugin> extends {
        dependencies: infer TDependencies extends readonly unknown[];
      }
      ? PluginRequirementsFromReferences<TDependencies>
      : never
    : PluginDependencyContractOf<TPlugin>['installed']
  : never;

type ResolvedPluginTypeProvider<TPlugin> = TPlugin extends unknown
  ? TPlugin extends PluginTypeProvider<infer TProvider extends PluginTypeLambda>
    ? PluginTypeProvider<TProvider>
    : Readonly<Record<never, never>>
  : never;

type EditorSchemaPluginProviderOf<TPlugin> = TPlugin extends unknown
  ? TPlugin extends EditorSchemaPluginProvider<infer TSchema>
    ? EditorSchemaPluginProvider<TSchema>
    : Readonly<Record<never, never>>
  : never;

/**
 * Preserve only one plugin's finite type-provider projection.
 *
 */
export type PluginTypeProviderOf<TPlugin> = ResolvedPluginTypeProvider<TPlugin>;

type PluginDirectCapability<TPlugin> = TPlugin extends unknown
  ? PluginCapabilityOf<TPlugin> extends infer TCapability extends
      PluginDefinition
    ? TCapability &
        ResolvedPluginTypeProvider<TPlugin> &
        EditorSchemaPluginProviderOf<TPlugin>
    : never
  : never;

type PluginDirectDependencyCapability<TPlugin> = TPlugin extends unknown
  ? PluginCapabilityOf<TPlugin> extends infer TCapability extends
      PluginDefinition
    ? TCapability extends { enabled: false }
      ? Readonly<Pick<TCapability, 'enabled' | 'name'>>
      : PluginDirectCapability<TPlugin>
    : never
  : never;

type PluginInstallRequirement<TPlugin> = TPlugin extends unknown
  ? PluginCapabilityOf<TPlugin> extends { enabled: false }
    ? never
    : PluginDirectCapability<TPlugin> extends infer TDirect
      ?
          | TDirect
          | PluginExcludeRequirementNames<
              PluginRequirementsOf<TPlugin>,
              PluginRequirementNames<TDirect>
            >
      : never
  : never;

type PluginDependencyContractFor<TPlugin> = TPlugin extends unknown
  ? [PluginDependencyContractOf<TPlugin>] extends [never]
    ? Readonly<{
        direct: PluginDirectDependencyCapability<TPlugin>;
        installed: PluginInstallRequirement<TPlugin>;
      }>
    : PluginDependencyContractOf<TPlugin>
  : never;

/**
 * Compact install contract for one direct dependency.
 *
 */
export type PluginDependencyReferenceFor<TPlugin> = TPlugin extends unknown
  ? PluginDependencyContractReference<PluginDependencyContractFor<TPlugin>>
  : never;

/**
 * Finite installed capability carried by one dependency reference.
 *
 */
export type PluginInstalledCapabilitiesOf<TReference> =
  PluginDependencyContractOf<TReference> extends infer TContract
    ? TContract extends Readonly<{ installed: infer TInstalled }>
      ? TInstalled
      : never
    : never;

type PluginRuntimeReferences<TInput> = TInput extends readonly unknown[]
  ? {
      readonly [TIndex in keyof TInput]: PluginShallowReferenceOf<
        TInput[TIndex]
      >;
    }
  : never;

type PluginRuntimeField<
  TDefinition,
  TKey extends keyof TDefinition,
> = TKey extends 'conflicts' | 'dependencies'
  ? PluginRuntimeReferences<TDefinition[TKey]>
  : TKey extends 'enabled' | 'name' | 'schema'
    ? TDefinition[TKey]
    : unknown;

/**
 * Exact type witness without public runtime descriptor fields.
 *
 * The factory defers definition expansion until a consumer reads the witness.
 *
 */
export type PluginWitnessFor<
  TDefinitionFactory extends () => PluginDefinition,
> = PrivatePluginWitness<{
  capability: PluginCapabilityDefinition<ReturnType<TDefinitionFactory>>;
  definition: (
    definition: PluginPublicDefinition<ReturnType<TDefinitionFactory>>
  ) => PluginPublicDefinition<ReturnType<TDefinitionFactory>>;
  internalDefinition: (
    definition: ReturnType<TDefinitionFactory>
  ) => ReturnType<TDefinitionFactory>;
}>;

export type Plugin<TDefinition extends PluginDefinition> = Readonly<{
  [TKey in keyof TDefinition]: PluginRuntimeField<TDefinition, TKey>;
}> &
  PluginWitnessFor<() => TDefinition> &
  PrivatePluginReferenceBrand;

/** Complete schema descriptor returned by `defineEditorSchema`. */
export type SchemaPlugin<TDefinition extends PluginDefinition> =
  Plugin<TDefinition>;

/**
 * Contextually typed author input. `definePlugin` normalizes this
 * callback-rich shape to the compact definition carried by `DefinitionOf`.
 */
export type PluginDefinitionInput<
  TEditor extends BaseEditor<any, any> = BaseEditor<any>,
> = {
  enabled?: boolean;
  dependencies?: readonly PluginReference[];
  conflicts?: readonly PluginReference[];
  schema?: EditorSchemaDeclaration | PluginSchemaFactory;
  api?: PluginApiFactory<TEditor>;
  read?: PluginReadFactory<TEditor>;
  update?: PluginUpdateFactory<TEditor>;
  readMiddleware?: PluginReadMiddlewareFactory<TEditor>;
  commands?: (
    context: PluginCommandContext<TEditor>
  ) => ReadonlyArray<EditorCommandRegistration<TEditor>>;
  corrections?: ReadonlyArray<EditorCorrection<TEditor>>;
  stateFields?: ReadonlyArray<EditorStateField<any>>;
  effectTypes?: readonly EditorEffectType[];
  contributions?: ReadonlyArray<PluginContributionInput<NoInfer<TEditor>>>;
  on?: PluginChangeHandlers<TEditor>;
  activate?: (
    context: PluginActivationContext & Readonly<{ editor: TEditor }>
  ) => void;
  validate?: BivariantMethod<[context: PluginCandidateContext<TEditor>], void>;
};

export type PluginInput = PluginReference | readonly PluginReference[];

export type EditorSelectionMapContext = Readonly<{
  mapPoint: (
    point: Point,
    options?: {
      association?: 'backward' | 'forward';
      deletion?: 'drop' | 'nearest';
    }
  ) => Point | null;
  mapPath: (
    path: Path,
    options?: {
      association?: 'backward' | 'forward';
      deletion?: 'drop' | 'nearest';
    }
  ) => Path | null;
  mapRange: (
    range: Range,
    options?: {
      association?: 'backward' | 'forward' | 'inward' | 'outward';
      deletion?: 'drop' | 'nearest';
    }
  ) => Range | null;
  /** Named mapped root, or `undefined` for the primary document. */
  root: NamedRootKey | undefined;
}>;

export type PluginTypes = {
  api?: Record<string, unknown>;
  read?: EditorReadMethodTree;
  update?: Record<string, unknown>;
};

/** Type lambda for value-sensitive plugin capabilities. */
export interface PluginTypeLambda {
  readonly input: Value;
  readonly output: PluginTypes;
}

/** Fixed capabilities contributed by an plugin regardless of editor value. */
export interface PluginCapabilities<TOutput extends PluginTypes> {
  readonly input: Value;
  readonly output: TOutput;
}

export declare class PluginTypeProvider<TProvider extends PluginTypeLambda> {
  protected readonly pluginTypes: TProvider;
}

type UnionToIntersection<T> = (
  T extends unknown ? (value: T) => void : never
) extends (value: infer TIntersection) => void
  ? TIntersection
  : never;

type PluginName<TPlugin> = TPlugin extends {
  name: infer TName extends PropertyKey;
}
  ? TName
  : never;

type EditorLiteralPluginName<TPlugin> =
  PluginName<TPlugin> extends infer TName
    ? TName extends string
      ? string extends TName
        ? never
        : TName
      : TName extends number
        ? number extends TName
          ? never
          : TName
        : TName extends symbol
          ? symbol extends TName
            ? never
            : TName
          : never
    : never;

type IsEqual<TLeft, TRight> =
  (<T>() => T extends TLeft ? 1 : 2) extends <T>() => T extends TRight ? 1 : 2
    ? true
    : false;

type PluginEnabled<TPlugin> = TPlugin extends {
  enabled: infer TEnabled;
}
  ? IsEqual<TEnabled, false> extends true
    ? never
    : TPlugin
  : TPlugin;

type PluginNames<TPlugins extends readonly unknown[]> =
  TPlugins[number] extends infer TPlugin
    ? EditorLiteralPluginName<TPlugin>
    : never;

type EditorResolvedPluginAndDependencies<TPlugin> =
  PluginEnabled<TPlugin> extends infer TEnabled
    ? [TEnabled] extends [never]
      ? readonly []
      : readonly [PluginRequirementsOf<TEnabled> | TEnabled]
    : readonly [];

type EditorResolvedArrayPluginAndDependencies<TPlugin> =
  PluginEnabled<TPlugin> extends infer TEnabled
    ? TEnabled extends unknown
      ? PluginRequirementsOf<TEnabled> | TEnabled
      : never
    : never;

// TypeScript absorbs fixed elements into an `any` or `unknown` rest element's
// union, so `TPlugins[number]` of `[...any[], DOMPlugin]` is `any`.
type EditorResolvedVariadicPlugins<TPlugins extends readonly unknown[]> =
  TPlugins extends readonly [
    infer TFirst,
    ...infer TRest extends readonly unknown[],
  ]
    ? readonly [
        ...EditorResolvedInstalledPlugins<readonly [TFirst]>,
        ...EditorResolvedVariadicPlugins<TRest>,
      ]
    : TPlugins extends readonly [
          ...infer TRest extends readonly unknown[],
          infer TLast,
        ]
      ? readonly [
          ...EditorResolvedVariadicPlugins<TRest>,
          ...EditorResolvedInstalledPlugins<readonly [TLast]>,
        ]
      : unknown extends TPlugins[number]
        ? readonly []
        : ReadonlyArray<
            EditorResolvedArrayPluginAndDependencies<TPlugins[number]>
          >;

export type EditorResolvedInstalledPlugins<
  TPlugins extends readonly unknown[],
> = number extends TPlugins['length']
  ? EditorResolvedVariadicPlugins<TPlugins>
  : TPlugins extends readonly []
    ? readonly []
    : TPlugins extends readonly [
          infer TFirst,
          ...infer TRest extends readonly unknown[],
        ]
      ? [PluginName<TFirst>] extends [never]
        ? EditorResolvedInstalledPlugins<TRest>
        : [EditorLiteralPluginName<TFirst>] extends [never]
          ? PluginEnabled<TFirst> extends never
            ? EditorResolvedInstalledPlugins<TRest>
            : [
                ...EditorResolvedPluginAndDependencies<TFirst>,
                ...EditorResolvedInstalledPlugins<TRest>,
              ]
          : EditorLiteralPluginName<TFirst> extends PluginNames<TRest>
            ? EditorResolvedInstalledPlugins<TRest>
            : PluginEnabled<TFirst> extends never
              ? EditorResolvedInstalledPlugins<TRest>
              : [
                  ...EditorResolvedPluginAndDependencies<TFirst>,
                  ...EditorResolvedInstalledPlugins<TRest>,
                ]
      : readonly [];

type EditorDefinitionSlot<TPlugin, TSlot extends 'api' | 'read' | 'update'> =
  PluginCapabilityOf<TPlugin> extends infer TDefinition
    ? TDefinition extends object
      ? TSlot extends keyof TDefinition
        ? TDefinition[TSlot]
        : unknown
      : unknown
    : unknown;

type EditorProvidedTypesFromPlugin<V extends Value, TPlugin> =
  IsAny<TPlugin> extends true
    ? never
    : TPlugin extends PluginTypeProvider<
          infer TProvider extends PluginTypeLambda
        >
      ? (TProvider & Readonly<{ input: V }>)['output']
      : never;

type EditorProvidedSlot<
  V extends Value,
  TPlugin,
  TSlot extends keyof PluginTypes,
> =
  EditorProvidedTypesFromPlugin<V, TPlugin> extends infer TTypes
    ? TTypes extends object
      ? TSlot extends keyof TTypes
        ? NonNullable<TTypes[TSlot]>
        : never
      : never
    : never;

type EditorReadGroupsFromPlugin<
  V extends Value,
  TPlugin,
> = TPlugin extends unknown
  ? EditorProvidedSlot<V, TPlugin, 'read'> extends infer TProvidedState
    ? [TProvidedState] extends [never]
      ? EditorDefinitionSlot<TPlugin, 'read'> extends infer TRead
        ? [unknown] extends [TRead]
          ? never
          : EditorLiteralPluginName<TPlugin> extends infer TName extends
                PropertyKey
            ? { [K in TName]: TRead }
            : never
        : never
      : TProvidedState
    : never
  : never;

type EditorUpdateGroupsFromPlugin<
  V extends Value,
  TPlugin,
> = TPlugin extends unknown
  ? EditorProvidedSlot<V, TPlugin, 'update'> extends infer TProvidedTx
    ? [TProvidedTx] extends [never]
      ? EditorDefinitionSlot<TPlugin, 'update'> extends infer TUpdate
        ? [unknown] extends [TUpdate]
          ? never
          : EditorLiteralPluginName<TPlugin> extends infer TName extends
                PropertyKey
            ? { [K in TName]: TUpdate }
            : never
        : never
      : TProvidedTx
    : never
  : never;

type EditorApiGroupsFromPlugin<TPlugin> = TPlugin extends unknown
  ? EditorProvidedSlot<Value, TPlugin, 'api'> extends infer TProvidedApi
    ? [TProvidedApi] extends [never]
      ? EditorDefinitionSlot<TPlugin, 'api'> extends infer TApi
        ? [unknown] extends [TApi]
          ? never
          : EditorLiteralPluginName<TPlugin> extends infer TName extends
                PropertyKey
            ? { [K in TName]: TApi }
            : never
        : never
      : TProvidedApi
    : never
  : never;

export type EditorInstalledReadGroups<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> =
  IsAny<TPlugins> extends true
    ? Record<string, any>
    : UnionToIntersection<
        EditorReadGroupsFromPlugin<
          V,
          EditorResolvedInstalledPlugins<TPlugins>[number]
        >
      >;

export type EditorInstalledUpdateGroups<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
> =
  IsAny<TPlugins> extends true
    ? Record<string, any>
    : UnionToIntersection<
        EditorUpdateGroupsFromPlugin<
          V,
          EditorResolvedInstalledPlugins<TPlugins>[number]
        >
      >;

type EditorInstalledTransactionGroups<
  V extends Value,
  TPlugins extends readonly unknown[],
  TRead = EditorInstalledReadGroups<V, TPlugins>,
  TUpdate = EditorInstalledUpdateGroups<V, TPlugins>,
> = Omit<TRead, keyof TUpdate> & {
  [K in keyof TUpdate]: K extends keyof TRead
    ? TRead[K] extends Record<string, unknown>
      ? TUpdate[K] extends Record<string, unknown>
        ? Omit<TRead[K], keyof TUpdate[K]> & TUpdate[K]
        : TUpdate[K]
      : TUpdate[K]
    : TUpdate[K];
};

type EditorTransactionGroupFromPlugin<
  V extends Value,
  TPlugin,
> = TPlugin extends { name: infer TName extends PropertyKey }
  ? TName extends keyof EditorInstalledTransactionGroups<V, readonly [TPlugin]>
    ? EditorInstalledTransactionGroups<V, readonly [TPlugin]>[TName]
    : never
  : never;

type DynamicEditorTransactionPluginGroup = {
  readonly [name: string]: DynamicEditorTransactionPluginGroup;
} & ((...args: unknown[]) => unknown);

type EditorTransactionPluginPortal<V extends Value, TGroups> = {
  <const TPlugin extends PluginReference>(
    plugin: TPlugin
  ): EditorTransactionGroupFromPlugin<V, TPlugin>;
  <const TName extends Extract<keyof TGroups, string>>(
    name: TName
  ): TGroups[TName];
  (name: string): DynamicEditorTransactionPluginGroup;
};

type EditorSpecTransactionPluginPortal<V extends Value, TGroups> = {
  <const TPlugin extends PluginReference>(
    plugin: TPlugin
  ): StripTxOnly<EditorTransactionGroupFromPlugin<V, TPlugin>>;
  <const TName extends Extract<keyof TGroups, string>>(
    name: TName
  ): TGroups[TName];
  (name: string): DynamicEditorTransactionPluginGroup;
};

export type EditorInstalledApiGroups<
  TPlugins extends readonly unknown[] = readonly [],
> =
  IsAny<TPlugins> extends true
    ? Record<string, any>
    : UnionToIntersection<
        EditorApiGroupsFromPlugin<
          EditorResolvedInstalledPlugins<TPlugins>[number]
        >
      >;

export type EditorApiValueFromPlugin<TPlugin> =
  EditorApiGroupsFromPlugin<TPlugin> extends infer TApi
    ? TPlugin extends { name: infer TName }
      ? TName extends keyof TApi
        ? TApi[TName]
        : never
      : never
    : never;

export type EditorReadValueFromPlugin<V extends Value, TPlugin> =
  EditorReadGroupsFromPlugin<V, TPlugin> extends infer TRead
    ? TPlugin extends { name: infer TName }
      ? TName extends keyof TRead
        ? TRead[TName]
        : never
      : never
    : never;

export type EditorUpdateValueFromPlugin<V extends Value, TPlugin> =
  EditorUpdateGroupsFromPlugin<V, TPlugin> extends infer TUpdate
    ? TPlugin extends { name: infer TName }
      ? TName extends keyof TUpdate
        ? TUpdate[TName]
        : never
      : never
    : never;

export type RegisteredPlugin = {
  conflicts: readonly PluginReference[];
  dependencies: readonly PluginReference[];
  descriptor: PluginReference;
  name: string;
  order: number;
  requiredBy: ReadonlySet<PluginReference>;
};

export type PluginRegistry = {
  commands: Readonly<{
    byDescriptor: ReadonlyMap<
      object,
      Readonly<{
        descriptor: object;
        entries: readonly unknown[];
        hasAround: boolean;
        id: string;
      }>
    >;
    byId: ReadonlyMap<string, object>;
    revision: number;
  }>;
  commitListeners: Set<EditorCommitListener>;
  contributions: Map<object, readonly unknown[]>;
  dependencyOrder: readonly PluginReference[];
  plugins: Map<string, RegisteredPlugin>;
  pluginsByDescriptor: ReadonlyMap<PluginReference, RegisteredPlugin>;
  nodeChangeListeners: Set<EditorNodeChangeHandler>;
  reads: Readonly<{
    byDescriptor: ReadonlyMap<
      object,
      Readonly<{
        descriptor: object;
        entries: readonly unknown[];
        id: string;
      }>
    >;
    byId: ReadonlyMap<string, object>;
    revision: number;
  }>;
  corrections: Map<string, EditorCorrection>;
  stateGroups: Map<string, unknown>;
  textChangeListeners: Set<EditorTextChangeHandler>;
  txGroups: Map<string, unknown>;
};

export type EditorCommitListener<V extends Value = Value> = BivariantMethod<
  [commit: EditorCommit<V>, snapshot: EditorSnapshot<V>],
  void
>;

export type TopLevelRuntimeRange = readonly [number, number];

export type EditorCommitChangeKind =
  | 'configuration'
  | 'document'
  | 'marks'
  | 'properties'
  | 'records'
  | 'replace'
  | 'root-order'
  | 'selection'
  | 'snapshot'
  | 'state'
  | 'structure'
  | 'text';

/** One record created, updated, or dropped in a commit. */
export type EditorCommitRecordDelta = Readonly<{
  action: 'drop' | 'patch' | 'put';
  changedFields: readonly string[];
  id: string;
  recordSet: string;
  scope: SchemaRecordScope;
}>;

export type EditorCommitRuntimeChangeKind =
  | 'decoration'
  | 'node'
  | 'path'
  /** Runtime node identities added to or removed from a document root. */
  | 'presence'
  | 'selection'
  | 'text';

/** Lazy commit queries derived from canonical changes and snapshot indexes. */
export type EditorCommitChanged = {
  /**
   * The anchors whose stored value this commit changed, except those released
   * before commit listeners run. A view's commit lists the stored commit's
   * anchors.
   */
  anchors: () => ReadonlyArray<
    ReadonlyAnchor<Path> | ReadonlyAnchor<Point> | ReadonlyAnchor<Range>
  >;
  has: <TRoot extends RootKey>(
    kind: EditorCommitChangeKind,
    root?: NamedRootKey<TRoot>
  ) => boolean;
  /**
   * Whether any document root has this change kind. A record write counts as
   * a `document` and `snapshot` change too, since records hold no root.
   */
  hasAny: (kind: EditorCommitChangeKind) => boolean;
  /**
   * Whether this key has this change kind in `root`, where `undefined` means
   * the primary document. A key that left the root, or whose root the commit
   * deleted, reports `'presence'` there, not `'path'`. For `'path'` and
   * `'presence'`, a root whose children the commit did not change answers
   * `false` without reading any index.
   */
  hasNodeKey: <TRoot extends RootKey>(
    nodeKey: NodeKey,
    kind: EditorCommitRuntimeChangeKind,
    root: NamedRootKey<TRoot> | undefined
  ) => boolean;
  /** Final-coordinate paths touching changed ranges in one document root. */
  paths: <TRoot extends RootKey>(root?: NamedRootKey<TRoot>) => readonly Path[];
  /**
   * Record mutations published by this commit, optionally narrowed to one
   * record set. Includes both document-scoped and session-scoped record sets,
   * excluding internal engine sets.
   */
  records: (
    set?: string | RecordSetHandle
  ) => readonly EditorCommitRecordDelta[];
  nodeKeys: <TRoot extends RootKey>(
    kind: EditorCommitRuntimeChangeKind,
    root?: NamedRootKey<TRoot>
  ) => readonly NodeKey[];
  /** Node keys with this change kind across every document root. */
  nodeKeysAll: (kind: EditorCommitRuntimeChangeKind) => readonly NodeKey[];
  /**
   * The named roots whose place this commit changed, as `read.roots()` lists
   * places: each root whose owners changed, such as the root of a deleted
   * board or the roots two boards swapped, and each root whose `top` now sits
   * in another top-level page block, such as the roots of a board moved into
   * a group. An insert or delete above an owner that adds or removes no owner
   * only shifts its path, so it names no root and reads no owner.
   */
  rootPlacements: () => readonly NamedRootKey[];
  topLevelRanges: <TRoot extends RootKey>(
    root?: NamedRootKey<TRoot>
  ) => readonly TopLevelRuntimeRange[];
};

export type EditorTransactionDocumentChangeKind =
  | 'properties'
  | 'structure'
  | 'text';

export type EditorTransactionTopLevelRange = Readonly<{
  /** Inclusive top-level window in the final transaction-step document. */
  after: TopLevelRuntimeRange | null;
  /** Inclusive top-level window in the transaction-step source document. */
  before: TopLevelRuntimeRange | null;
}>;

/**
 * One node a step took out of a root: its key is in the root's index before
 * the step and not after it. A node the step moves, splits or wraps keeps its
 * key, and so do the children of a node it unwraps or merges into another. A
 * step with no structure change can remove a node too, as `replace` does when
 * it gives the new node a new key.
 */
export type EditorTransactionRemoved = Readonly<{
  key: NodeKey;
  /** The node as it stood before the step. Each descendant that left has its
   *  own entry. */
  node: Descendant;
  /** Where the node's start lands in the step's result, as a child index of
   *  its nearest ancestor the step kept: right after the nearest earlier
   *  sibling the step kept, of the node or of an ancestor the step removed,
   *  when that sibling is still a child of that ancestor; else the count of
   *  that ancestor's children that start before where the node's start
   *  lands. The last index may equal the ancestor's child count. */
  path: Path;
}>;

/** Lazy semantic queries over one transaction-local document change. */
export type EditorTransactionChanged = {
  has: <TRoot extends RootKey>(
    kind: EditorTransactionDocumentChangeKind,
    root?: NamedRootKey<TRoot>
  ) => boolean;
  /** Final-coordinate paths touching changed ranges in one document root. */
  paths: <TRoot extends RootKey>(root?: NamedRootKey<TRoot>) => readonly Path[];
  /** The nodes the step took out of one document root. */
  removed: <TRoot extends RootKey>(
    root?: NamedRootKey<TRoot>
  ) => readonly EditorTransactionRemoved[];
  /** Bounded before/after top-level windows for each changed range. */
  topLevelRanges: <TRoot extends RootKey>(
    root?: NamedRootKey<TRoot>
  ) => readonly EditorTransactionTopLevelRange[];
};

export type EditorCommit<V extends Value = Value> = Readonly<{
  annotations: Readonly<Record<string, unknown>>;
  after: EditorSnapshot<V>;
  author?: string;
  before: EditorSnapshot<V>;
  changed: EditorCommitChanged;
  changes: DocumentChange;
  inverseChanges: DocumentChange;
  dirtyStateKeys: readonly string[];
  effects: readonly EditorEffect[];
  origin?: string;
  previousVersion: number;
  selectionAfter: Selection;
  /** Named selection root, or `undefined` for the primary document. */
  selectionAfterRoot: NamedRootKey | undefined;
  selectionBefore: Selection;
  /** Named selection root, or `undefined` for the primary document. */
  selectionBeforeRoot: NamedRootKey | undefined;
  selectionChanged: boolean;
  tags: readonly EditorUpdateTag[];
  version: number;
}>;

export interface EditorAboveOptions<
  T extends Ancestor,
  TType extends NodeTypeSelector | undefined = NodeTypeSelector | undefined,
> {
  at?: Location;
  match?: NodeMatch<T>;
  type?: TType;
  mode?: MaximizeMode;
  voids?: boolean;
}

export interface EditorBlockOptions<
  T extends Element = Element,
  TType extends NodeTypeSelector | undefined = NodeTypeSelector | undefined,
> {
  at?: Location;
  match?: NodeMatch<T>;
  type?: TType;
  mode?: MaximizeMode;
  voids?: boolean;
}

export interface EditorAfterOptions {
  distance?: number;
  unit?: TextUnitAdjustment;
  voids?: boolean;
}

export interface EditorBeforeOptions {
  /**
   * Return the point after the matched text or predicate instead of the point
   * before it.
   */
  afterMatch?: boolean;
  distance?: number;
  /** Return the current block start when a match is not found before crossing blocks. */
  matchBlockStart?: boolean;
  /** Interpret `matchString` entries as regular expressions. */
  matchByRegex?: boolean;
  /** Lookup backward until one of these strings is matched. */
  matchString?: readonly string[] | string;
  /** Lookup backward until this predicate returns true. */
  match?: (value: {
    at: Location;
    beforePoint: Point;
    beforeString: string;
  }) => boolean;
  /** Continue looking past non-matching text until block start. */
  skipInvalid?: boolean;
  unit?: TextUnitAdjustment;
  voids?: boolean;
}

export interface EditorDirectedDeletionOptions {
  unit?: TextUnit;
}

export interface EditorElementReadOnlyOptions {
  at?: Location;
  mode?: MaximizeMode;
  voids?: boolean;
}

/** Options for deleting a slice of selected or targeted content. */
export interface EditorSliceDeletionOptions {
  at?: Location;
  direction?: TextDirection;
}

export interface EditorIsEditorOptions {
  deep?: boolean;
}

export interface EditorLeafOptions {
  depth?: number;
  edge?: LeafEdge;
}

export interface EditorLevelsOptions<
  T extends Node,
  TType extends NodeTypeSelector | undefined = NodeTypeSelector | undefined,
> {
  at?: Location;
  match?: NodeMatch<T>;
  type?: TType;
  reverse?: boolean;
  voids?: boolean;
}

export interface EditorLastOptions {
  level?: number;
}

export interface EditorNextOptions<
  T extends Descendant,
  TType extends NodeTypeSelector | undefined = NodeTypeSelector | undefined,
> {
  at?: Location;
  from?: 'after' | 'child';
  match?: NodeMatch<T>;
  type?: TType;
  mode?: SelectionMode;
  voids?: boolean;
}

export interface EditorNodeOptions {
  depth?: number;
  edge?: LeafEdge;
}

export interface EditorNodesOptions<
  T extends Node,
  TType extends NodeTypeSelector | undefined = NodeTypeSelector | undefined,
> {
  at?: Location | NodeSelection | Span;
  match?: NodeMatch<T>;
  type?: TType;
  mode?: SelectionMode;
  universal?: boolean;
  reverse?: boolean;
  voids?: boolean;
  pass?: (entry: NodeEntry) => boolean;
}

export interface EditorParentOptions<
  T extends Ancestor = Ancestor,
  TType extends NodeTypeSelector | undefined = NodeTypeSelector | undefined,
> {
  depth?: number;
  edge?: LeafEdge;
  match?: NodeMatch<T>;
  type?: TType;
}

export interface EditorPathOptions {
  depth?: number;
  edge?: LeafEdge;
}

export interface EditorPointOptions {
  edge?: LeafEdge;
}

export interface EditorPositionsOptions {
  at?: Location;
  unit?: TextUnitAdjustment;
  reverse?: boolean;
  voids?: boolean;
}

export interface EditorPreviousOptions<
  T extends Node,
  TType extends NodeTypeSelector | undefined = NodeTypeSelector | undefined,
> {
  at?: Location;
  from?: 'before' | 'parent';
  match?: NodeMatch<T>;
  type?: TType;
  mode?: SelectionMode;
  sibling?: boolean;
  voids?: boolean;
}

export interface EditorStringOptions {
  /**
   * Read only content text: text a capability keeps in the document without
   * counting it as content, such as struck suggestions, is skipped.
   */
  content?: boolean;
  voids?: boolean;
}

export interface EditorUnhangRangeOptions {
  character?: boolean;
  unhang?: boolean;
  voids?: boolean;
}

export interface EditorVoidOptions {
  at?: Location;
  mode?: MaximizeMode;
  voids?: boolean;
}

type EditorStaticAbove = {
  <V extends Value, TGuard extends Ancestor>(
    editor: AnyEditor<V>,
    options: EditorAboveOptions<Ancestor, undefined> & {
      match: (node: Ancestor, path: Path) => node is TGuard;
    }
  ): NodeEntry<ReadAncestor<TGuard>> | undefined;
  <V extends Value, const TType extends NodeTypeSelector>(
    editor: AnyEditor<V>,
    options: EditorAboveOptions<NodeForTypeSelector<TType>, TType> & {
      type: TType;
    }
  ): NodeEntry<ReadElement<NodeForTypeSelector<TType>>> | undefined;
  <V extends Value>(
    editor: AnyEditor<V>,
    options?: EditorAboveOptions<Ancestor>
  ): NodeEntry<ReadAncestor> | undefined;
};

type EditorStaticLevels = {
  <V extends Value, TGuard extends ValueTreeNode<V>>(
    editor: AnyEditor<V>,
    options: EditorLevelsOptions<ValueTreeNode<V>, undefined> & {
      match: (node: ValueTreeNode<V>, path: Path) => node is TGuard;
    }
  ): Generator<NodeEntry<ReadNode<TGuard>>, void, undefined>;
  <V extends Value, const TType extends NodeTypeSelector>(
    editor: AnyEditor<V>,
    options: EditorLevelsOptions<NodeForTypeSelector<TType>, TType> & {
      type: TType;
    }
  ): Generator<
    NodeEntry<ReadElement<NodeForTypeSelector<TType>>>,
    void,
    undefined
  >;
  <V extends Value>(
    editor: AnyEditor<V>,
    options?: EditorLevelsOptions<ValueTreeNode<V>>
  ): Generator<NodeEntry<ReadNode>, void, undefined>;
};

type EditorStaticNext = {
  <V extends Value, TGuard extends ValueDescendant<V>>(
    editor: AnyEditor<V>,
    options: EditorNextOptions<ValueDescendant<V>, undefined> & {
      match: (node: ValueDescendant<V>, path: Path) => node is TGuard;
    }
  ): NodeEntry<ReadDescendant<TGuard>> | undefined;
  <V extends Value, const TType extends NodeTypeSelector>(
    editor: AnyEditor<V>,
    options: EditorNextOptions<NodeForTypeSelector<TType>, TType> & {
      type: TType;
    }
  ): NodeEntry<ReadElement<NodeForTypeSelector<TType>>> | undefined;
  <V extends Value>(
    editor: AnyEditor<V>,
    options?: EditorNextOptions<ValueDescendant<V>>
  ): NodeEntry<ReadDescendant<ValueDescendant<V>>> | undefined;
};

type EditorStaticPrevious = {
  <V extends Value, TGuard extends ValueTreeNode<V>>(
    editor: AnyEditor<V>,
    options: EditorPreviousOptions<ValueTreeNode<V>, undefined> & {
      match: (node: ValueTreeNode<V>, path: Path) => node is TGuard;
    }
  ): NodeEntry<ReadNode<TGuard>> | undefined;
  <V extends Value, const TType extends NodeTypeSelector>(
    editor: AnyEditor<V>,
    options: EditorPreviousOptions<NodeForTypeSelector<TType>, TType> & {
      type: TType;
    }
  ): NodeEntry<ReadElement<NodeForTypeSelector<TType>>> | undefined;
  <V extends Value>(
    editor: AnyEditor<V>,
    options?: EditorPreviousOptions<ValueTreeNode<V>>
  ): NodeEntry<ReadNode> | undefined;
};

type EditorStaticParent = {
  <TGuard extends Ancestor>(
    editor: AnyEditor,
    at: Location,
    options: EditorParentOptions<Ancestor, undefined> & {
      match: (node: Ancestor, path: Path) => node is TGuard;
    }
  ): NodeEntry<ReadAncestor<TGuard>> | undefined;
  <const TType extends NodeTypeSelector>(
    editor: AnyEditor,
    at: Location,
    options: EditorParentOptions<NodeForTypeSelector<TType>, TType> & {
      type: TType;
    }
  ): NodeEntry<ReadElement<NodeForTypeSelector<TType>>> | undefined;
  (
    editor: AnyEditor,
    at: Location,
    options?: EditorParentOptions<Ancestor, undefined> & {
      match?: undefined;
      type?: undefined;
    }
  ): NodeEntry<ReadAncestor>;
  (
    editor: AnyEditor,
    at: Location,
    options: EditorParentOptions
  ): NodeEntry<ReadAncestor> | undefined;
};

export interface EditorStaticApi {
  /**
   * Get the ancestor above a location in the document.
   */
  above: EditorStaticAbove;

  /**
   * Add a custom property to the leaf text nodes in the current selection.
   *
   * If the selection is currently collapsed, the marks are stored by the
   * editor runtime and applied when text is inserted next.
   */
  addMark: (editor: AnyEditor, key: string, value: any) => void;

  /**
   * Get the point after a location.
   */
  after: (
    editor: AnyEditor,
    at: Location,
    options?: EditorAfterOptions
  ) => Point | undefined;

  /**
   * Get the point before a location.
   */
  before: (
    editor: AnyEditor,
    at: Location,
    options?: EditorBeforeOptions
  ) => Point | undefined;

  /**
   * Delete content in the editor backward from the current selection.
   */
  deleteBackward: (
    editor: AnyEditor,
    options?: EditorDirectedDeletionOptions
  ) => void;

  /**
   * Delete content in the editor forward from the current selection.
   */
  deleteForward: (
    editor: AnyEditor,
    options?: EditorDirectedDeletionOptions
  ) => void;

  /**
   * Delete the content in the current selection.
   */
  deleteSlice: (
    editor: AnyEditor,
    options?: EditorSliceDeletionOptions
  ) => void;

  delete: TextMutationMethods['delete'];

  collapse: SelectionMutationMethods['collapse'];

  deselect: SelectionMutationMethods['deselect'];

  /**
   * Get the start and end points of a location.
   */
  edges: (editor: AnyEditor, at: Location) => readonly [Point, Point];

  /**
   * Get the latest committed transaction metadata.
   */
  getLastCommit: <V extends Value>(
    editor: AnyEditor<V>
  ) => EditorCommit<V> | null;

  /**
   * Get the plugin registry for an editor.
   */
  getPluginRegistry: (editor: AnyEditor) => PluginRegistry;

  /**
   * Resolve the current-root live path for a node key without rebuilding a
   * snapshot.
   */
  getPathByNodeKey: (editor: AnyEditor, nodeKey: NodeKey) => Path | null;

  /**
   * Get the node key for a live node path without rebuilding a snapshot.
   */
  getNodeKey: <V extends Value>(
    editor: AnyEditor<V>,
    path: Path
  ) => NodeKey | null;

  /**
   * Run a coherent synchronous read against the current editor/runtime state.
   */
  read: <V extends Value, TPlugins extends readonly unknown[], T>(
    editor: Editor<V, TPlugins>,
    fn: (state: EditorStateView<V, TPlugins>) => T
  ) => T;

  /**
   * Match a read-only element in the current branch of the editor.
   */
  elementReadOnly: (
    editor: AnyEditor,
    options?: EditorElementReadOnlyOptions
  ) => NodeEntry<Element> | undefined;

  /**
   * Get the first node at a location.
   */
  first: (editor: AnyEditor, at: Location) => NodeEntry;

  /**
   * Get the current children through the public accessor boundary.
   */
  getChildren: <V extends Value>(editor: AnyEditor<V>) => V;

  /**
   * Get the current selection through the selection freshness runtime.
   */
  getSelection: (editor: AnyEditor) => Selection;

  /**
   * Get the fragment at a location.
   */
  fragment: <V extends Value>(
    editor: AnyEditor<V>,
    at: Location
  ) => ReadonlyArray<DescendantIn<V>>;

  /**
   * Get the fragment at the current selection.
   */
  getFragment: <V extends Value>(
    editor: AnyEditor<V>
  ) => ReadonlyArray<DescendantIn<V>>;

  /**
   * Get the current immutable snapshot of editor state.
   */
  getSnapshot: <V extends Value>(editor: AnyEditor<V>) => EditorSnapshot<V>;

  /**
   * Check if a node has block children.
   */
  hasBlocks: (editor: AnyEditor, element: Element) => boolean;

  /**
   * Check if a node has inline and text children.
   */
  hasInlines: (editor: AnyEditor, element: Element) => boolean;

  hasPath: (editor: AnyEditor, path: Path) => boolean;

  /**
   * Check if a node has text children.
   */
  hasTexts: (editor: AnyEditor, element: Element) => boolean;

  /**
   * Insert a block break at the current selection.
   *
   * If the selection is currently expanded, it will be deleted first.
   */
  insertBreak: (editor: AnyEditor) => void;

  /**
   * Atomically inserts `nodes`
   * at the specified location or (if not defined) the current selection or (if not defined) the end of the document.
   */
  insertNode: {
    <V extends Value, const TType extends NodeTypeSelector | undefined>(
      editor: AnyEditor<V>,
      node: ElementOrTextIn<V>,
      options: NodeInsertNodesOptions<
        NodeInsertSplitTarget<V, TType>,
        TType
      > & {
        split: NodeInsertNodesOptions<
          NodeInsertSplitTarget<V, TType>,
          TType
        >['split'] & { type: TType };
      }
    ): void;
    <V extends Value>(
      editor: AnyEditor<V>,
      node: ElementOrTextIn<V>,
      options?: NodeInsertNodesOptions<NodeIn<V>>
    ): void;
  };

  insertNodes: NodeMutationMethods['insertNodes'];

  /**
   * Insert a soft break at the current selection.
   *
   * If the selection is currently expanded, it will be deleted first.
   */
  insertSoftBreak: (editor: AnyEditor) => void;

  /**
   * Insert a string of text
   * at the specified location or (if not defined) the current selection or (if not defined) the end of the document.
   */
  insertText: (
    editor: AnyEditor,
    text: string,
    options?: TextInsertTextOptions
  ) => void;

  mergeNodes: NodeMutationMethods['mergeNodes'];

  move: SelectionMutationMethods['move'];

  moveNodes: NodeMutationMethods['moveNodes'];

  /**
   * Check if a value is a block `Element` object.
   */
  isBlock: (editor: AnyEditor, value: Node) => boolean;

  /**
   * Check if a point is an edge of a location.
   */
  isEdge: (editor: AnyEditor, point: Point, at: Location) => boolean;

  /**
   * Check if a value is an `AnyEditor` object.
   */
  isEditor: (
    value: unknown,
    options?: EditorIsEditorOptions
  ) => value is AnyEditor;

  /**
   * Check if a value is a read-only `Element` object.
   */
  isElementReadOnly: (editor: AnyEditor, element: Element) => boolean;

  /**
   * Check if an element is empty, accounting for void nodes.
   */
  isEmpty: (editor: AnyEditor, element: Element) => boolean;

  /**
   * Check if a point is the end point of a location.
   */
  isEnd: (editor: AnyEditor, point: Point, at: Location) => boolean;

  /**
   * Check if a value is an inline `Element` object.
   */
  isInline: (editor: AnyEditor, value: Node) => boolean;

  /**
   * Check if a value is a selectable `Element` object.
   */
  isSelectable: (editor: AnyEditor, element: Node) => boolean;

  /**
   * Check if a point is the start point of a location.
   */
  isStart: (editor: AnyEditor, point: Point, at: Location) => boolean;

  /**
   * Check if a value is a void `Element` object.
   */
  isVoid: (editor: AnyEditor, value: Node) => boolean;

  /**
   * Get the last node at a location.
   */
  last: (
    editor: AnyEditor,
    at: Location,
    options?: EditorLastOptions
  ) => NodeEntry | undefined;

  /**
   * Get the leaf text node at a location.
   */
  leaf: (
    editor: AnyEditor,
    at: Location,
    options?: EditorLeafOptions
  ) => NodeEntry<Text>;

  /**
   * Iterate through all of the levels at a location.
   */
  levels: EditorStaticLevels;

  liftNodes: NodeMutationMethods['liftNodes'];

  /**
   * Get the matching node in the branch of the document after a location.
   */
  next: EditorStaticNext;

  /**
   * Normalize any dirty objects in the editor.
   */

  /**
   * Get the parent node of a location.
   */
  parent: EditorStaticParent;

  /**
   * Get the path of a location.
   */
  path: (editor: AnyEditor, at: Location, options?: EditorPathOptions) => Path;

  /**
   * Get the start or end point of a location.
   */
  point: (
    editor: AnyEditor,
    at: Location,
    options?: EditorPointOptions
  ) => Point;

  /**
   * Return all the positions in `at` range where a `Point` can be placed.
   *
   * By default, moves forward by individual offsets at a time, but
   * the `unit` option can be used to to move by character, word, line, or block.
   *
   * The `reverse` option can be used to change iteration direction.
   *
   * Note: By default void nodes are treated as a single point and iteration
   * will not happen inside their content unless you pass in true for the
   * `voids` option, then iteration will occur.
   */
  positions: (
    editor: AnyEditor,
    options?: EditorPositionsOptions
  ) => Generator<Point, void, undefined>;

  /**
   * Get the matching node in the branch of the document before a location.
   */
  previous: EditorStaticPrevious;

  /**
   * Get a range of a location.
   */
  range: (editor: AnyEditor, at: Location, to?: Location) => Range;

  install: (
    editor: AnyEditor,
    plugin: PluginInput,
    options?: PluginReconfigureOptions
  ) => (options?: PluginReconfigureOptions) => void;

  replace: <V extends Value>(
    editor: AnyEditor<V>,
    input: SnapshotInput<V>
  ) => void;

  reset: <V extends Value>(
    editor: AnyEditor<V>,
    input: SnapshotInput<V>
  ) => void;

  /**
   * Remove a custom property from all of the leaf text nodes in the current
   * selection.
   *
   * If the selection is currently collapsed, the removal is stored by the
   * editor runtime and applied to the text inserted next.
   */
  removeMark: (editor: AnyEditor, key: string) => void;

  removeNodes: NodeMutationMethods['removeNodes'];
  replaceChildren: NodeMutationMethods['replaceChildren'];

  select: SelectionMutationMethods['select'];

  setPoint: SelectionMutationMethods['setPoint'];

  setNodes: NodeMutationMethods['setNodes'];

  setSelection: SelectionMutationMethods['setSelection'];

  splitNodes: NodeMutationMethods['splitNodes'];

  /**
   * Toggle a custom property on the leaf text nodes in the current selection.
   *
   * If the selection is collapsed, the mark is stored for the next inserted
   * text.
   */
  toggleMark: (
    editor: AnyEditor,
    key: string,
    value?: any,
    options?: EditorToggleMarkOptions
  ) => void;

  /** Toggle selected blocks between target properties and the schema default. */
  toggleBlock: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: Editor<V, TPlugins>,
    props: NodePropertyPatch<NodeProps<ElementOf<V[number]>>> & {
      type: string;
    },
    options?: EditorToggleBlockOptions
  ) => void;

  unsetNodes: NodeMutationMethods['unsetNodes'];

  unwrapNodes: NodeMutationMethods['unwrapNodes'];

  wrapNodes: NodeMutationMethods['wrapNodes'];

  /**
   * Get the text string content of a location.
   *
   * Note: by default the text of void nodes is considered to be an empty
   * string, regardless of content, unless you pass in true for the voids option
   */
  string: (
    editor: AnyEditor,
    at: Location,
    options?: EditorStringOptions
  ) => string;

  update: <V extends Value, TPlugins extends readonly unknown[]>(
    editor: Editor<V, TPlugins>,
    fn: (
      transaction: EditorUpdateTransaction<V, TPlugins>,
      context: EditorUpdateContext<Editor<V, TPlugins>>
    ) => void
  ) => void;

  /**
   * Convert a range into a non-hanging one.
   */
  unhangRange: (
    editor: AnyEditor,
    range: Range,
    options?: EditorUnhangRangeOptions
  ) => Range;

  /**
   * Match a void node in the current branch of the editor.
   */
  void: (
    editor: AnyEditor,
    options?: EditorVoidOptions
  ) => NodeEntry<Element> | undefined;

  /**
   * Whether a merge removes the previous node, such as an empty block, instead
   * of joining the current node into it. Returns `false` without running
   * `editorReads.nodes.shouldMergeNodesRemovePrevNode` when the previous node
   * is an empty block in a required prefix slot, the update has not moved it
   * into that slot or replaced it, and the current node, its next sibling, fits
   * that slot as it stands without leaving a required block to build. That
   * exception also needs the current node to hold only text and inlines and
   * own no content root, neither node to be a void, an atom or read-only, and
   * an empty current node to carry the previous node's text properties. An
   * authored-document capability turns it off.
   */
  shouldMergeNodesRemovePrevNode: (
    editor: AnyEditor,
    prevNodeEntry: NodeEntry,
    curNodeEntry: NodeEntry
  ) => boolean;
}

type EditorInternalApiTable = EditorStaticApi & {
  defineCommand: typeof defineEditorCommand;
};

const getImplicitSelectionRoot = (editor: AnyEditor) =>
  getCurrentSelection(editor) ? getCurrentSelectionRoot(editor) : undefined;

const getWriteRoot = (
  editor: AnyEditor,
  at: Location | NodeSelection | undefined
) =>
  at === undefined
    ? getImplicitSelectionRoot(editor)
    : SelectionApi.isNode(at)
      ? (at.root ?? getEditorUpdateRoot(editor))
      : getLocationRoot(at);

const isPathLocation = (
  value: Location | NodeSelection | undefined
): value is Path =>
  Array.isArray(value) && value.every((segment) => Number.isInteger(segment));

const runRootedInternalWrite = <T>(
  editor: AnyEditor,
  fn: () => T,
  root?: string
): T =>
  root
    ? withEditorUpdateRoot(editor, root, () =>
        withEditorUpdateRootChildren(editor, root, fn)
      )
    : fn();

const runInternalEditorWrite = <T>(
  editor: AnyEditor,
  fn: (owner: AnyEditor) => T,
  root?: string
): T => {
  const owner = getEditorRuntimeOwner(editor);
  const runRooted = <TReturn>(callback: () => TReturn) =>
    runRootedInternalWrite(owner, callback, root);

  if (isInTransaction(owner)) {
    return runRooted(() => fn(owner));
  }

  let result!: T;

  const runUpdate = () => {
    editor.update(() => {
      result = fn(owner);
    });
  };

  runRooted(runUpdate);

  return result;
};

const runInternalEditorWriteSkipNormalize = <T>(
  editor: AnyEditor,
  fn: (owner: AnyEditor) => T,
  root?: string
): T => {
  const owner = getEditorRuntimeOwner(editor);

  if (isInTransaction(owner)) {
    return runRootedInternalWrite(owner, () => fn(owner), root);
  }

  let result!: T;

  runRootedInternalWrite(
    owner,
    () => {
      getEditorRuntime(editor).update(
        () => {
          result = fn(owner);
        },
        { skipCorrections: true }
      );
    },
    root
  );

  return result;
};

const isEditorView = (
  editor: AnyEditor | EditorView<any, any>
): editor is EditorView => Object.hasOwn(editor, 'root');

const replaceEditorSnapshot = (
  editor: AnyEditor | EditorView<any, any>,
  input: SnapshotInput,
  options?: ValueReplaceOptions
) => {
  if (isEditorView(editor)) {
    getEditorRuntime(editor).update((tx) => {
      tx.value.replace(input, options);
    });
    return;
  }

  replaceSnapshot(editor, input, options);
};

const editorInternalApi: EditorInternalApiTable = {
  above: ((editor: AnyEditor, options?: EditorAboveOptions<Ancestor>) =>
    getEditorRuntime(editor).above(options)) as EditorStaticApi['above'],

  addMark(editor, key, value) {
    executeAddMarkCommand(editor, key, value);
  },

  after(editor, at, options) {
    return getEditorRuntime(editor).after(at, options);
  },

  before(editor, at, options) {
    return getEditorRuntime(editor).before(at, options);
  },

  deleteBackward(editor, options = {}) {
    const { unit = 'character' } = options;
    executeDeleteBackwardCommand(editor, unit);
  },

  deleteForward(editor, options = {}) {
    const { unit = 'character' } = options;
    executeDeleteForwardCommand(editor, unit);
  },

  deleteSlice(editor, options) {
    executeDeleteSliceCommand(editor, options);
  },

  delete(editor, options) {
    runInternalEditorWrite(
      editor,
      (owner) => {
        executeDeleteText(owner, options);
      },
      getWriteRoot(editor, options?.at)
    );
  },

  collapse(editor, options) {
    dispatchCommand(editor, editorCommands.collapse, {
      options,
    });
  },

  deselect(editor) {
    runInternalEditorWrite(
      editor,
      (owner) => {
        executeDeselect(owner);
      },
      getImplicitSelectionRoot(editor)
    );
  },

  edges(editor, at) {
    return getEditorRuntime(editor).edges(at);
  },

  elementReadOnly(
    editor: AnyEditor,
    options: EditorElementReadOnlyOptions = {}
  ) {
    return getEditorRuntime(editor).elementReadOnly(options);
  },

  first(editor, at) {
    return getEditorRuntime(editor).first(at);
  },

  fragment<V extends Value>(editor: Editor<V>, at: Location) {
    return getEditorRuntime(editor).fragment(at) as Array<DescendantIn<V>>;
  },

  getFragment(editor) {
    return editor.read((state) => state.fragment());
  },

  getChildren(editor) {
    return getEditorRuntime(editor).getChildren();
  },

  getLastCommit<V extends Value>(editor: Editor<V>) {
    return getEditorRuntime<V>(editor).getLastCommit();
  },

  getPluginRegistry(editor) {
    return getInternalPluginRegistry(editor);
  },

  getSnapshot(editor) {
    return getEditorRuntime(editor).getSnapshot();
  },

  getPathByNodeKey(editor, nodeKey) {
    return getEditorRuntime(editor).getPathByNodeKey(nodeKey);
  },

  getNodeKey(editor, path) {
    return getEditorRuntime(editor).getNodeKey(path);
  },

  read(editor, fn) {
    return editor.read(fn);
  },

  getSelection(editor) {
    return getEditorRuntime(editor).getSelection();
  },

  hasBlocks(editor, element) {
    return getEditorRuntime(editor).hasBlocks(element);
  },

  hasInlines(editor, element) {
    return getEditorRuntime(editor).hasInlines(element);
  },

  hasPath(editor, path) {
    return getEditorRuntime(editor).hasPath(path);
  },

  hasTexts(editor, element) {
    return getEditorRuntime(editor).hasTexts(element);
  },

  insertBreak(editor) {
    executeInsertBreakCommand(editor);
  },

  insertNode: ((
    editor: AnyEditor,
    node: Descendant,
    options?: NodeInsertNodesOptions<Node, NodeTypeSelector | undefined>
  ) => {
    dispatchCommand(editor, editorCommands.insertNodes, {
      nodes: node,
      options,
    });
  }) as EditorStaticApi['insertNode'],

  insertNodes: ((
    editor: AnyEditor,
    nodes: Descendant | readonly Descendant[],
    options?: NodeInsertNodesOptions<Node, NodeTypeSelector | undefined>
  ) => {
    dispatchCommand(editor, editorCommands.insertNodes, {
      nodes,
      options,
    });
  }) as EditorStaticApi['insertNodes'],

  insertSoftBreak(editor) {
    executeInsertSoftBreakCommand(editor);
  },

  insertText(editor, text, options) {
    executeInsertTextCommand(editor, text, options);
  },

  isBlock(editor, value) {
    return getEditorRuntime(editor).isBlock(value);
  },

  isEdge(editor, point, at) {
    return getEditorRuntime(editor).isEdge(point, at);
  },

  isEditor(value, options) {
    return isEditorValue(value, options);
  },

  isElementReadOnly(editor, element) {
    return getEditorSchema(editor).isReadOnly(element);
  },

  isEmpty(editor, element) {
    return getEditorRuntime(editor).isEmpty(element);
  },

  isEnd(editor, point, at) {
    return getEditorRuntime(editor).isEnd(point, at);
  },

  isInline(editor, value) {
    return getEditorSchema(editor).isInline(value);
  },

  isSelectable(editor, value) {
    return isEditorNodeSelectable(editor, value);
  },

  isStart(editor, point, at) {
    return getEditorRuntime(editor).isStart(point, at);
  },

  isVoid(editor, value) {
    return getEditorSchema(editor).isVoid(value);
  },

  last(editor, at, options) {
    return getEditorRuntime(editor).last(at, options);
  },

  leaf(editor, at, options) {
    return getEditorRuntime(editor).leaf(at, options);
  },

  liftNodes: ((editor: AnyEditor, options?: NodeLiftNodesOptions) => {
    runInternalEditorWrite(
      editor,
      (owner) => {
        executeLiftNodes(owner, options);
      },
      getWriteRoot(editor, options?.at)
    );
  }) as EditorStaticApi['liftNodes'],

  levels: ((editor: AnyEditor, options?: EditorLevelsOptions<Node>) =>
    getEditorRuntime(editor).levels(options)) as EditorStaticApi['levels'],

  next: ((editor: AnyEditor, options?: EditorNextOptions<Descendant>) =>
    getEditorRuntime(editor).next(options)) as EditorStaticApi['next'],

  mergeNodes: ((editor: AnyEditor, options?: NodeMergeNodesOptions) => {
    runInternalEditorWrite(
      editor,
      (owner) => {
        executeMergeNodes(owner, options);
      },
      getWriteRoot(editor, options?.at)
    );
  }) as EditorStaticApi['mergeNodes'],

  move(editor, options) {
    executeMoveCommand(editor, options);
  },

  moveNodes: ((editor: AnyEditor, options: NodeMoveNodesOptions) => {
    if (isPathLocation(options.at) && options.at.length === 1) {
      runInternalEditorWriteSkipNormalize(
        editor,
        (owner) => {
          executeMoveNodes(owner, options);
        },
        getWriteRoot(editor, options.at)
      );
      return;
    }

    runInternalEditorWrite(
      editor,
      (owner) => {
        executeMoveNodes(owner, options);
      },
      getWriteRoot(editor, options.at)
    );
  }) as EditorStaticApi['moveNodes'],

  parent: ((editor: AnyEditor, at: Location, options?: EditorParentOptions) =>
    getEditorRuntime(editor).parent(
      at,
      options as EditorParentOptions<Ancestor, undefined> | undefined
    )) as EditorStaticApi['parent'],

  path(editor, at, options) {
    return getEditorRuntime(editor).path(at, options);
  },

  point(editor, at, options) {
    return getEditorRuntime(editor).point(at, options);
  },

  positions(editor, options) {
    return getEditorRuntime(editor).positions(options);
  },

  previous: ((editor: AnyEditor, options?: EditorPreviousOptions<Node>) =>
    getEditorRuntime(editor).previous(options)) as EditorStaticApi['previous'],

  range(editor, at, to) {
    return getEditorRuntime(editor).range(at, to);
  },

  defineCommand: defineEditorCommand,

  install(editor, plugin, options) {
    return editor.install(plugin, options);
  },

  replace(editor, input) {
    replaceEditorSnapshot(editor, input);
  },

  reset(editor, input) {
    replaceEditorSnapshot(editor, input);
  },

  removeMark(editor, key) {
    executeRemoveMarkCommand(editor, key);
  },

  removeNodes: ((editor: AnyEditor, options?: NodeRemoveNodesOptions) => {
    dispatchCommand(editor, editorCommands.removeNodes, {
      options,
    });
  }) as EditorStaticApi['removeNodes'],

  replaceChildren(editor, children, options) {
    runInternalEditorWrite(
      editor,
      (owner) => {
        executeReplaceChildren(owner, children, options);
      },
      getWriteRoot(editor, options.at)
    );
  },

  select(editor, target) {
    dispatchCommand(editor, editorCommands.select, {
      target,
    });
  },

  setPoint(editor, props, options) {
    runInternalEditorWrite(
      editor,
      (owner) => {
        executeSetPoint(owner, props, options);
      },
      getImplicitSelectionRoot(editor)
    );
  },

  setNodes: ((
    editor: AnyEditor,
    props: Partial<Node>,
    options?: NodeSetNodesOptions
  ) => {
    dispatchCommand(editor, editorCommands.setNodes, {
      options,
      props: props as Partial<NodeProps>,
    });
  }) as EditorStaticApi['setNodes'],

  setSelection(editor, props) {
    dispatchCommand(editor, editorCommands.setSelection, {
      props,
    });
  },

  splitNodes: ((editor: AnyEditor, options?: NodeSplitNodesOptions) => {
    runInternalEditorWrite(
      editor,
      (owner) => {
        executeSplitNodes(owner, options);
      },
      getWriteRoot(editor, options?.at)
    );
  }) as EditorStaticApi['splitNodes'],

  toggleMark(editor, key, value, options) {
    const nextValue = value === undefined ? true : value;
    executeToggleMarkCommand(editor, key, nextValue, options);
  },

  toggleBlock(editor, props, options) {
    dispatchCommand(editor, editorCommands.toggleBlock, {
      options,
      props,
    });
  },

  unsetNodes: ((
    editor: AnyEditor,
    props: string | readonly string[],
    options?: NodeUnsetNodesOptions
  ) => {
    runInternalEditorWrite(
      editor,
      (owner) => {
        executeUnsetNodes(owner, props, options);
      },
      getWriteRoot(editor, options?.at)
    );
  }) as EditorStaticApi['unsetNodes'],

  unwrapNodes: ((editor: AnyEditor, options?: NodeUnwrapNodesOptions) => {
    runInternalEditorWrite(
      editor,
      (owner) => {
        executeUnwrapNodes(owner, options);
      },
      getWriteRoot(editor, options?.at)
    );
  }) as EditorStaticApi['unwrapNodes'],

  wrapNodes: ((
    editor: AnyEditor,
    element: Element,
    options?: NodeWrapNodesOptions
  ) => {
    runInternalEditorWrite(
      editor,
      (owner) => {
        executeWrapNodes(owner, element, options);
      },
      getWriteRoot(editor, options?.at)
    );
  }) as EditorStaticApi['wrapNodes'],

  string(editor, at, options) {
    return getEditorRuntime(editor).string(at, options);
  },

  update(editor, fn) {
    editor.update(fn);
  },

  unhangRange(editor, range, options) {
    return getEditorRuntime(editor).unhangRange(range, options);
  },

  void(editor, options) {
    return getEditorRuntime(editor).void(options);
  },

  shouldMergeNodesRemovePrevNode: (editor, previousNode, curNode) =>
    getEditorRuntime(editor).shouldMergeNodesRemovePrevNode(
      previousNode,
      curNode
    ),
};

const {
  above,
  addMark,
  after,
  before,
  deleteBackward,
  deleteForward,
  deleteSlice,
  collapse,
  deselect,
  edges,
  elementReadOnly,
  first,
  fragment,
  getFragment,
  getChildren,
  getLastCommit,
  getPluginRegistry,
  getSnapshot,
  getPathByNodeKey,
  getNodeKey,
  read,
  getSelection,
  hasBlocks,
  hasInlines,
  hasPath,
  hasTexts,
  insertBreak,
  insertNode,
  insertNodes,
  insertSoftBreak,
  insertText,
  isBlock,
  isEdge,
  isEditor,
  isElementReadOnly,
  isEmpty,
  isEnd,
  isInline,
  isSelectable,
  isStart,
  isVoid,
  last,
  leaf,
  liftNodes,
  levels,
  next,
  mergeNodes,
  move,
  moveNodes,
  parent,
  path,
  point,
  positions,
  previous,
  range,
  defineCommand,
  install,
  replace,
  reset,
  removeMark,
  removeNodes,
  replaceChildren,
  select,
  setPoint,
  setNodes,
  setSelection,
  splitNodes,
  toggleBlock,
  toggleMark,
  unwrapNodes,
  unsetNodes,
  wrapNodes,
  string,
  update,
  unhangRange,
  shouldMergeNodesRemovePrevNode,
} = editorInternalApi;

const deleteEditor = editorInternalApi.delete;
const voidEditor = editorInternalApi.void;

export {
  above,
  addMark,
  after,
  before,
  collapse,
  defineCommand,
  deleteEditor as delete,
  deleteBackward,
  deleteForward,
  deleteSlice,
  deselect,
  edges,
  elementReadOnly,
  first,
  fragment,
  getChildren,
  getPluginRegistry,
  getFragment,
  getLastCommit,
  getNodeKey,
  getPathByNodeKey,
  getSelection,
  getSnapshot,
  hasBlocks,
  hasInlines,
  hasPath,
  hasTexts,
  insertBreak,
  insertNode,
  insertNodes,
  insertSoftBreak,
  insertText,
  install,
  isBlock,
  isEdge,
  isEditor,
  isElementReadOnly,
  isEmpty,
  isEnd,
  isInline,
  isSelectable,
  isStart,
  isVoid,
  last,
  leaf,
  levels,
  liftNodes,
  mergeNodes,
  move,
  moveNodes,
  next,
  parent,
  path,
  point,
  positions,
  previous,
  range,
  read,
  removeMark,
  removeNodes,
  replace,
  replaceChildren,
  reset,
  select,
  setNodes,
  setPoint,
  setSelection,
  shouldMergeNodesRemovePrevNode,
  splitNodes,
  string,
  toggleBlock,
  toggleMark,
  unhangRange,
  unsetNodes,
  unwrapNodes,
  update,
  voidEditor as void,
  wrapNodes,
};

export type PropsCompare = (prop: unknown, node: unknown) => boolean;
export type PropsMerge = (prop: unknown, node: unknown) => unknown;
