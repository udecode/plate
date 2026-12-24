import { parse } from '@babel/parser';

import { lineIdentity } from './finding-baseline.mjs';

export const RENDER_STATE_READ = 'render-state-read';
export const registryRoot = 'apps/www/src/registry/';
export const copiedUiRoot = 'apps/www/src/registry/components/editor/';
export const registryHooksRoot = 'apps/www/src/registry/hooks/';

const functionTypes = new Set([
  'ArrowFunctionExpression',
  'ClassMethod',
  'FunctionDeclaration',
  'FunctionExpression',
  'ObjectMethod',
]);
const callTypes = new Set(['CallExpression', 'OptionalCallExpression']);
const memberTypes = new Set(['MemberExpression', 'OptionalMemberExpression']);
const skippedKeys = new Set(['comments', 'errors', 'extra', 'loc', 'tokens']);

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
const isStaticRenderer = (file) => file.endsWith('-static.tsx');

export const parseReactSource = (source, file) =>
  parse(source, {
    errorRecovery: false,
    plugins: ['decorators-legacy', 'importAttributes', 'jsx', 'typescript'],
    sourceFilename: file,
    sourceType: 'unambiguous',
  });

export const getMemberName = (node) => {
  if (
    node?.type !== 'MemberExpression' &&
    node?.type !== 'OptionalMemberExpression'
  ) {
    return undefined;
  }
  if (!node.computed && node.property.type === 'Identifier') {
    return node.property.name;
  }
  if (node.computed && node.property.type === 'StringLiteral') {
    return node.property.value;
  }

  return undefined;
};

export const unwrapExpression = (node) => {
  let current = node;

  while (
    current &&
    [
      'TSAsExpression',
      'TSInstantiationExpression',
      'TSNonNullExpression',
      'TSSatisfiesExpression',
      'TypeCastExpression',
    ].includes(current.type)
  ) {
    current = current.expression;
  }

  return current;
};

export const walk = (node, visit) => {
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'string') visit(node);

  for (const [key, value] of Object.entries(node)) {
    if (skippedKeys.has(key)) continue;
    if (Array.isArray(value)) {
      for (const child of value) walk(child, visit);
    } else {
      walk(value, visit);
    }
  }
};

export const createIssue = (file, node, reason) => ({
  column: node?.loc?.start.column === undefined ? 1 : node.loc.start.column + 1,
  file,
  line: node?.loc?.start.line ?? 1,
  reason,
});

export const collectNoMemoLineRanges = (source, file) => {
  if (!source.includes('use no memo') && !source.includes('use no forget')) {
    return [];
  }
  const ast = parseReactSource(source, file);
  const ranges = [];
  if (
    ast.program?.directives?.some(
      (d) =>
        d.value?.value === 'use no memo' || d.value?.value === 'use no forget'
    )
  ) {
    return [[1, Number.POSITIVE_INFINITY]];
  }
  walk(ast, (node) => {
    const directives = node.body?.directives;
    if (
      Array.isArray(directives) &&
      directives.some(
        (d) =>
          d.value?.value === 'use no memo' || d.value?.value === 'use no forget'
      ) &&
      node.loc
    ) {
      ranges.push([node.loc.start.line, node.loc.end.line]);
    }
  });
  return ranges;
};

const chainOf = (expression) => {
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

const createHandleExpander = (ast) => {
  const chains = new Map();
  const declarations = [];
  const expand = (names) => [
    ...(chains.get(names[0]) ?? names.slice(0, 1)),
    ...names.slice(1),
  ];

  walk(ast, (node) => {
    if (
      node.type === 'VariableDeclarator' &&
      node.init &&
      !functionTypes.has(unwrapExpression(node.init).type)
    ) {
      declarations.push(node);
    }
  });

  let changed = true;
  while (changed) {
    changed = false;
    for (const { id, init } of declarations) {
      const { called, names } = chainOf(init);
      const call = unwrapExpression(init);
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

const isStateRead = (call, expand) => {
  const chain = chainOf(call.callee);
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

const visitRender = (node, onCall) => {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) visitRender(child, onCall);
    return;
  }
  if (typeof node.type !== 'string' || functionTypes.has(node.type)) return;
  if (callTypes.has(node.type)) {
    onCall(node);
    if (renderCallbackCalls.has(chainOf(node.callee).names.at(-1))) {
      for (const callback of node.arguments) {
        if (functionTypes.has(callback.type)) {
          visitRender(callback.body, onCall);
        }
      }
    }
  }
  for (const [key, value] of Object.entries(node)) {
    if (!skippedKeys.has(key)) visitRender(value, onCall);
  }
};

const topLevelFunctions = (ast) =>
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
      const init = unwrapExpression(declarator.init);

      return declarator.id.type === 'Identifier' &&
        functionTypes.has(init?.type)
        ? [[declarator.id.name, init]]
        : [];
    });
  });

const auditRenderStateReads = (ast, source, file) => {
  if (isStaticRenderer(file)) return [];

  const expand = createHandleExpander(ast);
  const functions = topLevelFunctions(ast);
  const readingHelpers = new Map();
  const readOf = (call) => {
    if (isStateRead(call, expand)) return call;
    const callee = unwrapExpression(call.callee);

    return callee.type === 'Identifier'
      ? readingHelpers.get(callee.name)
      : undefined;
  };

  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, fn] of functions) {
      if (isRenderFunctionName(name) || readingHelpers.has(name)) continue;
      visitRender(fn.body, (call) => {
        const read = readOf(call);
        if (read && !readingHelpers.has(name)) {
          readingHelpers.set(name, read);
          changed = true;
        }
      });
    }
  }

  const issues = [];
  for (const [name, fn] of functions) {
    if (!isRenderFunctionName(name)) continue;
    visitRender(fn.body, (call) => {
      const read = readOf(call);
      if (!read) return;

      const text = source.slice(read.start, read.end).replace(/\s+/g, ' ');
      const shown = text.length > 80 ? `${text.slice(0, 77)}...` : text;
      const via =
        read === call
          ? ''
          : ` through ${source.slice(call.callee.start, call.callee.end)}()`;

      issues.push({
        ...createIssue(
          file,
          call,
          `${name} calls ${shown}${via} while rendering, and the React Compiler caches that read of editor or plugin state on its receiver and arguments; subscribe with useEditorSelector or usePluginStore, read it in a handler or effect, or take a mount-time snapshot with useState(() => ...)`
        ),
        identity: lineIdentity(source, call.loc.start.line),
        rule: RENDER_STATE_READ,
      });
    });
  }

  return issues;
};

export function auditRegistryReactSource(source, file = 'fixture.tsx') {
  if (!file.startsWith(registryRoot)) return [];

  const ast = parseReactSource(source, file);
  const namespaces = new Set();
  const memoBindings = new Set();
  const variableDeclarations = [];

  walk(ast, (node) => {
    if (node.type === 'ImportDeclaration' && node.source.value === 'react') {
      for (const specifier of node.specifiers) {
        if (
          specifier.type === 'ImportDefaultSpecifier' ||
          specifier.type === 'ImportNamespaceSpecifier'
        ) {
          namespaces.add(specifier.local.name);
        }
        if (
          specifier.type === 'ImportSpecifier' &&
          (specifier.imported.name ?? specifier.imported.value) === 'memo'
        ) {
          memoBindings.add(specifier.local.name);
        }
      }
    }
    if (
      node.type === 'VariableDeclarator' &&
      node.id.type === 'Identifier' &&
      node.init
    ) {
      variableDeclarations.push(node);
    }
  });

  let changed = true;
  while (changed) {
    changed = false;
    for (const declaration of variableDeclarations) {
      const init = unwrapExpression(declaration.init);
      if (init?.type === 'Identifier' && namespaces.has(init.name)) {
        changed ||= !namespaces.has(declaration.id.name);
        namespaces.add(declaration.id.name);
      }
      if (
        (init?.type === 'Identifier' && memoBindings.has(init.name)) ||
        (init?.type === 'MemberExpression' &&
          getMemberName(init) === 'memo' &&
          unwrapExpression(init.object)?.type === 'Identifier' &&
          namespaces.has(unwrapExpression(init.object).name))
      ) {
        changed ||= !memoBindings.has(declaration.id.name);
        memoBindings.add(declaration.id.name);
      }
    }
  }

  const issues = [];
  walk(ast, (node) => {
    if (node.type === 'CallExpression') {
      const callee = unwrapExpression(node.callee);
      const isMemoBinding =
        callee?.type === 'Identifier' && memoBindings.has(callee.name);
      const object =
        callee?.type === 'MemberExpression'
          ? unwrapExpression(callee.object)
          : undefined;
      const isMemoMember =
        callee?.type === 'MemberExpression' &&
        getMemberName(callee) === 'memo' &&
        object?.type === 'Identifier' &&
        namespaces.has(object.name);

      if (isMemoBinding || isMemoMember) {
        issues.push(
          createIssue(
            file,
            node,
            'copied registry components rely on React Compiler and must not use manual memoization'
          )
        );
      }
    }

    if (
      node.type === 'AssignmentExpression' &&
      getMemberName(unwrapExpression(node.left)) === 'displayName'
    ) {
      issues.push(
        createIssue(
          file,
          node,
          'copied registry components must use named functions instead of displayName assignments'
        )
      );
    }
  });

  if (file.startsWith(copiedUiRoot)) {
    issues.push(...auditRenderStateReads(ast, source, file));
  }

  return issues;
}
