import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { noUnsafeDictionaryTypeRule } from './anti-slop-dictionary.mjs';

const require = createRequire(import.meta.url);
const antiSlopConfigPath = require.resolve('ultracite/oxlint/anti-slop');
const upstreamPluginPath = path.join(
  path.dirname(antiSlopConfigPath),
  'plugin.mjs'
);
const upstreamModule = await import(pathToFileURL(upstreamPluginPath).href);
const upstreamPlugin = upstreamModule.default;

const assertionKinds = new Set(['TSAsExpression', 'TSTypeAssertion']);

const unwrapParentheses = (node) => {
  let current = node;

  while (current.type === 'ParenthesizedExpression') {
    current = current.expression;
  }

  return current;
};

const isTopType = (type) =>
  type.type === 'TSAnyKeyword' || type.type === 'TSUnknownKeyword';

const hasExplicitTopTypeBridge = (node) => {
  if (!assertionKinds.has(node.type) || isTopType(node.typeAnnotation)) {
    return false;
  }

  const bridge = unwrapParentheses(node.expression);

  if (!assertionKinds.has(bridge.type) || !isTopType(bridge.typeAnnotation)) {
    return false;
  }

  const source = unwrapParentheses(bridge.expression);

  return !assertionKinds.has(source.type);
};

const isTypeAssertionAnnotation = (node) => {
  let current = node;
  let { parent } = current;

  while (
    parent !== null &&
    parent.type.startsWith('TS') &&
    !assertionKinds.has(parent.type)
  ) {
    current = parent;
    ({ parent } = parent);
  }

  return (
    parent !== null &&
    assertionKinds.has(parent.type) &&
    parent.typeAnnotation === current
  );
};

const typeReferenceName = (node) =>
  node.type === 'TSTypeReference' && node.typeName.type === 'Identifier'
    ? node.typeName.name
    : null;

const isAnyConditionalFallback = (node) => {
  let current = node;
  let { parent } = current;

  while (parent !== null && parent.type.startsWith('TS')) {
    if (
      parent.type === 'TSConditionalType' &&
      parent.trueType === current &&
      typeReferenceName(parent.checkType) === 'IsAny'
    ) {
      return true;
    }

    current = parent;
    ({ parent } = parent);
  }

  return false;
};

const isJsxIntrinsicElementsDictionary = (node) => {
  let current = node.parent;

  while (current !== null && current.type !== 'Program') {
    if (
      current.type === 'TSInterfaceDeclaration' &&
      current.id.name === 'IntrinsicElements'
    ) {
      return true;
    }

    current = current.parent;
  }

  return false;
};

const shouldSuppressUnsafeDictionary = ({ data, node }) =>
  data?.value === 'unknown' ||
  isTypeAssertionAnnotation(node) ||
  isAnyConditionalFallback(node) ||
  isJsxIntrinsicElementsDictionary(node);

const wrapContext = (context, shouldSuppress) => {
  const { report } = context;

  return Object.create(context, {
    report: {
      configurable: true,
      enumerable: true,
      value: (descriptor, ...extraArguments) => {
        if (!shouldSuppress(descriptor)) report(descriptor, ...extraArguments);
      },
      writable: true,
    },
  });
};

const TS_FILE_RE = /\.[cm]?tsx?$/u;
const HAS_TYPE_ASSERTION_TOKEN_RE = /\bas\b|</u;

const ANTI_SLOP_FILE_GUARDS = {
  'no-chained-type-assertions': (text, filename) =>
    TS_FILE_RE.test(filename) && HAS_TYPE_ASSERTION_TOKEN_RE.test(text),
  'no-module-mocking': (text) => text.includes('mock') || text.includes('Mock'),
  'no-unknown-type-aliases': (text, filename) =>
    TS_FILE_RE.test(filename) && text.includes('unknown'),
  'no-unsafe-dictionary-type': (text, filename) =>
    TS_FILE_RE.test(filename) &&
    (text.includes('Record') || text.includes('[')),
  'no-widen-then-assert': (text, filename) =>
    TS_FILE_RE.test(filename) && HAS_TYPE_ASSERTION_TOKEN_RE.test(text),
};

const EMPTY_VISITORS = Object.freeze({});

const withGuard = (ruleName, rule) => {
  const guard = ANTI_SLOP_FILE_GUARDS[ruleName];
  if (!guard) return rule;
  return {
    ...rule,
    create: (context) => {
      const text = context.sourceCode?.text;
      if (typeof text === 'string' && !guard(text, context.filename ?? '')) {
        return EMPTY_VISITORS;
      }
      return rule.create(context);
    },
    ...(typeof rule.createOnce === 'function'
      ? {
          createOnce: (context) => {
            const visitor = rule.createOnce(context);
            const upstreamBefore = visitor.before;
            return {
              ...visitor,
              before() {
                const text = context.sourceCode?.text;
                if (
                  typeof text === 'string' &&
                  !guard(text, context.filename ?? '')
                ) {
                  return false;
                }
                return upstreamBefore ? upstreamBefore.call(this) : undefined;
              },
            };
          },
        }
      : {}),
  };
};

const refineRule = (rule, shouldSuppress, description) => ({
  ...rule,
  meta: {
    ...rule.meta,
    docs: {
      ...rule.meta.docs,
      description,
    },
  },
  create: (context) => rule.create(wrapContext(context, shouldSuppress)),
  createOnce: (context) =>
    rule.createOnce(wrapContext(context, shouldSuppress)),
});

const baseRules = {
  ...upstreamPlugin.rules,
  'no-chained-type-assertions': refineRule(
    upstreamPlugin.rules['no-chained-type-assertions'],
    ({ node }) => hasExplicitTopTypeBridge(node),
    'Disallow accidental chained TypeScript assertions while preserving explicit unknown or any bridges.'
  ),
  'no-unsafe-dictionary-type': refineRule(
    noUnsafeDictionaryTypeRule,
    shouldSuppressUnsafeDictionary,
    'Disallow unchecked open dictionary contracts while preserving type-safe unknown values, local runtime assertions, explicit any propagation, and JSX host declarations.'
  ),
};

const rules = Object.fromEntries(
  Object.entries(baseRules).map(([name, rule]) => [name, withGuard(name, rule)])
);

export default {
  ...upstreamPlugin,
  meta: {
    ...upstreamPlugin.meta,
    name: 'plate-anti-slop',
  },
  rules,
};
