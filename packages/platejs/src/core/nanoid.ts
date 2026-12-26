const URL_ALPHABET =
  'useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict';
const MAX_CRYPTO_CHUNK = 65_536;

function fillRandom(buf: Uint8Array<ArrayBuffer>): void {
  const c = globalThis.crypto;
  if (!c?.getRandomValues) {
    throw new Error('Web Crypto crypto.getRandomValues is required.');
  }
  for (let offset = 0; offset < buf.byteLength; offset += MAX_CRYPTO_CHUNK) {
    const end = Math.min(offset + MAX_CRYPTO_CHUNK, buf.byteLength);
    c.getRandomValues(buf.subarray(offset, end));
  }
}

/** Generates a URL-safe random ID matching nanoid's 64-char alphabet and 21-char default length. */
export function nanoid(size = 21): string {
  const len = Math.floor(size);
  if (!Number.isFinite(len) || len <= 0) return '';
  const buf = new Uint8Array(new ArrayBuffer(len));
  fillRandom(buf);
  let id = '';
  for (let i = 0; i < len; i += 1) id += URL_ALPHABET[buf[i] & 63];
  return id;
}

/** Creates an unbiased random ID generator over `alphabet` with default length `defaultSize`. */
export function customAlphabet(
  alphabet: string,
  defaultSize = 21
): (size?: number) => string {
  const len = alphabet.length;
  if (len === 0 || len > 256) {
    throw new RangeError('Alphabet length must be between 1 and 256.');
  }
  const mask = (2 << (31 - Math.clz32((len - 1) | 1))) - 1;
  const step = Math.max(1, Math.ceil((1.6 * mask * defaultSize) / len));
  return (size = defaultSize): string => {
    const target = Math.floor(size);
    if (!Number.isFinite(target) || target <= 0) return '';
    const buf = new Uint8Array(new ArrayBuffer(Math.max(step, target)));
    let id = '';
    while (id.length < target) {
      fillRandom(buf);
      for (let i = 0; i < buf.length && id.length < target; i += 1) {
        const idx = buf[i] & mask;
        if (idx < len) id += alphabet[idx];
      }
    }
    return id;
  };
}
