import { pathCompare } from './clone';
import { words } from './render-values';
import {
  type Descendant,
  isElementNode,
  type Path,
  type Selection,
} from './types';

export function validPaths(paths: unknown): Path[] {
  return Array.isArray(paths)
    ? paths.filter(
        (p): p is Path =>
          Array.isArray(p) && p.every((n) => typeof n === 'number')
      )
    : [];
}

export function gridPaths(
  grid: Extract<Selection, { kind: 'grid' }> & {
    readonly paths?: readonly Path[];
  }
): Path[] {
  const paths = validPaths(grid.paths);
  if (!paths.length) {
    const { anchorCell, focusCell, tablePath } = grid;
    if (
      Array.isArray(tablePath) &&
      Array.isArray(anchorCell) &&
      Array.isArray(focusCell) &&
      typeof anchorCell[0] === 'number' &&
      typeof anchorCell[1] === 'number' &&
      typeof focusCell[0] === 'number' &&
      typeof focusCell[1] === 'number'
    ) {
      return rectanglePaths(grid);
    }
    return paths;
  }
  const seen = new Set<string>();
  return paths.sort(pathCompare).filter((path) => {
    const key = path.join(',');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function rectanglePaths({
  anchorCell,
  focusCell,
  tablePath,
}: Extract<Selection, { kind: 'grid' }>): Path[] {
  const paths: Path[] = [];
  if (
    !Array.isArray(tablePath) ||
    !Array.isArray(anchorCell) ||
    !Array.isArray(focusCell)
  ) {
    return paths;
  }
  const minR = Math.min(anchorCell[0], focusCell[0]);
  const maxR = Math.max(anchorCell[0], focusCell[0]);
  const minC = Math.min(anchorCell[1], focusCell[1]);
  const maxC = Math.max(anchorCell[1], focusCell[1]);
  for (let r = minR; r <= maxR; r += 1) {
    for (let c = minC; c <= maxC; c += 1) paths.push([...tablePath, r, c]);
  }
  return paths;
}

export const TABLE_CELL_TYPES =
  /*#__PURE__*/
  words('tableCell tableHeader tableHeaderCell table-cell table-header td th');

export const TABLE_ROW_TYPES =
  /*#__PURE__*/
  words('table-row tableRow tr');

export const TABLE_BOUNDARY_TYPES =
  /*#__PURE__*/
  words(
    'table table-row tableRow tr tableCell tableHeader tableHeaderCell table-cell table-header td th'
  );

export function selectedCells(
  selection: Selection | null,
  nodeAt: (path: Path, root?: string) => Descendant | null
) {
  if (selection?.kind !== 'node' && selection?.kind !== 'grid') return null;
  const root = selection.root ?? undefined;
  const paths =
    selection.kind === 'grid' ? gridPaths(selection) : selection.paths;
  if (
    !paths.length ||
    !paths.every((path) => {
      const node = nodeAt(path, root);
      return isElementNode(node) && TABLE_CELL_TYPES.has(node.type);
    })
  ) {
    return null;
  }
  return { paths, root };
}
