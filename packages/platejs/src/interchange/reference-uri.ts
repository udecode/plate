/** Half of a surrogate pair, which UTF-8 cannot hold. */
const LONE_SURROGATE = /\p{Surrogate}/gu;

/** Encodes one part of a `ref:` or `mention:` address, parentheses included. */
export const encodeReferenceComponent = (value: string): string =>
  encodeURIComponent(value.replaceAll(LONE_SURROGATE, '\uFFFD'))
    .replaceAll('(', '%28')
    .replaceAll(')', '%29');

/** Returns null for a part that is not valid UTF-8, such as half of an emoji. */
export const decodeReferenceComponent = (value: string): string | null => {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
};
