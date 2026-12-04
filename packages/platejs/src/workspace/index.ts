import {
  type DocId,
  type DocProjectionSpec,
  type DocSummaryInput,
  parseDocId,
  parseDocUrl,
  type WorkspaceLinkKind,
  type WorkspaceLinkRef,
} from 'plitejs/workspace';

import {
  type Descendant,
  type EditorDocumentValue,
  ElementApi,
  TextApi,
} from '../core';
import { extractDocumentReferences } from '../features/reference';

const REF_QUERY_OR_HASH = /[?#]/;

const parseSlashDocId = (ref: string): DocId | null => {
  if (!ref.startsWith('/')) return null;
  const rawTarget = ref.slice(1).split(REF_QUERY_OR_HASH, 1)[0]?.trim();

  if (!rawTarget || rawTarget.includes('/')) return null;

  return parseDocId(rawTarget);
};

const extractTextContent = (node: Descendant): string => {
  if (TextApi.isText(node)) return node.text;
  if (!ElementApi.isElement(node)) return '';

  return node.children.map(extractTextContent).join('');
};

const walkPlateDescendants = (
  nodes: readonly Descendant[],
  links: WorkspaceLinkRef[],
  tags: Set<string>,
  state: { title?: string },
  currentBlockId?: string
): void => {
  for (const node of nodes) {
    if (TextApi.isText(node)) {
      const record = node as Readonly<Record<string, unknown>>;

      if (typeof record.url === 'string') {
        const parsed = parseDocUrl(record.url);

        if (parsed) {
          links.push({
            kind: 'link',
            resolved: true,
            targetId: parsed.id,
            ...(parsed.blockId !== undefined
              ? { blockId: parsed.blockId }
              : {}),
            ...(node.text.trim().length > 0 ? { label: node.text.trim() } : {}),
            ...(parsed.root !== undefined ? { root: parsed.root } : {}),
            ...(currentBlockId !== undefined
              ? { sourceBlockId: currentBlockId }
              : {}),
          });
        }
      }
      continue;
    }

    if (!ElementApi.isElement(node)) continue;

    const record = node as Readonly<Record<string, unknown>>;
    const blockId = typeof record.id === 'string' ? record.id : currentBlockId;

    if (
      state.title === undefined &&
      ((record.type === 'heading' && record.level === 1) ||
        record.type === 'h1')
    ) {
      const headingText = extractTextContent(node).trim();

      if (headingText.length > 0) {
        state.title = headingText;
      }
    }

    if (record.type === 'tag' && typeof record.value === 'string') {
      const tag = record.value.trim();

      if (tag.length > 0) tags.add(tag);
    }

    if (record.type === 'mention' && typeof record.ref === 'string') {
      const parsedUrl = parseDocUrl(record.ref);

      if (parsedUrl) {
        links.push({
          kind: 'link',
          resolved: true,
          targetId: parsedUrl.id,
          ...(parsedUrl.blockId !== undefined
            ? { blockId: parsedUrl.blockId }
            : {}),
          ...(typeof record.value === 'string' && record.value.trim().length > 0
            ? { label: record.value.trim() }
            : {}),
          ...(parsedUrl.root !== undefined ? { root: parsedUrl.root } : {}),
          ...(blockId !== undefined ? { sourceBlockId: blockId } : {}),
        });
      } else {
        const slashId = parseSlashDocId(record.ref);

        if (slashId) {
          links.push({
            kind: 'link',
            resolved: true,
            targetId: slashId,
            ...(typeof record.value === 'string' &&
            record.value.trim().length > 0
              ? { label: record.value.trim() }
              : {}),
            ...(blockId !== undefined ? { sourceBlockId: blockId } : {}),
          });
        }
      }
    }

    const urlField =
      typeof record.docUrl === 'string'
        ? record.docUrl
        : typeof record.url === 'string'
          ? record.url
          : undefined;

    if (urlField !== undefined) {
      const parsed = parseDocUrl(urlField);

      if (parsed) {
        const kind: WorkspaceLinkKind =
          record.type === 'embed' || record.type === 'synced_block'
            ? 'embed'
            : 'link';

        links.push({
          kind,
          resolved: true,
          targetId: parsed.id,
          ...(parsed.blockId !== undefined ? { blockId: parsed.blockId } : {}),
          ...(parsed.root !== undefined ? { root: parsed.root } : {}),
          ...(blockId !== undefined ? { sourceBlockId: blockId } : {}),
        });
      }
    }

    walkPlateDescendants(node.children, links, tags, state, blockId);
  }
};

/**
 * Extracts a normalized workspace `DocSummaryInput` from a Plate `EditorDocumentValue`,
 * capturing `doc://` links and embeds, `ref:` document references (`BaseReferencePlugin`),
 * `mention` `/<docId>` links, level-1 heading titles, and inline tags.
 */
export const extractPlateDocProjection = (
  document: EditorDocumentValue,
  _docId?: DocId
): DocSummaryInput => {
  const links: WorkspaceLinkRef[] = [];
  const tags = new Set<string>();
  const state: { title?: string } = {};

  walkPlateDescendants(document.children, links, tags, state);

  if (document.roots) {
    for (const rootChildren of Object.values(document.roots)) {
      if (Array.isArray(rootChildren)) {
        walkPlateDescendants(rootChildren, links, tags, state);
      }
    }
  }

  for (const ref of extractDocumentReferences(document)) {
    const parsedUrl = parseDocUrl(ref.ref);

    if (parsedUrl) {
      links.push({
        kind: 'link',
        resolved: true,
        targetId: parsedUrl.id,
        ...(parsedUrl.blockId !== undefined
          ? { blockId: parsedUrl.blockId }
          : {}),
        ...(ref.blockId !== undefined ? { blockId: ref.blockId } : {}),
        ...(parsedUrl.root !== undefined ? { root: parsedUrl.root } : {}),
        ...(ref.root !== undefined ? { root: ref.root } : {}),
        ...(ref.sourceBlockId !== undefined
          ? { sourceBlockId: ref.sourceBlockId }
          : {}),
      });
      continue;
    }

    const slashId = parseSlashDocId(ref.ref);

    if (slashId) {
      links.push({
        kind: 'link',
        resolved: true,
        targetId: slashId,
        ...(ref.blockId !== undefined ? { blockId: ref.blockId } : {}),
        ...(ref.root !== undefined ? { root: ref.root } : {}),
        ...(ref.sourceBlockId !== undefined
          ? { sourceBlockId: ref.sourceBlockId }
          : {}),
      });
      continue;
    }

    const directId = parseDocId(ref.ref);

    if (directId) {
      links.push({
        kind: 'link',
        resolved: true,
        targetId: directId,
        ...(ref.blockId !== undefined ? { blockId: ref.blockId } : {}),
        ...(ref.root !== undefined ? { root: ref.root } : {}),
        ...(ref.sourceBlockId !== undefined
          ? { sourceBlockId: ref.sourceBlockId }
          : {}),
      });
    } else if (ref.ref.trim().length > 0) {
      links.push({
        kind: 'link',
        resolved: false,
        unresolvedTarget: ref.ref.trim(),
        ...(ref.blockId !== undefined ? { blockId: ref.blockId } : {}),
        ...(ref.root !== undefined ? { root: ref.root } : {}),
        ...(ref.sourceBlockId !== undefined
          ? { sourceBlockId: ref.sourceBlockId }
          : {}),
      });
    }
  }

  return {
    links,
    ...(tags.size > 0 ? { tags: [...tags] } : {}),
    ...(state.title !== undefined ? { title: state.title } : {}),
  };
};

/**
 * Creates an index-backed `DocProjectionSpec` for Plate workspaces that extracts
 * `doc://`, `ref:`, and `mention` `/<docId>` links, level-1 heading titles, and tags.
 */
export const createPlateDocProjection = (): DocProjectionSpec =>
  Object.freeze({
    compute: (ctx, docId) => extractPlateDocProjection(ctx.value(), docId),
  });

export {
  type CreateWorkspaceOptions,
  createWorkspace,
  defaultDocProjection,
  defineWorkspaceIndex,
  type DocHandle,
  type DocHandleSnapshot,
  type DocHandleStatus,
  type DocId,
  type DocProjectionSpec,
  type DocSummary,
  type DocSummaryInput,
  type DocUrl,
  evaluateShapeFilter,
  formatDocUrl,
  isDocUrl,
  isValidDocId,
  openWorkspace,
  type OpenWorkspaceOptions,
  type ParsedDocUrl,
  parseDocId,
  parseDocUrl,
  type ShapeCursor,
  type ShapeFilter,
  type ShapeSpec,
  type ShapeSubscriptionStatus,
  type StagedDoc,
  type Workspace,
  type WorkspaceAliasResolution,
  type WorkspaceBranch,
  type WorkspaceBranchBlockedReason,
  type WorkspaceBranchCheckpoint,
  type WorkspaceBranchConflict,
  type WorkspaceBranchDiff,
  type WorkspaceBranchMergeOptions,
  type WorkspaceBranchMergeResult,
  type WorkspaceBranchRebaseOptions,
  type WorkspaceBranchRebaseResult,
  type WorkspaceBucketIndex,
  type WorkspaceCommit,
  type WorkspaceCreateDocOptions,
  type WorkspaceCreateEditorContext,
  type WorkspaceDocCohortOp,
  WorkspaceError,
  type WorkspaceErrorCode,
  type WorkspaceGraphEdge,
  type WorkspaceGraphReader,
  type WorkspaceIndex,
  type WorkspaceIndexContext,
  type WorkspaceIndexKey,
  type WorkspaceIndexReader,
  type WorkspaceKeyedIndex,
  type WorkspaceLinkKind,
  type WorkspaceLinkRef,
  type WorkspaceOpenOptions,
  type WorkspaceReachableNode,
  type WorkspaceShapeOp,
  type WorkspaceShapeSnapshot,
  type WorkspaceShapeSubscription,
  type WorkspaceSubmitCreateEntry,
  type WorkspaceSubmitDocEntry,
  type WorkspaceSubmitReceipt,
  type WorkspaceTransport,
  type WorkspaceUnresolvedLink,
  type WorkspaceWireClientMessage,
  type WorkspaceWireServerMessage,
} from 'plitejs/workspace';
