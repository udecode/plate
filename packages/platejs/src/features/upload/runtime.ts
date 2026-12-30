import {
  contributionFacet,
  type Doc,
  type Editor,
  elementOf,
  type ElementNode,
  facet,
  getPluginStore,
  hasPlugin,
  isElementNode,
  type Json,
  type NodeJSON,
  type NodeKey,
  pluginElementType,
  pluginOptions,
  type Receipt,
  replace,
  type Result,
  setProps,
  type StateStore,
  type Transaction,
} from '../../core';
import {
  decideInterchangeUrl,
  hasAsciiControl,
  hasDangerousUrlScheme,
  isWellFormedBlobUrl,
} from '../../interchange/url-policy';
import { validateUploadFiles } from './uploadAdmission.internal';
import {
  UPLOAD_KINDS,
  validateUploadConfiguration,
} from './uploadRules.internal';

export { UPLOAD_KINDS };

/** Destination media kind carried by an upload draft element. */
export type UploadKind = (typeof UPLOAD_KINDS)[number];

/** Void element node representing an in-progress media upload placeholder. */
export type UploadElement = ElementNode & {
  readonly kind: UploadKind;
  readonly type: 'upload';
};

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

/** Configuration options for the file upload plugin. */
export interface UploadOptions {
  readonly dragDrop?: boolean;
  readonly initialState?: Partial<UploadPluginState>;
  readonly maxFiles?: number;
  readonly onError?: ((failure: UploadFailure) => void) | null;
  readonly onUpload?: UploadHandler;
  readonly rules?: UploadRules;
  readonly upload?: UploadHandler | null;
}

export const DEFAULT_UPLOAD_OPTIONS: UploadOptions = {
  dragDrop: true,
  initialState: undefined,
  maxFiles: undefined,
  onError: undefined,
  onUpload: undefined,
  rules: undefined,
  upload: undefined,
};

interface PendingUpload {
  readonly children?: readonly NodeJSON[];
  readonly extraProps?: Readonly<Record<string, Json>>;
  readonly file: File;
  readonly key: NodeKey;
  readonly kind: UploadKind;
  readonly proposalId?: string;
}

interface InternalUploadEntry {
  completedUrl?: string;
  controller: AbortController;
  readonly file: File;
  readonly kind: UploadKind;
  readonly listeners: Set<() => void>;
  readonly children?: readonly NodeJSON[];
  readonly extraProps?: Readonly<Record<string, Json>>;
  readonly proposalId?: string;
  state: UploadTaskState;
  readonly task: UploadTask;
}

export interface UploadRuntime {
  disposed: boolean;
  readonly entries: Map<NodeKey, InternalUploadEntry>;
  readonly options: UploadOptions;
  readonly pendingQueue: PendingUpload[];
  readonly pendingFailures: UploadFailure[];
  readonly state: StateStore<UploadPluginState>;
}

type AuthoredReviewContribution = Readonly<{
  ledger: Readonly<{
    project: (
      lens: Readonly<{ ids?: readonly string[]; kind: 'base' | 'proposed' }>
    ) => Readonly<{ doc: Doc }>;
    proposals: () => Iterable<
      Readonly<{ changes: readonly unknown[]; id: string; status: string }>
    >;
    propose: <T>(
      id: string,
      lens: Readonly<{ ids?: readonly string[]; kind: 'base' | 'proposed' }>,
      run: (tx: Transaction) => T
    ) => Result<T>;
  }>;
  outcome: (id: string) => string | null;
}>;

function readAuthoredReview(editor: Editor): AuthoredReviewContribution | null {
  if (!hasPlugin(editor, 'authored')) return null;
  for (const contrib of facet(editor, contributionFacet)) {
    if (
      contrib.id === 'authored.changes' &&
      typeof contrib.value === 'function'
    ) {
      return (contrib.value as (ed: Editor) => AuthoredReviewContribution)(
        editor
      );
    }
  }
  return null;
}

function nextProposalId(): string {
  const suffix =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `~${Date.now().toString(36)}.${suffix}`;
}

export function isPendingDeletedDraft(editor: Editor, key: NodeKey): boolean {
  const review = readAuthoredReview(editor);
  if (!review || !elementOf(editor, key)) return false;
  return !review.ledger.project({ kind: 'proposed' }).doc.node(key);
}

const UPLOAD_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<Editor, UploadRuntime>();

const DEFAULT_ACCEPT_BY_KIND: Readonly<Record<UploadKind, readonly string[]>> =
  Object.freeze({
    audio: Object.freeze(['audio/*']),
    file: Object.freeze(['*/*']),
    image: Object.freeze(['image/*']),
    video: Object.freeze(['video/*']),
  });

export function uploadType(editor: Editor): string {
  return pluginElementType(editor, 'upload') ?? 'upload';
}

export function isUploadElement(
  editor: Editor,
  node: unknown
): node is UploadElement {
  return isElementNode(node) && node.type === uploadType(editor);
}

export function createInitialUploadState(
  options: UploadOptions
): UploadPluginState {
  const initial = options.initialState;
  const rules = initial?.rules ??
    options.rules ?? { audio: {}, file: {}, image: {}, video: {} };
  const state: UploadPluginState = {
    accept: (kind: string) => {
      if (!(kind in DEFAULT_ACCEPT_BY_KIND)) return null;
      const k = kind as UploadKind;
      const hasExplicit = Object.keys(rules).length > 0;
      const rule = rules[k];
      if (hasExplicit && !rule) return null;
      if (rule?.accept && rule.accept.length > 0) {
        return rule.accept.map((t) => t.trim());
      }
      return DEFAULT_ACCEPT_BY_KIND[k];
    },
    maxFiles: initial?.maxFiles ?? options.maxFiles ?? Number.POSITIVE_INFINITY,
    onError: initial?.onError ?? options.onError ?? null,
    rules,
    task: undefined,
    tasks: initial?.tasks ?? {},
    upload: initial?.upload ?? options.upload ?? options.onUpload ?? null,
  };
  validateUploadConfiguration(state);
  return state;
}

export function getUploadRuntime(editor: Editor): UploadRuntime {
  let rt = UPLOAD_RUNTIMES.get(editor);
  if (rt) return rt;
  if (!hasPlugin(editor, 'upload')) {
    throw new Error(
      'UploadPlugin is not installed on this editor. Add UploadPlugin first.'
    );
  }
  const options =
    pluginOptions<UploadOptions>(editor, 'upload') ?? DEFAULT_UPLOAD_OPTIONS;
  const state = getPluginStore(
    editor,
    'upload'
  ) as unknown as StateStore<UploadPluginState>;
  rt = {
    disposed: false,
    entries: new Map(),
    options,
    pendingFailures: [],
    pendingQueue: [],
    state,
  };
  UPLOAD_RUNTIMES.set(editor, rt);
  return rt;
}

export function mountUploadRuntime(
  editor: Editor,
  options: UploadOptions
): () => void {
  const state = getPluginStore(
    editor,
    'upload'
  ) as unknown as StateStore<UploadPluginState>;
  const rt: UploadRuntime = {
    disposed: false,
    entries: new Map(),
    options,
    pendingFailures: [],
    pendingQueue: [],
    state,
  };
  UPLOAD_RUNTIMES.set(editor, rt);
  return () => {
    rt.disposed = true;
    for (const entry of rt.entries.values()) entry.controller.abort();
    rt.entries.clear();
    rt.pendingQueue.length = 0;
    rt.pendingFailures.length = 0;
    rt.state.set('tasks', {});
    if (UPLOAD_RUNTIMES.get(editor) === rt) UPLOAD_RUNTIMES.delete(editor);
  };
}

export function resolveUploadConfig(rt: UploadRuntime) {
  const snap = rt.state.get();
  const rules =
    snap.rules && Object.keys(snap.rules).length > 0
      ? snap.rules
      : { audio: {}, file: {}, image: {}, video: {} };
  return {
    maxFiles: snap.maxFiles ?? Number.POSITIVE_INFINITY,
    onError: snap.onError ?? null,
    rules,
    upload: snap.upload ?? null,
  };
}

export function validateBatch(
  editor: Editor,
  files: readonly File[],
  cfg: ReturnType<typeof resolveUploadConfig>,
  explicitKind?: UploadKind,
  slotKind?: UploadKind
):
  | { readonly ok: true; readonly kinds: readonly UploadKind[] }
  | {
      readonly ok: false;
      readonly failure: Extract<
        UploadFailure,
        { phase: 'admission' | 'configuration' }
      >;
    } {
  const validated = validateUploadFiles(
    files,
    cfg,
    slotKind
      ? { indices: [0], kind: slotKind }
      : explicitKind
        ? { indices: files.map((_, i) => i), kind: explicitKind }
        : undefined
  );
  if (validated.error || !validated.kinds) {
    return {
      ok: false,
      failure: {
        ...(validated.error ?? {
          code: 'unsupported-file-type' as const,
          files,
        }),
        phase: 'admission',
      },
    };
  }
  if (!cfg.upload) {
    return {
      ok: false,
      failure: { code: 'missing-upload', files, phase: 'configuration' },
    };
  }
  for (const kind of validated.kinds) {
    if (!hasPlugin(editor, kind)) {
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

function sanitizeUploadUrl(raw: unknown, kind: UploadKind): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || hasAsciiControl(trimmed) || hasDangerousUrlScheme(trimmed)) {
    return null;
  }
  const role = kind === 'image' ? 'image' : 'media';
  const decision = decideInterchangeUrl(role, raw);
  if (decision.ok) return decision.url;
  if (isWellFormedBlobUrl(trimmed)) return trimmed;
  return null;
}

function toDestinationElement(
  editor: Editor,
  kind: UploadKind,
  file: File,
  url: string,
  extraProps?: Readonly<Record<string, Json>>,
  captionChildren?: readonly NodeJSON[]
): ElementNode {
  if (kind === 'image') {
    const type = hasPlugin(editor, 'image')
      ? (pluginElementType(editor, 'image') ?? 'image')
      : editor.state.schema.nodes.image
        ? 'image'
        : 'img';
    return {
      ...extraProps,
      children: captionChildren ? [...captionChildren] : [],
      type,
      url,
    };
  }
  if (kind === 'video') {
    return { children: [], provider: 'file', type: 'video', url };
  }
  if (kind === 'audio') {
    return { children: [], type: 'audio', url };
  }
  return { children: [], name: file.name, type: 'file', url };
}

function applyUploadCompletion(
  tx: Transaction,
  key: NodeKey,
  replacement: ElementNode
): boolean {
  const blk = elementOf(tx, key);
  if (!blk) return false;
  const { children, ...props } = replacement;
  const clean: Record<string, Json> = { kind: null };
  for (const [k, v] of Object.entries(props)) {
    if (v !== undefined) clean[k] = v;
  }
  setProps(tx, blk.key, clean);
  if (children.length > 0) {
    replace(tx, blk.start, blk.end, blk.root, children);
  }
  return true;
}

function notifyFailure(rt: UploadRuntime, failure: UploadFailure): void {
  try {
    rt.state.get('onError')?.(failure);
  } catch {
    // Do not interrupt cleanup on user error callbacks.
  }
}

function startUploadForSlot(
  editor: Editor,
  rt: UploadRuntime,
  item: PendingUpload
): void {
  const { key, file, kind } = item;
  const cfg = resolveUploadConfig(rt);
  const uploadHandler = cfg.upload;
  if (!uploadHandler) return;

  const previous = rt.entries.get(key);
  const controller = new AbortController();
  const listeners = new Set<() => void>();
  const initialProgress: UploadProgress = {
    fraction: 0,
    loaded: 0,
    total: file.size || 0,
  };

  const entry: InternalUploadEntry = {
    children: item.children,
    controller,
    extraProps: item.extraProps,
    file,
    kind,
    listeners,
    ...(item.proposalId ? { proposalId: item.proposalId } : {}),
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

  rt.entries.set(key, entry);
  previous?.controller.abort();
  if (rt.entries.get(key) !== entry) return;

  rt.state.set('tasks', { ...rt.state.get('tasks'), [key]: entry.task });

  const isStale = () => rt.disposed || controller.signal.aborted;
  const notify = () => {
    for (const l of listeners) l();
  };
  const removeTask = () => {
    if (rt.entries.get(key) === entry) rt.entries.delete(key);
    const nextTasks = { ...rt.state.get('tasks') };
    if (Object.hasOwn(nextTasks, key)) {
      delete nextTasks[key];
      rt.state.set('tasks', nextTasks);
    }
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
    notifyFailure(rt, failure);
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
      fail({ code: 'upload-error', error, file, key, phase: 'upload' });
    }
    return;
  }

  void uploadPromise
    .then((rawUrl) => {
      if (isStale()) return;
      const safeUrl = sanitizeUploadUrl(rawUrl, kind);
      if (safeUrl === null) {
        fail({ code: 'invalid-url', file, key, phase: 'result', url: rawUrl });
        return;
      }
      const review = entry.proposalId ? readAuthoredReview(editor) : null;
      if (entry.proposalId && review) {
        const outcome = review.outcome(entry.proposalId);
        if (outcome === 'rejected' || outcome === 'withdrawn') {
          removeTask();
          return;
        }
        const replacement = toDestinationElement(
          editor,
          kind,
          file,
          safeUrl,
          entry.extraProps,
          entry.children
        );
        if (outcome === 'pending') {
          const proposedNode = review.ledger
            .project({ kind: 'proposed' })
            .doc.node(key)?.value;
          if (!isUploadElement(editor, proposedNode)) {
            removeTask();
            return;
          }
          const res = review.ledger.propose(
            entry.proposalId,
            { ids: [entry.proposalId], kind: 'proposed' },
            (tx) => applyUploadCompletion(tx, key, replacement)
          );
          if (res.status === 'refused' || !res.value) {
            entry.completedUrl = safeUrl;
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
          removeTask();
          return;
        }
        if (outcome === 'accepted') {
          const blk = elementOf(editor, key);
          if (!blk || !isUploadElement(editor, blk.node)) {
            removeTask();
            return;
          }
          const res = review.ledger.propose(
            nextProposalId(),
            { kind: 'base' },
            (tx) => applyUploadCompletion(tx, key, replacement)
          );
          if (res.status === 'refused' || !res.value) {
            entry.completedUrl = safeUrl;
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
          removeTask();
          return;
        }
      }
      const blk = elementOf(editor, key);
      if (!blk || !isUploadElement(editor, blk.node)) {
        removeTask();
        return;
      }
      const replacement = toDestinationElement(
        editor,
        kind,
        file,
        safeUrl,
        entry.extraProps,
        entry.children
      );
      const res = editor.updateResult(
        (tx) => applyUploadCompletion(tx, key, replacement),
        { save: false }
      );
      if (res.status === 'refused' || !res.value) {
        entry.completedUrl = safeUrl;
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
      removeTask();
    })
    .catch((error: unknown) => {
      if (isStale()) return;
      fail({ code: 'upload-error', error, file, key, phase: 'upload' });
    });
}

export function retryUploadForSlot(
  editor: Editor,
  rt: UploadRuntime,
  key: NodeKey,
  activeTx?: Transaction
): boolean | undefined {
  if (editor.readOnly) return false;
  const entry = rt.entries.get(key);
  if (!entry) return false;
  const blk = elementOf(activeTx ?? editor, key);
  if (!blk || !isUploadElement(editor, blk.node)) return false;

  if (entry.completedUrl !== undefined) {
    const replacement = toDestinationElement(
      editor,
      entry.kind,
      entry.file,
      entry.completedUrl,
      entry.extraProps,
      entry.children
    );
    if (activeTx) {
      applyUploadCompletion(activeTx, key, replacement);
    } else {
      const res = editor.updateResult(
        (tx) => applyUploadCompletion(tx, key, replacement),
        { save: false }
      );
      if (res.status === 'refused' || !res.value) return false;
    }
    if (rt.entries.get(key) === entry) rt.entries.delete(key);
    const nextTasks = { ...rt.state.get('tasks') };
    delete nextTasks[key];
    rt.state.set('tasks', nextTasks);
    return true;
  }

  const item: PendingUpload = {
    children: entry.children,
    extraProps: entry.extraProps,
    file: entry.file,
    key,
    kind: entry.kind,
  };
  if (activeTx) {
    rt.pendingQueue.push(item);
  } else {
    startUploadForSlot(editor, rt, item);
  }
  return true;
}

function findProposalOwningKey(
  review: AuthoredReviewContribution,
  key: NodeKey
): string | undefined {
  for (const p of review.ledger.proposals()) {
    if (p.status !== 'pending' || p.changes.length === 0) continue;
    if (
      review.ledger.project({ ids: [p.id], kind: 'proposed' }).doc.node(key)
    ) {
      return p.id;
    }
  }
  return undefined;
}

function readDraftNode(
  editor: Editor,
  key: NodeKey,
  proposalId?: string
): { readonly node: NodeJSON; readonly proposalId?: string } | undefined {
  const baseNode = elementOf(editor, key)?.node;
  const review = readAuthoredReview(editor);
  if (review) {
    const proposed = review.ledger
      .project({ kind: 'proposed' })
      .doc.node(key)?.value;
    if (!proposed) return undefined;
    if (baseNode) return { node: baseNode };
    const owner = proposalId ?? findProposalOwningKey(review, key);
    return { node: proposed, ...(owner ? { proposalId: owner } : {}) };
  }
  return baseNode ? { node: baseNode } : undefined;
}

export function flushPendingUploads(
  editor: Editor,
  rt: UploadRuntime,
  proposalId?: string
): void {
  if (rt.disposed) return;

  if (rt.pendingFailures.length > 0) {
    const failures = rt.pendingFailures.splice(0);
    for (const failure of failures) notifyFailure(rt, failure);
  }

  if (rt.pendingQueue.length > 0) {
    const items = rt.pendingQueue.splice(0);
    for (const item of items) {
      const targetProposal = item.proposalId ?? proposalId;
      const found = readDraftNode(editor, item.key, targetProposal);
      if (
        found &&
        isUploadElement(editor, found.node) &&
        found.node.kind === item.kind
      ) {
        startUploadForSlot(editor, rt, {
          ...item,
          ...(found.proposalId ? { proposalId: found.proposalId } : {}),
        });
      }
    }
  }
}

export function handleUploadCommit(editor: Editor, receipt: Receipt): void {
  const rt = UPLOAD_RUNTIMES.get(editor);
  if (!rt || rt.disposed) return;

  let proposalId: string | undefined;
  for (const ch of [receipt.change, ...receipt.changes]) {
    for (const eff of ch.effects) {
      if (eff.key === 'propose' && typeof eff.value === 'string') {
        proposalId = eff.value;
      }
    }
  }

  flushPendingUploads(editor, rt, proposalId);

  if (rt.entries.size > 0) {
    const removed: NodeKey[] = [];
    const review = readAuthoredReview(editor);
    const proposedDoc = review
      ? review.ledger.project({ kind: 'proposed' }).doc
      : null;

    for (const [key, entry] of [...rt.entries.entries()]) {
      let alive = false;
      if (entry.proposalId && review) {
        const outcome = review.outcome(entry.proposalId);
        if (outcome === 'pending') {
          const node = proposedDoc?.node(key)?.value;
          alive = isUploadElement(editor, node) && node.kind === entry.kind;
        } else if (outcome === 'accepted') {
          const blk = elementOf(editor, key);
          alive = Boolean(
            blk &&
            isUploadElement(editor, blk.node) &&
            blk.node.kind === entry.kind
          );
        }
      } else {
        const blk = elementOf(editor, key);
        alive = Boolean(
          blk &&
          isUploadElement(editor, blk.node) &&
          blk.node.kind === entry.kind
        );
      }
      if (!alive) {
        entry.controller.abort();
        rt.entries.delete(key);
        removed.push(key);
      }
    }
    if (removed.length > 0) {
      const nextTasks = { ...rt.state.get('tasks') };
      for (const k of removed) delete nextTasks[k];
      rt.state.set('tasks', nextTasks);
    }
  }
}
