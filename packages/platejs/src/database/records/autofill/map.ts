import { isRecord } from '../../../internal/engine-kit';
import { clampCount, pushTo } from '../records/aggregation';
import { element, label as textAt, titleOf } from '../records/svg';
import {
  cellOf,
  formatCellDisplay,
  isOnEarth,
  isPlaceValue,
  toNumericValue,
  type PlaceValue,
} from './cells';
import {
  colorNamed,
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

const COORDINATES = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/;
/** Parses and validates place value from `raw` for the edge-safe engine. */
export function parsePlaceValue(raw: unknown): PlaceValue | null {
  if (isPlaceValue(raw)) return raw;
  if (typeof raw === 'string') {
    const [point, ...label] = raw.split('|');
    const [, lat, lng] = COORDINATES.exec(point) ?? [];
    return lat ? parsePlaceValue({ label: label.join('|'), lat, lng }) : null;
  }
  if (!isRecord(raw)) return null;
  const [lat, lng] = [toNumericValue(raw.lat), toNumericValue(raw.lng)];
  if (lat === null || lng === null || !isOnEarth(lat, lng)) return null;
  const textOf = (key: 'address' | 'country' | 'label' | 'region') => {
    const value = raw[key];
    const text = typeof value === 'string' ? value.trim() : '';
    return text ? { [key]: text } : {};
  };
  return {
    ...textOf('address'),
    ...textOf('country'),
    kind: 'place',
    label: `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
    ...textOf('label'),
    lat,
    lng,
    ...textOf('region'),
  };
}

/** Runs quantize place value from `place`, `decimals`, `stripAddress` within the edge-safe engine. */
export function quantizePlaceValue(
  { address, country, label, region, ...place }: PlaceValue,
  decimals: number,
  stripAddress = true
): PlaceValue {
  const digits = clampCount(decimals, 0, 6);
  const [lat, lng] = [place.lat, place.lng].map(
    (degrees) => Math.round(degrees * 10 ** digits) / 10 ** digits
  );
  const area =
    region || country || `${lat.toFixed(digits)}, ${lng.toFixed(digits)}`;
  return {
    ...(country ? { country } : {}),
    ...(!stripAddress && address ? { address } : {}),
    kind: 'place',
    label: stripAddress ? area : label,
    lat,
    lng,
    ...(region ? { region } : {}),
  };
}

function mercatorY(degrees: number): number {
  const lat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, degrees));
  return Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
}
const round = (value: number) => Math.round(value * 10) / 10;

/** Projects map view from `rows`, `config`, `colorMap` into a view-ready structure for the edge-safe engine. */
export function projectMapView(
  rows: readonly ProjectedLinkedRow[],
  config: MapViewConfig,
  colorMap?: ReadonlyMap<string, ConditionalColorResult>
): MapViewProjection {
  const width = clampCount(config.width, 240, MAX_MAP_WIDTH, 800);
  const height = clampCount(config.height, 180, MAX_MAP_HEIGHT, 420);
  const radius = clampCount(config.clusterRadiusPx, 0, 120, 26);
  const unmappedRowKeys: string[] = [];
  const found = rows.flatMap((row) => {
    const text = formatCellDisplay(cellOf(row.cells, config.labelField));
    const { latField, lngField, placeField } = config;
    const place = parsePlaceValue(
      placeField
        ? cellOf(row.cells, placeField)
        : {
            label: config.labelField ? text : row.rowId,
            lat: cellOf(row.cells, latField),
            lng: cellOf(row.cells, lngField),
          }
    );
    if (place) return { label: text || place.label || row.rowId, place, row };
    unmappedRowKeys.push(row.rowKey);
    return [];
  });
  const empty = { clusters: [], height, pins: [], unmappedRowKeys, width };
  if (found.length === 0) return { ...empty, bounds: null };

  const [first] = found;
  const bounds = {
    maxLat: first.place.lat,
    maxLng: first.place.lng,
    minLat: first.place.lat,
    minLng: first.place.lng,
  };
  for (const { place } of found) {
    bounds.maxLat = Math.max(bounds.maxLat, place.lat);
    bounds.maxLng = Math.max(bounds.maxLng, place.lng);
    bounds.minLat = Math.min(bounds.minLat, place.lat);
    bounds.minLng = Math.min(bounds.minLng, place.lng);
  }
  const top = mercatorY(bounds.maxLat);
  /** Where a value is between both ends. Places that are all on one line go to the middle. */
  const ratio = (from: number, span: number, least: number) =>
    span === 0 ? 0.5 : from / Math.max(least, span);
  const [padX, padY] = [Math.min(84, Math.round(width * 0.16)), 40];
  const pins = found.map(({ label, place, row }): MapPinProjection => {
    const x = ratio(
      place.lng - bounds.minLng,
      bounds.maxLng - bounds.minLng,
      0.5
    );
    const y = ratio(
      top - mercatorY(place.lat),
      bounds.maxLat === bounds.minLat ? 0 : top - mercatorY(bounds.minLat),
      0.01
    );
    return {
      color:
        colorMap?.get(row.rowKey)?.rowColor ??
        row.color.rowColor ??
        colorNamed(cellOf(row.cells, config.colorField)),
      label,
      lat: place.lat,
      lng: place.lng,
      place,
      rowId: row.rowId,
      rowKey: row.rowKey,
      sourceId: row.sourceId,
      sourceName: row.sourceName,
      x: round(padX + x * (width - padX * 2)),
      y: round(padY + y * (height - padY * 2)),
    };
  });

  const groups = new Map<string, MapPinProjection[]>();
  for (const [at, pin] of pins.entries()) {
    const cell = [pin.x, pin.y].map((side) => Math.floor(side / radius));
    pushTo(groups, radius === 0 ? `${at}` : cell.join(','), pin);
  }
  const center = (group: readonly MapPinProjection[], side: 'x' | 'y') =>
    round(group.reduce((sum, pin) => sum + pin[side], 0) / group.length);
  const clusters = [...groups.values()].map(
    (group, at): MapClusterProjection => ({
      color: group[0].color,
      count: group.length,
      id: `cluster-${at}`,
      label: group.length === 1 ? group[0].label : `${group.length} locations`,
      pins: group,
      x: center(group, 'x'),
      y: center(group, 'y'),
    })
  );
  return { ...empty, bounds, clusters, pins };
}

const FILLS: Readonly<Record<ConditionalColorToken, string>> = {
  amber: '#d97706',
  blue: '#2563eb',
  gray: '#64748b',
  green: '#16a34a',
  pink: '#db2777',
  purple: '#9333ea',
  red: '#dc2626',
};

/** Renders sanitized map svg from `projection`, `options` output in the edge-safe engine. */
export function renderMapSvg(
  { clusters, height, width }: MapViewProjection,
  { title = 'Geographic map view' }: Readonly<{ title?: string }> = {}
): string {
  const line = (x1: number, y1: number, x2: number, y2: number) =>
    element('line', {
      x1,
      y1,
      x2,
      y2,
      stroke: '#cbd5e1',
      'stroke-opacity': 0.45,
      'stroke-dasharray': '3 4',
    });
  const columns = [1, 2, 3, 4].map((at) => Math.round((width / 5) * at));
  const rows = [1, 2, 3].map((at) => Math.round((height / 4) * at));
  const markers = clusters.map(({ color, count, id, label, x, y }) => {
    const fill = FILLS[color] ?? FILLS.blue;
    const r = count > 1 ? 13 : 8;
    const name = label.length > 26 ? `${label.slice(0, 25)}...` : label;
    const centered = { 'text-anchor': 'middle' };
    const body = [
      element('circle', { cx: x, cy: y, r: r + 4, fill, 'fill-opacity': 0.18 }),
      element('circle', {
        cx: x,
        cy: y,
        r,
        fill,
        stroke: '#ffffff',
        'stroke-width': 2,
      }),
      count > 1
        ? textAt(x, y + 4, String(count), {
            ...centered,
            fill: '#ffffff',
            'font-size': 10,
            'font-weight': 700,
          })
        : '',
      textAt(x, Math.max(14, y - r - 6), name, {
        ...centered,
        fill: '#0f172a',
        'font-size': 11,
        'font-weight': 500,
      }),
    ];
    return element('g', { 'data-cluster': id }, body.join(''));
  });
  const body = [
    titleOf(title),
    element('rect', { width, height, rx: 12, fill: '#f8fafc' }),
    ...columns.map((x) => line(x, 0, x, height)),
    ...rows.map((y) => line(0, y, width, y)),
    ...markers,
  ];
  return element(
    'svg',
    {
      xmlns: 'http://www.w3.org/2000/svg',
      viewBox: `0 0 ${width} ${height}`,
      role: 'img',
      'aria-label': title,
    },
    body.join('')
  );
}
