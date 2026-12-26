const URL_ALPHABET =
  'useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict';

function fillRandom(buf: Uint8Array<ArrayBuffer>): void {
  const c = globalThis.crypto;
  if (c?.getRandomValues) {
    c.getRandomValues(buf);
    return;
  }
  for (let i = 0; i < buf.length; i += 1) {
    buf[i] = Math.floor(Math.random() * 256);
  }
}

/** Generates a URL-safe random ID matching nanoid's 64-char alphabet and 21-char default length. */
export function nanoid(size = 21): string {
  const buf = new Uint8Array(size);
  fillRandom(buf);
  let id = '';
  for (let i = 0; i < size; i += 1) id += URL_ALPHABET[buf[i] & 63];
  return id;
}

/** Creates an unbiased random ID generator over `alphabet` with default length `defaultSize`. */
export function customAlphabet(
  alphabet: string,
  defaultSize = 21
): (size?: number) => string {
  const len = alphabet.length;
  const mask = (2 << (31 - Math.clz32((len - 1) | 1))) - 1;
  const step = Math.ceil((1.6 * mask * defaultSize) / len);
  return (size = defaultSize): string => {
    const buf = new Uint8Array(Math.max(step, size));
    let id = '';
    while (id.length < size) {
      fillRandom(buf);
      for (let i = 0; i < buf.length && id.length < size; i += 1) {
        const idx = buf[i] & mask;
        if (idx < len) id += alphabet[idx];
      }
    }
    return id;
  };
}
