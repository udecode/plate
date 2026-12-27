const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00A0';

const WINDOWS_1252_80_9F =
  '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008DŽ\u008F\u0090‘’“”•–—˜™š›œ\u009DžŸ';

export const UTF8_ENCODER = new TextEncoder();

export function nullProto<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export function decodeCp437(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) {
    out += b < 0x80 ? String.fromCharCode(b) : CP437_HIGH[b - 0x80];
  }
  return out;
}

function decodeWindows1252(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) {
    if (b >= 0x80 && b <= 0x9f) {
      out += WINDOWS_1252_80_9F[b - 0x80];
    } else {
      out += String.fromCharCode(b);
    }
  }
  return out;
}

export function decodeTextWithFallback(bytes: Uint8Array): {
  encoding: 'utf-8' | 'utf-16be' | 'utf-16le' | 'windows-1252';
  text: string;
  warning?: string;
} {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    const body = bytes.subarray(2);
    const len = body.length - (body.length % 2);
    let out = '';
    for (let i = 0; i < len; i += 2) {
      out += String.fromCharCode(body[i] | (body[i + 1] << 8));
    }
    return { encoding: 'utf-16le', text: out };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const body = bytes.subarray(2);
    const len = body.length - (body.length % 2);
    let out = '';
    for (let i = 0; i < len; i += 2) {
      out += String.fromCharCode((body[i] << 8) | body[i + 1]);
    }
    return { encoding: 'utf-16be', text: out };
  }
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const text = decoder.decode(bytes);
    return {
      encoding: 'utf-8',
      text: text.startsWith('\uFEFF') ? text.slice(1) : text,
    };
  } catch {
    return {
      encoding: 'windows-1252',
      text: decodeWindows1252(bytes),
      warning:
        'Input was not valid UTF-8 and was decoded using Windows-1252 fallback.',
    };
  }
}
