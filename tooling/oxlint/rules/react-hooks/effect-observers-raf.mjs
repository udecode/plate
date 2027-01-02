import {
  callHookName,
  isFunction,
  memberName,
  stripTsWrappers,
  walkSameFunctionScope,
} from '../shared.mjs';
import {
  collectEffectReturnBodies,
  EFFECT_CLEANUP_HOOKS,
  GLOBAL_HOST_NAMES,
  walkAstDeep,
} from './effect-helpers.mjs';

const DOM_OBSERVER_CTORS = new Set([
  'IntersectionObserver',
  'MutationObserver',
  'PerformanceObserver',
  'ResizeObserver',
]);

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

export const effectObserverNeedsDisconnect = {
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

export const effectRafLoopNeedsCancel = {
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
