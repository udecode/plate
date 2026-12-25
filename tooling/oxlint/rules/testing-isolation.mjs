import { isFunction, memberName, walkSameFunctionScope } from './shared.mjs';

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
