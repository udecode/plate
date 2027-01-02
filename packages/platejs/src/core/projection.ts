import type { Editor } from './editor';
import { defineFacet, facet } from './facet';
import type { DocumentJSON, Mapping, Span } from './types';

/** A document that suggestions changed, and where the text of the editor is in it. */
export type ProjectedDocument = Readonly<{
  document: DocumentJSON;
  fromBase?: (target: Span) => Mapping;
}>;

/** Plugins whose records hang on words give this, to keep them there in a document that suggestions changed. */
export const projectionFacet =
  /*#__PURE__*/
  defineFacet<(editor: Editor, projected: ProjectedDocument) => DocumentJSON>(
    'core.projection'
  );

/** The changed document with its records where they are once the suggestions are accepted. */
export const projectRecords = (
  editor: Editor,
  projected: ProjectedDocument
): DocumentJSON =>
  facet(editor, projectionFacet).reduce(
    (document, follow) => follow(editor, { ...projected, document }),
    projected.document
  );
