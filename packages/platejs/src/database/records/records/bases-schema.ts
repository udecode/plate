import { isRecord } from '../../../internal/engine-kit';
import type {
  BasesChartConfig,
  BasesFilterNode,
  BasesParseResult,
  BasesPropertyMeta,
  BasesQuerySpec,
  BasesSortRule,
  BasesViewSpec,
  BasesViewType,
} from './bases-types';
import {
  isOneOf,
  isText,
  listOf,
  mapOf,
  optional,
  shapeOf,
  type Check,
} from './checks';
import { MAX_YAML_DEPTH, parseYamlDocument, YamlDecimal } from './frontmatter';
import { extractFormulaDependencies, parseFormula } from './parser';
import {
  formatFormulaScalar,
  isBlockedPropertyKey,
  type FormulaDependency,
  type FormulaLimits,
} from './scalars';

const VIEW_TYPES: readonly BasesViewType[] = [
  'board',
  'calendar',
  'cards',
  'chart',
  'gallery',
  'list',
  'pivot',
  'table',
  'timeline',
];
const VIEW_ALIASES: Readonly<Record<string, BasesViewType>> = {
  gantt: 'timeline',
  kanban: 'board',
};
const AGGREGATES = ['avg', 'count', 'max', 'min', 'sum'];
const AGGREGATE_ALIASES: Readonly<Record<string, string>> = {
  average: 'avg',
  mean: 'avg',
};

/** What a key of a view config holds. A list has the words that the key allows. */
type Setting =
  | 'count'
  | 'field'
  | 'fields'
  | 'flag'
  | 'text'
  | readonly string[];
type ConfigKind = 'calendar' | 'chart' | 'gallery' | 'pivot' | 'timeline';
/** In the order in which a view reads its fields. A row without a title shows the first of them that has text. */
const CONFIGS: Readonly<Record<ConfigKind, Readonly<Record<string, Setting>>>> =
  {
    timeline: {
      startField: 'field',
      endField: 'field',
      dependencyField: 'field',
      colorField: 'field',
      milestoneField: 'field',
      cascadeMode: ['auto', 'highlight'],
      today: 'text',
      zoom: ['day', 'month', 'quarter', 'week'],
    },
    calendar: {
      dateField: 'field',
      endDateField: 'field',
      anchorDate: 'text',
      maxChipsPerDay: 'count',
      mode: ['month', 'week'],
      month: 'text',
      weekStart: ['monday', 'sunday'],
    },
    gallery: {
      coverField: 'field',
      aspectRatio: ['1:1', '16:9', '4:3'],
      fit: ['contain', 'cover'],
    },
    pivot: {
      rowFields: 'fields',
      colFields: 'fields',
      valueField: 'field',
      agg: AGGREGATES,
      maxCells: 'count',
      showColTotals: 'flag',
      showGrandTotal: 'flag',
      showRowTotals: 'flag',
    },
    chart: {
      xField: 'field',
      yField: 'field',
      agg: AGGREGATES,
      chartType: ['bar', 'donut', 'line'],
      cumulative: 'flag',
      horizontal: 'flag',
      maxBuckets: 'count',
    },
  };
const CONFIG_KINDS = Object.keys(CONFIGS) as readonly ConfigKind[];
const DEFAULTS: Partial<Record<ConfigKind, Partial<BasesChartConfig>>> = {
  chart: { agg: 'count', chartType: 'bar' },
  pivot: { agg: 'count' },
};
const REQUIRED: Partial<Record<ConfigKind, readonly string[]>> = {
  chart: ['agg', 'chartType', 'xField'],
  pivot: ['agg', 'rowFields'],
};

/** The parts of an `and`, `or` or `not`. Null when the filter is none of them. */
function branchOf(filter: unknown) {
  if (!isRecord(filter)) return null;
  for (const kind of ['and', 'or', 'not'] as const) {
    const items: unknown = filter[kind];
    if (Array.isArray(items)) {
      return { items: items as readonly unknown[], kind };
    }
  }
  return null;
}
function parseFilter(
  raw: unknown,
  diagnostics: string[],
  depth = 0
): BasesFilterNode | undefined {
  if (depth > MAX_YAML_DEPTH) {
    diagnostics.push('Filter nesting depth exceeded');
    return undefined;
  }
  if (typeof raw === 'string') {
    const parsed = parseFormula(raw);
    if (!parsed.ok) {
      diagnostics.push(`Invalid filter expression "${raw}": ${parsed.message}`);
    }
    return raw;
  }
  const isList = Array.isArray(raw);
  const branch = isList ? { items: raw, kind: 'and' } : branchOf(raw);
  if (!branch) {
    return isRecord(raw) && typeof raw.not === 'string'
      ? { not: [raw.not] }
      : undefined;
  }
  const items = branch.items.flatMap(
    (item: unknown) => parseFilter(item, diagnostics, depth + 1) ?? []
  );
  if (isList && items.length === 0) return undefined;
  if (branch.kind === 'and') return { and: items };
  return branch.kind === 'or' ? { or: items } : { not: items };
}

/** Validates filter dependencies from `filter`, `limits` against safety and schema rules in the records formula and workbook engine. */
export function validateFilterDependencies(
  filter: BasesFilterNode | undefined,
  limits?: FormulaLimits
): Readonly<{ deps: readonly FormulaDependency[]; ok: boolean }> {
  const found = new Map<string, FormulaDependency>();
  const walk = (node: unknown, depth: number): boolean => {
    if (depth > MAX_YAML_DEPTH) return false;
    if (typeof node === 'string') {
      const parsed = parseFormula(node, limits);
      if (!parsed.ok) return false;
      for (const dep of extractFormulaDependencies(parsed.ast)) {
        const key = JSON.stringify([
          dep.kind,
          dep.sheet,
          dep.refKind,
          dep.name,
        ]);
        if (!found.has(key)) found.set(key, dep);
      }
      return true;
    }
    // Every part runs, because a caller also reads what a filter with a mistake depends on.
    const answers = branchOf(node)?.items.map((item) => walk(item, depth + 1));
    return answers?.every(Boolean) ?? false;
  };
  const ok = !filter || walk(filter, 0);
  return { deps: [...found.values()], ok };
}

/** Extracts filter dependencies from `filter`, `limits` for dependency or static analysis in the records formula and workbook engine. */
export const extractFilterDependencies = (
  filter: BasesFilterNode | undefined,
  limits?: FormulaLimits
): readonly FormulaDependency[] =>
  validateFilterDependencies(filter, limits).deps;

const textOf = (raw: unknown): string | undefined =>
  typeof raw === 'string' ? raw.trim() || undefined : undefined;
function countOf(raw: unknown): number | undefined {
  const count = raw instanceof YamlDecimal ? Number.parseInt(raw.value, 10) : 0;
  return count > 0 ? count : undefined;
}
function parseSetting(setting: Setting, raw: unknown) {
  switch (setting) {
    case 'field':
    case 'text': {
      return textOf(raw);
    }
    case 'fields': {
      const fields = Array.isArray(raw)
        ? raw.flatMap((item: unknown) => textOf(item) ?? [])
        : [];
      return fields.length > 0 ? fields : undefined;
    }
    case 'count': {
      return countOf(raw);
    }
    case 'flag': {
      return typeof raw === 'boolean' ? raw : undefined;
    }
    default: {
      const word = textOf(raw)?.toLowerCase() ?? '';
      const known =
        setting === AGGREGATES ? (AGGREGATE_ALIASES[word] ?? word) : word;
      return setting.includes(known) ? known : undefined;
    }
  }
}
function parseConfig(kind: ConfigKind, raw: unknown) {
  if (!isRecord(raw)) return undefined;
  const config: Record<string, unknown> = { ...DEFAULTS[kind] };
  for (const [key, setting] of Object.entries(CONFIGS[kind])) {
    const value = parseSetting(setting, raw[key]);
    if (value !== undefined) config[key] = value;
  }
  return REQUIRED[kind]?.some((key) => config[key] === undefined)
    ? undefined
    : config;
}
function parseRule(raw: unknown): BasesSortRule | undefined {
  const rule = isRecord(raw) ? raw : { property: raw };
  const property = textOf(rule.property);
  const isDesc = textOf(rule.direction)?.toLowerCase() === 'desc';
  return property
    ? { direction: isDesc ? 'desc' : 'asc', property }
    : undefined;
}
const entriesOf = (raw: unknown) =>
  isRecord(raw)
    ? Object.entries(raw).filter(([key]) => !isBlockedPropertyKey(key))
    : [];
const textsOf = (raw: unknown): Record<string, string> =>
  Object.fromEntries(
    entriesOf(raw).flatMap(([key, text]) =>
      typeof text === 'string' ? [[key, text]] : []
    )
  );

function parseView(
  raw: Readonly<Record<string, unknown>>,
  diagnostics: string[]
): BasesViewSpec {
  const named = typeof raw.type === 'string' ? raw.type.toLowerCase() : 'table';
  const known =
    VIEW_TYPES.find((name) => name === named) ??
    (Object.hasOwn(VIEW_ALIASES, named) ? VIEW_ALIASES[named] : undefined);
  if (!known) {
    diagnostics.push(`Unsupported view type "${named}", falling back to table`);
  }
  const type = known ?? 'table';
  const configs = CONFIG_KINDS.flatMap((kind) => {
    const config = parseConfig(kind, raw[kind]);
    return config ? [[kind, config]] : [];
  });
  const groupBy = parseRule(raw.groupBy);
  const limit = countOf(raw.limit);
  const sort = Array.isArray(raw.sort)
    ? raw.sort.flatMap((rule: unknown) => parseRule(rule) ?? [])
    : [];
  return {
    ...(Object.fromEntries(configs) as Pick<BasesViewSpec, ConfigKind>),
    ...(raw.filters === undefined
      ? {}
      : { filters: parseFilter(raw.filters, diagnostics) }),
    ...(groupBy ? { groupBy } : {}),
    ...(limit ? { limit } : {}),
    name: textOf(raw.name) ?? `${type[0].toUpperCase()}${type.slice(1)}`,
    ...(Array.isArray(raw.order)
      ? { order: raw.order.filter((key) => typeof key === 'string') }
      : {}),
    ...(sort.length > 0 ? { sort } : {}),
    ...(isRecord(raw.summaries) ? { summaries: textsOf(raw.summaries) } : {}),
    type,
  };
}

/** Parses and validates bases query spec from `yaml` for the records formula and workbook engine. */
export function parseBasesQuerySpec(yaml: string): BasesParseResult {
  const { diagnostics, value } = parseYamlDocument(yaml);
  const formulas: Record<string, string> = {};
  for (const [key, raw] of entriesOf(value.formulas)) {
    if (typeof raw === 'object' && !(raw instanceof YamlDecimal)) continue;
    const source = formatFormulaScalar(raw as boolean | string);
    const parsed = parseFormula(source);
    if (!parsed.ok) {
      diagnostics.push(`Invalid formula "${key}": ${parsed.message}`);
    }
    formulas[key] = source;
  }
  const properties: Record<string, BasesPropertyMeta> = {};
  for (const [key, meta] of entriesOf(value.properties)) {
    if (typeof meta !== 'object' || meta === null) continue;
    const { displayName, format } = textsOf(meta);
    properties[key] = {
      ...(displayName === undefined ? {} : { displayName }),
      ...(format === undefined ? {} : { format }),
    };
  }
  const filters = parseFilter(value.filters, diagnostics);
  const views = Array.isArray(value.views)
    ? value.views.filter(isRecord).map((view) => parseView(view, diagnostics))
    : [];
  return {
    diagnostics,
    ok: diagnostics.length === 0,
    spec: {
      ...(filters === undefined ? {} : { filters }),
      formulas,
      properties,
      summaries: textsOf(value.summaries),
      views: views.length > 0 ? views : [{ name: 'Table', type: 'table' }],
    },
  };
}

export const hasBlockedPathKey = (path: string): boolean =>
  isBlockedPropertyKey(path) ||
  path.split('.').some((key) => !key || isBlockedPropertyKey(key));
const isField = (value: unknown): value is string =>
  isText(value) && !hasBlockedPathKey(value);

/** Extracts view dependencies from `view` for dependency or static analysis in the records formula and workbook engine. */
export function extractViewDependencies(
  view: BasesViewSpec
): readonly string[] {
  const configured = CONFIG_KINDS.flatMap((kind) => {
    const config: Readonly<Record<string, unknown>> = view[kind] ?? {};
    return Object.entries(CONFIGS[kind]).flatMap(([key, setting]) =>
      setting === 'field' || setting === 'fields' ? config[key] : []
    );
  });
  const fields = [
    ...(view.sort ?? []).map(({ property }) => property),
    view.groupBy?.property,
    ...Object.keys(view.summaries ?? {}),
    ...configured,
  ];
  return [...new Set(fields.filter(isField))];
}

const isCount = (value: unknown, least: number) =>
  typeof value === 'number' && Number.isFinite(value) && value >= least;
const SETTINGS: Readonly<Record<Extract<Setting, string>, Check>> = {
  count: (value) => isCount(value, 1),
  field: isField,
  fields: (value) => listOf(isField)(value),
  // A view reads anything but `true` and `false` as the default.
  flag: () => true,
  text: isText,
};
const configShape = (kind: ConfigKind): Check => {
  const checks = Object.entries(CONFIGS[kind]).map(([key, setting]) => {
    const check =
      typeof setting === 'string' ? SETTINGS[setting] : isOneOf(setting);
    if (!REQUIRED[kind]?.includes(key)) return [key, optional(check)];
    const isList = setting === 'fields';
    return [key, isList ? listOf(isField, undefined, 1) : check];
  });
  return shapeOf(Object.fromEntries(checks));
};
function isValidFilter(filter: unknown, depth = 0): boolean {
  if (depth > MAX_YAML_DEPTH) return false;
  if (typeof filter === 'string') return true;
  const branch = branchOf(filter);
  return (
    branch !== null &&
    Object.keys(filter as object).length === 1 &&
    listOf((item) => isValidFilter(item, depth + 1))(branch.items)
  );
}
/** Returns whether the given input satisfies the valid bases query spec check in the records formula and workbook engine. */
export function isValidBasesQuerySpec(value: unknown): value is BasesQuerySpec {
  const isRule = shapeOf({
    direction: isOneOf(['asc', 'desc']),
    property: isField,
  });
  const filters = optional((filter) => isValidFilter(filter));
  const summaries = optional(mapOf(isField, isText));
  const configs = CONFIG_KINDS.map((kind) => [
    kind,
    optional(configShape(kind)),
  ]);
  const isView = shapeOf({
    ...Object.fromEntries(configs),
    filters,
    groupBy: optional(isRule),
    limit: optional((limit) => isCount(limit, 0)),
    name: (name) => isText(name) && name !== '',
    order: optional(SETTINGS.fields),
    sort: optional(listOf(isRule)),
    summaries,
    type: isOneOf(VIEW_TYPES),
  });
  const isMeta = shapeOf({
    displayName: optional(isText),
    format: optional(isText),
  });
  const isFreeKey: Check = (key) => isText(key) && !isBlockedPropertyKey(key);
  return shapeOf({
    filters,
    formulas: optional(mapOf(isFreeKey, isText)),
    properties: optional(mapOf(isField, isMeta)),
    summaries,
    views: listOf(isView, undefined, 1),
  })(value);
}
