import { AuthoredPlugin } from '../../authored';
import {
  type Descendant,
  type Editor,
  type Element,
  ElementApi,
  NodeApi,
  type Path,
  PathApi,
  RangeApi,
  TextApi,
} from '../../core';
import { BaseTableCellPlugin, BaseTablePlugin } from '../../features/table';
import { MarkdownPlugin } from '../../markdown';
import { isPathVisible, pruneHiddenDescendants } from './aiPolicy.internal';
import type { EditorVisibilityFilter } from './editorAgent';
import {
  isAIPathNonWritable,
  resolveAISelectedBlocks,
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

/** Optional locked-block, table-cell, and visibility filter inputs for editability checks. */
export type HasEditableAISelectionRefs = Readonly<{
  filter?: EditorVisibilityFilter;
  lockedBlocks?: readonly AILockedBlockRef[];
  tableCells?: readonly AILockedBlockRef[];
}>;

/** Options for serializing a multi-block AI edit context with locked placeholders. */
export type SerializeAIEditContextOptions = Readonly<{
  filter: EditorVisibilityFilter;
  lockedBlocks?: readonly AILockedBlockRef[];
}>;

/** Options for serializing the active AI selection to Markdown. */
export type SerializeAISelectionMarkdownOptions = Readonly<{
  filter: EditorVisibilityFilter;
  includeSelectionMarkers?: boolean;
}>;

const SELECTION_START = '<Selection>';
const SELECTION_END = '</Selection>';
const MAX_LOCKED_SUMMARY_CHARS = 240;

const getSerializeProjection = (editor: Editor) =>
  editor.plugin(AuthoredPlugin).installed
    ? ({ projection: 'proposed' } as const)
    : {};

const collectChildRootKeys = (nodes: readonly Descendant[]): Set<string> => {
  const keys = new Set<string>();
  const visit = (node: Descendant) => {
    if (!ElementApi.isElement(node)) return;

    const { childRoots } = node as { childRoots?: Record<string, unknown> };

    if (childRoots && typeof childRoots === 'object') {
      for (const value of Object.values(childRoots)) {
        if (typeof value === 'string') keys.add(value);
      }
    }

    for (const child of node.children) {
      visit(child);
    }
  };

  for (const node of nodes) {
    visit(node);
  }

  return keys;
};

const buildSerializeDocument = (editor: Editor, nodes: readonly Element[]) => {
  const value = editor.read.value();
  const root = editor.read.view.root();
  const referencedRootKeys = collectChildRootKeys(nodes);
  let roots: Record<string, Element[]> | undefined;

  if (referencedRootKeys.size > 0 && value.roots) {
    for (const key of referencedRootKeys) {
      if (!Object.hasOwn(value.roots, key)) continue;

      const rootNodes = value.roots[key];

      if (rootNodes) {
        roots ??= {};
        roots[key] = [...rootNodes];
      }
    }
  }

  return {
    children: [...nodes],
    ...(value.records && (root === undefined || root === 'main')
      ? { records: value.records }
      : {}),
    ...(roots ? { roots } : {}),
  };
};

const getSelectedTableCells = (editor: Editor) => {
  const tablePlugin = editor.plugin(BaseTablePlugin);

  if (tablePlugin.installed) {
    const selected = tablePlugin.read.selection()?.cells ?? [];

    if (selected.length > 0) return selected;
  }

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
  const filter = refs?.filter ?? 'allow-all';
  const root = editor.read.view.root();
  const selectedCells = getSelectedTableCells(editor);

  if (selectedCells.length > 1) {
    if (refs?.tableCells !== undefined) {
      return refs.tableCells.some(
        ({ path }) =>
          isPathVisible(editor, filter, path, root) &&
          !isAIPathNonWritable(editor, path)
      );
    }

    return selectedCells.some(
      ([node, path]) =>
        isPathVisible(editor, filter, path, root) &&
        pruneHiddenDescendants(filter, node, path, root) !== null &&
        !isAIPathNonWritable(editor, path)
    );
  }

  const { entries, partialLockedContainer } = resolveAISelectedBlocks(editor);

  if (entries.length === 0 || partialLockedContainer) return false;

  const lockedPaths = new Set(
    (refs?.lockedBlocks ?? []).map(({ path }) => path.join(','))
  );

  return entries.some(
    ([node, path]) =>
      isPathVisible(editor, filter, path, root) &&
      pruneHiddenDescendants(filter, node, path, root) !== null &&
      !lockedPaths.has(path.join(',')) &&
      !isAIPathNonWritable(editor, path)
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
  editor: Editor,
  nodes: readonly Element[]
): string => {
  if (nodes.length === 0) return '';

  const result = editor.plugin(MarkdownPlugin).api.serialize({
    document: buildSerializeDocument(editor, nodes),
    lossPolicy: 'allow',
    ...getSerializeProjection(editor),
  });

  if (!result.ok) {
    throw new Error(
      result.diagnostics[0]?.message ?? 'Failed to serialize AI edit context.'
    );
  }

  return result.data.trim();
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
  const { filter } = options;
  const root = editor.read.view.root();
  const { entries } = resolveAISelectedBlocks(editor);
  const providedByPath = new Map(
    (options.lockedBlocks ?? []).map((entry) => [
      entry.path.join(','),
      entry.ref,
    ])
  );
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

    const serialized = serializeUnlockedRun(editor, unlockedRun);

    if (serialized) parts.push(serialized);
    unlockedRun = [];
  };

  for (const [node, path] of entries) {
    if (!isPathVisible(editor, filter, path, root)) continue;

    const visibleNode = pruneHiddenDescendants(filter, node, path, root);

    if (!visibleNode) continue;

    const pathKey = path.join(',');
    const providedRef = providedByPath.get(pathKey);
    const locked =
      providedRef !== undefined || isAIPathNonWritable(editor, path);

    if (!locked) {
      unlockedRun.push(visibleNode);
      continue;
    }

    flushUnlocked();
    const ref = providedRef ?? allocateRef();

    lockedRefs.push({ path: [...path], ref });
    parts.push(`<${LOCKED_BLOCK_PLACEHOLDER_TAG} ref="${ref}" />`);
    lockedSummaries.push(
      `<${LOCKED_BLOCK_PLACEHOLDER_TAG} ref="${ref}" />: ${summarizeLockedBlock(visibleNode)}`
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
  editor: Editor,
  text: string,
  includeSelectionMarkers: boolean,
  filter: EditorVisibilityFilter
): string => {
  let output = text
    .replace(`\\${SELECTION_START}`, SELECTION_START)
    .replace(`\\${SELECTION_END}`, SELECTION_END);

  if (!includeSelectionMarkers || output.includes(SELECTION_END)) {
    return output;
  }

  const selection = editor.read.selection();

  if (!selection || RangeApi.isCollapsed(selection)) return output;

  const [, end] = RangeApi.edges(selection);
  const block = editor.read.nodes.block({ at: end.path });

  if (!block || !editor.read.schema.isVoid(block[0])) return output;

  const root = editor.read.view.root();

  if (!isPathVisible(editor, filter, block[1], root)) return output;

  const visibleVoid = pruneHiddenDescendants(filter, block[0], block[1], root);

  if (!visibleVoid) return output;

  const result = editor.plugin(MarkdownPlugin).api.serialize({
    document: buildSerializeDocument(editor, [visibleVoid]),
    lossPolicy: 'allow',
    ...getSerializeProjection(editor),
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
  const { filter, includeSelectionMarkers = false } = options;
  const root = editor.read.view.root();
  const entries = [...editor.read.nodes.blocks()].filter(([, blockPath]) =>
    isPathVisible(editor, filter, blockPath, root)
  );

  if (entries.length === 0) return '';

  const selection = editor.read.selection();
  const blocks: Element[] = entries.map(([node]) => structuredClone(node));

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

  const visibleBlocks: Element[] = [];

  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    const entry = entries[index];

    if (!block || !entry) continue;

    const pruned = pruneHiddenDescendants(filter, block, entry[1], root);

    if (pruned) visibleBlocks.push(pruned);
  }

  if (visibleBlocks.length === 0) return '';

  const result = editor.plugin(MarkdownPlugin).api.serialize({
    document: buildSerializeDocument(editor, visibleBlocks),
    lossPolicy: 'allow',
    ...getSerializeProjection(editor),
  });

  if (!result.ok) {
    throw new Error(
      result.diagnostics[0]?.message ?? 'Failed to serialize AI selection.'
    );
  }

  return unescapeSelectionMarkers(
    editor,
    result.data,
    includeSelectionMarkers,
    filter
  );
};
