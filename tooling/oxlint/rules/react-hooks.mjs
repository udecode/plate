import {
  callHookName,
  extractListenerOptions,
  isFunction,
  memberName,
  stripTsWrappers,
  walkSameFunctionScope,
  writtenValues,
} from './shared.mjs';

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

export const noInlineHydrationFlag = {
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

  if (node.type === 'CallExpression' && node.callee?.type === 'Identifier') {
    if (node.callee.name === 'valueGet') {
      return { kind: 'value', node };
    }
    if (
      node.callee.name === 'authoredChanges' ||
      node.callee.name === 'authoredChange'
    ) {
      return { kind: 'authored', node };
    }
  }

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

export const noUnscopedHeavySelector = {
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

export const noCloneOnValueChange = {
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

const EFFECT_HOOKS = new Set(['useEffect', 'useLayoutEffect']);

const STATE_HOOKS = new Set(['useReducer', 'useState']);

export const noUnreasonedStateSync = {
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

export const noHooklessUseFunction = {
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

export const effectListenerCleanupMismatch = {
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
