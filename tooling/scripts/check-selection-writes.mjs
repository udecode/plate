#!/usr/bin/env node
// TypeScript 7 exposes its checker only under `typescript/unstable/*`, so this
// gate uses the stable TypeScript 6 API.
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('@typescript/typescript6');

const METHODS = new Set([
  'addRange',
  'collapse',
  'collapseToEnd',
  'collapseToStart',
  'deleteFromDocument',
  'empty',
  'extend',
  'getRangeAt',
  'modify',
  'removeAllRanges',
  'removeRange',
  'selectAllChildren',
  'setBaseAndExtent',
  'setPosition',
]);

const EXCEPTIONS = [
  {
    file: 'packages/plitejs/src/dom/utils/selection-writes.ts',
    fn: 'changeDOMSelection',
    reason: 'The one writer, which records what each write leaves.',
  },
  {
    file: 'packages/plitejs/src/dom/utils/selection-writes.ts',
    fn: 'readDOMSelectionRange',
    reason: 'Hands readers a clone of the live range.',
  },
  {
    file: 'packages/plitejs/src/dom/plugin/dom-editor.ts',
    fn: 'probeSelectionModify',
    reason:
      'A probe that collapses, moves and restores the selection inside withSuppressedSelectionProbe, so it ends where it began and leaves the record alone.',
  },
  {
    file: 'packages/plitejs/src/react/editable/browser-handle.ts',
    fn: 'applyNativeSelection',
    reason: 'Test automation that selects as a user would.',
  },
];

const RAW_WRITERS = new Set(['changeDOMSelection']);

const WRITER_EXCEPTIONS = [
  {
    file: 'packages/plitejs/src/dom/plugin/dom-root-runtime.ts',
    fn: 'writeEditableDOMSelection',
    reason: 'Editable-scoped DOM selection write gate in plitejs.',
  },
  {
    file: 'packages/plitejs/src/dom/plugin/dom-root-runtime.ts',
    fn: 'clearEditableDOMSelection',
    reason: 'Editable-scoped DOM selection clear gate in plitejs.',
  },
];

const CANONICAL_WRITER_FILES = [
  'packages/plitejs/src/dom/utils/selection-writes.ts',
  'packages/plitejs/src/dom/utils/selection-writes.d.ts',
  'packages/plitejs/dist/dom/index.d.ts',
  'packages/plitejs/dist/dom/index.d.mts',
  'packages/plitejs/dist/dom/index.d.cts',
];

const TEST_PACKAGES = new Set(['test']);
const SOURCE_FILE = /\.(?:ts|tsx|mts|cts)$/u;
const REFUSED_SCRIPT_FILE = /\.(?:js|jsx|mjs|cjs)$/u;
const SKIPPED_FILE = /\.(?:spec|test)\.|\.d\.ts$/u;
const SKIPPED_DIRECTORY = new Set(['__tests__', 'test']);

const listSourceFiles = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      return SKIPPED_DIRECTORY.has(entry.name)
        ? []
        : listSourceFiles(entryPath);
    }

    return (SOURCE_FILE.test(entry.name) ||
      REFUSED_SCRIPT_FILE.test(entry.name)) &&
      !SKIPPED_FILE.test(entry.name)
      ? [entryPath]
      : [];
  });

const WATCHED_WORD_RE = new RegExp(
  `\\b(?:${[...METHODS, ...RAW_WRITERS].join('|')})\\b`,
  'u'
);
const WATCHED_KEY_SOURCE_RE = new RegExp(
  `(?:['"\`](?:${[...METHODS, ...RAW_WRITERS].join('|')})['"\`]|\\bkeyof\\b)`,
  'u'
);
const SEL_OR_GET_RE = /\b(?:Selection|getSelection)\b/u;
const NODE_MODULES_SEGMENT = `${path.sep}node_modules${path.sep}`;

const NUMERIC_BINARY_OPS = new Set([
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.SlashToken,
  ts.SyntaxKind.PercentToken,
  ts.SyntaxKind.AsteriskAsteriskToken,
  ts.SyntaxKind.LessThanLessThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  ts.SyntaxKind.AmpersandToken,
  ts.SyntaxKind.BarToken,
  ts.SyntaxKind.CaretToken,
]);

const isSyntacticallyNumeric = (expression) => {
  let current = expression;

  while (ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }

  if (ts.isNumericLiteral(current)) return true;
  if (ts.isPrefixUnaryExpression(current)) {
    return (
      current.operator === ts.SyntaxKind.MinusToken ||
      current.operator === ts.SyntaxKind.PlusToken ||
      current.operator === ts.SyntaxKind.TildeToken ||
      current.operator === ts.SyntaxKind.PlusPlusToken ||
      current.operator === ts.SyntaxKind.MinusMinusToken
    );
  }
  if (ts.isPostfixUnaryExpression(current)) return true;
  if (ts.isBinaryExpression(current)) {
    if (NUMERIC_BINARY_OPS.has(current.operatorToken.kind)) return true;
    if (current.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return (
        isSyntacticallyNumeric(current.left) &&
        isSyntacticallyNumeric(current.right)
      );
    }
  }

  return false;
};

const createSafeRealpath = () => {
  const cache = new Map();

  return (filePath) => {
    let resolved = cache.get(filePath);

    if (resolved !== undefined) return resolved;
    try {
      resolved = realpathSync(filePath);
    } catch {
      resolved = path.resolve(filePath);
    }
    cache.set(filePath, resolved);

    return resolved;
  };
};

const createRawSelectionWriterMatcher = (root, safeRealpath) => {
  const realRoot = safeRealpath(root);
  const hasCanonical = CANONICAL_WRITER_FILES.some((relative) =>
    existsSync(path.resolve(root, relative))
  );
  const allowed = new Set();

  for (const relative of hasCanonical
    ? CANONICAL_WRITER_FILES
    : ['selection-writes.ts']) {
    allowed.add(path.resolve(root, relative));
    allowed.add(path.resolve(realRoot, relative));
  }

  const cache = new Map();

  return (fileName) => {
    let hit = cache.get(fileName);

    if (hit !== undefined) return hit;
    const resolved = path.resolve(fileName);

    hit = allowed.has(resolved) || allowed.has(safeRealpath(resolved));
    cache.set(fileName, hit);

    return hit;
  };
};

const isLibDomFile = (fileName) => path.basename(fileName) === 'lib.dom.d.ts';

const isDOMSelectionSymbol = (symbol) =>
  symbol?.declarations?.some(
    (declaration) =>
      ts.isInterfaceDeclaration(declaration) &&
      declaration.name.text === 'Selection' &&
      isLibDomFile(declaration.getSourceFile().fileName)
  ) ?? false;

const isDOMSelectionMember = (symbol) =>
  symbol.declarations?.some(
    (declaration) =>
      ts.isInterfaceDeclaration(declaration.parent) &&
      declaration.parent.name.text === 'Selection' &&
      isLibDomFile(declaration.getSourceFile().fileName)
  ) ?? false;

const resolveTargetSymbol = (checker, symbol) => {
  let current = symbol;
  const seen = new Set();

  while (
    current &&
    (current.flags & ts.SymbolFlags.Alias) !== 0 &&
    !seen.has(current)
  ) {
    seen.add(current);
    current = checker.getAliasedSymbol(current);
  }

  return current ?? null;
};

const rawSelectionWriterName = (checker, symbol, isWriterFile) => {
  const target = resolveTargetSymbol(checker, symbol);

  if (!target || !RAW_WRITERS.has(target.getName())) return null;

  return target.declarations?.some((declaration) =>
    isWriterFile(declaration.getSourceFile().fileName)
  )
    ? target.getName()
    : null;
};

const isInsideTypePosition = (node) => {
  for (let current = node.parent; current; current = current.parent) {
    if (
      ts.isTypeNode(current) ||
      ts.isTypeAliasDeclaration(current) ||
      ts.isInterfaceDeclaration(current)
    ) {
      return true;
    }
    if (ts.isStatement(current)) return false;
  }

  return false;
};

const isValueIdentifierReference = (node) => {
  const { parent } = node;

  if (!parent || isInsideTypePosition(node)) return false;
  if (
    ts.isImportSpecifier(parent) ||
    ts.isImportClause(parent) ||
    ts.isNamespaceImport(parent) ||
    ts.isExportSpecifier(parent) ||
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isVariableDeclaration(parent) && parent.name === node) ||
    (ts.isFunctionDeclaration(parent) && parent.name === node) ||
    (ts.isParameter(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    (ts.isShorthandPropertyAssignment(parent) && parent.name === node) ||
    (ts.isPropertySignature(parent) && parent.name === node) ||
    (ts.isMethodDeclaration(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) &&
      (parent.name === node || parent.propertyName === node))
  ) {
    return false;
  }

  return true;
};

const isDirectlyInspectedNamespacePosition = (node) => {
  let current = node;

  while (current.parent && ts.isParenthesizedExpression(current.parent)) {
    current = current.parent;
  }

  const { parent } = current;

  if (!parent) return false;
  if (
    (ts.isPropertyAccessExpression(parent) && parent.expression === current) ||
    (ts.isElementAccessExpression(parent) && parent.expression === current) ||
    (ts.isVariableDeclaration(parent) &&
      parent.initializer === current &&
      ts.isObjectBindingPattern(parent.name)) ||
    (ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      parent.right === current &&
      isDestructuringPatternExpression(parent.left))
  ) {
    return true;
  }

  if (ts.isArrayLiteralExpression(parent)) {
    return isDirectlyInspectedNamespacePosition(parent);
  }
  if (
    ts.isForOfStatement(parent) &&
    parent.expression === current &&
    isDestructuringPatternExpression(parent.initializer)
  ) {
    return true;
  }

  return false;
};

const isDestructuringPatternExpression = (node) => {
  let current = node;

  while (ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }

  return (
    ts.isObjectLiteralExpression(current) ||
    ts.isArrayLiteralExpression(current) ||
    ts.isVariableDeclarationList(current)
  );
};

const keysFromType = (checker, type) => {
  const constraint = checker.getBaseConstraintOfType(type) ?? type;
  const members = constraint.isUnion() ? constraint.types : [constraint];

  return {
    hasUnknownKey: members.some((member) => !member.isStringLiteral()),
    keys: members
      .filter((member) => member.isStringLiteral())
      .map((member) => member.value)
      .sort(),
  };
};

const keysOf = (checker, expression) => {
  if (ts.isStringLiteralLike(expression)) {
    return { hasUnknownKey: false, keys: [expression.text] };
  }

  return keysFromType(checker, checker.getTypeAtLocation(expression));
};

const propertyOfType = (checker, type, name) =>
  checker.getPropertyOfType(
    checker.getApparentType(checker.getNonNullableType(type)),
    name
  );

const isAnyType = (type) => (type.flags & ts.TypeFlags.Any) !== 0;

const NON_OBJECT_NS_FLAGS =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.VoidLike |
  ts.TypeFlags.Null |
  ts.TypeFlags.Never |
  ts.TypeFlags.Unknown |
  ts.TypeFlags.Any;

const isDestructuringTarget = (node) => {
  let current = node;

  while (current.parent) {
    const { parent } = current;

    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      ts.isSpreadElement(parent) ||
      ts.isSpreadAssignment(parent) ||
      ts.isShorthandPropertyAssignment(parent) ||
      (ts.isPropertyAssignment(parent) && parent.initializer === current) ||
      (ts.isBinaryExpression(parent) &&
        parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        parent.left === current &&
        parent.parent &&
        (ts.isArrayLiteralExpression(parent.parent) ||
          ts.isPropertyAssignment(parent.parent)))
    ) {
      current = parent;
      continue;
    }

    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      parent.right !== current
    ) {
      return true;
    }

    if (ts.isForOfStatement(parent) && parent.initializer === current) {
      return true;
    }

    return false;
  }

  return false;
};

const collectWriterReach = (program, checker, isWriterFile, safeRealpath) => {
  // Only propagate along modules that actually export a raw writer (or namespace containing one).
  const exportingFiles = new Set();
  for (const sf of program.getSourceFiles()) {
    if (sf.fileName.includes(NODE_MODULES_SEGMENT)) continue;
    const file = safeRealpath(sf.fileName);
    if (isWriterFile(sf.fileName) || isWriterFile(file)) {
      exportingFiles.add(file);
      continue;
    }
    const modSym = checker.getSymbolAtLocation(sf);
    if (!modSym) continue;
    const exports = checker.getExportsOfModule(modSym);
    for (const exp of exports) {
      if (rawSelectionWriterName(checker, exp, isWriterFile)) {
        exportingFiles.add(file);
        break;
      }
      const target = resolveTargetSymbol(checker, exp);
      if (
        target?.declarations?.some((decl) => {
          const dFile = safeRealpath(decl.getSourceFile().fileName);
          return (
            isWriterFile(decl.getSourceFile().fileName) || isWriterFile(dFile)
          );
        })
      ) {
        exportingFiles.add(file);
        break;
      }
    }
  }

  // Also include files that re-export a namespace or import from an exporting file.
  const reachable = new Set(exportingFiles);
  if (exportingFiles.size > 0) {
    for (const sf of program.getSourceFiles()) {
      if (sf.fileName.includes(NODE_MODULES_SEGMENT)) continue;
      const file = safeRealpath(sf.fileName);
      if (reachable.has(file)) continue;
      for (const stmt of sf.statements) {
        if (
          !(ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) ||
          !stmt.moduleSpecifier
        ) {
          continue;
        }
        const modSym = checker.getSymbolAtLocation(stmt.moduleSpecifier);
        if (!modSym) continue;
        const targetsWriterExport = (modSym.declarations ?? []).some((decl) =>
          exportingFiles.has(safeRealpath(decl.getSourceFile().fileName))
        );
        if (!targetsWriterExport) continue;
        if (ts.isExportDeclaration(stmt)) {
          reachable.add(file);
          break;
        }
        const clause = stmt.importClause;
        if (!clause) continue;
        if (clause.name) {
          reachable.add(file);
          break;
        }
        const bindings = clause.namedBindings;
        if (!bindings) continue;
        if (ts.isNamespaceImport(bindings)) {
          reachable.add(file);
          break;
        }
        if (ts.isNamedImports(bindings)) {
          const importsWriter = bindings.elements.some((el) => {
            const sym = checker.getSymbolAtLocation(el.name);
            return Boolean(rawSelectionWriterName(checker, sym, isWriterFile));
          });
          if (importsWriter) {
            reachable.add(file);
            break;
          }
        }
      }
    }
  }

  const rawWriterKeys = new Set(RAW_WRITERS);
  rawWriterKeys.add('default');
  for (const sf of program.getSourceFiles()) {
    if (!reachable.has(safeRealpath(sf.fileName))) continue;
    const collectKeys = (n) => {
      if (ts.isExportSpecifier(n)) {
        rawWriterKeys.add(n.name.text);
      } else if (
        ts.isPropertyAssignment(n) &&
        (ts.isIdentifier(n.name) || ts.isStringLiteralLike(n.name))
      ) {
        rawWriterKeys.add(n.name.text);
      } else if (ts.isShorthandPropertyAssignment(n)) {
        rawWriterKeys.add(n.name.text);
      }
      ts.forEachChild(n, collectKeys);
    };
    collectKeys(sf);
  }

  return { rawWriterKeys, reachable };
};

const UNSAFE_QUICK_TYPE_FLAGS =
  ts.TypeFlags.Any |
  ts.TypeFlags.Unknown |
  ts.TypeFlags.TypeParameter |
  ts.TypeFlags.Conditional |
  ts.TypeFlags.IndexedAccess |
  ts.TypeFlags.Substitution |
  ts.TypeFlags.NonPrimitive |
  ts.TypeFlags.Never;

const uninstantiateTarget = (type) =>
  type &&
  (type.flags & ts.TypeFlags.Object) !== 0 &&
  (type.objectFlags & ts.ObjectFlags.Reference) !== 0 &&
  type.target
    ? type.target
    : type;

const createQuickTypeResolver = (checker) => {
  const symbolTypeCache = new Map();
  const safeMemberCache = new Map();

  const lookupPropertyOnUninstantiated = (rawType, propName, depth = 0) => {
    if (depth > 8) return null;
    const type = uninstantiateTarget(rawType);

    if (!type) return null;
    if (
      (type.flags &
        (ts.TypeFlags.TypeParameter |
          ts.TypeFlags.Conditional |
          ts.TypeFlags.IndexedAccess |
          ts.TypeFlags.Substitution)) !==
      0
    ) {
      const constraint = checker.getBaseConstraintOfType(type);

      if (constraint && constraint !== type) {
        const hit = lookupPropertyOnUninstantiated(
          constraint,
          propName,
          depth + 1
        );

        if (hit) return hit;
      }
      if ((type.flags & ts.TypeFlags.Conditional) !== 0) {
        const rootNode = type.root?.node;

        if (rootNode && ts.isConditionalTypeNode(rootNode)) {
          const trueType = checker.getTypeFromTypeNode(rootNode.trueType);
          const falseType = checker.getTypeFromTypeNode(rootNode.falseType);
          const tProp = lookupPropertyOnUninstantiated(
            trueType,
            propName,
            depth + 1
          );
          const fProp = lookupPropertyOnUninstantiated(
            falseType,
            propName,
            depth + 1
          );

          if (tProp && !fProp && (falseType.flags & ts.TypeFlags.Any) === 0) {
            return tProp;
          }
          if (fProp && !tProp && (trueType.flags & ts.TypeFlags.Any) === 0) {
            return fProp;
          }
        }
      }

      return null;
    }
    if ((type.flags & UNSAFE_QUICK_TYPE_FLAGS) !== 0) return null;
    if (type.isIntersection()) {
      for (const member of type.types) {
        if ((member.flags & ts.TypeFlags.Conditional) !== 0) {
          const prop = lookupPropertyOnUninstantiated(
            member,
            propName,
            depth + 1
          );

          if (prop) return prop;
          continue;
        }
        const uninst = uninstantiateTarget(member);

        if ((uninst.flags & ts.TypeFlags.Object) === 0) continue;
        if ((uninst.objectFlags & ts.ObjectFlags.Mapped) !== 0) {
          const aliasName = uninst.aliasSymbol?.getName();

          if (
            (aliasName === 'Pick' || aliasName === 'Omit') &&
            uninst.aliasTypeArguments?.[0]
          ) {
            const prop = lookupPropertyOnUninstantiated(
              uninst.aliasTypeArguments[0],
              propName,
              depth + 1
            );

            if (prop) return prop;
            continue;
          }
          if (
            uninst.modifiersType &&
            (uninst.modifiersType.flags & UNSAFE_QUICK_TYPE_FLAGS) !== 0
          ) {
            continue;
          }
        }
        const prop = checker.getPropertyOfType(uninst, propName);

        if (prop) return prop;
      }

      return null;
    }

    return checker.getPropertyOfType(
      checker.getApparentType(checker.getNonNullableType(type)),
      propName
    );
  };

  const getCallableSignatures = (rawType) => {
    let type = checker.getNonNullableType(rawType);

    if ((type.flags & ts.TypeFlags.TypeParameter) !== 0) {
      const constraint = checker.getBaseConstraintOfType(type);

      if (constraint && constraint !== type) {
        type = checker.getNonNullableType(constraint);
      }
    }
    const direct = type.getCallSignatures();

    if (direct.length > 0) return direct;
    if (type.isUnion()) {
      const sigs = [];

      for (const member of type.types) {
        const memberSigs = checker
          .getNonNullableType(member)
          .getCallSignatures();

        for (const sig of memberSigs) sigs.push(sig);
      }

      return sigs;
    }

    return [];
  };

  const unwrapConstraint = (rawType) => {
    let type = checker.getNonNullableType(uninstantiateTarget(rawType));

    if ((type.flags & ts.TypeFlags.TypeParameter) !== 0) {
      const constraint = checker.getBaseConstraintOfType(type);

      if (constraint && constraint !== type) {
        type = checker.getNonNullableType(uninstantiateTarget(constraint));
      }
    }

    return type;
  };

  const getPropertyTypesOn = (
    baseTypes,
    propName,
    { allowUnionFilter = false } = {}
  ) => {
    const results = new Set();

    for (const rawBase of baseTypes) {
      const base = unwrapConstraint(rawBase);

      if (allowUnionFilter && base.isUnion()) {
        for (const member of base.types) {
          const prop = lookupPropertyOnUninstantiated(member, propName);

          if (!prop) continue;
          const decl = prop.valueDeclaration ?? prop.declarations?.[0];

          if (!decl) return null;
          results.add(
            uninstantiateTarget(checker.getTypeOfSymbolAtLocation(prop, decl))
          );
        }
        continue;
      }
      const prop = lookupPropertyOnUninstantiated(base, propName);

      if (!prop) {
        if (allowUnionFilter) continue;

        return null;
      }
      const decl = prop.valueDeclaration ?? prop.declarations?.[0];

      if (!decl) return null;
      results.add(
        uninstantiateTarget(checker.getTypeOfSymbolAtLocation(prop, decl))
      );
    }

    return results.size > 0 ? [...results] : null;
  };

  const signatureMatchesArity = (sig, argCount) => {
    const params = sig.parameters;
    let hasRest = false;
    let minRequired = 0;

    for (const p of params) {
      const decl = p.valueDeclaration ?? p.declarations?.[0];

      if (decl && ts.isParameter(decl) && decl.dotDotDotToken) {
        hasRest = true;
        break;
      }
      if (
        (p.flags & ts.SymbolFlags.Optional) === 0 &&
        !(
          decl &&
          ts.isParameter(decl) &&
          (decl.questionToken || decl.initializer)
        )
      ) {
        minRequired += 1;
      }
    }

    return argCount >= minRequired && (hasRest || argCount <= params.length);
  };

  const getContextualTypes = (node, depth) => {
    if (depth > 32 || !node.parent) return null;
    let current = node;

    while (current.parent && ts.isParenthesizedExpression(current.parent)) {
      current = current.parent;
    }

    const { parent } = current;

    if (ts.isCallExpression(parent)) {
      const argIndex = parent.arguments.indexOf(current);

      if (argIndex === -1) return null;
      const argCount = parent.arguments.length;
      const calleeTypes = getQuickUninstantiatedTypes(
        parent.expression,
        depth + 1
      );

      if (!calleeTypes || calleeTypes.length === 0) return null;
      const paramTypes = new Set();

      for (const calleeType of calleeTypes) {
        const sigs = getCallableSignatures(calleeType);

        if (sigs.length === 0) continue;
        for (const sig of sigs) {
          if (!signatureMatchesArity(sig, argCount)) continue;
          const param = sig.parameters[argIndex];

          if (!param) continue;
          const decl = param.valueDeclaration ?? param.declarations?.[0];

          if (!decl) return null;
          const paramType = checker.getTypeOfSymbolAtLocation(param, decl);

          paramTypes.add(uninstantiateTarget(paramType));
        }
      }

      return paramTypes.size > 0 ? [...paramTypes] : null;
    }

    if (
      ts.isPropertyAssignment(parent) &&
      parent.initializer === current &&
      ts.isObjectLiteralExpression(parent.parent) &&
      (ts.isIdentifier(parent.name) || ts.isStringLiteralLike(parent.name))
    ) {
      const objTypes = getContextualTypes(parent.parent, depth + 1);

      if (!objTypes) return null;

      return getPropertyTypesOn(objTypes, parent.name.text, {
        allowUnionFilter: true,
      });
    }

    if (ts.isArrayLiteralExpression(parent)) {
      const arrTypes = getContextualTypes(parent, depth + 1);

      if (!arrTypes) return null;
      const elemTypes = new Set();

      for (const arrType of arrTypes) {
        const nonNull = checker.getNonNullableType(arrType);
        const elemType = checker.getIndexTypeOfType(
          nonNull,
          ts.IndexKind.Number
        );

        if (!elemType) return null;
        elemTypes.add(uninstantiateTarget(elemType));
      }

      return elemTypes.size > 0 ? [...elemTypes] : null;
    }

    if (ts.isArrowFunction(parent) && parent.body === current) {
      const fnTypes = getContextualTypes(parent, depth + 1);

      if (!fnTypes) return null;
      const retTypes = new Set();

      for (const fnType of fnTypes) {
        const sigs = getCallableSignatures(fnType);

        if (sigs.length === 0) continue;
        for (const sig of sigs) {
          retTypes.add(uninstantiateTarget(sig.getReturnType()));
        }
      }

      return retTypes.size > 0 ? [...retTypes] : null;
    }

    if (
      ts.isReturnStatement(parent) &&
      parent.expression === current &&
      parent.parent &&
      ts.isBlock(parent.parent) &&
      (ts.isArrowFunction(parent.parent.parent) ||
        ts.isFunctionExpression(parent.parent.parent))
    ) {
      const fnTypes = getContextualTypes(parent.parent.parent, depth + 1);

      if (!fnTypes) return null;
      const retTypes = new Set();

      for (const fnType of fnTypes) {
        const sigs = getCallableSignatures(fnType);

        if (sigs.length === 0) continue;
        for (const sig of sigs) {
          retTypes.add(uninstantiateTarget(sig.getReturnType()));
        }
      }

      return retTypes.size > 0 ? [...retTypes] : null;
    }

    return null;
  };

  const getSignatureParamType = (sig, paramIndex) => {
    const params = sig.parameters;

    if (paramIndex < params.length) {
      const p = params[paramIndex];
      const pDecl = p.valueDeclaration ?? p.declarations?.[0];

      if (!pDecl) return null;
      const pType = checker.getTypeOfSymbolAtLocation(p, pDecl);

      if (ts.isParameter(pDecl) && pDecl.dotDotDotToken) {
        const nonNull = checker.getNonNullableType(pType);

        if (checker.isTupleType(nonNull) && nonNull.typeArguments?.[0]) {
          return uninstantiateTarget(nonNull.typeArguments[0]);
        }

        return null;
      }

      return uninstantiateTarget(pType);
    }
    const last = params.at(-1);
    const lastDecl = last?.valueDeclaration ?? last?.declarations?.[0];

    if (lastDecl && ts.isParameter(lastDecl) && lastDecl.dotDotDotToken) {
      const restStart = params.length - 1;
      const pType = checker.getNonNullableType(
        checker.getTypeOfSymbolAtLocation(last, lastDecl)
      );
      const tupleOffset = paramIndex - restStart;

      if (checker.isTupleType(pType) && pType.typeArguments?.[tupleOffset]) {
        return uninstantiateTarget(pType.typeArguments[tupleOffset]);
      }
    }

    return null;
  };

  const getParameterTypeFromDecl = (decl, depth) => {
    if (ts.isParameter(decl)) {
      if (decl.type) {
        return [uninstantiateTarget(checker.getTypeFromTypeNode(decl.type))];
      }
      const fn = decl.parent;

      if (!fn || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
        return null;
      }
      const paramIndex = fn.parameters.indexOf(decl);

      if (paramIndex === -1) return null;
      const fnTypes = getContextualTypes(fn, depth + 1);

      if (!fnTypes) return null;
      const paramTypes = new Set();

      for (const fnType of fnTypes) {
        const sigs = getCallableSignatures(fnType);

        if (sigs.length === 0) continue;
        for (const sig of sigs) {
          const pType = getSignatureParamType(sig, paramIndex);

          if (!pType) continue;
          paramTypes.add(pType);
        }
      }

      return paramTypes.size > 0 ? [...paramTypes] : null;
    }

    if (
      ts.isBindingElement(decl) &&
      ts.isObjectBindingPattern(decl.parent) &&
      !decl.dotDotDotToken
    ) {
      const propKey = decl.propertyName ?? decl.name;

      if (!(ts.isIdentifier(propKey) || ts.isStringLiteralLike(propKey))) {
        return null;
      }
      const parentTypes = getParameterTypeFromDecl(
        decl.parent.parent,
        depth + 1
      );

      if (!parentTypes) return null;

      return getPropertyTypesOn(parentTypes, propKey.text);
    }

    return null;
  };

  const getQuickUninstantiatedTypes = (expr, depth = 0) => {
    if (depth > 32) return null;
    let current = expr;

    while (ts.isParenthesizedExpression(current)) {
      current = current.expression;
    }

    if (ts.isCallExpression(current)) {
      const calleeTypes = getQuickUninstantiatedTypes(
        current.expression,
        depth + 1
      );

      if (!calleeTypes || calleeTypes.length === 0) return null;
      const returns = new Set();

      for (const calleeType of calleeTypes) {
        const sigs = checker.getNonNullableType(calleeType).getCallSignatures();

        if (sigs.length === 0) return null;
        for (const sig of sigs) {
          returns.add(uninstantiateTarget(sig.getReturnType()));
        }
      }

      return returns.size > 0 ? [...returns] : null;
    }

    if (ts.isPropertyAccessExpression(current)) {
      const bases = getQuickUninstantiatedTypes(current.expression, depth + 1);

      if (!bases || bases.length === 0) return null;

      return getPropertyTypesOn(bases, current.name.text);
    }

    if (ts.isIdentifier(current)) {
      const sym = checker.getSymbolAtLocation(current);

      if (!sym) return null;
      const target = resolveTargetSymbol(checker, sym);

      if (!target) return null;
      if (symbolTypeCache.has(target)) return symbolTypeCache.get(target);
      // Prevent re-entry on recursive declarations.
      symbolTypeCache.set(target, null);
      const decl = target.valueDeclaration ?? target.declarations?.[0];
      let resolved = null;

      if (decl) {
        if (
          ts.isFunctionDeclaration(decl) ||
          ts.isMethodSignature(decl) ||
          ts.isFunctionExpression(decl)
        ) {
          resolved = [
            uninstantiateTarget(
              checker.getTypeOfSymbolAtLocation(target, decl)
            ),
          ];
        } else if (
          ts.isVariableDeclaration(decl) &&
          decl.parent &&
          ts.isVariableDeclarationList(decl.parent) &&
          (decl.parent.flags & ts.NodeFlags.Const) !== 0
        ) {
          if (decl.type) {
            resolved = [
              uninstantiateTarget(checker.getTypeFromTypeNode(decl.type)),
            ];
          } else if (
            decl.initializer &&
            (ts.isCallExpression(decl.initializer) ||
              ts.isArrowFunction(decl.initializer) ||
              ts.isFunctionExpression(decl.initializer))
          ) {
            resolved =
              ts.isArrowFunction(decl.initializer) ||
              ts.isFunctionExpression(decl.initializer)
                ? [
                    uninstantiateTarget(
                      checker.getTypeOfSymbolAtLocation(target, decl)
                    ),
                  ]
                : getQuickUninstantiatedTypes(decl.initializer, depth + 1);
          }
        } else if (ts.isParameter(decl) || ts.isBindingElement(decl)) {
          resolved = getParameterTypeFromDecl(decl, depth + 1);
        }
      }
      symbolTypeCache.set(target, resolved);

      return resolved;
    }

    return null;
  };

  const isProvablySafeMember = (type, method, seen) => {
    if (!type) return false;
    if (seen.has(type)) return true;
    const cacheKey = `${method}:${type.id ?? ''}`;
    if (type.id !== undefined && safeMemberCache.has(cacheKey)) {
      return safeMemberCache.get(cacheKey);
    }
    seen.add(type);
    let safe = false;

    if ((type.flags & ts.TypeFlags.Conditional) !== 0) {
      const rootNode = type.root?.node;

      if (rootNode && ts.isConditionalTypeNode(rootNode)) {
        const tType = checker.getTypeFromTypeNode(rootNode.trueType);
        const fType = checker.getTypeFromTypeNode(rootNode.falseType);

        safe =
          isProvablySafeMember(tType, method, seen) &&
          isProvablySafeMember(fType, method, seen);
      }
    } else if (
      (type.flags & (ts.TypeFlags.Never | ts.TypeFlags.Unknown)) !==
      0
    ) {
      safe = true;
    } else if ((type.flags & UNSAFE_QUICK_TYPE_FLAGS) !== 0) {
      safe = false;
    } else if (type.isUnionOrIntersection()) {
      safe = type.types.every((m) => isProvablySafeMember(m, method, seen));
    } else if ((type.flags & ts.TypeFlags.Object) !== 0) {
      if ((type.objectFlags & ts.ObjectFlags.Mapped) !== 0) {
        const mod = type.modifiersType;
        const modSafe =
          !mod ||
          (mod.flags & ts.TypeFlags.Unknown) !== 0 ||
          isProvablySafeMember(mod, method, seen);

        if (modSafe) {
          const prop = checker.getPropertyOfType(type, method);
          const indexInfo = checker.getIndexInfoOfType(
            type,
            ts.IndexKind.String
          );
          const indexSafe =
            !indexInfo ||
            ((indexInfo.type.flags & UNSAFE_QUICK_TYPE_FLAGS) === 0 &&
              !isDOMSelectionSymbol(indexInfo.type.symbol));

          safe = (!prop || !isDOMSelectionMember(prop)) && indexSafe;
        }
      } else {
        const uninst = uninstantiateTarget(type);
        const prop = checker.getPropertyOfType(uninst, method);

        safe = !prop || !isDOMSelectionMember(prop);
      }
    } else {
      safe = true;
    }

    seen.delete(type);
    if (type.id !== undefined && seen.size === 0) {
      safeMemberCache.set(cacheKey, safe);
    }

    return safe;
  };

  const isConcreteNonSelectionForMethod = (type, method, seen = new Set()) => {
    if (!type || seen.has(type)) return false;
    seen.add(type);
    if ((type.flags & UNSAFE_QUICK_TYPE_FLAGS) !== 0) return false;
    if (type.isUnion()) {
      let hasNonNull = false;

      for (const member of type.types) {
        if (
          (member.flags &
            (ts.TypeFlags.Null |
              ts.TypeFlags.Undefined |
              ts.TypeFlags.Void)) !==
          0
        ) {
          continue;
        }
        hasNonNull = true;
        if (!isConcreteNonSelectionForMethod(member, method, seen)) {
          return false;
        }
      }

      return hasNonNull;
    }
    if (type.isIntersection()) {
      const members = type.types.map(uninstantiateTarget);
      const hasConcreteMethod = members.some((member) => {
        if ((member.flags & ts.TypeFlags.Object) === 0) return false;
        if (
          (member.objectFlags & ts.ObjectFlags.Mapped) !== 0 &&
          member.modifiersType &&
          (member.modifiersType.flags & UNSAFE_QUICK_TYPE_FLAGS) !== 0
        ) {
          return false;
        }
        const prop = checker.getPropertyOfType(member, method);

        return Boolean(prop) && !isDOMSelectionMember(prop);
      });

      if (!hasConcreteMethod) return false;

      return members.every((member) =>
        isProvablySafeMember(member, method, new Set())
      );
    }
    const uninst = uninstantiateTarget(type);

    if ((uninst.flags & ts.TypeFlags.Object) === 0) return false;
    if (
      (uninst.objectFlags & ts.ObjectFlags.Mapped) !== 0 &&
      uninst.modifiersType &&
      (uninst.modifiersType.flags & UNSAFE_QUICK_TYPE_FLAGS) !== 0
    ) {
      return false;
    }
    const prop = checker.getPropertyOfType(uninst, method);

    return Boolean(prop) && !isDOMSelectionMember(prop);
  };

  return {
    getQuickUninstantiatedTypes,
    isConcreteNonSelectionForMethod,
  };
};

const propagateImportedSymbols = (
  projectSFs,
  checker,
  safeRealpath,
  reachable,
  exportSymbols,
  scanFileExports
) => {
  const modCache = new Map();
  const moduleExportsSymbol = (modSym) => {
    let cached = modCache.get(modSym);

    if (cached !== undefined) return cached;
    cached = checker.getExportsOfModule(modSym).some((exp) => {
      const target = resolveTargetSymbol(checker, exp);

      return Boolean(target && exportSymbols.has(target));
    });
    modCache.set(modSym, cached);

    return cached;
  };

  let changed = true;

  while (changed) {
    changed = false;
    modCache.clear();
    for (const sf of projectSFs) {
      const file = safeRealpath(sf.fileName);

      if (reachable.has(file)) continue;
      for (const stmt of sf.statements) {
        if (
          !(ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) ||
          !stmt.moduleSpecifier
        ) {
          continue;
        }
        if (ts.isImportDeclaration(stmt)) {
          const clause = stmt.importClause;

          if (!clause) continue;
          if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
            const importsMatch = clause.namedBindings.elements.some((el) => {
              const target = resolveTargetSymbol(
                checker,
                checker.getSymbolAtLocation(el.name)
              );

              return Boolean(target && exportSymbols.has(target));
            });

            if (importsMatch) {
              reachable.add(file);
              scanFileExports(sf);
              changed = true;
              break;
            }
            continue;
          }
        }
        const modSym = checker.getSymbolAtLocation(stmt.moduleSpecifier);

        if (modSym && moduleExportsSymbol(modSym)) {
          reachable.add(file);
          scanFileExports(sf);
          changed = true;
          break;
        }
      }
    }
  }
};

const collectDomSelectionReach = (
  program,
  checker,
  safeRealpath,
  quickResolver
) => {
  const projectSFs = program
    .getSourceFiles()
    .filter((sf) => !sf.fileName.includes(NODE_MODULES_SEGMENT));
  const posCache = new Map();
  const negCache = new Map();

  const typeProducesDOMSelection = (
    rawType,
    polarity = 1,
    stack = new Set(),
    depth = 0
  ) => {
    if (!rawType) return false;
    const type = uninstantiateTarget(rawType);
    const cache = polarity > 0 ? posCache : negCache;
    const cached = cache.get(type);

    if (cached !== undefined) return cached;
    if (stack.has(type) || depth > 6) return false;
    if (isDOMSelectionSymbol(type.symbol)) {
      const hit = polarity > 0;

      cache.set(type, hit);

      return hit;
    }
    const symDeclFile = (
      type.symbol?.valueDeclaration ?? type.symbol?.declarations?.[0]
    )?.getSourceFile()?.fileName;

    if (symDeclFile?.includes(NODE_MODULES_SEGMENT)) {
      if (rawType.typeArguments?.length) {
        stack.add(type);
        const hit = rawType.typeArguments.some((arg) =>
          typeProducesDOMSelection(arg, polarity, stack, depth + 1)
        );

        stack.delete(type);
        if (stack.size === 0) cache.set(type, hit);

        return hit;
      }
      cache.set(type, false);

      return false;
    }
    if ((type.flags & NON_OBJECT_NS_FLAGS) !== 0) {
      cache.set(type, false);

      return false;
    }

    stack.add(type);
    let hit = false;

    if (type.isUnionOrIntersection()) {
      hit = type.types.some((member) =>
        typeProducesDOMSelection(member, polarity, stack, depth + 1)
      );
    } else {
      if (
        rawType.typeArguments?.some((arg) =>
          typeProducesDOMSelection(arg, polarity, stack, depth + 1)
        )
      ) {
        hit = true;
      }
      if (!hit) {
        for (const sig of type.getCallSignatures()) {
          if (
            typeProducesDOMSelection(
              sig.getReturnType(),
              polarity,
              stack,
              depth + 1
            )
          ) {
            hit = true;
            break;
          }
          for (const param of sig.getParameters()) {
            const decl = param.valueDeclaration ?? param.declarations?.[0];

            if (
              decl &&
              typeProducesDOMSelection(
                checker.getTypeOfSymbolAtLocation(param, decl),
                -polarity,
                stack,
                depth + 1
              )
            ) {
              hit = true;
              break;
            }
          }
          if (hit) break;
        }
      }
      if (!hit && (type.flags & ts.TypeFlags.Object) !== 0 && depth < 3) {
        for (const prop of checker.getPropertiesOfType(type)) {
          const decl = prop.valueDeclaration ?? prop.declarations?.[0];

          if (!decl) continue;
          if (decl.getSourceFile().fileName.includes(NODE_MODULES_SEGMENT)) {
            continue;
          }
          if (
            typeProducesDOMSelection(
              checker.getTypeOfSymbolAtLocation(prop, decl),
              polarity,
              stack,
              depth + 1
            )
          ) {
            hit = true;
            break;
          }
        }
      }
    }

    stack.delete(type);
    if (stack.size === 0) cache.set(type, hit);

    return hit;
  };

  const reachable = new Set();
  const exportSymbols = new Set();
  let hasAmbient = false;

  const scanFileExports = (sf) => {
    const modSym = checker.getSymbolAtLocation(sf);

    if (!modSym) {
      if (sf.isDeclarationFile) hasAmbient = true;

      return;
    }
    for (const exp of checker.getExportsOfModule(modSym)) {
      const target = resolveTargetSymbol(checker, exp);

      if (!target || exportSymbols.has(target)) continue;
      const decl = target.valueDeclaration ?? target.declarations?.[0];

      if (!decl) continue;
      if (
        ts.isVariableDeclaration(decl) &&
        !decl.type &&
        decl.initializer &&
        ts.isCallExpression(decl.initializer)
      ) {
        const quickTypes = quickResolver.getQuickUninstantiatedTypes(
          decl.initializer
        );

        if (
          quickTypes &&
          quickTypes.length > 0 &&
          quickTypes.every(
            (qt) =>
              (qt.flags & UNSAFE_QUICK_TYPE_FLAGS) === 0 &&
              !typeProducesDOMSelection(qt, 1)
          )
        ) {
          continue;
        }
      }
      if ((target.flags & ts.SymbolFlags.Value) !== 0) {
        const type = checker.getTypeOfSymbolAtLocation(target, decl);

        if (typeProducesDOMSelection(type, 1)) {
          exportSymbols.add(target);
          continue;
        }
      }
      if ((target.flags & ts.SymbolFlags.Type) !== 0) {
        const declaredType = checker.getDeclaredTypeOfSymbol(target);

        if (declaredType && typeProducesDOMSelection(declaredType, 1)) {
          exportSymbols.add(target);
        }
      }
    }
  };

  for (const sf of projectSFs) {
    if (!SEL_OR_GET_RE.test(sf.text)) continue;
    let hit = false;
    const visit = (node) => {
      if (hit) return;
      if (ts.isStringLiteralLike(node) && node.text === 'getSelection') {
        hit = true;

        return;
      }
      if (ts.isIdentifier(node)) {
        if (node.text === 'Selection') {
          if (isDOMSelectionSymbol(checker.getSymbolAtLocation(node))) {
            hit = true;

            return;
          }
        } else if (node.text === 'getSelection') {
          const { parent } = node;

          if (
            (ts.isMethodSignature(parent) ||
              ts.isMethodDeclaration(parent) ||
              ts.isPropertySignature(parent) ||
              ts.isPropertyAssignment(parent)) &&
            parent.name === node
          ) {
            return;
          }
          const sym = checker.getSymbolAtLocation(node);

          if (
            !sym ||
            sym.declarations?.some((decl) =>
              isLibDomFile(decl.getSourceFile().fileName)
            )
          ) {
            hit = true;

            return;
          }
        }
      }
      ts.forEachChild(node, visit);
    };

    visit(sf);
    if (hit) {
      reachable.add(safeRealpath(sf.fileName));
      scanFileExports(sf);
    }
  }

  if (!hasAmbient && exportSymbols.size > 0) {
    propagateImportedSymbols(
      projectSFs,
      checker,
      safeRealpath,
      reachable,
      exportSymbols,
      scanFileExports
    );
  }

  return { hasAmbient, reachable };
};

const isNonStringLiteralInitializer = (initializer) => {
  let current = initializer;

  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    if (ts.isAsExpression(current)) return false;
    current = current.expression;
  }

  return (
    ts.isArrowFunction(current) ||
    ts.isFunctionExpression(current) ||
    ts.isObjectLiteralExpression(current) ||
    ts.isArrayLiteralExpression(current) ||
    ts.isNewExpression(current) ||
    ts.isClassExpression(current) ||
    ts.isNumericLiteral(current) ||
    current.kind === ts.SyntaxKind.TrueKeyword ||
    current.kind === ts.SyntaxKind.FalseKeyword ||
    current.kind === ts.SyntaxKind.NullKeyword
  );
};

const collectWatchedKeyReach = (
  program,
  checker,
  safeRealpath,
  quickResolver
) => {
  const projectSFs = program
    .getSourceFiles()
    .filter((sf) => !sf.fileName.includes(NODE_MODULES_SEGMENT));
  const typeHasWatchedKey = (type, seen = new Set(), depth = 0) => {
    if (!type || depth > 5 || seen.has(type)) return false;
    seen.add(type);
    if (type.isStringLiteral()) {
      return METHODS.has(type.value) || RAW_WRITERS.has(type.value);
    }
    if (type.isUnionOrIntersection()) {
      return type.types.some((m) => typeHasWatchedKey(m, seen, depth + 1));
    }
    if ((type.flags & ts.TypeFlags.TypeParameter) !== 0) {
      const constraint = checker.getBaseConstraintOfType(type);

      return constraint && constraint !== type
        ? typeHasWatchedKey(constraint, seen, depth + 1)
        : false;
    }

    return false;
  };

  const reachable = new Set();
  const exportSymbols = new Set();

  const scanFileExports = (sf) => {
    const modSym = checker.getSymbolAtLocation(sf);

    if (!modSym) return;
    for (const exp of checker.getExportsOfModule(modSym)) {
      const target = resolveTargetSymbol(checker, exp);

      if (!target || exportSymbols.has(target)) continue;
      const decl = target.valueDeclaration ?? target.declarations?.[0];

      if (!decl) continue;
      if (
        ts.isFunctionDeclaration(decl) ||
        ts.isClassDeclaration(decl) ||
        ts.isInterfaceDeclaration(decl) ||
        ts.isModuleDeclaration(decl)
      ) {
        continue;
      }
      if (ts.isVariableDeclaration(decl) && !decl.type && decl.initializer) {
        if (isNonStringLiteralInitializer(decl.initializer)) continue;
        if (ts.isCallExpression(decl.initializer)) {
          const quickTypes = quickResolver.getQuickUninstantiatedTypes(
            decl.initializer
          );

          if (
            quickTypes &&
            quickTypes.length > 0 &&
            quickTypes.every(
              (qt) =>
                (qt.flags & UNSAFE_QUICK_TYPE_FLAGS) === 0 &&
                !typeHasWatchedKey(qt)
            )
          ) {
            continue;
          }
        }
      }
      if (
        (target.flags & ts.SymbolFlags.Value) !== 0 &&
        typeHasWatchedKey(checker.getTypeOfSymbolAtLocation(target, decl))
      ) {
        exportSymbols.add(target);
        continue;
      }
      if (
        (target.flags & ts.SymbolFlags.Type) !== 0 &&
        ts.isTypeAliasDeclaration(decl)
      ) {
        if (
          ts.isTypeLiteralNode(decl.type) ||
          ts.isFunctionTypeNode(decl.type) ||
          ts.isTupleTypeNode(decl.type) ||
          ts.isArrayTypeNode(decl.type) ||
          (decl.typeParameters?.length > 0 &&
            !WATCHED_KEY_SOURCE_RE.test(sf.text.slice(decl.pos, decl.end)))
        ) {
          continue;
        }
        if (ts.isTypeReferenceNode(decl.type)) {
          const refSym = resolveTargetSymbol(
            checker,
            checker.getSymbolAtLocation(decl.type.typeName)
          );
          const refDecl = refSym?.valueDeclaration ?? refSym?.declarations?.[0];

          if (
            refDecl &&
            (ts.isInterfaceDeclaration(refDecl) ||
              ts.isClassDeclaration(refDecl))
          ) {
            continue;
          }
          if (
            refDecl &&
            ts.isTypeAliasDeclaration(refDecl) &&
            !WATCHED_KEY_SOURCE_RE.test(sf.text.slice(decl.pos, decl.end))
          ) {
            const refFile = refDecl.getSourceFile();

            if (
              !WATCHED_KEY_SOURCE_RE.test(
                refFile.text.slice(refDecl.pos, refDecl.end)
              )
            ) {
              continue;
            }
          }
        }
        const dt = checker.getDeclaredTypeOfSymbol(target);

        if (dt && typeHasWatchedKey(dt)) {
          exportSymbols.add(target);
        }
      }
    }
  };

  for (const sf of projectSFs) {
    if (!WATCHED_KEY_SOURCE_RE.test(sf.text)) continue;
    reachable.add(safeRealpath(sf.fileName));
    scanFileExports(sf);
  }

  if (exportSymbols.size > 0) {
    propagateImportedSymbols(
      projectSFs,
      checker,
      safeRealpath,
      reachable,
      exportSymbols,
      scanFileExports
    );
  }

  return reachable;
};

const NON_NAMESPACE_SYMBOL_FLAGS =
  ts.SymbolFlags.Function |
  ts.SymbolFlags.Class |
  ts.SymbolFlags.RegularEnum |
  ts.SymbolFlags.ConstEnum |
  ts.SymbolFlags.EnumMember |
  ts.SymbolFlags.Method |
  ts.SymbolFlags.Constructor |
  ts.SymbolFlags.Interface |
  ts.SymbolFlags.TypeAlias |
  ts.SymbolFlags.TypeParameter;

const createCheckContext = (program, checker, isWriterFile, safeRealpath) => {
  const quickResolver = createQuickTypeResolver(checker);
  const { rawWriterKeys, reachable: writerReachableFiles } = collectWriterReach(
    program,
    checker,
    isWriterFile,
    safeRealpath
  );
  const {
    hasAmbient: hasAmbientDomSelection,
    reachable: domSelectionReachableFiles,
  } = collectDomSelectionReach(program, checker, safeRealpath, quickResolver);
  const watchedKeyReachableFiles = collectWatchedKeyReach(
    program,
    checker,
    safeRealpath,
    quickResolver
  );
  const rawWriterBySymbol = new Map();
  const rawWriterNsBySymbol = new Map();
  const domSelectionByType = new Map();
  const rawWriterNsByType = new Map();
  const assignmentTargetByLiteral = new Map();

  const rawWriterName = (symbol) => {
    if (!symbol) return null;
    if (rawWriterBySymbol.has(symbol)) return rawWriterBySymbol.get(symbol);
    const result = rawSelectionWriterName(checker, symbol, isWriterFile);
    rawWriterBySymbol.set(symbol, result);
    return result;
  };

  const isDOMSelection = (type) => {
    if (!type || (type.flags & NON_OBJECT_NS_FLAGS) !== 0) return false;
    if (domSelectionByType.has(type)) return domSelectionByType.get(type);
    const apparent = checker.getApparentType(checker.getNonNullableType(type));
    let hit = false;
    for (const name of METHODS) {
      const symbol = checker.getPropertyOfType(apparent, name);
      if (symbol && isDOMSelectionMember(symbol)) {
        hit = true;
        break;
      }
    }
    domSelectionByType.set(type, hit);
    return hit;
  };

  const isRawWriterNamespace = (type) => {
    if (!type || (type.flags & NON_OBJECT_NS_FLAGS) !== 0) return false;
    if (rawWriterNsByType.has(type)) return rawWriterNsByType.get(type);
    const apparent = checker.getApparentType(checker.getNonNullableType(type));
    const hit = checker
      .getPropertiesOfType(apparent)
      .some((symbol) => !!rawWriterName(symbol));
    rawWriterNsByType.set(type, hit);
    return hit;
  };

  const assignmentTarget = (literal) => {
    if (!isDestructuringTarget(literal)) return null;
    if (assignmentTargetByLiteral.has(literal)) {
      return assignmentTargetByLiteral.get(literal);
    }
    const result = getAssignmentTargetType(checker, literal);
    assignmentTargetByLiteral.set(literal, result);
    return result;
  };

  const isRawWriterNamespaceForIdentifier = (node, symbol) => {
    if (symbol) {
      if (rawWriterNsBySymbol.has(symbol)) {
        return rawWriterNsBySymbol.get(symbol);
      }
      if (
        (symbol.flags & NON_NAMESPACE_SYMBOL_FLAGS) !== 0 &&
        (symbol.flags &
          (ts.SymbolFlags.Alias |
            ts.SymbolFlags.ValueModule |
            ts.SymbolFlags.NamespaceModule |
            ts.SymbolFlags.Variable)) ===
          0
      ) {
        rawWriterNsBySymbol.set(symbol, false);
        return false;
      }
      const type = checker.getTypeAtLocation(node);
      const hit = isRawWriterNamespace(type);
      // Only cache symbols whose declared type cannot narrow differently across locations.
      const decl = symbol.valueDeclaration ?? symbol.declarations?.[0];
      const isControlFlowNarrowable =
        decl &&
        (ts.isVariableDeclaration(decl) || ts.isParameter(decl)) &&
        !ts.isNamespaceImport(decl);
      if (!isControlFlowNarrowable || !hit) {
        rawWriterNsBySymbol.set(symbol, hit);
      }
      return hit;
    }
    return isRawWriterNamespace(checker.getTypeAtLocation(node));
  };

  return {
    assignmentTarget,
    domSelectionReachableFiles,
    hasAmbientDomSelection,
    isConcreteNonSelectionForMethod:
      quickResolver.isConcreteNonSelectionForMethod,
    isDOMSelection,
    isRawWriterNamespace,
    isRawWriterNamespaceForIdentifier,
    getQuickUninstantiatedTypes: quickResolver.getQuickUninstantiatedTypes,
    rawWriterKeys,
    rawWriterName,
    watchedKeyReachableFiles,
    writerReachableFiles,
  };
};

const readOfRawWriterType = (ctx, name, type, symbol) => {
  const writer = ctx.rawWriterName(symbol);

  if (writer) return { kind: 'raw-writer', method: writer };

  return RAW_WRITERS.has(name) && type && isAnyType(type)
    ? { kind: 'untyped', method: name }
    : null;
};

const getIterableElementType = (checker, type, index = null) => {
  const nonNull = checker.getNonNullableType(type);

  if (
    index !== null &&
    checker.isTupleType(nonNull) &&
    nonNull.typeArguments?.[index]
  ) {
    return nonNull.typeArguments[index];
  }

  const numberIndexed = checker.getIndexTypeOfType(
    nonNull,
    ts.IndexKind.Number
  );

  if (numberIndexed) return numberIndexed;

  const iteratorSymbol = checker
    .getPropertiesOfType(checker.getApparentType(nonNull))
    .find((symbol) => symbol.getName() === '__@iterator');

  if (!iteratorSymbol) return null;

  const iteratorFnType = checker.getTypeOfSymbolAtLocation(
    iteratorSymbol,
    iteratorSymbol.valueDeclaration ?? iteratorSymbol.declarations?.[0]
  );
  const callSignature = iteratorFnType.getCallSignatures()[0];
  const iteratorType = callSignature?.getReturnType();
  const nextSymbol = iteratorType
    ? propertyOfType(checker, iteratorType, 'next')
    : null;
  const nextReturn = nextSymbol
    ? checker
        .getTypeOfSymbolAtLocation(
          nextSymbol,
          nextSymbol.valueDeclaration ?? nextSymbol.declarations?.[0]
        )
        .getCallSignatures()[0]
        ?.getReturnType()
    : null;
  const valueSymbol = nextReturn
    ? propertyOfType(checker, nextReturn, 'value')
    : null;

  return valueSymbol
    ? checker.getTypeOfSymbolAtLocation(
        valueSymbol,
        valueSymbol.valueDeclaration ?? valueSymbol.declarations?.[0]
      )
    : null;
};

const getAssignmentTargetType = (checker, target) => {
  let current = target;

  while (current.parent && ts.isParenthesizedExpression(current.parent)) {
    current = current.parent;
  }

  const { parent } = current;

  if (!parent) return null;
  if (
    ts.isBinaryExpression(parent) &&
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    parent.left === current
  ) {
    return checker.getTypeAtLocation(parent.right);
  }
  if (
    ts.isPropertyAssignment(parent) &&
    parent.initializer === current &&
    ts.isObjectLiteralExpression(parent.parent)
  ) {
    const parentType = getAssignmentTargetType(checker, parent.parent);

    if (!parentType) return null;
    if (ts.isIdentifier(parent.name) || ts.isStringLiteralLike(parent.name)) {
      const symbol = propertyOfType(checker, parentType, parent.name.text);

      return symbol ? checker.getTypeOfSymbolAtLocation(symbol, parent) : null;
    }

    return null;
  }
  if (ts.isArrayLiteralExpression(parent)) {
    const index = parent.elements.indexOf(current);

    if (index === -1) return null;

    const arrayType = getAssignmentTargetType(checker, parent);

    return arrayType ? getIterableElementType(checker, arrayType, index) : null;
  }
  if (ts.isForOfStatement(parent) && parent.initializer === current) {
    return getIterableElementType(
      checker,
      checker.getTypeAtLocation(parent.expression)
    );
  }

  return null;
};

const readOfMethodType = (method, type, symbol) => {
  if (symbol) {
    return isDOMSelectionMember(symbol) ? { kind: 'selection', method } : null;
  }

  return isAnyType(type) ? { kind: 'untyped', method } : null;
};

const readsFromKeysOnType = (checker, ctx, type, keys, hasUnknownKey) => {
  const reads = keys
    .filter((key) => METHODS.has(key))
    .map((key) =>
      readOfMethodType(key, type, propertyOfType(checker, type, key))
    )
    .filter(Boolean);
  const writerReads = keys
    .map((key) =>
      readOfRawWriterType(ctx, key, type, propertyOfType(checker, type, key))
    )
    .filter(Boolean);
  const results = [...reads, ...writerReads];

  if (hasUnknownKey && ctx.isDOMSelection(type)) {
    results.push({ kind: 'computed-key', method: null });
  }
  if (hasUnknownKey && ctx.isRawWriterNamespace(type)) {
    results.push({ kind: 'raw-writer-computed-key', method: null });
  }

  return results;
};

const isCandidateKey = (ctx, keyName, fileHasWriterReach) =>
  METHODS.has(keyName) ||
  RAW_WRITERS.has(keyName) ||
  (fileHasWriterReach && ctx.rawWriterKeys.has(keyName));

const isObviouslyNonAnyTypeNode = (typeNode) => {
  if (!typeNode) return false;
  if (
    ts.isArrayTypeNode(typeNode) ||
    ts.isTupleTypeNode(typeNode) ||
    ts.isTypeLiteralNode(typeNode) ||
    ts.isFunctionTypeNode(typeNode) ||
    typeNode.kind === ts.SyntaxKind.StringKeyword ||
    typeNode.kind === ts.SyntaxKind.NumberKeyword ||
    typeNode.kind === ts.SyntaxKind.BooleanKeyword
  ) {
    return true;
  }
  if (ts.isTypeOperatorNode(typeNode)) {
    return isObviouslyNonAnyTypeNode(typeNode.type);
  }
  if (ts.isParenthesizedTypeNode(typeNode)) {
    return isObviouslyNonAnyTypeNode(typeNode.type);
  }
  if (ts.isTypeReferenceNode(typeNode) && ts.isIdentifier(typeNode.typeName)) {
    const name = typeNode.typeName.text;

    if (
      name === 'Array' ||
      name === 'ReadonlyArray' ||
      name === 'Record' ||
      name === 'Map' ||
      name === 'Set'
    ) {
      return true;
    }
  }

  return false;
};

const isObviouslyNonAnyExpression = (checker, expr, depth = 0) => {
  if (depth > 4) return false;
  let current = expr;

  while (ts.isParenthesizedExpression(current)) {
    current = current.expression;
  }

  if (
    ts.isArrayLiteralExpression(current) ||
    ts.isObjectLiteralExpression(current) ||
    ts.isStringLiteralLike(current) ||
    ts.isTemplateExpression(current)
  ) {
    return true;
  }

  if (
    ts.isCallExpression(current) &&
    ts.isPropertyAccessExpression(current.expression) &&
    (current.expression.name.text === 'sort' ||
      current.expression.name.text === 'slice' ||
      current.expression.name.text === 'filter' ||
      current.expression.name.text === 'map' ||
      current.expression.name.text === 'concat') &&
    isObviouslyNonAnyExpression(
      checker,
      current.expression.expression,
      depth + 1
    )
  ) {
    return true;
  }

  if (ts.isIdentifier(current)) {
    const sym = checker.getSymbolAtLocation(current);
    const decl = sym?.valueDeclaration ?? sym?.declarations?.[0];

    if (!decl) return false;
    if (
      (ts.isParameter(decl) || ts.isVariableDeclaration(decl)) &&
      isObviouslyNonAnyTypeNode(decl.type)
    ) {
      return true;
    }
    if (
      ts.isVariableDeclaration(decl) &&
      !decl.type &&
      decl.initializer &&
      decl.parent &&
      ts.isVariableDeclarationList(decl.parent) &&
      (decl.parent.flags & ts.NodeFlags.Const) !== 0 &&
      isObviouslyNonAnyExpression(checker, decl.initializer, depth + 1)
    ) {
      return true;
    }
  }

  return false;
};

const isObviouslyNumericIdentifier = (checker, expr) => {
  if (!ts.isIdentifier(expr)) return false;
  const sym = checker.getSymbolAtLocation(expr);
  const decl = sym?.valueDeclaration ?? sym?.declarations?.[0];

  if (!decl) return false;
  if (
    (ts.isParameter(decl) || ts.isVariableDeclaration(decl)) &&
    decl.type?.kind === ts.SyntaxKind.NumberKeyword
  ) {
    return true;
  }
  if (
    ts.isVariableDeclaration(decl) &&
    !decl.type &&
    decl.initializer &&
    isSyntacticallyNumeric(decl.initializer)
  ) {
    return true;
  }
  // Parameter 1 of Array.from(iterable, (item, index) => ...) is always number.
  if (
    ts.isParameter(decl) &&
    !decl.type &&
    decl.parent &&
    (ts.isArrowFunction(decl.parent) || ts.isFunctionExpression(decl.parent)) &&
    decl.parent.parameters[1] === decl &&
    decl.parent.parent &&
    ts.isCallExpression(decl.parent.parent) &&
    ts.isPropertyAccessExpression(decl.parent.parent.expression) &&
    ts.isIdentifier(decl.parent.parent.expression.expression) &&
    decl.parent.parent.expression.expression.text === 'Array' &&
    decl.parent.parent.expression.name.text === 'from' &&
    decl.parent.parent.arguments[1] === decl.parent &&
    checker
      .getSymbolAtLocation(decl.parent.parent.expression.expression)
      ?.declarations?.some((d) =>
        path.basename(d.getSourceFile().fileName).startsWith('lib.')
      )
  ) {
    return true;
  }

  return false;
};

const readsOf = (checker, ctx, node, fileFlags) => {
  const { fileHasDomSelReach, fileHasWatchedKeyReach, fileHasWriterReach } =
    fileFlags;

  if (ts.isIdentifier(node) && isValueIdentifierReference(node)) {
    if (!fileHasWriterReach) return [];
    const symbol = checker.getSymbolAtLocation(node);
    const writer = ctx.rawWriterName(symbol);

    if (writer) return [{ kind: 'raw-writer', method: writer }];

    if (
      !isDirectlyInspectedNamespacePosition(node) &&
      ctx.isRawWriterNamespaceForIdentifier(node, symbol)
    ) {
      return [{ kind: 'raw-writer-namespace', method: node.text }];
    }

    return [];
  }
  if (
    ts.isShorthandPropertyAssignment(node) &&
    ts.isObjectLiteralExpression(node.parent)
  ) {
    const targetType = ctx.assignmentTarget(node.parent);

    if (targetType) {
      const keyName = node.name.text;
      if (!isCandidateKey(ctx, keyName, fileHasWriterReach)) return [];
      return readsFromKeysOnType(checker, ctx, targetType, [keyName], false);
    }

    if (!fileHasWriterReach) return [];

    const valueSymbol = checker.getShorthandAssignmentValueSymbol(node);
    const writer = ctx.rawWriterName(valueSymbol);

    if (writer) return [{ kind: 'raw-writer', method: writer }];

    const valueType = valueSymbol
      ? checker.getTypeOfSymbolAtLocation(valueSymbol, node)
      : null;

    return valueType && ctx.isRawWriterNamespace(valueType)
      ? [{ kind: 'raw-writer-namespace', method: node.name.text }]
      : [];
  }
  if (
    ts.isPropertyAssignment(node) &&
    ts.isObjectLiteralExpression(node.parent)
  ) {
    const targetType = ctx.assignmentTarget(node.parent);

    if (!targetType) return [];

    const isComputed = ts.isComputedPropertyName(node.name);
    if (!isComputed) {
      const keyName =
        ts.isIdentifier(node.name) || ts.isStringLiteralLike(node.name)
          ? node.name.text
          : null;
      if (!keyName || !isCandidateKey(ctx, keyName, fileHasWriterReach)) {
        return [];
      }
      return readsFromKeysOnType(checker, ctx, targetType, [keyName], false);
    }

    const { hasUnknownKey, keys } = keysOf(checker, node.name.expression);

    return readsFromKeysOnType(checker, ctx, targetType, keys, hasUnknownKey);
  }
  if (ts.isPropertyAccessExpression(node)) {
    const name = node.name.text;
    const isMethod = METHODS.has(name);
    const isPossibleWriter =
      RAW_WRITERS.has(name) ||
      (fileHasWriterReach && ctx.rawWriterKeys.has(name));
    if (!isMethod && !isPossibleWriter) return [];

    if (isMethod && !isPossibleWriter && !fileHasDomSelReach) {
      const quickTypes = ctx.getQuickUninstantiatedTypes(node.expression);

      if (
        quickTypes &&
        quickTypes.length > 0 &&
        quickTypes.every((type) =>
          ctx.isConcreteNonSelectionForMethod(type, name)
        )
      ) {
        return [];
      }
    }

    const symbol = checker.getSymbolAtLocation(node.name);
    let receiverType = null;
    const getReceiverType = () => {
      receiverType ??= checker.getTypeAtLocation(node.expression);

      return receiverType;
    };

    if (isMethod) {
      if (symbol) {
        if (isDOMSelectionMember(symbol)) {
          return [{ kind: 'selection', method: name }];
        }
      } else if (isAnyType(getReceiverType())) {
        return [{ kind: 'untyped', method: name }];
      }
    }

    if (isPossibleWriter && !isInsideTypePosition(node)) {
      const writer = ctx.rawWriterName(symbol);

      if (writer) return [{ kind: 'raw-writer', method: writer }];
      if (RAW_WRITERS.has(name) && !symbol && isAnyType(getReceiverType())) {
        return [{ kind: 'untyped', method: name }];
      }
    }

    return [];
  }
  if (ts.isElementAccessExpression(node)) {
    const arg = node.argumentExpression;

    if (isSyntacticallyNumeric(arg)) return [];
    if (ts.isStringLiteralLike(arg)) {
      const keyName = arg.text;
      if (!isCandidateKey(ctx, keyName, fileHasWriterReach)) return [];
      return readsFromKeysOnType(
        checker,
        ctx,
        checker.getTypeAtLocation(node.expression),
        [keyName],
        false
      );
    }
    if (!fileHasDomSelReach && !fileHasWriterReach) {
      if (!fileHasWatchedKeyReach) return [];
      if (isObviouslyNumericIdentifier(checker, arg)) return [];
      if (isObviouslyNonAnyExpression(checker, node.expression)) return [];
    }
    const argType = checker.getTypeAtLocation(arg);
    const argConstraint = checker.getBaseConstraintOfType(argType) ?? argType;
    if ((argConstraint.flags & ts.TypeFlags.NumberLike) !== 0) return [];
    const { hasUnknownKey, keys } = keysFromType(checker, argType);
    if (
      !hasUnknownKey &&
      !keys.some((k) => isCandidateKey(ctx, k, fileHasWriterReach))
    ) {
      return [];
    }
    if (
      !fileHasDomSelReach &&
      !fileHasWriterReach &&
      !keys.some((k) => METHODS.has(k) || RAW_WRITERS.has(k))
    ) {
      return [];
    }

    return readsFromKeysOnType(
      checker,
      ctx,
      checker.getTypeAtLocation(node.expression),
      keys,
      hasUnknownKey
    );
  }
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
    const key = node.propertyName ?? node.name;
    if (!ts.isComputedPropertyName(key)) {
      const keyName =
        ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? key.text : null;
      if (!keyName || !isCandidateKey(ctx, keyName, fileHasWriterReach)) {
        return [];
      }
      return readsFromKeysOnType(
        checker,
        ctx,
        checker.getTypeAtLocation(node.parent),
        [keyName],
        false
      );
    }
    if (!fileHasDomSelReach && !fileHasWriterReach && !fileHasWatchedKeyReach) {
      return [];
    }
    const { hasUnknownKey, keys } = keysOf(checker, key.expression);

    return readsFromKeysOnType(
      checker,
      ctx,
      checker.getTypeAtLocation(node.parent),
      keys,
      hasUnknownKey
    );
  }

  return [];
};

const functionName = (node) => {
  if (
    (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) &&
    node.name
  ) {
    return node.name.getText();
  }
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    const { parent } = node;

    if (
      (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) &&
      !ts.isBindingPattern(parent.name)
    ) {
      return parent.name.getText();
    }
  }

  return null;
};

const enclosingFunction = (node) => {
  for (let current = node.parent; current; current = current.parent) {
    const name = functionName(current);

    if (name) return name;
  }

  return null;
};

const isRawWriterKind = (kind) =>
  kind === 'raw-writer' ||
  kind === 'raw-writer-computed-key' ||
  kind === 'raw-writer-namespace';

export const findSelectionWrites = ({ files, options, root }) => {
  const safeRealpath = createSafeRealpath();
  const program = ts.createProgram(files, { ...options, noEmit: true });
  const checker = program.getTypeChecker();
  const isWriterFile = createRawSelectionWriterMatcher(root, safeRealpath);
  const ctx = createCheckContext(program, checker, isWriterFile, safeRealpath);
  const found = [];

  if (
    !program
      .getSourceFiles()
      .some((file) => path.basename(file.fileName) === 'lib.dom.d.ts')
  ) {
    throw new Error('lib.dom.d.ts is not in the program');
  }

  for (const fileName of files) {
    const file = program.getSourceFile(fileName);
    const relative = path.relative(root, fileName).split(path.sep).join('/');

    if (!file) throw new Error(`${relative}: not in the program`);

    const realFile = safeRealpath(file.fileName);
    const fileHasWriterReach = ctx.writerReachableFiles.has(realFile);
    const fileHasDomSelReach =
      ctx.hasAmbientDomSelection ||
      ctx.domSelectionReachableFiles.has(realFile);
    const fileHasWatchedKeyReach = ctx.watchedKeyReachableFiles.has(realFile);

    if (
      !fileHasWriterReach &&
      !fileHasDomSelReach &&
      !fileHasWatchedKeyReach &&
      !WATCHED_WORD_RE.test(file.text)
    ) {
      continue;
    }

    const fileFlags = {
      fileHasDomSelReach,
      fileHasWatchedKeyReach,
      fileHasWriterReach,
    };
    const visit = (node) => {
      for (const read of readsOf(checker, ctx, node, fileFlags)) {
        const { line, character } = file.getLineAndCharacterOfPosition(
          node.getStart()
        );
        const fn = enclosingFunction(node);
        const table = isRawWriterKind(read.kind)
          ? WRITER_EXCEPTIONS
          : EXCEPTIONS;

        found.push({
          column: character + 1,
          exception: table.find(
            (exception) => exception.file === relative && exception.fn === fn
          ),
          file: relative,
          fn,
          kind: read.kind,
          line: line + 1,
          method: read.method,
        });
      }

      ts.forEachChild(node, visit);
    };

    visit(file);
  }

  return found;
};

const readTsconfig = (repoRoot) => {
  const { config, error } = ts.readConfigFile(
    path.join(repoRoot, 'tsconfig.json'),
    (file) => ts.sys.readFile(file)
  );

  if (error) {
    throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'));
  }

  const parsed = ts.parseJsonConfigFileContent(config, ts.sys, repoRoot);

  if (parsed.errors.length > 0) {
    throw new Error(
      parsed.errors
        .map((diagnostic) =>
          ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
        )
        .join('\n')
    );
  }

  return parsed.options;
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const rootArgument = process.argv.indexOf('--root');
  const repoRoot =
    rootArgument === -1
      ? path.resolve(import.meta.dirname, '../..')
      : path.resolve(process.argv[rootArgument + 1]);
  const packagesRoot = path.join(repoRoot, 'packages');
  const listed = readdirSync(packagesRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !TEST_PACKAGES.has(entry.name))
    .map((entry) => path.join(packagesRoot, entry.name, 'src'))
    .filter((sourceRoot) => existsSync(sourceRoot))
    .flatMap(listSourceFiles);
  const files = listed.filter((file) => SOURCE_FILE.test(file));
  const found = findSelectionWrites({
    files,
    options: readTsconfig(repoRoot),
    root: repoRoot,
  });
  const scripts = listed
    .filter((file) => REFUSED_SCRIPT_FILE.test(file))
    .map(
      (file) =>
        `${path.relative(repoRoot, file).split(path.sep).join('/')}: a JavaScript file in src; write it in TypeScript so the check can read its types.`
    );
  const problems = found
    .filter((finding) => !finding.exception)
    .map(({ column, file, kind, line, method }) => {
      const at = `${file}:${line}:${column}`;

      if (kind === 'computed-key') {
        return `${at}: a Selection member read by a computed key; name the method so the check can see it.`;
      }
      if (kind === 'raw-writer-computed-key') {
        return `${at}: a raw selection-writes member read by a computed key; write through writeEditableDOMSelection or clearEditableDOMSelection (plitejs dom/plugin/dom-root-runtime.ts).`;
      }
      if (kind === 'raw-writer-namespace') {
        return `${at}: namespace ${method} containing raw selection writers passed as a value; import the non-writer helpers directly instead.`;
      }
      if (kind === 'raw-writer') {
        return `${at}: raw ${method}; write through writeEditableDOMSelection or clearEditableDOMSelection (plitejs dom/plugin/dom-root-runtime.ts).`;
      }

      return kind === 'selection'
        ? `${at}: Selection.${method}; write through writeEditableDOMSelection or clearEditableDOMSelection (plitejs dom/plugin/dom-root-runtime.ts) or read a range copy with readDOMSelectionRange (plitejs dom/utils/selection-writes.ts).`
        : `${at}: ${method} on an any; type the object so the check can tell a Selection or raw writer from another value.`;
    })
    .concat(scripts);
  const stale = [...EXCEPTIONS, ...WRITER_EXCEPTIONS]
    .filter(
      (exception) => !found.some((finding) => finding.exception === exception)
    )
    .map(
      ({ file, fn }) =>
        `${file}: the exception for ${fn} matches no selection read or raw writer; delete it.`
    );

  if (problems.length + stale.length > 0) {
    console.error([...problems, ...stale].join('\n'));
    console.error(
      `check-selection-writes: ${problems.length + stale.length} finding(s)`
    );
    process.exit(1);
  }

  const selectionReads = found.filter((f) => !isRawWriterKind(f.kind)).length;
  const rawWriterReads = found.length - selectionReads;

  console.info(
    `check-selection-writes: ${files.length} files, ${selectionReads} Selection reads and ${rawWriterReads} raw writer calls, all inside the ${EXCEPTIONS.length + WRITER_EXCEPTIONS.length} exceptions.`
  );
}
