import { AuthoredPlugin } from '../../authored';
import {
  type Descendant,
  type Editor,
  type Element,
  ElementApi,
  isLensPathPrunedContainer,
  NodeApi,
  type Path,
  PathApi,
  RangeApi,
  TextApi,
} from '../../core';
import { cloneEditorJsonValue } from '../../facade';
import { BaseTableCellPlugin, BaseTablePlugin } from '../../features/table';
import { MarkdownPlugin } from '../../markdown';
import {
  type AIVisibilityLens,
  buildSerializeDocument,
  tryResolveAILensView,
} from './aiPolicy.internal';
import {
  areAIBlockTargetsContiguous,
  isAIPathNonWritable,
  resolveAISelectedBlocks,
  resolvePartialBlockSelection,
} from './lockedContext.internal';

/**
 * Self-closing Markdown block tag emitted for locked blocks inside AI edit
 * prompts and parsed back at the Markdown AST stage.
 */
export const LOCKED_BLOCK_PLACEHOLDER_TAG = 'Locked';

/** Request-local reference to a block or table cell path in the active root. */
export type AILockedBlockRef = Readonly<{
  path: Path;
  ref: string;
}>;

/** Optional locked-block, table-cell, and visibility lens inputs for editability checks. */
export type HasEditableAISelectionRefs = Readonly<{
  lens?: AIVisibilityLens;
  lockedBlocks?: readonly AILockedBlockRef[];
  tableCells?: readonly AILockedBlockRef[];
}>;

/** Options for serializing a multi-block AI edit context with locked placeholders. */
export type SerializeAIEditContextOptions = Readonly<{
  lens?: AIVisibilityLens;
  lockedBlocks?: readonly AILockedBlockRef[];
}>;

/** Options for serializing the active AI selection to Markdown. */
export type SerializeAISelectionMarkdownOptions = Readonly<{
  includeSelectionMarkers?: boolean;
  lens?: AIVisibilityLens;
}>;

const SELECTION_START = '<Selection>';
const SELECTION_END = '</Selection>';
const MAX_LOCKED_SUMMARY_CHARS = 240;

const getSerializeProjection = (editor: Editor) =>
  editor.plugin(AuthoredPlugin).installed
    ? ({ projection: 'proposed' } as const)
    : {};

const getSelectedTableCells = (editor: Editor) => {
  const tablePlugin = editor.plugin(BaseTablePlugin);

  if (!tablePlugin.installed) return [];

  const selected = tablePlugin.read.selection()?.cells ?? [];

  if (selected.length > 0) return selected;

  if (!editor.read.selection()) return [];

  const tableEntry = editor.read.nodes.block({ type: BaseTablePlugin });

  if (!tableEntry) return [];

  return editor.read.nodes.toArray({ type: BaseTableCellPlugin });
};

/**
 * Return `true` when the active selection contains at least one visible,
 * writable block or table cell that AI can edit in place.
 */
export const hasEditableAISelection = (
  editor: Editor,
  refs?: HasEditableAISelectionRefs
): boolean => {
  const view = tryResolveAILensView(
    editor,
    refs?.lens ?? 'allow-all',
    'hasEditableAISelection'
  );

  if (!view) return false;

  const root = view.read.view.root();
  const selectedCells = getSelectedTableCells(view);

  if (selectedCells.length > 1) {
    if (refs?.tableCells !== undefined) {
      return refs.tableCells.some(({ path }) => {
        const cellEntry = view.read.nodes.get(path, {
          match: ElementApi.isElement,
        });

        return (
          cellEntry !== undefined &&
          !isLensPathPrunedContainer(view, cellEntry[1], root) &&
          !isAIPathNonWritable(view, path)
        );
      });
    }

    return selectedCells.some(
      ([, path]) =>
        !isLensPathPrunedContainer(view, path, root) &&
        !isAIPathNonWritable(view, path)
    );
  }

  const { entries, partialLockedContainer } = resolveAISelectedBlocks(view);

  if (
    entries.length === 0 ||
    partialLockedContainer ||
    !areAIBlockTargetsContiguous(view, entries)
  ) {
    return false;
  }

  if (entries.some(([, path]) => isLensPathPrunedContainer(view, path, root))) {
    return false;
  }

  const lockedPaths = new Set(
    (refs?.lockedBlocks ?? []).map(({ path }) => path.join(','))
  );

  return entries.some(
    ([, path]) =>
      !lockedPaths.has(path.join(',')) && !isAIPathNonWritable(view, path)
  );
};

/** Result of serializing an AI multi-block edit context with locked placeholders. */
export type SerializedAIEditContext = Readonly<{
  /** Read-only plain-text summaries of each locked block, one per line. */
  lockedContext: string;
  /** Markdown prompt context with `<Locked ref="lN" />` replacing locked blocks. */
  markdown: string;
  /** Request-local locked block references in document order. */
  refs: readonly AILockedBlockRef[];
}>;

const summarizeLockedBlock = (node: Element): string => {
  const normalized = NodeApi.string(node).replaceAll(/\s+/g, ' ').trim();

  if (!normalized) return '(empty locked block)';
  if (normalized.length <= MAX_LOCKED_SUMMARY_CHARS) return normalized;

  return `${normalized.slice(0, MAX_LOCKED_SUMMARY_CHARS - 3)}...`;
};

const serializeUnlockedRun = (
  view: Editor,
  nodes: readonly Element[]
): string => {
  if (nodes.length === 0) return '';

  const result = view.plugin(MarkdownPlugin).api.serialize({
    document: buildSerializeDocument(view, nodes),
    lossPolicy: 'allow',
    ...getSerializeProjection(view),
  });

  if (!result.ok) {
    throw new Error(
      result.diagnostics[0]?.message ?? 'Failed to serialize AI edit context.'
    );
  }

  return result.data.trim();
};

const resolveVisibleSelectedEntries = (
  rawEditor: Editor,
  view: Editor
): ReadonlyArray<readonly [Element, Path]> => {
  const fromView = resolveAISelectedBlocks(view).entries;

  if (fromView.length > 0 || view === rawEditor) return fromView;

  const rawEntries = resolveAISelectedBlocks(rawEditor).entries;

  if (rawEntries.length === 0) return [];

  const visibleByKey = new Map<unknown, readonly [Element, Path]>();
  const visibleById = new Map<string, readonly [Element, Path]>();

  view.read.children().forEach((child, index) => {
    if (!ElementApi.isElement(child)) return;

    const entry = [child, [index]] as const;
    const key = view.key(child);

    if (key !== null) visibleByKey.set(key, entry);
    if (typeof child.id === 'string' && child.id.length > 0) {
      visibleById.set(child.id, entry);
    }
  });

  const matched: Array<readonly [Element, Path]> = [];
  const seen = new Set<string>();

  for (const [rawNode] of rawEntries) {
    const rawKey = rawEditor.key(rawNode);
    const byKey = rawKey !== null ? visibleByKey.get(rawKey) : undefined;
    const byId =
      !byKey && typeof rawNode.id === 'string'
        ? visibleById.get(rawNode.id)
        : undefined;
    const hit = byKey ?? byId;

    if (!hit) continue;

    const pathKey = hit[1].join(',');

    if (seen.has(pathKey)) continue;
    seen.add(pathKey);
    matched.push(hit);
  }

  return matched;
};

/**
 * Serialize the active selection for multi-block AI edits, replacing each
 * non-writable block with a request-local `<Locked ref="lN" />` placeholder
 * and collecting read-only `<locked-clauses>` context lines.
 */
export const serializeAIEditContext = (
  editor: Editor,
  options: SerializeAIEditContextOptions
): SerializedAIEditContext => {
  const view = tryResolveAILensView(
    editor,
    options.lens,
    'serializeAIEditContext'
  );

  if (!view) {
    return Object.freeze({
      lockedContext: '',
      markdown: '',
      refs: Object.freeze([]),
    });
  }

  const root = view.read.view.root();
  const providedByPath = new Map(
    (options.lockedBlocks ?? []).map((entry) => [
      entry.path.join(','),
      entry.ref,
    ])
  );
  const partial = resolvePartialBlockSelection(view);

  if (partial && !providedByPath.has(partial.blockPath.join(','))) {
    return Object.freeze({
      lockedContext: '',
      markdown: serializeUnlockedRun(view, [partial.slicedBlock]),
      refs: Object.freeze([]),
    });
  }

  const entries = resolveVisibleSelectedEntries(editor, view);
  const usedRefs = new Set(providedByPath.values());
  let nextRefIndex = 1;
  const allocateRef = () => {
    while (usedRefs.has(`l${nextRefIndex}`)) {
      nextRefIndex += 1;
    }

    const ref = `l${nextRefIndex}`;

    usedRefs.add(ref);
    nextRefIndex += 1;

    return ref;
  };

  const parts: string[] = [];
  const lockedSummaries: string[] = [];
  const lockedRefs: AILockedBlockRef[] = [];
  let unlockedRun: Element[] = [];

  const flushUnlocked = () => {
    if (unlockedRun.length === 0) return;

    const serialized = serializeUnlockedRun(view, unlockedRun);

    if (serialized) parts.push(serialized);
    unlockedRun = [];
  };

  for (const [node, path] of entries) {
    const pathKey = path.join(',');
    const providedRef = providedByPath.get(pathKey);
    const locked =
      providedRef !== undefined ||
      isLensPathPrunedContainer(view, path, root) ||
      isAIPathNonWritable(view, path);

    if (!locked) {
      unlockedRun.push(node);
      continue;
    }

    flushUnlocked();
    const ref = providedRef ?? allocateRef();

    lockedRefs.push({ path: [...path], ref });
    parts.push(`<${LOCKED_BLOCK_PLACEHOLDER_TAG} ref="${ref}" />`);
    lockedSummaries.push(
      `<${LOCKED_BLOCK_PLACEHOLDER_TAG} ref="${ref}" />: ${summarizeLockedBlock(node)}`
    );
  }

  flushUnlocked();

  return Object.freeze({
    lockedContext: lockedSummaries.join('\n'),
    markdown: parts.join('\n\n'),
    refs: Object.freeze(lockedRefs),
  });
};

const spliceSelectionInNode = (
  node: Descendant,
  relativePath: Path,
  offset: number,
  marker: string
): Descendant => {
  if (relativePath.length === 0) {
    if (!TextApi.isText(node)) return node;

    const clamped = Math.max(0, Math.min(offset, node.text.length));

    return {
      ...node,
      text: `${node.text.slice(0, clamped)}${marker}${node.text.slice(clamped)}`,
    };
  }

  if (!ElementApi.isElement(node)) return node;

  const [childIndex, ...rest] = relativePath;

  if (
    childIndex === undefined ||
    childIndex < 0 ||
    childIndex >= node.children.length
  ) {
    return node;
  }

  const nextChildren = node.children.map((child, index) =>
    index === childIndex
      ? spliceSelectionInNode(child, rest, offset, marker)
      : child
  );

  return {
    ...node,
    children: nextChildren,
  };
};

const unescapeSelectionMarkers = (
  view: Editor,
  text: string,
  includeSelectionMarkers: boolean
): string => {
  let output = text
    .replace(`\\${SELECTION_START}`, SELECTION_START)
    .replace(`\\${SELECTION_END}`, SELECTION_END);

  if (!includeSelectionMarkers || output.includes(SELECTION_END)) {
    return output;
  }

  const selection = view.read.selection();

  if (!selection || RangeApi.isCollapsed(selection)) return output;

  const [, end] = RangeApi.edges(selection);
  const block = view.read.nodes.block({ at: end.path });

  if (!block || !view.read.schema.isVoid(block[0])) return output;

  const result = view.plugin(MarkdownPlugin).api.serialize({
    document: buildSerializeDocument(view, [block[0]]),
    lossPolicy: 'allow',
    ...getSerializeProjection(view),
  });

  if (!result.ok) return output;

  const voidString = result.data;
  const idx = output.lastIndexOf(voidString);

  if (idx !== -1) {
    output =
      output.slice(0, idx) +
      voidString.trimEnd() +
      SELECTION_END +
      output.slice(idx + voidString.length);
  }

  return output;
};

/**
 * Serialize the active selection to Markdown without mutating the editor.
 * When `includeSelectionMarkers` is `true`, `<Selection>` and `</Selection>`
 * are spliced into a cloned JSON copy of the selected blocks so locked blocks
 * stay readable by single-block edit and generate prompts.
 */
export const serializeAISelectionMarkdown = (
  editor: Editor,
  options: SerializeAISelectionMarkdownOptions
): string => {
  const { includeSelectionMarkers = false } = options;
  const view = tryResolveAILensView(
    editor,
    options.lens,
    'serializeAISelectionMarkdown'
  );

  if (!view) return '';

  const selection = view.read.selection();
  const entries = selection
    ? [...view.read.nodes.blocks()]
    : resolveVisibleSelectedEntries(editor, view);

  if (entries.length === 0) return '';

  const blocks: Element[] = entries.map(([node]) => cloneEditorJsonValue(node));

  if (includeSelectionMarkers && selection && RangeApi.isExpanded(selection)) {
    const [start, end] = RangeApi.edges(selection);
    const points = [
      { marker: SELECTION_END, point: end },
      { marker: SELECTION_START, point: start },
    ];

    for (const { marker, point } of points) {
      const entryIndex = entries.findIndex(
        ([, blockPath]) =>
          PathApi.equals(blockPath, point.path) ||
          PathApi.isAncestor(blockPath, point.path)
      );

      if (entryIndex === -1) continue;

      const entry = entries[entryIndex];
      const currentBlock = blocks[entryIndex];

      if (!entry || !currentBlock) continue;

      const relativePath = PathApi.relative(point.path, entry[1]);
      const updated = spliceSelectionInNode(
        currentBlock,
        relativePath,
        point.offset,
        marker
      );

      if (ElementApi.isElement(updated)) {
        blocks[entryIndex] = updated;
      }
    }
  }

  const result = view.plugin(MarkdownPlugin).api.serialize({
    document: buildSerializeDocument(view, blocks),
    lossPolicy: 'allow',
    ...getSerializeProjection(view),
  });

  if (!result.ok) {
    throw new Error(
      result.diagnostics[0]?.message ?? 'Failed to serialize AI selection.'
    );
  }

  return unescapeSelectionMarkers(view, result.data, includeSelectionMarkers);
};
