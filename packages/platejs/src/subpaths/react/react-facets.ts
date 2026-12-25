import { defineFacet, type Facet } from '../../core';
import type { ContentRuntime } from './dom-state';

/** Render metadata contributed by a React plugin (attributes, mark hooks, content attributes). */
export interface ReactRenderEntry {
  readonly pluginKey: string;
  readonly render: Readonly<{
    readonly attributes?: unknown;
    readonly contentAttributes?: Readonly<Record<string, unknown>> | null;
    readonly mark?: Readonly<{
      readonly leafAttributes?: unknown;
      readonly placement?: string;
      readonly textAttributes?: unknown;
    }>;
    readonly useViewElementAttributes?: (ctx: any) =>
      | ReadonlyArray<{
          readonly attributes: Readonly<Record<string, unknown>>;
          readonly key: any;
        }>
      | Readonly<Record<string, Readonly<Record<string, unknown>>>>
      | null
      | undefined;
  }>;
  readonly type: string;
}

/** Facet collecting React render metadata (mark/element/content/view attributes) until W9+W10. */
export const reactRenderFacet: Facet<ReactRenderEntry> =
  /*#__PURE__*/
  defineFacet('platejs:reactRender');

export const matchesInjectTargetPlugin = (
  targets: readonly unknown[] | undefined,
  nodeType: string
): boolean =>
  !targets?.length ||
  targets.some(
    (t) =>
      t === nodeType ||
      (typeof t === 'object' &&
        t !== null &&
        ((t as { node?: { type?: unknown }; key?: unknown }).node?.type ===
          nodeType ||
          (t as { key?: unknown }).key === nodeType))
  );

/** Facet collecting optional React `ContentRuntime` hooks attached by configured plugins. */
export const reactContentRuntimeFacet: Facet<ContentRuntime> =
  /*#__PURE__*/
  defineFacet('platejs:reactContentRuntime');
