import {
  METHODS,
  RAW_WRITERS,
  WATCHED_KEY_SOURCE_RE,
  getPrimaryDecl,
  resolveTargetSymbol,
  ts,
} from './selection-writes-ast.mjs';
import {
  isQuickCallClean,
  propagateImportedSymbols,
} from './selection-writes-reach-propagate.mjs';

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

export const collectWatchedKeyReach = (
  projectSFs,
  checker,
  safeRealpath,
  quickResolver
) => {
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
      const decl = getPrimaryDecl(target);

      if (
        !decl ||
        ts.isFunctionDeclaration(decl) ||
        ts.isClassDeclaration(decl) ||
        ts.isInterfaceDeclaration(decl) ||
        ts.isModuleDeclaration(decl)
      ) {
        continue;
      }
      if (ts.isVariableDeclaration(decl) && !decl.type && decl.initializer) {
        if (isNonStringLiteralInitializer(decl.initializer)) continue;
        if (
          isQuickCallClean(quickResolver, decl.initializer, typeHasWatchedKey)
        ) {
          continue;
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
          const refDecl = getPrimaryDecl(refSym);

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
            !WATCHED_KEY_SOURCE_RE.test(sf.text.slice(decl.pos, decl.end)) &&
            !WATCHED_KEY_SOURCE_RE.test(
              refDecl.getSourceFile().text.slice(refDecl.pos, refDecl.end)
            )
          ) {
            continue;
          }
        }
        const dt = checker.getDeclaredTypeOfSymbol(target);

        if (dt && typeHasWatchedKey(dt)) exportSymbols.add(target);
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
