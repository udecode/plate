import {
  type AuthoredChange,
  authoredChanges,
  projectAuthoredDocument,
} from '../../authored';
import {
  blocksIn,
  byId,
  type DocumentJSON,
  type Editor,
  elementOf,
  type ElementNode,
  hasPlugin,
  isElementNode,
  type NodeKey,
  pluginElementType,
} from '../../core';
import { branchKeyAlias } from '../../core/branch';
import { selectionRoot } from '../../core/tree-selection';
import { canonicalJson } from '../../internal/engine-kit';
import { serializeMarkdown } from '../../markdown';
import {
  AI_CORE_PLUGINS as PLUGINS,
  cachedLensView,
  getHeadingLevel,
  hashBlock,
} from './aiDraftRuntime.internal';
import {
  type AIVisibilityLens,
  buildSerializeDocument,
  getEditorEffectiveLens,
} from './aiPolicy.internal';
import {
  blockAtPath,
  blocksByMatch,
  collectTextLeavesWithPositions,
  type IndexPath as Path,
  nodeAtDocPath,
  normalizeRoot,
  pathEquals,
  pathIsAncestor,
  pathOfBlock,
  pathParent,
  plainTextOfNode,
  readRootChildrenFromDoc,
} from './aiTree.internal';
import { hashString } from './editorAgentDispatcher.internal';
import type { EditorBlockToolAdapter } from './editorAgentTypes.internal';
import {
  isPlainRecord,
  RESERVED_STRUCTURED_BLOCK_KEYS,
} from './editorToolSchema.internal';

export {
  isChangeVisible,
  isRangeTouchingPath,
  resolveChangeGroup,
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

const stableNodeKey = (key: string): string => {
  const sep = key.indexOf('\0');
  return sep > 0 ? key.slice(sep) : key;
};

export const resolveBlockId = (
  editor: Editor,
  node: ElementNode,
  path?: Path,
  root?: string
): string => {
  if (typeof node.id === 'string' && node.id.length > 0) return node.id;
  if (path) {
    const blk = blockAtPath(editor, path, root);
    if (blk) return stableNodeKey(blk.key);
  }
  return '';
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
  blockId: string,
  root?: string,
  lens?: AIVisibilityLens
): readonly [ElementNode, Path] | null => {
  const normalizedRoot = normalizeRoot(root);
  const key = byId(editor, blockId, normalizedRoot);
  let blk = key ? elementOf(editor, key) : null;
  if (!blk) {
    const aliased = branchKeyAlias(editor, blockId);
    if (aliased) {
      const mapped = elementOf(editor, aliased);
      if (mapped && normalizeRoot(mapped.root) === normalizedRoot) {
        blk = mapped;
      }
    }
  }
  if (!blk) {
    const direct = elementOf(editor, blockId as NodeKey);
    if (direct && normalizeRoot(direct.root) === normalizedRoot) {
      blk = direct;
    }
  }
  if (!blk) {
    const targetStable = stableNodeKey(blockId);
    const matchKeySuffix = targetStable.startsWith('\0');
    blk =
      blocksByMatch(
        editor,
        (node, b) =>
          node.id === blockId ||
          b.key === blockId ||
          (matchKeySuffix && stableNodeKey(b.key) === targetStable),
        normalizedRoot
      ).at(0) ?? null;
  }
  if (!blk) return null;

  const path = pathOfBlock(editor, blk);
  if (path.length === 0) return null;

  const effectiveLens = getEditorEffectiveLens(editor, lens);
  if (effectiveLens) {
    const { doc: projectedDoc, visibleById } = cachedLensView(
      editor,
      effectiveLens,
      normalizedRoot
    );
    const visible = visibleById.get(blockId) ?? null;
    if (!visible) {
      // Check if block has no id (key-addressed) and still survived projection by path
      const atPath = nodeAtDocPath(projectedDoc, path, normalizedRoot);
      if (
        !atPath ||
        !isElementNode(atPath) ||
        (typeof blk.node.id === 'string' && blk.node.id.length > 0)
      ) {
        return null;
      }
      return [atPath, path];
    }
    return [visible, path];
  }

  return [blk.node, path];
};

export type ProposedBlockContext = {
  dirtyTopLevelIndices: ReadonlySet<number> | null;
  projectedDoc?: DocumentJSON;
};

export const createProposedBlockContext = (
  editor: Editor,
  root?: RootKey
): ProposedBlockContext => {
  if (!hasPlugin(editor, 'authored')) {
    return { dirtyTopLevelIndices: null };
  }

  const changes = authoredChanges(editor, { state: 'pending' });
  if (changes.length === 0) {
    return { dirtyTopLevelIndices: null };
  }

  const normalizedRoot = normalizeRoot(root);
  const dirty = new Set<number>();

  for (const change of changes) {
    for (const part of change.parts) {
      if (normalizeRoot(selectionRoot(part.base)) !== normalizedRoot) continue;
      const touched = part.node
        ? [elementOf(editor, part.node)].filter(
            (b): b is NonNullable<typeof b> => b !== null
          )
        : blocksIn(editor, part.base);
      for (const blk of touched) {
        const p = pathOfBlock(editor, blk);
        if (p[0] !== undefined) dirty.add(p[0]);
      }
    }
  }

  return {
    dirtyTopLevelIndices: dirty,
    projectedDoc: projectAuthoredDocument(editor, 'accepted'),
  };
};

export const isBlockPotentiallyDirty = (
  _block: ElementNode,
  path: Path,
  context: ProposedBlockContext
): boolean => {
  if (context.dirtyTopLevelIndices === null) return false;
  return path.length > 0 && context.dirtyTopLevelIndices.has(path[0]);
};

export const listAuthoredChangesAtPath = (
  editor: Editor,
  path: Path,
  root?: string
): readonly AuthoredChange[] => {
  if (!hasPlugin(editor, 'authored')) return [];
  const normalizedRoot = normalizeRoot(root);
  const changes = authoredChanges(editor, { state: 'pending' });
  if (changes.length === 0) return [];

  return changes.filter((change) =>
    change.parts.some((part) => {
      if (normalizeRoot(selectionRoot(part.base)) !== normalizedRoot) {
        return false;
      }
      const touched = part.node
        ? [elementOf(editor, part.node)].filter(
            (b): b is NonNullable<typeof b> => b !== null
          )
        : blocksIn(editor, part.base);
      return touched.some((blk) => {
        const blkPath = pathOfBlock(editor, blk);
        return (
          pathEquals(blkPath, path) ||
          pathIsAncestor(path, blkPath) ||
          pathIsAncestor(blkPath, path)
        );
      });
    })
  );
};

export const getProposedBlock = (
  editor: Editor,
  block: ElementNode,
  path: Path,
  root?: RootKey,
  context?: ProposedBlockContext,
  lens?: AIVisibilityLens
): ElementNode | null => {
  if (!hasPlugin(editor, 'authored')) return block;

  if (context && !isBlockPotentiallyDirty(block, path, context)) {
    return block;
  }

  if (!context && listAuthoredChangesAtPath(editor, path, root).length === 0) {
    return block;
  }

  const normalizedRoot = normalizeRoot(root);
  const projectedDoc =
    context?.projectedDoc ?? projectAuthoredDocument(editor, 'accepted');
  const effectiveLens = getEditorEffectiveLens(editor, lens);
  const doc = effectiveLens
    ? effectiveLens.projectValue(projectedDoc)
    : projectedDoc;

  if (typeof block.id === 'string' && block.id.length > 0) {
    const children = readRootChildrenFromDoc(doc, normalizedRoot);
    const findById = (
      nodes: ReadonlyArray<import('../../core').NodeJSON>
    ): ElementNode | null => {
      for (const n of nodes) {
        if (!isElementNode(n)) continue;
        if (n.id === block.id) return n;
        const nested = findById(n.children);
        if (nested) return nested;
      }
      return null;
    };
    return findById(children);
  }

  const candidate = nodeAtDocPath(doc, path, normalizedRoot);
  return candidate && isElementNode(candidate) ? candidate : null;
};

export const serializeBlocksMarkdown = (
  editor: Editor,
  blocks: readonly ElementNode[],
  lens?: AIVisibilityLens,
  root?: string
): Readonly<{
  markdown: string;
  omittedTextMark?: string;
}> => {
  if (blocks.length === 0) return { markdown: '' };

  if (!hasPlugin(editor, 'markdown')) {
    return {
      markdown: blocks.map((block) => plainTextOfNode(block)).join('\n'),
    };
  }

  let result: ReturnType<typeof serializeMarkdown>;
  try {
    result = serializeMarkdown(editor, {
      document: buildSerializeDocument(editor, blocks, {
        includeRecords: false,
        lens,
        root,
      }),
      lossPolicy: 'allow',
    });
  } catch {
    return {
      markdown: blocks.map((block) => plainTextOfNode(block)).join('\n'),
    };
  }

  if (!result.ok) {
    return {
      markdown: blocks.map((block) => plainTextOfNode(block)).join('\n'),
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
  block: ElementNode,
  lens?: AIVisibilityLens,
  root?: string
): Readonly<{
  markdown: string;
  omittedTextMark?: string;
}> => serializeBlocksMarkdown(editor, [block], lens, root);

export const isCodeBlockElement = (
  editor: Editor,
  node: ElementNode
): boolean => {
  if (node.type === PLUGINS.codeBlock) return true;
  const spec = editor.state.schema.nodes[node.type];
  return spec?.allowMarks !== undefined && spec.allowMarks.length === 0;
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

export const resolveOffsetToDocPos = (
  editor: Editor,
  blockKey: NodeKey,
  charOffset: number
): number | null => {
  const blk = elementOf(editor, blockKey);
  if (!blk) return null;
  const leaves = collectTextLeavesWithPositions(editor.state, blk);
  if (leaves.length === 0) return blk.start;
  const last = leaves.at(-1);
  if (!last) return blk.start;
  const clamped = Math.max(0, Math.min(charOffset, last.end));
  for (const leaf of leaves) {
    if (clamped >= leaf.start && clamped <= leaf.end) {
      return leaf.pos + (clamped - leaf.start);
    }
  }
  return last.pos + (last.end - last.start);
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
  path: Path,
  root?: string
): boolean => {
  if (node.type === 'code_line' || node.type === 'codeLine') return true;
  if (path.length <= 1) return false;

  const parent = blockAtPath(editor, pathParent(path), root);

  return Boolean(parent && isCodeBlockElement(editor, parent.node));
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
