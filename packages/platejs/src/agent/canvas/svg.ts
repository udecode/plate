import { escapeXmlText } from '../../safety/untrusted';
import { clamp } from '../shared';

const SAFE_COLOR_RE =
  /^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|[a-zA-Z]{3,24})$/;

const ACTOR_PALETTE = [
  '#2563eb',
  '#7c3aed',
  '#059669',
  '#d97706',
  '#dc2626',
  '#0891b2',
  '#db2777',
  '#4f46e5',
] as const;

/** Puts untrusted text on one line, without controls and at most `maxChars` long. */
export function sanitizeBoundedText(
  value: unknown,
  maxChars: number
): string | undefined {
  if (typeof value !== 'string') return undefined;

  return (
    value
      // oxlint-disable-next-line no-control-regex -- The controls are what this removes.
      .replace(/[\s\u0000-\u001F\u007F]+/g, ' ')
      .trim()
      .slice(0, maxChars) || undefined
  );
}

export const escapeCanvasXml = (text: string): string =>
  escapeXmlText(text).replaceAll('"', '&quot;').replaceAll("'", '&#39;');

/** The color without its outer spaces, or undefined where SVG could not hold it. */
export const safeCanvasColor = (value: unknown): string | undefined =>
  typeof value === 'string' && SAFE_COLOR_RE.test(value.trim())
    ? value.trim()
    : undefined;

/** Assigns every actor its own accent color, the same one on each device. */
export function resolveCanvasActorColor(actor: string): string {
  let hash = 2_166_136_261;

  for (let i = 0; i < actor.length; i += 1) {
    hash = Math.imul(hash ^ actor.charCodeAt(i), 16_777_619);
  }

  return ACTOR_PALETTE[(hash >>> 0) % ACTOR_PALETTE.length];
}

/** At most two decimals, so the same drawing always gives the same text. */
export const formatCoord = (value: number): string =>
  Number(value.toFixed(2)).toString();

const MIN_SIDE = 64;

/** A side of a drawing in whole pixels, within what clients render. */
export const clampSide = (value: number): number =>
  clamp(Math.round(value) || MIN_SIDE, MIN_SIDE, 4096);

export const svgLabel = (
  x: number,
  y: number,
  fill: string,
  size: number,
  text: string
): string =>
  `<text x="${formatCoord(x)}" y="${formatCoord(y)}" fill="${fill}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="${size}" font-weight="600">${escapeCanvasXml(text)}</text>`;

export const svgDocument = (
  width: number,
  height: number,
  body: string
): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
