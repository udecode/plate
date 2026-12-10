import { readAuthoredView } from '../../core/authored-runtime';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import { HISTORY_FOREIGN_WRITER_TAG } from '../../core/update-policy';
import { isProposeOnlyView } from '../../editor-runtime-view';
import type {
  Editor,
  EditorDocumentValue,
  Value,
} from '../../interfaces/editor';
import { type Element, ElementApi } from '../../interfaces/element';
import type { Descendant } from '../../interfaces/node';
import { SelectionApi } from '../../interfaces/selection';
import type { DocId, DocUrl, ParsedDocUrl, Workspace } from '../types';
import { formatDocUrl, parseDocUrl } from '../url';
import {
  type AttachTransclusionPortalInput,
  cloneValue,
  DEFAULT_CYCLE_TRAVERSAL_BUDGET,
  type DetachTransclusionPortalOptions,
  emptyParagraph,
  isPlainObject,
  isValidTransclusionId,
  isValidTransclusionRole,
  parseTransclusionRootKey,
  readRoot,
  readTransclusionIdFromNode,
  type ResolvedNodeConfig,
  resolveNodeConfig,
  toTransclusionRootKey,
  type TransclusionLocation,
  type TransclusionRole,
  type TransclusionScope,
} from './transclusion-types';

/**
 * Returns true when `editor` is permitted to perform direct structural
 * transclusion mutations (not read-only, not propose-only, not actively
 * proposing authored suggestions, and allowed by optional `canMutate`).
 */
export function isTransclusionEditorMutable(
  editor: Editor,
  canMutate?: (editor: Editor) => boolean
): boolean {
  if (editor.read.view.isReadOnly()) return false;
  if (isProposeOnlyView(editor)) return false;
  const authored = readAuthoredView(editor);

  if (authored && authored.intent === 'propose') return false;
  if (canMutate && !canMutate(editor)) return false;

  return true;
}

/**
 * Attaches a shared-subtree transclusion portal in one undoable transaction
 * using `tx.roots.create` (when absent) + `tx.nodes.insert`, keeping the
 * canonical root key intact across shared rooms.
 */
export function attachTransclusionPortal(
  editor: Editor,
  input: AttachTransclusionPortalInput
): boolean {
  if (!isValidTransclusionId(input.id)) return false;
  if (!isTransclusionEditorMutable(editor, input.canMutate)) return false;

  const cfg = resolveNodeConfig(input.config);
  const rootKey = toTransclusionRootKey(input.id, cfg);

  // Refuse inserting a portal pointing at the root the active selection already resides in.
  if (!input.at) {
    const selection = editor.read.selection();
    const activeRoot = selection ? SelectionApi.root(selection) : undefined;

    if (activeRoot === rootKey) return false;
  }

  const existingRoots = new Set(editor.read.roots().map((r) => r.root));
  const content =
    input.content && input.content.length > 0
      ? (cloneValue([...input.content]) as Value)
      : (emptyParagraph(cfg.paragraphType) as Value);

  const validDocUrl =
    input.docUrl !== undefined && parseDocUrl(input.docUrl) !== null
      ? input.docUrl
      : undefined;

  editor.update((tx) => {
    if (!existingRoots.has(rootKey)) {
      tx.roots.create(rootKey, content);
    }
    const element: Record<string, unknown> = {
      childRoots: { [cfg.rootSlot]: rootKey },
      children: [{ text: '' }],
      ...(validDocUrl !== undefined ? { docUrl: validDocUrl } : {}),
      ...(input.sourceTitle ? { sourceTitle: input.sourceTitle } : {}),
      ...(input.transclusionRole
        ? { transclusionRole: input.transclusionRole }
        : {}),
      ...(input.transclusionScope
        ? { transclusionScope: input.transclusionScope }
        : {}),
      type: cfg.elementType,
    };

    if (input.at) {
      tx.nodes.insert(element as Descendant, { at: [...input.at] });
    } else {
      tx.nodes.insert(element as Descendant);
    }
  });

  return true;
}

const getNodeAtPath = (
  nodes: readonly Descendant[],
  path: readonly number[]
): Descendant | null => {
  let current: readonly Descendant[] = nodes;

  for (let i = 0; i < path.length; i += 1) {
    const index = path[i];

    if (index === undefined || index < 0 || index >= current.length) {
      return null;
    }
    const node = current[index];

    if (!node) return null;
    if (i === path.length - 1) return node;
    if (!ElementApi.isElement(node)) return null;
    current = node.children;
  }

  return null;
};

export const replaceNodeAtPathInTree = (
  nodes: readonly Descendant[],
  path: readonly number[],
  replacements: readonly Descendant[]
): Descendant[] | null => {
  if (path.length === 0) return null;
  const index = path[0];

  if (index === undefined || index < 0 || index >= nodes.length) return null;

  if (path.length === 1) {
    return [
      ...nodes.slice(0, index),
      ...replacements,
      ...nodes.slice(index + 1),
    ];
  }

  const target = nodes[index];

  if (!target || !ElementApi.isElement(target)) return null;
  const updatedChildren = replaceNodeAtPathInTree(
    target.children,
    path.slice(1),
    replacements
  );

  if (!updatedChildren) return null;

  return [
    ...nodes.slice(0, index),
    { ...target, children: updatedChildren },
    ...nodes.slice(index + 1),
  ];
};

const normalizeLocation = (
  location: TransclusionLocation
): Readonly<{ path: readonly number[]; root?: string }> =>
  Array.isArray(location)
    ? { path: location }
    : (location as Readonly<{ path: readonly number[]; root?: string }>);

/**
 * Unwraps a single transclusion portal (in either the primary document or a
 * named root) into independent local copies of its body blocks in one undoable
 * transaction.
 */
export function detachTransclusionPortal(
  editor: Editor,
  location: TransclusionLocation,
  options?: DetachTransclusionPortalOptions
): boolean {
  if (!isTransclusionEditorMutable(editor, options?.canMutate)) return false;

  const cfg = resolveNodeConfig(options?.config);
  const paragraphType = options?.paragraphType ?? cfg.paragraphType;
  const { path, root } = normalizeLocation(location);

  if (path.length === 0) return false;

  const value = editor.read.value();
  const namedRootNodes =
    root !== undefined ? readRoot(value.roots, root) : undefined;
  const targetNode =
    root !== undefined
      ? namedRootNodes
        ? getNodeAtPath(namedRootNodes, path)
        : null
      : (editor.read.nodes.get(path)?.[0] ?? null);

  if (!targetNode || !ElementApi.isElement(targetNode)) return false;

  const id = readTransclusionIdFromNode(targetNode, cfg);

  if (id === null) return false;

  const rootKey = toTransclusionRootKey(id, cfg);
  const bodyNodes = readRoot(value.roots, rootKey);
  const rawBody: Descendant[] =
    bodyNodes && bodyNodes.length > 0
      ? cloneValue([...bodyNodes])
      : emptyParagraph(paragraphType);

  const finalBlocks: Descendant[] = options?.transformBody
    ? [...options.transformBody(rawBody)]
    : rawBody.map((node) => {
        if (isPlainObject(node) && 'id' in node) {
          const { id: _dropId, ...rest } = node;

          return rest;
        }

        return node;
      });

  const resolvedBlocks =
    finalBlocks.length > 0 ? finalBlocks : emptyParagraph(paragraphType);

  const updatePolicy = options?.skipHistory
    ? {
        origin: 'workspace-transclusion',
        tags: ['history-skip', HISTORY_FOREIGN_WRITER_TAG] as const,
      }
    : {};

  if (root !== undefined) {
    if (!namedRootNodes) return false;
    const replacedRoot = replaceNodeAtPathInTree(
      namedRootNodes,
      path,
      resolvedBlocks
    );

    if (!replacedRoot) return false;
    editor.update(updatePolicy, (tx) => {
      tx.roots.replace(root, replacedRoot as Value);
    });

    return true;
  }

  editor.update(updatePolicy, (tx) => {
    tx.nodes.remove({ at: [...path] });
    tx.nodes.insert(resolvedBlocks, { at: [...path] });
  });

  return true;
}

type PortalOccurrence = Readonly<{
  docUrl?: DocUrl;
  id: string;
  parsedDocUrl: ParsedDocUrl | null;
  path: readonly number[];
  role?: TransclusionRole;
  root?: string;
}>;

type BlockOccurrence = Readonly<{
  blockId: string;
  node: Element;
  path: readonly number[];
  root?: string;
}>;

const collectPortalOccurrencesInNodes = (
  nodes: readonly Descendant[],
  cfg: ResolvedNodeConfig,
  root: string | undefined,
  parentPath: readonly number[],
  out: PortalOccurrence[]
): void => {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];

    if (!ElementApi.isElement(node)) continue;
    const path = [...parentPath, i];
    const record = node as Record<string, unknown>;
    const id = readTransclusionIdFromNode(record, cfg);

    if (id !== null) {
      const rawUrl =
        typeof record.docUrl === 'string' ? record.docUrl : undefined;
      const parsedDocUrl = rawUrl !== undefined ? parseDocUrl(rawUrl) : null;

      out.push({
        ...(parsedDocUrl !== null && rawUrl !== undefined
          ? { docUrl: formatDocUrl(parsedDocUrl) }
          : {}),
        id,
        parsedDocUrl,
        path,
        ...(isValidTransclusionRole(record.transclusionRole)
          ? { role: record.transclusionRole }
          : {}),
        ...(root !== undefined ? { root } : {}),
      });
    }

    if (Array.isArray(node.children) && node.children.length > 0) {
      collectPortalOccurrencesInNodes(node.children, cfg, root, path, out);
    }
  }
};

export const collectDocPortals = (
  value: EditorDocumentValue,
  cfg: ResolvedNodeConfig
): PortalOccurrence[] => {
  const out: PortalOccurrence[] = [];

  collectPortalOccurrencesInNodes(value.children, cfg, undefined, [], out);
  if (value.roots) {
    for (const [rootKey, rootNodes] of Object.entries(value.roots)) {
      if (parseTransclusionRootKey(rootKey, cfg) !== null) continue;
      collectPortalOccurrencesInNodes(rootNodes, cfg, rootKey, [], out);
    }
  }

  return out;
};

const collectBlocksByIdInNodes = (
  nodes: readonly Descendant[],
  root: string | undefined,
  parentPath: readonly number[],
  out: Map<string, BlockOccurrence>
): void => {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];

    if (!ElementApi.isElement(node)) continue;
    const path = [...parentPath, i];
    const blockId = (node as Record<string, unknown>).id;

    if (
      typeof blockId === 'string' &&
      blockId.length > 0 &&
      !out.has(blockId)
    ) {
      out.set(blockId, {
        blockId,
        node,
        path,
        ...(root !== undefined ? { root } : {}),
      });
    }

    if (Array.isArray(node.children) && node.children.length > 0) {
      collectBlocksByIdInNodes(node.children, root, path, out);
    }
  }
};

export const collectDocBlocksById = (
  value: EditorDocumentValue,
  cfg: ResolvedNodeConfig
): Map<string, BlockOccurrence> => {
  const out = new Map<string, BlockOccurrence>();

  collectBlocksByIdInNodes(value.children, undefined, [], out);
  if (value.roots) {
    for (const [rootKey, rootNodes] of Object.entries(value.roots)) {
      if (parseTransclusionRootKey(rootKey, cfg) !== null) continue;
      collectBlocksByIdInNodes(rootNodes, rootKey, [], out);
    }
  }

  return out;
};

const sanitizeIdSegment = (raw: string): string =>
  raw.replaceAll(/[^A-Za-z0-9._-]/g, '-').replace(/^-+/, '') || 'ref';

export const deriveTransclusionId = (
  sourceDocId: DocId,
  scope: TransclusionScope,
  blockId?: string
): string => {
  const raw =
    blockId !== undefined
      ? `${sanitizeIdSegment(sourceDocId)}--${sanitizeIdSegment(blockId)}`
      : `${sanitizeIdSegment(sourceDocId)}--${scope}`;

  return raw.slice(0, 128);
};

export const comparePathsDesc = (
  a: readonly number[],
  b: readonly number[]
): number => {
  const len = Math.min(a.length, b.length);

  for (let i = 0; i < len; i += 1) {
    const diff = (b[i] ?? 0) - (a[i] ?? 0);

    if (diff !== 0) return diff;
  }

  return b.length - a.length;
};

export const hasEmbedPath = (
  workspace: Workspace<EditorRuntimeCarrier>,
  fromId: DocId,
  targetId: DocId,
  cfg: ResolvedNodeConfig,
  maxDepth: number
): 'cycle' | 'exceeded' | 'ok' => {
  if (fromId === targetId) return 'cycle';

  // Fail-closed BFS combining workspace.graph embed edges + live hydrated portal docUrls.
  const visited = new Set<DocId>([fromId]);
  let frontier: DocId[] = [fromId];
  let depth = 0;
  let visitedEdges = 0;

  while (frontier.length > 0) {
    if (depth > maxDepth) return 'exceeded';
    const nextFrontier: DocId[] = [];

    for (const current of frontier) {
      const neighbors = new Set<DocId>();

      for (const edge of workspace.graph.outgoing(current, { kind: 'embed' })) {
        neighbors.add(edge.to);
      }

      const editor = workspace
        .doc(current)
        .editor() as unknown as Editor | null;

      if (editor) {
        for (const portal of collectDocPortals(editor.read.value(), cfg)) {
          if (portal.parsedDocUrl && portal.parsedDocUrl.id !== current) {
            neighbors.add(portal.parsedDocUrl.id);
          }
        }
      }

      for (const nextId of neighbors) {
        visitedEdges += 1;
        if (visitedEdges > DEFAULT_CYCLE_TRAVERSAL_BUDGET) {
          return 'exceeded';
        }
        if (nextId === targetId) return 'cycle';
        if (!visited.has(nextId)) {
          visited.add(nextId);
          nextFrontier.push(nextId);
        }
      }
    }

    frontier = nextFrontier;
    depth += 1;
  }

  return 'ok';
};
