import { FAST_TEST_TIMEOUT_MS } from '../../config/test-suites.mjs';
import {
  childNodes,
  isFunction,
  isFunctionValue,
  memberName,
  relativeFilename,
  resolvedVariable,
  staticKeyName,
  walkSameFunctionScope,
  writtenValues,
} from './shared.mjs';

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

const calleeName = (callee) => {
  if (callee?.type === 'Identifier') return callee.name;
  if (callee?.type === 'MemberExpression') return calleeName(callee.object);
  if (callee?.type === 'CallExpression') return calleeName(callee.callee);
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

const READERS = new Set(['file', 'readFile', 'readFileSync']);

const SOURCE_FILE = /\.(?:c|m)?[jt]sx?$/u;

const NOT_SOURCE = /\.d\.[cm]?ts$|\.generated\./u;

const SOURCE_DIR = /(?:^|\/)src(?:\/|$)/u;

// Every string a node can contribute, with each value a binding is ever given
// joined in, so the gate fails closed on any write. Each node is read once.
const stringParts = (node, context, seen = new Set()) => {
  if (!node || seen.has(node)) return [];
  seen.add(node);
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return [node.value];
  }
  if (node.type === 'TemplateLiteral') {
    return [
      ...node.quasis.map((quasi) => quasi.value.cooked ?? ''),
      ...node.expressions.flatMap((child) => stringParts(child, context, seen)),
    ];
  }
  if (node.type === 'Identifier') {
    return writtenValues(context, node).flatMap((value) =>
      stringParts(value, context, seen)
    );
  }
  if (node.type === 'CallExpression' || node.type === 'NewExpression') {
    return node.arguments.flatMap((child) => stringParts(child, context, seen));
  }
  if (node.type === 'BinaryExpression') {
    return [
      ...stringParts(node.left, context, seen),
      ...stringParts(node.right, context, seen),
    ];
  }
  if (node.type === 'MemberExpression') {
    return stringParts(node.object, context, seen);
  }
  return [];
};

const readsBesideModule = (context, node) =>
  /\bimport\.meta\.(?:url|dir(?:name)?)\b|\b__dirname\b/u.test(
    context.sourceCode.getText(node)
  );

export const noSourceTextTest = {
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        const name =
          callee.type === 'Identifier'
            ? callee.name
            : callee.type === 'MemberExpression' && !callee.computed
              ? callee.property.name
              : null;
        if (!READERS.has(name) || node.arguments.length === 0) return;

        const parts = stringParts(node.arguments[0], context);
        const file = parts.find(
          (part) => SOURCE_FILE.test(part) && !NOT_SOURCE.test(part)
        );
        const inSource =
          parts.some((part) => SOURCE_DIR.test(part)) ||
          (readsBesideModule(context, node.arguments[0]) &&
            SOURCE_DIR.test(relativeFilename(context)));
        if (!file || !inSource) return;

        context.report({
          data: { file },
          messageId: 'sourceText',
          node,
        });
      },
    };
  },
  meta: {
    docs: {
      description: 'Tests assert behavior, not the text of source files.',
    },
    messages: {
      sourceText:
        'This test reads the source text of `{{file}}` (baselined in this file: {{baselined}}). Assert behavior through the public entry; a static invariant belongs in an oxlint rule or a check script.',
    },
    type: 'problem',
  },
};

const chainRoot = (node) =>
  node?.type === 'MemberExpression' ? chainRoot(node.object) : node;

const matcherOf = (node) => {
  const { callee } = node;
  if (callee.type !== 'MemberExpression' || callee.computed) return null;
  const root = chainRoot(callee.object);
  if (root?.type !== 'CallExpression') return null;
  return calleeName(root.callee) === 'expect'
    ? { expectCall: root, name: callee.property.name }
    : null;
};

const EXISTENCE_MATCHERS = new Set(['toBeDefined', 'toBeTruthy']);

const NOT_A_TEST = new Set([
  'afterAll',
  'afterEach',
  'beforeAll',
  'beforeEach',
  'describe',
  'step',
]);

const calleeMembers = (callee) =>
  callee?.type === 'MemberExpression'
    ? [
        ...calleeMembers(callee.object),
        staticKeyName(callee.property, callee.computed),
      ]
    : callee?.type === 'CallExpression'
      ? calleeMembers(callee.callee)
      : [];

const isTestCall = (node) => {
  const name = calleeName(node.callee);
  return (
    (name === 'it' || name === 'test') &&
    isFunction(node.arguments.at(-1)) &&
    !calleeMembers(node.callee).some((member) => NOT_A_TEST.has(member))
  );
};

// A call such as `expectSelection(editor, ...)` or `assert.equal(...)` asserts
// in a way this rule cannot read, and Testing Library's `getBy*` and `findBy*`
// queries throw unless their element renders, so the test is not judged.
const ASSERTING_CALLEE = /^(?:assert|expect|getBy|getAllBy|findBy|findAllBy)/u;

const assertsElsewhere = (callee) => {
  const name = calleeName(callee);
  if (name === 'expect') return false;
  if (ASSERTING_CALLEE.test(name ?? '')) return true;
  return (
    callee.type === 'MemberExpression' &&
    ASSERTING_CALLEE.test(staticKeyName(callee.property, callee.computed) ?? '')
  );
};

export const noExistenceOnlyTest = {
  create(context) {
    const tests = [];
    return {
      CallExpression(node) {
        if (isTestCall(node)) {
          tests.push({ judged: true, node, weak: 0 });
          return;
        }
        const test = tests.at(-1);
        if (!test) return;
        const matcher = matcherOf(node);
        if (matcher && EXISTENCE_MATCHERS.has(matcher.name)) test.weak += 1;
        else if (matcher || assertsElsewhere(node.callee)) test.judged = false;
      },
      'CallExpression:exit'(node) {
        if (tests.at(-1)?.node !== node) return;
        const test = tests.pop();
        if (!test.judged || test.weak === 0) return;
        context.report({ messageId: 'existence', node });
      },
      ThrowStatement() {
        const test = tests.at(-1);
        if (test) test.judged = false;
      },
    };
  },
  meta: {
    docs: {
      description:
        'A test asserts a value, not only that something exists or is truthy.',
    },
    messages: {
      existence:
        'Every assertion in this test is `toBeDefined` or `toBeTruthy` (baselined in this file: {{baselined}}), which passes for almost any wrong value. Assert the value users observe, or cut the test when another one already does.',
    },
    type: 'problem',
  },
};

const SNAPSHOT_MATCHERS = new Set([
  'toHaveScreenshot',
  'toMatchAriaSnapshot',
  'toMatchFileSnapshot',
  'toMatchInlineSnapshot',
  'toMatchSnapshot',
  'toThrowErrorMatchingInlineSnapshot',
  'toThrowErrorMatchingSnapshot',
]);

export const noSnapshot = {
  create(context) {
    return {
      CallExpression(node) {
        const matcher = matcherOf(node);
        if (!matcher || !SNAPSHOT_MATCHERS.has(matcher.name)) return;
        context.report({
          data: { matcher: matcher.name },
          messageId: 'snapshot',
          node,
        });
      },
    };
  },
  meta: {
    docs: {
      description: 'Tests assert named values, never a recorded snapshot.',
    },
    messages: {
      snapshot:
        '`{{matcher}}` approves whatever the code produced when it was recorded (baselined in this file: {{baselined}}). Assert the values the behavior promises, so the test fails for a named defect and not on every change.',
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

const PLATE_MODULE = /^(?:platejs|@platejs\/)/u;

const returnedObject = (factory) => {
  if (!isFunction(factory)) return null;
  if (factory.body.type === 'ObjectExpression') return factory.body;
  const last = factory.body.body?.at(-1);
  return last?.type === 'ReturnStatement' &&
    last.argument?.type === 'ObjectExpression'
    ? last.argument
    : null;
};

export const mockSpreadsModule = {
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type !== 'MemberExpression' ||
          callee.object.name !== 'mock' ||
          callee.property.name !== 'module'
        ) {
          return;
        }
        const [specifier, factory] = node.arguments;
        if (typeof specifier?.value !== 'string') return;
        if (!PLATE_MODULE.test(specifier.value)) return;
        const object = returnedObject(factory);
        if (!object) return;
        if (object.properties.some((entry) => entry.type === 'SpreadElement')) {
          return;
        }
        context.report({
          data: { module: specifier.value },
          messageId: 'partial',
          node: specifier,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        'A test that mocks a Plate module spreads the real module into the mock.',
    },
    messages: {
      partial:
        "This mock replaces all of `{{module}}` (baselined in this file: {{baselined}}), so the next export the code under test imports fails to link. Spread the real module first: `import * as actual from '{{module}}'`, then `...actual`.",
    },
    type: 'problem',
  },
};

const TEST_RUNNER_NAMES = new Set(['describe', 'it', 'test']);

const isTestRunnerReceiver = (node) => {
  if (!node) return false;
  if (node.type === 'Identifier') return TEST_RUNNER_NAMES.has(node.name);
  if (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.object.type === 'Identifier' &&
    node.object.name === 'test' &&
    node.property.type === 'Identifier' &&
    node.property.name === 'describe'
  ) {
    return true;
  }
  return false;
};

const isUnconditionalSkipCall = (args) => {
  if (args.length === 0) return true;
  const [first, second] = args;
  if (
    first?.type === 'Literal' &&
    (typeof first.value === 'string' || first.value === true)
  ) {
    return true;
  }
  if (first?.type === 'TemplateLiteral') return true;
  if (
    second?.type === 'FunctionExpression' ||
    second?.type === 'ArrowFunctionExpression'
  ) {
    return true;
  }
  return false;
};

export const noOnlyOrUnconditionalSkip = {
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression' || callee.computed) return;
        const prop = callee.property.name;
        if (
          (prop === 'only' || prop === 'skip') &&
          isTestRunnerReceiver(callee.object)
        ) {
          if (prop === 'only') {
            context.report({ messageId: 'only', node });
          } else if (isUnconditionalSkipCall(node.arguments)) {
            context.report({ messageId: 'unconditionalSkip', node });
          }
          return;
        }
        if (
          prop === 'each' &&
          callee.object.type === 'MemberExpression' &&
          !callee.object.computed &&
          (callee.object.property.name === 'only' ||
            callee.object.property.name === 'skip') &&
          isTestRunnerReceiver(callee.object.object)
        ) {
          context.report({
            messageId:
              callee.object.property.name === 'only'
                ? 'only'
                : 'unconditionalSkip',
            node,
          });
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow .only and unconditional .skip calls in test files; runtime capability skips must pass a dynamic condition.',
    },
    messages: {
      only: 'Remove `.only` from test/describe before committing; focused test runs silently skip the rest of the suite.',
      unconditionalSkip:
        'Unconditional `.skip` silently disables coverage. Delete obsolete tests or guard runtime capability skips with a dynamic condition (for example `test.skip(browserName !== "chromium", reason)` or `test.skipIf(cond)`).',
    },
    type: 'problem',
  },
};

const POLLING_SLEEP_CALLEES = new Set([
  'delay',
  'nextTick',
  'requestAnimationFrame',
  'setImmediate',
  'setTimeout',
  'sleep',
  'wait',
  'waitAfterFrame',
  'waitForTimeout',
  'waitMs',
  'yieldNow',
]);

const isPollingAwait = (node) => {
  if (node?.type !== 'AwaitExpression') return false;
  let awaited = false;
  const scanAwait = (child) => {
    if (awaited || !child || typeof child !== 'object') return;
    if (
      child.type === 'DoWhileStatement' ||
      child.type === 'ForStatement' ||
      child.type === 'WhileStatement'
    ) {
      return;
    }
    if (child.type === 'CallExpression') {
      const name =
        child.callee?.type === 'Identifier'
          ? child.callee.name
          : memberName(child.callee);
      if (name && POLLING_SLEEP_CALLEES.has(name)) {
        awaited = true;
        return;
      }
      if (
        child.callee?.type === 'MemberExpression' &&
        child.callee.object?.type === 'Identifier' &&
        child.callee.object.name === 'Promise' &&
        memberName(child.callee) === 'resolve'
      ) {
        awaited = true;
        return;
      }
    }
    for (const [key, value] of Object.entries(child)) {
      if (key === 'parent' || key === 'range' || key === 'loc') continue;
      if (Array.isArray(value)) {
        for (const item of value) scanAwait(item);
      } else if (value && typeof value === 'object') {
        scanAwait(value);
      }
    }
  };
  scanAwait(node.argument);
  return awaited;
};

export const noPollingLoopInTests = {
  create(context) {
    const checkLoop = (node) => {
      let offender = null;
      walkSameFunctionScope(node.body, (child) => {
        if (offender) return;
        if (isPollingAwait(child)) {
          offender = child;
        }
      });
      if (offender) {
        context.report({
          messageId: 'pollingLoop',
          node: offender,
        });
      }
    };
    return {
      DoWhileStatement: checkLoop,
      ForStatement: checkLoop,
      WhileStatement: checkLoop,
    };
  },
  meta: {
    docs: {
      description:
        'Disallow polling loops in tests that spin on sleep, setTimeout, rAF, or Promise.resolve.',
    },
    messages: {
      pollingLoop:
        'Do not spin-poll with timer or frame waits inside a loop (baselined in this file: {{baselined}}). Await the condition, event, or milestone directly.',
    },
    type: 'problem',
  },
};
