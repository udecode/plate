import { parseHtmlToRoot } from '../../lib/plugins/html/htmlAstBackend.internal';
import {
  parseHtmlWithDocument,
  serializeHtml,
} from '../../lib/plugins/html/htmlConversion';
import { createBrowserHtmlDocument } from '../../lib/plugins/html/htmlLimits.internal';
import type {
  HtmlDocumentParseResult,
  HtmlParseOptions,
} from '../../lib/plugins/html/htmlTypes';

/**
 * Parse an HTML string into a Plate document using `parse5` (emitting strict
 * `html-parser-recovery` diagnostics and UTF-16 code-unit source locations even
 * in browser builds).
 */
export const parseHtml = (
  source: string,
  options: HtmlParseOptions
): HtmlDocumentParseResult =>
  parseHtmlWithDocument(
    source,
    options,
    createBrowserHtmlDocument,
    parseHtmlToRoot
  );

export { serializeHtml };

export type {
  HtmlDiagnostic,
  HtmlDocumentParseResult,
  HtmlErrorDiagnostic,
  HtmlModelLocation,
  HtmlParseLimits,
  HtmlParseOptions,
  HtmlSerializeOptions,
  HtmlSerializeResult,
  HtmlSourceLocation,
  HtmlWarningDiagnostic,
} from '../../lib/plugins/html/htmlTypes';
