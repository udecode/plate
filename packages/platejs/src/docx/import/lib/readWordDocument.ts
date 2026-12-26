import {
  docxResourceOmitted,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type { XmlElement } from '../../internal/xmlTree';
import { createReadWordStoryContext } from './readWordContext.internal';
import { readBlockContainer } from './readWordTocAndBlocks.internal';
import type {
  ReadWordStoryOptions,
  ReadWordStoryResult,
} from './readWordTypes';

export {
  createDocxImportImageBudget,
  type ActiveWordRevision,
  type CollectedWordRevision,
  type ReadWordStoryOptions,
  type ReadWordStoryResult,
  type WordBlockNode,
  type WordInlineNode,
} from './readWordTypes';

export const readWordStory = (
  container: XmlElement,
  options: ReadWordStoryOptions
): ReadWordStoryResult => {
  const ctx = createReadWordStoryContext(container, options);
  const blocks = readBlockContainer(ctx, container);

  if (ctx.sawHiddenText) {
    ctx.diagnostics.push(
      docxUnsupportedContent({
        action: 'dropped',
        feature: 'hidden-text',
        impact: 'lossy',
        message: 'DOCX hidden text was omitted.',
        part: ctx.part,
      })
    );
  }
  if (ctx.sawDroppedSymbol) {
    ctx.diagnostics.push(
      docxUnsupportedContent({
        action: 'dropped',
        feature: 'symbol',
        impact: 'lossy',
        message: 'DOCX symbol glyph could not be mapped to Unicode text.',
        part: ctx.part,
      })
    );
  }
  if (ctx.sawImage) {
    ctx.diagnostics.push(
      docxResourceOmitted({
        feature: 'image',
        impact: 'lossy',
        message: 'One or more DOCX embedded images could not be imported.',
        part: ctx.part,
      })
    );
  }
  if (ctx.sawUnsupportedDrawing) {
    ctx.diagnostics.push(
      docxUnsupportedContent({
        action: 'dropped',
        feature: 'drawing',
        impact: 'lossy',
        message: 'DOCX contains a drawing, chart, or shape that was omitted.',
        part: ctx.part,
      })
    );
  }
  if (ctx.sawLinkedImage) {
    ctx.diagnostics.push(
      docxUnsupportedContent({
        action: 'unwrapped',
        feature: 'link',
        impact: 'lossy',
        message: 'A hyperlink wrapping an imported DOCX image was dropped.',
        part: ctx.part,
      })
    );
  }
  if (ctx.sawEquationSimplified) {
    ctx.diagnostics.push(
      docxUnsupportedContent({
        action: 'replaced',
        feature: 'equation',
        impact: 'lossy',
        message: 'An equation used Word math that imports as its text only.',
        part: ctx.part,
      })
    );
  }
  if (ctx.sawUnresolvedEndnote) {
    ctx.diagnostics.push(
      docxUnsupportedContent({
        action: 'dropped',
        feature: 'endnote',
        impact: 'lossy',
        message:
          'DOCX contains an unresolved endnote reference that was omitted.',
        part: ctx.part,
      })
    );
  }
  if (ctx.sawUnresolvedFootnote) {
    ctx.diagnostics.push(
      docxUnsupportedContent({
        action: 'dropped',
        feature: 'footnote',
        impact: 'lossy',
        message:
          'DOCX contains an unresolved footnote reference that was omitted.',
        part: ctx.part,
      })
    );
  }
  if (ctx.sawNameValPrefix) {
    ctx.diagnostics.push(
      docxUnsupportedContent({
        action: 'unwrapped',
        feature: 'style-name',
        impact: 'lossy',
        message:
          'A Word style name used a conflicting namespace prefix and imported as plain text.',
        part: ctx.part,
      })
    );
  }

  return Object.freeze({
    blocks,
    bodySpans: ctx.rootBodySpans,
    consumedInventoryStarts: ctx.consumedInventoryStarts,
    diagnostics: ctx.diagnostics,
    droppedProperties: ctx.droppedProperties,
    referencedComments: ctx.referencedComments,
    referencedFootnotes: ctx.referencedFootnotes,
    revisions: Object.freeze([...ctx.revisionsById.values()]),
  });
};
