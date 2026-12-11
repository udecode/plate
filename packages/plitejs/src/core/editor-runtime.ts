import type {
  Ancestor,
  Descendant,
  DescendantIn,
  Location,
  Node,
  NodeEntry,
  NodeTypeSelector,
  Path,
  Point,
  Text,
} from '../interfaces';
import type {
  AnyEditor as Editor,
  EditorAboveOptions,
  EditorCanTransaction,
  EditorCommit,
  EditorCommitListener,
  EditorDirectCommandDispatch,
  PluginReference,
  PluginDefinitionInput,
  PluginInput,
  PluginReconfigureOptions,
  EditorDocumentValue,
  EditorLeafOptions,
  EditorLevelsOptions,
  EditorNextOptions,
  EditorParentOptions,
  EditorPointOptions,
  EditorPreviousOptions,
  EditorSnapshot,
  EditorStateSchemaApi,
  EditorStateView,
  EditorStaticApi,
  EditorUpdateContext,
  EditorUpdateTag,
  EditorUpdateTransaction,
  RootKey,
  NodeKey,
  Selection,
  Value,
} from '../interfaces/editor';
import {
  registerMemoryGovernorHost,
  registerTelemetryHost,
} from '../telemetry/internal';
import type { MemoryPressureGovernor } from '../telemetry/types';
import type { DocumentChange } from './change/document-change';
import type { NodeList } from './change/document-index';
import type { InternalEditorSchemaApi } from './editor-schema';
import type {
  CompiledEditorSchema,
  EditorSchemaContract,
  SchemaSides,
} from './schema-compiler';
import type { InternalEditorUpdateOptions } from './update-policy';
import type { ViewPresentation } from './view-presentation';

type BindEditorMethod<T> = T extends (
  editor: Editor,
  ...args: infer Args
) => infer Result
  ? (...args: Args) => Result
  : never;

type RuntimeMethods<TKey extends keyof EditorStaticApi> = {
  [Key in TKey]: BindEditorMethod<EditorStaticApi[Key]>;
};

export type InternalEditorReadRuntime = RuntimeMethods<
  | 'after'
  | 'before'
  | 'edges'
  | 'elementReadOnly'
  | 'first'
  | 'fragment'
  | 'hasBlocks'
  | 'hasInlines'
  | 'hasPath'
  | 'hasTexts'
  | 'isBlock'
  | 'isEdge'
  | 'isEmpty'
  | 'isEnd'
  | 'isStart'
  | 'last'
  | 'path'
  | 'positions'
  | 'range'
  | 'shouldMergeNodesRemovePrevNode'
  | 'string'
  | 'unhangRange'
  | 'void'
> & {
  above: <T extends Ancestor>(
    options?: EditorAboveOptions<T>
  ) => NodeEntry<T> | undefined;
  leaf: (at: Location, options?: EditorLeafOptions) => NodeEntry<Text>;
  levels: <T extends Node>(
    options?: EditorLevelsOptions<T>
  ) => Generator<NodeEntry<T>, void, undefined>;
  next: <T extends Descendant>(
    options?: EditorNextOptions<T>
  ) => NodeEntry<T> | undefined;
  parent: {
    (
      at: Location,
      options: EditorParentOptions & {
        type: NodeTypeSelector;
      }
    ): NodeEntry<Ancestor> | undefined;
    (
      at: Location,
      options?: EditorParentOptions<Ancestor, undefined>
    ): NodeEntry<Ancestor>;
  };
  point: (at: Location, options?: EditorPointOptions) => Point;
  previous: <T extends Node>(
    options?: EditorPreviousOptions<T>
  ) => NodeEntry<T> | undefined;
};

export type InternalEditorSnapshotRuntime<V extends Value = Value> = {
  getChildList: () => NodeList<Descendant>;
  getChildren: () => V;
  getFragment: () => Array<DescendantIn<V>>;
  getLastCommit: () => EditorCommit<V> | null;
  getPathByNodeKey: (nodeKey: NodeKey) => Path | null;
  getNodeKey: (path: Path) => NodeKey | null;
  getSelection: () => Selection;
  getSnapshot: () => EditorSnapshot<V>;
};

export type InternalEditorCanOptions = Readonly<{
  onRefusal?: (refusal: unknown) => void;
  origin?: string;
  placement?: ViewPresentation;
  root?: string;
  skipCorrections?: boolean;
  tags?: readonly EditorUpdateTag[];
}>;

export type InternalEditorTransactionRuntime<V extends Value = Value> = {
  can: (
    fn: (transaction: EditorCanTransaction<V, any>) => boolean | void,
    options?: InternalEditorCanOptions
  ) => boolean;
  read: <T>(fn: (state: EditorStateView<V, any>) => T) => T;
  runCommand: EditorDirectCommandDispatch<Editor<V>>;
  subscribe: (listener: EditorCommitListener<V>) => () => void;
  subscribeCommit: (listener: EditorCommitListener<V>) => () => void;
  subscribeFence: (listener: EditorCommitListener<V>) => () => void;
  update: <R = void>(
    fn: (
      transaction: EditorUpdateTransaction<V, any>,
      context: EditorUpdateContext<Editor<V>>
    ) => R,
    options?: InternalEditorUpdateOptions
  ) => R | undefined;
};

export type InternalPluginRuntime<V extends Value = Value> = {
  install: Editor['install'];
  preparePluginPublication: (
    entries: readonly InternalPluginPublicationEntry[],
    options?: PluginReconfigureOptions
  ) => Readonly<{
    commit: () => void;
    configurationChanged: boolean;
    documentChange: DocumentChange;
    finalize: () => void;
    afterPublish: () => void;
    beforePublish: () => void;
    handUninstalls: (stagedInOrder: readonly StagedPluginInstall[]) => void;
    rollback: () => void;
    schemaContract: () => EditorSchemaContract;
    schemas: SchemaSides;
    stage: () => void;
    validateDocument: (value: EditorDocumentValue) => void;
    withCandidateRegistry: <TResult>(fn: () => TResult) => TResult;
  }>;
  schema: InternalEditorSchemaApi<V>;
};

export type InternalCompiledPluginPublicationEntry = Readonly<{
  /** Shared nominal author identity installed by this entry. */
  descriptor: PluginReference;
  /** Immutable normalized behavior compiled for this editor. */
  definition: PluginDefinitionInput & Readonly<{ name: string }>;
  editor?: Editor;
  /** Eligible author ancestors that resolve to the installed descriptor. */
  sources: readonly PluginReference[];
  /** Optional owner projection for richer package-specific portals. */
  createPortal?: (editor: Editor, descriptor: PluginReference) => unknown;
}>;

export type StagedPluginInstall = Readonly<{
  input: PluginInput;
  onPublished?: (uninstall: ReturnType<Editor['install']>) => void;
}>;

export type InternalPluginPublicationEntry =
  | InternalCompiledPluginPublicationEntry
  | Readonly<{
      /** Raw author descriptor normalized at the publication boundary. */
      editor?: Editor;
      plugin: PluginReference;
    }>;

export type ViewFocus = Readonly<{ composing: boolean; focused: boolean }>;

export type ViewPolicyTarget = Readonly<{
  current: () => Editor | undefined;
  subscribe: (listener: () => void) => () => void;
}>;

export type ViewMadeFrom = Readonly<{
  current: () => InternalEditorRuntime;
  follows?: undefined;
}>;

export type ViewFollow = Readonly<{
  current: () => InternalEditorRuntime | undefined;
  focus: () => ViewFocus | undefined;
  follows: ViewPolicyTarget;
}>;

export type ViewPolicySource = ViewFollow | ViewMadeFrom;

export type InternalEditorRuntime<V extends Value = Value> =
  InternalPluginRuntime<V> &
    InternalEditorReadRuntime &
    InternalEditorSnapshotRuntime<V> &
    InternalEditorTransactionRuntime<V> & {
      getViewState?: (key: 'composing' | 'focused' | 'readOnly') => boolean;
      setViewState?: (
        key: 'composing' | 'focused' | 'readOnly',
        value: boolean
      ) => boolean;
      registerSurface?: (readOnly: boolean) => () => void;
      hasSurface?: () => boolean;
      mountedIn?: InternalEditorRuntime;
      ownerRuntime?: object;
      policySource?: ViewPolicySource;
      presentation?: ViewPresentation;
    };

/** 32-bit feature interest mask maintained synchronously on each owner editor. */
export const TX_INTEREST = {
  ADMISSION_CHECKS: 1 << 0,
  ANCHORS: 1 << 1,
  AUTHORED: 1 << 2,
  BRANCHES: 1 << 3,
  CORRECTIONS: 1 << 4,
  GUARDS: 1 << 5,
  INDEX_RUNTIME: 1 << 6,
  OMITTED_REQUIRED_RECORDS: 1 << 7,
  PRESERVE_REMOTE: 1 << 8,
  RECORD_COMMIT_HOOKS: 1 << 9,
  RECORD_SETS: 1 << 10,
  SPECULATIVE: 1 << 11,
} as const;

export const SLOW_TX_MASK = (1 << 12) - 1;

export type EditorRuntimeSlot = {
  activeScope?: unknown;
  owner: Editor;
  ownerSlot: EditorRuntimeSlot | undefined;
  ownerStore: unknown;
  root: RootKey;
  runtime: InternalEditorRuntime;
  self: Editor;
  txInterestMask: number;
};

export const EDITOR_RUNTIME_SLOT = Symbol('editor.runtimeSlot');
const EDITOR_RUNTIME = new WeakMap<Editor, InternalEditorRuntime>();
const EDITOR_RUNTIME_OWNER = new WeakMap<Editor, Editor>();
const EDITOR_RUNTIME_ROOT = new WeakMap<Editor, RootKey>();

let editorMemoryGovernorAttacher:
  | ((owner: Editor, governor: MemoryPressureGovernor) => () => void)
  | null = null;

/** @internal */
export const setEditorMemoryGovernorAttacher = (
  attacher: (owner: Editor, governor: MemoryPressureGovernor) => () => void
): void => {
  editorMemoryGovernorAttacher = attacher;
};

export const getEditorRuntimeSlot = (
  editor: unknown
): EditorRuntimeSlot | undefined => {
  if (typeof editor !== 'object' || editor === null) return undefined;
  const slot = (editor as { [EDITOR_RUNTIME_SLOT]?: EditorRuntimeSlot })[
    EDITOR_RUNTIME_SLOT
  ];

  return slot !== undefined && slot.self === editor ? slot : undefined;
};

export const setEditorRuntime = <V extends Value>(
  editor: Editor<V>,
  runtime: InternalEditorRuntime<V>,
  owner: Editor = editor,
  root: RootKey = 'main'
) => {
  const runtimeValue = runtime as unknown as InternalEditorRuntime;

  EDITOR_RUNTIME.set(editor, runtimeValue);
  EDITOR_RUNTIME_OWNER.set(editor, owner);
  EDITOR_RUNTIME_ROOT.set(editor, root);
  registerTelemetryHost(editor, { resolveOwner: () => owner });
  registerMemoryGovernorHost(editor, {
    attach: (governor) =>
      editorMemoryGovernorAttacher
        ? editorMemoryGovernorAttacher(owner, governor)
        : () => {},
    resolveOwner: () => owner,
  });

  const rawSlot = (editor as { [EDITOR_RUNTIME_SLOT]?: EditorRuntimeSlot })[
    EDITOR_RUNTIME_SLOT
  ];

  if (rawSlot !== undefined && rawSlot.self !== editor) {
    return;
  }

  const existing = rawSlot;
  const resolvedOwnerSlot =
    owner === editor ? existing : getEditorRuntimeSlot(owner);

  if (existing) {
    existing.runtime = runtimeValue;
    existing.owner = owner;
    existing.root = root;
    existing.ownerSlot = owner === editor ? existing : resolvedOwnerSlot;
  } else if (Object.isExtensible(editor)) {
    const slot: EditorRuntimeSlot = {
      owner,
      ownerSlot: undefined,
      ownerStore: undefined,
      root,
      runtime: runtimeValue,
      self: editor,
      txInterestMask: 0,
    };

    slot.ownerSlot = owner === editor ? slot : resolvedOwnerSlot;
    Object.defineProperty(editor, EDITOR_RUNTIME_SLOT, {
      configurable: true,
      enumerable: false,
      value: slot,
      writable: false,
    });
  }
};

export const setEditorTxInterestBit = (
  editor: Editor,
  bit: number,
  enabled: boolean
): void => {
  const slot = getEditorRuntimeSlot(editor);
  const ownerSlot =
    slot?.ownerSlot ?? getEditorRuntimeSlot(getEditorRuntimeOwner(editor));

  if (!ownerSlot) return;

  const nextMask = enabled
    ? ownerSlot.txInterestMask | bit
    : ownerSlot.txInterestMask & ~bit;

  ownerSlot.txInterestMask = nextMask;
  const store = ownerSlot.ownerStore as { txInterestMask?: number } | undefined;

  if (store) {
    store.txInterestMask = nextMask;
  }
};

export const hasEditorRuntime = (value: unknown): value is Editor => {
  if (typeof value !== 'object' || value === null) return false;
  const slot = (value as { [EDITOR_RUNTIME_SLOT]?: EditorRuntimeSlot })[
    EDITOR_RUNTIME_SLOT
  ];

  if (slot !== undefined && slot.self === value) {
    return true;
  }

  return EDITOR_RUNTIME.has(value as Editor);
};

export const getEditorRuntime = <V extends Value = Value>(
  editor: Editor<V>
): InternalEditorRuntime<V> => {
  const slot = (editor as { [EDITOR_RUNTIME_SLOT]?: EditorRuntimeSlot })[
    EDITOR_RUNTIME_SLOT
  ];
  const runtime =
    slot !== undefined && slot.self === editor
      ? slot.runtime
      : EDITOR_RUNTIME.get(editor);

  if (!runtime) {
    throw new Error('Editor runtime has not been initialized');
  }

  return runtime as unknown as InternalEditorRuntime<V>;
};

/** Minimal structural shape shared by editor runtimes and views. */
export type EditorRuntimeCarrier = Readonly<{
  id: string;
  read: object;
  update: object;
}>;

/** Owner editor type produced by stripping view-only members from an editor or view. */
export type EditorRuntimeOwnerOf<TEditor extends EditorRuntimeCarrier> = Omit<
  TEditor,
  'root'
>;

export const getEditorRuntimeOwner = (editor: EditorRuntimeCarrier): Editor => {
  const slot = (editor as { [EDITOR_RUNTIME_SLOT]?: EditorRuntimeSlot })[
    EDITOR_RUNTIME_SLOT
  ];

  return slot !== undefined && slot.self === (editor as unknown)
    ? slot.owner
    : (EDITOR_RUNTIME_OWNER.get(editor as Editor) ?? (editor as Editor));
};

export const getEditorRuntimeRoot = (editor: Editor): RootKey => {
  const slot = (editor as { [EDITOR_RUNTIME_SLOT]?: EditorRuntimeSlot })[
    EDITOR_RUNTIME_SLOT
  ];

  return slot !== undefined && slot.self === editor
    ? slot.root
    : (EDITOR_RUNTIME_ROOT.get(editor) ?? 'main');
};

export const getEditorSchema = <V extends Value>(
  editor: Editor<V>
): InternalEditorSchemaApi<V> => getEditorRuntime(editor).schema;

const COMPILED_SCHEMA_BY_API = new WeakMap<
  EditorStateSchemaApi<any>,
  () => CompiledEditorSchema | null
>();

/** @internal */
export const registerCompiledEditorSchemaApi = (
  schemaApi: EditorStateSchemaApi<any>,
  getCompiled: () => CompiledEditorSchema | null
) => {
  COMPILED_SCHEMA_BY_API.set(schemaApi, getCompiled);
};

/** @internal */
export const copyCompiledEditorSchemaApi = (
  from: EditorStateSchemaApi<any>,
  to: EditorStateSchemaApi<any>
) => {
  const compiled = COMPILED_SCHEMA_BY_API.get(from);

  if (compiled) COMPILED_SCHEMA_BY_API.set(to, compiled);
};

/**
 * Resolve the exact compiled artifact behind a candidate schema API.
 *
 * @internal
 */
export const getCompiledEditorSchemaFromApi = (
  schemaApi: EditorStateSchemaApi<any>
) => COMPILED_SCHEMA_BY_API.get(schemaApi)?.() ?? null;
