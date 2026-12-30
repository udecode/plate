import {
  type CompiledPlugins,
  contributionFacet,
  type Editor,
  reviewFacet,
  type ReviewSource,
} from '../../core';

/** Where suggestions come from: a view that shows them, or `AuthoredPlugin`. */
export const reviewSourceOf = (
  plugins: CompiledPlugins
): ReviewSource | undefined =>
  plugins.getFacet(reviewFacet) ??
  (plugins
    .getFacet(contributionFacet)
    .find(({ id }) => id === 'authored.changes')?.value as
    | ReviewSource
    | undefined);

export const reviewOf = (editor: Editor) =>
  reviewSourceOf(editor.plugins)?.(editor);
