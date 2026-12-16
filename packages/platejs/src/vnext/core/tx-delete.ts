import { cloneValue, pathCompare, pathEquals, pathIsAncestor } from './clone';
import type { CompiledSchema } from './schema';
import type { Descendant, Path, Point, Selection, TextNode } from './types';
import { isElementNode, isTextNode } from './types';

const DEFAULT_INLINE_TYPES = new Set([
  'a',
  'comment',
  'date',
  'inline_equation',
  'link',
  'mention',
  'span',
]);
const DEFAULT_VOID_TYPES = new Set(['hr', 'image', 'img']);
const TABLE_BOUNDARY_TYPES = new Set([
  'table',
  'table-cell',
  'table-header',
  'table-row',
  'tableCell',
  'tableHeader',
  'tableRow',
  'td',
  'th',
  'tr',
]);
const TABLE_CELL_TYPES = new Set([
  'table-cell',
  'table-header',
  'tableCell',
  'tableHeader',
  'td',
  'th',
]);

interface RangeRootResolution {
  readonly ok: boolean;
  readonly root?: string;
}

interface TxDeleteHost {
  readonly deleteText: (
    path: Path,
    offset: number,
    length: number,
    root?: string
  ) => void;
  readonly findAdjacentTextLeaf: (
    path: Path,
    direction: 'next' | 'prev',
    root?: string
  ) => { readonly leaf: TextNode; readonly path: Path } | null;
  readonly findFirstTextPoint: (
    targetPath: Path,
    root?: string
  ) => Point | null;
  readonly findLastTextPoint: (targetPath: Path, root?: string) => Point | null;
  readonly getCurSel: () => Selection | null;
  readonly getNode: (path: Path, root?: string) => Descendant | null;
  readonly getRootChildren: (root?: string) => readonly Descendant[];
  readonly insertNodes: (
    path: Path,
    index: number,
    nodes: readonly Descendant[],
    root?: string
  ) => void;
  readonly joinNodes: (path: Path, root?: string) => void;
  readonly normalizeRoot: (root?: string) => string | undefined;
  readonly removeNodes: (
    path: Path,
    index: number,
    count: number,
    root?: string
  ) => void;
  readonly resolveRangeRoot: (
    range: {
      readonly anchor: Point;
      readonly focus: Point;
      readonly root?: string;
    },
    explicitRoot?: string
  ) => RangeRootResolution;
  readonly schema: CompiledSchema;
  readonly setSelection: (selection: Selection | null) => void;
}

interface TxDeleteHelpers {
  readonly deleteExpandedTextRange: (
    anchor: Point,
    focus: Point,
    root?: string
  ) => Point | null;
  readonly deleteTextFromHandle: (
    pathOrOpts?: Path | Record<string, unknown>,
    offset?: number,
    length?: number,
    root?: string
  ) => void;
  readonly hasVoidAncestor: (path: Path, root?: string) => boolean;
}

function hasSameLeafMarks(a: Descendant, b: Descendant): boolean {
  if (!isTextNode(a) || !isTextNode(b)) return false;
  const aKeys = Object.keys(a)
    .filter((k) => k !== 'text' && a[k] !== undefined)
    .sort();
  const bKeys = Object.keys(b)
    .filter((k) => k !== 'text' && b[k] !== undefined)
    .sort();
  return (
    aKeys.length === bKeys.length &&
    aKeys.every((k, idx) => k === bKeys[idx] && Object.is(a[k], b[k]))
  );
}

/** Creates text-range and collapsed deletion helpers bound to a transaction host. */
export function createTxDeleteHelpers(host: TxDeleteHost): TxDeleteHelpers {
  const activeSchema = host.schema;

  const isVoidElement = (node: Descendant | null | undefined): boolean => {
    if (!node || !isElementNode(node)) return false;
    if (activeSchema.isVoid(node.type) || DEFAULT_VOID_TYPES.has(node.type)) {
      return true;
    }
    const def = activeSchema.nodes.get(node.type) as
      | { readonly isVoid?: boolean }
      | undefined;
    return def?.isVoid === true;
  };

  const findFirstNonVoidTextPointInNode = (
    node: Descendant,
    path: Path
  ): Point | null => {
    if (isTextNode(node)) return { offset: 0, path };
    if (isVoidElement(node)) return null;
    for (let i = 0; i < node.children.length; i += 1) {
      const pt = findFirstNonVoidTextPointInNode(node.children[i], [
        ...path,
        i,
      ]);
      if (pt) return pt;
    }
    return null;
  };

  const findLastNonVoidTextPointInNode = (
    node: Descendant,
    path: Path
  ): Point | null => {
    if (isTextNode(node)) return { offset: node.text.length, path };
    if (isVoidElement(node)) return null;
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const pt = findLastNonVoidTextPointInNode(node.children[i], [...path, i]);
      if (pt) return pt;
    }
    return null;
  };

  const isInlineElementAt = (path: Path, root?: string): boolean => {
    if (path.length < 2) return false;
    const node = host.getNode(path, root);
    if (!node || !isElementNode(node)) return false;
    const def = activeSchema.nodes.get(node.type) as
      | { readonly isInline?: boolean }
      | undefined;
    if (activeSchema.isInline(node.type) || def?.isInline === true) return true;
    const parent = host.getNode(path.slice(0, -1), root);
    if (parent && isElementNode(parent) && parent.children.some(isTextNode)) {
      return true;
    }
    return DEFAULT_INLINE_TYPES.has(node.type);
  };

  const findTextBlockPath = (leafPath: Path, root?: string): Path => {
    let cur = leafPath.slice(0, -1);
    while (cur.length >= 2 && isInlineElementAt(cur, root)) {
      cur = cur.slice(0, -1);
    }
    return cur;
  };

  const findVoidAncestorPath = (path: Path, root?: string): Path | null => {
    for (let len = 1; len <= path.length; len += 1) {
      const p = path.slice(0, len);
      if (isVoidElement(host.getNode(p, root))) return p;
    }
    return null;
  };

  const hasVoidAncestor = (path: Path, root?: string): boolean =>
    findVoidAncestorPath(path, root) !== null;

  const findVoidInSubtree = (
    node: Descendant | null,
    path: Path,
    preferLast: boolean
  ): Path | null => {
    if (!node || !isElementNode(node)) return null;
    if (isVoidElement(node)) return path;
    if (preferLast) {
      for (let i = node.children.length - 1; i >= 0; i -= 1) {
        const found = findVoidInSubtree(node.children[i], [...path, i], true);
        if (found) return found;
      }
      return null;
    }
    for (let i = 0; i < node.children.length; i += 1) {
      const found = findVoidInSubtree(node.children[i], [...path, i], false);
      if (found) return found;
    }
    return null;
  };

  const findVoidBetweenPath = (
    pathA: Path,
    pathB: Path,
    root?: string,
    preferLast = false
  ): Path | null => {
    const cmp = pathCompare(pathA, pathB);
    if (cmp === 0) return null;
    const lo = cmp < 0 ? pathA : pathB;
    const hi = cmp < 0 ? pathB : pathA;
    let commonLen = 0;
    const minLen = Math.min(lo.length, hi.length);
    while (commonLen < minLen && lo[commonLen] === hi[commonLen]) {
      commonLen += 1;
    }
    if (commonLen >= lo.length || commonLen >= hi.length) return null;

    const commonAncestor = lo.slice(0, commonLen);

    const checkLoSide = (): Path | null => {
      if (preferLast) {
        for (let depth = commonLen + 1; depth < lo.length; depth += 1) {
          const parentPath = lo.slice(0, depth);
          const count = getChildCount(parentPath, root);
          for (let idx = count - 1; idx > lo[depth]; idx -= 1) {
            const p = [...parentPath, idx];
            const found = findVoidInSubtree(host.getNode(p, root), p, true);
            if (found) return found;
          }
        }
      } else {
        for (let depth = lo.length - 1; depth > commonLen; depth -= 1) {
          const parentPath = lo.slice(0, depth);
          const count = getChildCount(parentPath, root);
          for (let idx = lo[depth] + 1; idx < count; idx += 1) {
            const p = [...parentPath, idx];
            const found = findVoidInSubtree(host.getNode(p, root), p, false);
            if (found) return found;
          }
        }
      }
      return null;
    };

    const checkMiddle = (): Path | null => {
      if (preferLast) {
        for (let idx = hi[commonLen] - 1; idx > lo[commonLen]; idx -= 1) {
          const p = [...commonAncestor, idx];
          const found = findVoidInSubtree(host.getNode(p, root), p, true);
          if (found) return found;
        }
      } else {
        for (let idx = lo[commonLen] + 1; idx < hi[commonLen]; idx += 1) {
          const p = [...commonAncestor, idx];
          const found = findVoidInSubtree(host.getNode(p, root), p, false);
          if (found) return found;
        }
      }
      return null;
    };

    const checkHiSide = (): Path | null => {
      if (preferLast) {
        for (let depth = hi.length - 1; depth > commonLen; depth -= 1) {
          const parentPath = hi.slice(0, depth);
          for (let idx = hi[depth] - 1; idx >= 0; idx -= 1) {
            const p = [...parentPath, idx];
            const found = findVoidInSubtree(host.getNode(p, root), p, true);
            if (found) return found;
          }
        }
      } else {
        for (let depth = commonLen + 1; depth < hi.length; depth += 1) {
          const parentPath = hi.slice(0, depth);
          for (let idx = 0; idx < hi[depth]; idx += 1) {
            const p = [...parentPath, idx];
            const found = findVoidInSubtree(host.getNode(p, root), p, false);
            if (found) return found;
          }
        }
      }
      return null;
    };

    if (preferLast) {
      return checkHiSide() ?? checkMiddle() ?? checkLoSide();
    }
    return checkLoSide() ?? checkMiddle() ?? checkHiSide();
  };

  const hasVoidBetween = (pathA: Path, pathB: Path, root?: string): boolean =>
    findVoidBetweenPath(pathA, pathB, root) !== null;

  const findTableBoundaryPath = (path: Path, root?: string): Path | null => {
    for (let len = path.length; len >= 1; len -= 1) {
      const p = path.slice(0, len);
      const n = host.getNode(p, root);
      if (n && isElementNode(n) && TABLE_BOUNDARY_TYPES.has(n.type)) {
        return p;
      }
    }
    return null;
  };

  const crossesTableBoundary = (
    pathA: Path,
    pathB: Path,
    root?: string
  ): boolean => {
    const a = findTableBoundaryPath(pathA, root);
    const b = findTableBoundaryPath(pathB, root);
    if (a === null && b === null) return false;
    if (a === null || b === null) return true;
    return !pathEquals(a, b);
  };

  const isEmptyInlineElement = (node: Descendant): boolean => {
    if (!isElementNode(node)) return false;
    if (activeSchema.isVoid(node.type) || DEFAULT_VOID_TYPES.has(node.type)) {
      return false;
    }
    for (const ch of node.children) {
      if (isTextNode(ch)) {
        if (ch.text.length > 0) return false;
      } else if (!isEmptyInlineElement(ch)) {
        return false;
      }
    }
    return true;
  };

  const pruneEmptyAncestors = (
    startPath: Path,
    stopLen: number,
    root?: string
  ): void => {
    let cur = startPath;
    while (cur.length > stopLen) {
      const node = host.getNode(cur, root);
      if (
        node &&
        isElementNode(node) &&
        node.children.length === 0 &&
        !TABLE_BOUNDARY_TYPES.has(node.type)
      ) {
        host.removeNodes(cur.slice(0, -1), cur.at(-1) ?? 0, 1, root);
        cur = cur.slice(0, -1);
      } else {
        break;
      }
    }
  };

  const pruneLeadingEmptyInlineInSubtree = (
    containerPath: Path,
    root?: string
  ): void => {
    const chain: Path[] = [];
    let curPath = containerPath;
    while (true) {
      const curNode = host.getNode(curPath, root);
      if (
        !curNode ||
        !isElementNode(curNode) ||
        curNode.children.length === 0
      ) {
        break;
      }
      const firstPath = [...curPath, 0];
      const firstChild = curNode.children[0];
      if (!isElementNode(firstChild) || isVoidElement(firstChild)) break;
      if (!isInlineElementAt(firstPath, root)) break;
      chain.push(firstPath);
      curPath = firstPath;
    }
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const p = chain[i];
      const node = host.getNode(p, root);
      if (node && isEmptyInlineElement(node)) {
        host.removeNodes(p.slice(0, -1), p.at(-1) ?? 0, 1, root);
      } else {
        break;
      }
    }
  };

  const subtreeHasTableBoundary = (node: Descendant): boolean => {
    if (!isElementNode(node)) return false;
    if (TABLE_BOUNDARY_TYPES.has(node.type)) return true;
    for (const ch of node.children) {
      if (subtreeHasTableBoundary(ch)) return true;
    }
    return false;
  };

  const clearTableCell = (cellPath: Path, root?: string): void => {
    const cell = host.getNode(cellPath, root);
    if (!cell || !isElementNode(cell) || cell.children.length === 0) return;
    if (cell.children.length > 1) {
      host.removeNodes(cellPath, 1, cell.children.length - 1, root);
    }
    const first = host.getNode([...cellPath, 0], root);
    if (!first) return;
    if (isTextNode(first)) {
      if (first.text.length > 0) {
        host.deleteText([...cellPath, 0], 0, first.text.length, root);
      }
      return;
    }
    if (
      first.children.length === 1 &&
      isTextNode(first.children[0]) &&
      first.children[0].text.length === 0
    ) {
      return;
    }
    if (first.children.length > 0) {
      host.removeNodes([...cellPath, 0], 0, first.children.length, root);
    }
    host.insertNodes([...cellPath, 0], 0, [{ text: '' }], root);
  };

  const clearTableCellsInSubtree = (path: Path, root?: string): void => {
    const node = host.getNode(path, root);
    if (!node || !isElementNode(node)) return;
    if (TABLE_CELL_TYPES.has(node.type)) {
      clearTableCell(path, root);
      return;
    }
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      clearTableCellsInSubtree([...path, i], root);
    }
  };

  const resolveTextEndpoint = (pt: Point, root?: string): Point | null => {
    const node = host.getNode(pt.path, root);
    if (!node) return null;
    if (isTextNode(node)) {
      return {
        offset: Math.max(0, Math.min(pt.offset, node.text.length)),
        path: pt.path,
      };
    }
    return pt.offset === 0
      ? findFirstNonVoidTextPointInNode(node, pt.path)
      : findLastNonVoidTextPointInNode(node, pt.path);
  };

  const getChildCount = (parentPath: Path, root?: string): number => {
    if (parentPath.length === 0) return host.getRootChildren(root).length;
    const node = host.getNode(parentPath, root);
    return node && isElementNode(node) ? node.children.length : 0;
  };

  const deleteExpandedTextRange = (
    rawAnchor: Point,
    rawFocus: Point,
    rawRoot?: string
  ): Point | null => {
    const root = host.normalizeRoot(rawRoot);
    const anchor = resolveTextEndpoint(rawAnchor, root);
    const focus = resolveTextEndpoint(rawFocus, root);
    if (!anchor || !focus) return null;

    const cmp = pathCompare(anchor.path, focus.path);
    const start =
      cmp < 0 || (cmp === 0 && anchor.offset <= focus.offset) ? anchor : focus;
    const end = start === anchor ? focus : anchor;

    if (cmp === 0) {
      if (end.offset > start.offset && !hasVoidAncestor(start.path, root)) {
        host.deleteText(
          start.path,
          start.offset,
          end.offset - start.offset,
          root
        );
      }
      return { offset: start.offset, path: start.path };
    }

    let commonLen = 0;
    const minLen = Math.min(start.path.length, end.path.length);
    while (
      commonLen < minLen &&
      start.path[commonLen] === end.path[commonLen]
    ) {
      commonLen += 1;
    }
    if (commonLen >= start.path.length || commonLen >= end.path.length) {
      return { offset: start.offset, path: start.path };
    }

    const startBlockPath = findTextBlockPath(start.path, root);
    const endBlockPath = findTextBlockPath(end.path, root);
    const sameBlock = pathEquals(startBlockPath, endBlockPath);
    const crossesTable =
      !sameBlock && crossesTableBoundary(startBlockPath, endBlockPath, root);

    const commonAncestor = start.path.slice(0, commonLen);
    const sChild = start.path[commonLen];
    const eChild = end.path[commonLen];

    const pruneEmptyStartInline = (
      curResultPath: Path,
      curResultOffset: number
    ): Point => {
      const resultPath = curResultPath;
      const resultOffset = curResultOffset;
      let candidate = resultPath.slice(0, -1);

      while (candidate.length > startBlockPath.length) {
        const inlineNode = host.getNode(candidate, root);
        if (!inlineNode || !isEmptyInlineElement(inlineNode)) break;
        const parentPath = candidate.slice(0, -1);
        const idx = candidate.at(-1) ?? 0;
        host.removeNodes(parentPath, idx, 1, root);
        const parentNode = host.getNode(parentPath, root);
        if (parentNode && isElementNode(parentNode)) {
          if (parentNode.children.length === 0) {
            if (pathEquals(parentPath, startBlockPath)) {
              host.insertNodes(parentPath, 0, [{ text: '' }], root);
              return { offset: 0, path: [...parentPath, 0] };
            }
            candidate = parentPath;
            continue;
          }
          if (idx > 0) {
            const prevPt = findLastNonVoidTextPointInNode(
              parentNode.children[idx - 1],
              [...parentPath, idx - 1]
            );
            if (prevPt) return prevPt;
          }
          if (idx < parentNode.children.length) {
            const nextPt = findFirstNonVoidTextPointInNode(
              parentNode.children[idx],
              [...parentPath, idx]
            );
            if (nextPt) return { offset: 0, path: nextPt.path };
          }
          host.insertNodes(parentPath, idx, [{ text: '' }], root);
          return { offset: 0, path: [...parentPath, idx] };
        }
        candidate = parentPath;
      }

      return { offset: resultOffset, path: resultPath };
    };

    if (crossesTable) {
      // 1. Trim end leaf and clear/remove preceding siblings back-to-front
      const endLeaf = host.getNode(end.path, root);
      if (endLeaf && isTextNode(endLeaf) && end.offset > 0) {
        const delLen = Math.min(end.offset, endLeaf.text.length);
        if (delLen > 0) host.deleteText(end.path, 0, delLen, root);
      }
      for (let depth = end.path.length - 1; depth > commonLen; depth -= 1) {
        const parentPath = end.path.slice(0, depth);
        for (let idx = end.path[depth] - 1; idx >= 0; idx -= 1) {
          const sibPath = [...parentPath, idx];
          const sibNode = host.getNode(sibPath, root);
          if (sibNode && subtreeHasTableBoundary(sibNode)) {
            clearTableCellsInSubtree(sibPath, root);
          } else {
            host.removeNodes(parentPath, idx, 1, root);
          }
        }
      }

      // 2. Clear table cells or remove normal blocks strictly between start and end
      const commonInTable =
        findTableBoundaryPath(commonAncestor, root) !== null;
      for (let idx = eChild - 1; idx > sChild; idx -= 1) {
        const midPath = [...commonAncestor, idx];
        const midNode = host.getNode(midPath, root);
        if (
          commonInTable ||
          (midNode &&
            isElementNode(midNode) &&
            TABLE_BOUNDARY_TYPES.has(midNode.type))
        ) {
          clearTableCellsInSubtree(midPath, root);
        } else {
          host.removeNodes(commonAncestor, idx, 1, root);
        }
      }

      // 3. Trim start leaf and clear/remove following siblings back-to-front
      const startLeaf = host.getNode(start.path, root);
      if (
        startLeaf &&
        isTextNode(startLeaf) &&
        startLeaf.text.length > start.offset
      ) {
        host.deleteText(
          start.path,
          start.offset,
          startLeaf.text.length - start.offset,
          root
        );
      }
      for (let depth = start.path.length - 1; depth > commonLen; depth -= 1) {
        const parentPath = start.path.slice(0, depth);
        const parentNode = host.getNode(parentPath, root);
        if (!parentNode || !isElementNode(parentNode)) continue;
        for (
          let idx = parentNode.children.length - 1;
          idx > start.path[depth];
          idx -= 1
        ) {
          const sibPath = [...parentPath, idx];
          const sibNode = host.getNode(sibPath, root);
          if (sibNode && subtreeHasTableBoundary(sibNode)) {
            clearTableCellsInSubtree(sibPath, root);
          } else {
            host.removeNodes(parentPath, idx, 1, root);
          }
        }
      }

      return pruneEmptyStartInline(start.path, start.offset);
    }

    // 1. Trim end leaf from 0..end.offset and strip preceding siblings up to commonAncestor + 1
    const endLeaf = host.getNode(end.path, root);
    if (endLeaf && isTextNode(endLeaf) && end.offset > 0) {
      const delLen = Math.min(end.offset, endLeaf.text.length);
      if (delLen > 0) {
        host.deleteText(end.path, 0, delLen, root);
      }
    }
    for (let depth = end.path.length - 1; depth > commonLen; depth -= 1) {
      const childIdx = end.path[depth];
      if (childIdx > 0) {
        host.removeNodes(end.path.slice(0, depth), 0, childIdx, root);
      }
    }

    // 2. Remove middle siblings strictly between start and end under commonAncestor
    if (eChild - sChild > 1) {
      host.removeNodes(commonAncestor, sChild + 1, eChild - sChild - 1, root);
    }

    // 3. Trim start leaf from start.offset..end and strip following siblings up to commonAncestor + 1
    const startLeaf = host.getNode(start.path, root);
    if (
      startLeaf &&
      isTextNode(startLeaf) &&
      startLeaf.text.length > start.offset
    ) {
      host.deleteText(
        start.path,
        start.offset,
        startLeaf.text.length - start.offset,
        root
      );
    }
    for (let depth = start.path.length - 1; depth > commonLen; depth -= 1) {
      const parentPath = start.path.slice(0, depth);
      const parentNode = host.getNode(parentPath, root);
      if (parentNode && isElementNode(parentNode)) {
        const afterStart = start.path[depth] + 1;
        const trailingCount = parentNode.children.length - afterStart;
        if (trailingCount > 0) {
          host.removeNodes(parentPath, afterStart, trailingCount, root);
        }
      }
    }

    if (sameBlock) {
      // 4a. Same text-block: prune emptied inline elements/leaves and merge adjacent matching text leaves
      const rightPath = [...commonAncestor, sChild + 1];
      const rightNode = host.getNode(rightPath, root);
      if (rightNode) {
        if (isTextNode(rightNode) && rightNode.text.length === 0) {
          host.removeNodes(commonAncestor, sChild + 1, 1, root);
        } else if (isElementNode(rightNode)) {
          pruneLeadingEmptyInlineInSubtree(rightPath, root);
          const rightAfter = host.getNode(rightPath, root);
          if (rightAfter && isEmptyInlineElement(rightAfter)) {
            host.removeNodes(commonAncestor, sChild + 1, 1, root);
          }
        }
      }

      const result = pruneEmptyStartInline(start.path, start.offset);
      const resultParentPath = result.path.slice(0, -1);
      const idx = result.path.at(-1) ?? 0;
      const parent = host.getNode(resultParentPath, root);
      if (parent && isElementNode(parent) && idx + 1 < parent.children.length) {
        const cur = parent.children[idx];
        const next = parent.children[idx + 1];
        if (isTextNode(cur) && isTextNode(next)) {
          if (next.text.length === 0) {
            host.removeNodes(resultParentPath, idx + 1, 1, root);
          } else if (hasSameLeafMarks(cur, next)) {
            host.joinNodes([...resultParentPath, idx + 1], root);
          }
        }
      }
      return result;
    }

    // 4b. Cross-block delete: prune emptied start inlines, then merge surviving end block into start block
    const commonCountBeforePrune = getChildCount(commonAncestor, root);
    const result = pruneEmptyStartInline(start.path, start.offset);
    const commonCountAfterPrune = getChildCount(commonAncestor, root);
    const endSlotInCommon =
      sChild + 1 - (commonCountBeforePrune - commonCountAfterPrune);

    const survivingEndBlockPath: Path = [
      ...commonAncestor,
      endSlotInCommon,
      ...new Array<number>(
        Math.max(0, endBlockPath.length - commonLen - 1)
      ).fill(0),
    ];
    pruneLeadingEmptyInlineInSubtree(survivingEndBlockPath, root);

    const startBlock = host.getNode(startBlockPath, root);
    const endBlockAfter = host.getNode(survivingEndBlockPath, root);
    if (
      startBlock &&
      endBlockAfter &&
      isElementNode(startBlock) &&
      isElementNode(endBlockAfter) &&
      !hasVoidAncestor(startBlockPath, root) &&
      !hasVoidAncestor(survivingEndBlockPath, root) &&
      activeSchema.canPlace(endBlockAfter.children, {
        parentType: startBlock.type,
      })
    ) {
      const endInlineChildren = cloneValue(endBlockAfter.children);
      const isTrivialEmptyEnd =
        endInlineChildren.length === 0 ||
        (endInlineChildren.length === 1 &&
          isTextNode(endInlineChildren[0]) &&
          endInlineChildren[0].text.length === 0 &&
          Object.keys(endInlineChildren[0]).length === 1);
      const startIsAncestorOfEnd = pathIsAncestor(
        startBlockPath,
        survivingEndBlockPath
      );
      const insertIdx = startIsAncestorOfEnd
        ? Math.min(
            startBlock.children.length,
            (result.path[startBlockPath.length] ?? 0) + 1
          )
        : startBlock.children.length;

      // Remove end block before inserting into start block so nested-list ancestors never shift insertIdx.
      host.removeNodes(
        survivingEndBlockPath.slice(0, -1),
        survivingEndBlockPath.at(-1) ?? 0,
        1,
        root
      );
      pruneEmptyAncestors(survivingEndBlockPath.slice(0, -1), commonLen, root);

      if (!isTrivialEmptyEnd) {
        const refreshedStart = host.getNode(startBlockPath, root);
        const safeInsertIdx =
          refreshedStart && isElementNode(refreshedStart)
            ? Math.min(insertIdx, refreshedStart.children.length)
            : insertIdx;
        host.insertNodes(
          startBlockPath,
          safeInsertIdx,
          endInlineChildren,
          root
        );
        if (safeInsertIdx > 0) {
          const mergedStart = host.getNode(startBlockPath, root);
          if (mergedStart && isElementNode(mergedStart)) {
            const leftLeaf = mergedStart.children[safeInsertIdx - 1];
            const rightLeaf = mergedStart.children[safeInsertIdx];
            if (
              leftLeaf &&
              rightLeaf &&
              isTextNode(leftLeaf) &&
              isTextNode(rightLeaf) &&
              hasSameLeafMarks(leftLeaf, rightLeaf)
            ) {
              host.joinNodes([...startBlockPath, safeInsertIdx], root);
            }
          }
        }
      }
    }

    return result;
  };

  const removeInlineVoidAt = (
    voidPath: Path,
    blockPath: Path,
    targetRoot: string | undefined,
    updateSelection: boolean
  ): void => {
    const parentPath = voidPath.slice(0, -1);
    const idx = voidPath.at(-1) ?? 0;
    host.removeNodes(parentPath, idx, 1, targetRoot);

    let nextSelPt: Point | null = null;
    const parent = host.getNode(parentPath, targetRoot);
    if (parent && isElementNode(parent)) {
      if (idx > 0 && idx < parent.children.length) {
        const left = parent.children[idx - 1];
        const right = parent.children[idx];
        if (isTextNode(left) && isTextNode(right)) {
          const leftLen = left.text.length;
          if (hasSameLeafMarks(left, right)) {
            host.joinNodes([...parentPath, idx], targetRoot);
          }
          nextSelPt = { offset: leftLen, path: [...parentPath, idx - 1] };
        }
      }
      if (!nextSelPt && idx > 0) {
        nextSelPt = findLastNonVoidTextPointInNode(parent.children[idx - 1], [
          ...parentPath,
          idx - 1,
        ]);
      }
      if (!nextSelPt && idx < parent.children.length) {
        nextSelPt = findFirstNonVoidTextPointInNode(parent.children[idx], [
          ...parentPath,
          idx,
        ]);
      }
      if (!nextSelPt && parent.children.length === 0) {
        if (pathEquals(parentPath, blockPath)) {
          host.insertNodes(parentPath, 0, [{ text: '' }], targetRoot);
          nextSelPt = { offset: 0, path: [...parentPath, 0] };
        } else {
          pruneEmptyAncestors(parentPath, blockPath.length, targetRoot);
          const block = host.getNode(blockPath, targetRoot);
          if (block && isElementNode(block)) {
            if (block.children.length === 0) {
              host.insertNodes(blockPath, 0, [{ text: '' }], targetRoot);
              nextSelPt = { offset: 0, path: [...blockPath, 0] };
            } else {
              nextSelPt = findFirstNonVoidTextPointInNode(block, blockPath);
            }
          }
        }
      }
    }

    if (updateSelection && nextSelPt) {
      host.setSelection({
        anchor: nextSelPt,
        focus: nextSelPt,
        kind: 'text',
        ...(targetRoot !== undefined ? { root: targetRoot } : {}),
      });
    }
  };

  const deleteTextFromHandle = (
    pathOrOpts?: Path | Record<string, unknown>,
    offset?: number,
    length?: number,
    root?: string
  ): void => {
    if (Array.isArray(pathOrOpts)) {
      host.deleteText(pathOrOpts, offset ?? 0, length ?? 0, root);
      return;
    }
    const opts: Record<string, unknown> | undefined =
      pathOrOpts && typeof pathOrOpts === 'object' && !Array.isArray(pathOrOpts)
        ? (pathOrOpts as Record<string, unknown>)
        : undefined;
    const rawOptRoot = typeof opts?.root === 'string' ? opts.root : undefined;
    const optRoot = host.normalizeRoot(rawOptRoot);
    const reverse = opts?.reverse !== false;
    const rawAt = opts?.at;
    let targetPt: Point | null = null;
    let targetRoot: string | undefined = optRoot;
    let updateSelection = false;

    if (rawAt !== undefined) {
      if (
        rawAt &&
        typeof rawAt === 'object' &&
        !Array.isArray(rawAt) &&
        'anchor' in rawAt &&
        'focus' in rawAt
      ) {
        const atSel = rawAt as {
          readonly anchor: Point;
          readonly focus: Point;
          readonly root?: string;
        };
        const resolved = host.resolveRangeRoot(atSel, rawOptRoot);
        if (!resolved.ok) return;
        const atExpanded =
          pathCompare(atSel.anchor.path, atSel.focus.path) !== 0 ||
          atSel.anchor.offset !== atSel.focus.offset;
        if (atExpanded) {
          deleteExpandedTextRange(atSel.anchor, atSel.focus, resolved.root);
          return;
        }
        targetPt = atSel.anchor;
        targetRoot = resolved.root;
      } else if (
        rawAt &&
        typeof rawAt === 'object' &&
        !Array.isArray(rawAt) &&
        'path' in rawAt &&
        'offset' in rawAt &&
        Array.isArray((rawAt as { path: unknown }).path)
      ) {
        const pt = rawAt as Point;
        if (
          rawOptRoot !== undefined &&
          pt.root !== undefined &&
          optRoot !== host.normalizeRoot(pt.root)
        ) {
          return;
        }
        targetPt = { offset: pt.offset, path: pt.path };
        targetRoot =
          rawOptRoot !== undefined ? optRoot : host.normalizeRoot(pt.root);
      } else if (Array.isArray(rawAt)) {
        const resolved = reverse
          ? host.findLastTextPoint(rawAt as Path, optRoot)
          : host.findFirstTextPoint(rawAt as Path, optRoot);
        if (!resolved) return;
        targetPt = { offset: resolved.offset, path: resolved.path };
        targetRoot = optRoot;
      } else {
        return;
      }
    } else {
      const curSel = host.getCurSel();
      if (curSel?.kind !== 'text') return;
      const selRoot = host.normalizeRoot(curSel.root);
      if (rawOptRoot !== undefined && optRoot !== selRoot) return;
      targetRoot = rawOptRoot !== undefined ? optRoot : selRoot;
      const isExpanded =
        pathCompare(curSel.anchor.path, curSel.focus.path) !== 0 ||
        curSel.anchor.offset !== curSel.focus.offset;
      if (isExpanded) {
        const nextPt = deleteExpandedTextRange(
          curSel.anchor,
          curSel.focus,
          targetRoot
        );
        if (nextPt) {
          host.setSelection({
            anchor: nextPt,
            focus: nextPt,
            kind: 'text',
            ...(targetRoot !== undefined ? { root: targetRoot } : {}),
          });
        }
        return;
      }
      targetPt = curSel.anchor;
      updateSelection = true;
    }

    if (!targetPt) return;

    const distance =
      typeof opts?.distance === 'number' &&
      Number.isFinite(opts.distance) &&
      opts.distance >= 1
        ? Math.floor(opts.distance)
        : 1;
    const unit = typeof opts?.unit === 'string' ? opts.unit : 'character';
    const leaf = host.getNode(targetPt.path, targetRoot);
    if (!leaf || !isTextNode(leaf)) return;
    const clampedOffset = Math.max(
      0,
      Math.min(targetPt.offset, leaf.text.length)
    );
    const anchorPt: Point = { offset: clampedOffset, path: targetPt.path };
    if (hasVoidAncestor(anchorPt.path, targetRoot)) return;

    if (!reverse) {
      if (anchorPt.offset < leaf.text.length) {
        const avail = leaf.text.length - anchorPt.offset;
        let delLen = Math.min(distance, avail);
        if (unit === 'block' || unit === 'line') {
          delLen = avail;
        } else if (unit === 'word') {
          let endOff = anchorPt.offset;
          for (let d = 0; d < distance && endOff < leaf.text.length; d += 1) {
            while (endOff < leaf.text.length && /\s/.test(leaf.text[endOff])) {
              endOff += 1;
            }
            while (endOff < leaf.text.length && !/\s/.test(leaf.text[endOff])) {
              endOff += 1;
            }
          }
          delLen = Math.max(1, endOff - anchorPt.offset);
        }
        host.deleteText(anchorPt.path, anchorPt.offset, delLen, targetRoot);
        return;
      }

      const nextLeaf = host.findAdjacentTextLeaf(
        anchorPt.path,
        'next',
        targetRoot
      );
      if (!nextLeaf) return;
      const curBlockPath = findTextBlockPath(anchorPt.path, targetRoot);
      const nextBlockPath = findTextBlockPath(nextLeaf.path, targetRoot);
      const sameBlock = pathEquals(curBlockPath, nextBlockPath);
      if (sameBlock) {
        const inlineVoidPath =
          findVoidBetweenPath(
            anchorPt.path,
            nextLeaf.path,
            targetRoot,
            false
          ) ?? findVoidAncestorPath(nextLeaf.path, targetRoot);
        if (inlineVoidPath) {
          if (isInlineElementAt(inlineVoidPath, targetRoot)) {
            removeInlineVoidAt(
              inlineVoidPath,
              curBlockPath,
              targetRoot,
              updateSelection
            );
          }
          return;
        }
      } else if (
        hasVoidAncestor(nextLeaf.path, targetRoot) ||
        crossesTableBoundary(curBlockPath, nextBlockPath, targetRoot) ||
        hasVoidBetween(anchorPt.path, nextLeaf.path, targetRoot)
      ) {
        return;
      }
      const toOffset =
        sameBlock && nextLeaf.leaf.text.length > 0
          ? Math.min(distance, nextLeaf.leaf.text.length)
          : 0;
      const nextPt = deleteExpandedTextRange(
        anchorPt,
        { offset: toOffset, path: nextLeaf.path },
        targetRoot
      );
      if (updateSelection && nextPt) {
        host.setSelection({
          anchor: nextPt,
          focus: nextPt,
          kind: 'text',
          ...(targetRoot !== undefined ? { root: targetRoot } : {}),
        });
      }
      return;
    }

    if (anchorPt.offset > 0) {
      let delLen = Math.min(distance, anchorPt.offset);
      if (unit === 'block' || unit === 'line') {
        delLen = anchorPt.offset;
      } else if (unit === 'word') {
        let startOff = anchorPt.offset;
        for (let d = 0; d < distance && startOff > 0; d += 1) {
          while (startOff > 0 && /\s/.test(leaf.text[startOff - 1])) {
            startOff -= 1;
          }
          while (startOff > 0 && !/\s/.test(leaf.text[startOff - 1])) {
            startOff -= 1;
          }
        }
        delLen = Math.max(1, anchorPt.offset - startOff);
      }
      const nextOffset = anchorPt.offset - delLen;
      host.deleteText(anchorPt.path, nextOffset, delLen, targetRoot);
      if (updateSelection) {
        const nextPt = { offset: nextOffset, path: anchorPt.path };
        host.setSelection({
          anchor: nextPt,
          focus: nextPt,
          kind: 'text',
          ...(targetRoot !== undefined ? { root: targetRoot } : {}),
        });
      }
      return;
    }

    const prevLeaf = host.findAdjacentTextLeaf(
      anchorPt.path,
      'prev',
      targetRoot
    );
    if (!prevLeaf) return;
    const curBlockPath = findTextBlockPath(anchorPt.path, targetRoot);
    const prevBlockPath = findTextBlockPath(prevLeaf.path, targetRoot);
    const sameBlock = pathEquals(curBlockPath, prevBlockPath);
    if (sameBlock) {
      const inlineVoidPath =
        findVoidBetweenPath(prevLeaf.path, anchorPt.path, targetRoot, true) ??
        findVoidAncestorPath(prevLeaf.path, targetRoot);
      if (inlineVoidPath) {
        if (isInlineElementAt(inlineVoidPath, targetRoot)) {
          removeInlineVoidAt(
            inlineVoidPath,
            curBlockPath,
            targetRoot,
            updateSelection
          );
        }
        return;
      }
    } else if (
      hasVoidAncestor(prevLeaf.path, targetRoot) ||
      crossesTableBoundary(prevBlockPath, curBlockPath, targetRoot) ||
      hasVoidBetween(prevLeaf.path, anchorPt.path, targetRoot)
    ) {
      return;
    }
    const fromOffset =
      sameBlock && prevLeaf.leaf.text.length > 0
        ? Math.max(0, prevLeaf.leaf.text.length - distance)
        : prevLeaf.leaf.text.length;
    const nextPt = deleteExpandedTextRange(
      { offset: fromOffset, path: prevLeaf.path },
      anchorPt,
      targetRoot
    );
    if (updateSelection && nextPt) {
      host.setSelection({
        anchor: nextPt,
        focus: nextPt,
        kind: 'text',
        ...(targetRoot !== undefined ? { root: targetRoot } : {}),
      });
    }
  };

  return {
    deleteExpandedTextRange,
    deleteTextFromHandle,
    hasVoidAncestor,
  };
}
