import { parseHtmlInternal, resolveCompiledPlugins } from '../browser-codec';
import { parseHtmlAst } from '../htmlAst';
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
  const parsed = parseHtmlAst(source, 'document', { limits: options?.limits });
  if (!parsed.ok) return parsed;
  const decoded = parseHtmlInternal(source, 'document', {
    ...options,
    compiledPlugins: resolveCompiledPlugins(options?.plugins),
    parseHtmlToRoot,
    schema: options?.schema,
  });
  if (!decoded.ok) return { diagnostics: decoded.diagnostics, ok: false };
  const result: HtmlDocumentParseResult = {
    diagnostics: decoded.diagnostics,
    document: {
      children: decoded.nodes,
      ...(decoded.roots && { roots: decoded.roots }),
    },
    ok: true,
  };
  const recovery = parsed.ast.diagnostics.filter(
    (d) => d.code === 'html-parser-recovery'
  );
  return recovery.length
    ? Object.freeze({
        ...result,
        diagnostics: Object.freeze([...result.diagnostics, ...recovery]),
      })
    : result;
}
