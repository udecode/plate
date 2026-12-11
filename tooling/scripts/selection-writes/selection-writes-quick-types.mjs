import {
  UNSAFE_QUICK_TYPE_FLAGS,
  getPrimaryDecl,
  getStaticNameText,
  isDOMSelectionMember,
  isDOMSelectionSymbol,
  resolveTargetSymbol,
  ts,
  uninstantiateTarget,
  unwrapParens,
  unwrapParentParens,
} from './selection-writes-ast.mjs';

const DEFERRED_QUICK_TYPE_FLAGS =
  ts.TypeFlags.TypeParameter |
  ts.TypeFlags.Conditional |
  ts.TypeFlags.IndexedAccess |
  ts.TypeFlags.Substitution;

const NULLISH_VOID_FLAGS =
  ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void;

const hasUnsafeMappedModifiers = (type) =>
  (type.objectFlags & ts.ObjectFlags.Mapped) !== 0 &&
  type.modifiersType &&
  (type.modifiersType.flags & UNSAFE_QUICK_TYPE_FLAGS) !== 0;

export const createQuickTypeResolver = (checker) => {
  const symbolTypeCache = new Map();
  const safeMemberCache = new Map();

  const resolveSymbolType = (symbol) => {
    const decl = getPrimaryDecl(symbol);

    return decl
      ? uninstantiateTarget(checker.getTypeOfSymbolAtLocation(symbol, decl))
      : null;
  };

  const lookupPropertyOnUninstantiated = (rawType, propName, depth = 0) => {
    if (depth > 8) return null;
    const type = uninstantiateTarget(rawType);

    if (!type) return null;
    if ((type.flags & DEFERRED_QUICK_TYPE_FLAGS) !== 0) {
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
          if (hasUnsafeMappedModifiers(uninst)) continue;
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
      return type.types.flatMap((member) =>
        checker.getNonNullableType(member).getCallSignatures()
      );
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
    const collectFrom = (target, skipMissing) => {
      const prop = lookupPropertyOnUninstantiated(target, propName);

      if (!prop) return skipMissing;
      const type = resolveSymbolType(prop);

      if (!type) return false;
      results.add(type);

      return true;
    };

    for (const rawBase of baseTypes) {
      const base = unwrapConstraint(rawBase);

      if (allowUnionFilter && base.isUnion()) {
        for (const member of base.types) {
          if (!collectFrom(member, true)) return null;
        }
        continue;
      }
      if (!collectFrom(base, allowUnionFilter)) return null;
    }

    return results.size > 0 ? [...results] : null;
  };

  const signatureMatchesArity = (sig, argCount) => {
    const params = sig.parameters;
    let hasRest = false;
    let minRequired = 0;

    for (const p of params) {
      const decl = getPrimaryDecl(p);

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

  const getContextualReturnTypes = (fnNode, depth) => {
    const fnTypes = getContextualTypes(fnNode, depth + 1);

    if (!fnTypes) return null;
    const retTypes = new Set();

    for (const fnType of fnTypes) {
      for (const sig of getCallableSignatures(fnType)) {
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
        for (const sig of getCallableSignatures(calleeType)) {
          if (!signatureMatchesArity(sig, argCount)) continue;
          const param = sig.parameters[argIndex];

          if (!param) continue;
          const paramType = resolveSymbolType(param);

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
        ? getPropertyTypesOn(objTypes, propName, { allowUnionFilter: true })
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

  const getSignatureParamType = (sig, paramIndex) => {
    const params = sig.parameters;
    const isDirect = paramIndex < params.length;
    const param = isDirect ? params[paramIndex] : params.at(-1);
    const decl = getPrimaryDecl(param);

    if (!decl) return null;
    const isRest = ts.isParameter(decl) && Boolean(decl.dotDotDotToken);

    if (!isDirect && !isRest) return null;
    const paramType = checker.getTypeOfSymbolAtLocation(param, decl);

    if (!isRest) return uninstantiateTarget(paramType);
    const nonNull = checker.getNonNullableType(paramType);
    const tupleOffset = isDirect ? 0 : paramIndex - (params.length - 1);

    return checker.isTupleType(nonNull) && nonNull.typeArguments?.[tupleOffset]
      ? uninstantiateTarget(nonNull.typeArguments[tupleOffset])
      : null;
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
        for (const sig of getCallableSignatures(fnType)) {
          const pType = getSignatureParamType(sig, paramIndex);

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

      return parentTypes ? getPropertyTypesOn(parentTypes, propName) : null;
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
        ? getPropertyTypesOn(bases, current.name.text)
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
        safe =
          isProvablySafeMember(
            checker.getTypeFromTypeNode(rootNode.trueType),
            method,
            seen
          ) &&
          isProvablySafeMember(
            checker.getTypeFromTypeNode(rootNode.falseType),
            method,
            seen
          );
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
        const prop = checker.getPropertyOfType(
          uninstantiateTarget(type),
          method
        );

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

  const hasConcreteNonSelectionMethod = (rawMember, method) => {
    const member = uninstantiateTarget(rawMember);

    if ((member.flags & ts.TypeFlags.Object) === 0) return false;
    if (hasUnsafeMappedModifiers(member)) return false;
    const prop = checker.getPropertyOfType(member, method);

    return Boolean(prop) && !isDOMSelectionMember(prop);
  };

  const isConcreteNonSelectionForMethod = (type, method, seen = new Set()) => {
    if (!type || seen.has(type)) return false;
    seen.add(type);
    if ((type.flags & UNSAFE_QUICK_TYPE_FLAGS) !== 0) return false;
    if (type.isUnion()) {
      let hasNonNull = false;

      for (const member of type.types) {
        if ((member.flags & NULLISH_VOID_FLAGS) !== 0) continue;
        hasNonNull = true;
        if (!isConcreteNonSelectionForMethod(member, method, seen)) {
          return false;
        }
      }

      return hasNonNull;
    }
    if (type.isIntersection()) {
      const members = type.types.map(uninstantiateTarget);

      return (
        members.some((member) =>
          hasConcreteNonSelectionMethod(member, method)
        ) &&
        members.every((member) =>
          isProvablySafeMember(member, method, new Set())
        )
      );
    }

    return hasConcreteNonSelectionMethod(type, method);
  };

  return {
    getQuickUninstantiatedTypes,
    isConcreteNonSelectionForMethod,
  };
};
