import {
  NODE_MODULES_SEGMENT,
  NON_OBJECT_NS_FLAGS,
  SEL_OR_GET_RE,
  getPrimaryDecl,
  isDOMSelectionSymbol,
  isLibDomFile,
  resolveTargetSymbol,
  ts,
  uninstantiateTarget,
} from './selection-writes-ast.mjs';
import {
  isQuickCallClean,
  propagateImportedSymbols,
} from './selection-writes-reach-propagate.mjs';

export const collectDomSelectionReach = (
  projectSFs,
  checker,
  safeRealpath,
  quickResolver
) => {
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
    const symDeclFile = getPrimaryDecl(type.symbol)?.getSourceFile()?.fileName;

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
            const decl = getPrimaryDecl(param);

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
          const decl = getPrimaryDecl(prop);

          if (
            !decl ||
            decl.getSourceFile().fileName.includes(NODE_MODULES_SEGMENT)
          ) {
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
      const decl = getPrimaryDecl(target);

      if (!decl) continue;
      if (
        ts.isVariableDeclaration(decl) &&
        !decl.type &&
        decl.initializer &&
        isQuickCallClean(quickResolver, decl.initializer, (qt) =>
          typeProducesDOMSelection(qt, 1)
        )
      ) {
        continue;
      }
      if (
        (target.flags & ts.SymbolFlags.Value) !== 0 &&
        typeProducesDOMSelection(
          checker.getTypeOfSymbolAtLocation(target, decl),
          1
        )
      ) {
        exportSymbols.add(target);
        continue;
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
