import { entrypointRuntimes } from './builders.mjs';
import { entrypointDags } from './registry.mjs';
import { entrypointTaskSlug, resolvePublicEntrypoint } from './resolve.mjs';

const entrypointRuntimeSet = new Set(entrypointRuntimes);

export const assertEntrypointDags = (dags = entrypointDags) => {
  const runtimeProofs = {
    client: new Set(['plate-plugin-client']),
    headless: new Set(['plate-plugin']),
    ssr: new Set(['plate-html-server', 'plate-static-html']),
  };

  for (const [packageName, definition] of Object.entries(dags)) {
    const { entrypoints } = definition;

    if (!entrypoints.root || entrypoints.root.public === false) {
      throw new Error(`${packageName} must define one root entrypoint.`);
    }

    const taskSlugs = new Set();
    const partitionedEntrypoints = new Set();

    for (const [entrypointName, entrypoint] of Object.entries(entrypoints)) {
      const taskSlug = entrypointTaskSlug(entrypointName);

      if (!entrypointRuntimeSet.has(entrypoint.runtime)) {
        throw new Error(
          `${packageName}/${entrypointName} must declare runtime as ${entrypointRuntimes.join(
            ', '
          )}.`
        );
      }
      if (
        entrypoint.public !== false &&
        entrypoint.runtime === 'ssr' &&
        (typeof entrypoint.runtimeProof !== 'string' ||
          entrypoint.runtimeProof.length === 0)
      ) {
        throw new Error(
          `${packageName}/${entrypointName} must declare an SSR runtime proof.`
        );
      }
      if (
        entrypoint.runtimeProof !== undefined &&
        !runtimeProofs[entrypoint.runtime].has(entrypoint.runtimeProof)
      ) {
        throw new Error(
          `${packageName}/${entrypointName} declares unknown ${entrypoint.runtime} runtime proof ${entrypoint.runtimeProof}.`
        );
      }

      if (taskSlugs.has(taskSlug)) {
        throw new Error(
          `${packageName} entrypoint task slug ${taskSlug} is ambiguous.`
        );
      }
      taskSlugs.add(taskSlug);

      for (const dependency of entrypoint.dependencies) {
        if (!(dependency in entrypoints)) {
          throw new Error(
            `${packageName}/${entrypointName} references unknown entrypoint ${dependency}.`
          );
        }
        if (
          entrypoint.edgeSafe === true &&
          entrypoints[dependency].edgeSafe !== true
        ) {
          throw new Error(
            `${packageName}/${entrypointName} is edgeSafe and cannot depend on non-edgeSafe entrypoint ${dependency}.`
          );
        }
      }

      if (entrypoint.edgeSafe === true) {
        if (entrypoint.runtime !== 'headless') {
          throw new Error(
            `${packageName}/${entrypointName} is edgeSafe and must declare runtime "headless".`
          );
        }
        for (const dependency of entrypoint.externalDependencies) {
          const target = resolvePublicEntrypoint(dependency, dags);
          const targetEntrypoint = target
            ? dags[target.packageName]?.entrypoints[target.entrypointName]
            : undefined;

          if (!target || targetEntrypoint?.edgeSafe !== true) {
            throw new Error(
              `${packageName}/${entrypointName} is edgeSafe and cannot declare non-edgeSafe externalDependency ${dependency}.`
            );
          }
        }
        if ((entrypoint.peerDependencies ?? []).length > 0) {
          throw new Error(
            `${packageName}/${entrypointName} is edgeSafe and cannot declare peerDependencies.`
          );
        }
      }

      for (const dependency of entrypoint.externalDependencies) {
        const target = resolvePublicEntrypoint(dependency, dags);

        if (!target || target.packageName === packageName) {
          throw new Error(
            `${packageName}/${entrypointName} references invalid external entrypoint ${dependency}.`
          );
        }
      }

      for (const dependency of entrypoint.peerDependencies ?? []) {
        if (
          typeof dependency !== 'string' ||
          dependency.length === 0 ||
          dependency.includes('/') !== dependency.startsWith('@')
        ) {
          throw new Error(
            `${packageName}/${entrypointName} references invalid peer dependency ${String(
              dependency
            )}.`
          );
        }
      }
    }

    for (const [partitionName, partitionEntrypoints] of Object.entries(
      definition.taskPartitions
    )) {
      if (partitionEntrypoints.length === 0) {
        throw new Error(
          `${packageName}/${partitionName} task partition is empty.`
        );
      }

      for (const entrypointName of partitionEntrypoints) {
        if (!(entrypointName in entrypoints)) {
          throw new Error(
            `${packageName}/${partitionName} task partition references unknown entrypoint ${entrypointName}.`
          );
        }
        if (partitionedEntrypoints.has(entrypointName)) {
          throw new Error(
            `${packageName}/${entrypointName} belongs to multiple task partitions.`
          );
        }
        partitionedEntrypoints.add(entrypointName);
      }
    }

    for (const entrypointName of Object.keys(entrypoints)) {
      if (!partitionedEntrypoints.has(entrypointName)) {
        throw new Error(
          `${packageName}/${entrypointName} has no task partition.`
        );
      }
    }
  }

  const visiting = new Set();
  const visited = new Set();
  const visit = (packageName, entrypointName) => {
    const nodeId = `${packageName}/${entrypointName}`;

    if (visiting.has(nodeId)) {
      throw new Error(
        `Entrypoint dependencies contain a cycle through ${nodeId}.`
      );
    }
    if (visited.has(nodeId)) return;

    visiting.add(nodeId);

    const entrypoint = dags[packageName].entrypoints[entrypointName];

    for (const dependency of entrypoint.dependencies) {
      visit(packageName, dependency);
    }
    for (const dependency of entrypoint.externalDependencies) {
      const target = resolvePublicEntrypoint(dependency, dags);

      visit(target.packageName, target.entrypointName);
    }

    visiting.delete(nodeId);
    visited.add(nodeId);
  };

  for (const [packageName, definition] of Object.entries(dags)) {
    for (const entrypointName of Object.keys(definition.entrypoints)) {
      visit(packageName, entrypointName);
    }
  }
};
