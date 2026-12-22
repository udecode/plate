#!/usr/bin/env node
/**
 * Deterministic, origin- and scope-aware ts-morph AST codemod for Plate AX-First Wave W4:
 * Rewrites NodeApi / ElementApi / TextApi / PathApi / PointApi / RangeApi / SelectionApi
 * member accesses, namespace accesses, and `typeof Api.member` queries to flat
 * tree-shakeable helpers from `core/tree.ts` and `core/tree-selection.ts`
 * (re-exported by `platejs` and `core`).
 *
 * Usage:
 *   node tooling/scripts/codemods/ax-w4-tree-helpers.mjs --check [--root=<dir>] [paths...]
 *   node tooling/scripts/codemods/ax-w4-tree-helpers.mjs --write [--root=<dir>] [paths...]
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '../../..');

function loadTsMorph(cwd = REPO_ROOT) {
  const candidates = [
    join(cwd, 'package.json'),
    join(cwd, 'apps/www/package.json'),
    join(REPO_ROOT, 'apps/www/package.json'),
    import.meta.url,
  ];
  for (const candidate of candidates) {
    try {
      const req = createRequire(candidate);
      return req('ts-morph');
    } catch {
      // try next candidate
    }
  }
  throw new Error(
    'Unable to resolve ts-morph. Ensure workspace dependencies are installed.'
  );
}

const tsMorph = loadTsMorph();
const { Node, Project, QuoteKind, ScriptKind } = tsMorph;

export const TREE_HELPER_NAMES = new Set([
  'elementMatches',
  'isElementList',
  'isElementNode',
  'isElementType',
  'isNode',
  'isNodeList',
  'isPoint',
  'isRange',
  'isTextList',
  'isTextNode',
  'nodeAncestor',
  'nodeAncestors',
  'nodeAt',
  'nodeChild',
  'nodeChildren',
  'nodeCommon',
  'nodeDescendant',
  'nodeDescendants',
  'nodeElements',
  'nodeExtractProps',
  'nodeFindTextRanges',
  'nodeFirst',
  'nodeFragment',
  'nodeHas',
  'nodeLast',
  'nodeLeaf',
  'nodeLevels',
  'nodeMatches',
  'nodeNodes',
  'nodeParent',
  'nodeText',
  'nodeTexts',
  'pathAncestors',
  'pathCommon',
  'pathCompare',
  'pathEndsAfter',
  'pathEndsAt',
  'pathEndsBefore',
  'pathEquals',
  'pathHasPrevious',
  'pathIsAfter',
  'pathIsAncestor',
  'pathIsBefore',
  'pathIsChild',
  'pathIsCommon',
  'pathIsDescendant',
  'pathIsParent',
  'pathIsPath',
  'pathIsSibling',
  'pathLevels',
  'pathNext',
  'pathParent',
  'pathPrevious',
  'pathRelative',
  'pointCompare',
  'pointEquals',
  'pointIsAfter',
  'pointIsBefore',
  'rangeEdges',
  'rangeEnd',
  'rangeEquals',
  'rangeIncludes',
  'rangeIntersection',
  'rangeIsBackward',
  'rangeIsCollapsed',
  'rangeIsExpanded',
  'rangeIsForward',
  'rangePoints',
  'rangeStart',
  'rangeSurrounds',
  'textEquals',
  'textMatches',
]);

export const SELECTION_HELPER_NAMES = new Set([
  'isGridSelection',
  'isMultiRangeSelection',
  'isNodeSelection',
  'isRangeSelection',
  'isRecordSelection',
  'isSelection',
  'isSelectionCollapsed',
  'isTextSelection',
  'selectionEquals',
  'selectionGrid',
  'selectionNodes',
  'selectionRoot',
  'selectionText',
]);

/**
 * Complete 1-to-1 mapping from legacy `*Api.<member>` to flat helper target.
 * `nonNull: true` indicates `NodeApi.get(root, path)` -> `nodeAt(root, path)!` in TS/TSX
 * (emitting a throw-semantics notice warning so callers can switch to `nodeDescendant` if needed).
 */
export const TREE_API_MAP = Object.freeze({
  ElementApi: Object.freeze({
    isElement: { fn: 'isElementNode' },
    isElementList: { fn: 'isElementList' },
    isElementType: { fn: 'isElementType' },
    matches: { fn: 'elementMatches' },
  }),
  NodeApi: Object.freeze({
    ancestor: { fn: 'nodeAncestor' },
    ancestors: { fn: 'nodeAncestors' },
    child: { fn: 'nodeChild' },
    children: { fn: 'nodeChildren' },
    common: { fn: 'nodeCommon' },
    descendant: { fn: 'nodeDescendant' },
    descendants: { fn: 'nodeDescendants' },
    elements: { fn: 'nodeElements' },
    extractProps: { fn: 'nodeExtractProps' },
    findTextRanges: { fn: 'nodeFindTextRanges' },
    first: { fn: 'nodeFirst' },
    fragment: { fn: 'nodeFragment' },
    get: { fn: 'nodeAt', nonNull: true, warnThrowChange: true },
    getIf: { fn: 'nodeAt' },
    has: { fn: 'nodeHas' },
    isDescendant: { fn: 'isNode' },
    isElement: { fn: 'isElementNode' },
    isNode: { fn: 'isNode' },
    isNodeList: { fn: 'isNodeList' },
    isText: { fn: 'isTextNode' },
    last: { fn: 'nodeLast' },
    leaf: { fn: 'nodeLeaf' },
    levels: { fn: 'nodeLevels' },
    matches: { fn: 'nodeMatches' },
    nodes: { fn: 'nodeNodes' },
    parent: { fn: 'nodeParent' },
    string: { fn: 'nodeText' },
    texts: { fn: 'nodeTexts' },
  }),
  PathApi: Object.freeze({
    ancestors: { fn: 'pathAncestors' },
    common: { fn: 'pathCommon' },
    compare: { fn: 'pathCompare' },
    endsAfter: { fn: 'pathEndsAfter' },
    endsAt: { fn: 'pathEndsAt' },
    endsBefore: { fn: 'pathEndsBefore' },
    equals: { fn: 'pathEquals' },
    hasPrevious: { fn: 'pathHasPrevious' },
    isAfter: { fn: 'pathIsAfter' },
    isAncestor: { fn: 'pathIsAncestor' },
    isBefore: { fn: 'pathIsBefore' },
    isChild: { fn: 'pathIsChild' },
    isCommon: { fn: 'pathIsCommon' },
    isDescendant: { fn: 'pathIsDescendant' },
    isParent: { fn: 'pathIsParent' },
    isPath: { fn: 'pathIsPath' },
    isSibling: { fn: 'pathIsSibling' },
    levels: { fn: 'pathLevels' },
    next: { fn: 'pathNext' },
    parent: { fn: 'pathParent' },
    previous: { fn: 'pathPrevious' },
    relative: { fn: 'pathRelative' },
  }),
  PointApi: Object.freeze({
    compare: { fn: 'pointCompare' },
    equals: { fn: 'pointEquals' },
    isAfter: { fn: 'pointIsAfter' },
    isBefore: { fn: 'pointIsBefore' },
    isPoint: { fn: 'isPoint' },
  }),
  RangeApi: Object.freeze({
    edges: { fn: 'rangeEdges' },
    end: { fn: 'rangeEnd' },
    equals: { fn: 'rangeEquals' },
    includes: { fn: 'rangeIncludes' },
    intersection: { fn: 'rangeIntersection' },
    isBackward: { fn: 'rangeIsBackward' },
    isCollapsed: { fn: 'rangeIsCollapsed' },
    isExpanded: { fn: 'rangeIsExpanded' },
    isForward: { fn: 'rangeIsForward' },
    isRange: { fn: 'isRange' },
    points: { fn: 'rangePoints' },
    start: { fn: 'rangeStart' },
    surrounds: { fn: 'rangeSurrounds' },
  }),
  SelectionApi: Object.freeze({
    equals: { fn: 'selectionEquals' },
    grid: { fn: 'selectionGrid' },
    isCollapsed: { fn: 'isSelectionCollapsed' },
    isGrid: { fn: 'isGridSelection' },
    isMultiRange: { fn: 'isMultiRangeSelection' },
    isNode: { fn: 'isNodeSelection' },
    isRecord: { fn: 'isRecordSelection' },
    isSelection: { fn: 'isSelection' },
    isText: { fn: 'isTextSelection' },
    nodes: { fn: 'selectionNodes' },
    root: { fn: 'selectionRoot' },
    text: { fn: 'selectionText' },
  }),
  TextApi: Object.freeze({
    equals: { fn: 'textEquals' },
    isText: { fn: 'isTextNode' },
    isTextList: { fn: 'isTextList' },
    matches: { fn: 'textMatches' },
  }),
});

export const LEGACY_API_NAMES = new Set(Object.keys(TREE_API_MAP));

export const SCAN_DIRS = [
  'packages',
  'apps',
  'private-apps',
  'business',
  'api',
  'plate-verify',
  'benchmarks',
  'tooling',
  'content/docs',
];

export const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  '.next',
  '.next-plite-browser-prod',
  '.tmp',
  '.turbo',
  '.git',
  '.git-private',
  'coverage',
  'build',
  '.source',
  '.source-dev',
  'generated',
  '__registry__',
]);

export const ALLOWED_FILES = new Set([
  'packages/cli/test/codemod.test.ts',
  'packages/platejs/src/core/tree-api.ts',
  'packages/platejs/src/core/index.ts',
  'packages/platejs/src/subpaths/root/index.ts',
  'packages/platejs/test/ax-w3-tokens-queries.spec.ts',
  'tooling/scripts/codemods/ax-w4-tree-helpers.mjs',
  'tooling/scripts/codemods/ax-w4-tree-helpers.test.mjs',
]);

const QUICK_FILTER_RE =
  /\b(?:NodeApi|ElementApi|TextApi|PathApi|PointApi|RangeApi|SelectionApi)\b/;

const COMPAT_MODULE_RE =
  /(?:^|\/)(?:coreCompat|headlessCompat\.internal|boardCompat\.internal|vnextCompat\.internal|plateAdapter\.internal)(?:\.[cm]?[jt]s)?$/;

const TREE_API_MODULE_RE = /(?:^|\/)tree-api(?:\.[cm]?[jt]s)?$/;

const KNOWN_PLATE_MODULE_RE =
  /^(?:platejs(?:\/|$)|plitejs(?:\/|$))|(?:^|\/)(?:core(?:\/(?:index|tree-api))?|subpaths\/root(?:\/index)?|root(?:\/index)?|tree-api|coreCompat|headlessCompat\.internal|boardCompat\.internal|vnextCompat\.internal|plateAdapter\.internal|packages\/plitejs\/(?:src|dist)\/index)(?:\.[cm]?[jt]s)?$/;

export function isKnownPlateTreeModule(moduleSpecifier) {
  return KNOWN_PLATE_MODULE_RE.test(moduleSpecifier);
}

function scriptKindForPath(filePath) {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.tsx') return ScriptKind.TSX;
  if (ext === '.jsx') return ScriptKind.JSX;
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return ScriptKind.JS;
  return ScriptKind.TS;
}

function isTypeScriptPath(filePath) {
  const ext = extname(filePath).toLowerCase();
  return ext === '.ts' || ext === '.tsx' || ext === '.mts' || ext === '.cts';
}

function toPosix(p) {
  return p.replaceAll('\\', '/');
}

function relativeModuleSpecifier(fromRelFile, toRelTarget) {
  const fromDir = posix.dirname(toPosix(fromRelFile));
  let rel = posix.relative(fromDir, toPosix(toRelTarget));
  if (!rel.startsWith('.')) rel = `./${rel}`;
  return rel;
}

/**
 * Resolves the canonical import module specifier for a flat helper,
 * preserving zero circular imports inside `packages/platejs/src/core/`
 * and bypassing deprecated internal compat shims.
 */
export function resolveTargetModuleSpecifier(
  originalSpecifier,
  helperName,
  relFilePath
) {
  const normFile = toPosix(relFilePath || '');
  const isSelection = SELECTION_HELPER_NAMES.has(helperName);

  // Inside packages/platejs/src/core/: NEVER import barrel `./index` or `..` (avoids cycles & verbs->queries).
  if (normFile.startsWith('packages/platejs/src/core/')) {
    const target = isSelection
      ? 'packages/platejs/src/core/tree-selection'
      : 'packages/platejs/src/core/tree';
    return relativeModuleSpecifier(normFile, target);
  }

  // Relative import pointing directly to `*/tree-api`: route to `*/tree` or `*/tree-selection`.
  if (TREE_API_MODULE_RE.test(originalSpecifier)) {
    return originalSpecifier.replace(
      /tree-api(\.[cm]?[jt]s)?$/,
      `${isSelection ? 'tree-selection' : 'tree'}$1`
    );
  }

  // Internal compat shims inside packages/platejs/src/: route directly to packages/platejs/src/core.
  if (
    COMPAT_MODULE_RE.test(originalSpecifier) &&
    normFile.startsWith('packages/platejs/src/')
  ) {
    return relativeModuleSpecifier(normFile, 'packages/platejs/src/core');
  }

  return originalSpecifier;
}

/**
 * Returns true if `ident` is shadowed by a declaration inside any enclosing block/function/catch/loop scope
 * below the SourceFile root.
 */
function isShadowedInEnclosingScope(ident, name) {
  let cur = ident.getParent();
  while (cur && !Node.isSourceFile(cur)) {
    if (
      Node.isFunctionDeclaration(cur) ||
      Node.isFunctionExpression(cur) ||
      Node.isArrowFunction(cur) ||
      Node.isMethodDeclaration(cur) ||
      Node.isConstructorDeclaration(cur)
    ) {
      for (const param of cur.getParameters()) {
        if (bindingNameContains(param.getNameNode(), name)) return true;
      }
      if (
        (Node.isFunctionDeclaration(cur) || Node.isFunctionExpression(cur)) &&
        cur.getName?.() === name
      ) {
        return true;
      }
    }
    if (Node.isCatchClause(cur)) {
      const decl = cur.getVariableDeclaration();
      if (decl && bindingNameContains(decl.getNameNode(), name)) return true;
    }
    if (
      Node.isBlock(cur) ||
      Node.isForStatement(cur) ||
      Node.isForOfStatement(cur) ||
      Node.isForInStatement(cur)
    ) {
      const stmts = Node.isBlock(cur) ? cur.getStatements() : [];
      for (const stmt of stmts) {
        if (Node.isVariableStatement(stmt)) {
          for (const decl of stmt.getDeclarations()) {
            if (bindingNameContains(decl.getNameNode(), name)) return true;
          }
        } else if (
          (Node.isFunctionDeclaration(stmt) || Node.isClassDeclaration(stmt)) &&
          stmt.getName() === name
        ) {
          return true;
        }
      }
      if (
        Node.isForStatement(cur) ||
        Node.isForOfStatement(cur) ||
        Node.isForInStatement(cur)
      ) {
        const init = cur.getInitializer?.();
        if (init && Node.isVariableDeclarationList(init)) {
          for (const decl of init.getDeclarations()) {
            if (bindingNameContains(decl.getNameNode(), name)) return true;
          }
        }
      }
    }
    cur = cur.getParent();
  }
  return false;
}

function bindingNameContains(nameNode, targetName) {
  if (!nameNode) return false;
  if (Node.isIdentifier(nameNode)) return nameNode.getText() === targetName;
  if (
    Node.isObjectBindingPattern(nameNode) ||
    Node.isArrayBindingPattern(nameNode)
  ) {
    for (const el of nameNode.getElements()) {
      if (
        Node.isBindingElement(el) &&
        bindingNameContains(el.getNameNode(), targetName)
      ) {
        return true;
      }
    }
  }
  return false;
}

function collectDeclaredNames(sourceFile) {
  const names = new Set();
  for (const imp of sourceFile.getImportDeclarations()) {
    const def = imp.getDefaultImport();
    if (def) names.add(def.getText());
    const ns = imp.getNamespaceImport();
    if (ns) names.add(ns.getText());
    for (const named of imp.getNamedImports()) {
      names.add(named.getAliasNode()?.getText() ?? named.getName());
    }
  }
  for (const stmt of sourceFile.getStatements()) {
    if (Node.isVariableStatement(stmt)) {
      for (const decl of stmt.getDeclarations()) {
        collectBindingNames(decl.getNameNode(), names);
      }
    } else if (
      Node.isFunctionDeclaration(stmt) ||
      Node.isClassDeclaration(stmt) ||
      Node.isEnumDeclaration(stmt) ||
      Node.isInterfaceDeclaration(stmt) ||
      Node.isTypeAliasDeclaration(stmt)
    ) {
      const n = stmt.getName();
      if (n) names.add(n);
    }
  }
  return names;
}

function collectAllNestedDeclaredNames(sourceFile) {
  const names = new Set();
  sourceFile.forEachDescendant((node) => {
    if (Node.isVariableDeclaration(node) || Node.isParameterDeclaration(node)) {
      collectBindingNames(node.getNameNode(), names);
    } else if (
      (Node.isFunctionDeclaration(node) ||
        Node.isFunctionExpression(node) ||
        Node.isClassDeclaration(node)) &&
      node.getName()
    ) {
      names.add(node.getName());
    }
  });
  return names;
}

function collectBindingNames(nameNode, out) {
  if (!nameNode) return;
  if (Node.isIdentifier(nameNode)) {
    out.add(nameNode.getText());
    return;
  }
  if (
    Node.isObjectBindingPattern(nameNode) ||
    Node.isArrayBindingPattern(nameNode)
  ) {
    for (const el of nameNode.getElements()) {
      if (Node.isBindingElement(el)) {
        collectBindingNames(el.getNameNode(), out);
      }
    }
  }
}

function pickLocalAlias(helperName, occupied) {
  const base = `plate${helperName[0].toUpperCase()}${helperName.slice(1)}`;
  if (!occupied.has(base)) return base;
  let i = 2;
  while (occupied.has(`${base}${i}`)) i += 1;
  return `${base}${i}`;
}

function isLiveReferenceIdentifier(ident) {
  const parent = ident.getParent();
  if (!parent) return false;
  if (Node.isImportSpecifier(parent)) return false;
  if (
    Node.isPropertyAccessExpression(parent) &&
    parent.getNameNode() === ident
  ) {
    return false;
  }
  if (Node.isPropertyAssignment(parent) && parent.getNameNode() === ident) {
    return false;
  }
  if (Node.isMethodDeclaration(parent) && parent.getNameNode() === ident) {
    return false;
  }
  if (Node.isPropertySignature(parent) && parent.getNameNode() === ident) {
    return false;
  }
  if (Node.isQualifiedName(parent) && parent.getRight() === ident) {
    return false;
  }
  return true;
}

function createMorphProject() {
  return new Project({
    compilerOptions: {
      allowJs: true,
      // Preserve JSX and target ESNext
      jsx: 1,
      target: 99,
    },
    manipulationSettings: {
      quoteKind: QuoteKind.Single,
    },
    useInMemoryFileSystem: true,
  });
}

/**
 * Transform a single JS/TS/JSX/TSX source text using ts-morph.
 * Returns `{ changed, code, residuals, rewrites, warnings }`.
 */
export function transformSourceText(code, filePath = 'file.ts', options = {}) {
  const {
    allowAmbient = false,
    ambientModule = 'platejs',
    project: sharedProject,
    relFilePath = filePath,
  } = options;
  if (!QUICK_FILTER_RE.test(code)) {
    return { changed: false, code, residuals: [], rewrites: 0, warnings: [] };
  }

  const project = sharedProject ?? createMorphProject();

  const sourceFile = project.createSourceFile(filePath, code, {
    overwrite: true,
    scriptKind: scriptKindForPath(filePath),
  });
  try {
    return transformSourceFile(sourceFile, code, filePath, {
      allowAmbient,
      ambientModule,
      relFilePath,
    });
  } finally {
    if (sharedProject) {
      project.removeSourceFile(sourceFile);
    }
  }
}

function unwrapParensAndAwait(expr) {
  let cur = expr;
  while (cur) {
    if (Node.isParenthesizedExpression(cur)) {
      cur = cur.getExpression();
    } else if (Node.isAwaitExpression(cur)) {
      cur = cur.getExpression();
    } else if (
      Node.isAsExpression(cur) ||
      Node.isSatisfiesExpression(cur) ||
      Node.isNonNullExpression(cur)
    ) {
      cur = cur.getExpression();
    } else {
      break;
    }
  }
  return cur;
}

function getKnownDynamicModuleSpec(expr) {
  const inner = unwrapParensAndAwait(expr);
  if (!inner || !Node.isCallExpression(inner)) return null;
  const callee = inner.getExpression();
  const isDynamicImport = callee.getKindName() === 'ImportKeyword';
  const isRequire = Node.isIdentifier(callee) && callee.getText() === 'require';
  if (!isDynamicImport && !isRequire) return null;
  const arg = inner.getArguments()[0];
  if (!arg || !Node.isStringLiteral(arg)) return null;
  const spec = arg.getLiteralValue();
  return isKnownPlateTreeModule(spec) ? spec : null;
}

function isKnownNamespaceExpr(expr, namespaceBindings) {
  const inner = unwrapParensAndAwait(expr);
  if (!inner) return false;
  if (Node.isIdentifier(inner)) {
    const name = inner.getText();
    return (
      namespaceBindings.has(name) && !isShadowedInEnclosingScope(inner, name)
    );
  }
  return getKnownDynamicModuleSpec(inner) !== null;
}

function collectResiduals(
  sourceFile,
  apiBindings,
  namespaceBindings,
  topDeclared,
  relFilePath,
  allowAmbient
) {
  const residuals = [];
  const seen = new Set();

  const pushResidual = (node, detail) => {
    const line = node.getStartLineNumber();
    const key = `${line}:${detail}`;
    if (seen.has(key)) return;
    seen.add(key);
    residuals.push({ detail, file: relFilePath, line });
  };

  sourceFile.forEachDescendant((node) => {
    if (Node.isIdentifier(node)) {
      const name = node.getText();
      const binding = apiBindings.get(name);
      if (
        binding &&
        (!binding.ambient || allowAmbient) &&
        isLiveReferenceIdentifier(node) &&
        !isShadowedInEnclosingScope(node, name)
      ) {
        const parent = node.getParent();
        const snippet = parent
          ? parent.getText().replaceAll(/\s+/g, ' ').slice(0, 80)
          : name;
        pushResidual(node, `remaining ${binding.apiName} usage: ${snippet}`);
      } else if (
        !binding &&
        LEGACY_API_NAMES.has(name) &&
        !topDeclared.has(name) &&
        isLiveReferenceIdentifier(node) &&
        !isShadowedInEnclosingScope(node, name)
      ) {
        const parent = node.getParent();
        const snippet = parent
          ? parent.getText().replaceAll(/\s+/g, ' ').slice(0, 80)
          : name;
        pushResidual(node, `unbound ${name} usage: ${snippet}`);
      }
      return;
    }

    if (Node.isPropertyAccessExpression(node)) {
      const expr = node.getExpression();
      const prop = node.getName();
      if (
        LEGACY_API_NAMES.has(prop) &&
        isKnownNamespaceExpr(expr, namespaceBindings)
      ) {
        pushResidual(
          node,
          `remaining namespace ${prop} usage: ${node.getText().slice(0, 80)}`
        );
      }
      return;
    }

    if (Node.isElementAccessExpression(node)) {
      const expr = node.getExpression();
      const arg = node.getArgumentExpression();
      if (
        arg &&
        Node.isStringLiteral(arg) &&
        LEGACY_API_NAMES.has(arg.getLiteralValue()) &&
        isKnownNamespaceExpr(expr, namespaceBindings)
      ) {
        pushResidual(
          node,
          `remaining computed ${arg.getLiteralValue()} usage: ${node.getText().slice(0, 80)}`
        );
      }
      return;
    }

    if (Node.isQualifiedName(node)) {
      const left = node.getLeft();
      const right = node.getRight().getText();
      if (
        Node.isIdentifier(left) &&
        namespaceBindings.has(left.getText()) &&
        LEGACY_API_NAMES.has(right) &&
        !isShadowedInEnclosingScope(left, left.getText())
      ) {
        pushResidual(
          node,
          `remaining namespace type query ${right}: ${node.getText().slice(0, 80)}`
        );
      }
      return;
    }

    if (Node.isObjectBindingPattern(node)) {
      const parent = node.getParent();
      if (!parent || !Node.isVariableDeclaration(parent)) return;
      const init = parent.getInitializer();
      if (!init || !isKnownNamespaceExpr(init, namespaceBindings)) return;
      for (const el of node.getElements()) {
        const propNode = el.getPropertyNameNode();
        const propName = propNode
          ? Node.isStringLiteral(propNode)
            ? propNode.getLiteralValue()
            : propNode.getText()
          : el.getNameNode().getText();
        if (LEGACY_API_NAMES.has(propName)) {
          pushResidual(
            el,
            `remaining destructured ${propName} binding: ${parent.getText().replaceAll(/\s+/g, ' ').slice(0, 80)}`
          );
        }
      }
    }
  });

  // Also flag any remaining Plate-module legacy import specifiers that could not be removed.
  for (const imp of sourceFile.getImportDeclarations()) {
    const modSpec = imp.getModuleSpecifierValue();
    if (!isKnownPlateTreeModule(modSpec)) continue;
    for (const spec of imp.getNamedImports()) {
      const importedName = spec.getName();
      if (LEGACY_API_NAMES.has(importedName)) {
        pushResidual(
          spec,
          `remaining legacy import ${importedName} from '${modSpec}'`
        );
      }
    }
  }

  return residuals;
}

function transformSourceFile(sourceFile, code, filePath, options) {
  const { allowAmbient, ambientModule, relFilePath } = options;

  // 1. Discover imported legacy API bindings from known Plate/core/compat modules only
  const apiBindings = new Map();
  // localNamespaceName -> { importDecl, moduleSpecifier }
  const namespaceBindings = new Map();
  // moduleSpec -> Map<importedName, localName>
  const existingValueImportsByModule = new Map();
  // importedName -> { localName, moduleSpec }
  const existingValueImportsAll = new Map();

  for (const imp of sourceFile.getImportDeclarations()) {
    const modSpec = imp.getModuleSpecifierValue();
    const isKnownPlate = isKnownPlateTreeModule(modSpec);

    const ns = imp.getNamespaceImport();
    if (ns && isKnownPlate) {
      namespaceBindings.set(ns.getText(), {
        importDecl: imp,
        moduleSpecifier: modSpec,
      });
    }

    if (imp.isTypeOnly()) continue;

    for (const spec of imp.getNamedImports()) {
      if (spec.isTypeOnly()) continue;
      const importedName = spec.getName();
      const localName = spec.getAliasNode()?.getText() ?? importedName;

      if (LEGACY_API_NAMES.has(importedName) && isKnownPlate) {
        apiBindings.set(localName, {
          apiName: importedName,
          importDecl: imp,
          importSpec: spec,
          localName,
          moduleSpecifier: modSpec,
        });
      } else {
        let byMod = existingValueImportsByModule.get(modSpec);
        if (!byMod) {
          byMod = new Map();
          existingValueImportsByModule.set(modSpec, byMod);
        }
        byMod.set(importedName, localName);
        if (!existingValueImportsAll.has(importedName)) {
          existingValueImportsAll.set(importedName, {
            localName,
            moduleSpec: modSpec,
          });
        }
      }
    }
  }

  // In MDX snippets without explicit imports, allow unshadowed ambient legacy API references.
  const topDeclared = collectDeclaredNames(sourceFile);
  if (allowAmbient) {
    for (const apiName of LEGACY_API_NAMES) {
      if (!apiBindings.has(apiName) && !topDeclared.has(apiName)) {
        apiBindings.set(apiName, {
          ambient: true,
          apiName,
          importDecl: null,
          importSpec: null,
          localName: apiName,
          moduleSpecifier: ambientModule,
        });
      }
    }
  }

  if (apiBindings.size === 0 && namespaceBindings.size === 0) {
    const residuals = collectResiduals(
      sourceFile,
      apiBindings,
      namespaceBindings,
      topDeclared,
      relFilePath,
      allowAmbient
    );
    return { changed: false, code, residuals, rewrites: 0, warnings: [] };
  }

  const allNestedDeclared = collectAllNestedDeclaredNames(sourceFile);
  const occupiedNames = new Set([...topDeclared, ...allNestedDeclared]);

  // neededImports: Map<moduleSpecifier, Map<importedName, localName>>
  const neededImports = new Map();
  // `${targetMod}::${helperName}` -> localName
  const resolvedLocalName = new Map();

  const hasAnyImports = sourceFile.getImportDeclarations().length > 0;

  function ensureHelperIdentifier(binding, helperName) {
    if (binding.ambient && !hasAnyImports) {
      // Bare snippet in MDX without imports: emit clean helper name directly.
      return helperName;
    }
    const targetMod = resolveTargetModuleSpecifier(
      binding.moduleSpecifier,
      helperName,
      relFilePath
    );
    const cacheKey = `${targetMod}::${helperName}`;
    if (resolvedLocalName.has(cacheKey)) {
      return resolvedLocalName.get(cacheKey);
    }

    // Already imported from the same module?
    const existingInMod = existingValueImportsByModule
      .get(targetMod)
      ?.get(helperName);
    if (existingInMod && !allNestedDeclared.has(existingInMod)) {
      resolvedLocalName.set(cacheKey, existingInMod);
      return existingInMod;
    }

    // Already imported from any core/platejs module with the exact same name and not shadowed?
    const existingAny = existingValueImportsAll.get(helperName);
    if (
      existingAny &&
      !allNestedDeclared.has(existingAny.localName) &&
      (existingAny.moduleSpec === 'platejs' ||
        existingAny.moduleSpec.endsWith('/core') ||
        existingAny.moduleSpec.endsWith('/tree') ||
        existingAny.moduleSpec.endsWith('/tree-selection') ||
        existingAny.moduleSpec.endsWith('/root'))
    ) {
      resolvedLocalName.set(cacheKey, existingAny.localName);
      return existingAny.localName;
    }

    // Choose non-colliding local name
    let localName = helperName;
    if (occupiedNames.has(localName)) {
      localName = pickLocalAlias(helperName, occupiedNames);
    }
    occupiedNames.add(localName);
    resolvedLocalName.set(cacheKey, localName);

    let modMap = neededImports.get(targetMod);
    if (!modMap) {
      modMap = new Map();
      neededImports.set(targetMod, modMap);
    }
    modMap.set(helperName, localName);
    return localName;
  }

  // 2. Collect all candidate expressions (member calls, namespace member calls, and `typeof Api.member` queries)
  const candidates = [];
  const warnings = [];
  const isTs = isTypeScriptPath(filePath);

  sourceFile.forEachDescendant((node) => {
    if (Node.isPropertyAccessExpression(node)) {
      const expr = node.getExpression();

      // Case A: Direct `ApiName.member`
      if (Node.isIdentifier(expr)) {
        const localName = expr.getText();
        const binding = apiBindings.get(localName);
        if (!binding) return;
        if (isShadowedInEnclosingScope(expr, localName)) return;

        const memberName = node.getName();
        const mapping = TREE_API_MAP[binding.apiName]?.[memberName];
        if (!mapping) {
          warnings.push(
            `${relFilePath}:${node.getStartLineNumber()}: unmapped member ${binding.apiName}.${memberName}`
          );
          return;
        }
        candidates.push({ binding, kind: 'direct', mapping, node });
        return;
      }

      // Case B: Namespace `platejs.ApiName.member`
      if (Node.isPropertyAccessExpression(expr)) {
        const nsExpr = expr.getExpression();
        if (!Node.isIdentifier(nsExpr)) return;
        const nsName = nsExpr.getText();
        if (!namespaceBindings.has(nsName)) return;
        if (isShadowedInEnclosingScope(nsExpr, nsName)) return;

        const apiName = expr.getName();
        if (!LEGACY_API_NAMES.has(apiName)) return;

        const memberName = node.getName();
        const mapping = TREE_API_MAP[apiName]?.[memberName];
        if (!mapping) {
          warnings.push(
            `${relFilePath}:${node.getStartLineNumber()}: unmapped member ${nsName}.${apiName}.${memberName}`
          );
          return;
        }
        candidates.push({
          apiName,
          kind: 'namespace',
          mapping,
          node,
          nsName,
        });
      }
      return;
    }

    // Case C: `typeof ApiName.member` inside TSTypeQuery (e.g. `Parameters<typeof NodeApi.string>`)
    if (Node.isTypeQuery(node)) {
      const exprName = node.getExprName();
      if (!Node.isQualifiedName(exprName)) return;
      const left = exprName.getLeft();
      if (!Node.isIdentifier(left)) return;
      const localName = left.getText();
      const binding = apiBindings.get(localName);
      if (!binding) return;
      if (isShadowedInEnclosingScope(left, localName)) return;

      const memberName = exprName.getRight().getText();
      const mapping = TREE_API_MAP[binding.apiName]?.[memberName];
      if (!mapping) {
        warnings.push(
          `${relFilePath}:${node.getStartLineNumber()}: unmapped type query typeof ${binding.apiName}.${memberName}`
        );
        return;
      }
      candidates.push({
        binding,
        kind: 'type-query',
        mapping,
        node: exprName,
      });
    }
  });

  // Sort by descending start position so inner nested calls (e.g. NodeApi.string(NodeApi.get(a, b)))
  // are rewritten before outer calls without invalidating AST node handles.
  candidates.sort((a, b) => b.node.getStart() - a.node.getStart());

  let rewrites = 0;
  for (const item of candidates) {
    const { mapping, node } = item;
    if (node.wasForgotten()) continue;

    if (mapping.warnThrowChange) {
      warnings.push(
        `${relFilePath}:${node.getStartLineNumber()}: NodeApi.get rewritten to ${mapping.fn} (returns undefined instead of throwing on missing path; use nodeDescendant if throw semantics are required)`
      );
    }

    if (item.kind === 'type-query') {
      const localHelper = ensureHelperIdentifier(item.binding, mapping.fn);
      node.replaceWithText(localHelper);
      rewrites += 1;
      continue;
    }

    const replacement =
      item.kind === 'namespace'
        ? `${item.nsName}.${mapping.fn}`
        : ensureHelperIdentifier(item.binding, mapping.fn);

    const parent = node.getParent();
    if (
      mapping.nonNull &&
      isTs &&
      parent &&
      Node.isCallExpression(parent) &&
      parent.getExpression() === node
    ) {
      const grandParent = parent.getParent();
      node.replaceWithText(replacement);
      if (!grandParent || !Node.isNonNullExpression(grandParent)) {
        parent.replaceWithText(`${parent.getText()}!`);
      }
      rewrites += 1;
      continue;
    }

    node.replaceWithText(replacement);
    rewrites += 1;
  }

  if (rewrites === 0) {
    const residuals = collectResiduals(
      sourceFile,
      apiBindings,
      namespaceBindings,
      topDeclared,
      relFilePath,
      allowAmbient
    );
    return { changed: false, code, residuals, rewrites: 0, warnings };
  }

  // 3. Add needed flat helper imports BEFORE removing legacy specifiers so
  // in-place imports keep their original position and formatting.
  for (const [modSpec, helperMap] of neededImports.entries()) {
    const entries = [...helperMap.entries()].sort((a, b) =>
      a[0].localeCompare(b[0])
    );
    const existingDecl = sourceFile
      .getImportDeclarations()
      .find(
        (imp) =>
          !imp.isTypeOnly() &&
          !imp.getNamespaceImport() &&
          imp.getModuleSpecifierValue() === modSpec
      );

    if (existingDecl) {
      const existingNames = new Set(
        existingDecl.getNamedImports().map((s) => s.getName())
      );
      for (const [importedName, localName] of entries) {
        if (existingNames.has(importedName)) continue;
        existingDecl.addNamedImport(
          localName === importedName
            ? importedName
            : { alias: localName, name: importedName }
        );
      }
    } else {
      const namedImports = entries.map(([importedName, localName]) =>
        localName === importedName
          ? importedName
          : { alias: localName, name: importedName }
      );
      sourceFile.addImportDeclaration({
        moduleSpecifier: modSpec,
        namedImports,
      });
    }
  }

  // 4. Remove now-unused legacy `*Api` import specifiers (preserving them if any reference or `typeof` query remains)
  for (const binding of apiBindings.values()) {
    if (
      binding.ambient ||
      !binding.importSpec ||
      binding.importSpec.wasForgotten()
    ) {
      continue;
    }
    let stillReferenced = false;
    sourceFile.forEachDescendant((node) => {
      if (stillReferenced) return;
      if (!Node.isIdentifier(node)) return;
      if (node.getText() !== binding.localName) return;
      if (!isLiveReferenceIdentifier(node)) return;
      if (isShadowedInEnclosingScope(node, binding.localName)) return;
      stillReferenced = true;
    });

    if (!stillReferenced) {
      const decl = binding.importDecl;
      binding.importSpec.remove();
      if (!decl.wasForgotten()) {
        const remaining = decl.getNamedImports();
        if (
          remaining.length === 0 &&
          !decl.getDefaultImport() &&
          !decl.getNamespaceImport()
        ) {
          decl.remove();
        } else if (
          remaining.length > 0 &&
          !decl.getDefaultImport() &&
          !decl.getNamespaceImport() &&
          remaining.every((spec) => spec.isTypeOnly())
        ) {
          decl.setIsTypeOnly(true);
          for (const spec of remaining) spec.setIsTypeOnly(false);
        }
      }
    }
  }

  const residuals = collectResiduals(
    sourceFile,
    apiBindings,
    namespaceBindings,
    topDeclared,
    relFilePath,
    allowAmbient
  );
  const nextCode = sourceFile.getFullText();
  return {
    changed: nextCode !== code,
    code: nextCode,
    residuals,
    rewrites,
    warnings,
  };
}

/**
 * Transform TypeScript / JavaScript code fences inside an MDX document.
 */
export function transformMdxText(mdx, filePath = 'doc.mdx', options = {}) {
  if (!QUICK_FILTER_RE.test(mdx)) {
    return {
      changed: false,
      code: mdx,
      residuals: [],
      rewrites: 0,
      warnings: [],
    };
  }

  let totalRewrites = 0;
  const warnings = [];
  const residuals = [];
  const fenceRe = /(^```([a-zA-Z0-9_-]*)([^\n]*)\n)([\s\S]*?)(^```[ \t]*$)/gm;

  const nextMdx = mdx.replace(
    fenceRe,
    (fullMatch, openLine, langRaw, _meta, body, closeLine, matchOffset) => {
      if (!QUICK_FILTER_RE.test(body)) return fullMatch;
      const lang = (langRaw || '').toLowerCase();
      if (
        lang &&
        !['ts', 'tsx', 'typescript', 'js', 'jsx', 'javascript'].includes(lang)
      ) {
        return fullMatch;
      }
      const ext =
        lang === 'tsx'
          ? '.tsx'
          : lang === 'jsx'
            ? '.jsx'
            : lang === 'js' || lang === 'javascript'
              ? '.js'
              : '.ts';
      const lineOffset = mdx.slice(0, matchOffset).split('\n').length;
      const res = transformSourceText(body, `${filePath}.fence${ext}`, {
        allowAmbient: true,
        ambientModule: 'platejs',
        project: options.project,
        relFilePath: filePath,
      });
      warnings.push(...res.warnings);
      for (const r of res.residuals) {
        residuals.push({ ...r, line: r.line + lineOffset });
      }
      if (!res.changed) return fullMatch;
      totalRewrites += res.rewrites;
      return `${openLine}${res.code}${closeLine}`;
    }
  );

  return {
    changed: nextMdx !== mdx,
    code: nextMdx,
    residuals,
    rewrites: totalRewrites,
    warnings,
  };
}

/**
 * Walk workspace directories from disk (covering both public git and .git-private).
 */
export function scanWorkspaceFiles(root = process.cwd(), explicitTargets = []) {
  const files = [];

  function walk(absPath) {
    if (!existsSync(absPath)) return;
    for (const entry of readdirSync(absPath, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = join(absPath, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|mdx)$/.test(entry.name)) {
        continue;
      }
      const rel = toPosix(relative(root, full));
      if (ALLOWED_FILES.has(rel)) continue;
      if (rel.startsWith('apps/www/src/registry/changelog/')) continue;
      files.push({ full, rel });
    }
  }

  if (explicitTargets.length > 0) {
    for (const t of explicitTargets) {
      const full = resolve(root, t);
      if (!existsSync(full)) continue;
      if (readdirSyncSafe(full)) {
        walk(full);
      } else {
        const rel = toPosix(relative(root, full));
        if (!ALLOWED_FILES.has(rel)) files.push({ full, rel });
      }
    }
  } else {
    for (const dir of SCAN_DIRS) {
      walk(join(root, dir));
    }
  }

  files.sort((a, b) => a.rel.localeCompare(b.rel));
  return files;
}

function readdirSyncSafe(p) {
  try {
    readdirSync(p);
    return true;
  } catch {
    return false;
  }
}

export function runCodemod({
  files: explicitTargets = [],
  root = process.cwd(),
  write = false,
} = {}) {
  const targets = scanWorkspaceFiles(root, explicitTargets);
  const changedFiles = [];
  const warnings = [];
  const residuals = [];
  let totalRewrites = 0;
  const project = createMorphProject();

  for (const { full, rel } of targets) {
    const raw = readFileSync(full, 'utf-8');
    if (!QUICK_FILTER_RE.test(raw)) continue;

    const result = rel.endsWith('.mdx')
      ? transformMdxText(raw, rel, { project })
      : transformSourceText(raw, full, { project, relFilePath: rel });

    warnings.push(...result.warnings);
    residuals.push(...result.residuals);
    if (result.changed) {
      changedFiles.push({ rewrites: result.rewrites, rel });
      totalRewrites += result.rewrites;
      if (write) {
        writeFileSync(full, result.code, 'utf-8');
      }
    }
  }

  return {
    changedFiles,
    residuals,
    scanned: targets.length,
    totalRewrites,
    warnings,
  };
}

function main() {
  const args = process.argv.slice(2);
  const isWrite = args.includes('--write');
  const isCheck = args.includes('--check') || !isWrite;
  const rootArg = args.find((a) => a.startsWith('--root='));
  const root = rootArg
    ? resolve(rootArg.slice('--root='.length))
    : process.cwd();
  const positional = args.filter((a) => !a.startsWith('--'));

  if (isWrite && args.includes('--check')) {
    console.error('Pass either --check or --write, not both.');
    process.exit(2);
  }

  const res = runCodemod({ files: positional, root, write: isWrite });

  for (const w of res.warnings) {
    console.warn(`[ax-w4-tree-helpers] WARN: ${w}`);
  }

  if (isWrite) {
    console.log(
      `[ax-w4-tree-helpers] Rewrote ${res.totalRewrites} callsite(s) across ${res.changedFiles.length} file(s) (scanned ${res.scanned}).`
    );
    if (res.residuals.length > 0) {
      console.warn(
        `[ax-w4-tree-helpers] ${res.residuals.length} remaining legacy reference(s) require manual review:`
      );
      for (const r of res.residuals.slice(0, 40)) {
        console.warn(`  - ${r.file}:${r.line}: ${r.detail}`);
      }
    }
    return;
  }

  if (isCheck) {
    let failed = false;
    if (res.changedFiles.length > 0) {
      failed = true;
      console.error(
        `[ax-w4-tree-helpers] ${res.changedFiles.length} file(s) have ${res.totalRewrites} pending rewrite(s):`
      );
      for (const f of res.changedFiles.slice(0, 40)) {
        console.error(`  - ${f.rel} (${f.rewrites})`);
      }
      if (res.changedFiles.length > 40) {
        console.error(`  ... and ${res.changedFiles.length - 40} more.`);
      }
    }
    if (res.residuals.length > 0) {
      failed = true;
      console.error(
        `[ax-w4-tree-helpers] ${res.residuals.length} unmigrated legacy reference(s) remain:`
      );
      for (const r of res.residuals.slice(0, 40)) {
        console.error(`  - ${r.file}:${r.line}: ${r.detail}`);
      }
      if (res.residuals.length > 40) {
        console.error(`  ... and ${res.residuals.length - 40} more.`);
      }
    }
    if (res.warnings.length > 0) {
      failed = true;
    }
    if (failed) process.exit(1);

    console.log(
      `[ax-w4-tree-helpers] Clean: 0 pending rewrites and 0 legacy references across ${res.scanned} scanned files.`
    );
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
