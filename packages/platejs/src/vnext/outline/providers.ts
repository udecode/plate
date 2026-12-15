import type { ElementNode, Path } from '../core';
import type { RootKey } from '../core/tree-api';
import {
  buildFoldingRegions,
  type FoldingRegions,
  type FoldRangeInput,
} from './folding-regions';

type ReadElement = ElementNode;

/** Context passed to `FoldProvider.provide`. */
export type FoldProviderContext = Readonly<{
  parentPath: Path;
  root: RootKey;
}>;

/** Schema-neutral provider discovering foldable sibling ranges in one container. */
export type FoldProvider = Readonly<{
  id: string;
  provide: (
    siblings: readonly ReadElement[],
    ctx: FoldProviderContext
  ) => readonly FoldRangeInput[];
}>;

/**
 * Create an O(N) stack-based fold provider for flat heading sections (`h1..h6`).
 * A heading of level `L` folds all following siblings until the next heading of
 * level `<= L` (or end of container).
 */
export const createHeadingFoldProvider = (
  options: Readonly<{
    getLevel: (block: ReadElement) => number | null | undefined;
    id?: string;
    kind?: string;
  }>
): FoldProvider => {
  const { getLevel, id = 'heading', kind = 'heading' } = options;

  return Object.freeze({
    id,
    provide: (siblings) => {
      const len = siblings.length;

      if (len < 2) return [];

      const out: FoldRangeInput[] = [];
      const stack: Array<{ index: number; level: number }> = [];

      for (let i = 0; i < len; i += 1) {
        const rawLevel = getLevel(siblings[i]);

        if (
          typeof rawLevel !== 'number' ||
          !Number.isFinite(rawLevel) ||
          rawLevel <= 0
        ) {
          continue;
        }

        while (stack.length > 0) {
          const top = stack.at(-1);

          if (!top || top.level < rawLevel) break;
          stack.pop();

          if (i - 1 > top.index) {
            out.push({
              endIndex: i - 1,
              includeHeader: false,
              kind,
              startIndex: top.index,
            });
          }
        }

        stack.push({ index: i, level: rawLevel });
      }

      while (stack.length > 0) {
        const popped = stack.pop();

        if (!popped) break;

        if (len - 1 > popped.index) {
          out.push({
            endIndex: len - 1,
            includeHeader: false,
            kind,
            startIndex: popped.index,
          });
        }
      }

      return out;
    },
  });
};

/**
 * Create an O(N) stack-based fold provider for flat indent-lists or outliner bullets.
 * An item at indent `d` folds all contiguous following items with indent `> d`.
 */
export const createIndentFoldProvider = (
  options: Readonly<{
    /** Close open indent items when a non-item block appears (default `true`). */
    breakOnNonItem?: boolean;
    getIndent: (block: ReadElement) => number;
    id?: string;
    /** Return `true` for blocks that participate in the indent hierarchy (default: `getIndent(block) >= 0`). */
    isItem?: (block: ReadElement) => boolean;
    kind?: string;
  }>
): FoldProvider => {
  const {
    breakOnNonItem = true,
    getIndent,
    id = 'indent',
    isItem,
    kind = 'indent',
  } = options;

  return Object.freeze({
    id,
    provide: (siblings) => {
      const len = siblings.length;

      if (len < 2) return [];

      const out: FoldRangeInput[] = [];
      const stack: Array<{ indent: number; index: number }> = [];
      let lastItemIndex = -1;

      const flushUntil = (minIndent: number, endIndex: number) => {
        while (stack.length > 0) {
          const top = stack.at(-1);

          if (!top || top.indent < minIndent) break;
          stack.pop();

          if (endIndex > top.index) {
            out.push({
              endIndex,
              includeHeader: false,
              kind,
              startIndex: top.index,
            });
          }
        }
      };

      for (let i = 0; i < len; i += 1) {
        const block = siblings[i];
        const rawIndent = getIndent(block);
        const validIndent =
          typeof rawIndent === 'number' &&
          Number.isFinite(rawIndent) &&
          rawIndent >= 0;
        const participates = isItem
          ? isItem(block) && validIndent
          : validIndent;

        if (!participates) {
          if (breakOnNonItem && stack.length > 0) {
            flushUntil(-Infinity, lastItemIndex);
          }
          continue;
        }

        flushUntil(rawIndent, lastItemIndex);
        stack.push({ indent: rawIndent, index: i });
        lastItemIndex = i;
      }

      if (stack.length > 0) {
        flushUntil(-Infinity, lastItemIndex);
      }

      return out;
    },
  });
};

/**
 * Create a fold provider matching individual blocks (such as code blocks,
 * callouts, or inactive conditional branches). Defaults to `includeHeader: true`.
 */
export const createBlockFoldProvider = (
  options: Readonly<{
    id?: string;
    includeHeader?: boolean;
    kind?: string;
    match: (
      block: ReadElement,
      index: number,
      siblings: readonly ReadElement[]
    ) => boolean;
  }>
): FoldProvider => {
  const { id = 'block', includeHeader = true, kind = 'block', match } = options;

  return Object.freeze({
    id,
    provide: (siblings) => {
      const out: FoldRangeInput[] = [];

      for (let i = 0; i < siblings.length; i += 1) {
        if (match(siblings[i], i, siblings)) {
          out.push({
            endIndex: i,
            includeHeader,
            kind,
            startIndex: i,
          });
        }
      }

      return out;
    },
  });
};

/**
 * Create an O(N) fold provider for contiguous sibling groups sharing a non-null
 * group key (such as table row groups or log clusters).
 */
export const createGroupFoldProvider = (
  options: Readonly<{
    getGroupKey: (block: ReadElement) => string | null | undefined;
    id?: string;
    includeHeader?: boolean;
    kind?: string;
    /** Minimum consecutive matching siblings to emit a fold region (default `2`). */
    minSize?: number;
  }>
): FoldProvider => {
  const {
    getGroupKey,
    id = 'group',
    includeHeader = false,
    kind = 'group',
    minSize = 2,
  } = options;
  const effectiveMin = Math.max(includeHeader ? 1 : 2, Math.trunc(minSize));

  return Object.freeze({
    id,
    provide: (siblings) => {
      const len = siblings.length;

      if (len < effectiveMin) return [];

      const out: FoldRangeInput[] = [];
      let runKey: string | null = null;
      let runStart = 0;

      const finishRun = (runEnd: number) => {
        if (runKey !== null && runEnd - runStart + 1 >= effectiveMin) {
          out.push({
            endIndex: runEnd,
            includeHeader,
            kind,
            startIndex: runStart,
          });
        }
      };

      for (let i = 0; i < len; i += 1) {
        const raw = getGroupKey(siblings[i]);
        const key = typeof raw === 'string' && raw.length > 0 ? raw : null;

        if (key !== runKey) {
          finishRun(i - 1);
          runKey = key;
          runStart = i;
        }
      }
      finishRun(len - 1);

      return out;
    },
  });
};

/** Evaluate one or more `FoldProvider`s over `siblings` and return sanitized `FoldingRegions`. */
export const computeFoldingRegions = (
  siblings: readonly ReadElement[],
  providers: readonly FoldProvider[],
  ctx: FoldProviderContext
): FoldingRegions => {
  if (siblings.length === 0 || providers.length === 0) {
    return buildFoldingRegions([]);
  }

  if (providers.length === 1) {
    return buildFoldingRegions(providers[0].provide(siblings, ctx));
  }

  const merged: FoldRangeInput[] = [];

  for (const provider of providers) {
    const provided = provider.provide(siblings, ctx);

    for (const item of provided) {
      merged.push(item);
    }
  }

  return buildFoldingRegions(merged);
};
