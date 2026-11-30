import {
  createEditorView,
  defineEffect,
  definePlugin,
  documentReplacement,
  EditorSchemaValidationError,
  ElementApi,
  locateAt,
  type NamedRootKey,
  type Node,
  NodeApi,
  PathApi,
  PLUGINS,
  property,
  SelectionApi,
  TextApi,
  transferVeto,
  txLocate,
  type BlockInsertOptions,
  type Descendant,
  type Editor,
  type EditorCommit,
  type EditorCommitHandler,
  type EditorEffect,
  type EditorTransactionEffectsApi,
  type EditorUpdateTransaction,
  type EditorViewOptions,
  type Element,
  type ElementOf,
  type NodeKey,
  type Path,
  type Point,
} from '../../../core';
import { domCommands } from '../../../dom/plite-dom.internal';
import {
  attachTransactionSpecAfterCommit,
  canPlaceBlocksAtPath,
  configureAuthoredView,
  getActiveEditorTransaction,
  getAuthoredUpdateView,
  getEditorCommitNode,
  getEditorRuntimeRootKeys,
  getSnapshotVersion,
  getViewAuthor,
  hasNonWritableAt,
  HISTORY_ABSORB_DELETED_TAG,
  isEditorPublishingCommit,
  readAuthoredView,
  registerEditorTransactionGuard,
  reportEditorLifecycleError,
  txStored,
  withStoredAuthoredRead,
} from '../../../facade';
import { isReplaceableEmptyBlock } from '../../../internal/plugin/blockInsertion';
import { getCompiledPlatePlugin } from '../../../internal/plugin/compilePlateModel';
import { getCaretAnchor } from '../../../internal/plugin/insertionAnchor';
import { pastedUploadFiles } from '../../../internal/plugin/pastedUploadFiles';
import { UPLOAD_COMMIT_TAG } from '../../../internal/plugin/uploadDrafts';
import { createZustandStore } from '../../../lib/libs/zustand';
import {
  fingerprintUploadDraft,
  getOrphanJournal,
  type PersistedOrphanDraft,
} from './uploadOrphanCleanup.internal';
import {
  DEFAULT_UPLOAD_RULES,
  isUploadKind,
  refusedWhateverFollows,
  resolveRuleAccept,
  UPLOAD_KINDS,
  type UploadKindConstraint,
  validateUploadConfiguration,
  validateUploadFiles,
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

/** Uploads one browser file and resolves to its durable URL. */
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

/**
 * Opt-in browser-session cleanup for upload drafts abandoned across a page
 * reload. In collaborative rooms, enable this option on every client editing
 * the document so no peer can claim a persisted draft slot without mutating
 * the draft node.
 */
export type UploadOrphanCleanupOptions = Readonly<{
  /** Stable per-document key isolating this document's reload journal in `sessionStorage`. */
  documentKey: string;
  /** Optional readiness gate awaited before removing abandoned drafts (for example, once sync has joined). */
  whenReady?: () => Promise<void>;
}>;

/** Configures upload admission, validation rules, and the upload handler. */
export type UploadPluginState = {
  maxFiles: number;
  onError: ((failure: UploadFailure) => void) | null;
  orphanCleanup: UploadOrphanCleanupOptions | null;
  rules: UploadRules;
  tasks: Partial<Record<NodeKey, UploadTask>>;
  upload: UploadHandler | null;
};

/** Fill a live draft slot or insert drafts beside a block. */
export type UploadSubmitOptions =
  | ({ slot: NodeKey } & {
      after?: never;
      at?: never;
      before?: never;
      kind?: never;
      replaceEmpty?: never;
    })
  | ({ kind?: UploadKind; slot?: never } & BlockInsertOptions);

/** Limits the batch `admit` checks to the one upload kind a caller's drafts take. */
export type UploadAdmitOptions = Readonly<{
  /** A file of another kind refuses the batch before every other check. */
  kind?: UploadKind;
}>;

/**
 * A batch that passed every check and waits for the caller to insert its
 * drafts. It lives for the transaction that admitted it.
 */
export type UploadAdmission = Readonly<{
  /** One new draft per file, in file order. Upload does not track them. */
  drafts: readonly Element[];
  /**
   * Give each file the live draft its node key names, in file order. It checks
   * every key before it gives any file a draft, and throws when a check fails.
   */
  fill: (keys: readonly NodeKey[]) => void;
}>;

/** A batch `admit` refused, with the failure upload reports after the commit. */
export type UploadRefusal = Readonly<{
  failure: Extract<UploadFailure, { phase: 'admission' | 'configuration' }>;
}>;

const initialState: UploadPluginState = {
  maxFiles: Number.POSITIVE_INFINITY,
  onError: null,
  orphanCleanup: null,
  rules: DEFAULT_UPLOAD_RULES,
  tasks: {},
  upload: null,
};

type AdmissionMark = Readonly<{
  form: 'cancel' | 'refuse' | 'replace' | 'yield';
  id: number;
  keys: readonly NodeKey[];
  kinds: readonly UploadKind[];
}>;

const uploadAdmissionEffect = defineEffect<AdmissionMark>({
  history: 'skip',
  key: 'upload.admission',
});

const admissionMarks = (effects: readonly EditorEffect[]) =>
  effects.flatMap(({ type, value }): AdmissionMark[] =>
    type === uploadAdmissionEffect ? [value] : []
  );

const onceAcrossReplays = <TArgs extends unknown[]>(
  handler: (...args: TArgs) => void
) => {
  let pending: ((...args: TArgs) => void) | undefined = handler;

  return (...args: TArgs) => {
    const run = pending;

    if (!run) return;
    pending = undefined;
    run(...args);
  };
};

type PastedPicture = PreparedUpload &
  Readonly<{
    caption: readonly Descendant[];
    properties: Readonly<Record<string, unknown>>;
  }>;

const lowBytes = (text: string) => {
  const bytes = new Uint8Array(text.length);

  for (let index = 0; index < text.length; index += 1) {
    bytes[index] = text.charCodeAt(index) & 0xff;
  }

  return bytes;
};

const rasterFormat = (bytes: Uint8Array) => {
  const head = String.fromCharCode(...bytes.subarray(0, 12));

  if (head.startsWith('\u0089PNG\r\n\u001A\n')) return 'png';
  if (head.startsWith('\u00FF\u00D8\u00FF')) return 'jpeg';
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return 'gif';
  if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return 'webp';

  return undefined;
};

type InternalTask = Readonly<{
  admittedVersion: number;
  controller: AbortController;
  kind: UploadKind;
  resource: UploadTask;
  state: ReturnType<typeof createZustandStore<UploadTaskState>>;
}>;

type Admission = Readonly<{
  admittedVersion: number;
  id: number;
  key: NodeKey;
  kind: UploadKind;
}>;

type DraftRecord = {
  picture?: PastedPicture;
  task?: InternalTask;
  waiting?: Admission;
};

type PreparedUpload = Readonly<{
  file: File;
  key: NodeKey;
  kind: UploadKind;
  requireContent?: true;
  url?: string;
}>;

type Batch = Readonly<{
  authored: EditorViewOptions['authored'];
  authorId: string | undefined;
  upload: UploadHandler | null;
  uploads: ReadonlyArray<PreparedUpload | PastedPicture>;
}>;

/** Owns persisted upload drafts and editor-lifetime upload tasks. */
export const BaseUploadPlugin = definePlugin(PLUGINS.upload, {
  component: () => null,
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        encode: () => null,
      },
      html: {
        decode: () => undefined,
        encode: () => null,
        match: [
          {
            attributes: { 'data-editor-upload': true },
            tag: 'template',
          },
        ],
      },
    }),
  effectTypes: [uploadAdmissionEffect],
  initialState,
  schema: {
    element: {
      type: 'upload',
      properties: {
        kind: property.enum(UPLOAD_KINDS, { required: true }),
      },
      void: 'block',
    },
  },
  selectors: {
    accept: (state, kind: UploadKind) => resolveRuleAccept(state.rules, kind),
    task: (state, key: NodeKey) => state.tasks[key],
  },
})
  .extend((context) => {
    const {
      editor,
      schema: { type },
      store,
    } = context;
    const records = new Map<NodeKey, DraftRecord>();
    const revokedTasks = new WeakSet<InternalTask>();
    const unpublished = new Set<Admission>();
    const sessionOwnedDraftKeys = new Set<NodeKey>();
    const nonLocalDraftKeys = new Set<NodeKey>();
    const activeJournalIds = new Map<NodeKey, string>();
    const editorToken = {};
    let activeCleanupConfig: UploadOrphanCleanupOptions | null = null;
    let mountedJournal: ReturnType<typeof getOrphanJournal> | null = null;
    const activeJournal = () => {
      if (mountedJournal) return mountedJournal;
      const config = activeCleanupConfig ?? store.get('orphanCleanup');

      if (!config) return null;
      mountedJournal = getOrphanJournal(config.documentKey);

      return mountedJournal;
    };
    const clearLiveJournalDraft = (key: NodeKey) => {
      const id = activeJournalIds.get(key);

      if (id === undefined) return;
      activeJournalIds.delete(key);
      activeJournal()?.removeLive(editorToken, id);
    };
    const findDraftRoot = (key: NodeKey): NamedRootKey | undefined => {
      for (const root of getEditorRuntimeRootKeys(editor)) {
        if (root === undefined || root === 'main') continue;
        const rootView = createEditorView(editor, { root });
        const found = withStoredAuthoredRead(rootView, () =>
          rootView.read.nodes.get(key)
        );

        if (found) return root;
      }

      return undefined;
    };
    const recordLiveJournalDraft = (
      key: NodeKey,
      kind: UploadKind,
      owner: typeof editor
    ) => {
      const journal = activeJournal();

      if (!journal) return;
      const node = storedDraft(key, kind);

      if (!node || !NodeApi.isElement(node)) return;

      const id =
        typeof node.id === 'string' && node.id.length > 0 ? node.id : key;
      const root = findDraftRoot(key);
      const authored = readAuthoredView(owner);
      const intent = authored?.intent === 'propose' ? 'propose' : 'edit';
      const authorId = getViewAuthor(owner);

      activeJournalIds.set(key, id);
      journal.recordLive(editorToken, {
        ...(authorId === undefined ? {} : { authorId }),
        fingerprint: fingerprintUploadDraft(node),
        id,
        intent,
        kind,
        ...(root === undefined ? {} : { root }),
      });
    };
    const canFillPersistedSlot = (key: NodeKey): boolean => {
      if (store.get('orphanCleanup') === null) return true;
      if (sessionOwnedDraftKeys.has(key)) return true;

      const preExisting = withStoredAuthoredRead(
        editor,
        () => editor.read.nodes.get(key)?.[0]
      );

      return preExisting === undefined;
    };
    const seedExistingNonLocalDrafts = () => {
      for (const root of getEditorRuntimeRootKeys(editor)) {
        const namedRoot =
          root === undefined || root === 'main' ? undefined : root;
        const readView = namedRoot
          ? createEditorView(editor, { root: namedRoot })
          : editor;

        withStoredAuthoredRead(readView, () => {
          const blocks =
            namedRoot === undefined
              ? readView.read.nodes.children([])
              : readView.read.root(namedRoot);

          for (const block of blocks) {
            for (const [element] of NodeApi.elements(block)) {
              if (draftKind(element) === undefined) continue;
              const key = readView.key(element);

              if (key && !sessionOwnedDraftKeys.has(key)) {
                nonLocalDraftKeys.add(key);
              }
            }
          }
        });
      }
    };
    const runOrphanCleanup = (config: UploadOrphanCleanupOptions) => {
      const journal = getOrphanJournal(config.documentKey);

      void (async () => {
        await journal.adoptedReady;
        if (closed() || store.get('orphanCleanup') !== config) return;
        if (config.whenReady) {
          try {
            await config.whenReady();
          } catch {
            return;
          }
        }
        if (
          closed() ||
          store.get('orphanCleanup') !== config ||
          editor.read.view.isReadOnly()
        ) {
          return;
        }

        type VerifiedOrphan = Readonly<{
          entry: PersistedOrphanDraft;
          key: NodeKey;
          revision: string | null;
        }>;

        const groups = new Map<
          string,
          Readonly<{
            authorId: string | undefined;
            intent: 'edit' | 'propose';
            items: VerifiedOrphan[];
            root: NamedRootKey | undefined;
          }>
        >();

        for (const entry of [...journal.adoptedOrphans.values()]) {
          if (journal.isLiveInAnyEditor(entry.id)) continue;

          const readView = entry.root
            ? createEditorView(editor, { root: entry.root })
            : editor;
          const verified = withStoredAuthoredRead(readView, () => {
            const byId = readView.read.nodes.byId(entry.id);
            const node =
              byId &&
              (entry.root === undefined
                ? byId.root === undefined || byId.root === 'main'
                : byId.root === entry.root)
                ? byId.node
                : readView.read.nodes.get(entry.id as NodeKey)?.[0];

            if (
              !node ||
              !NodeApi.isElement(node) ||
              node.type !== type ||
              node.kind !== entry.kind ||
              fingerprintUploadDraft(node) !== entry.fingerprint
            ) {
              return node ? ('changed' as const) : ('missing' as const);
            }

            const key = readView.key(node);

            if (!key) return 'changed' as const;
            if (records.get(key)?.task || records.get(key)?.waiting) {
              return 'live' as const;
            }
            if (hasNonWritableAt(readView, key)) {
              return 'blocked' as const;
            }

            return {
              entry,
              key,
              revision: readView.read.nodes.revision(entry.id),
            } satisfies VerifiedOrphan;
          });

          if (verified === 'missing' || verified === 'changed') {
            journal.markOrphanSettled(entry.id);
            continue;
          }
          if (verified === 'live' || verified === 'blocked') continue;

          const groupKey = JSON.stringify([
            entry.root ?? null,
            entry.intent,
            entry.authorId ?? null,
          ]);
          const group = groups.get(groupKey);

          if (group) {
            group.items.push(verified);
          } else {
            groups.set(groupKey, {
              authorId: entry.authorId,
              intent: entry.intent,
              items: [verified],
              root: entry.root,
            });
          }
        }

        for (const group of groups.values()) {
          if (closed() || store.get('orphanCleanup') !== config) return;
          const ownerView = createEditorView(editor, {
            authorId: group.authorId,
            ...(group.root === undefined ? {} : { root: group.root }),
          });

          if (readAuthoredView(editor) !== undefined) {
            configureAuthoredView(ownerView, { intent: group.intent });
          }

          const settledIds: string[] = [];
          const result = ownerView.update.result(
            {
              history: 'skip',
              tags: [UPLOAD_COMMIT_TAG],
            },
            (tx) => {
              const verifiedItems = group.items.filter((item) => {
                if (
                  records.get(item.key)?.task ||
                  records.get(item.key)?.waiting
                ) {
                  return false;
                }
                const current = tx.nodes.get(item.key)?.[0];

                if (
                  !current ||
                  !NodeApi.isElement(current) ||
                  current.type !== type ||
                  current.kind !== item.entry.kind ||
                  fingerprintUploadDraft(current) !== item.entry.fingerprint
                ) {
                  return false;
                }
                if (
                  item.revision !== null &&
                  ownerView.read.nodes.revision(item.entry.id) !== item.revision
                ) {
                  return false;
                }

                return true;
              });

              if (verifiedItems.length === 0) return;

              for (const item of verifiedItems) {
                tx.nodes.remove({ at: item.key });
                settledIds.push(item.entry.id);
              }
            }
          );

          if (result.status === 'committed') {
            for (const id of settledIds) {
              journal.markOrphanSettled(id);
            }
          }
        }
      })();
    };
    const unlist = (key?: NodeKey) => {
      const current = store.get('tasks');
      const gone = (key ? [key] : (Object.keys(current) as NodeKey[])).filter(
        (listed) => current[listed] && !records.get(listed)?.task
      );

      if (gone.length === 0) return;
      const next = { ...current };
      for (const listed of gone) delete next[listed];
      store.set({ tasks: next });
    };
    const prune = (key: NodeKey, record: DraftRecord) => {
      if (!record.task && !record.waiting && records.get(key) === record) {
        records.delete(key);
      }
    };
    const stop = (key: NodeKey, task: InternalTask) => {
      const record = records.get(key);
      if (record?.task !== task) return;
      record.task = undefined;
      prune(key, record);
      task.controller.abort();
      unlist(key);
    };
    let admissions = 0;
    const markAdmission = (
      effects: EditorTransactionEffectsApi,
      form: AdmissionMark['form'],
      keys: readonly NodeKey[],
      kinds: readonly UploadKind[] = []
    ) => {
      admissions += 1;
      effects.emit(uploadAdmissionEffect, {
        form,
        id: admissions,
        keys,
        kinds,
      });
      return admissions;
    };
    let closed = () => true;

    const draftKind = (node: Node | undefined) =>
      NodeApi.isElement(node) && node.type === type && isUploadKind(node.kind)
        ? node.kind
        : undefined;
    const storedDraft = (key: NodeKey, kind: UploadKind) => {
      const node = withStoredAuthoredRead(editor, () =>
        editor.read.nodes.get(key)
      )?.[0];

      return draftKind(node) === kind ? node : undefined;
    };
    const isStoredDraft = (key: NodeKey, kind: UploadKind) =>
      storedDraft(key, kind) !== undefined;
    const isStoredContentDraft = (key: NodeKey, kind: UploadKind) => {
      const node = storedDraft(key, kind);

      return node !== undefined && editor.read.nodes.isContent(node);
    };
    const placeAfter = (
      tx: Pick<EditorUpdateTransaction, 'blocks'>,
      slot: NodeKey,
      drafts: readonly Element[]
    ) => tx.blocks.insert(drafts, { after: slot, replaceEmpty: false });
    const slotIn = (commit: EditorCommit, key: NodeKey, kind: UploadKind) =>
      getEditorRuntimeRootKeys(editor).some((root) => {
        const node = getEditorCommitNode(commit, key, root)?.[0];

        return (
          NodeApi.isElement(node) && node.type === type && node.kind === kind
        );
      });
    const createOwnerView = (
      authorId: string | undefined,
      authored: EditorViewOptions['authored']
    ) => {
      const owner = createEditorView(editor, { authorId });

      configureAuthoredView(owner, authored);
      return owner;
    };
    const notifyFailure = (failure: UploadFailure) => {
      if (!closed()) store.get('onError')?.(failure);
    };
    const refuse = (
      effects: EditorTransactionEffectsApi,
      afterCommit: (handler: EditorCommitHandler) => void,
      failure: UploadFailure
    ) => {
      markAdmission(effects, 'refuse', []);
      afterCommit(onceAcrossReplays(() => notifyFailure(failure)));
    };
    const reportTaskError = (cause: unknown) => {
      reportEditorLifecycleError({
        cause,
        editor,
        phase: 'after-commit',
        pluginName: PLUGINS.upload,
      });
    };
    const isStaleCommitWork = (
      commit: EditorCommit,
      replaces: boolean,
      isLatest: boolean,
      key: NodeKey,
      { admittedVersion, kind }: Admission | InternalTask
    ) => {
      if (admittedVersion >= commit.version) return false;
      if (replaces && admittedVersion < commit.previousVersion) {
        return true;
      }

      return !(
        isStoredDraft(key, kind) &&
        (isLatest || slotIn(commit, key, kind))
      );
    };
    const revokeWhere = (
      matches: (key: NodeKey, work: Admission | InternalTask) => boolean
    ) => {
      const stopped: InternalTask[] = [];

      for (const admission of unpublished) {
        if (matches(admission.key, admission)) unpublished.delete(admission);
      }
      for (const [key, record] of records) {
        if (record.waiting && matches(key, record.waiting)) {
          record.waiting = undefined;
        }
        if (
          record.task &&
          (revokedTasks.has(record.task) || matches(key, record.task))
        ) {
          stopped.push(record.task);
          record.task = undefined;
          record.picture = undefined;
        }
        prune(key, record);
      }
      for (const task of stopped) task.controller.abort();
      unlist();
    };
    const destination = (kind: UploadKind) => {
      const name =
        kind === 'audio'
          ? PLUGINS.audio
          : kind === 'file'
            ? PLUGINS.file
            : kind === 'image'
              ? PLUGINS.image
              : PLUGINS.video;
      const descriptor = getCompiledPlatePlugin(editor, name);

      return descriptor ? editor.plugin(descriptor) : undefined;
    };
    const normalizeResult = (
      kind: UploadKind,
      file: File,
      url: string,
      dimensions?: { naturalHeight: number; naturalWidth: number }
    ) => {
      const portal = destination(kind);
      if (!portal || !portal.schema || !('type' in portal.schema)) {
        return undefined;
      }
      const { api, schema: portalSchema } = portal;
      if (!('normalizeUrl' in api) || typeof api.normalizeUrl !== 'function') {
        return undefined;
      }
      const normalized = api.normalizeUrl(url);
      if (
        !normalized ||
        typeof normalized !== 'object' ||
        !('url' in normalized) ||
        typeof normalized.url !== 'string'
      ) {
        return undefined;
      }

      return {
        ...normalized,
        ...(kind === 'file' ? { name: file.name } : {}),
        ...(kind === 'image' && dimensions ? dimensions : {}),
        ...(kind === 'video' ? { provider: 'file' } : {}),
        type: portalSchema.type,
      };
    };
    const startTask = (
      upload: PreparedUpload,
      record: DraftRecord,
      admittedVersion: number,
      uploadHandler: UploadHandler | null,
      owner: typeof editor
    ) => {
      const controller = new AbortController();
      const initialProgress =
        upload.url === undefined
          ? Object.freeze({ fraction: 0, loaded: 0, total: 0 })
          : Object.freeze({
              fraction: 1,
              loaded: upload.file.size,
              total: upload.file.size,
            });
      const state = createZustandStore<UploadTaskState>(
        Object.freeze({
          progress: initialProgress,
          status: 'uploading',
        })
      );
      const task: InternalTask = {
        admittedVersion,
        controller,
        kind: upload.kind,
        resource: {
          file: upload.file,
          getSnapshot: state.get,
          subscribe: state.subscribe,
        },
        state,
      };
      record.task = task;
      store.set({
        tasks: { ...store.get('tasks'), [upload.key]: task.resource },
      });
      recordLiveJournalDraft(upload.key, upload.kind, owner);

      const owns = () => {
        const current = records.get(upload.key);

        return (
          current?.task === task &&
          !current.waiting &&
          !revokedTasks.has(task) &&
          !controller.signal.aborted &&
          isStoredDraft(upload.key, upload.kind)
        );
      };
      const fail = (
        failure: Extract<UploadFailure, { phase: 'result' | 'upload' }>
      ) => {
        if (!owns()) return;
        controller.abort();
        state.set(
          'state',
          Object.freeze({
            failure,
            progress: state.get('progress'),
            status: 'failed',
          })
        );
        try {
          notifyFailure(failure);
        } catch (error) {
          reportTaskError(error);
        }
      };

      void (async () => {
        if (closed() || !owns()) {
          stop(upload.key, task);
          return;
        }
        let rawUrl: unknown = upload.url;

        if (rawUrl === undefined) {
          if (!uploadHandler) {
            fail({
              code: 'upload-error',
              error: new Error('Upload handler is not configured.'),
              file: upload.file,
              key: upload.key,
              phase: 'upload',
            });
            return;
          }

          try {
            rawUrl = await uploadHandler(upload.file, {
              signal: controller.signal,
              onProgress: (progress) => {
                if (!owns() || !Number.isFinite(progress.fraction)) return;
                const previous = state.get('progress');
                if (
                  previous.fraction === progress.fraction &&
                  previous.loaded === progress.loaded &&
                  previous.total === progress.total
                ) {
                  return;
                }
                state.set(
                  'state',
                  Object.freeze({
                    progress: Object.freeze({
                      fraction: progress.fraction,
                      loaded: progress.loaded,
                      total: progress.total,
                    }),
                    status: 'uploading',
                  })
                );
              },
            });
          } catch (error) {
            fail({
              code: 'upload-error',
              error,
              file: upload.file,
              key: upload.key,
              phase: 'upload',
            });
            return;
          }
        }

        if (!owns()) return;
        if (typeof rawUrl !== 'string') {
          fail({
            code: 'invalid-url',
            file: upload.file,
            key: upload.key,
            phase: 'result',
            url: rawUrl,
          });
          return;
        }
        const url = rawUrl;

        let dimensions:
          | { naturalHeight: number; naturalWidth: number }
          | undefined;
        if (
          upload.kind === 'image' &&
          typeof createImageBitmap === 'function'
        ) {
          try {
            const bitmap = await createImageBitmap(upload.file);
            try {
              dimensions = {
                naturalHeight: bitmap.height,
                naturalWidth: bitmap.width,
              };
            } finally {
              bitmap.close();
            }
          } catch {
            // Decoding is optional metadata; uploaded bytes still own the result.
          }
        }

        if (!owns()) return;
        try {
          const normalized = normalizeResult(
            upload.kind,
            upload.file,
            url,
            dimensions
          );

          if (!normalized) {
            fail({
              code: 'invalid-url',
              file: upload.file,
              key: upload.key,
              phase: 'result',
              url,
            });
            return;
          }

          owner.update(
            {
              history: 'skip',
              tags: [UPLOAD_COMMIT_TAG, HISTORY_ABSORB_DELETED_TAG],
            },
            (tx) => {
              const entry = tx.nodes.get(upload.key);
              if (
                records.get(upload.key)?.task !== task ||
                !entry ||
                !NodeApi.isElement(entry[0]) ||
                entry[0].type !== type ||
                entry[0].kind !== upload.kind
              ) {
                return;
              }

              const kept = record.picture;

              tx.nodes.set(
                { ...kept?.properties, ...normalized },
                { at: upload.key, voids: true }
              );
              tx.nodes.unset('kind', { at: upload.key, voids: true });
              if (
                kept?.caption.some(
                  (child) => !TextApi.isText(child) || child.text !== ''
                )
              ) {
                tx.nodes.replaceChildren(kept.caption, { at: upload.key });
              }
            }
          );

          // A write the editor refuses or drops leaves the draft in place.
          if (owns()) {
            throw new Error('The editor refused the completed upload.');
          }
          clearLiveJournalDraft(upload.key);
        } catch (error) {
          // `fail` ignores a task that lost ownership, which would hide this error.
          if (!owns()) {
            stop(upload.key, task);
            reportTaskError(error);
            return;
          }

          fail({
            code: 'completion-error',
            error,
            file: upload.file,
            key: upload.key,
            phase: 'result',
            url,
          });
        }
      })();
    };

    // A task keeps the author and intent that admitted it, so its view can
    // turn read-only, unmount or preview while the task runs.
    const bind = (
      effects: EditorTransactionEffectsApi,
      afterCommit: (handler: EditorCommitHandler) => void,
      admission: Batch,
      form: 'replace' | 'yield'
    ) => {
      const id = markAdmission(
        effects,
        form,
        admission.uploads.map(({ key }) => key),
        admission.uploads.map(({ kind }) => kind)
      );
      const { authored, authorId, upload: uploadHandler, uploads } = admission;
      let owner: typeof editor | undefined;

      for (const item of uploads) {
        let pending: PreparedUpload | PastedPicture | undefined = item;

        afterCommit(({ commit }) => {
          const upload = pending;

          pending = undefined;
          if (!upload) return;

          const record = records.get(upload.key);
          const waiting = record?.waiting;

          if (
            !record ||
            waiting?.id !== id ||
            waiting.admittedVersion !== commit.previousVersion
          ) {
            return;
          }
          if (
            closed() ||
            !(upload.requireContent
              ? isStoredContentDraft(upload.key, upload.kind)
              : isStoredDraft(upload.key, upload.kind))
          ) {
            record.waiting = undefined;
            prune(upload.key, record);
            return;
          }
          if (record.task) stop(upload.key, record.task);
          // Stopping the older request runs its abort listeners, which may
          // cancel this draft, admit another file into it or close the editor.
          if (
            records.get(upload.key) !== record ||
            record.waiting !== waiting ||
            closed()
          ) {
            prune(upload.key, record);
            return;
          }
          record.waiting = undefined;
          record.picture =
            'caption' in upload
              ? upload
              : record.picture?.file === upload.file
                ? record.picture
                : undefined;
          owner ??= createOwnerView(authorId, authored);
          startTask(
            upload,
            record,
            waiting.admittedVersion,
            uploadHandler,
            owner
          );
        });
      }
    };
    const writerFor = (updateEditor: Editor) => {
      const writer = getAuthoredUpdateView(updateEditor);
      const authored = readAuthoredView(writer);

      return closed() ||
        updateEditor.read.view.isReadOnly() ||
        (authored && 'preview' in authored)
        ? undefined
        : { authored, authorId: getViewAuthor(writer) };
    };
    const writerWithWork = (updateEditor: Editor, files: readonly File[]) =>
      files.length === 0 ? undefined : writerFor(updateEditor);
    const refusal = (failure: UploadRefusal['failure']): UploadRefusal => ({
      failure,
    });
    const check = (
      files: readonly File[],
      constraint?: UploadKindConstraint
    ) => {
      const state = store.get();
      const validation = validateUploadFiles(files, state, constraint);

      if (validation.error) {
        return refusal({ ...validation.error, phase: 'admission' });
      }
      const { upload } = state;
      if (!upload) {
        return refusal({
          code: 'missing-upload',
          files,
          phase: 'configuration',
        });
      }

      const uploads = files.map((file, index) => ({
        file,
        kind: validation.kinds[index],
      }));

      for (const { kind } of uploads) {
        if (!destination(kind)) {
          return refusal({
            code: 'missing-destination',
            files,
            kind,
            phase: 'configuration',
          });
        }
      }

      return { upload, uploads };
    };

    return {
      activate({ acquire, beforePublish, onCleanup }) {
        let taken = false;

        acquire(() => {
          taken = true;
          const cleanupConfig = store.get('orphanCleanup');

          activeCleanupConfig = cleanupConfig;
          mountedJournal = cleanupConfig
            ? getOrphanJournal(cleanupConfig.documentKey)
            : null;
          if (cleanupConfig !== null) {
            seedExistingNonLocalDrafts();
            runOrphanCleanup(cleanupConfig);
          }

          return () => {
            taken = false;
            const journalToDetach = mountedJournal;

            mountedJournal = null;
            activeCleanupConfig = null;
            journalToDetach?.detachEditor(editorToken);
          };
        });
        closed = () => !taken;
        beforePublish(() => validateUploadConfiguration(store.get()));
        onCleanup(
          registerEditorTransactionGuard(editor, ({ commit, effects }) => {
            const given = new Set<NodeKey>();
            const admitted = new Map<NodeKey, Admission>();

            for (const { form, id, keys, kinds } of admissionMarks(effects)) {
              keys.forEach((key, index) => {
                if (form === 'cancel') {
                  admitted.delete(key);
                  return;
                }
                if (form === 'replace' || !given.has(key)) {
                  admitted.set(key, {
                    admittedVersion: commit.previousVersion,
                    id,
                    key,
                    kind: kinds[index],
                  });
                }
                given.add(key);
              });
            }
            const replaces =
              commit.annotations[documentReplacement.key] === true;
            const changesDocument =
              replaces || commit.changed.hasAny('document');
            if (admitted.size === 0 && !changesDocument) return undefined;
            if (admitted.size > 0) {
              if (!isEditorPublishingCommit(editor)) unpublished.clear();
              for (const admission of admitted.values()) {
                unpublished.add(admission);
              }
            }

            return () => {
              if (changesDocument) {
                const isLatest = commit.version >= getSnapshotVersion(editor);

                for (const admission of unpublished) {
                  if (
                    isStaleCommitWork(
                      commit,
                      replaces,
                      isLatest,
                      admission.key,
                      admission
                    )
                  ) {
                    unpublished.delete(admission);
                  }
                }
                for (const [key, record] of records) {
                  if (
                    record.waiting &&
                    isStaleCommitWork(
                      commit,
                      replaces,
                      isLatest,
                      key,
                      record.waiting
                    )
                  ) {
                    record.waiting = undefined;
                  }
                  if (
                    record.task &&
                    isStaleCommitWork(
                      commit,
                      replaces,
                      isLatest,
                      key,
                      record.task
                    )
                  ) {
                    revokedTasks.add(record.task);
                  }
                  prune(key, record);
                }
              }
              for (const [key, waiting] of admitted) {
                if (!unpublished.delete(waiting)) continue;
                const record = records.get(key) ?? {};
                const newest = Math.max(
                  record.task?.admittedVersion ?? -1,
                  record.waiting?.admittedVersion ?? -1
                );

                if (
                  newest > waiting.admittedVersion ||
                  !isStoredDraft(key, waiting.kind)
                ) {
                  continue;
                }
                record.waiting = waiting;
                records.set(key, record);
              }
            };
          })
        );
        onCleanup(() => revokeWhere(() => true));
      },
      api: () => ({
        /** Effective HTML `accept` tokens for `kind`, or `null` when that kind is omitted from `rules`. */
        accept: (kind: UploadKind): readonly string[] | null =>
          resolveRuleAccept(store.get('rules'), kind),
        /** Abort and clear any in-flight or failed upload task on the draft at `key`. */
        cancel: (key: NodeKey) => {
          clearLiveJournalDraft(key);
          const active = getActiveEditorTransaction(editor);

          if (active) markAdmission(active.effects, 'cancel', [key]);
          for (const admission of unpublished) {
            if (admission.key === key) unpublished.delete(admission);
          }
          const record = records.get(key);

          if (!record) return;
          const { task } = record;

          record.waiting = undefined;
          if (!task) {
            if (!record.picture) prune(key, record);
            return;
          }
          records.delete(key);
          task.controller.abort();
          unlist(key);
        },
        /**
         * Whether another draft of the same kind fits after the upload draft
         * at `key`, where a slot submit lands the draft of a second file. It
         * writes nothing, and it is false when `key` names no upload draft.
         */
        fitsAfter: (key: NodeKey): boolean => {
          let fits = false;

          withStoredAuthoredRead(editor, () =>
            editor.read((state) =>
              state.transaction((tx) => {
                const kind = draftKind(tx.nodes.get(key)?.[0]);

                fits =
                  !!kind &&
                  !!placeAfter(tx, key, [tx.schema.create(type, { kind })]);
              })
            )
          );

          return fits;
        },
      }),
      commands: ({ around }) => [
        around(domCommands.insertData, ({ input, next, state }) => {
          const imageSchema = destination('image')?.schema;
          const pictureType =
            imageSchema && 'type' in imageSchema ? imageSchema.type : undefined;
          const writer = getAuthoredUpdateView(editor);
          const keepsPictures = () => {
            const authored = readAuthoredView(writer);

            return (
              closed() ||
              writer.read.view.isReadOnly() ||
              (authored !== undefined &&
                ('preview' in authored || authored.intent === 'propose'))
            );
          };
          const admitting = () => {
            const settings = store.get();
            const { rules, upload } = settings;

            return !keepsPictures() && upload && rules.image !== undefined
              ? { settings, upload }
              : undefined;
          };
          const hasLocalUrl = (picture: Element) =>
            typeof picture.url === 'string' &&
            /^(?:blob|data):/iu.test(picture.url);
          const stringsCarryPicture = () =>
            Array.from(input.types ?? []).some((format) => {
              // happy-dom's DataTransfer returns a pasted file from getData under its MIME type.
              const data: unknown = input.getData(format);

              return (
                typeof data === 'string' &&
                (/data:image\/|blob:(?:null\/|[a-z][\d+.a-z-]*:)/iu.test(
                  data
                ) ||
                  data.includes('\\pict'))
              );
            });
          const editorSliceCarriesPicture = () => {
            const read = editor.api.dom.clipboard.readSlice(input);

            return (
              read.kind === 'slice' &&
              [read.slice.content, ...Object.values(read.slice.roots ?? {})]
                .flat()
                .some((node) =>
                  [...NodeApi.elements(node)].some(
                    ([element]) =>
                      element.type === pictureType && hasLocalUrl(element)
                  )
                )
            );
          };

          if (
            !pictureType ||
            !admitting() ||
            !(stringsCarryPicture() || editorSliceCarriesPicture())
          ) {
            return next();
          }

          const rawTargetRoot =
            state.view.root() ?? SelectionApi.root(state.selection());
          const targetRoot: NamedRootKey | undefined =
            rawTargetRoot && rawTargetRoot !== 'main'
              ? rawTargetRoot
              : undefined;
          const readTargetBlocks = (
            view: Readonly<{
              nodes: Readonly<{ children: (at: Path) => readonly Node[] }>;
              root: (root: NamedRootKey) => readonly Node[];
            }>
          ) =>
            targetRoot === undefined
              ? view.nodes.children([])
              : view.root(targetRoot);

          const beforeBlocks = readTargetBlocks(state);
          const known = new Set<NodeKey>();

          for (const block of beforeBlocks) {
            for (const [picture] of NodeApi.elements(block)) {
              if (picture.type !== pictureType || !hasLocalUrl(picture)) {
                continue;
              }
              const key = state.key(picture);
              if (key) known.add(key);
            }
          }
          const before = new Set(beforeBlocks);
          const roots = new Set(getEditorRuntimeRootKeys(editor));
          const pasted = next();

          if (pasted === false) return false;

          const handlers: EditorCommitHandler[] = [];
          const result = state.transaction.extend(pasted, (tx) => {
            const admission = admitting();
            if (!admission) return;

            const { settings, upload } = admission;
            const { rules } = settings;
            const imageRule = rules.image;
            if (!imageRule) return;

            const suggestingLosesPaste = getEditorRuntimeRootKeys(editor).some(
              (root) => !roots.has(root)
            );
            const blocks = readTargetBlocks(tx);
            const stale = () => {
              const now = readTargetBlocks(tx);
              const current = store.get();

              return (
                keepsPictures() ||
                current.upload !== upload ||
                current.maxFiles !== settings.maxFiles ||
                current.rules !== rules ||
                (now !== blocks &&
                  (now.length !== blocks.length ||
                    now.some((block, index) => block !== blocks[index])))
              );
            };
            const readPicture = (url: string) => {
              try {
                if (/^data:/iu.test(url)) {
                  const mime = url.slice(5, url.indexOf(';')).toLowerCase();

                  return new File(
                    [lowBytes(atob(url.slice(url.indexOf(',') + 1)))],
                    `image.${mime.slice(6)}`,
                    { type: mime }
                  );
                }
                if (suggestingLosesPaste) return undefined;

                const request = new XMLHttpRequest();

                // oxlint-disable-next-line react-doctor/no-sync-xhr -- Each draft must enter the paste's own update, and only a synchronous request reads a `blob:` address before that update commits.
                request.open('GET', url, false);
                // Without this charset the browser decodes the bytes as UTF-8.
                request.overrideMimeType('text/plain; charset=x-user-defined');
                if (stale()) return undefined;
                request.send();
                if (request.status !== 200) return undefined;

                const text = request.responseText;

                // A leading byte-order mark overrides that charset and is
                // dropped, which the length shows.
                if (
                  text.length !==
                  Number(request.getResponseHeader('Content-Length'))
                ) {
                  return undefined;
                }

                const format = rasterFormat(lowBytes(text.slice(0, 12)));

                if (!format) return undefined;

                return new File([lowBytes(text)], `image.${format}`, {
                  type: `image/${format}`,
                });
              } catch {
                return undefined;
              }
            };
            const captionOwnsContentRoot = (picture: Element) =>
              [...NodeApi.elements(picture)].some(
                ([element]) =>
                  Object.keys(tx.schema.getElementContentRoots(element))
                    .length > 0
              );
            const createDraft = (properties: Record<string, unknown>) => {
              try {
                return tx.schema.create(type, {
                  ...properties,
                  kind: 'image',
                });
              } catch (error) {
                if (error instanceof EditorSchemaValidationError) {
                  return undefined;
                }
                throw error;
              }
            };
            const candidates: Array<
              Readonly<{ key: NodeKey; node: Element; path: Path }>
            > = [];

            blocks.forEach((block, index) => {
              if (before.has(block)) return;
              for (const [picture, relPath] of NodeApi.elements(block)) {
                if (picture.type !== pictureType || !hasLocalUrl(picture)) {
                  continue;
                }
                const key = tx.key(picture);
                if (key && !known.has(key)) {
                  candidates.push({
                    key,
                    node: picture,
                    path: [index, ...relPath],
                  });
                }
              }
            });

            const placeable = candidates.flatMap(
              ({ key: pictureKey, node, path }) => {
                const properties: Record<string, unknown> = {};
                const draftProperties: Record<string, unknown> = {};

                for (const [key, value] of Object.entries(node)) {
                  if (key === 'children' || key === 'type' || key === 'url') {
                    continue;
                  }
                  if (
                    [
                      'alt',
                      'naturalHeight',
                      'naturalWidth',
                      'title',
                      'width',
                    ].includes(key)
                  ) {
                    properties[key] = value;
                  } else {
                    draftProperties[key] = value;
                  }
                }

                const draft = createDraft(draftProperties);

                if (
                  !draft ||
                  !canPlaceBlocksAtPath(tx.schema, path, [draft], {
                    removing: path.slice(-1),
                    root: targetRoot,
                  }) ||
                  captionOwnsContentRoot(node)
                ) {
                  return [];
                }

                return [
                  {
                    caption: node.children,
                    draft,
                    path,
                    pictureKey,
                    properties,
                    url: String(node.url),
                  },
                ];
              }
            );
            const pictures: Array<(typeof placeable)[number] & { file: File }> =
              [];

            for (const picture of placeable) {
              if (
                pictures.some(({ path }) =>
                  PathApi.isAncestor(path, picture.path)
                )
              ) {
                continue;
              }

              const file = readPicture(picture.url);
              if (!file) continue;

              pictures.push({ ...picture, file });
              if (
                refusedWhateverFollows(
                  pictures.length,
                  imageRule,
                  settings.maxFiles
                )
              ) {
                break;
              }
            }

            if (pictures.length === 0) return;

            const files = pictures.map(({ file }) => file);
            const validation = validateUploadFiles(files, settings, {
              indices: files.map((_, index) => index),
              kind: 'image',
            });

            if (stale()) return;
            if (validation.error) {
              const failure: UploadFailure = {
                ...validation.error,
                phase: 'admission',
              };

              handlers.push(onceAcrossReplays(() => notifyFailure(failure)));
              return;
            }

            const selection = tx.selection();
            const holds = (path: Path, point: Point) =>
              point.root === targetRoot && PathApi.isAncestor(path, point.path);
            const caretPicture = pictures.find(
              ({ path }) =>
                selection &&
                (holds(path, selection.anchor) || holds(path, selection.focus))
            );
            let caretSwappedKey: NodeKey | undefined;
            const swapped = pictures.flatMap((picture) => {
              const { caption, draft, file, pictureKey, properties } = picture;

              if (!tx.nodes.replace(draft, { at: pictureKey })) return [];
              const key = tx.key(draft);
              if (!key) {
                throw new Error(
                  'Upload insertion did not retain its node identity.'
                );
              }
              if (picture === caretPicture) caretSwappedKey = key;

              return [
                { caption, file, key, kind: 'image' as const, properties },
              ];
            });

            if (caretSwappedKey) {
              const start = tx.points.start(caretSwappedKey);
              if (start) tx.selection.set(start);
            }
            bind(
              tx.effects,
              (handler) => handlers.push(handler),
              {
                authored: readAuthoredView(writer),
                authorId: getViewAuthor(writer),
                upload,
                uploads: swapped,
              },
              'yield'
            );
          });

          for (const handler of handlers) {
            attachTransactionSpecAfterCommit(result, handler);
          }
          return result;
        }),
      ],
      on: {
        commit({ commit }) {
          const replaces = commit.annotations[documentReplacement.key] === true;
          if (!replaces && !commit.changed.hasAny('document')) return;

          if (store.get('orphanCleanup') !== null) {
            const isRemote = replaces || commit.tags.includes('collaboration');

            if (replaces) {
              sessionOwnedDraftKeys.clear();
              nonLocalDraftKeys.clear();
              seedExistingNonLocalDrafts();
            } else {
              for (const key of commit.changed.nodeKeysAll('presence')) {
                const node = withStoredAuthoredRead(
                  editor,
                  () => editor.read.nodes.get(key)?.[0]
                );

                if (draftKind(node) === undefined) {
                  sessionOwnedDraftKeys.delete(key);
                  nonLocalDraftKeys.delete(key);
                } else if (isRemote) {
                  sessionOwnedDraftKeys.delete(key);
                  nonLocalDraftKeys.add(key);
                } else if (!nonLocalDraftKeys.has(key)) {
                  sessionOwnedDraftKeys.add(key);
                }
              }
            }

            for (const [key] of [...activeJournalIds]) {
              const node = withStoredAuthoredRead(
                editor,
                () => editor.read.nodes.get(key)?.[0]
              );

              if (draftKind(node) === undefined) {
                clearLiveJournalDraft(key);
              }
            }
          }

          const isLatest = commit.version >= getSnapshotVersion(editor);

          revokeWhere((key, work) =>
            isStaleCommitWork(commit, replaces, isLatest, key, work)
          );
        },
      },
      update: ({ context: { afterCommit }, editor: updateEditor, tx }) => ({
        /**
         * Check a batch for drafts the caller inserts itself. It writes nothing,
         * and returns nothing when there is nothing to do.
         */
        admit: txStored(
          (
            input: readonly File[] | FileList,
            options: UploadAdmitOptions = {}
          ): UploadAdmission | UploadRefusal | undefined => {
            const files = Array.from(input);
            const writer = writerWithWork(updateEditor, files);

            if (!writer) return undefined;

            const batch = check(
              files,
              options.kind
                ? {
                    indices: files.map((_, index) => index),
                    kind: options.kind,
                  }
                : undefined
            );
            if ('failure' in batch) {
              const { failure } = batch;

              refuse(tx.effects, afterCommit, failure);
              return batch;
            }

            const { upload, uploads } = batch;
            let filled = false;

            return {
              drafts: uploads.map(({ kind }) =>
                tx.schema.create(type, { kind })
              ),
              fill: (given) => {
                const keys = Array.from(given);

                if (keys.length !== uploads.length) {
                  throw new Error(
                    'Upload fill takes one draft key for each file.'
                  );
                }
                if (keys.some((key) => typeof key !== 'string')) {
                  throw new Error('Upload fill takes node keys only.');
                }
                if (new Set(keys).size !== keys.length) {
                  throw new Error(
                    'Upload fill takes a different draft key for each file.'
                  );
                }

                const taken = new Set(
                  admissionMarks(tx.effects.all()).flatMap((mark) =>
                    mark.form === 'replace' || mark.form === 'yield'
                      ? mark.keys
                      : []
                  )
                );
                const prepared = keys.map((key, index) => {
                  const { file, kind } = uploads[index];
                  const draft = tx.nodes.get(key)?.[0];

                  if (
                    !NodeApi.isElement(draft) ||
                    draft.type !== type ||
                    draft.kind !== kind
                  ) {
                    throw new Error(
                      'Upload fill takes the key of a live upload draft of its file kind.'
                    );
                  }
                  if (tx.nodes.elementReadOnly({ at: key })) {
                    throw new Error(
                      'Upload fill cannot give a file to a draft inside a read-only element.'
                    );
                  }
                  if (
                    hasNonWritableAt(updateEditor, key, {
                      includeReadOnly: false,
                    })
                  ) {
                    throw new Error(
                      'Upload fill cannot give a file to a draft inside a non-writable element.'
                    );
                  }
                  if (taken.has(key)) {
                    throw new Error(
                      'Upload fill names a draft that this update already gave a file.'
                    );
                  }
                  if (!canFillPersistedSlot(key)) {
                    throw new Error(
                      'Upload fill cannot take over a persisted draft created outside this session when orphanCleanup is enabled.'
                    );
                  }

                  return { file, key, kind };
                });

                if (filled) {
                  throw new Error(
                    'Upload fill runs once for each admitted batch.'
                  );
                }

                tx.tags.add('history-isolate');
                bind(
                  tx.effects,
                  afterCommit,
                  { ...writer, upload, uploads: prepared },
                  'yield'
                );
                filled = true;
              },
            };
          }
        ),
        /**
         * Retry a failed upload task on the live draft at `key` without
         * re-running batch admission. Reuses the already-uploaded URL when
         * only editor completion failed.
         */
        retry: txLocate(
          ([key], place): [NodeKey] | null => {
            const placed = place.location(key);

            return placed === null ? null : [placed];
          },
          (key: NodeKey): boolean => {
            const writer = writerFor(updateEditor);
            if (!writer) return false;

            const record = records.get(key);
            const task = record?.task;
            if (!task) return false;

            const snapshot = task.state.get();
            if (snapshot.status !== 'failed') return false;

            const draft = tx.nodes.get(key)?.[0];
            if (
              !draft ||
              draftKind(draft) !== task.kind ||
              !tx.nodes.isContent(draft) ||
              hasNonWritableAt(updateEditor, key)
            ) {
              return false;
            }

            const reusableUrl =
              snapshot.failure.code === 'completion-error'
                ? snapshot.failure.url
                : undefined;
            const state = store.get();
            const { file } = task.resource;

            if (reusableUrl === undefined && !state.upload) {
              refuse(tx.effects, afterCommit, {
                code: 'missing-upload',
                files: [file],
                phase: 'configuration',
              });
              return true;
            }
            if (!destination(task.kind)) {
              refuse(tx.effects, afterCommit, {
                code: 'missing-destination',
                files: [file],
                kind: task.kind,
                phase: 'configuration',
              });
              return true;
            }

            bind(
              tx.effects,
              afterCommit,
              {
                ...writer,
                upload: state.upload,
                uploads: [
                  {
                    file,
                    key,
                    kind: task.kind,
                    requireContent: true,
                    ...(reusableUrl === undefined ? {} : { url: reusableUrl }),
                  },
                ],
              },
              'replace'
            );
            return true;
          }
        ),
        /** Validate and insert drafts for `input`, or fill an existing draft slot. */
        submit: txLocate(
          (args, place) => {
            const [, { after, at, before, slot } = {}] = args;
            const liveCaret =
              getActiveEditorTransaction(updateEditor)?.selection();
            const placed = [after, at, before, slot].some(
              (target) => target !== undefined
            );

            if (placed || !liveCaret) {
              return locateAt(1, 'slot', 'at', 'after', 'before')(args, place);
            }

            return place.location(liveCaret) === null ? null : args;
          },
          (
            input: readonly File[] | FileList,
            options: UploadSubmitOptions = {}
          ) => {
            const files = Array.from(input);
            const writer = writerWithWork(updateEditor, files);

            if (!writer) return false;

            const slot = 'slot' in options ? options.slot : undefined;
            const slotKind = slot
              ? draftKind(tx.nodes.get(slot)?.[0])
              : undefined;

            if (
              slot &&
              (!slotKind ||
                hasNonWritableAt(updateEditor, slot) ||
                !canFillPersistedSlot(slot))
            ) {
              return false;
            }

            const explicitKind = 'kind' in options ? options.kind : undefined;
            const reject = (failure: UploadFailure) => {
              refuse(tx.effects, afterCommit, failure);
              return true;
            };
            const refuseDoesNotFit = () =>
              reject({ code: 'does-not-fit', files, phase: 'placement' });
            const constraint: UploadKindConstraint | undefined = slotKind
              ? { indices: [0], kind: slotKind }
              : explicitKind
                ? {
                    indices: files.map((_, index) => index),
                    kind: explicitKind,
                  }
                : undefined;
            const batch = check(files, constraint);
            if ('failure' in batch) return reject(batch.failure);

            const { upload, uploads } = batch;

            const prepared: PreparedUpload[] = [];
            const prepareInserted = (
              insertedUploads: ReadonlyArray<
                Readonly<{ element: Element; file: File; kind: UploadKind }>
              >
            ) =>
              insertedUploads.map(({ element, file, kind }) => {
                const key = tx.key(element);
                if (!key) {
                  throw new Error(
                    'Upload insertion did not retain its node identity.'
                  );
                }

                return { file, key, kind };
              });
            if (slot) {
              prepared.push({ ...uploads[0], key: slot });
              const additional = uploads.slice(1).map((item) => ({
                ...item,
                element: tx.schema.create(type, { kind: item.kind }),
              }));

              if (additional.length > 0) {
                const inserted = placeAfter(
                  tx,
                  slot,
                  additional.map(({ element }) => element)
                );
                if (!inserted) return refuseDoesNotFit();
                tx.tags.add('history-isolate');
                prepared.push(...prepareInserted(additional));
              }
            } else {
              const elements = uploads.map((item) => ({
                ...item,
                element: tx.schema.create(type, { kind: item.kind }),
              }));
              const nodes = elements.map(({ element }) => element);
              const { kind: _kind, slot: _slot, ...insertOptions } = options;
              let inserted: readonly NodeKey[] | undefined;

              if (
                insertOptions.at !== undefined ||
                insertOptions.before !== undefined
              ) {
                inserted = tx.blocks.insert(nodes, insertOptions);
              } else {
                const after = insertOptions.after ?? getCaretAnchor(editor, tx);
                const anchor = tx.nodes.block({ at: after });
                // A submit at the selection fills an empty block, as paste does.
                const replaceEmpty =
                  insertOptions.replaceEmpty ??
                  insertOptions.after === undefined;

                inserted = tx.blocks.insert(nodes, {
                  ...insertOptions,
                  after,
                  replaceEmpty:
                    replaceEmpty &&
                    (!anchor ||
                      isReplaceableEmptyBlock(updateEditor, tx, anchor)),
                });
              }
              if (!inserted) return refuseDoesNotFit();
              tx.tags.add('history-isolate');
              prepared.push(...prepareInserted(elements));
            }

            bind(
              tx.effects,
              afterCommit,
              { ...writer, upload, uploads: prepared },
              slot ? 'replace' : 'yield'
            );
            return true;
          }
        ),
      }),
    };
  })
  .extend(() => ({
    commands: ({ around }) => [
      around(domCommands.insertData, ({ input, next, state }) => {
        const files = pastedUploadFiles(input);

        if (files.length === 0) return next();

        let handled = false;
        const transaction = state.transaction((tx) => {
          handled = tx.upload.submit(files);
        });

        return handled ? transaction : next();
      }),
    ],
  }))
  .extend(({ schema: { type } }) => {
    const holdsDraft = (node: Node): boolean =>
      ElementApi.isElement(node) &&
      (node.type === type || node.children.some(holdsDraft));

    return {
      contributions: [
        transferVeto.of(
          ({ from, intent, payload }, view) =>
            intent === 'move' &&
            payload.kind === 'nodes' &&
            from.read.view.root() !== view.read.view.root() &&
            payload.nodes.some(holdsDraft)
        ),
      ],
    };
  });

/** Persisted upload draft element inferred from `BaseUploadPlugin`. */
export type UploadElement = ElementOf<typeof BaseUploadPlugin>;
