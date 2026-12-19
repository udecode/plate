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

const twipsToPxHundredth = (twips: number): number =>
  Math.round((twips / 15) * 100) / 100;

export const parsePositiveTwipsPx = (
  raw: string | undefined
): number | undefined => {
  if (!raw) return undefined;
  const twips = Number(raw);

  if (!Number.isFinite(twips) || twips <= 0) return undefined;
  const px = twipsToPxHundredth(twips);

  return px > 0 ? px : undefined;
};
