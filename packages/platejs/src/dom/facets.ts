import type { Editor } from '../core/editor';
import type { FacetNode } from '../core/facet';
import {
  domEvents as coreDomEvents,
  viewFacet as coreViewFacet,
} from '../core/mounted';
import type { Mounted } from './mount';

/** Runs with each view that shows the editor. The result stops it. */
export const viewFacet = coreViewFacet as unknown as {
  readonly name: string;
  combine(
    values: ReadonlyArray<(mounted: Mounted) => (() => void) | void>,
    plugins: import('../core/plugin').CompiledPlugins
  ): ReadonlyArray<(mounted: Mounted) => (() => void) | void>;
};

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
