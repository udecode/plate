const randomPart = (): string => {
  const bytes = new Uint8Array(16);
  let id = '';
  while (id.length < 10) {
    crypto.getRandomValues(bytes);
    for (const byte of bytes) {
      const value = byte & 63;
      if (value < 36 && id.length < 10) id += value.toString(36);
    }
  }
  return id;
};

/**
 * A name for one open copy of a document. The room keeps the edits of each copy apart by it, so two tabs of the same
 * user need two names. Give it to the editor as `userId`.
 */
export const writerOf = (user: string): string => `${user}|${randomPart()}`;
/** The user behind the name of a writer. */
export function userOf(writer: string): string {
  const at = writer.lastIndexOf('|');
  return at === -1 ? writer : writer.slice(0, at);
}
