const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export const defined = <T extends Record<string, unknown>>(obj: T): T => {
  for (const k in obj) {
    if (obj[k] === undefined) delete obj[k];
  }
  return obj;
};

export const cloneJson = <T>(value: T): T => {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(cloneJson) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) out[k] = cloneJson(v);
  }
  return out as T;
};

export const deepEqual = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    a === null ||
    b === null
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, i) => deepEqual(item, b[i]))
    );
  }
  const ak = Object.keys(a).filter(
    (k) => (a as Record<string, unknown>)[k] !== undefined
  );
  const bk = Object.keys(b).filter(
    (k) => (b as Record<string, unknown>)[k] !== undefined
  );
  if (ak.length !== bk.length) return false;
  return ak.every(
    (k) =>
      Object.hasOwn(b, k) &&
      deepEqual(
        (a as Record<string, unknown>)[k],
        (b as Record<string, unknown>)[k]
      )
  );
};

export const bytesToBase64 = (bytes: Uint8Array): string => {
  const chunks: string[] = [];
  const len = bytes.byteLength;
  let out = '';
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const triplet =
      (b0 << 16) | ((has1 ? bytes[i + 1] : 0) << 8) | (has2 ? bytes[i + 2] : 0);
    out +=
      BASE64_CHARS[(triplet >> 18) & 63] +
      BASE64_CHARS[(triplet >> 12) & 63] +
      (has1 ? BASE64_CHARS[(triplet >> 6) & 63] : '=') +
      (has2 ? BASE64_CHARS[triplet & 63] : '=');
    if (out.length >= 16_384) {
      chunks.push(out);
      out = '';
    }
  }
  if (out.length > 0) chunks.push(out);
  return chunks.join('');
};

export const emuToPx = (raw: string | undefined): number | undefined => {
  if (!raw) return undefined;
  const emu = Number(raw);
  if (!Number.isFinite(emu) || emu <= 0) return undefined;
  const px = Math.round(emu / 9525);
  return Number.isSafeInteger(px) && px > 0 ? px : undefined;
};

export const pixelToEmu = (px: number): number => Math.round(px * 9525);
export const pointToTwip = (pt: number): number => Math.round(pt * 20);
export const pointToHalfPt = (pt: number): number => Math.round(pt * 2);
export const pointToEighthPt = (pt: number): number =>
  Math.max(1, Math.round(pt * 8));
export const twipToEmu = (twip: number): number => Math.round(twip * 635);
export const twipToPixel = (n: number) => n / 15;
export const pixelToTwip = (px: number): number => Math.round(px * 15);

export const parsePositiveTwipsPx = (
  raw: string | undefined
): number | undefined => {
  if (!raw) return undefined;
  const twips = Number(raw);
  if (!Number.isFinite(twips) || twips <= 0) return undefined;
  const px = Math.round((twips / 15) * 100) / 100;
  return px > 0 ? px : undefined;
};

export const fnv1a64Hex = (value: string | Uint8Array): string => {
  let hi = 0xcb_f2_9c_e4;
  let lo = 0x84_22_23_25;
  for (let i = 0; i < value.length; i += 1) {
    lo =
      (lo ^ (typeof value === 'string' ? value.charCodeAt(i) : value[i])) >>> 0;
    const p = lo * 0x01_b3;
    hi =
      (Math.imul(hi, 0x01_b3) +
        Math.imul(lo, 0x01_00) +
        Math.floor(p / 0x1_00_00_00_00)) >>>
      0;
    lo = p >>> 0;
  }
  return `${hi.toString(16).padStart(8, '0')}${lo.toString(16).padStart(8, '0')}`;
};

const TWIP_UNIT_SCALE: Readonly<Record<string, number>> = {
  cm: 1440 / 2.54,
  in: 1440,
  mm: 1440 / 25.4,
  pt: 20,
  px: 15,
};

export const parseTwipUnit = (
  value: number | string | undefined,
  fallback: number,
  allowZero = false
): number => {
  const admit = (twips: number) => {
    if (!Number.isFinite(twips)) return fallback;
    const rounded = Math.round(twips);
    return rounded < 0 || (!allowZero && rounded === 0) ? fallback : rounded;
  };
  if (typeof value === 'number') return admit(value);
  if (typeof value !== 'string') return fallback;
  const m = /^(\d+(?:\.\d+)?)(px|pt|in|cm|mm)?$/i.exec(value.trim());
  if (!m) return fallback;
  const scale = m[2] ? TWIP_UNIT_SCALE[m[2].toLowerCase()] : 1;
  return admit(Number.parseFloat(m[1]) * scale);
};
