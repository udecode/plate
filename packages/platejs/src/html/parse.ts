import { assertOptionsObject } from '../interchange/conversion-laws';
import { parseHtmlInternal, resolveCompiledPlugins } from './browser-codec';
import { parseHeadlessHtml } from './platform';
import type { HtmlDocumentParseResult, HtmlParseOptions } from './types';

/** Parse semantic HTML into a Plate document result using native browser DOMParser. */
export function parseHtml(
  source: string,
  options?: HtmlParseOptions
): HtmlDocumentParseResult {
  assertOptionsObject('HTML parse', options, true);
  const r = parseHtmlInternal(source, 'document', {
    ...options,
    compiledPlugins: resolveCompiledPlugins(options?.plugins),
    headlessFallback: parseHeadlessHtml,
    schema: options?.schema,
  });
  return r.ok
    ? {
        diagnostics: r.diagnostics,
        document: { children: r.nodes, ...(r.roots && { roots: r.roots }) },
        ok: true,
      }
    : { diagnostics: r.diagnostics, ok: false };
}
