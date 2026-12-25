import {
  type AstNode,
  isAstNode,
  parseModuleProgram,
} from './babel-imports.mts';

const INPUT_JSX_PREFILTER_RE = /<Input\b/;
const INPUT_VALUE_ATTR_PREFILTER_RE = /\b(?:defaultValue|value)\s*=\s*\{/;
const SHADCN_INPUT_IMPORT_PREFILTER_RE =
  /@\/(?:components\/ui\/input|registry\/(?:bases\/[^/'"]+\/)?ui\/input)/;
const SHADCN_INPUT_IMPORT_RE =
  /^(?:@\/components\/ui\/input|@\/registry\/(?:bases\/[^/]+\/)?ui\/input)$/;
const SHADCN_INPUT_ALIASED_RE = /\bInput\s+as\s+[A-Za-z_$][\w$]*/;
const NUMERIC_EXPR_CANDIDATE_RE =
  /[\d+\-*/%]|\b(?:Number|parseFloat|parseInt|Math)\b/;
const NUMERIC_BINARY_OPS = new Set(['-', '*', '/', '%', '**']);
const NUMERIC_GLOBAL_CALLS = new Set(['Number', 'parseFloat', 'parseInt']);

function hasNoNumericInputValueCandidate(source: string): boolean {
  if (SHADCN_INPUT_ALIASED_RE.test(source)) return false;

  const tagRe = /<Input\b/g;
  const len = source.length;
  for (let m = tagRe.exec(source); m !== null; m = tagRe.exec(source)) {
    let i = m.index + m[0].length;
    while (i < len) {
      const ch = source[i];
      if (ch === '>' || (ch === '/' && source[i + 1] === '>')) break;
      if (ch === "'" || ch === '"') {
        const quote = ch;
        i += 1;
        while (i < len && source[i] !== quote) {
          if (source[i] === '\\') i += 2;
          else i += 1;
        }
        i += 1;
        continue;
      }
      if (ch === '{') {
        const attrPrefix = source.slice(Math.max(m.index, i - 24), i);
        const isValueAttr = /\b(?:defaultValue|value)\s*=\s*$/.test(attrPrefix);
        const exprStart = i + 1;
        let depth = 1;
        i += 1;
        while (i < len && depth > 0) {
          const c = source[i];
          if (c === "'" || c === '"' || c === '`') {
            const q = c;
            i += 1;
            while (i < len && source[i] !== q) {
              if (source[i] === '\\') i += 2;
              else i += 1;
            }
            i += 1;
            continue;
          }
          if (c === '{') depth += 1;
          else if (c === '}') depth -= 1;
          i += 1;
        }
        if (depth !== 0) return false;
        if (isValueAttr) {
          const expr = source.slice(exprStart, i - 1);
          if (NUMERIC_EXPR_CANDIDATE_RE.test(expr)) return false;
        }
        continue;
      }
      i += 1;
    }
  }

  return true;
}

function isObviouslyNumericExpression(node: AstNode | null): boolean {
  if (!node) return false;
  if (node.type === 'NumericLiteral') return true;
  if (
    node.type === 'ParenthesizedExpression' ||
    node.type === 'TSAsExpression' ||
    node.type === 'TSSatisfiesExpression' ||
    node.type === 'TSNonNullExpression'
  ) {
    return isObviouslyNumericExpression(
      isAstNode(node.expression) ? node.expression : null
    );
  }
  if (
    node.type === 'UnaryExpression' &&
    (node.operator === '+' || node.operator === '-')
  ) {
    return true;
  }
  if (node.type === 'BinaryExpression') {
    if (
      typeof node.operator === 'string' &&
      NUMERIC_BINARY_OPS.has(node.operator)
    ) {
      return true;
    }
    if (node.operator === '+') {
      const left = isAstNode(node.left) ? node.left : null;
      const right = isAstNode(node.right) ? node.right : null;
      return (
        isObviouslyNumericExpression(left) ||
        isObviouslyNumericExpression(right)
      );
    }
  }
  if (node.type === 'CallExpression' && isAstNode(node.callee)) {
    if (
      node.callee.type === 'Identifier' &&
      typeof node.callee.name === 'string' &&
      NUMERIC_GLOBAL_CALLS.has(node.callee.name)
    ) {
      return true;
    }
    if (
      node.callee.type === 'MemberExpression' &&
      isAstNode(node.callee.object) &&
      node.callee.object.type === 'Identifier' &&
      node.callee.object.name === 'Math'
    ) {
      return true;
    }
  }
  return false;
}

export type NumericInputValueProp = Readonly<{
  line: number;
  propName: 'defaultValue' | 'value';
}>;

export function findNumericInputValueProps(
  source: string,
  filePath = '<source>'
): readonly NumericInputValueProp[] {
  if (
    !INPUT_JSX_PREFILTER_RE.test(source) ||
    !INPUT_VALUE_ATTR_PREFILTER_RE.test(source) ||
    !SHADCN_INPUT_IMPORT_PREFILTER_RE.test(source) ||
    hasNoNumericInputValueCandidate(source)
  ) {
    return [];
  }

  const program = parseModuleProgram(source, filePath);
  const inputLocalNames = new Set<string>();

  for (const statement of (program.body as unknown[] | undefined) ?? []) {
    if (!isAstNode(statement) || statement.type !== 'ImportDeclaration') {
      continue;
    }
    const mod = isAstNode(statement.source) ? statement.source : null;
    if (
      !mod ||
      mod.type !== 'StringLiteral' ||
      typeof mod.value !== 'string' ||
      !SHADCN_INPUT_IMPORT_RE.test(mod.value)
    ) {
      continue;
    }
    for (const specifier of (statement.specifiers as unknown[] | undefined) ??
      []) {
      if (!isAstNode(specifier) || specifier.type !== 'ImportSpecifier') {
        continue;
      }
      const imported = isAstNode(specifier.imported)
        ? specifier.imported
        : null;
      const local = isAstNode(specifier.local) ? specifier.local : null;
      if (
        imported?.type === 'Identifier' &&
        imported.name === 'Input' &&
        local?.type === 'Identifier' &&
        typeof local.name === 'string'
      ) {
        inputLocalNames.add(local.name);
      }
    }
  }

  if (inputLocalNames.size === 0) return [];

  const violations: NumericInputValueProp[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!isAstNode(value)) return;
    if (
      value.type === 'JSXOpeningElement' &&
      isAstNode(value.name) &&
      value.name.type === 'JSXIdentifier' &&
      typeof value.name.name === 'string' &&
      inputLocalNames.has(value.name.name)
    ) {
      for (const attr of (value.attributes as unknown[] | undefined) ?? []) {
        if (!isAstNode(attr) || attr.type !== 'JSXAttribute') continue;
        const attrName = isAstNode(attr.name) ? attr.name : null;
        if (
          !attrName ||
          attrName.type !== 'JSXIdentifier' ||
          (attrName.name !== 'defaultValue' && attrName.name !== 'value')
        ) {
          continue;
        }
        const attrValue = isAstNode(attr.value) ? attr.value : null;
        if (
          attrValue?.type === 'JSXExpressionContainer' &&
          isObviouslyNumericExpression(
            isAstNode(attrValue.expression) ? attrValue.expression : null
          )
        ) {
          violations.push({
            line: attr.loc?.start.line ?? value.loc?.start.line ?? 1,
            propName: attrName.name,
          });
        }
      }
    }
    for (const [key, child] of Object.entries(value)) {
      if (
        key === 'loc' ||
        key === 'leadingComments' ||
        key === 'trailingComments'
      ) {
        continue;
      }
      visit(child);
    }
  };

  visit(program);
  return violations;
}
