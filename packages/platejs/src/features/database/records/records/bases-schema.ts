import { isRecord } from '../../../../internal/engine-kit';
import type {
  BasesCalendarConfig,
  BasesChartConfig,
  BasesChartType,
  BasesFilterNode,
  BasesGalleryConfig,
  BasesGroupBy,
  BasesParseResult,
  BasesPivotConfig,
  BasesPropertyMeta,
  BasesQuerySpec,
  BasesSortRule,
  BasesTimelineConfig,
  BasesViewSpec,
  BasesViewType,
  TimelineZoomScale,
} from './bases-types';
import { MAX_YAML_DEPTH, parseYamlDocument } from './frontmatter';
import { extractFormulaDependencies, parseFormula } from './parser';
import {
  isBlockedPropertyKey,
  isDecimalValue,
  type FormulaDependency,
  type FormulaLimits,
  type LedgerSummaryKind,
} from './scalars';

function parseFilterNode(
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
  if (Array.isArray(raw)) {
    const children = raw
      .map((item) => parseFilterNode(item, diagnostics, depth + 1))
      .filter((item): item is BasesFilterNode => item !== undefined);
    return children.length > 0 ? { and: children } : undefined;
  }
  if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    if (Array.isArray(rec.and)) {
      const children = rec.and
        .map((item) => parseFilterNode(item, diagnostics, depth + 1))
        .filter((item): item is BasesFilterNode => item !== undefined);
      return { and: children };
    }
    if (Array.isArray(rec.or)) {
      const children = rec.or
        .map((item) => parseFilterNode(item, diagnostics, depth + 1))
        .filter((item): item is BasesFilterNode => item !== undefined);
      return { or: children };
    }
    if (Array.isArray(rec.not)) {
      const children = rec.not
        .map((item) => parseFilterNode(item, diagnostics, depth + 1))
        .filter((item): item is BasesFilterNode => item !== undefined);
      return { not: children };
    }
    if (typeof rec.not === 'string') {
      return { not: [rec.not] };
    }
  }
  return undefined;
}

const VALID_VIEW_TYPES = new Set<BasesViewType>([
  'board',
  'calendar',
  'cards',
  'chart',
  'gallery',
  'list',
  'pivot',
  'table',
  'timeline',
]);

const VALID_SUMMARY_KINDS = new Set<LedgerSummaryKind>([
  'avg',
  'count',
  'max',
  'min',
  'sum',
]);

function parsePositiveIntYaml(value: unknown): number | undefined {
  if (isDecimalValue(value)) {
    const parsed = Number.parseInt(value.value, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.trunc(value);
  }
  return undefined;
}

function parseSummaryKindYaml(value: unknown): LedgerSummaryKind | undefined {
  if (typeof value !== 'string') return undefined;
  const lower = value.trim().toLowerCase();
  if (lower === 'average' || lower === 'mean') return 'avg';
  return VALID_SUMMARY_KINDS.has(lower as LedgerSummaryKind)
    ? (lower as LedgerSummaryKind)
    : undefined;
}

function parseStringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function parseStringList(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out = value
    .filter((item): item is string => typeof item === 'string' && !!item.trim())
    .map((item) => item.trim());
  return out.length > 0 ? out : undefined;
}

/** Validates filter dependencies from `filter`, `limits` against safety and schema rules in the records formula and workbook engine. */
export function validateFilterDependencies(
  filter: BasesFilterNode | undefined,
  limits?: FormulaLimits
): Readonly<{ deps: readonly FormulaDependency[]; ok: boolean }> {
  if (!filter) return { deps: [], ok: true };
  const out: FormulaDependency[] = [];
  const seen = new Set<string>();
  let ok = true;
  const addAll = (deps: readonly FormulaDependency[]) => {
    for (const dep of deps) {
      const key = `${dep.kind}:${dep.sheet ?? ''}:${dep.refKind ?? ''}:${dep.name}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(dep);
      }
    }
  };
  const walk = (node: unknown, depth: number): void => {
    if (depth > MAX_YAML_DEPTH) {
      ok = false;
      return;
    }
    if (typeof node === 'string') {
      const parsed = parseFormula(node, limits);
      if (!parsed.ok) {
        ok = false;
        return;
      }
      addAll(extractFormulaDependencies(parsed.ast));
      return;
    }
    if (typeof node !== 'object' || node === null || Array.isArray(node)) {
      ok = false;
      return;
    }
    const rec = node as Record<string, unknown>;
    if ('and' in rec && Array.isArray(rec.and)) {
      for (const c of rec.and) walk(c, depth + 1);
    } else if ('or' in rec && Array.isArray(rec.or)) {
      for (const c of rec.or) walk(c, depth + 1);
    } else if ('not' in rec && Array.isArray(rec.not)) {
      for (const c of rec.not) walk(c, depth + 1);
    } else {
      ok = false;
    }
  };
  walk(filter, 0);
  return { deps: out, ok };
}

/** Extracts filter dependencies from `filter`, `limits` for dependency or static analysis in the records formula and workbook engine. */
export function extractFilterDependencies(
  filter: BasesFilterNode | undefined,
  limits?: FormulaLimits
): readonly FormulaDependency[] {
  return validateFilterDependencies(filter, limits).deps;
}

function parseTimelineConfigYaml(
  raw: unknown
): BasesTimelineConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const zoomRaw = parseStringField(raw.zoom)?.toLowerCase();
  const zoom: TimelineZoomScale | undefined =
    zoomRaw === 'day' ||
    zoomRaw === 'week' ||
    zoomRaw === 'month' ||
    zoomRaw === 'quarter'
      ? zoomRaw
      : undefined;
  const cascadeRaw = parseStringField(raw.cascadeMode)?.toLowerCase();
  const cascadeMode: 'auto' | 'highlight' | undefined =
    cascadeRaw === 'auto' || cascadeRaw === 'highlight'
      ? cascadeRaw
      : undefined;
  return {
    ...(cascadeMode ? { cascadeMode } : {}),
    ...(parseStringField(raw.colorField)
      ? { colorField: parseStringField(raw.colorField) }
      : {}),
    ...(parseStringField(raw.dependencyField)
      ? { dependencyField: parseStringField(raw.dependencyField) }
      : {}),
    ...(parseStringField(raw.endField)
      ? { endField: parseStringField(raw.endField) }
      : {}),
    ...(parseStringField(raw.milestoneField)
      ? { milestoneField: parseStringField(raw.milestoneField) }
      : {}),
    ...(parseStringField(raw.startField)
      ? { startField: parseStringField(raw.startField) }
      : {}),
    ...(parseStringField(raw.today)
      ? { today: parseStringField(raw.today) }
      : {}),
    ...(zoom ? { zoom } : {}),
  };
}

function parseCalendarConfigYaml(
  raw: unknown
): BasesCalendarConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const modeRaw = parseStringField(raw.mode)?.toLowerCase();
  const mode: 'month' | 'week' | undefined =
    modeRaw === 'month' || modeRaw === 'week' ? modeRaw : undefined;
  const wsRaw = parseStringField(raw.weekStart)?.toLowerCase();
  const weekStart: 'monday' | 'sunday' | undefined =
    wsRaw === 'monday' || wsRaw === 'sunday' ? wsRaw : undefined;
  const maxChipsPerDay = parsePositiveIntYaml(raw.maxChipsPerDay);
  return {
    ...(parseStringField(raw.anchorDate)
      ? { anchorDate: parseStringField(raw.anchorDate) }
      : {}),
    ...(parseStringField(raw.dateField)
      ? { dateField: parseStringField(raw.dateField) }
      : {}),
    ...(parseStringField(raw.endDateField)
      ? { endDateField: parseStringField(raw.endDateField) }
      : {}),
    ...(maxChipsPerDay !== undefined ? { maxChipsPerDay } : {}),
    ...(mode ? { mode } : {}),
    ...(parseStringField(raw.month)
      ? { month: parseStringField(raw.month) }
      : {}),
    ...(weekStart ? { weekStart } : {}),
  };
}

function parseGalleryConfigYaml(raw: unknown): BasesGalleryConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const arRaw = parseStringField(raw.aspectRatio);
  const aspectRatio: '1:1' | '16:9' | '4:3' | undefined =
    arRaw === '16:9' || arRaw === '4:3' || arRaw === '1:1' ? arRaw : undefined;
  const fitRaw = parseStringField(raw.fit)?.toLowerCase();
  const fit: 'contain' | 'cover' | undefined =
    fitRaw === 'contain' || fitRaw === 'cover' ? fitRaw : undefined;
  return {
    ...(aspectRatio ? { aspectRatio } : {}),
    ...(parseStringField(raw.coverField)
      ? { coverField: parseStringField(raw.coverField) }
      : {}),
    ...(fit ? { fit } : {}),
  };
}

function parsePivotConfigYaml(raw: unknown): BasesPivotConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const rowFields = parseStringList(raw.rowFields);
  if (!rowFields) return undefined;
  const colFields = parseStringList(raw.colFields);
  const agg = parseSummaryKindYaml(raw.agg) ?? 'count';
  const maxCells = parsePositiveIntYaml(raw.maxCells);
  return {
    agg,
    ...(colFields ? { colFields } : {}),
    ...(maxCells !== undefined ? { maxCells } : {}),
    rowFields,
    ...(typeof raw.showColTotals === 'boolean'
      ? { showColTotals: raw.showColTotals }
      : {}),
    ...(typeof raw.showGrandTotal === 'boolean'
      ? { showGrandTotal: raw.showGrandTotal }
      : {}),
    ...(typeof raw.showRowTotals === 'boolean'
      ? { showRowTotals: raw.showRowTotals }
      : {}),
    ...(parseStringField(raw.valueField)
      ? { valueField: parseStringField(raw.valueField) }
      : {}),
  };
}

function parseChartConfigYaml(raw: unknown): BasesChartConfig | undefined {
  if (!isRecord(raw)) return undefined;
  const xField = parseStringField(raw.xField);
  if (!xField) return undefined;
  const typeRaw = parseStringField(raw.chartType)?.toLowerCase();
  const chartType: BasesChartType =
    typeRaw === 'line' || typeRaw === 'donut' ? typeRaw : 'bar';
  const agg = parseSummaryKindYaml(raw.agg) ?? 'count';
  const maxBuckets = parsePositiveIntYaml(raw.maxBuckets);
  return {
    agg,
    chartType,
    ...(typeof raw.cumulative === 'boolean'
      ? { cumulative: raw.cumulative }
      : {}),
    ...(typeof raw.horizontal === 'boolean'
      ? { horizontal: raw.horizontal }
      : {}),
    ...(maxBuckets !== undefined ? { maxBuckets } : {}),
    xField,
    ...(parseStringField(raw.yField)
      ? { yField: parseStringField(raw.yField) }
      : {}),
  };
}

/** Parses and validates bases query spec from `yaml` for the records formula and workbook engine. */
export function parseBasesQuerySpec(yaml: string): BasesParseResult {
  const { diagnostics, value } = parseYamlDocument(yaml);
  const formulas: Record<string, string> = {};
  const properties: Record<string, BasesPropertyMeta> = {};
  const summaries: Record<string, string> = {};

  if (
    value.formulas &&
    typeof value.formulas === 'object' &&
    !Array.isArray(value.formulas)
  ) {
    for (const [key, rawExpr] of Object.entries(
      value.formulas as Record<string, unknown>
    )) {
      if (isBlockedPropertyKey(key)) continue;
      let expr: string | null = null;
      if (typeof rawExpr === 'string') {
        expr = rawExpr;
      } else if (isDecimalValue(rawExpr)) {
        expr = rawExpr.value;
      } else if (typeof rawExpr === 'boolean' || typeof rawExpr === 'number') {
        expr = String(rawExpr);
      }
      if (expr === null) continue;
      const parsed = parseFormula(expr);
      if (!parsed.ok) {
        diagnostics.push(`Invalid formula "${key}": ${parsed.message}`);
      }
      formulas[key] = expr;
    }
  }

  if (
    value.properties &&
    typeof value.properties === 'object' &&
    !Array.isArray(value.properties)
  ) {
    for (const [key, meta] of Object.entries(
      value.properties as Record<string, unknown>
    )) {
      if (isBlockedPropertyKey(key) || !meta || typeof meta !== 'object') {
        continue;
      }
      const m = meta as Record<string, unknown>;
      properties[key] = {
        ...(typeof m.displayName === 'string'
          ? { displayName: m.displayName }
          : {}),
        ...(typeof m.format === 'string' ? { format: m.format } : {}),
      };
    }
  }

  if (
    value.summaries &&
    typeof value.summaries === 'object' &&
    !Array.isArray(value.summaries)
  ) {
    for (const [key, expr] of Object.entries(
      value.summaries as Record<string, unknown>
    )) {
      if (isBlockedPropertyKey(key) || typeof expr !== 'string') continue;
      summaries[key] = expr;
    }
  }

  const globalFilters = parseFilterNode(value.filters, diagnostics);
  const views: BasesViewSpec[] = [];

  if (Array.isArray(value.views)) {
    for (const rawView of value.views) {
      if (!rawView || typeof rawView !== 'object' || Array.isArray(rawView)) {
        continue;
      }
      const v = rawView as Record<string, unknown>;
      const rawType =
        typeof v.type === 'string' ? v.type.toLowerCase() : 'table';
      const normalizedType: BasesViewType = VALID_VIEW_TYPES.has(
        rawType as BasesViewType
      )
        ? (rawType as BasesViewType)
        : rawType === 'kanban'
          ? 'board'
          : rawType === 'gantt'
            ? 'timeline'
            : 'table';
      if (
        !VALID_VIEW_TYPES.has(rawType as BasesViewType) &&
        rawType !== 'kanban' &&
        rawType !== 'gantt'
      ) {
        diagnostics.push(
          `Unsupported view type "${rawType}", falling back to table`
        );
      }

      const name =
        typeof v.name === 'string' && v.name.trim()
          ? v.name.trim()
          : `${normalizedType[0].toUpperCase()}${normalizedType.slice(1)}`;

      const order = Array.isArray(v.order)
        ? v.order.filter((item): item is string => typeof item === 'string')
        : undefined;

      let groupBy: BasesGroupBy | undefined;
      if (typeof v.groupBy === 'string' && v.groupBy.trim()) {
        groupBy = { direction: 'asc', property: v.groupBy.trim() };
      } else if (
        v.groupBy &&
        typeof v.groupBy === 'object' &&
        !Array.isArray(v.groupBy)
      ) {
        const gb = v.groupBy as Record<string, unknown>;
        if (typeof gb.property === 'string' && gb.property.trim()) {
          groupBy = {
            direction:
              typeof gb.direction === 'string' &&
              gb.direction.toLowerCase() === 'desc'
                ? 'desc'
                : 'asc',
            property: gb.property.trim(),
          };
        }
      }

      const sort: BasesSortRule[] = [];
      if (Array.isArray(v.sort)) {
        for (const rawSort of v.sort) {
          if (typeof rawSort === 'string' && rawSort.trim()) {
            sort.push({ direction: 'asc', property: rawSort.trim() });
          } else if (
            rawSort &&
            typeof rawSort === 'object' &&
            !Array.isArray(rawSort)
          ) {
            const sr = rawSort as Record<string, unknown>;
            if (typeof sr.property === 'string' && sr.property.trim()) {
              sort.push({
                direction:
                  typeof sr.direction === 'string' &&
                  sr.direction.toLowerCase() === 'desc'
                    ? 'desc'
                    : 'asc',
                property: sr.property.trim(),
              });
            }
          }
        }
      }

      let limit: number | undefined;
      if (isDecimalValue(v.limit)) {
        const parsedLim = Number.parseInt(v.limit.value, 10);
        if (Number.isFinite(parsedLim) && parsedLim > 0) limit = parsedLim;
      } else if (
        typeof v.limit === 'number' &&
        Number.isFinite(v.limit) &&
        v.limit > 0
      ) {
        limit = Math.trunc(v.limit);
      }

      let viewSummaries: Record<string, string> | undefined;
      if (
        v.summaries &&
        typeof v.summaries === 'object' &&
        !Array.isArray(v.summaries)
      ) {
        viewSummaries = {};
        for (const [k, sVal] of Object.entries(
          v.summaries as Record<string, unknown>
        )) {
          if (!isBlockedPropertyKey(k) && typeof sVal === 'string') {
            viewSummaries[k] = sVal;
          }
        }
      }

      const timelineConfig = parseTimelineConfigYaml(v.timeline);
      const calendarConfig = parseCalendarConfigYaml(v.calendar);
      const galleryConfig = parseGalleryConfigYaml(v.gallery);
      const pivotConfig = parsePivotConfigYaml(v.pivot);
      const chartConfig = parseChartConfigYaml(v.chart);

      views.push({
        ...(calendarConfig ? { calendar: calendarConfig } : {}),
        ...(chartConfig ? { chart: chartConfig } : {}),
        ...(v.filters !== undefined
          ? { filters: parseFilterNode(v.filters, diagnostics) }
          : {}),
        ...(galleryConfig ? { gallery: galleryConfig } : {}),
        ...(groupBy ? { groupBy } : {}),
        ...(limit !== undefined ? { limit } : {}),
        name,
        ...(order ? { order } : {}),
        ...(pivotConfig ? { pivot: pivotConfig } : {}),
        ...(sort.length > 0 ? { sort } : {}),
        ...(viewSummaries ? { summaries: viewSummaries } : {}),
        ...(timelineConfig ? { timeline: timelineConfig } : {}),
        type: normalizedType,
      });
    }
  }

  if (views.length === 0) {
    views.push({ name: 'Table', type: 'table' });
  }

  return {
    diagnostics,
    ok: diagnostics.length === 0,
    spec: {
      ...(globalFilters !== undefined ? { filters: globalFilters } : {}),
      formulas,
      properties,
      summaries,
      views,
    },
  };
}

function isValidBasesFilter(value: unknown, depth = 0): boolean {
  if (depth > MAX_YAML_DEPTH) return false;
  if (typeof value === 'string') return true;
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1) return false;
  const key = keys[0];
  if (key !== 'and' && key !== 'or' && key !== 'not') return false;
  const arr = value[key];
  return (
    Array.isArray(arr) &&
    arr.every((item) => isValidBasesFilter(item, depth + 1))
  );
}

export function hasBlockedPathKey(raw: string): boolean {
  if (!raw || isBlockedPropertyKey(raw)) return true;
  return raw.split('.').some((seg) => !seg || isBlockedPropertyKey(seg));
}

/** Extracts view dependencies from `view` for dependency or static analysis in the records formula and workbook engine. */
export function extractViewDependencies(
  view: BasesViewSpec
): readonly string[] {
  const deps = new Set<string>();
  const add = (field: string | undefined) => {
    if (field && !hasBlockedPathKey(field)) deps.add(field);
  };
  for (const s of view.sort ?? []) add(s.property);
  if (view.groupBy) add(view.groupBy.property);
  for (const col of Object.keys(view.summaries ?? {})) add(col);
  if (view.timeline) {
    add(view.timeline.startField);
    add(view.timeline.endField);
    add(view.timeline.dependencyField);
    add(view.timeline.colorField);
    add(view.timeline.milestoneField);
  }
  if (view.calendar) {
    add(view.calendar.dateField);
    add(view.calendar.endDateField);
  }
  if (view.gallery) {
    add(view.gallery.coverField);
  }
  if (view.pivot) {
    for (const f of view.pivot.rowFields) add(f);
    for (const f of view.pivot.colFields ?? []) add(f);
    add(view.pivot.valueField);
  }
  if (view.chart) {
    add(view.chart.xField);
    add(view.chart.yField);
  }
  return [...deps];
}

/** Returns whether the given input satisfies the valid bases query spec check in the records formula and workbook engine. */
export function isValidBasesQuerySpec(value: unknown): value is BasesQuerySpec {
  if (!isRecord(value)) return false;
  if (!Array.isArray(value.views) || value.views.length === 0) return false;
  if (value.filters !== undefined && !isValidBasesFilter(value.filters)) {
    return false;
  }
  if (value.formulas !== undefined) {
    if (!isRecord(value.formulas)) return false;
    for (const [k, v] of Object.entries(value.formulas)) {
      if (isBlockedPropertyKey(k) || typeof v !== 'string') return false;
    }
  }
  if (value.summaries !== undefined) {
    if (!isRecord(value.summaries)) return false;
    for (const [k, v] of Object.entries(value.summaries)) {
      if (hasBlockedPathKey(k) || typeof v !== 'string') return false;
    }
  }
  if (value.properties !== undefined) {
    if (!isRecord(value.properties)) return false;
    for (const [k, meta] of Object.entries(value.properties)) {
      if (hasBlockedPathKey(k) || !isRecord(meta)) return false;
      if (
        meta.displayName !== undefined &&
        typeof meta.displayName !== 'string'
      ) {
        return false;
      }
      if (meta.format !== undefined && typeof meta.format !== 'string') {
        return false;
      }
    }
  }
  for (const view of value.views) {
    if (!isRecord(view)) return false;
    if (typeof view.name !== 'string' || !view.name) return false;
    if (!VALID_VIEW_TYPES.has(view.type as BasesViewType)) {
      return false;
    }
    if (view.timeline !== undefined) {
      if (!isRecord(view.timeline)) return false;
      for (const fKey of [
        'startField',
        'endField',
        'dependencyField',
        'colorField',
        'milestoneField',
      ] as const) {
        const fv = view.timeline[fKey];
        if (
          fv !== undefined &&
          (typeof fv !== 'string' || hasBlockedPathKey(fv))
        ) {
          return false;
        }
      }
      if (
        view.timeline.zoom !== undefined &&
        view.timeline.zoom !== 'day' &&
        view.timeline.zoom !== 'week' &&
        view.timeline.zoom !== 'month' &&
        view.timeline.zoom !== 'quarter'
      ) {
        return false;
      }
      if (
        view.timeline.cascadeMode !== undefined &&
        view.timeline.cascadeMode !== 'auto' &&
        view.timeline.cascadeMode !== 'highlight'
      ) {
        return false;
      }
      if (
        view.timeline.today !== undefined &&
        typeof view.timeline.today !== 'string'
      ) {
        return false;
      }
    }
    if (view.calendar !== undefined) {
      if (!isRecord(view.calendar)) return false;
      for (const fKey of ['dateField', 'endDateField'] as const) {
        const fv = view.calendar[fKey];
        if (
          fv !== undefined &&
          (typeof fv !== 'string' || hasBlockedPathKey(fv))
        ) {
          return false;
        }
      }
      if (
        view.calendar.mode !== undefined &&
        view.calendar.mode !== 'month' &&
        view.calendar.mode !== 'week'
      ) {
        return false;
      }
      if (
        view.calendar.weekStart !== undefined &&
        view.calendar.weekStart !== 'monday' &&
        view.calendar.weekStart !== 'sunday'
      ) {
        return false;
      }
      if (
        view.calendar.month !== undefined &&
        typeof view.calendar.month !== 'string'
      ) {
        return false;
      }
      if (
        view.calendar.anchorDate !== undefined &&
        typeof view.calendar.anchorDate !== 'string'
      ) {
        return false;
      }
      if (
        view.calendar.maxChipsPerDay !== undefined &&
        (typeof view.calendar.maxChipsPerDay !== 'number' ||
          !Number.isFinite(view.calendar.maxChipsPerDay) ||
          view.calendar.maxChipsPerDay < 1)
      ) {
        return false;
      }
    }
    if (view.gallery !== undefined) {
      if (!isRecord(view.gallery)) return false;
      if (
        view.gallery.coverField !== undefined &&
        (typeof view.gallery.coverField !== 'string' ||
          hasBlockedPathKey(view.gallery.coverField))
      ) {
        return false;
      }
      if (
        view.gallery.aspectRatio !== undefined &&
        view.gallery.aspectRatio !== '16:9' &&
        view.gallery.aspectRatio !== '4:3' &&
        view.gallery.aspectRatio !== '1:1'
      ) {
        return false;
      }
      if (
        view.gallery.fit !== undefined &&
        view.gallery.fit !== 'cover' &&
        view.gallery.fit !== 'contain'
      ) {
        return false;
      }
    }
    if (view.pivot !== undefined) {
      if (!isRecord(view.pivot)) return false;
      if (
        !Array.isArray(view.pivot.rowFields) ||
        view.pivot.rowFields.length === 0 ||
        !view.pivot.rowFields.every(
          (f) => typeof f === 'string' && !hasBlockedPathKey(f)
        )
      ) {
        return false;
      }
      if (
        view.pivot.colFields !== undefined &&
        (!Array.isArray(view.pivot.colFields) ||
          !view.pivot.colFields.every(
            (f) => typeof f === 'string' && !hasBlockedPathKey(f)
          ))
      ) {
        return false;
      }
      if (
        view.pivot.valueField !== undefined &&
        (typeof view.pivot.valueField !== 'string' ||
          hasBlockedPathKey(view.pivot.valueField))
      ) {
        return false;
      }
      if (!VALID_SUMMARY_KINDS.has(view.pivot.agg as LedgerSummaryKind)) {
        return false;
      }
      if (
        view.pivot.maxCells !== undefined &&
        (typeof view.pivot.maxCells !== 'number' ||
          !Number.isFinite(view.pivot.maxCells) ||
          view.pivot.maxCells < 1)
      ) {
        return false;
      }
    }
    if (view.chart !== undefined) {
      if (!isRecord(view.chart)) return false;
      if (
        typeof view.chart.xField !== 'string' ||
        hasBlockedPathKey(view.chart.xField)
      ) {
        return false;
      }
      if (
        view.chart.yField !== undefined &&
        (typeof view.chart.yField !== 'string' ||
          hasBlockedPathKey(view.chart.yField))
      ) {
        return false;
      }
      if (
        view.chart.chartType !== 'bar' &&
        view.chart.chartType !== 'line' &&
        view.chart.chartType !== 'donut'
      ) {
        return false;
      }
      if (!VALID_SUMMARY_KINDS.has(view.chart.agg as LedgerSummaryKind)) {
        return false;
      }
      if (
        view.chart.maxBuckets !== undefined &&
        (typeof view.chart.maxBuckets !== 'number' ||
          !Number.isFinite(view.chart.maxBuckets) ||
          view.chart.maxBuckets < 1)
      ) {
        return false;
      }
    }
    if (view.filters !== undefined && !isValidBasesFilter(view.filters)) {
      return false;
    }
    if (
      view.order !== undefined &&
      (!Array.isArray(view.order) ||
        !view.order.every(
          (c) => typeof c === 'string' && !hasBlockedPathKey(c)
        ))
    ) {
      return false;
    }
    if (
      view.limit !== undefined &&
      (typeof view.limit !== 'number' ||
        !Number.isFinite(view.limit) ||
        view.limit < 0)
    ) {
      return false;
    }
    if (view.sort !== undefined) {
      if (!Array.isArray(view.sort)) return false;
      for (const s of view.sort) {
        if (
          !isRecord(s) ||
          typeof s.property !== 'string' ||
          hasBlockedPathKey(s.property) ||
          (s.direction !== 'asc' && s.direction !== 'desc')
        ) {
          return false;
        }
      }
    }
    if (
      view.groupBy !== undefined &&
      (!isRecord(view.groupBy) ||
        typeof view.groupBy.property !== 'string' ||
        hasBlockedPathKey(view.groupBy.property) ||
        (view.groupBy.direction !== 'asc' && view.groupBy.direction !== 'desc'))
    ) {
      return false;
    }
    if (view.summaries !== undefined) {
      if (!isRecord(view.summaries)) return false;
      for (const [k, v] of Object.entries(view.summaries)) {
        if (hasBlockedPathKey(k) || typeof v !== 'string') return false;
      }
    }
  }
  return true;
}
