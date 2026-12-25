import { FAST_TEST_TIMEOUT_MS } from '../../config/test-suites.mjs';
import {
  childNodes,
  isFunctionValue,
  resolvedVariable,
  staticKeyName,
  writtenValues,
} from './shared.mjs';
import { calleeName, matcherOf } from './testing-assertions.mjs';

const TEST_CALLEES = new Set(['bench', 'describe', 'it', 'test']);

const numericValue = (node) => {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'number') {
    return node.value;
  }
  if (node.type === 'BinaryExpression' && node.operator === '*') {
    const left = numericValue(node.left);
    const right = numericValue(node.right);
    return left === null || right === null ? null : left * right;
  }
  return null;
};

const valuesOf = (context, node) =>
  node.type === 'Identifier' ? writtenValues(context, node) : [node];

const largestNumber = (context, node) =>
  Math.max(
    ...valuesOf(context, node).map((value) => numericValue(value) ?? -1)
  );

// Bun takes the timeout as a trailing number or options object; node:test
// takes the options object before the callback.
const timeoutOf = (context, node) => {
  for (const argument of node.arguments) {
    for (const value of valuesOf(context, argument)) {
      if (value.type !== 'ObjectExpression') continue;
      const property = value.properties.find(
        (entry) =>
          entry.type === 'Property' &&
          !entry.computed &&
          (entry.key.name ?? entry.key.value) === 'timeout'
      );
      if (property) {
        return {
          ms: largestNumber(context, property.value),
          node: value === argument ? property : argument,
        };
      }
    }
  }
  const last = node.arguments.at(-1);
  return node.arguments.length > 1 && last
    ? { ms: largestNumber(context, last), node: last }
    : null;
};

export const noRaisedTestTimeout = {
  create(context) {
    return {
      CallExpression(node) {
        const name = calleeName(node.callee);
        let timeout = null;

        const setsDefault =
          node.callee.type === 'MemberExpression'
            ? node.callee.property.name === 'setTimeout' && name === 'jest'
            : name === 'setDefaultTimeout';

        if (TEST_CALLEES.has(name)) {
          timeout = timeoutOf(context, node);
        } else if (setsDefault && node.arguments[0]) {
          timeout = {
            ms: largestNumber(context, node.arguments[0]),
            node: node.arguments[0],
          };
        }

        if (!timeout) return;
        if (timeout.ms <= FAST_TEST_TIMEOUT_MS) return;

        context.report({
          data: { ms: String(timeout.ms) },
          messageId: 'raised',
          node: timeout.node,
        });
      },
    };
  },
  meta: {
    docs: {
      description: 'A test keeps the 5,000 ms default deadline.',
    },
    messages: {
      raised:
        'This test raises its deadline to {{ms}} ms (baselined in this file: {{baselined}}). Make the case cheaper; a raised deadline hides a slow case.',
    },
    type: 'problem',
  },
};

const isZero = (node) => node?.type === 'Literal' && node.value === 0;

const isPromiseResolve = (context, identifier) => {
  const [definition] = resolvedVariable(context, identifier)?.defs ?? [];
  const executor = definition?.type === 'Parameter' ? definition.node : null;
  const promise = executor?.parent;
  return (
    executor?.params[0] === definition.name &&
    promise?.type === 'NewExpression' &&
    promise.callee.type === 'Identifier' &&
    promise.callee.name === 'Promise' &&
    promise.arguments[0] === executor
  );
};

export const noFixedSleep = {
  create(context) {
    const report = (node, delay) =>
      context.report({
        data: { delay: context.sourceCode.getText(delay) },
        messageId: 'sleep',
        node,
      });
    return {
      CallExpression(node) {
        const { callee } = node;
        const name =
          callee.type === 'Identifier'
            ? callee.name
            : callee.type === 'MemberExpression'
              ? staticKeyName(callee.property, callee.computed)
              : null;
        const [first, second] = node.arguments;
        if (name === 'waitForTimeout' && first && !isZero(first)) {
          report(node, first);
        }
        if (
          name === 'setTimeout' &&
          first?.type === 'Identifier' &&
          second &&
          !isZero(second) &&
          isPromiseResolve(context, first)
        ) {
          report(node, second);
        }
      },
    };
  },
  meta: {
    docs: {
      description: 'A browser spec waits for a state, never a fixed time.',
    },
    messages: {
      sleep:
        'This browser spec sleeps a fixed {{delay}} ms (baselined in this file: {{baselined}}). Wait for the state the next step needs, such as a web-first `expect` or `page.waitForFunction`; a fixed sleep flakes on a loaded host and wastes time on an idle one.',
    },
    type: 'problem',
  },
};

const CLOCK_READ = /\b(?:performance\.now|Date\.now|process\.hrtime)\b/u;

const BOUND_MATCHERS = new Set([
  'toBeGreaterThan',
  'toBeGreaterThanOrEqual',
  'toBeLessThan',
  'toBeLessThanOrEqual',
]);

const ORDERINGS = new Set(['<', '<=', '>', '>=']);

const referencedIdentifiers = (node) => {
  if (node.type === 'Identifier') return [node];
  if (node.type === 'MemberExpression') {
    return [
      ...referencedIdentifiers(node.object),
      ...(node.computed ? referencedIdentifiers(node.property) : []),
    ];
  }
  return childNodes(node).flatMap(referencedIdentifiers);
};

const returnedValues = (node) => {
  if (node.type === 'ReturnStatement') return [node.argument].filter(Boolean);
  if (isFunctionValue(node)) return [];
  return childNodes(node).flatMap(returnedValues);
};

// Whether a value reads the clock, directly or through what a binding it names
// is ever given, such as `const elapsed = performance.now() - start`. A named
// function counts by what it returns, so a helper that only times its steps
// does not mark every value it returns.
const readsClock = (node, context, seen = new Set()) => {
  if (!node || seen.has(node)) return false;
  seen.add(node);
  if (isFunctionValue(node)) {
    const values =
      node.body.type === 'BlockStatement'
        ? childNodes(node.body).flatMap(returnedValues)
        : [node.body];
    return values.some((value) => readsClock(value, context, seen));
  }
  if (CLOCK_READ.test(context.sourceCode.getText(node))) return true;
  return referencedIdentifiers(node).some((identifier) =>
    writtenValues(context, identifier).some((value) =>
      readsClock(value, context, seen)
    )
  );
};

export const noWallClockBound = {
  create(context) {
    return {
      CallExpression(node) {
        if (
          node.callee.type === 'MemberExpression' &&
          node.callee.object.name === 'assert' &&
          node.callee.property.name === 'ok'
        ) {
          const [value] = node.arguments;
          if (
            value?.type === 'BinaryExpression' &&
            ORDERINGS.has(value.operator) &&
            readsClock(value, context)
          ) {
            context.report({ messageId: 'wallClock', node });
          }
          return;
        }
        const matcher = matcherOf(node);
        if (!matcher) return;
        const [actual] = matcher.expectCall.arguments;
        const bounded = BOUND_MATCHERS.has(matcher.name)
          ? [actual, node.arguments[0]]
          : actual?.type === 'BinaryExpression' &&
              ORDERINGS.has(actual.operator)
            ? [actual]
            : [];
        if (!bounded.some((value) => readsClock(value, context))) return;
        context.report({ messageId: 'wallClock', node });
      },
    };
  },
  meta: {
    docs: {
      description:
        'A blocking test asserts correctness and work counts, never elapsed time.',
    },
    messages: {
      wallClock:
        'This test bounds elapsed wall-clock time (baselined in this file: {{baselined}}), which flakes on a loaded host and passes a slow change on a fast one. Count the work instead, or move the budget to a benchmark lane that asserts it only under `BENCH_MEASURE=1`.',
    },
    type: 'problem',
  },
};
