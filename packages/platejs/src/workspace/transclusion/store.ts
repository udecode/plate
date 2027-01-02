import {
  type Editor,
  type ElementNode,
  hasRoot,
  isElementNode,
  type NodeJSON,
} from '../../core';
import { nanoid } from '../../core/nanoid';
import { type DocId, type DocUrl, formatDocUrl, parseDocUrl } from '../types';
import { sameValue } from '../value-utils.internal';
import {
  blocksAt,
  blocksIn,
  type Body,
  type Content,
  elementsOf,
  endOf,
  findRoots,
  readContent,
  readRegion,
  type Region,
  regionOf,
  renameContent,
  rootNames,
  type Roots,
  writeBody,
} from './body';
import { type DocCatalog, readDocGraph } from './graph';
import {
  parseTransclusionRootKey,
  toTransclusionRootKey,
  type TransclusionNodeConfig,
  type TransclusionScope,
} from './keys';
import {
  attachTransclusionPortal,
  type DetachTransclusionPortalOptions,
  findPortals,
  inlinePortals,
  mergeTransclusionHosts,
  type WorkspaceTransclusionHost,
} from './portal';

/** Which content of one document to show in another. */
export interface AttachWorkspaceTransclusionInput {
  readonly at?: readonly number[];
  /** Source block, or the id of a transclusion that the source document has. Without it, the whole document. */
  readonly blockId?: string;
  readonly id?: string;
  readonly scope?: TransclusionScope;
  readonly sourceDocId: DocId;
  readonly targetDocId: DocId;
}

/** Outcome of an attach, with the reason when nothing was inserted. */
export type AttachWorkspaceTransclusionResult =
  | Readonly<{ docUrl: DocUrl; id: string; ok: true }>
  | Readonly<{
      ok: false;
      reason:
        | 'cycle'
        | 'invalid-id'
        | 'source-block-not-found'
        | 'source-conflict'
        | 'source-unavailable'
        | 'target-unavailable';
    }>;

/** One transclusion: its content, and the documents that show it. */
export interface WorkspaceTransclusionEntry {
  readonly content: readonly ElementNode[];
  readonly hosts: readonly WorkspaceTransclusionHost[];
  readonly id: string;
  readonly revision: number;
  /** Roots that the content uses, with the names that the source has for them. */
  readonly roots: Readonly<Record<string, readonly NodeJSON[]>>;
  readonly sourceUrl?: DocUrl;
}

/** All transclusions between the documents of a catalog. It is the same object until one of them changes. */
export interface WorkspaceTransclusionSnapshot {
  readonly entries: ReadonlyMap<string, WorkspaceTransclusionEntry>;
  readonly revision: number;
}

/** Node names, and how a body turns into plain blocks when its transclusion ends. */
export interface WorkspaceTransclusionOptions {
  readonly config?: TransclusionNodeConfig;
  readonly transformDetachedBody?: DetachTransclusionPortalOptions['transformBody'];
}

/** Keeps the documents that share a transclusion the same. It follows edits by itself while it has a listener. */
export interface WorkspaceTransclusionController {
  readonly attach: (
    input: AttachWorkspaceTransclusionInput
  ) => AttachWorkspaceTransclusionResult;
  readonly destroy: () => void;
  /** Turns every portal to a transclusion into plain blocks, in all open documents. */
  readonly detachAll: (id: string) => void;
  readonly getHosts: (id: string) => readonly WorkspaceTransclusionHost[];
  readonly snapshot: () => WorkspaceTransclusionSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  /** Copies what a document has now to all others that show it. */
  readonly syncDoc: (docId: DocId) => void;
  /** Copies content to all documents that show a transclusion, but not to the one it comes from. */
  readonly syncRoot: (
    docId: DocId,
    id: string,
    content: readonly NodeJSON[]
  ) => readonly DocId[];
}

/** Content that a document embeds from another one: a block, a transclusion, or the whole document without an id. */
interface Origin {
  readonly blockId: string | null;
  readonly docId: DocId;
}

interface Source extends Origin {
  /** All mirrors of a source block share this, so what a split by one of them adds is part of it for all. */
  readonly regions: WeakMap<Editor, Region>;
}

interface Mirror {
  entry: WorkspaceTransclusionEntry;
  origin: Source | null;
  /** What each host had after its last sync. A host that differs from this has an edit to copy. */
  readonly seen: Map<DocId, Content>;
  /** The revision that each open editor has. An editor without one was opened after the last sync. */
  readonly synced: WeakMap<Editor, number>;
}

const sourceOf = ({ entry, origin }: Mirror): DocId | undefined =>
  origin?.docId ?? entry.hosts.find(({ isOriginal }) => isOriginal)?.documentId;

/** Whether a transclusion shows an origin. Without a source that is known, it can be any. */
function isOriginOf(mirror: Mirror, { blockId, docId }: Origin) {
  const sourceId = sourceOf(mirror);
  const { entry, origin } = mirror;
  return (
    !sourceId ||
    (sourceId === docId && (origin ? origin.blockId : entry.id) === blockId)
  );
}

/** Connects the synced blocks of all documents in a catalog, so that an edit in one shows in the others. */
export function createWorkspaceTransclusion(
  source: DocCatalog,
  options?: WorkspaceTransclusionOptions
): WorkspaceTransclusionController {
  const config = options?.config;
  const shared = config ? { config } : {};
  const mirrors = new Map<string, Mirror>();
  const listeners = new Set<() => void>();
  let snapshot: WorkspaceTransclusionSnapshot = {
    entries: new Map(),
    revision: 0,
  };
  let isChanged = false;
  let disconnect: (() => void) | null = null;
  /** The document that this controller writes to now. What follows from that write is copied after it. */
  let writing: DocId | null = null;

  const publish = () => {
    if (!isChanged) return;
    isChanged = false;
    snapshot = {
      entries: new Map([...mirrors].map(([id, { entry }]) => [id, entry])),
      revision: snapshot.revision + 1,
    };
    for (const listener of [...listeners]) listener();
  };
  const hostOf = (
    documentId: DocId,
    isOriginal: boolean
  ): WorkspaceTransclusionHost => ({
    documentId,
    isOriginal,
    title:
      source.list().find(({ id }) => id === documentId)?.title || documentId,
  });
  const shareOrigin = (origin: Origin): Source =>
    [...mirrors.values()].find(
      (mirror) => mirror.origin && isOriginOf(mirror, origin)
    )?.origin ?? { ...origin, regions: new WeakMap() };

  /** `before` is what the document had at the last sync, to find the blocks that belong to a source block. */
  const bodyOf = (
    docId: DocId,
    id: string,
    origin: Source | null,
    before: readonly ElementNode[]
  ): Body | null => {
    const editor = source.editor(docId);
    if (!editor) return null;
    const from = origin?.docId === docId ? origin : null;
    const blockId = from ? from.blockId : id;
    if (blockId === null) return { blocks: blocksIn(editor), editor };
    const root = toTransclusionRootKey(blockId, config);
    if (hasRoot(editor, root)) {
      return { blocks: blocksIn(editor, root), editor, root };
    }
    const blocks =
      from && readRegion(editor, blockId, from.regions.get(editor), before);
    return blocks && { blockId, blocks, editor };
  };
  const bodyIn = (docId: DocId, { entry, origin, seen }: Mirror) =>
    bodyOf(docId, entry.id, origin, (seen.get(docId) ?? entry).content);
  const namesIn = (docId: DocId, mirror: Mirror) =>
    rootNames(
      mirror.entry.id,
      docId === sourceOf(mirror) ? null : docId,
      config
    );
  /** The newest content, with the names that a host has for its roots. */
  const localize = (docId: DocId, mirror: Mirror): Content =>
    renameContent(mirror.entry, namesIn(docId, mirror).toLocal);
  const contentIn = (docId: DocId, mirror: Mirror, { blocks, editor }: Body) =>
    readContent(
      editor,
      elementsOf(blocks),
      namesIn(docId, mirror).toShared,
      config
    );
  const see = (mirror: Mirror, docId: DocId, body: Body) => {
    const { blockId, blocks, editor } = body;
    mirror.seen.set(docId, contentIn(docId, mirror, body));
    mirror.synced.set(editor, mirror.entry.revision);
    const region = blockId && regionOf(editor, blocks);
    if (region) mirror.origin?.regions.set(editor, region);
  };
  /** The bodies of the portals in some content, for a document that does not have them yet. */
  const bodiesFor = (docId: DocId, { content, roots }: Content): Roots => {
    const inner: Record<string, readonly NodeJSON[]> = {};
    return findRoots(
      [content, ...Object.values(roots)].flat(),
      (name) => {
        const id = parseTransclusionRootKey(name, config);
        const mirror = id ? mirrors.get(id) : null;
        if (!mirror) return inner[name];
        const local = localize(docId, mirror);
        Object.assign(inner, local.roots);
        return local.content;
      },
      () => true
    );
  };

  /** Writes the newest content to a host. */
  const write = (docId: DocId, mirror: Mirror): boolean => {
    const body = bodyIn(docId, mirror);
    if (!body) return false;
    const local = localize(docId, mirror);
    const { blockId: id, blocks, editor } = body;
    const after = editor.state.doc.size() - endOf(blocks);
    const [first, ...rest] = local.content;
    const content = first && id ? [{ ...first, id }, ...rest] : local.content;
    const outer = writing;
    writing = docId;
    let isWritten = false;
    try {
      isWritten = writeBody(
        body,
        { ...local, content },
        bodiesFor(docId, local),
        docId === sourceOf(mirror),
        config
      );
    } finally {
      writing = outer;
    }
    const now =
      isWritten && id
        ? {
            ...body,
            blocks: blocksAt(
              editor,
              blocks[0]?.pos ?? 0,
              editor.state.doc.size() - after
            ),
          }
        : bodyIn(docId, mirror);
    if (now) see(mirror, docId, now);
    return isWritten;
  };

  /** Makes content the newest, and copies it to every host but the one it comes from. */
  const push = (
    mirror: Mirror,
    from: DocId,
    content: Content
  ): readonly DocId[] => {
    const { entry } = mirror;
    mirror.entry = { ...entry, ...content, revision: entry.revision + 1 };
    isChanged = true;
    const body = bodyIn(from, mirror);
    if (body) see(mirror, from, body);
    const written = entry.hosts
      .map(({ documentId }) => documentId)
      .filter((docId) => docId !== from && write(docId, mirror));
    // What a write changed in a document can show in others, through a transclusion of its own.
    for (const docId of written) sync(docId);
    return written;
  };

  const setHosts = (
    mirror: Mirror,
    hosts: readonly WorkspaceTransclusionHost[]
  ) => {
    const { entry, origin } = mirror;
    mirror.entry = { ...entry, hosts };
    if (hosts.every(({ documentId }) => documentId === origin?.docId)) {
      mirrors.delete(entry.id);
    }
    isChanged = true;
  };
  /**
   * Learns which transclusions a document shows, and forgets a deleted one. Only a root that is new to the controller
   * costs a walk.
   */
  const track = (
    docId: DocId,
    isListed = () => source.list().some(({ id }) => id === docId)
  ) => {
    const editor = source.editor(docId);
    if (!editor && isListed()) return;
    const ids = new Set(
      editor?.state.doc
        .roots()
        .flatMap((key) => parseTransclusionRootKey(key, config) ?? [])
    );
    for (const [id, mirror] of mirrors) {
      const { entry, origin, seen } = mirror;
      const sourceId = sourceOf(mirror);
      const hosts = entry.hosts.filter((host) => host.documentId !== docId);
      const isHost = hosts.length < entry.hosts.length;
      if (editor && origin?.docId === docId) {
        ids.delete(id);
        if (!isHost) setHosts(mirror, [hostOf(docId, true), ...hosts]);
      } else if (isHost && !ids.delete(id)) {
        // What a deleted source had last tells whether a new one with its id has something else.
        if (docId !== sourceId) seen.delete(docId);
        setHosts(mirror, hosts);
      }
    }
    if (!editor || ids.size === 0) return;
    for (const { id, node } of findPortals(editor, config)) {
      if (!ids.delete(id)) continue;
      const url =
        typeof node.docUrl === 'string' ? parseDocUrl(node.docUrl) : null;
      const claim: Origin | null =
        url && url.id !== docId
          ? {
              blockId:
                url.blockId ??
                (node.transclusionScope === 'document' ? null : id),
              docId: url.id,
            }
          : null;
      const known = mirrors.get(id);
      // Its id is taken by other content, so a sync would write that over its own.
      if (known && claim && !isOriginOf(known, claim)) continue;
      const origin = known?.origin ?? (claim && shareOrigin(claim));
      const hosts = mergeTransclusionHosts([
        ...(known?.entry.hosts ?? []),
        ...(claim ? [hostOf(claim.docId, true)] : []),
        hostOf(docId, !claim && node.transclusionRole !== 'embed'),
      ]);
      isChanged = true;
      if (known) {
        known.origin = origin;
        known.entry = { ...known.entry, hosts };
        continue;
      }
      const mirror: Mirror = {
        entry: {
          content: [],
          hosts,
          id,
          revision: 1,
          roots: {},
          ...(url ? { sourceUrl: formatDocUrl(url) } : {}),
        },
        origin,
        seen: new Map(),
        synced: new WeakMap(),
      };
      const sourceId = origin?.docId ?? docId;
      for (const hostId of new Set([docId, sourceId])) {
        const body = bodyIn(hostId, mirror);
        if (!body) continue;
        mirror.entry = { ...mirror.entry, ...contentIn(hostId, mirror, body) };
        if (hostId === sourceId) see(mirror, hostId, body);
      }
      mirrors.set(id, mirror);
    }
  };
  const trackAll = () => {
    const listed = new Set(source.list().map(({ id }) => id));
    const hosts = [...mirrors.values()].flatMap(({ entry }) => entry.hosts);
    for (const id of new Set([
      ...listed,
      ...hosts.map(({ documentId }) => documentId),
    ])) {
      track(id, () => listed.has(id));
    }
    publish();
  };

  /** Copies the edit of one host to the others, or brings it up to date. */
  const settle = (docId: DocId, mirror: Mirror, isNamed: boolean) => {
    const body = bodyIn(docId, mirror);
    if (!body) return;
    const { entry, seen, synced } = mirror;
    const content = contentIn(docId, mirror, body);
    const last = seen.get(docId);
    const isNew = !synced.has(body.editor);
    // A mirror that was just opened may be an old copy. A source is one only when it still has what it had last, and
    // has anything else because somebody replaced it.
    const isEdited =
      isNew && (isNamed || docId !== sourceOf(mirror))
        ? isNamed
        : last
          ? !sameValue(last, content)
          : entry.revision === 1;
    const isNewest =
      sameValue(entry.content, content.content) &&
      sameValue(entry.roots, content.roots);
    if (isEdited) {
      if (isNewest) see(mirror, docId, body);
      else push(mirror, docId, content);
    } else if (
      synced.get(body.editor) !== entry.revision &&
      write(docId, mirror)
    ) {
      sync(docId);
    }
  };
  /** Copies the edits of a document to all others. `isNamed` is for one that somebody asked to copy, even an old one. */
  const sync = (docId: DocId, isNamed = false) => {
    track(docId);
    for (const mirror of [...mirrors.values()]) {
      const { hosts } = mirror.entry;
      if (!hosts.some(({ documentId }) => documentId === docId)) continue;
      for (const { documentId } of hosts) {
        const editor = documentId === docId ? null : source.editor(documentId);
        if (editor && mirror.synced.get(editor) !== mirror.entry.revision) {
          settle(documentId, mirror, false);
        }
      }
      settle(docId, mirror, isNamed);
    }
  };
  const connect = () => {
    disconnect = source.subscribe((id) => {
      const docId = id as DocId;
      if (docId === writing) return;
      sync(docId);
      publish();
    });
    trackAll();
    for (const { id } of source.list()) sync(id);
    publish();
  };

  return {
    attach: (input) => {
      const { blockId, id = nanoid(12), sourceDocId, targetDocId } = input;
      const refuse = (
        reason: Extract<
          AttachWorkspaceTransclusionResult,
          { ok: false }
        >['reason']
      ) => ({ ok: false, reason }) as const;
      if (!id || id.includes(':')) return refuse('invalid-id');
      if (
        sourceDocId === targetDocId ||
        readDocGraph(source).reaches(sourceDocId, targetDocId, 'embed')
      ) {
        return refuse('cycle');
      }
      if (!source.editor(sourceDocId)) return refuse('source-unavailable');
      const target = source.editor(targetDocId);
      if (!target) return refuse('target-unavailable');
      trackAll();
      const origin: Origin = { blockId: blockId ?? null, docId: sourceDocId };
      const known = mirrors.get(id);
      if (known && !isOriginOf(known, origin)) {
        return refuse('source-conflict');
      }
      const body = bodyOf(sourceDocId, id, shareOrigin(origin), []);
      if (!body) return refuse('source-block-not-found');
      const { content, roots } = readContent(
        body.editor,
        elementsOf(body.blocks),
        rootNames(id, targetDocId, config).toLocal,
        config
      );
      const docUrl = formatDocUrl({
        ...(blockId ? { blockId } : {}),
        id: sourceDocId,
      });
      const isAttached = attachTransclusionPortal(target, {
        ...(input.at ? { at: input.at } : {}),
        ...shared,
        content,
        docUrl,
        id,
        roots: { ...roots, ...bodiesFor(targetDocId, { content, roots }) },
        sourceTitle: hostOf(sourceDocId, true).title,
        transclusionRole: 'embed',
        transclusionScope: blockId ? (input.scope ?? 'block') : 'document',
      });
      if (!isAttached) return refuse('target-unavailable');
      sync(targetDocId);
      publish();
      return { docUrl, id, ok: true };
    },
    destroy: () => {
      disconnect?.();
      disconnect = null;
      listeners.clear();
      mirrors.clear();
    },
    detachAll: (id) => {
      trackAll();
      const hosts = mirrors.get(id)?.entry.hosts ?? [];
      const isDetached = hosts.map(({ documentId }) => {
        const editor = source.editor(documentId);
        if (!editor) return true;
        const portals = findPortals(editor, config).filter(
          (portal) => portal.id === id
        );
        const isInlined =
          portals.length === 0 ||
          inlinePortals(editor, id, portals, {
            ...shared,
            ...(options?.transformDetachedBody
              ? { transformBody: options.transformDetachedBody }
              : {}),
          });
        track(documentId);
        return isInlined;
      });
      // A document that refused still has its portals, so they stay connected.
      if (isDetached.every(Boolean) && mirrors.delete(id)) isChanged = true;
      publish();
    },
    getHosts: (id) => {
      trackAll();
      return mirrors.get(id)?.entry.hosts ?? [];
    },
    snapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      if (!disconnect) connect();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        disconnect?.();
        disconnect = null;
      };
    },
    syncDoc: (docId) => {
      trackAll();
      sync(docId, true);
      publish();
    },
    syncRoot: (docId, id, content) => {
      trackAll();
      const mirror = mirrors.get(id);
      if (!mirror) return [];
      const written = push(
        mirror,
        docId,
        readContent(
          source.editor(docId),
          content.filter(isElementNode),
          namesIn(docId, mirror).toShared,
          config
        )
      );
      publish();
      return written;
    },
  };
}
