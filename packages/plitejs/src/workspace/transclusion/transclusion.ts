import { canonicalJsonString } from '../../core/canonical-digest';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import { HISTORY_FOREIGN_WRITER_TAG } from '../../core/update-policy';
import type { Editor, Value } from '../../interfaces/editor';
import { type Element, ElementApi } from '../../interfaces/element';
import type { Descendant } from '../../interfaces/node';
import type {
  DocId,
  DocUrl,
  ParsedDocUrl,
  Workspace,
  WorkspaceDocDelta,
} from '../types';
import { formatDocUrl, parseDocUrl } from '../url';
import {
  attachWorkspaceTransclusion,
  buildWorkspaceTransclusionSnapshot,
  type CanonicalRecord,
  detachAllWorkspaceTransclusions,
} from './transclusion-ops';
import {
  collectDocBlocksById,
  collectDocPortals,
  isTransclusionEditorMutable,
  replaceNodeAtPathInTree,
} from './transclusion-portal';
import {
  type AttachWorkspaceTransclusionInput,
  type AttachWorkspaceTransclusionResult,
  clampInt,
  cloneValue,
  DEFAULT_CYCLE_TRAVERSAL_BUDGET,
  isValidTransclusionId,
  parseTransclusionRootKey,
  readRoot,
  resolveNodeConfig,
  toTransclusionRootKey,
  type WorkspaceTransclusionController,
  type WorkspaceTransclusionHost,
  type WorkspaceTransclusionOptions,
  type WorkspaceTransclusionSnapshot,
} from './transclusion-types';

export type {
  WorkspaceTransclusionController,
  WorkspaceTransclusionSnapshot,
} from './transclusion-types';

/** Commit origin stamped on replica writes emitted by `createWorkspaceTransclusion`. */
const WORKSPACE_TRANSCLUSION_ORIGIN = 'workspace-transclusion' as const;

/**
 * Creates a canonical live transclusion controller bound to a `Workspace`.
 *
 * Maintains authoritative shared-subtree revisions across hydrated documents,
 * reconciles LRU-rehydrated handles from canonical state, purges cached bodies
 * on grant invalidation/revocation, stamps replica writes with
 * `WORKSPACE_TRANSCLUSION_ORIGIN` + `history-skip`, respects read-only and
 * propose-only write authority, and exposes a stable `snapshot()`/`subscribe()`
 * store for React consumers.
 */
export function createWorkspaceTransclusion<
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  workspace: Workspace<TEditor>,
  options?: WorkspaceTransclusionOptions<TEditor>
): WorkspaceTransclusionController {
  const cfg = resolveNodeConfig(options?.config);
  const maxCycleDepth = clampInt(
    options?.maxCycleDepth ?? 64,
    1,
    DEFAULT_CYCLE_TRAVERSAL_BUDGET
  );
  const rawCanMutate = options?.canMutate;
  const canMutateEditor = rawCanMutate
    ? (editor: Editor) => rawCanMutate(editor as unknown as TEditor)
    : undefined;
  const replicaPolicy = {
    origin: WORKSPACE_TRANSCLUSION_ORIGIN,
    tags: ['history-skip', HISTORY_FOREIGN_WRITER_TAG] as const,
  };

  const canonical = new Map<string, CanonicalRecord>();
  const docRootFingerprints = new Map<string, string>();
  const docBlockFingerprints = new Map<string, string>();
  const handleUnsubscribers = new Map<DocId, () => void>();
  const handleLastStatus = new Map<DocId, string>();
  const listeners = new Set<() => void>();

  let disposed = false;
  let snapshotRevision = 0;
  let cachedSnapshot: WorkspaceTransclusionSnapshot = Object.freeze({
    entries: new Map(),
    revision: 0,
  });
  let cachedSnapshotKey = '';

  const getEditor = (docId: DocId): Editor | null =>
    workspace.doc(docId).editor() as unknown as Editor | null;

  const isMutable = (editor: Editor): boolean =>
    isTransclusionEditorMutable(editor, canMutateEditor);

  const notifyListeners = (): void => {
    for (const listener of [...listeners]) {
      if (!listeners.has(listener)) continue;
      try {
        listener();
      } catch {
        // Isolate subscriber errors from peer listeners and sync passes.
      }
    }
  };

  const rebuildSnapshot = (forceNotify = false): void => {
    const built = buildWorkspaceTransclusionSnapshot(
      workspace,
      cfg,
      canonical,
      getEditor
    );

    if (built.key === cachedSnapshotKey && !forceNotify) return;
    cachedSnapshotKey = built.key;
    snapshotRevision += 1;
    cachedSnapshot = Object.freeze({
      entries: built.entries,
      revision: snapshotRevision,
    });
    notifyListeners();
  };

  const clearDocTracking = (docId: DocId): void => {
    const rootPrefix = `${docId}::`;
    const blockPrefix = `${docId}#`;

    for (const key of [...docRootFingerprints.keys()]) {
      if (key.startsWith(rootPrefix)) docRootFingerprints.delete(key);
    }
    for (const key of [...docBlockFingerprints.keys()]) {
      if (key.startsWith(blockPrefix)) docBlockFingerprints.delete(key);
    }
  };

  const resolveCanonicalSourceUrl = (id: string): ParsedDocUrl | null => {
    const rec = canonical.get(id);

    if (rec?.sourceUrl) {
      return parseDocUrl(rec.sourceUrl);
    }
    for (const summary of workspace.list()) {
      const editor = getEditor(summary.id);

      if (!editor) continue;
      for (const portal of collectDocPortals(editor.read.value(), cfg)) {
        if (portal.id === id && portal.parsedDocUrl) {
          return portal.parsedDocUrl;
        }
      }
    }

    return null;
  };

  const recordCanonical = (
    id: string,
    content: readonly Descendant[],
    extra?: Readonly<{
      sourceDocId?: DocId;
      sourceUrl?: DocUrl;
      status?: 'ready' | 'unavailable';
    }>
  ): CanonicalRecord => {
    const cloned = cloneValue([...content]) as Value;
    const fp = canonicalJsonString(cloned);
    const existing = canonical.get(id);

    if (
      existing &&
      existing.fingerprint === fp &&
      (extra?.status === undefined || existing.status === extra.status)
    ) {
      if (extra?.sourceUrl && !existing.sourceUrl) {
        existing.sourceUrl = extra.sourceUrl;
      }
      if (extra?.sourceDocId && !existing.sourceDocId) {
        existing.sourceDocId = extra.sourceDocId;
      }

      return existing;
    }

    const next: CanonicalRecord = {
      content: cloned,
      fingerprint: fp,
      revision: (existing?.revision ?? 0) + 1,
      sourceDocId: extra?.sourceDocId ?? existing?.sourceDocId,
      sourceUrl: extra?.sourceUrl ?? existing?.sourceUrl,
      status: extra?.status ?? existing?.status ?? 'ready',
    };

    canonical.set(id, next);

    return next;
  };

  const writeRootToEditor = (
    docId: DocId,
    editor: Editor,
    rootKey: string,
    content: Value
  ): boolean => {
    if (!isMutable(editor)) return false;
    const currentRoot = readRoot(editor.read.value().roots, rootKey);

    if (currentRoot === undefined) return false;
    const targetFp = canonicalJsonString(content);

    if (canonicalJsonString(currentRoot) === targetFp) {
      docRootFingerprints.set(`${docId}::${rootKey}`, targetFp);

      return false;
    }
    const cloned = cloneValue(content);

    editor.update(replicaPolicy, (tx) => {
      tx.roots.replace(rootKey, cloned);
    });
    const postRoot = readRoot(editor.read.value().roots, rootKey);

    if (postRoot !== undefined) {
      docRootFingerprints.set(
        `${docId}::${rootKey}`,
        canonicalJsonString(postRoot)
      );
    }

    return true;
  };

  const writeBackToSourceBlock = (
    targetDocId: DocId,
    blockId: string,
    content: Value
  ): 'missing' | 'unchanged' | 'updated' => {
    const editor = getEditor(targetDocId);

    if (!editor) return 'unchanged';
    const blocks = collectDocBlocksById(editor.read.value(), cfg);
    const target = blocks.get(blockId);

    if (!target) return 'missing';
    if (content.length !== 1 || !ElementApi.isElement(content[0])) {
      return 'unchanged';
    }
    if (!isMutable(editor)) return 'unchanged';

    const incoming = {
      ...cloneValue(content[0]),
      id: blockId,
    } as Element;
    const incomingFp = canonicalJsonString(incoming);

    if (canonicalJsonString(target.node) === incomingFp) {
      docBlockFingerprints.set(`${targetDocId}#${blockId}`, incomingFp);

      return 'unchanged';
    }

    const { children: _incomingChildren, ...incomingProps } =
      incoming as Record<string, unknown>;

    if (target.root !== undefined) {
      const rootNodes = readRoot(editor.read.value().roots, target.root);

      if (!rootNodes) return 'missing';
      const replaced = replaceNodeAtPathInTree(rootNodes, target.path, [
        incoming,
      ]);

      if (!replaced) return 'unchanged';
      const rootKey = target.root;

      editor.update(replicaPolicy, (tx) => {
        tx.roots.replace(rootKey, replaced as Value);
      });
    } else {
      const atPath = [...target.path];

      editor.update(replicaPolicy, (tx) => {
        tx.nodes.set(incomingProps as Partial<Element>, { at: atPath });
        tx.nodes.replaceChildren(incoming.children, { at: atPath });
      });
    }

    const postBlocks = collectDocBlocksById(editor.read.value(), cfg);
    const postTarget = postBlocks.get(blockId);

    if (postTarget) {
      docBlockFingerprints.set(
        `${targetDocId}#${blockId}`,
        canonicalJsonString(postTarget.node)
      );
    }

    return 'updated';
  };

  const syncRoot = (
    sourceDocId: DocId,
    id: string,
    content: readonly Descendant[]
  ): readonly DocId[] => {
    if (disposed || !isValidTransclusionId(id)) return [];
    const rootKey = toTransclusionRootKey(id, cfg);
    const parsedSourceUrl = resolveCanonicalSourceUrl(id);

    // Block-scoped transclusions targeting a plain source block must remain a
    // single element; reject multi-block splits before mutating canonical or peers.
    if (parsedSourceUrl?.blockId !== undefined) {
      const sourceDocEditor = getEditor(parsedSourceUrl.id);
      const isPlainSourceBlock =
        sourceDocEditor !== null
          ? readRoot(sourceDocEditor.read.value().roots, rootKey) === undefined
          : parsedSourceUrl.blockId !== id;

      if (
        isPlainSourceBlock &&
        (content.length !== 1 || !ElementApi.isElement(content[0]))
      ) {
        const existingCanonical = canonical.get(id);
        const editingEditor = getEditor(sourceDocId);

        if (existingCanonical && editingEditor) {
          writeRootToEditor(
            sourceDocId,
            editingEditor,
            rootKey,
            existingCanonical.content
          );
        }

        return [];
      }
    }

    const rec = recordCanonical(id, content, {
      ...(parsedSourceUrl !== null
        ? {
            sourceDocId: parsedSourceUrl.id,
            sourceUrl: formatDocUrl(parsedSourceUrl),
          }
        : {}),
    });

    const updated: DocId[] = [];

    for (const summary of workspace.list()) {
      if (summary.id === sourceDocId) continue;
      const editor = getEditor(summary.id);

      if (!editor) continue;

      if (readRoot(editor.read.value().roots, rootKey) !== undefined) {
        if (writeRootToEditor(summary.id, editor, rootKey, rec.content)) {
          updated.push(summary.id);
        }
        continue;
      }

      if (
        parsedSourceUrl &&
        parsedSourceUrl.id === summary.id &&
        parsedSourceUrl.blockId
      ) {
        const res = writeBackToSourceBlock(
          summary.id,
          parsedSourceUrl.blockId,
          rec.content
        );

        if (res === 'updated') {
          updated.push(summary.id);
        } else if (res === 'missing') {
          rec.status = 'unavailable';
        }
      }
    }

    rebuildSnapshot();

    return updated;
  };

  const seedDoc = (docId: DocId, reconcileFromCanonical: boolean): void => {
    const editor = getEditor(docId);

    if (!editor) return;
    const value = editor.read.value();
    const portals = collectDocPortals(value, cfg);

    for (const portal of portals) {
      if (portal.docUrl) {
        const rec = canonical.get(portal.id);

        if (rec && !rec.sourceUrl) {
          rec.sourceUrl = portal.docUrl;
          rec.sourceDocId = portal.parsedDocUrl?.id;
        }
      }
    }

    for (const [rootKey, rootNodes] of Object.entries(value.roots ?? {})) {
      const id = parseTransclusionRootKey(rootKey, cfg);

      if (id === null) continue;
      const existing = canonical.get(id);

      if (reconcileFromCanonical && existing) {
        writeRootToEditor(docId, editor, rootKey, existing.content);
        const latestRoot =
          readRoot(editor.read.value().roots, rootKey) ?? rootNodes;

        docRootFingerprints.set(
          `${docId}::${rootKey}`,
          canonicalJsonString(latestRoot)
        );
      } else {
        const fp = canonicalJsonString(rootNodes);

        docRootFingerprints.set(`${docId}::${rootKey}`, fp);
        if (!existing) {
          const matchedPortal = portals.find((p) => p.id === id && p.docUrl);

          recordCanonical(id, rootNodes, {
            ...(matchedPortal?.docUrl
              ? {
                  sourceDocId: matchedPortal.parsedDocUrl?.id,
                  sourceUrl: matchedPortal.docUrl,
                }
              : {}),
          });
        }
      }
    }

    const blocks = collectDocBlocksById(editor.read.value(), cfg);

    for (const [blockId, occ] of blocks) {
      docBlockFingerprints.set(
        `${docId}#${blockId}`,
        canonicalJsonString(occ.node)
      );
    }
  };

  const syncDoc = (docId: DocId): void => {
    if (disposed) return;
    const editor = getEditor(docId);

    if (!editor) return;
    // Never leak unreviewed propose-mode edits into peer documents.
    if (!isMutable(editor)) {
      rebuildSnapshot();

      return;
    }

    const value = editor.read.value();
    const portals = collectDocPortals(value, cfg);

    for (const portal of portals) {
      if (portal.docUrl) {
        const rec = canonical.get(portal.id);

        if (rec && !rec.sourceUrl) {
          rec.sourceUrl = portal.docUrl;
          rec.sourceDocId = portal.parsedDocUrl?.id;
        }
      }
    }

    for (const [rootKey, rootNodes] of Object.entries(value.roots ?? {})) {
      const id = parseTransclusionRootKey(rootKey, cfg);

      if (id === null) continue;
      const fpKey = `${docId}::${rootKey}`;
      const fp = canonicalJsonString(rootNodes);

      if (docRootFingerprints.get(fpKey) === fp) continue;
      docRootFingerprints.set(fpKey, fp);
      syncRoot(docId, id, rootNodes);
    }

    const currentBlocks = collectDocBlocksById(value, cfg);
    const blockPrefix = `${docId}#`;

    // Detect deleted source blocks and mark dependent block-scoped transclusions unavailable.
    for (const trackedKey of [...docBlockFingerprints.keys()]) {
      if (!trackedKey.startsWith(blockPrefix)) continue;
      const blockId = trackedKey.slice(blockPrefix.length);

      if (currentBlocks.has(blockId)) continue;
      docBlockFingerprints.delete(trackedKey);

      for (const [, rec] of canonical) {
        const parsed = rec.sourceUrl ? parseDocUrl(rec.sourceUrl) : null;

        if (parsed && parsed.id === docId && parsed.blockId === blockId) {
          rec.status = 'unavailable';
        }
      }
    }

    // Forward-sync plain id-tagged source blocks into any embedded transclusion pointing at them.
    for (const [blockId, occ] of currentBlocks) {
      const blockFpKey = `${docId}#${blockId}`;
      const blockFp = canonicalJsonString(occ.node);

      if (docBlockFingerprints.get(blockFpKey) === blockFp) continue;
      docBlockFingerprints.set(blockFpKey, blockFp);

      const nextRoot = [cloneValue(occ.node)] as Value;

      for (const summary of workspace.list()) {
        if (summary.id === docId) continue;
        const targetEditor = getEditor(summary.id);

        if (!targetEditor) continue;
        const targetPortals = collectDocPortals(targetEditor.read.value(), cfg);

        for (const portal of targetPortals) {
          if (
            !portal.parsedDocUrl ||
            portal.parsedDocUrl.id !== docId ||
            portal.parsedDocUrl.blockId !== blockId
          ) {
            continue;
          }
          const rootKey = toTransclusionRootKey(portal.id, cfg);
          const rec = recordCanonical(portal.id, nextRoot, {
            sourceDocId: docId,
            sourceUrl: portal.docUrl,
            status: 'ready',
          });

          writeRootToEditor(summary.id, targetEditor, rootKey, rec.content);
        }
      }
    }

    rebuildSnapshot();
  };

  const trackHandle = (docId: DocId): void => {
    if (handleUnsubscribers.has(docId)) return;
    const handle = workspace.doc(docId);

    handleLastStatus.set(docId, handle.status());
    const unsub = handle.subscribe(() => {
      if (disposed) return;
      const prevStatus = handleLastStatus.get(docId);
      const nextStatus = handle.status();

      handleLastStatus.set(docId, nextStatus);

      if (prevStatus === 'ready' && nextStatus !== 'ready') {
        clearDocTracking(docId);
        rebuildSnapshot();
      } else if (prevStatus !== 'ready' && nextStatus === 'ready') {
        // Reconcile rehydrated doc from canonical state BEFORE seeding fingerprints.
        seedDoc(docId, true);
        rebuildSnapshot();
      }
    });

    handleUnsubscribers.set(docId, unsub);
  };

  const untrackHandle = (docId: DocId): void => {
    const unsub = handleUnsubscribers.get(docId);

    if (unsub) {
      unsub();
      handleUnsubscribers.delete(docId);
    }
    handleLastStatus.delete(docId);
    clearDocTracking(docId);
  };

  const purgeDocCanonicalCache = (docId: DocId): void => {
    clearDocTracking(docId);
    for (const [id, rec] of [...canonical.entries()]) {
      if (rec.sourceDocId === docId) {
        canonical.delete(id);
      }
    }
  };

  // Seed initial hydrated documents and attach handle lifecycle listeners.
  for (const summary of workspace.list()) {
    trackHandle(summary.id);
    if (getEditor(summary.id)) {
      seedDoc(summary.id, false);
    }
  }
  rebuildSnapshot(false);

  const handleDeltaEntry = (
    entry: WorkspaceDocDelta,
    isSelfOrigin: boolean
  ): void => {
    if (entry.kind === 'clear') {
      canonical.clear();
      docRootFingerprints.clear();
      docBlockFingerprints.clear();
      for (const id of [...handleUnsubscribers.keys()]) {
        untrackHandle(id);
      }
      rebuildSnapshot(true);

      return;
    }

    if (entry.kind === 'invalidate-content') {
      purgeDocCanonicalCache(entry.docId);
      rebuildSnapshot(true);

      return;
    }

    if (entry.kind === 'remove') {
      untrackHandle(entry.docId);
      if (entry.reason === 'revoked') {
        purgeDocCanonicalCache(entry.docId);
      } else {
        for (const [, rec] of canonical) {
          if (rec.sourceDocId === entry.docId) {
            rec.status = 'unavailable';
          }
        }
      }
      rebuildSnapshot(true);

      return;
    }

    // kind === 'upsert'
    trackHandle(entry.docId);
    if (isSelfOrigin) {
      rebuildSnapshot();

      return;
    }
    if (entry.bodyChanged) {
      syncDoc(entry.docId);
    } else if (entry.summaryChanged) {
      rebuildSnapshot();
    }
  };

  const unsubDeltas = workspace.subscribeDeltas((delta) => {
    if (disposed) return;
    const isSelfOrigin = delta.origin === WORKSPACE_TRANSCLUSION_ORIGIN;

    for (const entry of delta.entries) {
      handleDeltaEntry(entry, isSelfOrigin);
    }
  });

  const unsubCommit = workspace.subscribe((commit) => {
    if (disposed) return;
    for (const id of [...commit.added, ...commit.changed, ...commit.updated]) {
      trackHandle(id);
    }
    for (const id of [...commit.removed, ...commit.revoked]) {
      untrackHandle(id);
    }
    rebuildSnapshot();
  });

  const attach = (
    input: AttachWorkspaceTransclusionInput
  ): AttachWorkspaceTransclusionResult =>
    attachWorkspaceTransclusion(
      {
        canMutateEditor,
        canonical,
        cfg,
        isDisposed: () => disposed,
        isMutable,
        maxCycleDepth,
        rebuildSnapshot,
        recordCanonical,
        seedDoc,
        trackHandle,
        workspace,
      },
      input
    );

  const getHosts = (id: string): readonly WorkspaceTransclusionHost[] =>
    cachedSnapshot.entries.get(id)?.hosts ?? [];

  const detachAll = (id: string): void => {
    detachAllWorkspaceTransclusions(
      {
        canMutateEditor,
        canonical,
        cfg,
        getEditor,
        isDisposed: () => disposed,
        isMutable,
        rebuildSnapshot,
        transformDetachedBody: options?.transformDetachedBody,
        workspace,
      },
      id
    );
  };

  const subscribe = (listener: () => void): (() => void) => {
    if (disposed) return () => {};
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  };

  const destroy = (): void => {
    if (disposed) return;
    disposed = true;
    unsubDeltas();
    unsubCommit();
    for (const unsub of handleUnsubscribers.values()) {
      unsub();
    }
    handleUnsubscribers.clear();
    handleLastStatus.clear();
    listeners.clear();
  };

  return Object.freeze({
    attach,
    destroy,
    detachAll,
    entries: () => cachedSnapshot.entries,
    getHosts,
    snapshot: () => cachedSnapshot,
    subscribe,
    syncDoc,
    syncRoot,
  });
}
