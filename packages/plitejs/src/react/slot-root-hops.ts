import {
  type Descendant,
  type Element,
  ElementApi,
  type NodeKey,
  type Path,
  type RootKey,
} from '..';
import { withEditorRootChildren } from '../core/draft-selection';
import {
  getEditorDocumentRoots,
  getLiveNode,
} from '../core/state-live-queries';
import { getNodeKey, getPathByNodeKey } from '../core/state-snapshots';
import type { Editor } from '../interfaces/editor';
import { isDocumentRootKey } from '../internal/root-location';

export const readDescendantAtPath = (
  children: readonly Descendant[] | undefined,
  path: Path
): Descendant | undefined => {
  let node: Descendant | undefined;
  let nodes = children;

  for (const index of path) {
    node = nodes?.[index];
    nodes = node && ElementApi.isElement(node) ? node.children : undefined;
  }

  return node;
};

export const readElementSlotRoot = (
  node: unknown,
  slot: string
): RootKey | null => {
  const childRoots =
    node &&
    ElementApi.isElement(node) &&
    typeof node.childRoots === 'object' &&
    node.childRoots !== null
      ? (node.childRoots as Readonly<Record<string, unknown>>)
      : null;
  const bound =
    childRoots && Object.hasOwn(childRoots, slot) ? childRoots[slot] : null;

  return typeof bound === 'string' && isDocumentRootKey(bound) ? bound : null;
};

export const readSlotOwnerInRoot = (
  owner: Editor,
  root: RootKey,
  at: NodeKey | Path
): Readonly<{ key: NodeKey; node: Element; path: Path }> | null => {
  if (!Object.hasOwn(getEditorDocumentRoots(owner), root)) return null;

  return withEditorRootChildren(owner, root, () => {
    const path = typeof at === 'string' ? getPathByNodeKey(owner, at) : at;

    if (!path) return null;

    const node = getLiveNode(owner, path);
    const key = typeof at === 'string' ? at : getNodeKey(owner, path);

    return key && node && ElementApi.isElement(node)
      ? { key, node, path }
      : null;
  });
};

export const resolveSlotHopInRoot = (
  owner: Editor,
  root: RootKey,
  ownerKey: NodeKey,
  slot: string
): Readonly<{
  key: NodeKey;
  node: Element;
  path: Path;
  root: RootKey;
}> | null => {
  const entry = readSlotOwnerInRoot(owner, root, ownerKey);
  const childRoot = entry ? readElementSlotRoot(entry.node, slot) : null;

  return entry && childRoot ? { ...entry, root: childRoot } : null;
};
