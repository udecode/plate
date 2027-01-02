import { createRequire } from 'node:module';

import { selectJsPlugins } from 'ultracite/oxlint/js-plugins';
import nextJsPlugins from 'ultracite/oxlint/next/js-plugins';

import {
  getFileScan,
  HAS_HOOK_TOKEN_RE,
  NEVER_RUN,
  RULE_GUARDS,
} from './react-doctor-guards.mjs';

const require = createRequire(import.meta.url);
const EMPTY_VISITORS = Object.freeze({});

let cachedUpstreamRules = null;
const getUpstreamRules = () => {
  if (!cachedUpstreamRules) {
    const loaded = require('oxlint-plugin-react-doctor');
    const plugin = loaded?.default ?? loaded;
    cachedUpstreamRules = plugin?.rules ?? {};
  }
  return cachedUpstreamRules;
};

const unwrapTsExpr = (node) => {
  let current = node;
  while (
    current &&
    (current.type === 'TSAsExpression' ||
      current.type === 'TSTypeAssertion' ||
      current.type === 'TSNonNullExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'ParenthesizedExpression')
  ) {
    current = current.expression;
  }
  return current;
};

const createMemoWithDefaultValueRule = () => ({
  meta: {
    type: 'suggestion',
  },
  create(context) {
    const scan = getFileScan(context);
    if (!scan) {
      return (
        getUpstreamRules()['rerender-memo-with-default-value']?.create(
          context
        ) ?? EMPTY_VISITORS
      );
    }

    const hasEmptyDefault = scan.hasEmptyDefault();
    const hasCustomHookToken = scan.hasCustomHookToken();
    if (!hasEmptyDefault && !hasCustomHookToken) {
      return EMPTY_VISITORS;
    }

    const upstreamRule = getUpstreamRules()['rerender-memo-with-default-value'];
    if (!upstreamRule?.create) return EMPTY_VISITORS;
    const visitors = upstreamRule.create(context);
    if (!visitors || typeof visitors !== 'object') return visitors;

    const pruned = {};
    if (hasEmptyDefault) {
      if (visitors.Program) pruned.Program = visitors.Program;
      if (visitors.FunctionDeclaration) {
        pruned.FunctionDeclaration = visitors.FunctionDeclaration;
      }
      if (visitors.VariableDeclarator) {
        pruned.VariableDeclarator = visitors.VariableDeclarator;
      }
    }

    if (hasCustomHookToken && visitors.CallExpression) {
      if (scan.hasLocalCustomHook()) {
        pruned.CallExpression = visitors.CallExpression;
      } else {
        const importedCustomHooks = new Set();
        pruned.ImportDeclaration = (node) => {
          const source = node.source?.value;
          if (typeof source !== 'string' || source === 'react') return;
          for (const spec of node.specifiers ?? []) {
            if (spec.type === 'ImportSpecifier') {
              const localName = spec.local?.name;
              const importedName =
                spec.imported?.type === 'Identifier'
                  ? spec.imported.name
                  : spec.imported?.value;
              if (
                localName &&
                (HAS_HOOK_TOKEN_RE.test(localName) ||
                  (typeof importedName === 'string' &&
                    HAS_HOOK_TOKEN_RE.test(importedName)))
              ) {
                importedCustomHooks.add(localName);
              }
            } else if (spec.type === 'ImportDefaultSpecifier') {
              const localName = spec.local?.name;
              if (
                typeof localName === 'string' &&
                HAS_HOOK_TOKEN_RE.test(localName)
              ) {
                importedCustomHooks.add(localName);
              }
            }
          }
        };
        const callVisitor = visitors.CallExpression;
        pruned.CallExpression = (node) => {
          if (importedCustomHooks.size === 0) return;
          const callee = unwrapTsExpr(node.callee);
          if (
            callee?.type === 'Identifier' &&
            importedCustomHooks.has(callee.name)
          ) {
            callVisitor(node);
          }
        };
      }
    }

    return pruned;
  },
});

const createLazyRule = (name) => {
  if (name === 'rerender-memo-with-default-value') {
    return createMemoWithDefaultValueRule();
  }
  const guard = RULE_GUARDS[name];
  if (guard === NEVER_RUN) {
    return {
      meta: { type: 'suggestion' },
      create: () => EMPTY_VISITORS,
    };
  }
  return {
    meta: { type: 'suggestion' },
    create(context) {
      if (guard) {
        const scan = getFileScan(context);
        if (scan && !guard(scan)) return EMPTY_VISITORS;
      }
      const upstreamRule = getUpstreamRules()[name];
      if (!upstreamRule || typeof upstreamRule.create !== 'function') {
        return EMPTY_VISITORS;
      }
      return upstreamRule.create(context);
    },
  };
};

const referencedRuleNames = new Set([
  ...Object.keys(selectJsPlugins(['react-doctor']).rules ?? {}),
  ...Object.keys(nextJsPlugins.rules ?? {}),
  ...Object.keys(RULE_GUARDS).map((name) => `react-doctor/${name}`),
]);

const rules = {};
for (const fullName of referencedRuleNames) {
  if (!fullName.startsWith('react-doctor/')) continue;
  const name = fullName.slice('react-doctor/'.length);
  rules[name] = createLazyRule(name);
}

export default {
  meta: {
    name: 'react-doctor',
  },
  rules,
};
