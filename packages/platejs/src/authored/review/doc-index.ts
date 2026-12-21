import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  isSafeObjectKey,
  type Path,
  type ReadView,
} from '../../core';
import {
  filterSuggestionsByPreView,
  prepareAuthoredProjection,
} from '../pre-view';
import type { SuggestionRecord } from '../projection';
import type { AuthoredReview } from '../types';

function findNodePathInTree(
  nodes: readonly Descendant[],
  target: object,
  prefix: readonly number[] = []
): Path | null {
  for (let i = 0; i < nodes.length; i += 1) {
    const cur = nodes[i];
    const path = [...prefix, i];
    if (cur === target) return path;
    if (isElementNode(cur)) {
      const hit = findNodePathInTree(cur.children, target, path);
      if (hit) return hit;
    }
  }
  return null;
}

export function findNodeLocationInDoc(
  doc: DocumentValue,
  node: object
): { readonly path: Path; readonly root?: string } | null {
  const mainHit = findNodePathInTree(doc.children, node);
  if (mainHit) return { path: mainHit };
  if (doc.roots) {
    for (const rootKey of Object.keys(doc.roots)) {
      if (!isSafeObjectKey(rootKey) || !Object.hasOwn(doc.roots, rootKey)) {
        continue;
      }
      const hit = findNodePathInTree(doc.roots[rootKey], node);
      if (hit) return { path: hit, root: rootKey };
    }
  }
  return null;
}

export interface AuthoredDocIndex {
  readonly maskedBlocks?: {
    readonly main: ReadonlySet<number>;
    readonly roots: ReadonlyMap<string, ReadonlySet<number>>;
  };
  readonly rawDoc: DocumentValue;
  rawNodeLocations: WeakMap<
    object,
    { readonly path: Path; readonly root?: string }
  > | null;
  readonly readDoc: DocumentValue;
  readNodeLocations: WeakMap<
    object,
    { readonly path: Path; readonly root?: string }
  > | null;
  readonly reviewCache: WeakMap<object, AuthoredReview>;
  readonly suggestions: readonly SuggestionRecord[];
  suggestionsByPath: Map<string, SuggestionRecord[]> | null;
  readonly viewMode: 'accepted' | 'proposed' | 'raw';
}

interface AuthoredDocIndexCacheEntry {
  readonly index: AuthoredDocIndex;
  readonly preViewChildren: readonly Descendant[];
  readonly preViewRoots:
    | Readonly<Record<string, readonly Descendant[]>>
    | undefined;
  readonly readDoc: DocumentValue;
  readonly viewMode: 'accepted' | 'proposed' | 'raw';
}

const AUTHORED_DOC_INDEX_CACHE = new WeakMap<
  DocumentValue,
  AuthoredDocIndexCacheEntry[]
>();

export function buildDocNodeLocationMap(
  doc: DocumentValue
): WeakMap<object, { readonly path: Path; readonly root?: string }> {
  const map = new WeakMap<
    object,
    { readonly path: Path; readonly root?: string }
  >();
  const walk = (
    nodes: readonly Descendant[],
    prefix: Path,
    root?: string
  ): void => {
    for (let i = 0; i < nodes.length; i += 1) {
      const cur = nodes[i];
      const path = [...prefix, i];
      if (!map.has(cur)) {
        map.set(cur, root === undefined ? { path } : { path, root });
      }
      if (isElementNode(cur) && cur.children.length > 0) {
        walk(cur.children, path, root);
      }
    }
  };
  walk(doc.children, []);
  if (doc.roots) {
    for (const rootKey of Object.keys(doc.roots)) {
      if (!isSafeObjectKey(rootKey) || !Object.hasOwn(doc.roots, rootKey)) {
        continue;
      }
      walk(doc.roots[rootKey], [], rootKey);
    }
  }
  return map;
}

export function getOrBuildAuthoredDocIndex(
  rawDoc: DocumentValue,
  readDoc: DocumentValue,
  preView: {
    readonly children: readonly Descendant[];
    readonly roots?: Readonly<Record<string, readonly Descendant[]>>;
  },
  viewMode: 'accepted' | 'proposed' | 'raw'
): AuthoredDocIndex {
  let entries = AUTHORED_DOC_INDEX_CACHE.get(rawDoc);
  if (entries) {
    for (const entry of entries) {
      if (
        entry.readDoc === readDoc &&
        entry.preViewChildren === preView.children &&
        entry.preViewRoots === preView.roots &&
        entry.viewMode === viewMode
      ) {
        return entry.index;
      }
    }
  }
  const prep = prepareAuthoredProjection(
    rawDoc.children,
    rawDoc.roots,
    preView as ReadView
  );
  const maskedBlocks =
    prep.maskedMain.size > 0 || prep.maskedRoots.size > 0
      ? { main: prep.maskedMain, roots: prep.maskedRoots }
      : undefined;
  const suggestions = filterSuggestionsByPreView(
    rawDoc.children,
    rawDoc.roots,
    preView as ReadView
  );
  const index: AuthoredDocIndex = {
    ...(maskedBlocks ? { maskedBlocks } : {}),
    rawDoc,
    rawNodeLocations: null,
    readDoc,
    readNodeLocations: null,
    reviewCache: new WeakMap(),
    suggestions,
    suggestionsByPath: null,
    viewMode,
  };
  if (!entries) {
    entries = [];
    AUTHORED_DOC_INDEX_CACHE.set(rawDoc, entries);
  } else if (entries.length >= 4) {
    entries.shift();
  }
  entries.push({
    index,
    preViewChildren: preView.children,
    preViewRoots: preView.roots,
    readDoc,
    viewMode,
  });
  return index;
}
