import { projectAuthoredDocument } from '../../../authored';
import {
  blocksIn,
  type DocumentJSON,
  type Editor,
  elementOf,
  type ElementNode,
  ends,
  hasPlugin,
  isCollapsed,
  isElementNode,
  isTextNode,
  type NodeJSON,
  point,
  rangeOf,
  type Selection,
  selectionOf,
  type Span,
  textOf,
  valueOf,
} from '../../../core';
import { serializeMarkdown } from '../../../markdown';
import {
  hasNonWritableAt,
  isLensPathPrunedContainer,
} from '../aiDraftRuntime.internal';
import {
  buildSerializeDocument,
  getEditorEffectiveLens,
  tryResolveAILensView,
} from '../aiPolicy.internal';
import {
  cloneJsonValue,
  type IndexPath as Path,
  isNodeSelection,
  isSpan,
  nodeAtDocPath,
  normalizeRoot,
  pathEquals,
  pathIsAncestor,
  pathOfBlock,
  pathOffsetOfPoint,
  plainTextOfNodes,
  selectionRootOf,
} from '../aiTree.internal';
import { clipCitationSnippet } from '../citations';
import type { AIVisibilityLens } from '../editorAgent';
import {
  mapSelectionPointToProjected,
  type PathOffsetPoint,
  sliceNodeTextRange,
  spliceMarkerIntoNode,
} from './selection-markers.internal';
import {
  isEditorReadOnly,
  isLensReadOnly,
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

const INLINE_TEXT_ELEMENT_TYPES = new Set(
  'a badge code date em footnote inline_equation kbd link mark mention span strong sub sup tag'.split(
    ' '
  )
);

const SELECTION_START_MARKER = '<Selection>';

const SELECTION_END_MARKER = '</Selection>';

function resolveSelectionBlockBounds(
  editor: Editor,
  sel: Selection | Span | null,
  rootNodesLength: number
): readonly [number, number] | null {
  if (!sel || rootNodesLength === 0) return null;
  if ('kind' in sel && isNodeSelection(sel)) {
    let minIdx = Number.POSITIVE_INFINITY;
    let maxIdx = -1;
    for (const key of sel.keys) {
      const blk = elementOf(editor, key);
      if (!blk) continue;
      const idx = pathOfBlock(editor, blk)[0];
      if (typeof idx === 'number' && idx >= 0 && idx < rootNodesLength) {
        if (idx < minIdx) minIdx = idx;
        if (idx > maxIdx) maxIdx = idx;
      }
    }
    if (maxIdx >= minIdx) return [minIdx, maxIdx];
    return null;
  }
  const range = isSpan(sel) ? sel : rangeOf(sel);
  if (!range) return null;
  const { from, root, to } = ends(range);
  const startPt = pathOffsetOfPoint(editor, point(from, root));
  const endPt = pathOffsetOfPoint(editor, point(to, root));
  const startIdx = Math.max(
    0,
    Math.min(startPt?.path[0] ?? 0, rootNodesLength - 1)
  );
  const endIdx = Math.max(
    startIdx,
    Math.min(endPt?.path[0] ?? startIdx, rootNodesLength - 1)
  );
  return [startIdx, endIdx];
}

function collectReferencedChildRootNodes(
  nodes: readonly NodeJSON[],
  roots: Readonly<Record<string, readonly NodeJSON[]>> | undefined,
  seenRoots = new Set<string>()
): NodeJSON[] {
  if (!roots) return [];
  const extra: NodeJSON[] = [];
  const walk = (list: readonly NodeJSON[]) => {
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

function readProjectedBaseDoc(
  editor: Editor,
  lens?: AIVisibilityLens
): DocumentJSON {
  const base = hasPlugin(editor, 'authored')
    ? projectAuthoredDocument(editor, 'accepted')
    : valueOf(editor);
  const effective = getEditorEffectiveLens(editor, lens);
  return effective ? projectDocumentWithLens(base, effective) : base;
}

function serializeNodesWithEditorMarkdown(
  editor: Editor,
  nodes: readonly NodeJSON[],
  lens?: AIVisibilityLens
): string {
  const fullProjected = readProjectedBaseDoc(editor, lens);
  const serializeOne = (targetNodes: readonly NodeJSON[]): string => {
    const doc: DocumentJSON = {
      children: targetNodes,
      ...(fullProjected.roots ? { roots: fullProjected.roots } : {}),
    };
    try {
      const result = serializeMarkdown(editor, {
        document: doc,
        lossPolicy: 'allow',
      });
      if (result.ok) return result.data;
    } catch {
      // Malformed blocks must not crash AI context collection.
    }
    return plainTextOfNodes(targetNodes);
  };

  const primary = serializeOne(nodes);
  if (primary.trim().length > 0) return primary;

  const childRootNodes = collectReferencedChildRootNodes(
    nodes,
    fullProjected.roots
  );
  if (childRootNodes.length === 0) return primary;

  const flattenToTextBlocks = (list: readonly NodeJSON[]): NodeJSON[] => {
    const out: NodeJSON[] = [];
    for (const item of list) {
      if (!isElementNode(item)) continue;
      if (item.children.some((c) => isElementNode(c))) {
        out.push(...flattenToTextBlocks(item.children));
      } else if (plainTextOfNodes([item]).trim().length > 0) {
        out.push(item);
      }
    }
    return out;
  };
  const blocks = flattenToTextBlocks(childRootNodes);
  return blocks.length > 0 ? serializeOne(blocks) : primary;
}

function resolveSelectionContext(editor: Editor, lens?: AIVisibilityLens) {
  const sel = selectionOf(editor);
  const root = sel ? normalizeRoot(selectionRootOf(sel)) : undefined;
  const readNodes = readRootNodesSafe(valueOf(editor), root);
  const { byReadIndex } = projectBlocksForTarget(editor, lens, root);
  return { byReadIndex, readNodes, root, sel };
}

/**
 * Resolve the lens-confined view for `lens`, or `null` when the active root is
 * hidden by the lens.
 */
export const resolveAIVisibleView = (
  editor: Editor,
  lens: AIVisibilityLens = 'allow-all'
): Editor | null => tryResolveAILensView(editor, lens, 'resolveAIVisibleView');

/**
 * Serializes the visible part of each entry to Markdown, reading pending
 * suggestions as proposed when the editor reviews changes.
 */
export const serializeAIVisibleMarkdown = (
  editor: Editor,
  entries: Iterable<readonly [ElementNode, Path]>,
  lens: AIVisibilityLens = 'allow-all'
): string => {
  const view = resolveAIVisibleView(editor, lens);

  if (!view) return '';
  if (!hasPlugin(view, 'markdown')) return '';

  const root = selectionRootOf(view.selection);
  const projectedDoc = readProjectedBaseDoc(view, lens);
  const projectedChildren = readRootNodesSafe(projectedDoc, root);
  const children: ElementNode[] = [];

  for (const [node, path] of entries) {
    let visible: NodeJSON | null = null;
    if (typeof node.id === 'string' && node.id.length > 0) {
      const findById = (list: readonly NodeJSON[]): ElementNode | null => {
        for (const item of list) {
          if (!isElementNode(item)) continue;
          if (item.id === node.id) return item;
          const nested = findById(item.children);
          if (nested) return nested;
        }
        return null;
      };
      visible = findById(projectedChildren);
    }
    if (!visible) {
      visible = nodeAtDocPath(projectedDoc, path, root);
    }

    if (visible && isElementNode(visible)) {
      children.push(visible);
    }
  }

  if (children.length === 0) return '';

  const result = serializeMarkdown(view, {
    document: buildSerializeDocument(view, children, { lens, root }),
    lossPolicy: 'allow',
  });

  return result.ok
    ? result.data
        .replaceAll('&#x20;', ' ')
        .replace(/[ \t]+$/gm, '')
        .trim()
    : '';
};

/**
 * Reads the visible selection excerpt for an AI question or handoff: the
 * selected text inside a single block, otherwise visible Markdown for each
 * touched top-level block or the block at the cursor.
 */
export const readAISelectionExcerpt = (
  editor: Editor,
  lens: AIVisibilityLens = 'allow-all'
): Readonly<{ blockIds: readonly string[]; markdown: string }> => {
  const view = resolveAIVisibleView(editor, lens);

  if (!view) return { blockIds: [], markdown: '' };

  const selection = selectionOf(view);
  const selected: Array<readonly [ElementNode, Path]> = [];
  if (isNodeSelection(selection)) {
    for (const key of selection.keys) {
      const blk = elementOf(view, key);
      if (!blk) continue;
      const p = pathOfBlock(view, blk);
      if (p.length > 0) selected.push([blk.node, p]);
    }
  }

  const range = rangeOf(selection);
  const touched: Array<readonly [ElementNode, Path]> =
    selected.length > 0
      ? selected
      : range
        ? blocksIn(view, range)
            .map((blk) => [blk.node, pathOfBlock(view, blk)] as const)
            .filter(([, p]) => p.length > 0)
        : [];
  const entries = touched.filter(
    ([, path]) => !touched.some(([, other]) => pathIsAncestor(other, path))
  );
  const blockIds = entries.flatMap(([node]) =>
    typeof node.id === 'string' ? [node.id] : []
  );

  if (
    selected.length === 0 &&
    entries.length === 1 &&
    range &&
    !isCollapsed(range)
  ) {
    const effective = getEditorEffectiveLens(view, lens);
    if (!effective) {
      const text = textOf(view, range).trim();
      if (text) return { blockIds, markdown: text };
    }
  }

  return {
    blockIds,
    markdown: serializeAIVisibleMarkdown(view, entries, lens),
  };
};

/** Reports whether the current editor selection includes at least one editable target. */
export function hasEditableAISelection(
  editor: Editor,
  refs?: HasEditableAISelectionRefs
): boolean {
  const effectiveLens = getEditorEffectiveLens(editor, refs?.lens);
  if (
    isEditorReadOnly(editor) ||
    isLensReadOnly(refs?.lens) ||
    (effectiveLens && effectiveLens.readOnly)
  ) {
    return false;
  }
  const view = resolveAIVisibleView(editor, refs?.lens ?? 'allow-all');
  if (!view) return false;
  const sel = selectionOf(view);
  const root = sel ? normalizeRoot(selectionRootOf(sel)) : undefined;
  const { byRawIndex } = projectBlocksForTarget(view, refs?.lens, root);
  const readNodes = readRootNodesSafe(valueOf(view), root);

  if (refs?.tableCells) {
    if (refs.tableCells.length === 0) return false;
    return refs.tableCells.some(
      (cellRef) =>
        !hasNonWritableAt(view, cellRef.path, { root }) &&
        !isLensPathPrunedContainer(view, cellRef.path, root, refs.lens)
    );
  }

  if (!sel || readNodes.length === 0) return false;

  const checkRawIndex = (rawIdx: number): boolean => {
    if (rawIdx < 0 || rawIdx >= readNodes.length) return false;
    const entry = byRawIndex.get(rawIdx);
    if (!entry) return false;
    const blockPath: Path = [rawIdx];
    if (
      isLensPathPrunedContainer(view, [entry.projectedIndex], root, refs?.lens)
    ) {
      return false;
    }
    return (
      !hasNonWritableAt(view, blockPath, { root }) &&
      !refs?.lockedBlocks?.some(
        (lb) =>
          pathEquals(lb.path, blockPath) || pathIsAncestor(lb.path, blockPath)
      )
    );
  };

  if (sel.kind === 'grid') {
    const anchorBlk = elementOf(view, sel.anchor);
    const focusBlk = elementOf(view, sel.focus);
    if (!anchorBlk || !focusBlk) return false;
    return (
      !hasNonWritableAt(view, sel.anchor, { root }) &&
      !hasNonWritableAt(view, sel.focus, { root })
    );
  }

  if (isNodeSelection(sel)) {
    if (sel.keys.length === 0) return false;
    const paths = sel.keys
      .map((k) => {
        const blk = elementOf(view, k);
        return blk ? pathOfBlock(view, blk) : [];
      })
      .filter((p) => p.length > 0);
    const sortedTopIndices = [...new Set(paths.map((p) => p[0]))].toSorted(
      (a, b) => a - b
    );
    for (let i = 1; i < sortedTopIndices.length; i += 1) {
      if (sortedTopIndices[i] !== sortedTopIndices[i - 1] + 1) {
        return false;
      }
    }
    return paths.some((p) => {
      const idx = p[0];
      if (typeof idx !== 'number' || !checkRawIndex(idx)) return false;
      return !hasNonWritableAt(view, p, { root });
    });
  }

  const range = rangeOf(sel);
  if (!range) return false;
  const { from, to } = ends(range);
  const startPt = pathOffsetOfPoint(view, point(from, root));
  const endPt = pathOffsetOfPoint(view, point(to, root));
  if (!startPt || !endPt) return false;

  const startIdx = startPt.path[0] ?? 0;
  const endIdx = endPt.path[0] ?? startIdx;
  if (startIdx < 0 || endIdx >= readNodes.length) return false;
  if (startIdx === endIdx) {
    if (!checkRawIndex(startIdx)) return false;
    return (
      !hasNonWritableAt(view, point(from, root), { root }) ||
      !hasNonWritableAt(view, point(to, root), { root })
    );
  }
  for (let i = startIdx; i <= endIdx; i += 1) {
    if (checkRawIndex(i)) return true;
  }
  return false;
}

/** Serializes selected editor blocks to markdown with locked block placeholders. */
export function serializeAIEditContext(
  editor: Editor,
  options?: SerializeAIEditContextOptions
): SerializedAIEditContext {
  const view = resolveAIVisibleView(editor, options?.lens ?? 'allow-all');
  if (!view) {
    return Object.freeze({
      lockedContext: '',
      markdown: '',
      refs: Object.freeze([]),
    });
  }
  const sel = selectionOf(view);
  const root = sel ? normalizeRoot(selectionRootOf(sel)) : undefined;
  const { byRawIndex } = projectBlocksForTarget(view, options?.lens, root);
  const rawNodes = readRootNodesSafe(valueOf(view), root);
  const [startIdx, endIdx] = resolveSelectionBlockBounds(
    view,
    sel,
    rawNodes.length
  ) ?? [0, rawNodes.length - 1];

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
  const range = rangeOf(sel);
  if (range && !isCollapsed(range) && startIdx === endIdx) {
    const entry = byRawIndex.get(startIdx);
    const projectedNode = entry?.projectedNode;
    if (entry && projectedNode && isElementNode(projectedNode)) {
      const rawPath: Path = [startIdx];
      const providedRef = providedByPath.get(rawPath.join(','));
      const locked =
        providedRef !== undefined ||
        hasNonWritableAt(view, rawPath, { root }) ||
        isLensPathPrunedContainer(
          view,
          [entry.projectedIndex],
          root,
          options?.lens
        );
      const isTextBearing =
        projectedNode.children.length > 0 &&
        projectedNode.children.every(
          (child) =>
            isTextNode(child) ||
            (isElementNode(child) && INLINE_TEXT_ELEMENT_TYPES.has(child.type))
        );
      if (!locked && isTextBearing) {
        const { from, to } = ends(range);
        const startPt = pathOffsetOfPoint(view, point(from, root));
        const endPt = pathOffsetOfPoint(view, point(to, root));
        if (startPt && endPt) {
          const mappedStart = mapSelectionPointToProjected(
            startPt,
            entry.rawNode,
            projectedNode,
            false
          );
          const mappedEnd = mapSelectionPointToProjected(
            endPt,
            entry.rawNode,
            projectedNode,
            true
          );
          const rawFullText = plainTextOfNodes([entry.rawNode]);
          const fullText = plainTextOfNodes([projectedNode]);
          const rawSelected = sliceNodeTextRange(
            entry.rawNode,
            [startIdx],
            startPt,
            endPt
          );
          const rawSelectedLen = rawSelected
            ? plainTextOfNodes([rawSelected]).length
            : 0;
          const isPartialRaw =
            rawSelectedLen > 0 && rawSelectedLen < rawFullText.length;
          const sliced = isPartialRaw
            ? sliceNodeTextRange(
                projectedNode,
                [startIdx],
                mappedStart,
                mappedEnd
              )
            : null;
          if (sliced && isElementNode(sliced)) {
            const slicedText = plainTextOfNodes([sliced]);
            if (slicedText.length > 0 && slicedText.length < fullText.length) {
              const trimmedChildren = sliced.children.map((child) =>
                cloneJsonValue(child)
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
                  view,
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
  }

  const parts: string[] = [];
  const lockedSummaries: string[] = [];
  const refs: AILockedBlockRef[] = [];
  let unlockedRun: NodeJSON[] = [];

  const flushUnlocked = () => {
    if (unlockedRun.length === 0) return;
    const md = serializeNodesWithEditorMarkdown(
      view,
      unlockedRun,
      options?.lens
    ).trim();
    if (md) parts.push(md);
    unlockedRun = [];
  };

  for (let i = startIdx; i <= endIdx; i += 1) {
    const entry = byRawIndex.get(i);
    if (!entry) continue;
    const { projectedNode } = entry;
    const rawPath: Path = [entry.rawIndex >= 0 ? entry.rawIndex : i];
    const providedRef = providedByPath.get(rawPath.join(','));
    const locked =
      providedRef !== undefined ||
      hasNonWritableAt(view, rawPath, { root }) ||
      isLensPathPrunedContainer(
        view,
        [entry.projectedIndex],
        root,
        options?.lens
      );
    if (!locked) {
      unlockedRun.push(projectedNode);
      continue;
    }
    flushUnlocked();
    const ref = providedRef ?? allocateRef();
    refs.push({ path: rawPath, ref });
    parts.push(`<${LOCKED_BLOCK_PLACEHOLDER_TAG} ref="${ref}" />`);
    const summary = clipCitationSnippet(plainTextOfNodes([projectedNode]));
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
  const { byReadIndex, readNodes, root, sel } = resolveSelectionContext(
    editor,
    options?.lens
  );
  if (!sel || readNodes.length === 0) return '';

  if (isNodeSelection(sel)) {
    const picked: NodeJSON[] = [];
    const seenIdx = new Set<number>();
    for (const key of sel.keys) {
      const blk = elementOf(editor, key);
      if (!blk) continue;
      const idx = pathOfBlock(editor, blk)[0];
      if (typeof idx !== 'number' || seenIdx.has(idx)) continue;
      seenIdx.add(idx);
      const entry = byReadIndex.get(idx);
      if (entry) picked.push(cloneJsonValue(entry.projectedNode));
    }
    return picked.length > 0
      ? serializeNodesWithEditorMarkdown(editor, picked, options?.lens)
      : '';
  }

  const range = rangeOf(sel);
  if (!range) return '';

  const { from, to } = ends(range);
  const rawStart = pathOffsetOfPoint(editor, point(from, root));
  const rawEnd = pathOffsetOfPoint(editor, point(to, root));
  if (!rawStart || !rawEnd) return '';

  const [startIdx, endIdx] = resolveSelectionBlockBounds(
    editor,
    sel,
    readNodes.length
  ) ?? [0, readNodes.length - 1];

  const selectedEntries: Array<{
    readonly idx: number;
    readonly node: NodeJSON;
    readonly sourceNode: NodeJSON;
  }> = [];
  for (let i = startIdx; i <= endIdx; i += 1) {
    const entry = byReadIndex.get(i);
    if (!entry) continue;
    selectedEntries.push({
      idx: i,
      node: cloneJsonValue(entry.projectedNode),
      sourceNode:
        entry.rawIndex >= 0 ? entry.rawNode : (readNodes[i] ?? entry.rawNode),
    });
  }
  if (selectedEntries.length === 0) return '';

  const entryByIdx = new Map(selectedEntries.map((e) => [e.idx, e]));
  const mapPoint = (pt: PathOffsetPoint, isEnd: boolean) => {
    const e = entryByIdx.get(pt.path[0] ?? -1);
    return e
      ? mapSelectionPointToProjected(pt, e.sourceNode, e.node, isEnd)
      : pt;
  };
  const start = mapPoint(rawStart, false);
  const end = mapPoint(rawEnd, true);

  const expanded = !isCollapsed(range);
  if (options?.includeSelectionMarkers && expanded) {
    const blocks = selectedEntries.map((e) => e.node);
    const posByIdx = new Map(selectedEntries.map((e, pos) => [e.idx, pos]));
    for (const [marker, pt] of [
      [SELECTION_END_MARKER, end],
      [SELECTION_START_MARKER, start],
    ] as const) {
      const pos = posByIdx.get(pt.path[0] ?? -1);
      if (pos !== undefined) {
        blocks[pos] = spliceMarkerIntoNode(
          blocks[pos],
          pt.path.slice(1),
          pt.offset,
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
      .filter((s): s is NodeJSON => s !== null);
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
