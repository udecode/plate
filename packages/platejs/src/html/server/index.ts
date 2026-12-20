export {
  compileHtmlToNodes,
  HtmlPlugin,
  parseHtml,
  serializeHtml,
  serializeNodesToHtml,
} from '../compiler';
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

export { parseHtml as parseHtmlWithDiagnostics } from './parse';
