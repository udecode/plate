import { createKeyedWriteQueue } from '../local-store';
import {
  type WorkspaceDocumentCacheLike,
  type WorkspaceDocumentUpdateInput,
  createCoalescingWriteQueue,
  headerPatchMergeKey,
} from './document-cache';
import {
  type DocumentReplayErrorKind,
  type DocumentReplayResult,
  type WorkspaceDocumentHistoryAction,
  classifyDocumentReplayError,
  runDocumentReplay,
} from './document-mutations';
import {
  buildDefaultDocumentListSources,
  createDocumentStoreCacheOps,
  invalidateDocumentKeys,
} from './document-store-cache';
import { createDocumentStoreMutationBuilders } from './document-store-mutations';
import type {
  DocumentMoveInput,
  DocumentPosition,
  WorkspaceDocumentStore,
  WorkspaceDocumentStoreOptions,
} from './document-store-types';
import type { ActiveTitleFlushSlot } from './document-title-burst';

export type {
  WorkspaceArchiveMutationContext,
  WorkspaceDocumentHeaderAdapter,
  WorkspaceDocumentStore,
  WorkspaceDocumentStoreHooks,
  WorkspaceDocumentStoreMessages,
  WorkspaceDocumentStoreOptions,
  WorkspaceDocumentStoreTransport,
  WorkspaceUpdateMutationContext,
} from './document-store-types';

/**
 * Creates a transactional optimistic document collection store that unifies
 * cache patching, rollback, coalesced header writes, serialized per-document
 * transport queues, field-aware invalidation, and undo/redo history replays.
 */
export const createWorkspaceDocumentStore = <
  TClient extends WorkspaceDocumentCacheLike = WorkspaceDocumentCacheLike,
  TUpdateInput extends WorkspaceDocumentUpdateInput =
    WorkspaceDocumentUpdateInput,
  TSummary extends Record<string, unknown> = Record<string, unknown>,
  TSettingKey extends keyof TUpdateInput = never,
  THeaderMeta extends Record<string, unknown> = Record<string, unknown>,
  THeaderPatch extends Partial<THeaderMeta> = Partial<THeaderMeta>,
  TArchiveResult = Record<string, unknown>,
  TRestoreResult = Record<string, unknown>,
  TDuplicateResult extends DocumentPosition = DocumentPosition,
  TMoveInput extends DocumentMoveInput = DocumentMoveInput,
>({
  header,
  hooks,
  isGuestClient,
  isNotFoundError,
  isOnline,
  labelForSettingPatch,
  listSources,
  messages = {},
  notifyError,
  queryKeys,
  readCachedSettingFallback,
  recordHistory,
  settingDefaultLabel,
  settingKeys = [],
  settingLabels,
  summaryKeys = [],
  transport,
  waitForCreation,
  whileSettled,
}: WorkspaceDocumentStoreOptions<
  TClient,
  TUpdateInput,
  TSummary,
  TSettingKey,
  THeaderMeta,
  THeaderPatch,
  TArchiveResult,
  TRestoreResult,
  TDuplicateResult,
  TMoveInput
>): WorkspaceDocumentStore<
  TClient,
  TUpdateInput,
  TSummary,
  THeaderPatch,
  TArchiveResult,
  TDuplicateResult,
  TMoveInput
> => {
  const writeQueue = createKeyedWriteQueue();
  const fallbackHeaderQueue = createCoalescingWriteQueue();
  const activeTitleFlushSlot: ActiveTitleFlushSlot = { current: null };
  const rootDocumentsKey = queryKeys.documents(null);
  const resolvedListSources =
    listSources ?? buildDefaultDocumentListSources<TSummary>(queryKeys);

  const {
    applyLocalSaveCache,
    applyPatch,
    findCachedSummary,
    invalidateArchive,
    invalidateOnError,
    invalidateUpdate,
  } = createDocumentStoreCacheOps({
    header,
    hooks,
    queryKeys,
    resolvedListSources,
    rootDocumentsKey,
    summaryKeys,
  });

  const scheduleHeader = (
    documentId: string,
    patch: TUpdateInput,
    send: (payload: TUpdateInput) => Promise<unknown>
  ) =>
    header?.scheduleWrite
      ? header.scheduleWrite(documentId, patch, send)
      : fallbackHeaderQueue.schedule(documentId, patch, send);

  const hasPendingHeader = (documentId: string) =>
    header?.hasPendingWrites
      ? header.hasPendingWrites(documentId)
      : fallbackHeaderQueue.hasPending(documentId);

  const normalizeInput = (input: TUpdateInput): TUpdateInput =>
    header?.hasFields(input) && header.normalizePatch
      ? { ...input, ...header.normalizePatch(input) }
      : input;

  const waitPendingIfCloud = async (client: TClient, documentId: string) => {
    if (isGuestClient?.(client)) return;
    await waitForCreation?.(client, documentId);
  };

  const updateTransport = async (client: TClient, data: TUpdateInput) => {
    await waitPendingIfCloud(client, data.id);
    return transport.update(client, data);
  };

  const moveTransport = async (client: TClient, data: TMoveInput) => {
    await waitPendingIfCloud(client, data.id);
    if (data.parentDocumentId) {
      await waitPendingIfCloud(client, data.parentDocumentId);
    }
    return transport.move(client, data);
  };

  const flushPendingTitle = (documentId: string) => {
    if (activeTitleFlushSlot.current?.documentId === documentId) {
      activeTitleFlushSlot.current.flush();
    }
  };

  const classifyReplayError = (error: unknown): DocumentReplayErrorKind =>
    classifyDocumentReplayError(error, isNotFoundError);

  const runReplay = (
    options: Readonly<{
      allowOffline?: boolean;
      errorMessage?: string;
      onError?: () => unknown;
      run: () => Promise<void>;
    }>
  ): Promise<DocumentReplayResult> =>
    runDocumentReplay({
      ...options,
      classifyError: classifyReplayError,
      isOnline,
      notifyError,
      offlineMessage: messages.offlineMessage,
    });

  const replayFieldPatch = (
    client: TClient,
    input: TUpdateInput
  ): Promise<DocumentReplayResult> => {
    const normalized = normalizeInput(input);

    return runReplay({
      allowOffline: isGuestClient?.(client) ?? false,
      errorMessage: messages.fieldPatchError,
      onError: () => invalidateOnError(client, normalized.id),
      run: async () => {
        await client.cancelQueries({
          queryKey: queryKeys.document(normalized.id),
        });
        applyPatch(client, normalized);
        await writeQueue.enqueue(normalized.id, () =>
          updateTransport(client, normalized)
        );
        invalidateUpdate(client, normalized);
      },
    });
  };

  const replayHeaderPatch = (
    client: TClient,
    documentId: string,
    patch: THeaderPatch
  ): Promise<DocumentReplayResult> => {
    const rawUpdate = header?.toUpdateInput
      ? header.toUpdateInput(documentId, patch)
      : ({ ...patch, id: documentId } as unknown as TUpdateInput);
    const normalized = normalizeInput(rawUpdate);

    return runReplay({
      allowOffline: isGuestClient?.(client) ?? false,
      errorMessage: messages.headerPatchError,
      onError: () => invalidateOnError(client, documentId),
      run: async () => {
        void client.cancelQueries({ queryKey: queryKeys.document(documentId) });
        applyPatch(client, normalized);
        await scheduleHeader(documentId, normalized, (payload) =>
          updateTransport(client, payload)
        );
        invalidateUpdate(client, normalized);
      },
    });
  };

  const createFallbackHeaderAction = (
    client: TClient,
    documentId: string,
    label: string,
    before: THeaderPatch,
    after: THeaderPatch
  ): WorkspaceDocumentHistoryAction => {
    const mergeKey = headerPatchMergeKey(documentId, after);

    return {
      label,
      ...(mergeKey ? { mergeKey } : {}),
      redo: () => replayHeaderPatch(client, documentId, after),
      scopeKey: documentId,
      undo: () => replayHeaderPatch(client, documentId, before),
    };
  };

  const writeArchiveState = <TResult>(
    client: TClient,
    documentId: string,
    send: () => Promise<TResult>
  ) =>
    writeQueue.enqueue(documentId, async () => {
      await waitPendingIfCloud(client, documentId);
      return send();
    });

  const replayArchiveState = (
    client: TClient,
    documentId: string,
    action: 'archive' | 'restore'
  ): Promise<DocumentReplayResult> =>
    runReplay({
      allowOffline: isGuestClient?.(client) ?? false,
      errorMessage:
        action === 'archive' ? messages.archiveError : messages.restoreError,
      onError: () => invalidateArchive(client, documentId),
      run: async () => {
        if (action === 'archive') {
          const result = await writeArchiveState(client, documentId, () =>
            transport.archive(client, documentId)
          );
          hooks?.onAfterArchive?.(client, result, documentId);
        } else {
          const result = await writeArchiveState(client, documentId, () =>
            transport.restore(client, documentId)
          );
          hooks?.onAfterRestore?.(client, result, documentId);
        }
        invalidateArchive(client, documentId);
      },
    });

  const replayArchive = (client: TClient, id: string) =>
    replayArchiveState(client, id, 'archive');
  const replayRestore = (client: TClient, id: string) =>
    replayArchiveState(client, id, 'restore');

  const recordLifecycleHistory = (
    client: TClient,
    documentId: string,
    direction: 'archive' | 'restore',
    label?: string
  ): string =>
    recordHistory({
      ...(label ? { label } : {}),
      redo: () =>
        direction === 'archive'
          ? replayArchive(client, documentId)
          : replayRestore(client, documentId),
      scopeKey: documentId,
      undo: () =>
        direction === 'archive'
          ? replayRestore(client, documentId)
          : replayArchive(client, documentId),
    });

  const recordCreateHistory = (
    client: TClient,
    documentId: string,
    label = messages.createLabel
  ) => recordLifecycleHistory(client, documentId, 'restore', label);

  const recordRestoreHistory = (client: TClient, documentId: string) =>
    recordLifecycleHistory(
      client,
      documentId,
      'restore',
      messages.restoreLabel
    );

  const recordArchiveHistory = (client: TClient, documentId: string) =>
    recordLifecycleHistory(
      client,
      documentId,
      'archive',
      messages.archiveLabel
    );

  const {
    archiveMutationOptions,
    duplicateMutationOptions,
    executeMove,
    updateMutationOptions,
  } = createDocumentStoreMutationBuilders({
    applyPatch,
    createFallbackHeaderAction,
    enqueueWrite: writeQueue.enqueue,
    findCachedSummary,
    flushPendingTitle,
    hasPendingHeader,
    header,
    hooks,
    invalidateArchive,
    invalidateOnError,
    invalidateUpdate,
    isGuestClient,
    labelForSettingPatch,
    messages,
    normalizeInput,
    notifyError,
    queryKeys,
    readCachedSettingFallback,
    recordArchiveHistory,
    recordCreateHistory,
    recordHistory,
    replayFieldPatch,
    rootDocumentsKey,
    runReplay,
    scheduleHeader,
    settingDefaultLabel,
    settingKeys,
    settingLabels,
    transport,
    updateTransport,
    waitPendingIfCloud,
    whileSettled,
    writeArchiveState,
  });

  return {
    activeTitleFlushSlot,
    applyLocalSaveCache,
    applyPatch,
    archiveMutationOptions,
    classifyReplayError,
    createFallbackHeaderAction,
    duplicateMutationOptions,
    enqueueWrite: writeQueue.enqueue,
    executeMove,
    findCachedSummary,
    flushPendingTitle,
    hasPendingWrite: writeQueue.hasPending,
    invalidateArchive,
    invalidateKeys: invalidateDocumentKeys,
    invalidateOnError,
    invalidateUpdate,
    moveTransport,
    recordArchiveHistory,
    recordCreateHistory,
    recordRestoreHistory,
    replayArchive,
    replayFieldPatch,
    replayHeaderPatch,
    replayRestore,
    runReplay,
    updateMutationOptions,
    updateTransport,
  };
};
