const UTF8_ENCODER = new TextEncoder();

/** The first 32 bits after the point in the roots of the first primes, which is where SHA-256 has its numbers from. */
function rootsOfPrimes(
  count: number,
  root: (value: number) => number
): Int32Array {
  const roots = new Int32Array(count);
  let at = 0;
  for (let value = 2; at < count; value += 1) {
    let factor = 2;
    while (value % factor) factor += 1;
    if (factor < value) continue;
    roots[at] = root(value) * 2 ** 32;
    at += 1;
  }
  return roots;
}
const SHA256_K =
  /*#__PURE__*/
  rootsOfPrimes(64, Math.cbrt);

/** Encodes bytes, or text as UTF-8, as standard Base64. */
export function encodeUtf8Base64(input: string | Uint8Array): string {
  const bytes = typeof input === 'string' ? UTF8_ENCODER.encode(input) : input;
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Decodes standard Base64 and rejects malformed lengths, padding and characters. */
export function decodeBase64ToBytes(base64: string): Uint8Array {
  const text = base64.replaceAll(/[\t\n\r ]+/g, '');
  const digits = text.replace(/={1,2}$/, '');
  if (text.length % 4 !== 0 || /[^A-Za-z0-9+/]/.test(digits)) {
    throw new Error('Invalid Base64');
  }
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Decodes Base64 text that is valid UTF-8, and keeps a byte order mark at its start. */
export function decodeUtf8Base64Strict(base64: string): string {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  return decoder.decode(decodeBase64ToBytes(base64));
}

const rotate = (word: number, bits: number) =>
  (word >>> bits) | (word << (32 - bits));
/** The eight words of a FIPS 180-4 SHA-256 digest. */
function sha256Words(input: string | Uint8Array): Uint32Array {
  const data = typeof input === 'string' ? UTF8_ENCODER.encode(input) : input;
  const size = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(size);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setBigUint64(size - 8, BigInt(data.length) * 8n);

  const state = rootsOfPrimes(8, Math.sqrt);
  const words = new Int32Array(64);
  for (let start = 0; start < size; start += 64) {
    let [a, b, c, d, e, f, g, h] = state;
    for (let i = 0; i < 64; i += 1) {
      if (i < 16) words[i] = view.getInt32(start + i * 4);
      else {
        const x = words[i - 15];
        const y = words[i - 2];
        words[i] =
          words[i - 16] +
          (rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3)) +
          words[i - 7] +
          (rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10));
      }
      const next =
        h +
        (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) +
        ((e & f) ^ (~e & g)) +
        SHA256_K[i] +
        words[i];
      const more =
        (rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) +
        ((a & b) ^ (a & c) ^ (b & c));
      h = g;
      g = f;
      f = e;
      e = (d + next) | 0;
      d = c;
      c = b;
      b = a;
      a = (next + more) | 0;
    }
    const added = [a, b, c, d, e, f, g, h];
    for (let i = 0; i < 8; i += 1) state[i] += added[i];
  }
  return new Uint32Array(state.buffer);
}
function sha256Bytes(input: string | Uint8Array): Uint8Array {
  const view = new DataView(new ArrayBuffer(32));
  for (const [i, word] of sha256Words(input).entries()) {
    view.setUint32(i * 4, word);
  }
  return new Uint8Array(view.buffer);
}

/** Pure ES2023+DOM synchronous FIPS 180-4 SHA-256 hex digest with zero Node dependencies. */
export const sha256HexSync = (input: string | Uint8Array): string =>
  Array.from(sha256Words(input), (word) =>
    word.toString(16).padStart(8, '0')
  ).join('');

/** Pure ES2023+DOM synchronous RFC 2104 / RFC 4231 HMAC-SHA-256 hex digest with zero Node dependencies. */
export function hmacSha256HexSync(
  key: string | Uint8Array,
  message: string | Uint8Array
): string {
  const rawKey = typeof key === 'string' ? UTF8_ENCODER.encode(key) : key;
  const msgBytes =
    typeof message === 'string' ? UTF8_ENCODER.encode(message) : message;
  const blockKey = new Uint8Array(64);
  if (rawKey.byteLength > 64) {
    blockKey.set(sha256Bytes(rawKey));
  } else {
    blockKey.set(rawKey);
  }

  const oPad = new Uint8Array(64 + 32);
  const iPad = new Uint8Array(64 + msgBytes.byteLength);
  for (let i = 0; i < 64; i += 1) {
    const kb = blockKey[i];
    oPad[i] = kb ^ 0x5c;
    iPad[i] = kb ^ 0x36;
  }
  iPad.set(msgBytes, 64);
  oPad.set(sha256Bytes(iPad), 64);

  return sha256HexSync(oPad);
}
