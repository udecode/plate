import {
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeKey,
  type Path,
  type StateStore,
} from '../../core';
import { getRawSession } from '../../core/commit-pipeline';
import { decideInterchangeUrl } from '../../interchange/url-policy';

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
  maxFiles: number;
  onError: ((failure: UploadFailure) => void) | null;
  rules: UploadRules;
  tasks: Partial<Record<NodeKey, UploadTask>>;
  upload: UploadHandler | null;
};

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
      after?: NodeKey;
      at?: unknown;
      before?: NodeKey;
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

export interface BaseUploadOptions {
  readonly initialState?: Partial<UploadPluginState>;
  readonly maxFiles?: number;
  readonly onError?: ((failure: UploadFailure) => void) | null;
  readonly onUpload?: UploadHandler;
  readonly rules?: UploadRules;
  readonly upload?: UploadHandler | null;
}

const DEFAULT_UPLOAD_OPTIONS: BaseUploadOptions = {};

interface InternalUploadEntry {
  controller: AbortController;
  readonly file: File;
  readonly kind: UploadKind;
  readonly listeners: Set<() => void>;
  readonly session: object;
  state: UploadTaskState;
  readonly task: UploadTask;
}

const UPLOAD_ENTRIES_BY_EDITOR = new WeakMap<
  Editor,
  Map<NodeKey, InternalUploadEntry>
>();
const UPLOAD_WATCHERS_BY_EDITOR = new WeakMap<Editor, () => void>();
const INITIALIZED_UPLOAD_STATES = new WeakSet<StateStore<UploadPluginState>>();

function getUploadEntryMap(editor: Editor): Map<NodeKey, InternalUploadEntry> {
  let map = UPLOAD_ENTRIES_BY_EDITOR.get(editor);
  if (!map) {
    map = new Map();
    UPLOAD_ENTRIES_BY_EDITOR.set(editor, map);
  }
  return map;
}

function maybeDetachUploadCleanupWatcher(editor: Editor): void {
  const entries = UPLOAD_ENTRIES_BY_EDITOR.get(editor);
  if (entries && entries.size > 0) return;
  const unsub = UPLOAD_WATCHERS_BY_EDITOR.get(editor);
  if (unsub) {
    unsub();
    UPLOAD_WATCHERS_BY_EDITOR.delete(editor);
  }
}

interface FoundUploadNode {
  readonly node: Descendant;
  readonly path: Path;
  readonly root?: string;
}

function findNodeByKey(editor: Editor, key: NodeKey): FoundUploadNode | null {
  const mainFound = editor.read.nodes.get(key);
  if (mainFound) {
    return { node: mainFound[0], path: mainFound[1] };
  }
  const { roots } = editor.read.value();
  if (roots) {
    for (const rootName of Object.keys(roots)) {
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
  const entries = UPLOAD_ENTRIES_BY_EDITOR.get(editor);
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
  if (UPLOAD_WATCHERS_BY_EDITOR.has(editor)) return;
  const unsub = editor.subscribeCommit((commit) => {
    const currentSession = getRawSession(editor);
    const entries = UPLOAD_ENTRIES_BY_EDITOR.get(editor);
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
      if (!found || !isUploadElement(found.node)) {
        entry.controller.abort();
        entries.delete(key);
        removedKeys.push(key);
      }
    }
    pruneUploadTasks(state, removedKeys);
    maybeDetachUploadCleanupWatcher(editor);
  });
  UPLOAD_WATCHERS_BY_EDITOR.set(editor, unsub);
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

function sanitizeUploadUrl(raw: unknown, kind: UploadKind): string | null {
  if (typeof raw !== 'string') return null;
  const role = kind === 'image' ? 'image' : 'media';
  const decision = decideInterchangeUrl(role, raw);
  if (!decision.ok) return null;
  if (decision.url.toLowerCase().startsWith('blob:')) return null;
  return decision.url;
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
}

function normalizeMimeType(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim().toLowerCase();
  const semi = trimmed.indexOf(';');
  return (semi === -1 ? trimmed : trimmed.slice(0, semi)).trim();
}

function inferUploadKind(file: File, explicit?: UploadKind): UploadKind {
  if (explicit) return explicit;
  const mime = normalizeMimeType(file.type);
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'file';
}

function matchesImplicitKindMime(file: File, kind: UploadKind): boolean {
  if (kind === 'file') return true;
  const mime = normalizeMimeType(file.type);
  if (!mime) return false;
  return mime.startsWith(`${kind}/`);
}

function matchesAcceptRule(file: File, accept: readonly string[]): boolean {
  if (accept.length === 0) return true;
  const mime = normalizeMimeType(file.type);
  const name = (file.name ?? '').toLowerCase();
  for (const raw of accept) {
    const token = raw.trim().toLowerCase();
    if (!token) continue;
    if (token === '*' || token === '*/*') return true;
    if (token.endsWith('/*')) {
      if (mime.startsWith(token.slice(0, -1))) return true;
    } else if (token.startsWith('.')) {
      if (name.endsWith(token)) return true;
    } else if (mime === normalizeMimeType(token)) {
      return true;
    }
  }
  return false;
}

function toDestinationElement(
  kind: UploadKind,
  file: File,
  url: string
): ElementNode {
  if (kind === 'image') {
    return { alt: file.name, children: [{ text: '' }], type: 'img', url };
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
  return {
    maxFiles: snap.maxFiles,
    onError: snap.onError,
    rules: snap.rules,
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
    const kind = inferUploadKind(file, forcedKind);
    const rule = cfg.rules[kind];
    if (rule?.accept && rule.accept.length > 0) {
      if (!matchesAcceptRule(file, rule.accept)) {
        return {
          failure: {
            code: 'unsupported-file-type',
            files: [file],
            kind,
            phase: 'admission',
          },
          ok: false,
        };
      }
    } else if (forcedKind && !matchesImplicitKindMime(file, forcedKind)) {
      return {
        failure: {
          code: 'unsupported-file-type',
          files: [file],
          kind,
          phase: 'admission',
        },
        ok: false,
      };
    }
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
  kind: UploadKind
): void {
  const cfg = resolveUploadConfig(state, options);
  const uploadHandler = cfg.upload;
  if (!uploadHandler) return;
  const entries = getUploadEntryMap(editor);
  entries.get(key)?.controller.abort();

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
  entries.set(key, entry);
  ensureUploadCleanupWatcher(editor, state);
  state.set('tasks', { ...state.get('tasks'), [key]: entry.task });

  const removeTaskState = () => {
    if (entries.get(key) === entry) {
      entries.delete(key);
    }
    if (getRawSession(editor) === originSession) {
      const nextTasks = { ...state.get('tasks') };
      delete nextTasks[key];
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

  void Promise.resolve()
    .then(() =>
      uploadHandler(file, {
        onProgress: (progress) => {
          if (isStale()) return;
          entry.state = { progress, status: 'uploading' };
          notify();
        },
        signal: controller.signal,
      })
    )
    .then((rawUrl) => {
      if (isStale()) return;
      const safeUrl = sanitizeUploadUrl(rawUrl, kind);
      if (safeUrl === null) {
        fail({ code: 'invalid-url', file, key, phase: 'result', url: rawUrl });
        return;
      }
      const found = findNodeByKey(editor, key);
      if (found) {
        const { node, path, root } = found;
        if (!isUploadElement(node)) {
          removeTaskState();
          return;
        }
        if (isEditorReadOnly(editor)) {
          fail({
            code: 'completion-error',
            error: new Error('Editor is read-only'),
            file,
            key,
            phase: 'result',
            url: safeUrl,
          });
          return;
        }
        const parentPath = path.slice(0, -1);
        const idx = path.at(-1) ?? 0;
        const replacement = toDestinationElement(kind, file, safeUrl);
        try {
          const committed = editor.tx(
            (tx) => {
              tx.removeNodes(parentPath, idx, 1, root);
              tx.insertNodes(parentPath, idx, [replacement], root);
            },
            { merge: false, origin: 'upload:complete' }
          );
          if (!committed) {
            fail({
              code: 'completion-error',
              error: new Error('Upload completion transaction was rejected'),
              file,
              key,
              phase: 'result',
              url: safeUrl,
            });
            return;
          }
        } catch (error) {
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
      }
      removeTaskState();
    })
    .catch((error: unknown) => {
      if (isStale()) return;
      fail({ code: 'upload-error', error, file, key, phase: 'upload' });
    });
}

export const BaseUploadPlugin = definePlugin({
  activate: (ctx) => {
    const editor = ctx.editor as Editor;
    const state = ctx.state as StateStore<UploadPluginState>;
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
              if (!found || !isUploadElement(found.node)) continue;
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
        if (isEditorReadOnly(editor)) {
          return Boolean(existing || hadTask);
        }
        const found = findNodeByKey(editor, key);
        if (found && isUploadElement(found.node)) {
          editor.tx(
            (tx) => {
              tx.removeNodes(
                found.path.slice(0, -1),
                found.path.at(-1) ?? 0,
                1,
                found.root
              );
            },
            { merge: false, origin: 'upload:cancel' }
          );
          return true;
        }
        return Boolean(existing || hadTask);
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
      retry: (key: NodeKey): boolean => {
        if (isEditorReadOnly(editor)) return false;
        const entry = getUploadEntryMap(editor).get(key);
        if (!entry || entry.session !== getRawSession(editor)) return false;
        const found = findNodeByKey(editor, key);
        if (!found || !isUploadElement(found.node)) return false;
        startUploadForSlot(editor, state, options, key, entry.file, entry.kind);
        return true;
      },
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
          if (!found || !isUploadElement(found.node)) {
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

        const replaceEmpty = Boolean(
          submitOptions &&
          'replaceEmpty' in submitOptions &&
          submitOptions.replaceEmpty
        );
        let targetRoot: string | undefined;
        let insertIdx = editor.read.children().length;
        let replaceCandidateIdx: number | null = null;
        if (submitOptions && 'after' in submitOptions && submitOptions.after) {
          const found = findNodeByKey(editor, submitOptions.after);
          if (found) {
            targetRoot = found.root;
            insertIdx = (found.path[0] ?? 0) + 1;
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
    maxFiles: Number.POSITIVE_INFINITY,
    onError: null,
    rules: {},
    tasks: {},
    upload: null,
  }),
});

export type UploadElement = ElementNode & {
  readonly kind: UploadKind;
  readonly type: 'upload';
};
