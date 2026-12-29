import { readBrowserTree } from './browser-tree';
import { parseHtmlWith } from './convert';
import { createHtmlPlugin } from './plugin';
import type { HtmlDocumentParseResult, HtmlParseOptions } from './types';

/** Browser-native `DOMParser` HTML plugin with zero `parse5` imports. */
export const HtmlPlugin =
  /*#__PURE__*/
  createHtmlPlugin(readBrowserTree);

/** Parse semantic HTML into a Plate document result using native browser DOMParser. */
export function parseHtml(
  source: string,
  options?: HtmlParseOptions
): HtmlDocumentParseResult {
  return parseHtmlWith(source, options, { read: readBrowserTree });
}
