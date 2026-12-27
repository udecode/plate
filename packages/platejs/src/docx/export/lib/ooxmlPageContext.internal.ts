import { MIN_NARROWED_WIDTH } from '../../internal/pageLayout';
import { isValidUserBookmarkSlug } from '../../internal/wordFields';
import type { CompiledBlock, CompiledDocxDocument } from './compileAst';

export {
  resolvePageLayoutContext,
  MIN_NARROWED_WIDTH,
  type ResolvedMargins,
  type PageSize,
  type Margins,
} from '../../internal/pageLayout';

export const FOOTER_FILE_NAME = 'footerGenerated';

export { NS } from '../../internal/xmlTree';
export const REVIEW_ITEM_ID = '{3F8A7C52-1D6B-4E29-9C0B-5A4E7D2B9F61}';

export const TABLE_CELL_MARGIN = 160;
export type FontEntry = Readonly<{
  fontName: string;
  genericFontName: string;
}>;

export type OoxmlBookmarkEntry = Readonly<{
  id: number;
  name: string;
}>;

export const narrowedWidth = (width: number, less: number) =>
  Math.max(MIN_NARROWED_WIDTH, width - less);

export const createBookmarkRegistry = (
  compiled: CompiledDocxDocument,
  initialBookmarkId: number
) => {
  let nextBookmarkId = initialBookmarkId;
  const allocateBookmarkId = (): number => {
    const id = nextBookmarkId;

    nextBookmarkId += 1;

    return id;
  };
  const namedBookmarksByLower = new Map<string, OoxmlBookmarkEntry>();
  const opaqueBookmarks = new Map<string, OoxmlBookmarkEntry>();

  const registerBookmarks = (blocks: readonly CompiledBlock[]) => {
    for (const block of blocks) {
      if (block.kind === 'paragraph') {
        let sameAsNamed = false;

        if (
          block.namedBookmark &&
          isValidUserBookmarkSlug(block.namedBookmark)
        ) {
          const lower = block.namedBookmark.toLowerCase();

          if (!namedBookmarksByLower.has(lower)) {
            namedBookmarksByLower.set(lower, {
              id: allocateBookmarkId(),
              name: block.namedBookmark,
            });
          }
          sameAsNamed = block.bookmark === block.namedBookmark;
        }
        const opaqueKeys: string[] = [];

        if (block.bookmark && !sameAsNamed) opaqueKeys.push(block.bookmark);
        if (block.bookmarkAliases) {
          for (const alias of block.bookmarkAliases) {
            if (alias && alias !== block.namedBookmark) opaqueKeys.push(alias);
          }
        }
        if (opaqueKeys.length > 0) {
          const existing =
            block.bookmark && !sameAsNamed
              ? opaqueBookmarks.get(block.bookmark)
              : undefined;
          const targetEntry =
            existing ??
            (() => {
              const id = allocateBookmarkId();

              return { id, name: `bookmark_${id}` };
            })();

          for (const key of opaqueKeys) {
            if (!opaqueBookmarks.has(key)) {
              opaqueBookmarks.set(key, targetEntry);
            }
          }
        }
      } else if (block.kind === 'blockquote' || block.kind === 'toc') {
        registerBookmarks(block.children);
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            registerBookmarks(cell.children);
          }
        }
      }
    }
  };

  registerBookmarks(compiled.blocks);
  for (const fn of compiled.footnotes) registerBookmarks(fn.blocks);
  if (compiled.storyBlocks) {
    for (const storyBlocks of compiled.storyBlocks.values()) {
      registerBookmarks(storyBlocks);
    }
  }

  const emittedBookmarkIds = new Set<number>();
  const decodeBookmarkTarget = (target: string) => {
    try {
      return decodeURIComponent(target);
    } catch {
      try {
        return decodeURI(target);
      } catch {
        return target;
      }
    }
  };
  const resolveBookmarkTarget = (target: string) => {
    const direct =
      namedBookmarksByLower.get(target.toLowerCase()) ??
      opaqueBookmarks.get(target);

    if (direct) return direct;
    const decoded = decodeBookmarkTarget(target);

    return decoded === target
      ? undefined
      : (namedBookmarksByLower.get(decoded.toLowerCase()) ??
          opaqueBookmarks.get(decoded));
  };

  const resolveWordFieldInstruction = (instruction: string): string => {
    const match =
      /^(\s*(?:PAGE)?REF\s+)(?:"([^"]+)"|([^\s\\]+))([\s\S]*)$/i.exec(
        instruction
      );

    if (!match) return instruction;
    const [, prefix, quotedTarget, bareTarget, suffix] = match;
    const target = quotedTarget ?? bareTarget;
    const resolved = target ? resolveBookmarkTarget(target) : undefined;

    return resolved ? `${prefix}${resolved.name}${suffix}` : instruction;
  };

  const reviewBookmarkIds = new Map<string, number>();
  const getReviewBookmarkId = (name: string): number => {
    let id = reviewBookmarkIds.get(name);

    if (id === undefined) {
      id = allocateBookmarkId();
      reviewBookmarkIds.set(name, id);
    }

    return id;
  };

  return {
    allocateBookmarkId,
    emittedBookmarkIds,
    getNextBookmarkId: () => nextBookmarkId,
    getReviewBookmarkId,
    namedBookmarksByLower,
    opaqueBookmarks,
    resolveBookmarkTarget,
    resolveWordFieldInstruction,
  };
};
