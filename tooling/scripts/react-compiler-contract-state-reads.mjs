import { lineIdentity } from './finding-baseline.mjs';

export const RENDER_STATE_READ = 'render-state-read';

const callTypes = new Set(['CallExpression', 'OptionalCallExpression']);
const memberTypes = new Set(['MemberExpression', 'OptionalMemberExpression']);
const renderCallbackCalls = new Set([
  'every',
  'filter',
  'find',
  'findIndex',
  'flatMap',
  'forEach',
  'map',
  'reduce',
  'some',
  'toSorted',
  'useMemo',
]);
const handleCalls = new Set([
  'plugin',
  'useCreateEditor',
  'useEditor',
  'useEditorRef',
  'useOptionalEditor',
]);

const isRenderFunctionName = (name) =>
  /^[A-Z]/.test(name) || /^use[A-Z]/.test(name);

const isStoreHook = (name) => /^use\w*Store$/.test(name ?? '');
const isStaticRenderer = (file) =>
  file.endsWith('-static.tsx') || file.endsWith('-shell.tsx');

const chainOf = (expression, { getMemberName, unwrapExpression }) => {
  const called = [];
  const names = [];
  let current = unwrapExpression(expression);

  while (current) {
    if (memberTypes.has(current.type)) {
      names.unshift(getMemberName(current));
      current = unwrapExpression(current.object);
    } else if (callTypes.has(current.type)) {
      current = unwrapExpression(current.callee);
      called.push(
        current.type === 'Identifier' ? current.name : getMemberName(current)
      );
    } else {
      if (current.type === 'Identifier') names.unshift(current.name);
      break;
    }
  }

  return { called, names };
};

const createHandleExpander = (declarations, helpers) => {
  const chains = new Map();
  const expand = (names) => [
    ...(chains.get(names[0]) ?? names.slice(0, 1)),
    ...names.slice(1),
  ];

  let changed = true;
  while (changed) {
    changed = false;
    for (const { id, init } of declarations) {
      const { called, names } = chainOf(init, helpers);
      const call = helpers.unwrapExpression(init);
      const storeHandle =
        callTypes.has(call.type) &&
        call.arguments.length === 0 &&
        isStoreHook(called[0]);
      if (
        names.length === 0 ||
        !(storeHandle || called.every((name) => handleCalls.has(name)))
      ) {
        continue;
      }

      const base = expand(names);
      const bindings =
        id.type === 'Identifier'
          ? [[id.name, base]]
          : id.type === 'ObjectPattern'
            ? id.properties
                .filter(
                  (property) =>
                    property.type === 'ObjectProperty' &&
                    !property.computed &&
                    property.value.type === 'Identifier'
                )
                .map((property) => [
                  property.value.name,
                  [...base, property.key.name ?? property.key.value],
                ])
            : [];

      for (const [name, chain] of bindings) {
        if (!chains.has(name)) {
          chains.set(name, chain);
          changed = true;
        }
      }
    }
  }

  return expand;
};

const isStateRead = (call, expand, helpers) => {
  const chain = chainOf(call.callee, helpers);
  const names = expand(chain.names);
  const last = names.at(-1);
  const pluginIndex = names.indexOf('plugin');

  const opensPlugin = last === 'plugin';
  const usesAnotherCallResult = chain.called.some(
    (name) => !handleCalls.has(name) && !isStoreHook(name)
  );
  if (opensPlugin || usesAnotherCallResult) return false;

  return (
    names.includes('read') ||
    (pluginIndex !== -1 && names.includes('api', pluginIndex)) ||
    (isStoreHook(names[0]) && /^get[A-Z]/.test(last)) ||
    (['get', 'getSnapshot'].includes(last) &&
      names.length > 1 &&
      call.arguments.length === 0)
  );
};

const visitRender = (node, onCall, helpers) => {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) visitRender(child, onCall, helpers);
    return;
  }
  if (typeof node.type !== 'string' || helpers.functionTypes.has(node.type)) {
    return;
  }
  if (callTypes.has(node.type)) {
    onCall(node);
    if (renderCallbackCalls.has(chainOf(node.callee, helpers).names.at(-1))) {
      for (const callback of node.arguments) {
        if (helpers.functionTypes.has(callback.type)) {
          visitRender(callback.body, onCall, helpers);
        }
      }
    }
  }
  for (const key in node) {
    if (helpers.skippedKeys.has(key)) continue;
    const value = node[key];
    if (value && typeof value === 'object') visitRender(value, onCall, helpers);
  }
};

const topLevelFunctions = (ast, helpers) =>
  ast.program.body.flatMap((statement) => {
    const declaration =
      statement.type === 'ExportNamedDeclaration' ||
      statement.type === 'ExportDefaultDeclaration'
        ? statement.declaration
        : statement;

    if (declaration?.type === 'FunctionDeclaration' && declaration.id) {
      return [[declaration.id.name, declaration]];
    }
    if (declaration?.type !== 'VariableDeclaration') return [];

    return declaration.declarations.flatMap((declarator) => {
      const init = helpers.unwrapExpression(declarator.init);

      return declarator.id.type === 'Identifier' &&
        helpers.functionTypes.has(init?.type)
        ? [[declarator.id.name, init]]
        : [];
    });
  });

export const auditRenderStateReads = (
  ast,
  source,
  file,
  handleDeclarations,
  helpers
) => {
  if (isStaticRenderer(file)) return [];

  const expand = createHandleExpander(handleDeclarations, helpers);
  const functions = topLevelFunctions(ast, helpers);
  const readingHelpers = new Map();
  const readOf = (call) => {
    if (isStateRead(call, expand, helpers)) return call;
    const callee = helpers.unwrapExpression(call.callee);

    return callee.type === 'Identifier'
      ? readingHelpers.get(callee.name)
      : undefined;
  };

  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, fn] of functions) {
      if (isRenderFunctionName(name) || readingHelpers.has(name)) continue;
      visitRender(
        fn.body,
        (call) => {
          const read = readOf(call);
          if (read && !readingHelpers.has(name)) {
            readingHelpers.set(name, read);
            changed = true;
          }
        },
        helpers
      );
    }
  }

  const issues = [];
  for (const [name, fn] of functions) {
    if (!isRenderFunctionName(name)) continue;
    visitRender(
      fn.body,
      (call) => {
        const read = readOf(call);
        if (!read) return;

        const text = source.slice(read.start, read.end).replace(/\s+/g, ' ');
        const shown = text.length > 80 ? `${text.slice(0, 77)}...` : text;
        const via =
          read === call
            ? ''
            : ` through ${source.slice(call.callee.start, call.callee.end)}()`;

        issues.push({
          ...helpers.createIssue(
            file,
            call,
            `${name} calls ${shown}${via} while rendering, and the React Compiler caches that read of editor or plugin state on its receiver and arguments; subscribe with useEditorSelector or usePluginStore, read it in a handler or effect, or take a mount-time snapshot with useState(() => ...)`
          ),
          identity: lineIdentity(source, call.loc.start.line),
          rule: RENDER_STATE_READ,
        });
      },
      helpers
    );
  }

  return issues;
};
