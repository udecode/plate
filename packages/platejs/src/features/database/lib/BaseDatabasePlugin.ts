import {
  defineEffect,
  definePlugin,
  type DocxTableRow,
  type Editor,
  type EditorEffectHistoryReplayContext,
  type EditorEffectHistoryReplayResult,
  property,
} from '../../../core';
import { buildDatabaseExportTable } from './databaseCalc';
import type { DatabaseAutofillAdapter } from './databaseCalc';
import type {
  AddOption,
  Cell,
  DatabaseLayout,
  DatabaseRowTemplate,
  DatabaseRowValues,
  DatabaseSnapshot,
  DatabaseView,
  SchemaChange,
} from './databaseTypes';
import type { DatabaseViewPatch } from './databaseViewConfig';

/** Optional new rows, schema options, and write source metadata attached to a database cell write. */
export type DatabaseAdditions = {
  added?: DatabaseRowValues[];
  options?: AddOption[];
  source?: 'autofill' | 'user';
};

/** Mutation callbacks exposed to database views by a persistence adapter. */
export type DatabaseEdit = {
  archiveRows: (rowIds: readonly string[]) => Promise<boolean>;
  changeSchema: (change: SchemaChange) => boolean;
  createView: (input: {
    layout: DatabaseLayout;
    groupBy?: string | null;
    name?: string | null;
  }) => Promise<DatabaseView | null>;
  deleteView: (viewId: string) => Promise<boolean>;
  duplicateRows: (rowIds: readonly string[]) => Promise<string[]>;
  duplicateView: (viewId: string) => Promise<DatabaseView | null>;
  reorderRows: (rowId: string, afterRowId: string | null) => void;
  reorderViews: (viewIds: readonly string[]) => void;
  setView: (viewId: string, patch: DatabaseViewPatch) => void;
  write: (rows: DatabaseRowValues[], additions?: DatabaseAdditions) => boolean;
  createRowFromTemplate?: (
    templateId: string,
    overrides?: {
      cells?: Record<string, Cell | null>;
      title?: string | null;
    }
  ) => Promise<string | null>;
  createTemplate?: (input: {
    name: string;
    cells?: Record<string, Cell | null>;
    icon?: string | null;
    isDefault?: boolean;
  }) => Promise<DatabaseRowTemplate | null>;
  deleteTemplate?: (templateId: string) => Promise<boolean>;
  updateTemplate?: (
    templateId: string,
    patch: {
      cells?: Record<string, Cell | null>;
      icon?: string | null;
      isDefault?: boolean;
      name?: string;
    }
  ) => Promise<DatabaseRowTemplate | null>;
};

/** Recorded database write step stored on editor history for undo and redo replay. */
export type DatabaseWriteStep = {
  added: DatabaseRowValues[];
  after: DatabaseRowValues[];
  before: DatabaseRowValues[] | null;
  databaseId: string;
  target: 'after' | 'before';
  writeId: string;
  skipped?: string;
  unanswered?: boolean;
};

/** Editor history effect that replays database row and cell writes on undo and redo. */
export const databaseWriteEffect = defineEffect<DatabaseWriteStep>({
  history: {
    replay: async (
      editor,
      step,
      context
    ): Promise<EditorEffectHistoryReplayResult<DatabaseWriteStep>> => ({
      status: 'applied',
      value: await editor
        .plugin(BaseDatabasePlugin)
        .api.replayWrite(step, context),
    }),
  },
  invert: (step) => ({
    ...step,
    target: step.target === 'after' ? 'before' : 'after',
  }),
  key: 'database.write',
});

/** Check whether an editor history entry contains a write effect for the given database. */
export const isDatabaseHistoryEntry = (
  entry: ReturnType<Editor['read']['history']>['undos'][number] | undefined,
  databaseId: string
) =>
  entry?.effects.some(
    (effect) =>
      effect.type === databaseWriteEffect &&
      effect.value.databaseId === databaseId
  ) ?? false;

/** Resolved loading, error, missing, or ready state returned by a database data hook. */
export type DatabaseData =
  | { status: 'loading' | 'missing' }
  | { retry: () => void; status: 'error' }
  | {
      database: DatabaseSnapshot;
      edit: DatabaseEdit | null;
      openPage: (pageId: string) => void;
      saving: boolean;
      status: 'ready';
      autoUpdating?: Readonly<Record<string, readonly string[]>>;
      isLinked?: boolean;
      isPage?: boolean;
      onSelectRouteView?: (viewId: string) => void;
      routeViewId?: string | null;
    };

/**
 * Headless database block plugin owning the `database` void block schema,
 * DOCX and Markdown export encoders, history replay effect, and pluggable
 * AI autofill / export snapshot injection points.
 */
export const BaseDatabasePlugin = definePlugin('database', {
  api: ({ store }) => ({
    replayWrite: (
      step: DatabaseWriteStep,
      context: EditorEffectHistoryReplayContext<DatabaseWriteStep>
    ): Promise<DatabaseWriteStep> => store.get('replayWrite')(step, context),
  }),
  effectTypes: [databaseWriteEffect],
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        encode: ({ node, pluginState }) => {
          const snapshot = pluginState.exportSnapshots?.[node.databaseId];

          if (!snapshot) {
            return {
              children: [
                {
                  children: [{ kind: 'text', text: 'Database' }],
                  kind: 'link',
                  url: `${pluginState.exportBaseUrl ?? ''}/${encodeURIComponent(node.databaseId)}`,
                },
              ],
              kind: 'paragraph',
            };
          }

          const table = buildDatabaseExportTable(snapshot, node.viewId);
          const rows: DocxTableRow[] = [
            {
              cells: table.columns.map((column) => ({
                children: [
                  {
                    children: [
                      { bold: true, kind: 'text' as const, text: column },
                    ],
                    kind: 'paragraph' as const,
                  },
                ],
              })),
              header: true,
            },
            ...table.rows.map((cells) => ({
              cells: cells.map((cell) => ({
                children: [
                  {
                    children: [{ kind: 'text' as const, text: cell }],
                    kind: 'paragraph' as const,
                  },
                ],
              })),
            })),
          ];

          return [
            {
              children: [{ kind: 'text' as const, text: table.title }],
              kind: 'paragraph' as const,
              style: 'Heading3' as const,
            },
            {
              borders: 'default' as const,
              kind: 'table' as const,
              rows,
            },
          ];
        },
      },
      markdown: [
        {
          encode: ({ node, pluginState, preserve }) => {
            const snapshot = pluginState.exportSnapshots?.[node.databaseId];

            if (!snapshot) return undefined;

            preserve('databaseId');
            preserve('viewId');

            const table = buildDatabaseExportTable(snapshot, node.viewId);

            return [
              {
                children: [{ type: 'text' as const, value: table.title }],
                depth: 3 as const,
                type: 'heading' as const,
              },
              {
                children: [
                  {
                    children: table.columns.map((column) => ({
                      children: [{ type: 'text' as const, value: column }],
                      type: 'tableCell' as const,
                    })),
                    type: 'tableRow' as const,
                  },
                  ...table.rows.map((cells) => ({
                    children: cells.map((cell) => ({
                      children: [{ type: 'text' as const, value: cell }],
                      type: 'tableCell' as const,
                    })),
                    type: 'tableRow' as const,
                  })),
                ],
                type: 'table' as const,
              },
            ];
          },
          priority: 10,
        },
        { tag: type },
      ],
    }),
  initialState: (): {
    aiAutofill: DatabaseAutofillAdapter | null;
    exportBaseUrl: string | null;
    exportSnapshots: Readonly<Record<string, DatabaseSnapshot>> | null;
    replayWrite: (
      step: DatabaseWriteStep,
      context: EditorEffectHistoryReplayContext<DatabaseWriteStep>
    ) => Promise<DatabaseWriteStep>;
  } => ({
    aiAutofill: null,
    exportBaseUrl: null,
    exportSnapshots: null,
    replayWrite: (step) =>
      Promise.resolve({
        ...step,
        skipped: step.skipped ?? 'Database changes cannot be undone here.',
      }),
  }),
  schema: {
    element: {
      properties: {
        databaseId: property.string({ required: true }),
        viewId: property.string(),
      },
      void: 'block',
    },
  },
});
