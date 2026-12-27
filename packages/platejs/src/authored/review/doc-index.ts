import type { Descendant, DocumentValue, Path, ReadView } from '../../core';
import {
  filterSuggestionsByPreView,
  prepareAuthoredProjection,
} from '../pre-view';
import type { SuggestionRecord } from '../projection';
import type { AuthoredReview } from '../types';
import { walkDocPreOrder } from '../verdict-helpers';

export function findNodeLocationInDoc(
  doc: DocumentValue,
  node: object
): { readonly path: Path; readonly root?: string } | null {
  let hit: { readonly path: Path; readonly root?: string } | null = null;
  walkDocPreOrder(doc, (cur, path, root) => {
    if (hit) return true;
    if (cur === node) {
      hit = root === undefined ? { path } : { path, root };
      return true;
    }
    return false;
  });
  return hit;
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
  walkDocPreOrder(doc, (cur, path, root) => {
    if (!map.has(cur)) {
      map.set(cur, root === undefined ? { path } : { path, root });
    }
  });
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
  const cached = entries?.find(
    (entry) =>
      entry.readDoc === readDoc &&
      entry.preViewChildren === preView.children &&
      entry.preViewRoots === preView.roots &&
      entry.viewMode === viewMode
  );
  if (cached) return cached.index;

  const prep = prepareAuthoredProjection(
    rawDoc.children,
    rawDoc.roots,
    preView as ReadView
  );
  const maskedBlocks =
    prep.maskedMain.size > 0 || prep.maskedRoots.size > 0
      ? { main: prep.maskedMain, roots: prep.maskedRoots }
      : undefined;
  const index: AuthoredDocIndex = {
    ...(maskedBlocks ? { maskedBlocks } : {}),
    rawDoc,
    rawNodeLocations: null,
    readDoc,
    readNodeLocations: null,
    reviewCache: new WeakMap(),
    suggestions: filterSuggestionsByPreView(
      rawDoc.children,
      rawDoc.roots,
      preView as ReadView
    ),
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
