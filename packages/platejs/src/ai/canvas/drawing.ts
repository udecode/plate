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

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function stripControlChars(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0 && code <= 8) ||
      code === 11 ||
      code === 12 ||
      (code >= 14 && code <= 31) ||
      code === 127
    ) {
      out += ' ';
    } else {
      out += text[i];
    }
  }
  return out;
}

export function sanitizeBoundedText(
  value: unknown,
  maxChars: number
): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = stripControlChars(value).replace(/\s+/g, ' ').trim();
  if (!cleaned) return undefined;
  return cleaned.length > maxChars ? cleaned.slice(0, maxChars) : cleaned;
}

export function escapeCanvasXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function isSafeCanvasColor(value: unknown): value is string {
  return typeof value === 'string' && SAFE_COLOR_RE.test(value.trim());
}

/** Deterministically assigns a consistent accent color to a canvas actor identifier. */
export function resolveCanvasActorColor(actor: string): string {
  let hash = 2_166_136_261;
  for (let i = 0; i < actor.length; i += 1) {
    hash ^= actor.charCodeAt(i);
    hash = Math.imul(hash, 16_777_619);
  }
  const index = (hash >>> 0) % ACTOR_PALETTE.length;
  return ACTOR_PALETTE[index] ?? '#2563eb';
}

export function formatCoord(value: number): string {
  return Number(value.toFixed(2)).toString();
}
