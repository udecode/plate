import {
  type Anchor,
  type Doc,
  type Editor,
  type ElementNode,
  hasRoot,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  type Reader,
  replace,
  rootsCreate,
  rootsDelete,
  span,
  stateOf,
} from '../../core';
import { nanoid } from '../../core/nanoid';
import { sameValue } from '../value-utils.internal';
import {
  parseTransclusionRootKey,
  toTransclusionRootKey,
  type TransclusionNodeConfig,
} from './keys';

/** Named roots with their blocks. */
export type Roots = Readonly<Record<string, readonly NodeJSON[]>>;

/** Blocks, and the roots that they use. A portal in them has its body elsewhere, as a transclusion of its own. */
export interface Content {
  readonly content: readonly ElementNode[];
  readonly roots: Roots;
}

type PlacedNode = ReturnType<Doc['blocks']>[number];

/** Where a document holds the content of a transclusion: in a root, or as blocks of its own. */
export interface Body {
  /** The source block, when the content is blocks of the document that start with it. */
  readonly blockId?: string;
  readonly blocks: readonly PlacedNode[];
  readonly editor: Editor;
  readonly root?: string;
}

/** The blocks of an open document that belong to a block which others show. */
export interface Region {
  readonly keys: readonly NodeKey[];
  /** The block after them. One that moves past it has left. */
  readonly next?: NodeKey;
  /** Follows their text, so that it finds the other half of a split. */
  readonly text: Anchor | null;
}

const usedRoots = new WeakMap<NodeJSON, readonly string[]>();
/** The roots that a node uses, with everything in it. Nodes of a document never change, so it reads each one once. */
function rootsIn(node: NodeJSON): readonly string[] {
  if (!isElementNode(node)) return [];
  let names = usedRoots.get(node);
  if (!names) {
    names = [
      ...Object.values(node.childRoots ?? {}),
      ...node.children.flatMap(rootsIn),
    ];
    usedRoots.set(node, names);
  }
  return names;
}

/** The roots that nodes use, and that those roots use in turn. */
export function findRoots(
  nodes: readonly NodeJSON[],
  read: (name: string) => readonly NodeJSON[] | undefined,
  isWanted: (name: string) => boolean,
  found: Record<string, readonly NodeJSON[]> = {}
): Roots {
  for (const name of nodes.flatMap(rootsIn)) {
    const body =
      isWanted(name) && !Object.hasOwn(found, name) ? read(name) : undefined;
    if (!body?.length) continue;
    found[name] = body;
    findRoots(body, read, isWanted, found);
  }
  return found;
}

/** Gives nodes other root names, and other ids. A node without any stays the same object. */
const rename = <T extends NodeJSON>(
  nodes: readonly T[],
  toRoot: (name: string) => string,
  toId?: () => string
): T[] =>
  nodes.map((node) => {
    if (!isElementNode(node) || (!toId && rootsIn(node).length === 0)) {
      return node;
    }
    return {
      ...node,
      ...(toId && node.id ? { id: toId() } : {}),
      ...(node.childRoots
        ? {
            childRoots: Object.fromEntries(
              Object.entries(node.childRoots).map(([slot, name]) => [
                slot,
                toRoot(name),
              ])
            ),
          }
        : {}),
      children: rename(node.children, toRoot, toId),
    };
  });

/** Gives content other names for its roots, and other ids. */
export const renameContent = (
  { content, roots }: Content,
  toRoot: (name: string) => string,
  toId?: () => string
): Content => ({
  content: rename(content, toRoot, toId),
  roots: Object.fromEntries(
    Object.entries(roots).map(([name, nodes]) => [
      toRoot(name),
      rename(nodes, toRoot, toId),
    ])
  ),
});

/** A document has these roots only for a transclusion, so their prefix keeps them apart from its own. */
const OWNED_ROOT = 'transcluded:';

/** Whether a root has the body of a transclusion, or something that the body uses. */
export const isRootOf = (
  name: string,
  id: string,
  config?: TransclusionNodeConfig
): boolean =>
  name === toTransclusionRootKey(id, config) ||
  name.startsWith(`${OWNED_ROOT}${id}:`);

/**
 * Translates root names between a document that shows a transclusion and its source, which has none to translate.
 * Portals to other transclusions have one name everywhere.
 */
export function rootNames(
  id: string,
  docId: string | null,
  config?: TransclusionNodeConfig
) {
  const owned = `${OWNED_ROOT}${id}:`;
  // Roots that somebody adds in a mirror have the name of that document in all others.
  const added = `doc:${docId}:`;
  const swap = (from: string, to: string) => (name: string) => {
    if (!docId || parseTransclusionRootKey(name, config)) return name;
    return name.startsWith(from) ? name.slice(from.length) : to + name;
  };
  return { toLocal: swap(added, owned), toShared: swap(owned, added) };
}

/**
 * Copies blocks within one document or slice, where an id and a root have one place only. The original keeps them, and
 * any other copy gets its own. Portals to one body can be many, so they stay as they are.
 */
export function copyBlocks(
  nodes: readonly NodeJSON[],
  read: (name: string) => readonly NodeJSON[] | undefined,
  isOriginal: boolean,
  config?: TransclusionNodeConfig
): Content {
  const content = nodes.filter(isElementNode);
  const roots = findRoots(
    content,
    read,
    (name) =>
      !parseTransclusionRootKey(name, config) &&
      (!isOriginal || name.startsWith(OWNED_ROOT))
  );
  const names = new Map(Object.keys(roots).map((name) => [name, nanoid()]));
  return renameContent(
    { content, roots },
    (name) => names.get(name) ?? name,
    isOriginal ? undefined : () => nanoid()
  );
}

/** All blocks of a root, or of the document itself. A root that is not there has none. */
export function blocksIn(reader: Reader, root?: string): readonly PlacedNode[] {
  if (root && !hasRoot(reader, root)) return [];
  const { doc } = stateOf(reader);
  return doc.blocks(span(0, doc.size(root), root));
}

/** The blocks of a document that touch a range. */
export const blocksAt = (
  { state: { doc } }: Editor,
  from: number,
  to = doc.size()
): readonly PlacedNode[] =>
  from < doc.size() ? doc.blocks(span(from, Math.min(to, doc.size()))) : [];

/** The position after some blocks. */
export const endOf = (blocks: readonly PlacedNode[]): number => {
  const last = blocks.at(-1);
  return last ? last.pos + last.size : 0;
};

export const elementsOf = (blocks: readonly PlacedNode[]): ElementNode[] =>
  blocks.map(({ node }) => node).filter(isElementNode);

/** The content of a root. Without the document or the root there is none. */
export const readRoot = (
  reader: Reader | null,
  name: string
): readonly ElementNode[] => (reader ? elementsOf(blocksIn(reader, name)) : []);

/** `before` tells which blocks belonged to the source block when the document was not open yet. */
export function readRegion(
  editor: Editor,
  blockId: string,
  region: Region | undefined,
  before: readonly NodeJSON[]
): readonly PlacedNode[] | null {
  const { doc } = editor.state;
  const posOf = (key: NodeKey) => {
    const at = doc.node(key)?.at;
    return at && at.root === undefined ? at.pos : -1;
  };
  const source = doc.byId(blockId);
  const start = source ? posOf(source) : -1;
  if (start < 0) return null;
  const last = Math.max(
    start,
    ...(region?.keys ?? []).map(posOf),
    ...(region?.text
      ? doc.locate(region.text).pieces.map(({ focus }) => focus.pos)
      : [])
  );
  const blocks = blocksAt(editor, start, region && last + 1);
  const end = blocks.findIndex(({ key, node }, index) => {
    if (index === 0) return false;
    if (region) return key === region.next;
    const was = before[index];
    return !sameValue(node, was) && (!was?.id || node.id !== was.id);
  });
  return end === -1 ? blocks : blocks.slice(0, end);
}

export function regionOf(
  editor: Editor,
  blocks: readonly PlacedNode[]
): Region | null {
  const [first] = blocks;
  if (!first) return null;
  const end = endOf(blocks);
  const [next] = blocksAt(editor, end, end + 1);
  // Enter at the end starts a block of the document, so only what is between the edges counts.
  const from = first.pos + 1;
  return {
    keys: blocks.map(({ key }) => key),
    ...(next ? { next: next.key } : {}),
    text: from < end - 1 ? editor.state.doc.anchor(span(from, end - 1)) : null,
  };
}

/** Reads blocks with the roots that they use, and gives those roots other names. */
export const readContent = (
  reader: Reader | null,
  content: readonly ElementNode[],
  toRoot: (name: string) => string,
  config?: TransclusionNodeConfig
): Content =>
  renameContent(
    {
      content,
      roots: findRoots(
        content,
        (name) => readRoot(reader, name),
        (name) => !parseTransclusionRootKey(name, config)
      ),
    },
    toRoot
  );

/** The edit that turns blocks into others. It leaves equal ones at both ends, so that a caret in them stays. */
function diffBlocks(
  blocks: readonly PlacedNode[],
  next: readonly NodeJSON[]
): Readonly<{ from: number; insert: readonly NodeJSON[]; to: number }> | null {
  if (blocks.length === 0 || next.length === 0) return null;
  const shorter = Math.min(blocks.length, next.length);
  let head = 0;
  while (head < shorter && sameValue(blocks[head]?.node, next[head])) head += 1;
  if (head === blocks.length && head === next.length) return null;
  let tail = 0;
  while (
    tail < shorter - head &&
    sameValue(blocks.at(-1 - tail)?.node, next.at(-1 - tail))
  ) {
    tail += 1;
  }
  const end = endOf(blocks);
  return {
    from: blocks[head]?.pos ?? end,
    insert: next.slice(head, next.length - tail),
    to: blocks[blocks.length - tail]?.pos ?? end,
  };
}

/**
 * Writes content to a document. `bodies` are for portals to transclusions that it does not have yet. What a mirror has
 * only for its old blocks goes away with them.
 */
export function writeBody(
  { blocks, editor, root }: Body,
  next: Content,
  bodies: Roots,
  isSource: boolean,
  config?: TransclusionNodeConfig
): boolean {
  const edits = [
    { edit: diffBlocks(blocks, next.content), root },
    ...Object.entries(next.roots).map(([name, nodes]) => ({
      edit: diffBlocks(blocksIn(editor, name), nodes),
      root: name,
    })),
  ];
  const missing = Object.entries({ ...bodies, ...next.roots }).filter(
    ([name]) => !hasRoot(editor, name)
  );
  if (missing.length === 0 && edits.every(({ edit }) => !edit)) return false;
  const owned = isSource
    ? {}
    : findRoots(
        elementsOf(blocks),
        (name) => readRoot(editor, name),
        (name) =>
          name.startsWith(OWNED_ROOT) ||
          !!parseTransclusionRootKey(name, config)
      );
  const commit = editor.update(
    (tx) => {
      for (const { edit, root: name } of edits) {
        if (edit) replace(tx, edit.from, edit.to, name, edit.insert);
      }
      for (const [name, nodes] of missing) rootsCreate(tx, name, nodes);
      const others = [undefined, ...tx.state.doc.roots()].filter(
        (name) => !name || !Object.hasOwn(owned, name)
      );
      const used = findRoots(
        others.flatMap((name) => elementsOf(blocksIn(tx, name))),
        (name) => readRoot(tx, name),
        () => true
      );
      for (const name of Object.keys(owned)) {
        if (!Object.hasOwn(used, name)) rootsDelete(tx, name);
      }
    },
    { save: false }
  );
  return commit !== null;
}
