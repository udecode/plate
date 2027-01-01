import {
  callHookName,
  isFunction,
  memberName,
  walkSameFunctionScope,
  writtenValues,
} from '../shared.mjs';
import {
  collectPlateImports,
  matchFullScanCall,
  PLATE_AUTHORED_EXPORTS,
  resolvePlateSymbol,
} from './hot-path-full-scan.mjs';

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

const AUTHORED_EXPORT_SET = new Set(PLATE_AUTHORED_EXPORTS);

const findHeavySelectorCall = (context, node, imports, visited = new Set()) => {
  if (!node || typeof node !== 'object' || typeof node.type !== 'string') {
    return null;
  }
  if (visited.has(node)) return null;
  visited.add(node);

  const fullScan = matchFullScanCall(context, node, imports);
  if (fullScan) {
    return { kind: 'value', node: fullScan.node };
  }

  if (node.type === 'CallExpression') {
    const authoredFn = resolvePlateSymbol(
      node.callee,
      imports,
      AUTHORED_EXPORT_SET,
      { allowUnshadowedCanonical: true }
    );
    if (authoredFn) {
      return { kind: 'authored', node };
    }
  }

  if (
    node.type === 'CallExpression' &&
    node.callee?.type === 'Identifier' &&
    node.callee.name === 'valueGet'
  ) {
    return { kind: 'value', node };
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
          const hit = findHeavySelectorCall(context, item, imports, visited);
          if (hit) return hit;
        }
      }
    } else if (
      value &&
      typeof value === 'object' &&
      typeof value.type === 'string' &&
      !isFunction(value)
    ) {
      const hit = findHeavySelectorCall(context, value, imports, visited);
      if (hit) return hit;
    }
  }

  return null;
};

export const noUnscopedHeavySelector = {
  create(context) {
    let imports = {
      hasImports: false,
      localToImported: new Map(),
      namespaces: new Set(),
      nonPlateLocals: new Set(),
    };

    return {
      Program(node) {
        imports = collectPlateImports(node, context.filename);
      },
      CallExpression(node) {
        const selectorHook = resolvePlateSymbol(
          node.callee,
          imports,
          new Set(['useEditorSelector']),
          { allowUnshadowedCanonical: true }
        );
        if (!selectorHook) {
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

        const hit = findHeavySelectorCall(context, selectorArg.body, imports);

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
        'Require an explicit `dependsOn` scope on `useEditorSelector` calls that read `valueOf()`, `allBlocks()`, `.toJSON()`, `doc.nodes(span(0, ...))`, `.can(...)`, or authored changes.',
    },
    messages: {
      unscopedAuthored:
        "Scope `useEditorSelector` reading authored changes with `{ dependsOn: 'authored' }` so plain typing and selection changes do not poll AuthoredPlugin on every commit.",
      unscopedCan:
        "Scope `useEditorSelector` calling `.can()` with `dependsOn` (such as `['structure', 'properties', 'readOnly', 'authored']`) so plain text typing does not run dry-run transactions on every keystroke.",
      unscopedValue:
        "Scope `useEditorSelector` reading whole-document state (`valueOf()`, `allBlocks()`, `.toJSON()`, or `doc.nodes(span(0, ...))`) with `{ dependsOn: 'document' }` (or a narrower recordSet/nodeKey dependency) so selection, focus, and composition events do not re-read the whole document.",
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
