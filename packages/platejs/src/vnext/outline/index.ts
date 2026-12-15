import {
  type Descendant,
  getPlainText,
  isElementNode,
  type Path,
} from '../core';

export interface OutlineItem {
  readonly blockIndex: number;
  readonly level: number;
  readonly path: Path;
  readonly text: string;
}

function headingLevelOf(node: Descendant): number | null {
  if (!isElementNode(node)) return null;
  if (/^h[1-6]$/.test(node.type)) return Number(node.type.slice(1));
  if (node.type === 'heading') {
    return Math.min(6, Math.max(1, Number(node.level) || 1));
  }
  return null;
}

export function extractOutline(blocks: readonly Descendant[]): OutlineItem[] {
  const items: OutlineItem[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const level = headingLevelOf(blocks[i]);
    if (level !== null) {
      items.push({
        blockIndex: i,
        level,
        path: [i],
        text: getPlainText([blocks[i]]),
      });
    }
  }
  return items;
}

export function hoistSection(
  blocks: readonly Descendant[],
  headingBlockIndex: number
): readonly Descendant[] {
  const startNode = blocks[headingBlockIndex];
  const startLevel = startNode ? headingLevelOf(startNode) : null;
  if (startLevel === null) return [];
  let end = blocks.length;
  for (let i = headingBlockIndex + 1; i < blocks.length; i += 1) {
    const lvl = headingLevelOf(blocks[i]);
    if (lvl !== null && lvl <= startLevel) {
      end = i;
      break;
    }
  }
  return blocks.slice(headingBlockIndex, end);
}
