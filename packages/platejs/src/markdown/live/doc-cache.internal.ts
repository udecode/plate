import {
  blockAt,
  blockCount,
  type Commit,
  type Descendant,
  type Editor,
  type ElementNode,
  isEditorComposing,
  isElementNode,
  isTextNode,
  nodeText,
  type Path,
  pathEquals,
  type Point,
  rangeEdges,
  rangeIsCollapsed,
  selectionGet,
  type Transaction,
} from '../../core';
import {
  advanceBlockState,
  advanceLineState,
  blockStateText,
  buildSegmentedLines,
  hasInlineElementChild,
  lookaheadHash,
  stateHash,
} from './block-state.internal';
import { isOffsetInsideInlineBackticks } from './inline-scanner.internal';
import {
  type BlockKind,
  type BlockParserState,
  type DocScanCache,
  firstLineOf,
  INITIAL_BLOCK_STATE,
  type ResolvedOptions,
  type ResolvedSyntax,
  resolveOptions,
  splitLines,
} from './types.internal';

const DOC_SCAN_CACHES =
  /*#__PURE__*/
  new WeakMap<Editor, Map<string, DocScanCache>>();

export const COMPOSING_REVEAL_CACHE =
  /*#__PURE__*/
  new WeakMap<Editor, Map<ElementNode, readonly [number, number] | null>>();

export function blockElementAt(
  target: Editor | Transaction,
  index: number,
  root?: string
): ElementNode | null {
  const block = blockAt(target, index, root);
  return block && isElementNode(block) ? block : null;
}

function propagateIncrementalScan(
  cache: DocScanCache,
  count: number,
  firstDiff: number,
  lastDiff: number,
  getBlock: (i: number) => ElementNode | null,
  syntax: ResolvedSyntax
): number[] {
  const dirty: number[] = [];
  const startIdx = Math.max(0, firstDiff - 1);
  let cur =
    startIdx > 0 ? cache.statesAfter[startIdx - 1] : INITIAL_BLOCK_STATE;
  for (let i = startIdx; i < count; i += 1) {
    const blk = getBlock(i);
    if (!blk) break;
    const prevBeforeHash = stateHash(cache.statesBefore[i]);
    const prevAfterHash = stateHash(cache.statesAfter[i]);
    const prevLook = cache.nextLineHashes[i];
    const nextBlk = i + 1 < count ? getBlock(i + 1) : null;
    const nextFirst = nextBlk ? firstLineOf(blockStateText(nextBlk)) : '';
    const nextLook = lookaheadHash(nextFirst);
    const nodeChanged = cache.blockNodes[i] !== blk;
    const nextAfter = advanceBlockState(
      blockStateText(blk),
      cur,
      nextFirst,
      syntax
    );
    const beforeChanged = stateHash(cur) !== prevBeforeHash;
    const lookChanged = nextLook !== prevLook;
    cache.blockNodes[i] = blk;
    cache.statesBefore[i] = cur;
    cache.statesAfter[i] = nextAfter;
    cache.nextLineHashes[i] = nextLook;
    if (nodeChanged || beforeChanged || lookChanged) {
      dirty.push(i);
      if (beforeChanged || lookChanged) cache.pendingDirtyIndices.add(i);
    }
    cur = nextAfter;
    if (
      i > lastDiff &&
      !beforeChanged &&
      !lookChanged &&
      stateHash(nextAfter) === prevAfterHash
    ) {
      break;
    }
  }
  return dirty;
}

export function commitChangedBlockIndices(
  commit: Commit
): readonly number[] | null {
  if (!commit.steps.length) return null;
  const indices = new Set<number>();
  for (const step of commit.steps) {
    if (
      step.kind === 'spliceText' ||
      step.kind === 'setLeafMarks' ||
      step.kind === 'setProps'
    ) {
      const p = (step as { readonly path?: Path }).path;
      if (Array.isArray(p) && typeof p[0] === 'number') indices.add(p[0]);
      continue;
    }
    if (step.kind === 'setSelection') continue;
    return null;
  }
  return indices.size ? [...indices] : null;
}

export function ensureDocScanCache(
  editor: Editor,
  root: string | undefined,
  options: ResolvedOptions,
  changedIndices?: readonly number[] | null
): readonly [DocScanCache, readonly number[]] {
  const rootKey = root ?? 'main';
  let byRoot = DOC_SCAN_CACHES.get(editor);
  if (!byRoot) {
    byRoot = new Map();
    DOC_SCAN_CACHES.set(editor, byRoot);
  }
  const { docVersion } = editor.state;
  let cache = byRoot.get(rootKey);
  if (
    cache &&
    cache.docVersion === docVersion &&
    cache.optionsKey === options.optionsKey
  ) {
    return [cache, []];
  }

  const count = blockCount(editor, root);
  const readBlock = (i: number) => blockElementAt(editor, i, root);

  if (
    cache &&
    cache.optionsKey === options.optionsKey &&
    cache.blockNodes.length === count &&
    changedIndices?.length
  ) {
    let firstDiff = count;
    let lastDiff = -1;
    for (const idx of changedIndices) {
      if (idx >= 0 && idx < count) {
        if (idx < firstDiff) firstDiff = idx;
        if (idx > lastDiff) lastDiff = idx;
      }
    }
    if (lastDiff >= 0 && firstDiff <= lastDiff) {
      const dirty = propagateIncrementalScan(
        cache,
        count,
        firstDiff,
        lastDiff,
        readBlock,
        options.syntax
      );
      cache.docVersion = docVersion;
      return [cache, dirty];
    }
  }

  const nextNodes: ElementNode[] = [];
  for (let i = 0; i < count; i += 1) {
    const blk = readBlock(i);
    if (blk) nextNodes.push(blk);
  }

  if (
    !cache ||
    cache.optionsKey !== options.optionsKey ||
    cache.blockNodes.length !== nextNodes.length
  ) {
    const statesBefore: BlockParserState[] = new Array(nextNodes.length);
    const statesAfter: BlockParserState[] = new Array(nextNodes.length);
    const nextLineHashes: string[] = new Array(nextNodes.length);
    let cur = INITIAL_BLOCK_STATE;
    for (let i = 0; i < nextNodes.length; i += 1) {
      const nextFirst =
        i + 1 < nextNodes.length
          ? firstLineOf(blockStateText(nextNodes[i + 1]))
          : '';
      statesBefore[i] = cur;
      nextLineHashes[i] = lookaheadHash(nextFirst);
      cur = advanceBlockState(
        blockStateText(nextNodes[i]),
        cur,
        nextFirst,
        options.syntax
      );
      statesAfter[i] = cur;
    }
    const dirty: number[] = [];
    if (cache) {
      const limit = Math.min(cache.blockNodes.length, nextNodes.length);
      for (let i = 0; i < limit; i += 1) {
        if (
          cache.blockNodes[i] !== nextNodes[i] ||
          stateHash(cache.statesBefore[i]) !== stateHash(statesBefore[i]) ||
          cache.nextLineHashes[i] !== nextLineHashes[i]
        ) {
          dirty.push(i);
        }
      }
      for (let i = limit; i < nextNodes.length; i += 1) dirty.push(i);
    }
    cache = {
      blockNodes: nextNodes,
      docVersion,
      nextLineHashes,
      optionsKey: options.optionsKey,
      pendingDirtyIndices: new Set(dirty),
      statesAfter,
      statesBefore,
    };
    byRoot.set(rootKey, cache);
    return [cache, dirty];
  }

  let firstDiff = -1;
  let lastDiff = -1;
  for (let i = 0; i < nextNodes.length; i += 1) {
    if (cache.blockNodes[i] !== nextNodes[i]) {
      if (firstDiff === -1) firstDiff = i;
      lastDiff = i;
    }
  }

  const dirty =
    firstDiff !== -1
      ? propagateIncrementalScan(
          cache,
          nextNodes.length,
          firstDiff,
          lastDiff,
          (i) => nextNodes[i] ?? null,
          options.syntax
        )
      : [];

  cache.docVersion = docVersion;
  return [cache, dirty];
}

export function getLeafOffsetInBlock(
  block: ElementNode,
  leafPath: Path
): readonly [number, number] {
  if (leafPath.length === 2 && block.children.length === 1) {
    const child = block.children[0];
    return [0, isTextNode(child) ? child.text.length : 0];
  }
  let offset = 0;
  const walk = (
    node: Descendant,
    curPath: Path
  ): readonly [number, number] | null => {
    if (isTextNode(node)) {
      const start = offset;
      offset += node.text.length;
      return pathEquals(curPath, leafPath) ? [start, offset] : null;
    }
    if (isElementNode(node)) {
      for (let i = 0; i < node.children.length; i += 1) {
        const hit = walk(node.children[i], [...curPath, i]);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(block, [leafPath[0]]) ?? [0, 0];
}

export const getPointOffsetInBlock = (
  block: ElementNode,
  point: Point
): number => getLeafOffsetInBlock(block, point.path)[0] + point.offset;

export function getBlockSelectionSpan(
  editor: Editor,
  block: ElementNode,
  blockIndex: number
): readonly [number, number] | null {
  if (isEditorComposing(editor)) {
    const cached = COMPOSING_REVEAL_CACHE.get(editor)?.get(block);
    if (cached !== undefined) return cached;
  }
  const sel = selectionGet(editor);
  if (!sel || sel.kind !== 'text') {
    COMPOSING_REVEAL_CACHE.get(editor)?.delete(block);
    return null;
  }
  const [startPt, endPt] = rangeEdges(sel);
  if (blockIndex < startPt.path[0] || blockIndex > endPt.path[0]) {
    COMPOSING_REVEAL_CACHE.get(editor)?.delete(block);
    return null;
  }
  const selStart =
    blockIndex === startPt.path[0] ? getPointOffsetInBlock(block, startPt) : 0;
  const selEnd =
    blockIndex === endPt.path[0]
      ? getPointOffsetInBlock(block, endPt)
      : nodeText(block).length;
  const span: readonly [number, number] = [selStart, selEnd];
  let compMap = COMPOSING_REVEAL_CACHE.get(editor);
  if (!compMap) {
    compMap = new Map();
    COMPOSING_REVEAL_CACHE.set(editor, compMap);
  }
  compMap.set(block, span);
  return span;
}

const isCodeBlockKind = (kind: BlockKind): boolean =>
  kind === 'code-block' ||
  kind === 'code-fence-open' ||
  kind === 'code-fence-close';

function resolveCodeContextInLines<
  T extends { readonly end: number; readonly start: number },
>(
  lines: readonly T[],
  getText: (line: T) => string,
  checkInline: (line: T) => boolean,
  initialState: BlockParserState,
  nextFirst: string,
  syntax: ResolvedSyntax,
  offsetInBlock: number
): boolean {
  let state = initialState;
  for (let li = 0; li < lines.length; li += 1) {
    const line = lines[li];
    const nextLine = li + 1 < lines.length ? getText(lines[li + 1]) : nextFirst;
    const [kind, nextState] = advanceLineState(
      getText(line),
      state,
      nextLine,
      syntax
    );
    if (offsetInBlock >= line.start && offsetInBlock <= line.end) {
      return isCodeBlockKind(kind) || checkInline(line);
    }
    state = nextState;
  }
  return false;
}

/**
 * Returns true when `point` (or the collapsed selection anchor) sits inside a
 * fenced code block (```` ``` ```` or `~~~`), on a fence delimiter line, or
 * inside an inline backtick code span. Backed by the incremental document scan
 * cache so cross-block fence state stays O(1) amortized on edits.
 */
export function isLiveMarkdownCodeContext(
  editor: Editor,
  point?: Point
): boolean {
  let targetPoint: Point;
  let root: string | undefined;
  if (point) {
    targetPoint = point;
  } else {
    const sel = selectionGet(editor);
    if (!sel || sel.kind !== 'text' || !rangeIsCollapsed(sel)) return false;
    targetPoint = sel.anchor;
    ({ root } = sel);
  }

  const blockIndex = targetPoint.path[0];
  if (typeof blockIndex !== 'number') return false;
  const block = blockElementAt(editor, blockIndex, root);
  if (!block) return false;

  const options = resolveOptions(editor);
  const [cache] = ensureDocScanCache(editor, root, options);
  const state = cache.statesBefore[blockIndex] ?? INITIAL_BLOCK_STATE;
  const nextBlock = blockElementAt(editor, blockIndex + 1, root);
  const nextFirst = nextBlock ? firstLineOf(blockStateText(nextBlock)) : '';
  const offsetInBlock = getPointOffsetInBlock(block, targetPoint);

  if (!hasInlineElementChild(block)) {
    return resolveCodeContextInLines(
      splitLines(nodeText(block)),
      (line) => line.text,
      (line) =>
        isOffsetInsideInlineBackticks(line.text, offsetInBlock - line.start),
      state,
      nextFirst,
      options.syntax,
      offsetInBlock
    );
  }

  const targetChildIndex = targetPoint.path[1];
  return resolveCodeContextInLines(
    buildSegmentedLines(block),
    (segLine) => segLine.stateText,
    (segLine) => {
      const matchedSeg = segLine.segments.find(
        (seg) =>
          offsetInBlock >= seg.start &&
          offsetInBlock <= seg.end &&
          (typeof targetChildIndex !== 'number' ||
            (targetChildIndex >= seg.startChildIndex &&
              targetChildIndex <= seg.endChildIndex))
      );
      return matchedSeg
        ? isOffsetInsideInlineBackticks(
            matchedSeg.text,
            offsetInBlock - matchedSeg.start
          )
        : false;
    },
    state,
    nextFirst,
    options.syntax,
    offsetInBlock
  );
}
