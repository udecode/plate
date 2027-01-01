// What pagination and the features that own blocks tell each other. Neither of them loads the other one for it.
import type { Editor } from './editor';
import { defineFacet, facet, type FacetNode, provide } from './facet';
import { createStateStore, type StateStore } from './stores';
import type { NodeJSON } from './types';

/** A value for a running header or footer that a block gives to the pages after it. */
export type PagedFlowMarker = Readonly<{ kind: string; value: string }>;
/** What a feature tells pagination about the blocks that it owns. Every rule reads one node and never the document. */
export type PagedFlowSource = Readonly<{
  /** The id of the note that an inline element cites. */
  cites?: (node: NodeJSON) => string | undefined;
  /** The id of the note that a top block holds. It lies at the bottom of the page that cites it. */
  holds?: (node: NodeJSON) => string | undefined;
  /** Whether a block stays on the page of the block after it. */
  keepWithNext?: (node: NodeJSON) => boolean | undefined;
  /** Values that the page of a top block shows in running headers and footers. */
  markers?: (node: NodeJSON) => readonly PagedFlowMarker[] | undefined;
}>;

const flowFacet =
  /*#__PURE__*/
  defineFacet<PagedFlowSource>('paginationFlow');

/** Plugin extension point for what pagination has to know of a feature's blocks. */
export const paginationFlowSource =
  /*#__PURE__*/
  Object.freeze({
    provide: (value: PagedFlowSource): FacetNode => provide(flowFacet, value),
  });

/** The flow rules of all installed plugins as one. The first plugin that knows a node answers for it. */
export const resolvePaginationFlow = (
  editor: Editor
): Required<PagedFlowSource> => {
  const sources = facet(editor, flowFacet);
  const first =
    <T>(
      rule: (source: PagedFlowSource) => ((node: NodeJSON) => T) | undefined
    ) =>
    (node: NodeJSON): T | undefined => {
      for (const source of sources) {
        const answer = rule(source)?.(node);
        if (answer) return answer;
      }
      return undefined;
    };
  return {
    cites: first((source) => source.cites),
    holds: first((source) => source.holds),
    keepWithNext: first((source) => source.keepWithNext),
    markers: first((source) => source.markers),
  };
};

interface Ordinals {
  readonly now: ReadonlyMap<string, number> | null;
}
/** A store for each owner, made when something asks for it. */
export const storePerOwner = <T extends object>(initial: T) => {
  const stores = new WeakMap<object, StateStore<T>>();
  return (owner: object): StateStore<T> => {
    let store = stores.get(owner);
    if (!store) stores.set(owner, (store = createStateStore(initial)));
    return store;
  };
};
const storeOf =
  /*#__PURE__*/
  storePerOwner<Ordinals>({ now: null });

/**
 * Publishes the number that each footnote has on its page, by the key of its definition. Null while there are no pages.
 * The element of a view has those of its own pages, and an editor those of the first view that shows some.
 */
export const setPagedFootnoteOrdinals = (
  owner: object,
  next: ReadonlyMap<string, number> | null
): void => {
  const store = storeOf(owner);
  const now = store.get('now');
  const isSame =
    now === next ||
    (now?.size === next?.size &&
      Array.from(now ?? []).every(
        ([key, ordinal]) => next?.get(key) === ordinal
      ));
  if (!isSame) store.set({ now: next });
};

/** Returns the number that each footnote has on its page, or null while an editor, or the element of a view, shows no pages. */
export const getPagedFootnoteOrdinals = (
  owner: object
): ReadonlyMap<string, number> | null => storeOf(owner).get('now');

/** Subscribes to the numbers that footnotes have on the pages of an editor, or of the element of a view. */
export const subscribePagedFootnoteOrdinals = (
  owner: object,
  listener: () => void
): (() => void) => storeOf(owner).subscribe(listener);
