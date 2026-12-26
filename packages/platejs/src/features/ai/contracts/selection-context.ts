import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type Editor,
  EditorMarkdownApiPort,
  type ElementNode,
  getNodeAtDoc,
  getPlainText,
  isElementNode,
  isNodeSelection,
  isRange,
  isTextNode,
  nodeGet,
  type Path,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  type Point,
  type Range,
  rangeEdges,
  rangeIsCollapsed,
  type Selection,
  selectionGet,
  selectionRoot,
  valueGet,
} from '../../../core';
import { normalizeRoot } from '../../../core/step-validate';
import { serializeMarkdown } from '../../../markdown';
import { clipCitationSnippet } from '../citations';
import type { AIVisibilityLens } from '../editorAgent';
import {
  isCustomLens,
  isEditorReadOnly,
  isLensReadOnly,
  isPathLockedOnEditor,
  projectBlocksForTarget,
  projectDocumentWithLens,
  readRootNodesSafe,
} from './workspace-projection';

/** XML tag name used for locked block placeholders in AI context markdown. */
export const LOCKED_BLOCK_PLACEHOLDER_TAG = 'Locked';

/** Placeholder reference pairing a locked block path with its tag ID. */
export type AILockedBlockRef = Readonly<{
  path: Path;
  ref: string;
}>;

/** Optional lens and locked-block hints for checking editable AI selections. */
export type HasEditableAISelectionRefs = Readonly<{
  lens?: AIVisibilityLens;
  lockedBlocks?: readonly AILockedBlockRef[];
  tableCells?: readonly AILockedBlockRef[];
}>;

/** Options controlling visibility lens and locked blocks when serializing AI context. */
export type SerializeAIEditContextOptions = Readonly<{
  lens?: AIVisibilityLens;
  lockedBlocks?: readonly AILockedBlockRef[];
}>;

/** Options controlling lens filtering and selection markers in serialized markdown. */
export type SerializeAISelectionMarkdownOptions = Readonly<{
  includeSelectionMarkers?: boolean;
  lens?: AIVisibilityLens;
}>;

/** Serialized AI prompt markdown with locked-block placeholders and summaries. */
export type SerializedAIEditContext = Readonly<{
  lockedContext?: string;
  markdown: string;
  refs: readonly AILockedBlockRef[];
}>;

/** Resolved block targets for an active AI selection. */
export type AISelectedBlocksResult = Readonly<{
  entries: ReadonlyArray<readonly [ElementNode, Path]>;
  partialLockedContainer: boolean;
}>;

const INLINE_TEXT_ELEMENT_TYPES = new Set(
  'a badge code date em footnote inline_equation kbd link mark mention span strong sub sup tag'.split(
    ' '
  )
);

const SELECTION_START_MARKER = '<Selection>';

const SELECTION_END_MARKER = '</Selection>';

function resolveSelectionBlockBounds(
  sel: Selection | Range | null,
  rootNodesLength: number
): readonly [number, number] | null {
  if (!sel || rootNodesLength === 0) return null;
  if (isRange(sel)) {
    const [start, end] = rangeEdges(sel);
    const startIdx = Math.max(
      0,
      Math.min(start.path[0] ?? 0, rootNodesLength - 1)
    );
    const endIdx = Math.max(
      startIdx,
      Math.min(end.path[0] ?? startIdx, rootNodesLength - 1)
    );
    return [startIdx, endIdx];
  }
  if (isNodeSelection(sel) && sel.paths.length > 0) {
    let minIdx = Number.POSITIVE_INFINITY;
    let maxIdx = -1;
    for (const p of sel.paths) {
      const idx = p[0];
      if (typeof idx === 'number' && idx >= 0 && idx < rootNodesLength) {
        if (idx < minIdx) minIdx = idx;
        if (idx > maxIdx) maxIdx = idx;
      }
    }
    if (maxIdx >= minIdx) return [minIdx, maxIdx];
  }
  return null;
}

/** Resolves the active AI selection into sibling target block entries. */
export function resolveAISelectedBlocks(
  editor: Editor,
  explicitSelection?: Selection | null
): AISelectedBlocksResult {
  const sel =
    explicitSelection === undefined ? selectionGet(editor) : explicitSelection;
  if (!sel) return { entries: [], partialLockedContainer: false };
  const root = normalizeRoot(selectionRoot(sel));
  const rootNodes = readRootNodesSafe(valueGet(editor), root);
  if (rootNodes.length === 0) {
    return { entries: [], partialLockedContainer: false };
  }

  if (isNodeSelection(sel)) {
    const entries: Array<readonly [ElementNode, Path]> = [];
    for (const p of sel.paths) {
      const node = getNodeAtDoc(valueGet(editor), p, root);
      if (node && isElementNode(node)) entries.push([node, p]);
    }
    entries.sort(([, a], [, b]) => pathCompare(a, b));
    return { entries, partialLockedContainer: false };
  }

  if (!isRange(sel)) {
    return { entries: [], partialLockedContainer: false };
  }

  const bounds = resolveSelectionBlockBounds(sel, rootNodes.length);
  if (!bounds) return { entries: [], partialLockedContainer: false };
  const [startIdx, endIdx] = bounds;
  const entries: Array<readonly [ElementNode, Path]> = [];
  for (let i = startIdx; i <= endIdx; i += 1) {
    const node = rootNodes[i];
    if (node && isElementNode(node)) entries.push([node, [i]]);
  }
  return { entries, partialLockedContainer: false };
}

function hasHiddenLensDescendant(
  rawNode: Descendant,
  projectedNode: Descendant
): boolean {
  if (isTextNode(rawNode)) {
    return !isTextNode(projectedNode) || rawNode.text !== projectedNode.text;
  }
  if (!isElementNode(rawNode) || !isElementNode(projectedNode)) return true;
  if (rawNode.children.length !== projectedNode.children.length) return true;
  for (let i = 0; i < rawNode.children.length; i += 1) {
    if (
      hasHiddenLensDescendant(rawNode.children[i], projectedNode.children[i])
    ) {
      return true;
    }
  }
  return false;
}

function collectReferencedChildRootNodes(
  nodes: readonly Descendant[],
  roots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  seenRoots = new Set<string>()
): Descendant[] {
  if (!roots) return [];
  const extra: Descendant[] = [];
  const walk = (list: readonly Descendant[]) => {
    for (const node of list) {
      if (!isElementNode(node)) continue;
      const { childRoots } = node as { readonly childRoots?: unknown };
      if (childRoots && typeof childRoots === 'object') {
        for (const rootKey of Object.values(
          childRoots as Record<string, unknown>
        )) {
          if (
            typeof rootKey === 'string' &&
            !seenRoots.has(rootKey) &&
            Object.hasOwn(roots, rootKey)
          ) {
            seenRoots.add(rootKey);
            const rootChildren = roots[rootKey];
            if (Array.isArray(rootChildren) && rootChildren.length > 0) {
              extra.push(...rootChildren);
              walk(rootChildren);
            }
          }
        }
      }
      if (node.children.length > 0) walk(node.children);
    }
  };
  walk(nodes);
  return extra;
}

function serializeNodesWithEditorMarkdown(
  editor: Editor,
  nodes: readonly Descendant[],
  lens?: AIVisibilityLens
): string {
  const mdApi = editor.getPort(EditorMarkdownApiPort) as
    | {
        readonly serialize?: (
          options?: Readonly<{
            readonly document?: DocumentValue;
            projection?: 'proposed';
          }>
        ) => unknown;
      }
    | undefined;
  const fullProjected = projectDocumentWithLens(valueGet(editor), lens);
  const serializeOne = (targetNodes: readonly Descendant[]): string => {
    const doc: DocumentValue = {
      children: targetNodes,
      ...(fullProjected.roots ? { roots: fullProjected.roots } : {}),
    };
    if (typeof mdApi?.serialize === 'function') {
      try {
        const res = mdApi.serialize({
          document: doc,
          projection: 'proposed',
        }) as
          | string
          | { readonly data?: unknown; readonly markdown?: unknown }
          | undefined;
        if (typeof res === 'string') return res;
        if (res && typeof res === 'object') {
          if (typeof res.data === 'string') return res.data;
          if (typeof res.markdown === 'string') return res.markdown;
        }
      } catch {
        // Fallback to standalone markdown serializer
      }
    }
    try {
      const result = serializeMarkdown(targetNodes, {
        lossPolicy: 'allow',
        projection: 'proposed',
      });
      if (result.ok) return result.data;
    } catch {
      // Malformed blocks must not crash AI context collection.
    }
    return getPlainText(targetNodes);
  };

  const primary = serializeOne(nodes);
  if (primary.trim().length > 0) return primary;

  const childRootNodes = collectReferencedChildRootNodes(
    nodes,
    fullProjected.roots
  );
  if (childRootNodes.length === 0) return primary;

  const flattenToTextBlocks = (list: readonly Descendant[]): Descendant[] => {
    const out: Descendant[] = [];
    for (const item of list) {
      if (!isElementNode(item)) continue;
      if (item.children.some((c) => isElementNode(c))) {
        out.push(...flattenToTextBlocks(item.children));
      } else if (getPlainText([item]).trim().length > 0) {
        out.push(item);
      }
    }
    return out;
  };
  const blocks = flattenToTextBlocks(childRootNodes);
  return blocks.length > 0 ? serializeOne(blocks) : primary;
}

function resolveSelectionContext(editor: Editor, lens?: AIVisibilityLens) {
  const sel = selectionGet(editor);
  const root = sel ? normalizeRoot(selectionRoot(sel)) : undefined;
  const readNodes = readRootNodesSafe(valueGet(editor), root);
  const { byReadIndex } = projectBlocksForTarget(editor, lens, root);
  return { byReadIndex, readNodes, root, sel };
}

export function hasEditableAISelection(
  editor: Editor,
  refs?: HasEditableAISelectionRefs
): boolean {
  if (isEditorReadOnly(editor) || isLensReadOnly(refs?.lens)) return false;
  const { byReadIndex, readNodes, root, sel } = resolveSelectionContext(
    editor,
    refs?.lens
  );
  if (!sel || readNodes.length === 0) return false;

  const checkReadIndex = (readIdx: number): boolean => {
    if (readIdx < 0 || readIdx >= readNodes.length) return false;
    const entry = byReadIndex.get(readIdx);
    if (!entry || entry.rawIndex < 0) return false;
    if (
      isCustomLens(refs?.lens) &&
      hasHiddenLensDescendant(entry.rawNode, entry.projectedNode)
    ) {
      return false;
    }
    const rawBlockPath: Path = [entry.rawIndex];
    return (
      !isPathLockedOnEditor(editor, rawBlockPath, root) &&
      !refs?.lockedBlocks?.some(
        (lb) =>
          pathEquals(lb.path, rawBlockPath) ||
          pathIsAncestor(lb.path, rawBlockPath) ||
          pathEquals(lb.path, [readIdx]) ||
          pathIsAncestor(lb.path, [readIdx])
      )
    );
  };

  if (refs?.tableCells) {
    if (refs.tableCells.length === 0) return false;
    return refs.tableCells.some(
      (cellRef) => !isPathLockedOnEditor(editor, cellRef.path, root)
    );
  }

  if (sel.kind === 'grid') {
    if (!Array.isArray(sel.tablePath) || sel.tablePath.length === 0) {
      return false;
    }
    if (isPathLockedOnEditor(editor, sel.tablePath, root)) return false;
    const gridPaths = (sel as { readonly paths?: readonly Path[] }).paths;
    if (Array.isArray(gridPaths) && gridPaths.length > 0) {
      return gridPaths.some((p) => !isPathLockedOnEditor(editor, p, root));
    }
    return true;
  }

  if (isNodeSelection(sel)) {
    if (sel.paths.length === 0) return false;
    const sortedTopIndices = [...new Set(sel.paths.map((p) => p[0]))]
      .filter((idx): idx is number => typeof idx === 'number')
      .toSorted((a, b) => a - b);
    for (let i = 1; i < sortedTopIndices.length; i += 1) {
      if (sortedTopIndices[i] !== sortedTopIndices[i - 1] + 1) {
        return false;
      }
    }
    return sel.paths.some((p) => {
      const idx = p[0];
      if (typeof idx !== 'number' || !checkReadIndex(idx)) return false;
      const entry = byReadIndex.get(idx);
      return Boolean(
        entry &&
        entry.rawIndex >= 0 &&
        !isPathLockedOnEditor(editor, [entry.rawIndex, ...p.slice(1)], root)
      );
    });
  }

  if (
    !isRange(sel) ||
    !nodeGet(editor, sel.anchor.path, root) ||
    !nodeGet(editor, sel.focus.path, root)
  ) {
    return false;
  }
  const [start, end] = rangeEdges(sel);
  const startIdx = start.path[0] ?? 0;
  const endIdx = end.path[0] ?? startIdx;
  if (startIdx < 0 || endIdx >= readNodes.length) return false;
  if (startIdx === endIdx) {
    if (!checkReadIndex(startIdx)) return false;
    const entry = byReadIndex.get(startIdx);
    if (!entry || entry.rawIndex < 0) return false;
    const rawStartPath: Path = [entry.rawIndex, ...start.path.slice(1)];
    const rawEndPath: Path = [entry.rawIndex, ...end.path.slice(1)];
    return (
      !isPathLockedOnEditor(editor, rawStartPath, root) ||
      !isPathLockedOnEditor(editor, rawEndPath, root)
    );
  }
  for (let i = startIdx; i <= endIdx; i += 1) {
    if (checkReadIndex(i)) return true;
  }
  return false;
}

function spliceMarkerIntoNode(
  node: Descendant,
  relativePath: Path,
  offset: number,
  marker: string
): Descendant {
  if (relativePath.length === 0) {
    if (!isTextNode(node)) return node;
    const clamped = Math.max(0, Math.min(offset, node.text.length));
    return {
      ...node,
      text: `${node.text.slice(0, clamped)}${marker}${node.text.slice(clamped)}`,
    };
  }
  if (!isElementNode(node)) return node;
  const [childIdx, ...rest] = relativePath;
  if (
    childIdx === undefined ||
    childIdx < 0 ||
    childIdx >= node.children.length
  ) {
    return node;
  }
  return {
    ...node,
    children: node.children.map((child, idx) =>
      idx === childIdx
        ? spliceMarkerIntoNode(child, rest, offset, marker)
        : child
    ),
  };
}

function sliceNodeTextRange(
  node: Descendant,
  basePath: Path,
  start: Point,
  end: Point
): Descendant | null {
  if (isTextNode(node)) {
    if (
      pathCompare(basePath, start.path) < 0 ||
      pathCompare(basePath, end.path) > 0
    ) {
      return null;
    }
    const lo = pathEquals(basePath, start.path)
      ? Math.max(0, Math.min(start.offset, node.text.length))
      : 0;
    const hi = pathEquals(basePath, end.path)
      ? Math.max(lo, Math.min(end.offset, node.text.length))
      : node.text.length;
    return { ...node, text: node.text.slice(lo, hi) };
  }
  if (isElementNode(node)) {
    const nextChildren: Descendant[] = [];
    for (let i = 0; i < node.children.length; i += 1) {
      const sliced = sliceNodeTextRange(
        node.children[i],
        [...basePath, i],
        start,
        end
      );
      if (sliced) nextChildren.push(sliced);
    }
    if (nextChildren.length === 0) return null;
    return { ...node, children: nextChildren };
  }
  return null;
}

function getRelativeDescendant(
  node: Descendant,
  relativePath: Path
): Descendant | null {
  let cur: Descendant = node;
  for (const seg of relativePath) {
    if (!isElementNode(cur) || seg < 0 || seg >= cur.children.length) {
      return null;
    }
    cur = cur.children[seg];
  }
  return cur;
}

function buildForbiddenReplacementMask(a: string, b: string): Uint8Array {
  const mask = new Uint8Array(b.length);
  let hasBracketToken = false;
  const bracketRe = /\[[^[\]\r\n]{1,64}\]|<[^<>\r\n]{1,64}>/g;
  let m: RegExpExecArray | null;
  while ((m = bracketRe.exec(b)) !== null) {
    if (!a.includes(m[0])) {
      hasBracketToken = true;
      mask.fill(1, m.index, m.index + m[0].length);
    }
  }
  if (!hasBracketToken && !/\s/.test(b) && !a.includes(b)) return mask.fill(1);
  const wordRe = /\S+/g;
  while ((m = wordRe.exec(b)) !== null) {
    if (!m[0].includes('[') && !m[0].includes('<') && !a.includes(m[0])) {
      mask.fill(1, m.index, m.index + m[0].length);
    }
  }
  return mask;
}

function findLongestCommonSubstring(a: string, b: string) {
  if (a.length < 2 || b.length < 2 || a.length * b.length > 200_000) {
    return null;
  }
  const forbiddenB = buildForbiddenReplacementMask(a, b);
  const prev = new Int32Array(b.length + 1);
  let bestLen = 0;
  let bestA = 0;
  let bestB = 0;
  for (let i = 1; i <= a.length; i += 1) {
    const chA = a.charCodeAt(i - 1);
    for (let j = b.length; j >= 1; j -= 1) {
      if (forbiddenB[j - 1] === 0 && chA === b.charCodeAt(j - 1)) {
        const cur = prev[j - 1] + 1;
        prev[j] = cur;
        if (cur > bestLen) {
          bestLen = cur;
          bestA = i - cur;
          bestB = j - cur;
        }
      } else {
        prev[j] = 0;
      }
    }
  }
  return bestLen >= 2 ? { aIdx: bestA, bIdx: bestB, len: bestLen } : null;
}

function mapRawOffsetInSlice(
  rawText: string,
  projText: string,
  rawStart: number,
  rawEnd: number,
  projStart: number,
  projEnd: number,
  rawOffset: number,
  isEnd: boolean
): number {
  let pre = 0;
  const maxPre = Math.min(rawEnd - rawStart, projEnd - projStart);
  while (
    pre < maxPre &&
    rawText.charCodeAt(rawStart + pre) === projText.charCodeAt(projStart + pre)
  ) {
    pre += 1;
  }
  if (rawOffset <= rawStart + pre) {
    return projStart + Math.max(0, rawOffset - rawStart);
  }
  let suf = 0;
  const maxSuf = Math.min(rawEnd - rawStart - pre, projEnd - projStart - pre);
  while (
    suf < maxSuf &&
    rawText.charCodeAt(rawEnd - 1 - suf) ===
      projText.charCodeAt(projEnd - 1 - suf)
  ) {
    suf += 1;
  }
  if (rawOffset >= rawEnd - suf) return projEnd - (rawEnd - rawOffset);
  const midRS = rawStart + pre;
  const midRE = rawEnd - suf;
  const midPS = projStart + pre;
  const midPE = projEnd - suf;
  const lcs = findLongestCommonSubstring(
    rawText.slice(midRS, midRE),
    projText.slice(midPS, midPE)
  );
  if (!lcs) return isEnd ? midPE : midPS;
  const aS = midRS + lcs.aIdx;
  const bS = midPS + lcs.bIdx;
  if (rawOffset < aS) {
    return mapRawOffsetInSlice(
      rawText,
      projText,
      midRS,
      aS,
      midPS,
      bS,
      rawOffset,
      isEnd
    );
  }
  if (rawOffset <= aS + lcs.len) return bS + (rawOffset - aS);
  return mapRawOffsetInSlice(
    rawText,
    projText,
    aS + lcs.len,
    midRE,
    bS + lcs.len,
    midPE,
    rawOffset,
    isEnd
  );
}

function mapSelectionPointToProjected(
  point: Point,
  sourceNode: Descendant,
  projectedNode: Descendant,
  isEnd: boolean
): Point {
  const rel = point.path.slice(1);
  const srcLeaf = getRelativeDescendant(sourceNode, rel);
  const projLeaf = getRelativeDescendant(projectedNode, rel);
  if (!srcLeaf || !projLeaf || !isTextNode(srcLeaf) || !isTextNode(projLeaf)) {
    return point;
  }
  const clamped = Math.max(0, Math.min(point.offset, srcLeaf.text.length));
  if (srcLeaf.text === projLeaf.text) {
    return clamped === point.offset ? point : { ...point, offset: clamped };
  }
  const mappedOffset = mapRawOffsetInSlice(
    srcLeaf.text,
    projLeaf.text,
    0,
    srcLeaf.text.length,
    0,
    projLeaf.text.length,
    clamped,
    isEnd
  );
  return { ...point, offset: mappedOffset };
}

/** Serializes selected editor blocks to markdown with locked block placeholders. */
export function serializeAIEditContext(
  editor: Editor,
  options?: SerializeAIEditContextOptions
): SerializedAIEditContext {
  const { byReadIndex, readNodes, root, sel } = resolveSelectionContext(
    editor,
    options?.lens
  );
  const [startIdx, endIdx] = resolveSelectionBlockBounds(
    sel,
    readNodes.length
  ) ?? [0, readNodes.length - 1];

  const providedByPath = new Map(
    (options?.lockedBlocks ?? []).map((entry) => [
      entry.path.join(','),
      entry.ref,
    ])
  );
  const usedRefs = new Set(providedByPath.values());
  let nextRefIndex = 1;
  const allocateRef = (): string => {
    while (usedRefs.has(`l${nextRefIndex}`)) {
      nextRefIndex += 1;
    }
    const ref = `l${nextRefIndex}`;
    usedRefs.add(ref);
    nextRefIndex += 1;
    return ref;
  };

  // Partial intra-block selection: serialize only the trimmed inline selection
  if (sel && isRange(sel) && !rangeIsCollapsed(sel) && startIdx === endIdx) {
    const entry = byReadIndex.get(startIdx);
    if (entry && isElementNode(entry.projectedNode)) {
      const rawPath: Path = [entry.rawIndex >= 0 ? entry.rawIndex : startIdx];
      const providedRef =
        providedByPath.get(rawPath.join(',')) ??
        providedByPath.get(String(startIdx));
      const locked =
        entry.rawIndex < 0 ||
        providedRef !== undefined ||
        isPathLockedOnEditor(editor, rawPath, root);
      const isTextBearing =
        entry.projectedNode.children.length > 0 &&
        entry.projectedNode.children.every(
          (child) =>
            isTextNode(child) ||
            (isElementNode(child) && INLINE_TEXT_ELEMENT_TYPES.has(child.type))
        );
      if (!locked && isTextBearing) {
        const [rawStart, rawEnd] = rangeEdges(sel);
        const fullText = getPlainText([entry.projectedNode]);
        const sliced = sliceNodeTextRange(
          entry.projectedNode,
          [startIdx],
          rawStart,
          rawEnd
        );
        if (sliced && isElementNode(sliced)) {
          const slicedText = getPlainText([sliced]);
          if (slicedText.length > 0 && slicedText.length < fullText.length) {
            const trimmedChildren = sliced.children.map((child) =>
              cloneValue(child)
            );
            const firstChild = trimmedChildren[0];
            if (firstChild && isTextNode(firstChild)) {
              trimmedChildren[0] = {
                ...firstChild,
                text: firstChild.text.trimStart(),
              };
            }
            const lastIdx = trimmedChildren.length - 1;
            const lastChild = trimmedChildren[lastIdx];
            if (lastChild && isTextNode(lastChild)) {
              trimmedChildren[lastIdx] = {
                ...lastChild,
                text: lastChild.text.trimEnd(),
              };
            }
            const inlineParagraph: ElementNode = {
              children: trimmedChildren,
              type: 'paragraph',
            };
            return Object.freeze({
              lockedContext: '',
              markdown: serializeNodesWithEditorMarkdown(
                editor,
                [inlineParagraph],
                options?.lens
              ).trim(),
              refs: Object.freeze([]),
            });
          }
        }
      }
    }
  }

  const parts: string[] = [];
  const lockedSummaries: string[] = [];
  const refs: AILockedBlockRef[] = [];
  let unlockedRun: Descendant[] = [];

  const flushUnlocked = () => {
    if (unlockedRun.length === 0) return;
    const md = serializeNodesWithEditorMarkdown(
      editor,
      unlockedRun,
      options?.lens
    ).trim();
    if (md) parts.push(md);
    unlockedRun = [];
  };

  for (let i = startIdx; i <= endIdx; i += 1) {
    const entry = byReadIndex.get(i);
    if (!entry) continue;
    const { projectedNode } = entry;
    const rawPath: Path = [entry.rawIndex >= 0 ? entry.rawIndex : i];
    const providedRef =
      providedByPath.get(rawPath.join(',')) ?? providedByPath.get(String(i));
    const locked =
      entry.rawIndex < 0 ||
      providedRef !== undefined ||
      isPathLockedOnEditor(editor, rawPath, root);
    if (!locked) {
      unlockedRun.push(projectedNode);
      continue;
    }
    flushUnlocked();
    const ref = providedRef ?? allocateRef();
    refs.push({ path: rawPath, ref });
    parts.push(`<${LOCKED_BLOCK_PLACEHOLDER_TAG} ref="${ref}" />`);
    const summary = clipCitationSnippet(getPlainText([projectedNode]));
    lockedSummaries.push(
      `<${LOCKED_BLOCK_PLACEHOLDER_TAG} ref="${ref}" />: ${summary}`
    );
  }
  flushUnlocked();

  return Object.freeze({
    lockedContext: lockedSummaries.join('\n'),
    markdown: parts.join('\n\n'),
    refs: Object.freeze(refs),
  });
}

/** Serializes the active editor selection to markdown with optional selection markers. */
export function serializeAISelectionMarkdown(
  editor: Editor,
  options?: SerializeAISelectionMarkdownOptions
): string {
  const { byReadIndex, readNodes, sel } = resolveSelectionContext(
    editor,
    options?.lens
  );
  if (!sel || readNodes.length === 0) return '';

  if (isNodeSelection(sel)) {
    const picked: Descendant[] = [];
    const seenIdx = new Set<number>();
    for (const p of sel.paths) {
      const idx = p[0];
      if (typeof idx !== 'number' || seenIdx.has(idx)) continue;
      seenIdx.add(idx);
      const entry = byReadIndex.get(idx);
      if (entry) picked.push(cloneValue(entry.projectedNode));
    }
    return picked.length > 0
      ? serializeNodesWithEditorMarkdown(editor, picked, options?.lens)
      : '';
  }

  if (!isRange(sel)) return '';

  const [rawStart, rawEnd] = rangeEdges(sel);
  const [startIdx, endIdx] = resolveSelectionBlockBounds(
    sel,
    readNodes.length
  ) ?? [0, readNodes.length - 1];

  const selectedEntries: Array<{
    readonly idx: number;
    readonly node: Descendant;
    readonly sourceNode: Descendant;
  }> = [];
  for (let i = startIdx; i <= endIdx; i += 1) {
    const entry = byReadIndex.get(i);
    if (!entry) continue;
    selectedEntries.push({
      idx: i,
      node: cloneValue(entry.projectedNode),
      sourceNode:
        entry.rawIndex >= 0 ? entry.rawNode : (readNodes[i] ?? entry.rawNode),
    });
  }
  if (selectedEntries.length === 0) return '';

  const entryByIdx = new Map(selectedEntries.map((e) => [e.idx, e]));
  const mapPoint = (pt: Point, isEnd: boolean) => {
    const e = entryByIdx.get(pt.path[0] ?? -1);
    return e
      ? mapSelectionPointToProjected(pt, e.sourceNode, e.node, isEnd)
      : pt;
  };
  const start = mapPoint(rawStart, false);
  const end = mapPoint(rawEnd, true);

  const expanded = !rangeIsCollapsed(sel);
  if (options?.includeSelectionMarkers && expanded) {
    const blocks = selectedEntries.map((e) => e.node);
    const posByIdx = new Map(selectedEntries.map((e, pos) => [e.idx, pos]));
    for (const [marker, point] of [
      [SELECTION_END_MARKER, end],
      [SELECTION_START_MARKER, start],
    ] as const) {
      const pos = posByIdx.get(point.path[0] ?? -1);
      if (pos !== undefined) {
        blocks[pos] = spliceMarkerIntoNode(
          blocks[pos],
          point.path.slice(1),
          point.offset,
          marker
        );
      }
    }
    return serializeNodesWithEditorMarkdown(editor, blocks, options?.lens)
      .replace(/\\?<Selection\\?>/g, SELECTION_START_MARKER)
      .replace(/\\?<\/Selection\\?>/g, SELECTION_END_MARKER);
  }
  if (expanded) {
    const sliced = selectedEntries
      .map((e) => sliceNodeTextRange(e.node, [e.idx], start, end))
      .filter((s): s is Descendant => s !== null);
    return sliced.length > 0
      ? serializeNodesWithEditorMarkdown(editor, sliced, options?.lens)
      : '';
  }
  return serializeNodesWithEditorMarkdown(
    editor,
    selectedEntries.map((e) => e.node),
    options?.lens
  );
}
