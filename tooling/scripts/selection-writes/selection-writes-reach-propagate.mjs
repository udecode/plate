import {
  UNSAFE_QUICK_TYPE_FLAGS,
  resolveTargetSymbol,
  ts,
} from './selection-writes-ast.mjs';

export const isQuickCallClean = (quickResolver, initializer, predicate) => {
  if (!ts.isCallExpression(initializer)) return false;
  const quickTypes = quickResolver.getQuickUninstantiatedTypes(initializer);

  return Boolean(
    quickTypes &&
    quickTypes.length > 0 &&
    quickTypes.every(
      (qt) => (qt.flags & UNSAFE_QUICK_TYPE_FLAGS) === 0 && !predicate(qt)
    )
  );
};

export const propagateImportedSymbols = (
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
        if (
          ts.isImportDeclaration(stmt) &&
          stmt.importClause?.namedBindings &&
          ts.isNamedImports(stmt.importClause.namedBindings)
        ) {
          const importsMatch = stmt.importClause.namedBindings.elements.some(
            (el) => {
              const target = resolveTargetSymbol(
                checker,
                checker.getSymbolAtLocation(el.name)
              );

              return Boolean(target && exportSymbols.has(target));
            }
          );

          if (importsMatch) {
            reachable.add(file);
            scanFileExports(sf);
            changed = true;
            break;
          }
          continue;
        }
        if (ts.isImportDeclaration(stmt) && !stmt.importClause) continue;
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
