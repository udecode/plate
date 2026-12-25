import {
  ASCII_LETTER_UNICODE_ESCAPE_RE,
  parseSourceAst,
  readStaticString,
  SKIP_CHILD_KEYS,
} from './ast-helpers.mjs';

export const DYNAMIC_IMPORT_PRECHECK_RE = new RegExp(
  `\\b(?:import|require)\\s*[(/]|\\bmodule\\s+['"]|${ASCII_LETTER_UNICODE_ESCAPE_RE.source}`
);

/** Extracts all static and dynamic import/export module specifiers from a parsed AST. */
export function extractImportsFromParsedAst(ast, source = null) {
  const specs = [];
  if (source !== null && !DYNAMIC_IMPORT_PRECHECK_RE.test(source)) {
    for (const stmt of ast.program.body) {
      if (
        (stmt.type === 'ImportDeclaration' ||
          stmt.type === 'ExportAllDeclaration' ||
          stmt.type === 'ExportNamedDeclaration') &&
        stmt.source?.type === 'StringLiteral'
      ) {
        specs.push(stmt.source.value);
      }
    }
    return specs;
  }
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (
      (node.type === 'ImportDeclaration' ||
        node.type === 'ExportAllDeclaration' ||
        node.type === 'ExportNamedDeclaration') &&
      node.source?.type === 'StringLiteral'
    ) {
      specs.push(node.source.value);
    } else if (
      node.type === 'CallExpression' &&
      (node.callee?.type === 'Import' ||
        (node.callee?.type === 'Identifier' &&
          node.callee.name === 'require')) &&
      node.arguments?.length > 0
    ) {
      const lit = readStaticString(node.arguments[0]);
      if (lit) specs.push(lit);
    } else if (
      node.type === 'TSImportType' &&
      node.argument?.type === 'StringLiteral'
    ) {
      specs.push(node.argument.value);
    }
    for (const key in node) {
      if (SKIP_CHILD_KEYS.has(key)) continue;
      const val = node[key];
      if (val && typeof val === 'object') walk(val);
    }
  };
  walk(ast.program);
  return specs;
}

/** Extracts all static and dynamic import/export module specifiers from source text. */
export function extractImportsFromAst(parser, source, filePath = 'file.ts') {
  return extractImportsFromParsedAst(
    parseSourceAst(parser, source, filePath, { attachComment: false }),
    source
  );
}
