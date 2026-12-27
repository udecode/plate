import { PLATEJS_TEST_SHARDS } from '../scripts/platejs-test-shards.mjs';
import { entrypointDags } from './entrypoint-dag.mjs';
import { compareStrings, getPackageRuntimeTestFiles } from './turbo-files.mjs';

const managedScriptPattern =
  /^(?:lint|test)(?::(?:partition|shard):|$)|^typecheck$/u;
const managedCommandPattern =
  /run-entrypoint-(?:package-)?task\.mjs|tooling\/scripts\/typecheck\.mjs/u;

export const createManagedPackageScripts = (packageName) => {
  const definition = entrypointDags[packageName];
  const scripts = {
    lint: 'node ../../tooling/scripts/plate-pkg.cjs p:lint',
    test: `node ../../tooling/scripts/run-entrypoint-package-task.mjs ${packageName} test`,
    typecheck: `node ../../tooling/scripts/typecheck.mjs ${packageName}`,
  };

  for (const partitionName of Object.keys(definition.taskPartitions).sort(
    compareStrings
  )) {
    if (getPackageRuntimeTestFiles(packageName, partitionName).length > 0) {
      scripts[`test:partition:${partitionName}`] =
        `node ../../tooling/scripts/run-entrypoint-task.mjs test ${packageName} ${partitionName}`;
    }
  }

  if (packageName === 'platejs') {
    for (const shard of PLATEJS_TEST_SHARDS) {
      if (!shard.shardTask) continue;
      const runnablePartitions = shard.partitions.filter(
        (partitionName) =>
          getPackageRuntimeTestFiles(packageName, partitionName).length > 0
      );
      if (runnablePartitions.length < 2) continue;
      scripts[shard.shardTask] =
        `node ../../tooling/scripts/run-entrypoint-task.mjs test ${packageName} ${runnablePartitions.join(',')} --shard-task=${shard.shardTask}`;
    }
  }

  return Object.fromEntries(
    Object.entries(scripts).sort(([left], [right]) =>
      compareStrings(left, right)
    )
  );
};

export const withManagedPackageScripts = (packageName, manifest) => {
  const scripts = Object.fromEntries(
    Object.entries(manifest.scripts ?? {}).filter(
      ([scriptName, command]) =>
        !managedScriptPattern.test(scriptName) &&
        !managedCommandPattern.test(command)
    )
  );

  return {
    ...manifest,
    scripts: Object.fromEntries(
      Object.entries({
        ...scripts,
        ...createManagedPackageScripts(packageName),
      }).sort(([left], [right]) => compareStrings(left, right))
    ),
  };
};
