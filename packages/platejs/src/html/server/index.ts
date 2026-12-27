import { createHtmlPlugin } from '../browser-codec';
import { parseHtmlToRoot } from '../htmlAstBackend.internal';

export { compileHtmlToNodes, SEMANTIC_BLOCK_RULES } from '../browser-codec';
export { serializeHtml, serializeNodesToHtml } from '../serialize';

/** Server-side `parse5`-backed HTML plugin for Node.js and Workers. */
export const HtmlPlugin =
  /*#__PURE__*/
  createHtmlPlugin(parseHtmlToRoot);
export type {
  HtmlApi,
  HtmlAuthoredProjectionDiagnostic,
  HtmlDiagnostic,
  HtmlDocumentParseResult,
  HtmlEditorParseOptions,
  HtmlEditorSerializeOptions,
  HtmlErrorDiagnostic,
  HtmlModelLocation,
  HtmlParseLimits,
  HtmlParseOptions,
  HtmlSerializeOptions,
  HtmlSerializeResult,
  HtmlSliceParseResult,
  HtmlSourceLocation,
  HtmlWarningDiagnostic,
} from '../types';

export { parseHtml, parseHtml as parseHtmlWithDiagnostics } from './parse';
