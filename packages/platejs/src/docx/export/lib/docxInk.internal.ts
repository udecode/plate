import {
  contributionFacet,
  createEditor,
  type DocumentJSON,
  type Editor,
  facet,
  isElementNode,
  type NodeJSON,
} from '../../../core';
import type { ProjectedDocument } from '../../../core/projection';
import { type DocxBlock, isLiveEditor } from '../../internal/docxCodec';
import type { DocxExportOptions } from './exportDocx';

export type DocxInkPassage = Readonly<{
  block: string;
  height: number;
  pngBytes: Uint8Array;
  root?: string;
  width: number;
}>;

const MAX_DOCX_INK_WIDTH_PX = 560;

type DrawInk = (
  editor: Editor,
  options: Readonly<{
    projection?: ProjectedDocument;
    roots: ReadonlySet<string>;
  }>
) => readonly DocxInkPassage[];

/** Draws the ink on the roots that the file has. Without `includeInk`, only a live editor with `InkExportPlugin` has any. */
export const collectDocxInkPassages = (
  source: DocumentJSON | Editor,
  {
    includeInk,
    plugins,
    projection,
  }: Pick<DocxExportOptions, 'includeInk' | 'plugins' | 'projection'>,
  { document, fromBase, stored }: ProjectedDocument & { stored: DocumentJSON },
  roots: ReadonlySet<string>
): readonly DocxInkPassage[] => {
  const isLive = isLiveEditor(source);
  if (includeInk === false || (!isLive && !includeInk)) return [];
  const editor = isLive
    ? source
    : createEditor({
        history: false,
        initialValue: stored,
        plugins,
        readOnly: true,
      });
  try {
    const draw = facet(editor, contributionFacet).find(
      ({ id }) => id === 'ink.documentPassagesExport'
    )?.value as DrawInk | undefined;
    if (!draw) {
      if (!includeInk) return [];
      throw new TypeError(
        "DOCX export needs InkExportPlugin from 'platejs/ink/export' among the plugins to include ink."
      );
    }
    // Accepted and review output have all words of the editor, and ink is on those.
    const isProposed = projection === 'proposed';
    return draw(editor, {
      ...(isProposed && { projection: { document, fromBase } }),
      roots,
    }).filter((p) => p.pngBytes.length > 0 && p.width > 0 && p.height > 0);
  } finally {
    if (!isLive) editor.destroy();
  }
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

const insertDocxInkIntoNodes = (
  blocks: readonly DocxBlock[],
  nodes: readonly NodeJSON[],
  passages: readonly DocxInkPassage[]
): readonly DocxBlock[] => {
  if (passages.length === 0) return blocks;
  const topById = new Map<string, number>();
  nodes.forEach((child, idx) => collectIds(child, idx, topById));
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

export const applyDocxInkPassages = <
  T extends Readonly<{
    blocks: readonly DocxBlock[];
    storyBlocks?: ReadonlyMap<string, readonly DocxBlock[]>;
  }>,
>(
  compiled: T,
  document: DocumentJSON,
  passages: readonly DocxInkPassage[]
): T => {
  if (passages.length === 0) return compiled;
  const storyIds = new Map<string, string>();
  for (const rootName of compiled.storyBlocks?.keys() ?? []) {
    const nodes =
      document.roots && Object.hasOwn(document.roots, rootName)
        ? document.roots[rootName]
        : undefined;
    if (!nodes) continue;
    const ids = new Map<string, number>();
    nodes.forEach((child, idx) => collectIds(child, idx, ids));
    for (const id of ids.keys()) storyIds.set(id, rootName);
  }
  const mainPassages: DocxInkPassage[] = [];
  const byStory = new Map<string, DocxInkPassage[]>();
  for (const passage of passages) {
    const rootName =
      passage.root && passage.root !== 'main'
        ? compiled.storyBlocks?.has(passage.root)
          ? passage.root
          : undefined
        : !passage.root
          ? storyIds.get(passage.block)
          : undefined;
    if (rootName) {
      const list = byStory.get(rootName) ?? [];
      list.push(passage);
      byStory.set(rootName, list);
    } else if (!passage.root || passage.root === 'main') {
      mainPassages.push(passage);
    }
  }
  const nextBlocks =
    mainPassages.length > 0
      ? insertDocxInkIntoNodes(compiled.blocks, document.children, mainPassages)
      : compiled.blocks;
  if (byStory.size === 0 || !compiled.storyBlocks) {
    return nextBlocks === compiled.blocks
      ? compiled
      : { ...compiled, blocks: nextBlocks };
  }
  const nextStories = new Map(compiled.storyBlocks);
  for (const [rootName, list] of byStory) {
    const story = nextStories.get(rootName);
    const nodes =
      document.roots && Object.hasOwn(document.roots, rootName)
        ? document.roots[rootName]
        : undefined;
    if (!story || !nodes) continue;
    nextStories.set(rootName, insertDocxInkIntoNodes(story, nodes, list));
  }
  return { ...compiled, blocks: nextBlocks, storyBlocks: nextStories };
};
