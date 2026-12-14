import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { FAST_TEST_TIMEOUT_MS } from '../config/test-suites.mjs';
import { privatePackageNamePattern } from '../scripts/finalize-plate-declarations.mjs';
import {
  lineIdentity,
  mergeBaselines,
  readBaseline,
} from '../scripts/finding-baseline.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

export const baselineFile = 'tooling/oxlint/plate-baseline.json';
// The findings in files udecode/plate-private tracks, so their lines stay private.
export const privateBaselineFile = 'tooling/oxlint/plate-baseline.private.json';

const baseline = mergeBaselines([
  readBaseline(baselineFile),
  readBaseline(privateBaselineFile),
]);

/** The environment `plate-baseline.mjs` lints with to count every instance. */
export const reportAllEnv = { PLATE_LINT_BASELINE: 'report-all' };

const INFERRING_METHODS = new Set(['read', 'transaction', 'update']);

const INFERRING_HOOKS = new Set([
  'useEditorSelector',
  'useElementSelector',
  'usePluginOption',
]);

const TEST_CALLEES = new Set(['bench', 'describe', 'it', 'test']);

const STRUCTURAL_WRAPPERS = new Set([
  'Omit',
  'Partial',
  'Pick',
  'Readonly',
  'Required',
]);

const EXCEPTION_HORIZON_DAYS = 90;

// ISO dates order correctly as text.
const isoDay = (date) => date.toISOString().slice(0, 10);

const EXCEPTION_SUFFIX =
  /--\s*\S.*;\s*expires\s+(\d{4}-\d{2}-\d{2})\s*;\s*approved\s+\S+/u;

const DISABLE_DIRECTIVE =
  /^\s*(?:oxlint|eslint)-disable(-next-line|-line)?\b(.*)$/su;

const relativeFilename = (context) =>
  path.relative(repoRoot, context.filename).split(path.sep).join('/');

const lineOf = (text, index) => text.slice(0, index).split('\n').length;

// Lines a `plate/<rule>` disable directive covers. oxlint suppresses those
// reports itself, so they never consume a baseline entry.
const exceptedLines = (context, ruleName) => {
  const { text } = context.sourceCode;
  const lines = new Set();
  for (const comment of context.sourceCode.getAllComments()) {
    const directive = DISABLE_DIRECTIVE.exec(comment.value);
    if (!directive?.[2].includes(`plate/${ruleName}`)) continue;
    const line = lineOf(text, comment.range[1]);
    lines.add(directive[1] === '-next-line' ? line + 1 : line);
  }
  return lines;
};

export const withBaseline = (ruleName, rule, entries = baseline) => ({
  ...rule,
  baselined: true,
  create(context) {
    const listed =
      entries[`plate/${ruleName}`]?.[relativeFilename(context)] ?? [];
    const counted = (descriptor) => ({
      ...descriptor,
      data: { ...descriptor.data, baselined: String(listed.length) },
    });
    const reportAll =
      process.env.PLATE_LINT_BASELINE === reportAllEnv.PLATE_LINT_BASELINE;
    const found = [];
    const descriptors = Object.getOwnPropertyDescriptors(context);
    descriptors.report = {
      ...descriptors.report,
      value: reportAll
        ? (descriptor) => context.report(counted(descriptor))
        : (descriptor) => found.push(descriptor),
    };
    const visitors = rule.create(
      Object.create(Object.getPrototypeOf(context), descriptors)
    );
    if (reportAll) return visitors;
    const exit = visitors['Program:exit'];

    return {
      ...visitors,
      'Program:exit'(node) {
        exit?.(node);
        const { text } = context.sourceCode;
        const excepted = exceptedLines(context, ruleName);
        const unlisted = [...listed];
        for (const descriptor of found) {
          const line = lineOf(text, descriptor.node.range[0]);
          const index = excepted.has(line)
            ? -1
            : unlisted.indexOf(lineIdentity(text, line));
          if (index !== -1) {
            unlisted.splice(index, 1);
            continue;
          }
          context.report(counted(descriptor));
        }
      },
    };
  },
});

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

const annotatedParams = (fn) =>
  fn.params.filter(
    (param) =>
      param.typeAnnotation ||
      (param.type === 'AssignmentPattern' && param.left.typeAnnotation) ||
      (param.type === 'RestElement' && param.typeAnnotation)
  );

const isFunction = (node) =>
  node?.type === 'ArrowFunctionExpression' ||
  node?.type === 'FunctionExpression';

// A `@ts-expect-error` on the line above proves an annotation is rejected,
// which AGENTS.md keeps as an intentional type assertion.
const isTypeRejectionAssertion = (context, node) => {
  const { text } = context.sourceCode;
  const lineStart = text.lastIndexOf('\n', node.range[0] - 1);
  const previousLineStart = text.lastIndexOf('\n', lineStart - 1);
  return text
    .slice(previousLineStart + 1, node.range[0])
    .includes('@ts-expect-error');
};

const noAnnotatedInferredCallback = {
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        const name =
          callee.type === 'MemberExpression' &&
          !callee.computed &&
          INFERRING_METHODS.has(callee.property.name)
            ? `.${callee.property.name}`
            : callee.type === 'Identifier' && INFERRING_HOOKS.has(callee.name)
              ? callee.name
              : null;
        if (!name) return;

        for (const argument of node.arguments) {
          if (
            !isFunction(argument) ||
            isTypeRejectionAssertion(context, argument)
          ) {
            continue;
          }
          for (const param of annotatedParams(argument)) {
            context.report({
              data: { name },
              messageId: 'annotated',
              node: param,
            });
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Callbacks passed to editor reads, updates and selector hooks infer their parameters.',
    },
    messages: {
      annotated:
        '{{name}} infers this parameter. Remove the annotation; when inference fails, fix the editor or plugin generic at its owner instead of annotating the caller.',
    },
    type: 'problem',
  },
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

const noRaisedTestTimeout = {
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

const resolvedVariable = (context, identifier) =>
  context.sourceCode
    .getScope(identifier)
    .references.find((reference) => reference.identifier === identifier)
    ?.resolved;

const laterWrites = (variable) =>
  variable?.references.filter(
    (reference) => reference.isWrite() && !reference.init
  ) ?? [];

const writtenValues = (context, identifier) => {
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

const noSourceTextTest = {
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

const noExistenceOnlyTest = {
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

const noSnapshot = {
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

const noFixedSleep = {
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

const childNodes = (node) =>
  Object.entries(node).flatMap(([key, value]) =>
    key === 'parent'
      ? []
      : (Array.isArray(value) ? value : [value]).filter(
          (child) => typeof child?.type === 'string'
        )
  );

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

const isFunctionValue = (node) =>
  isFunction(node) || node.type === 'FunctionDeclaration';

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

const noWallClockBound = {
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

const noAsNever = {
  create(context) {
    return {
      TSAsExpression(node) {
        if (node.typeAnnotation.type !== 'TSNeverKeyword') return;
        context.report({ messageId: 'asNever', node });
      },
    };
  },
  meta: {
    docs: {
      description: 'Source widens a callee instead of casting to never.',
    },
    messages: {
      asNever:
        '`as never` silences a callee that rejects this value (baselined in this file: {{baselined}}). Widen the callee parameter, such as a runtime lookup taking the carrier `getEditorRuntimeOwner` takes, instead of casting.',
    },
    type: 'problem',
  },
};

const TIMER_METHODS = new Set([
  'clearInterval',
  'clearTimeout',
  'setInterval',
  'setTimeout',
]);
const REALM_GLOBALS = new Set(['globalThis', 'self', 'window']);

const noDOMWindowTimer = {
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression') return;
        const method = callee.computed
          ? callee.property.type === 'Literal' && callee.property.value
          : callee.property.name;
        if (!TIMER_METHODS.has(method)) return;
        if (
          callee.object.type === 'Identifier' &&
          REALM_GLOBALS.has(callee.object.name) &&
          !resolvedVariable(context, callee.object)?.defs.length
        ) {
          return;
        }
        context.report({
          data: {
            method,
            receiver: context.sourceCode.getText(callee.object),
          },
          messageId: 'domWindowTimer',
          node,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Editor code takes timers from its own realm, never from the window of the document it renders into.',
    },
    messages: {
      domWindowTimer:
        '`{{receiver}}.{{method}}` uses the timers of a DOM window, which never run in a frame sandboxed without `allow-scripts`. Call `globalThis.{{method}}`.',
    },
    type: 'problem',
  },
};

// TypeScript's scanner tests a line comment whole and a block comment from the
// start of its last line. It reads `@ts-nocheck` only as a `//` pragma before
// the file's first token, in any case.
const SUPPRESSION_LINE = /^\/\/\/?\s*@(ts-expect-error|ts-ignore)/u;
const SUPPRESSION_BLOCK = /^(?:\/|\*)*\s*@(ts-expect-error|ts-ignore)/u;
const NOCHECK_PRAGMA = /^\/\/\/?\s*@(ts-nocheck)(?:[^\S\r\n]|:|$)/iu;
const LAST_LINE = /[^\n\r\u2028\u2029]*$/u;

const directiveAt = (pattern, text, start) => {
  const trimmed = text.trimStart();
  const match = pattern.exec(trimmed);
  if (!match) return null;
  const at = start + text.length - trimmed.length + trimmed.indexOf('@');
  return { directive: match[1], range: [at, at + 1 + match[1].length] };
};

const suppressionIn = (comment, leading) => {
  const [start] = comment.range;
  if (comment.type === 'Line') {
    const text = `//${comment.value}`;
    return (
      directiveAt(SUPPRESSION_LINE, text, start) ??
      (leading ? directiveAt(NOCHECK_PRAGMA, text, start) : null)
    );
  }
  if (comment.type !== 'Block') return null;
  const text = `/*${comment.value}*/`;
  const lastLine = text.search(LAST_LINE);
  return directiveAt(SUPPRESSION_BLOCK, text.slice(lastLine), start + lastLine);
};

const noTsSuppression = {
  create(context) {
    return {
      Program(node) {
        const firstToken = node.body[0]?.range[0] ?? Number.POSITIVE_INFINITY;
        for (const comment of context.sourceCode.getAllComments()) {
          const found = suppressionIn(comment, comment.range[1] <= firstToken);
          if (!found) continue;
          context.report({
            data: { directive: found.directive },
            messageId: 'suppressed',
            node: { range: found.range },
          });
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Source declares the types it is missing instead of suppressing the type error.',
    },
    messages: {
      suppressed:
        "`@{{directive}}` hides a type error instead of fixing it (baselined in this file: {{baselined}}). Declare the missing types, such as a `declare module` in a local `.d.ts` or the dependency's own types, or repair the owning API type.",
    },
    type: 'problem',
  },
};

const isStructuralEditorShape = (annotation) => {
  if (!annotation) return false;
  if (annotation.type === 'TSTypeLiteral') return true;
  if (
    annotation.type === 'TSTypeReference' &&
    annotation.typeName.type === 'Identifier' &&
    STRUCTURAL_WRAPPERS.has(annotation.typeName.name)
  ) {
    return true;
  }
  if (annotation.type === 'TSIntersectionType') {
    return annotation.types.some(isStructuralEditorShape);
  }
  return false;
};

const EDITOR_HANDLE_TYPES = new Set([
  'BaseEditor',
  'Editor',
  'EditorCoreStateView',
  'EditorStateView',
  'EditorUpdateTransaction',
  'PlateEditor',
  'ReactEditor',
]);

const editorHandleName = (annotation) => {
  if (!annotation) return null;
  if (
    annotation.type === 'TSTypeReference' &&
    annotation.typeName.type === 'Identifier' &&
    EDITOR_HANDLE_TYPES.has(annotation.typeName.name)
  ) {
    return annotation.typeName.name;
  }
  if (annotation.type === 'TSIndexedAccessType') {
    return editorHandleName(annotation.objectType);
  }
  return null;
};

const noEditorPick = {
  create(context) {
    return {
      TSTypeReference(node) {
        if (
          node.typeName.type !== 'Identifier' ||
          node.typeName.name !== 'Pick'
        ) {
          return;
        }
        const firstArg =
          node.typeArguments?.params?.[0] ?? node.typeParameters?.params?.[0];
        const target = editorHandleName(firstArg);
        if (!target) return;
        context.report({
          data: { target },
          messageId: 'editorPick',
          node,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Source accepts Editor, EditorStateView, or EditorUpdateTransaction directly instead of Pick<Editor*, ...> structural slices.',
    },
    messages: {
      editorPick:
        '`Pick<{{target}}, ...>` creates a one-off structural editor slice (baselined in this file: {{baselined}}). Accept `{{target}}`, read `editor.plugin(Plugin)`, or pass the domain value.',
    },
    type: 'problem',
  },
};

const noOneOffEditorType = {
  create(context) {
    const check = (id, shape) => {
      if (!id.name.endsWith('Editor') || !shape) return;
      context.report({
        data: { name: id.name },
        messageId: 'oneOff',
        node: id,
      });
    };

    return {
      TSInterfaceDeclaration(node) {
        check(node.id, (node.extends ?? []).length === 0);
      },
      TSTypeAliasDeclaration(node) {
        check(node.id, isStructuralEditorShape(node.typeAnnotation));
      },
    };
  },
  meta: {
    docs: {
      description:
        'Source uses Editor or a plugin-scoped editor instead of a one-off structural editor type.',
    },
    messages: {
      oneOff:
        '`{{name}}` is a one-off structural editor type (baselined in this file: {{baselined}}). Accept `Editor`, read `editor.plugin(Plugin)`, or pass the domain value.',
    },
    type: 'problem',
  },
};

const noSecondName = {
  create(context) {
    const report = (node, name) =>
      context.report({ data: { name }, messageId: 'alias', node });

    return {
      ExportNamedDeclaration(node) {
        const { declaration } = node;

        if (
          declaration?.type === 'TSTypeAliasDeclaration' &&
          declaration.typeAnnotation.type === 'TSTypeReference' &&
          declaration.typeAnnotation.typeName.type === 'Identifier' &&
          !declaration.typeAnnotation.typeArguments &&
          !declaration.typeParameters &&
          declaration.typeAnnotation.typeName.name !== declaration.id.name
        ) {
          report(declaration.id, declaration.typeAnnotation.typeName.name);
        }

        if (declaration?.type === 'VariableDeclaration') {
          for (const declarator of declaration.declarations) {
            if (declarator.init?.type === 'Identifier') {
              report(declarator.id, declarator.init.name);
            }
          }
        }
      },
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (
            comment.type === 'Block' &&
            /@deprecated\b/u.test(comment.value)
          ) {
            report(comment, 'a deprecated export');
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'A rename moves the owner and its callers instead of keeping a second name.',
    },
    messages: {
      alias:
        'Second name for {{name}} (baselined in this file: {{baselined}}). Rename at the owner and migrate callers instead of keeping an alias, shim or @deprecated export.',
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

const mockSpreadsModule = {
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

const PLITE_SOURCE_PATH = /^\.{1,2}\/(?:.*\/)?plitejs\/src(?:\/|$)/u;

const noRelativePliteSource = {
  create(context) {
    const check = (source) => {
      if (typeof source?.value !== 'string') return;
      if (!PLITE_SOURCE_PATH.test(source.value)) return;
      context.report({
        data: { path: source.value },
        messageId: 'relative',
        node: source,
      });
    };

    return {
      ExportAllDeclaration: ({ source }) => check(source),
      ExportNamedDeclaration: ({ source }) => check(source),
      ImportDeclaration: ({ source }) => check(source),
      ImportExpression: ({ source }) => check(source),
    };
  },
  meta: {
    docs: {
      description:
        'Plate source and www reach plitejs through its entrypoints, never a relative source path.',
    },
    messages: {
      relative:
        '`{{path}}` reaches plitejs source by a relative path (baselined in this file: {{baselined}}), which skips the plitejs import ban. Import through a Plate facade bridge, or export the symbol from `plitejs/internal`.',
    },
    type: 'problem',
  },
};

const noPliteJsdoc = {
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (comment.type !== 'Block' || !comment.value.startsWith('*')) {
            continue;
          }
          const match = privatePackageNamePattern.exec(comment.value);
          if (!match) continue;
          const mentionStart = comment.range[0] + '/*'.length + match.index;
          context.report({
            messageId: 'named',
            node: { range: [mentionStart, mentionStart + match[0].length] },
          });
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'JSDoc in platejs source never names Plite, because the build copies it into the published declarations.',
    },
    messages: {
      named:
        'This JSDoc names Plite (baselined in this file: {{baselined}}). The platejs build copies JSDoc into its published declarations, where `tooling/scripts/finalize-plate-declarations.mjs` refuses any Plite mention at `pnpm build`. Describe the behavior without naming the private layer.',
    },
    type: 'problem',
  },
};

const memberName = (node) => {
  if (node?.type !== 'MemberExpression') return null;
  if (!node.computed) return node.property.name;
  return typeof node.property.value === 'string' ? node.property.value : null;
};

// `a?.b`, `a!` and the `a` of `a ?? {}` all read the value `a`.
const readValue = (node) => {
  if (
    node?.type === 'ChainExpression' ||
    node?.type === 'TSNonNullExpression'
  ) {
    return readValue(node.expression);
  }
  if (node?.type === 'LogicalExpression' && node.operator !== '&&') {
    return readValue(node.left);
  }
  return node;
};

// A content program's fixed slots and child counts decide where children fit;
// `allowsText` alone classifies a node and places nothing.
const PLACEMENT_FIELDS = new Set(['max', 'min', 'prefix']);

const propertyKey = (property) =>
  property.type === 'Property'
    ? (property.key.name ?? property.key.value)
    : undefined;

// The value one const binds to an identifier, with the key it was
// destructured from, if any.
const constBinding = (context, identifier) => {
  const variable = resolvedVariable(context, identifier);
  if (!variable || laterWrites(variable).length > 0) return null;
  const [definition] = variable.defs;
  if (definition?.type !== 'Variable') return null;
  const { id, init } = definition.node;
  if (id.type === 'Identifier') return { init, key: undefined };
  if (id.type !== 'ObjectPattern') return null;
  const property = id.properties.find(
    (candidate) =>
      candidate.type === 'Property' &&
      candidate.value.range[0] === definition.name.range[0]
  );

  return property ? { init, key: propertyKey(property) } : null;
};

const isSchema = (context, node, depth = 0) => {
  const value = readValue(node);
  if (memberName(value) === 'schema') return true;
  if (value?.type === 'CallExpression') {
    return (
      value.callee.type === 'Identifier' &&
      value.callee.name === 'getEditorSchema'
    );
  }
  if (value?.type !== 'Identifier') return false;
  if (value.name === 'schema') return true;
  if (depth > 4) return false;
  const binding = constBinding(context, value);
  if (!binding) return false;

  return (
    binding.key === 'schema' ||
    (binding.key === undefined && isSchema(context, binding.init, depth + 1))
  );
};

const noSchemaPlacementCopy = {
  create(context) {
    const isSpec = (node, depth = 0) => {
      const value = readValue(node);
      if (
        value?.type === 'CallExpression' &&
        memberName(value.callee) === 'element' &&
        isSchema(context, value.callee.object, depth)
      ) {
        return true;
      }
      if (value?.type !== 'Identifier' || depth > 4) return false;
      const binding = constBinding(context, value);

      return binding?.key === undefined && isSpec(binding?.init, depth + 1);
    };
    const isProgram = (node, depth = 0) => {
      let value = readValue(node);
      // `parent && spec.content` is the content program whenever it is read.
      while (value?.type === 'LogicalExpression' && value.operator === '&&') {
        value = readValue(value.right);
      }
      if (memberName(value) === 'content') return isSpec(value.object, depth);
      if (value?.type !== 'Identifier' || depth > 4) return false;
      const binding = constBinding(context, value);
      if (!binding) return false;

      return binding.key === 'content'
        ? isSpec(binding.init, depth + 1)
        : binding.key === undefined && isProgram(binding.init, depth + 1);
    };
    const report = (node) => context.report({ messageId: 'copy', node });

    return {
      MemberExpression(node) {
        if (PLACEMENT_FIELDS.has(memberName(node)) && isProgram(node.object)) {
          report(node);
        }
      },
      VariableDeclarator({ id, init }) {
        if (id.type !== 'ObjectPattern' || !isProgram(init)) return;
        for (const property of id.properties) {
          if (PLACEMENT_FIELDS.has(propertyKey(property))) report(property);
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Code outside plitejs asks Plite where children fit instead of re-deriving it from a content program.',
    },
    messages: {
      copy: "This reads a content program's prefix, min or max (baselined in this file: {{baselined}}) to decide where children fit, which copies Plite's placement law. `canPlaceAt` in packages/plitejs/src/core/editor-schema.ts owns it. Land through Plite's slice fitter, which runs it, or add a public placement read there.",
    },
    type: 'problem',
  },
};

const noListLandingCopy = {
  create(context) {
    return {
      CallExpression(node) {
        const [options] = node.arguments;
        if (
          memberName(node.callee) !== 'property' ||
          options?.type !== 'ObjectExpression' ||
          !isSchema(context, node.callee.object)
        ) {
          return;
        }
        const key = options.properties.find(
          (property) => propertyKey(property) === 'key'
        );
        if (key?.value.type === 'Literal' && key.value.value === 'listType') {
          context.report({ messageId: 'copy', node });
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Code outside the list feature reads the landed document instead of asking the schema which blocks hold list properties.',
    },
    messages: {
      copy: "This asks the schema whether a block holds `listType` (baselined in this file: {{baselined}}), which copies the list plugin's landing rule. `BaseListPlugin` in packages/platejs/src/features/list/lib/BaseListPlugin.ts owns which blocks a list item keeps as list blocks, in its HTML and Markdown mappings. Read the document it lands, or add a read to that plugin.",
    },
    type: 'problem',
  },
};

const POINT_FIELDS = new Set(['anchor', 'focus']);
const COMPARISONS = new Set(['===', '!==', '==', '!=']);

const noSelectionRootCopy = {
  create(context) {
    const equalityOperands = new Set();
    const isPoint = (node) => POINT_FIELDS.has(memberName(readValue(node)));
    const reportRoots = (pattern) => {
      for (const property of pattern.properties) {
        if (propertyKey(property) === 'root') {
          context.report({ messageId: 'copy', node: property });
        }
      }
    };

    return {
      BinaryExpression({ left, operator, right }) {
        if (!COMPARISONS.has(operator)) return;
        equalityOperands.add(readValue(left));
        equalityOperands.add(readValue(right));
      },
      MemberExpression(node) {
        if (
          memberName(node) === 'root' &&
          isPoint(node.object) &&
          !equalityOperands.has(node)
        ) {
          context.report({ messageId: 'copy', node });
        }
      },
      VariableDeclarator({ id, init }) {
        if (id.type !== 'ObjectPattern') return;
        if (isPoint(init)) reportRoots(id);
        for (const property of id.properties) {
          if (
            POINT_FIELDS.has(propertyKey(property)) &&
            property.value.type === 'ObjectPattern'
          ) {
            reportRoots(property.value);
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        "Code outside plitejs asks Plite which root a selection edits instead of reading it from the selection's points.",
    },
    messages: {
      copy: "This reads a selection's root from its anchor or focus (baselined in this file: {{baselined}}), which copies Plite's root rule. `SelectionApi.root` in packages/plitejs/src/interfaces/selection.ts owns it: it takes the root either point names and refuses a range whose points name different roots. Call `SelectionApi.root(range)`.",
    },
    type: 'problem',
  },
};

const DOM_RESOLVERS = new Set(['resolvePoint', 'resolveRange']);
const RANGE_ENDPOINTS = new Set(['anchor', 'focus']);
const EQUALS_OWNERS = new Set(['PointApi', 'RangeApi']);
const FUNCTION_SCOPES = new Set([
  'ArrowFunctionExpression',
  'FunctionDeclaration',
  'FunctionExpression',
  'Program',
]);

const enclosingScope = (node) => {
  let scope = node.parent;
  while (scope && !FUNCTION_SCOPES.has(scope.type)) scope = scope.parent;
  return scope;
};

const resolvesFromDOM = (node) => {
  if (
    node?.type === 'ChainExpression' ||
    node?.type === 'TSNonNullExpression' ||
    node?.type === 'TSAsExpression' ||
    node?.type === 'AwaitExpression'
  ) {
    return resolvesFromDOM(node.expression ?? node.argument);
  }
  if (node?.type === 'ConditionalExpression') {
    return resolvesFromDOM(node.consequent) || resolvesFromDOM(node.alternate);
  }
  if (node?.type === 'LogicalExpression') {
    return resolvesFromDOM(node.left) || resolvesFromDOM(node.right);
  }
  return (
    node?.type === 'CallExpression' &&
    DOM_RESOLVERS.has(memberName(node.callee))
  );
};

const noResolvedPointEquals = {
  create(context) {
    const resolvedNames = new Map();
    const markResolved = (identifier) => {
      const scope = enclosingScope(identifier);
      if (!resolvedNames.has(scope)) resolvedNames.set(scope, new Set());
      resolvedNames.get(scope).add(identifier.name);
    };
    const boundFromDOM = (identifier) => {
      for (let scope = enclosingScope(identifier); scope;) {
        if (resolvedNames.get(scope)?.has(identifier.name)) return true;
        scope = enclosingScope(scope);
      }
      return false;
    };
    const fromDOM = (node) => {
      const value = readValue(node);
      if (resolvesFromDOM(value)) return true;
      if (RANGE_ENDPOINTS.has(memberName(value))) return fromDOM(value.object);
      return value?.type === 'Identifier' && boundFromDOM(value);
    };

    return {
      AssignmentExpression({ left, right }) {
        if (left.type === 'Identifier' && resolvesFromDOM(right)) {
          markResolved(left);
        }
      },
      CallExpression(node) {
        const { callee } = node;
        if (
          memberName(callee) !== 'equals' ||
          !EQUALS_OWNERS.has(callee.object?.name)
        ) {
          return;
        }
        const [left, right] = node.arguments;
        if (fromDOM(left) !== fromDOM(right)) {
          context.report({
            data: { owner: callee.object.name },
            messageId: 'implicitRoot',
            node,
          });
        }
      },
      VariableDeclarator({ id, init }) {
        if (id.type === 'Identifier' && resolvesFromDOM(init)) {
          markResolved(id);
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'A point or range resolved from the DOM is compared with a stored one in the view root, not as written.',
    },
    messages: {
      implicitRoot:
        "`{{owner}}.equals` compares a point or range resolved from the DOM with one that was not (baselined in this file: {{baselined}}). A resolved point leaves the view's own root implicit, while a child root's stored selection names it, so the two never match there. Compare points with `samePliteRootPoint(point, other, viewRoot)` from packages/plitejs/src/react/view-boundary-graph.ts, and a range by its anchor and focus.",
    },
    type: 'problem',
  },
};

const STRUCTURAL_MARK_KINDS = new Set(['join', 'split', 'unwrap', 'wrap']);

const noStructuralMarkCopy = {
  create(context) {
    const typeLiterals = new Set();

    return {
      Literal(node) {
        if (
          typeof node.value === 'string' &&
          STRUCTURAL_MARK_KINDS.has(node.value) &&
          !typeLiterals.has(node)
        ) {
          context.report({
            data: { kind: node.value },
            messageId: 'copy',
            node,
          });
        }
      },
      TemplateLiteral(node) {
        const kind = node.quasis[0].value.cooked;
        if (
          node.expressions.length === 0 &&
          STRUCTURAL_MARK_KINDS.has(kind) &&
          !typeLiterals.has(node)
        ) {
          context.report({ data: { kind }, messageId: 'copy', node });
        }
      },
      TSLiteralType(node) {
        typeLiterals.add(node.literal);
      },
    };
  },
  meta: {
    docs: {
      description:
        'Authored review tree code asks the resolver what a structural mark does instead of re-deriving it.',
    },
    messages: {
      copy: "This reads a pending '{{kind}}' mark (baselined in this file: {{baselined}}), which copies the resolver's structural rules. `resolveAuthoredChildren` and `survivalUnder` in packages/plitejs/src/authored/tree/resolve.ts own them. Call or extend that owner instead of re-deriving them here.",
    },
    type: 'problem',
  },
};

const exceptionFormat = {
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const directive = DISABLE_DIRECTIVE.exec(comment.value);
          if (!directive || !/\bplate\//u.test(directive[2])) continue;

          const date = EXCEPTION_SUFFIX.exec(directive[2])?.[1];
          const expires = date && new Date(`${date}T00:00:00Z`);
          const now = new Date();
          const horizon = new Date(now);
          horizon.setUTCDate(horizon.getUTCDate() + EXCEPTION_HORIZON_DAYS);

          if (
            !expires ||
            Number.isNaN(expires.getTime()) ||
            isoDay(expires) !== date
          ) {
            context.report({ messageId: 'format', node: comment });
          } else if (date < isoDay(now)) {
            context.report({
              data: { date },
              messageId: 'expired',
              node: comment,
            });
          } else if (date > isoDay(horizon)) {
            context.report({
              data: { date, days: String(EXCEPTION_HORIZON_DAYS) },
              messageId: 'tooLong',
              node: comment,
            });
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'An exception to a plate/* rule names its reason, expiry date and approver.',
    },
    messages: {
      expired:
        'This plate/* exception expired on {{date}}. Fix the code, or renew it with a human approver.',
      format:
        'A plate/* exception ends with `-- <reason>; expires <YYYY-MM-DD>; approved <name>`, with a real date.',
      tooLong:
        'This plate/* exception runs to {{date}}; an exception lasts at most {{days}} days.',
    },
    type: 'problem',
  },
};

const returnedLiteral = (fn) => {
  if (
    fn?.type !== 'ArrowFunctionExpression' &&
    fn?.type !== 'FunctionDeclaration' &&
    fn?.type !== 'FunctionExpression'
  ) {
    return undefined;
  }
  if (fn.body.type === 'Literal') return fn.body.value;
  const [statement] = fn.body.body ?? [];
  return statement?.type === 'ReturnStatement' &&
    statement.argument?.type === 'Literal'
    ? statement.argument.value
    : undefined;
};

const noInlineHydrationFlag = {
  create(context) {
    // A hydration flag is a literal snapshot, so a binding given more than one
    // value is not one.
    const snapshot = (node) => {
      if (node?.type !== 'Identifier') return returnedLiteral(node);
      const values = writtenValues(context, node);

      return values.length === 1 ? returnedLiteral(values[0]) : undefined;
    };

    return {
      CallExpression(node) {
        const { callee } = node;
        const name =
          callee.type === 'MemberExpression'
            ? callee.property.name
            : callee.name;
        if (name !== 'useSyncExternalStore') return;
        if (
          snapshot(node.arguments[1]) !== true ||
          snapshot(node.arguments[2]) !== false
        ) {
          return;
        }
        context.report({ messageId: 'inline', node });
      },
    };
  },
  meta: {
    docs: {
      description: 'Plite reads hydration through its one useHydrated hook.',
    },
    messages: {
      inline:
        'This is the hydration flag. Call `useHydrated` from packages/plitejs/src/react/hooks/use-hydrated.ts instead of another client-true, server-false snapshot pair.',
    },
    type: 'problem',
  },
};

const BASE_UI_DATA_VARIANT =
  /(?:^|[\s:])data-(checked|closed|ending-style|indeterminate|open|popup-open|pressed|starting-style|unchecked)(?=[:/])/;

const radixStateVariant = {
  create(context) {
    let radix = false;
    const hits = [];
    const check = (node, text) => {
      const match = BASE_UI_DATA_VARIANT.exec(text);
      if (match) hits.push({ name: match[1], node });
    };

    return {
      ImportDeclaration(node) {
        const source = node.source.value;
        if (source === 'radix-ui' || source.startsWith('@radix-ui/')) {
          radix = true;
        }
      },
      Literal(node) {
        if (typeof node.value === 'string') check(node, node.value);
      },
      'Program:exit'() {
        if (!radix) return;
        for (const { name, node } of hits) {
          context.report({ data: { name }, messageId: 'baseUi', node });
        }
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
  meta: {
    docs: {
      description:
        'A Radix component styles its state through data-state variants.',
    },
    messages: {
      baseUi:
        '`data-{{name}}:` matches a Base UI attribute that Radix never sets, so this class never applies. Write the Radix form, such as `data-[state=checked]:`, as the upstream new-york-v4 component does.',
    },
    type: 'problem',
  },
};

const PLITE_REACT_EDITOR_FACTORIES = new Set([
  'createReactEditor',
  'useCreateEditor',
]);

const HISTORY_NAMES = new Set(['history']);

const withoutTypeAssertion = (node) =>
  node?.type === 'TSAsExpression' || node?.type === 'TSSatisfiesExpression'
    ? withoutTypeAssertion(node.expression)
    : node;

const isReadOnlyAttribute = (attribute) =>
  attribute.type === 'JSXAttribute' &&
  attribute.name.name === 'readOnly' &&
  (!attribute.value ||
    (attribute.value.type === 'JSXExpressionContainer' &&
      attribute.value.expression.type === 'Literal' &&
      attribute.value.expression.value === true));

const pliteExampleHistory = {
  create(context) {
    const factories = new Set();
    const reactNamespaces = new Set();
    const paginationNamespaces = new Set();
    const virtualizedNamespaces = new Set();
    const historyNamespaces = new Set();
    const editables = new Set();
    const created = [];
    let historyName;
    let editable = false;
    let readOnlyOnly = false;

    const isNamespaceMember = (callee, namespaces, names) =>
      callee.type === 'MemberExpression' &&
      !callee.computed &&
      callee.object.type === 'Identifier' &&
      namespaces.has(callee.object.name) &&
      names.has(callee.property.name);
    const isHistoryCall = (node) =>
      node?.type === 'CallExpression' &&
      ((node.callee.type === 'Identifier' &&
        node.callee.name === historyName) ||
        isNamespaceMember(node.callee, historyNamespaces, HISTORY_NAMES));
    const isHistory = (node) => {
      if (node?.type !== 'Identifier') return isHistoryCall(node);
      const values = writtenValues(context, node);

      return values.length === 1 && isHistoryCall(values[0]);
    };
    const installsHistory = (options) => {
      const object = withoutTypeAssertion(options);
      if (object?.type !== 'ObjectExpression') return false;
      const plugins = object.properties.find(
        (property) =>
          property.type === 'Property' &&
          !property.computed &&
          property.key.name === 'plugins'
      );
      const list = withoutTypeAssertion(plugins?.value);

      return list?.type === 'ArrayExpression' && list.elements.some(isHistory);
    };

    return {
      CallExpression(node) {
        const { callee } = node;
        if (
          node.arguments.length > 0 &&
          ((callee.type === 'Identifier' && factories.has(callee.name)) ||
            isNamespaceMember(
              callee,
              reactNamespaces,
              PLITE_REACT_EDITOR_FACTORIES
            ))
        ) {
          created.push(node);
        }
      },
      ImportDeclaration(node) {
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportNamespaceSpecifier') {
            if (node.source.value === 'plitejs/react') {
              reactNamespaces.add(specifier.local.name);
            }
            if (node.source.value === 'plitejs/pagination/react') {
              paginationNamespaces.add(specifier.local.name);
            }
            if (node.source.value === 'plitejs/react/virtualized') {
              virtualizedNamespaces.add(specifier.local.name);
            }
            if (node.source.value === 'plitejs/history') {
              historyNamespaces.add(specifier.local.name);
            }
          }
          if (specifier.type !== 'ImportSpecifier') continue;
          const imported = specifier.imported.name;
          if (
            node.source.value === 'plitejs/history' &&
            imported === 'history'
          ) {
            historyName = specifier.local.name;
          }
          if (node.source.value !== 'plitejs/react') continue;
          if (PLITE_REACT_EDITOR_FACTORIES.has(imported)) {
            factories.add(specifier.local.name);
          }
          if (imported === 'EditorContent') editables.add(specifier.local.name);
        }
      },
      JSXOpeningElement(node) {
        const isEditableElement =
          (node.name.type === 'JSXIdentifier' &&
            editables.has(node.name.name)) ||
          (node.name.type === 'JSXMemberExpression' &&
            node.name.object.type === 'JSXIdentifier' &&
            node.name.property.type === 'JSXIdentifier' &&
            reactNamespaces.has(node.name.object.name) &&
            node.name.property.name === 'EditorContent');
        if (!isEditableElement) {
          return;
        }
        if (node.attributes.some(isReadOnlyAttribute)) readOnlyOnly = true;
        else editable = true;
      },
      'Program:exit'() {
        if (readOnlyOnly && !editable) return;
        for (const node of created) {
          if (!installsHistory(node.arguments[0])) {
            context.report({ messageId: 'missing', node });
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'A Plite example installs history on each editor someone can edit.',
    },
    messages: {
      missing:
        'This example editor installs no history, so Cmd+Z does nothing. List `history()` from `plitejs/history`, or a const set to it, in the `plugins` array written here.',
    },
    type: 'problem',
  },
};

const PLITE_TOKENS = new Set(['plite', 'plitejs']);

const COMPONENT_NAME = /^[A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*$/u;

const COMPONENT_WRAPPERS = new Set(['forwardRef', 'memo']);

const wordTokens = (word) =>
  word
    .replace(/([a-z0-9])([A-Z])/gu, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/gu, '$1 $2')
    .replace(/([A-Za-z])([0-9])/gu, '$1 $2')
    .split(' ');

const WORD = /[A-Za-z0-9]+/gu;

const isProseWord = (text, start, end) =>
  !/[-_:/$.@]/u.test(text[start - 1] ?? '') &&
  !/[-_:/$]/u.test(text[end] ?? '') &&
  !(text[end] === '.' && /[A-Za-z0-9]/u.test(text[end + 1] ?? ''));

const isRegistryName = (text, start, end) =>
  text.slice(start - 1, end + 1) === '@plate/';

const textBrand = (text, inPlite) => {
  for (const { 0: word, index: start } of text.matchAll(WORD)) {
    const end = start + word.length;
    const lower = word.toLowerCase();
    if (lower === 'platejs' || isRegistryName(text, start, end)) continue;
    const tokens = wordTokens(word).map((token) => token.toLowerCase());
    if (tokens.some((token) => PLITE_TOKENS.has(token))) return 'Plite';
    if (
      tokens.includes('plate') &&
      (inPlite || word !== 'Plate' || !isProseWord(text, start, end))
    ) {
      return 'Plate';
    }
  }
  return null;
};

const nameBrand = (name, inPlite) => {
  const tokens = (name.match(WORD) ?? [])
    .flatMap(wordTokens)
    .map((token) => token.toLowerCase());
  if (tokens.some((token) => PLITE_TOKENS.has(token))) return 'Plite';
  if (inPlite && tokens.includes('plate')) return 'Plate';
  return null;
};

const MODULE_SOURCE_PARENTS = new Set([
  'ExportAllDeclaration',
  'ExportNamedDeclaration',
  'ImportDeclaration',
  'ImportExpression',
  'TSExternalModuleReference',
  'TSImportType',
  'TSModuleDeclaration',
]);

const isRequire = (callee) =>
  callee.name === 'require' ||
  (memberName(callee) === 'resolve' && callee.object.name === 'require');

const isModuleSpecifier = (literal) => {
  const { parent } = literal;
  return (
    MODULE_SOURCE_PARENTS.has(parent?.type) ||
    (parent?.type === 'CallExpression' &&
      parent.arguments[0] === literal &&
      isRequire(parent.callee))
  );
};

const isProcessEnv = (node) =>
  memberName(node) === 'env' &&
  node.object.type === 'Identifier' &&
  node.object.name === 'process';

const isComponentInit = (init) => {
  if (isFunction(init)) return true;
  if (init?.type !== 'CallExpression') return false;
  const name =
    init.callee.type === 'MemberExpression'
      ? memberName(init.callee)
      : init.callee.name;
  return COMPONENT_WRAPPERS.has(name);
};

const noBrandedValue = {
  create(context) {
    const inPlite = relativeFilename(context).startsWith('packages/plitejs/');
    const reportText = (node, text) => {
      const brand = textBrand(text, inPlite);
      if (brand) context.report({ data: { brand }, messageId: 'text', node });
    };
    const reportName = (node, name) => {
      const brand = nameBrand(name, inPlite);
      if (brand) context.report({ data: { brand }, messageId: 'name', node });
    };
    const reportPrefixedName = (node) => {
      if (node?.type === 'Identifier' && node.name.startsWith('__')) {
        reportName(node, node.name);
      }
    };

    return {
      ClassBody(node) {
        for (const member of node.body) {
          if (
            (member.type === 'PropertyDefinition' ||
              member.type === 'AccessorProperty') &&
            !member.computed &&
            !member.declare &&
            member.key.type === 'Identifier'
          ) {
            reportName(member.key, member.key.name);
          }
        }
      },
      FunctionDeclaration({ id }) {
        if (!id) return;
        if (COMPONENT_NAME.test(id.name)) reportName(id, id.name);
        else reportPrefixedName(id);
      },
      FunctionExpression({ id }) {
        if (id && COMPONENT_NAME.test(id.name)) reportName(id, id.name);
      },
      JSXAttribute(node) {
        if (
          node.name?.type === 'JSXIdentifier' &&
          /^(?:data|aria)-/iu.test(node.name.name)
        ) {
          reportText(node.name, node.name.name);
        }
      },
      JSXText(node) {
        reportText(node, node.value);
      },
      Literal(node) {
        if (typeof node.value !== 'string' || isModuleSpecifier(node)) return;
        reportText(node, node.value);
      },
      MemberExpression(node) {
        if (node.computed || node.property.type !== 'Identifier') return;
        if (isProcessEnv(node.object)) {
          reportName(node.property, node.property.name);
        } else {
          reportPrefixedName(node.property);
        }
      },
      ObjectExpression(node) {
        for (const property of node.properties) {
          if (
            property.type === 'Property' &&
            !property.computed &&
            property.key.type === 'Identifier'
          ) {
            reportName(property.key, property.key.name);
          }
        }
      },
      TemplateElement(node) {
        reportText(node, node.value.cooked ?? node.value.raw);
      },
      VariableDeclarator({ id, init }) {
        if (id.type !== 'Identifier') return;
        if (COMPONENT_NAME.test(id.name) && isComponentInit(init)) {
          reportName(id, id.name);
        } else {
          reportPrefixedName(id);
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Values users can observe, such as stored keys, ids, messages and component names, never name Plite, and name Plate only in Plate prose.',
    },
    messages: {
      name: 'This name reaches users and names {{brand}} (baselined in this file: {{baselined}}). Give it a neutral name for its job; package names and Plate prose are the only places the brand appears.',
      text: 'This value reaches users and names {{brand}} (baselined in this file: {{baselined}}). Give it a neutral name for its job; `platejs`, `@plate/<item>` and the word "Plate" in Plate prose are the only places the brand appears.',
    },
    type: 'problem',
  },
};

const EDITABLE_DIR = 'packages/plitejs/src/react/editable/';

const TEST_PATH = /\.(?:spec|test)\.|\/__tests__\//u;

const EDITOR_WIDE_LOOKUP_NAME =
  /^(?:find|get|resolve)(?:Mounted)?EditorDOMRoot|^resolveLastEditorWindow$/u;

const EDITOR_WIDE_MAPS = new Set([
  'EDITOR_TO_DOM_EDITABLE',
  'EDITOR_TO_ELEMENT',
  'EDITOR_TO_WINDOW',
]);

const SELF_REGISTRATION_WRITES = new Set(['delete', 'set']);

const VIEW_WIDE_MEMBERS = new Set([
  'deselect',
  'editable',
  'resolveDocumentOrShadowRoot',
  'resolveWindow',
  'root',
  'scroll',
]);

const VIEW_WIDE_WHEN_NODE_IS_EDITOR = new Set(['resolveDOMNode']);

const propertyName = ({ computed, property }) => {
  if (!computed) return property.name;
  return typeof property.value === 'string' ? property.value : null;
};

const isApiDom = (node) =>
  node.type === 'MemberExpression' &&
  !node.computed &&
  node.property.name === 'dom' &&
  node.object.type === 'MemberExpression' &&
  !node.object.computed &&
  node.object.property.name === 'api';

const viewWideReceiver = (object) => {
  if (
    object.type === 'Identifier' &&
    (object.name === 'DOMEditor' || object.name === 'ReactEditor')
  ) {
    return object.name;
  }
  return isApiDom(object) ? 'api.dom' : null;
};

const editableOwnDOMTree = {
  create(context) {
    const file = relativeFilename(context);
    if (!file.startsWith(EDITABLE_DIR) || TEST_PATH.test(file)) return {};

    const report = (node, lookup) =>
      context.report({ data: { lookup }, messageId: 'editorWide', node });
    const source = (node) =>
      node && context.sourceCode.text.slice(...node.range);

    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type === 'Identifier') {
          const [, element] = node.arguments;
          if (EDITOR_WIDE_LOOKUP_NAME.test(callee.name)) {
            report(callee, callee.name);
          } else if (
            callee.name === 'getMountedEditableDOMRuntime' &&
            (!element || source(element) === 'undefined')
          ) {
            report(callee, 'getMountedEditableDOMRuntime(editor)');
          }
          return;
        }
        if (callee.type !== 'MemberExpression') return;
        const receiver = viewWideReceiver(callee.object);
        const name = propertyName(callee);
        if (!receiver || !name) return;
        const [first, second] = node.arguments;
        const [editorArgument, nodeArgument] =
          receiver === 'api.dom'
            ? [callee.object.object.object, first]
            : [first, second];
        if (
          VIEW_WIDE_MEMBERS.has(name) ||
          (VIEW_WIDE_WHEN_NODE_IS_EDITOR.has(name) &&
            nodeArgument &&
            source(nodeArgument) === source(editorArgument))
        ) {
          report(callee, `${receiver}.${name}`);
        }
      },
      MemberExpression(node) {
        const { object, property } = node;
        if (
          object.type === 'Identifier' &&
          EDITOR_WIDE_MAPS.has(object.name) &&
          (node.computed || !SELF_REGISTRATION_WRITES.has(property.name))
        ) {
          report(node, object.name);
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        "Code under the Editable reads its own DOM tree, not a lookup that answers for the editor's whole view.",
    },
    messages: {
      editorWide:
        "`{{lookup}}` answers for the editor's whole view, whose Editables share focus and selection (baselined in this file: {{baselined}}). Read this Editable's own element, such as the event's `currentTarget` or the runtime's `rootRef`, or its runtime from `findMountedEditableDOMRuntime(element)`.",
    },
    type: 'problem',
  },
};

// Most loops over `listeners`, `observers` or `callbacks` are deliberate: React
// store pings, participants that run before the change is final, listeners
// wrapped where they subscribe. A fan-out to peers or connections is not.
const RECIPIENT_NAME = /client|connection|peer|sink|socket/iu;

const DELIVERY_METHODS = new Set(['deliver', 'postMessage', 'send']);

const OBSERVER_RUNNERS = new Set(['notifyObservers', 'runEditorObserver']);

const LIFECYCLE_ERROR_MODULE = 'packages/plitejs/src/core/lifecycle-error';

// A Map's `forEach` passes the value first and the key second, and either can
// be the connection.
const ELEMENT_PARAMS = new Map([
  ['every', [0]],
  ['filter', [0]],
  ['find', [0]],
  ['findIndex', [0]],
  ['flatMap', [0]],
  ['forEach', [0, 1]],
  ['map', [0]],
  ['reduce', [1]],
  ['reduceRight', [1]],
  ['some', [0]],
]);

const GUARD_COMPARISONS = new Set(['!=', '!==', '==', '===']);

const unwrap = (node) =>
  node?.type === 'ChainExpression' ||
  node?.type === 'TSAsExpression' ||
  node?.type === 'TSNonNullExpression'
    ? unwrap(node.expression)
    : node;

const someNode = (node, test) =>
  Boolean(node) &&
  (test(node) ||
    (!isFunctionValue(node) &&
      childNodes(node).some((child) => someNode(child, test))));

const isBuiltin = (node, name) =>
  unwrap(node)?.type === 'Identifier' && unwrap(node).name === name;

const collectionNames = (node) => {
  switch (node?.type) {
    case 'Identifier': {
      return [node.name];
    }
    case 'MemberExpression': {
      return node.computed ? [] : [node.property.name];
    }
    case 'ChainExpression':
    case 'TSAsExpression':
    case 'TSNonNullExpression': {
      return collectionNames(node.expression);
    }
    case 'LogicalExpression': {
      return collectionNames(node.left);
    }
    case 'SpreadElement': {
      return collectionNames(node.argument);
    }
    case 'ArrayExpression': {
      return node.elements.flatMap(collectionNames);
    }
    case 'NewExpression': {
      return collectionNames(node.arguments[0]);
    }
    case 'CallExpression': {
      const callee = unwrap(node.callee);
      if (callee.type !== 'MemberExpression') return [];
      if (
        isBuiltin(callee.object, 'Array') ||
        isBuiltin(callee.object, 'Object')
      ) {
        return collectionNames(node.arguments[0]);
      }
      return [...collectionNames(callee), ...collectionNames(callee.object)];
    }
    default: {
      return [];
    }
  }
};

const bindingNames = (pattern, names = new Set()) => {
  switch (pattern?.type) {
    case 'Identifier': {
      names.add(pattern.name);
      break;
    }
    case 'ArrayPattern': {
      for (const element of pattern.elements) bindingNames(element, names);
      break;
    }
    case 'ObjectPattern': {
      for (const property of pattern.properties) {
        bindingNames(property.value ?? property.argument, names);
      }
      break;
    }
    case 'AssignmentPattern': {
      bindingNames(pattern.left, names);
      break;
    }
    case 'RestElement': {
      bindingNames(pattern.argument, names);
      break;
    }
    default:
  }
  return names;
};

const deliveryTargets = (call) => {
  const callee = unwrap(call.callee);
  const [first] = call.arguments;
  const helper =
    call.arguments.length > 1 && first.type === 'Identifier'
      ? first.name
      : null;
  if (callee.type === 'Identifier') {
    return [
      {
        element: callee.name,
        needsRecipientName: !DELIVERY_METHODS.has(callee.name),
      },
      ...(helper && callee.name === 'send'
        ? [
            {
              certifiedBy: {
                forbids: null,
                name: 'send',
                owners: ['function'],
              },
              element: helper,
            },
          ]
        : []),
    ];
  }
  if (callee.type !== 'MemberExpression') return [];
  const method = propertyName(callee);
  if (helper && method === 'send' && callee.object.type === 'ThisExpression') {
    return [
      {
        certifiedBy: { forbids: null, name: 'send', owners: ['class'] },
        element: helper,
      },
    ];
  }
  if (!DELIVERY_METHODS.has(method)) return [];
  const receiver = unwrap(callee.object);
  let root = receiver;
  while (root.type === 'MemberExpression') root = unwrap(root.object);
  if (root.type !== 'Identifier') return [];
  return [
    {
      certifiedBy:
        receiver === root
          ? { forbids: method, name: method, owners: ['class', 'object'] }
          : null,
      element: root.name,
    },
  ];
};

const callbackLoop = (fn) => {
  const call = fn.parent;
  if (call?.type !== 'CallExpression') return null;
  const callee = unwrap(call.callee);
  if (callee.type !== 'MemberExpression' || callee.computed) return null;
  const method = callee.property.name;
  if (isBuiltin(callee.object, 'Array')) {
    return method === 'from' && call.arguments[1] === fn
      ? { collection: call.arguments[0], elements: [fn.params[0]] }
      : null;
  }
  return call.arguments[0] === fn && ELEMENT_PARAMS.has(method)
    ? {
        collection: callee.object,
        elements: ELEMENT_PARAMS.get(method).map((index) => fn.params[index]),
      }
    : null;
};

const loopOf = (call, name) => {
  let child = call;
  for (let node = call.parent; node; child = node, node = node.parent) {
    if (node.type === 'ForOfStatement' && child === node.body) {
      const binding =
        node.left.type === 'VariableDeclaration'
          ? node.left.declarations[0].id
          : node.left;
      if (bindingNames(binding).has(name)) {
        return { collection: node.right, node };
      }
    } else if (isFunctionValue(node)) {
      if (!node.params.some((param) => bindingNames(param).has(name))) continue;
      const loop = callbackLoop(node);
      return loop &&
        loop.elements.some((element) => bindingNames(element).has(name))
        ? { collection: loop.collection, node }
        : null;
    }
  }
  return null;
};

const statementType = (statement) =>
  statement.type === 'ExpressionStatement'
    ? unwrap(statement.expression).type
    : null;

// A catch isolates only when it is calls and assignments: anything else, such
// as `return`, a loop, an `if` or an `await`, can leave the loop.
const isolatesBlock = (statement) =>
  statement.type === 'TryStatement' &&
  Boolean(statement.handler) &&
  !statement.finalizer &&
  statement.handler.body.body.every((handled) =>
    ['AssignmentExpression', 'CallExpression'].includes(statementType(handled))
  ) &&
  statement.handler.body.body.some(
    (handled) => statementType(handled) === 'CallExpression'
  ) &&
  !someNode(
    statement.handler.body,
    (node) => node.type === 'AwaitExpression' || node.type === 'YieldExpression'
  );

const isIsolated = (call, loop, runners) => {
  let child = call;
  for (
    let node = call.parent;
    node !== loop;
    child = node, node = node.parent
  ) {
    if (
      node.type === 'TryStatement' &&
      child === node.block &&
      isolatesBlock(node)
    ) {
      return true;
    }
    if (
      node.type === 'CallExpression' &&
      isFunction(child) &&
      node.arguments.includes(child) &&
      node.callee.type === 'Identifier' &&
      runners.has(node.callee.name)
    ) {
      return true;
    }
  }
  return false;
};

const isBareReturn = (statement) =>
  (statement.type === 'ReturnStatement' && !statement.argument) ||
  (statement.type === 'BlockStatement' &&
    statement.body.length === 1 &&
    isBareReturn(statement.body[0]));

const isReadOnlyTest = (node) => {
  switch (node.type) {
    case 'Identifier': {
      return true;
    }
    case 'MemberExpression': {
      return !node.computed && isReadOnlyTest(node.object);
    }
    case 'UnaryExpression': {
      return node.operator === '!' && isReadOnlyTest(node.argument);
    }
    case 'BinaryExpression': {
      return (
        GUARD_COMPARISONS.has(node.operator) &&
        ((node.left.type === 'Literal' && isReadOnlyTest(node.right)) ||
          (node.right.type === 'Literal' && isReadOnlyTest(node.left)))
      );
    }
    default: {
      return false;
    }
  }
};

const isGuard = (statement) =>
  statement.type === 'IfStatement' &&
  !statement.alternate &&
  isBareReturn(statement.consequent) &&
  isReadOnlyTest(statement.test);

// A certified method's try must not call a method of its own name: a `send`
// that wraps `ws.send` says nothing of a bare `ws.send`.
const catchesOwnFailure = (fn, forbids) => {
  if (
    fn.body.type !== 'BlockStatement' ||
    !fn.params.every((param) => param.type === 'Identifier')
  ) {
    return false;
  }
  const rest = fn.body.body.slice(
    fn.body.body.findIndex((statement) => !isGuard(statement))
  );
  return (
    rest.length === 1 &&
    isolatesBlock(rest[0]) &&
    !someNode(
      rest[0].block,
      (node) =>
        forbids !== null &&
        node.type === 'CallExpression' &&
        unwrap(node.callee).type === 'MemberExpression' &&
        propertyName(unwrap(node.callee)) === forbids
    )
  );
};

const staticKeyName = (key, computed) => {
  if (!computed) return key.name ?? key.value;
  if (typeof key.value === 'string') return key.value;
  return key.type === 'TemplateLiteral' && key.expressions.length === 0
    ? key.quasis[0].value.cooked
    : null;
};

const definitionsByName = (program) => {
  const definitions = new Map();
  const add = (name, owner, fn) => {
    if (name && fn && isFunctionValue(fn)) {
      definitions.set(name, [...(definitions.get(name) ?? []), { fn, owner }]);
    }
  };
  const visit = (node) => {
    if (node.type === 'Property') {
      add(staticKeyName(node.key, node.computed), 'object', node.value);
    } else if (
      node.type === 'MethodDefinition' ||
      node.type === 'PropertyDefinition'
    ) {
      add(staticKeyName(node.key, node.computed), 'class', node.value);
    } else if (node.type === 'FunctionDeclaration') {
      add(node.id?.name, 'function', node);
    } else if (node.type === 'VariableDeclarator') {
      add(node.id.name, 'function', node.init);
    }
    childNodes(node).forEach(visit);
  };
  visit(program);
  return definitions;
};

const isLifecycleErrorModule = (source, file) =>
  source === 'plitejs/internal' ||
  (source.startsWith('.') &&
    path.posix
      .join(path.posix.dirname(file), source)
      .replace(/\.[cm]?[jt]sx?$/u, '') === LIFECYCLE_ERROR_MODULE);

const importedRunners = (context) => {
  const file = relativeFilename(context);
  return new Set(
    context.sourceCode.ast.body.flatMap((statement) =>
      statement.type === 'ImportDeclaration' &&
      isLifecycleErrorModule(statement.source.value, file)
        ? statement.specifiers
            .filter(
              (specifier) =>
                specifier.type === 'ImportSpecifier' &&
                OBSERVER_RUNNERS.has(staticKeyName(specifier.imported))
            )
            .map((specifier) => specifier.local.name)
        : []
    )
  );
};

const noBarePeerDelivery = {
  create(context) {
    const runners = importedRunners(context);
    let definitions;
    const certifies = (by) => {
      if (!by) return false;
      definitions ??= definitionsByName(context.sourceCode.ast);
      const found = (definitions.get(by.name) ?? []).filter(({ owner }) =>
        by.owners.includes(owner)
      );
      return (
        found.length > 0 &&
        found.every(({ fn }) => catchesOwnFailure(fn, by.forbids))
      );
    };
    return {
      CallExpression(node) {
        for (const target of deliveryTargets(node)) {
          const loop = loopOf(node, target.element);
          if (
            !loop ||
            (target.needsRecipientName &&
              ![...collectionNames(loop.collection), target.element].some(
                (name) => RECIPIENT_NAME.test(name)
              )) ||
            isIsolated(node, loop.node, runners) ||
            certifies(target.certifiedBy)
          ) {
            continue;
          }
          context.report({
            data: {
              call: context.sourceCode.getText(node.callee),
              collection: context.sourceCode.getText(loop.collection),
            },
            messageId: 'bare',
            node,
          });
          return;
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'A loop that delivers to peers or connections isolates each delivery, so one failing delivery never stops the rest.',
    },
    messages: {
      bare: "This loop over `{{collection}}` calls `{{call}}` bare, so one failing delivery stops every recipient after it (baselined in this file: {{baselined}}). Make each delivery catch its own failure: wrap the call in a try with no `finally` whose catch holds only calls and assignments, with no `return`, `break`, `continue`, `throw` or `await`, or call a method this file defines whose body is that one try, like the sync server's `peer.deliver`, which closes the connection whose send fails. For a listener set an editor owns, deliver through `notifyObservers` or `runEditorObserver` from `packages/plitejs/src/core/lifecycle-error.ts`.",
    },
    type: 'problem',
  },
};

const ROOT_MAP_IDENTIFIER = /^(?:roots|[a-z][A-Za-z0-9]*Roots)$/u;
const NUMERIC_INDEX_IDENTIFIERS = new Set(['at', 'i', 'idx', 'index']);
const ARITHMETIC_OPERATORS = new Set([
  '+',
  '-',
  '*',
  '/',
  '%',
  '<<',
  '>>',
  '>>>',
]);

const unwrapRootExpr = (node) => {
  let current = node;
  while (
    current &&
    (current.type === 'ChainExpression' ||
      current.type === 'ParenthesizedExpression' ||
      current.type === 'TSAsExpression' ||
      current.type === 'TSNonNullExpression' ||
      current.type === 'TSSatisfiesExpression' ||
      current.type === 'TSTypeAssertion')
  ) {
    current = current.expression;
  }
  return current;
};

const rootExprKey = (sourceCode, node) =>
  sourceCode.getText(unwrapRootExpr(node)).replaceAll(/\s+/gu, '');

const isRootMapExpression = (node) => {
  const target = unwrapRootExpr(node);
  if (!target) return false;
  if (target.type === 'Identifier') {
    return ROOT_MAP_IDENTIFIER.test(target.name);
  }
  return (
    target.type === 'MemberExpression' &&
    !target.computed &&
    target.property.type === 'Identifier' &&
    target.property.name === 'roots'
  );
};

const isNumericRootIndex = (node) => {
  const index = unwrapRootExpr(node);
  if (!index) return false;
  if (index.type === 'Literal' && typeof index.value === 'number') return true;
  if (
    index.type === 'Identifier' &&
    NUMERIC_INDEX_IDENTIFIERS.has(index.name)
  ) {
    return true;
  }
  if (
    index.type === 'BinaryExpression' &&
    ARITHMETIC_OPERATORS.has(index.operator)
  ) {
    return true;
  }
  return (
    index.type === 'MemberExpression' &&
    index.computed &&
    isNumericRootIndex(index.property)
  );
};

const isPureRootWriteTarget = (node) => {
  const top = node.parent?.type === 'ChainExpression' ? node.parent : node;
  const { parent } = top;
  return (
    (parent?.type === 'AssignmentExpression' &&
      parent.operator === '=' &&
      parent.left === top) ||
    (parent?.type === 'UnaryExpression' &&
      parent.operator === 'delete' &&
      parent.argument === top)
  );
};

const isHasOwnCall = (sourceCode, node, objText, propText) => {
  const call = unwrapRootExpr(node);
  if (call?.type !== 'CallExpression' || call.arguments.length < 2) {
    return false;
  }
  const callee = unwrapRootExpr(call.callee);
  const isObjectHasOwn =
    callee?.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object.type === 'Identifier' &&
    callee.object.name === 'Object' &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'hasOwn';
  if (!isObjectHasOwn) return false;
  return (
    rootExprKey(sourceCode, call.arguments[0]) === objText &&
    rootExprKey(sourceCode, call.arguments[1]) === propText
  );
};

const matchesHasOwnCondition = (
  sourceCode,
  test,
  objText,
  propText,
  negated
) => {
  const expr = unwrapRootExpr(test);
  if (!expr) return false;
  if (negated) {
    if (expr.type === 'UnaryExpression' && expr.operator === '!') {
      return matchesHasOwnCondition(
        sourceCode,
        expr.argument,
        objText,
        propText,
        false
      );
    }
    if (expr.type === 'LogicalExpression' && expr.operator === '||') {
      return (
        matchesHasOwnCondition(
          sourceCode,
          expr.left,
          objText,
          propText,
          true
        ) ||
        matchesHasOwnCondition(sourceCode, expr.right, objText, propText, true)
      );
    }
    return false;
  }
  if (isHasOwnCall(sourceCode, expr, objText, propText)) return true;
  if (expr.type === 'LogicalExpression' && expr.operator === '&&') {
    return (
      matchesHasOwnCondition(sourceCode, expr.left, objText, propText, false) ||
      matchesHasOwnCondition(sourceCode, expr.right, objText, propText, false)
    );
  }
  return false;
};

const statementAlwaysExits = (stmt) => {
  if (!stmt) return false;
  if (
    stmt.type === 'ReturnStatement' ||
    stmt.type === 'ThrowStatement' ||
    stmt.type === 'ContinueStatement' ||
    stmt.type === 'BreakStatement'
  ) {
    return true;
  }
  if (stmt.type === 'BlockStatement' && stmt.body.length > 0) {
    return statementAlwaysExits(stmt.body.at(-1));
  }
  return false;
};

const isGuardedByHasOwn = (sourceCode, node, objText, propText) => {
  let current = node;
  let { parent } = current;
  while (parent) {
    if (parent.type === 'ConditionalExpression') {
      if (
        parent.consequent === current &&
        matchesHasOwnCondition(
          sourceCode,
          parent.test,
          objText,
          propText,
          false
        )
      ) {
        return true;
      }
      if (
        parent.alternate === current &&
        matchesHasOwnCondition(sourceCode, parent.test, objText, propText, true)
      ) {
        return true;
      }
    } else if (parent.type === 'LogicalExpression') {
      if (
        parent.operator === '&&' &&
        parent.right === current &&
        matchesHasOwnCondition(
          sourceCode,
          parent.left,
          objText,
          propText,
          false
        )
      ) {
        return true;
      }
      if (
        parent.operator === '||' &&
        parent.right === current &&
        matchesHasOwnCondition(sourceCode, parent.left, objText, propText, true)
      ) {
        return true;
      }
    } else if (parent.type === 'IfStatement') {
      if (
        parent.consequent === current &&
        matchesHasOwnCondition(
          sourceCode,
          parent.test,
          objText,
          propText,
          false
        )
      ) {
        return true;
      }
      if (
        parent.alternate === current &&
        matchesHasOwnCondition(sourceCode, parent.test, objText, propText, true)
      ) {
        return true;
      }
    } else if (parent.type === 'BlockStatement' || parent.type === 'Program') {
      const idx = parent.body.indexOf(current);
      for (let i = idx - 1; i >= 0; i -= 1) {
        const prev = parent.body[i];
        if (
          prev.type === 'IfStatement' &&
          !prev.alternate &&
          statementAlwaysExits(prev.consequent) &&
          matchesHasOwnCondition(sourceCode, prev.test, objText, propText, true)
        ) {
          return true;
        }
      }
    } else if (
      parent.type === 'FunctionDeclaration' ||
      parent.type === 'FunctionExpression' ||
      parent.type === 'ArrowFunctionExpression'
    ) {
      break;
    }
    current = parent;
    ({ parent } = current);
  }
  return false;
};

const noRawRootLookup = {
  create(context) {
    const { sourceCode } = context;
    const lazyScopes = [new Set()];
    const enterScope = () => lazyScopes.push(new Set());
    const exitScope = () => lazyScopes.pop();

    return {
      ArrowFunctionExpression: enterScope,
      'ArrowFunctionExpression:exit': exitScope,
      BinaryExpression(node) {
        if (node.operator !== 'in') return;
        const obj = unwrapRootExpr(node.right);
        if (!isRootMapExpression(obj)) return;
        context.report({ messageId: 'rawLookup', node });
      },
      CallExpression(node) {
        const callee = unwrapRootExpr(node.callee);
        if (
          callee?.type === 'Identifier' &&
          callee.name === 'lazyRootOf' &&
          node.arguments.length >= 2
        ) {
          const scope = lazyScopes.at(-1);
          scope?.add(
            `${rootExprKey(sourceCode, node.arguments[0])}\0${rootExprKey(sourceCode, node.arguments[1])}`
          );
        }
      },
      FunctionDeclaration: enterScope,
      'FunctionDeclaration:exit': exitScope,
      FunctionExpression: enterScope,
      'FunctionExpression:exit': exitScope,
      MemberExpression(node) {
        if (!node.computed) return;
        if (isPureRootWriteTarget(node)) return;
        if (isNumericRootIndex(node.property)) return;
        const obj = unwrapRootExpr(node.object);
        const objText = rootExprKey(sourceCode, obj);
        const propText = rootExprKey(sourceCode, node.property);
        const isLazyRoot = lazyScopes.some((scope) =>
          scope.has(`${objText}\0${propText}`)
        );
        if (!isRootMapExpression(obj) && !isLazyRoot) return;
        if (isGuardedByHasOwn(sourceCode, node, objText, propText)) return;
        context.report({ messageId: 'rawLookup', node });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Named document root maps keep plain-object prototypes, so reads must use readNamedRootChildren, readDocumentRootChildren, or an Object.hasOwn guard.',
    },
    messages: {
      rawLookup:
        'Raw root-map lookup reads Object.prototype for keys such as "toString" or "constructor". Use readNamedRootChildren / readDocumentRootChildren or guard the lookup with Object.hasOwn.',
    },
    type: 'problem',
  },
};

const NATIVE_OVERRIDE_COMMENT = /\bnative-override:\s*(.+)$/iu;
const NATIVE_OVERRIDE_PLACEHOLDER =
  /^(?:todo|tbd|needed|required|fix|fixme|prevent\s+default|n\/a|none|temporary|temp|ok|yes)\.?$/iu;

const isValidNativeOverrideReason = (raw) => {
  const text = raw.replace(/\*+\/\s*$/u, '').trim();
  if (text.length < 20) return false;
  if (NATIVE_OVERRIDE_PLACEHOLDER.test(text)) return false;
  const words = text.split(/\s+/u).filter((word) => /[a-z0-9]/iu.test(word));
  return words.length >= 4;
};

const commentHasNativeOverride = (comment) => {
  const value =
    comment.type === 'Block'
      ? comment.value
          .split('\n')
          .map((line) => line.replace(/^\s*\*?\s?/u, '').trim())
          .join(' ')
      : comment.value;
  const match = NATIVE_OVERRIDE_COMMENT.exec(value);
  return Boolean(match && isValidNativeOverrideReason(match[1]));
};

const buildCommentIndex = (sourceCode) => {
  const { text } = sourceCode;
  const lines = text.split('\n');
  const byEndLine = new Map();
  for (const comment of sourceCode.getAllComments()) {
    const startLine = lineOf(text, comment.range[0]);
    const endLine = lineOf(text, comment.range[1]);
    const list = byEndLine.get(endLine) ?? [];
    list.push({ comment, endLine, startLine });
    byEndLine.set(endLine, list);
  }
  return { byEndLine, lines, text };
};

const hasNativeOverrideComment = (index, node) => {
  const { byEndLine, lines, text } = index;
  const callLine = lineOf(text, node.range[0]);
  for (const { comment } of byEndLine.get(callLine) ?? []) {
    if (commentHasNativeOverride(comment)) return true;
  }
  let line = callLine - 1;
  while (line >= 1) {
    const rawLine = lines[line - 1] ?? '';
    if (rawLine.trim() === '') break;
    const endingHere = byEndLine.get(line);
    if (!endingHere?.length) break;
    const first = endingHere[0];
    const firstStartLineText = lines[first.startLine - 1] ?? '';
    const firstLineOffset =
      first.comment.range[0] === 0
        ? 0
        : first.comment.range[0] -
          (text.lastIndexOf('\n', first.comment.range[0] - 1) + 1);
    if (firstStartLineText.slice(0, firstLineOffset).trim() !== '') break;
    const last = endingHere.at(-1);
    const lastLineStart =
      last.comment.range[1] === 0
        ? 0
        : text.lastIndexOf('\n', last.comment.range[1] - 1) + 1;
    if (rawLine.slice(last.comment.range[1] - lastLineStart).trim() !== '') {
      break;
    }
    let earliestStart = line;
    for (const entry of endingHere) {
      if (commentHasNativeOverride(entry.comment)) return true;
      if (entry.startLine < earliestStart) earliestStart = entry.startLine;
    }
    line = earliestStart - 1;
  }
  return false;
};

const noUnjustifiedPreventDefault = {
  create(context) {
    let commentIndex = null;
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== 'MemberExpression') return;
        const method = callee.computed
          ? callee.property.type === 'Literal' && callee.property.value
          : callee.property.name;
        if (method !== 'preventDefault') return;
        commentIndex ??= buildCommentIndex(context.sourceCode);
        if (hasNativeOverrideComment(commentIndex, node)) return;
        context.report({
          messageId: 'unjustified',
          node,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Calls to preventDefault() in editor runtime packages must either be removed so the browser owns the event natively or carry an adjacent `// native-override: <reason>` justification.',
    },
    messages: {
      unjustified:
        'Unjustified `preventDefault()` risks hijacking native browser input, clicks, or selection. Prefer letting the browser own the event; if a narrow override is required, add an adjacent `// native-override: <specific why>` comment (at least 4 words and 20 chars).',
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

const noOnlyOrUnconditionalSkip = {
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

const BUILDER_CALLEES = new Set([
  'createEditor',
  'createPlatePlugin',
  'createPliteEditor',
  'createSlatePlugin',
  'createTSlatePlugin',
  'definePlugin',
]);

const BUILDER_CHAIN_METHODS = new Set([
  'configure',
  'extend',
  'extendApi',
  'extendEditorApi',
  'extendEditorTransforms',
  'extendTransforms',
  'overrideEditor',
  'withComponent',
]);

const isPluginOrEditorBuilderCall = (expr) => {
  let current = expr;
  while (current?.type === 'CallExpression') {
    const { callee } = current;
    if (callee.type === 'Identifier' && BUILDER_CALLEES.has(callee.name)) {
      return true;
    }
    if (
      callee.type === 'MemberExpression' &&
      !callee.computed &&
      callee.property.type === 'Identifier' &&
      BUILDER_CHAIN_METHODS.has(callee.property.name)
    ) {
      if (
        callee.object.type === 'Identifier' &&
        callee.object.name.endsWith('Plugin')
      ) {
        return true;
      }
      current = callee.object;
      continue;
    }
    break;
  }
  return false;
};

const noBuilderSatisfies = {
  create(context) {
    return {
      TSSatisfiesExpression(node) {
        if (!isPluginOrEditorBuilderCall(node.expression)) return;
        context.report({ messageId: 'builderSatisfies', node });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow `satisfies` on Plate/Plite plugin or editor builder calls; fix the owning generic or API type instead.',
    },
    messages: {
      builderSatisfies:
        'Do not attach `satisfies` to a Plate/Plite plugin or editor builder call. Fix the owning generic or API type instead of widening or checking the builder result externally.',
    },
    type: 'problem',
  },
};

const noParametersTypeof = {
  create(context) {
    return {
      TSTypeReference(node) {
        if (
          node.typeName?.type !== 'Identifier' ||
          node.typeName.name !== 'Parameters'
        ) {
          return;
        }
        const params =
          node.typeArguments?.params ?? node.typeParameters?.params;
        if (params?.[0]?.type !== 'TSTypeQuery') return;
        context.report({ messageId: 'parametersTypeof', node });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow local `Parameters<typeof fn>` plumbing in package source; import or define the owning parameter type directly.',
    },
    messages: {
      parametersTypeof:
        'Avoid local `Parameters<typeof fn>` plumbing in package source. Import or export the owning parameter type directly instead.',
    },
    type: 'problem',
  },
};

const hasDependsOnProperty = (optionsNode) => {
  if (!optionsNode) return false;
  if (optionsNode.type !== 'ObjectExpression') return true;
  return optionsNode.properties.some(
    (prop) =>
      prop.type === 'SpreadElement' ||
      (prop.type === 'Property' &&
        !prop.computed &&
        ((prop.key.type === 'Identifier' && prop.key.name === 'dependsOn') ||
          (prop.key.type === 'Literal' && prop.key.value === 'dependsOn')))
  );
};

const findHeavySelectorCall = (node, visited = new Set()) => {
  if (!node || typeof node !== 'object' || typeof node.type !== 'string') {
    return null;
  }
  if (visited.has(node)) return null;
  visited.add(node);

  if (
    node.type === 'CallExpression' &&
    node.callee?.type === 'MemberExpression'
  ) {
    const prop = node.callee.property;
    const obj = node.callee.object;

    if (!node.callee.computed && prop?.type === 'Identifier') {
      if (prop.name === 'can') {
        return { kind: 'can', node };
      }
      if (
        (prop.name === 'value' ||
          prop.name === 'changes' ||
          prop.name === 'change') &&
        obj?.type === 'MemberExpression' &&
        !obj.computed &&
        obj.property?.type === 'Identifier' &&
        obj.property.name === 'read'
      ) {
        return {
          kind: prop.name === 'value' ? 'value' : 'authored',
          node,
        };
      }
    }
  }

  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent' || key === 'loc' || key === 'range') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (
          item &&
          typeof item === 'object' &&
          typeof item.type === 'string' &&
          !isFunction(item)
        ) {
          const hit = findHeavySelectorCall(item, visited);
          if (hit) return hit;
        }
      }
    } else if (
      value &&
      typeof value === 'object' &&
      typeof value.type === 'string' &&
      !isFunction(value)
    ) {
      const hit = findHeavySelectorCall(value, visited);
      if (hit) return hit;
    }
  }

  return null;
};

const noUnscopedHeavySelector = {
  create(context) {
    return {
      CallExpression(node) {
        if (
          node.callee?.type !== 'Identifier' ||
          node.callee.name !== 'useEditorSelector'
        ) {
          return;
        }

        const [arg0, arg1, arg2] = node.arguments;
        const selectorArg = isFunction(arg0)
          ? arg0
          : isFunction(arg1)
            ? arg1
            : null;
        const optionsArg = isFunction(arg0)
          ? arg1
          : isFunction(arg1)
            ? arg2
            : null;

        if (!selectorArg || hasDependsOnProperty(optionsArg)) return;

        const hit = findHeavySelectorCall(selectorArg.body);

        if (!hit) return;

        const messageId =
          hit.kind === 'can'
            ? 'unscopedCan'
            : hit.kind === 'authored'
              ? 'unscopedAuthored'
              : 'unscopedValue';

        context.report({ messageId, node: hit.node });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Require an explicit `dependsOn` scope on `useEditorSelector` calls that read `.read.value()`, `.can(...)`, or authored `.read.changes(...)` / `.read.change(...)`.',
    },
    messages: {
      unscopedAuthored:
        "Scope `useEditorSelector` reading authored changes with `{ dependsOn: 'authored' }` so plain typing and selection changes do not poll AuthoredPlugin on every commit.",
      unscopedCan:
        "Scope `useEditorSelector` calling `.can()` with `dependsOn` (such as `['structure', 'properties', 'readOnly', 'authored']`) so plain text typing does not run dry-run transactions on every keystroke.",
      unscopedValue:
        "Scope `useEditorSelector` reading `.read.value()` with `{ dependsOn: 'document' }` (or a narrower recordSet/nodeKey dependency) so selection, focus, and composition events do not re-read the whole document.",
    },
    type: 'problem',
  },
};

const findStructuredCloneCall = (node, visited = new Set()) => {
  if (!node || typeof node !== 'object' || typeof node.type !== 'string') {
    return null;
  }
  if (visited.has(node)) return null;
  visited.add(node);
  if (
    node.type === 'CallExpression' &&
    node.callee?.type === 'Identifier' &&
    node.callee.name === 'structuredClone'
  ) {
    return node;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent' || key === 'loc' || key === 'range') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === 'object' && typeof item.type === 'string') {
          const hit = findStructuredCloneCall(item, visited);
          if (hit) return hit;
        }
      }
    } else if (
      value &&
      typeof value === 'object' &&
      typeof value.type === 'string'
    ) {
      const hit = findStructuredCloneCall(value, visited);
      if (hit) return hit;
    }
  }
  return null;
};

const noCloneOnValueChange = {
  create(context) {
    const checkCallback = (fnNode) => {
      if (!isFunction(fnNode)) return;
      const cloneCall = findStructuredCloneCall(fnNode.body);
      if (cloneCall) {
        context.report({ messageId: 'cloneOnValueChange', node: cloneCall });
      }
    };

    return {
      JSXAttribute(node) {
        if (
          node.name?.type !== 'JSXIdentifier' ||
          node.name.name !== 'onValueChange'
        ) {
          return;
        }
        if (node.value?.type === 'JSXExpressionContainer') {
          checkCallback(node.value.expression);
        }
      },
      Property(node) {
        if (
          node.computed ||
          node.key?.type !== 'Identifier' ||
          node.key.name !== 'onValueChange'
        ) {
          return;
        }
        checkCallback(node.value);
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow `structuredClone()` inside `onValueChange` callbacks; Plate value snapshots are already immutable.',
    },
    messages: {
      cloneOnValueChange:
        "Do not call `structuredClone()` inside `onValueChange`. Plate's `value` snapshot is already immutable; cloning on every keystroke causes O(N) typing latency.",
    },
    type: 'problem',
  },
};

const HAS_COMBINATOR = /[\s>+~]/u;
const HAS_NARROWING = /[.#[]|^[a-z]/iu;
const HAS_ROOT_COMPOUND = /^(?:html|body|:root)(?![\w-])/iu;
const HAS_GROUP_PREFIX = /(?:^|:)(?:group|peer)-$/u;
const HAS_ANCESTOR_PREFIX = /(?:^|:)in-$/u;
const HAS_ATTR_PREFIX = /(?:^|:)(?:data|aria)-$/u;
const HAS_QUOTED = /(["'])(?:\\.|(?!\1).)*\1/gu;
const HAS_VARIANT_END = /^(?:\/[\w-]+)?:/u;

const extractVariantGroups = (token) => {
  const groups = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < token.length; i += 1) {
    const ch = token[i];
    if (ch === '[') {
      if (depth === 0) start = i + 1;
      depth += 1;
    } else if (ch === ']' && depth > 0) {
      depth -= 1;
      if (depth === 0 && HAS_VARIANT_END.test(token.slice(i + 1))) {
        groups.push({
          group: token.slice(start, i),
          prefix: token.slice(0, start - 1),
        });
      }
    }
  }
  return groups;
};

const closingParenIndex = (selector, open) => {
  let depth = 0;
  for (let i = open; i < selector.length; i += 1) {
    if (selector[i] === '(') {
      depth += 1;
    } else if (selector[i] === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return selector.length;
};

const isWrapperSubject = (selector, from) => {
  let depth = 0;
  for (let i = from; i < selector.length; i += 1) {
    const ch = selector[i] ?? '';
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      if (depth === 0) return true;
      depth -= 1;
    } else if (depth > 0) continue;
    else if (ch === ',') return true;
    else if (HAS_COMBINATOR.test(ch)) {
      const next = selector.slice(i).trimStart()[0];
      if (
        /\s/u.test(ch) &&
        (next === undefined || next === ')' || next === ',')
      ) {
        continue;
      }
      return false;
    }
  }
  return true;
};

const extractHasCompounds = (selector) => {
  const compounds = [];
  let idx = selector.indexOf(':has(');
  while (idx !== -1) {
    let compound = '';
    let parenDepth = 0;
    let bracketDepth = 0;
    let subjectEnd = closingParenIndex(selector, idx + ':has'.length) + 1;
    let skippingBranch = false;
    for (let pos = idx - 1; pos >= 0; pos -= 1) {
      const ch = selector[pos] ?? '';
      if (ch === ']') bracketDepth += 1;
      else if (ch === '[') {
        if (bracketDepth > 0) bracketDepth -= 1;
      } else if (bracketDepth === 0 && ch === ')') parenDepth += 1;
      else if (bracketDepth === 0 && ch === '(') {
        if (parenDepth > 0) parenDepth -= 1;
        else {
          if (!isWrapperSubject(selector, subjectEnd)) break;
          skippingBranch = false;
          subjectEnd = closingParenIndex(selector, pos) + 1;
        }
      } else if (bracketDepth === 0 && parenDepth === 0 && ch === ',') {
        skippingBranch = true;
        continue;
      } else if (
        bracketDepth === 0 &&
        parenDepth === 0 &&
        !skippingBranch &&
        HAS_COMBINATOR.test(ch)
      ) {
        break;
      }
      if (!skippingBranch) compound = ch + compound;
    }
    compounds.push(compound);
    idx = selector.indexOf(':has(', idx + 1);
  }
  return compounds;
};

const stripNotWrappers = (compound) => {
  let out = '';
  for (let i = 0; i < compound.length; i += 1) {
    if (!compound.startsWith(':not(', i)) {
      out += compound[i];
      continue;
    }
    let depth = 0;
    for (i += ':not'.length; i < compound.length; i += 1) {
      if (compound[i] === '(') {
        depth += 1;
      } else if (compound[i] === ')') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
  }
  return out;
};

const findUnscopedHasVariants = (text) => {
  if (!text.toLowerCase().includes(':has(')) return [];
  const offenders = [];
  for (const token of text.split(/\s+/u)) {
    for (const { group, prefix } of extractVariantGroups(token)) {
      if (HAS_ATTR_PREFIX.test(prefix)) continue;
      const relative = group
        .toLowerCase()
        .replace(HAS_QUOTED, '""')
        .replaceAll('_', ' ');
      const owner = HAS_GROUP_PREFIX.test(prefix) ? '.group' : '.self';
      const selector = HAS_ANCESTOR_PREFIX.test(prefix)
        ? `:is(${relative.replaceAll('&', '*')}) .self`
        : relative.includes('&')
          ? relative.replaceAll('&', owner)
          : `${owner}:is(${relative})`;
      const unscoped = extractHasCompounds(selector).some((compound) => {
        const anchor = stripNotWrappers(compound);
        return !HAS_NARROWING.test(anchor) || HAS_ROOT_COMPOUND.test(anchor);
      });
      if (unscoped) offenders.push(`[${group}]`);
    }
  }
  return offenders;
};

const noUnscopedHas = {
  create(context) {
    const check = (node, text) => {
      for (const variant of findUnscopedHasVariants(text)) {
        context.report({
          data: { variant },
          messageId: 'unscopedHas',
          node,
        });
      }
    };
    return {
      Literal(node) {
        if (typeof node.value === 'string') check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? node.value.raw);
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow Tailwind arbitrary variants with an unanchored or root-anchored :has().',
    },
    messages: {
      unscopedHas:
        'Anchor `:has()` in {{variant}} to a class, attribute, id, or tag below the document root (baselined in this file: {{baselined}}). Unanchored `:has()` forces Blink to invalidate styles across ancestors on every DOM edit.',
    },
    type: 'problem',
  },
};

const RESIZE_GLOBAL_HOSTS = new Set(['globalThis', 'self', 'window']);

const isResizeObserverCtor = (callee) => {
  if (callee?.type === 'Identifier') return callee.name === 'ResizeObserver';
  if (
    callee?.type === 'MemberExpression' &&
    callee.object?.type === 'Identifier' &&
    RESIZE_GLOBAL_HOSTS.has(callee.object.name)
  ) {
    return memberName(callee) === 'ResizeObserver';
  }
  return false;
};

const noRawResizeObserver = {
  create(context) {
    return {
      NewExpression(node) {
        if (!isResizeObserverCtor(node.callee)) return;
        context.report({
          messageId: 'rawResizeObserver',
          node: node.callee,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow per-component `new ResizeObserver(...)` construction in UI/editor code.',
    },
    messages: {
      rawResizeObserver:
        'Avoid constructing `new ResizeObserver` directly (baselined in this file: {{baselined}}). Batch resize observations through a shared observer so layout updates flush before paint instead of landing one frame late.',
    },
    type: 'problem',
  },
};

const EFFECT_HOOKS = new Set(['useEffect', 'useLayoutEffect']);
const STATE_HOOKS = new Set(['useReducer', 'useState']);

const callHookName = (callee) => {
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

const walkSameFunctionScope = (node, visit) => {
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

const noUnreasonedStateSync = {
  create(context) {
    const scopeSetters = [];
    const enterFn = () => scopeSetters.push(new Set());
    const exitFn = () => scopeSetters.pop();

    return {
      ArrowFunctionExpression: enterFn,
      'ArrowFunctionExpression:exit': exitFn,
      CallExpression(node) {
        const hookName = callHookName(node.callee);
        if (!hookName || !EFFECT_HOOKS.has(hookName)) return;
        const callback = node.arguments[0];
        if (!isFunction(callback)) return;
        const setters = scopeSetters.at(-1);
        if (!setters || setters.size === 0) return;
        let syncedSetter = null;
        walkSameFunctionScope(callback.body, (child) => {
          if (syncedSetter) return;
          if (
            child.type === 'CallExpression' &&
            child.callee?.type === 'Identifier' &&
            setters.has(child.callee.name)
          ) {
            syncedSetter = child.callee;
          }
        });
        if (syncedSetter) {
          context.report({
            data: { hook: hookName, setter: syncedSetter.name },
            messageId: 'stateSync',
            node: syncedSetter,
          });
        }
      },
      FunctionDeclaration: enterFn,
      'FunctionDeclaration:exit': exitFn,
      FunctionExpression: enterFn,
      'FunctionExpression:exit': exitFn,
      VariableDeclarator(node) {
        if (
          node.id?.type !== 'ArrayPattern' ||
          node.init?.type !== 'CallExpression'
        ) {
          return;
        }
        const hookName = callHookName(node.init.callee);
        if (!hookName || !STATE_HOOKS.has(hookName)) return;
        const setter = node.id.elements[1];
        if (setter?.type === 'Identifier') {
          scopeSetters.at(-1)?.add(setter.name);
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow synchronous React setState/dispatch calls directly inside useEffect/useLayoutEffect bodies.',
    },
    messages: {
      stateSync:
        'Synchronous `{{setter}}()` inside `{{hook}}` causes a redundant render pass (baselined in this file: {{baselined}}). Derive the value during render, update it in the event handler, or subscribe to an external store.',
    },
    type: 'problem',
  },
};

const HOOK_NAME_RE = /^use(?:[A-Z]|$)/u;

const isHookCallExpr = (node) => {
  if (node?.type !== 'CallExpression') return false;
  const { callee } = node;
  if (callee?.type === 'Identifier') return HOOK_NAME_RE.test(callee.name);
  if (callee?.type === 'MemberExpression') {
    const prop = memberName(callee);
    return typeof prop === 'string' && HOOK_NAME_RE.test(prop);
  }
  return false;
};

const bodyCallsAnyHook = (body) => {
  let found = false;
  const scan = (node) => {
    if (found || !node || typeof node !== 'object') return;
    if (isHookCallExpr(node)) {
      found = true;
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'parent' || key === 'range' || key === 'loc') continue;
      if (Array.isArray(value)) {
        for (const item of value) scan(item);
      } else if (value && typeof value === 'object') {
        scan(value);
      }
    }
  };
  scan(body);
  return found;
};

const noHooklessUseFunction = {
  create(context) {
    const check = (id, fn) => {
      if (
        !id ||
        id.type !== 'Identifier' ||
        !/^use[A-Z]/u.test(id.name) ||
        !fn?.body
      ) {
        return;
      }
      if (!bodyCallsAnyHook(fn.body)) {
        context.report({
          data: { name: id.name },
          messageId: 'hooklessUse',
          node: id,
        });
      }
    };
    return {
      FunctionDeclaration(node) {
        check(node.id, node);
      },
      VariableDeclarator(node) {
        if (isFunction(node.init)) {
          check(node.id, node.init);
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow `use*` functions that call no React hooks, which confuse the React Compiler.',
    },
    messages: {
      hooklessUse:
        '`{{name}}` starts with `use` but calls no hooks (baselined in this file: {{baselined}}). Rename it to a plain helper so the React Compiler and Rules of Hooks do not treat it as a hook.',
    },
    type: 'problem',
  },
};

const COMMENT_DIRECTIVE_RE =
  /^\s*(?:oxlint-|eslint-|@ts-|biome-|prettier-|istanbul\b|v8\b|c8\b|webpack|vite|rollup|@vitest|@jest|TODO\b|FIXME\b|NOTE\b|HACK\b|XXX\b|Copyright\b|SPDX-)/iu;
const DIVIDER_COMMENT_RE =
  /^(?:[-=*─━═~#/+]{4,}\s*[^a-zA-Z0-9]*|[-=*─━═]{3,}\s+.+?\s+[-=*─━═]{3,})$/u;
const AAA_NARRATOR_RE =
  /^(?:arrange|act|assert|given|when|then|step\s+\d+)\s*[:.]?$/iu;
const FILLER_NARRATOR_RE =
  /^(?:helper\s+(?:function|method)\s+to\b|return\s+the\s+result\b|initialize\s+variables?\b|import\s+dependencies\b|define\s+constants?\b)/iu;

const noLowValueComments = {
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (comment.type === 'Block' && comment.value.startsWith('*')) {
            continue;
          }
          const trimmed = comment.value.trim();
          if (
            !trimmed ||
            COMMENT_DIRECTIVE_RE.test(trimmed) ||
            trimmed.includes('http://') ||
            trimmed.includes('https://')
          ) {
            continue;
          }
          if (
            DIVIDER_COMMENT_RE.test(trimmed) ||
            AAA_NARRATOR_RE.test(trimmed) ||
            FILLER_NARRATOR_RE.test(trimmed)
          ) {
            context.report({
              messageId: 'lowValue',
              node: comment,
            });
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow visual divider banners and narrator comments that restate the code.',
    },
    messages: {
      lowValue:
        'Remove divider or narrator comment (baselined in this file: {{baselined}}). Keep comments only for non-obvious reasons, invariants, or external quirks.',
    },
    type: 'problem',
  },
};

const TS_SUPPRESSION_RE = /^\s*@(ts-expect-error|ts-ignore)\b(.*)$/su;

const requireSuppressionReason = {
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const disable = DISABLE_DIRECTIVE.exec(comment.value);
          if (disable) {
            const rest = disable[2].trim();
            if (/\bplate\//u.test(rest)) continue;
            const reasonIdx = rest.indexOf('--');
            const reason =
              reasonIdx === -1 ? '' : rest.slice(reasonIdx + 2).trim();
            if (reason.length < 3) {
              context.report({
                messageId: 'missingDisableReason',
                node: comment,
              });
            }
            continue;
          }

          const tsMatch = TS_SUPPRESSION_RE.exec(comment.value);
          if (tsMatch) {
            const reason = tsMatch[2].replace(/^[\s:—–-]+/u, '').trim();
            if (reason.length < 3) {
              context.report({
                data: { directive: `@${tsMatch[1]}` },
                messageId: 'missingTsReason',
                node: comment,
              });
            }
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Require every lint disable and TypeScript suppression comment to state why.',
    },
    messages: {
      missingDisableReason:
        'Lint suppression needs a reason after `--` (baselined in this file: {{baselined}}), e.g. `// oxlint-disable-next-line <rule> -- <why>`.',
      missingTsReason:
        '`{{directive}}` needs a short reason explaining why the error is expected (baselined in this file: {{baselined}}).',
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

const noPollingLoopInTests = {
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

const EFFECT_CLEANUP_HOOKS = new Set([
  'useEffect',
  'useIsomorphicLayoutEffect',
  'useLayoutEffect',
]);

const DOM_OBSERVER_CTORS = new Set([
  'IntersectionObserver',
  'MutationObserver',
  'PerformanceObserver',
  'ResizeObserver',
]);

const GLOBAL_HOST_NAMES = new Set(['document', 'globalThis', 'self', 'window']);

const walkAstDeep = (node, visit) => {
  if (!node || typeof node !== 'object') return;
  if (visit(node) === false) return;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent' || key === 'range' || key === 'loc') continue;
    if (Array.isArray(value)) {
      for (const item of value) walkAstDeep(item, visit);
    } else if (value && typeof value === 'object') {
      walkAstDeep(value, visit);
    }
  }
};

const stripTsWrappers = (node) => {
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

const observerCtorName = (node) => {
  const expr = stripTsWrappers(node);
  if (expr?.type !== 'NewExpression') return null;
  const callee = stripTsWrappers(expr.callee);
  if (callee?.type === 'Identifier' && DOM_OBSERVER_CTORS.has(callee.name)) {
    return callee.name;
  }
  if (
    callee?.type === 'MemberExpression' &&
    callee.object?.type === 'Identifier' &&
    GLOBAL_HOST_NAMES.has(callee.object.name)
  ) {
    const prop = memberName(callee);
    if (prop && DOM_OBSERVER_CTORS.has(prop)) return prop;
  }
  return null;
};

const collectEffectReturnBodies = (callback) => {
  const cleanupFns = [];
  const localFnBodies = new Map();
  walkSameFunctionScope(callback.body, (child) => {
    if (child.type === 'FunctionDeclaration' && child.id?.name) {
      localFnBodies.set(child.id.name, child.body);
    }
    if (
      child.type === 'VariableDeclarator' &&
      child.id?.type === 'Identifier' &&
      isFunction(child.init)
    ) {
      localFnBodies.set(child.id.name, child.init.body);
    }
  });
  walkSameFunctionScope(callback.body, (child) => {
    if (child.type !== 'ReturnStatement' || !child.argument) return;
    const arg = stripTsWrappers(child.argument);
    if (isFunction(arg)) {
      cleanupFns.push(arg.body);
    } else if (arg?.type === 'Identifier' && localFnBodies.has(arg.name)) {
      cleanupFns.push(localFnBodies.get(arg.name));
    }
  });
  return { cleanupFns, localFnBodies };
};

const effectObserverNeedsDisconnect = {
  create(context) {
    return {
      CallExpression(node) {
        const hookName = callHookName(node.callee);
        if (!hookName || !EFFECT_CLEANUP_HOOKS.has(hookName)) return;
        const callback = node.arguments[0];
        if (!isFunction(callback)) return;

        const observers = new Map();
        walkSameFunctionScope(callback.body, (child) => {
          if (
            child.type === 'VariableDeclarator' &&
            child.id?.type === 'Identifier' &&
            child.init
          ) {
            const ctor = observerCtorName(child.init);
            if (ctor) {
              observers.set(child.id.name, {
                ctor,
                escaped: false,
                node: stripTsWrappers(child.init),
                observed: false,
                released: false,
              });
            }
          }
        });
        if (observers.size === 0) return;

        walkAstDeep(callback.body, (child) => {
          if (child.type === 'CallExpression') {
            const callee = stripTsWrappers(child.callee);
            if (callee?.type === 'MemberExpression') {
              const obj = stripTsWrappers(callee.object);
              const prop = memberName(callee);
              if (obj?.type === 'Identifier' && observers.has(obj.name)) {
                const entry = observers.get(obj.name);
                if (prop === 'observe') entry.observed = true;
                else if (prop === 'disconnect' || prop === 'unobserve') {
                  entry.released = true;
                }
              }
            }
            for (const arg of child.arguments ?? []) {
              const unwrapped = stripTsWrappers(arg);
              if (
                unwrapped?.type === 'Identifier' &&
                observers.has(unwrapped.name)
              ) {
                observers.get(unwrapped.name).escaped = true;
              }
            }
          } else if (child.type === 'AssignmentExpression') {
            const right = stripTsWrappers(child.right);
            if (right?.type === 'Identifier' && observers.has(right.name)) {
              observers.get(right.name).escaped = true;
            }
          }
        });

        for (const entry of observers.values()) {
          if (entry.observed && !entry.released && !entry.escaped) {
            context.report({
              data: { ctor: entry.ctor },
              messageId: 'missingDisconnect',
              node: entry.node,
            });
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Require DOM observers created inside React effects to call disconnect() or unobserve() on cleanup.',
    },
    messages: {
      missingDisconnect:
        '`new {{ctor}}()` calls `.observe()` inside an effect without disconnecting on cleanup (baselined in this file: {{baselined}}). Return a cleanup calling `.disconnect()` so detached nodes and callbacks do not leak.',
    },
    type: 'problem',
  },
};

const isRafCallee = (callee, targetName) => {
  const c = stripTsWrappers(callee);
  if (c?.type === 'Identifier') return c.name === targetName;
  if (
    c?.type === 'MemberExpression' &&
    c.object?.type === 'Identifier' &&
    GLOBAL_HOST_NAMES.has(c.object.name)
  ) {
    return memberName(c) === targetName;
  }
  return false;
};

const effectRafLoopNeedsCancel = {
  create(context) {
    return {
      CallExpression(node) {
        const hookName = callHookName(node.callee);
        if (!hookName || !EFFECT_CLEANUP_HOOKS.has(hookName)) return;
        const callback = node.arguments[0];
        if (!isFunction(callback)) return;

        const { cleanupFns, localFnBodies } =
          collectEffectReturnBodies(callback);
        let hasCancelOrGuardCleanup = false;
        for (const body of cleanupFns) {
          walkAstDeep(body, (child) => {
            if (hasCancelOrGuardCleanup) return false;
            if (
              child.type === 'CallExpression' &&
              isRafCallee(child.callee, 'cancelAnimationFrame')
            ) {
              hasCancelOrGuardCleanup = true;
              return false;
            }
            if (
              child.type === 'AssignmentExpression' &&
              child.left?.type === 'Identifier' &&
              child.right?.type === 'Literal' &&
              typeof child.right.value === 'boolean'
            ) {
              hasCancelOrGuardCleanup = true;
              return false;
            }
            return undefined;
          });
        }
        if (hasCancelOrGuardCleanup) return;

        let offender = null;
        walkSameFunctionScope(callback.body, (child) => {
          if (offender) return;
          if (
            child.type !== 'CallExpression' ||
            !isRafCallee(child.callee, 'requestAnimationFrame')
          ) {
            return;
          }
          const arg = stripTsWrappers(child.arguments[0]);
          let fnName = null;
          let fnBody = null;
          if (arg?.type === 'Identifier' && localFnBodies.has(arg.name)) {
            fnName = arg.name;
            fnBody = localFnBodies.get(arg.name);
          } else if (
            arg?.type === 'FunctionExpression' &&
            arg.id?.type === 'Identifier'
          ) {
            fnName = arg.id.name;
            fnBody = arg.body;
          }
          if (!fnName || !fnBody) return;

          let reschedulesSelf = false;
          walkAstDeep(fnBody, (inner) => {
            if (reschedulesSelf) return false;
            if (
              inner.type === 'CallExpression' &&
              isRafCallee(inner.callee, 'requestAnimationFrame')
            ) {
              const innerArg = stripTsWrappers(inner.arguments[0]);
              if (innerArg?.type === 'Identifier' && innerArg.name === fnName) {
                reschedulesSelf = true;
                return false;
              }
            }
            return undefined;
          });
          if (reschedulesSelf) offender = child;
        });

        if (offender) {
          context.report({
            messageId: 'uncancelledRafLoop',
            node: offender,
          });
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Require self-rescheduling requestAnimationFrame loops inside React effects to cancel on cleanup.',
    },
    messages: {
      uncancelledRafLoop:
        'Self-rescheduling `requestAnimationFrame` loop inside an effect has no `cancelAnimationFrame` or boolean cancellation cleanup (baselined in this file: {{baselined}}). Cancel the loop in the effect cleanup.',
    },
    type: 'problem',
  },
};

const extractListenerOptions = (optNode) => {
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

const listenerTargetKey = (node) => {
  const expr = stripTsWrappers(node);
  if (!expr) return null;
  if (expr.type === 'Identifier') return expr.name;
  if (expr.type === 'MemberExpression') {
    const obj = listenerTargetKey(expr.object);
    const prop = memberName(expr);
    if (obj && prop) {
      if ((obj === 'window' || obj === 'globalThis') && prop === 'document') {
        return 'document';
      }
      return `${obj}.${prop}`;
    }
  }
  return null;
};

const effectListenerCleanupMismatch = {
  create(context) {
    return {
      CallExpression(node) {
        const hookName = callHookName(node.callee);
        if (!hookName || !EFFECT_CLEANUP_HOOKS.has(hookName)) return;
        const callback = node.arguments[0];
        if (!isFunction(callback)) return;

        const { cleanupFns } = collectEffectReturnBodies(callback);
        const adds = [];
        const removes = [];
        let hasAbortCleanup = false;
        let hasOpaqueCleanupCall = false;

        walkSameFunctionScope(callback.body, (child) => {
          if (child.type !== 'CallExpression') return;
          const callee = stripTsWrappers(child.callee);
          if (callee?.type !== 'MemberExpression') return;
          if (memberName(callee) !== 'addEventListener') return;
          const eventArg = stripTsWrappers(child.arguments[0]);
          if (
            eventArg?.type !== 'Literal' ||
            typeof eventArg.value !== 'string'
          ) {
            return;
          }
          const handlerArg = stripTsWrappers(child.arguments[1]);
          const opts = extractListenerOptions(child.arguments[2]);
          if (opts.once || opts.hasSignal) return;
          adds.push({
            capture: opts.capture,
            eventName: eventArg.value,
            handler: handlerArg,
            node: child,
            target: listenerTargetKey(callee.object),
          });
        });
        if (adds.length === 0) return;

        for (const body of cleanupFns) {
          walkAstDeep(body, (child) => {
            if (child.type !== 'CallExpression') return;
            const callee = stripTsWrappers(child.callee);
            if (callee?.type === 'MemberExpression') {
              const prop = memberName(callee);
              if (prop === 'abort') hasAbortCleanup = true;
              else if (prop === 'removeEventListener') {
                const eventArg = stripTsWrappers(child.arguments[0]);
                if (
                  eventArg?.type === 'Literal' &&
                  typeof eventArg.value === 'string'
                ) {
                  removes.push({
                    capture: extractListenerOptions(child.arguments[2]).capture,
                    eventName: eventArg.value,
                    handler: stripTsWrappers(child.arguments[1]),
                    node: child,
                    target: listenerTargetKey(callee.object),
                  });
                }
              }
            } else if (callee?.type === 'Identifier') {
              hasOpaqueCleanupCall = true;
            }
          });
        }
        if (hasAbortCleanup) return;

        for (const add of adds) {
          if (isFunction(add.handler)) {
            context.report({
              data: { event: add.eventName },
              messageId: 'inlineListener',
              node: add.node,
            });
            continue;
          }
          if (add.handler?.type !== 'Identifier' || !add.target) continue;

          const sameEventRemoves = removes.filter(
            (rem) =>
              rem.eventName === add.eventName &&
              (rem.target === add.target || !rem.target)
          );
          const exactMatch = sameEventRemoves.find(
            (rem) =>
              rem.handler?.type === 'Identifier' &&
              rem.handler.name === add.handler.name &&
              (add.capture === null ||
                rem.capture === null ||
                rem.capture === add.capture)
          );
          if (exactMatch) continue;

          const captureMismatch = sameEventRemoves.find(
            (rem) =>
              rem.handler?.type === 'Identifier' &&
              rem.handler.name === add.handler.name &&
              add.capture !== null &&
              rem.capture !== null &&
              rem.capture !== add.capture
          );
          if (captureMismatch) {
            context.report({
              data: { event: add.eventName },
              messageId: 'captureMismatch',
              node: captureMismatch.node,
            });
            continue;
          }

          if (
            sameEventRemoves.length === 0 &&
            !hasOpaqueCleanupCall &&
            (GLOBAL_HOST_NAMES.has(add.target) ||
              add.target.endsWith('.current') ||
              add.target.startsWith('window.') ||
              add.target.startsWith('document.'))
          ) {
            context.report({
              data: { event: add.eventName },
              messageId: 'missingRemove',
              node: add.node,
            });
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Catch addEventListener leaks, inline unremovable handlers, and capture mismatches inside React effects.',
    },
    messages: {
      captureMismatch:
        '`removeEventListener("{{event}}")` capture flag does not match `addEventListener` (baselined in this file: {{baselined}}). Pass the same capture option to remove the listener.',
      inlineListener:
        'Inline function passed to `addEventListener("{{event}}")` without `{ once: true }` or `{ signal }` cannot be removed on cleanup (baselined in this file: {{baselined}}). Bind the handler to a constant or pass an AbortController signal.',
      missingRemove:
        '`addEventListener("{{event}}")` inside an effect has no matching `removeEventListener` cleanup (baselined in this file: {{baselined}}). Remove the listener in the returned cleanup or pass `{ signal }`.',
    },
    type: 'problem',
  },
};

const INTL_EXPENSIVE_CTORS = new Set([
  'Collator',
  'DateTimeFormat',
  'DisplayNames',
  'ListFormat',
  'NumberFormat',
  'PluralRules',
  'RelativeTimeFormat',
  'Segmenter',
]);

const isIntlCachedContext = (node) => {
  let child = node;
  let cur = node.parent;
  while (cur && !isFunctionValue(cur)) {
    if (
      cur.type === 'AssignmentExpression' &&
      cur.right === child &&
      (cur.operator === '??=' || cur.operator === '||=')
    ) {
      return true;
    }
    if (
      cur.type === 'CallExpression' &&
      cur.callee?.type === 'MemberExpression' &&
      memberName(cur.callee) === 'set' &&
      cur.arguments.includes(child)
    ) {
      return true;
    }
    if (
      cur.type === 'LogicalExpression' &&
      (cur.operator === '??' || cur.operator === '||') &&
      cur.right === child
    ) {
      return true;
    }
    if (cur.type === 'IfStatement') {
      let hasCacheOp = false;
      walkSameFunctionScope(cur, (inner) => {
        if (hasCacheOp) return;
        if (
          inner.type === 'CallExpression' &&
          inner.callee?.type === 'MemberExpression' &&
          (memberName(inner.callee) === 'set' ||
            memberName(inner.callee) === 'get' ||
            memberName(inner.callee) === 'has')
        ) {
          hasCacheOp = true;
        }
      });
      if (hasCacheOp) return true;
    }
    if (
      cur.type === 'ExpressionStatement' &&
      cur.parent?.type === 'BlockStatement' &&
      cur.parent.parent?.type === 'TryStatement' &&
      cur.parent.parent.block === cur.parent
    ) {
      return true;
    }
    child = cur;
    cur = cur.parent;
  }
  if (cur && isFunctionValue(cur) && cur.parent?.type === 'CallExpression') {
    const hookName = callHookName(cur.parent.callee);
    if (hookName === 'useMemo') return true;
  }
  return false;
};

const jsHoistIntl = {
  create(context) {
    return {
      NewExpression(node) {
        const callee = stripTsWrappers(node.callee);
        if (
          callee?.type !== 'MemberExpression' ||
          callee.object?.type !== 'Identifier' ||
          callee.object.name !== 'Intl'
        ) {
          return;
        }
        const ctor = memberName(callee);
        if (!ctor || !INTL_EXPENSIVE_CTORS.has(ctor)) return;

        let insideFnOrLoop = false;
        for (let cur = node.parent; cur; cur = cur.parent) {
          if (
            isFunctionValue(cur) ||
            cur.type === 'ForStatement' ||
            cur.type === 'ForInStatement' ||
            cur.type === 'ForOfStatement' ||
            cur.type === 'WhileStatement' ||
            cur.type === 'DoWhileStatement'
          ) {
            insideFnOrLoop = true;
            break;
          }
        }
        if (!insideFnOrLoop) return;
        if (isIntlCachedContext(node)) return;

        context.report({
          data: { ctor },
          messageId: 'hoistIntl',
          node,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Require expensive Intl.* formatter/segmenter instances to be hoisted or cached instead of allocated per call or render.',
    },
    messages: {
      hoistIntl:
        '`new Intl.{{ctor}}()` allocates locale tables on every call (baselined in this file: {{baselined}}). Hoist it to module scope, cache by locale/options in a Map, or memoize with `useMemo`.',
    },
    type: 'suggestion',
  },
};

const PASSIVE_SCROLL_EVENTS = new Set([
  'mousewheel',
  'touchmove',
  'touchstart',
  'wheel',
]);

const fnCallsPreventDefault = (fnNode) => {
  if (!isFunctionValue(fnNode)) return false;
  let found = false;
  walkSameFunctionScope(fnNode.body, (child) => {
    if (found) return;
    if (
      child.type === 'CallExpression' &&
      child.callee?.type === 'MemberExpression' &&
      memberName(child.callee) === 'preventDefault'
    ) {
      found = true;
    }
  });
  return found;
};

const findLocalHandlerFn = (identNode) => {
  const { name } = identNode;
  for (let cur = identNode.parent; cur; cur = cur.parent) {
    if (cur.type !== 'BlockStatement' && cur.type !== 'Program') continue;
    for (const stmt of cur.body ?? []) {
      if (stmt.type === 'FunctionDeclaration' && stmt.id?.name === name) {
        return stmt;
      }
      if (stmt.type === 'VariableDeclaration') {
        for (const decl of stmt.declarations ?? []) {
          if (decl.id?.type === 'Identifier' && decl.id.name === name) {
            return isFunction(decl.init) ? decl.init : null;
          }
        }
      }
    }
  }
  return null;
};

const clientPassiveEventListeners = {
  create(context) {
    return {
      CallExpression(node) {
        const callee = stripTsWrappers(node.callee);
        if (
          callee?.type !== 'MemberExpression' ||
          memberName(callee) !== 'addEventListener'
        ) {
          return;
        }
        const eventArg = stripTsWrappers(node.arguments[0]);
        if (
          eventArg?.type !== 'Literal' ||
          typeof eventArg.value !== 'string' ||
          !PASSIVE_SCROLL_EVENTS.has(eventArg.value)
        ) {
          return;
        }
        const opts = extractListenerOptions(node.arguments[2]);
        if (opts.passive !== null) return;

        const handlerArg = stripTsWrappers(node.arguments[1]);
        let resolvedFn = null;
        if (isFunction(handlerArg)) {
          resolvedFn = handlerArg;
        } else if (handlerArg?.type === 'Identifier') {
          resolvedFn = findLocalHandlerFn(handlerArg);
        }
        if (!resolvedFn) return;
        if (fnCallsPreventDefault(resolvedFn)) return;

        context.report({
          data: { event: eventArg.value },
          messageId: 'missingPassive',
          node,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Require `{ passive: true }` on wheel/touch listeners that do not call `preventDefault()`.',
    },
    messages: {
      missingPassive:
        '`addEventListener("{{event}}")` blocks compositor scrolling without `{ passive: true }` (baselined in this file: {{baselined}}). Pass `{ passive: true }` when the handler never calls `preventDefault()`.',
    },
    type: 'suggestion',
  },
};

export { noAsNever };

export default {
  meta: {
    name: 'plate',
  },
  rules: {
    'client-passive-event-listeners': withBaseline(
      'client-passive-event-listeners',
      clientPassiveEventListeners
    ),
    'editable-own-dom-tree': withBaseline(
      'editable-own-dom-tree',
      editableOwnDOMTree
    ),
    'effect-listener-cleanup-mismatch': withBaseline(
      'effect-listener-cleanup-mismatch',
      effectListenerCleanupMismatch
    ),
    'effect-observer-needs-disconnect': withBaseline(
      'effect-observer-needs-disconnect',
      effectObserverNeedsDisconnect
    ),
    'effect-raf-loop-needs-cancel': withBaseline(
      'effect-raf-loop-needs-cancel',
      effectRafLoopNeedsCancel
    ),
    'exception-format': exceptionFormat,
    'js-hoist-intl': withBaseline('js-hoist-intl', jsHoistIntl),
    'mock-spreads-module': withBaseline(
      'mock-spreads-module',
      mockSpreadsModule
    ),
    'no-annotated-inferred-callback': noAnnotatedInferredCallback,
    'no-as-never': withBaseline('no-as-never', noAsNever),
    'no-bare-peer-delivery': withBaseline(
      'no-bare-peer-delivery',
      noBarePeerDelivery
    ),
    'no-branded-value': withBaseline('no-branded-value', noBrandedValue),
    'no-builder-satisfies': withBaseline(
      'no-builder-satisfies',
      noBuilderSatisfies
    ),
    'no-clone-on-value-change': noCloneOnValueChange,
    'no-dom-window-timer': noDOMWindowTimer,
    'no-editor-pick': withBaseline('no-editor-pick', noEditorPick),
    'no-existence-only-test': withBaseline(
      'no-existence-only-test',
      noExistenceOnlyTest
    ),
    'no-fixed-sleep': withBaseline('no-fixed-sleep', noFixedSleep),
    'no-hookless-use-function': withBaseline(
      'no-hookless-use-function',
      noHooklessUseFunction
    ),
    'no-inline-hydration-flag': noInlineHydrationFlag,
    'no-list-landing-copy': withBaseline(
      'no-list-landing-copy',
      noListLandingCopy
    ),
    'no-low-value-comments': withBaseline(
      'no-low-value-comments',
      noLowValueComments
    ),
    'no-one-off-editor-type': withBaseline(
      'no-one-off-editor-type',
      noOneOffEditorType
    ),
    'no-only-or-unconditional-skip': withBaseline(
      'no-only-or-unconditional-skip',
      noOnlyOrUnconditionalSkip
    ),
    'no-parameters-typeof': withBaseline(
      'no-parameters-typeof',
      noParametersTypeof
    ),
    'no-plite-jsdoc': withBaseline('no-plite-jsdoc', noPliteJsdoc),
    'no-polling-loop-in-tests': withBaseline(
      'no-polling-loop-in-tests',
      noPollingLoopInTests
    ),
    'no-raised-test-timeout': withBaseline(
      'no-raised-test-timeout',
      noRaisedTestTimeout
    ),
    'no-raw-resize-observer': withBaseline(
      'no-raw-resize-observer',
      noRawResizeObserver
    ),
    'no-raw-root-lookup': noRawRootLookup,
    'no-relative-plite-source': withBaseline(
      'no-relative-plite-source',
      noRelativePliteSource
    ),
    'no-resolved-point-equals': withBaseline(
      'no-resolved-point-equals',
      noResolvedPointEquals
    ),
    'no-schema-placement-copy': withBaseline(
      'no-schema-placement-copy',
      noSchemaPlacementCopy
    ),
    'no-second-name': withBaseline('no-second-name', noSecondName),
    'no-selection-root-copy': withBaseline(
      'no-selection-root-copy',
      noSelectionRootCopy
    ),
    'no-snapshot': withBaseline('no-snapshot', noSnapshot),
    'no-source-text-test': withBaseline(
      'no-source-text-test',
      noSourceTextTest
    ),
    'no-structural-mark-copy': withBaseline(
      'no-structural-mark-copy',
      noStructuralMarkCopy
    ),
    'no-ts-suppression': withBaseline('no-ts-suppression', noTsSuppression),
    'no-unjustified-prevent-default': withBaseline(
      'no-unjustified-prevent-default',
      noUnjustifiedPreventDefault
    ),
    'no-unreasoned-state-sync': withBaseline(
      'no-unreasoned-state-sync',
      noUnreasonedStateSync
    ),
    'no-unscoped-has': withBaseline('no-unscoped-has', noUnscopedHas),
    'no-unscoped-heavy-selector': noUnscopedHeavySelector,
    'no-wall-clock-bound': withBaseline(
      'no-wall-clock-bound',
      noWallClockBound
    ),
    'plite-example-history': pliteExampleHistory,
    'radix-state-variant': radixStateVariant,
    'require-suppression-reason': withBaseline(
      'require-suppression-reason',
      requireSuppressionReason
    ),
  },
};
