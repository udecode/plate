import {
  callHookName,
  extractListenerOptions,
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
