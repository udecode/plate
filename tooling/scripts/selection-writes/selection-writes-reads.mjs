import path from 'node:path';

import {
  METHODS,
  RAW_WRITERS,
  getPrimaryDecl,
  getStaticNameText,
  isAnyType,
  isDOMSelectionMember,
  isDirectlyInspectedNamespacePosition,
  isInsideTypePosition,
  isSyntacticallyNumeric,
  isValueIdentifierReference,
  keysFromType,
  keysOf,
  propertyOfType,
  ts,
  unwrapParens,
  unwrapParentParens,
} from './selection-writes-ast.mjs';

const ARRAY_TRANSFORM_METHODS = new Set([
  'concat',
  'filter',
  'map',
  'slice',
  'sort',
]);
const NON_ANY_TYPE_REFS = new Set([
  'Array',
  'Map',
  'ReadonlyArray',
  'Record',
  'Set',
]);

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

  const iteratorType = checker
    .getTypeOfSymbolAtLocation(iteratorSymbol, getPrimaryDecl(iteratorSymbol))
    .getCallSignatures()[0]
    ?.getReturnType();
  const nextSymbol = iteratorType
    ? propertyOfType(checker, iteratorType, 'next')
    : null;
  const nextReturn = nextSymbol
    ? checker
        .getTypeOfSymbolAtLocation(nextSymbol, getPrimaryDecl(nextSymbol))
        .getCallSignatures()[0]
        ?.getReturnType()
    : null;
  const valueSymbol = nextReturn
    ? propertyOfType(checker, nextReturn, 'value')
    : null;

  return valueSymbol
    ? checker.getTypeOfSymbolAtLocation(
        valueSymbol,
        getPrimaryDecl(valueSymbol)
      )
    : null;
};

export const getAssignmentTargetType = (checker, target) => {
  const current = unwrapParentParens(target);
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
    const propName = getStaticNameText(parent.name);

    if (!parentType || !propName) return null;
    const symbol = propertyOfType(checker, parentType, propName);

    return symbol ? checker.getTypeOfSymbolAtLocation(symbol, parent) : null;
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

const readOfRawWriterType = (ctx, name, type, symbol) => {
  const writer = ctx.rawWriterName(symbol);

  if (writer) return { kind: 'raw-writer', method: writer };

  return RAW_WRITERS.has(name) && type && isAnyType(type)
    ? { kind: 'untyped', method: name }
    : null;
};

const readOfMethodType = (method, type, symbol) => {
  if (symbol) {
    return isDOMSelectionMember(symbol) ? { kind: 'selection', method } : null;
  }

  return isAnyType(type) ? { kind: 'untyped', method } : null;
};

const isCandidateKey = (ctx, keyName, fileHasWriterReach) =>
  METHODS.has(keyName) ||
  RAW_WRITERS.has(keyName) ||
  (fileHasWriterReach && ctx.rawWriterKeys.has(keyName));

const readsFromKeysOnType = (checker, ctx, type, keys, hasUnknownKey) => {
  const results = [
    ...keys
      .filter((key) => METHODS.has(key))
      .map((key) =>
        readOfMethodType(key, type, propertyOfType(checker, type, key))
      )
      .filter(Boolean),
    ...keys
      .map((key) =>
        readOfRawWriterType(ctx, key, type, propertyOfType(checker, type, key))
      )
      .filter(Boolean),
  ];

  if (hasUnknownKey && ctx.isDOMSelection(type)) {
    results.push({ kind: 'computed-key', method: null });
  }
  if (hasUnknownKey && ctx.isRawWriterNamespace(type)) {
    results.push({ kind: 'raw-writer-computed-key', method: null });
  }

  return results;
};

const readSingleCandidateKey = (
  checker,
  ctx,
  keyName,
  fileHasWriterReach,
  getType
) =>
  keyName !== null &&
  keyName !== undefined &&
  isCandidateKey(ctx, keyName, fileHasWriterReach)
    ? readsFromKeysOnType(checker, ctx, getType(), [keyName], false)
    : [];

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
  if (ts.isTypeOperatorNode(typeNode) || ts.isParenthesizedTypeNode(typeNode)) {
    return isObviouslyNonAnyTypeNode(typeNode.type);
  }

  return (
    ts.isTypeReferenceNode(typeNode) &&
    ts.isIdentifier(typeNode.typeName) &&
    NON_ANY_TYPE_REFS.has(typeNode.typeName.text)
  );
};

const isObviouslyNonAnyExpression = (checker, expr, depth = 0) => {
  if (depth > 4) return false;
  const current = unwrapParens(expr);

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
    ARRAY_TRANSFORM_METHODS.has(current.expression.name.text) &&
    isObviouslyNonAnyExpression(
      checker,
      current.expression.expression,
      depth + 1
    )
  ) {
    return true;
  }
  if (ts.isIdentifier(current)) {
    const decl = getPrimaryDecl(checker.getSymbolAtLocation(current));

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
  const decl = getPrimaryDecl(checker.getSymbolAtLocation(expr));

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
  return Boolean(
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
  );
};

export const readsOf = (checker, ctx, node, fileFlags) => {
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
      return readSingleCandidateKey(
        checker,
        ctx,
        node.name.text,
        fileHasWriterReach,
        () => targetType
      );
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
    if (!ts.isComputedPropertyName(node.name)) {
      return readSingleCandidateKey(
        checker,
        ctx,
        getStaticNameText(node.name),
        fileHasWriterReach,
        () => targetType
      );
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
    const getReceiverType = () =>
      (receiverType ??= checker.getTypeAtLocation(node.expression));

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
      return readSingleCandidateKey(
        checker,
        ctx,
        arg.text,
        fileHasWriterReach,
        () => checker.getTypeAtLocation(node.expression)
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
      return readSingleCandidateKey(
        checker,
        ctx,
        getStaticNameText(key),
        fileHasWriterReach,
        () => checker.getTypeAtLocation(node.parent)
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
