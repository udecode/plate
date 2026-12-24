import {
  blocksInsert,
  definePlugin,
  type Editor,
  type ElementNode,
  escapeHtmlAttr,
  escapeHtmlText,
  pluginNodeType,
  type SessionHost,
  type TextNode,
  type Transaction,
  recordGet,
  recordsGet,
} from '../../core';
import { registerCollabHistory } from '../../history/rebase';
import { buildDatabaseExportTable } from './lib/databaseCalc';

type OptionColor =
  | 'blue'
  | 'brown'
  | 'gray'
  | 'green'
  | 'orange'
  | 'pink'
  | 'purple'
  | 'red'
  | 'yellow';

type ValueType =
  | 'checkbox'
  | 'created-time'
  | 'date'
  | 'edited-time'
  | 'files'
  | 'multi-select'
  | 'number'
  | 'person'
  | 'select'
  | 'status'
  | 'text'
  | 'url';

type DatabaseLayout =
  | 'board'
  | 'calendar'
  | 'chart'
  | 'gallery'
  | 'list'
  | 'table'
  | 'timeline';
type ChartType = 'bar' | 'donut' | 'line';
type ChartAggregate = 'average' | 'count' | 'sum';
type FilterMode = 'and' | 'or';
type SortDirection = 'asc' | 'desc';
type FilterOperator =
  | 'after'
  | 'before'
  | 'contains'
  | 'eq'
  | 'gt'
  | 'gte'
  | 'is'
  | 'is_checked'
  | 'is_empty'
  | 'is_not'
  | 'is_not_empty'
  | 'is_unchecked'
  | 'lt'
  | 'lte'
  | 'neq'
  | 'not_contains';
type CalculationOperator =
  | 'average'
  | 'checked'
  | 'count_all'
  | 'count_empty'
  | 'count_not_empty'
  | 'count_unique'
  | 'count_values'
  | 'earliest_date'
  | 'latest_date'
  | 'max'
  | 'median'
  | 'min'
  | 'none'
  | 'percent_checked'
  | 'percent_empty'
  | 'percent_not_empty'
  | 'percent_unchecked'
  | 'range'
  | 'sum'
  | 'unchecked';
type DatabaseAutofillAction =
  | 'custom'
  | 'key-info'
  | 'keywords'
  | 'summarize'
  | 'translate';

type SelectOption = {
  color: OptionColor;
  id: string;
  name: string;
};

type TitleProperty = {
  id: 'title';
  name: string;
  type: 'title';
};

type DatabasePropertyAI = {
  action: DatabaseAutofillAction;
  autoUpdate?: boolean;
  prompt?: string;
  targetLanguage?: string;
};

type ValueProperty = {
  ai?: DatabasePropertyAI;
  id: string;
  name: string;
  options: readonly SelectOption[];
  type: ValueType;
};

type DatabaseProperties = readonly [TitleProperty, ...ValueProperty[]];

type Cell = number | string | true | readonly string[];
type Cells = Readonly<Record<string, Cell>>;

type DatabaseRowValues = {
  cells?: Record<string, Cell | null>;
  rowId: string;
  title?: string | null;
};

type FilterRule = {
  id: string;
  op: FilterOperator;
  propertyId: string;
  value?: number | string | null;
};

type SortRule = {
  direction: SortDirection;
  propertyId: string;
};

type ColumnCalculations = Readonly<Record<string, CalculationOperator>>;

type ViewConfig = {
  calculations: ColumnCalculations;
  chartAggregate?: ChartAggregate;
  chartGroupBy?: string | null;
  chartType?: ChartType;
  chartValueBy?: string | null;
  columnWidths: Record<string, number>;
  datePropertyId?: string | null;
  filterMode: FilterMode;
  filters: readonly FilterRule[];
  hiddenProperties: readonly string[];
  sorts: readonly SortRule[];
};

type ViewConfigPatch = {
  calculations?: Record<string, CalculationOperator | null>;
  chartAggregate?: ChartAggregate;
  chartGroupBy?: string | null;
  chartType?: ChartType;
  chartValueBy?: string | null;
  columnWidths?: Record<string, number | null>;
  datePropertyId?: string | null;
  filterMode?: FilterMode;
  filters?: readonly FilterRule[];
  hiddenProperties?: readonly string[];
  sorts?: readonly SortRule[];
};

type DatabaseView = {
  config: ViewConfig;
  groupBy: string | null;
  id: string;
  layout: DatabaseLayout;
  name: string | null;
  position: number;
};

type DatabaseViewPatch = {
  configPatch?: ViewConfigPatch;
  groupBy?: string | null;
  layout?: DatabaseLayout;
  name?: string | null;
};

type DatabasePerson = {
  id: string;
  image?: string | null;
  name: string;
};

type DatabaseRowTemplate = {
  cells: Cells;
  icon: string | null;
  id: string;
  isDefault?: boolean;
  name: string;
};

export type DatabaseRow = {
  canOpen: boolean;
  cells: Cells;
  createdAt: Date;
  icon: string | null;
  id: string;
  title: string | null;
  updatedAt: Date;
};

type DatabaseSnapshot = {
  icon: string | null;
  id: string;
  parentDocumentId?: string | null;
  people?: readonly DatabasePerson[];
  properties: DatabaseProperties;
  role: 'editor' | 'owner' | 'reader';
  rows: readonly DatabaseRow[];
  templates?: readonly DatabaseRowTemplate[];
  title: string | null;
  views: readonly [DatabaseView, ...DatabaseView[]];
};

type SchemaChange =
  | { property: ValueProperty; type: 'addProperty' }
  | { name: string; propertyId: string; type: 'renameProperty' }
  | { propertyId: string; type: 'deleteProperty' }
  | { propertyId: string; to: ValueType; type: 'changeType' }
  | { index: number; propertyId: string; type: 'moveProperty' }
  | { option: SelectOption; propertyId: string; type: 'addOption' }
  | {
      color?: OptionColor;
      name?: string;
      optionId: string;
      propertyId: string;
      type: 'updateOption';
    }
  | { optionId: string; propertyId: string; type: 'deleteOption' }
  | {
      ai: DatabasePropertyAI | null;
      propertyId: string;
      type: 'setPropertyAI';
    };

type AddOption = Extract<SchemaChange, { type: 'addOption' }>;

type DatabaseAutofillInput = {
  action: DatabaseAutofillAction;
  database: DatabaseSnapshot;
  model?: string;
  prompt?: string;
  propertyId: string;
  rowIds: readonly string[];
  signal?: AbortSignal;
  targetLanguage?: string;
};

type DatabaseAutofillCellResult = {
  rowId: string;
  value: Cell | null;
};

type DatabaseAutofillResult = {
  cells: readonly DatabaseAutofillCellResult[];
  options?: readonly AddOption[];
};

type DatabaseAutofillAdapter = {
  run: (input: DatabaseAutofillInput) => Promise<DatabaseAutofillResult>;
};

/** Additional rows and select options supplied with a database write. */
export type DatabaseAdditions = {
  added?: DatabaseRowValues[];
  options?: AddOption[];
  source?: 'autofill' | 'user';
};

/** Mutation controller for editing database rows, views, schema, and templates. */
export type DatabaseEdit = {
  archiveRows: (rowIds: readonly string[]) => Promise<boolean>;
  changeSchema: (change: SchemaChange) => boolean;
  createRowFromTemplate?: (
    templateId: string,
    overrides?: {
      cells?: Record<string, Cell | null>;
      title?: string | null;
    }
  ) => Promise<string | null>;
  createTemplate?: (input: {
    cells?: Record<string, Cell | null>;
    icon?: string | null;
    isDefault?: boolean;
    name: string;
  }) => Promise<DatabaseRowTemplate | null>;
  createView: (input: {
    groupBy?: string | null;
    layout: DatabaseLayout;
    name?: string | null;
  }) => Promise<DatabaseView | null>;
  deleteTemplate?: (templateId: string) => Promise<boolean>;
  deleteView: (viewId: string) => Promise<boolean>;
  duplicateRows: (rowIds: readonly string[]) => Promise<string[]>;
  duplicateView: (viewId: string) => Promise<DatabaseView | null>;
  reorderRows: (rowId: string, afterRowId: string | null) => void;
  reorderViews: (viewIds: readonly string[]) => void;
  setView: (viewId: string, patch: DatabaseViewPatch) => void;
  updateTemplate?: (
    templateId: string,
    patch: {
      cells?: Record<string, Cell | null>;
      icon?: string | null;
      isDefault?: boolean;
      name?: string;
    }
  ) => Promise<DatabaseRowTemplate | null>;
  write: (rows: DatabaseRowValues[], additions?: DatabaseAdditions) => boolean;
  writeAndReorder?: (
    rows: DatabaseRowValues[],
    reorder: { afterRowId: string | null; rowId: string },
    additions?: DatabaseAdditions
  ) => boolean;
};

/** History step recording a reversible database row write or reorder. */
export type DatabaseWriteStep = {
  added: DatabaseRowValues[];
  after: DatabaseRowValues[];
  before: DatabaseRowValues[] | null;
  databaseId: string;
  reorder?: {
    afterRowId: string | null;
    beforeAfterRowId: string | null;
    rowId: string;
  };
  seq?: number;
  target: 'after' | 'before';
  unanswered?: boolean;
  writeId: string;
};

/** Discriminated state representing loading, error, or ready database data. */
export type DatabaseData =
  | { status: 'loading' | 'missing' }
  | { retry: () => void; status: 'error' }
  | {
      autoUpdating?: Readonly<Record<string, readonly string[]>>;
      database: DatabaseSnapshot;
      edit: DatabaseEdit | null;
      isLinked?: boolean;
      isPage?: boolean;
      onSelectRouteView?: (viewId: string) => void;
      openPage: (pageId: string) => void;
      routeViewId?: string | null;
      saving: boolean;
      status: 'ready';
    };

/** Element node representing an embedded database void block. */
export interface DatabaseElementNode extends ElementNode {
  readonly databaseId: string;
  readonly type: 'database';
  readonly viewId?: string;
}

/** Runtime state stored by the headless database plugin. */
export type BaseDatabasePluginState = {
  aiAutofill: DatabaseAutofillAdapter | null;
  exportBaseUrl: string | null;
  exportSnapshots: Readonly<Record<string, DatabaseSnapshot>> | null;
};

/** Configuration options for the headless database plugin. */
export interface BaseDatabasePluginOptions {
  readonly component?: unknown;
  readonly initialState?: Partial<BaseDatabasePluginState>;
  readonly slots?: Readonly<Record<string, unknown>>;
  readonly [key: string]: unknown;
}

/** Editor history effect that replays database row and cell writes on undo and redo. */
export const databaseWriteEffect = Object.freeze({
  history: 'session' as const,
  invert: (step: DatabaseWriteStep): DatabaseWriteStep => ({
    ...step,
    target: step.target === 'after' ? 'before' : 'after',
  }),
  key: 'database.write' as const,
});

const defaultDatabaseOptions: BaseDatabasePluginOptions = {};

export function renderDatabaseStatic(
  node: ElementNode | TextNode,
  snapshot?: DatabaseSnapshot | null
) {
  const { databaseId, id, viewId } = node;
  const resolved =
    typeof databaseId === 'string'
      ? databaseId
      : typeof id === 'string'
        ? id
        : '';
  const attr = `data-database-id="${escapeHtmlAttr(resolved)}"`;
  if (!snapshot) return `<section ${attr}></section>`;

  const table = buildDatabaseExportTable(
    snapshot,
    typeof viewId === 'string' ? viewId : null
  );
  const cells = (values: readonly string[], tag: 'td' | 'th') =>
    values.map((value) => `<${tag}>${escapeHtmlText(value)}</${tag}>`).join('');
  const rows = table.rows.map((row) => `<tr>${cells(row, 'td')}</tr>`).join('');
  return `<section ${attr} data-status="ready"><table><caption>${escapeHtmlText(table.title)}</caption><thead><tr>${cells(table.columns, 'th')}</tr></thead><tbody>${rows}</tbody></table></section>`;
}

const DATABASE_HISTORY_CAPABILITY_ID =
  /*#__PURE__*/
  Symbol.for('platejs.database.history');

/** Headless database block plugin owning the `database` void block schema and state. */
export const BaseDatabasePlugin = definePlugin({
  __nodeType: pluginNodeType<DatabaseElementNode>(),
  capabilities: [
    {
      createSessionState: (host: SessionHost) => {
        registerCollabHistory(host);
        return { state: null };
      },
      hookMask: 0,
      id: DATABASE_HISTORY_CAPABILITY_ID,
    },
  ],
  api: ({ editor }) => {
    const ed = editor;
    return {
      getRow: (tableId: string, rowId: string) =>
        recordGet(ed, `db:${tableId}`, rowId) as DatabaseRow | undefined,
      listRows: (tableId: string): DatabaseRow[] => {
        const recs = recordsGet(ed);
        const colKey = `db:${tableId}`;
        const col = Object.hasOwn(recs, colKey) ? recs[colKey] : {};
        return Object.values(col) as DatabaseRow[];
      },
    };
  },
  commands: ({ editor }) => {
    const ed = editor;
    return {
      deleteRow: (tableId: string, rowId: string) => {
        ed.tx((tx) => {
          tx.deleteRecord(`db:${tableId}`, rowId);
        });
      },
      upsertRow: (
        tableId: string,
        rowId: string,
        cells: Readonly<Record<string, unknown>>
      ) => {
        ed.tx((tx) => {
          tx.setRecord(`db:${tableId}`, rowId, {
            cells,
            id: rowId,
          });
        });
      },
    };
  },
  formats: ({ schema }) => ({
    markdown: [
      { tag: (schema as { type: string }).type },
      {
        encode: ({
          node,
          pluginState,
          preserve,
        }: {
          node: DatabaseElementNode;
          pluginState: BaseDatabasePluginState;
          preserve: (...keys: string[]) => void;
        }) => {
          const snapshots = pluginState.exportSnapshots;
          if (!snapshots || !Object.hasOwn(snapshots, node.databaseId)) {
            return undefined;
          }
          const table = buildDatabaseExportTable(
            snapshots[node.databaseId],
            node.viewId
          );
          preserve('databaseId', 'viewId');
          return [
            {
              children: [{ type: 'text', value: table.title }],
              depth: 3,
              type: 'heading',
            },
            {
              children: [table.columns, ...table.rows].map((row) => ({
                children: row.map((value) => ({
                  children: [{ type: 'text', value }],
                  type: 'tableCell',
                })),
                type: 'tableRow',
              })),
              type: 'table',
            },
          ];
        },
        priority: 10,
      },
    ],
  }),
  key: 'database',
  node: {
    properties: {
      databaseId: { kind: 'string' },
      viewId: { kind: 'string' },
    },
    type: 'database',
    void: true,
  },
  options: defaultDatabaseOptions,
  renderStatic: (node) => renderDatabaseStatic(node),
  stateFields: (): BaseDatabasePluginState => ({
    aiAutofill: null,
    exportBaseUrl: null,
    exportSnapshots: null,
  }),
});

export { BaseDatabasePlugin as DatabasePlugin };

/** Inserts a database void block on `target` (`Editor` or `Transaction`). */
export function databaseInsert(
  target: Editor | Transaction,
  props: Readonly<{
    readonly databaseId: string;
    readonly viewId?: string;
    readonly [key: string]: unknown;
  }>,
  options?: Readonly<Record<string, unknown>>
): boolean {
  const run = (tx: Transaction): boolean => {
    const inserted = blocksInsert(
      tx,
      {
        ...props,
        children: [{ text: '' }],
        type: 'database',
      },
      options
    );
    return inserted !== undefined;
  };
  if ('tx' in target) {
    let inserted = false;
    target.update((tx) => {
      inserted = run(tx);
    });
    return inserted;
  }
  return run(target);
}

/** Check whether an editor history entry contains a write effect for the given database. */
export function isDatabaseHistoryEntry(
  entry: unknown,
  databaseId?: string
): boolean {
  if (typeof entry !== 'object' || entry === null) return false;
  const candidate = entry as {
    effects?: ReadonlyArray<{
      type?: unknown;
      value?: { databaseId?: unknown };
    }>;
    tag?: unknown;
  };
  if (Array.isArray(candidate.effects)) {
    return candidate.effects.some(
      (effect) =>
        (effect.type === databaseWriteEffect ||
          (typeof effect.type === 'object' &&
            effect.type !== null &&
            (effect.type as { key?: unknown }).key === 'database.write')) &&
        (databaseId === undefined || effect.value?.databaseId === databaseId)
    );
  }
  if (typeof candidate.tag === 'string' && candidate.tag.startsWith('undo:')) {
    return databaseId === undefined || candidate.tag.includes(databaseId);
  }
  return false;
}
