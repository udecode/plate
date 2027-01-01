import {
  isFunction,
  memberName,
  staticKeyName,
  stripTsWrappers,
  writtenValues,
} from '../shared.mjs';

export const PLATE_FULL_SCAN_EXPORTS = ['valueOf', 'allBlocks'];
export const PLATE_VISIT_BLOCKS_EXPORT = 'visitBlocks';
export const PLATE_SPAN_EXPORT = 'span';
export const PLATE_HOT_FACET_EXPORTS = [
  'correctionFacet',
  'invariantFacet',
  'lifecycleFacet',
  'decorationFacet',
  'keyFacet',
  'inputFacet',
];
export const PLATE_AUTHORED_EXPORTS = ['authoredChanges', 'authoredChange'];

const PLATE_FULL_SCAN_SET = new Set(PLATE_FULL_SCAN_EXPORTS);
const PLATE_HOT_FACET_SET = new Set(PLATE_HOT_FACET_EXPORTS);

const HOT_CALLBACK_NAMES = new Set([
  'admit',
  'after',
  'allowWrite',
  'before',
  'beforeInput',
  'check',
  'decorate',
  'handler',
  'onCommit',
  'spec',
]);

/** What a decoration source runs once for each editor or view. Its other callbacks run at every draw. */
const COLD_DECORATION_LANES = new Set(['observe', 'ranges']);

const SYNC_ITERATION_METHODS = new Set([
  'every',
  'filter',
  'find',
  'findIndex',
  'flatMap',
  'forEach',
  'map',
  'read',
  'reduce',
  'reduceRight',
  'some',
  'sort',
  'transaction',
  'update',
]);

const HOT_SUBSCRIBE_RECEIVER_RE =
  /^(?:ed|editor|session|view)$|(?:Editor|Session|View)$/u;

const NON_DOC_TO_JSON_RECEIVER_RE =
  /^(?:bounds|box|date|dayjs|moment|range|rect|selection|time|url)$|(?:Bounds|Box|Date|Range|Rect|Selection|Time|Url)$/u;

const NON_HOT_NESTED_PROP_RE = /^(?:copy|download|export|on[A-Z]|save)/u;

const RELATIVE_PLATE_IMPORT_RE =
  /(?:^|\/)(?:authored|core|facet|facets|read|react|selectors|subpaths\/root)(?:\/index)?(?:\.[cm]?[jt]sx?)?$/u;

const isPlateModuleSpecifier = (specifier, filename) => {
  if (typeof specifier !== 'string') return false;
  if (specifier === 'platejs' || specifier.startsWith('platejs/')) return true;
  if (!specifier.startsWith('.')) return false;
  const normalizedFile =
    typeof filename === 'string' ? filename.replaceAll('\\', '/') : '';
  if (normalizedFile.includes('packages/platejs/src/')) return true;
  return RELATIVE_PLATE_IMPORT_RE.test(specifier);
};

const collectDeclaredNames = (pattern, target) => {
  if (!pattern || typeof pattern !== 'object') return;
  if (pattern.type === 'Identifier') {
    target.add(pattern.name);
    return;
  }
  if (pattern.type === 'AssignmentPattern') {
    collectDeclaredNames(pattern.left, target);
    return;
  }
  if (pattern.type === 'RestElement') {
    collectDeclaredNames(pattern.argument, target);
    return;
  }
  if (pattern.type === 'ArrayPattern') {
    for (const el of pattern.elements ?? []) collectDeclaredNames(el, target);
    return;
  }
  if (pattern.type === 'ObjectPattern') {
    for (const prop of pattern.properties ?? []) {
      collectDeclaredNames(
        prop.type === 'RestElement' ? prop.argument : prop.value,
        target
      );
    }
  }
};

export const collectPlateImports = (programNode, filename) => {
  const localToImported = new Map();
  const namespaces = new Set();
  const nonPlateLocals = new Set();
  let hasImports = false;

  for (const stmt of programNode?.body ?? []) {
    if (stmt.type === 'ImportDeclaration') {
      if (stmt.importKind === 'type') continue;
      hasImports = true;
      const isPlate = isPlateModuleSpecifier(stmt.source?.value, filename);
      for (const spec of stmt.specifiers ?? []) {
        if (spec.importKind === 'type') continue;
        if (spec.type === 'ImportNamespaceSpecifier') {
          if (isPlate) namespaces.add(spec.local.name);
          else nonPlateLocals.add(spec.local.name);
        } else if (spec.type === 'ImportSpecifier') {
          const imported =
            spec.imported?.type === 'Identifier'
              ? spec.imported.name
              : String(spec.imported?.value ?? '');
          if (isPlate) localToImported.set(spec.local.name, imported);
          else nonPlateLocals.add(spec.local.name);
        } else if (spec.type === 'ImportDefaultSpecifier' && !isPlate) {
          nonPlateLocals.add(spec.local.name);
        }
      }
      continue;
    }

    const decl =
      stmt.type === 'ExportNamedDeclaration' && stmt.declaration
        ? stmt.declaration
        : stmt;
    if (
      (decl.type === 'FunctionDeclaration' ||
        decl.type === 'ClassDeclaration') &&
      decl.id?.type === 'Identifier'
    ) {
      nonPlateLocals.add(decl.id.name);
    } else if (decl.type === 'VariableDeclaration') {
      for (const declarator of decl.declarations ?? []) {
        collectDeclaredNames(declarator.id, nonPlateLocals);
      }
    }
  }

  return { hasImports, localToImported, namespaces, nonPlateLocals };
};

export const resolvePlateSymbol = (
  expr,
  imports,
  allowedNames,
  { allowUnimportedWhenNoImports = true, allowUnshadowedCanonical = false } = {}
) => {
  const target = stripTsWrappers(expr);
  if (!target) return null;

  if (target.type === 'Identifier') {
    const imported = imports.localToImported.get(target.name);
    if (imported && allowedNames.has(imported)) return imported;
    if (
      allowedNames.has(target.name) &&
      !imports.nonPlateLocals.has(target.name) &&
      (allowUnshadowedCanonical ||
        (allowUnimportedWhenNoImports && !imports.hasImports))
    ) {
      return target.name;
    }
    return null;
  }

  if (target.type === 'MemberExpression') {
    const obj = stripTsWrappers(target.object);
    const prop = memberName(target);
    if (
      obj?.type === 'Identifier' &&
      imports.namespaces.has(obj.name) &&
      prop &&
      allowedNames.has(prop)
    ) {
      return prop;
    }
  }

  return null;
};

const receiverNameOf = (expr) => {
  const node = stripTsWrappers(expr);
  if (!node) return null;
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'MemberExpression') return memberName(node);
  if (node.type === 'CallExpression') return receiverNameOf(node.callee);
  return null;
};

const isConstantEnd = (arg) => {
  const node = stripTsWrappers(arg);
  return node?.type === 'Literal' && typeof node.value === 'number';
};

const isFullSpanArg = (arg, imports) => {
  const node = stripTsWrappers(arg);
  if (node?.type !== 'CallExpression') return false;
  const spanName = resolvePlateSymbol(
    node.callee,
    imports,
    new Set([PLATE_SPAN_EXPORT]),
    { allowUnshadowedCanonical: true }
  );
  const startArg = stripTsWrappers(node.arguments[0]);
  const endArg = node.arguments[1];
  return Boolean(
    spanName &&
    startArg?.type === 'Literal' &&
    startArg.value === 0 &&
    endArg &&
    !isConstantEnd(endArg)
  );
};

const isUnboundedVisitWithin = (arg, imports) => {
  const node = stripTsWrappers(arg);
  if (!node) return true;
  if (node.type === 'Identifier' && node.name === 'undefined') return true;
  if (node.type === 'UnaryExpression' && node.operator === 'void') return true;
  if (node.type === 'Literal') {
    return node.value === null || typeof node.value === 'string';
  }
  if (node.type === 'TemplateLiteral') return true;
  return isFullSpanArg(node, imports);
};

export const matchFullScanCall = (node, imports) => {
  if (node?.type !== 'CallExpression') return null;

  const fullScanFn = resolvePlateSymbol(
    node.callee,
    imports,
    PLATE_FULL_SCAN_SET
  );
  if (fullScanFn) {
    return { kind: fullScanFn, label: `${fullScanFn}()`, node };
  }

  const visitFn = resolvePlateSymbol(
    node.callee,
    imports,
    new Set([PLATE_VISIT_BLOCKS_EXPORT])
  );
  if (
    visitFn &&
    node.arguments.length >= 2 &&
    isUnboundedVisitWithin(node.arguments[1], imports)
  ) {
    return { kind: 'visitBlocks', label: 'visitBlocks()', node };
  }

  const callee = stripTsWrappers(node.callee);
  if (callee?.type === 'MemberExpression') {
    const prop = memberName(callee);
    if (prop === 'toJSON') {
      const receiver = receiverNameOf(callee.object);
      if (receiver && NON_DOC_TO_JSON_RECEIVER_RE.test(receiver)) {
        return null;
      }
      return { kind: 'toJSON', label: '.toJSON()', node };
    }

    if (
      prop === 'nodes' &&
      node.arguments.length >= 1 &&
      isFullSpanArg(node.arguments[0], imports)
    ) {
      return {
        kind: 'docNodesFullSpan',
        label: 'doc.nodes(span(0, ...))',
        node,
      };
    }
  }

  return null;
};

const hasDocumentScope = (objNode) => {
  if (objNode?.type !== 'ObjectExpression') return false;
  return objNode.properties.some((prop) => {
    if (prop.type !== 'Property') return false;
    if (staticKeyName(prop.key, prop.computed) !== 'scope') return false;
    const val = stripTsWrappers(prop.value);
    return val?.type === 'Literal' && val.value === 'document';
  });
};

const isSyncCallbackCall = (callNode) => {
  const callee = stripTsWrappers(callNode?.callee);
  if (!callee) return false;
  if (isFunction(callee)) return true;
  if (callee.type === 'MemberExpression') {
    const prop = memberName(callee);
    return typeof prop === 'string' && SYNC_ITERATION_METHODS.has(prop);
  }
  return false;
};

const walkHotBody = (node, visit, visited = new Set()) => {
  if (!node || typeof node !== 'object' || typeof node.type !== 'string') {
    return;
  }
  if (visited.has(node)) return;
  visited.add(node);

  visit(node);

  if (node.type === 'JSXAttribute') {
    const attrName = node.name?.type === 'JSXIdentifier' ? node.name.name : '';
    if (NON_HOT_NESTED_PROP_RE.test(attrName)) return;
  }

  if (node.type === 'Property') {
    const keyName = staticKeyName(node.key, node.computed);
    if (
      typeof keyName === 'string' &&
      NON_HOT_NESTED_PROP_RE.test(keyName) &&
      isFunction(stripTsWrappers(node.value))
    ) {
      return;
    }
  }

  const allowCallbackArgs =
    node.type === 'CallExpression' && isSyncCallbackCall(node);

  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent' || key === 'loc' || key === 'range') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (
          !item ||
          typeof item !== 'object' ||
          typeof item.type !== 'string'
        ) {
          continue;
        }
        if (isFunction(item)) {
          if (allowCallbackArgs && key === 'arguments') {
            walkHotBody(item.body, visit, visited);
          }
          continue;
        }
        if (item.type === 'FunctionDeclaration') continue;
        walkHotBody(item, visit, visited);
      }
    } else if (
      value &&
      typeof value === 'object' &&
      typeof value.type === 'string'
    ) {
      if (isFunction(value)) {
        if (key === 'callee' && node.type === 'CallExpression') {
          walkHotBody(value.body, visit, visited);
        }
        continue;
      }
      if (value.type === 'FunctionDeclaration') continue;
      walkHotBody(value, visit, visited);
    }
  }
};

export const noHotPathFullScan = {
  create(context) {
    let imports = {
      hasImports: false,
      localToImported: new Map(),
      namespaces: new Set(),
      nonPlateLocals: new Set(),
    };
    const reported = new Set();

    const checkHotFn = (fnNode, hookLabel) => {
      if (!fnNode?.body) return;
      walkHotBody(fnNode.body, (child) => {
        const hit = matchFullScanCall(child, imports);
        if (!hit || reported.has(hit.node)) return;
        reported.add(hit.node);
        context.report({
          data: { call: hit.label, hook: hookLabel },
          messageId: 'hotPathFullScan',
          node: hit.node,
        });
      });
    };

    const checkRuleObject = (objNode, hookLabel, cold) => {
      if (objNode?.type !== 'ObjectExpression') return;
      if (hasDocumentScope(objNode)) return;
      for (const prop of objNode.properties) {
        if (prop.type !== 'Property') continue;
        const val = stripTsWrappers(prop.value);
        if (!isFunction(val)) continue;
        const name = staticKeyName(prop.key, prop.computed);
        if (
          typeof name === 'string' &&
          (cold?.has(name) || NON_HOT_NESTED_PROP_RE.test(name))
        ) {
          continue;
        }
        checkHotFn(val, name ? `${hookLabel}.${name}` : hookLabel);
      }
    };

    return {
      Program(node) {
        imports = collectPlateImports(node, context.filename);
      },

      Property(node) {
        const keyName = staticKeyName(node.key, node.computed);
        if (!keyName || !HOT_CALLBACK_NAMES.has(keyName)) return;
        if (hasDocumentScope(node.parent)) return;
        const fn = stripTsWrappers(node.value);
        if (!isFunction(fn)) return;
        checkHotFn(fn, keyName);
      },

      CallExpression(node) {
        const callee = stripTsWrappers(node.callee);

        if (
          callee?.type === 'MemberExpression' &&
          memberName(callee) === 'subscribe'
        ) {
          const receiver = receiverNameOf(callee.object);
          if (receiver && HOT_SUBSCRIBE_RECEIVER_RE.test(receiver)) {
            const cb = stripTsWrappers(node.arguments[0]);
            if (isFunction(cb)) checkHotFn(cb, `${receiver}.subscribe`);
          }
          return;
        }

        const selectorHook = resolvePlateSymbol(
          callee,
          imports,
          new Set(['useEditorSelector']),
          { allowUnshadowedCanonical: true }
        );
        if (selectorHook) {
          const [arg0, arg1] = node.arguments;
          const fn0 = stripTsWrappers(arg0);
          const fn1 = stripTsWrappers(arg1);
          const selectorFn = isFunction(fn0)
            ? fn0
            : isFunction(fn1)
              ? fn1
              : null;
          if (selectorFn) checkHotFn(selectorFn, 'useEditorSelector');
          return;
        }

        const provideFn = resolvePlateSymbol(
          callee,
          imports,
          new Set(['decoration', 'provide']),
          { allowUnshadowedCanonical: true }
        );
        if (!provideFn) return;

        const isDecoration = provideFn === 'decoration';
        const facetName = isDecoration
          ? 'decorationFacet'
          : resolvePlateSymbol(
              node.arguments[0],
              imports,
              PLATE_HOT_FACET_SET,
              { allowUnshadowedCanonical: true }
            );
        if (!facetName) return;

        const specArg = stripTsWrappers(node.arguments[isDecoration ? 0 : 1]);
        if (!specArg) return;

        const label = isDecoration ? provideFn : `provide(${facetName})`;
        const cold =
          facetName === 'decorationFacet' ? COLD_DECORATION_LANES : undefined;
        if (isFunction(specArg)) {
          checkHotFn(specArg, label);
        } else if (specArg.type === 'ObjectExpression') {
          checkRuleObject(specArg, label, cold);
        } else if (specArg.type === 'Identifier') {
          const values = writtenValues(context, specArg);
          for (const raw of values) {
            const val = stripTsWrappers(raw);
            if (!val) continue;
            if (isFunction(val) || val.type === 'FunctionDeclaration') {
              checkHotFn(val, label);
            } else if (val.type === 'ObjectExpression') {
              checkRuleObject(val, label, cold);
            }
          }
        }
      },
    };
  },
  meta: {
    docs: {
      description:
        'Disallow O(N) full-document scans (`valueOf`, `allBlocks`, `.toJSON()`, `doc.nodes(span(0, ...))`) inside hot editor callbacks.',
    },
    messages: {
      hotPathFullScan:
        'Full-document scan `{{call}}` inside hot callback `{{hook}}` is O(N) per keystroke/commit (baselined in this file: {{baselined}}). Read the dirty/touched range or targeted node key instead, or mark an explicit rule with `scope: "document"`.',
    },
    type: 'problem',
  },
};
