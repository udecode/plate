import type { Descendant, DocumentValue, ReadView } from '../../core';
import { prepareAuthoredProjection } from '../pre-view';
import type { AuthoredReview } from '../types';

export interface AuthoredDocIndex {
  readonly maskedBlocks?: {
    readonly main: ReadonlySet<number>;
    readonly roots: ReadonlyMap<string, ReadonlySet<number>>;
  };
  readonly rawDoc: DocumentValue;
  readonly readDoc: DocumentValue;
  readonly reviewCache: WeakMap<object, AuthoredReview>;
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
    readDoc,
    reviewCache: new WeakMap(),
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
