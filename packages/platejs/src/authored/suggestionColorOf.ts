/** How many palette slots the authored review palette paints. */
export const AUTHORED_COLOR_COUNT = 7;

/**
 * The palette slot of a suggestion author: when `userId` is passed, that
 * viewer's own changes always take slot `0` and every other author hashes
 * across slots `1` to `count - 1`. Without `userId`, all authors hash across
 * `0` to `count - 1`, so every reload paints one author's changes alike,
 * whatever card holds them.
 */
export const suggestionColorOf = (
  authorId: string,
  options?: {
    count?: number;
    userId?: string;
  }
) => {
  const count = options?.count ?? AUTHORED_COLOR_COUNT;

  if (count <= 1) return 0;
  if (options?.userId !== undefined && authorId === options.userId) return 0;

  let value = 0x81_1c_9d_c5;

  for (let index = 0; index < authorId.length; index += 1) {
    value = Math.imul(value ^ authorId.charCodeAt(index), 0x01_00_01_93) >>> 0;
  }

  return options?.userId !== undefined
    ? 1 + (value % (count - 1))
    : value % count;
};
