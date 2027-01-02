import {
  callHookName,
  extractListenerOptions,
  isFunction,
  isFunctionValue,
  memberName,
  resolvedVariable,
  stripTsWrappers,
  walkSameFunctionScope,
} from '../shared.mjs';

const TIMER_METHODS = new Set([
  'clearInterval',
  'clearTimeout',
  'setInterval',
  'setTimeout',
]);

const REALM_GLOBALS = new Set(['globalThis', 'self', 'window']);

export const noDOMWindowTimer = {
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

const BASE_UI_DATA_VARIANT =
  /(?:^|[\s:])data-(checked|closed|ending-style|indeterminate|open|popup-open|pressed|starting-style|unchecked)(?=[:/])/;

export const radixStateVariant = {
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

export const noRawResizeObserver = {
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

export const jsHoistIntl = {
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

export const clientPassiveEventListeners = {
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
