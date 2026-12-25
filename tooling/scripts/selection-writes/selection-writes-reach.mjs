import {
  METHODS,
  NON_NAMESPACE_SYMBOL_FLAGS,
  NON_OBJECT_NS_FLAGS,
  RAW_WRITERS,
  getPrimaryDecl,
  getProjectSourceFiles,
  getStaticNameText,
  isDOMSelectionMember,
  isDestructuringTarget,
  rawSelectionWriterName,
  resolveTargetSymbol,
  ts,
} from './selection-writes-ast.mjs';
import { createQuickTypeResolver } from './selection-writes-quick-types.mjs';
import { collectDomSelectionReach } from './selection-writes-reach-dom.mjs';
import { collectWatchedKeyReach } from './selection-writes-reach-keys.mjs';
import { getAssignmentTargetType } from './selection-writes-reads.mjs';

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
