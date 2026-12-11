import {
  METHODS,
  NODE_MODULES_SEGMENT,
  NON_NAMESPACE_SYMBOL_FLAGS,
  NON_OBJECT_NS_FLAGS,
  RAW_WRITERS,
  SEL_OR_GET_RE,
  UNSAFE_QUICK_TYPE_FLAGS,
  WATCHED_KEY_SOURCE_RE,
  getPrimaryDecl,
  getProjectSourceFiles,
  getStaticNameText,
  isDOMSelectionMember,
  isDOMSelectionSymbol,
  isDestructuringTarget,
  isLibDomFile,
  rawSelectionWriterName,
  resolveTargetSymbol,
  ts,
  uninstantiateTarget,
} from './selection-writes-ast.mjs';
import { createQuickTypeResolver } from './selection-writes-quick-types.mjs';
import { getAssignmentTargetType } from './selection-writes-reads.mjs';

const isQuickCallClean = (quickResolver, initializer, predicate) => {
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

const collectWriterReach = (
  projectSFs,
  checker,
  isWriterFile,
  safeRealpath
) => {
  const exportingFiles = new Set();

  for (const sf of projectSFs) {
    const file = safeRealpath(sf.fileName);

    if (isWriterFile(sf.fileName) || isWriterFile(file)) {
      exportingFiles.add(file);
      continue;
    }
    const modSym = checker.getSymbolAtLocation(sf);

    if (!modSym) continue;
    for (const exp of checker.getExportsOfModule(modSym)) {
      if (rawSelectionWriterName(checker, exp, isWriterFile)) {
        exportingFiles.add(file);
        break;
      }
      const target = resolveTargetSymbol(checker, exp);

      if (
        target?.declarations?.some((decl) => {
          const declFile = decl.getSourceFile().fileName;

          return isWriterFile(declFile) || isWriterFile(safeRealpath(declFile));
        })
      ) {
        exportingFiles.add(file);
        break;
      }
    }
  }

  const reachable = new Set(exportingFiles);

  if (exportingFiles.size > 0) {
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
        const modSym = checker.getSymbolAtLocation(stmt.moduleSpecifier);
        const targetsWriterExport = (modSym?.declarations ?? []).some((decl) =>
          exportingFiles.has(safeRealpath(decl.getSourceFile().fileName))
        );

        if (!targetsWriterExport) continue;
        if (ts.isExportDeclaration(stmt)) {
          reachable.add(file);
          break;
        }
        const clause = stmt.importClause;
        const bindings = clause?.namedBindings;

        if (
          clause?.name ||
          (bindings && ts.isNamespaceImport(bindings)) ||
          (bindings &&
            ts.isNamedImports(bindings) &&
            bindings.elements.some((el) =>
              Boolean(
                rawSelectionWriterName(
                  checker,
                  checker.getSymbolAtLocation(el.name),
                  isWriterFile
                )
              )
            ))
        ) {
          reachable.add(file);
          break;
        }
      }
    }
  }

  const rawWriterKeys = new Set([...RAW_WRITERS, 'default']);

  for (const sf of projectSFs) {
    if (!reachable.has(safeRealpath(sf.fileName))) continue;
    const collectKeys = (n) => {
      if (ts.isExportSpecifier(n) || ts.isShorthandPropertyAssignment(n)) {
        rawWriterKeys.add(n.name.text);
      } else if (ts.isPropertyAssignment(n)) {
        const key = getStaticNameText(n.name);

        if (key !== null) rawWriterKeys.add(key);
      }
      ts.forEachChild(n, collectKeys);
    };

    collectKeys(sf);
  }

  return { rawWriterKeys, reachable };
};

const collectDomSelectionReach = (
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

export const createCheckContext = (
  program,
  checker,
  isWriterFile,
  safeRealpath
) => {
  const projectSFs = getProjectSourceFiles(program);
  const quickResolver = createQuickTypeResolver(checker);
  const { rawWriterKeys, reachable: writerReachableFiles } = collectWriterReach(
    projectSFs,
    checker,
    isWriterFile,
    safeRealpath
  );
  const {
    hasAmbient: hasAmbientDomSelection,
    reachable: domSelectionReachableFiles,
  } = collectDomSelectionReach(
    projectSFs,
    checker,
    safeRealpath,
    quickResolver
  );
  const watchedKeyReachableFiles = collectWatchedKeyReach(
    projectSFs,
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
      .some((symbol) => Boolean(rawWriterName(symbol)));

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
      const hit = isRawWriterNamespace(checker.getTypeAtLocation(node));
      // Only cache symbols whose declared type cannot narrow differently across locations.
      const decl = getPrimaryDecl(symbol);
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
    getQuickUninstantiatedTypes: quickResolver.getQuickUninstantiatedTypes,
    hasAmbientDomSelection,
    isConcreteNonSelectionForMethod:
      quickResolver.isConcreteNonSelectionForMethod,
    isDOMSelection,
    isRawWriterNamespace,
    isRawWriterNamespaceForIdentifier,
    rawWriterKeys,
    rawWriterName,
    watchedKeyReachableFiles,
    writerReachableFiles,
  };
};
