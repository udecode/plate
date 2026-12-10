import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type { Editor, Value } from '../../interfaces/editor';
import { ElementApi } from '../../interfaces/element';
import type { Descendant } from '../../interfaces/node';
import type { DocId, DocUrl, Workspace } from '../types';
import { formatDocUrl } from '../url';
import { mergeTransclusionHosts } from './transclusion-codec';
import {
  attachTransclusionPortal,
  collectDocBlocksById,
  collectDocPortals,
  comparePathsDesc,
  deriveTransclusionId,
  detachTransclusionPortal,
  hasEmbedPath,
} from './transclusion-portal';
import {
  type AttachWorkspaceTransclusionInput,
  type AttachWorkspaceTransclusionResult,
  clampInt,
  cloneValue,
  DEFAULT_CYCLE_TRAVERSAL_BUDGET,
  emptyParagraph,
  isValidTransclusionId,
  parseTransclusionRootKey,
  readRoot,
  type ResolvedNodeConfig,
  toTransclusionRootKey,
  type TransclusionRole,
  type TransclusionScope,
  type WorkspaceTransclusionEntry,
  type WorkspaceTransclusionHost,
} from './transclusion-types';

export type CanonicalRecord = {
  content: Value;
  fingerprint: string;
  revision: number;
  sourceDocId?: DocId;
  sourceUrl?: DocUrl;
  status: 'ready' | 'unavailable';
};

export const buildWorkspaceTransclusionSnapshot = <
  TEditor extends EditorRuntimeCarrier,
>(
  workspace: Workspace<TEditor>,
  cfg: ResolvedNodeConfig,
  canonical: ReadonlyMap<string, CanonicalRecord>,
  getEditor: (docId: DocId) => Editor | null
): Readonly<{
  entries: Map<string, WorkspaceTransclusionEntry>;
  key: string;
}> => {
  const hostsById = new Map<string, WorkspaceTransclusionHost[]>();
  const contentById = new Map<string, Value>();
  const sourceUrlById = new Map<string, DocUrl>();

  for (const summary of workspace.list()) {
    const editor = getEditor(summary.id);

    if (!editor) continue;
    const value = editor.read.value();
    const portals = collectDocPortals(value, cfg);
    const docPortalRole = new Map<string, TransclusionRole>();

    for (const portal of portals) {
      const isExternal =
        portal.parsedDocUrl !== null && portal.parsedDocUrl.id !== summary.id;
      const effectiveRole: TransclusionRole | undefined =
        portal.parsedDocUrl !== null
          ? isExternal
            ? 'embed'
            : 'source'
          : portal.role;

      if (effectiveRole === 'source') {
        docPortalRole.set(portal.id, 'source');
      } else if (!docPortalRole.has(portal.id) && effectiveRole) {
        docPortalRole.set(portal.id, effectiveRole);
      }
      if (portal.docUrl && isExternal && !sourceUrlById.has(portal.id)) {
        sourceUrlById.set(portal.id, portal.docUrl);
      }
    }

    const seenInDoc = new Set<string>();

    for (const [rootKey, rootValue] of Object.entries(value.roots ?? {})) {
      const id = parseTransclusionRootKey(rootKey, cfg);

      if (id === null) continue;
      seenInDoc.add(id);
      const hosts = hostsById.get(id) ?? [];

      hosts.push(
        Object.freeze({
          documentId: summary.id,
          ...(docPortalRole.get(id) === 'source' ? { isOriginal: true } : {}),
          title: summary.title || summary.id,
        })
      );
      hostsById.set(id, hosts);
      if (!contentById.has(id)) {
        contentById.set(id, rootValue);
      }
    }

    for (const portal of portals) {
      if (seenInDoc.has(portal.id)) continue;
      seenInDoc.add(portal.id);
      const hosts = hostsById.get(portal.id) ?? [];

      hosts.push(
        Object.freeze({
          documentId: summary.id,
          ...(docPortalRole.get(portal.id) === 'source'
            ? { isOriginal: true }
            : {}),
          title: summary.title || summary.id,
        })
      );
      hostsById.set(portal.id, hosts);
    }
  }

  const nextEntries = new Map<string, WorkspaceTransclusionEntry>();
  const allIds = new Set<string>([...hostsById.keys(), ...canonical.keys()]);
  const keyParts: string[] = [];

  for (const id of [...allIds].sort()) {
    const hosts = hostsById.get(id) ?? [];
    const rec = canonical.get(id);

    if (hosts.length === 0 && !rec) continue;
    if (hosts.length === 0 && rec && rec.status === 'ready') continue;

    const content = rec?.content ?? contentById.get(id);

    if (!content) continue;
    const rev = rec?.revision ?? 1;
    const status = rec?.status ?? 'ready';
    const sourceUrl = rec?.sourceUrl ?? sourceUrlById.get(id);
    const frozenHosts = mergeTransclusionHosts(hosts);

    nextEntries.set(
      id,
      Object.freeze({
        content,
        hosts: frozenHosts,
        id,
        revision: rev,
        ...(sourceUrl !== undefined ? { sourceUrl } : {}),
        status,
      })
    );
    keyParts.push(
      `${id}:${rev}:${status}:${sourceUrl ?? ''}:${frozenHosts
        .map((h) => `${h.documentId}:${h.isOriginal ? 1 : 0}:${h.title}`)
        .join(',')}`
    );
  }

  return {
    entries: nextEntries,
    key: keyParts.join('|'),
  };
};

export const attachWorkspaceTransclusion = <
  TEditor extends EditorRuntimeCarrier,
>(
  ctx: Readonly<{
    canMutateEditor?: (editor: Editor) => boolean;
    canonical: ReadonlyMap<string, CanonicalRecord>;
    cfg: ResolvedNodeConfig;
    isDisposed: () => boolean;
    isMutable: (editor: Editor) => boolean;
    maxCycleDepth: number;
    rebuildSnapshot: (forceNotify?: boolean) => void;
    recordCanonical: (
      id: string,
      content: readonly Descendant[],
      extra?: Readonly<{
        sourceDocId?: DocId;
        sourceUrl?: DocUrl;
        status?: 'ready' | 'unavailable';
      }>
    ) => CanonicalRecord;
    seedDoc: (docId: DocId, reconcileFromCanonical: boolean) => void;
    trackHandle: (docId: DocId) => void;
    workspace: Workspace<TEditor>;
  }>,
  input: AttachWorkspaceTransclusionInput
): AttachWorkspaceTransclusionResult => {
  const {
    canMutateEditor,
    canonical,
    cfg,
    isDisposed,
    isMutable,
    maxCycleDepth,
    rebuildSnapshot,
    recordCanonical,
    seedDoc,
    trackHandle,
    workspace,
  } = ctx;

  if (isDisposed()) {
    return { ok: false, reason: 'target-unavailable' };
  }
  if (input.targetDocId === input.sourceDocId) {
    return { ok: false, reason: 'cycle' };
  }

  const cycleBudget = clampInt(
    input.maxDepth ?? maxCycleDepth,
    1,
    DEFAULT_CYCLE_TRAVERSAL_BUDGET
  );
  const cycleCheck = hasEmbedPath(
    workspace as unknown as Workspace<EditorRuntimeCarrier>,
    input.sourceDocId,
    input.targetDocId,
    cfg,
    cycleBudget
  );

  if (cycleCheck === 'cycle') {
    return { ok: false, reason: 'cycle' };
  }
  if (cycleCheck === 'exceeded') {
    return { ok: false, reason: 'max-depth-exceeded' };
  }
  if (
    workspace.graph.wouldCreateCycle(input.targetDocId, input.sourceDocId, {
      kind: 'embed',
      maxDepth: cycleBudget,
    })
  ) {
    return { ok: false, reason: 'cycle' };
  }

  const sourceHandle = workspace.doc(input.sourceDocId);
  const targetHandle = workspace.doc(input.targetDocId);
  const sourceEditor = sourceHandle.editor() as unknown as Editor | null;
  const targetEditor = targetHandle.editor() as unknown as Editor | null;

  if (!sourceEditor) return { ok: false, reason: 'source-unavailable' };
  if (!targetEditor || !isMutable(targetEditor)) {
    return { ok: false, reason: 'target-unavailable' };
  }

  const scope: TransclusionScope = input.scope ?? 'block';
  const derivedId =
    input.id ?? deriveTransclusionId(input.sourceDocId, scope, input.blockId);

  if (!isValidTransclusionId(derivedId)) {
    return { ok: false, reason: 'invalid-id' };
  }

  const docUrl = formatDocUrl(
    input.blockId !== undefined
      ? { blockId: input.blockId, id: input.sourceDocId }
      : { id: input.sourceDocId }
  );

  // Prevent binding one shared ID to two unrelated source URLs.
  const existingCanonical = canonical.get(derivedId);

  if (existingCanonical?.sourceUrl && existingCanonical.sourceUrl !== docUrl) {
    return { ok: false, reason: 'source-conflict' };
  }

  const sourceValue = sourceEditor.read.value();
  const rootKey = toTransclusionRootKey(derivedId, cfg);
  const existingSourceRoot = readRoot(sourceValue.roots, rootKey);
  let content: Value;

  if (existingSourceRoot) {
    content = cloneValue(existingSourceRoot);
  } else if (input.blockId !== undefined) {
    const blocks = collectDocBlocksById(sourceValue, cfg);
    const found = blocks.get(input.blockId);

    if (!found) return { ok: false, reason: 'source-block-not-found' };
    content = [cloneValue(found.node)] as Value;
  } else {
    const nonPortalBlocks = sourceValue.children.filter(
      (node) => !ElementApi.isElement(node) || node.type !== cfg.elementType
    );

    content =
      nonPortalBlocks.length > 0
        ? cloneValue(nonPortalBlocks)
        : emptyParagraph(cfg.paragraphType);
  }

  const sourceTitle = sourceHandle.summary()?.title ?? input.sourceDocId;

  recordCanonical(derivedId, content, {
    sourceDocId: input.sourceDocId,
    sourceUrl: docUrl,
    status: 'ready',
  });

  const attached = attachTransclusionPortal(targetEditor, {
    ...(input.at ? { at: input.at } : {}),
    canMutate: canMutateEditor,
    config: cfg,
    content,
    docUrl,
    id: derivedId,
    sourceTitle,
    transclusionRole: 'embed',
    transclusionScope: scope,
  });

  if (!attached) return { ok: false, reason: 'target-unavailable' };

  trackHandle(input.sourceDocId);
  trackHandle(input.targetDocId);
  seedDoc(input.targetDocId, false);
  rebuildSnapshot();

  return { docUrl, id: derivedId, ok: true };
};

export const detachAllWorkspaceTransclusions = <
  TEditor extends EditorRuntimeCarrier,
>(
  ctx: Readonly<{
    canMutateEditor?: (editor: Editor) => boolean;
    canonical: Map<string, CanonicalRecord>;
    cfg: ResolvedNodeConfig;
    getEditor: (docId: DocId) => Editor | null;
    isDisposed: () => boolean;
    isMutable: (editor: Editor) => boolean;
    rebuildSnapshot: (forceNotify?: boolean) => void;
    transformDetachedBody?: (
      nodes: readonly Descendant[]
    ) => readonly Descendant[];
    workspace: Workspace<TEditor>;
  }>,
  id: string
): void => {
  const {
    canMutateEditor,
    canonical,
    cfg,
    getEditor,
    isDisposed,
    isMutable,
    rebuildSnapshot,
    transformDetachedBody,
    workspace,
  } = ctx;

  if (isDisposed() || !isValidTransclusionId(id)) return;

  for (const summary of workspace.list()) {
    const editor = getEditor(summary.id);

    if (!editor || !isMutable(editor)) continue;
    const portals = collectDocPortals(editor.read.value(), cfg)
      .filter((portal) => portal.id === id)
      .sort((a, b) => {
        if ((a.root ?? '') !== (b.root ?? '')) {
          return (a.root ?? '').localeCompare(b.root ?? '');
        }

        return comparePathsDesc(a.path, b.path);
      });

    for (const portal of portals) {
      detachTransclusionPortal(
        editor,
        portal.root !== undefined
          ? { path: portal.path, root: portal.root }
          : portal.path,
        {
          canMutate: canMutateEditor,
          config: cfg,
          transformBody: transformDetachedBody,
        }
      );
    }
  }

  canonical.delete(id);
  rebuildSnapshot(true);
};
