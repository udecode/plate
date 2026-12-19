import {
  AuthoredPolicyPort,
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  LockPolicyPort,
  type NodeKey,
  type Path,
  type StateStore,
  type Transaction,
} from '../../core';
import { getRawSession } from '../../core/commit-pipeline';
import {
  decideInterchangeUrl,
  hasAsciiControl,
  hasDangerousUrlScheme,
} from '../../interchange/url-policy';
import { classifyUploadFile } from './uploadRules.internal';

/** Supported media kinds accepted by the upload plugin. */
export const UPLOAD_KINDS = ['audio', 'file', 'image', 'video'] as const;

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

const UPLOAD_ENTRIES_BY_SESSION = new WeakMap<
  object,
  Map<string, InternalUploadEntry>
>();
const UPLOAD_WATCHERS_BY_SESSION = new WeakMap<object, () => void>();
const INITIALIZED_UPLOAD_STATES = new WeakSet<StateStore<UploadPluginState>>();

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
    const found = tx.nodes.get(target, preferredRoot);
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
  const primary = tx.nodes.get(target, firstRoot);
  if (primary) {
    return {
      node: primary[0],
      path: primary[1],
      ...(firstRoot !== 'main' ? { root: firstRoot } : {}),
    };
  }
  if (firstRoot !== 'main') {
    const mainFound = tx.nodes.get(target, 'main');
    if (mainFound) {
      return { node: mainFound[0], path: mainFound[1] };
    }
  }
  const { roots } = tx.getValue();
  if (roots) {
    for (const rootName of Object.keys(roots)) {
      if (!Object.hasOwn(roots, rootName) || rootName === firstRoot) continue;
      const found = tx.nodes.get(target, rootName);
      if (found) {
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
    const found = editor.read.nodes.get(key, preferredRoot);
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
  const mainFound = editor.read.nodes.get(key, 'main');
  if (mainFound) {
    return { node: mainFound[0], path: mainFound[1] };
  }
  const { roots } = editor.read.value();
  if (roots) {
    for (const rootName of Object.keys(roots)) {
      if (!Object.hasOwn(roots, rootName)) continue;
      const found = editor.read.nodes.get(key, rootName);
      if (found) {
        return { node: found[0], path: found[1], root: rootName };
      }
    }
  }
  return null;
}

function isEmptyReplaceableBlock(editor: Editor, node: Descendant): boolean {
  if (!isElementNode(node) || editor.read.nodes.isVoid(node)) return false;
  if (node.children.length === 0) return true;
  return node.children.every((child) => isTextNode(child) && child.text === '');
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
  const removedKeys: NodeKey[] = [];
  for (const [key, entry] of [...entries.entries()]) {
    if (onlySession !== undefined && entry.session !== onlySession) continue;
    entry.controller.abort();
    entries.delete(key);
    removedKeys.push(key);
  }
  pruneUploadTasks(state, removedKeys);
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
        !isUploadElement(found.node) ||
        isNodePendingDelete(editor, found.node)
      ) {
        entry.controller.abort();
        entries.delete(key);
        removedKeys.push(key);
      }
    }
    pruneUploadTasks(state, removedKeys);
    maybeDetachUploadCleanupWatcher(editor);
  });
  UPLOAD_WATCHERS_BY_SESSION.set(session, unsub);
}

function isEditorReadOnly(editor: Editor): boolean {
  return Boolean(editor.read.readOnly?.() || editor.read.view?.isReadOnly?.());
}

function isUploadElement(node: unknown): node is UploadElement {
  return isElementNode(node) && node.type === 'upload';
}

function isUploadKind(value: unknown): value is UploadKind {
  return (
    typeof value === 'string' &&
    (UPLOAD_KINDS as readonly string[]).includes(value)
  );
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
    try {
      const inst = editor.plugin(entry.handle) as
        | {
            readonly options?: unknown;
            readonly store?: { readonly get?: (field: string) => unknown };
          }
        | undefined;
      const fromStore = inst?.store?.get?.('isUrl');
      if (typeof fromStore === 'function') {
        return fromStore as UrlPolicyPredicate;
      }
      const fromInstOpts = readIsUrlFromPluginConfig(inst?.options);
      if (fromInstOpts) return fromInstOpts;
    } catch {
      // Ignore unmounted/inaccessible plugin entries
    }
    const fromEntryOpts = readIsUrlFromPluginConfig(
      (entry as { readonly options?: unknown }).options
    );
    if (fromEntryOpts) return fromEntryOpts;
  }
  return readIsUrlFromPluginConfig(options);
}

function isWellFormedBlobUrl(url: string): boolean {
  if (!/^blob:/i.test(url)) return false;
  if (hasAsciiControl(url) || /[\s\\]/.test(url)) return false;
  const inner = url.slice(5);
  if (!inner) return false;
  if (/^null\/[^\s\\]+$/i.test(inner)) return true;
  if (!/^https?:\/\/[^/?#]/i.test(inner)) return false;
  try {
    const parsed = new URL(inner);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.host.length > 0
    );
  } catch {
    return false;
  }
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
  if (editor.read.schema.element('image')) return 'image';
  if (editor.read.schema.element('img')) return 'img';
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
      alt:
        typeof extraProps?.alt === 'string' && extraProps.alt.length > 0
          ? extraProps.alt
          : file.name,
      children:
        captionChildren && captionChildren.length > 0
          ? captionChildren
          : [{ text: '' }],
      type,
      url,
    };
  }
  if (kind === 'video') {
    return { children: [{ text: '' }], type: 'video', url };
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
  files: readonly File[],
  cfg: ReturnType<typeof resolveUploadConfig>,
  explicitKind?: UploadKind,
  slotKind?: UploadKind
):
  | { readonly kinds: readonly UploadKind[]; readonly ok: true }
  | {
      readonly failure: Extract<
        UploadFailure,
        { phase: 'admission' | 'configuration' }
      >;
      readonly ok: false;
    } {
  if (!cfg.upload) {
    return {
      failure: {
        code: 'missing-upload',
        files,
        phase: 'configuration',
      },
      ok: false,
    };
  }
  if (
    Number.isNaN(cfg.maxFiles) ||
    cfg.maxFiles < 0 ||
    files.length > cfg.maxFiles
  ) {
    return {
      failure: {
        code: 'too-many-files',
        files,
        kind: slotKind ?? explicitKind ?? null,
        maxFiles: cfg.maxFiles,
        phase: 'admission',
      },
      ok: false,
    };
  }
  const kinds: UploadKind[] = [];
  const countsByKind = new Map<UploadKind, File[]>();
  const forcedKind = slotKind ?? explicitKind;
  for (const file of files) {
    const kind = classifyUploadFile(file, cfg.rules, forcedKind);
    if (!kind) {
      return {
        failure: {
          code: 'unsupported-file-type',
          files: [file],
          ...(forcedKind ? { kind: forcedKind } : {}),
          phase: 'admission',
        },
        ok: false,
      };
    }
    const rule = cfg.rules[kind];
    if (
      typeof rule?.maxBytes === 'number' &&
      (Number.isNaN(rule.maxBytes) ||
        rule.maxBytes < 0 ||
        file.size > rule.maxBytes)
    ) {
      return {
        failure: {
          code: 'file-too-large',
          files: [file],
          kind,
          maxBytes: rule.maxBytes,
          phase: 'admission',
        },
        ok: false,
      };
    }
    kinds.push(kind);
    const list = countsByKind.get(kind) ?? [];
    list.push(file);
    countsByKind.set(kind, list);
  }
  for (const [kind, kindFiles] of countsByKind) {
    const rule = cfg.rules[kind];
    if (
      typeof rule?.maxFiles === 'number' &&
      (Number.isNaN(rule.maxFiles) ||
        rule.maxFiles < 0 ||
        kindFiles.length > rule.maxFiles)
    ) {
      return {
        failure: {
          code: 'too-many-files',
          files: kindFiles,
          kind,
          maxFiles: rule.maxFiles,
          phase: 'admission',
        },
        ok: false,
      };
    }
  }
  return { kinds, ok: true };
}

function startUploadForSlot(
  editor: Editor,
  state: StateStore<UploadPluginState>,
  options: BaseUploadOptions,
  key: NodeKey,
  file: File,
  kind: UploadKind,
  meta?: Readonly<{
    readonly children?: readonly Descendant[];
    readonly extraProps?: Readonly<Record<string, unknown>>;
  }>
): void {
  const slotKey = String(key);
  const cfg = resolveUploadConfig(state, options);
  const uploadHandler = cfg.upload;
  if (!uploadHandler) return;
  const entries = getUploadEntryMap(editor);
  entries.get(String(slotKey))?.controller.abort();

  const originSession = getRawSession(editor);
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
    controller.signal.aborted || getRawSession(editor) !== originSession;
  const notify = () => {
    for (const l of listeners) l();
  };
  entries.set(String(slotKey), entry);
  ensureUploadCleanupWatcher(editor, state);
  state.set('tasks', { ...state.get('tasks'), [slotKey]: entry.task });

  const removeTaskState = () => {
    if (entries.get(String(slotKey)) === entry) {
      entries.delete(String(slotKey));
    }
    if (getRawSession(editor) === originSession) {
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
    cfg.onError?.(failure);
  };

  const completeWithSafeUrl = (safeUrl: string) => {
    const found = findNodeByKey(editor, slotKey);
    if (!found) {
      removeTaskState();
      return;
    }
    const { node, path, root } = found;
    if (!isUploadElement(node) || isNodePendingDelete(editor, node)) {
      removeTaskState();
      return;
    }
    if (isEditorReadOnly(editor) || isNodeLocked(editor, path, root)) {
      entry.completedUrl = safeUrl;
      fail({
        code: 'completion-error',
        error: new Error(
          isEditorReadOnly(editor) ? 'Editor is read-only' : 'Draft is locked'
        ),
        file,
        key: slotKey,
        phase: 'result',
        url: safeUrl,
      });
      return;
    }
    const replacement = toDestinationElement(
      editor,
      kind,
      file,
      safeUrl,
      meta?.extraProps,
      meta?.children
    );
    const propPatch: Record<string, unknown> = { kind: undefined };
    for (const [propKey, propVal] of Object.entries(replacement)) {
      if (propKey === 'children') continue;
      propPatch[propKey] = propVal;
    }
    try {
      const committed = editor.tx(
        (tx) => {
          tx.setNodeProps(path, propPatch, root);
          if (
            meta?.children &&
            meta.children.length > 0 &&
            isElementNode(node)
          ) {
            tx.removeNodes(path, 0, node.children.length, root);
            tx.insertNodes(path, 0, meta.children, root);
          }
        },
        { origin: 'upload:complete', save: false }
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
    .then((rawUrl) => {
      if (isStale()) return;
      const safeUrl = sanitizeUploadUrl(editor, options, rawUrl, kind);
      if (safeUrl === null) {
        fail({ code: 'invalid-url', file, key, phase: 'result', url: rawUrl });
        return;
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
): boolean {
  if (isEditorReadOnly(editor)) return false;
  const slotKey = String(key);
  const entries = getUploadEntryMap(editor);
  const entry = entries.get(slotKey);
  if (!entry || entry.session !== getRawSession(editor)) return false;
  const found = activeTx
    ? findNodeInTx(activeTx, slotKey)
    : findNodeByKey(editor, slotKey);
  if (
    !found ||
    !isUploadElement(found.node) ||
    isNodePendingDelete(editor, found.node) ||
    isNodeLocked(editor, found.path, found.root)
  ) {
    return false;
  }
  if (entry.completedUrl !== undefined) {
    const safeUrl = entry.completedUrl;
    const { node, path, root } = found;
    const replacement = toDestinationElement(
      editor,
      entry.kind,
      entry.file,
      safeUrl,
      entry.meta?.extraProps,
      entry.meta?.children
    );
    const propPatch: Record<string, unknown> = { kind: undefined };
    for (const [propKey, propVal] of Object.entries(replacement)) {
      if (propKey === 'children') continue;
      propPatch[propKey] = propVal;
    }
    const applyOnTx = (tx: Transaction) => {
      tx.setNodeProps(path, propPatch, root);
      if (
        entry.meta?.children &&
        entry.meta.children.length > 0 &&
        isElementNode(node)
      ) {
        tx.removeNodes(path, 0, node.children.length, root);
        tx.insertNodes(path, 0, entry.meta.children, root);
      }
    };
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
  startUploadForSlot(
    editor,
    state,
    options,
    slotKey,
    entry.file,
    entry.kind,
    entry.meta
  );
  return true;
}

const DATA_IMAGE_URL_RE =
  /^data:(image\/(?:png|jpe?g|gif|webp|avif|bmp));base64,([A-Za-z0-9+/=]+)$/i;

const BLOB_IMAGE_URL_RE = /^blob:(?:null\/|[a-z][\d+.a-z-]*:)/i;

const isLocalImageUrl = (url: string): boolean => {
  const trimmed = url.trim();
  return DATA_IMAGE_URL_RE.test(trimmed) || BLOB_IMAGE_URL_RE.test(trimmed);
};

const UPLOAD_PASTE_EFFECT = Object.freeze({
  history: 'skip',
  key: 'uploadDataUrlPaste',
});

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

function readLocalImageUrlToFile(rawUrl: string): File | null {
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
      const ext = mime.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png';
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
      request.send();
      if (request.status !== 200 && request.status !== 0) return null;
      const text = request.responseText;
      const contentLength = request.getResponseHeader('Content-Length');
      if (contentLength && text.length !== Number(contentLength)) {
        return null;
      }
      const bytes = lowBytes(text);
      const format = detectRasterFormat(bytes);
      if (!format) return null;
      const ext = format === 'jpeg' ? 'jpg' : format;
      return new File([bytes], `image.${ext}`, { type: `image/${format}` });
    } catch {
      return null;
    }
  }

  return null;
}

/** Headless plugin managing upload admission, progress tracking, and replacement. */
export const BaseUploadPlugin = definePlugin({
  activate: (ctx) => {
    const editor = ctx.editor as Editor;
    const state = ctx.state as StateStore<UploadPluginState>;
    const options = (ctx.options ??
      DEFAULT_UPLOAD_OPTIONS) as BaseUploadOptions;
    initUploadState(state, options);
    const boundSession = getRawSession(editor);
    return () => {
      abortEditorUploads(editor, state, boundSession);
    };
  },
  api: ({ editor, options, state }) => {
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
      admit: (
        rawFiles: FileList | readonly File[],
        admitOptions?: UploadAdmitOptions
      ): UploadAdmission | UploadRefusal => {
        const files = normalizeFileArray(rawFiles);
        const cfg = resolveUploadConfig(state, options);
        const verdict = validateBatch(files, cfg, admitOptions?.kind);
        if (!verdict.ok) {
          cfg.onError?.(verdict.failure);
          return { failure: verdict.failure };
        }
        const drafts: ElementNode[] = verdict.kinds.map((kind) => ({
          children: [{ text: '' }],
          kind,
          type: 'upload',
        }));
        return {
          drafts,
          fill: (keys) => {
            if (isEditorReadOnly(editor)) return;
            if (keys.length !== files.length) {
              throw new Error(
                `Upload admission fill() expected ${files.length} keys, received ${keys.length}`
              );
            }
            const validatedTargets: Array<{
              readonly file: File;
              readonly key: NodeKey;
              readonly kind: UploadKind;
            }> = [];
            for (let i = 0; i < files.length; i += 1) {
              const found = findNodeByKey(editor, keys[i]);
              if (
                !found ||
                !isUploadElement(found.node) ||
                isNodePendingDelete(editor, found.node) ||
                isNodeLocked(editor, found.path, found.root)
              ) {
                throw new Error(
                  `Cannot fill upload draft "${String(keys[i])}"`
                );
              }
              const rawSlotKind = (found.node as Record<string, unknown>).kind;
              const slotKind = isUploadKind(rawSlotKind)
                ? rawSlotKind
                : undefined;
              if (slotKind && slotKind !== verdict.kinds[i]) {
                cfg.onError?.({
                  code: 'unsupported-file-type',
                  files: [files[i]],
                  kind: slotKind,
                  phase: 'admission',
                });
                return;
              }
              validatedTargets.push({
                file: files[i],
                key: keys[i],
                kind: verdict.kinds[i],
              });
            }
            for (const target of validatedTargets) {
              startUploadForSlot(
                editor,
                state,
                options,
                target.key,
                target.file,
                target.kind
              );
            }
          },
        };
      },
      cancel: (key: NodeKey): boolean => {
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
        if (isEditorReadOnly(editor)) return false;
        const found = findNodeByKey(editor, key);
        if (!found || !isUploadElement(found.node)) return false;
        const rawSlotKind = (found.node as Record<string, unknown>).kind;
        if (!isUploadKind(rawSlotKind)) return false;
        const lockPort = editor.getPort(LockPolicyPort);
        if (lockPort?.isPathLocked(found.path, found.root)) return false;
        const parentPath = found.path.slice(0, -1);
        if (parentPath.length > 0) {
          if (lockPort?.isPathLocked(parentPath, found.root)) return false;
          const parent = editor.read.node(parentPath, found.root);
          if (!parent || !isElementNode(parent)) return false;
          if (!editor.read.schema.canInsert(parent.type, 'upload')) {
            return false;
          }
        }
        return true;
      },
      task: (key: NodeKey): UploadTask | undefined => {
        const tasks = state.get('tasks');
        return Object.hasOwn(tasks, key) ? tasks[key] : undefined;
      },
    };
  },
  commands: ({ editor, options, state }) => {
    initUploadState(state, options);
    return {
      insertDraft: (
        kind: UploadKind = 'image',
        insertOpts?: { readonly at?: Path }
      ): NodeKey | null => {
        if (isEditorReadOnly(editor)) return null;
        const draft: ElementNode = {
          children: [{ text: '' }],
          kind,
          type: 'upload',
        };
        const rootLen = editor.read.children().length;
        const blockIdx = insertOpts?.at?.[0] ?? Math.max(0, rootLen);
        if (
          !Number.isSafeInteger(blockIdx) ||
          blockIdx < 0 ||
          blockIdx > rootLen
        ) {
          return null;
        }
        const committed = editor.tx(
          (tx) => {
            tx.insertNodes([], blockIdx, [draft]);
          },
          { merge: false, origin: 'upload:draft' }
        );
        if (!committed) return null;
        const inserted = editor.read.blockAt(blockIdx);
        return inserted ? editor.read.key(inserted) : null;
      },
      retry: (key: NodeKey): boolean =>
        retryUploadForSlot(editor, state, options, key),
      submit: (
        rawFiles: FileList | readonly File[],
        submitOptions?: UploadSubmitOptions
      ): boolean => {
        if (isEditorReadOnly(editor)) return false;
        const files = normalizeFileArray(rawFiles);
        if (files.length === 0) return false;
        const cfg = resolveUploadConfig(state, options);
        const explicitKind =
          submitOptions && 'kind' in submitOptions
            ? submitOptions.kind
            : undefined;

        if (submitOptions && 'slot' in submitOptions && submitOptions.slot) {
          const slotKey = submitOptions.slot;
          const found = findNodeByKey(editor, slotKey);
          if (
            !found ||
            !isUploadElement(found.node) ||
            isNodePendingDelete(editor, found.node) ||
            isNodeLocked(editor, found.path, found.root)
          ) {
            cfg.onError?.({
              code: 'does-not-fit',
              files,
              phase: 'placement',
            });
            return false;
          }
          const { node: slotNode, path: slotPath, root: slotRoot } = found;
          const rawSlotKind = (slotNode as Record<string, unknown>).kind;
          const slotKind = isUploadKind(rawSlotKind) ? rawSlotKind : undefined;
          const verdict = validateBatch(files, cfg, explicitKind, slotKind);
          if (!verdict.ok) {
            cfg.onError?.(verdict.failure);
            return false;
          }
          const extraKeys: Array<NodeKey | null> = [];
          if (files.length > 1) {
            const extraDrafts: ElementNode[] = verdict.kinds
              .slice(1)
              .map((kind) => ({
                children: [{ text: '' }],
                kind,
                type: 'upload',
              }));
            const parentPath = slotPath.slice(0, -1);
            const insertIdx = (slotPath.at(-1) ?? 0) + 1;
            const committed = editor.tx(
              (tx) => {
                tx.insertNodes(parentPath, insertIdx, extraDrafts, slotRoot);
              },
              { merge: false, origin: 'upload:submit' }
            );
            if (!committed) {
              cfg.onError?.({
                code: 'does-not-fit',
                files,
                phase: 'placement',
              });
              return false;
            }
            for (let i = 1; i < files.length; i += 1) {
              const node = editor.read.node(
                [...parentPath, insertIdx + i - 1],
                slotRoot
              );
              extraKeys.push(node ? editor.read.key(node) : null);
            }
          }
          startUploadForSlot(
            editor,
            state,
            options,
            slotKey,
            files[0],
            verdict.kinds[0]
          );
          for (let i = 1; i < files.length; i += 1) {
            const key = extraKeys[i - 1];
            if (key) {
              startUploadForSlot(
                editor,
                state,
                options,
                key,
                files[i],
                verdict.kinds[i]
              );
            }
          }
          return true;
        }

        const verdict = validateBatch(files, cfg, explicitKind);
        if (!verdict.ok) {
          cfg.onError?.(verdict.failure);
          return false;
        }

        const hasExplicitAt = Boolean(
          submitOptions &&
          'at' in submitOptions &&
          Array.isArray(submitOptions.at)
        );
        const replaceEmpty =
          submitOptions &&
          'replaceEmpty' in submitOptions &&
          submitOptions.replaceEmpty !== undefined
            ? Boolean(submitOptions.replaceEmpty)
            : !hasExplicitAt;
        let targetRoot: string | undefined;
        let insertIdx = editor.read.children().length;
        let replaceCandidateIdx: number | null = null;
        if (submitOptions && 'after' in submitOptions && submitOptions.after) {
          const found = findNodeByKey(editor, submitOptions.after);
          if (found) {
            targetRoot = found.root;
            insertIdx = (found.path[0] ?? 0) + 1;
            if (replaceEmpty && found.path.length === 1) {
              replaceCandidateIdx = found.path[0];
            }
          }
        } else if (
          submitOptions &&
          'before' in submitOptions &&
          submitOptions.before
        ) {
          const found = findNodeByKey(editor, submitOptions.before);
          if (found) {
            targetRoot = found.root;
            insertIdx = found.path[0] ?? 0;
            if (replaceEmpty && found.path.length === 1) {
              replaceCandidateIdx = found.path[0];
            }
          }
        } else if (
          submitOptions &&
          'at' in submitOptions &&
          Array.isArray(submitOptions.at)
        ) {
          const rawIdx = (submitOptions.at as Path)[0];
          const rootLen = editor.read.children(targetRoot).length;
          if (
            typeof rawIdx !== 'number' ||
            !Number.isSafeInteger(rawIdx) ||
            rawIdx < 0 ||
            rawIdx > rootLen
          ) {
            cfg.onError?.({
              code: 'does-not-fit',
              files,
              phase: 'placement',
            });
            return false;
          }
          insertIdx = rawIdx;
          if (replaceEmpty) replaceCandidateIdx = insertIdx;
        } else {
          const sel = editor.read.selection();
          if (sel && (!sel.kind || sel.kind === 'text')) {
            targetRoot = sel.root && sel.root !== 'main' ? sel.root : undefined;
            const blockIdx = sel.anchor.path[0] ?? 0;
            insertIdx = blockIdx + 1;
            if (replaceEmpty) replaceCandidateIdx = blockIdx;
          } else if (sel?.kind === 'node') {
            targetRoot =
              typeof sel.root === 'string' && sel.root !== 'main'
                ? sel.root
                : undefined;
            const lastPath = sel.paths.at(-1);
            if (lastPath && lastPath.length > 0) {
              const blockIdx = lastPath[0];
              insertIdx = blockIdx + 1;
              if (replaceEmpty && sel.paths.length === 1) {
                replaceCandidateIdx = blockIdx;
              }
            } else {
              insertIdx = editor.read.children(targetRoot).length;
              if (replaceEmpty && insertIdx > 0) {
                replaceCandidateIdx = insertIdx - 1;
              }
            }
          } else if (sel?.kind === 'grid' && sel.tablePath.length > 0) {
            targetRoot = sel.root && sel.root !== 'main' ? sel.root : undefined;
            insertIdx = sel.tablePath[0] + 1;
          } else if (sel?.kind === 'multi-range' && sel.ranges.length > 0) {
            targetRoot = sel.root && sel.root !== 'main' ? sel.root : undefined;
            const blockIdx = sel.ranges[0].anchor.path[0] ?? 0;
            insertIdx = blockIdx + 1;
            if (replaceEmpty && sel.ranges.length === 1) {
              replaceCandidateIdx = blockIdx;
            }
          } else if (replaceEmpty && insertIdx > 0) {
            replaceCandidateIdx = insertIdx - 1;
          }
        }

        const rootLen = editor.read.children(targetRoot).length;
        if (
          !Number.isSafeInteger(insertIdx) ||
          insertIdx < 0 ||
          insertIdx > rootLen
        ) {
          cfg.onError?.({
            code: 'does-not-fit',
            files,
            phase: 'placement',
          });
          return false;
        }

        let replaceIdx: number | null = null;
        if (replaceCandidateIdx !== null) {
          const candidate = editor.read.blockAt(
            replaceCandidateIdx,
            targetRoot
          );
          if (candidate && isEmptyReplaceableBlock(editor, candidate)) {
            replaceIdx = replaceCandidateIdx;
          }
        }

        const drafts: ElementNode[] = verdict.kinds.map((kind) => ({
          children: [{ text: '' }],
          kind,
          type: 'upload',
        }));
        const committed = editor.tx(
          (tx) => {
            if (replaceIdx !== null) {
              tx.removeNodes([], replaceIdx, 1, targetRoot);
              tx.insertNodes([], replaceIdx, drafts, targetRoot);
            } else {
              tx.insertNodes([], insertIdx, drafts, targetRoot);
            }
          },
          { merge: false, origin: 'upload:submit' }
        );
        if (!committed) return false;
        const baseIdx = replaceIdx ?? insertIdx;
        for (let i = 0; i < files.length; i += 1) {
          const block = editor.read.blockAt(baseIdx + i, targetRoot);
          const key = block ? editor.read.key(block) : null;
          if (key) {
            startUploadForSlot(
              editor,
              state,
              options,
              key,
              files[i],
              verdict.kinds[i]
            );
          }
        }
        return true;
      },
    };
  },
  key: 'upload',
  node: { type: 'upload', void: true },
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
  update: (ctx) => {
    const editor = ctx.editor as Editor;
    const tx = ctx.tx as Transaction;
    const state = (ctx.store ?? ctx.state) as StateStore<UploadPluginState>;
    const options = (ctx.options ??
      DEFAULT_UPLOAD_OPTIONS) as BaseUploadOptions;
    if (state) initUploadState(state, options);
    const getActiveRoot = (): string | undefined => {
      const txRoot =
        tx.view?.root?.() ??
        (tx as unknown as { readonly root?: string }).root ??
        editor.read.view?.root?.();
      return typeof txRoot === 'string' && txRoot !== 'main'
        ? txRoot
        : undefined;
    };

    return {
      admit: (
        rawFiles: FileList | readonly File[],
        admitOptions?: UploadAdmitOptions
      ): UploadAdmission | UploadRefusal => {
        const files = normalizeFileArray(rawFiles);
        const cfg = resolveUploadConfig(state, options);
        const verdict = validateBatch(files, cfg, admitOptions?.kind);
        if (!verdict.ok) {
          cfg.onError?.(verdict.failure);
          return { failure: verdict.failure };
        }
        const drafts: ElementNode[] = verdict.kinds.map((kind) => ({
          children: [{ text: '' }],
          kind,
          type: 'upload',
        }));
        return {
          drafts,
          fill: (keys) => {
            if (isEditorReadOnly(editor)) return;
            if (keys.length !== files.length) {
              throw new Error(
                `Upload admission fill() expected ${files.length} keys, received ${keys.length}`
              );
            }
            const validatedTargets: Array<{
              readonly file: File;
              readonly key: NodeKey;
              readonly kind: UploadKind;
            }> = [];
            for (let i = 0; i < files.length; i += 1) {
              const found = findNodeInTx(tx, keys[i], getActiveRoot());
              if (
                !found ||
                !isUploadElement(found.node) ||
                isNodePendingDelete(editor, found.node) ||
                isNodeLocked(editor, found.path, found.root)
              ) {
                throw new Error(
                  `Cannot fill upload draft "${String(keys[i])}"`
                );
              }
              const rawSlotKind = (found.node as Record<string, unknown>).kind;
              const slotKind = isUploadKind(rawSlotKind)
                ? rawSlotKind
                : undefined;
              if (slotKind && slotKind !== verdict.kinds[i]) {
                cfg.onError?.({
                  code: 'unsupported-file-type',
                  files: [files[i]],
                  kind: slotKind,
                  phase: 'admission',
                });
                return;
              }
              validatedTargets.push({
                file: files[i],
                key: keys[i],
                kind: verdict.kinds[i],
              });
            }
            tx.effects.emit(UPLOAD_START_EFFECT, validatedTargets);
          },
        };
      },
      cancel: (key: NodeKey): boolean => {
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
      retry: (key: NodeKey): boolean =>
        retryUploadForSlot(editor, state, options, key, tx),
      submit: (
        rawFiles: FileList | readonly File[],
        submitOptions?: UploadSubmitOptions
      ): boolean => {
        if (isEditorReadOnly(editor)) return false;
        const files = normalizeFileArray(rawFiles);
        if (files.length === 0) return false;
        const cfg = resolveUploadConfig(state, options);
        const explicitKind =
          submitOptions && 'kind' in submitOptions
            ? submitOptions.kind
            : undefined;

        const activeRoot = getActiveRoot();
        if (submitOptions && 'slot' in submitOptions && submitOptions.slot) {
          const slotKey = submitOptions.slot;
          const found = findNodeInTx(tx, slotKey, activeRoot);
          if (
            !found ||
            !isUploadElement(found.node) ||
            isNodePendingDelete(editor, found.node) ||
            isNodeLocked(editor, found.path, found.root)
          ) {
            cfg.onError?.({
              code: 'does-not-fit',
              files,
              phase: 'placement',
            });
            return false;
          }
          const { node: slotNode, path: slotPath, root: slotRoot } = found;
          const rawSlotKind = (slotNode as Record<string, unknown>).kind;
          const slotKind = isUploadKind(rawSlotKind) ? rawSlotKind : undefined;
          const verdict = validateBatch(files, cfg, explicitKind, slotKind);
          if (!verdict.ok) {
            cfg.onError?.(verdict.failure);
            return false;
          }
          const starts: Array<{
            readonly file: File;
            readonly key?: NodeKey;
            readonly kind: UploadKind;
            readonly path?: Path;
            readonly root?: string;
          }> = [{ file: files[0], key: slotKey, kind: verdict.kinds[0] }];
          if (files.length > 1) {
            const extraDrafts: ElementNode[] = verdict.kinds
              .slice(1)
              .map((kind) => ({
                children: [{ text: '' }],
                kind,
                type: 'upload',
              }));
            const parentPath = slotPath.slice(0, -1);
            const insertIdx = (slotPath.at(-1) ?? 0) + 1;
            tx.insertNodes(parentPath, insertIdx, extraDrafts, slotRoot);
            for (let i = 1; i < files.length; i += 1) {
              const insertedPath: Path = [...parentPath, insertIdx + i - 1];
              const insertedEntry = tx.nodes.get(insertedPath, slotRoot);
              const insertedKey = insertedEntry
                ? (tx.key(insertedEntry[0]) as NodeKey)
                : undefined;
              starts.push({
                file: files[i],
                ...(insertedKey ? { key: insertedKey } : {}),
                kind: verdict.kinds[i],
                path: insertedPath,
                root: slotRoot,
              });
            }
          }
          tx.effects.emit(UPLOAD_START_EFFECT, starts);
          return true;
        }

        const verdict = validateBatch(files, cfg, explicitKind);
        if (!verdict.ok) {
          cfg.onError?.(verdict.failure);
          return false;
        }
        const hasExplicitAt = Boolean(
          submitOptions &&
          'at' in submitOptions &&
          Array.isArray(submitOptions.at)
        );
        const replaceEmpty =
          submitOptions &&
          'replaceEmpty' in submitOptions &&
          submitOptions.replaceEmpty !== undefined
            ? Boolean(submitOptions.replaceEmpty)
            : !hasExplicitAt;
        let targetRoot = activeRoot;
        let insertIdx = tx.children(targetRoot).length;
        let replaceCandidateIdx: number | null = null;

        if (submitOptions && 'after' in submitOptions && submitOptions.after) {
          const found = findNodeInTx(tx, submitOptions.after, activeRoot);
          if (found) {
            targetRoot = found.root ?? activeRoot;
            insertIdx = (found.path[0] ?? 0) + 1;
            if (replaceEmpty && found.path.length === 1) {
              replaceCandidateIdx = found.path[0];
            }
          }
        } else if (
          submitOptions &&
          'before' in submitOptions &&
          submitOptions.before
        ) {
          const found = findNodeInTx(tx, submitOptions.before, activeRoot);
          if (found) {
            targetRoot = found.root ?? activeRoot;
            insertIdx = found.path[0] ?? 0;
            if (replaceEmpty && found.path.length === 1) {
              replaceCandidateIdx = found.path[0];
            }
          }
        } else if (
          submitOptions &&
          'at' in submitOptions &&
          Array.isArray(submitOptions.at)
        ) {
          const rawIdx = (submitOptions.at as Path)[0];
          const rootLen = tx.children(targetRoot).length;
          if (
            typeof rawIdx !== 'number' ||
            !Number.isSafeInteger(rawIdx) ||
            rawIdx < 0 ||
            rawIdx > rootLen
          ) {
            cfg.onError?.({ code: 'does-not-fit', files, phase: 'placement' });
            return false;
          }
          insertIdx = rawIdx;
          if (replaceEmpty) replaceCandidateIdx = insertIdx;
        } else {
          const sel = tx.selection();
          if (sel && (!sel.kind || sel.kind === 'text')) {
            targetRoot =
              sel.root && sel.root !== 'main' ? sel.root : activeRoot;
            const blockIdx = sel.anchor.path[0] ?? 0;
            insertIdx = blockIdx + 1;
            if (replaceEmpty) replaceCandidateIdx = blockIdx;
          } else if (sel?.kind === 'node') {
            targetRoot =
              typeof sel.root === 'string' && sel.root !== 'main'
                ? sel.root
                : activeRoot;
            const lastPath = sel.paths.at(-1);
            if (lastPath && lastPath.length > 0) {
              const blockIdx = lastPath[0];
              insertIdx = blockIdx + 1;
              if (replaceEmpty && sel.paths.length === 1) {
                replaceCandidateIdx = blockIdx;
              }
            }
          }
        }

        const rootLen = tx.children(targetRoot).length;
        if (
          !Number.isSafeInteger(insertIdx) ||
          insertIdx < 0 ||
          insertIdx > rootLen
        ) {
          cfg.onError?.({ code: 'does-not-fit', files, phase: 'placement' });
          return false;
        }

        let replaceIdx: number | null = null;
        if (replaceCandidateIdx !== null) {
          const candidate = tx.children(targetRoot)[replaceCandidateIdx];
          if (candidate && isEmptyReplaceableBlock(editor, candidate)) {
            replaceIdx = replaceCandidateIdx;
          }
        }

        const drafts: ElementNode[] = verdict.kinds.map((kind) => ({
          children: [{ text: '' }],
          kind,
          type: 'upload',
        }));
        if (replaceIdx !== null) {
          tx.removeNodes([], replaceIdx, 1, targetRoot);
          tx.insertNodes([], replaceIdx, drafts, targetRoot);
        } else {
          tx.insertNodes([], insertIdx, drafts, targetRoot);
        }
        const baseIdx = replaceIdx ?? insertIdx;
        const starts: Array<{
          readonly file: File;
          readonly key?: NodeKey;
          readonly kind: UploadKind;
          readonly path: Path;
          readonly root?: string;
        }> = [];
        for (let i = 0; i < files.length; i += 1) {
          const insertedPath: Path = [baseIdx + i];
          const insertedEntry = tx.nodes.get(insertedPath, targetRoot);
          const insertedKey = insertedEntry
            ? (tx.key(insertedEntry[0]) as NodeKey)
            : undefined;
          starts.push({
            file: files[i],
            ...(insertedKey ? { key: insertedKey } : {}),
            kind: verdict.kinds[i],
            path: insertedPath,
            root: targetRoot,
          });
        }
        tx.effects.emit(UPLOAD_START_EFFECT, starts);
        return true;
      },
      upsert: (
        input?: {
          readonly kind?: UploadKind;
          readonly [key: string]: unknown;
        },
        opts?: {
          readonly after?: Path;
          readonly at?: Path;
          readonly before?: Path;
          readonly replaceEmpty?: boolean;
          readonly root?: string;
          readonly select?: boolean;
        }
      ): boolean => {
        if (isEditorReadOnly(editor)) return false;
        const kind: UploadKind = isUploadKind(input?.kind)
          ? input.kind
          : 'image';
        const draft: ElementNode = {
          ...input,
          children: [{ text: '' }],
          kind,
          type: 'upload',
        };
        const currentBlock =
          !opts?.after && !opts?.before && !opts?.at
            ? tx.nodes.block()
            : undefined;
        const inserted = tx.blocks.insert(draft, {
          ...(currentBlock ? { after: currentBlock[1] } : {}),
          replaceEmpty: true,
          ...opts,
        });
        return inserted !== false && inserted !== undefined;
      },
    };
  },
}).extend(({ editor, options, state }) => {
  const ed = editor;
  const opts = (options ?? {}) as BaseUploadOptions;
  const st = state as StateStore<UploadPluginState>;

  const hasNonEmptyCaption = (children: readonly Descendant[]): boolean =>
    children.some((child) =>
      isTextNode(child)
        ? child.text.length > 0
        : isElementNode(child) && hasNonEmptyCaption(child.children)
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
        }
        if (n.children.length > 0) walk(n.children);
      }
    };
    walk(nodes);
    return found;
  };

  return {
    commands: ({
      around,
    }: {
      readonly around: (cmd: string, fn: (ctx: any) => any) => any;
    }) => [
      around('replaceSlice', ({ input, next, state: cmdState }) => {
        const cfg = resolveUploadConfig(st, opts);
        if (!cfg.upload || ed.read.view.isReadOnly()) return next();
        const rawSlice = input?.slice;
        const sliceContent: readonly Descendant[] = Array.isArray(
          rawSlice?.content
        )
          ? rawSlice.content
          : Array.isArray(rawSlice?.fragment)
            ? rawSlice.fragment
            : [];
        const hasLocalImg = (nodes: readonly Descendant[]): boolean => {
          for (const n of nodes) {
            if (!isElementNode(n)) continue;
            const url = typeof n.url === 'string' ? n.url.trim() : '';
            if (
              (n.type === 'img' || n.type === 'image') &&
              isLocalImageUrl(url)
            ) {
              return true;
            }
            if (n.children.length > 0 && hasLocalImg(n.children)) return true;
          }
          return false;
        };
        if (!hasLocalImg(sliceContent)) return next();

        const sel = ed.read.selection();
        const activeRoot =
          sel &&
          'root' in sel &&
          typeof sel.root === 'string' &&
          sel.root !== 'main'
            ? sel.root
            : undefined;

        const existingKeys = new Set(
          collectLocalImages(ed.read.children(activeRoot), (el) =>
            ed.read.key(el, activeRoot)
          ).map((m) => m.key)
        );
        const pasted = next();
        if (pasted === false) return false;

        const txHost = cmdState as {
          readonly transaction: {
            readonly extend: (
              base: unknown,
              fn: (tx: Transaction) => void
            ) => unknown;
          };
        };

        return txHost.transaction.extend(pasted, (tx: Transaction) => {
          const prevSel = tx.selection();
          const added = collectLocalImages(
            tx.children(activeRoot),
            (el) => tx.key(el, activeRoot) as NodeKey
          ).filter((m) => !existingKeys.has(m.key));
          const queued: Array<{
            readonly children?: readonly Descendant[];
            readonly draftKey: NodeKey;
            readonly extraProps: Readonly<Record<string, unknown>>;
            readonly file: File;
          }> = [];
          let lastReplacedPath: Path | null = null;
          for (let i = added.length - 1; i >= 0; i -= 1) {
            const item = added[i];
            const file = readLocalImageUrlToFile(item.url);
            if (!file) continue;
            const targetEntry = tx.nodes.get(item.key, activeRoot);
            if (!targetEntry) continue;
            const layoutProps: Record<string, unknown> = {};
            for (const propKey of PRESERVED_BLOCK_LAYOUT_PROPS) {
              if (item.extraProps[propKey] !== undefined) {
                layoutProps[propKey] = item.extraProps[propKey];
              }
            }
            tx.nodes.replace(
              {
                ...layoutProps,
                children: [{ text: '' }],
                kind: 'image',
                type: 'upload',
              },
              { at: item.key, ...(activeRoot ? { root: activeRoot } : {}) }
            );
            lastReplacedPath = targetEntry[1];
            const replaced = tx.nodes.get(targetEntry[1], activeRoot)?.[0];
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
            tx.effects.emit(UPLOAD_PASTE_EFFECT, queued.reverse());
            if (tx.selection() === null && prevSel !== null) {
              const fallbackPt = lastReplacedPath
                ? tx.points.start(lastReplacedPath, activeRoot)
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
      commit({
        commit,
      }: {
        readonly commit: {
          readonly effects?: ReadonlyArray<{
            readonly type: unknown;
            readonly value: unknown;
          }>;
        };
      }) {
        for (const eff of commit.effects ?? []) {
          if (eff.type === UPLOAD_START_EFFECT) {
            const items = eff.value as ReadonlyArray<{
              readonly file: File;
              readonly key?: NodeKey;
              readonly kind: UploadKind;
              readonly path?: Path;
              readonly root?: string;
            }>;
            for (const item of items) {
              let resolvedKey = item.key ?? null;
              if (!resolvedKey && item.path) {
                const entry = ed.read.nodes.get(item.path, item.root);
                resolvedKey = entry ? ed.read.key(entry[0]) : null;
              }
              if (!resolvedKey) continue;
              const found = findNodeByKey(ed, resolvedKey);
              if (
                !found ||
                !isUploadElement(found.node) ||
                isNodePendingDelete(ed, found.node)
              ) {
                continue;
              }
              startUploadForSlot(
                ed,
                st,
                opts,
                resolvedKey,
                item.file,
                item.kind
              );
            }
            continue;
          }
          if (eff.type !== UPLOAD_PASTE_EFFECT) continue;
          const items = eff.value as ReadonlyArray<{
            readonly children?: readonly Descendant[];
            readonly draftKey: NodeKey;
            readonly extraProps?: Readonly<Record<string, unknown>>;
            readonly file: File;
          }>;
          for (const item of items) {
            startUploadForSlot(
              ed,
              st,
              opts,
              item.draftKey,
              item.file,
              'image',
              {
                ...(item.children ? { children: item.children } : {}),
                ...(item.extraProps ? { extraProps: item.extraProps } : {}),
              }
            );
          }
        }
      },
    },
  };
});

/** Void element node representing an in-progress media upload placeholder. */
export type UploadElement = ElementNode & {
  readonly kind: UploadKind;
  readonly type: 'upload';
};
