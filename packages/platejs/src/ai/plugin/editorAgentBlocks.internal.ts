import { type AuthoredChange, authoredChanges } from '../../authored';
import {
  type Descendant,
  type DocumentValue,
  type Editor,
  EditorMarkdownApiPort,
  type ElementNode,
  hasPlugin,
  isElementNode,
  nodesById,
  nodesEntries,
  nodesGet,
  nodeText,
  nodeTexts,
  type Path,
  pathEquals,
  pathIsAncestor,
  pathParent,
  pluginElementType,
  rangeEdges,
  selectionRoot,
  valueGet,
} from '../../core';
import { canonicalJson } from '../../internal/engine-kit';
import { serializeMarkdown } from '../../markdown';
import {
  AI_CORE_PLUGINS as PLUGINS,
  getCompiledEditorSchema,
  getEditorAuthoredDocumentCapability,
  getHeadingLevel,
  hashBlock,
} from './aiDraftRuntime.internal';
import { buildSerializeDocument } from './aiPolicy.internal';
import { hashString } from './editorAgentDispatcher.internal';
import type { EditorBlockToolAdapter } from './editorAgentTypes.internal';
import {
  isPlainRecord,
  RESERVED_STRUCTURED_BLOCK_KEYS,
} from './editorToolSchema.internal';

export {
  doesCommentTouchPath,
  inspectCommentThreadVisibility,
  isChangeVisible,
  isRangeTouchingPath,
  resolveChangeGroup,
  serializeCommentMessageBody,
  summarizeAuthoredChange,
} from './editorAgentAuthoredBlocks.internal';

type RootKey = string;

export const DEFAULT_READ_LIMIT = 20;
export const DEFAULT_OUTLINE_LIMIT = 100;
export const DEFAULT_MAX_CHARS = 16_000;
export const DEFAULT_FIND_LIMIT = 20;
export const DEFAULT_LIST_LIMIT = 50;
export const MAX_COMMENT_MESSAGES_PER_THREAD = 20;
export const MAX_INK_PASSAGES = 6;
export const DEFAULT_INK_MAX_SIDE = 1600;
export const FIND_EXCERPT_RADIUS = 60;

export const resolveBlockId = (editor: Editor, node: ElementNode): string => {
  if (typeof node.id === 'string' && node.id.length > 0) return node.id;

  return editor.key(node) ?? '';
};

export const safeReadBlockData = (
  editor: Editor,
  node: ElementNode,
  blocks?: Readonly<Record<string, EditorBlockToolAdapter>>
): Readonly<Record<string, unknown>> | null => {
  const reader = blocks?.[node.type]?.read;

  if (!reader) return null;

  try {
    const projected = reader(node, { read: editor.state });

    return isPlainRecord(projected) ? projected : null;
  } catch {
    return null;
  }
};

export const getBlockRevision = (
  editor: Editor,
  node: ElementNode,
  blockId: string,
  blocks?: Readonly<Record<string, EditorBlockToolAdapter>>
): string => {
  const base = `node:${blockId}:${hashBlock(node)}`;

  const projected = safeReadBlockData(editor, node, blocks);

  if (projected !== null) {
    return `${base}:data:${hashString(canonicalJson(projected))}`;
  }

  return base;
};

export const findBlockById = (
  editor: Editor,
  blockId: string
): readonly [ElementNode, Path] | null => {
  const activeRoot = editor.state.root ?? 'main';
  const byId = nodesById(editor, blockId);

  if (
    byId &&
    isElementNode(byId.node) &&
    (byId.root ?? 'main') === activeRoot
  ) {
    return [byId.node, byId.path];
  }

  for (const [node, path] of nodesEntries(editor, {
    at: [],
    match: isElementNode,
  })) {
    if (editor.key(node) === blockId) {
      return [node, path];
    }
  }

  return null;
};

const hasAuthoredMarksInSubtree = (node: Descendant): boolean => {
  if (
    'authored' in node &&
    Array.isArray((node as { authored?: unknown }).authored) &&
    ((node as { authored?: readonly unknown[] }).authored?.length ?? 0) > 0
  ) {
    return true;
  }

  if (isElementNode(node)) {
    for (const child of node.children) {
      if (hasAuthoredMarksInSubtree(child)) return true;
    }
  }

  return false;
};

export type ProposedBlockContext = {
  dirtyTopLevelIndices: ReadonlySet<number> | null;
  rawValue?: DocumentValue;
};

export const createProposedBlockContext = (
  editor: Editor,
  root?: RootKey
): ProposedBlockContext => {
  if (!hasPlugin(editor, 'authored')) {
    return { dirtyTopLevelIndices: null };
  }

  const firstPage = authoredChanges(editor, { limit: 200 });

  if (firstPage.items.length === 0) {
    return { dirtyTopLevelIndices: null };
  }

  const targetRoot = root ?? 'main';
  const dirty = new Set<number>();
  const collectPage = (items: readonly AuthoredChange[]) => {
    for (const change of items) {
      for (const range of change.ranges) {
        const rangeRoot = selectionRoot(range) ?? 'main';

        if (rangeRoot !== targetRoot) continue;

        const a = range.anchor.path[0];
        const b = range.focus.path[0];

        if (a === undefined || b === undefined) continue;

        const from = Math.min(a, b);
        const to = Math.max(a, b);

        for (let index = from; index <= to; index += 1) {
          dirty.add(index);
        }
      }
    }
  };

  collectPage(firstPage.items);

  let { cursor } = firstPage;

  while (cursor) {
    const page = authoredChanges(editor, { cursor, limit: 200 });

    collectPage(page.items);
    ({ cursor } = page);
  }

  return { dirtyTopLevelIndices: dirty };
};

export const isBlockPotentiallyDirty = (
  block: ElementNode,
  path: Path,
  context: ProposedBlockContext
): boolean => {
  if (context.dirtyTopLevelIndices === null) return false;
  if (path.length > 0 && context.dirtyTopLevelIndices.has(path[0])) {
    return true;
  }

  return hasAuthoredMarksInSubtree(block);
};

const MAX_LOCAL_PROJECTION_CLUSTER = 64;

const tryProjectLocalMainBlock = (
  editor: Editor,
  capability: NonNullable<
    ReturnType<typeof getEditorAuthoredDocumentCapability>
  >,
  rawValue: DocumentValue,
  block: ElementNode,
  topIndex: number,
  context?: ProposedBlockContext
):
  | Readonly<{ block: ElementNode | null; ok: true }>
  | Readonly<{ ok: false }> => {
  const { children } = rawValue;

  if (topIndex < 0 || topIndex >= children.length) {
    return { ok: false };
  }

  let lo = topIndex;
  let hi = topIndex;
  const dirty = context?.dirtyTopLevelIndices;

  if (dirty) {
    while (lo > 0 && dirty.has(lo - 1)) lo -= 1;
    while (hi + 1 < children.length && dirty.has(hi + 1)) hi += 1;
  }

  const clusterSize = hi - lo + 1;

  if (clusterSize > MAX_LOCAL_PROJECTION_CLUSTER) {
    return { ok: false };
  }

  const localChildren: ElementNode[] = [];
  let prepended = false;

  if (hi + 1 >= children.length && lo > 0) {
    const before = children[lo - 1];

    if (before && isElementNode(before)) {
      localChildren.push(before);
      prepended = true;
    }
  }

  for (let index = lo; index <= hi; index += 1) {
    const entry = index === topIndex ? block : children[index];

    if (!entry || !isElementNode(entry)) return { ok: false };
    localChildren.push(entry);
  }

  if (!prepended && hi + 1 < children.length) {
    const after = children[hi + 1];

    if (after && isElementNode(after)) {
      localChildren.push(after);
    }
  }

  const localTargetIndex = topIndex - lo + (prepended ? 1 : 0);
  const localDoc = {
    children: localChildren,
    ...(rawValue.records ? { records: rawValue.records } : {}),
    ...(rawValue.roots ? { roots: rawValue.roots } : {}),
  };
  const projected = capability.projectBlocks(
    localDoc,
    'proposed',
    getCompiledEditorSchema(editor),
    'main',
    [[localTargetIndex]]
  );

  if (!projected.ok) {
    return { ok: false };
  }

  return {
    block:
      projected.blocks.length > 0 && isElementNode(projected.blocks[0])
        ? projected.blocks[0]
        : null,
    ok: true,
  };
};

const changeTouchesPath = (
  change: AuthoredChange,
  path: Path,
  root?: string
): boolean => {
  const normalizedTargetRoot = root && root !== 'main' ? root : undefined;
  const matchesPath = (candidate: Path | undefined, candRoot?: string) => {
    if (!candidate || candidate.length === 0) return false;
    const normCandRoot = candRoot && candRoot !== 'main' ? candRoot : undefined;
    if (normCandRoot !== normalizedTargetRoot) return false;
    return (
      pathEquals(candidate, path) ||
      pathIsAncestor(path, candidate) ||
      pathIsAncestor(candidate, path)
    );
  };
  const changeAny = change as unknown as {
    readonly path?: Path;
    readonly ranges?: readonly Range[];
    readonly root?: string;
    readonly targets?: ReadonlyArray<{
      readonly path?: Path;
      readonly root?: string;
    }>;
  };
  if (
    Array.isArray(changeAny.targets) &&
    changeAny.targets.length > 0 &&
    changeAny.targets.some((t) => matchesPath(t.path, t.root))
  ) {
    return true;
  }
  if (Array.isArray(changeAny.ranges) && changeAny.ranges.length > 0) {
    for (const r of changeAny.ranges) {
      const rRoot = selectionRoot(r);
      if (
        matchesPath(r.anchor.path, rRoot) ||
        matchesPath(r.focus.path, rRoot)
      ) {
        return true;
      }
      const [start, end] = rangeEdges(r);
      const normRangeRoot = rRoot && rRoot !== 'main' ? rRoot : undefined;
      if (
        normRangeRoot === normalizedTargetRoot &&
        path.length > 0 &&
        start.path.length > 0 &&
        end.path.length > 0 &&
        path[0] >= start.path[0] &&
        path[0] <= end.path[0]
      ) {
        return true;
      }
    }
  }
  if (matchesPath(changeAny.path, changeAny.root)) return true;
  return false;
};

export const listAuthoredChangesAtPath = (
  editor: Editor,
  path: Path,
  root?: string
): readonly AuthoredChange[] => {
  if (!hasPlugin(editor, 'authored')) return [];
  const all = authoredChanges(editor).items;
  const effectiveRoot = root ?? editor.state.root;
  return all.filter((change) => changeTouchesPath(change, path, effectiveRoot));
};

export const getProposedBlock = (
  editor: Editor,
  block: ElementNode,
  path: Path,
  root?: RootKey,
  context?: ProposedBlockContext
): ElementNode | null => {
  if (!hasPlugin(editor, 'authored')) return block;

  if (context && !isBlockPotentiallyDirty(block, path, context)) {
    return block;
  }

  if (
    !context &&
    listAuthoredChangesAtPath(editor, path, root).length === 0 &&
    !hasAuthoredMarksInSubtree(block)
  ) {
    return block;
  }

  const capability = getEditorAuthoredDocumentCapability(editor);

  if (!capability) return block;

  const rawValue = context
    ? (context.rawValue ??= valueGet(editor))
    : valueGet(editor);
  const targetRoot = root ?? 'main';

  if (targetRoot === 'main' && path.length === 1 && !rawValue.roots) {
    const localResult = tryProjectLocalMainBlock(
      editor,
      capability,
      rawValue,
      block,
      path[0],
      context
    );

    if (localResult.ok) {
      return localResult.block;
    }
  }

  const projected = capability.projectBlocks(
    rawValue,
    'proposed',
    getCompiledEditorSchema(editor),
    targetRoot,
    [path]
  );

  if (projected.ok) {
    return projected.blocks.length > 0 && isElementNode(projected.blocks[0])
      ? projected.blocks[0]
      : null;
  }

  return block;
};

export const serializeBlocksMarkdown = (
  editor: Editor,
  blocks: readonly ElementNode[]
): Readonly<{
  markdown: string;
  omittedTextMark?: string;
}> => {
  if (blocks.length === 0) return { markdown: '' };

  if (
    !editor.getPort(EditorMarkdownApiPort) &&
    !hasPlugin(editor, 'markdown')
  ) {
    return {
      markdown: blocks.map((block) => nodeText(block)).join('\n'),
    };
  }

  const hasAuthored = hasPlugin(editor, 'authored');
  const needsAuthoredProjection =
    hasAuthored && blocks.some((block) => hasAuthoredMarksInSubtree(block));
  let result: ReturnType<typeof serializeMarkdown>;
  try {
    result = serializeMarkdown(editor, {
      document: buildSerializeDocument(editor, blocks, {
        includeRecords: needsAuthoredProjection,
      }),
      lossPolicy: 'allow',
      ...(needsAuthoredProjection ? { projection: 'proposed' as const } : {}),
    });
  } catch {
    return {
      markdown: blocks.map((block) => nodeText(block)).join('\n'),
    };
  }

  if (!result.ok) {
    return {
      markdown: blocks.map((block) => nodeText(block)).join('\n'),
    };
  }

  let omittedTextMark: string | undefined;

  for (const diagnostic of result.diagnostics) {
    if (
      diagnostic.code === 'markdown-property-omitted' &&
      diagnostic.model?.property === diagnostic.key
    ) {
      omittedTextMark = diagnostic.key;
      break;
    }
  }

  return {
    markdown: result.data.trimEnd(),
    ...(omittedTextMark !== undefined ? { omittedTextMark } : {}),
  };
};

export const serializeBlockMarkdown = (
  editor: Editor,
  block: ElementNode
): Readonly<{
  markdown: string;
  omittedTextMark?: string;
}> => serializeBlocksMarkdown(editor, [block]);

export const isCodeBlockElement = (
  editor: Editor,
  node: ElementNode
): boolean => {
  if (node.type === PLUGINS.codeBlock) return true;

  const elementSchema = editor.state.schema.element(node.type);

  return elementSchema?.behavior?.contentMarks === false;
};

export { isLockRefusalRecord } from './aiDraftRuntime.internal';

export const findTextOccurrence = (
  text: string,
  needle: string,
  occurrence?: number
):
  | Readonly<{ end: number; ok: true; start: number }>
  | Readonly<{ ok: false; reason: string }> => {
  const positions: number[] = [];
  let cursor = 0;

  while (cursor <= text.length - needle.length) {
    const idx = text.indexOf(needle, cursor);

    if (idx === -1) break;
    positions.push(idx);
    cursor = idx + Math.max(1, needle.length);
  }

  if (positions.length === 0) {
    return {
      ok: false,
      reason: 'Target text was not found in the specified block.',
    };
  }

  if (occurrence === undefined) {
    if (positions.length > 1) {
      return {
        ok: false,
        reason: `Target text matched ${positions.length} times; specify occurrence (1-${positions.length}).`,
      };
    }

    const [start] = positions;

    if (start === undefined) {
      return {
        ok: false,
        reason: 'Target text was not found in the specified block.',
      };
    }

    return { end: start + needle.length, ok: true, start };
  }

  const start = positions[occurrence - 1];

  if (start === undefined) {
    return {
      ok: false,
      reason: `Occurrence ${occurrence} out of range (found ${positions.length}).`,
    };
  }

  return { end: start + needle.length, ok: true, start };
};

const isInsideVoidDescendant = (
  editor: Editor,
  rootNode: ElementNode,
  relativePath: Path
): boolean => {
  let current: ElementNode = rootNode;

  for (let depth = 0; depth < relativePath.length - 1; depth += 1) {
    const index = relativePath[depth];

    if (index === undefined) break;

    const child = current.children[index];

    if (!child || !isElementNode(child)) break;
    if (editor.state.schema.isVoid(child)) return true;

    current = child;
  }

  return false;
};

export const resolveOffsetToLeafPoint = (
  editor: Editor,
  node: ElementNode,
  blockPath: Path,
  charOffset: number,
  affinity: 'end' | 'start' = 'start'
): Readonly<{ offset: number; path: Path }> | null => {
  const texts = [...nodeTexts(node)].filter(
    ([, relativePath]) => !isInsideVoidDescendant(editor, node, relativePath)
  );
  let remaining = charOffset;

  for (let index = 0; index < texts.length; index += 1) {
    const entry = texts[index];

    if (!entry) continue;

    const [textNode, relativePath] = entry;
    const isLast = index === texts.length - 1;
    const matches =
      affinity === 'end'
        ? remaining <= textNode.text.length
        : remaining < textNode.text.length ||
          (isLast && remaining <= textNode.text.length);

    if (matches) {
      return {
        offset: Math.max(0, Math.min(remaining, textNode.text.length)),
        path: [...blockPath, ...relativePath],
      };
    }

    remaining -= textNode.text.length;
  }

  return null;
};

export const isTableCellElement = (
  editor: Editor,
  node: ElementNode
): boolean => {
  if (
    hasPlugin(editor, 'tableCell') &&
    node.type === pluginElementType(editor, 'tableCell')
  ) {
    return true;
  }

  return (
    node.type === PLUGINS.tableCell ||
    node.type === 'tableCell' ||
    node.type === 'td' ||
    node.type === 'th'
  );
};

export const isTableRowElement = (
  editor: Editor,
  node: ElementNode
): boolean => {
  if (
    hasPlugin(editor, 'tableRow') &&
    node.type === pluginElementType(editor, 'tableRow')
  ) {
    return true;
  }

  return (
    node.type === PLUGINS.tableRow ||
    node.type === 'tableRow' ||
    node.type === 'tr'
  );
};

export const isCodeLineElement = (
  editor: Editor,
  node: ElementNode,
  path: Path
): boolean => {
  if (node.type === 'code_line' || node.type === 'codeLine') return true;
  if (path.length <= 1) return false;

  const parent = nodesGet(editor, pathParent(path));

  return Boolean(
    parent && isElementNode(parent[0]) && isCodeBlockElement(editor, parent[0])
  );
};

const HEADING_TYPE_RE = /^h([1-6])$/i;

export const resolveHeadingLevel = (
  editor: Editor,
  node: ElementNode
): number | undefined => {
  const fromPlugin = getHeadingLevel(editor, node);

  if (fromPlugin !== undefined) return fromPlugin;

  const matched = HEADING_TYPE_RE.exec(node.type);

  if (matched?.[1]) return Number.parseInt(matched[1], 10);

  if (
    node.type === 'heading' &&
    typeof node.level === 'number' &&
    Number.isInteger(node.level) &&
    node.level >= 1 &&
    node.level <= 6
  ) {
    return node.level;
  }

  return undefined;
};

export const stripInsertedBlockMeta = (block: ElementNode): ElementNode => {
  const {
    id: _id,
    locked: _locked,
    ...rest
  } = block as ElementNode & {
    id?: unknown;
    locked?: unknown;
  };

  return rest;
};

export const stripReservedBlockProps = (
  raw: Readonly<Record<string, unknown>>
): Record<string, unknown> => {
  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(raw)) {
    if (RESERVED_STRUCTURED_BLOCK_KEYS.has(key)) continue;
    if (value === undefined) continue;
    result[key] = value;
  }

  return result;
};

const editorInstanceIds = new WeakMap<Editor, number>();
let nextEditorInstanceId = 1;

export const getEditorInstanceId = (editor: Editor): number => {
  let id = editorInstanceIds.get(editor);

  if (id === undefined) {
    id = nextEditorInstanceId;
    nextEditorInstanceId += 1;
    editorInstanceIds.set(editor, id);
  }

  return id;
};

export const AI_EDIT_TARGET_MISSING_REFUSAL = 'ai-edit-target-missing';
