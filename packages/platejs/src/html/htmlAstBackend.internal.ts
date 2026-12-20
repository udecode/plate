import {
  getHtmlAstPlainText,
  materializeHtmlAst,
  parseHtmlAst,
} from './htmlAst';
import type { ParseHtmlToRoot } from './htmlParserBackend.types.internal';

export const parseHtmlToRoot: ParseHtmlToRoot = (
  source,
  kind,
  getTargetDocument,
  options = {}
) => {
  const { skipWhenPlainTextEquals, ...astOptions } = options;
  const parsed = parseHtmlAst(source, kind, astOptions);

  if (!parsed.ok) return parsed;

  const plainText = getHtmlAstPlainText(parsed.ast);

  if (
    skipWhenPlainTextEquals &&
    plainText !== null &&
    plainText === skipWhenPlainTextEquals
  ) {
    return Object.freeze({
      diagnostics: parsed.ast.diagnostics,
      ok: true as const,
      skippedPlainTextMatch: true as const,
    });
  }

  return Object.freeze({
    diagnostics: parsed.ast.diagnostics,
    ok: true as const,
    plainText,
    root: materializeHtmlAst(parsed.ast, getTargetDocument()),
  });
};
