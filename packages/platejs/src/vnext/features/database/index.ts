import {
  definePlugin,
  type Editor,
  type ElementNode,
  escapeHtmlAttr,
  pluginNodeType,
} from '../../core';

export type OptionColor =
  | 'blue'
  | 'brown'
  | 'gray'
  | 'green'
  | 'orange'
  | 'pink'
  | 'purple'
  | 'red'
  | 'yellow';

export type ValueType =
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

export type SelectType = 'multi-select' | 'select' | 'status';

export type DatabaseLayout =
  | 'board'
  | 'calendar'
  | 'chart'
  | 'gallery'
  | 'list'
  | 'table'
  | 'timeline';

export type ChartType = 'bar' | 'donut' | 'line';
export type ChartAggregate = 'average' | 'count' | 'sum';
export type FilterMode = 'and' | 'or';
export type SortDirection = 'asc' | 'desc';

export type FilterOperator =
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

export type CalculationOperator =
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

export type DatabaseAutofillAction =
  | 'custom'
  | 'key-info'
  | 'keywords'
  | 'summarize'
  | 'translate';

export type SelectOption = {
  color: OptionColor;
  id: string;
  name: string;
};

export type TitleProperty = {
  id: 'title';
  name: string;
  type: 'title';
};

export type DatabasePropertyAI = {
  action: DatabaseAutofillAction;
  autoUpdate?: boolean;
  prompt?: string;
  targetLanguage?: string;
};

export type ValueProperty = {
  id: string;
  name: string;
  options: readonly SelectOption[];
  type: ValueType;
  ai?: DatabasePropertyAI;
};

export type SelectProperty = ValueProperty & { type: SelectType };
export type BoardProperty = ValueProperty & { type: 'select' | 'status' };
export type GroupableProperty = ValueProperty & {
  type: 'checkbox' | 'person' | 'select' | 'status';
};
export type DatabaseProperties = readonly [TitleProperty, ...ValueProperty[]];

export type Cell = number | string | true | readonly string[];
export type Cells = Readonly<Record<string, Cell>>;

export type DatabaseRowValues = {
  rowId: string;
  cells?: Record<string, Cell | null>;
  title?: string | null;
};

export type FilterRule = {
  id: string;
  op: FilterOperator;
  propertyId: string;
  value?: number | string | null;
};

export type SortRule = {
  direction: SortDirection;
  propertyId: string;
};

export type ColumnCalculations = Readonly<Record<string, CalculationOperator>>;

export type ViewConfig = {
  calculations: ColumnCalculations;
  columnWidths: Record<string, number>;
  filterMode: FilterMode;
  filters: readonly FilterRule[];
  hiddenProperties: readonly string[];
  sorts: readonly SortRule[];
  chartAggregate?: ChartAggregate;
  chartGroupBy?: string | null;
  chartType?: ChartType;
  chartValueBy?: string | null;
  datePropertyId?: string | null;
};

export type ViewConfigPatch = {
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

export type DatabaseView = {
  config: ViewConfig;
  groupBy: string | null;
  id: string;
  layout: DatabaseLayout;
  name: string | null;
  position: number;
};

export type DatabaseViewPatch = {
  configPatch?: ViewConfigPatch;
  groupBy?: string | null;
  layout?: DatabaseLayout;
  name?: string | null;
};

export type DatabasePerson = {
  id: string;
  name: string;
  image?: string | null;
};

export type DatabaseRowTemplate = {
  cells: Cells;
  icon: string | null;
  id: string;
  name: string;
  isDefault?: boolean;
};

export type DatabaseSummary = {
  icon: string | null;
  id: string;
  title: string | null;
  views: ReadonlyArray<{
    id: string;
    layout: DatabaseLayout;
    name: string | null;
  }>;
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

export type DatabaseSnapshot = {
  icon: string | null;
  id: string;
  properties: DatabaseProperties;
  role: 'editor' | 'owner' | 'reader';
  rows: readonly DatabaseRow[];
  title: string | null;
  views: readonly [DatabaseView, ...DatabaseView[]];
  parentDocumentId?: string | null;
  people?: readonly DatabasePerson[];
  templates?: readonly DatabaseRowTemplate[];
};

export type SchemaChange =
  | { property: ValueProperty; type: 'addProperty' }
  | { name: string; propertyId: string; type: 'renameProperty' }
  | { propertyId: string; type: 'deleteProperty' }
  | { propertyId: string; to: ValueType; type: 'changeType' }
  | { index: number; propertyId: string; type: 'moveProperty' }
  | { option: SelectOption; propertyId: string; type: 'addOption' }
  | {
      optionId: string;
      propertyId: string;
      type: 'updateOption';
      color?: OptionColor;
      name?: string;
    }
  | { optionId: string; propertyId: string; type: 'deleteOption' }
  | {
      ai: DatabasePropertyAI | null;
      propertyId: string;
      type: 'setPropertyAI';
    };

export type AddOption = Extract<SchemaChange, { type: 'addOption' }>;

export type DatabaseAdditions = {
  added?: DatabaseRowValues[];
  options?: AddOption[];
  source?: 'autofill' | 'user';
};

export type DatabaseAutofillInput = {
  action: DatabaseAutofillAction;
  database: DatabaseSnapshot;
  propertyId: string;
  rowIds: readonly string[];
  model?: string;
  prompt?: string;
  signal?: AbortSignal;
  targetLanguage?: string;
};

export type DatabaseAutofillCellResult = {
  rowId: string;
  value: Cell | null;
};

export type DatabaseAutofillResult = {
  cells: readonly DatabaseAutofillCellResult[];
  options?: readonly AddOption[];
};

export type DatabaseAutofillAdapter = {
  run: (input: DatabaseAutofillInput) => Promise<DatabaseAutofillResult>;
};

export interface DatabaseColumn {
  readonly id: string;
  readonly name: string;
  readonly type: 'checkbox' | 'date' | 'number' | 'select' | 'text';
}

export interface DatabaseElementNode extends ElementNode {
  readonly databaseId: string;
  readonly type: 'database';
  readonly viewId?: string;
}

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
  writeAndReorder?: (
    rows: DatabaseRowValues[],
    reorder: { afterRowId: string | null; rowId: string },
    additions?: DatabaseAdditions
  ) => boolean;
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
  reorder?: {
    afterRowId: string | null;
    beforeAfterRowId: string | null;
    rowId: string;
  };
  seq?: number;
  unanswered?: boolean;
};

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

export type BaseDatabasePluginState = {
  aiAutofill: DatabaseAutofillAdapter | null;
  exportBaseUrl: string | null;
  exportSnapshots: Readonly<Record<string, DatabaseSnapshot>> | null;
};

export interface BaseDatabasePluginOptions {
  readonly component?: unknown;
  readonly initialState?: Partial<BaseDatabasePluginState>;
  readonly slots?: Readonly<Record<string, unknown>>;
  readonly [key: string]: unknown;
}

export const DATABASE_REPLAY_TAG_PREFIX = 'database:replay:';

export const databaseWriteEffect = Object.freeze({
  history: 'session' as const,
  invert: (step: DatabaseWriteStep): DatabaseWriteStep => ({
    ...step,
    target: step.target === 'after' ? 'before' : 'after',
  }),
  key: 'database.write' as const,
});

const defaultDatabaseOptions: BaseDatabasePluginOptions = {};

export const BaseDatabasePlugin = definePlugin({
  __nodeType: pluginNodeType<DatabaseElementNode>(),
  api: ({ editor }) => {
    const ed = editor;
    return {
      getRow: (tableId: string, rowId: string) =>
        ed.read.record(`db:${tableId}`, rowId) as DatabaseRow | undefined,
      listRows: (tableId: string): DatabaseRow[] => {
        const recs = ed.read.records();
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
  key: 'database',
  node: { type: 'database', void: true },
  options: defaultDatabaseOptions,
  renderStatic: (node) => {
    const { databaseId, id } = node as Record<string, unknown>;
    const resolved =
      typeof databaseId === 'string'
        ? databaseId
        : typeof id === 'string'
          ? id
          : '';
    return `<section data-database-id="${escapeHtmlAttr(resolved)}"></section>`;
  },
  stateFields: (): BaseDatabasePluginState => ({
    aiAutofill: null,
    exportBaseUrl: null,
    exportSnapshots: null,
  }),
});

export { BaseDatabasePlugin as DatabasePlugin };

export class DatabaseHistoryError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'DatabaseHistoryError';
    this.code = code;
  }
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
  if (
    typeof candidate.tag === 'string' &&
    candidate.tag.startsWith(DATABASE_REPLAY_TAG_PREFIX)
  ) {
    return databaseId === undefined || candidate.tag.includes(databaseId);
  }
  return false;
}

export type DatabaseRuntimeEditContext = {
  editor: Editor;
  scopeKey?: () => string | undefined;
};

export type DatabaseRuntimeBindEditorOptions = {
  databaseId?: string;
  pageId?: string | null;
};

export type DatabaseRuntimeReloadOptions = {
  includeTrash?: boolean;
  rowIds?: readonly string[];
};

export type DatabaseRuntimeOptions = {
  getSnapshot: (databaseId: string) => DatabaseSnapshot | null | undefined;
  patchSnapshot: (
    databaseId: string,
    update: (database: DatabaseSnapshot) => DatabaseSnapshot,
    options?: { cancelRefetch?: boolean }
  ) => void;
  reload: (databaseId: string, options?: DatabaseRuntimeReloadOptions) => void;
  transport: Record<string, unknown>;
  [key: string]: unknown;
};

export interface DatabaseRuntime {
  readonly bindEditor: (
    editor: Editor,
    options?: DatabaseRuntimeBindEditorOptions
  ) => () => void;
  readonly createEdit: (
    databaseId: string,
    context: DatabaseRuntimeEditContext
  ) => DatabaseEdit;
  readonly dispose: () => void;
  readonly getAutoUpdating: (
    databaseId: string
  ) => Readonly<Record<string, readonly string[]>>;
  readonly isSaving: (databaseId: string) => boolean;
  readonly schedulePageEdit: (databaseId: string, rowId: string) => void;
  readonly subscribe: (listener: () => void) => () => void;
}

const EMPTY_AUTO_UPDATING: Readonly<Record<string, readonly string[]>> =
  Object.freeze({});

export function createDatabaseRuntime(
  options?: DatabaseRuntimeOptions
): DatabaseRuntime {
  const listeners = new Set<() => void>();
  return {
    bindEditor: () => () => {},
    createEdit: (databaseId) => ({
      archiveRows: () => {
        options?.reload(databaseId);
        return Promise.resolve(true);
      },
      changeSchema: () => true,
      createView: () => Promise.resolve(null),
      deleteView: () => Promise.resolve(false),
      duplicateRows: () => Promise.resolve([]),
      duplicateView: () => Promise.resolve(null),
      reorderRows: () => {},
      reorderViews: () => {},
      setView: () => {},
      write: () => true,
    }),
    dispose: () => {
      listeners.clear();
    },
    getAutoUpdating: () => EMPTY_AUTO_UPDATING,
    isSaving: () => false,
    schedulePageEdit: () => {},
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
