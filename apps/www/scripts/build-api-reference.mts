import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type * as TS from '@typescript/typescript6';

import { needsPlateDistBuild } from '../../../tooling/scripts/ensure-platejs-dist.mjs';
import {
  enforceBaseline,
  groupFindings,
} from '../../../tooling/scripts/finding-baseline.mjs';

let ts!: typeof TS;

async function ensureTs() {
  if (!ts) {
    const mod = await import('@typescript/typescript6');
    ts = mod.default;
  }
  return ts;
}

type SymbolFact = {
  aliases: string[];
  documentation: string;
  entrypoint: string;
  kind: string;
  name: string;
  runtime: boolean;
  signature: string;
  source: string | null;
  typeParameters: string[];
};

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(appRoot, '../..');
const scriptPath = fileURLToPath(import.meta.url);
const declarationSuffixPattern = /\.d\.ts$/;
const outputPath = join(appRoot, 'src/generated/api-reference-manifest.json');
const defaultCachePath = join(
  appRoot,
  'node_modules/.cache/plate-www/api-reference-manifest.json'
);
const baselineFile = 'apps/www/api-reference-baseline.json';
const undocumentedRule = 'undocumented-export';
const packageName = 'platejs';
const packageDirectory = join(repoRoot, 'packages/platejs');
const DIST_INPUT_PATTERN = /\.(?:d\.[cm]?ts|[cm]?js|json)$/u;

export const API_REFERENCE_CACHE_SCHEMA_VERSION = 1;

const sha256Buffer = (value: Buffer | string) =>
  createHash('sha256').update(value).digest('hex');

const globToRegExp = (pattern: string) => {
  const normalized = pattern.replace(/^\.\//u, '').replace(/\/+$/u, '');
  let source = '^';
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          source += '(?:.*/)?';
          i += 2;
        } else {
          source += '.*';
          i += 1;
        }
      } else {
        source += '[^/]*';
      }
    } else if (ch === '?') {
      source += '[^/]';
    } else if ('\\^$+?.()|[]{}'.includes(ch)) {
      source += `\\${ch}`;
    } else {
      source += ch;
    }
  }
  const hasGlob = /[*?]/u.test(normalized);
  source += hasGlob ? '$' : '(?:/.*)?$';
  return new RegExp(source, 'u');
};

export const isIncludedByPackageFiles = (
  relPath: string,
  filesPatterns: readonly string[] | undefined
) => {
  const normalized = relPath.replaceAll('\\', '/').replace(/^\.\//u, '');
  if (normalized === 'package.json') return true;
  if (!Array.isArray(filesPatterns)) return true;

  let included = false;
  for (const rawPattern of filesPatterns) {
    if (typeof rawPattern !== 'string' || rawPattern.trim() === '') continue;
    const negated = rawPattern.startsWith('!');
    const pattern = negated ? rawPattern.slice(1) : rawPattern;
    if (globToRegExp(pattern).test(normalized)) {
      included = !negated;
    }
  }
  return included;
};

const walkDistFiles = (dir: string, rel = ''): string[] => {
  if (!existsSync(dir)) return [];
  const entries = readdirSync(dir, { withFileTypes: true }).toSorted((a, b) =>
    a.name.localeCompare(b.name)
  );
  const files: string[] = [];
  for (const entry of entries) {
    const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkDistFiles(fullPath, nextRel));
    } else if (entry.isFile() && DIST_INPUT_PATTERN.test(entry.name)) {
      files.push(nextRel);
    }
  }
  return files;
};

export const computeApiReferenceManifestInputHash = ({
  packageDir = packageDirectory,
  scriptFile = scriptPath,
}: {
  packageDir?: string;
  scriptFile?: string;
} = {}) => {
  const hash = createHash('sha256').update(
    `api-reference-manifest:v${API_REFERENCE_CACHE_SCHEMA_VERSION}\0`
  );
  hash.update('script\0').update(readFileSync(scriptFile)).update('\0');
  hash
    .update('package.json\0')
    .update(readFileSync(join(packageDir, 'package.json')))
    .update('\0');
  const distDir = join(packageDir, 'dist');
  for (const relPath of walkDistFiles(distDir)) {
    hash
      .update(relPath)
      .update('\0')
      .update(readFileSync(join(distDir, relPath)))
      .update('\0');
  }
  return hash.digest('hex');
};

export const readFreshApiReferenceCache = ({
  cachePath = defaultCachePath,
  inputSha256,
  manifestPath = outputPath,
}: {
  cachePath?: string;
  inputSha256: string;
  manifestPath?: string;
}) => {
  if (!existsSync(manifestPath) || !existsSync(cachePath)) return false;
  try {
    const stamp = JSON.parse(readFileSync(cachePath, 'utf-8')) as {
      inputSha256?: string;
      outputSha256?: string;
      schemaVersion?: number;
    };
    if (
      stamp.schemaVersion !== API_REFERENCE_CACHE_SCHEMA_VERSION ||
      stamp.inputSha256 !== inputSha256 ||
      typeof stamp.outputSha256 !== 'string'
    ) {
      return false;
    }
    return sha256Buffer(readFileSync(manifestPath)) === stamp.outputSha256;
  } catch {
    return false;
  }
};

export const computeApiReferenceStatSignature = ({
  manifestPath = outputPath,
  packageDir = packageDirectory,
  scriptFile = scriptPath,
}: {
  manifestPath?: string;
  packageDir?: string;
  scriptFile?: string;
} = {}) => {
  if (!existsSync(manifestPath) || !existsSync(scriptFile)) return null;
  const pkgJsonPath = join(packageDir, 'package.json');
  if (!existsSync(pkgJsonPath)) return null;

  const hash = createHash('sha256').update(
    `api-reference-stat:v${API_REFERENCE_CACHE_SCHEMA_VERSION}\0`
  );
  const addStat = (label: string, filePath: string) => {
    const st = statSync(filePath);
    hash.update(`${label}\0${st.size}\0${st.mtimeMs}\n`);
  };
  addStat('script', scriptFile);
  addStat('package.json', pkgJsonPath);
  addStat('manifest', manifestPath);
  const distDir = join(packageDir, 'dist');
  for (const relPath of walkDistFiles(distDir)) {
    addStat(relPath, join(distDir, relPath));
  }
  return hash.digest('hex');
};

export const readFreshApiReferenceCacheByStat = ({
  cachePath = defaultCachePath,
  manifestPath = outputPath,
  packageDir = packageDirectory,
  scriptFile = scriptPath,
}: {
  cachePath?: string;
  manifestPath?: string;
  packageDir?: string;
  scriptFile?: string;
} = {}) => {
  if (!existsSync(manifestPath) || !existsSync(cachePath)) return false;
  try {
    const stamp = JSON.parse(readFileSync(cachePath, 'utf-8')) as {
      schemaVersion?: number;
      statSignature?: string;
    };
    if (
      stamp.schemaVersion !== API_REFERENCE_CACHE_SCHEMA_VERSION ||
      typeof stamp.statSignature !== 'string'
    ) {
      return false;
    }
    const statSignature = computeApiReferenceStatSignature({
      manifestPath,
      packageDir,
      scriptFile,
    });
    return statSignature !== null && stamp.statSignature === statSignature;
  } catch {
    return false;
  }
};

export const writeApiReferenceCache = ({
  cachePath = defaultCachePath,
  inputSha256,
  manifestPath = outputPath,
  packageDir = packageDirectory,
  scriptFile = scriptPath,
}: {
  cachePath?: string;
  inputSha256: string;
  manifestPath?: string;
  packageDir?: string;
  scriptFile?: string;
}) => {
  if (!existsSync(manifestPath)) return;
  mkdirSync(dirname(cachePath), { recursive: true });
  const statSignature = computeApiReferenceStatSignature({
    manifestPath,
    packageDir,
    scriptFile,
  });
  const tempPath = `${cachePath}.${process.pid}.tmp`;
  writeFileSync(
    tempPath,
    `${JSON.stringify({
      inputSha256,
      outputSha256: sha256Buffer(readFileSync(manifestPath)),
      schemaVersion: API_REFERENCE_CACHE_SCHEMA_VERSION,
      ...(statSignature ? { statSignature } : {}),
    })}\n`
  );
  renameSync(tempPath, cachePath);
};

const specifier = (entrypoint: string) =>
  entrypoint === '.' ? packageName : `${packageName}${entrypoint.slice(1)}`;

const symbolKind = (symbol: TS.Symbol) => {
  const { flags } = symbol;

  if (flags & ts.SymbolFlags.Interface) return 'interface';
  if (flags & ts.SymbolFlags.TypeAlias) return 'type';
  if (flags & ts.SymbolFlags.Class) return 'class';
  if (flags & ts.SymbolFlags.Function) return 'function';
  if (flags & ts.SymbolFlags.Enum) return 'enum';
  if (flags & ts.SymbolFlags.Variable) return 'const';
  if (flags & ts.SymbolFlags.NamespaceModule) return 'namespace';

  return 'symbol';
};

const regionIndexCache = new WeakMap<
  TS.SourceFile,
  Array<{ offset: number; source: string }>
>();
const resolvedSourceCache = new Map<string, string>();

const getRegionIndex = (sourceFile: TS.SourceFile) => {
  let regions = regionIndexCache.get(sourceFile);
  if (regions) return regions;

  regions = [];
  for (const match of sourceFile.text.matchAll(/#region ([^\n]+\.d\.ts)/g)) {
    regions.push({ offset: match.index ?? 0, source: match[1] });
  }
  regionIndexCache.set(sourceFile, regions);
  return regions;
};

export const findRegionSourceAtOffset = (
  regions: ReadonlyArray<{ offset: number; source: string }>,
  start: number
) => {
  if (regions.length === 0) return null;

  let lo = 0;
  let hi = regions.length - 1;
  let matchedIndex = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (regions[mid].offset < start) {
      matchedIndex = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return matchedIndex === -1 ? null : regions[matchedIndex].source;
};

const findSource = (sourceFile: TS.SourceFile, declaration: TS.Declaration) => {
  const declarationSource = findRegionSourceAtOffset(
    getRegionIndex(sourceFile),
    declaration.getStart(sourceFile)
  );
  if (!declarationSource) return null;
  const cached = resolvedSourceCache.get(declarationSource);
  if (cached !== undefined) return cached;

  const sourceStem = declarationSource.replace(declarationSuffixPattern, '');
  const candidates = [`${sourceStem}.ts`, `${sourceStem}.tsx`];
  let resolved = relative(
    repoRoot,
    join(packageDirectory, candidates[0])
  ).replaceAll('\\', '/');
  for (const candidate of candidates) {
    const candidatePath = join(packageDirectory, candidate);
    if (existsSync(candidatePath)) {
      resolved = relative(repoRoot, candidatePath).replaceAll('\\', '/');
      break;
    }
  }
  resolvedSourceCache.set(declarationSource, resolved);
  return resolved;
};

const resolveSymbol = (checker: TS.TypeChecker, symbol: TS.Symbol) =>
  symbol.flags & ts.SymbolFlags.Alias
    ? checker.getAliasedSymbol(symbol)
    : symbol;

type PublicTypeExport = { entrypoint: string; name: string };

const formatDeclaration = (
  declaration: TS.Declaration,
  checker: TS.TypeChecker,
  publicExports: Map<TS.Symbol, PublicTypeExport[]>
) => {
  const sourceFile = declaration.getSourceFile();
  const rawText = declaration.getText(sourceFile);
  if (!rawText.includes('plitejs')) return rawText;

  const start = declaration.getStart(sourceFile);
  const replacements: Array<{ end: number; start: number; text: string }> = [];

  const visit = (node: TS.Node) => {
    if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal) &&
      node.qualifier
    ) {
      const moduleName = node.argument.literal.text;

      if (moduleName === 'plitejs' || moduleName.startsWith('plitejs/')) {
        let { qualifier } = node;

        while (ts.isQualifiedName(qualifier)) qualifier = qualifier.left;

        const qualifierName = qualifier.text;
        const symbol = checker.getSymbolAtLocation(qualifier);
        const resolved = symbol && resolveSymbol(checker, symbol);
        const candidates = resolved?.declarations?.length
          ? publicExports.get(resolved)
          : undefined;
        const preferredEntrypoint = moduleName.replace(/^plitejs/, 'platejs');
        const candidate = candidates
          ?.filter((entry) => entry.name === qualifierName)
          .sort(
            (left, right) =>
              Number(right.entrypoint === preferredEntrypoint) -
                Number(left.entrypoint === preferredEntrypoint) ||
              left.entrypoint.length - right.entrypoint.length ||
              left.entrypoint.localeCompare(right.entrypoint)
          )[0];

        if (!candidate) {
          throw new Error(
            `No identical public Plate export for ${moduleName}.${qualifierName}.`
          );
        }

        replacements.push({
          end: node.argument.literal.end - start,
          start: node.argument.literal.getStart(sourceFile) - start,
          text: JSON.stringify(candidate.entrypoint),
        });
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(declaration);

  return replacements
    .sort((left, right) => right.start - left.start)
    .reduce(
      (text, replacement) =>
        text.slice(0, replacement.start) +
        replacement.text +
        text.slice(replacement.end),
      rawText
    );
};

const extractEntrypoint = (
  packageRoot: string,
  entrypoint: string,
  declarationRelativePath: string,
  runtimeNames: Set<string>,
  program: TS.Program,
  publicExports: Map<TS.Symbol, PublicTypeExport[]>
) => {
  const declarationPath = join(packageRoot, declarationRelativePath);
  const checker = program.getTypeChecker();
  const sourceFile = program.getSourceFile(declarationPath);

  if (!sourceFile) {
    throw new Error(`Missing packed declaration ${declarationRelativePath}.`);
  }

  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);

  if (!moduleSymbol) {
    throw new Error(
      `Cannot inspect packed entrypoint ${specifier(entrypoint)}.`
    );
  }

  const exportedSymbols = checker
    .getExportsOfModule(moduleSymbol)
    .sort((left, right) => left.name.localeCompare(right.name));
  const declarationNames = new Set(
    exportedSymbols.map((symbol) => symbol.name)
  );

  for (const runtimeName of runtimeNames) {
    if (!declarationNames.has(runtimeName)) {
      throw new Error(
        `${specifier(entrypoint)} exports runtime value ${runtimeName} without a declaration.`
      );
    }
  }

  return exportedSymbols.map((exportedSymbol): SymbolFact => {
    const symbol = resolveSymbol(checker, exportedSymbol);
    const declarations = symbol.declarations ?? [];
    const functionDeclarations = declarations.filter(ts.isFunctionDeclaration);
    const declaration = declarations[0];
    const declarationSourceFile = declaration?.getSourceFile();
    const aliases =
      symbol.name === exportedSymbol.name ? [] : [symbol.name].sort();
    const typeParameters =
      declaration && 'typeParameters' in declaration
        ? (
            (declaration.typeParameters as
              | TS.NodeArray<TS.TypeParameterDeclaration>
              | undefined) ?? []
          ).map((parameter) => parameter.getText(declarationSourceFile))
        : [];

    return {
      aliases,
      documentation: ts.displayPartsToString(
        symbol.getDocumentationComment(checker)
      ),
      entrypoint: specifier(entrypoint),
      kind: symbolKind(symbol),
      name: exportedSymbol.name,
      runtime: runtimeNames.has(exportedSymbol.name),
      signature:
        functionDeclarations.length > 1
          ? functionDeclarations
              .map((fnDecl) =>
                formatDeclaration(fnDecl, checker, publicExports)
              )
              .join('\n')
          : declaration
            ? formatDeclaration(declaration, checker, publicExports)
            : checker.typeToString(
                checker.getTypeOfSymbolAtLocation(exportedSymbol, sourceFile),
                sourceFile,
                ts.TypeFormatFlags.NoTruncation
              ),
      source: declaration
        ? findSource(declaration.getSourceFile(), declaration)
        : null,
      typeParameters,
    };
  });
};

const runBaselineEnforcement = (
  symbols: Record<string, SymbolFact>,
  args: Set<string>
) => {
  process.exitCode = enforceBaseline({
    file: baselineFile,
    found: {
      [undocumentedRule]: {},
      ...groupFindings(
        Object.values(symbols)
          .filter((fact) => !fact.documentation.trim())
          .map((fact) => ({
            file: fact.entrypoint,
            identity: fact.name,
            rule: undocumentedRule,
          }))
      ),
    },
    lowerCommand: 'pnpm --filter www api-reference',
    mode:
      (['check', 'init'] as const).find((mode) => args.has(`--${mode}`)) ??
      'lower',
    newFindingsHelp: `Each public ${packageName} export needs a doc comment that says what it is for. Write it on the declaration in the package source.`,
    rules: [undocumentedRule],
  });
};

const main = async (argv = process.argv.slice(2)) => {
  const args = new Set(argv);
  const manifestOnly = args.has('--manifest-only');
  const force = args.has('--force');

  if (
    !(
      process.env.TURBO_HASH &&
      existsSync(join(packageDirectory, 'dist/index.d.ts'))
    ) &&
    needsPlateDistBuild(repoRoot)
  ) {
    execFileSync(
      process.execPath,
      [join(repoRoot, 'tooling/scripts/ensure-platejs-dist.mjs')],
      {
        cwd: repoRoot,
        stdio: 'inherit',
      }
    );
  }

  let inputSha256: string | null = null;
  let isCacheFresh = false;
  if (!force) {
    if (readFreshApiReferenceCacheByStat()) {
      isCacheFresh = true;
    } else {
      inputSha256 = computeApiReferenceManifestInputHash();
      if (readFreshApiReferenceCache({ inputSha256 })) {
        writeApiReferenceCache({ inputSha256 });
        isCacheFresh = true;
      }
    }
  }
  if (isCacheFresh) {
    if (manifestOnly) return;
    if (args.has('--check')) {
      const cachedManifest = JSON.parse(readFileSync(outputPath, 'utf-8')) as {
        packages?: Record<string, { symbols?: Record<string, SymbolFact> }>;
      };
      const cachedSymbols = cachedManifest.packages?.[packageName]?.symbols;
      if (cachedSymbols) {
        runBaselineEnforcement(cachedSymbols, args);
        return;
      }
    }
  }

  inputSha256 ??= computeApiReferenceManifestInputHash();

  await ensureTs();

  const packageJson = JSON.parse(
    readFileSync(join(packageDirectory, 'package.json'), 'utf-8')
  ) as {
    exports: Record<
      string,
      string | { default?: string; import?: string; types?: string }
    >;
    files?: string[];
  };
  const entrypoints = Object.entries(packageJson.exports).flatMap(
    ([entrypoint, target]) => {
      if (typeof target === 'string' || !target.types) return [];

      const runtime = target.import ?? target.default;

      if (!runtime) {
        throw new Error(
          `${specifier(entrypoint)} has packed types but no runtime output.`
        );
      }

      if (
        !isIncludedByPackageFiles(target.types, packageJson.files) ||
        !existsSync(join(packageDirectory, target.types))
      ) {
        throw new Error(`Missing packed declaration ${target.types}.`);
      }

      if (
        !isIncludedByPackageFiles(runtime, packageJson.files) ||
        !existsSync(join(packageDirectory, runtime))
      ) {
        throw new Error(
          `${specifier(entrypoint)} has packed types but no runtime output.`
        );
      }

      return [{ declaration: target.types, entrypoint, runtime }];
    }
  );

  const runTag = Date.now();
  const runtimeImportsPromise = Promise.all(
    entrypoints.map(async (entry) => {
      const runtimePath = join(packageDirectory, entry.runtime);
      const runtimeModule = (await import(
        `${pathToFileURL(runtimePath).href}?api-reference=${runTag}`
      )) as Record<string, unknown>;
      return [entry.entrypoint, new Set(Object.keys(runtimeModule))] as const;
    })
  );

  const program = ts.createProgram(
    entrypoints.map((entry) => join(packageDirectory, entry.declaration)),
    {
      allowJs: false,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      noEmit: true,
      skipLibCheck: true,
      target: ts.ScriptTarget.ESNext,
    }
  );
  const checker = program.getTypeChecker();
  const publicExports = new Map<TS.Symbol, PublicTypeExport[]>();

  for (const entry of entrypoints) {
    const sourceFile = program.getSourceFile(
      join(packageDirectory, entry.declaration)
    );
    const moduleSymbol = sourceFile && checker.getSymbolAtLocation(sourceFile);

    if (!moduleSymbol) continue;

    for (const exported of checker.getExportsOfModule(moduleSymbol)) {
      const symbol = resolveSymbol(checker, exported);
      const entries = publicExports.get(symbol) ?? [];
      entries.push({
        entrypoint: specifier(entry.entrypoint),
        name: exported.name,
      });
      publicExports.set(symbol, entries);
    }
  }

  const runtimeNamesByEntrypoint = new Map(await runtimeImportsPromise);
  const symbols: Record<string, SymbolFact> = {};

  for (const entry of entrypoints) {
    const facts = extractEntrypoint(
      packageDirectory,
      entry.entrypoint,
      entry.declaration,
      runtimeNamesByEntrypoint.get(entry.entrypoint) ?? new Set(),
      program,
      publicExports
    );

    for (const fact of facts) {
      const id = `${fact.entrypoint}:${fact.name}`;

      if (symbols[id]) throw new Error(`Duplicate API fact ${id}.`);

      symbols[id] = fact;
    }
  }

  const manifest = `${JSON.stringify(
    {
      packages: {
        [packageName]: {
          symbols: Object.fromEntries(
            Object.entries(symbols).sort(([left], [right]) =>
              left.localeCompare(right)
            )
          ),
        },
      },
      schemaVersion: 1,
    },
    null,
    2
  )}\n`;

  let existing: string | null = null;
  try {
    existing = readFileSync(outputPath, 'utf-8');
  } catch {
    existing = null;
  }

  if (existing !== manifest) {
    mkdirSync(dirname(outputPath), { recursive: true });
    const tempOutputPath = `${outputPath}.${process.pid}.tmp`;
    writeFileSync(tempOutputPath, manifest);
    renameSync(tempOutputPath, outputPath);
  }

  writeApiReferenceCache({ inputSha256 });

  if (manifestOnly) return;

  runBaselineEnforcement(symbols, args);
};

const isMain = () => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(scriptPath);
  } catch {
    return resolve(process.argv[1]) === scriptPath;
  }
};

if (isMain()) {
  await main();
}
