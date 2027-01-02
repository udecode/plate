import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

export const DISABLE_DIRECTIVE =
  /^\s*(?:oxlint|eslint)-disable(-next-line|-line)?\b(.*)$/su;

export const relativeFilename = (context) =>
  path.relative(repoRoot, context.filename).split(path.sep).join('/');

export const lineOf = (text, index) => text.slice(0, index).split('\n').length;

export const isFunction = (node) =>
  node?.type === 'ArrowFunctionExpression' ||
  node?.type === 'FunctionExpression';

export const resolvedVariable = (context, identifier) =>
  context.sourceCode
    .getScope(identifier)
    .references.find((reference) => reference.identifier === identifier)
    ?.resolved;

export const laterWrites = (variable) =>
  variable?.references.filter(
    (reference) => reference.isWrite() && !reference.init
  ) ?? [];

export const writtenValues = (context, identifier) => {
  const variable = resolvedVariable(context, identifier);
  const [definition] = variable?.defs ?? [];

  return [
    definition?.type === 'FunctionName'
      ? definition.node
      : definition?.type === 'Variable'
        ? definition.node.init
        : undefined,
    ...laterWrites(variable).map((reference) => reference.writeExpr),
  ].filter(Boolean);
};

export const childNodes = (node) =>
  Object.entries(node).flatMap(([key, value]) =>
    key === 'parent'
      ? []
      : (Array.isArray(value) ? value : [value]).filter(
          (child) => typeof child?.type === 'string'
        )
  );

export const isFunctionValue = (node) =>
  isFunction(node) || node.type === 'FunctionDeclaration';

export const memberName = (node) => {
  if (node?.type !== 'MemberExpression') return null;
  if (!node.computed) return node.property.name;
  return typeof node.property.value === 'string' ? node.property.value : null;
};

export const staticKeyName = (key, computed) => {
  if (!computed) return key.name ?? key.value;
  if (typeof key.value === 'string') return key.value;
  return key.type === 'TemplateLiteral' && key.expressions.length === 0
    ? key.quasis[0].value.cooked
    : null;
};

export const callHookName = (callee) => {
  if (callee?.type === 'Identifier') return callee.name;
  if (
    callee?.type === 'MemberExpression' &&
    callee.object?.type === 'Identifier' &&
    callee.object.name === 'React'
  ) {
    return memberName(callee);
  }
  return null;
};

export const walkSameFunctionScope = (node, visit) => {
  if (!node || typeof node !== 'object') return;
  visit(node);
  if (node.type === 'FunctionDeclaration') return;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent' || key === 'range' || key === 'loc') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === 'object' && !isFunction(item)) {
          walkSameFunctionScope(item, visit);
        }
      }
    } else if (value && typeof value === 'object' && !isFunction(value)) {
      walkSameFunctionScope(value, visit);
    }
  }
};

export const stripTsWrappers = (node) => {
  let cur = node;
  while (
    cur &&
    (cur.type === 'ChainExpression' ||
      cur.type === 'TSAsExpression' ||
      cur.type === 'TSNonNullExpression' ||
      cur.type === 'TSSatisfiesExpression' ||
      cur.type === 'TSTypeAssertion')
  ) {
    cur = cur.expression;
  }
  return cur;
};

export const extractListenerOptions = (optNode) => {
  const expr = stripTsWrappers(optNode);
  if (!expr) {
    return { capture: false, hasSignal: false, once: false, passive: null };
  }
  if (expr.type === 'Literal' && typeof expr.value === 'boolean') {
    return {
      capture: expr.value,
      hasSignal: false,
      once: false,
      passive: null,
    };
  }
  if (expr.type !== 'ObjectExpression') {
    return { capture: null, hasSignal: false, once: false, passive: 'opaque' };
  }
  let capture = false;
  let hasSignal = false;
  let once = false;
  let passive = null;
  for (const prop of expr.properties ?? []) {
    if (prop.type === 'SpreadElement') {
      return { capture: null, hasSignal: true, once: false, passive: true };
    }
    const key =
      prop.key?.type === 'Identifier'
        ? prop.key.name
        : prop.key?.type === 'Literal'
          ? String(prop.key.value)
          : null;
    if (key === 'signal') hasSignal = true;
    else if (key === 'once' && prop.value?.type === 'Literal') {
      once = prop.value.value === true;
    } else if (key === 'capture') {
      capture =
        prop.value?.type === 'Literal' ? Boolean(prop.value.value) : null;
    } else if (key === 'passive') {
      passive =
        prop.value?.type === 'Literal' ? Boolean(prop.value.value) : true;
    }
  }
  return { capture, hasSignal, once, passive };
};
