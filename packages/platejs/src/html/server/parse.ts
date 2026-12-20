import { parseHtml as parseSemanticHtml } from '../compiler';
import { parseHtmlAst } from '../htmlAst';
import type { HtmlDocumentParseResult, HtmlParseOptions } from '../types';

/** Include parse5 recovery diagnostics alongside semantic conversion losses. */
export function parseHtml(
  source: string,
  options?: HtmlParseOptions
): HtmlDocumentParseResult {
  const parsed = parseHtmlAst(source, 'document', { limits: options?.limits });
  if (!parsed.ok) return parsed;
  const result = parseSemanticHtml(source, options);
  if (!result.ok) return result;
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
