import type { CommentAnchor } from '../../internal/comments/comment-anchor.internal';
import { rootKeyOf } from './comment-validation.internal';

export type UnresolvedAnchorIndex = Readonly<{
  clear: () => void;
  delete: (id: string) => boolean;
  forEach: (callback: (anchor: CommentAnchor, id: string) => void) => void;
  forEachRoot: (
    callback: (ids: ReadonlySet<string>, rootKey: string) => void
  ) => void;
  forRoot: (rootKey: string) => ReadonlySet<string> | undefined;
  forRootElement: (
    rootKey: string
  ) => ReadonlyMap<string, ReadonlySet<string>> | undefined;
  forRootElementWithContext: (
    rootKey: string
  ) => ReadonlyMap<string, ReadonlySet<string>> | undefined;
  get: (id: string) => CommentAnchor | undefined;
  has: (id: string) => boolean;
  keys: () => IterableIterator<string>;
  multiBlockForRoot: (rootKey: string) => ReadonlySet<string> | undefined;
  set: (id: string, anchor: CommentAnchor) => void;
  size: () => number;
}>;

const hasCrossBlockContext = (anchor: CommentAnchor): boolean =>
  Boolean(
    anchor.quote.prefix?.includes('\n') || anchor.quote.suffix?.includes('\n')
  );

export const createUnresolvedAnchorIndex = (): UnresolvedAnchorIndex => {
  const unresolvedAnchors = new Map<string, CommentAnchor>();
  const unresolvedByRoot = new Map<string, Set<string>>();
  const unresolvedByRootElement = new Map<string, Map<string, Set<string>>>();
  const contextByRootElement = new Map<string, Map<string, Set<string>>>();
  const multiBlockUnresolvedByRoot = new Map<string, Set<string>>();

  const indexElement = (
    target: Map<string, Map<string, Set<string>>>,
    rootKey: string,
    elementId: string,
    threadId: string
  ) => {
    let byElement = target.get(rootKey);
    if (!byElement) {
      byElement = new Map();
      target.set(rootKey, byElement);
    }
    let set = byElement.get(elementId);
    if (!set) {
      set = new Set();
      byElement.set(elementId, set);
    }
    set.add(threadId);
  };

  const unindexElement = (
    target: Map<string, Map<string, Set<string>>>,
    rootKey: string,
    elementId: string,
    threadId: string
  ) => {
    const byElement = target.get(rootKey);
    const set = byElement?.get(elementId);
    if (!set) return;
    set.delete(threadId);
    if (set.size === 0) byElement?.delete(elementId);
    if (byElement && byElement.size === 0) {
      target.delete(rootKey);
    }
  };

  const remove = (id: string) => {
    const existing = unresolvedAnchors.get(id);
    if (!existing) return false;
    unresolvedAnchors.delete(id);
    const rootKey = rootKeyOf(existing.root);
    const rootSet = unresolvedByRoot.get(rootKey);
    if (rootSet) {
      rootSet.delete(id);
      if (rootSet.size === 0) unresolvedByRoot.delete(rootKey);
    }
    unindexElement(
      unresolvedByRootElement,
      rootKey,
      existing.start.elementId,
      id
    );
    const withContext = hasCrossBlockContext(existing);
    if (withContext) {
      unindexElement(
        contextByRootElement,
        rootKey,
        existing.start.elementId,
        id
      );
    }
    if (existing.end.elementId !== existing.start.elementId) {
      unindexElement(
        unresolvedByRootElement,
        rootKey,
        existing.end.elementId,
        id
      );
      if (withContext) {
        unindexElement(
          contextByRootElement,
          rootKey,
          existing.end.elementId,
          id
        );
      }
      const multiSet = multiBlockUnresolvedByRoot.get(rootKey);
      if (multiSet) {
        multiSet.delete(id);
        if (multiSet.size === 0) multiBlockUnresolvedByRoot.delete(rootKey);
      }
    }
    return true;
  };

  const set = (id: string, anchor: CommentAnchor) => {
    remove(id);
    unresolvedAnchors.set(id, anchor);
    const rootKey = rootKeyOf(anchor.root);
    let rootSet = unresolvedByRoot.get(rootKey);
    if (!rootSet) {
      rootSet = new Set();
      unresolvedByRoot.set(rootKey, rootSet);
    }
    rootSet.add(id);
    indexElement(unresolvedByRootElement, rootKey, anchor.start.elementId, id);
    const withContext = hasCrossBlockContext(anchor);
    if (withContext) {
      indexElement(contextByRootElement, rootKey, anchor.start.elementId, id);
    }
    if (anchor.end.elementId !== anchor.start.elementId) {
      indexElement(unresolvedByRootElement, rootKey, anchor.end.elementId, id);
      if (withContext) {
        indexElement(contextByRootElement, rootKey, anchor.end.elementId, id);
      }
      let multiSet = multiBlockUnresolvedByRoot.get(rootKey);
      if (!multiSet) {
        multiSet = new Set();
        multiBlockUnresolvedByRoot.set(rootKey, multiSet);
      }
      multiSet.add(id);
    }
  };

  return {
    clear: () => {
      unresolvedAnchors.clear();
      unresolvedByRoot.clear();
      unresolvedByRootElement.clear();
      contextByRootElement.clear();
      multiBlockUnresolvedByRoot.clear();
    },
    delete: remove,
    forEach: (callback) => unresolvedAnchors.forEach(callback),
    forEachRoot: (callback) => unresolvedByRoot.forEach(callback),
    forRoot: (rootKey) => unresolvedByRoot.get(rootKey),
    forRootElement: (rootKey) => unresolvedByRootElement.get(rootKey),
    forRootElementWithContext: (rootKey) => contextByRootElement.get(rootKey),
    get: (id) => unresolvedAnchors.get(id),
    has: (id) => unresolvedAnchors.has(id),
    keys: () => unresolvedAnchors.keys(),
    multiBlockForRoot: (rootKey) => multiBlockUnresolvedByRoot.get(rootKey),
    set,
    size: () => unresolvedAnchors.size,
  };
};
