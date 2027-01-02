import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type * as TS from '@typescript/typescript6';

import { needsPlateDistBuild } from '../../../tooling/scripts/ensure-platejs-dist.mjs';
import {
  enforceBaseline,
  groupFindings,
} from '../../../tooling/scripts/finding-baseline.mjs';
import {
  API_REFERENCE_CACHE_SCHEMA_VERSION,
  computeApiReferenceManifestInputHash,
  computeApiReferenceStatSignature,
  isIncludedByPackageFiles,
  outputPath,
  packageDirectory,
  packageName,
  readFreshApiReferenceCache,
  readFreshApiReferenceCacheByStat,
  repoRoot,
  writeApiReferenceCache,
} from './build-api-reference/cache.mts';
import {
  extractEntrypoint,
  findRegionSourceAtOffset,
  type PublicTypeExport,
  resolveSymbol,
  specifier,
  type SymbolFact,
} from './build-api-reference/extract.mts';

export {
  API_REFERENCE_CACHE_SCHEMA_VERSION,
  computeApiReferenceManifestInputHash,
  computeApiReferenceStatSignature,
  findRegionSourceAtOffset,
  isIncludedByPackageFiles,
  readFreshApiReferenceCache,
  readFreshApiReferenceCacheByStat,
  writeApiReferenceCache,
};

let ts!: typeof TS;

async function ensureTs() {
  if (!ts) {
    const mod = await import('@typescript/typescript6');
    ts = mod.default;
  }
  return ts;
}

const scriptPath = fileURLToPath(import.meta.url);
const baselineFile = 'apps/www/api-reference-baseline.json';
const undocumentedRule = 'undocumented-export';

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
      const symbol = resolveSymbol(ts, checker, exported);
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
      ts,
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
