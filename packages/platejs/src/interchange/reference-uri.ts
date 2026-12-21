// Reference URLs preserve isolated UTF-16 code units as three percent-encoded bytes.
export function encodeReferenceComponent(value: string) {
  let encoded = '';
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (char.length === 1 && code >= 0xd8_00 && code <= 0xdf_ff) {
      encoded += `%ED%${(0x80 | ((code >> 6) & 63))
        .toString(16)
        .toUpperCase()}%${(0x80 | (code & 63)).toString(16).toUpperCase()}`;
    } else {
      encoded += encodeURIComponent(char);
    }
  }
  return encoded.replaceAll('(', '%28').replaceAll(')', '%29');
}

export function decodeReferenceComponent(value: string) {
  try {
    return decodeURIComponent(
      value.replace(
        /%ed%([ab][\da-f])%([89ab][\da-f])/gi,
        (_, high: string, low: string) =>
          String.fromCharCode(
            0xd0_00 |
              ((Number.parseInt(high, 16) & 63) << 6) |
              (Number.parseInt(low, 16) & 63)
          )
      )
    );
  } catch {
    return null;
  }
}
