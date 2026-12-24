import { dndInputSlots } from '#dnd-platform-source';

import {
  AuthoredPolicyPort,
  type Commit,
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  LockPolicyPort,
  type NodeKey,
  type Path,
  type PluginContext,
  type PortToken,
  type StateStore,
  type Transaction,
  blocksInsert,
  childrenGet,
  indicateEditorDrag,
  nodeGet,
  nodeKey,
  nodesBlock,
  nodesGet,
  nodesReplace,
  pointsStart,
  resolveEditorDragTarget,
  rootsGet,
  schemaCanPlace,
  selectionGet,
  textInsert,
  valueGet,
  nodesInsert,
  nodesReplaceChildren,
  nodesSet,
} from '../../core';
import {
  EDITOR_INTERNALS,
  commandTransactions,
  getRawSession,
  getRawDocumentValue,
  runWithInternalReadOnlyBypass,
  unwrapParentEditor,
} from '../../core/commit-pipeline';
import { inputStages } from '../../core/input-stages';
import {
  getEditorViewAuthored,
  type ViewAuthoredState,
} from '../../core/scope';
import { getTxScope } from '../../core/scope-coords';
import { StandardSurfacesPlugin } from '../../core/standard-surfaces';
import { getTxDraft, TX_SURFACE_EDITOR } from '../../core/tx-internal';
import type { FeatureStage } from '../../dom/input/features';
import {
  decideInterchangeUrl,
  hasAsciiControl,
  hasDangerousUrlScheme,
  isWellFormedBlobUrl,
} from '../../interchange/url-policy';
import { handleDroppedFilesUpload } from './input';
import { validateUploadFiles } from './uploadAdmission.internal';
import {
  isUploadKind,
  validateUploadConfiguration,
  refusedWhateverFollows,
  UPLOAD_KINDS,
} from './uploadRules.internal';

export { UPLOAD_KINDS };

/** Destination media kind carried by an upload draft element. */
export type UploadKind = (typeof UPLOAD_KINDS)[number];

/** Byte transfer progress reported by an upload handler. */
export type UploadProgress = Readonly<{
  fraction: number;
  loaded: number;
  total: number;
}>;

/** Progress and cancellation hooks passed to an upload handler. */
export type UploadHandlerOptions = Readonly<{
  onProgress: (progress: UploadProgress) => void;
  signal: AbortSignal;
}>;

/** Uploads one file and resolves to its durable URL. */
export type UploadHandler = (
  file: File,
  options: UploadHandlerOptions
) => Promise<string>;

/** Per-kind file validation limits and HTML `accept` allowlist. */
export type UploadRule = {
  accept?: readonly string[];
  maxBytes?: number;
  maxFiles?: number;
};

/** Upload validation rules keyed by destination media kind. */
export type UploadRules = Partial<Record<UploadKind, UploadRule>>;

/** Admission failure emitted before any upload draft is committed. */
export type UploadAdmissionError =
  | Readonly<{
      code: 'unsupported-file-type';
      files: readonly File[];
      kind?: UploadKind;
    }>
  | Readonly<{
      code: 'file-too-large';
      files: readonly File[];
      kind: UploadKind;
      maxBytes: number;
    }>
  | Readonly<{
      code: 'too-many-files';
      files: readonly File[];
      kind: UploadKind | null;
      maxFiles: number;
    }>;

/** Failure reported to `onError` across admission, placement, upload, and completion. */
export type UploadFailure =
  | (UploadAdmissionError & Readonly<{ phase: 'admission' }>)
  | Readonly<{
      code: 'missing-upload';
      files: readonly File[];
      phase: 'configuration';
    }>
  | Readonly<{
      code: 'missing-destination';
      files: readonly File[];
      kind: UploadKind;
      phase: 'configuration';
    }>
  | Readonly<{
      code: 'does-not-fit';
      files: readonly File[];
      phase: 'placement';
    }>
  | Readonly<{
      code: 'upload-error';
      error: unknown;
      file: File;
      key: NodeKey;
      phase: 'upload';
    }>
  | Readonly<{
      code: 'invalid-url';
      file: File;
      key: NodeKey;
      phase: 'result';
      url: unknown;
    }>
  | Readonly<{
      code: 'completion-error';
      error: unknown;
      file: File;
      key: NodeKey;
      phase: 'result';
      url: string;
    }>;

/** Live status snapshot exposed by an upload task. */
export type UploadTaskState =
  | Readonly<{ progress: UploadProgress; status: 'uploading' }>
  | Readonly<{
      failure: Extract<UploadFailure, { phase: 'result' | 'upload' }>;
      progress: UploadProgress;
      status: 'failed';
    }>;

/** One editor-owned request with progress independent of a mounted preview. */
export type UploadTask = Readonly<{
  file: File;
  getSnapshot: () => UploadTaskState;
  subscribe: (listener: () => void) => () => void;
}>;

/** Configures upload admission, validation rules, and the upload handler. */
export type UploadPluginState = {
  accept?: (kind: string) => readonly string[] | null;
  maxFiles: number;
  onError: ((failure: UploadFailure) => void) | null;
  rules: UploadRules;
  task?: (key: NodeKey) => UploadTask | undefined;
  tasks: Partial<Record<NodeKey, UploadTask>>;
  upload: UploadHandler | null;
};

const DEFAULT_ACCEPT_BY_KIND: Readonly<Record<UploadKind, readonly string[]>> =
  Object.freeze({
    audio: Object.freeze(['audio/*']),
    file: Object.freeze(['*/*']),
    image: Object.freeze(['image/*']),
    video: Object.freeze(['video/*']),
  });

function resolveUploadAcceptForState(
  snap: Pick<UploadPluginState, 'rules'>,
  kind: string
): readonly string[] | null {
  if (!isUploadKind(kind)) return null;
  const { rules } = snap;
  const hasExplicitRules = Object.keys(rules).length > 0;
  const rule = rules[kind];
  if (hasExplicitRules && !rule) return null;
  if (rule?.accept && rule.accept.length > 0) {
    return rule.accept.map((token) => token.trim());
  }
  return DEFAULT_ACCEPT_BY_KIND[kind];
}

/** Fill a live draft slot or insert drafts beside a block. */
export type UploadSubmitOptions =
  | Readonly<{
      after?: never;
      at?: never;
      before?: never;
      kind?: never;
      replaceEmpty?: never;
      slot: NodeKey;
    }>
  | Readonly<{
      after?: NodeKey | Path;
      at?: unknown;
      before?: NodeKey | Path;
      kind?: UploadKind;
      replaceEmpty?: boolean;
      slot?: never;
    }>;

/** Limits the batch `admit` checks to one upload kind. */
export type UploadAdmitOptions = Readonly<{
  kind?: UploadKind;
}>;

/** A batch that passed every check and waits for the caller to insert its drafts. */
export type UploadAdmission = Readonly<{
  drafts: readonly ElementNode[];
  fill: (keys: readonly NodeKey[]) => void;
}>;

/** A batch `admit` refused. */
export type UploadRefusal = Readonly<{
  failure: Extract<UploadFailure, { phase: 'admission' | 'configuration' }>;
}>;

/** Configuration options for the headless file upload plugin. */
export interface BaseUploadOptions {
  readonly initialState?: Partial<UploadPluginState>;
  readonly maxFiles?: number;
  readonly onError?: ((failure: UploadFailure) => void) | null;
  readonly onUpload?: UploadHandler;
  readonly rules?: UploadRules;
  readonly upload?: UploadHandler | null;
}

const DEFAULT_UPLOAD_OPTIONS: BaseUploadOptions = {};

interface UploadCompletionMeta {
  readonly view?: ViewAuthoredState;
  readonly children?: readonly Descendant[];
  readonly extraProps?: Readonly<Record<string, unknown>>;
}

interface InternalUploadEntry {
  completedUrl?: string;
  controller: AbortController;
  readonly file: File;
  readonly kind: UploadKind;
  readonly listeners: Set<() => void>;
  readonly meta?: UploadCompletionMeta;
  readonly session: object;
  state: UploadTaskState;
  readonly task: UploadTask;
}

interface UploadSessionBinding {
  readonly options: BaseUploadOptions;
  readonly state: StateStore<UploadPluginState>;
}

const UPLOAD_BINDINGS_BY_SESSION =
  /*#__PURE__*/
  new WeakMap<object, UploadSessionBinding>();
const UPLOAD_DRAG_SESSIONS =
  /*#__PURE__*/
  new WeakSet<object>();
const UPLOAD_ENTRIES_BY_SESSION =
  /*#__PURE__*/
  new WeakMap<object, Map<string, InternalUploadEntry>>();
const UPLOAD_WATCHERS_BY_SESSION =
  /*#__PURE__*/
  new WeakMap<object, () => void>();
const INITIALIZED_UPLOAD_STATES =
  /*#__PURE__*/
  new WeakSet<StateStore<UploadPluginState>>();

const isUploadEditor = (target: Editor | Transaction): target is Editor =>
  'tx' in target && typeof target.tx === 'function';

const resolveUploadTarget = (
  target: Editor | Transaction
): { readonly editor: Editor; readonly tx?: Transaction } => {
  if (isUploadEditor(target)) return { editor: target };
  const editor =
    getTxScope(target)?.txEditor ??
    (target as unknown as Record<symbol, Editor | undefined>)[
      TX_SURFACE_EDITOR
    ] ??
    (getTxDraft(target)?.params.editor as Editor | undefined);
  if (!editor) {
    throw new Error('Transaction is not bound to an editor.');
  }
  return { editor, tx: target };
};

function requireUploadBinding(editor: Editor): UploadSessionBinding {
  const session = getRawSession(editor);
  let binding = UPLOAD_BINDINGS_BY_SESSION.get(session);
  const entry = editor.kit.pluginsByKey.get('upload');
  if (!binding && entry) {
    const { options, state } = editor._resolvePlugin('upload', entry.handle);
    binding = {
      options: (options ?? DEFAULT_UPLOAD_OPTIONS) as BaseUploadOptions,
      state: state as unknown as StateStore<UploadPluginState>,
    };
    initUploadState(binding.state, binding.options);
    UPLOAD_BINDINGS_BY_SESSION.set(session, binding);
  }
  if (!binding) {
    throw new Error(
      'BaseUploadPlugin is not installed on this editor. Add BaseUploadPlugin or UploadPlugin first.'
    );
  }
  return binding;
}

function getUploadEntryMap(editor: Editor): Map<string, InternalUploadEntry> {
  const session = getRawSession(editor);
  let map = UPLOAD_ENTRIES_BY_SESSION.get(session);
  if (!map) {
    map = new Map();
    UPLOAD_ENTRIES_BY_SESSION.set(session, map);
  }
  return map;
}

function maybeDetachUploadCleanupWatcher(editor: Editor): void {
  const session = getRawSession(editor);
  const entries = UPLOAD_ENTRIES_BY_SESSION.get(session);
  if (entries && entries.size > 0) return;
  const unsub = UPLOAD_WATCHERS_BY_SESSION.get(session);
  if (unsub) {
    unsub();
    UPLOAD_WATCHERS_BY_SESSION.delete(session);
  }
}

interface FoundUploadNode {
  readonly node: Descendant;
  readonly path: Path;
  readonly root?: string;
}

const MEDIA_NORMALIZE_PORT: PortToken<
  (type: string, rawUrl: string) => { readonly url: string } | undefined
> = Object.freeze({
  description: 'media.normalizeUrl',
  id:
    /*#__PURE__*/
    Symbol.for('platejs.port.media.normalizeUrl'),
});

function authoredView(editor: Editor): ViewAuthoredState | undefined {
  const fromView = getEditorViewAuthored(editor);
  if (fromView) return fromView;
  const port = editor.getPort(AuthoredPolicyPort) as
    | {
        readonly getMode?: () => string;
        readonly getViewMode?: () => string;
      }
    | undefined;
  if (!port) return undefined;
  const vm = port.getViewMode?.();
  if (vm === 'accepted' || vm === 'proposed') return { preview: vm };
  return port.getMode?.() === 'suggesting'
    ? { intent: 'propose' }
    : { intent: 'edit' };
}
function withAdmissionView<T>(
  editor: Editor,
  view: ViewAuthoredState | undefined,
  fn: () => T
) {
  const port = editor.getPort(AuthoredPolicyPort) as
    | { withViewAuthored?: (view: ViewAuthoredState, fn: () => T) => T }
    | undefined;
  return view && port?.withViewAuthored
    ? port.withViewAuthored(view, fn)
    : fn();
}
function isNodePendingDelete(editor: Editor, node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const authoredPort = editor.getPort(AuthoredPolicyPort);
  if (authoredPort?.reviewOf?.(node)?.marks?.some((m) => m.kind === 'delete')) {
    return true;
  }
  const raw = (node as { readonly authored?: unknown }).authored;
  if (
    Array.isArray(raw) &&
    raw.some(
      (entry) =>
        Boolean(entry) &&
        typeof entry === 'object' &&
        (entry as { readonly kind?: unknown }).kind === 'delete'
    )
  ) {
    return true;
  }
  return false;
}

function isNodeLocked(editor: Editor, path: Path, root?: string): boolean {
  const lockPort = editor.getPort(LockPolicyPort);
  if (!lockPort) return false;
  return lockPort.isRootLocked(root) || lockPort.isPathLocked(path, root);
}

function findNodeInTx(
  tx: Transaction,
  target: NodeKey | Path,
  preferredRoot?: string
): FoundUploadNode | null {
  if (Array.isArray(target)) {
    const found = nodesGet(tx, target, preferredRoot);
    if (found) {
      return {
        node: found[0],
        path: found[1],
        ...(preferredRoot && preferredRoot !== 'main'
          ? { root: preferredRoot }
          : {}),
      };
    }
    return null;
  }
  const firstRoot = preferredRoot ?? 'main';
  const primary = nodesGet(tx, target, firstRoot);
  if (primary && nodesGet(tx, primary[1], firstRoot)?.[0] === primary[0]) {
    return {
      node: primary[0],
      path: primary[1],
      ...(firstRoot !== 'main' ? { root: firstRoot } : {}),
    };
  }
  if (firstRoot !== 'main') {
    const mainFound = nodesGet(tx, target, 'main');
    if (mainFound && nodesGet(tx, mainFound[1], 'main')?.[0] === mainFound[0]) {
      return { node: mainFound[0], path: mainFound[1] };
    }
  }
  const { roots } = tx.getValue();
  if (roots) {
    for (const rootName of Object.keys(roots)) {
      if (!Object.hasOwn(roots, rootName) || rootName === firstRoot) continue;
      const found = nodesGet(tx, target, rootName);
      if (found && nodesGet(tx, found[1], rootName)?.[0] === found[0]) {
        return { node: found[0], path: found[1], root: rootName };
      }
    }
  }
  return null;
}

function findNodeByKey(
  editor: Editor,
  key: NodeKey | Path,
  preferredRoot?: string
): FoundUploadNode | null {
  if (Array.isArray(key)) {
    const found = nodesGet(editor, key, preferredRoot);
    if (found) {
      return {
        node: found[0],
        path: found[1],
        ...(preferredRoot && preferredRoot !== 'main'
          ? { root: preferredRoot }
          : {}),
      };
    }
    return null;
  }
  if (authoredView(editor)?.preview) {
    const value = getRawDocumentValue(editor);
    const session = EDITOR_INTERNALS.get(editor)?.getRawSession();
    const search = (
      nodes: readonly Descendant[],
      prefix: Path,
      root?: string
    ): FoundUploadNode | null => {
      for (const [index, node] of nodes.entries()) {
        const path = [...prefix, index];
        if (session?.getNodeKey(node) === key) return { node, path, root };
        if (isElementNode(node)) {
          const result = search(node.children, path, root);
          if (result) return result;
        }
      }
      return null;
    };
    const main = search(value.children, []);
    if (main) return main;
    for (const [root, nodes] of Object.entries(value.roots ?? {})) {
      const result = search(nodes, [], root);
      if (result) return result;
    }
  }
  const mainFound = nodesGet(editor, key, 'main');
  if (mainFound && nodeGet(editor, mainFound[1], 'main') === mainFound[0]) {
    return { node: mainFound[0], path: mainFound[1] };
  }
  const { roots } = valueGet(editor);
  if (roots) {
    for (const rootName of Object.keys(roots)) {
      if (!Object.hasOwn(roots, rootName)) continue;
      const found = nodesGet(editor, key, rootName);
      if (found && nodeGet(editor, found[1], rootName) === found[0]) {
        return { node: found[0], path: found[1], root: rootName };
      }
    }
  }
  return null;
}

function hasReadOnlyAncestor(tx: Transaction, path: Path, root?: string) {
  for (let i = 1; i < path.length; i++) {
    const ancestor = nodesGet(tx, path.slice(0, i), root)?.[0];
    if (
      ancestor &&
      isElementNode(ancestor) &&
      tx.schema.getElementBehavior(ancestor).readOnly
    ) {
      return true;
    }
  }
  return false;
}

function pruneUploadTasks(
  state: StateStore<UploadPluginState>,
  keys: readonly NodeKey[]
): void {
  if (keys.length === 0) return;
  try {
    const currentTasks = state.get('tasks');
    let nextTasks: Partial<Record<NodeKey, UploadTask>> | null = null;
    for (const key of keys) {
      if (Object.hasOwn(currentTasks, key)) {
        nextTasks ??= { ...currentTasks };
        delete nextTasks[key];
      }
    }
    if (nextTasks) state.set('tasks', nextTasks);
  } catch {
    // Session or editor is tearing down.
  }
}

function abortEditorUploads(
  editor: Editor,
  state: StateStore<UploadPluginState>,
  onlySession?: object
): void {
  const session = onlySession ?? getRawSession(editor);
  const entries = UPLOAD_ENTRIES_BY_SESSION.get(session);
  if (!entries || entries.size === 0) {
    maybeDetachUploadCleanupWatcher(editor);
    return;
  }
  const removed = [...entries];
  for (const [, entry] of removed) pictureMetadata.delete(entry.file);
  entries.clear();
  pruneUploadTasks(
    state,
    removed.map(([key]) => key)
  );
  for (const [, entry] of removed) entry.controller.abort();
  maybeDetachUploadCleanupWatcher(editor);
}

function ensureUploadCleanupWatcher(
  editor: Editor,
  state: StateStore<UploadPluginState>
): void {
  const session = getRawSession(editor);
  if (UPLOAD_WATCHERS_BY_SESSION.has(session)) return;
  const unsub = editor.subscribeCommit((commit) => {
    const currentSession = getRawSession(editor);
    const entries = UPLOAD_ENTRIES_BY_SESSION.get(session);
    if (!entries || entries.size === 0) {
      maybeDetachUploadCleanupWatcher(editor);
      return;
    }
    if (commit.sessionSwapped) {
      for (const [key, entry] of [...entries.entries()]) {
        if (entry.session !== currentSession) {
          entry.controller.abort();
          entries.delete(key);
        }
      }
      maybeDetachUploadCleanupWatcher(editor);
      return;
    }
    if (commit.changed.has('replace')) {
      abortEditorUploads(editor, state, session);
      return;
    }
    if (!commit.docChanged) return;
    const { origin } = commit.meta;
    if (origin === 'upload:complete' || origin === 'upload:cancel') return;
    const removedKeys: NodeKey[] = [];
    for (const [key, entry] of [...entries.entries()]) {
      if (entry.session !== currentSession) {
        entry.controller.abort();
        entries.delete(key);
        continue;
      }
      const found = findNodeByKey(editor, key);
      if (
        !found ||
        !isUploadElement(editor, found.node) ||
        found.node.kind !== entry.kind
      ) {
        pictureMetadata.delete(entry.file);
        entries.delete(key);
        entry.controller.abort();
        removedKeys.push(key);
      }
    }
    pruneUploadTasks(state, removedKeys);
    maybeDetachUploadCleanupWatcher(editor);
  });
  UPLOAD_WATCHERS_BY_SESSION.set(session, unsub);
}

function uploadOwnerDisposed(editor: Editor): boolean {
  const controls = EDITOR_INTERNALS.get(editor);
  return Boolean(controls?.retiring || controls?.isDestroyed());
}

function isEditorReadOnly(editor: Editor): boolean {
  return Boolean(
    uploadOwnerDisposed(editor) ||
    editor?.state.readOnly ||
    editor?.state.readOnly
  );
}

function uploadType(editor: Editor): string {
  const entry = editor.kit?.pluginsByKey?.get('upload');
  if (entry?.elementType) return entry.elementType;
  const specNode = (
    entry?.handle?.spec as
      | { readonly node?: { readonly type?: string } }
      | undefined
  )?.node;
  return specNode?.type ?? 'upload';
}
function isUploadElement(editor: Editor, node: unknown): node is UploadElement {
  return isElementNode(node) && node.type === uploadType(editor);
}

type UrlPolicyPredicate = (url: string) => boolean;

function readIsUrlFromPluginConfig(config: unknown): UrlPolicyPredicate | null {
  if (!config || typeof config !== 'object') return null;
  const rec = config as {
    readonly initialState?: { readonly isUrl?: unknown };
    readonly isUrl?: unknown;
  };
  if (typeof rec.isUrl === 'function') return rec.isUrl as UrlPolicyPredicate;
  if (typeof rec.initialState?.isUrl === 'function') {
    return rec.initialState.isUrl as UrlPolicyPredicate;
  }
  return null;
}

function resolveUploadIsUrlPolicy(
  editor: Editor,
  options: BaseUploadOptions,
  kind: UploadKind
): UrlPolicyPredicate | null {
  const keys: readonly string[] =
    kind === 'image' ? ['image', 'img', 'upload'] : [kind, 'upload'];
  for (const key of keys) {
    const entry = editor.kit?.pluginsByKey?.get(key);
    if (!entry) continue;
    const fromEntryOpts = readIsUrlFromPluginConfig(
      (entry as { readonly options?: unknown }).options
    );
    if (fromEntryOpts) return fromEntryOpts;
  }
  return readIsUrlFromPluginConfig(options);
}

function sanitizeUploadUrl(
  editor: Editor,
  options: BaseUploadOptions,
  raw: unknown,
  kind: UploadKind
): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || hasAsciiControl(trimmed) || hasDangerousUrlScheme(trimmed)) {
    return null;
  }
  const role = kind === 'image' ? 'image' : 'media';
  const decision = decideInterchangeUrl(role, raw);
  if (decision.ok) {
    if (decision.url.toLowerCase().startsWith('blob:')) {
      const isUrlFn = resolveUploadIsUrlPolicy(editor, options, kind);
      return isUrlFn?.(decision.url) ? decision.url : null;
    }
    return decision.url;
  }
  if (isWellFormedBlobUrl(trimmed)) {
    const isUrlFn = resolveUploadIsUrlPolicy(editor, options, kind);
    if (isUrlFn?.(trimmed)) return trimmed;
  }
  return null;
}

function initUploadState(
  state: StateStore<UploadPluginState>,
  options: BaseUploadOptions
): void {
  if (INITIALIZED_UPLOAD_STATES.has(state)) return;
  INITIALIZED_UPLOAD_STATES.add(state);
  const initial = options.initialState;
  if (options.maxFiles !== undefined && initial?.maxFiles === undefined) {
    state.set('maxFiles', options.maxFiles);
  }
  if (options.onError !== undefined && initial?.onError === undefined) {
    state.set('onError', options.onError);
  }
  if (options.rules !== undefined && initial?.rules === undefined) {
    state.set('rules', options.rules);
  }
  validateUploadConfiguration(state.snapshot());
  const configuredUpload = options.upload ?? options.onUpload;
  if (configuredUpload !== undefined && initial?.upload === undefined) {
    state.set('upload', configuredUpload);
  }
  state.set('accept', (kind: string) =>
    resolveUploadAcceptForState(state.snapshot(), kind)
  );
  state.set('task', (key: NodeKey) => state.snapshot().tasks[key]);
}

function resolveImageDestinationType(editor: Editor): string {
  const entry = editor.kit?.pluginsByKey?.get('image');
  if (entry?.elementType) return entry.elementType;
  const installed = (
    entry?.handle?.spec as
      | { readonly node?: { readonly type?: string } }
      | undefined
  )?.node?.type;
  if (installed) return installed;
  if (editor.state.schema.element('image')) return 'image';
  if (editor.state.schema.element('img')) return 'img';
  return 'image';
}

function toDestinationElement(
  editor: Editor,
  kind: UploadKind,
  file: File,
  url: string,
  extraProps?: Readonly<Record<string, unknown>>,
  captionChildren?: readonly Descendant[]
): ElementNode {
  if (kind === 'image') {
    const type = resolveImageDestinationType(editor);
    return {
      ...extraProps,
      children:
        captionChildren && captionChildren.length > 0
          ? captionChildren
          : [{ text: '' }],
      type,
      url,
    };
  }
  if (kind === 'video') {
    return { children: [{ text: '' }], provider: 'file', type: 'video', url };
  }
  if (kind === 'audio') {
    return { children: [{ text: '' }], type: 'audio', url };
  }
  return { children: [{ text: '' }], name: file.name, type: 'file', url };
}

function resolveUploadConfig(
  state: StateStore<UploadPluginState>,
  options: BaseUploadOptions
): {
  readonly maxFiles: number;
  readonly onError: ((failure: UploadFailure) => void) | null;
  readonly rules: UploadRules;
  readonly upload: UploadHandler | null;
} {
  initUploadState(state, options);
  const snap = state.snapshot();
  const rules =
    snap.rules && Object.keys(snap.rules).length > 0
      ? snap.rules
      : { audio: {}, file: {}, image: {}, video: {} };
  return {
    maxFiles: snap.maxFiles,
    onError: snap.onError,
    rules,
    upload: snap.upload,
  };
}

function normalizeFileArray(
  input: FileList | readonly File[] | null | undefined
): File[] {
  if (!input) return [];
  return Array.from(input);
}

function validateBatch(
  editor: Editor,
  files: readonly File[],
  cfg: ReturnType<typeof resolveUploadConfig>,
  explicitKind?: UploadKind,
  slotKind?: UploadKind
):
  | { readonly ok: true; readonly kinds: readonly UploadKind[] }
  | { readonly ok: false; readonly failure: UploadRefusal['failure'] } {
  const validated = validateUploadFiles(
    files,
    cfg,
    slotKind
      ? { indices: [0], kind: slotKind }
      : explicitKind
        ? { indices: files.map((_, i) => i), kind: explicitKind }
        : undefined
  );
  if (validated.error) {
    return { ok: false, failure: { ...validated.error, phase: 'admission' } };
  }
  if (!cfg.upload) {
    return {
      ok: false,
      failure: { code: 'missing-upload', files, phase: 'configuration' },
    };
  }
  for (const kind of validated.kinds) {
    if (!editor.kit.pluginsByKey.has(kind)) {
      return {
        ok: false,
        failure: {
          code: 'missing-destination',
          files,
          kind,
          phase: 'configuration',
        },
      };
    }
  }
  return { ok: true, kinds: validated.kinds };
}

function reportUploadError(editor: Editor, cause: unknown) {
  try {
    EDITOR_INTERNALS.get(editor)
      ?.getRawSession()
      .getActiveHost()
      ?.reportError?.({ cause });
  } catch {
    // A reporter cannot interrupt task cleanup.
  }
}

function notifyFailure(
  editor: Editor,
  state: StateStore<UploadPluginState>,
  failure: UploadFailure
) {
  try {
    state.get('onError')?.(failure);
  } catch (error) {
    reportUploadError(editor, error);
  }
}

function applyUploadCompletion(
  editor: Editor,
  tx: Transaction,
  { node, path, root }: FoundUploadNode,
  replacement: ElementNode,
  caption?: readonly Descendant[]
) {
  if (root) {
    const info = rootsGet(editor).find((entry) => entry.root === root);
    for (const owner of info?.owners ?? []) {
      const parent = nodesGet(tx, owner.path, owner.root)?.[0];
      if (
        parent &&
        isElementNode(parent) &&
        tx.schema.findForbiddenContentRootType?.(
          parent.type,
          owner.slot,
          [replacement],
          path.length - 1
        )
      ) {
        throw new Error(
          'Upload destination is not allowed in this content root.'
        );
      }
    }
  }
  const { children: _, ...props } = replacement;
  nodesSet(tx, { ...props, kind: undefined }, { at: path, root });
  if (caption?.length && isElementNode(node)) {
    nodesReplaceChildren(tx, [], {
      at: path,
      count: node.children.length,
      index: 0,
      root,
    });
    nodesInsert(tx, caption, { at: [...path, 0], root });
  }
}

function startUploadForSlot(
  editor: Editor,
  state: StateStore<UploadPluginState>,
  options: BaseUploadOptions,
  key: NodeKey,
  file: File,
  kind: UploadKind,
  submittedMeta?: UploadCompletionMeta
): void {
  const slotKey = String(key);
  const cfg = resolveUploadConfig(state, options);
  const uploadHandler = cfg.upload;
  if (!uploadHandler) return;
  const entries = getUploadEntryMap(editor);
  const previous = entries.get(slotKey);
  const pasted = pictureMetadata.get(file);
  const originSession = getRawSession(editor);
  let meta =
    submittedMeta ??
    (pasted?.key === key && pasted.session === originSession
      ? pasted.meta
      : previous?.file === file && previous.kind === kind
        ? previous.meta
        : undefined);
  if (submittedMeta) {
    pictureMetadata.set(file, {
      key,
      meta: submittedMeta,
      session: originSession,
    });
  }
  const controller = new AbortController();
  const listeners = new Set<() => void>();
  const initialProgress: UploadProgress = {
    fraction: 0,
    loaded: 0,
    total: file.size || 0,
  };
  const entry: InternalUploadEntry = {
    controller,
    file,
    kind,
    listeners,
    ...(meta ? { meta } : {}),
    session: originSession,
    state: { progress: initialProgress, status: 'uploading' },
    task: {
      file,
      getSnapshot: () => entry.state,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
  };
  const isStale = () =>
    uploadOwnerDisposed(editor) ||
    controller.signal.aborted ||
    getRawSession(editor) !== originSession ||
    superseded(editor, key, kind);
  const notify = () => {
    for (const l of listeners) l();
  };
  entries.set(String(slotKey), entry);
  previous?.controller.abort();
  if (entries.get(slotKey) !== entry) return;
  ensureUploadCleanupWatcher(editor, state);
  state.set('tasks', { ...state.get('tasks'), [slotKey]: entry.task });

  if (isStale() || entries.get(slotKey) !== entry) return;
  const removeTaskState = () => {
    if (entries.get(String(slotKey)) === entry) {
      entries.delete(String(slotKey));
    }
    if (!entries.has(slotKey) && getRawSession(editor) === originSession) {
      const nextTasks = { ...state.get('tasks') };
      delete nextTasks[slotKey];
      state.set('tasks', nextTasks);
    }
    maybeDetachUploadCleanupWatcher(editor);
  };

  const fail = (
    failure: Extract<UploadFailure, { phase: 'result' | 'upload' }>
  ) => {
    entry.state = {
      failure,
      progress: entry.state.progress,
      status: 'failed',
    };
    notify();
    notifyFailure(editor, state, failure);
  };

  const completeWithSafeUrl = (safeUrl: string) => {
    const found = findNodeByKey(editor, slotKey);
    if (!found) {
      removeTaskState();
      return;
    }
    const { node, path, root } = found;
    if (isNodePendingDelete(editor, node)) {
      fail({
        code: 'completion-error',
        error: new Error('Draft pending deletion'),
        file,
        key,
        phase: 'result',
        url: safeUrl,
      });
      return;
    }
    if (!isUploadElement(editor, node)) {
      removeTaskState();
      return;
    }
    if (isNodeLocked(editor, path, root)) {
      entry.completedUrl = safeUrl;
      fail({
        code: 'completion-error',
        error: new Error('Draft is locked'),
        file,
        key: slotKey,
        phase: 'result',
        url: safeUrl,
      });
      return;
    }
    let destinationUrl = safeUrl;
    try {
      const normalizePort = editor.getPort(MEDIA_NORMALIZE_PORT);
      const normalized = normalizePort
        ? normalizePort(kind, safeUrl)
        : { url: safeUrl };
      if (!normalized) throw new Error('Invalid upload destination');
      destinationUrl = normalized.url;
    } catch (error) {
      entry.completedUrl = safeUrl;
      fail({
        code: 'completion-error',
        error,
        file,
        key,
        phase: 'result',
        url: safeUrl,
      });
      return;
    }
    const replacement = toDestinationElement(
      editor,
      kind,
      file,
      destinationUrl,
      meta?.extraProps,
      meta?.children
    );
    try {
      const committed = withAdmissionView(
        editor,
        editor
          .getPort(AuthoredPolicyPort)
          ?.reviewOf?.(node)
          ?.marks?.some((m) => m.kind === 'insert')
          ? { intent: 'edit' }
          : meta?.view,
        () =>
          runWithInternalReadOnlyBypass(editor, () =>
            editor.tx(
              (tx) =>
                applyUploadCompletion(
                  editor,
                  tx,
                  found,
                  replacement,
                  meta?.children
                ),
              { origin: 'upload:complete', save: false }
            )
          )
      );
      if (!committed) {
        entry.completedUrl = safeUrl;
        fail({
          code: 'completion-error',
          error: new Error('Upload completion transaction was rejected'),
          file,
          key: slotKey,
          phase: 'result',
          url: safeUrl,
        });
        return;
      }
    } catch (error) {
      entry.completedUrl = safeUrl;
      fail({
        code: 'completion-error',
        error,
        file,
        key: slotKey,
        phase: 'result',
        url: safeUrl,
      });
      return;
    }
    removeTaskState();
  };
  let uploadPromise: Promise<string>;
  try {
    uploadPromise = Promise.resolve(
      uploadHandler(file, {
        onProgress: (progress) => {
          if (isStale()) return;
          entry.state = { progress, status: 'uploading' };
          notify();
        },
        signal: controller.signal,
      })
    );
  } catch (error) {
    if (!isStale()) {
      fail({
        code: 'upload-error',
        error,
        file,
        key: slotKey,
        phase: 'upload',
      });
    }
    return;
  }
  void uploadPromise
    .then(async (rawUrl) => {
      if (isStale()) return;
      const safeUrl = sanitizeUploadUrl(editor, options, rawUrl, kind);
      if (safeUrl === null) {
        fail({ code: 'invalid-url', file, key, phase: 'result', url: rawUrl });
        return;
      }
      if (
        kind === 'image' &&
        typeof createImageBitmap === 'function' &&
        !meta?.extraProps?.naturalWidth
      ) {
        try {
          const bitmap = await createImageBitmap(file);
          meta = {
            ...meta,
            extraProps: {
              ...meta?.extraProps,
              naturalWidth: bitmap.width,
              naturalHeight: bitmap.height,
            },
          };
          bitmap.close();
        } catch {
          /* The destination can still load an image the local decoder cannot read. */
        }
        if (isStale()) return;
      }
      completeWithSafeUrl(safeUrl);
    })
    .catch((error: unknown) => {
      if (isStale()) return;
      fail({ code: 'upload-error', error, file, key, phase: 'upload' });
    });
}

function retryUploadForSlot(
  editor: Editor,
  state: StateStore<UploadPluginState>,
  options: BaseUploadOptions,
  key: NodeKey,
  activeTx?: Transaction
): boolean | undefined {
  if (isEditorReadOnly(editor)) return false;
  const slotKey = String(key);
  const entries = getUploadEntryMap(editor);
  const entry = entries.get(slotKey);
  if (!entry || entry.session !== getRawSession(editor)) return false;
  const found = activeTx
    ? findNodeInTx(activeTx, slotKey)
    : findNodeByKey(editor, slotKey);
  if (found && isNodePendingDelete(editor, found.node)) {
    return authoredView(editor)?.intent === 'propose' ? false : undefined;
  }
  if (
    !found ||
    !isUploadElement(editor, found.node) ||
    isNodeLocked(editor, found.path, found.root)
  ) {
    return false;
  }
  if (entry.completedUrl !== undefined) {
    const safeUrl = entry.completedUrl;
    const replacement = toDestinationElement(
      editor,
      entry.kind,
      entry.file,
      safeUrl,
      entry.meta?.extraProps,
      entry.meta?.children
    );
    const applyOnTx = (tx: Transaction) =>
      applyUploadCompletion(
        editor,
        tx,
        found,
        replacement,
        entry.meta?.children
      );
    try {
      if (activeTx) {
        applyOnTx(activeTx);
      } else {
        const committed = editor.tx(applyOnTx, {
          origin: 'upload:complete',
          save: false,
        });
        if (!committed) return false;
      }
    } catch {
      return false;
    }
    if (entries.get(slotKey) === entry) entries.delete(slotKey);
    pruneUploadTasks(state, [slotKey]);
    maybeDetachUploadCleanupWatcher(editor);
    return true;
  }
  if (activeTx) {
    queueUploads(activeTx, [
      { key, file: entry.file, kind: entry.kind, ...entry.meta },
    ]);
  } else {
    startUploadForSlot(
      editor,
      state,
      options,
      slotKey,
      entry.file,
      entry.kind,
      entry.meta
    );
  }
  return true;
}

const DATA_IMAGE_URL_RE =
  /^data:(image\/(?:png|jpe?g|gif|webp|avif|bmp));base64,([A-Za-z0-9+/=]+)$/i;

const BLOB_IMAGE_URL_RE = /^blob:(?:null\/|[a-z][\d+.a-z-]*:)/i;

const isLocalImageUrl = (url: string): boolean => {
  const trimmed = url.trim();
  return DATA_IMAGE_URL_RE.test(trimmed) || BLOB_IMAGE_URL_RE.test(trimmed);
};

type PendingUpload = UploadCompletionMeta & {
  key: NodeKey;
  file: File;
  kind: UploadKind;
};
function superseded(editor: Editor, key: NodeKey, kind: UploadKind) {
  const controls = EDITOR_INTERNALS.get(editor);
  const session = controls?.getRawSession();
  const contains = (nodes: readonly Descendant[]): boolean =>
    nodes.some(
      (node) =>
        isElementNode(node) &&
        ((isUploadElement(editor, node) &&
          node.kind === kind &&
          session?.getNodeKey(node) === key) ||
          contains(node.children))
    );
  return controls
    ?.queuedCommits?.()
    .some(
      (c) =>
        c.changed.has('replace') ||
        c.effects.some(
          (e) =>
            e.type === UPLOAD_START_EFFECT &&
            starts.get(e.value)?.some((item) => item.key === key)
        ) ||
        (c.docChanged &&
          !contains(c.after.children) &&
          !Object.values(c.after.roots ?? {}).some(contains))
    );
}
const pictureMetadata =
  /*#__PURE__*/
  new WeakMap<
    File,
    { key: NodeKey; meta: UploadCompletionMeta; session: object }
  >();
const starts =
  /*#__PURE__*/
  new WeakMap<object, PendingUpload[]>();
const cancelled =
  /*#__PURE__*/
  new WeakSet<PendingUpload>();
const pendingByState =
  /*#__PURE__*/
  new WeakMap<StateStore<UploadPluginState>, Map<NodeKey, PendingUpload>>();
function cancelPending(
  state: StateStore<UploadPluginState>,
  editor: Editor,
  key: NodeKey
) {
  const tx = EDITOR_INTERNALS.get(editor)?.getActiveTransaction?.();
  const active = tx && activeStarts.get(tx.effects)?.get(key);
  if (active) cancelled.add(active);
  const pending = pendingByState.get(state);
  pending?.delete(key);
  for (const eff of editor.lastCommit()?.effects ?? []) {
    if (eff.type === UPLOAD_START_EFFECT) {
      for (const item of starts.get(eff.value) ?? []) {
        if (item.key === key) cancelled.add(item);
      }
    }
  }
}
const activeStarts =
  /*#__PURE__*/
  new WeakMap<Transaction['effects'], Map<NodeKey, PendingUpload>>();
const refusedCommands =
  /*#__PURE__*/
  new WeakMap<Transaction['effects'], WeakSet<object>>();
const UPLOAD_REFUSAL_EFFECT = Object.freeze({
  history: 'skip',
  key: 'uploadRefused',
});
function queueUploads(
  tx: Transaction,
  incoming: PendingUpload[],
  fill = false
) {
  const active =
    activeStarts.get(tx.effects) ?? new Map<NodeKey, PendingUpload>();
  const items =
    fill && commandTransactions.has(tx.effects)
      ? incoming.filter((item) => !active.has(item.key))
      : incoming;
  if (!items.length) return;
  if (fill && items.some((item) => active.has(item.key))) {
    throw new Error(
      'Upload fill names a draft that this update already gave a file.'
    );
  }
  for (const item of items) active.set(item.key, item);
  activeStarts.set(tx.effects, active);
  tx.history.isolate();
  const token = {};
  starts.set(token, items);
  tx.effects.emit(UPLOAD_START_EFFECT, token);
}

const UPLOAD_START_EFFECT = Object.freeze({
  history: 'skip',
  key: 'uploadStart',
});

function lowBytes(text: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(text.length));
  for (let i = 0; i < text.length; i += 1) {
    out[i] = text.charCodeAt(i) & 0xff;
  }
  return out;
}

function detectRasterFormat(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'png';
  }
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return 'jpeg';
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    return 'gif';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp';
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return 'bmp';
  }
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70 &&
    bytes[8] === 0x61 &&
    bytes[9] === 0x76 &&
    bytes[10] === 0x69 &&
    bytes[11] === 0x66
  ) {
    return 'avif';
  }
  return null;
}

function readLocalImageUrlToFile(
  rawUrl: string,
  stale: () => boolean
): File | null {
  const trimmed = rawUrl.trim();
  const dataMatch = DATA_IMAGE_URL_RE.exec(trimmed);
  if (dataMatch) {
    const mime = dataMatch[1].toLowerCase();
    const base64 = dataMatch[2];
    try {
      if (typeof globalThis.atob !== 'function') {
        return null;
      }
      const bytes = lowBytes(globalThis.atob(base64));
      const ext = mime.split('/')[1] ?? 'png';
      return new File([bytes], `image.${ext}`, { type: mime });
    } catch {
      return null;
    }
  }

  if (BLOB_IMAGE_URL_RE.test(trimmed) && typeof XMLHttpRequest === 'function') {
    try {
      const request = new XMLHttpRequest();
      // oxlint-disable-next-line react-doctor/no-sync-xhr -- Each draft must enter the paste's own update, and only a synchronous request reads a `blob:` address before that update commits.
      request.open('GET', trimmed, false);
      request.overrideMimeType('text/plain; charset=x-user-defined');
      if (stale()) return null;
      request.send();
      if (request.status !== 200) return null;
      const text = request.responseText;
      const contentLength = request.getResponseHeader('Content-Length');
      if (contentLength && text.length !== Number(contentLength)) {
        return null;
      }
      const format = detectRasterFormat(lowBytes(text.slice(0, 12)));
      if (!format || format === 'bmp' || format === 'avif') return null;
      return new File([lowBytes(text)], `image.${format}`, {
        type: `image/${format}`,
      });
    } catch {
      return null;
    }
  }

  return null;
}

/** Headless plugin managing upload admission, progress tracking, and replacement. */
function uploadActions(ctx: Record<string, unknown>) {
  const editor = ctx.editor as Editor;
  const tx = ctx.tx as Transaction;
  const state = (ctx.store ?? ctx.state) as StateStore<UploadPluginState>;
  const options = (ctx.options ?? DEFAULT_UPLOAD_OPTIONS) as BaseUploadOptions;
  if (state) initUploadState(state, options);
  const getActiveRoot = (): string | undefined => {
    const txRoot =
      tx.view?.root?.() ??
      (tx as unknown as { readonly root?: string }).root ??
      editor?.state.root;
    return typeof txRoot === 'string' && txRoot !== 'main' ? txRoot : undefined;
  };

  return {
    insertDraft(
      kind: UploadKind = 'image',
      insertOpts?: { readonly at?: Path }
    ) {
      if (isEditorReadOnly(editor)) return null;
      const path = blocksInsert(
        tx,
        { type: uploadType(editor), kind, children: [{ text: '' }] },
        { at: insertOpts?.at ?? [tx.children().length] }
      );
      return path ? (tx.key(path) as NodeKey) : null;
    },
    admit: (
      rawFiles: FileList | readonly File[],
      admitOptions?: UploadAdmitOptions
    ): UploadAdmission | UploadRefusal | undefined => {
      const files = normalizeFileArray(rawFiles);
      if (
        !files.length ||
        isEditorReadOnly(editor) ||
        authoredView(editor)?.preview
      ) {
        return undefined;
      }
      const verdict = validateBatch(
        editor,
        files,
        resolveUploadConfig(state, options),
        admitOptions?.kind
      );
      if (!verdict.ok) {
        const command = commandTransactions.get(tx.effects);
        if (command) {
          const seen = refusedCommands.get(tx.effects) ?? new WeakSet<object>();
          if (seen.has(command)) return { failure: verdict.failure };
          seen.add(command);
          refusedCommands.set(tx.effects, seen);
        }
        tx.effects.emit(UPLOAD_REFUSAL_EFFECT, verdict.failure);
        return { failure: verdict.failure };
      }
      let filled = false;
      return {
        drafts: verdict.kinds.map((kind) => ({
          children: [{ text: '' }],
          kind,
          type: uploadType(editor),
        })),
        fill: (keys) => {
          if (filled) {
            throw new Error('Upload fill runs once for each admitted batch.');
          }
          if (keys.length !== files.length) {
            throw new Error('Upload fill takes one draft key for each file.');
          }
          if (
            [...keys].some(
              (key) => typeof key !== 'string' && !Number.isSafeInteger(key)
            )
          ) {
            throw new Error('Upload fill takes node keys only.');
          }
          if (new Set(keys).size !== keys.length) {
            throw new Error(
              'Upload fill takes a different draft key for each file.'
            );
          }
          const items = files.map((file, i) => {
            const key = keys[i];
            const kind = verdict.kinds[i];
            const found = findNodeInTx(tx, key, getActiveRoot());
            if (found && isNodePendingDelete(editor, found.node)) {
              throw new Error(
                'Upload fill cannot give a file to a pending-deleted draft.'
              );
            }
            if (
              !found ||
              !isUploadElement(editor, found.node) ||
              found.node.kind !== kind
            ) {
              throw new Error(
                'Upload fill takes the key of a live upload draft of its file kind.'
              );
            }
            if (
              isNodeLocked(editor, found.path, found.root) ||
              hasReadOnlyAncestor(tx, found.path, found.root)
            ) {
              throw new Error(
                'Upload fill cannot give a file to a draft inside a read-only element.'
              );
            }
            return { file, key, kind, view: authoredView(editor) };
          });
          queueUploads(tx, items, true);
          filled = true;
        },
      };
    },
    cancel: (key: NodeKey): boolean => {
      cancelPending(state, editor, key);
      const active = activeStarts.get(tx.effects)?.get(key);
      if (active) cancelled.add(active);
      const entries = getUploadEntryMap(editor);
      const existing = entries.get(key);
      if (existing) {
        existing.controller.abort();
        entries.delete(key);
      }
      const tasks = state.get('tasks');
      const hadTask = Object.hasOwn(tasks, key);
      if (hadTask) {
        const nextTasks = { ...tasks };
        delete nextTasks[key];
        state.set('tasks', nextTasks);
      }
      maybeDetachUploadCleanupWatcher(editor);
      return Boolean(existing || hadTask);
    },
    retry: (key: NodeKey) =>
      retryUploadForSlot(editor, state, options, key, tx),
    submit: (
      rawFiles: FileList | readonly File[],
      place: UploadSubmitOptions = {}
    ): boolean | undefined => {
      if (isEditorReadOnly(editor) || authoredView(editor)?.preview) {
        return false;
      }
      const files = normalizeFileArray(rawFiles);
      if (!files.length) return false;
      const reject = (failure: UploadFailure) => {
        tx.effects.emit(UPLOAD_REFUSAL_EFFECT, failure);
        return true;
      };
      const noSpace = () =>
        reject({ code: 'does-not-fit', files, phase: 'placement' });
      const { slot } = place;
      const target = slot ?? place.before ?? place.after;
      const found = target ? findNodeInTx(tx, target, getActiveRoot()) : null;
      if (slot && !found) return undefined;
      if (
        target &&
        (!found ||
          isNodeLocked(editor, found.path, found.root) ||
          hasReadOnlyAncestor(tx, found.path, found.root))
      ) {
        return slot ? false : noSpace();
      }
      const draft =
        slot && found && isUploadElement(editor, found.node)
          ? found.node
          : undefined;
      if (slot && (!draft || isNodePendingDelete(editor, draft))) return false;
      const verdict = validateBatch(
        editor,
        files,
        resolveUploadConfig(state, options),
        place.kind,
        draft?.kind
      );
      if (!verdict.ok) return reject(verdict.failure);
      const sel = tx.selection();
      const root = found ? found.root : (getActiveRoot() ?? sel?.root);
      const drafts = verdict.kinds.slice(slot ? 1 : 0).map((kind) => ({
        type: uploadType(editor),
        kind,
        children: [{ text: '' }],
      }));
      const items: PendingUpload[] = slot
        ? [{ key: slot, kind: verdict.kinds[0], file: files[0] }]
        : [];
      if (drafts.length) {
        const path = blocksInsert(tx, drafts, {
          ...(place.before
            ? { before: found?.path }
            : place.at
              ? { at: place.at as Path }
              : found?.node.type === 'summary' && place.after
                ? {
                    at: [
                      ...found.path.slice(0, -1),
                      (found.path.at(-1) ?? 0) + 1,
                    ],
                  }
                : found
                  ? { after: found.path }
                  : {}),
          replaceEmpty:
            slot || found?.node.type === 'summary'
              ? false
              : (place.replaceEmpty ?? !target),
          root,
        });
        if (!path) return noSpace();
        for (let i = 0; i < drafts.length; i++) {
          const key = tx.key(
            nodesGet(
              tx,
              [...path.slice(0, -1), (path.at(-1) ?? 0) + i],
              root
            )?.[0]
          );
          if (!key) {
            throw new Error(
              'Upload insertion did not retain its node identity.'
            );
          }
          items.push({ key, kind: drafts[i].kind, file: files[items.length] });
        }
      }
      const view = authoredView(editor);
      queueUploads(
        tx,
        items.map((item) => ({ ...item, view }))
      );
      return true;
    },
    upsert: (
      input?: {
        readonly kind?: UploadKind;
        readonly [key: string]: unknown;
      },
      opts?: {
        readonly after?: Path | NodeKey;
        readonly at?: Path;
        readonly before?: Path;
        readonly replaceEmpty?: boolean;
        readonly root?: string;
        readonly select?: boolean;
      }
    ): boolean => {
      if (isEditorReadOnly(editor)) return false;
      const kind: UploadKind = isUploadKind(input?.kind) ? input.kind : 'image';
      const draft: ElementNode = {
        ...input,
        children: [{ text: '' }],
        kind,
        type: uploadType(editor),
      };
      const currentBlock =
        !opts?.after && !opts?.before && !opts?.at ? nodesBlock(tx) : undefined;
      const inserted = blocksInsert(tx, draft, {
        ...(currentBlock ? { after: currentBlock[1] } : {}),
        replaceEmpty: true,
        ...opts,
        after:
          typeof opts?.after === 'string'
            ? nodesGet(tx, opts.after)?.[1]
            : (opts?.after ?? currentBlock?.[1]),
      });
      return inserted !== false && inserted !== undefined;
    },
  };
}

function uploadApi({
  editor,
  options,
  state,
}: PluginContext<BaseUploadOptions, UploadPluginState>) {
  initUploadState(state, options);
  return {
    accept: (kind?: UploadKind): string | undefined => {
      const cfg = resolveUploadConfig(state, options);
      if (kind) {
        const list = cfg.rules[kind]?.accept;
        return list && list.length > 0 ? list.join(',') : undefined;
      }
      const all = UPLOAD_KINDS.flatMap((k) => cfg.rules[k]?.accept ?? []);
      return all.length > 0 ? all.join(',') : undefined;
    },
    cancel: (key: NodeKey): boolean => {
      cancelPending(state, editor, key);
      const slotKey = String(key);
      const entries = getUploadEntryMap(editor);
      const existing = entries.get(String(slotKey));
      if (existing) {
        existing.controller.abort();
        entries.delete(String(slotKey));
      }
      const tasks = state.get('tasks');
      const hadTask = Object.hasOwn(tasks, slotKey);
      if (hadTask) {
        const nextTasks = { ...tasks };
        delete nextTasks[slotKey];
        state.set('tasks', nextTasks);
      }
      maybeDetachUploadCleanupWatcher(editor);
      return Boolean(existing || hadTask);
    },
    fitsAfter: (key: NodeKey): boolean => {
      const found = findNodeByKey(editor, key);
      if (!found || !isUploadElement(editor, found.node)) return false;
      const rawSlotKind = (found.node as Record<string, unknown>).kind;
      if (!isUploadKind(rawSlotKind)) return false;
      const lockPort = editor.getPort(LockPolicyPort);
      if (lockPort?.isPathLocked(found.path, found.root)) return false;
      const parentPath = found.path.slice(0, -1);
      if (parentPath.length > 0) {
        if (lockPort?.isPathLocked(parentPath, found.root)) return false;
        const parent = nodeGet(editor, parentPath, found.root);
        if (!parent || !isElementNode(parent)) return false;
        if (!schemaCanPlace(editor, [found.node], { parent })) {
          return false;
        }
      }
      return true;
    },
  };
}

/** Track uploads for an editor and cancel pending transfers when it closes. */
export const BaseUploadPlugin = definePlugin<
  'upload',
  BaseUploadOptions,
  UploadElement,
  ReturnType<typeof uploadActions>,
  ReturnType<typeof uploadApi>,
  UploadPluginState
>({
  activate: (ctx) => {
    const editor = ctx.editor as Editor;
    const state = ctx.state as StateStore<UploadPluginState>;
    const options = (ctx.options ??
      DEFAULT_UPLOAD_OPTIONS) as BaseUploadOptions;
    initUploadState(state, options);
    const boundSession = getRawSession(editor);
    const binding: UploadSessionBinding = { options, state };
    UPLOAD_BINDINGS_BY_SESSION.set(boundSession, binding);
    return () => {
      abortEditorUploads(editor, state, boundSession);
      if (UPLOAD_BINDINGS_BY_SESSION.get(boundSession) === binding) {
        UPLOAD_BINDINGS_BY_SESSION.delete(boundSession);
      }
    };
  },
  api: uploadApi,
  slots: inputStages<FeatureStage>(
    {
      feature: 'getUploadSubmitFn',
      intent:
        (editor: Editor) =>
        (
          files: FileList | readonly File[],
          options?: Record<string, unknown>
        ): boolean =>
          uploadSubmit(editor, files, options) === true,
    },
    { feature: 'handleDroppedFilesUpload', intent: handleDroppedFilesUpload }
  ),
  contributions: [
    {
      point: { id: 'transfer.veto' },
      value: (
        {
          fromRoot,
          targetRoot,
          intent,
          payload,
        }: {
          fromRoot?: string;
          targetRoot?: string;
          intent: string;
          payload: { kind: string; nodes: readonly unknown[] };
        },
        editor: Editor
      ) =>
        intent === 'move' &&
        fromRoot !== targetRoot &&
        payload.kind === 'nodes' &&
        payload.nodes.some((node) => isUploadElement(editor, node)),
    },
  ],
  formats: { html: { serialize: () => '' } },
  renderStatic: () => '',
  dependencies: [StandardSurfacesPlugin],
  key: 'upload',
  node: { type: 'upload', isolating: true, void: true },
  options: DEFAULT_UPLOAD_OPTIONS,
  stateFields: (): UploadPluginState => ({
    accept: () => null,
    maxFiles: Number.POSITIVE_INFINITY,
    onError: null,
    rules: { audio: {}, file: {}, image: {}, video: {} },
    task: () => undefined,
    tasks: {},
    upload: null,
  }),
  update: uploadActions,
}).extend(({ editor, options, state }) => {
  const ed = editor;
  const opts = (options ?? {}) as BaseUploadOptions;
  const st = state as StateStore<UploadPluginState>;

  const hasNonEmptyCaption = (children: readonly Descendant[]): boolean =>
    children.some((child) =>
      isTextNode(child) ? child.text.length > 0 : isElementNode(child)
    );

  const PRESERVED_BLOCK_LAYOUT_PROPS = [
    'align',
    'checked',
    'indent',
    'listId',
    'listLevels',
    'listRestart',
    'listStart',
    'listStyle',
    'listType',
    'textAlign',
  ] as const;

  const collectLocalImages = (
    nodes: readonly Descendant[],
    getKey: (el: ElementNode) => NodeKey | null | undefined
  ): Array<{
    readonly children?: readonly Descendant[];
    readonly extraProps: Readonly<Record<string, unknown>>;
    readonly key: NodeKey;
    readonly url: string;
  }> => {
    const found: Array<{
      readonly children?: readonly Descendant[];
      readonly extraProps: Readonly<Record<string, unknown>>;
      readonly key: NodeKey;
      readonly url: string;
    }> = [];
    const walk = (list: readonly Descendant[]) => {
      for (const n of list) {
        if (!isElementNode(n)) continue;
        const rec = n as Record<string, unknown>;
        const url = typeof rec.url === 'string' ? rec.url : '';
        if ((n.type === 'img' || n.type === 'image') && isLocalImageUrl(url)) {
          const ownsRoot = (node: Descendant): boolean =>
            isElementNode(node) &&
            (!!node.childRoots || node.children.some(ownsRoot));
          if (ownsRoot(n)) continue;
          const key = getKey(n);
          if (key) {
            const extraProps: Record<string, unknown> = {};
            for (const propKey of [
              'alt',
              'naturalHeight',
              'naturalWidth',
              'title',
              'width',
              ...PRESERVED_BLOCK_LAYOUT_PROPS,
            ] as const) {
              if (rec[propKey] !== undefined) {
                extraProps[propKey] = rec[propKey];
              }
            }
            found.push({
              ...(hasNonEmptyCaption(n.children)
                ? { children: n.children.map((c) => ({ ...c })) }
                : {}),
              extraProps,
              key,
              url,
            });
          }
          continue;
        }
        if (n.children.length > 0) walk(n.children);
      }
    };
    walk(nodes);
    return found;
  };

  return {
    api: () => ({
      task: (key: NodeKey): UploadTask | undefined => {
        const tasks = st.get('tasks');
        return Object.hasOwn(tasks, key)
          ? (getUploadEntryMap(ed).get(key)?.task ?? tasks[key])
          : undefined;
      },
    }),
    commands: ({
      around,
    }: {
      readonly around: (cmd: string, fn: (ctx: any) => any) => any;
    }) => [
      around('insertData', ({ input, next, state: commandState }) => {
        const cmdState = commandState as {
          transaction: ((fn: (tx: Transaction) => void) => unknown) & {
            extend: (base: unknown, fn: (tx: Transaction) => void) => unknown;
          };
        };
        if (
          input?.files?.length &&
          !input.getData?.('text/html') &&
          !input.getData?.('application/x-editor-fragment')
        ) {
          return cmdState.transaction((tx) => {
            tx.tags.add('paste');
            uploadSubmit(tx, input.files);
          });
        }
        const internal = EDITOR_INTERNALS.get(ed);
        if (internal?.isDestroyed()) return next();
        const active = internal?.getActiveTransaction?.();
        const sel = active?.selection() ?? selectionGet(ed);
        const activeRoot = sel?.root ?? ed.state.root;
        if (
          sel?.kind === 'text' &&
          nodeGet(ed, [sel.anchor.path[0]], activeRoot)?.type === 'codeBlock'
        ) {
          const text = input?.getData?.('text/plain');
          return text
            ? cmdState.transaction((tx) => textInsert(tx, text))
            : false;
        }
        const roots = Object.keys(
          (active?.getValue() ?? valueGet(ed)).roots ?? {}
        );
        const existingKeys = new Set(
          collectLocalImages(
            active?.children(activeRoot) ?? childrenGet(ed, activeRoot),
            (el) =>
              active ? active.key(el, activeRoot) : nodeKey(ed, el, activeRoot)
          ).map((m) => m.key)
        );
        const pasted = next();
        if (
          internal?.isDestroyed() ||
          isEditorReadOnly(ed) ||
          ed.getPort(AuthoredPolicyPort)?.getMode() === 'suggesting' ||
          authoredView(ed)?.preview
        ) {
          return pasted;
        }
        const cfg = resolveUploadConfig(st, opts);
        const imageRule = cfg.rules.image;
        if (!cfg.upload || !imageRule) return pasted;
        return cmdState.transaction.extend(pasted, (tx) => {
          const addedRoot = Object.keys(tx.getValue().roots ?? {}).some(
            (r) => !roots.includes(r)
          );
          const prevSel = tx.selection();
          const added = collectLocalImages(
            tx.children(activeRoot),
            (el) => tx.key(el, activeRoot) as NodeKey
          ).filter((m) => !existingKeys.has(m.key));
          const before = tx.children(activeRoot);
          const stale = () =>
            authoredView(ed)?.preview ||
            EDITOR_INTERNALS.get(ed)?.isDestroyed() ||
            isEditorReadOnly(ed) ||
            ed.getPort(AuthoredPolicyPort)?.getMode() === 'suggesting' ||
            tx.children(activeRoot) !== before ||
            st.get('upload') !== cfg.upload ||
            st.get('rules') !== cfg.rules ||
            st.get('maxFiles') !== cfg.maxFiles;
          const pictures = [];
          for (const item of added) {
            if (addedRoot && BLOB_IMAGE_URL_RE.test(item.url)) continue;
            if (authoredView(ed)?.preview) {
              throw new Error('Cannot paste into an authored preview.');
            }
            if (stale()) return;
            const listEntry = ed.kit?.pluginsByKey?.get('list');
            const rawListTargets =
              (
                listEntry?.options as
                  | { readonly targetPlugins?: readonly unknown[] }
                  | undefined
              )?.targetPlugins ??
              (
                listEntry?.handle?.spec as
                  | { readonly targetPlugins?: readonly unknown[] }
                  | undefined
              )?.targetPlugins ??
              [];
            if (
              item.extraProps.listType &&
              !rawListTargets.some((target) =>
                typeof target === 'string'
                  ? target === 'upload'
                  : (
                      target as {
                        readonly key?: string;
                        readonly name?: string;
                      }
                    )?.key === 'upload' ||
                    (
                      target as {
                        readonly key?: string;
                        readonly name?: string;
                      }
                    )?.name === 'upload'
              )
            ) {
              continue;
            }
            const target = nodesGet(tx, item.key, activeRoot);
            if (!target) continue;
            const parent =
              target[1].length > 1
                ? nodesGet(tx, target[1].slice(0, -1), activeRoot)?.[0]
                : null;
            if (
              parent &&
              isElementNode(parent) &&
              !ed.state.schema.canInsert(parent.type, uploadType(ed))
            ) {
              continue;
            }
            const file = readLocalImageUrlToFile(item.url, () =>
              Boolean(stale())
            );
            if (!file) continue;
            pictures.push({ ...item, file });
            if (
              refusedWhateverFollows(pictures.length, imageRule, cfg.maxFiles)
            ) {
              break;
            }
          }
          if (authoredView(ed)?.preview) {
            throw new Error('Cannot paste into an authored preview.');
          }
          if (!pictures.length || stale()) return;
          const verdict = validateBatch(
            ed,
            pictures.map((item) => item.file),
            cfg,
            'image'
          );
          if (stale()) return;
          if (!verdict.ok) {
            tx.effects.emit(UPLOAD_REFUSAL_EFFECT, verdict.failure);
            return;
          }
          const queued: Array<{
            readonly children?: readonly Descendant[];
            readonly draftKey: NodeKey;
            readonly extraProps: Readonly<Record<string, unknown>>;
            readonly file: File;
          }> = [];
          let lastReplacedPath: Path | null = null;
          for (let i = pictures.length - 1; i >= 0; i -= 1) {
            const item = pictures[i];
            const { file } = item;
            const targetEntry = nodesGet(tx, item.key, activeRoot);
            if (!targetEntry) continue;
            const layoutProps: Record<string, unknown> = {};
            for (const propKey of PRESERVED_BLOCK_LAYOUT_PROPS) {
              if (item.extraProps[propKey] !== undefined) {
                layoutProps[propKey] = item.extraProps[propKey];
              }
            }
            nodesReplace(
              tx,
              {
                ...layoutProps,
                children: [{ text: '' }],
                kind: 'image',
                type: uploadType(ed),
              },
              {
                at: item.key,
                foldIntoInsert: true,
                ...(activeRoot ? { root: activeRoot } : {}),
              }
            );
            lastReplacedPath = targetEntry[1];
            const replaced = nodesGet(tx, targetEntry[1], activeRoot)?.[0];
            const draftKey =
              replaced && isElementNode(replaced)
                ? (tx.key(replaced, activeRoot) as NodeKey)
                : undefined;
            if (draftKey) {
              queued.push({
                ...(item.children ? { children: item.children } : {}),
                draftKey,
                extraProps: item.extraProps,
                file,
              });
            }
          }
          if (queued.length > 0) {
            queueUploads(
              tx,
              queued.reverse().map(({ draftKey, ...item }) => ({
                ...item,
                key: draftKey,
                kind: 'image',
              }))
            );
            if (tx.selection() === null && prevSel !== null) {
              const fallbackPt = lastReplacedPath
                ? pointsStart(tx, lastReplacedPath, activeRoot)
                : null;
              if (fallbackPt) {
                tx.setSelection({
                  anchor: fallbackPt,
                  focus: fallbackPt,
                  kind: 'text',
                  ...(activeRoot ? { root: activeRoot } : {}),
                });
              } else {
                tx.setSelection(prevSel);
              }
            }
          }
        });
      }),
    ],
    on: {
      commit({ commit }: { commit: Commit }) {
        const pending =
          pendingByState.get(st) ?? new Map<NodeKey, PendingUpload>();
        pendingByState.set(st, pending);
        if (commit.changed.has('replace')) pending.clear();
        if (commit.docChanged && pending.size) {
          const session = EDITOR_INTERNALS.get(ed)?.getRawSession();
          const live = new Set<NodeKey>();
          const scan = (nodes: readonly Descendant[]) => {
            for (const node of nodes) {
              if (isElementNode(node)) {
                if (isUploadElement(ed, node) && session) {
                  const key = session.getNodeKey(node);
                  if (pending.get(key)?.kind === node.kind) live.add(key);
                }
                scan(node.children);
              }
            }
          };
          scan(commit.after.children);
          for (const children of Object.values(commit.after.roots ?? {})) {
            scan(children);
          }
          for (const key of pending.keys()) {
            if (!live.has(key)) pending.delete(key);
          }
        }
        for (const eff of commit.effects) {
          if (eff.type === UPLOAD_START_EFFECT) {
            for (const item of starts.get(eff.value) ?? []) {
              if (cancelled.has(item)) pending.delete(item.key);
              else pending.set(item.key, item);
            }
          }
        }
      },
    },
    afterPublish({ commit }: { commit: Commit }) {
      const pending = pendingByState.get(st);
      for (const eff of commit.effects) {
        if (eff.type === UPLOAD_REFUSAL_EFFECT) {
          notifyFailure(ed, st, eff.value as UploadFailure);
        }
        if (eff.type !== UPLOAD_START_EFFECT) continue;
        const items = starts.get(eff.value) ?? [];
        starts.delete(eff.value);
        for (const item of items) {
          if (uploadOwnerDisposed(ed)) return;
          if (
            pending?.get(item.key) !== item ||
            superseded(ed, item.key, item.kind)
          ) {
            continue;
          }
          pending.delete(item.key);
          const found = findNodeByKey(ed, item.key);
          if (
            !found ||
            !isUploadElement(ed, found.node) ||
            found.node.kind !== item.kind ||
            isNodePendingDelete(ed, found.node)
          ) {
            continue;
          }
          startUploadForSlot(
            ed,
            st,
            opts,
            item.key,
            item.file,
            item.kind,
            item.extraProps || item.children || item.view
              ? {
                  extraProps: item.extraProps,
                  children: item.children,
                  view: item.view,
                }
              : undefined
          );
        }
      }
    },
  };
});

/** Void element node representing an in-progress media upload placeholder. */
export type UploadElement = ElementNode & {
  readonly kind: UploadKind;
  readonly type: 'upload';
};

const carriesFiles = (dataTransfer: DataTransfer | null | undefined): boolean =>
  Boolean(dataTransfer && Array.from(dataTransfer.types).includes('Files'));

function matchesUploadAccept(
  file: File,
  accept: readonly string[] | undefined
): boolean {
  if (!accept || accept.length === 0) return true;
  const mime =
    (file.type ?? '').trim().toLowerCase().split(';')[0]?.trim() ?? '';
  const name = (file.name ?? '').toLowerCase();
  for (const raw of accept) {
    const token = raw.trim().toLowerCase();
    if (!token) continue;
    if (token === '*' || token === '*/*') return true;
    if (token.endsWith('/*')) {
      if (mime.startsWith(token.slice(0, -1))) return true;
    } else if (token.startsWith('.')) {
      if (name.endsWith(token)) return true;
    } else if (mime === token) {
      return true;
    }
  }
  return false;
}

function classifyUploadFile(
  file: File,
  rules: UploadRules | undefined
): UploadKind | null {
  const mime =
    (file.type ?? '').trim().toLowerCase().split(';')[0]?.trim() ?? '';
  const inferred: UploadKind = mime.startsWith('image/')
    ? 'image'
    : mime.startsWith('video/')
      ? 'video'
      : mime.startsWith('audio/')
        ? 'audio'
        : 'file';
  if (!rules) return inferred;
  const inferredRule = rules[inferred];
  if (
    inferredRule !== undefined &&
    matchesUploadAccept(file, inferredRule.accept)
  ) {
    return inferred;
  }
  for (const kind of UPLOAD_KINDS) {
    const rule = rules[kind];
    if (!rule) continue;
    if (kind === 'file' && !rule.accept?.length) return 'file';
    if (rule.accept?.length && matchesUploadAccept(file, rule.accept)) {
      return kind;
    }
  }
  return rules.file !== undefined ? 'file' : null;
}

type DragEventLike = {
  readonly dataTransfer?: DataTransfer | null;
  readonly defaultPrevented?: boolean;
  readonly preventDefault: () => void;
  readonly stopPropagation: () => void;
};

function findNodeByKeyAcrossRoots(
  editor: Editor,
  key: NodeKey
): {
  readonly node: unknown;
  readonly path: Path;
  readonly root?: string;
} | null {
  const mainFound = nodesGet(editor, key, 'main');
  if (mainFound) {
    return { node: mainFound[0], path: mainFound[1] };
  }
  const { roots } = valueGet(editor);
  if (roots) {
    for (const rootName of Object.keys(roots)) {
      if (!Object.hasOwn(roots, rootName)) continue;
      const found = nodesGet(editor, key, rootName);
      if (found) {
        return { node: found[0], path: found[1], root: rootName };
      }
    }
  }
  return null;
}

const MULTI_CHILD_CONTENT_RE = /[+*]|\{\s*\d+\s*,\s*(?:[2-9]|\d{2,}|)\s*\}/;

function fitsAfterWithDrag(editor: Editor, key: NodeKey): boolean {
  if (editor.state.readOnly) return false;
  const found = findNodeByKeyAcrossRoots(editor, key);
  if (!found || !isElementNode(found.node) || found.node.type !== 'upload') {
    return false;
  }
  const rawSlotKind = (found.node as Record<string, unknown>).kind;
  if (
    typeof rawSlotKind !== 'string' ||
    !(UPLOAD_KINDS as readonly string[]).includes(rawSlotKind)
  ) {
    return false;
  }
  const lockPort = editor.getPort(LockPolicyPort);
  if (lockPort?.isPathLocked(found.path, found.root)) return false;
  const parentPath = found.path.slice(0, -1);
  if (parentPath.length > 0) {
    if (lockPort?.isPathLocked(parentPath, found.root)) return false;
    const parent = nodeGet(editor, parentPath, found.root);
    if (!parent || !isElementNode(parent)) return false;
    if (!editor.state.schema.canInsert(parent.type, 'upload')) {
      return false;
    }
    const parentDef = editor.state.schema.element(parent.type) as
      | { readonly content?: unknown; readonly object?: boolean }
      | undefined;
    if (parentDef?.object === true) return false;
    if (
      typeof parentDef?.content === 'string' &&
      !MULTI_CHILD_CONTENT_RE.test(parentDef.content)
    ) {
      return false;
    }
  }
  return true;
}

const uploadDrag = {
  activate: ({
    editor,
    onCleanup,
  }: {
    editor: Editor;
    onCleanup: (fn: () => void) => void;
  }) => {
    const session = getRawSession(editor);
    UPLOAD_DRAG_SESSIONS.add(session);
    onCleanup(() => {
      UPLOAD_DRAG_SESSIONS.delete(session);
    });
  },
  slots: {
    ...dndInputSlots,
    inputStages: [
      ...((BaseUploadPlugin.spec.slots?.inputStages as
        | readonly unknown[]
        | undefined) ?? []),
      ...(dndInputSlots.inputStages ?? []),
    ],
  },
  api: ({ editor }: { editor: Editor }) => ({
    fitsAfter: (key: NodeKey): boolean => fitsAfterWithDrag(editor, key),
  }),
  on: {
    dragOver: ({
      editor,
      event,
    }: {
      readonly editor: Editor;
      readonly event: DragEventLike;
    }) => {
      if (event.defaultPrevented || !carriesFiles(event.dataTransfer)) {
        return undefined;
      }
      const type = uploadType(editor);
      const fileDropBlock = { children: [{ text: '' }], kind: 'file', type };
      const target = resolveEditorDragTarget(editor, event, {
        files: fileDropBlock,
      });

      indicateEditorDrag(editor, target ?? null);
      // native-override: HTML5 file dragover requires preventDefault to control dropEffect and suppress the native text drop caret
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = target ? 'copy' : 'none';
      }

      return true;
    },
    drop: ({
      editor,
      event,
    }: {
      readonly editor: Editor;
      readonly event: DragEventLike;
    }) => {
      if (event.defaultPrevented || !carriesFiles(event.dataTransfer)) {
        return undefined;
      }
      const { dataTransfer } = event;
      if (!dataTransfer) return undefined;

      const type = uploadType(editor);
      const fileDropBlock = { children: [{ text: '' }], kind: 'file', type };
      const droppedFiles = Array.from(dataTransfer.files);
      const rules = UPLOAD_BINDINGS_BY_SESSION.get(
        getRawSession(editor)
      )?.state.get('rules');
      const fallbackKind =
        UPLOAD_KINDS.find((kind) => rules?.[kind] !== undefined) ?? 'file';
      const drafts = droppedFiles.map((file) => ({
        children: [{ text: '' }],
        kind: classifyUploadFile(file, rules) ?? fallbackKind,
        type,
      }));
      const target = resolveEditorDragTarget(editor, event, {
        files: drafts.length > 0 ? drafts : fileDropBlock,
      }) as
        | Readonly<{ edge?: 'after' | 'before'; key?: NodeKey }>
        | null
        | undefined;

      indicateEditorDrag(editor, null);
      // native-override: HTML5 file drop requires preventDefault so the browser does not navigate to the dropped file
      event.preventDefault();
      event.stopPropagation();
      if (!target || !('edge' in target) || !target.key) return true;

      uploadSubmit(
        editor,
        dataTransfer.files,
        target.edge === 'before'
          ? { before: target.key }
          : { after: target.key, replaceEmpty: true }
      );

      return true;
    },
  },
};

/** Uploads with file drag and drop enabled. */
export const UploadPlugin =
  BaseUploadPlugin.extend<typeof uploadDrag>(uploadDrag);

/** Plugin handle type for the upload plugin. */
export type UploadDefinition = typeof UploadPlugin;

/** Returns the HTML `accept` filter string for one upload kind or all configured kinds on `editor`. */
export const uploadAccept = (
  editor: Editor,
  kind?: UploadKind
): string | undefined => {
  const { options, state } = requireUploadBinding(editor);
  const cfg = resolveUploadConfig(state, options);
  if (kind) {
    const list = cfg.rules[kind]?.accept;
    return list && list.length > 0 ? list.join(',') : undefined;
  }
  const all = UPLOAD_KINDS.flatMap((k) => cfg.rules[k]?.accept ?? []);
  return all.length > 0 ? all.join(',') : undefined;
};

/** Cancels and removes an active or queued upload task identified by `key` on `target`. */
export const uploadCancel = (
  target: Editor | Transaction,
  key: NodeKey
): boolean => {
  const { editor, tx } = resolveUploadTarget(target);
  const { state } = requireUploadBinding(editor);
  cancelPending(state, editor, key);
  if (tx) {
    const active = activeStarts.get(tx.effects)?.get(key);
    if (active) cancelled.add(active);
  }
  const slotKey = String(key);
  const entries = getUploadEntryMap(editor);
  const existing = entries.get(slotKey);
  if (existing) {
    existing.controller.abort();
    entries.delete(slotKey);
  }
  const tasks = state.get('tasks');
  const hadTask = Object.hasOwn(tasks, slotKey);
  if (hadTask) {
    const nextTasks = { ...tasks };
    delete nextTasks[slotKey];
    state.set('tasks', nextTasks);
  }
  maybeDetachUploadCleanupWatcher(editor);
  return Boolean(existing || hadTask);
};

/** Returns whether additional upload drafts can be placed beside the upload draft at `key` on `editor`. */
export const uploadFitsAfter = (editor: Editor, key: NodeKey): boolean => {
  if (UPLOAD_DRAG_SESSIONS.has(getRawSession(editor))) {
    return fitsAfterWithDrag(editor, key);
  }
  const found = findNodeByKey(editor, key);
  if (!found || !isUploadElement(editor, found.node)) return false;
  const rawSlotKind = (found.node as Record<string, unknown>).kind;
  if (!isUploadKind(rawSlotKind)) return false;
  const lockPort = editor.getPort(LockPolicyPort);
  if (lockPort?.isPathLocked(found.path, found.root)) return false;
  const parentPath = found.path.slice(0, -1);
  if (parentPath.length > 0) {
    if (lockPort?.isPathLocked(parentPath, found.root)) return false;
    const parent = nodeGet(editor, parentPath, found.root);
    if (!parent || !isElementNode(parent)) return false;
    if (!schemaCanPlace(editor, [found.node], { parent })) {
      return false;
    }
  }
  return true;
};

/** Returns the live `UploadTask` handle for an upload draft `key` on `editor`, if active. */
export const uploadTask = (
  editor: Editor,
  key: NodeKey
): UploadTask | undefined => {
  const { state } = requireUploadBinding(editor);
  const tasks = state.get('tasks');
  return Object.hasOwn(tasks, key)
    ? (getUploadEntryMap(editor).get(key)?.task ?? tasks[key])
    : undefined;
};

/** Validates a batch of files for upload and returns draft nodes plus a `fill` binder, or a refusal. */
export const uploadAdmit = (
  target: Editor | Transaction,
  rawFiles: FileList | readonly File[],
  admitOptions?: UploadAdmitOptions
): UploadAdmission | UploadRefusal | undefined => {
  const { editor, tx } = resolveUploadTarget(target);
  if (isEditorReadOnly(editor)) return undefined;
  const { options, state } = requireUploadBinding(editor);
  if (tx) {
    return uploadActions({ editor, options, state, store: state, tx }).admit(
      rawFiles,
      admitOptions
    );
  }
  let result: UploadAdmission | UploadRefusal | undefined;
  editor.tx((innerTx) => {
    result = uploadActions({
      editor,
      options,
      state,
      store: state,
      tx: innerTx,
    }).admit(rawFiles, admitOptions);
  });
  return result;
};

/** Inserts an empty upload draft block of `kind` into `target` and returns its node key. */
export const uploadInsertDraft = (
  target: Editor | Transaction,
  kind: UploadKind = 'image',
  insertOpts?: Readonly<{ at?: Path }>
): NodeKey | null => {
  const { editor, tx } = resolveUploadTarget(target);
  if (isEditorReadOnly(editor)) return null;
  const { options, state } = requireUploadBinding(editor);
  if (tx) {
    return uploadActions({
      editor,
      options,
      state,
      store: state,
      tx,
    }).insertDraft(kind, insertOpts);
  }
  let key: NodeKey | null = null;
  editor.tx((innerTx) => {
    key = uploadActions({
      editor,
      options,
      state,
      store: state,
      tx: innerTx,
    }).insertDraft(kind, insertOpts);
  });
  return key;
};

/** Retries a failed or deferred upload for the draft slot at `key` on `target`. */
export const uploadRetry = (
  target: Editor | Transaction,
  key: NodeKey
): boolean | undefined => {
  const { editor, tx } = resolveUploadTarget(target);
  if (!tx && unwrapParentEditor(editor) !== editor && editor.state.readOnly) {
    throw new Error('Cannot update a read-only editor view.');
  }
  if (isEditorReadOnly(editor)) return false;
  const { options, state } = requireUploadBinding(editor);
  if (tx) return retryUploadForSlot(editor, state, options, key, tx);
  let result: boolean | undefined;
  editor.tx((innerTx) => {
    result = retryUploadForSlot(editor, state, options, key, innerTx);
  });
  return result;
};

/** Admits, inserts drafts for, and starts uploading `rawFiles` on `target`. */
export const uploadSubmit = (
  target: Editor | Transaction,
  rawFiles: FileList | readonly File[],
  place: UploadSubmitOptions = {}
): boolean | undefined => {
  const { editor, tx } = resolveUploadTarget(target);
  if (!tx && unwrapParentEditor(editor) !== editor && editor.state.readOnly) {
    throw new Error('Cannot update a read-only editor view.');
  }
  if (isEditorReadOnly(editor)) return false;
  const { options, state } = requireUploadBinding(editor);
  if (tx) {
    return uploadActions({ editor, options, state, store: state, tx }).submit(
      rawFiles,
      place
    );
  }
  let result: boolean | undefined;
  editor.tx((innerTx) => {
    result = uploadActions({
      editor,
      options,
      state,
      store: state,
      tx: innerTx,
    }).submit(rawFiles, place);
  });
  return result;
};

/** Inserts an upload placeholder block into `target`, replacing an empty block by default. */
export const uploadUpsert = (
  target: Editor | Transaction,
  input?: Readonly<{
    readonly kind?: UploadKind;
    readonly [key: string]: unknown;
  }>,
  opts?: Readonly<{
    readonly after?: Path | NodeKey;
    readonly at?: Path;
    readonly before?: Path;
    readonly replaceEmpty?: boolean;
    readonly root?: string;
    readonly select?: boolean;
  }>
): boolean => {
  const { editor, tx } = resolveUploadTarget(target);
  if (!tx && unwrapParentEditor(editor) !== editor && editor.state.readOnly) {
    throw new Error('Cannot update a read-only editor view.');
  }
  if (isEditorReadOnly(editor)) return false;
  const { options, state } = requireUploadBinding(editor);
  if (tx) {
    return uploadActions({ editor, options, state, store: state, tx }).upsert(
      input,
      opts
    );
  }
  let ok = false;
  editor.tx((innerTx) => {
    ok = uploadActions({
      editor,
      options,
      state,
      store: state,
      tx: innerTx,
    }).upsert(input, opts);
  });
  return ok;
};
