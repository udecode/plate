import type { Descendant } from '../../core';
import { extractOutline, type OutlineItem } from '../../outline';

export interface DocumentSkeleton {
  readonly blockCount: number;
  readonly headings: readonly OutlineItem[];
}

export function extractDocumentSkeleton(
  blocks: readonly Descendant[]
): DocumentSkeleton {
  return {
    blockCount: blocks.length,
    headings: extractOutline(blocks),
  };
}
