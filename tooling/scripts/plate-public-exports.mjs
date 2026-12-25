import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SUBPATH_SOURCE_MAP = JSON.parse(
  readFileSync(
    path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../packages/platejs/scripts/subpath-source-map.json'
    ),
    'utf-8'
  )
);

// TypeScript 7 exposes its parser only under `typescript/unstable/*`, so this
// helper lazy-loads the pinned TypeScript 6 compiler API only for non-barrel files.
const require = createRequire(import.meta.url);
let tsModule;
const getTs = () => {
  if (!tsModule) tsModule = require('@typescript/typescript6');
  return tsModule;
};

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.jsx'];
const DECLARATION_EXTENSIONS = ['.d.ts', '.d.mts', '.d.cts'];
const BUILT_EXT_PATTERN = /\.(?:d\.[cm]?ts|[cm]?js|[cm]?ts|tsx|jsx)$/u;

const hasModifier = (node, kind) => {
  const ts = getTs();
  return (
    ts.canHaveModifiers(node) &&
    Boolean(ts.getModifiers(node)?.some((modifier) => modifier.kind === kind))
  );
};

const hasJsDocComment = (comment) => {
  if (typeof comment === 'string') return comment.trim().length > 0;
  if (!Array.isArray(comment)) return false;
  return comment.some((part) => {
    if (typeof part === 'string') return part.trim().length > 0;
    if (typeof part.text === 'string' && part.text.trim().length > 0) {
      return true;
    }
    return Boolean(part.name);
  });
};

const hasJsDocSummary = (node) =>
  Boolean(node?.jsDoc?.some((doc) => hasJsDocComment(doc.comment)));

const collectBindingEntries = (name, inheritedDoc, out) => {
  const ts = getTs();
  if (ts.isIdentifier(name)) {
    out.push({ documented: inheritedDoc, name: name.text });
  } else if (
    ts.isObjectBindingPattern(name) ||
    ts.isArrayBindingPattern(name)
  ) {
    for (const element of name.elements) {
      if (ts.isBindingElement(element)) {
        collectBindingEntries(
          element.name,
          inheritedDoc || hasJsDocSummary(element),
          out
        );
      }
    }
  }
};

const declarationSignature = (stmt, text, decl) => {
  const ts = getTs();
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

const addRecord = (map, name, sig, documented) => {
  const entry = map.get(name) ?? { documented: false, sigs: [] };
  if (sig) entry.sigs.push(sig);
  if (documented) entry.documented = true;
  map.set(name, entry);
};

const STRIP_COMMENTS_RE = /\/\/[^\n]*|\/\*[\s\S]*?\*\//gu;
const BARREL_DIRECTIVE_RE = /^['"](?:use client|use server)['"]\s*;?\s*/u;
const BARREL_EXPORT_RE =
  /^export\s+(?:(type)\s+)?(?:\*\s+(?:as\s+([A-Za-z_$][\w$]*)\s+)?|\{([^}]*)\}\s*)from\s*['"]([^'"]+)['"]\s*;?\s*/u;
const BARREL_SPECIFIER_RE =
  /^(?:type\s+)?([A-Za-z_$][\w$]*)(?:\s+as\s+([A-Za-z_$][\w$]*))?$/u;

const trySummarizeBarrel = (text) => {
  // Bail when any JSDoc comment is present so namespace exports preserve JSDoc checks.
  if (text.includes('/**')) return null;

  let rest = text.replace(STRIP_COMMENTS_RE, '').trim();
  const directExports = new Map();
  const namedReExports = [];
  const starReExports = [];

  while (rest.length > 0) {
    const directive = BARREL_DIRECTIVE_RE.exec(rest);
    if (directive) {
      rest = rest.slice(directive[0].length).trimStart();
      continue;
    }

    const match = BARREL_EXPORT_RE.exec(rest);
    if (!match) return null;

    const namespaceName = match[2];
    const namedList = match[3];
    const fromSpec = match[4];
    if (namespaceName) {
      addRecord(directExports, namespaceName, '', false);
    } else if (namedList !== undefined) {
      const parts = namedList
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
      for (const part of parts) {
        const specMatch = BARREL_SPECIFIER_RE.exec(part);
        if (!specMatch) return null;
        const origName = specMatch[1];
        const exportedName = specMatch[2] ?? origName;
        namedReExports.push({
          documented: false,
          exportedName,
          fromSpec,
          origName,
        });
      }
    } else {
      starReExports.push(fromSpec);
    }

    rest = rest.slice(match[0].length).trimStart();
  }

  return {
    directExports,
    imports: new Map(),
    locals: new Map(),
    namedReExports,
    starReExports,
  };
};

const summarizeFile = (
  file,
  text,
  astCache,
  { disableFastBarrel = false } = {}
) => {
  const cacheKey = `${file}\0${text}`;
  const cached = astCache?.get(cacheKey);
  if (cached) return cached;

  if (!disableFastBarrel) {
    const fastBarrel = trySummarizeBarrel(text);
    if (fastBarrel) {
      astCache?.set(cacheKey, fastBarrel);
      return fastBarrel;
    }
  }

  const ts = getTs();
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

  // TypeScript .d.ts emit drops a function's implementation signature when
  // overload signatures exist, so only overload JSDoc survives into packed API docs.
  const overloadedFunctions = new Set();
  for (const stmt of sourceFile.statements) {
    if (
      ts.isFunctionDeclaration(stmt) &&
      !stmt.body &&
      stmt.name &&
      ts.isIdentifier(stmt.name)
    ) {
      overloadedFunctions.add(stmt.name.text);
    }
  }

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
      ts.isFunctionDeclaration(stmt) ||
      ts.isClassDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt) ||
      ts.isTypeAliasDeclaration(stmt) ||
      ts.isEnumDeclaration(stmt) ||
      ts.isModuleDeclaration(stmt)
    ) {
      const hasName = Boolean(stmt.name && ts.isIdentifier(stmt.name));
      const isExported = hasModifier(stmt, ts.SyntaxKind.ExportKeyword);
      const isDefault = hasModifier(stmt, ts.SyntaxKind.DefaultKeyword);
      if (!hasName && !(isExported && isDefault)) continue;

      const name = hasName ? stmt.name.text : 'default';
      const isOverloadImpl =
        hasName &&
        ts.isFunctionDeclaration(stmt) &&
        Boolean(stmt.body) &&
        overloadedFunctions.has(name);
      const documented = isOverloadImpl ? false : hasJsDocSummary(stmt);
      const sig = declarationSignature(stmt, text);
      if (hasName) addRecord(locals, name, sig, documented);
      if (isExported) {
        addRecord(directExports, isDefault ? 'default' : name, sig, documented);
      }
      continue;
    }

    if (ts.isVariableStatement(stmt)) {
      const isExported = hasModifier(stmt, ts.SyntaxKind.ExportKeyword);
      const stmtDoc = hasJsDocSummary(stmt);
      for (const decl of stmt.declarationList.declarations) {
        const sig = declarationSignature(stmt, text, decl);
        const entries = [];
        collectBindingEntries(
          decl.name,
          stmtDoc || hasJsDocSummary(decl),
          entries
        );
        for (const { documented, name } of entries) {
          addRecord(locals, name, sig, documented);
          if (isExported) addRecord(directExports, name, sig, documented);
        }
      }
      continue;
    }

    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      const documented = hasJsDocSummary(stmt);
      if (ts.isIdentifier(stmt.expression)) {
        namedReExports.push({
          documented,
          exportedName: 'default',
          fromSpec: null,
          origName: stmt.expression.text,
        });
      } else {
        addRecord(directExports, 'default', '', documented);
      }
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
        addRecord(
          directExports,
          stmt.exportClause.name.text,
          '',
          hasJsDocSummary(stmt)
        );
      } else if (ts.isNamedExports(stmt.exportClause)) {
        for (const element of stmt.exportClause.elements) {
          const origName = element.propertyName
            ? element.propertyName.text
            : element.name.text;
          const exportedName = element.name.text;
          namedReExports.push({
            documented: false,
            exportedName,
            fromSpec,
            origName,
          });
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

const getTypesTarget = (value) => {
  if (typeof value === 'string') {
    return DECLARATION_EXTENSIONS.some((ext) => value.endsWith(ext))
      ? value
      : null;
  }
  if (!value || typeof value !== 'object') return null;
  return (
    getTypesTarget(value.types) ??
    getTypesTarget(value.import) ??
    getTypesTarget(value.default)
  );
};

const resolveEntrypointSource = (
  dir,
  target,
  read,
  typesTarget = null,
  exportKey = null
) => {
  const candidates = [];
  if (dir === 'platejs' && exportKey && SUBPATH_SOURCE_MAP[exportKey]) {
    candidates.push(
      `packages/${dir}/src/vnext/${SUBPATH_SOURCE_MAP[exportKey]}`
    );
    candidates.push(`packages/${dir}/src/${SUBPATH_SOURCE_MAP[exportKey]}`);
  }
  if (dir === 'platejs' && typesTarget?.startsWith('./dist/')) {
    candidates.push(path.posix.join(`packages/${dir}`, typesTarget));
  }
  if (target.startsWith('./dist/')) {
    const stem = `packages/${dir}/${target.replace('./dist/', 'src/').replace(BUILT_EXT_PATTERN, '')}`;
    for (const ext of SOURCE_EXTENSIONS) candidates.push(`${stem}${ext}`);
    const distStem = `packages/${dir}/${target.slice(2).replace(BUILT_EXT_PATTERN, '')}`;
    for (const ext of DECLARATION_EXTENSIONS) {
      candidates.push(`${distStem}${ext}`);
    }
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
 * Extracts exported symbols, type signatures, and JSDoc presence per entrypoint
 * directly from workspace TypeScript sources (no built dist or manifest needed).
 */
export function collectPackagePublicExports({
  astCache,
  disableFastBarrel = false,
  packageDirectories,
  read,
  targetPackages = ['platejs'],
  targetSpecifiers,
}) {
  const targetSet = new Set(targetPackages);
  const specifierFilter = targetSpecifiers ? new Set(targetSpecifiers) : null;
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
      const typesTarget = getTypesTarget(value);
      if (typeof target !== 'string') continue;
      const specifier = key === '.' ? pkg.name : `${pkg.name}${key.slice(1)}`;
      specTargets.set(specifier, { dir, exportKey: key, target, typesTarget });
    }
  }

  const resolveSpecifier = (specifier) => {
    if (specToFile.has(specifier)) return specToFile.get(specifier);
    const entry = specTargets.get(specifier);
    if (!entry) return null;
    const sourceFile = resolveEntrypointSource(
      entry.dir,
      entry.target,
      read,
      entry.typesTarget,
      entry.exportKey
    );
    specToFile.set(specifier, sourceFile);
    return sourceFile;
  };

  const externalTypesCache = new Map();
  const resolveExternalTypes = (fromFile, specifier) => {
    const pkgPrefix = fromFile.startsWith('packages/')
      ? fromFile.split('/').slice(0, 2).join('/')
      : '';
    const cacheKey = `${pkgPrefix}\0${specifier}`;
    if (externalTypesCache.has(cacheKey)) {
      return externalTypesCache.get(cacheKey);
    }

    const pkgName = specifier.startsWith('@')
      ? specifier.split('/').slice(0, 2).join('/')
      : specifier.split('/')[0];
    const subpath =
      specifier === pkgName ? '.' : `./${specifier.slice(pkgName.length + 1)}`;
    const typesPkgName = pkgName.startsWith('@')
      ? `@types/${pkgName.slice(1).replace('/', '__')}`
      : `@types/${pkgName}`;
    const roots = [
      ...(pkgPrefix
        ? [
            `${pkgPrefix}/node_modules/${pkgName}`,
            `${pkgPrefix}/node_modules/${typesPkgName}`,
          ]
        : []),
      `node_modules/${pkgName}`,
      `node_modules/${typesPkgName}`,
    ];

    for (const modDir of roots) {
      const raw = read(`${modDir}/package.json`);
      if (raw === null) continue;
      let pkg;
      try {
        pkg = JSON.parse(raw);
      } catch {
        continue;
      }
      let typesRel = null;
      if (pkg.exports && typeof pkg.exports === 'object') {
        const entry = Object.keys(pkg.exports).some((key) =>
          key.startsWith('.')
        )
          ? pkg.exports[subpath]
          : subpath === '.'
            ? pkg.exports
            : null;
        typesRel = getTypesTarget(entry);
      }
      if (!typesRel && subpath === '.') {
        typesRel = pkg.types ?? pkg.typings ?? 'index.d.ts';
      }
      if (typeof typesRel === 'string') {
        const candidate = path.posix.normalize(
          path.posix.join(modDir, typesRel)
        );
        if (read(candidate) !== null) {
          externalTypesCache.set(cacheKey, candidate);
          return candidate;
        }
      }
    }

    externalTypesCache.set(cacheKey, null);
    return null;
  };

  const fileExportsCache = new Map();
  const visiting = new Set();

  const resolveImport = (fromFile, specifier) => {
    if (specTargets.has(specifier)) return resolveSpecifier(specifier);
    if (!specifier.startsWith('.')) {
      return resolveExternalTypes(fromFile, specifier);
    }

    const base = path.posix.normalize(
      path.posix.join(path.posix.dirname(fromFile), specifier)
    );
    const stripped = base.replace(BUILT_EXT_PATTERN, '');
    const candidates = [
      ...SOURCE_EXTENSIONS.map((ext) => `${base}${ext}`),
      ...(stripped !== base
        ? SOURCE_EXTENSIONS.map((ext) => `${stripped}${ext}`)
        : []),
      ...DECLARATION_EXTENSIONS.map((ext) => `${base}${ext}`),
      ...(stripped !== base
        ? DECLARATION_EXTENSIONS.map((ext) => `${stripped}${ext}`)
        : []),
      ...SOURCE_EXTENSIONS.map((ext) => `${base}/index${ext}`),
      ...DECLARATION_EXTENSIONS.map((ext) => `${base}/index${ext}`),
      base,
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

    const summary = summarizeFile(file, text, astCache, { disableFastBarrel });
    const mergeRecord = (targetMap, name, record, extraDoc = false) => {
      const entry = targetMap.get(name) ?? { documented: false, sigs: [] };
      if (record) {
        for (const sig of record.sigs) {
          if (sig) entry.sigs.push(sig);
        }
        if (record.documented) entry.documented = true;
      }
      if (extraDoc) entry.documented = true;
      targetMap.set(name, entry);
    };

    // Direct and explicit named exports shadow `export *` re-exports per ESM/TS rules.
    const explicitExports = new Map();

    for (const [name, record] of summary.directExports) {
      mergeRecord(explicitExports, name, record);
    }

    for (const {
      documented,
      exportedName,
      fromSpec,
      origName,
    } of summary.namedReExports) {
      if (fromSpec) {
        const target = resolveImport(file, fromSpec);
        const record = target ? getFileExports(target).get(origName) : null;
        mergeRecord(explicitExports, exportedName, record, documented);
        continue;
      }

      const localRecord = summary.locals.get(origName);
      if (localRecord) {
        mergeRecord(explicitExports, exportedName, localRecord, documented);
        continue;
      }

      const imported = summary.imports.get(origName);
      if (imported) {
        const target = resolveImport(file, imported.fromSpec);
        const record = target
          ? getFileExports(target).get(imported.origName)
          : null;
        mergeRecord(explicitExports, exportedName, record, documented);
        continue;
      }

      mergeRecord(explicitExports, exportedName, null, documented);
    }

    for (const [name, record] of explicitExports) {
      exportsMap.set(name, record);
    }

    for (const fromSpec of summary.starReExports) {
      const target = resolveImport(file, fromSpec);
      if (!target) continue;
      for (const [name, record] of getFileExports(target)) {
        if (name === 'default' || explicitExports.has(name)) continue;
        mergeRecord(exportsMap, name, record);
      }
    }

    visiting.delete(file);
    fileExportsCache.set(file, exportsMap);
    return exportsMap;
  };

  const exportsByEntrypoint = new Map();
  const signaturesByEntrypoint = new Map();
  const documentationByEntrypoint = new Map();

  for (const specifier of specTargets.keys()) {
    if (specifierFilter && !specifierFilter.has(specifier)) continue;
    const pkgName = specifier.startsWith('@')
      ? specifier.split('/').slice(0, 2).join('/')
      : specifier.split('/')[0];
    if (!targetSet.has(pkgName)) continue;

    const sourceFile = resolveSpecifier(specifier);
    if (!sourceFile) continue;

    const fileExports = getFileExports(sourceFile);
    const sigMap = new Map();
    const docMap = new Map();
    for (const [name, record] of fileExports) {
      sigMap.set(name, record.sigs);
      docMap.set(name, record.documented);
    }
    exportsByEntrypoint.set(specifier, new Set(fileExports.keys()));
    signaturesByEntrypoint.set(specifier, sigMap);
    documentationByEntrypoint.set(specifier, docMap);
  }

  return {
    documentationByEntrypoint,
    exportsByEntrypoint,
    packages,
    signaturesByEntrypoint,
  };
}

export function collectWorkspacePlateExportsWithMeta(
  repoRoot,
  { disableFastBarrel = false, targetSpecifiers } = {}
) {
  const packagesDir = path.join(repoRoot, 'packages');
  const packageDirectories = readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  const cache = new Map();
  const readFiles = [];
  const read = (relPath) => {
    if (cache.has(relPath)) return cache.get(relPath);
    try {
      const content = readFileSync(path.join(repoRoot, relPath), 'utf-8');
      cache.set(relPath, content);
      readFiles.push(relPath);
      return content;
    } catch {
      cache.set(relPath, null);
      return null;
    }
  };

  return {
    ...collectPackagePublicExports({
      disableFastBarrel,
      packageDirectories,
      read,
      targetPackages: ['platejs'],
      targetSpecifiers,
    }),
    readFiles: readFiles.sort((a, b) => a.localeCompare(b)),
  };
}

export function collectWorkspacePlateExports(repoRoot, options) {
  const {
    documentationByEntrypoint,
    exportsByEntrypoint,
    packages,
    signaturesByEntrypoint,
  } = collectWorkspacePlateExportsWithMeta(repoRoot, options);
  return {
    documentationByEntrypoint,
    exportsByEntrypoint,
    packages,
    signaturesByEntrypoint,
  };
}
