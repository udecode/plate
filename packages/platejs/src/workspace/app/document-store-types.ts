import type {
  WorkspaceDocumentCacheLike,
  WorkspaceDocumentListSourceDescriptor,
  WorkspaceDocumentQueryKeys,
  WorkspaceDocumentUpdateInput,
} from './document-cache';
import type {
  DocumentReplayErrorKind,
  DocumentReplayResult,
  WorkspaceDocumentHistoryAction,
  WorkspaceDocumentMoveResult,
} from './document-mutations';
import type { ActiveTitleFlushSlot } from './document-title-burst';

export type DocumentPosition = { id: string; parentDocumentId?: string | null };
export type DocumentMoveInput = DocumentPosition & { index?: number };

/** Optional header metadata normalization, diffing, and coalesced write wiring. */
export type WorkspaceDocumentHeaderAdapter<
  TUpdateInput extends WorkspaceDocumentUpdateInput,
  THeaderMeta extends Record<string, unknown>,
  THeaderPatch extends Partial<THeaderMeta>,
> = Readonly<{
  diff: (
    before: THeaderMeta,
    after: THeaderMeta
  ) => Readonly<{ after: THeaderPatch; before: THeaderPatch }> | null;
  hasFields: (input: Record<string, unknown>) => boolean;
  hasPendingWrites?: (id: string) => boolean;
  normalize: (input?: Record<string, unknown> | null) => THeaderMeta;
  normalizePatch?: (input: TUpdateInput) => Partial<TUpdateInput>;
  recordEditorStep?: (
    documentId: string,
    before: THeaderMeta,
    after: THeaderMeta
  ) => boolean;
  scheduleWrite?: (
    documentId: string,
    patch: TUpdateInput,
    send: (payload: TUpdateInput) => Promise<unknown>
  ) => Promise<unknown>;
  toUpdateInput?: (documentId: string, patch: THeaderPatch) => TUpdateInput;
}>;

/** Configurable labels and error copy for `createWorkspaceDocumentStore`. */
export type WorkspaceDocumentStoreMessages = Readonly<{
  archiveError?: string;
  archiveLabel?: string;
  createLabel?: string;
  duplicateLabel?: string;
  fieldPatchError?: string;
  headerPatchError?: string;
  moveError?: string;
  moveFailedToast?: string;
  moveLabel?: string;
  offlineMessage?: string;
  renameLabel?: string;
  restoreError?: string;
  restoreLabel?: string;
  updateHeaderLabel?: string;
}>;

/** Transport callbacks connecting `createWorkspaceDocumentStore` to cloud or guest backends. */
export type WorkspaceDocumentStoreTransport<
  TClient extends WorkspaceDocumentCacheLike,
  TUpdateInput extends WorkspaceDocumentUpdateInput,
  TArchiveResult,
  TRestoreResult,
  TDuplicateResult extends DocumentPosition,
  TMoveInput extends DocumentMoveInput,
> = Readonly<{
  archive: (client: TClient, documentId: string) => Promise<TArchiveResult>;
  duplicate: (client: TClient, documentId: string) => Promise<TDuplicateResult>;
  move: (
    client: TClient,
    input: TMoveInput
  ) => Promise<WorkspaceDocumentMoveResult | null | undefined>;
  restore: (client: TClient, documentId: string) => Promise<TRestoreResult>;
  update: (client: TClient, data: TUpdateInput) => Promise<unknown>;
}>;

/** Optional extension hooks for app-specific cache synchronization (such as linked databases). */
export type WorkspaceDocumentStoreHooks<
  TClient extends WorkspaceDocumentCacheLike,
  TUpdateInput extends WorkspaceDocumentUpdateInput,
  TArchiveResult,
  TRestoreResult,
  TDuplicateResult,
> = Readonly<{
  onAfterArchive?: (
    client: TClient,
    result: TArchiveResult,
    documentId: string
  ) => void;
  onAfterDuplicate?: (client: TClient, created: TDuplicateResult) => void;
  onAfterInvalidateUpdate?: (
    client: TClient,
    input: TUpdateInput,
    parentDocumentId: string | null | undefined
  ) => void;
  onAfterPatch?: (
    client: TClient,
    input: TUpdateInput,
    parentDocumentId: string | null | undefined
  ) => void;
  onAfterRestore?: (
    client: TClient,
    result: TRestoreResult,
    documentId: string
  ) => void;
}>;

/** Options configuring `createWorkspaceDocumentStore`. */
export type WorkspaceDocumentStoreOptions<
  TClient extends WorkspaceDocumentCacheLike,
  TUpdateInput extends WorkspaceDocumentUpdateInput,
  TSummary extends Record<string, unknown>,
  TSettingKey extends keyof TUpdateInput,
  THeaderMeta extends Record<string, unknown>,
  THeaderPatch extends Partial<THeaderMeta>,
  TArchiveResult,
  TRestoreResult,
  TDuplicateResult extends DocumentPosition,
  TMoveInput extends DocumentMoveInput,
> = Readonly<{
  header?: WorkspaceDocumentHeaderAdapter<
    TUpdateInput,
    THeaderMeta,
    THeaderPatch
  >;
  hooks?: WorkspaceDocumentStoreHooks<
    TClient,
    TUpdateInput,
    TArchiveResult,
    TRestoreResult,
    TDuplicateResult
  >;
  isGuestClient?: (client: TClient) => boolean;
  isNotFoundError?: (error: unknown) => boolean;
  isOnline?: () => boolean;
  labelForSettingPatch?: (
    patch: Partial<Pick<TUpdateInput, TSettingKey>>
  ) => string;
  listSources?: ReadonlyArray<WorkspaceDocumentListSourceDescriptor<TSummary>>;
  messages?: WorkspaceDocumentStoreMessages;
  notifyError?: (message: string) => void;
  queryKeys: WorkspaceDocumentQueryKeys;
  readCachedSettingFallback?: (
    summary: Partial<TSummary> | null,
    key: TSettingKey
  ) => TUpdateInput[TSettingKey] | undefined;
  recordHistory: (action: WorkspaceDocumentHistoryAction) => string;
  settingDefaultLabel?: string;
  settingKeys?: readonly TSettingKey[];
  settingLabels?: Partial<
    Record<TSettingKey, string | readonly [string, string]>
  >;
  summaryKeys?: ReadonlyArray<keyof TSummary>;
  transport: WorkspaceDocumentStoreTransport<
    TClient,
    TUpdateInput,
    TArchiveResult,
    TRestoreResult,
    TDuplicateResult,
    TMoveInput
  >;
  waitForCreation?: (client: TClient, documentId: string) => Promise<void>;
  whileSettled?: <T>(documentId: string, task: () => Promise<T>) => Promise<T>;
}>;

/** Optimistic rollback context returned by `archiveMutationOptions(client).onMutate`. */
export type WorkspaceArchiveMutationContext = Readonly<{
  id: string;
  previousDocument: unknown;
  previousDocuments: unknown;
}>;

/** Optimistic history context returned by `updateMutationOptions(client).onMutate`. */
export type WorkspaceUpdateMutationContext = Readonly<{
  pendingHistoryActions: readonly WorkspaceDocumentHistoryAction[];
}>;

/** Transactional optimistic document collection store returned by `createWorkspaceDocumentStore`. */
export type WorkspaceDocumentStore<
  TClient extends WorkspaceDocumentCacheLike,
  TUpdateInput extends WorkspaceDocumentUpdateInput,
  TSummary extends Record<string, unknown>,
  THeaderPatch extends Record<string, unknown>,
  TArchiveResult,
  TDuplicateResult extends DocumentPosition,
  TMoveInput extends DocumentMoveInput,
> = Readonly<{
  activeTitleFlushSlot: ActiveTitleFlushSlot;
  applyLocalSaveCache: (
    client: TClient,
    documentId: string,
    snapshot: Readonly<{ contentRich: unknown }>,
    saved: Readonly<{ revision: number; updatedAt: Date }>
  ) => void;
  applyPatch: (client: TClient, input: TUpdateInput) => void;
  archiveMutationOptions: (client: TClient) => Readonly<{
    mutationFn: (data: {
      id: string;
    }) => Promise<TArchiveResult & { actionId: string }>;
    onError: (
      error: unknown,
      variables: { id: string },
      context: WorkspaceArchiveMutationContext | undefined
    ) => void;
    onMutate: (input: {
      id: string;
    }) => Promise<WorkspaceArchiveMutationContext>;
    onSuccess: (
      result: TArchiveResult & { actionId: string },
      input: { id: string }
    ) => void;
  }>;
  classifyReplayError: (error: unknown) => DocumentReplayErrorKind;
  createFallbackHeaderAction: (
    client: TClient,
    documentId: string,
    label: string,
    before: THeaderPatch,
    after: THeaderPatch
  ) => WorkspaceDocumentHistoryAction;
  duplicateMutationOptions: (client: TClient) => Readonly<{
    mutationFn: (input: { id: string }) => Promise<TDuplicateResult>;
    onSuccess: (created: TDuplicateResult) => void;
  }>;
  enqueueWrite: <T>(id: string, task: () => Promise<T>) => Promise<T>;
  executeMove: (
    client: TClient,
    moveTransport: (
      data: TMoveInput
    ) => Promise<WorkspaceDocumentMoveResult | null | undefined>,
    input: {
      from?: string | null;
      id: string;
      index?: number;
      parentDocumentId?: string | null;
    }
  ) => Promise<boolean>;
  findCachedSummary: (
    client: TClient,
    documentId: string
  ) => Partial<TSummary> | null;
  flushPendingTitle: (documentId: string) => void;
  hasPendingWrite: (id: string) => boolean;
  invalidateArchive: (client: TClient, documentId?: string) => void;
  invalidateKeys: (
    client: TClient,
    keys: ReadonlyArray<readonly unknown[]>
  ) => void;
  invalidateOnError: (client: TClient, documentId: string) => void;
  invalidateUpdate: (client: TClient, input: TUpdateInput) => void;
  moveTransport: (
    client: TClient,
    data: TMoveInput
  ) => Promise<WorkspaceDocumentMoveResult | null | undefined>;
  recordArchiveHistory: (client: TClient, documentId: string) => string;
  recordCreateHistory: (
    client: TClient,
    documentId: string,
    label?: string
  ) => string;
  recordRestoreHistory: (client: TClient, documentId: string) => string;
  replayArchive: (
    client: TClient,
    documentId: string
  ) => Promise<DocumentReplayResult>;
  replayFieldPatch: (
    client: TClient,
    input: TUpdateInput
  ) => Promise<DocumentReplayResult>;
  replayHeaderPatch: (
    client: TClient,
    documentId: string,
    patch: THeaderPatch
  ) => Promise<DocumentReplayResult>;
  replayRestore: (
    client: TClient,
    documentId: string
  ) => Promise<DocumentReplayResult>;
  runReplay: (
    options: Readonly<{
      allowOffline?: boolean;
      errorMessage?: string;
      onError?: () => unknown;
      run: () => Promise<void>;
    }>
  ) => Promise<DocumentReplayResult>;
  updateMutationOptions: (client: TClient) => Readonly<{
    mutationFn: (rawInput: TUpdateInput) => Promise<unknown>;
    onError: (error: unknown, input: TUpdateInput) => void;
    onMutate: (rawInput: TUpdateInput) => WorkspaceUpdateMutationContext;
    onSettled: (data: unknown, error: unknown, rawInput: TUpdateInput) => void;
    onSuccess: (
      data: unknown,
      variables: TUpdateInput,
      context: WorkspaceUpdateMutationContext | undefined
    ) => void;
  }>;
  updateTransport: (client: TClient, data: TUpdateInput) => Promise<unknown>;
}>;
