import { createRequire } from 'node:module';

import { parseHtmlToRoot } from '../../lib/plugins/html/htmlAstBackend.internal';
import {
  parseHtmlWithDocument,
  serializeHtml,
} from '../../lib/plugins/html/htmlConversion';
import type {
  HtmlDocumentParseResult,
  HtmlParseOptions,
} from '../../lib/plugins/html/htmlTypes';
import { installServerCssStyles } from './serverCssStyle.internal';

type LinkeDomModule = Readonly<{
  parseHTML: (html: string) => Readonly<{ document: Document }>;
}>;

const require = createRequire(import.meta.url);

const createServerHtmlDocument = (): Document => {
  let linkedom: LinkeDomModule;

  try {
    linkedom = require('linkedom') as LinkeDomModule;
  } catch (error) {
    throw new Error(
      'platejs/html/server requires the optional peer dependency "linkedom". Install linkedom@^0.18.13 before parsing HTML in Node.js.',
      { cause: error }
    );
  }

  return installServerCssStyles(
    linkedom.parseHTML('<!doctype html><html><body></body></html>').document
  );
};

/**
 * Parse an HTML string into a Plate document in Node.js using `linkedom`.
 */
export const parseHtml = (
  source: string,
  options: HtmlParseOptions
): HtmlDocumentParseResult =>
  parseHtmlWithDocument(
    source,
    options,
    createServerHtmlDocument,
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
