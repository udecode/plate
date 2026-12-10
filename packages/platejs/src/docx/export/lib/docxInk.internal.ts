import {
  type Descendant,
  type Editor,
  type EditorDocumentValue,
  ElementApi,
} from '../../../core';
import { getCompiledPlatePlugin } from '../../../internal/plugin/compilePlateModel';
import type { CompiledBlock } from './compileAstTypes';

export type DocxInkPassage = Readonly<{
  block: string;
  height: number;
  pngBytes: Uint8Array;
  width: number;
}>;

const MAX_DOCX_INK_WIDTH_PX = 560;

/**
 * Probe `BaseInkPlugin` dynamically (zero static dependency from `platejs/docx`
 * to `platejs/ink`) and collect pure-JS passive PNG renders for live ink marks.
 */
export const collectDocxInkPassages = (
  editor: Editor
): readonly DocxInkPassage[] => {
  const compiledInk = getCompiledPlatePlugin(editor, 'ink');

  if (!compiledInk) return [];

  const portal = editor.plugin(compiledInk) as Readonly<{
    installed?: boolean;
    read?: Readonly<{
      documentPassagesExport?: () => readonly DocxInkPassage[];
    }>;
  }>;

  if (!portal.installed || !portal.read?.documentPassagesExport) return [];

  return portal.read
    .documentPassagesExport()
    .filter(
      (passage) =>
        passage.pngBytes.length > 0 && passage.width > 0 && passage.height > 0
    );
};

const collectDescendantIds = (
  node: Descendant,
  topIndex: number,
  out: Map<string, number>
) => {
  if (!ElementApi.isElement(node)) return;
  if (typeof node.id === 'string' && node.id.length > 0) {
    out.set(node.id, topIndex);
  }
  for (const child of node.children) {
    collectDescendantIds(child, topIndex, out);
  }
};

const toDocxInkBlock = (passage: DocxInkPassage): CompiledBlock => {
  const scale = Math.min(1, MAX_DOCX_INK_WIDTH_PX / Math.max(1, passage.width));

  return {
    alt: 'Ink annotation',
    heightPx: Math.max(1, Math.round(passage.height * scale)),
    image: {
      bytes: passage.pngBytes,
      extension: 'png',
      height: passage.height,
      mimeType: 'image/png',
      width: passage.width,
    },
    kind: 'blockImage',
    widthPx: Math.max(1, Math.round(passage.width * scale)),
  };
};

/**
 * Splice ink annotation images directly after their anchored top-level blocks,
 * appending any unmatched passages cleanly at the end of the document body.
 */
export const insertDocxInkBlocks = (
  blocks: readonly CompiledBlock[],
  document: EditorDocumentValue,
  passages: readonly DocxInkPassage[]
): readonly CompiledBlock[] => {
  if (passages.length === 0) return blocks;

  const topIndexById = new Map<string, number>();

  document.children.forEach((child, index) => {
    collectDescendantIds(child, index, topIndexById);
  });

  const byTopIndex = new Map<number, CompiledBlock[]>();
  const trailing: CompiledBlock[] = [];

  for (const passage of passages) {
    const topIndex = topIndexById.get(passage.block);
    const inkBlock = toDocxInkBlock(passage);

    if (topIndex === undefined) {
      trailing.push(inkBlock);
    } else {
      const bucket = byTopIndex.get(topIndex);

      if (bucket) bucket.push(inkBlock);
      else byTopIndex.set(topIndex, [inkBlock]);
    }
  }

  const lastCompiledIndexForTop = new Map<number, number>();

  blocks.forEach((block, index) => {
    if (block.mainBlockIndex !== undefined) {
      lastCompiledIndexForTop.set(block.mainBlockIndex, index);
    }
  });

  const result: CompiledBlock[] = [];
  const emittedTopIndices = new Set<number>();

  blocks.forEach((block, index) => {
    result.push(block);
    const topIdx = block.mainBlockIndex;

    if (
      topIdx !== undefined &&
      lastCompiledIndexForTop.get(topIdx) === index &&
      byTopIndex.has(topIdx)
    ) {
      const attached = byTopIndex.get(topIdx);

      if (attached) {
        result.push(...attached);
        emittedTopIndices.add(topIdx);
      }
    }
  });

  for (const [topIdx, attached] of byTopIndex) {
    if (!emittedTopIndices.has(topIdx)) {
      result.push(...attached);
    }
  }
  result.push(...trailing);

  return result;
};
