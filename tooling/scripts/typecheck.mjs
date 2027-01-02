#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getWorkspaceSourceEntries } from '../../config/workspace-source-entries.mjs';
import { entrypointDags } from '../entrypoints/entrypoint-dag.mjs';
import {
  getEntrypointTypecheckProjects,
  repoRoot,
  testsTsconfigDrift,
} from '../entrypoints/entrypoint-turbo.mjs';
import { hasPrivateHalf } from './private-files.mjs';

const handWrittenProjects = {
  '@platejs/cli': [
    {
      config: 'packages/cli/tsconfig.json',
      readsPrivateHalf: false,
      workspaceSource: true,
    },
  ],
};

const packageNamesInOrder = [...Object.keys(entrypointDags), '@platejs/cli'];

const packageProjects = (packageName) => [
  ...(packageName in entrypointDags
    ? getEntrypointTypecheckProjects(packageName)
    : []),
  ...(handWrittenProjects[packageName] ?? []),
];

const selectProjects = (packageNames, withPrivateHalf) => {
  const unknown = packageNames.filter(
    (name) => !packageNamesInOrder.includes(name)
  );

  if (unknown.length > 0) {
    throw new Error(
      `Unknown package ${unknown.join(', ')}. Usage: typecheck.mjs [${packageNamesInOrder.join('|')}]...`
    );
  }

  const selected = (
    packageNames.length > 0 ? packageNames : packageNamesInOrder
  ).flatMap(packageProjects);
  const bun = selected.filter(
    (project) => !(project.readsPrivateHalf && !withPrivateHalf)
  );
  const skipped = selected.filter(
    (project) => project.readsPrivateHalf && !withPrivateHalf
  );

  return { bun, skipped };
};

const bunExecutable = path.join(repoRoot, 'node_modules/.bin/bun');

const perCheckoutCacheDirectory = path.join(
  repoRoot,
  'node_modules/.cache/plate-typecheck',
  createHash('sha256').update(repoRoot).digest('hex').slice(0, 12)
);

const writeGenerated = (name, contents) => {
  const file = path.join(perCheckoutCacheDirectory, name);
  const partial = `${file}.${process.pid}`;

  fs.writeFileSync(partial, `${JSON.stringify(contents, null, 2)}\n`);
  fs.renameSync(partial, file);

  return file;
};

const generatedName = (config) => config.replaceAll(/[\\/]/gu, '__');

const assertBunMatchesTypescript = () => {
  const bunVersions = spawnSync(
    bunExecutable,
    [
      '--print',
      'JSON.stringify([Bun.version, process.versions.typescript ?? null])',
    ],
    { cwd: repoRoot, encoding: 'utf-8' }
  );

  if (bunVersions.error) throw bunVersions.error;
  if (bunVersions.status !== 0) {
    throw new Error(`bun --print failed: ${bunVersions.stderr}`);
  }

  const [bunVersion, bunTypescript] = JSON.parse(bunVersions.stdout);
  const { devDependencies } = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf-8')
  );

  if (bunVersion !== devDependencies.bun) {
    throw new Error(
      `This checkout installed Bun ${bunVersion}, but package.json pins bun ${devDependencies.bun}. Run pnpm install.`
    );
  }

  const { version: typescriptVersion } = JSON.parse(
    fs.readFileSync(
      path.join(repoRoot, 'node_modules/typescript/package.json'),
      'utf-8'
    )
  );

  if (bunTypescript !== typescriptVersion) {
    throw new Error(
      `Bun ${bunVersion} checks types with TypeScript ${bunTypescript ?? 'none'}, but the repository pins TypeScript ${typescriptVersion}. Move the bun and typescript pins in package.json together, then run pnpm install.`
    );
  }
};

const readConfig = (config) =>
  JSON.parse(fs.readFileSync(path.join(repoRoot, config), 'utf-8'));

const staleTestLists = (projects) =>
  projects
    .filter(({ kind }) => kind === 'tests')
    .map(({ config, packageName }) => ({
      config,
      ...testsTsconfigDrift(packageName, readConfig(config).files ?? []),
    }))
    .filter(({ extra, missing }) => extra.length > 0 || missing.length > 0);

const workspaceSourceConfig = (config) => {
  const packageRoot = path.dirname(path.join(repoRoot, config));
  const localPaths = Object.fromEntries(
    Object.entries(readConfig(config).compilerOptions?.paths ?? {}).map(
      ([specifier, targets]) => [
        specifier,
        targets.map((target) => path.resolve(packageRoot, target)),
      ]
    )
  );
  const workspacePaths = Object.fromEntries(
    getWorkspaceSourceEntries(repoRoot).map(
      ({ sourceEntry, specifier, typesEntry }) => [
        specifier,
        [typesEntry ?? sourceEntry],
      ]
    )
  );

  return writeGenerated(`source-${generatedName(config)}`, {
    compilerOptions: { paths: { ...localPaths, ...workspacePaths } },
    extends: path.join(repoRoot, config),
  });
};

const solutionConfig = (packageNames, bunProjects) =>
  writeGenerated(
    `bun-${packageNames.join('+').replaceAll(/[\\/@]/gu, '_') || 'all'}.json`,
    {
      files: [],
      references: bunProjects.map(({ config, workspaceSource }) => ({
        path: workspaceSource
          ? workspaceSourceConfig(config)
          : path.join(repoRoot, config),
      })),
    }
  );

const run = (label, executable, args) =>
  new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd: repoRoot, stdio: 'inherit' });

    child.once('error', reject);
    child.once('close', (status) => resolve({ label, status }));
  });

const removeStaleDeclarations = (directory) => {
  if (!fs.existsSync(directory)) return;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      removeStaleDeclarations(entryPath);
      continue;
    }
    if (
      entry.name.endsWith('.d.ts') ||
      entry.name.endsWith('.d.ts.map') ||
      (entry.name.endsWith('.tsbuildinfo') &&
        !entry.name.endsWith('.bun-check.tsbuildinfo'))
    ) {
      fs.rmSync(entryPath, { force: true });
    }
  }
};

const main = async (packageNames) => {
  const projects = selectProjects(packageNames, hasPrivateHalf(repoRoot));
  const stale = staleTestLists(projects.bun);

  for (const { config, extra, missing } of stale) {
    console.error(
      [
        `${config} does not list the test files on disk. Run pnpm entrypoint:turbo:generate.`,
        ...missing.map((file) => `  missing: ${file}`),
        ...extra.map((file) => `  extra: ${file}`),
      ].join('\n')
    );
  }
  if (stale.length > 0) return 1;

  assertBunMatchesTypescript();
  fs.mkdirSync(perCheckoutCacheDirectory, { recursive: true });

  // bun check -b reads a referenced partition's built declarations whenever
  // its outDir holds them, even after the partition's source changed. Remove
  // leftover .d.ts and tsc .tsbuildinfo files while preserving
  // .bun-check.tsbuildinfo caches for -i.
  for (const definition of Object.values(entrypointDags)) {
    removeStaleDeclarations(
      path.join(repoRoot, definition.packageRoot, '.turbo/entrypoint-types')
    );
  }

  for (const { config } of projects.skipped) {
    console.info(`skip ${config}: it reads udecode/plate-private's files`);
  }

  if (projects.bun.length === 0) return 0;

  const result = await run(
    `bun check of ${projects.bun.length} projects`,
    bunExecutable,
    [
      'check',
      // The root package.json has a check script, which bun check would run.
      '--no-script',
      '-b',
      '-i',
      '-p',
      solutionConfig(packageNames, projects.bun),
      '--no-pretty',
    ]
  );

  if (result.status !== 0) {
    console.error(`typecheck failed: ${result.label} exited ${result.status}`);
    return 1;
  }

  return 0;
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exit(await main(process.argv.slice(2)));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
