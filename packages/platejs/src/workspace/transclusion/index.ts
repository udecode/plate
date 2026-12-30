import {
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeJSON,
  rootsReplace,
  valueOf,
} from '../../core';
import type { Workspace } from '../client-types';
import { type DocUrl, formatDocUrl, parseDocUrl } from '../documents';
import type { DocId } from '../types';
import { cloneValue, sameValue } from '../value-utils.internal';
import { attachTransclusionPortal } from './portal';
import {
  readTransclusionId,
  resolveNodeConfig,
  toTransclusionRootKey,
} from './roots';
import type {
  WorkspaceTransclusionController,
  WorkspaceTransclusionEntry,
  WorkspaceTransclusionOptions,
  WorkspaceTransclusionSnapshot,
} from './types';

export {
  attachTransclusionPortal,
  detachTransclusionPortal,
  isTransclusionEditorMutable,
  mergeTransclusionHosts,
  readTransclusionPortal,
} from './portal';
export {
  extractTransclusionIds,
  extractTransclusionIdsFromSlice,
  hasTransclusionRoots,
  injectTransclusionRoots,
  isValidTransclusionRole,
  isValidTransclusionScope,
  parseTransclusionRootKey,
  stripTransclusionRoots,
  toTransclusionRootKey,
} from './roots';
export {
  flattenTransclusions,
  normalizeTransclusionPasteSlice,
  replaceTransclusionSliceRoots,
  stampTransclusionSliceOrigin,
  unwrapTransclusionsInSlice,
  validateTransclusionGraph,
} from './slice';
export {
  type AttachTransclusionPortalInput,
  type AttachWorkspaceTransclusionInput,
  type AttachWorkspaceTransclusionResult,
  DEFAULT_TRANSCLUSION_ELEMENT_TYPE,
  DEFAULT_TRANSCLUSION_ROOT_PREFIX,
  type DetachTransclusionPortalOptions,
  type FlattenTransclusionsOptions,
  type FlattenTransclusionsResult,
  type MergeTransclusionHostsOptions,
  type NormalizeTransclusionPasteSliceOptions,
  type TransclusionDocumentInput,
  type TransclusionDocumentLike,
  type TransclusionGraphValidationOptions,
  type TransclusionGraphValidationResult,
  type TransclusionLocation,
  type TransclusionNodeConfig,
  type TransclusionPersistedDocumentLike,
  type TransclusionPortalInfo,
  type TransclusionRole,
  type TransclusionRootKey,
  type TransclusionScope,
  type TransclusionSliceOrigin,
  type UnwrapTransclusionsSliceOptions,
  type WorkspaceTransclusionController,
  type WorkspaceTransclusionEntry,
  type WorkspaceTransclusionHost,
  type WorkspaceTransclusionOptions,
  type WorkspaceTransclusionSnapshot,
} from './types';

/** Creates a workspace controller that tracks and synchronizes transcluded roots across documents. */
export function createWorkspaceTransclusion<TEditor = Editor>(
  workspace?: Workspace<TEditor>,
  options?: WorkspaceTransclusionOptions<TEditor>
): WorkspaceTransclusionController {
  const cfg = resolveNodeConfig(options?.config);
  const map = new Map<string, WorkspaceTransclusionEntry>();
  const sourceBlockById = new Map<
    string,
    { readonly blockId?: string; readonly sourceDocId: DocId }
  >();
  const listeners = new Set<() => void>();
  let revision = 0;
  let cached: WorkspaceTransclusionSnapshot = Object.freeze({
    entries: new Map(map),
    revision,
  });

  const notify = () => {
    revision += 1;
    cached = Object.freeze({
      entries: new Map(map),
      revision,
    });
    for (const l of [...listeners]) l();
  };

  const getEditor = (docId: DocId): Editor | null =>
    (workspace?.doc(docId).editor() as Editor | null | undefined) ?? null;

  const discoverFromWorkspace = (editedDocId?: DocId): void => {
    if (!workspace) return;
    for (const summary of workspace.list()) {
      const ed = getEditor(summary.id);
      if (!ed) continue;
      const doc = valueOf(ed);
      const visitNodes = (nodes: readonly NodeJSON[]) => {
        for (const node of nodes) {
          if (!isElementNode(node)) continue;
          const id = readTransclusionId(node, cfg);
          if (id) {
            const rootKey = toTransclusionRootKey(id, cfg);
            const parsedUrl =
              typeof node.docUrl === 'string' ? parseDocUrl(node.docUrl) : null;
            if (parsedUrl && !sourceBlockById.has(id)) {
              sourceBlockById.set(id, {
                ...(parsedUrl.blockId ? { blockId: parsedUrl.blockId } : {}),
                sourceDocId: parsedUrl.id,
              });
            }
            const existing = map.get(id);
            const hostList = existing ? [...existing.hosts] : [];
            const ensureHost = (docId: DocId, isOriginal: boolean) => {
              const title =
                workspace.doc(docId).summary()?.title ?? String(docId);
              const idx = hostList.findIndex((h) => h.documentId === docId);
              if (idx === -1) {
                hostList.push({ documentId: docId, isOriginal, title });
              } else if (isOriginal && !hostList[idx].isOriginal) {
                hostList[idx] = { ...hostList[idx], isOriginal: true };
              }
            };
            if (parsedUrl && parsedUrl.id !== summary.id) {
              ensureHost(parsedUrl.id, true);
              ensureHost(summary.id, false);
            } else {
              ensureHost(summary.id, node.transclusionRole !== 'embed');
            }
            if (!existing) {
              const rootContent =
                doc.roots && Object.hasOwn(doc.roots, rootKey)
                  ? doc.roots[rootKey]
                  : undefined;
              let baselineContent: readonly ElementNode[] = [];
              if (parsedUrl?.blockId && editedDocId !== parsedUrl.id) {
                const srcEd = getEditor(parsedUrl.id);
                const srcBlock = srcEd
                  ? valueOf(srcEd).children.find(
                      (c) =>
                        isElementNode(c) &&
                        (c as Record<string, unknown>).id === parsedUrl.blockId
                    )
                  : undefined;
                if (srcBlock && isElementNode(srcBlock)) {
                  baselineContent = [cloneValue(srcBlock)];
                }
              }
              if (
                baselineContent.length === 0 &&
                rootContent &&
                editedDocId !== summary.id
              ) {
                baselineContent = cloneValue(rootContent.filter(isElementNode));
              }
              map.set(id, {
                content: baselineContent,
                hosts: hostList,
                id,
                revision: revision + 1,
                ...(typeof node.docUrl === 'string' &&
                node.docUrl.startsWith('doc://')
                  ? { sourceUrl: node.docUrl as DocUrl }
                  : {}),
                status: 'ready',
              });
            } else if (hostList.length !== existing.hosts.length) {
              map.set(id, { ...existing, hosts: hostList });
            }
          }
          if (node.children.length > 0) visitNodes(node.children);
        }
      };
      visitNodes(doc.children);
      if (doc.roots) {
        for (const rootNodes of Object.values(doc.roots)) {
          visitNodes(rootNodes);
        }
      }
    }
  };

  const propagateContent = (
    sourceDocId: DocId,
    id: string,
    content: readonly NodeJSON[]
  ): DocId[] => {
    discoverFromWorkspace(sourceDocId);
    const cur = map.get(id);
    if (!cur) return [];
    const cloned = cloneValue(content.filter(isElementNode));
    const rootKey = toTransclusionRootKey(id, cfg);
    const meta = sourceBlockById.get(id);
    const updatedDocs: DocId[] = [];
    for (const host of cur.hosts) {
      if (host.documentId === sourceDocId) continue;
      const hostEd = getEditor(host.documentId);
      if (!hostEd) continue;
      const hostDoc = valueOf(hostEd);
      if (hostDoc.roots && Object.hasOwn(hostDoc.roots, rootKey)) {
        if (!sameValue(hostDoc.roots[rootKey], cloned)) {
          hostEd.update((tx) => {
            rootsReplace(tx, rootKey, cloneValue(cloned));
          });
          updatedDocs.push(host.documentId);
        }
      } else if (host.isOriginal && meta?.blockId) {
        const blockIdx = hostDoc.children.findIndex(
          (child) =>
            isElementNode(child) &&
            (child as Record<string, unknown>).id === meta.blockId
        );
        if (blockIdx !== -1 && cloned.length > 0) {
          const replacement = cloned.map((n, idx) =>
            idx === 0 ? { ...cloneValue(n), id: meta.blockId } : cloneValue(n)
          );
          if (!sameValue(hostDoc.children[blockIdx], replacement[0])) {
            const nextChildren = [
              ...hostDoc.children.slice(0, blockIdx),
              ...replacement,
              ...hostDoc.children.slice(blockIdx + 1),
            ];
            hostEd.update((tx) => {
              rootsReplace(tx, undefined, nextChildren);
            });
            updatedDocs.push(host.documentId);
          }
        }
      }
    }
    map.set(id, {
      ...cur,
      content: cloned,
      revision: revision + 1,
    });
    notify();
    return updatedDocs;
  };

  return {
    attach: (input) => {
      const id = input.id ?? `tr-${revision + 1}`;
      if (id.length === 0 || id.includes(':')) {
        return { ok: false as const, reason: 'invalid-id' as const };
      }
      const maxDepth = input.maxDepth ?? options?.maxCycleDepth;
      if (
        input.sourceDocId === input.targetDocId ||
        workspace?.graph.wouldCreateCycle(
          input.targetDocId,
          input.sourceDocId,
          {
            kind: 'embed',
            ...(maxDepth !== undefined ? { maxDepth } : {}),
          }
        )
      ) {
        return { ok: false as const, reason: 'cycle' as const };
      }
      const docUrl = formatDocUrl({
        ...(input.blockId ? { blockId: input.blockId } : {}),
        id: input.sourceDocId,
      });
      const sourceTitle =
        workspace?.doc(input.sourceDocId).summary()?.title ??
        String(input.sourceDocId);
      const targetTitle =
        workspace?.doc(input.targetDocId).summary()?.title ??
        String(input.targetDocId);
      let bodyContent: ElementNode[] = [];
      if (workspace) {
        const sourceEd = getEditor(input.sourceDocId);
        if (!sourceEd) {
          return { ok: false as const, reason: 'source-unavailable' as const };
        }
        const targetEd = getEditor(input.targetDocId);
        if (!targetEd) {
          return { ok: false as const, reason: 'target-unavailable' as const };
        }
        const sourceDoc = valueOf(sourceEd);
        const sourceChildren = sourceDoc.children;
        if (input.blockId) {
          const found = sourceChildren.find(
            (child) =>
              isElementNode(child) &&
              (child as Record<string, unknown>).id === input.blockId
          );
          if (found && isElementNode(found)) {
            bodyContent = [cloneValue(found)];
          } else {
            const candidateRootKey = toTransclusionRootKey(input.blockId, cfg);
            const fallbackRootKey = toTransclusionRootKey(id, cfg);
            const existingRoot =
              (sourceDoc.roots &&
              Object.hasOwn(sourceDoc.roots, candidateRootKey)
                ? sourceDoc.roots[candidateRootKey]
                : undefined) ??
              (sourceDoc.roots &&
              Object.hasOwn(sourceDoc.roots, fallbackRootKey)
                ? sourceDoc.roots[fallbackRootKey]
                : undefined);
            if (!existingRoot) {
              return {
                ok: false as const,
                reason: 'source-block-not-found' as const,
              };
            }
            bodyContent = cloneValue(existingRoot.filter(isElementNode));
          }
        } else {
          bodyContent = cloneValue(sourceChildren.filter(isElementNode));
        }
        const attached = attachTransclusionPortal(targetEd, {
          ...(input.at ? { at: input.at } : {}),
          config: cfg,
          content: bodyContent,
          docUrl,
          id,
          sourceTitle,
          transclusionRole: 'embed',
          transclusionScope: input.scope ?? 'block',
        });
        if (!attached) {
          return { ok: false as const, reason: 'target-unavailable' as const };
        }
      }
      sourceBlockById.set(id, {
        ...(input.blockId ? { blockId: input.blockId } : {}),
        sourceDocId: input.sourceDocId,
      });
      map.set(id, {
        content: bodyContent,
        hosts: [
          {
            documentId: input.sourceDocId,
            isOriginal: true,
            title: sourceTitle,
          },
          {
            documentId: input.targetDocId,
            isOriginal: false,
            title: targetTitle,
          },
        ],
        id,
        revision: revision + 1,
        sourceUrl: docUrl,
        status: 'ready',
      });
      notify();
      return { docUrl, id, ok: true as const };
    },
    destroy: () => {
      map.clear();
      sourceBlockById.clear();
      listeners.clear();
    },
    detachAll: (id) => {
      sourceBlockById.delete(id);
      if (map.delete(id)) notify();
    },
    entries: () => cached.entries,
    getHosts: (id) => {
      discoverFromWorkspace();
      return map.get(id)?.hosts ?? [];
    },
    snapshot: () => cached,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    syncDoc: (docId) => {
      discoverFromWorkspace(docId);
      const ed = getEditor(docId);
      if (!ed) return;
      const doc = valueOf(ed);
      for (const entry of [...map.values()]) {
        const rootKey = toTransclusionRootKey(entry.id, cfg);
        const rootNodes =
          doc.roots && Object.hasOwn(doc.roots, rootKey)
            ? doc.roots[rootKey]
            : undefined;
        if (rootNodes && !sameValue(rootNodes, entry.content)) {
          propagateContent(docId, entry.id, rootNodes);
          continue;
        }
        const meta = sourceBlockById.get(entry.id);
        if (meta && meta.sourceDocId === docId && meta.blockId) {
          const block = doc.children.find(
            (child) =>
              isElementNode(child) &&
              (child as Record<string, unknown>).id === meta.blockId
          );
          if (
            block &&
            isElementNode(block) &&
            !sameValue([block], entry.content)
          ) {
            propagateContent(docId, entry.id, [block]);
          }
        }
      }
    },
    syncRoot: (sourceDocId, id, content) =>
      propagateContent(sourceDocId, id, content),
  };
}
