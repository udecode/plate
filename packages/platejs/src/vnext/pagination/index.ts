import { type Descendant, getPlainText } from '../core';

export interface PageBoxConfig {
  readonly charsPerLine?: number;
  readonly lineHeightPx?: number;
  readonly pageHeightPx: number;
}

export interface PageSlice {
  readonly endBlock: number;
  readonly estimatedHeightPx: number;
  readonly pageIndex: number;
  readonly startBlock: number;
}

export function paginateBlocks(
  blocks: readonly Descendant[],
  config: PageBoxConfig
): PageSlice[] {
  const charsPerLine = Math.max(20, config.charsPerLine ?? 80);
  const lineHeightPx = config.lineHeightPx ?? 24;
  const pageHeight = Math.max(lineHeightPx, config.pageHeightPx);
  const pages: PageSlice[] = [];
  let start = 0;
  let acc = 0;

  for (let i = 0; i < blocks.length; i += 1) {
    const text = getPlainText([blocks[i]]);
    const lines = Math.max(1, Math.ceil(text.length / charsPerLine));
    const h = lines * lineHeightPx + 8;
    if (acc > 0 && acc + h > pageHeight) {
      pages.push({
        endBlock: i,
        estimatedHeightPx: acc,
        pageIndex: pages.length,
        startBlock: start,
      });
      start = i;
      acc = h;
    } else {
      acc += h;
    }
  }
  if (blocks.length > 0) {
    pages.push({
      endBlock: blocks.length,
      estimatedHeightPx: acc,
      pageIndex: pages.length,
      startBlock: start,
    });
  }
  return pages;
}
