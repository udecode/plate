import {
  formatCellDisplay,
  isPlaceValue,
  toNumericValue,
  type PlaceValue,
} from './cells';
import {
  normalizeColorToken,
  type ConditionalColorResult,
  type ConditionalColorToken,
} from './colors';
import type { ProjectedLinkedRow } from './views';

/** Structured payload carrying `clusterRadiusPx`, `colorField`, `height`, `labelField`, `latField`, and more for the edge-safe engine. */
export type MapViewConfig = Readonly<{
  clusterRadiusPx?: number;
  colorField?: string;
  height?: number;
  labelField?: string;
  latField?: string;
  lngField?: string;
  placeField?: string;
  width?: number;
}>;

/** Structured payload carrying `color`, `label`, `lat`, `lng`, `place`, and more for the edge-safe engine. */
export type MapPinProjection = Readonly<{
  color: ConditionalColorToken;
  label: string;
  lat: number;
  lng: number;
  place: PlaceValue;
  rowId: string;
  rowKey: string;
  sourceId: string;
  sourceName: string;
  x: number;
  y: number;
}>;

/** Structured payload carrying `color`, `count`, `id`, `label`, `pins`, and more for the edge-safe engine. */
export type MapClusterProjection = Readonly<{
  color: ConditionalColorToken;
  count: number;
  id: string;
  label: string;
  pins: readonly MapPinProjection[];
  x: number;
  y: number;
}>;

/** Structured payload carrying `bounds`, `clusters`, `height`, `pins`, `unmappedRowKeys`, and more for the edge-safe engine. */
export type MapViewProjection = Readonly<{
  bounds: Readonly<{
    maxLat: number;
    maxLng: number;
    minLat: number;
    minLng: number;
  }> | null;
  clusters: readonly MapClusterProjection[];
  height: number;
  pins: readonly MapPinProjection[];
  unmappedRowKeys: readonly string[];
  width: number;
}>;

/** Upper safety cap on map width (1600) in the edge-safe engine. */
export const MAX_MAP_WIDTH = 1600;

/** Upper safety cap on map height (1000) in the edge-safe engine. */
export const MAX_MAP_HEIGHT = 1000;

const MAX_MERCATOR_LAT = 85.05112878;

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
