import {
  docxResourceOmitted,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type { XmlElement } from '../../internal/xmlTree';
import {
  createReadWordStoryContext,
  type ReadWordStoryContext,
} from './readWordContext.internal';
import { readBlockContainer } from './readWordTocAndBlocks.internal';
import type {
  ReadWordStoryOptions,
  ReadWordStoryResult,
} from './readWordTypes';

const STORY_UNSUPPORTED_FLAGS: ReadonlyArray<
  readonly [
    keyof ReadWordStoryContext,
    'dropped' | 'replaced' | 'unwrapped',
    string,
    string,
  ]
> = [
  ['sawHiddenText', 'dropped', 'hidden-text', 'DOCX hidden text was omitted.'],
  [
    'sawDroppedSymbol',
    'dropped',
    'symbol',
    'DOCX symbol glyph could not be mapped to Unicode text.',
  ],
  [
    'sawUnsupportedDrawing',
    'dropped',
    'drawing',
    'DOCX contains a drawing, chart, or shape that was omitted.',
  ],
  [
    'sawLinkedImage',
    'unwrapped',
    'link',
    'A hyperlink wrapping an imported DOCX image was dropped.',
  ],
  [
    'sawEquationSimplified',
    'replaced',
    'equation',
    'An equation used Word math that imports as its text only.',
  ],
  [
    'sawUnresolvedEndnote',
    'dropped',
    'endnote',
    'DOCX contains an unresolved endnote reference that was omitted.',
  ],
  [
    'sawUnresolvedFootnote',
    'dropped',
    'footnote',
    'DOCX contains an unresolved footnote reference that was omitted.',
  ],
  [
    'sawNameValPrefix',
    'unwrapped',
    'style-name',
    'A Word style name used a conflicting namespace prefix and imported as plain text.',
  ],
];

export const readWordStory = (
  container: XmlElement,
  options: ReadWordStoryOptions
): ReadWordStoryResult => {
  const ctx = createReadWordStoryContext(container, options);
  const blocks = readBlockContainer(ctx, container);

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
  for (const [flag, action, feature, message] of STORY_UNSUPPORTED_FLAGS) {
    if (ctx[flag]) {
      ctx.diagnostics.push(
        docxUnsupportedContent({
          action,
          feature,
          impact: 'lossy',
          message,
          part: ctx.part,
        })
      );
    }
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
