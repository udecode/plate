import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

// TypeScript 7 exposes its parser only under `typescript/unstable/*`, so this
// helper uses the pinned TypeScript 6 compiler API.
const require = createRequire(import.meta.url);
const ts = require('@typescript/typescript6');

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.jsx'];
const BUILT_EXT_PATTERN = /\.(?:d\.[cm]?ts|[cm]?js|[cm]?ts|tsx|jsx)$/u;

const hasModifier = (node, kind) =>
  ts.canHaveModifiers(node) &&
  Boolean(ts.getModifiers(node)?.some((modifier) => modifier.kind === kind));

const collectBindingNames = (name, out) => {
  if (ts.isIdentifier(name)) {
    out.push(name.text);
  } else if (
    ts.isObjectBindingPattern(name) ||
    ts.isArrayBindingPattern(name)
  ) {
    for (const element of name.elements) {
      if (ts.isBindingElement(element)) {
        collectBindingNames(element.name, out);
      }
    }
  }
};

const declarationSignature = (stmt, text, decl) => {
  if (
    ts.isInterfaceDeclaration(stmt) ||
    ts.isTypeAliasDeclaration(stmt) ||
    ts.isClassDeclaration(stmt) ||
    ts.isEnumDeclaration(stmt) ||
    ts.isModuleDeclaration(stmt) ||
    hasModifier(stmt, ts.SyntaxKind.DeclareKeyword)
  ) {
    return text.slice(stmt.pos, stmt.end).trim();
  }

  if (ts.isFunctionDeclaration(stmt)) {
    const end = stmt.body ? stmt.body.pos : stmt.end;
    return text.slice(stmt.pos, end).trim();
  }

  if (decl && ts.isVariableDeclaration(decl) && decl.type) {
    return text.slice(decl.pos, decl.type.end).trim();
  }

  return '';
};

const summarizeFile = (file, text, astCache) => {
  const cacheKey = `${file}\0${text}`;
  const cached = astCache?.get(cacheKey);
  if (cached) return cached;

  const sourceFile = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    false,
    file.endsWith('.tsx') || file.endsWith('.jsx')
      ? ts.ScriptKind.TSX
      : ts.ScriptKind.TS
  );

  const locals = new Map();
  const directExports = new Map();
  const imports = new Map();
  const starReExports = [];
  const namedReExports = [];

  const addSig = (map, name, sig) => {
    const list = map.get(name) ?? [];
    if (sig) list.push(sig);
    map.set(name, list);
  };

  for (const stmt of sourceFile.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier) &&
      stmt.importClause
    ) {
      const fromSpec = stmt.moduleSpecifier.text;
      if (stmt.importClause.name) {
        imports.set(stmt.importClause.name.text, {
          fromSpec,
          origName: 'default',
        });
      }
      const bindings = stmt.importClause.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          imports.set(element.name.text, {
            fromSpec,
            origName: element.propertyName
              ? element.propertyName.text
              : element.name.text,
          });
        }
      }
      continue;
    }

    if (
      (ts.isFunctionDeclaration(stmt) ||
        ts.isClassDeclaration(stmt) ||
        ts.isInterfaceDeclaration(stmt) ||
        ts.isTypeAliasDeclaration(stmt) ||
        ts.isEnumDeclaration(stmt) ||
        ts.isModuleDeclaration(stmt)) &&
      stmt.name &&
      ts.isIdentifier(stmt.name)
    ) {
      const sig = declarationSignature(stmt, text);
      addSig(locals, stmt.name.text, sig);
      if (hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) {
        const exportedName = hasModifier(stmt, ts.SyntaxKind.DefaultKeyword)
          ? 'default'
          : stmt.name.text;
        addSig(directExports, exportedName, sig);
      }
      continue;
    }

    if (ts.isVariableStatement(stmt)) {
      const isExported = hasModifier(stmt, ts.SyntaxKind.ExportKeyword);
      for (const decl of stmt.declarationList.declarations) {
        const sig = declarationSignature(stmt, text, decl);
        const names = [];
        collectBindingNames(decl.name, names);
        for (const name of names) {
          addSig(locals, name, sig);
          if (isExported) addSig(directExports, name, sig);
        }
      }
      continue;
    }

    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      addSig(directExports, 'default', '');
      continue;
    }

    if (ts.isExportDeclaration(stmt)) {
      const fromSpec =
        stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)
          ? stmt.moduleSpecifier.text
          : null;
      if (!stmt.exportClause) {
        if (fromSpec) starReExports.push(fromSpec);
      } else if (ts.isNamespaceExport(stmt.exportClause)) {
        addSig(directExports, stmt.exportClause.name.text, '');
      } else if (ts.isNamedExports(stmt.exportClause)) {
        for (const element of stmt.exportClause.elements) {
          const origName = element.propertyName
            ? element.propertyName.text
            : element.name.text;
          const exportedName = element.name.text;
          namedReExports.push({ exportedName, fromSpec, origName });
        }
      }
    }
  }

  const summary = {
    directExports,
    imports,
    locals,
    namedReExports,
    starReExports,
  };
  astCache?.set(cacheKey, summary);
  return summary;
};

const getExportTarget = (value) => {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return null;
  return (
    getExportTarget(value.import) ??
    getExportTarget(value.default) ??
    getExportTarget(value.types)
  );
};

const resolveEntrypointSource = (dir, target, read) => {
  const candidates = [];
  if (target.startsWith('./dist/')) {
    const stem = `packages/${dir}/${target.replace('./dist/', 'src/').replace(BUILT_EXT_PATTERN, '')}`;
    for (const ext of SOURCE_EXTENSIONS) candidates.push(`${stem}${ext}`);
  } else if (target.startsWith('./')) {
    const direct = path.posix.join(`packages/${dir}`, target);
    const stripped = direct.replace(BUILT_EXT_PATTERN, '');
    const srcStem = `packages/${dir}/src/${target.slice(2).replace(BUILT_EXT_PATTERN, '')}`;
    candidates.push(direct);
    for (const ext of SOURCE_EXTENSIONS) candidates.push(`${stripped}${ext}`);
    for (const ext of SOURCE_EXTENSIONS) candidates.push(`${srcStem}${ext}`);
  }
  return candidates.find((candidate) => read(candidate) !== null) ?? null;
};

/**
 * Extracts exported symbols and type signatures per entrypoint directly from
 * workspace TypeScript sources (no built dist or generated manifest required).
 */
export function collectPackagePublicExports({
  astCache,
  packageDirectories,
  read,
  targetPackages = ['platejs'],
}) {
  const targetSet = new Set(targetPackages);
  const specTargets = new Map();
  const specToFile = new Map();
  const packages = new Set();

  for (const dir of packageDirectories) {
    const raw = read(`packages/${dir}/package.json`);
    if (raw === null) continue;
    const pkg = JSON.parse(raw);
    if (typeof pkg.name !== 'string' || !pkg.exports) continue;
    if (targetSet.has(pkg.name)) packages.add(pkg.name);

    const exportEntries =
      typeof pkg.exports === 'object' &&
      Object.keys(pkg.exports).some((key) => key.startsWith('.'))
        ? Object.entries(pkg.exports)
        : [['.', pkg.exports]];

    for (const [key, value] of exportEntries) {
      if (key === './package.json' || key.includes('*')) continue;
      const target = getExportTarget(value);
      if (typeof target !== 'string') continue;
      const specifier = key === '.' ? pkg.name : `${pkg.name}${key.slice(1)}`;
      specTargets.set(specifier, { dir, target });
    }
  }

  const resolveSpecifier = (specifier) => {
    if (specToFile.has(specifier)) return specToFile.get(specifier);
    const entry = specTargets.get(specifier);
    if (!entry) return null;
    const sourceFile = resolveEntrypointSource(entry.dir, entry.target, read);
    specToFile.set(specifier, sourceFile);
    return sourceFile;
  };

  const fileExportsCache = new Map();
  const visiting = new Set();

  const resolveImport = (fromFile, specifier) => {
    if (specTargets.has(specifier)) return resolveSpecifier(specifier);
    if (!specifier.startsWith('.')) return null;

    const base = path.posix.normalize(
      path.posix.join(path.posix.dirname(fromFile), specifier)
    );
    const stripped = base.replace(BUILT_EXT_PATTERN, '');
    const candidates = [
      base,
      ...SOURCE_EXTENSIONS.map((ext) => `${base}${ext}`),
      ...SOURCE_EXTENSIONS.map((ext) => `${stripped}${ext}`),
      ...SOURCE_EXTENSIONS.map((ext) => `${base}/index${ext}`),
    ];
    for (const candidate of candidates) {
      if (read(candidate) !== null) return candidate;
    }
    return null;
  };

  const getFileExports = (file) => {
    const cached = fileExportsCache.get(file);
    if (cached) return cached;
    if (visiting.has(file)) return new Map();
    visiting.add(file);

    const exportsMap = new Map();
    const text = read(file);
    if (text === null) {
      visiting.delete(file);
      return exportsMap;
    }

    const summary = summarizeFile(file, text, astCache);
    const mergeSigs = (name, sigs) => {
      const list = exportsMap.get(name) ?? [];
      for (const sig of sigs) {
        if (sig) list.push(sig);
      }
      exportsMap.set(name, list);
    };

    for (const [name, sigs] of summary.directExports) {
      mergeSigs(name, sigs);
    }

    for (const fromSpec of summary.starReExports) {
      const target = resolveImport(file, fromSpec);
      if (!target) continue;
      for (const [name, sigs] of getFileExports(target)) {
        if (name === 'default') continue;
        mergeSigs(name, sigs);
      }
    }

    for (const { exportedName, fromSpec, origName } of summary.namedReExports) {
      if (fromSpec) {
        const target = resolveImport(file, fromSpec);
        const sigs = target ? (getFileExports(target).get(origName) ?? []) : [];
        mergeSigs(exportedName, sigs);
        continue;
      }

      const localSigs = summary.locals.get(origName);
      if (localSigs) {
        mergeSigs(exportedName, localSigs);
        continue;
      }

      const imported = summary.imports.get(origName);
      if (imported) {
        const target = resolveImport(file, imported.fromSpec);
        const sigs = target
          ? (getFileExports(target).get(imported.origName) ?? [])
          : [];
        mergeSigs(exportedName, sigs);
        continue;
      }

      mergeSigs(exportedName, []);
    }

    visiting.delete(file);
    fileExportsCache.set(file, exportsMap);
    return exportsMap;
  };

  const exportsByEntrypoint = new Map();
  const signaturesByEntrypoint = new Map();

  for (const specifier of specTargets.keys()) {
    const pkgName = specifier.startsWith('@')
      ? specifier.split('/').slice(0, 2).join('/')
      : specifier.split('/')[0];
    if (!targetSet.has(pkgName)) continue;

    const sourceFile = resolveSpecifier(specifier);
    if (!sourceFile) continue;

    const fileExports = getFileExports(sourceFile);
    exportsByEntrypoint.set(specifier, new Set(fileExports.keys()));
    signaturesByEntrypoint.set(specifier, fileExports);
  }

  return {
    exportsByEntrypoint,
    packages,
    signaturesByEntrypoint,
  };
}

export function collectWorkspacePlateExports(repoRoot) {
  const packagesDir = path.join(repoRoot, 'packages');
  const packageDirectories = readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const cache = new Map();
  const read = (relPath) => {
    if (cache.has(relPath)) return cache.get(relPath);
    const fullPath = path.join(repoRoot, relPath);
    if (!existsSync(fullPath)) {
      cache.set(relPath, null);
      return null;
    }
    try {
      const content = readFileSync(fullPath, 'utf-8');
      cache.set(relPath, content);
      return content;
    } catch {
      cache.set(relPath, null);
      return null;
    }
  };

  return collectPackagePublicExports({
    packageDirectories,
    read,
    targetPackages: ['platejs'],
  });
}
