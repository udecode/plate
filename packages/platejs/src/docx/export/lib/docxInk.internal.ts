import {
  contributionFacet,
  type DocumentJSON,
  type Editor,
  facet,
  isElementNode,
  type NodeJSON,
} from '../../../core';
import type { DocxBlock } from '../../internal/docxCodec';

export type DocxInkPassage = Readonly<{
  block: string;
  height: number;
  pngBytes: Uint8Array;
  width: number;
}>;

const MAX_DOCX_INK_WIDTH_PX = 560;

export const collectDocxInkPassages = (
  editor: Editor
): readonly DocxInkPassage[] => {
  const fn = facet(editor, contributionFacet).find(
    (c) => c.id === 'ink.documentPassagesExport'
  )?.value as ((ed: Editor) => readonly DocxInkPassage[]) | undefined;
  return typeof fn === 'function'
    ? fn(editor).filter(
        (p) => p.pngBytes.length > 0 && p.width > 0 && p.height > 0
      )
    : [];
};

const collectIds = (
  node: NodeJSON,
  topIdx: number,
  out: Map<string, number>
) => {
  if (!isElementNode(node)) return;
  if (typeof node.id === 'string' && node.id.length > 0) {
    out.set(node.id, topIdx);
  }
  for (const child of node.children) collectIds(child, topIdx, out);
};

export const insertDocxInkBlocks = (
  blocks: readonly DocxBlock[],
  document: DocumentJSON,
  passages: readonly DocxInkPassage[]
): readonly DocxBlock[] => {
  if (passages.length === 0) return blocks;
  const topById = new Map<string, number>();
  document.children.forEach((child, idx) => collectIds(child, idx, topById));
  const byTop = new Map<number, DocxBlock[]>();
  const trailing: DocxBlock[] = [];
  for (const p of passages) {
    const scale = Math.min(1, MAX_DOCX_INK_WIDTH_PX / Math.max(1, p.width));
    const inkBlock: DocxBlock = {
      alt: 'Ink annotation',
      heightPx: Math.max(1, Math.round(p.height * scale)),
      image: {
        bytes: p.pngBytes,
        extension: 'png',
        height: p.height,
        mimeType: 'image/png',
        width: p.width,
      },
      kind: 'blockImage',
      widthPx: Math.max(1, Math.round(p.width * scale)),
    };
    const top = topById.get(p.block);
    if (top === undefined) trailing.push(inkBlock);
    else {
      const bucket = byTop.get(top) ?? [];
      bucket.push(inkBlock);
      byTop.set(top, bucket);
    }
  }
  const lastIdx = new Map<number, number>();
  blocks.forEach((b, i) => {
    if (b.mainBlockIndex !== undefined) lastIdx.set(b.mainBlockIndex, i);
  });
  const result: DocxBlock[] = [];
  const emitted = new Set<number>();
  blocks.forEach((b, i) => {
    result.push(b);
    const top = b.mainBlockIndex;
    const list = top !== undefined ? byTop.get(top) : undefined;
    if (top !== undefined && lastIdx.get(top) === i && list) {
      result.push(...list);
      emitted.add(top);
    }
  });
  for (const [top, list] of byTop) {
    if (!emitted.has(top)) result.push(...list);
  }
  result.push(...trailing);
  return result;
};
