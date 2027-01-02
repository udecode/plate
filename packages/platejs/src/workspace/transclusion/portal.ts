import {
  type Block,
  type Editor,
  type ElementNode,
  elementOf,
  hasRoot,
  type NodeJSON,
  type Reader,
  replace,
  rootsCreate,
  rootsDelete,
  span,
} from '../../core';
import { type DocId, type DocUrl, formatDocUrl, parseDocUrl } from '../types';
import { blocksIn, copyBlocks, endOf, isRootOf, readRoot } from './body';
import {
  isValidTransclusionRole,
  isValidTransclusionScope,
  readTransclusionId,
  resolveNodeConfig,
  toTransclusionRootKey,
  type TransclusionNodeConfig,
  type TransclusionRole,
  type TransclusionScope,
} from './keys';

/** Path to a portal in the document, or in one of its roots. */
export type TransclusionLocation =
  | readonly number[]
  | Readonly<{ path: readonly number[]; root?: string }>;

/** What a new portal shows and where it goes. */
export interface AttachTransclusionPortalInput {
  /** Path of the block that the portal goes before. The default is the end of the document. */
  readonly at?: readonly number[];
  readonly config?: TransclusionNodeConfig;
  /** Body to start with, when the document does not have this transclusion yet. */
  readonly content?: readonly NodeJSON[];
  readonly docUrl?: string;
  readonly id: string;
  /** Roots that the body uses. One that the document has already stays as it is. */
  readonly roots?: Readonly<Record<string, readonly NodeJSON[]>>;
  readonly sourceTitle?: string;
  readonly transclusionRole?: TransclusionRole;
  readonly transclusionScope?: TransclusionScope;
}

/** How a portal turns into plain blocks. */
export interface DetachTransclusionPortalOptions {
  readonly config?: TransclusionNodeConfig;
  readonly paragraphType?: string;
  /** Keeps the change out of the undo history, for a detach that another tab or person made. */
  readonly skipHistory?: boolean;
  readonly transformBody?: (nodes: readonly NodeJSON[]) => readonly NodeJSON[];
}

/** A document that shows a transclusion. */
export interface WorkspaceTransclusionHost<TDocId extends string = DocId> {
  readonly documentId: TDocId;
  readonly isOriginal?: boolean;
  readonly title: string;
}

/** What a portal node says about its transclusion. */
export interface TransclusionPortalInfo {
  readonly docUrl?: DocUrl;
  readonly id: string;
  readonly originDocId?: DocId;
  readonly role?: TransclusionRole;
  readonly scope?: TransclusionScope;
  readonly sourceTitle?: string;
}

/** The open document and the source document, which a list of hosts may lack. */
export interface MergeTransclusionHostsOptions<TDocId extends string = DocId> {
  readonly active?: Readonly<{
    documentId: TDocId;
    isOriginal?: boolean;
    title?: string;
  }>;
  readonly origin?: Readonly<{ documentId: TDocId; title?: string }>;
}

/** Reads a portal node, or returns null for any other node. */
export function readTransclusionPortal(
  node: unknown,
  activeDocId?: string,
  config?: TransclusionNodeConfig
): TransclusionPortalInfo | null {
  const id = readTransclusionId(node, config);
  if (!id) return null;
  const { docUrl, sourceTitle, transclusionRole, transclusionScope } =
    node as ElementNode;
  const origin = typeof docUrl === 'string' ? parseDocUrl(docUrl) : null;
  const role =
    origin && origin.id !== activeDocId
      ? 'embed'
      : isValidTransclusionRole(transclusionRole)
        ? transclusionRole
        : origin
          ? 'source'
          : null;
  return Object.freeze({
    id,
    ...(origin ? { docUrl: formatDocUrl(origin), originDocId: origin.id } : {}),
    ...(role ? { role } : {}),
    ...(isValidTransclusionScope(transclusionScope)
      ? { scope: transclusionScope }
      : {}),
    ...(typeof sourceTitle === 'string' && sourceTitle ? { sourceTitle } : {}),
  });
}

/** The nodes next to each other at the end of a path, or null when nothing is there. */
function siblingsAt(reader: Reader, path: readonly number[], root?: string) {
  let nodes = blocksIn(reader, root);
  for (const index of path.slice(0, -1)) {
    const node = nodes[index];
    if (!node) return null;
    nodes = node.inside();
  }
  return nodes;
}

/** The portals of a document, in document order. */
export function findPortals(
  editor: Editor,
  config?: TransclusionNodeConfig
): ReadonlyArray<Block & { readonly id: string }> {
  const { doc } = editor.state;
  const portals: Array<Block & { readonly id: string }> = [];
  for (const root of [undefined, ...doc.roots()]) {
    for (const [key, , node] of doc.nodes(span(0, doc.size(root), root))) {
      const id = readTransclusionId(node, config);
      const block = id && elementOf(editor, key);
      if (id && block) portals.push({ ...block, id });
    }
  }
  return portals;
}

/** Inserts a portal, and its body when the document does not have it yet. */
export function attachTransclusionPortal(
  editor: Editor,
  input: AttachTransclusionPortalInput
): boolean {
  const { at, content, docUrl, id, sourceTitle } = input;
  if (!id) return false;
  const { elementType, paragraphType, rootSlot } = resolveNodeConfig(
    input.config
  );
  const rootKey = toTransclusionRootKey(id, input.config);
  const portal: ElementNode = {
    childRoots: { [rootSlot]: rootKey },
    children: [{ text: '' }],
    ...(docUrl ? { docUrl } : {}),
    ...(sourceTitle ? { sourceTitle } : {}),
    ...(input.transclusionRole
      ? { transclusionRole: input.transclusionRole }
      : {}),
    ...(input.transclusionScope
      ? { transclusionScope: input.transclusionScope }
      : {}),
    type: elementType,
  };
  const commit = editor.update((tx) => {
    const siblings = siblingsAt(tx, at ?? []);
    const index = Math.max(0, at?.at(-1) ?? Number.POSITIVE_INFINITY);
    if (!siblings?.length) tx.refuse('transclusion-path-not-found');
    else {
      if (!hasRoot(tx, rootKey)) {
        rootsCreate(
          tx,
          rootKey,
          content?.length
            ? content
            : [{ children: [{ text: '' }], type: paragraphType }]
        );
      }
      for (const [name, nodes] of Object.entries(input.roots ?? {})) {
        if (!hasRoot(tx, name)) rootsCreate(tx, name, nodes);
      }
      const pos = siblings[index]?.pos ?? endOf(siblings);
      replace(tx, pos, pos, undefined, [portal]);
    }
  });
  return commit !== null;
}

/**
 * Puts the body of a transclusion in place of some of its portals, and deletes the root with the last one. Each portal
 * gets a copy with ids and roots of its own.
 */
export function inlinePortals(
  editor: Editor,
  id: string,
  portals: readonly Block[],
  options?: DetachTransclusionPortalOptions
): boolean {
  const { config, transformBody } = options ?? {};
  const rootKey = toTransclusionRootKey(id, config);
  const read = (name: string) => readRoot(editor, name);
  const blocks = read(rootKey);
  const body: readonly NodeJSON[] =
    blocks.length > 0
      ? blocks
      : [
          {
            children: [{ text: '' }],
            type:
              options?.paragraphType ?? resolveNodeConfig(config).paragraphType,
          },
        ];
  const inlined = transformBody ? transformBody(body) : body;
  // A portal in the body itself goes away with the body.
  const placed = portals.filter(({ root }) => root !== rootKey);
  const isLast =
    placed.length >=
    findPortals(editor, config).filter(
      (portal) => portal.id === id && portal.root !== rootKey
    ).length;
  const copies = placed.map(({ at, end, root }, index) => ({
    ...copyBlocks(inlined, read, isLast && index === 0, config),
    at,
    end,
    root,
  }));
  const commit = editor.update(
    (tx) => {
      for (const { at, content, end, root } of copies.toReversed()) {
        replace(tx, at, end + 1, root, content);
      }
      for (const { roots } of copies) {
        for (const [name, nodes] of Object.entries(roots)) {
          rootsCreate(tx, name, nodes);
        }
      }
      if (!isLast) return;
      for (const name of tx.state.doc.roots()) {
        if (isRootOf(name, id, config)) rootsDelete(tx, name);
      }
    },
    options?.skipHistory ? { save: false } : undefined
  );
  return commit !== null;
}

/** Puts the body of a transclusion in place of a portal, and deletes the body's root with the last portal to it. */
export function detachTransclusionPortal(
  editor: Editor,
  location: TransclusionLocation,
  options?: DetachTransclusionPortalOptions
): boolean {
  const { path, root } =
    'path' in location ? location : { path: location, root: undefined };
  const placed = siblingsAt(editor, path, root)?.[path.at(-1) ?? -1];
  const id = readTransclusionId(placed?.node, options?.config);
  const portal = placed && id ? elementOf(editor, placed.key) : null;
  return !!portal && !!id && inlinePortals(editor, id, [portal], options);
}

/** Lists each host once, with the open document and the source document among them. */
export function mergeTransclusionHosts<TDocId extends string = DocId>(
  hosts: ReadonlyArray<WorkspaceTransclusionHost<TDocId>>,
  options?: MergeTransclusionHostsOptions<TDocId>
): ReadonlyArray<WorkspaceTransclusionHost<TDocId>> {
  const { active, origin } = options ?? {};
  const merged = new Map<TDocId, Required<WorkspaceTransclusionHost<TDocId>>>();
  const add = (
    { documentId, title }: Readonly<{ documentId: TDocId; title?: string }>,
    isOriginal: boolean | undefined
  ) => {
    const known = merged.get(documentId);
    merged.set(documentId, {
      documentId,
      isOriginal: isOriginal ?? known?.isOriginal ?? false,
      title: title || (known?.title ?? documentId),
    });
  };
  for (const host of hosts) {
    add(host, origin ? false : host.isOriginal || undefined);
  }
  if (origin) add(origin, true);
  if (active) add(active, active.isOriginal);
  return [...merged.values()];
}
