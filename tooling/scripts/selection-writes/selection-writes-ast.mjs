// TypeScript 7 exposes its checker only under `typescript/unstable/*`, so this
// gate uses the stable TypeScript 6 API.
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
export const ts = require('@typescript/typescript6');

export const METHODS = new Set([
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

export const EXCEPTIONS = [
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
  {
    file: 'packages/plitejs/src/dom/mount/mounted-selection-writes.ts',
    fn: 'writeMountedDOMSelection',
    reason:
      'Zero-core mounted-editor DOM selection writer avoiding shadow-dom/readback overhead.',
  },
  {
    file: 'packages/plitejs/src/dom/mount/mounted-selection-writes.ts',
    fn: 'clearMountedDOMSelection',
    reason:
      'Zero-core mounted-editor DOM selection clear gate avoiding shadow-dom/readback overhead.',
  },
  {
    file: 'packages/platejs/src/vnext/dom/selection-writes.ts',
    fn: 'writeEditableDOMSelection',
    reason:
      'Editable-scoped DOM selection write gate for Zero-Bridge platejs vNext.',
  },
  {
    file: 'packages/platejs/src/vnext/dom/selection-writes.ts',
    fn: 'readDOMSelectionRange',
    reason:
      'Hands vNext DOM readers a detached clone of the live DOM selection range.',
  },
  {
    file: 'packages/platejs/src/vnext/dom/selection-writes.ts',
    fn: 'clearDOMSelection',
    reason:
      'Central DOM selection range-clearing helper in the single vNext DOM selection owner.',
  },
  {
    file: 'packages/platejs/src/vnext/dom/selection-writes.ts',
    fn: 'writeDOMSelectionPoints',
    reason:
      'Central DOM selection point writer in the single vNext DOM selection owner.',
  },
  {
    file: 'packages/platejs/src/vnext/dom/selection-writes.ts',
    fn: 'writeDOMSelectionRange',
    reason:
      'Central DOM selection range writer in the single vNext DOM selection owner.',
  },
  {
    file: 'packages/platejs/src/vnext/dom/selection-writes.ts',
    fn: 'modifyDOMSelection',
    reason:
      'Central DOM selection modify helper in the single vNext DOM selection owner.',
  },
];

export const RAW_WRITERS = new Set(['changeDOMSelection']);

export const WRITER_EXCEPTIONS = [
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

const WATCHED_MEMBERS = [...METHODS, ...RAW_WRITERS].join('|');

export const WATCHED_WORD_RE = new RegExp(`\\b(?:${WATCHED_MEMBERS})\\b`, 'u');
export const WATCHED_KEY_SOURCE_RE = new RegExp(
  `(?:['"\`](?:${WATCHED_MEMBERS})['"\`]|\\bkeyof\\b)`,
  'u'
);
export const SEL_OR_GET_RE = /\b(?:Selection|getSelection)\b/u;
export const NODE_MODULES_SEGMENT = `${path.sep}node_modules${path.sep}`;

export const NON_OBJECT_NS_FLAGS =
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

export const UNSAFE_QUICK_TYPE_FLAGS =
  ts.TypeFlags.Any |
  ts.TypeFlags.Unknown |
  ts.TypeFlags.TypeParameter |
  ts.TypeFlags.Conditional |
  ts.TypeFlags.IndexedAccess |
  ts.TypeFlags.Substitution |
  ts.TypeFlags.NonPrimitive |
  ts.TypeFlags.Never;

export const NON_NAMESPACE_SYMBOL_FLAGS =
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

const NUMERIC_PREFIX_OPS = new Set([
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.TildeToken,
  ts.SyntaxKind.PlusPlusToken,
  ts.SyntaxKind.MinusMinusToken,
]);

export const unwrapParens = (node) => {
  let current = node;

  while (ts.isParenthesizedExpression(current)) current = current.expression;

  return current;
};

export const unwrapParentParens = (node) => {
  let current = node;

  while (current.parent && ts.isParenthesizedExpression(current.parent)) {
    current = current.parent;
  }

  return current;
};

export const getPrimaryDecl = (symbol) =>
  symbol?.valueDeclaration ?? symbol?.declarations?.[0];

export const getStaticNameText = (node) =>
  ts.isIdentifier(node) || ts.isStringLiteralLike(node) ? node.text : null;

export const getProjectSourceFiles = (program) =>
  program
    .getSourceFiles()
    .filter((sf) => !sf.fileName.includes(NODE_MODULES_SEGMENT));

export const uninstantiateTarget = (type) =>
  type &&
  (type.flags & ts.TypeFlags.Object) !== 0 &&
  (type.objectFlags & ts.ObjectFlags.Reference) !== 0 &&
  type.target
    ? type.target
    : type;

export const isSyntacticallyNumeric = (expression) => {
  const current = unwrapParens(expression);

  if (ts.isNumericLiteral(current) || ts.isPostfixUnaryExpression(current)) {
    return true;
  }
  if (ts.isPrefixUnaryExpression(current)) {
    return NUMERIC_PREFIX_OPS.has(current.operator);
  }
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

export const createSafeRealpath = () => {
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

export const createRawSelectionWriterMatcher = (root, safeRealpath) => {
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

export const isLibDomFile = (fileName) =>
  path.basename(fileName) === 'lib.dom.d.ts';

export const isDOMSelectionSymbol = (symbol) =>
  symbol?.declarations?.some(
    (declaration) =>
      ts.isInterfaceDeclaration(declaration) &&
      declaration.name.text === 'Selection' &&
      isLibDomFile(declaration.getSourceFile().fileName)
  ) ?? false;

export const isDOMSelectionMember = (symbol) =>
  symbol.declarations?.some(
    (declaration) =>
      ts.isInterfaceDeclaration(declaration.parent) &&
      declaration.parent.name.text === 'Selection' &&
      isLibDomFile(declaration.getSourceFile().fileName)
  ) ?? false;

export const resolveTargetSymbol = (checker, symbol) => {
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

export const rawSelectionWriterName = (checker, symbol, isWriterFile) => {
  const target = resolveTargetSymbol(checker, symbol);

  if (!target || !RAW_WRITERS.has(target.getName())) return null;

  return target.declarations?.some((declaration) =>
    isWriterFile(declaration.getSourceFile().fileName)
  )
    ? target.getName()
    : null;
};

export const isInsideTypePosition = (node) => {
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

export const isValueIdentifierReference = (node) => {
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

const isDestructuringPatternExpression = (node) => {
  const current = unwrapParens(node);

  return (
    ts.isObjectLiteralExpression(current) ||
    ts.isArrayLiteralExpression(current) ||
    ts.isVariableDeclarationList(current)
  );
};

export const isDirectlyInspectedNamespacePosition = (node) => {
  const current = unwrapParentParens(node);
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

  return (
    ts.isForOfStatement(parent) &&
    parent.expression === current &&
    isDestructuringPatternExpression(parent.initializer)
  );
};

export const isDestructuringTarget = (node) => {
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

    return ts.isForOfStatement(parent) && parent.initializer === current;
  }

  return false;
};

export const keysFromType = (checker, type) => {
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

export const keysOf = (checker, expression) =>
  ts.isStringLiteralLike(expression)
    ? { hasUnknownKey: false, keys: [expression.text] }
    : keysFromType(checker, checker.getTypeAtLocation(expression));

export const propertyOfType = (checker, type, name) =>
  checker.getPropertyOfType(
    checker.getApparentType(checker.getNonNullableType(type)),
    name
  );

export const isAnyType = (type) => (type.flags & ts.TypeFlags.Any) !== 0;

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

export const enclosingFunction = (node) => {
  for (let current = node.parent; current; current = current.parent) {
    const name = functionName(current);

    if (name) return name;
  }

  return null;
};

export const isRawWriterKind = (kind) =>
  kind === 'raw-writer' ||
  kind === 'raw-writer-computed-key' ||
  kind === 'raw-writer-namespace';
