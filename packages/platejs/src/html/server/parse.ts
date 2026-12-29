import { parseHtmlWith } from '../convert';
import { createHtmlPlugin } from '../plugin';
import type { HtmlDocumentParseResult, HtmlParseOptions } from '../types';
import { readServerTree } from './tree';

/** Server-side `parse5`-backed HTML plugin for Node.js and Workers. */
export const HtmlPlugin =
  /*#__PURE__*/
  createHtmlPlugin(readServerTree);

/** Include parse5 recovery diagnostics alongside semantic conversion losses. */
export function parseHtml(
  source: string,
  options?: HtmlParseOptions
): HtmlDocumentParseResult {
  return parseHtmlWith(source, options, {
    read: readServerTree,
    recovery: true,
  });
}
