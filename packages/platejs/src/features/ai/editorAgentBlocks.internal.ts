import { type AuthoredChange, AuthoredPlugin } from '../../authored';
import {
  type Descendant,
  type Editor,
  type ElementNode,
  ElementApi,
  NodeApi,
  type Path,
  PathApi,
  type PluginHandle,
  type Range,
  RangeApi,
  SelectionApi,
} from '../../core';
import { MarkdownPlugin } from '../../markdown';
import {
  AI_CORE_PLUGINS as PLUGINS,
  getCompiledEditorSchema,
  getEditorAuthoredDocumentCapability,
  getHeadingLevel,
  hasHiddenAuthoredChangeOccurrence,
  hashBlock,
  isLensPathPrunedContainer,
} from './aiDraftRuntime.internal';
import { buildSerializeDocument, isEditorLensView } from './aiPolicy.internal';
import { canonicalJson, hashString } from './editorAgentDispatcher.internal';
import type {
  CommentAttachment,
  CommentChangeMember,
  CommentsPluginApi,
  CommentThread,
  EditorBlockToolAdapter,
} from './editorAgentTypes.internal';
import {
  isPlainRecord,
  RESERVED_STRUCTURED_BLOCK_KEYS,
} from './editorToolSchema.internal';

type RootKey = string;

export const COMMENTS_PLUGIN_HANDLE = {
  key: 'comments',
} as unknown as PluginHandle<
  'comments',
  Record<string, unknown>,
  ElementNode,
  Record<string, never>,
  CommentsPluginApi
>;

const TABLE_CELL_PLUGIN_HANDLE = { key: 'tableCell' };
const TABLE_ROW_PLUGIN_HANDLE = { key: 'tableRow' };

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
    const projected = reader(node, { read: editor.read });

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
  let base: string;

  if (typeof node.id === 'string' && node.id.length > 0) {
    const readRevision = (
      editor.read.nodes as { readonly revision?: (id: string) => string | null }
    ).revision;
    const nativeRevision =
      typeof readRevision === 'function' ? readRevision(node.id) : null;

    base = nativeRevision ?? `node:${blockId}:${hashBlock(node)}`;
  } else {
    base = `node:${blockId}:${hashBlock(node)}`;
  }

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
  const activeRoot = editor.read.view.root() ?? 'main';
  const byId = editor.read.nodes.byId(blockId);

  if (
    byId &&
    ElementApi.isElement(byId.node) &&
    (byId.root ?? 'main') === activeRoot
  ) {
    return [byId.node, byId.path];
  }

  for (const [node, path] of editor.read.nodes.entries({
    at: [],
    match: ElementApi.isElement,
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

  if (ElementApi.isElement(node)) {
    for (const child of node.children) {
      if (hasAuthoredMarksInSubtree(child)) return true;
    }
  }

  return false;
};

export type ProposedBlockContext = {
  dirtyTopLevelIndices: ReadonlySet<number> | null;
  rawValue?: ReturnType<Editor['read']['value']>;
};

export const createProposedBlockContext = (
  editor: Editor,
  root?: RootKey
): ProposedBlockContext => {
  if (!editor.plugin(AuthoredPlugin).installed) {
    return { dirtyTopLevelIndices: null };
  }

  const authored = editor.plugin(AuthoredPlugin);
  const firstPage = authored.read.changes({ limit: 200 });

  if (firstPage.items.length === 0) {
    return { dirtyTopLevelIndices: null };
  }

  const targetRoot = root ?? 'main';
  const dirty = new Set<number>();
  const collectPage = (items: readonly AuthoredChange[]) => {
    for (const change of items) {
      for (const range of change.ranges) {
        const rangeRoot = SelectionApi.root(range) ?? 'main';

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
    const page = authored.read.changes({ cursor, limit: 200 });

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
  rawValue: ReturnType<Editor['read']['value']>,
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

    if (before && ElementApi.isElement(before)) {
      localChildren.push(before);
      prepended = true;
    }
  }

  for (let index = lo; index <= hi; index += 1) {
    const entry = index === topIndex ? block : children[index];

    if (!entry || !ElementApi.isElement(entry)) return { ok: false };
    localChildren.push(entry);
  }

  if (!prepended && hi + 1 < children.length) {
    const after = children[hi + 1];

    if (after && ElementApi.isElement(after)) {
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
      projected.blocks.length > 0 && ElementApi.isElement(projected.blocks[0])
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
      PathApi.equals(candidate, path) ||
      PathApi.isAncestor(path, candidate) ||
      PathApi.isAncestor(candidate, path)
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
      const rRoot = SelectionApi.root(r);
      if (
        matchesPath(r.anchor.path, rRoot) ||
        matchesPath(r.focus.path, rRoot)
      ) {
        return true;
      }
      const [start, end] = RangeApi.edges(r);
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
  const authored = editor.plugin(AuthoredPlugin);
  if (!authored.installed) return [];
  const all = authored.read.changes().items;
  const effectiveRoot = root ?? editor.read.view.root();
  return all.filter((change) => changeTouchesPath(change, path, effectiveRoot));
};

export const getProposedBlock = (
  editor: Editor,
  block: ElementNode,
  path: Path,
  root?: RootKey,
  context?: ProposedBlockContext
): ElementNode | null => {
  if (!editor.plugin(AuthoredPlugin).installed) return block;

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
    ? (context.rawValue ??= editor.read.value())
    : editor.read.value();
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
    return projected.blocks.length > 0 &&
      ElementApi.isElement(projected.blocks[0])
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

  const markdownPlugin = editor.plugin(MarkdownPlugin);

  if (!markdownPlugin.installed) {
    return {
      markdown: blocks.map((block) => NodeApi.string(block)).join('\n'),
    };
  }

  const hasAuthored = editor.plugin(AuthoredPlugin).installed;
  const needsAuthoredProjection =
    hasAuthored && blocks.some((block) => hasAuthoredMarksInSubtree(block));
  let result: ReturnType<typeof markdownPlugin.api.serialize>;
  try {
    result = markdownPlugin.api.serialize({
      document: buildSerializeDocument(editor, blocks, {
        includeRecords: needsAuthoredProjection,
      }),
      lossPolicy: 'allow',
      ...(needsAuthoredProjection ? { projection: 'proposed' as const } : {}),
    });
  } catch {
    return {
      markdown: blocks.map((block) => NodeApi.string(block)).join('\n'),
    };
  }

  if (!result.ok) {
    return {
      markdown: blocks.map((block) => NodeApi.string(block)).join('\n'),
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

  const elementSchema = editor.read.schema.element(node.type);

  return elementSchema?.behavior?.contentMarks === false;
};

export const isLockRefusalRecord = (record: unknown): boolean => {
  if (!record || typeof record !== 'object') return false;

  const { reason } = record as { reason?: unknown };

  return reason === 'block-locked' || reason === 'node-write-veto';
};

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

    if (!child || !ElementApi.isElement(child)) break;
    if (editor.read.schema.isVoid(child)) return true;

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
  const texts = [...NodeApi.texts(node)].filter(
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

export const summarizeAuthoredChange = (
  editor: Editor,
  change: AuthoredChange
): string => {
  const readApi = editor.plugin(AuthoredPlugin).read as unknown as {
    readonly details?: (id: string) => {
      readonly parts: ReadonlyArray<Record<string, any>>;
    } | null;
  };
  const details =
    typeof readApi.details === 'function' ? readApi.details(change.id) : null;

  if (!details || details.parts.length === 0) {
    const changeAny = change as unknown as Record<string, unknown>;
    const candidatePaths: Array<{
      readonly path: Path;
      readonly root?: string;
    }> = [];
    const targets =
      (changeAny.targets as
        | ReadonlyArray<{ readonly path?: Path; readonly root?: string }>
        | undefined) ?? [];
    for (const target of targets) {
      if (Array.isArray(target.path)) {
        candidatePaths.push({ path: target.path, root: target.root });
      }
    }
    if (Array.isArray(changeAny.path)) {
      candidatePaths.push({
        path: changeAny.path as Path,
        root: typeof changeAny.root === 'string' ? changeAny.root : undefined,
      });
    }
    for (const range of change.ranges) {
      const rRoot = SelectionApi.root(range);
      let p = range.anchor.path;
      while (p.length > 0) {
        candidatePaths.push({ path: p, root: rRoot });
        p = p.slice(0, -1);
      }
    }
    for (const candidate of candidatePaths) {
      const root =
        candidate.root && candidate.root !== 'main'
          ? candidate.root
          : undefined;
      const node = editor.read.node(candidate.path, root);
      if (node && ElementApi.isElement(node)) {
        const rawAuth = (node as { readonly authored?: unknown }).authored;
        const ownsMark =
          Array.isArray(rawAuth) &&
          rawAuth.some(
            (m) =>
              typeof m === 'object' &&
              m !== null &&
              ((m as { readonly change?: unknown }).change === change.id ||
                (m as { readonly id?: unknown }).id === change.id)
          );
        if (
          (node.type === 'tableRow' || node.type === 'tr') &&
          (ownsMark || candidatePaths.length === 1)
        ) {
          const action = change.kind === 'delete' ? 'delete' : 'insert';
          return `${action} row`;
        }
        if ((node.type === 'table' || node.type === 'tableCell') && ownsMark) {
          const action = change.kind === 'delete' ? 'delete' : 'insert';
          return `${action} ${node.type === 'table' ? 'table' : 'cell'}`;
        }
      }
    }
    const text =
      typeof changeAny.text === 'string' ? changeAny.text.trim() : '';
    if (text) {
      const action =
        change.kind === 'insert'
          ? `insert "${text}"`
          : change.kind === 'delete'
            ? `delete "${text}"`
            : `${change.kind} "${text}"`;
      return action.length <= 200 ? action : `${action.slice(0, 197)}...`;
    }
    return `${change.kind} suggestion`;
  }

  const fragments: string[] = [];

  for (const part of details.parts) {
    if (part.kind === 'content') {
      const beforeText = part.before
        ? part.before.content
            .map((n: Descendant) => NodeApi.string(n))
            .join(' ')
        : '';
      const afterText = part.after
        ? part.after.content.map((n: Descendant) => NodeApi.string(n)).join(' ')
        : '';

      if (part.action === 'replace') {
        fragments.push(`replace "${beforeText}" with "${afterText}"`);
      } else if (part.action === 'insert') {
        fragments.push(`insert "${afterText}"`);
      } else {
        fragments.push(`delete "${beforeText}"`);
      }
    } else if (part.kind === 'properties') {
      fragments.push(`format ${part.nodeKind}`);
    } else if (part.kind === 'enclosure') {
      fragments.push(`${part.action} ${part.type}`);
    } else if (part.kind === 'move') {
      const movedText = (part.content?.content ?? [])
        .map((n: Descendant) => NodeApi.string(n))
        .join(' ')
        .trim();

      fragments.push(
        movedText ? `move ${part.unit} "${movedText}"` : `move ${part.unit}`
      );
    } else if (part.kind === 'grid') {
      const noun = part.unit === 'grid' ? part.type || 'grid' : part.unit;

      fragments.push(
        `${part.action} ${part.count === 1 ? noun : `${part.count} ${noun}s`}`
      );
    } else {
      fragments.push(part.action);
    }
  }

  const combined = fragments.join('; ').trim();

  if (!combined) return `${change.kind} suggestion`;

  return combined.length <= 200 ? combined : `${combined.slice(0, 197)}...`;
};

export const isChangeVisible = (
  change: AuthoredChange,
  root?: RootKey,
  editor?: Editor
): boolean => {
  const targetRoot = root ?? 'main';

  for (const range of change.ranges) {
    const rangeRoot = SelectionApi.root(range) ?? 'main';

    if (rangeRoot !== targetRoot) return false;
  }

  if (editor && isEditorLensView(editor)) {
    const normalizedRoot = targetRoot !== 'main' ? targetRoot : undefined;
    if (hasHiddenAuthoredChangeOccurrence(editor, change.id, normalizedRoot)) {
      return false;
    }
    const changeAny = change as unknown as {
      readonly path?: Path;
      readonly targets?: ReadonlyArray<{
        readonly path?: Path;
        readonly root?: string;
      }>;
    };
    const checkTargetPath = (path: Path): boolean => {
      const node = editor.read.node(path, normalizedRoot);
      if (!node) return false;
      if (
        ElementApi.isElement(node) &&
        isLensPathPrunedContainer(editor, path, normalizedRoot)
      ) {
        return false;
      }
      return true;
    };
    if (Array.isArray(changeAny.targets) && changeAny.targets.length > 0) {
      for (const target of changeAny.targets) {
        if (target.path && !checkTargetPath(target.path)) return false;
      }
    } else if (
      Array.isArray(changeAny.path) &&
      changeAny.path.length > 0 &&
      !checkTargetPath(changeAny.path)
    ) {
      return false;
    }
    for (const range of change.ranges) {
      const [start, end] = RangeApi.edges(range);
      if (
        !editor.read.node(start.path, normalizedRoot) ||
        !editor.read.node(end.path, normalizedRoot)
      ) {
        return false;
      }
    }
  }

  return true;
};

export const isTableCellElement = (
  editor: Editor,
  node: ElementNode
): boolean => {
  const cellPlugin = editor.plugin(TABLE_CELL_PLUGIN_HANDLE);

  if (cellPlugin.installed && node.type === cellPlugin.schema.type) return true;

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
  const rowPlugin = editor.plugin(TABLE_ROW_PLUGIN_HANDLE);

  if (rowPlugin.installed && node.type === rowPlugin.schema.type) return true;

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

  const parent = editor.read.nodes.get(PathApi.parent(path));

  return Boolean(
    parent &&
    ElementApi.isElement(parent[0]) &&
    isCodeBlockElement(editor, parent[0])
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

export const serializeCommentMessageBody = (
  body: readonly Descendant[]
): string => body.map((node) => NodeApi.string(node)).join('\n');

export const resolveChangeGroup = (
  editor: Editor,
  changeId: string
): Readonly<{
  changes: readonly AuthoredChange[];
  groupId: string;
  members: readonly CommentChangeMember[];
}> | null => {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return null;

  const direct = authored.read.change(changeId);
  const groupId = authored.read.groupOf(changeId)?.id ?? changeId;
  const rawMembers = authored.read.groupMembers(groupId);
  const changes: AuthoredChange[] = [];
  const members: CommentChangeMember[] = [];
  const seen = new Set<string>();

  if (rawMembers) {
    for (const member of rawMembers) {
      if (seen.has(member.id)) continue;
      seen.add(member.id);
      members.push(
        Object.freeze({
          id: member.id,
          ...(member.incarnations
            ? { incarnations: Object.freeze([...member.incarnations]) }
            : {}),
        })
      );

      const resolved = authored.read.change(member.id);

      if (resolved) changes.push(resolved);
    }
  } else if (direct) {
    changes.push(direct);
    members.push(
      Object.freeze({
        id: direct.id,
        ...(direct.incarnations
          ? { incarnations: Object.freeze([...direct.incarnations]) }
          : {}),
      })
    );
  }

  if (changes.length === 0) return null;

  return Object.freeze({
    changes: Object.freeze(changes),
    groupId,
    members: Object.freeze(members),
  });
};

export const inspectCommentThreadVisibility = (
  editor: Editor,
  thread: CommentThread,
  attachment: CommentAttachment | null | undefined,
  hasLens: boolean,
  pinnedRoot?: RootKey
):
  | Readonly<{
      changeId?: string;
      elementId?: string;
      quote?: string;
      visible: true;
    }>
  | Readonly<{ visible: false }> => {
  if (!attachment) return { visible: false };

  let changeId: string | undefined;
  let elementId: string | undefined;
  let quote: string | undefined;

  if (attachment.type === 'range') {
    if (attachment.status !== 'attached') {
      const valueRoots = editor.read.value().roots;
      const hasNamedRoots = Boolean(
        valueRoots && Object.keys(valueRoots).length > 0
      );

      if (
        hasLens ||
        hasNamedRoots ||
        (pinnedRoot !== undefined && pinnedRoot !== 'main')
      ) {
        return { visible: false };
      }
    } else {
      const attachmentRoot = SelectionApi.root(attachment.range) ?? 'main';

      if (attachmentRoot !== (pinnedRoot ?? 'main')) {
        return { visible: false };
      }

      if (hasLens) {
        const normalizedRoot =
          attachmentRoot !== 'main' ? attachmentRoot : undefined;
        const [start, end] = RangeApi.edges(attachment.range);
        const startNode = editor.read.node(start.path, normalizedRoot);
        const endNode = editor.read.node(end.path, normalizedRoot);
        if (!startNode || !endNode) {
          return { visible: false };
        }
        const visibleText = editor.read.text.string(attachment.range);
        const attQuote = attachment.quote || '';
        if (attQuote && visibleText !== attQuote) {
          return { visible: false };
        }
        const rawExcerpt = thread.excerpt || '';
        const blockPath = start.path.slice(0, 1);
        if (
          rawExcerpt &&
          blockPath.length > 0 &&
          isLensPathPrunedContainer(editor, blockPath, normalizedRoot) &&
          visibleText !== rawExcerpt
        ) {
          return { visible: false };
        }
      }

      if (attachment.elementId) {
        ({ elementId } = attachment);
      }

      quote = hasLens
        ? editor.read.text.string(attachment.range) || undefined
        : attachment.quote || thread.excerpt || undefined;
    }
  } else if (attachment.type === 'change') {
    const authored = editor.plugin(AuthoredPlugin);

    if (!authored.installed) {
      return { visible: false };
    }

    const memberIds = new Set<string>();
    const group = resolveChangeGroup(editor, attachment.id);

    if (group) {
      for (const member of group.changes) {
        memberIds.add(member.id);
      }
    }
    if (attachment.members) {
      for (const member of attachment.members) {
        memberIds.add(member.id);
      }
    }

    const resolvedChanges: AuthoredChange[] = [];

    for (const id of memberIds) {
      const resolved = authored.read.change(id);

      if (resolved) resolvedChanges.push(resolved);
    }

    if (resolvedChanges.length === 0) {
      const valueRoots = editor.read.value().roots;
      const hasNamedRoots = Boolean(
        valueRoots && Object.keys(valueRoots).length > 0
      );

      if (
        hasLens ||
        hasNamedRoots ||
        (pinnedRoot !== undefined && pinnedRoot !== 'main')
      ) {
        return { visible: false };
      }
    } else if (
      !resolvedChanges.every((change) =>
        isChangeVisible(change, pinnedRoot, editor)
      )
    ) {
      return { visible: false };
    }

    changeId = attachment.id;
    quote = hasLens ? undefined : thread.excerpt || undefined;
  }

  return Object.freeze({
    ...(changeId !== undefined ? { changeId } : {}),
    ...(elementId !== undefined ? { elementId } : {}),
    ...(quote !== undefined ? { quote } : {}),
    visible: true,
  });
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

export const isRangeTouchingPath = (
  range: Range,
  path: Path,
  pinnedRoot?: RootKey
): boolean => {
  if ((SelectionApi.root(range) ?? 'main') !== (pinnedRoot ?? 'main')) {
    return false;
  }

  return (
    RangeApi.includes(range, path) ||
    PathApi.isAncestor(path, range.anchor.path) ||
    PathApi.isAncestor(path, range.focus.path)
  );
};

export const doesCommentTouchPath = (
  attachment: CommentAttachment | null | undefined,
  path: Path,
  pinnedRoot?: RootKey
): boolean => {
  if (!attachment) return false;
  if (attachment.type === 'range') {
    return (
      attachment.status === 'attached' &&
      isRangeTouchingPath(attachment.range, path, pinnedRoot)
    );
  }

  return attachment.ranges.some((range) =>
    isRangeTouchingPath(range, path, pinnedRoot)
  );
};
