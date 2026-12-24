#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runContractReachabilityAudit } from './check-contract-reachability.mjs';
import { runPackageKitExportAudit } from './check-package-kit-exports.mjs';
import { runPlateDocCodeContractAudit } from './check-plate-doc-code-contracts.mjs';

// TypeScript 7 exposes its parser only under `typescript/unstable/*`, so this
// check lazy-loads the pinned TypeScript 6 compiler API only when a test file
// contains `declare`.
const require = createRequire(import.meta.url);
let cachedTs = null;
const getTs = () => {
  cachedTs ??= require('@typescript/typescript6');
  return cachedTs;
};

const compareStrings = (left, right) => {
  if (left < right) return -1;
  if (left > right) return 1;

  return 0;
};

const root = process.cwd();
const TEST_FILE_RE = /\.(?:spec|test)\.[cm]?[tj]sx?$/;
const CONTRACT_FILE_RE = /-contract(?:\.(?:spec|test))?\.[cm]?[tj]sx?$/;
const DECLARE_KEYWORD_RE = /\bdeclare\b/;

const isAmbientValueStatement = (ts, statement) =>
  (ts.isVariableStatement(statement) ||
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement)) &&
  ts.canHaveModifiers(statement) &&
  (ts
    .getModifiers(statement)
    ?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword) ??
    false);

const hasTopLevelAmbientValueDeclaration = (file, source) => {
  if (!DECLARE_KEYWORD_RE.test(source)) return false;

  const ts = getTs();
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    false
  );

  return sourceFile.statements.some((statement) =>
    isAmbientValueStatement(ts, statement)
  );
};

const packageSlugs = ['platejs', 'test', 'cli'];

const packageTestTargets = packageSlugs.map((slug) => {
  const dir = join(root, 'packages', slug);

  return {
    dir,
    roots: ['src', 'test'].filter((rootName) =>
      existsSync(join(dir, rootName))
    ),
  };
});

const spawnAsync = (command, args) =>
  new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('close', (status, signal) => {
      resolvePromise(status ?? (signal ? 128 : 1));
    });
  });

const resolveTypecheckCommand = (configRelPath) => {
  const localBun = join(root, 'node_modules', '.bin', 'bun');
  if (existsSync(localBun)) {
    const force =
      process.env.PLATE_CHECK_NO_CACHE === '1' ||
      process.env.PLATE_CHECK_NO_CACHE === 'true' ||
      process.env.TURBO_FORCE === '1' ||
      process.env.TURBO_FORCE === 'true';
    return {
      args: [
        'check',
        '--no-script',
        force ? '-f' : '-i',
        '-p',
        configRelPath,
        '--noEmit',
        '--no-pretty',
      ],
      command: localBun,
    };
  }
  return {
    args: ['exec', 'tsc', '-p', configRelPath, '--noEmit'],
    command: 'pnpm',
  };
};

const toPosixPath = (path) => path.split(sep).join('/');

const isPathInside = (parent, child) => {
  const path = relative(parent, child);

  return (
    path !== '' &&
    path !== '..' &&
    !path.startsWith(`..${sep}`) &&
    !isAbsolute(path)
  );
};

const readGenericTypeConfig = (repoRoot, configPath) => {
  const relativeConfigPath = toPosixPath(relative(repoRoot, configPath));
  let config;

  try {
    config = JSON.parse(readFileSync(configPath, 'utf-8'));
  } catch (error) {
    throw new Error(`Invalid generic type config ${relativeConfigPath}.`, {
      cause: error,
    });
  }

  if (!Array.isArray(config.files) || config.files.length === 0) {
    throw new Error(
      `Generic type config ${relativeConfigPath} must declare a non-empty files array.`
    );
  }

  const testRoot = dirname(configPath);
  const files = config.files.map((file) => {
    if (typeof file !== 'string' || file.length === 0) {
      throw new Error(
        `Generic type config ${relativeConfigPath} contains an invalid file declaration.`
      );
    }

    const resolvedFile = resolve(testRoot, file);
    const relativeFile = toPosixPath(relative(repoRoot, resolvedFile));

    if (!isPathInside(testRoot, resolvedFile)) {
      throw new Error(
        `Generic type config ${relativeConfigPath} declares ${relativeFile} outside its package test root.`
      );
    }
    if (!existsSync(resolvedFile) || !statSync(resolvedFile).isFile()) {
      throw new Error(
        `Generic type config ${relativeConfigPath} declares missing file ${relativeFile}.`
      );
    }

    return resolvedFile;
  });

  if (new Set(files).size !== files.length) {
    throw new Error(
      `Generic type config ${relativeConfigPath} contains duplicate file declarations.`
    );
  }

  const packageDir = dirname(testRoot);
  const packageJsonPath = join(packageDir, 'package.json');

  if (!existsSync(packageJsonPath)) {
    throw new Error(
      `Generic type config ${relativeConfigPath} has no owning package.json.`
    );
  }

  const { name } = JSON.parse(readFileSync(packageJsonPath, 'utf-8'));

  if (typeof name !== 'string' || name.length === 0) {
    throw new Error(
      `Generic type config ${relativeConfigPath} has no owning package name.`
    );
  }

  return {
    configPath,
    files: Object.freeze(files),
    name,
  };
};

export const discoverGenericTypeConfigs = (repoRoot) => {
  const packagesDir = join(repoRoot, 'packages');

  return readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) =>
      join(packagesDir, entry.name, 'test', 'tsconfig.generic-types.json')
    )
    .filter(existsSync)
    .sort()
    .map((configPath) => readGenericTypeConfig(repoRoot, configPath));
};

export const createGenericTypecheckGates = (repoRoot, configs) =>
  configs.map((config) => ({
    args: [
      'exec',
      'tsc',
      '-p',
      toPosixPath(relative(repoRoot, config.configPath)),
      '--noEmit',
    ],
    command: 'pnpm',
    label: `${config.name} generic type contracts (${config.files.length} ${config.files.length === 1 ? 'file' : 'files'})`,
  }));

const isTestFile = (fileName) =>
  TEST_FILE_RE.test(fileName) || CONTRACT_FILE_RE.test(fileName);

const collectTestFiles = (dir) => {
  const entries = readdirSync(dir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (entry.name === 'dist' || entry.name === 'node_modules') continue;

    const path = join(dir, entry.name);

    if (entry.isDirectory()) {
      files.push(...collectTestFiles(path));
      continue;
    }

    if (!entry.isFile()) continue;
    if (!isTestFile(entry.name)) continue;
    files.push(path);
  }

  return files.sort(compareStrings);
};

export const collectPackageTestFiles = (target, genericTypeFiles = new Set()) =>
  target.roots
    .flatMap((rootName) => collectTestFiles(join(target.dir, rootName)))
    .filter((file) => {
      if (genericTypeFiles.has(file)) return false;

      if (
        hasTopLevelAmbientValueDeclaration(file, readFileSync(file, 'utf-8'))
      ) {
        throw new Error(
          `Runtime test contract ${toPosixPath(relative(root, file))} contains a top-level ambient value declaration. Declare it in the owning package's test/tsconfig.generic-types.json files array.`
        );
      }

      return true;
    })
    .sort();

const main = async () => {
  const genericTypeConfigs = discoverGenericTypeConfigs(root);
  const genericTypeFiles = new Set(
    genericTypeConfigs.flatMap((config) => config.files)
  );

  // Start type-contract checking concurrently with the in-process JS audits.
  const typeContractsCmd = resolveTypecheckCommand(
    'packages/platejs/tsconfig.type-tests.json'
  );
  const typeContractsPromise = spawnAsync(
    typeContractsCmd.command,
    typeContractsCmd.args
  );
  const genericGatePromises = createGenericTypecheckGates(
    root,
    genericTypeConfigs
  ).map((gate) => ({
    label: gate.label,
    promise: spawnAsync(gate.command, gate.args),
  }));

  // Collecting each package's runtime test files refuses an ambient value
  // declaration that no generic type config owns; plitejs-test, platejs-test,
  // test-package-test and cli-test run the files themselves.
  for (const target of packageTestTargets) {
    collectPackageTestFiles(target, genericTypeFiles);
  }

  console.info('\n[check:core] package kit export audit');
  runPackageKitExportAudit(root);

  console.info('\n[check:core] contract reachability audit');
  if (!runContractReachabilityAudit(root)) {
    process.exit(1);
  }

  console.info('\n[check:core] Plate docs code contract audit');
  if (!runPlateDocCodeContractAudit()) {
    process.exit(1);
  }

  console.info('\n[check:core] type contracts');
  const typeContractsStatus = await typeContractsPromise;
  if (typeContractsStatus !== 0) {
    process.exit(typeContractsStatus);
  }

  for (const gate of genericGatePromises) {
    console.info(`\n[check:core] ${gate.label}`);
    const status = await gate.promise;
    if (status !== 0) {
      process.exit(status);
    }
  }
};

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
