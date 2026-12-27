import {
  type WorkspaceDocumentCacheLike,
  type WorkspaceDocumentListQueryData,
  type WorkspaceDocumentListSourceDescriptor,
  type WorkspaceDocumentQueryData,
  type WorkspaceDocumentQueryKeys,
  type WorkspaceDocumentRecordLike,
  type WorkspaceDocumentUpdateInput,
  mergeDefinedFields,
} from './document-cache';
import {
  type CachedDocumentListSource,
  type CachedDocumentQueryEntry,
  findCachedDocumentSummary,
} from './document-mutations';
import type {
  WorkspaceDocumentHeaderAdapter,
  WorkspaceDocumentStoreHooks,
} from './document-store-types';

type ListKey = 'documents' | 'hits' | 'templates';

export const collectDefinedKeys = (
  ...keys: ReadonlyArray<readonly unknown[] | undefined>
): Array<readonly unknown[]> =>
  keys.filter((key): key is readonly unknown[] => key !== undefined);

export const invalidateDocumentKeys = <
  TClient extends WorkspaceDocumentCacheLike,
>(
  client: TClient,
  keys: ReadonlyArray<readonly unknown[]>
) => {
  for (const queryKey of keys) {
    void client.invalidateQueries({ queryKey });
  }
};

export const buildDefaultDocumentListSources = <
  TSummary extends Record<string, unknown>,
>(
  queryKeys: WorkspaceDocumentQueryKeys
): Array<WorkspaceDocumentListSourceDescriptor<TSummary>> => {
  type Source = WorkspaceDocumentListSourceDescriptor<TSummary>;
  type CachedList = Partial<Record<ListKey, ReturnType<Source['readItems']>>>;
  const sources: Source[] = [];
  const add = (
    queryKey: readonly unknown[] | undefined,
    key: ListKey = 'documents',
    defaults?: { isFavorite: true } | { isTemplate: true }
  ) => {
    if (!queryKey) return;
    sources.push({
      defaults: defaults as Partial<TSummary> | undefined,
      queryKey,
      readItems: (data) => (data as CachedList | undefined)?.[key],
    });
  };
  add(queryKeys.documentsKey);
  add(queryKeys.favoritesKey, 'documents', { isFavorite: true });
  add(queryKeys.publishedKey);
  add(queryKeys.templatesKey, 'templates', { isTemplate: true });
  add(queryKeys.searchKey, 'hits');
  return sources;
};

export const resolveSettingPatchLabel = <
  TUpdateInput extends WorkspaceDocumentUpdateInput,
  TSettingKey extends keyof TUpdateInput,
>(
  patch: Partial<Pick<TUpdateInput, TSettingKey>>,
  {
    labelForSettingPatch,
    settingDefaultLabel,
    settingKeys,
    settingLabels,
  }: Readonly<{
    labelForSettingPatch?: (
      patch: Partial<Pick<TUpdateInput, TSettingKey>>
    ) => string;
    settingDefaultLabel?: string;
    settingKeys: readonly TSettingKey[];
    settingLabels?: Partial<
      Record<TSettingKey, string | readonly [string, string]>
    >;
  }>
): string | undefined => {
  if (labelForSettingPatch) return labelForSettingPatch(patch);
  if (!settingLabels) return settingDefaultLabel;
  for (const key of settingKeys) {
    if (patch[key] !== undefined) {
      const entry = settingLabels[key];
      if (entry !== undefined) {
        return typeof entry === 'string'
          ? entry
          : patch[key]
            ? entry[0]
            : entry[1];
      }
    }
  }
  return settingDefaultLabel;
};

export const createDocumentStoreCacheOps = <
  TClient extends WorkspaceDocumentCacheLike,
  TUpdateInput extends WorkspaceDocumentUpdateInput,
  TSummary extends Record<string, unknown>,
  THeaderMeta extends Record<string, unknown>,
  THeaderPatch extends Partial<THeaderMeta>,
  TArchiveResult,
  TRestoreResult,
  TDuplicateResult,
>({
  header,
  hooks,
  queryKeys,
  resolvedListSources,
  rootDocumentsKey,
  summaryKeys,
}: Readonly<{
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
  queryKeys: WorkspaceDocumentQueryKeys;
  resolvedListSources: ReadonlyArray<
    WorkspaceDocumentListSourceDescriptor<TSummary>
  >;
  rootDocumentsKey: readonly unknown[];
  summaryKeys: ReadonlyArray<keyof TSummary>;
}>) => {
  const applyPatch = (client: TClient, input: TUpdateInput) => {
    const docKey = queryKeys.document(input.id);
    const parentDocumentId =
      client.getQueryData<WorkspaceDocumentQueryData>(docKey)?.document
        ?.parentDocumentId;

    const patchList = (listKey: readonly unknown[]) =>
      client.setQueryData<
        WorkspaceDocumentListQueryData<WorkspaceDocumentRecordLike>
      >(listKey, (old) =>
        old
          ? {
              ...old,
              documents: old.documents.map((doc) =>
                doc.id === input.id
                  ? mergeDefinedFields(input, doc, { omitNull: true })
                  : doc
              ),
            }
          : old
      );

    client.setQueryData<WorkspaceDocumentQueryData>(docKey, (old) =>
      old?.document
        ? {
            ...old,
            document: {
              ...mergeDefinedFields(input, old.document, { omitNull: true }),
            },
          }
        : old
    );

    patchList(rootDocumentsKey);
    if (parentDocumentId) {
      patchList(queryKeys.documents(parentDocumentId));
    }

    hooks?.onAfterPatch?.(client, input, parentDocumentId);
  };

  const invalidateUpdate = (client: TClient, input: TUpdateInput) => {
    const keys = collectDefinedKeys(queryKeys.searchKey);

    if (header?.hasFields(input)) {
      keys.push(queryKeys.document(input.id));
      if (queryKeys.versions) keys.push(queryKeys.versions(input.id));
    }
    const renamed = input.title !== undefined || input.icon !== undefined;
    const favoriteChanged = renamed || input.isFavorite !== undefined;
    if (queryKeys.favoritesKey && favoriteChanged) {
      keys.push(queryKeys.favoritesKey);
    }
    if (
      queryKeys.publishedKey &&
      (favoriteChanged || input.isPublished !== undefined)
    ) {
      keys.push(queryKeys.publishedKey);
    }
    if (renamed || input.coverImage !== undefined) {
      keys.push(
        ...collectDefinedKeys(
          queryKeys.backlinksKey,
          queryKeys.documentsKey,
          queryKeys.templatesKey
        )
      );
    }
    if (input.isTemplate !== undefined && queryKeys.templatesKey) {
      keys.push(queryKeys.templatesKey);
    }
    if (input.isFavorite !== undefined) {
      keys.push(queryKeys.documentsKey);
    }

    invalidateDocumentKeys(client, keys);

    const parentDocumentId = client.getQueryData<WorkspaceDocumentQueryData>(
      queryKeys.document(input.id)
    )?.document?.parentDocumentId;
    hooks?.onAfterInvalidateUpdate?.(client, input, parentDocumentId);
  };

  const invalidateOnError = (client: TClient, documentId: string) => {
    invalidateDocumentKeys(client, [
      queryKeys.document(documentId),
      queryKeys.documentsKey,
      ...collectDefinedKeys(queryKeys.favoritesKey, queryKeys.publishedKey),
      ...(queryKeys.errorExtraKeys ?? []),
    ]);
  };

  const invalidateArchive = (client: TClient, documentId?: string) => {
    invalidateDocumentKeys(client, [
      queryKeys.documentsKey,
      ...collectDefinedKeys(
        queryKeys.backlinksKey,
        queryKeys.favoritesKey,
        queryKeys.publishedKey,
        queryKeys.searchKey,
        queryKeys.templatesKey,
        queryKeys.trashKey,
        documentId ? queryKeys.document(documentId) : undefined
      ),
    ]);
  };

  const findCachedSummary = (
    client: TClient,
    documentId: string
  ): Partial<TSummary> | null => {
    const sources: Array<CachedDocumentListSource<TSummary>> =
      resolvedListSources.map((source) => {
        const entries: CachedDocumentQueryEntry[] = client
          .getQueryCache()
          .findAll({ queryKey: source.queryKey })
          .map((query) => ({
            data: query.state.data,
            isInvalidated: query.state.isInvalidated,
            updatedAt: query.state.dataUpdatedAt,
          }));

        return {
          ...(source.defaults ? { defaults: source.defaults } : {}),
          entries,
          readItems: source.readItems,
        };
      });

    return findCachedDocumentSummary<TSummary>(
      documentId,
      sources,
      summaryKeys
    );
  };

  const applyLocalSaveCache = (
    client: TClient,
    documentId: string,
    snapshot: Readonly<{ contentRich: unknown }>,
    saved: Readonly<{ revision: number; updatedAt: Date }>
  ) => {
    client.setQueryData<WorkspaceDocumentQueryData>(
      queryKeys.document(documentId),
      (old) =>
        old?.document
          ? {
              ...old,
              document: {
                ...old.document,
                contentRich: snapshot.contentRich,
                revision: saved.revision,
                updatedAt: saved.updatedAt,
              },
            }
          : old
    );
    invalidateDocumentKeys(
      client,
      collectDefinedKeys(queryKeys.backlinksKey, queryKeys.searchKey)
    );
  };

  return {
    applyLocalSaveCache,
    applyPatch,
    findCachedSummary,
    invalidateArchive,
    invalidateOnError,
    invalidateUpdate,
  };
};
