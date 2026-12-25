import {
  getPrimaryDecl,
  getStaticNameText,
  resolveTargetSymbol,
  ts,
  uninstantiateTarget,
  unwrapParens,
  unwrapParentParens,
} from './selection-writes-ast.mjs';
import {
  getCallableSignatures,
  getPropertyTypesOn,
  getSignatureParamType,
  resolveSymbolType,
  signatureMatchesArity,
} from './selection-writes-quick-type-lookup.mjs';
import { createConcreteNonSelectionChecker } from './selection-writes-quick-type-safety.mjs';

export const createQuickTypeResolver = (checker) => {
  const symbolTypeCache = new Map();
  const isConcreteNonSelectionForMethod =
    createConcreteNonSelectionChecker(checker);

  const getContextualReturnTypes = (fnNode, depth) => {
    const fnTypes = getContextualTypes(fnNode, depth + 1);

    if (!fnTypes) return null;
    const retTypes = new Set();

    for (const fnType of fnTypes) {
      for (const sig of getCallableSignatures(checker, fnType)) {
        retTypes.add(uninstantiateTarget(sig.getReturnType()));
      }
    }

    return retTypes.size > 0 ? [...retTypes] : null;
  };

  const getContextualTypes = (node, depth) => {
    if (depth > 32 || !node.parent) return null;
    const current = unwrapParentParens(node);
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
        for (const sig of getCallableSignatures(checker, calleeType)) {
          if (!signatureMatchesArity(sig, argCount)) continue;
          const param = sig.parameters[argIndex];

          if (!param) continue;
          const paramType = resolveSymbolType(checker, param);

          if (!paramType) return null;
          paramTypes.add(paramType);
        }
      }

      return paramTypes.size > 0 ? [...paramTypes] : null;
    }

    if (
      ts.isPropertyAssignment(parent) &&
      parent.initializer === current &&
      ts.isObjectLiteralExpression(parent.parent)
    ) {
      const propName = getStaticNameText(parent.name);

      if (!propName) return null;
      const objTypes = getContextualTypes(parent.parent, depth + 1);

      return objTypes
        ? getPropertyTypesOn(checker, objTypes, propName, {
            allowUnionFilter: true,
          })
        : null;
    }

    if (ts.isArrayLiteralExpression(parent)) {
      const arrTypes = getContextualTypes(parent, depth + 1);

      if (!arrTypes) return null;
      const elemTypes = new Set();

      for (const arrType of arrTypes) {
        const elemType = checker.getIndexTypeOfType(
          checker.getNonNullableType(arrType),
          ts.IndexKind.Number
        );

        if (!elemType) return null;
        elemTypes.add(uninstantiateTarget(elemType));
      }

      return elemTypes.size > 0 ? [...elemTypes] : null;
    }

    if (ts.isArrowFunction(parent) && parent.body === current) {
      return getContextualReturnTypes(parent, depth);
    }

    if (
      ts.isReturnStatement(parent) &&
      parent.expression === current &&
      parent.parent &&
      ts.isBlock(parent.parent) &&
      (ts.isArrowFunction(parent.parent.parent) ||
        ts.isFunctionExpression(parent.parent.parent))
    ) {
      return getContextualReturnTypes(parent.parent.parent, depth);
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
        for (const sig of getCallableSignatures(checker, fnType)) {
          const pType = getSignatureParamType(checker, sig, paramIndex);

          if (pType) paramTypes.add(pType);
        }
      }

      return paramTypes.size > 0 ? [...paramTypes] : null;
    }

    if (
      ts.isBindingElement(decl) &&
      ts.isObjectBindingPattern(decl.parent) &&
      !decl.dotDotDotToken
    ) {
      const propName = getStaticNameText(decl.propertyName ?? decl.name);

      if (!propName) return null;
      const parentTypes = getParameterTypeFromDecl(
        decl.parent.parent,
        depth + 1
      );

      return parentTypes
        ? getPropertyTypesOn(checker, parentTypes, propName)
        : null;
    }

    return null;
  };

  const getQuickUninstantiatedTypes = (expr, depth = 0) => {
    if (depth > 32) return null;
    const current = unwrapParens(expr);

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

      return bases && bases.length > 0
        ? getPropertyTypesOn(checker, bases, current.name.text)
        : null;
    }

    if (ts.isIdentifier(current)) {
      const target = resolveTargetSymbol(
        checker,
        checker.getSymbolAtLocation(current)
      );

      if (!target) return null;
      if (symbolTypeCache.has(target)) return symbolTypeCache.get(target);
      // Prevent re-entry on recursive declarations.
      symbolTypeCache.set(target, null);
      const decl = getPrimaryDecl(target);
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
            (ts.isArrowFunction(decl.initializer) ||
              ts.isFunctionExpression(decl.initializer))
          ) {
            resolved = [
              uninstantiateTarget(
                checker.getTypeOfSymbolAtLocation(target, decl)
              ),
            ];
          } else if (
            decl.initializer &&
            ts.isCallExpression(decl.initializer)
          ) {
            resolved = getQuickUninstantiatedTypes(decl.initializer, depth + 1);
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

  return {
    getQuickUninstantiatedTypes,
    isConcreteNonSelectionForMethod,
  };
};
