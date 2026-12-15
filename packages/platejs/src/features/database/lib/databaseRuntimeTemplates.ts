import type { DatabaseEdit } from './BaseDatabasePlugin';
import {
  type DatabaseHistoryActionContext,
  templateHistoryKey,
} from './databaseHistory';
import type { DatabaseRuntimeTemplateTransport } from './databaseRuntime';
import type { RuntimeActionInput } from './databaseRuntimeActions';
import { upsertTemplateInList } from './databaseSnapshotMutations';
import type { DatabaseRowTemplate, DatabaseSnapshot } from './databaseTypes';

export type TemplateActionsContext = {
  databaseId: string;
  enqueue: <T>(
    fn: (signal: AbortSignal) => Promise<T>,
    options?: { includeTrash?: boolean }
  ) => Promise<T>;
  getDb: () => DatabaseSnapshot | null | undefined;
  patch: (update: (database: DatabaseSnapshot) => DatabaseSnapshot) => void;
  recordCreatedRows: (label: string, rowIds: readonly string[]) => void;
  recordDbAction: (input: RuntimeActionInput) => string | null;
  replayPatch: (
    applyLocal: () => void,
    send: (signal: AbortSignal) => Promise<unknown>,
    signal: AbortSignal
  ) => Promise<void>;
  rpc: <T>(
    fn: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal
  ) => Promise<T>;
  runOnline: <T>(fallback: T, fn: () => Promise<T>) => Promise<T>;
  templateTransport: DatabaseRuntimeTemplateTransport;
};

export function createDatabaseTemplateActions(
  ctx: TemplateActionsContext
): Pick<
  DatabaseEdit,
  | 'createRowFromTemplate'
  | 'createTemplate'
  | 'deleteTemplate'
  | 'updateTemplate'
> {
  const {
    databaseId,
    enqueue,
    getDb,
    patch,
    recordCreatedRows,
    recordDbAction,
    replayPatch,
    rpc,
    runOnline,
    templateTransport,
  } = ctx;

  const upsertTemplate = (template: DatabaseRowTemplate) => {
    patch((db) => ({
      ...db,
      templates: upsertTemplateInList(db.templates, template),
    }));
  };

  const dropTemplate = (templateId: string) => {
    patch((db) => ({
      ...db,
      templates: (db.templates ?? []).filter((tpl) => tpl.id !== templateId),
    }));
  };

  const runTemplateRpc = async (
    fn: (signal: AbortSignal) => Promise<{ template: DatabaseRowTemplate }>,
    signal?: AbortSignal
  ) => {
    const { template } = await (signal ? rpc(fn, signal) : enqueue(fn));
    upsertTemplate(template);
    return template;
  };

  const removeTemplateReplay = (templateId: string, signal: AbortSignal) =>
    replayPatch(
      () => dropTemplate(templateId),
      (s) => templateTransport.delete({ databaseId, templateId }, s),
      signal
    );

  const restoreDefaultTemplate = async (
    templateId: string | null,
    signal: AbortSignal,
    actionContext: DatabaseHistoryActionContext
  ) => {
    if (
      !templateId ||
      actionContext.isTimedOut() ||
      signal.aborted ||
      !(getDb()?.templates ?? []).some((tpl) => tpl.id === templateId)
    ) {
      return null;
    }
    return runTemplateRpc(
      (s) =>
        templateTransport.update(
          { databaseId, isDefault: true, templateId },
          s
        ),
      signal
    );
  };

  const templateActionKeys = (
    templateId: string,
    previousDefaultId: string | null
  ) =>
    previousDefaultId && previousDefaultId !== templateId
      ? [
          templateHistoryKey(databaseId, templateId),
          templateHistoryKey(databaseId, previousDefaultId),
        ]
      : [templateHistoryKey(databaseId, templateId)];

  return {
    createRowFromTemplate: (templateId, overrides) =>
      runOnline(null, async () => {
        const { rowId } = await enqueue((s) =>
          templateTransport.createRow(
            { databaseId, templateId, ...overrides },
            s
          )
        );
        recordCreatedRows('Create row from template', [rowId]);
        return rowId;
      }),
    createTemplate: (input) =>
      runOnline(null, async () => {
        const previousDefaultId =
          (getDb()?.templates ?? []).find((tpl) => tpl.isDefault)?.id ?? null;
        const template = await runTemplateRpc((s) =>
          templateTransport.create({ databaseId, ...input }, s)
        );
        const templateId = template.id;
        recordDbAction({
          keys: templateActionKeys(
            templateId,
            template.isDefault ? previousDefaultId : null
          ),
          label: 'Create template',
          redo: async (signal) => {
            await runTemplateRpc(
              (s) =>
                templateTransport.restore(
                  {
                    databaseId,
                    isDefault: template.isDefault === true,
                    templateId,
                  },
                  s
                ),
              signal
            );
          },
          undo: async (signal, actionContext) => {
            await removeTemplateReplay(templateId, signal);
            if (template.isDefault) {
              await restoreDefaultTemplate(
                previousDefaultId,
                signal,
                actionContext
              );
            }
          },
        });
        return template;
      }),
    deleteTemplate: (templateId) =>
      runOnline(false, async () => {
        const deleted =
          (getDb()?.templates ?? []).find((tpl) => tpl.id === templateId) ??
          null;
        dropTemplate(templateId);
        await enqueue((s) =>
          templateTransport.delete({ databaseId, templateId }, s)
        );
        if (deleted) {
          recordDbAction({
            keys: [templateHistoryKey(databaseId, templateId)],
            label: 'Delete template',
            redo: (signal) => removeTemplateReplay(templateId, signal),
            undo: async (signal) => {
              await runTemplateRpc(
                (s) =>
                  templateTransport.restore(
                    {
                      databaseId,
                      isDefault: deleted.isDefault === true,
                      templateId,
                    },
                    s
                  ),
                signal
              );
            },
          });
        }
        return true;
      }),
    updateTemplate: (templateId, templatePatch) =>
      runOnline(null, async () => {
        const existing = getDb()?.templates ?? [];
        const before = existing.find((tpl) => tpl.id === templateId) ?? null;
        const previousDefaultId =
          templatePatch.isDefault === true
            ? (existing.find((tpl) => tpl.isDefault && tpl.id !== templateId)
                ?.id ?? null)
            : null;
        const template = await runTemplateRpc((s) =>
          templateTransport.update(
            { databaseId, templateId, ...templatePatch },
            s
          )
        );
        if (before) {
          const undoPatch = {
            ...(templatePatch.cells !== undefined
              ? {
                  cells: Object.fromEntries(
                    Object.keys(templatePatch.cells).map((cellKey) => [
                      cellKey,
                      before.cells[cellKey] ?? null,
                    ])
                  ),
                }
              : {}),
            ...(templatePatch.icon !== undefined ? { icon: before.icon } : {}),
            ...(templatePatch.isDefault !== undefined
              ? { isDefault: before.isDefault === true }
              : {}),
            ...(templatePatch.name !== undefined ? { name: before.name } : {}),
          };
          const onlyDefault =
            templatePatch.isDefault !== undefined &&
            templatePatch.cells === undefined &&
            templatePatch.icon === undefined &&
            templatePatch.name === undefined;

          recordDbAction({
            keys: templateActionKeys(templateId, previousDefaultId),
            label: onlyDefault
              ? templatePatch.isDefault
                ? 'Set default template'
                : 'Unset default template'
              : 'Update template',
            redo: async (signal) => {
              await runTemplateRpc(
                (s) =>
                  templateTransport.update(
                    { databaseId, templateId, ...templatePatch },
                    s
                  ),
                signal
              );
            },
            undo: async (signal, actionContext) => {
              await runTemplateRpc(
                (s) =>
                  templateTransport.update(
                    { databaseId, templateId, ...undoPatch },
                    s
                  ),
                signal
              );
              await restoreDefaultTemplate(
                previousDefaultId,
                signal,
                actionContext
              );
            },
          });
        }
        return template;
      }),
  };
}
