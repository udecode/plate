import {
  UNSAFE_QUICK_TYPE_FLAGS,
  getPrimaryDecl,
  ts,
  uninstantiateTarget,
} from './selection-writes-ast.mjs';

const DEFERRED_QUICK_TYPE_FLAGS =
  ts.TypeFlags.TypeParameter |
  ts.TypeFlags.Conditional |
  ts.TypeFlags.IndexedAccess |
  ts.TypeFlags.Substitution;

export const hasUnsafeMappedModifiers = (type) =>
  (type.objectFlags & ts.ObjectFlags.Mapped) !== 0 &&
  type.modifiersType &&
  (type.modifiersType.flags & UNSAFE_QUICK_TYPE_FLAGS) !== 0;

export const resolveSymbolType = (checker, symbol) => {
  const decl = getPrimaryDecl(symbol);

  return decl
    ? uninstantiateTarget(checker.getTypeOfSymbolAtLocation(symbol, decl))
    : null;
};

export const lookupPropertyOnUninstantiated = (
  checker,
  rawType,
  propName,
  depth = 0
) => {
  if (depth > 8) return null;
  const type = uninstantiateTarget(rawType);

  if (!type) return null;
  if ((type.flags & DEFERRED_QUICK_TYPE_FLAGS) !== 0) {
    const constraint = checker.getBaseConstraintOfType(type);

    if (constraint && constraint !== type) {
      const hit = lookupPropertyOnUninstantiated(
        checker,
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
          checker,
          trueType,
          propName,
          depth + 1
        );
        const fProp = lookupPropertyOnUninstantiated(
          checker,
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
          checker,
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
            checker,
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

export const getCallableSignatures = (checker, rawType) => {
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

const unwrapConstraint = (checker, rawType) => {
  let type = checker.getNonNullableType(uninstantiateTarget(rawType));

  if ((type.flags & ts.TypeFlags.TypeParameter) !== 0) {
    const constraint = checker.getBaseConstraintOfType(type);

    if (constraint && constraint !== type) {
      type = checker.getNonNullableType(uninstantiateTarget(constraint));
    }
  }

  return type;
};

export const getPropertyTypesOn = (
  checker,
  baseTypes,
  propName,
  { allowUnionFilter = false } = {}
) => {
  const results = new Set();
  const collectFrom = (target, skipMissing) => {
    const prop = lookupPropertyOnUninstantiated(checker, target, propName);

    if (!prop) return skipMissing;
    const type = resolveSymbolType(checker, prop);

    if (!type) return false;
    results.add(type);

    return true;
  };

  for (const rawBase of baseTypes) {
    const base = unwrapConstraint(checker, rawBase);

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

export const signatureMatchesArity = (sig, argCount) => {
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

export const getSignatureParamType = (checker, sig, paramIndex) => {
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
