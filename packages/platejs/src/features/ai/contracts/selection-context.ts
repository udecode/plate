import {
  cloneValue,
  createView,
  type Descendant,
  type DocumentValue,
  type Editor,
  EditorMarkdownApiPort,
  type ElementNode,
  getPlainText,
  hasPlugin,
  isElementNode,
  isNodeSelection,
  isRange,
  isTextNode,
  nodeGet,
  nodesBlocks,
  nodesById,
  nodesGet,
  type Path,
  pathEquals,
  pathIsAncestor,
  type Point,
  type Range,
  rangeEdges,
  rangeIsCollapsed,
  rangeIsExpanded,
  type Selection,
  selectionGet,
  selectionNodeEntries,
  selectionRoot,
  textString,
  valueGet,
} from '../../../core';
import { normalizeRoot } from '../../../core/step-validate';
import { EditorLensError } from '../../../lens';
import { markdownSerialize, serializeMarkdown } from '../../../markdown';
import {
  hasNonWritableAt,
  isLensPathPrunedContainer,
} from '../aiDraftRuntime.internal';
import { clipCitationSnippet } from '../citations';
import type { AIVisibilityLens } from '../editorAgent';
import {
  mapSelectionPointToProjected,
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
      const result = serializeMarkdown(editor, {
        document: doc,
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

/**
 * Resolve the lens-confined view for `lens`, or `null` when the active root is
 * hidden by the lens.
 */
export const resolveAIVisibleView = (
  editor: Editor,
  lens: AIVisibilityLens = 'allow-all'
): Editor | null => {
  if (lens === 'allow-all') return editor;

  const { root } = editor.state;

  try {
    return createView(editor, {
      lens,
      ...(root && root !== 'main' ? { root } : {}),
    });
  } catch (error) {
    if (error instanceof EditorLensError && error.code === 'hidden-target') {
      return null;
    }

    throw error;
  }
};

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
  if (!hasPlugin(view, 'markdown') && !view.getPort(EditorMarkdownApiPort)) {
    return '';
  }

  const { root } = view.state;
  const children: ElementNode[] = [];

  for (const [node, path] of entries) {
    let visible: readonly [Descendant, Path] | undefined;
    if (view === editor) {
      visible = nodesGet(view, path);
    } else {
      const key = editor.key(node);
      if (key !== null && key !== undefined) {
        visible = nodesGet(view, key);
      }
      if (!visible && typeof node.id === 'string' && node.id.length > 0) {
        const byId = nodesById(view, node.id);
        if (
          byId &&
          (!root || byId.root === root || (root === 'main' && !byId.root))
        ) {
          visible = [byId.node, byId.path];
        }
      }
    }

    if (visible && isElementNode(visible[0])) {
      children.push(visible[0]);
    }
  }

  if (children.length === 0) return '';

  const value = valueGet(view);
  let roots: Record<string, ElementNode[]> | undefined;

  if (value.roots) {
    const queue: string[] = [];
    const visited = new Set<string>();
    const collectChildRoots = (items: readonly Descendant[]) => {
      for (const item of items) {
        if (!isElementNode(item)) continue;

        const { childRoots } = item as { childRoots?: Record<string, unknown> };

        if (childRoots && typeof childRoots === 'object') {
          for (const rootId of Object.values(childRoots)) {
            if (typeof rootId === 'string' && !visited.has(rootId)) {
              visited.add(rootId);
              queue.push(rootId);
            }
          }
        }

        collectChildRoots(item.children);
      }
    };

    collectChildRoots(children);

    while (queue.length > 0) {
      const rootId = queue.shift();

      if (!rootId || !Object.hasOwn(value.roots, rootId)) continue;

      const rootNodes = value.roots[rootId];

      if (!rootNodes) continue;

      const filteredRootNodes = rootNodes.filter((child) =>
        isElementNode(child)
      );

      roots ??= {};
      roots[rootId] = filteredRootNodes;
      collectChildRoots(filteredRootNodes);
    }
  }

  const result = markdownSerialize(view, {
    document: {
      children,
      ...(value.records && (root === undefined || root === 'main')
        ? { records: value.records }
        : {}),
      ...(roots ? { roots } : {}),
    },
    lossPolicy: 'allow',
    ...(hasPlugin(view, 'authored') ? { projection: 'proposed' as const } : {}),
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

  const selection = selectionGet(view);
  const selected = selectionNodeEntries(view).flatMap(([node, path]) =>
    isElementNode(node) ? [[node, path] as const] : []
  );
  const touched =
    selected.length > 0
      ? selected
      : selection
        ? [...nodesBlocks(view, { at: selection, mode: 'highest' })]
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
    selection &&
    rangeIsExpanded(selection)
  ) {
    const text = textString(view, selection).trim();

    if (text) return { blockIds, markdown: text };
  }

  return {
    blockIds,
    markdown: serializeAIVisibleMarkdown(view, entries, 'allow-all'),
  };
};

/** Reports whether the current editor selection includes at least one editable target. */
export function hasEditableAISelection(
  editor: Editor,
  refs?: HasEditableAISelectionRefs
): boolean {
  if (isEditorReadOnly(editor) || isLensReadOnly(refs?.lens)) return false;
  const view = resolveAIVisibleView(editor, refs?.lens ?? 'allow-all');
  if (!view) return false;
  const sel = selectionGet(view);
  const root = sel
    ? normalizeRoot(selectionRoot(sel))
    : normalizeRoot(view.state.root);
  const readNodes = readRootNodesSafe(valueGet(view), root);

  if (refs?.tableCells) {
    if (refs.tableCells.length === 0) return false;
    return refs.tableCells.some(
      (cellRef) =>
        !hasNonWritableAt(view, cellRef.path, { root }) &&
        !isLensPathPrunedContainer(view, cellRef.path, root)
    );
  }

  if (!sel || readNodes.length === 0) return false;

  const checkViewIndex = (viewIdx: number): boolean => {
    if (viewIdx < 0 || viewIdx >= readNodes.length) return false;
    const blockPath: Path = [viewIdx];
    if (isLensPathPrunedContainer(view, blockPath, root)) {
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
    if (!Array.isArray(sel.tablePath) || sel.tablePath.length === 0) {
      return false;
    }
    if (
      hasNonWritableAt(view, sel.tablePath, { root }) ||
      isLensPathPrunedContainer(view, sel.tablePath, root)
    ) {
      return false;
    }
    const gridPaths = (sel as { readonly paths?: readonly Path[] }).paths;
    if (Array.isArray(gridPaths) && gridPaths.length > 0) {
      return gridPaths.some(
        (p) =>
          !hasNonWritableAt(view, p, { root }) &&
          !isLensPathPrunedContainer(view, p, root)
      );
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
      if (typeof idx !== 'number' || !checkViewIndex(idx)) return false;
      return !hasNonWritableAt(view, p, { root });
    });
  }

  if (
    !isRange(sel) ||
    !nodeGet(view, sel.anchor.path, root) ||
    !nodeGet(view, sel.focus.path, root)
  ) {
    return false;
  }
  const [start, end] = rangeEdges(sel);
  const startIdx = start.path[0] ?? 0;
  const endIdx = end.path[0] ?? startIdx;
  if (startIdx < 0 || endIdx >= readNodes.length) return false;
  if (startIdx === endIdx) {
    if (!checkViewIndex(startIdx)) return false;
    return (
      !hasNonWritableAt(view, start.path, { root }) ||
      !hasNonWritableAt(view, end.path, { root })
    );
  }
  for (let i = startIdx; i <= endIdx; i += 1) {
    if (checkViewIndex(i)) return true;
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
  const sel = selectionGet(view);
  const root = sel
    ? normalizeRoot(selectionRoot(sel))
    : normalizeRoot(view.state.root);
  const viewNodes = readRootNodesSafe(valueGet(view), root);
  const [startIdx, endIdx] = resolveSelectionBlockBounds(
    sel,
    viewNodes.length
  ) ?? [0, viewNodes.length - 1];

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
    const projectedNode = viewNodes[startIdx];
    if (projectedNode && isElementNode(projectedNode)) {
      const viewPath: Path = [startIdx];
      const providedRef = providedByPath.get(viewPath.join(','));
      const locked =
        providedRef !== undefined ||
        hasNonWritableAt(view, viewPath, { root }) ||
        isLensPathPrunedContainer(view, viewPath, root);
      const isTextBearing =
        projectedNode.children.length > 0 &&
        projectedNode.children.every(
          (child) =>
            isTextNode(child) ||
            (isElementNode(child) && INLINE_TEXT_ELEMENT_TYPES.has(child.type))
        );
      if (!locked && isTextBearing) {
        const [rawStart, rawEnd] = rangeEdges(sel);
        const fullText = getPlainText([projectedNode]);
        const sliced = sliceNodeTextRange(
          projectedNode,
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
                view,
                [inlineParagraph],
                'allow-all'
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
      view,
      unlockedRun,
      'allow-all'
    ).trim();
    if (md) parts.push(md);
    unlockedRun = [];
  };

  for (let i = startIdx; i <= endIdx; i += 1) {
    const projectedNode = viewNodes[i];
    if (!projectedNode) continue;
    const viewPath: Path = [i];
    const providedRef = providedByPath.get(viewPath.join(','));
    const locked =
      providedRef !== undefined ||
      hasNonWritableAt(view, viewPath, { root }) ||
      isLensPathPrunedContainer(view, viewPath, root);
    if (!locked) {
      unlockedRun.push(projectedNode);
      continue;
    }
    flushUnlocked();
    const ref = providedRef ?? allocateRef();
    refs.push({ path: viewPath, ref });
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
