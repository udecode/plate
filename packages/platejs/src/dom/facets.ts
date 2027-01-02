import type { Editor } from '../core/editor';
import type { Facet, FacetNode } from '../core/facet';
import {
  domEvents as coreDomEvents,
  viewFacet as coreViewFacet,
} from '../core/mounted';
import type { Mounted } from './mount';

/** Runs with each view that shows the editor. The result stops it. */
export const viewFacet = coreViewFacet as Facet<
  (mounted: Mounted) => (() => void) | void
>;

type Handler<E> = (
  context: Readonly<{ editor: Editor; event: E; mounted: Mounted }>
) => boolean | void;
type Handlers = {
  readonly [K in keyof HTMLElementEventMap]?: Handler<HTMLElementEventMap[K]>;
};
/**
 * Listens to events in the views of an editor, by their names, such as `dragover`. A handler runs before the editor's
 * own. True takes the event, and nothing else in the view sees it.
 */
export const domEvents = (handlers: Handlers): FacetNode =>
  coreDomEvents<Mounted>(handlers);
