import { sha256HexSync } from '../../../../internal/edge-crypto';
import {
  type AutofillCellMeta,
  type AutofillColumnSpec,
  type AutofillRowState,
  type AutoIdColumnConfig,
  type AutoIdSequenceState,
  canonicalStableJson,
  compareCodeUnits,
  type ConditionalColorOperator,
  type ConditionalColorResult,
  type ConditionalColorRule,
  type ConditionalColorToken,
  type DataSourceCellValue,
  type DataSourceColumnDef,
  type DataSourceRow,
  DEFAULT_AUTOFILL_MAX_TOKENS,
  DEFAULT_AUTOFILL_OUTPUT_CHARS,
  formatAutoId,
  formatCellDisplay,
  isBlockedFieldKey,
  isPlaceValue,
  type MapClusterProjection,
  type MapPinProjection,
  type MapViewConfig,
  type MapViewProjection,
  MAX_MAP_HEIGHT,
  MAX_MAP_WIDTH,
  MAX_MERCATOR_LAT,
  parseAutoIdNumber,
  type PlaceValue,
  type ProjectedLinkedRow,
  toNumericValue,
} from './autofill-01';

/** Runs backfill auto ids from `config`, `rows`, `field`, `state` within the edge-safe engine. */
export function backfillAutoIds(
  config: AutoIdColumnConfig,
  rows: readonly DataSourceRow[],
  field: string,
  state?: AutoIdSequenceState | null
): Readonly<{
  allocatedCount: number;
  nextState: AutoIdSequenceState;
  rows: readonly DataSourceRow[];
}> {
  const existingIds = rows.map((row) => row.cells[field]);
  const startAt = Math.max(1, Math.floor(config.startAt ?? 1));
  let nextNumber = Math.max(startAt, Math.floor(state?.nextNumber ?? startAt));
  const seen = new Set<number>();
  for (const raw of existingIds) {
    const parsed = parseAutoIdNumber(config, raw);
    if (parsed !== null) {
      seen.add(parsed);
      if (parsed >= nextNumber) {
        nextNumber = parsed + 1;
      }
    }
  }

  let allocatedCount = 0;
  const usedStrings = new Set<string>();
  const nextRows = rows.map((row) => {
    const current = row.cells[field];
    const parsed = parseAutoIdNumber(config, current);
    if (
      parsed !== null &&
      typeof current === 'string' &&
      !usedStrings.has(current.trim())
    ) {
      usedStrings.add(current.trim());
      return row;
    }
    while (seen.has(nextNumber)) {
      nextNumber += 1;
    }
    const id = formatAutoId(config, nextNumber);
    seen.add(nextNumber);
    usedStrings.add(id);
    nextNumber += 1;
    allocatedCount += 1;
    return {
      ...row,
      cells: {
        ...row.cells,
        [field]: id,
      },
    };
  });

  return {
    allocatedCount,
    nextState: { nextNumber },
    rows: nextRows,
  };
}

// --- Place property & Map projection ---

/** Parses and validates place value from `raw` for the edge-safe engine. */
export function parsePlaceValue(raw: unknown): PlaceValue | null {
  if (isPlaceValue(raw)) return raw;
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    const lat = toNumericValue(rec.lat);
    const lng = toNumericValue(rec.lng);
    if (
      lat === null ||
      lng === null ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      return null;
    }
    const label =
      typeof rec.label === 'string' && rec.label.trim()
        ? rec.label.trim()
        : `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    return {
      ...(typeof rec.address === 'string' && rec.address.trim()
        ? { address: rec.address.trim() }
        : {}),
      ...(typeof rec.country === 'string' && rec.country.trim()
        ? { country: rec.country.trim() }
        : {}),
      kind: 'place',
      label,
      lat,
      lng,
      ...(typeof rec.region === 'string' && rec.region.trim()
        ? { region: rec.region.trim() }
        : {}),
    };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const [coordsPart, ...labelParts] = trimmed.split('|');
    const match = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(
      coordsPart ?? ''
    );
    if (!match) return null;
    const lat = Number(match[1]);
    const lng = Number(match[2]);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      lat < -90 ||
      lat > 90 ||
      lng < -180 ||
      lng > 180
    ) {
      return null;
    }
    const label =
      labelParts.join('|').trim() || `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    return { kind: 'place', label, lat, lng };
  }
  return null;
}

/** Runs quantize place value from `place`, `decimals`, `stripAddress` within the edge-safe engine. */
export function quantizePlaceValue(
  place: PlaceValue,
  decimals: number,
  stripAddress = true
): PlaceValue {
  const clampedDecimals = Math.max(0, Math.min(6, Math.floor(decimals)));
  const factor = 10 ** clampedDecimals;
  const lat = Math.round(place.lat * factor) / factor;
  const lng = Math.round(place.lng * factor) / factor;
  const safeLabel = stripAddress
    ? place.region ||
      place.country ||
      `${lat.toFixed(clampedDecimals)}, ${lng.toFixed(clampedDecimals)}`
    : place.label;
  return {
    ...(place.country ? { country: place.country } : {}),
    ...(!stripAddress && place.address ? { address: place.address } : {}),
    kind: 'place',
    label: safeLabel,
    lat,
    lng,
    ...(place.region ? { region: place.region } : {}),
  };
}

function mercatorY(latDeg: number): number {
  const clamped = Math.max(
    -MAX_MERCATOR_LAT,
    Math.min(MAX_MERCATOR_LAT, latDeg)
  );
  const rad = (clamped * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

const VALID_COLOR_TOKENS = new Set<ConditionalColorToken>([
  'amber',
  'blue',
  'gray',
  'green',
  'pink',
  'purple',
  'red',
]);

function normalizeColorToken(raw: unknown): ConditionalColorToken {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase() as ConditionalColorToken;
    if (VALID_COLOR_TOKENS.has(lower)) return lower;
  }
  return 'blue';
}

/** Projects map view from `rows`, `config`, `colorMap` into a view-ready structure for the edge-safe engine. */
export function projectMapView(
  rows: readonly ProjectedLinkedRow[],
  config: MapViewConfig,
  colorMap?: ReadonlyMap<string, ConditionalColorResult>
): MapViewProjection {
  const width = Math.max(
    240,
    Math.min(MAX_MAP_WIDTH, Math.floor(config.width ?? 800))
  );
  const height = Math.max(
    180,
    Math.min(MAX_MAP_HEIGHT, Math.floor(config.height ?? 420))
  );
  const padX = Math.min(84, Math.round(width * 0.16));
  const padY = 40;
  const clusterRadius = Math.max(
    0,
    Math.min(120, Math.floor(config.clusterRadiusPx ?? 26))
  );

  const parsedEntries: Array<{
    color: ConditionalColorToken;
    label: string;
    place: PlaceValue;
    row: ProjectedLinkedRow;
  }> = [];
  const unmappedRowKeys: string[] = [];

  for (const row of rows) {
    let place: PlaceValue | null = null;
    if (config.placeField) {
      place = parsePlaceValue(row.cells[config.placeField]);
    } else if (config.latField && config.lngField) {
      const lat = toNumericValue(row.cells[config.latField]);
      const lng = toNumericValue(row.cells[config.lngField]);
      if (lat !== null && lng !== null) {
        const label = config.labelField
          ? formatCellDisplay(row.cells[config.labelField])
          : row.rowId;
        place = parsePlaceValue({ label, lat, lng });
      }
    }
    if (!place) {
      unmappedRowKeys.push(row.rowKey);
      continue;
    }
    const label =
      (config.labelField
        ? formatCellDisplay(row.cells[config.labelField])
        : '') ||
      place.label ||
      row.rowId;
    const rowColor = colorMap?.get(row.rowKey)?.rowColor ?? row.color.rowColor;
    const color =
      rowColor ??
      (config.colorField
        ? normalizeColorToken(row.cells[config.colorField])
        : 'blue');
    parsedEntries.push({ color, label, place, row });
  }

  const firstEntry = parsedEntries[0];
  if (!firstEntry) {
    return {
      bounds: null,
      clusters: [],
      height,
      pins: [],
      unmappedRowKeys,
      width,
    };
  }

  let minLat = firstEntry.place.lat;
  let maxLat = firstEntry.place.lat;
  let minLng = firstEntry.place.lng;
  let maxLng = firstEntry.place.lng;
  for (const entry of parsedEntries) {
    if (entry.place.lat < minLat) minLat = entry.place.lat;
    if (entry.place.lat > maxLat) maxLat = entry.place.lat;
    if (entry.place.lng < minLng) minLng = entry.place.lng;
    if (entry.place.lng > maxLng) maxLng = entry.place.lng;
  }

  const lngSpan = Math.max(0.5, maxLng - minLng);
  const minMy = mercatorY(minLat);
  const maxMy = mercatorY(maxLat);
  const mySpan = Math.max(0.01, maxMy - minMy);
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const pins: MapPinProjection[] = parsedEntries.map((entry) => {
    const nx = maxLng === minLng ? 0.5 : (entry.place.lng - minLng) / lngSpan;
    const ny =
      maxLat === minLat ? 0.5 : (maxMy - mercatorY(entry.place.lat)) / mySpan;
    const x = Math.round((padX + nx * innerW) * 10) / 10;
    const y = Math.round((padY + ny * innerH) * 10) / 10;
    return {
      color: entry.color,
      label: entry.label,
      lat: entry.place.lat,
      lng: entry.place.lng,
      place: entry.place,
      rowId: entry.row.rowId,
      rowKey: entry.row.rowKey,
      sourceId: entry.row.sourceId,
      sourceName: entry.row.sourceName,
      x,
      y,
    };
  });

  const clusters: MapClusterProjection[] = [];
  if (clusterRadius === 0) {
    for (const [i, pin] of pins.entries()) {
      clusters.push({
        color: pin.color,
        count: 1,
        id: `cluster-${i}`,
        label: pin.label,
        pins: [pin],
        x: pin.x,
        y: pin.y,
      });
    }
  } else {
    const buckets = new Map<string, MapPinProjection[]>();
    for (const pin of pins) {
      const gx = Math.floor(pin.x / clusterRadius);
      const gy = Math.floor(pin.y / clusterRadius);
      const key = `${gx},${gy}`;
      const list = buckets.get(key) ?? [];
      list.push(pin);
      buckets.set(key, list);
    }
    let idx = 0;
    for (const [, bucketPins] of buckets) {
      const firstPin = bucketPins[0];
      if (!firstPin) continue;
      const sumX = bucketPins.reduce((acc, p) => acc + p.x, 0);
      const sumY = bucketPins.reduce((acc, p) => acc + p.y, 0);
      const cx = Math.round((sumX / bucketPins.length) * 10) / 10;
      const cy = Math.round((sumY / bucketPins.length) * 10) / 10;
      clusters.push({
        color: firstPin.color,
        count: bucketPins.length,
        id: `cluster-${idx}`,
        label:
          bucketPins.length === 1
            ? firstPin.label
            : `${bucketPins.length} locations`,
        pins: bucketPins,
        x: cx,
        y: cy,
      });
      idx += 1;
    }
  }

  return {
    bounds: { maxLat, maxLng, minLat, minLng },
    clusters,
    height,
    pins,
    unmappedRowKeys,
    width,
  };
}

const SVG_PIN_COLORS: Record<ConditionalColorToken, string> = {
  amber: '#d97706',
  blue: '#2563eb',
  gray: '#64748b',
  green: '#16a34a',
  pink: '#db2777',
  purple: '#9333ea',
  red: '#dc2626',
};

/** Runs escape svg text from `text` within the edge-safe engine. */
export function escapeSvgText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Renders sanitized map svg from `projection`, `options` output in the edge-safe engine. */
export function renderMapSvg(
  projection: MapViewProjection,
  options?: Readonly<{ title?: string }>
): string {
  const { clusters, height, width } = projection;
  const title = escapeSvgText(options?.title ?? 'Geographic map view');
  const gridLines: string[] = [];
  for (let i = 1; i <= 4; i++) {
    const gx = Math.round((width / 5) * i);
    gridLines.push(
      `<line x1="${gx}" y1="0" x2="${gx}" y2="${height}" stroke="#cbd5e1" stroke-opacity="0.45" stroke-dasharray="3 4"/>`
    );
  }
  for (let i = 1; i <= 3; i++) {
    const gy = Math.round((height / 4) * i);
    gridLines.push(
      `<line x1="0" y1="${gy}" x2="${width}" y2="${gy}" stroke="#cbd5e1" stroke-opacity="0.45" stroke-dasharray="3 4"/>`
    );
  }

  const markers = clusters
    .map((cluster) => {
      const fill = SVG_PIN_COLORS[cluster.color] ?? SVG_PIN_COLORS.blue;
      const r = cluster.count > 1 ? 13 : 8;
      const labelText = escapeSvgText(
        cluster.label.length > 26
          ? `${cluster.label.slice(0, 25)}...`
          : cluster.label
      );
      const countLabel =
        cluster.count > 1
          ? `<text x="${cluster.x}" y="${cluster.y + 4}" text-anchor="middle" fill="#ffffff" font-size="10" font-weight="700" font-family="system-ui, sans-serif">${cluster.count}</text>`
          : '';
      return [
        `<g data-cluster="${escapeSvgText(cluster.id)}">`,
        `<circle cx="${cluster.x}" cy="${cluster.y}" r="${r + 4}" fill="${fill}" fill-opacity="0.18"/>`,
        `<circle cx="${cluster.x}" cy="${cluster.y}" r="${r}" fill="${fill}" stroke="#ffffff" stroke-width="2"/>`,
        countLabel,
        `<text x="${cluster.x}" y="${Math.max(14, cluster.y - r - 6)}" text-anchor="middle" fill="#0f172a" font-size="11" font-weight="500" font-family="system-ui, sans-serif">${labelText}</text>`,
        '</g>',
      ].join('');
    })
    .join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${title}">`,
    `<title>${title}</title>`,
    `<rect width="${width}" height="${height}" rx="12" fill="#f8fafc"/>`,
    ...gridLines,
    markers,
    '</svg>',
  ].join('');
}

// --- Conditional Color & Filtering ---

/** Runs matches condition from `cellValue`, `op`, `targetValue`, `targetValues` within the edge-safe engine. */
export function matchesCondition(
  cellValue: DataSourceCellValue | undefined,
  op: ConditionalColorOperator,
  targetValue?: DataSourceCellValue,
  targetValues?: readonly DataSourceCellValue[]
): boolean {
  const isEmpty =
    cellValue === null ||
    cellValue === undefined ||
    cellValue === '' ||
    (Array.isArray(cellValue) && cellValue.length === 0);

  if (op === 'is_empty') return isEmpty;
  if (op === 'is_not_empty') return !isEmpty;
  if (isEmpty) return false;

  const display = formatCellDisplay(cellValue).toLowerCase();
  const targetDisplay = formatCellDisplay(targetValue).toLowerCase();

  if (op === 'eq') {
    const numA = toNumericValue(cellValue);
    const numB = toNumericValue(targetValue);
    if (numA !== null && numB !== null) return numA === numB;
    if (typeof cellValue === 'boolean' && typeof targetValue === 'boolean') {
      return cellValue === targetValue;
    }
    return display === targetDisplay;
  }
  if (op === 'neq') {
    return !matchesCondition(cellValue, 'eq', targetValue, targetValues);
  }
  if (op === 'contains') {
    if (Array.isArray(cellValue)) {
      return cellValue.some((item) =>
        item.toLowerCase().includes(targetDisplay)
      );
    }
    return display.includes(targetDisplay);
  }
  if (op === 'not_contains') {
    return !matchesCondition(cellValue, 'contains', targetValue, targetValues);
  }
  if (op === 'in') {
    const list = targetValues ?? [];
    if (Array.isArray(cellValue)) {
      return cellValue.some((item) =>
        list.some(
          (candidate) =>
            item.toLowerCase() === formatCellDisplay(candidate).toLowerCase()
        )
      );
    }
    return list.some((candidate) =>
      matchesCondition(cellValue, 'eq', candidate)
    );
  }

  const numA = toNumericValue(cellValue);
  const numB = toNumericValue(targetValue);
  if (numA !== null && numB !== null) {
    if (op === 'gt') return numA > numB;
    if (op === 'gte') return numA >= numB;
    if (op === 'lt') return numA < numB;
    if (op === 'lte') return numA <= numB;
  }
  const cmp = compareCodeUnits(display, targetDisplay);
  if (op === 'gt') return cmp > 0;
  if (op === 'gte') return cmp >= 0;
  if (op === 'lt') return cmp < 0;
  if (op === 'lte') return cmp <= 0;
  return false;
}

/** Evaluates conditional color from `cells`, `rules` deterministically in the edge-safe engine. */
export function evaluateConditionalColor(
  cells: Readonly<Record<string, DataSourceCellValue>>,
  rules: readonly ConditionalColorRule[] | undefined
): ConditionalColorResult {
  if (!rules || rules.length === 0) {
    return { cellColors: {}, rowColor: null };
  }
  let rowColor: ConditionalColorToken | null = null;
  const cellColors: Record<string, ConditionalColorToken> = {};

  for (const rule of rules) {
    if (isBlockedFieldKey(rule.field)) continue;
    const cellVal = Object.hasOwn(cells, rule.field)
      ? cells[rule.field]
      : undefined;
    if (!matchesCondition(cellVal, rule.op, rule.value, rule.values)) continue;

    if (rule.target === 'row') {
      if (rowColor === null) rowColor = rule.color;
    } else {
      const targetField = rule.targetField ?? rule.field;
      if (
        !isBlockedFieldKey(targetField) &&
        !Object.hasOwn(cellColors, targetField)
      ) {
        cellColors[targetField] = rule.color;
      }
    }
  }

  return { cellColors, rowColor };
}

/** Extracts conditional color dependencies from `rules` for dependency or static analysis in the edge-safe engine. */
export function extractConditionalColorDependencies(
  rules: readonly ConditionalColorRule[] | undefined
): readonly string[] {
  if (!rules || rules.length === 0) return [];
  const fields = new Set<string>();
  for (const rule of rules) {
    if (rule.field && !isBlockedFieldKey(rule.field)) fields.add(rule.field);
    if (rule.targetField && !isBlockedFieldKey(rule.targetField)) {
      fields.add(rule.targetField);
    }
  }
  return [...fields].sort(compareCodeUnits);
}

// --- Safe URL validation ---

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function stripDisallowedControlChars(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      code === 0x7f
    ) {
      continue;
    }
    out += text[i] ?? '';
  }
  return out;
}

/** Sanitizes http url from `raw` for safe handling in the edge-safe engine. */
export function sanitizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || hasControlChars(trimmed)) return null;
  if (trimmed.startsWith('//')) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

// --- Reactive AI Autofill Engine ---

/** Runs detect autofill column cycles from `columns` within the edge-safe engine. */
export function detectAutofillColumnCycles(
  columns: readonly DataSourceColumnDef[]
): Readonly<{ cycleColumnIds: readonly string[]; hasCycle: boolean }> {
  const deps = new Map<string, readonly string[]>();
  for (const col of columns) {
    if (col.kind === 'ai-autofill' && col.autofill) {
      deps.set(col.id, col.autofill.sourceFields);
    }
  }

  const state = new Map<string, 0 | 1 | 2>();
  const cycleSet = new Set<string>();
  const stack: string[] = [];

  const visit = (id: string) => {
    state.set(id, 1);
    stack.push(id);
    const nextList = deps.get(id) ?? [];
    for (const nextId of nextList) {
      if (nextId === id) {
        cycleSet.add(id);
        continue;
      }
      if (!deps.has(nextId)) continue;
      const nextState = state.get(nextId) ?? 0;
      if (nextState === 1) {
        const startIdx = stack.indexOf(nextId);
        for (let i = Math.max(0, startIdx); i < stack.length; i += 1) {
          const item = stack[i];
          if (item !== undefined) cycleSet.add(item);
        }
      } else if (nextState === 0) {
        visit(nextId);
      }
    }
    stack.pop();
    state.set(id, 2);
  };

  for (const id of deps.keys()) {
    if ((state.get(id) ?? 0) === 0) {
      visit(id);
    }
  }

  return {
    cycleColumnIds: [...cycleSet].sort(compareCodeUnits),
    hasCycle: cycleSet.size > 0,
  };
}

/** Computes deterministic autofill config revision from `column` in the edge-safe engine. */
export function computeAutofillConfigRevision(
  column: AutofillColumnSpec
): string {
  const canonical = canonicalStableJson({
    id: column.id,
    maxOutputChars: column.maxOutputChars ?? DEFAULT_AUTOFILL_OUTPUT_CHARS,
    maxOutputTokens: column.maxOutputTokens ?? DEFAULT_AUTOFILL_MAX_TOKENS,
    mode: column.mode,
    model: column.model ?? null,
    options: column.options ? [...column.options] : null,
    outputType: column.outputType,
    prompt: column.prompt ?? '',
    sourceFields: [...column.sourceFields].sort(compareCodeUnits),
    targetLanguage: column.targetLanguage ?? null,
    v: 1,
  });
  return sha256HexSync(canonical);
}

/** Computes deterministic autofill input hash from `column`, `cells` in the edge-safe engine. */
export function computeAutofillInputHash(
  column: AutofillColumnSpec,
  cells: Readonly<Record<string, DataSourceCellValue>>
): string {
  const configRevision = computeAutofillConfigRevision(column);
  const scopedInputs: Record<string, DataSourceCellValue | null> = {};
  for (const field of [...column.sourceFields].sort(compareCodeUnits)) {
    if (isBlockedFieldKey(field)) continue;
    scopedInputs[field] = Object.hasOwn(cells, field)
      ? (cells[field] ?? null)
      : null;
  }
  return sha256HexSync(
    canonicalStableJson({
      columnId: column.id,
      configRevision,
      scopedInputs,
      v: 1,
    })
  );
}

/** Runs classify autofill row state from `column`, `cells`, `meta` within the edge-safe engine. */
export function classifyAutofillRowState(
  column: AutofillColumnSpec,
  cells: Readonly<Record<string, DataSourceCellValue>>,
  meta?: AutofillCellMeta | null
): AutofillRowState {
  if (meta?.error) return 'error';
  const currentValue = Object.hasOwn(cells, column.id)
    ? cells[column.id]
    : undefined;
  const hasValue =
    currentValue !== null &&
    currentValue !== undefined &&
    currentValue !== '' &&
    !(Array.isArray(currentValue) && currentValue.length === 0);
  if (!hasValue && !meta) return 'empty';
  const expectedHash = computeAutofillInputHash(column, cells);
  if (meta && meta.inputHash === expectedHash && hasValue) {
    return 'fresh';
  }
  return 'stale';
}
