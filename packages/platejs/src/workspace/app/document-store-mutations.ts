import type {
  WorkspaceDocumentCacheLike,
  WorkspaceDocumentListQueryData,
  WorkspaceDocumentQueryData,
  WorkspaceDocumentUpdateInput,
} from './document-cache';
import {
  type WorkspaceDocumentHistoryAction,
  type WorkspaceDocumentMoveResult,
  diffDocumentFields,
  executeWorkspaceDocumentMove,
} from './document-mutations';
import {
  collectDefinedKeys,
  invalidateDocumentKeys,
  resolveSettingPatchLabel,
} from './document-store-cache';
import type {
  DocumentMoveInput,
  DocumentPosition,
  WorkspaceArchiveMutationContext,
  WorkspaceDocumentStore,
  WorkspaceDocumentStoreMessages,
  WorkspaceDocumentStoreOptions,
  WorkspaceUpdateMutationContext,
} from './document-store-types';

type StoreMutationBuilderDeps<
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
> = Pick<
  WorkspaceDocumentStoreOptions<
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
  >,
  | 'header'
  | 'hooks'
  | 'isGuestClient'
  | 'labelForSettingPatch'
  | 'notifyError'
  | 'queryKeys'
  | 'readCachedSettingFallback'
  | 'recordHistory'
  | 'settingDefaultLabel'
  | 'settingLabels'
  | 'transport'
  | 'whileSettled'
> &
  Pick<
    WorkspaceDocumentStore<
      TClient,
      TUpdateInput,
      TSummary,
      THeaderPatch,
      TArchiveResult,
      TDuplicateResult,
      TMoveInput
    >,
    | 'applyPatch'
    | 'createFallbackHeaderAction'
    | 'enqueueWrite'
    | 'findCachedSummary'
    | 'flushPendingTitle'
    | 'invalidateArchive'
    | 'invalidateOnError'
    | 'invalidateUpdate'
    | 'recordArchiveHistory'
    | 'recordCreateHistory'
    | 'replayFieldPatch'
    | 'runReplay'
    | 'updateTransport'
  > &
  Readonly<{
    hasPendingHeader: (documentId: string) => boolean;
    messages: WorkspaceDocumentStoreMessages;
    normalizeInput: (input: TUpdateInput) => TUpdateInput;
    rootDocumentsKey: readonly unknown[];
    scheduleHeader: (
      documentId: string,
      patch: TUpdateInput,
      send: (payload: TUpdateInput) => Promise<unknown>
    ) => Promise<unknown>;
    settingKeys: readonly TSettingKey[];
    waitPendingIfCloud: (client: TClient, documentId: string) => Promise<void>;
    writeArchiveState: <TResult>(
      client: TClient,
      documentId: string,
      send: () => Promise<TResult>
    ) => Promise<TResult>;
  }>;

export const createDocumentStoreMutationBuilders = <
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
>({
  applyPatch,
  createFallbackHeaderAction,
  enqueueWrite,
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
}: StoreMutationBuilderDeps<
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
>) => {
  const updateMutationOptions = (client: TClient) => ({
    mutationFn: (rawInput: TUpdateInput) => {
      const data = normalizeInput(rawInput);

      if (header?.hasFields(data)) {
        return scheduleHeader(data.id, data, (payload) =>
          updateTransport(client, payload)
        );
      }

      return enqueueWrite(data.id, () => updateTransport(client, data));
    },
    onError: (_error: unknown, input: TUpdateInput) => {
      invalidateOnError(client, input.id);
    },
    onMutate: (rawInput: TUpdateInput): WorkspaceUpdateMutationContext => {
      const input = normalizeInput(rawInput);
      const touchesHeader = Boolean(header?.hasFields(input));
      const docKey = queryKeys.document(input.id);

      if (touchesHeader && input.title === undefined) {
        flushPendingTitle(input.id);
      }

      const beforeDoc =
        client.getQueryData<WorkspaceDocumentQueryData>(docKey)?.document;
      const beforeListItem = beforeDoc
        ? null
        : findCachedSummary(client, input.id);
      const beforeHeader =
        touchesHeader && header
          ? header.normalize(beforeDoc ?? beforeListItem)
          : null;

      const {
        after: afterSettings,
        before: beforeSettings,
        hasChanges: hasSettingChanges,
      } = diffDocumentFields<TUpdateInput, TSettingKey>(
        settingKeys,
        (key) =>
          beforeDoc != null
            ? (beforeDoc[key as string] as TUpdateInput[TSettingKey])
            : readCachedSettingFallback?.(beforeListItem, key),
        input
      );

      void client.cancelQueries({ queryKey: queryKeys.documentsKey });
      void client.cancelQueries({ queryKey: docKey });
      applyPatch(client, input);

      const pendingHistoryActions: WorkspaceDocumentHistoryAction[] = [];

      if (touchesHeader && header && beforeHeader) {
        const afterHeader = header.normalize({
          ...beforeHeader,
          ...input,
        });
        const recordedOnEditor =
          header.recordEditorStep?.(input.id, beforeHeader, afterHeader) ??
          false;

        if (!recordedOnEditor) {
          const diff = header.diff(beforeHeader, afterHeader);

          if (diff) {
            const diffKeys = Object.keys(diff.after);
            const label =
              diffKeys.length === 1 && diffKeys[0] === 'title'
                ? (messages.renameLabel ?? '')
                : (messages.updateHeaderLabel ?? '');
            pendingHistoryActions.push(
              createFallbackHeaderAction(
                client,
                input.id,
                label,
                diff.before,
                diff.after
              )
            );
          }
        }
      }

      if (hasSettingChanges) {
        const label = resolveSettingPatchLabel(afterSettings, {
          labelForSettingPatch,
          settingDefaultLabel,
          settingKeys,
          settingLabels,
        });
        pendingHistoryActions.push({
          ...(label ? { label } : {}),
          redo: () =>
            replayFieldPatch(client, {
              ...afterSettings,
              id: input.id,
            } as TUpdateInput),
          scopeKey: input.id,
          undo: () =>
            replayFieldPatch(client, {
              ...beforeSettings,
              id: input.id,
            } as TUpdateInput),
        });
      }

      return { pendingHistoryActions };
    },
    onSettled: (_data: unknown, _error: unknown, rawInput: TUpdateInput) => {
      const input = normalizeInput(rawInput);

      if (header?.hasFields(input) && hasPendingHeader(input.id)) {
        return;
      }

      invalidateUpdate(client, input);
    },
    onSuccess: (
      _data: unknown,
      _variables: TUpdateInput,
      context: WorkspaceUpdateMutationContext | undefined
    ) => {
      for (const action of context?.pendingHistoryActions ?? []) {
        recordHistory(action);
      }
    },
  });

  const archiveMutationOptions = (client: TClient) => ({
    mutationFn: async (data: { id: string }) => {
      const result = await writeArchiveState(client, data.id, () =>
        transport.archive(client, data.id)
      );
      const actionId = recordArchiveHistory(client, data.id);

      return { ...result, actionId };
    },
    onError: (
      _error: unknown,
      _variables: { id: string },
      context: WorkspaceArchiveMutationContext | undefined
    ) => {
      if (context?.previousDocuments) {
        client.setQueryData(rootDocumentsKey, context.previousDocuments);
      }
      if (context?.previousDocument) {
        client.setQueryData(
          queryKeys.document(context.id),
          context.previousDocument
        );
      }
    },
    onMutate: async (input: {
      id: string;
    }): Promise<WorkspaceArchiveMutationContext> => {
      const docKey = queryKeys.document(input.id);

      await Promise.all([
        client.cancelQueries({ queryKey: queryKeys.documentsKey }),
        client.cancelQueries({ queryKey: docKey }),
      ]);

      const previousDocuments = client.getQueryData(rootDocumentsKey);
      const previousDocument = client.getQueryData(docKey);

      client.setQueryData<WorkspaceDocumentListQueryData>(
        rootDocumentsKey,
        (old) =>
          old
            ? {
                ...old,
                documents: old.documents.filter((doc) => doc.id !== input.id),
              }
            : old
      );
      client.setQueryData<WorkspaceDocumentQueryData>(docKey, (old) =>
        old?.document
          ? { ...old, document: { ...old.document, isArchived: true } }
          : old
      );

      return { id: input.id, previousDocument, previousDocuments };
    },
    onSuccess: (
      result: TArchiveResult & { actionId: string },
      input: { id: string }
    ) => {
      hooks?.onAfterArchive?.(client, result, input.id);
      invalidateArchive(client, input.id);
    },
  });

  const duplicateMutationOptions = (client: TClient) => ({
    mutationFn: async ({ id }: { id: string }) => {
      const run = () => transport.duplicate(client, id);
      await waitPendingIfCloud(client, id);
      return whileSettled ? whileSettled(id, run) : run();
    },
    onSuccess: (created: TDuplicateResult) => {
      invalidateDocumentKeys(client, [
        queryKeys.documentsKey,
        ...collectDefinedKeys(
          queryKeys.backlinksKey,
          queryKeys.moveTargetsKey,
          queryKeys.searchKey
        ),
      ]);
      hooks?.onAfterDuplicate?.(client, created);
      recordCreateHistory(client, created.id, messages.duplicateLabel);
    },
  });

  const executeMove = (
    client: TClient,
    customMoveTransport: (
      data: TMoveInput
    ) => Promise<WorkspaceDocumentMoveResult | null | undefined>,
    {
      from,
      ...input
    }: {
      from?: string | null;
      id: string;
      index?: number;
      parentDocumentId?: string | null;
    }
  ): Promise<boolean> => {
    const listKeyFor = (parentId: string | null) =>
      queryKeys.documents(parentId ?? undefined);
    const fromKey = listKeyFor(from ?? null);
    const toKey = listKeyFor(input.parentDocumentId ?? null);

    return executeWorkspaceDocumentMove({
      applyLists: ({ nextFrom, nextTo }) => {
        if (nextFrom) {
          client.setQueryData<WorkspaceDocumentListQueryData>(fromKey, (old) =>
            old ? { ...old, documents: nextFrom } : old
          );
        }
        if (nextTo) {
          client.setQueryData<WorkspaceDocumentListQueryData>(toKey, (old) =>
            old ? { ...old, documents: nextTo } : old
          );
        }
      },
      cancelLists: async () => {
        await Promise.all([
          client.cancelQueries({ queryKey: fromKey }),
          client.cancelQueries({ queryKey: toKey }),
        ]);
      },
      enqueue: enqueueWrite,
      fromParentId: from,
      id: input.id,
      index: input.index,
      invalidateParents: (parentIds) => {
        invalidateDocumentKeys(client, [
          ...parentIds.map(listKeyFor),
          queryKeys.document(input.id),
          ...collectDefinedKeys(queryKeys.moveTargetsKey),
        ]);
      },
      moveLabel: messages.moveLabel,
      moveTransport: (moveInput) =>
        customMoveTransport(moveInput as unknown as TMoveInput),
      onError: (error) => {
        const message =
          (error instanceof Error && error.message) || messages.moveFailedToast;
        if (message) notifyError?.(message);
      },
      readLists: () => {
        const previousFrom =
          client.getQueryData<WorkspaceDocumentListQueryData>(fromKey);
        const previousTo =
          client.getQueryData<WorkspaceDocumentListQueryData>(toKey);

        return {
          fromList: previousFrom?.documents,
          rollback: () => {
            client.setQueryData(fromKey, previousFrom);
            client.setQueryData(toKey, previousTo);
          },
          toList: previousTo?.documents,
        };
      },
      recordHistory: (action) => {
        recordHistory(action);
      },
      runReplay: ({ onError, run }) =>
        runReplay({
          allowOffline: isGuestClient?.(client) ?? false,
          errorMessage: messages.moveError,
          onError,
          run,
        }),
      toParentId: input.parentDocumentId,
    });
  };

  return {
    archiveMutationOptions,
    duplicateMutationOptions,
    executeMove,
    updateMutationOptions,
  };
};
