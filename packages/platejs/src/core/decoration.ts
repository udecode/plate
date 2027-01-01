// The way to add decorations. A source only says what there is to show: a mounted view paints it, and static output prints it.
import { type FacetNode, provide } from './facet';
import {
  type DecorationSource,
  decorationFacet,
  reviewFacet,
  type ReviewSource,
} from './facets';

/** Decorates the views and the static output of an editor. */
export const decoration = (source: DecorationSource): FacetNode =>
  provide(decorationFacet, source);
/** Shows a review of the document, with its suggestions in color. */
export const reviewing = (source: ReviewSource): readonly FacetNode[] => [
  provide(reviewFacet, source),
  decoration({
    pluginKey: 'review',
    *selections(_, { editor }) {
      const { ledger, lens } = source(editor) ?? {};
      if (!ledger || lens?.kind !== 'review') return;
      for (const [key, { pieces }] of ledger.project(lens).ranges) {
        for (const range of pieces) yield { channel: 'review', key, range };
      }
    },
  }),
];
