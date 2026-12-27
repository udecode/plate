const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export const bytesToBase64 = (bytes: Uint8Array): string => {
  const chunks: string[] = [];
  const len = bytes.byteLength;
  let out = '';

  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < len;
    const has2 = i + 2 < len;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triplet = (b0 << 16) | (b1 << 8) | b2;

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

const PX_TO_TWIPS = 15;
export const twipToPixel = (n: number) => n / PX_TO_TWIPS;
export const pixelToTwip = (px: number): number => Math.round(px * PX_TO_TWIPS);

const twipsToPxHundredth = (twips: number): number =>
  Math.round(twipToPixel(twips) * 100) / 100;

export const parsePositiveTwipsPx = (
  raw: string | undefined
): number | undefined => {
  if (!raw) return undefined;
  const twips = Number(raw);

  if (!Number.isFinite(twips) || twips <= 0) return undefined;
  const px = twipsToPxHundredth(twips);

  return px > 0 ? px : undefined;
};

export const fnv1a64Hex = (value: string | Uint8Array): string => {
  let high = 0xcb_f2_9c_e4;
  let low = 0x84_22_23_25;

  for (let index = 0; index < value.length; index += 1) {
    low =
      (low ^
        (typeof value === 'string'
          ? value.charCodeAt(index)
          : value[index])) >>>
      0;

    const lowProduct = low * 0x01_b3;
    const carry = Math.floor(lowProduct / 0x1_00_00_00_00);

    high = (Math.imul(high, 0x01_b3) + Math.imul(low, 0x01_00) + carry) >>> 0;
    low = lowProduct >>> 0;
  }

  return `${high.toString(16).padStart(8, '0')}${low
    .toString(16)
    .padStart(8, '0')}`;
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
  const match = /^(\d+(?:\.\d+)?)(px|pt|in|cm|mm)?$/i.exec(value.trim());

  if (!match) return fallback;
  const n = Number.parseFloat(match[1]);

  const unit = match[2]?.toLowerCase();
  if (unit === 'px') return admit(pixelToTwip(n));
  if (unit === 'pt') return admit(pointToTwip(n));
  if (unit === 'in') return admit(n * 1440);
  if (unit === 'cm') return admit((n * 1440) / 2.54);
  if (unit === 'mm') return admit((n * 1440) / 25.4);
  return admit(n);
};
