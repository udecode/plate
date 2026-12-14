import type {
  AnchorHistoryCapture,
  AnchorHistoryRecovery,
  AnchorHistoryRecoveryTarget,
} from '../core/anchor-state';
import type { DocumentChange } from '../core/change/document-change';
import type { LensSession } from '../core/lens-runtime';
import type { EditorTransactionGuard } from '../core/owner-store';
import type {
  AnyEditor as Editor,
  Descendant,
  EditorCommit,
  EditorDocumentValue,
  NodeKey,
  RootKey,
  Selection,
} from '../interfaces';

export interface CachedDOMSelectionState {
  anchorNode: Node | null;
  anchorOffset: number;
  focusNode: Node | null;
  focusOffset: number;
  revision: number;
}

export interface AnchorsCapability {
  readonly consumeHistoryCapture?: (
    commit: EditorCommit
  ) => AnchorHistoryCapture | undefined;
  readonly enabled: boolean;
  readonly hasHistoryRecovery?: (commit: EditorCommit) => boolean;
  readonly mapHistoryRecovery?: (
    recovery: AnchorHistoryRecovery | null,
    target: AnchorHistoryRecoveryTarget,
    context: Readonly<{
      after: EditorDocumentValue;
      before: EditorDocumentValue;
      change: DocumentChange;
    }>
  ) => AnchorHistoryRecovery | null;
  readonly mergeHistoryRecovery?: (
    previous: AnchorHistoryRecovery | null,
    current: AnchorHistoryRecovery | null,
    anchorCeiling: number
  ) => AnchorHistoryRecovery | null;
  readonly stageHistoryRecovery?: (
    editor: Editor,
    recovery: AnchorHistoryRecovery | null,
    target: AnchorHistoryRecoveryTarget
  ) => void;
}

export interface AuthoredCapability {
  readonly enabled: boolean;
  readonly getUpdateView?: (editor: Editor) => Editor;
}

export interface BranchCapability {
  readonly enabled: boolean;
}

export interface MountedDOMViewBridge {
  readonly findKey?: (target: EventTarget | null) => NodeKey | null;
  readonly findNode?: (target: EventTarget | null) => Descendant | null;
  readonly findPath?: (target: EventTarget | null) => readonly number[] | null;
  readonly focus?: (opts?: { preventScroll?: boolean }) => void;
  readonly getBlockElement?: (index: number) => HTMLElement | null;
  readonly toDOMNode?: (
    nodeOrPath: Descendant | readonly number[]
  ) => HTMLElement | null;
  readonly toDOMPoint?: (
    point: Readonly<{ offset: number; path: readonly number[] }>
  ) => readonly [Node, number] | null;
  readonly toEditorPoint?: (
    domNode: Node,
    domOffset: number
  ) => Readonly<{ offset: number; path: readonly number[] }> | null;
}

export interface DomCapability {
  clipboard?: unknown;
  clipboardFormatKey: string;
  coverage?: unknown;
  drag?: unknown;
  readonly enabled: boolean;
  fullDom?: unknown;
  geometry?: unknown;
  mountedView?: MountedDOMViewBridge | null;
  onCommit?: (editor: Editor, commit: unknown) => void;
  onMountCommit?: (editor: Editor, commit: unknown) => void;
  onTransactionChange?: (context: unknown) => void;
}

export interface EditorSchemaCapability {
  readonly enabled: boolean;
  readonly isNoncanonicalChangeError?: (error: unknown) => boolean;
  readonly isSchemaValidationError?: (error: unknown) => boolean;
}

export interface HistoryCapability {
  readonly enabled: boolean;
  readonly kind: 'linear' | 'selective';
  readonly runtime?: unknown;
}

export interface IndexEngineCapability {
  readonly enabled: boolean;
}

export interface LensCapability {
  readonly enabled: boolean;
  readonly getSession?: (editor: unknown) => LensSession | undefined;
}

export interface PluginRuntimeCapability {
  readonly enabled: boolean;
}

export interface RecordsCapability {
  readonly enabled: boolean;
  readonly registerTransactionGuard?: (
    editor: Editor,
    guard: EditorTransactionGuard
  ) => () => void;
}

export interface SliceFitCapability {
  readonly enabled: boolean;
}

export interface SnapshotIndexCapability {
  readonly enabled: boolean;
}

export interface SpeculativeCapability {
  readonly enabled: boolean;
}

export interface TelemetryCapability {
  readonly countWork?: (counterIndex: number, amount?: number) => void;
  readonly enabled: boolean;
  readonly withCommitSpan?: <T>(fn: () => T) => T;
}

export interface V4Capability {
  readonly enabled: boolean;
}

export interface ShadowDomCapability {
  readonly enabled: boolean;
  readonly shadowRoots?: readonly ShadowRoot[];
}

export type EditorKernelSlotName =
  | 'anchors'
  | 'authored'
  | 'branch'
  | 'dom'
  | 'editorSchema'
  | 'history'
  | 'indexEngine'
  | 'lens'
  | 'pluginRuntime'
  | 'records'
  | 'shadowDom'
  | 'sliceFit'
  | 'snapshotIndex'
  | 'speculative'
  | 'telemetry'
  | 'v4';

export type EditorKernelSlotMap = {
  anchors: AnchorsCapability | null;
  authored: AuthoredCapability | null;
  branch: BranchCapability | null;
  dom: DomCapability | null;
  editorSchema: EditorSchemaCapability | null;
  history: HistoryCapability | null;
  indexEngine: IndexEngineCapability | null;
  lens: LensCapability | null;
  pluginRuntime: PluginRuntimeCapability | null;
  records: RecordsCapability | null;
  shadowDom: ShadowDomCapability | null;
  sliceFit: SliceFitCapability | null;
  snapshotIndex: SnapshotIndexCapability | null;
  speculative: SpeculativeCapability | null;
  telemetry: TelemetryCapability | null;
  v4: V4Capability | null;
};

/** 32-bit transaction hook bitflags for O(1) dead-branch skips on EditorKernel. */
const TX_HAS_NONE = 0;
export const TX_HAS_CORRECTIONS = 1 << 0;
export const TX_HAS_GUARDS = 1 << 1;
export const TX_HAS_LISTENERS = 1 << 3;
const TX_HAS_ANCHORS = 1 << 5;
const TX_HAS_HISTORY = 1 << 6;
export const TX_HAS_DOM = 1 << 7;
const TX_HAS_SCHEMA = 1 << 8;
const TX_HAS_RECORDS = 1 << 9;
const TX_HAS_BRANCH = 1 << 10;
const TX_HAS_LENS = 1 << 11;
const TX_HAS_AUTHORED = 1 << 12;
const TX_HAS_INDEX_ENGINE = 1 << 13;
const TX_HAS_SPECULATIVE = 1 << 14;
const TX_HAS_V4 = 1 << 15;
export const TX_HAS_TELEMETRY = 1 << 16;
const TX_HAS_PLUGINS = 1 << 17;

export type KernelPluginInstaller = (
  editor: Editor,
  kernel: EditorKernel,
  plugin?: unknown
) => (() => void) | void;

/** Uniform plugin installation protocol for kernel-native and full core plugins. */
export const KERNEL_PLUGIN_INSTALL = Symbol('editor.kernelPluginInstall');

type RegisteredPluginInstaller = Readonly<{
  install: KernelPluginInstaller;
  isCore: boolean;
}>;

const KERNEL_PLUGIN_INSTALLERS = new WeakMap<
  object,
  RegisteredPluginInstaller
>();

export const registerKernelPluginInstaller = (
  descriptor: object,
  install: KernelPluginInstaller,
  isCore = false
): void => {
  if (!KERNEL_PLUGIN_INSTALLERS.has(descriptor)) {
    KERNEL_PLUGIN_INSTALLERS.set(descriptor, { install, isCore });
  }
};

export const getKernelPluginInstaller = (
  descriptor: unknown
): RegisteredPluginInstaller | undefined => {
  if (typeof descriptor !== 'object' || descriptor === null) return undefined;
  const fromMap = KERNEL_PLUGIN_INSTALLERS.get(descriptor);

  if (fromMap) return fromMap;
  if (KERNEL_PLUGIN_INSTALL in descriptor) {
    return {
      install: (
        descriptor as { [KERNEL_PLUGIN_INSTALL]: KernelPluginInstaller }
      )[KERNEL_PLUGIN_INSTALL],
      isCore:
        (descriptor as { __isCorePlugin?: boolean }).__isCorePlugin === true,
    };
  }

  return undefined;
};

/** Metadata carried by lean kernel-native plugins (e.g. `dom()`, `linearHistory()`) so core plugin publication can promote them without reverse imports. */
export const KERNEL_PLUGIN_META = Symbol('editor.kernelPluginMeta');

export type KernelPluginMeta = Readonly<{
  apiKey?: string;
  createCoreDefinition?: () => unknown;
  install: KernelPluginInstaller;
  name: string;
  options?: unknown;
}>;

/** Marks an editor's monomorphic EditorKernel instance. */
const EDITOR_KERNEL_SLOT = Symbol.for('editor.kernelSlot');

/** Attaches `{ before, after }` document snapshots onto a bare `KernelChangeSet` for lazy lifting to `DocumentChange`. */
export const KERNEL_CHANGE_SNAPSHOTS = Symbol.for(
  'editor.kernelChangeSnapshots'
);

/** Brands `EditorSchemaValidationError` without importing schema-validation. */
export const SCHEMA_VALIDATION_ERROR_BRAND = Symbol(
  'editor.schemaValidationError'
);

/** Brands `EditorNoncanonicalChangeError` without importing schema-validation. */
export const NONCANONICAL_CHANGE_ERROR_BRAND = Symbol(
  'editor.noncanonicalChangeError'
);

/** Carries lean DOM plugin options so core hydration can promote it without reverse imports. */
export const DOM_PLUGIN_OPTIONS = Symbol('editor.domPluginOptions');

/** Marks a delegated plugin API proxy so core plugin portals preserve it instead of shallow-copying own keys. */
export const KERNEL_DYNAMIC_API = Symbol('editor.kernelDynamicApi');

export const isSchemaValidationError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  (error as { [SCHEMA_VALIDATION_ERROR_BRAND]?: boolean })[
    SCHEMA_VALIDATION_ERROR_BRAND
  ] === true;

export const isNoncanonicalChangeError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  (error as { [NONCANONICAL_CHANGE_ERROR_BRAND]?: boolean })[
    NONCANONICAL_CHANGE_ERROR_BRAND
  ] === true;

export type KernelApplyStepsResult = Readonly<{
  reason?: string;
  status: 'applied' | 'refused' | 'stale';
}>;

/**
 * Single monomorphic fixed-shape kernel attached to every Plite editor via
 * `EDITOR_KERNEL_SLOT`. Every optional capability slot starts as `null` so bare
 * editors run flat O(1) null/bitmask checks with zero static imports of heavy
 * subsystems.
 */
export class EditorKernel implements EditorKernelSlotMap {
  anchors: AnchorsCapability | null = null;
  authored: AuthoredCapability | null = null;
  branch: BranchCapability | null = null;
  dom: DomCapability | null = null;
  editorSchema: EditorSchemaCapability | null = null;
  history: HistoryCapability | null = null;
  indexEngine: IndexEngineCapability | null = null;
  lens: LensCapability | null = null;
  pluginRuntime: PluginRuntimeCapability | null = null;
  records: RecordsCapability | null = null;
  shadowDom: ShadowDomCapability | null = null;
  sliceFit: SliceFitCapability | null = null;
  snapshotIndex: SnapshotIndexCapability | null = null;
  speculative: SpeculativeCapability | null = null;
  telemetry: TelemetryCapability | null = null;
  v4: V4Capability | null = null;

  /** Core document state (CoW structural sharing on bare editors). */
  children: Descendant[] = [];
  roots: Record<string, Descendant[]> | null = null;
  meta: Record<string, unknown> | undefined = undefined;
  selection: Selection = null;
  storedMarks: Record<string, unknown> | null = null;
  lastCommit: unknown = null;
  maxLength: number | undefined = undefined;

  /** Monotonic state versions for O(1) dirty checks. */
  docVersion = 0;
  focusVersion = 0;
  selectionVersion = 0;
  structuralVersion = 0;
  version = 0;

  /** 32-bit active hook bitmask (`TX_HAS_*`) for O(1) dead-branch skips. */
  hookMask = TX_HAS_NONE;
  readonly root: RootKey;

  /** View flags. */
  composing = false;
  destroyed = false;
  focused = false;
  readOnly = false;
  viewing = false;

  /** True while `createKernelEditor` is installing initial `options.plugins`. */
  bootingPlugins = false;
  /** True while inside a lean `editor.update` / `editor.can` transaction body. */
  inTransaction = false;
  /** True once full core runtime capabilities (OwnerStore/PluginRegistry) attached. */
  coreHydrated = false;
  /** Populated atomically on core hydration so pre-hydration closures stay live. */
  coreDelegates: {
    anchor: (...args: any[]) => any;
    can: any;
    destroy: () => void;
    install: (plugin: unknown, pluginOptions?: unknown) => () => void;
    key: (...args: any[]) => any;
    read: any;
    subscribeCommit: (listener: (commit: any) => void) => () => void;
    subscribeFence: (listener: (commit: any) => void) => () => void;
    update: any;
  } | null = null;
  dormant = false;
  initialExplicit = false;
  initialOptions: unknown = undefined;
  kernelDestroy: (() => void) | null = null;
  lifecycleErrorSink: ((error: unknown) => void) | undefined = undefined;
  pendingHydrateKeys: Map<string, NodeKey> | null = null;
  selectionExplicit = false;

  /** Opt-in view channels. */
  domSelection: CachedDOMSelectionState | null = null;
  presentation: object | null = null;

  /** Lazy integer NodeKey tables (zero upfront walk on boot; weak values prevent leaks). */
  readonly keyScope: string;
  readonly nodeToKey = new WeakMap<object, NodeKey>();
  readonly keyToNode = new Map<NodeKey, WeakRef<object>>();
  nextKeyId = 0;

  /** Lightweight listener, anchor, & cleanup registries. */
  readonly commitListeners = new Set<(commit: any) => void>();
  readonly fenceListeners = new Set<(commit: any) => void>();
  readonly listenerHydratedUnsubs = new Map<
    (...args: readonly any[]) => void,
    () => void
  >();
  readonly pluginCleanups: Array<() => void> = [];
  readonly installedPluginRefs = new Set<unknown>();
  readonly dynamicInstalledPlugins: unknown[] = [];
  readonly transactionGuards = new Set<EditorTransactionGuard>();
  onHydrateAnchors: ((coreEditor: Editor) => void) | null = null;

  /** Direct kernel step replay hook used by `linearHistory()`. */
  applySteps:
    | ((
        steps: readonly any[],
        options?: Readonly<{
          origin?: string;
          selectionAfter?: Selection;
          tags?: readonly string[];
        }>
      ) => KernelApplyStepsResult)
    | null = null;

  constructor(root: RootKey = 'main') {
    this.root = root;
    nextKernelKeyScope += 1;
    this.keyScope = `rk${nextKernelKeyScope.toString(36)}`;
  }

  keyOf(node: object): NodeKey {
    let key = this.nodeToKey.get(node);

    if (key === undefined) {
      const ord = this.nextKeyId;

      this.nextKeyId = ord + 1;
      key = `${this.keyScope}:n${ord}` as NodeKey;
      this.nodeToKey.set(node, key);
      this.keyToNode.set(key, new WeakRef(node));
    }

    return key;
  }

  getNodeByKey(key: NodeKey): object | undefined {
    const ref = this.keyToNode.get(key);

    if (!ref) return undefined;
    const target = ref.deref();

    if (target === undefined) {
      this.keyToNode.delete(key);

      return undefined;
    }

    return target;
  }

  setNodeForKey(key: NodeKey, node: object): void {
    this.nodeToKey.set(node, key);
    this.keyToNode.set(key, new WeakRef(node));
  }
}

let activeShadowDomCount = 0;
let nextKernelKeyScope = 0;

export const attachEditorKernel = (
  editor: object,
  kernel: EditorKernel = new EditorKernel()
): EditorKernel => {
  const existing = (editor as { [EDITOR_KERNEL_SLOT]?: EditorKernel })[
    EDITOR_KERNEL_SLOT
  ];

  if (existing) return existing;

  if (Object.isExtensible(editor)) {
    Object.defineProperty(editor, EDITOR_KERNEL_SLOT, {
      configurable: true,
      enumerable: false,
      value: kernel,
      writable: false,
    });
  }

  return kernel;
};

export const getEditorKernel = (editor: unknown): EditorKernel | null => {
  if (typeof editor !== 'object' || editor === null) return null;

  return (
    (editor as { [EDITOR_KERNEL_SLOT]?: EditorKernel })[EDITOR_KERNEL_SLOT] ??
    null
  );
};

export const ensureEditorKernel = (editor: Editor): EditorKernel =>
  getEditorKernel(editor) ?? attachEditorKernel(editor);

const SLOT_TO_HOOK_BIT: Readonly<Record<EditorKernelSlotName, number>> = {
  anchors: TX_HAS_ANCHORS,
  authored: TX_HAS_AUTHORED,
  branch: TX_HAS_BRANCH,
  dom: TX_HAS_DOM,
  editorSchema: TX_HAS_SCHEMA,
  history: TX_HAS_HISTORY,
  indexEngine: TX_HAS_INDEX_ENGINE,
  lens: TX_HAS_LENS,
  pluginRuntime: TX_HAS_PLUGINS,
  records: TX_HAS_RECORDS,
  shadowDom: TX_HAS_NONE,
  sliceFit: TX_HAS_NONE,
  snapshotIndex: TX_HAS_NONE,
  speculative: TX_HAS_SPECULATIVE,
  telemetry: TX_HAS_TELEMETRY,
  v4: TX_HAS_V4,
};

/* @__NO_SIDE_EFFECTS__ */
export const installKernelCapability = <K extends EditorKernelSlotName>(
  editor: object,
  slot: K,
  capability: NonNullable<EditorKernelSlotMap[K]>
): (() => void) => {
  const kernel =
    getEditorKernel(editor) ?? attachEditorKernel(editor, new EditorKernel());
  const prev = kernel[slot];

  if (slot === 'shadowDom' && prev === null) {
    activeShadowDomCount += 1;
  }
  const slotRecord = kernel as Record<EditorKernelSlotName, unknown>;

  slotRecord[slot] = capability;
  const bit = SLOT_TO_HOOK_BIT[slot];

  if (bit !== TX_HAS_NONE) {
    kernel.hookMask |= bit;
  }

  return () => {
    if (kernel[slot] === capability) {
      if (slot === 'shadowDom') {
        activeShadowDomCount = Math.max(0, activeShadowDomCount - 1);
      }
      slotRecord[slot] = prev;
      if (prev === null && bit !== TX_HAS_NONE) {
        kernel.hookMask &= ~bit;
      }
    }
  };
};

export const registerKernelTransactionGuard = (
  editor: Editor,
  guard: EditorTransactionGuard
): (() => void) => {
  const kernel = ensureEditorKernel(editor);

  if (kernel.records?.registerTransactionGuard) {
    return kernel.records.registerTransactionGuard(editor, guard);
  }
  kernel.transactionGuards.add(guard);
  kernel.hookMask |= TX_HAS_GUARDS;

  return () => {
    kernel.transactionGuards.delete(guard);
    if (kernel.transactionGuards.size === 0) {
      kernel.hookMask &= ~TX_HAS_GUARDS;
    }
  };
};

export const getKernelLensSession = (
  editor: unknown
): LensSession | undefined => {
  const kernel = getEditorKernel(editor);

  if (kernel?.lens?.getSession) {
    return kernel.lens.getSession(editor);
  }
  const slot =
    typeof editor === 'object' && editor !== null
      ? (editor as { [key: symbol]: unknown })
      : null;

  void slot;

  return undefined;
};

export const consumeKernelAnchorHistoryCapture = (
  editor: Editor,
  commit: EditorCommit
): AnchorHistoryCapture | undefined =>
  getEditorKernel(editor)?.anchors?.consumeHistoryCapture?.(commit);

export const hasKernelAnchorHistoryRecovery = (
  editor: Editor,
  commit: EditorCommit
): boolean =>
  getEditorKernel(editor)?.anchors?.hasHistoryRecovery?.(commit) ?? false;

export const mapKernelAnchorHistoryRecovery = (
  editor: Editor,
  recovery: AnchorHistoryRecovery | null,
  target: AnchorHistoryRecoveryTarget,
  context: Readonly<{
    after: EditorDocumentValue;
    before: EditorDocumentValue;
    change: DocumentChange;
  }>
): AnchorHistoryRecovery | null =>
  recovery === null
    ? null
    : (getEditorKernel(editor)?.anchors?.mapHistoryRecovery?.(
        recovery,
        target,
        context
      ) ?? null);

export const mergeKernelAnchorHistoryRecovery = (
  editor: Editor,
  previous: AnchorHistoryRecovery | null,
  current: AnchorHistoryRecovery | null,
  anchorCeiling: number
): AnchorHistoryRecovery | null =>
  previous === null && current === null
    ? null
    : (getEditorKernel(editor)?.anchors?.mergeHistoryRecovery?.(
        previous,
        current,
        anchorCeiling
      ) ?? null);

export const stageKernelAnchorHistoryRecovery = (
  editor: Editor,
  recovery: AnchorHistoryRecovery | null,
  target: AnchorHistoryRecoveryTarget
): void => {
  getEditorKernel(editor)?.anchors?.stageHistoryRecovery?.(
    editor,
    recovery,
    target
  );
};

export const getKernelAuthoredUpdateView = <TEditor extends Editor>(
  editor: TEditor,
  owner?: Editor
): TEditor => {
  const kernel =
    getEditorKernel(editor) ?? (owner ? getEditorKernel(owner) : null);

  return kernel?.authored?.getUpdateView
    ? (kernel.authored.getUpdateView(editor) as TEditor)
    : editor;
};

/** Optional telemetry host hooks registered only when telemetry is actually imported. */
type TelemetryHostHooks = Readonly<{
  registerMemoryGovernor: (
    editor: Editor,
    owner: Editor,
    attacher: () => ((owner: Editor, governor: any) => () => void) | null
  ) => void;
  registerTelemetry: (editor: Editor, owner: Editor) => void;
}>;

const telemetryHostHooks: TelemetryHostHooks | null = null;

export const getKernelTelemetryHostHooks = (): TelemetryHostHooks | null =>
  telemetryHostHooks;

type KernelIndexReader = (
  editor: Editor,
  handle: unknown,
  key?: string | number
) => unknown;

let registeredKernelIndexReader: KernelIndexReader | null = null;

export const registerKernelIndexReader = (reader: KernelIndexReader): void => {
  registeredKernelIndexReader = reader;
};

export const readKernelIndex = (
  editor: Editor,
  handle: unknown,
  key?: string | number
): unknown => {
  if (!registeredKernelIndexReader) {
    throw new Error(
      'Index runtime host is not registered before reading an index.'
    );
  }

  return registeredKernelIndexReader(editor, handle, key);
};

type CoreHydrator = (editor: Editor, kernel: EditorKernel) => void;
type CoreEditorFactory = (options: unknown, dormant: boolean) => Editor;

let registeredCoreHydrator: CoreHydrator | null = null;
let registeredCoreEditorFactory: CoreEditorFactory | null = null;

export const registerCoreHydrator = (hydrator: CoreHydrator): void => {
  registeredCoreHydrator = hydrator;
};

export const registerCoreEditorFactory = (factory: CoreEditorFactory): void => {
  registeredCoreEditorFactory = factory;
};

export const isCoreHydratorRegistered = (): boolean =>
  registeredCoreHydrator !== null;

export const createRegisteredCoreEditor = (
  options: unknown,
  dormant: boolean
): Editor | null =>
  registeredCoreEditorFactory
    ? registeredCoreEditorFactory(options, dormant)
    : null;

export const NEEDS_CORE_HYDRATION: Error = Object.freeze(
  new Error('editor.needsCoreHydration')
);

export const hydrateKernelIfRegistered = (editor: Editor): void => {
  const kernel = getEditorKernel(editor);

  if (kernel && !kernel.coreHydrated && registeredCoreHydrator) {
    registeredCoreHydrator(editor, kernel);
  }
};

type KernelChangeSerializer = (
  before: EditorDocumentValue,
  after: EditorDocumentValue
) => unknown;

let registeredKernelChangeSerializer: KernelChangeSerializer | null = null;
let registeredKernelChangeBuilder: KernelChangeSerializer | null = null;

export const registerKernelChangeSerializer = (
  serializer: KernelChangeSerializer
): void => {
  registeredKernelChangeSerializer = serializer;
};

export const registerKernelChangeBuilder = (
  builder: KernelChangeSerializer
): void => {
  registeredKernelChangeBuilder = builder;
};

export const buildKernelChange = (
  before: EditorDocumentValue,
  after: EditorDocumentValue
): unknown =>
  registeredKernelChangeBuilder
    ? registeredKernelChangeBuilder(before, after)
    : null;

export const serializeKernelChange = (
  before: EditorDocumentValue,
  after: EditorDocumentValue,
  fallbackSteps: readonly unknown[]
): unknown =>
  registeredKernelChangeSerializer
    ? registeredKernelChangeSerializer(before, after)
    : { steps: fallbackSteps };
