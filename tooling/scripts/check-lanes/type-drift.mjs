// Cross-lane TypeScript exported symbol compatibility check for check-lanes.mjs.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  byLex,
  FROZEN_PATTERNS,
  LANE_MAP,
  matchesLane,
  toPosixPath,
} from './lane-map.mjs';

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const require = createRequire(import.meta.url);
let cachedTs = null;
const getTs = () => {
  cachedTs ??= require('@typescript/typescript6');
  return cachedTs;
};

const TS_EXT_RE = /\.(?:[cm]?ts|tsx)$/u;
const RESOLVE_CANDIDATES = [
  '',
  '.ts',
  '.tsx',
  '.mts',
  '/index.ts',
  '/index.tsx',
  '/index.mts',
];

function listTrackedFiles(rootDir) {
  const out = execFileSync('git', ['ls-files', '-z'], {
    cwd: rootDir,
    encoding: 'utf-8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split('\0').filter(Boolean);
}

function listChangedAndUntracked(rootDir, baseRef) {
  const diffOut = execFileSync(
    'git',
    ['diff', '--name-only', '-z', baseRef, '--'],
    {
      cwd: rootDir,
      encoding: 'utf-8',
      maxBuffer: 32 * 1024 * 1024,
    }
  );
  const untrackedOut = execFileSync(
    'git',
    ['ls-files', '--others', '--exclude-standard', '-z'],
    {
      cwd: rootDir,
      encoding: 'utf-8',
      maxBuffer: 32 * 1024 * 1024,
    }
  );
  return [
    ...new Set([
      ...diffOut.split('\0').filter(Boolean),
      ...untrackedOut.split('\0').filter(Boolean),
    ]),
  ].sort();
}

function resolveRelativeTsImport(fromRel, spec, knownFiles) {
  if (!spec.startsWith('.')) return null;
  const baseDir = posix.dirname(toPosixPath(fromRel));
  const raw = posix.normalize(posix.join(baseDir, spec));
  const stripped = raw.replace(/\.(?:[cm]?js|jsx)$/u, '');
  for (const suffix of RESOLVE_CANDIDATES) {
    const candidate = `${stripped}${suffix}`;
    if (knownFiles.has(candidate)) return candidate;
  }
  return null;
}

function collectStaticImportsFromSource(ts, fileName, sourceText) {
  const sf = ts.createSourceFile(
    fileName,
    sourceText,
    ts.ScriptTarget.Latest,
    true
  );
  const imports = [];
  for (const stmt of sf.statements) {
    if (
      ts.isImportDeclaration(stmt) &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const spec = stmt.moduleSpecifier.text;
      const clause = stmt.importClause;
      if (!clause) continue;
      const names = [];
      if (clause.name) names.push('default');
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          names.push('*');
        } else if (ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            names.push((el.propertyName ?? el.name).text);
          }
        }
      }
      if (names.length > 0) imports.push({ names, spec });
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const spec = stmt.moduleSpecifier.text;
      if (!stmt.exportClause) {
        imports.push({ names: ['*'], spec });
      } else if (ts.isNamedExports(stmt.exportClause)) {
        const names = stmt.exportClause.elements.map(
          (el) => (el.propertyName ?? el.name).text
        );
        if (names.length > 0) imports.push({ names, spec });
      } else if (ts.isNamespaceExport(stmt.exportClause)) {
        imports.push({ names: ['*'], spec });
      }
    }
  }
  return imports;
}

function readGitFileAtRef(rootDir, baseRef, relPath) {
  try {
    return execFileSync('git', ['show', `${baseRef}:${relPath}`], {
      cwd: rootDir,
      encoding: 'utf-8',
      maxBuffer: 16 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}

function createVirtualHost(ts, compilerOptions, virtualFiles, rootDir) {
  const baseHost = ts.createCompilerHost(compilerOptions, true);
  const normalizeKey = (fileName) => resolve(rootDir, fileName);
  const byAbs = new Map();
  for (const [absPath, content] of virtualFiles) {
    byAbs.set(normalizeKey(absPath), content);
  }
  return {
    ...baseHost,
    fileExists(fileName) {
      if (byAbs.has(normalizeKey(fileName))) return true;
      return baseHost.fileExists(fileName);
    },
    getCurrentDirectory: () => rootDir,
    getSourceFile(fileName, languageVersion, onError, shouldCreate) {
      const key = normalizeKey(fileName);
      if (byAbs.has(key)) {
        return ts.createSourceFile(
          fileName,
          byAbs.get(key),
          languageVersion,
          true
        );
      }
      return baseHost.getSourceFile(
        fileName,
        languageVersion,
        onError,
        shouldCreate
      );
    },
    readFile(fileName) {
      const key = normalizeKey(fileName);
      if (byAbs.has(key)) return byAbs.get(key);
      return baseHost.readFile(fileName);
    },
  };
}

function inspectExportedSymbols(ts, program, absFile) {
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(absFile);
  if (!sf) return new Map();
  const modSym = checker.getSymbolAtLocation(sf);
  if (!modSym) return new Map();
  const out = new Map();
  for (const rawSym of checker.getExportsOfModule(modSym)) {
    const sym =
      rawSym.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(rawSym)
        : rawSym;
    const isValue = Boolean(
      sym.flags &
      (ts.SymbolFlags.Value |
        ts.SymbolFlags.Function |
        ts.SymbolFlags.Variable |
        ts.SymbolFlags.Class |
        ts.SymbolFlags.Enum)
    );
    const isType = Boolean(
      sym.flags &
      (ts.SymbolFlags.Type |
        ts.SymbolFlags.Interface |
        ts.SymbolFlags.TypeAlias |
        ts.SymbolFlags.Class |
        ts.SymbolFlags.Enum)
    );
    let typeParamCount = 0;
    for (const decl of sym.getDeclarations() ?? []) {
      if (
        (ts.isInterfaceDeclaration(decl) ||
          ts.isTypeAliasDeclaration(decl) ||
          ts.isClassDeclaration(decl)) &&
        decl.typeParameters?.length
      ) {
        typeParamCount = Math.max(typeParamCount, decl.typeParameters.length);
      }
    }
    out.set(rawSym.name, {
      isType,
      isValue,
      name: rawSym.name,
      typeParamCount,
    });
  }
  return out;
}

/**
 * Invariant B: Exported TypeScript types of symbols imported by OTHER lanes from
 * this lane's modified files have not drifted incompatibly (checked via TS compiler API).
 */
export function checkCrossLaneTypeDrift({
  allFiles,
  baseRef = 'origin/next',
  baseSources,
  changedFiles,
  frozenPatterns = FROZEN_PATTERNS,
  headSources,
  lane,
  laneMap = LANE_MAP,
  rootDir = REPO_ROOT,
} = {}) {
  const ts = getTs();
  const realRoot = existsSync(rootDir)
    ? realpathSync(rootDir)
    : resolve(rootDir);
  const changedTsFiles = new Set(
    (changedFiles ?? listChangedAndUntracked(realRoot, baseRef))
      .map(toPosixPath)
      .filter((rel) => TS_EXT_RE.test(rel))
  );
  if (changedTsFiles.size === 0) {
    return { checkedSymbols: 0, errors: [], ok: true };
  }

  const repoFiles = allFiles ?? listTrackedFiles(realRoot);
  const knownFiles = new Set([
    ...repoFiles.map(toPosixPath),
    ...changedTsFiles,
  ]);
  const importedByOthers = new Map();

  for (const rawFile of repoFiles) {
    const rel = toPosixPath(rawFile);
    if (!TS_EXT_RE.test(rel)) continue;
    if (laneMap[lane] && matchesLane(laneMap[lane], rel, frozenPatterns)) {
      continue;
    }
    const isOtherLane = Object.entries(laneMap).some(
      ([otherName, def]) =>
        otherName !== lane && matchesLane(def, rel, frozenPatterns)
    );
    if (!isOtherLane) continue;

    const abs = resolve(realRoot, rel);
    const sourceText =
      headSources?.get(rel) ??
      (existsSync(abs) ? readFileSync(abs, 'utf-8') : null);
    if (!sourceText) continue;

    for (const entry of collectStaticImportsFromSource(ts, rel, sourceText)) {
      const target = resolveRelativeTsImport(rel, entry.spec, knownFiles);
      if (!target || !changedTsFiles.has(target)) continue;
      let symbolSet = importedByOthers.get(target);
      if (!symbolSet) {
        symbolSet = new Set();
        importedByOthers.set(target, symbolSet);
      }
      for (const name of entry.names) symbolSet.add(name);
    }
  }

  if (importedByOthers.size === 0) {
    return { checkedSymbols: 0, errors: [], ok: true };
  }

  const compilerOptions = {
    allowSyntheticDefaultImports: true,
    esModuleInterop: true,
    jsx: ts.JsxEmit.ReactJSX,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    noEmit: true,
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
  };

  const errors = [];
  let checkedSymbols = 0;

  for (const [targetRel, symbolNames] of importedByOthers) {
    const baseText = baseSources?.has(targetRel)
      ? baseSources.get(targetRel)
      : readGitFileAtRef(realRoot, baseRef, targetRel);
    if (baseText === null || baseText === undefined) continue;

    const targetAbs = resolve(realRoot, targetRel);
    const headText = headSources?.has(targetRel)
      ? headSources.get(targetRel)
      : existsSync(targetAbs)
        ? readFileSync(targetAbs, 'utf-8')
        : null;
    if (headText === null) {
      errors.push(
        `[${lane}] Deleted cross-lane imported file ${targetRel} (imported symbols: ${[...symbolNames].sort(byLex).join(', ')})`
      );
      continue;
    }

    const baseDir = dirname(targetAbs);
    const ext = targetRel.endsWith('.tsx') ? '.tsx' : '.ts';
    const baseVirtualAbs = join(baseDir, `__check_lanes_base__${ext}`);
    const headVirtualAbs = join(baseDir, `__check_lanes_head__${ext}`);
    const probeVirtualAbs = join(baseDir, '__check_lanes_probe__.ts');

    const virtualFiles = new Map([
      [baseVirtualAbs, baseText],
      [headVirtualAbs, headText],
    ]);
    if (baseSources) {
      for (const [rel, text] of baseSources) {
        if (rel !== targetRel) virtualFiles.set(resolve(realRoot, rel), text);
      }
    }
    if (headSources) {
      for (const [rel, text] of headSources) {
        if (rel !== targetRel) virtualFiles.set(resolve(realRoot, rel), text);
      }
    }

    const inspectHost = createVirtualHost(
      ts,
      compilerOptions,
      virtualFiles,
      realRoot
    );
    const inspectProgram = ts.createProgram(
      [baseVirtualAbs, headVirtualAbs],
      compilerOptions,
      inspectHost
    );
    const baseExports = inspectExportedSymbols(
      ts,
      inspectProgram,
      baseVirtualAbs
    );
    const headExports = inspectExportedSymbols(
      ts,
      inspectProgram,
      headVirtualAbs
    );

    const targets = symbolNames.has('*')
      ? [...baseExports.keys()].sort(byLex)
      : [...symbolNames].sort(byLex);

    const probeLines = [
      `import type * as BaseMod from './__check_lanes_base__';`,
      `import type * as HeadMod from './__check_lanes_head__';`,
      `declare const __assertAssign: <T>(value: T) => void;`,
    ];
    const probeSymbols = [];

    for (const symName of targets) {
      const baseSym = baseExports.get(symName);
      if (!baseSym) continue;
      checkedSymbols += 1;
      const headSym = headExports.get(symName);
      if (!headSym) {
        errors.push(
          `[${lane}] Removed cross-lane exported symbol "${symName}" in ${targetRel}`
        );
        continue;
      }
      const safeId = symName.replace(/[^a-zA-Z0-9_]/gu, '_');
      if (baseSym.isValue) {
        if (!headSym.isValue) {
          errors.push(
            `[${lane}] Exported value "${symName}" became type-only in ${targetRel}`
          );
          continue;
        }
        probeLines.push(
          `// @symbol:${symName}:value`,
          `__assertAssign<typeof BaseMod['${symName}']>(null as unknown as typeof HeadMod['${symName}']);`
        );
        probeSymbols.push({ kind: 'value', symName });
      }
      if (baseSym.isType) {
        if (!headSym.isType) {
          errors.push(
            `[${lane}] Exported type "${symName}" was removed in ${targetRel}`
          );
          continue;
        }
        const typeArgs =
          baseSym.typeParamCount > 0
            ? `<${Array.from({ length: baseSym.typeParamCount }, () => 'any').join(', ')}>`
            : '';
        probeLines.push(
          `// @symbol:${symName}:type-out`,
          `declare const __head_${safeId}: HeadMod.${symName}${typeArgs};`,
          `__assertAssign<BaseMod.${symName}${typeArgs}>(__head_${safeId});`,
          `// @symbol:${symName}:type-in`,
          `declare const __base_${safeId}: BaseMod.${symName}${typeArgs};`,
          `__assertAssign<HeadMod.${symName}${typeArgs}>(__base_${safeId});`
        );
        probeSymbols.push({ kind: 'type', symName });
      }
    }

    if (probeSymbols.length === 0) continue;

    virtualFiles.set(probeVirtualAbs, `${probeLines.join('\n')}\n`);
    const probeHost = createVirtualHost(
      ts,
      compilerOptions,
      virtualFiles,
      realRoot
    );
    const probeProgram = ts.createProgram(
      [baseVirtualAbs, headVirtualAbs, probeVirtualAbs],
      compilerOptions,
      probeHost
    );
    const probeSf = probeProgram.getSourceFile(probeVirtualAbs);
    const diagnostics = probeProgram.getSemanticDiagnostics(probeSf);
    for (const diag of diagnostics) {
      const msg = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
      let culprit = targetRel;
      if (probeSf && diag.start !== undefined) {
        const { line } = probeSf.getLineAndCharacterOfPosition(diag.start);
        for (let i = line; i >= 0; i -= 1) {
          const textLine = probeLines[i] ?? '';
          const match = /^\/\/ @symbol:([^:]+):(.+)$/u.exec(textLine);
          if (match) {
            culprit = `${targetRel}#${match[1]} (${match[2]})`;
            break;
          }
        }
      }
      errors.push(
        `[${lane}] Incompatible cross-lane type drift at ${culprit}: ${msg}`
      );
    }
  }

  return {
    checkedSymbols,
    errors,
    ok: errors.length === 0,
  };
}
