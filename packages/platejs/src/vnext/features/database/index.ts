import {
  definePlugin,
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
  ai?: DatabasePropertyAI;
  id: string;
  name: string;
  options: readonly SelectOption[];
  type: ValueType;
};

export type BoardProperty = ValueProperty & { type: 'select' | 'status' };
export type GroupableProperty = ValueProperty & {
  type: 'checkbox' | 'person' | 'select' | 'status';
};
export type DatabaseProperties = readonly [TitleProperty, ...ValueProperty[]];

export type Cell = number | string | true | readonly string[];
export type Cells = Readonly<Record<string, Cell>>;

export type DatabaseRowValues = {
  cells?: Record<string, Cell | null>;
  rowId: string;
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
  image?: string | null;
  name: string;
};

export type DatabaseRowTemplate = {
  cells: Cells;
  icon: string | null;
  id: string;
  isDefault?: boolean;
  name: string;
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
  parentDocumentId?: string | null;
  people?: readonly DatabasePerson[];
  properties: DatabaseProperties;
  role: 'editor' | 'owner' | 'reader';
  rows: readonly DatabaseRow[];
  templates?: readonly DatabaseRowTemplate[];
  title: string | null;
  views: readonly [DatabaseView, ...DatabaseView[]];
};

export type SchemaChange =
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

export type AddOption = Extract<SchemaChange, { type: 'addOption' }>;

export type DatabaseAutofillInput = {
  action: DatabaseAutofillAction;
  database: DatabaseSnapshot;
  model?: string;
  prompt?: string;
  propertyId: string;
  rowIds: readonly string[];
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

export type DatabaseAdditions = {
  added?: DatabaseRowValues[];
  options?: AddOption[];
  source?: 'autofill' | 'user';
};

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

export interface DatabaseElementNode extends ElementNode {
  readonly databaseId: string;
  readonly type: 'database';
  readonly viewId?: string;
}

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

/** Headless database block plugin owning the `database` void block schema and state. */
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
