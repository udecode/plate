import { existsSync } from 'node:fs';
import { join } from 'node:path';

import {
  entrypointDags,
  entrypointTaskPartition,
} from '../../entrypoints/entrypoint-dag.mjs';
import {
  classifyPackageFile,
  getPackageRuntimeTestFiles,
} from '../../entrypoints/entrypoint-turbo.mjs';
import {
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

export {
  privateTemplateConsumersAffected,
  templateOwnedAffected,
  templateSchemaCompatAffected,
  templateSharedPathsFor,
} from './targets-templates.mjs';

export const ENSURE_PLATEJS_DIST_INPUTS = [
  'tooling/scripts/check-package-build-artifacts.mjs',
  'tooling/scripts/check-package-declaration-brands.mjs',
  'tooling/scripts/check-package-runtime-graph.mjs',
  'tooling/scripts/consumer-bundle-parsers.mjs',
  'tooling/scripts/consumer-bundle/',
  'tooling/scripts/ensure-platejs-dist.mjs',
  'tooling/scripts/plite-internal-symbols.mjs',
  'tooling/scripts/template-layout.mjs',
];

const isPackageAuxDir = (pkg, file) =>
  file.startsWith(`packages/${pkg}/scripts/`) ||
  file.startsWith(`packages/${pkg}/type-tests/`);
const turboRunCommand = (tasks, filter, fallbackCores) =>
  `./node_modules/.bin/turbo run ${tasks} --filter=${filter} --concurrency=\${CHECK_CORES:-${fallbackCores}} --continue --output-logs=errors-only --log-order=grouped`;
const partitionTasks = (pkg, partitions) =>
  partitions
    .filter(
      (partition) => getPackageRuntimeTestFiles(pkg, partition).length > 0
    )
    .map((partition) => `test:partition:${partition}`)
    .join(' ');
const SHARED_ENTRYPOINT_PREFIXES = [
  'tooling/entrypoints/',
  'tooling/config/bun-test-shard-preload.mjs',
  'tooling/scripts/bun-test-shard.mjs',
  'tooling/scripts/entrypoint-task-runner.mjs',
  'tooling/scripts/run-entrypoint-package-task.mjs',
  'tooling/scripts/run-entrypoint-task.mjs',
];

export const isPackageCodeOrConfig = (pkg) => (file) =>
  file.startsWith(`packages/${pkg}/`) &&
  !file.startsWith(`packages/${pkg}/test/`) &&
  !TEST.test(file) &&
  !PROSE.test(file);
export const turboPackageTestCommand = (filter, fallbackCores) => {
  const definition = entrypointDags[filter];
  if (definition) {
    const partitions = Object.keys(definition.taskPartitions).sort((a, b) =>
      a === 'root' ? -1 : b === 'root' ? 1 : a.localeCompare(b)
    );
    const tasks = partitionTasks(filter, partitions);
    if (tasks) return turboRunCommand(tasks, filter, fallbackCores);
  }
  return turboRunCommand('test', filter, fallbackCores);
};
const SHARED_PLATEJS_PREFIXES = [
  'packages/platejs/package.json',
  'packages/platejs/turbo.json',
  'packages/playwright/package.json',
  'tooling/scripts/platejs-test-shards.mjs',
  ...SHARED_ENTRYPOINT_PREFIXES,
];
const platejsPartitionDependencies = (partition) => {
  const { entrypoints: plateEps, taskPartitions } = entrypointDags.platejs;
  const plateReached = new Set();
  const plateQueue = [...(taskPartitions[partition] ?? [])];

  while (plateQueue.length > 0) {
    const ep = plateQueue.pop();
    if (plateReached.has(ep)) continue;
    plateReached.add(ep);
    const meta = plateEps[ep];
    for (const dep of meta?.dependencies ?? []) {
      plateQueue.push(dep);
    }
  }
  return { plate: plateReached };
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

export const platejsShardCommand = (shard, fallbackCores = shard.cores) => {
  const tasks = partitionTasks('platejs', shard.partitions);
  if (!tasks) return 'node -e "process.exit(0)"';
  if (shard.shardTask && tasks.includes(' ')) {
    return turboRunCommand(shard.shardTask, 'platejs', fallbackCores);
  }
  return turboRunCommand(tasks, 'platejs', fallbackCores);
};
export const platejsShardAffected = (shard) => {
  const runnablePartitions = shard.partitions.filter(
    (partition) => getPackageRuntimeTestFiles('platejs', partition).length > 0
  );
  if (runnablePartitions.length === 0) return () => false;
  const ownedPartitions = new Set(runnablePartitions);
  const partitionDeps = runnablePartitions.map((partition) => ({
    deps: getPlatejsPartitionDeps(partition),
    partition,
  }));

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
const PLATEJS_ROOT_SURFACE_RE =
  /^packages\/platejs\/src\/(?:core|react|subpaths\/react|subpaths\/root)\/index\.tsx?$/u;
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
    } else if (file.startsWith('packages/platejs/src/') && !TEST.test(file)) {
      if (!existsSync(join(root, file))) {
        targets.add('packages/platejs');
        targets.add('packages/cli');
        targets.add('packages/playwright');
        targets.add('apps/www');
        targets.add('apps/plite');
      } else if (PLATEJS_ROOT_SURFACE_RE.test(file)) {
        targets.add('packages/platejs');
        targets.add('packages/cli');
        targets.add('packages/playwright');
        targets.add('apps/www');
        targets.add('apps/plite');
      } else {
        addDirectImportersOrFallback(file, targets, [
          'packages/platejs',
          'packages/cli',
          'packages/playwright',
          'apps/www',
          'apps/plite',
        ]);
      }
    } else if (file.startsWith('packages/platejs/')) {
      targets.add('packages/platejs');
    } else if (file.startsWith('packages/cli/')) {
      targets.add('packages/cli');
    } else if (file.startsWith('packages/playwright/')) {
      targets.add('packages/playwright');
      targets.add('packages/platejs');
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
  'apps/www/scripts/build-api-reference.mts',
  'apps/www/scripts/build-api-reference/cache.mts',
  'apps/www/scripts/build-api-reference/extract.mts',
  'apps/www/scripts/build-component-props.mts',
  'apps/www/scripts/build-component-props/cache.mts',
  'apps/www/scripts/build-component-props/extract.mts',
  'apps/www/scripts/build-component-props/types.mts',
  'apps/www/scripts/build-next.mjs',
  'apps/www/scripts/build-registry.mts',
  'apps/www/scripts/build-search-index.mts',
  'apps/www/scripts/check-page-load.mts',
  'apps/www/scripts/compile-base-ui.mts',
  'apps/www/scripts/compile-base-ui-style.mts',
  'apps/www/scripts/create-preview-trees.mts',
  'apps/www/scripts/ensure-registry.mjs',
  'apps/www/scripts/icon-names.mts',
  'apps/www/scripts/icon-placeholders.mts',
  'apps/www/scripts/lucide-icons.mts',
  'apps/www/scripts/page-load-analyze.ts',
  'apps/www/scripts/page-load.ts',
  'apps/www/scripts/prepare-www-build.mjs',
  'apps/www/scripts/registry-build-publication.mts',
  'apps/www/scripts/registry-build-targets.mts',
  'apps/www/scripts/registry-cache.mjs',
  'apps/www/scripts/registry-cache/inputs.mjs',
  'apps/www/scripts/registry-cache/locks.mjs',
  'apps/www/scripts/registry-cache/store.mjs',
  'apps/www/scripts/registry-imports.mts',
  'apps/www/scripts/registry-index.mts',
  'apps/www/scripts/registry-package-dependencies.mts',
  'apps/www/scripts/registry-style-materializer.mts',
  'apps/www/scripts/registry-style-transform.mts',
  'apps/www/scripts/tsconfig.scripts.json',
  'apps/www/scripts/vendored-shadcn.mts',
]);
const WWW_BUILD_TOOLING_SCRIPTS = new Set([
  'tooling/scripts/build-bun-package.mjs',
  'tooling/scripts/check-package-build-artifacts.mjs',
  'tooling/scripts/check-package-declaration-brands.mjs',
  'tooling/scripts/check-package-runtime-graph.mjs',
  'tooling/scripts/ensure-platejs-dist.mjs',
  'tooling/scripts/finalize-plate-declarations.mjs',
  'tooling/scripts/generate-ui-changelog-entries.mjs',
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
        return (
          WWW_BUILD_SCRIPTS.has(file) ||
          file.startsWith('apps/www/scripts/registry-imports/') ||
          file.startsWith('apps/www/scripts/registry-package-dependencies/')
        );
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
    if (
      WWW_BUILD_TOOLING_SCRIPTS.has(file) ||
      file.startsWith('tooling/scripts/ui-changelog/')
    ) {
      return true;
    }
    if (
      isPackageCodeOrConfig('platejs')(file) ||
      isPackageCodeOrConfig('cli')(file) ||
      isPackageCodeOrConfig('test')(file)
    ) {
      return !isPackageAuxDir('platejs', file);
    }
    return false;
  });
