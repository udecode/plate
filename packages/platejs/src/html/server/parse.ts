import { parseHtmlInternal, resolveCompiledPlugins } from '../browser-codec';
import { parseHtmlToRoot } from '../htmlAstBackend.internal';
import {
  assertOptionsObject,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../htmlLimits.internal';
import type { HtmlDocumentParseResult, HtmlParseOptions } from '../types';

/** Include parse5 recovery diagnostics alongside semantic conversion losses. */
export function parseHtml(
  source: string,
  options?: HtmlParseOptions
): HtmlDocumentParseResult {
  assertOptionsObject('HTML parse', options, true);
  resolveLossPolicy(options?.lossPolicy);
  resolveTextParseLimits('HTML', options?.limits);
  const decoded = parseHtmlInternal(source, 'document', {
    ...options,
    compiledPlugins: resolveCompiledPlugins(options?.plugins),
    includeParserRecovery: true,
    parseHtmlToRoot,
    schema: options?.schema,
  });
  if (!decoded.ok) return { diagnostics: decoded.diagnostics, ok: false };
  return {
    diagnostics: decoded.diagnostics,
    document: {
      children: decoded.nodes,
      ...(decoded.roots && { roots: decoded.roots }),
    },
    ok: true,
  };
}
