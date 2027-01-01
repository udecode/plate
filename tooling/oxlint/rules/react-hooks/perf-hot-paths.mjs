import {
  callHookName,
  isFunction,
  isFunctionValue,
  memberName,
  relativeFilename,
  resolvedVariable,
  staticKeyName,
  stripTsWrappers,
  writtenValues,
} from '../shared.mjs';

const LOOP_STATEMENT_TYPES = new Set([
  'DoWhileStatement',
  'ForInStatement',
  'ForOfStatement',
  'ForStatement',
  'WhileStatement',
]);

const LOOP_ARRAY_METHODS = new Set([
  'flatMap',
  'forEach',
  'map',
  'reduce',
  'reduceRight',
]);

const SYNC_TX_WRAPPER_METHODS = new Set(['read', 'transaction', 'update']);

const TX_RECEIVER_RE = /^(?:tx|transaction)$|(?:Tx|Transaction)$/u;

const LAYOUT_READ_PROPS = new Set(['offsetHeight', 'offsetTop', 'offsetWidth']);

const HOT_LAYOUT_CALLBACK_NAMES = new Set([
  'after',
  'decorate',
  'mousemove',
  'onCommit',
  'onMouseMove',
  'onPointerMove',
  'onScroll',
  'pointermove',
]);

const HOT_LAYOUT_EVENTS = new Set(['mousemove', 'pointermove', 'scroll']);

const MEASURE_HELPER_RE = /^measure/iu;

const receiverNameOf = (expr) => {
  const node = stripTsWrappers(expr);
  if (!node) return null;
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression') return memberName(node);
  return null;
};

const isRequestMeasureCall = (node) => {
  if (node?.type !== 'CallExpression') return false;
  const callee = stripTsWrappers(node.callee);
  if (callee?.type === 'Identifier') return callee.name === 'requestMeasure';
  if (callee?.type === 'MemberExpression') {
    return memberName(callee) === 'requestMeasure';
  }
  return false;
};

const assignedLabelOf = (expr) => {
  const { parent } = expr;
  if (!parent) return null;
  if (
    parent.type === 'VariableDeclarator' &&
    parent.init === expr &&
    parent.id?.type === 'Identifier'
  ) {
    return parent.id.name;
  }
  if (
    (parent.type === 'Property' || parent.type === 'MethodDefinition') &&
    parent.value === expr
  ) {
    const key = staticKeyName(parent.key, parent.computed);
    return typeof key === 'string' ? key : null;
  }
  if (
    parent.type === 'JSXExpressionContainer' &&
    parent.parent?.type === 'JSXAttribute' &&
    parent.parent.name?.type === 'JSXIdentifier'
  ) {
    return parent.parent.name.name;
  }
  return null;
};

const functionLabelOf = (fnNode) => {
  if (fnNode.id?.type === 'Identifier') return fnNode.id.name;
  return assignedLabelOf(fnNode);
};

const requestMeasurePhaseOf = (fnNode) => {
  const { parent } = fnNode;
  if (
    parent?.type === 'Property' &&
    parent.value === fnNode &&
    parent.parent?.type === 'ObjectExpression' &&
    isRequestMeasureCall(parent.parent.parent)
  ) {
    const key = staticKeyName(parent.key, parent.computed);
    if (key === 'read' || key === 'write') return key;
  }
  if (parent?.type === 'CallExpression' && isRequestMeasureCall(parent)) {
    if (parent.arguments[0] === fnNode) return 'read';
    if (parent.arguments[1] === fnNode) return 'write';
  }
  return null;
};

const enclosingLoopKind = (callNode) => {
  let child = callNode;
  let cur = callNode.parent;
  while (cur) {
    if (LOOP_STATEMENT_TYPES.has(cur.type)) {
      if (cur.body === child || cur.test === child || cur.update === child) {
        return cur.type;
      }
      return null;
    }
    if (isFunction(cur)) {
      const holder = cur.parent;
      if (holder?.type === 'CallExpression' && holder.arguments.includes(cur)) {
        const callee = stripTsWrappers(holder.callee);
        const method =
          callee?.type === 'MemberExpression' ? memberName(callee) : null;
        if (method && LOOP_ARRAY_METHODS.has(method)) {
          return `.${method}()`;
        }
        if (method && SYNC_TX_WRAPPER_METHODS.has(method)) {
          child = holder;
          cur = holder.parent;
          continue;
        }
      }
      return null;
    }
    if (cur.type === 'FunctionDeclaration') return null;
    child = cur;
    cur = cur.parent;
  }
  return null;
};

const unwrapCallbackExpr = (expr) => {
  const node = stripTsWrappers(expr);
  if (!node) return null;
  if (isFunction(node)) return node;
  if (
    node.type === 'CallExpression' &&
    callHookName(stripTsWrappers(node.callee)) === 'useCallback'
  ) {
    const inner = stripTsWrappers(node.arguments[0]);
    if (isFunction(inner)) return inner;
  }
  return null;
};

const resolveLocalFn = (name, fromNode) => {
  let cur = fromNode.parent;
  while (cur) {
    const statements =
      cur.type === 'Program' || cur.type === 'BlockStatement'
        ? cur.body
        : cur.type === 'SwitchCase'
          ? cur.consequent
          : null;
    if (Array.isArray(statements)) {
      for (const raw of statements) {
        const stmt =
          raw.type === 'ExportNamedDeclaration' && raw.declaration
            ? raw.declaration
            : raw;
        if (stmt.type === 'FunctionDeclaration' && stmt.id?.name === name) {
          return stmt;
        }
        if (stmt.type === 'VariableDeclaration') {
          for (const decl of stmt.declarations) {
            if (decl.id?.type === 'Identifier' && decl.id.name === name) {
              return unwrapCallbackExpr(decl.init);
            }
          }
        }
      }
    }
    cur = cur.parent;
  }
  return null;
};

const enclosingHotLayoutHook = (readNode, measurePhases) => {
  let cur = readNode.parent;
  while (cur) {
    if (cur.type === 'FunctionDeclaration' || isFunction(cur)) {
      const measurePhase = requestMeasurePhaseOf(cur) ?? measurePhases.get(cur);
      if (measurePhase === 'read') return null;
      if (measurePhase === 'write') return 'requestMeasure.write';

      const fnName = functionLabelOf(cur);
      if (fnName && MEASURE_HELPER_RE.test(fnName)) return null;
      if (fnName && HOT_LAYOUT_CALLBACK_NAMES.has(fnName)) return fnName;

      const holder = cur.parent;
      if (holder?.type === 'CallExpression' && holder.arguments.includes(cur)) {
        const callee = stripTsWrappers(holder.callee);
        if (
          holder.arguments[0] === cur &&
          callHookName(callee) === 'useCallback'
        ) {
          const hookLabel = assignedLabelOf(holder);
          if (hookLabel && MEASURE_HELPER_RE.test(hookLabel)) return null;
          if (hookLabel && HOT_LAYOUT_CALLBACK_NAMES.has(hookLabel)) {
            return hookLabel;
          }
        }
        const method =
          callee?.type === 'MemberExpression' ? memberName(callee) : null;
        if (method === 'addEventListener' && holder.arguments[1] === cur) {
          const evArg = stripTsWrappers(holder.arguments[0]);
          if (
            evArg?.type === 'Literal' &&
            typeof evArg.value === 'string' &&
            HOT_LAYOUT_EVENTS.has(evArg.value)
          ) {
            return evArg.value;
          }
          return null;
        }
        if (
          method &&
          (LOOP_ARRAY_METHODS.has(method) ||
            SYNC_TX_WRAPPER_METHODS.has(method))
        ) {
          cur = holder.parent;
          continue;
        }
      }
      return null;
    }

    cur = cur.parent;
  }
  return null;
};

const KERNEL_SESSION = 'packages/platejs/src/kernel/engine/model/session.ts';
const CORE_VERBS = 'packages/platejs/src/core/verbs.ts';

/** In the session of the kernel, the transaction that it defines `step` on. Each repair has to be in before the next rule reads. */
const isKernelTransaction = (context, receiver) => {
  const values = writtenValues(context, receiver).map(stripTsWrappers);
  return (
    relativeFilename(context) === KERNEL_SESSION &&
    values.length === 1 &&
    values[0].type === 'ObjectExpression' &&
    values[0].properties.some(
      (prop) => prop.method && staticKeyName(prop.key, prop.computed) === 'step'
    )
  );
};

/** Whether a name only ever holds `batchOf(tx)` of the kernel. */
const isBatchOf = (context, test, receiver) => {
  const values = writtenValues(context, test).map(stripTsWrappers);
  const [call] = values;
  if (
    values.length !== 1 ||
    call.type !== 'CallExpression' ||
    call.callee.type !== 'Identifier' ||
    call.arguments[0]?.type !== 'Identifier' ||
    resolvedVariable(context, call.arguments[0]) !==
      resolvedVariable(context, receiver)
  ) {
    return false;
  }
  const [binding] = resolvedVariable(context, call.callee)?.defs ?? [];
  return (
    binding?.type === 'ImportBinding' &&
    binding.node.imported?.name === 'batchOf' &&
    binding.parent.source.value.endsWith('/kernel/model/bulk')
  );
};

/** In `putAll` of the core, the `else` of a test for a batch. A wrapped transaction has none, so its steps go one at a time. */
const isPutAllFallback = (context, node, receiver) => {
  if (relativeFilename(context) !== CORE_VERBS) return false;
  let isFallback = false;
  for (let child = node; child.parent; child = child.parent) {
    const { parent } = child;
    isFallback ||=
      parent.type === 'IfStatement' &&
      parent.alternate === child &&
      parent.test.type === 'Identifier' &&
      isBatchOf(context, parent.test, receiver);
    if (isFunctionValue(parent)) {
      return isFallback && parent.id?.name === 'putAll';
    }
  }
  return false;
};

export const noStepInLoop = {
  create(context) {
    return {
      CallExpression(node) {
        if (node.arguments.length !== 1) return;
        const callee = stripTsWrappers(node.callee);
        if (
          callee?.type !== 'MemberExpression' ||
          staticKeyName(callee.property, callee.computed) !== 'step'
        ) {
          return;
        }
        const receiver = receiverNameOf(callee.object);
        if (!receiver || !TX_RECEIVER_RE.test(receiver)) return;
        const loop = enclosingLoopKind(node);
        if (!loop) return;
        const tx = stripTsWrappers(callee.object);
        if (
          tx.type === 'Identifier' &&
          (isKernelTransaction(context, tx) ||
            isPutAllFallback(context, node, tx))
        ) {
          return;
        }
        context.report({
          data: { call: `${receiver}.step(...)`, loop },
          messageId: 'stepInLoop',
          node,
        });
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow calling `tx.step(...)` inside loops where bulk verbs or hoisting steps out of loops should be used.',
    },
    messages: {
      stepInLoop:
        '`{{call}}` inside a loop ({{loop}}) creates N snapshots and N inverses (baselined in this file: {{baselined}}). Prefer bulk verbs (`setMark`, `GridPlan.apply`, `putAll` inside platejs) or hoisting steps out of loops.',
    },
    type: 'problem',
  },
};

export const noForcedLayoutRead = {
  create(context) {
    const reads = [];
    const measurePhases = new Map();
    const recordPhase = (argNode, phase, callNode) => {
      const expr = stripTsWrappers(argNode);
      if (!expr) return;
      const direct = unwrapCallbackExpr(expr);
      const target =
        direct ??
        (expr.type === 'Identifier'
          ? resolveLocalFn(expr.name, callNode)
          : null);
      if (target && (phase === 'write' || !measurePhases.has(target))) {
        measurePhases.set(target, phase);
      }
    };

    return {
      CallExpression(node) {
        if (isRequestMeasureCall(node)) {
          const first = stripTsWrappers(node.arguments[0]);
          if (first?.type === 'ObjectExpression') {
            for (const prop of first.properties) {
              if (prop.type !== 'Property') continue;
              const key = staticKeyName(prop.key, prop.computed);
              if (key === 'read' || key === 'write') {
                recordPhase(prop.value, key, node);
              }
            }
          } else {
            recordPhase(node.arguments[0], 'read', node);
            recordPhase(node.arguments[1], 'write', node);
          }
          return;
        }
        const callee = stripTsWrappers(node.callee);
        if (
          callee?.type === 'Identifier' &&
          callee.name === 'getComputedStyle'
        ) {
          reads.push({ label: 'getComputedStyle()', node });
          return;
        }
        if (callee?.type === 'MemberExpression') {
          const prop = memberName(callee);
          if (prop === 'getBoundingClientRect' || prop === 'getComputedStyle') {
            reads.push({ label: `${prop}()`, node });
          }
        }
      },

      MemberExpression(node) {
        const prop = memberName(node);
        if (!prop || !LAYOUT_READ_PROPS.has(prop)) return;
        reads.push({ label: `.${prop}`, node });
      },

      'Program:exit'() {
        for (const { label, node } of reads) {
          const hook = enclosingHotLayoutHook(node, measurePhases);
          if (!hook) continue;
          context.report({
            data: { hook, read: label },
            messageId: 'forcedLayoutRead',
            node,
          });
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow forced synchronous layout reads (`getBoundingClientRect`, `offsetTop`, `offsetHeight`, `offsetWidth`, `getComputedStyle`) inside hot write/scroll/hover callbacks.',
    },
    messages: {
      forcedLayoutRead:
        'Forced layout read `{{read}}` inside hot callback `{{hook}}` causes layout thrashing (baselined in this file: {{baselined}}). Move geometry reads into a `measure*` helper or `requestMeasure(...)` read phase.',
    },
    type: 'problem',
  },
};
