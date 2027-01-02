import type { Editor } from './editor';
import { facet } from './facet';
import { contributionFacet, type ViewScope } from './facets';
import type { Point, Span } from './types';

/** What a plugin contributes as `dom.revealTarget`. Folds belong to a view, and without one it is the editor on its own. */
type Reveal = (
  editor: Editor,
  target: Point | Span,
  view?: ViewScope
) => boolean;

/** Opens all that hides a place, such as a closed fold or another tab. Returns whether there was something to open. */
export const revealTarget: Reveal = (editor, target, view) =>
  facet(editor, contributionFacet)
    .map(
      ({ id, value }) =>
        id === 'dom.revealTarget' &&
        typeof value === 'function' &&
        (value as Reveal)(editor, target, view)
    )
    .some(Boolean);
