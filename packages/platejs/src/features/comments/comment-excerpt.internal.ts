import { type Editor, type Range, RangeApi } from '../../core';

const BLOCK_EXCERPT_SEPARATOR = ' · ';

/**
 * Read a human-readable excerpt for a comment range, joining non-empty
 * lowest-block fragments with `' · '` so multi-block quotes never fuse words
 * across block boundaries.
 */
export const readCommentExcerpt = (editor: Editor, range: Range): string =>
  editor.read((state) => {
    const blocks = state.nodes.blocks({ at: range, mode: 'lowest' });

    if (blocks.length <= 1) {
      return state.text.string(range);
    }

    const fragments: string[] = [];

    for (const [block] of blocks) {
      const blockRange = state.ranges.get(block);
      if (!blockRange) continue;

      const clipped = RangeApi.intersection(range, blockRange);
      if (!clipped) continue;

      const fragment = state.text.string(clipped).trim();
      if (fragment.length > 0) {
        fragments.push(fragment);
      }
    }

    return fragments.length > 0
      ? fragments.join(BLOCK_EXCERPT_SEPARATOR)
      : state.text.string(range);
  });
