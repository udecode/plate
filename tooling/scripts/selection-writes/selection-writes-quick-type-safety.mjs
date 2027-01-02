import {
  UNSAFE_QUICK_TYPE_FLAGS,
  isDOMSelectionMember,
  isDOMSelectionSymbol,
  ts,
  uninstantiateTarget,
} from './selection-writes-ast.mjs';
import { hasUnsafeMappedModifiers } from './selection-writes-quick-type-lookup.mjs';

const NULLISH_VOID_FLAGS =
  ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void;

export const createConcreteNonSelectionChecker = (checker) => {
  const safeMemberCache = new Map();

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

  return isConcreteNonSelectionForMethod;
};
