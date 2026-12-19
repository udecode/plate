import type { Descendant } from '../../core';
import { extractOutline, type OutlineItem } from '../../outline';

/** Lightweight structural summary recording a document's block count and heading outline. */
export interface DocumentSkeleton {
  readonly blockCount: number;
  readonly headings: readonly OutlineItem[];
}

/** Extracts the block count and heading outline skeleton from document blocks. */
export function extractDocumentSkeleton(
  blocks: readonly Descendant[]
): DocumentSkeleton {
  return {
    blockCount: blocks.length,
    headings: extractOutline(blocks),
  };
}
