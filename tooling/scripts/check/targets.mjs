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
  directPackageImporters,
  FORMATTER_ONLY,
  isProse,
  matches,
  PROSE,
  reachesProduct,
  RESOLVER_CONFIG,
  root,
  TEST,
  TYPED,
} from './affected.mjs';

export const isPackageCodeOrConfig = (pkg) => (file) =>
  file.startsWith(`packages/${pkg}/`) &&
  !file.startsWith(`packages/${pkg}/test/`) &&
  !TEST.test(file) &&
  !PROSE.test(file);
export const turboPackageTestCommand = (filter, fallbackCores) =>
  `pnpm turbo run test --filter=${filter} --concurrency=\${CHECK_CORES:-${fallbackCores}} --continue --output-logs=errors-only --log-order=grouped`;
const SHARED_PLITEJS_PREFIXES = [
  'packages/plitejs/package.json',
  'packages/plitejs/turbo.json',
  'tooling/entrypoints/',
  'tooling/scripts/plitejs-test-shards.mjs',
  'tooling/scripts/run-entrypoint-package-task.mjs',
  'tooling/scripts/run-entrypoint-task.mjs',
];
export const plitejsShardCommand = (shard, fallbackCores = shard.cores) => {
  if (shard.vitestShard) {
    return `VITEST_SHARD=${shard.vitestShard} node tooling/scripts/run-entrypoint-task.mjs test plitejs ${shard.partitions.join(',')}`;
  }
  const tasks = shard.partitions
    .filter(
      (partition) => getPackageRuntimeTestFiles('plitejs', partition).length > 0
    )
    .map((partition) => `test:partition:${partition}`);
  return `pnpm turbo run ${tasks.join(' ')} --filter=plitejs --concurrency=\${CHECK_CORES:-${fallbackCores}} --continue --output-logs=errors-only --log-order=grouped`;
};
export const plitejsShardAffected = (shard) => {
  const ownedPartitions = new Set(shard.partitions);
  return (files) =>
    files.some((file) => {
      if (SHARED_PLITEJS_PREFIXES.some((prefix) => matches(prefix, file))) {
        return true;
      }
      if (shard.extraOwns.some((prefix) => matches(prefix, file))) {
        return true;
      }
      if (
        shard.ownsPackageManifests &&
        /^packages\/[^/]+\/(?:package\.json|README\.md|Readme\.md)$/u.test(file)
      ) {
        return true;
      }
      if (!file.startsWith('packages/plitejs/') || PROSE.test(file)) {
        return false;
      }
      if (
        file.startsWith('packages/plitejs/scripts/') ||
        file.startsWith('packages/plitejs/type-tests/')
      ) {
        return false;
      }
      if (file.startsWith('packages/plitejs/test/') && TEST.test(file)) {
        const entrypoint = classifyPackageFile('plitejs', join(root, file));
        return ownedPartitions.has(
          entrypointTaskPartition('plitejs', entrypoint)
        );
      }
      return true;
    });
};
const SHARED_PLATEJS_PREFIXES = [
  'packages/platejs/package.json',
  'packages/platejs/turbo.json',
  'packages/test/package.json',
  'tooling/entrypoints/',
  'tooling/scripts/platejs-test-shards.mjs',
  'tooling/scripts/run-entrypoint-package-task.mjs',
  'tooling/scripts/run-entrypoint-task.mjs',
];
const platejsShardDependencyEntrypoints = (shard) => {
  const { entrypoints, taskPartitions } = entrypointDags.platejs;
  const reached = new Set();
  const queue = shard.partitions.flatMap(
    (partition) => taskPartitions[partition] ?? []
  );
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
export const platejsShardCommand = (shard, fallbackCores = shard.cores) => {
  const tasks = shard.partitions
    .filter(
      (partition) => getPackageRuntimeTestFiles('platejs', partition).length > 0
    )
    .map((partition) => `test:partition:${partition}`);
  return `pnpm turbo run ${tasks.join(' ')} --filter=platejs --concurrency=\${CHECK_CORES:-${fallbackCores}} --continue --output-logs=errors-only --log-order=grouped`;
};
export const platejsShardAffected = (shard) => {
  const ownedPartitions = new Set(shard.partitions);
  const dependencyEntrypoints = platejsShardDependencyEntrypoints(shard);
  const isPlitejsSource = isPackageCodeOrConfig('plitejs');
  return (files) =>
    files.some((file) => {
      if (isPlitejsSource(file)) return true;
      if (SHARED_PLATEJS_PREFIXES.some((prefix) => matches(prefix, file))) {
        return true;
      }
      if (shard.extraOwns.some((prefix) => matches(prefix, file))) {
        return true;
      }
      if (!file.startsWith('packages/platejs/') || PROSE.test(file)) {
        return false;
      }
      if (
        file.startsWith('packages/platejs/src/') ||
        file.startsWith('packages/platejs/test/')
      ) {
        const entrypoint = classifyPackageFile('platejs', join(root, file));
        if (TEST.test(file)) {
          return ownedPartitions.has(
            entrypointTaskPartition('platejs', entrypoint)
          );
        }
        return dependencyEntrypoints.has(entrypoint);
      }
      if (
        file.startsWith('packages/platejs/scripts/') ||
        file.startsWith('packages/platejs/type-tests/')
      ) {
        return false;
      }
      return true;
    });
};
const OXLINT_IGNORED_PREFIXES = [
  '.agents/',
  '.changeset/',
  '.claude/',
  '.codex/',
  'apps/www/public/',
  'apps/www/src/__registry__/',
  'apps/www/src/components/ui/',
  'benchmarks/slate-v2/donor/',
  'content/',
  'docs/',
  'private-apps/',
  'skills/',
  'templates/',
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
const MAX_LINT_TYPE_AWARE_IMPORTERS = 250;
export const lintTypeAwareAffected = (files, retargeted = []) => {
  const relevant = files.filter(
    (file) =>
      !isOxlintIgnored(file) &&
      (TYPED.test(file) || !existsSync(join(root, file))) &&
      reachesProduct(file)
  );
  if (relevant.length === 0) return [];
  if (
    retargeted.some(
      (file) => !isOxlintIgnored(file) && isLintTypeAwareGlobal(file)
    ) ||
    relevant.some(isLintTypeAwareGlobal)
  ) {
    return true;
  }
  const targets = new Set();
  for (const file of relevant) {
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
      const importers = directPackageImporters(file).filter(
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
    } else if (file.startsWith('apps/www/')) {
      targets.add('apps/www');
    } else if (file.startsWith('apps/plite/')) {
      targets.add('apps/plite');
    } else if (file.startsWith('packages/plitejs/')) {
      targets.add('packages/plitejs');
    } else if (file.startsWith('packages/platejs/src/') && !TEST.test(file)) {
      targets.add('packages/platejs');
      targets.add('packages/cli');
      targets.add('packages/test');
      targets.add('apps/www');
      targets.add('apps/plite');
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
      targets.add('tooling');
      if (
        file === 'tooling/scripts/docs-sources.mjs' ||
        file === 'tooling/scripts/finding-baseline.mjs'
      ) {
        targets.add('apps/www/scripts');
      }
    } else if (file.startsWith('benchmarks/')) {
      targets.add('benchmarks');
    } else if (file.startsWith('api/')) {
      targets.add('api');
    } else if (file.startsWith('business/')) {
      targets.add('business');
    } else {
      return true;
    }
  }
  return collapseTargetPaths(targets);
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
        !file.startsWith('packages/plitejs/scripts/') &&
        !file.startsWith('packages/plitejs/type-tests/') &&
        !file.startsWith('packages/platejs/scripts/') &&
        !file.startsWith('packages/platejs/type-tests/')
      );
    }
    return false;
  });

const PRIVATE_TEMPLATE_TYPECHECK_PREFIXES = [
  'packages/plitejs/src/authored/',
  'packages/plitejs/src/diff/',
  'packages/platejs/src/authored/',
  'packages/platejs/src/react/authored/',
  'packages/platejs/src/diff/',
  'packages/platejs/src/features/comments/',
  'packages/platejs/src/react/features/comments/',
  'packages/platejs/src/suggestion/',
  'packages/platejs/src/comment/',
];
const PRIVATE_TEMPLATE_MIRRORED_REGISTRY =
  /^apps\/www\/src\/registry\/(?:components\/editor\/(?:comment|diff|discussion|floating-discussion|suggestion)|lib\/inline-suggestion)/u;
export const privateTemplatesTypecheckAffected = (files) =>
  files.some(
    (file) =>
      !TEST.test(file) &&
      !file.includes('/__tests__/') &&
      (PRIVATE_TEMPLATE_TYPECHECK_PREFIXES.some((prefix) =>
        file.startsWith(prefix)
      ) ||
        PRIVATE_TEMPLATE_MIRRORED_REGISTRY.test(file))
  );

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
