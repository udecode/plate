import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import {
  createExportResolver,
  indexPackageTargets,
} from './plate-public-exports/resolve.mjs';
import { summarizeFile } from './plate-public-exports/summarize-file.mjs';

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
  const { packages, specTargets } = indexPackageTargets(
    packageDirectories,
    read,
    targetSet
  );
  const { resolveImport, resolveSpecifier } = createExportResolver({
    read,
    specTargets,
  });

  const fileExportsCache = new Map();
  const visiting = new Set();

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
  {
    disableFastBarrel = false,
    targetPackages = ['platejs'],
    targetSpecifiers,
  } = {}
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
      targetPackages,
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
