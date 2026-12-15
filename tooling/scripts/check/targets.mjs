import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import {
  entrypointDags,
  entrypointTaskPartition,
} from '../../entrypoints/entrypoint-dag.mjs';
import {
  classifyPackageFile,
  getPackageRuntimeTestFiles,
} from '../../entrypoints/entrypoint-turbo.mjs';
import { MATERIALIZED_PRIVATE_APP_RE } from '../private-files.mjs';
import {
  directPackageImporters,
  directWorkspaceImporters,
  FORMATTER_ONLY,
  isProse,
  isVersionOnlyPackageJson,
  matches,
  PROSE,
  reachesProduct,
  RESOLVER_CONFIG,
  root,
  TEST,
  TYPED,
} from './affected.mjs';

const isPackageAuxDir = (pkg, file) =>
  file.startsWith(`packages/${pkg}/scripts/`) ||
  file.startsWith(`packages/${pkg}/type-tests/`);
const turboRunCommand = (tasks, filter, fallbackCores) =>
  `pnpm turbo run ${tasks} --filter=${filter} --concurrency=\${CHECK_CORES:-${fallbackCores}} --continue --output-logs=errors-only --log-order=grouped`;
const partitionTasks = (pkg, partitions) =>
  partitions
    .filter(
      (partition) => getPackageRuntimeTestFiles(pkg, partition).length > 0
    )
    .map((partition) => `test:partition:${partition}`)
    .join(' ');
const SHARED_ENTRYPOINT_PREFIXES = [
  'tooling/entrypoints/',
  'tooling/scripts/run-entrypoint-package-task.mjs',
  'tooling/scripts/run-entrypoint-task.mjs',
];

export const isPackageCodeOrConfig = (pkg) => (file) =>
  file.startsWith(`packages/${pkg}/`) &&
  !file.startsWith(`packages/${pkg}/test/`) &&
  !TEST.test(file) &&
  !PROSE.test(file);
export const turboPackageTestCommand = (filter, fallbackCores) =>
  turboRunCommand('test', filter, fallbackCores);
const SHARED_PLITEJS_PREFIXES = [
  'packages/plitejs/package.json',
  'packages/plitejs/turbo.json',
  'tooling/scripts/plitejs-test-shards.mjs',
  ...SHARED_ENTRYPOINT_PREFIXES,
];
export const plitejsShardCommand = (shard, fallbackCores = shard.cores) =>
  shard.vitestShard
    ? `VITEST_SHARD=${shard.vitestShard} node tooling/scripts/run-entrypoint-task.mjs test plitejs ${shard.partitions.join(',')}`
    : turboRunCommand(
        partitionTasks('plitejs', shard.partitions),
        'plitejs',
        fallbackCores
      );
const plitejsPartitionDependencies = (partition) => {
  const { entrypoints, taskPartitions } = entrypointDags.plitejs;
  const reached = new Set();
  const queue = [...(taskPartitions[partition] ?? [])];
  while (queue.length > 0) {
    const ep = queue.pop();
    if (reached.has(ep)) continue;
    reached.add(ep);
    for (const dep of entrypoints[ep]?.dependencies ?? []) {
      queue.push(dep);
    }
  }
  return reached;
};

const plitejsPartitionDepsCache = new Map();
const getPlitejsPartitionDeps = (partition) => {
  if (!plitejsPartitionDepsCache.has(partition)) {
    plitejsPartitionDepsCache.set(
      partition,
      plitejsPartitionDependencies(partition)
    );
  }
  return plitejsPartitionDepsCache.get(partition);
};

export const plitejsShardAffected = (shard) => {
  const runnablePartitions = shard.partitions.filter(
    (partition) => getPackageRuntimeTestFiles('plitejs', partition).length > 0
  );
  const ownedPartitions = new Set(runnablePartitions);
  const partitionDeps = runnablePartitions.map((partition) => ({
    deps: getPlitejsPartitionDeps(partition),
    partition,
  }));

  return (files, _retargeted = [], versions = null) => {
    const matchedPartitions = new Set();
    let runAll = false;

    for (const file of files) {
      if (isVersionOnlyPackageJson(file, versions)) continue;
      if (SHARED_PLITEJS_PREFIXES.some((prefix) => matches(prefix, file))) {
        runAll = true;
        break;
      }
      if (shard.extraOwns.some((prefix) => matches(prefix, file))) {
        runAll = true;
        break;
      }
      if (
        shard.ownsPackageManifests &&
        /^packages\/[^/]+\/(?:package\.json|README\.md|Readme\.md)$/u.test(file)
      ) {
        runAll = true;
        break;
      }
      if (
        !file.startsWith('packages/plitejs/') ||
        PROSE.test(file) ||
        isPackageAuxDir('plitejs', file)
      ) {
        continue;
      }
      if (file.startsWith('packages/plitejs/test/') && TEST.test(file)) {
        const entrypoint = classifyPackageFile('plitejs', join(root, file));
        const partition = entrypointTaskPartition('plitejs', entrypoint);
        if (ownedPartitions.has(partition)) {
          matchedPartitions.add(partition);
        }
        continue;
      }
      if (file.startsWith('packages/plitejs/src/') && !TEST.test(file)) {
        const entrypoint = classifyPackageFile('plitejs', join(root, file));
        if (!entrypoint) {
          runAll = true;
          break;
        }
        for (const { deps, partition } of partitionDeps) {
          if (deps.has(entrypoint)) {
            matchedPartitions.add(partition);
          }
        }
        continue;
      }
      runAll = true;
      break;
    }

    if (shard.vitestShard) {
      return runAll || matchedPartitions.size > 0;
    }
    if (runAll || matchedPartitions.size === runnablePartitions.length) {
      return runAll || matchedPartitions.size > 0;
    }
    if (matchedPartitions.size === 0) return [];
    return runnablePartitions
      .filter((partition) => matchedPartitions.has(partition))
      .map((partition) => `test:partition:${partition}`);
  };
};
const SHARED_PLATEJS_PREFIXES = [
  'packages/platejs/package.json',
  'packages/platejs/turbo.json',
  'packages/test/package.json',
  'tooling/scripts/platejs-test-shards.mjs',
  ...SHARED_ENTRYPOINT_PREFIXES,
];
const platejsPartitionDependencies = (partition) => {
  const { entrypoints: plateEps, taskPartitions } = entrypointDags.platejs;
  const { entrypoints: pliteEps } = entrypointDags.plitejs;
  const plateReached = new Set();
  const pliteReached = new Set();
  const plateQueue = [...(taskPartitions[partition] ?? [])];
  const pliteQueue = [];

  while (plateQueue.length > 0) {
    const ep = plateQueue.pop();
    if (plateReached.has(ep)) continue;
    plateReached.add(ep);
    const meta = plateEps[ep];
    for (const dep of meta?.dependencies ?? []) {
      plateQueue.push(dep);
    }
    for (const ext of meta?.externalDependencies ?? []) {
      if (ext === 'plitejs') {
        pliteQueue.push('root');
      } else if (ext.startsWith('plitejs/')) {
        pliteQueue.push(ext.slice('plitejs/'.length));
      }
    }
  }
  while (pliteQueue.length > 0) {
    const ep = pliteQueue.pop();
    if (pliteReached.has(ep)) continue;
    pliteReached.add(ep);
    for (const dep of pliteEps[ep]?.dependencies ?? []) {
      pliteQueue.push(dep);
    }
  }
  return { plate: plateReached, plite: pliteReached };
};

const platejsPartitionDepsCache = new Map();
const getPlatejsPartitionDeps = (partition) => {
  if (!platejsPartitionDepsCache.has(partition)) {
    platejsPartitionDepsCache.set(
      partition,
      platejsPartitionDependencies(partition)
    );
  }
  return platejsPartitionDepsCache.get(partition);
};

export const platejsShardCommand = (shard, fallbackCores = shard.cores) =>
  turboRunCommand(
    partitionTasks('platejs', shard.partitions),
    'platejs',
    fallbackCores
  );
export const platejsShardAffected = (shard) => {
  const runnablePartitions = shard.partitions.filter(
    (partition) => getPackageRuntimeTestFiles('platejs', partition).length > 0
  );
  const ownedPartitions = new Set(runnablePartitions);
  const partitionDeps = runnablePartitions.map((partition) => ({
    deps: getPlatejsPartitionDeps(partition),
    partition,
  }));
  const isPlitejsSource = isPackageCodeOrConfig('plitejs');

  return (files, _retargeted = [], versions = null) => {
    const matchedPartitions = new Set();
    let runAll = false;

    for (const file of files) {
      if (isVersionOnlyPackageJson(file, versions)) continue;
      if (SHARED_PLATEJS_PREFIXES.some((prefix) => matches(prefix, file))) {
        runAll = true;
        break;
      }
      if (shard.extraOwns.some((prefix) => matches(prefix, file))) {
        runAll = true;
        break;
      }
      if (isPlitejsSource(file)) {
        if (file.startsWith('packages/plitejs/src/')) {
          const pliteEp = classifyPackageFile('plitejs', join(root, file));
          if (!pliteEp) {
            runAll = true;
            break;
          }
          for (const { deps, partition } of partitionDeps) {
            if (deps.plite.has(pliteEp)) {
              matchedPartitions.add(partition);
            }
          }
          continue;
        }
        runAll = true;
        break;
      }
      if (!file.startsWith('packages/platejs/') || PROSE.test(file)) {
        continue;
      }
      if (
        file.startsWith('packages/platejs/src/') ||
        file.startsWith('packages/platejs/test/')
      ) {
        const entrypoint = classifyPackageFile('platejs', join(root, file));
        if (!entrypoint) {
          runAll = true;
          break;
        }
        if (TEST.test(file)) {
          const partition = entrypointTaskPartition('platejs', entrypoint);
          if (ownedPartitions.has(partition)) {
            matchedPartitions.add(partition);
          }
          continue;
        }
        for (const { deps, partition } of partitionDeps) {
          if (deps.plate.has(entrypoint)) {
            matchedPartitions.add(partition);
          }
        }
        continue;
      }
      if (!isPackageAuxDir('platejs', file)) {
        runAll = true;
        break;
      }
    }

    if (runAll || matchedPartitions.size === runnablePartitions.length) {
      return runAll || matchedPartitions.size > 0;
    }
    if (matchedPartitions.size === 0) return [];
    return runnablePartitions
      .filter((partition) => matchedPartitions.has(partition))
      .map((partition) => `test:partition:${partition}`);
  };
};
const OXLINT_IGNORED_PREFIXES = [
  '.agents/',
  '.changeset/',
  '.claude/',
  '.codex/',
  'apps/www/public/',
  'apps/www/src/__registry__/',
  'apps/www/src/components/ui/',
  'apps/www/src/registry/changelog/',
  'benchmarks/slate-v2/donor/',
  'content/',
  'docs/',
  'private-apps/',
  'skills/',
  'tooling/plite/donor/',
  'tooling/scripts/__fixtures__/load-trace/',
];
const isOxlintIgnored = (file) =>
  isProse(file) ||
  FORMATTER_ONLY.has(file) ||
  OXLINT_IGNORED_PREFIXES.some((prefix) => file.startsWith(prefix)) ||
  /^apps\/www\/src\/registry\/bases\/[^/]+\/ui\//u.test(file);
const isLintTypeAwareGlobal = (file) =>
  !file.includes('/') ||
  file === 'oxlint.config.ts' ||
  file.startsWith('tooling/oxlint/') ||
  file.startsWith('tooling/config/') ||
  file.startsWith('config/') ||
  file.startsWith('tooling/entrypoints/') ||
  RESOLVER_CONFIG.test(file) ||
  /\.d\.[cm]?ts$/u.test(file);
const collapseTargetPaths = (targets) => {
  const sorted = [...targets].sort((a, b) => a.localeCompare(b));
  const kept = [];
  for (const target of sorted) {
    if (
      kept.some(
        (parent) => target === parent || target.startsWith(`${parent}/`)
      )
    ) {
      continue;
    }
    kept.push(target);
  }
  return kept;
};
const PLITEJS_PUBLIC_SURFACE_RE =
  /^packages\/plitejs\/src\/(?:(?:.*\/)?index\.tsx?$|interfaces\/)/u;
const PLATEJS_ROOT_SURFACE_RE =
  /^packages\/platejs\/src\/(?:index|core|facade|react\/index|react\/core)\.tsx?$/u;
const MAX_LINT_TYPE_AWARE_IMPORTERS = 250;
const LINTABLE_CODE_RE = /\.[cm]?[jt]sx?$/u;

const addDirectImportersOrFallback = (file, targets, fallbackDirs) => {
  const { importers, overflow } = directWorkspaceImporters(file, {
    max: MAX_LINT_TYPE_AWARE_IMPORTERS,
  });
  if (overflow) {
    for (const dir of fallbackDirs) targets.add(dir);
    return;
  }
  const existing = importers.filter(
    (importer) => !isOxlintIgnored(importer) && existsSync(join(root, importer))
  );
  if (existing.length > MAX_LINT_TYPE_AWARE_IMPORTERS) {
    for (const dir of fallbackDirs) targets.add(dir);
    return;
  }
  if (LINTABLE_CODE_RE.test(file)) {
    targets.add(file);
  }
  for (const importer of existing) {
    targets.add(importer);
  }
  if (!LINTABLE_CODE_RE.test(file) && existing.length === 0) {
    for (const dir of fallbackDirs) targets.add(dir);
  }
};

export const lintTypeAwareAffected = (
  files,
  retargeted = [],
  versions = null
) => {
  const relevant = files.filter(
    (file) =>
      !isOxlintIgnored(file) &&
      !isVersionOnlyPackageJson(file, versions) &&
      ((TYPED.test(file) && reachesProduct(file)) ||
        LINTABLE_CODE_RE.test(file) ||
        (!existsSync(join(root, file)) && reachesProduct(file)))
  );
  if (relevant.length === 0) return [];
  if (
    retargeted.some(
      (file) =>
        !isOxlintIgnored(file) &&
        !isVersionOnlyPackageJson(file, versions) &&
        isLintTypeAwareGlobal(file)
    ) ||
    relevant.some(isLintTypeAwareGlobal)
  ) {
    return true;
  }
  const targets = new Set();
  for (const file of relevant) {
    if (!reachesProduct(file)) {
      if (existsSync(join(root, file))) targets.add(file);
      continue;
    }
    if (file.startsWith('packages/plitejs/src/') && !TEST.test(file)) {
      if (
        !existsSync(join(root, file)) ||
        PLITEJS_PUBLIC_SURFACE_RE.test(file)
      ) {
        targets.add('packages/plitejs');
        targets.add('packages/platejs');
        targets.add('packages/cli');
        targets.add('packages/test');
        targets.add('apps/plite');
        targets.add('apps/www');
        continue;
      }
      const importers = [
        ...new Set([
          ...directPackageImporters(file),
          ...directWorkspaceImporters(file, {
            max: MAX_LINT_TYPE_AWARE_IMPORTERS,
          }).importers,
        ]),
      ].filter(
        (importer) =>
          !isOxlintIgnored(importer) && existsSync(join(root, importer))
      );
      if (importers.length > MAX_LINT_TYPE_AWARE_IMPORTERS) {
        targets.add('packages/plitejs');
        targets.add('packages/platejs');
        targets.add('packages/cli');
        targets.add('packages/test');
        continue;
      }
      targets.add(file);
      for (const importer of importers) {
        targets.add(importer);
      }
      continue;
    }
    if (TEST.test(file) && existsSync(join(root, file))) {
      targets.add(file);
      continue;
    }
    if (file.startsWith('apps/www/tests/')) {
      targets.add('apps/www/tests');
    } else if (file.startsWith('apps/www/scripts/')) {
      targets.add(
        file === 'apps/www/scripts/page-load.ts'
          ? 'apps/www'
          : 'apps/www/scripts'
      );
    } else if (
      file.startsWith('apps/www/src/') &&
      existsSync(join(root, file))
    ) {
      addDirectImportersOrFallback(file, targets, ['apps/www']);
    } else if (file.startsWith('apps/www/')) {
      targets.add('apps/www');
    } else if (
      file.startsWith('apps/plite/src/') &&
      existsSync(join(root, file))
    ) {
      addDirectImportersOrFallback(file, targets, ['apps/plite']);
    } else if (file.startsWith('apps/plite/')) {
      targets.add('apps/plite');
    } else if (file.startsWith('packages/plitejs/')) {
      targets.add('packages/plitejs');
    } else if (file.startsWith('packages/platejs/src/') && !TEST.test(file)) {
      if (!existsSync(join(root, file))) {
        if (file.startsWith('packages/platejs/src/vnext/')) {
          targets.add('packages/platejs/src/vnext');
        } else {
          targets.add('packages/platejs');
          targets.add('packages/cli');
          targets.add('packages/test');
          targets.add('apps/www');
          targets.add('apps/plite');
        }
      } else if (PLATEJS_ROOT_SURFACE_RE.test(file)) {
        targets.add('packages/platejs');
        targets.add('packages/cli');
        targets.add('packages/test');
        targets.add('apps/www');
        targets.add('apps/plite');
      } else {
        addDirectImportersOrFallback(file, targets, [
          'packages/platejs',
          'packages/cli',
          'packages/test',
          'apps/www',
          'apps/plite',
        ]);
      }
    } else if (file.startsWith('packages/platejs/')) {
      targets.add('packages/platejs');
    } else if (file.startsWith('packages/cli/')) {
      targets.add('packages/cli');
    } else if (file.startsWith('packages/test/')) {
      targets.add('packages/test');
      targets.add('packages/platejs');
      targets.add('packages/plitejs');
      targets.add('apps/plite');
      targets.add('apps/www');
    } else if (file.startsWith('tooling/')) {
      if (
        file === 'tooling/scripts/docs-sources.mjs' ||
        file === 'tooling/scripts/finding-baseline.mjs' ||
        !existsSync(join(root, file))
      ) {
        targets.add('tooling');
        if (
          file === 'tooling/scripts/docs-sources.mjs' ||
          file === 'tooling/scripts/finding-baseline.mjs'
        ) {
          targets.add('apps/www/scripts');
        }
      } else {
        addDirectImportersOrFallback(file, targets, ['tooling']);
      }
    } else if (file.startsWith('benchmarks/')) {
      targets.add('benchmarks');
    } else if (file.startsWith('api/src/') && existsSync(join(root, file))) {
      addDirectImportersOrFallback(file, targets, ['api']);
    } else if (file.startsWith('api/')) {
      targets.add('api');
    } else if (
      file.startsWith('business/src/') &&
      existsSync(join(root, file))
    ) {
      addDirectImportersOrFallback(file, targets, ['business']);
    } else if (file.startsWith('business/')) {
      targets.add('business');
    } else {
      return true;
    }
  }
  return collapseTargetPaths(targets);
};

const isLintBaselineGlobal = (file) =>
  file === 'oxlint.config.ts' ||
  file.startsWith('tooling/oxlint/') ||
  file === 'tooling/scripts/finding-baseline.mjs';

export const lintBaselineAffected = (files) => {
  if (files.some(isLintBaselineGlobal)) return true;
  const targets = files.filter(
    (file) => !isOxlintIgnored(file) && LINTABLE_CODE_RE.test(file)
  );
  return targets.length > 0 ? targets : [];
};
const WWW_BUILD_SCRIPTS = new Set([
  'apps/www/scripts/build-next.mjs',
  'apps/www/scripts/build-registry.mts',
  'apps/www/scripts/check-page-load.mts',
  'apps/www/scripts/create-preview-trees.mts',
  'apps/www/scripts/ensure-registry.mjs',
  'apps/www/scripts/icon-names.mts',
  'apps/www/scripts/icon-placeholders.mts',
  'apps/www/scripts/lucide-icons.mts',
  'apps/www/scripts/page-load.ts',
  'apps/www/scripts/registry-build-publication.mts',
  'apps/www/scripts/registry-build-targets.mts',
  'apps/www/scripts/registry-cache.mjs',
  'apps/www/scripts/registry-imports.mts',
  'apps/www/scripts/registry-index.mts',
  'apps/www/scripts/registry-package-dependencies.mts',
  'apps/www/scripts/registry-style-materializer.mts',
  'apps/www/scripts/registry-style-transform.mts',
  'apps/www/scripts/tsconfig.scripts.json',
  'apps/www/scripts/vendored-shadcn.mts',
]);
const WWW_BUILD_TOOLING_SCRIPTS = new Set([
  'tooling/scripts/check-package-build-artifacts.mjs',
  'tooling/scripts/check-package-declaration-brands.mjs',
  'tooling/scripts/finalize-plate-declarations.mjs',
  'tooling/scripts/fix-declaration-specifiers.mjs',
  'tooling/scripts/plite-internal-symbols.mjs',
]);
export const wwwBuildAffected = (files) =>
  files.some((file) => {
    if (
      TEST.test(file) ||
      /(?:^|\/)(?:__snapshots__|__tests__|__deferred__)\//u.test(file)
    ) {
      return false;
    }
    if (file.startsWith('apps/www/')) {
      if (
        file.startsWith('apps/www/tests/') ||
        /^apps\/www\/playwright[^/]*\.config\.ts$/u.test(file)
      ) {
        return false;
      }
      if (file.startsWith('apps/www/scripts/')) {
        return WWW_BUILD_SCRIPTS.has(file);
      }
      return !PROSE.test(file);
    }
    if (
      file.startsWith('content/') ||
      file.startsWith('skills/plate/') ||
      file.startsWith('tooling/entrypoints/')
    ) {
      return true;
    }
    if (WWW_BUILD_TOOLING_SCRIPTS.has(file)) {
      return true;
    }
    if (
      isPackageCodeOrConfig('plitejs')(file) ||
      isPackageCodeOrConfig('platejs')(file) ||
      isPackageCodeOrConfig('cli')(file) ||
      isPackageCodeOrConfig('test')(file)
    ) {
      return (
        !isPackageAuxDir('plitejs', file) && !isPackageAuxDir('platejs', file)
      );
    }
    return false;
  });

const PRIVATE_TEMPLATE_NAMES = ['space', 'paper', 'agent'];
const BASE_CONSUMER_ENTRYPOINTS = new Set([
  'core',
  'dom',
  'internal',
  'react',
  'react-core',
  'root',
  'static',
]);
const TEMPLATE_SKIP_DIRS = new Set([
  '.expo',
  '.git',
  '.next',
  '.open-next',
  '.wrangler',
  'coverage',
  'dist',
  'node_modules',
  'tmp',
]);
const TEMPLATE_CODE_RE = /\.[cm]?[jt]sx?$/u;
const TEMPLATE_PACKAGE_IMPORT_RE =
  /(?:\bfrom\s+|\bimport\s*\(\s*)['"]((?:platejs|plitejs)(?:\/[^'"]+)?)['"]/gu;

const readPrivateTemplateManifest = (name) => {
  const manifestPath = join(
    root,
    'private-apps',
    name,
    'tooling',
    'sync-manifest.json'
  );
  if (!existsSync(manifestPath)) return null;
  return JSON.parse(readFileSync(manifestPath, 'utf-8'));
};

const manifestExternalSyncPrefixes = (manifest) => {
  if (!manifest) return [];
  const prefixes = [];
  for (const mod of manifest.businessModules ?? []) {
    prefixes.push(`business/src/registry/${mod}/`);
  }
  if (manifest.edgeGuard) {
    prefixes.push('private-apps/shared/edge-guard/');
  }
  for (const slice of manifest.proSlices ?? []) {
    const sliceName = typeof slice === 'string' ? slice : slice.name;
    prefixes.push(`api/pro/registry/${sliceName}/`);
  }
  return [...new Set(prefixes)];
};

const walkTemplateFiles = (dir, out = []) => {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (TEMPLATE_SKIP_DIRS.has(entry.name)) continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTemplateFiles(abs, out);
    } else if (entry.isFile() && TEMPLATE_CODE_RE.test(entry.name)) {
      out.push(abs);
    }
  }
  return out;
};

const expandConsumerSubpaths = (rawSpecifiers) => {
  const plateEps = entrypointDags.platejs.entrypoints;
  const pliteEps = entrypointDags.plitejs.entrypoints;
  const subpaths = new Set();
  const plateQueue = [];
  const pliteQueue = [];

  const enqueuePlate = (ep) => {
    if (!ep || BASE_CONSUMER_ENTRYPOINTS.has(ep)) return;
    const key = `platejs:${ep}`;
    if (subpaths.has(key)) return;
    subpaths.add(key);
    plateQueue.push(ep);
  };
  const enqueuePlite = (ep) => {
    if (!ep || BASE_CONSUMER_ENTRYPOINTS.has(ep)) return;
    const key = `plitejs:${ep}`;
    if (subpaths.has(key)) return;
    subpaths.add(key);
    pliteQueue.push(ep);
  };

  for (const spec of rawSpecifiers) {
    if (spec.startsWith('platejs/')) {
      enqueuePlate(spec.slice('platejs/'.length));
    } else if (spec.startsWith('plitejs/')) {
      enqueuePlite(spec.slice('plitejs/'.length));
    }
  }

  while (plateQueue.length > 0) {
    const ep = plateQueue.pop();
    const meta = plateEps[ep];
    if (!meta) continue;
    for (const dep of meta.dependencies ?? []) enqueuePlate(dep);
    for (const ext of meta.externalDependencies ?? []) {
      if (ext.startsWith('plitejs/')) {
        enqueuePlite(ext.slice('plitejs/'.length));
      }
    }
  }
  while (pliteQueue.length > 0) {
    const ep = pliteQueue.pop();
    const meta = pliteEps[ep];
    if (!meta) continue;
    for (const dep of meta.dependencies ?? []) enqueuePlite(dep);
  }
  return subpaths;
};

const TEMPLATE_REEXPORT_STUB_RE = /^export \* from '((?:\.\.\/)+[^']+)';$/u;

const collectFlatTsFiles = (dir, out) => {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      !entry.isFile() ||
      !entry.name.endsWith('.ts') ||
      TEST.test(entry.name)
    ) {
      continue;
    }
    const abs = join(dir, entry.name);
    const stubMatch = TEMPLATE_REEXPORT_STUB_RE.exec(
      readFileSync(abs, 'utf-8').trim()
    );
    if (stubMatch) {
      const targetTs = resolve(dir, `${stubMatch[1]}.ts`);
      if (existsSync(targetTs)) {
        out.push(targetTs);
        continue;
      }
    }
    out.push(abs);
  }
};

const collectTemplateExternalSourceFiles = (templateDir, manifest) => {
  const out = [];
  for (const mod of manifest.businessModules ?? []) {
    collectFlatTsFiles(join(root, 'business', 'src', 'registry', mod), out);
  }
  if (manifest.edgeGuard) {
    collectFlatTsFiles(join(root, 'private-apps', 'shared', 'edge-guard'), out);
  }
  for (const slice of manifest.proSlices ?? []) {
    const sliceCfg = typeof slice === 'string' ? { name: slice } : slice;
    if (
      sliceCfg.whenExists &&
      !existsSync(join(templateDir, sliceCfg.whenExists))
    ) {
      continue;
    }
    const sliceDir = join(root, 'api', 'pro', 'registry', sliceCfg.name);
    if (!existsSync(sliceDir)) continue;
    const allowFiles = Array.isArray(sliceCfg.files)
      ? new Set(sliceCfg.files)
      : null;
    const itemManifestPath = join(sliceDir, 'item.json');
    if (existsSync(itemManifestPath)) {
      const itemManifest = JSON.parse(readFileSync(itemManifestPath, 'utf-8'));
      for (const fileEntry of itemManifest.files ?? []) {
        const relFile = fileEntry.path;
        if (!relFile || (allowFiles && !allowFiles.has(relFile))) continue;
        if (
          !TEMPLATE_CODE_RE.test(relFile) ||
          TEST.test(relFile) ||
          relFile.includes('/__tests__/')
        ) {
          continue;
        }
        const abs = join(sliceDir, relFile);
        if (existsSync(abs)) out.push(abs);
      }
      continue;
    }
    for (const file of walkTemplateFiles(sliceDir)) {
      if (TEST.test(file) || file.includes('/__tests__/')) continue;
      if (allowFiles && !allowFiles.has(relative(sliceDir, file))) continue;
      out.push(file);
    }
  }
  return out;
};

let templateConsumerIndexCache;
const getTemplateConsumerIndex = () => {
  if (templateConsumerIndexCache) return templateConsumerIndexCache;
  const index = new Map();
  for (const name of PRIVATE_TEMPLATE_NAMES) {
    const manifest = readPrivateTemplateManifest(name);
    if (!manifest) continue;
    const templateDir = join(root, 'private-apps', name);
    const webRoot = manifest.webDir
      ? join(templateDir, manifest.webDir)
      : templateDir;
    const rawSpecifiers = new Set();
    const addSpecifiersFromFile = (file) => {
      const text = readFileSync(file, 'utf-8');
      for (const match of text.matchAll(TEMPLATE_PACKAGE_IMPORT_RE)) {
        rawSpecifiers.add(match[1]);
      }
    };
    for (const srcRel of manifest.sourceRoots ?? ['src']) {
      for (const file of walkTemplateFiles(join(templateDir, srcRel))) {
        if (TEST.test(file) || file.includes('/__tests__/')) continue;
        const rel = relative(root, file).replaceAll('\\', '/');
        if (MATERIALIZED_PRIVATE_APP_RE.test(rel)) continue;
        addSpecifiersFromFile(file);
      }
    }
    for (const file of collectTemplateExternalSourceFiles(
      templateDir,
      manifest
    )) {
      addSpecifiersFromFile(file);
    }
    const mirroredFiles = new Set();
    for (const uiRel of manifest.uiSync?.paths ?? ['src/registry']) {
      for (const file of walkTemplateFiles(join(templateDir, uiRel))) {
        if (TEST.test(file)) continue;
        mirroredFiles.add(relative(webRoot, file).replaceAll('\\', '/'));
      }
    }
    index.set(name, {
      externalPrefixes: manifestExternalSyncPrefixes(manifest),
      manifest,
      mirroredFiles,
      subpaths: expandConsumerSubpaths(rawSpecifiers),
    });
  }
  templateConsumerIndexCache = index;
  return index;
};

const wwwMirroredCandidates = (file) => {
  const baseMatch = /^apps\/www\/src\/registry\/bases\/[^/]+\/(.+)$/u.exec(
    file
  );
  if (baseMatch) {
    const rest = baseMatch[1];
    if (rest.startsWith('components/')) return [`src/registry/${rest}`];
    if (rest.startsWith('ui/')) {
      const uiRest = rest.slice('ui/'.length);
      return [`src/registry/ui/${uiRest}`, `src/components/ui/${uiRest}`];
    }
    return [];
  }
  if (file.startsWith('apps/www/src/components/ui/')) {
    const uiRest = file.slice('apps/www/src/components/ui/'.length);
    return [`src/registry/ui/${uiRest}`, `src/components/ui/${uiRest}`];
  }
  if (file.startsWith('apps/www/src/registry/')) {
    return [`src/registry/${file.slice('apps/www/src/registry/'.length)}`];
  }
  return [];
};

export const templateSharedPathsFor = (name) => {
  const manifest = readPrivateTemplateManifest(name);
  return [
    'private-apps/shared/template-sync/',
    ...manifestExternalSyncPrefixes(manifest),
  ];
};

export const templateOwnedAffected = (name) => (files) => {
  const prefixes = [
    `private-apps/${name}/`,
    'plate-verify/',
    ...templateSharedPathsFor(name),
  ];
  return files.some((file) =>
    prefixes.some((prefix) => file.startsWith(prefix))
  );
};

export const privateTemplateConsumersAffected = (files) => {
  const index = getTemplateConsumerIndex();
  if (index.size === 0) return [];
  const matched = new Set();
  for (const file of files) {
    if (PROSE.test(file) || TEST.test(file) || file.includes('/__tests__/')) {
      continue;
    }
    if (
      file === 'private-apps/shared/template-sync/check-consumers.mjs' ||
      file === 'private-apps/shared/template-sync/manifests.mjs' ||
      file === 'packages/platejs/package.json' ||
      file === 'packages/plitejs/package.json'
    ) {
      for (const name of index.keys()) matched.add(name);
      continue;
    }
    const manifestMatch =
      /^private-apps\/([^/]+)\/tooling\/sync-manifest\.json$/u.exec(file);
    if (manifestMatch && index.has(manifestMatch[1])) {
      matched.add(manifestMatch[1]);
      continue;
    }
    if (file.startsWith('packages/platejs/src/')) {
      const ep = classifyPackageFile('platejs', join(root, file));
      if (ep && !BASE_CONSUMER_ENTRYPOINTS.has(ep)) {
        const key = `platejs:${ep}`;
        for (const [name, entry] of index) {
          if (entry.subpaths.has(key)) matched.add(name);
        }
      }
      continue;
    }
    if (file.startsWith('packages/plitejs/src/')) {
      const ep = classifyPackageFile('plitejs', join(root, file));
      if (ep && !BASE_CONSUMER_ENTRYPOINTS.has(ep)) {
        const key = `plitejs:${ep}`;
        for (const [name, entry] of index) {
          if (entry.subpaths.has(key)) matched.add(name);
        }
      }
      continue;
    }
    const candidates = wwwMirroredCandidates(file);
    if (candidates.length > 0) {
      for (const [name, entry] of index) {
        if (candidates.some((cand) => entry.mirroredFiles.has(cand))) {
          matched.add(name);
        }
      }
    }
  }
  return PRIVATE_TEMPLATE_NAMES.filter((name) => matched.has(name));
};

const TEMPLATE_SCHEMA_COMPAT_PLITE_CORE_RE =
  /^packages\/plitejs\/src\/core\/(?:schema-compiler\/|schema-|editor-schema|persisted-|document-admission|document-shape|element-id|stored-element-id|reserved-element-id|json-fingerprint|canonical-digest|record-schema|record-policy|plugin|initial-value|root-ownership|value-codec)/u;
const TEMPLATE_SCHEMA_COMPAT_PLATE_PREFIXES = [
  'packages/platejs/src/compiler/',
  'packages/platejs/src/migrations/',
  'packages/platejs/src/internal/plugin/',
  'packages/platejs/src/lib/plugin/',
  'packages/platejs/src/lib/editor/',
  'packages/platejs/src/pagination/',
  'packages/platejs/src/react/editor/',
  'packages/platejs/src/react/plugin/',
];
const TEMPLATE_SCHEMA_COMPAT_PLATE_EXACT = new Set([
  'packages/platejs/package.json',
  'packages/platejs/src/core.tsx',
  'packages/platejs/src/facade.ts',
  'packages/platejs/src/features/board/lib/boardShape.internal.ts',
  'packages/platejs/src/index.tsx',
  'packages/platejs/src/react/core.tsx',
  'packages/platejs/src/react/index.tsx',
  'packages/platejs/src/root.tsx',
  'packages/plitejs/package.json',
]);
const TEMPLATE_SCHEMA_COMPAT_PLATE_FILE_RE =
  /^packages\/platejs\/src\/.*(?:Plugins?\.tsx?$|(?:schema|migration|element|contract)[^/]*\.tsx?$)/iu;

export const templateSchemaCompatAffected = (files) =>
  files.some((file) => {
    if (PROSE.test(file)) return false;
    if (
      file.startsWith('private-apps/space/') ||
      file.startsWith('private-apps/paper/')
    ) {
      return !TEST.test(file) || /(?:migration|schema)/iu.test(file);
    }
    if (TEST.test(file) || file.includes('/__tests__/')) return false;
    if (TEMPLATE_SCHEMA_COMPAT_PLATE_EXACT.has(file)) return true;
    if (TEMPLATE_SCHEMA_COMPAT_PLITE_CORE_RE.test(file)) return true;
    if (
      TEMPLATE_SCHEMA_COMPAT_PLATE_PREFIXES.some((prefix) =>
        file.startsWith(prefix)
      )
    ) {
      return true;
    }
    return TEMPLATE_SCHEMA_COMPAT_PLATE_FILE_RE.test(file);
  });
