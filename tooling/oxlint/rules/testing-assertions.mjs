import {
  isFunction,
  relativeFilename,
  staticKeyName,
  writtenValues,
} from './shared.mjs';

export const calleeName = (callee) => {
  if (callee?.type === 'Identifier') return callee.name;
  if (callee?.type === 'MemberExpression') return calleeName(callee.object);
  if (callee?.type === 'CallExpression') return calleeName(callee.callee);
  return null;
};

const chainRoot = (node) =>
  node?.type === 'MemberExpression' ? chainRoot(node.object) : node;

export const matcherOf = (node) => {
  const { callee } = node;
  if (callee.type !== 'MemberExpression' || callee.computed) return null;
  const root = chainRoot(callee.object);
  if (root?.type !== 'CallExpression') return null;
  return calleeName(root.callee) === 'expect'
    ? { expectCall: root, name: callee.property.name }
    : null;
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
