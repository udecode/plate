import { isDate, parseCell, readCell } from './databaseCells';
import {
  type Cell,
  type DatabaseProperties,
  type DatabaseRow,
  type DatabaseView,
  type FilterOperator,
  type FilterRule,
  isStorableText,
  MAX_TITLE_LENGTH,
  type OptionColor,
  type SelectOption,
  type SortDirection,
} from './databaseTypes';
import {
  type BoardProperty,
  type GroupableProperty,
  isBoardProperty,
} from './databaseViewConfig';

const VALUE_LESS_OPS = new Set<FilterOperator>([
  'is_checked',
  'is_empty',
  'is_not_empty',
  'is_unchecked',
]);

/** Check whether a `FilterOperator` requires a comparison value input. */
export const filterNeedsValue = (op: FilterOperator) => !VALUE_LESS_OPS.has(op);

const normalizeText = (value: string | null) =>
  value ? value.trim().toLowerCase() : '';

const isIncompleteFilter = (rule: FilterRule): boolean => {
  if (!filterNeedsValue(rule.op)) return false;
  if (rule.value === undefined || rule.value === null) return true;
  if (typeof rule.value === 'string' && rule.value.trim() === '') return true;

  return false;
};

function matchesFilter(
  row: DatabaseRow,
  property: DatabaseProperties[number],
  rule: FilterRule
): boolean {
  if (isIncompleteFilter(rule)) return true;

  if (property.type === 'title') {
    const raw = row.title?.trim() ?? '';
    const empty = raw.length === 0;
    const text = raw.toLowerCase();
    const target =
      typeof rule.value === 'string' ? rule.value.trim().toLowerCase() : '';

    switch (rule.op) {
      case 'is_empty': {
        return empty;
      }
      case 'is_not_empty': {
        return !empty;
      }
      case 'contains': {
        return !empty && text.includes(target);
      }
      case 'not_contains': {
        return empty || !text.includes(target);
      }
      case 'is': {
        return !empty && text === target;
      }
      case 'is_not': {
        return empty || text !== target;
      }
      default: {
        return true;
      }
    }
  }

  const cell = readCell(property, row.cells[property.id], row);

  switch (cell.type) {
    case 'text':
    case 'url': {
      const empty = cell.value === null || cell.value.trim().length === 0;
      const text = normalizeText(cell.value);
      const target =
        typeof rule.value === 'string' ? rule.value.trim().toLowerCase() : '';

      switch (rule.op) {
        case 'is_empty': {
          return empty;
        }
        case 'is_not_empty': {
          return !empty;
        }
        case 'contains': {
          return !empty && text.includes(target);
        }
        case 'not_contains': {
          return empty || !text.includes(target);
        }
        case 'is': {
          return !empty && text === target;
        }
        case 'is_not': {
          return empty || text !== target;
        }
        default: {
          return true;
        }
      }
    }
    case 'number': {
      const { value } = cell;
      const target =
        typeof rule.value === 'number'
          ? rule.value
          : typeof rule.value === 'string' && rule.value.trim() !== ''
            ? Number(rule.value.replaceAll(',', '.'))
            : Number.NaN;

      switch (rule.op) {
        case 'is_empty': {
          return value === null;
        }
        case 'is_not_empty': {
          return value !== null;
        }
        case 'eq': {
          return value !== null && Number.isFinite(target) && value === target;
        }
        case 'neq': {
          return value === null || !Number.isFinite(target) || value !== target;
        }
        case 'gt': {
          return value !== null && Number.isFinite(target) && value > target;
        }
        case 'gte': {
          return value !== null && Number.isFinite(target) && value >= target;
        }
        case 'lt': {
          return value !== null && Number.isFinite(target) && value < target;
        }
        case 'lte': {
          return value !== null && Number.isFinite(target) && value <= target;
        }
        default: {
          return true;
        }
      }
    }
    case 'select':
    case 'status': {
      const id = cell.value?.id ?? null;
      const target = typeof rule.value === 'string' ? rule.value : '';

      if (
        (rule.op === 'is' || rule.op === 'is_not') &&
        !property.options.some((option) => option.id === target)
      ) {
        return true;
      }

      switch (rule.op) {
        case 'is_empty': {
          return id === null;
        }
        case 'is_not_empty': {
          return id !== null;
        }
        case 'is': {
          return id === target;
        }
        case 'is_not': {
          return id !== target;
        }
        default: {
          return true;
        }
      }
    }
    case 'files':
    case 'person': {
      const items = cell.value.map((entry) => entry.toLowerCase());
      const target =
        typeof rule.value === 'string' ? rule.value.trim().toLowerCase() : '';

      switch (rule.op) {
        case 'is_empty': {
          return items.length === 0;
        }
        case 'is_not_empty': {
          return items.length > 0;
        }
        case 'contains': {
          return items.some((entry) => entry.includes(target));
        }
        case 'not_contains': {
          return !items.some((entry) => entry.includes(target));
        }
        default: {
          return true;
        }
      }
    }
    case 'multi-select': {
      const ids = cell.value.map((option) => option.id);
      const target = typeof rule.value === 'string' ? rule.value : '';

      if (
        (rule.op === 'contains' || rule.op === 'not_contains') &&
        !property.options.some((option) => option.id === target)
      ) {
        return true;
      }

      switch (rule.op) {
        case 'is_empty': {
          return ids.length === 0;
        }
        case 'is_not_empty': {
          return ids.length > 0;
        }
        case 'contains': {
          return ids.includes(target);
        }
        case 'not_contains': {
          return !ids.includes(target);
        }
        default: {
          return true;
        }
      }
    }
    case 'checkbox': {
      switch (rule.op) {
        case 'is_checked': {
          return cell.value;
        }
        case 'is_unchecked': {
          return !cell.value;
        }
        default: {
          return true;
        }
      }
    }
    case 'created-time':
    case 'date':
    case 'edited-time': {
      const value = cell.value ? cell.value.slice(0, 10) : null;
      const target =
        typeof rule.value === 'string' && isDate(rule.value)
          ? rule.value
          : null;

      switch (rule.op) {
        case 'is_empty': {
          return value === null;
        }
        case 'is_not_empty': {
          return value !== null;
        }
        case 'is': {
          return target === null ? true : value === target;
        }
        case 'before': {
          return target === null ? true : value !== null && value < target;
        }
        case 'after': {
          return target === null ? true : value !== null && value > target;
        }
        default: {
          return true;
        }
      }
    }
    default: {
      return true;
    }
  }
}

function rowSearchText(
  row: DatabaseRow,
  properties: DatabaseProperties
): string {
  const parts: string[] = [];

  if (row.title) parts.push(row.title);

  for (let i = 1; i < properties.length; i++) {
    const property = properties[i];
    if (property.type === 'title') continue;

    const cell = readCell(property, row.cells[property.id], row);

    switch (cell.type) {
      case 'created-time':
      case 'date':
      case 'edited-time':
      case 'text':
      case 'url': {
        if (cell.value) parts.push(cell.value);
        break;
      }
      case 'files':
      case 'person': {
        for (const entry of cell.value) parts.push(entry);
        break;
      }
      case 'number': {
        if (cell.value !== null) parts.push(String(cell.value));
        break;
      }
      case 'select':
      case 'status': {
        if (cell.value) parts.push(cell.value.name);
        break;
      }
      case 'multi-select': {
        for (const option of cell.value) parts.push(option.name);
        break;
      }
      case 'checkbox': {
        break;
      }
    }
  }

  return parts.join('\n').toLowerCase();
}

function compareByProperty(
  a: DatabaseRow,
  b: DatabaseRow,
  property: DatabaseProperties[number],
  direction: SortDirection
): number {
  const dir = direction === 'asc' ? 1 : -1;

  if (property.type === 'title') {
    const av = a.title?.trim() ?? '';
    const bv = b.title?.trim() ?? '';
    if (!av && !bv) return 0;
    if (!av) return 1;
    if (!bv) return -1;

    return av.localeCompare(bv, undefined, { sensitivity: 'base' }) * dir;
  }

  const ac = readCell(property, a.cells[property.id], a);
  const bc = readCell(property, b.cells[property.id], b);

  if (ac.type === 'checkbox' && bc.type === 'checkbox') {
    if (ac.value === bc.value) return 0;

    return (ac.value ? 1 : -1) * dir;
  }

  if (ac.type === 'number' && bc.type === 'number') {
    if (ac.value === null && bc.value === null) return 0;
    if (ac.value === null) return 1;
    if (bc.value === null) return -1;

    return (ac.value - bc.value) * dir;
  }

  if (
    (ac.type === 'select' && bc.type === 'select') ||
    (ac.type === 'status' && bc.type === 'status')
  ) {
    const ai = ac.value
      ? property.options.findIndex((o) => o.id === ac.value?.id)
      : -1;
    const bi = bc.value
      ? property.options.findIndex((o) => o.id === bc.value?.id)
      : -1;
    if (ai === -1 && bi === -1) return 0;
    if (ai === -1) return 1;
    if (bi === -1) return -1;

    return (ai - bi) * dir;
  }

  if (ac.type === 'multi-select' && bc.type === 'multi-select') {
    const ai = ac.value[0]
      ? property.options.findIndex((o) => o.id === ac.value[0]?.id)
      : -1;
    const bi = bc.value[0]
      ? property.options.findIndex((o) => o.id === bc.value[0]?.id)
      : -1;
    if (ai === -1 && bi === -1) return 0;
    if (ai === -1) return 1;
    if (bi === -1) return -1;

    return (ai - bi) * dir;
  }

  if (
    (ac.type === 'person' && bc.type === 'person') ||
    (ac.type === 'files' && bc.type === 'files')
  ) {
    const av = ac.value.join(', ');
    const bv = bc.value.join(', ');
    if (!av && !bv) return 0;
    if (!av) return 1;
    if (!bv) return -1;

    return av.localeCompare(bv, undefined, { sensitivity: 'base' }) * dir;
  }

  if (
    (ac.type === 'date' && bc.type === 'date') ||
    (ac.type === 'created-time' && bc.type === 'created-time') ||
    (ac.type === 'edited-time' && bc.type === 'edited-time') ||
    (ac.type === 'text' && bc.type === 'text') ||
    (ac.type === 'url' && bc.type === 'url')
  ) {
    const av = ac.value?.trim() ?? '';
    const bv = bc.value?.trim() ?? '';
    if (!av && !bv) return 0;
    if (!av) return 1;
    if (!bv) return -1;

    if (
      ac.type === 'date' ||
      ac.type === 'created-time' ||
      ac.type === 'edited-time'
    ) {
      return (av < bv ? -1 : av > bv ? 1 : 0) * dir;
    }

    return av.localeCompare(bv, undefined, { sensitivity: 'base' }) * dir;
  }

  return 0;
}

/** Filter and sort database rows using a view's rules and optional search text. */
export function applyViewQuery(
  rows: readonly DatabaseRow[],
  properties: DatabaseProperties,
  view: Pick<DatabaseView, 'config'>,
  options?: {
    pinnedRowIds?: ReadonlySet<string>;
    searchQuery?: string;
  }
): readonly DatabaseRow[] {
  const byId = new Map(properties.map((property) => [property.id, property]));
  const activeFilters = view.config.filters.filter((rule) => {
    const property = byId.get(rule.propertyId);

    return property !== undefined && !isIncompleteFilter(rule);
  });
  const activeSorts = view.config.sorts.filter((rule) =>
    byId.has(rule.propertyId)
  );
  const query = options?.searchQuery?.trim().toLowerCase() ?? '';
  const pinned = options?.pinnedRowIds;

  let result: readonly DatabaseRow[] = rows;

  if (activeFilters.length > 0 || query.length > 0) {
    result = rows.filter((row) => {
      if (pinned?.has(row.id)) return true;

      if (activeFilters.length > 0) {
        const matches =
          view.config.filterMode === 'or'
            ? activeFilters.some((rule) => {
                const property = byId.get(rule.propertyId);

                return property ? matchesFilter(row, property, rule) : false;
              })
            : activeFilters.every((rule) => {
                const property = byId.get(rule.propertyId);

                return property ? matchesFilter(row, property, rule) : true;
              });

        if (!matches) return false;
      }

      if (query.length > 0 && !rowSearchText(row, properties).includes(query)) {
        return false;
      }

      return true;
    });
  }

  if (activeSorts.length === 0) return result;

  const baseOrder = new Map(rows.map((row, index) => [row.id, index]));

  return [...result].sort((a, b) => {
    for (const sort of activeSorts) {
      const property = byId.get(sort.propertyId);
      if (!property) continue;

      const delta = compareByProperty(a, b, property, sort.direction);

      if (delta !== 0) return delta;
    }

    return (baseOrder.get(a.id) ?? 0) - (baseOrder.get(b.id) ?? 0);
  });
}

/** Derive initial row title and cell values that satisfy active equality filters when adding a row. */
export function defaultRowValuesForFilters(
  properties: DatabaseProperties,
  view: Pick<DatabaseView, 'config'>
): { cells: Record<string, Cell>; title?: string } {
  if (view.config.filterMode !== 'and') return { cells: {} };

  const byId = new Map(properties.map((property) => [property.id, property]));
  const cells: Record<string, Cell> = {};
  const conflicted = new Set<string>();
  let title: string | undefined;
  let titleConflict = false;

  for (const rule of view.config.filters) {
    if (isIncompleteFilter(rule)) continue;

    const property = byId.get(rule.propertyId);
    if (!property) continue;

    if (property.type === 'title') {
      if (
        rule.op === 'is' &&
        typeof rule.value === 'string' &&
        rule.value.trim().length > 0 &&
        rule.value.length <= MAX_TITLE_LENGTH &&
        isStorableText(rule.value)
      ) {
        if (title !== undefined && title !== rule.value) {
          titleConflict = true;
        } else {
          title = rule.value;
        }
      }
      continue;
    }

    let candidate: Cell | null = null;

    switch (property.type) {
      case 'text':
      case 'url': {
        if (rule.op === 'is' && typeof rule.value === 'string') {
          try {
            candidate = parseCell(property, rule.value);
          } catch {
            candidate = null;
          }
        }
        break;
      }
      case 'number': {
        if (rule.op === 'eq') {
          const num =
            typeof rule.value === 'number'
              ? rule.value
              : typeof rule.value === 'string'
                ? Number(rule.value.replaceAll(',', '.'))
                : Number.NaN;
          if (Number.isFinite(num)) candidate = num === 0 ? 0 : num;
        }
        break;
      }
      case 'date': {
        if (
          rule.op === 'is' &&
          typeof rule.value === 'string' &&
          isDate(rule.value)
        ) {
          candidate = rule.value;
        }
        break;
      }
      case 'checkbox': {
        if (rule.op === 'is_checked') candidate = true;
        if (rule.op === 'is_unchecked' && cells[property.id] === true) {
          conflicted.add(property.id);
        }
        break;
      }
      case 'select':
      case 'status': {
        if (
          rule.op === 'is' &&
          typeof rule.value === 'string' &&
          property.options.some((option) => option.id === rule.value)
        ) {
          candidate = [rule.value];
        }
        break;
      }
      case 'person': {
        if (
          rule.op === 'contains' &&
          typeof rule.value === 'string' &&
          rule.value.trim().length > 0
        ) {
          candidate = [rule.value.trim()];
        }
        break;
      }
      case 'multi-select': {
        if (
          rule.op === 'contains' &&
          typeof rule.value === 'string' &&
          property.options.some((option) => option.id === rule.value)
        ) {
          const existing = Array.isArray(cells[property.id])
            ? (cells[property.id] as readonly string[])
            : [];
          candidate = existing.includes(rule.value)
            ? existing
            : [...existing, rule.value];
        }
        break;
      }
      case 'created-time':
      case 'edited-time':
      case 'files': {
        break;
      }
    }

    if (candidate === null) continue;

    if (property.type === 'multi-select') {
      cells[property.id] = candidate;
    } else if (
      property.id in cells &&
      JSON.stringify(cells[property.id]) !== JSON.stringify(candidate)
    ) {
      conflicted.add(property.id);
    } else {
      cells[property.id] = candidate;
    }
  }

  for (const id of conflicted) delete cells[id];

  return titleConflict || title === undefined ? { cells } : { cells, title };
}

/** Single lane of a board view holding its option key, label, color, and grouped rows. */
export type BoardColumn = {
  option: SelectOption | null;
  rows: readonly DatabaseRow[];
};

/** Partition rows into ordered `BoardColumn` lanes for a grouping select or status property. */
export function groupRows(
  rows: readonly DatabaseRow[],
  property: BoardProperty
): readonly BoardColumn[] {
  const byOption = new Map<string | null, DatabaseRow[]>([[null, []]]);

  for (const option of property.options) byOption.set(option.id, []);
  for (const row of rows) {
    const cell = readCell(property, row.cells[property.id], row);
    const optionId =
      cell.type === 'select' || cell.type === 'status'
        ? (cell.value?.id ?? null)
        : null;

    byOption.get(optionId)?.push(row);
  }

  return [null, ...property.options].map((option) => ({
    option,
    rows: byOption.get(option?.id ?? null) ?? [],
  }));
}

/** Named collapsible group produced by `groupRowsByProperty` for Table, List, and Gallery views. */
export type DatabaseRowGroup = {
  key: string | null;
  label: string;
  rows: readonly DatabaseRow[];
  valueForNewRow: Cell | null;
  color?: OptionColor;
  option?: SelectOption | null;
};

/** Partition rows into ordered collapsible groups for `select`, `status`, `person`, or `checkbox` properties. */
export function groupRowsByProperty(
  rows: readonly DatabaseRow[],
  property: GroupableProperty
): readonly DatabaseRowGroup[] {
  if (isBoardProperty(property)) {
    const columns = groupRows(rows, property);

    return [
      ...columns
        .filter((col) => col.option !== null)
        .map((col) => ({
          color: col.option?.color,
          key: col.option?.id ?? null,
          label: col.option?.name ?? `No ${property.name}`,
          option: col.option,
          rows: col.rows,
          valueForNewRow: col.option ? ([col.option.id] as const) : null,
        })),
      ...columns
        .filter((col) => col.option === null && col.rows.length > 0)
        .map((col) => ({
          key: null,
          label: `No ${property.name}`,
          option: null,
          rows: col.rows,
          valueForNewRow: null,
        })),
    ];
  }

  if (property.type === 'checkbox') {
    const checked: DatabaseRow[] = [];
    const unchecked: DatabaseRow[] = [];
    for (const row of rows) {
      if (readCell(property, row.cells[property.id], row).value === true) {
        checked.push(row);
      } else {
        unchecked.push(row);
      }
    }

    return [
      {
        color: 'green',
        key: 'checked',
        label: 'Checked',
        rows: checked,
        valueForNewRow: true,
      },
      {
        color: 'gray',
        key: 'unchecked',
        label: 'Unchecked',
        rows: unchecked,
        valueForNewRow: null,
      },
    ];
  }

  const byPerson = new Map<string, DatabaseRow[]>();
  const unassigned: DatabaseRow[] = [];

  for (const row of rows) {
    const cell = readCell(property, row.cells[property.id], row);
    const people = cell.type === 'person' ? cell.value : [];
    if (people.length === 0) {
      unassigned.push(row);
    } else {
      const lead = people[0];
      const bucket = byPerson.get(lead) ?? [];
      bucket.push(row);
      byPerson.set(lead, bucket);
    }
  }

  const groups: DatabaseRowGroup[] = [...byPerson.entries()]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    .map(([person, bucket]) => ({
      color: 'blue' as const,
      key: person,
      label: person,
      rows: bucket,
      valueForNewRow: [person] as const,
    }));

  if (unassigned.length > 0 || groups.length === 0) {
    groups.push({
      color: 'gray',
      key: null,
      label: `No ${property.name}`,
      rows: unassigned,
      valueForNewRow: null,
    });
  }

  return groups;
}
