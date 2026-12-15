import {
  type Descendant,
  getPlainText,
  isElementNode,
  type Path,
} from '../core';

export * from './folding-regions';
export * from './providers';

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
  const walk = (
    list: readonly Descendant[],
    prefix: Path,
    topIndex: number
  ) => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      const path = [...prefix, i];
      const blockIndex = prefix.length === 0 ? i : topIndex;
      const level = headingLevelOf(node);
      if (level !== null) {
        items.push({
          blockIndex,
          level,
          path,
          text: getPlainText([node]),
        });
      } else if (isElementNode(node)) {
        walk(node.children, path, blockIndex);
      }
    }
  };
  walk(blocks, [], 0);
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
