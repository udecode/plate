import { isRuntimePlugin } from '../../facade';
import type { AnyBasePlugin, BasePlugins, Editor } from '../../lib';
import { failInvariant } from '../failInvariant';
import {
  getPluginDescriptorMetadata,
  getPluginSchemaFamily,
  isNominalPluginDescriptor,
  mergePlugins,
  setPluginDescriptorMetadata,
} from '../utils/mergePlugins';
import {
  setCompiledPlatePluginCandidate,
  withCompiledPlatePluginCandidate,
} from './compilePlateModel';
import {
  collectPlatePluginSourceCandidates,
  getPluginDependencies,
  normalizePlatePluginSources,
  type PlatePluginSourceInput,
} from './pluginDescriptorSnapshot';
import {
  inheritResolvedPluginCapabilities,
  isStaticPluginDescriptor,
  reapplyResolvedPluginConfigurations,
  type ResolvedPluginConfiguration,
  resolvePluginWithConfigurations,
} from './resolvePlugin';

type PluginRootRole = 'baseCore' | 'user';

type PluginRootOrigin = Readonly<{
  descriptor: AnyBasePlugin;
  path: string;
  role: PluginRootRole;
  sourceIndex: number;
}>;

type PluginRelationship = Readonly<{
  ownerName: string;
  path: string;
  targetName: string;
}>;

type PluginGraphNode = {
  baseResolved?: AnyBasePlugin;
  configurations: readonly ResolvedPluginConfiguration[];
  dependencyEdges: PluginRelationship[];
  descriptor: AnyBasePlugin;
  expanded: boolean;
  origin: PluginRootOrigin | Readonly<{ path: string; sourceIndex: number }>;
  resolved?: AnyBasePlugin;
};

const rootRolePrecedence: Readonly<Record<PluginRootRole, number>> = {
  baseCore: 1,
  user: 2,
};

const REQUIRED_CORE_PLUGIN_NAMES = new Set<string>([
  'debug',
  'html',
  'override',
  'inputRules',
]);

const assertPluginReference = (
  reference: unknown,
  ownerName: string,
  path: string
): AnyBasePlugin => {
  if (!isNominalPluginDescriptor(reference)) {
    throw new Error(
      `Plate plugin "${ownerName}" has an invalid dependency at "${path}". Pass a plugin descriptor, not its name.`
    );
  }
  if (!reference.name) {
    throw new Error(
      `Plate plugin "${ownerName}" has an empty dependency name at "${path}".`
    );
  }

  return reference as AnyBasePlugin;
};

const assertStaticPluginTopology = (
  source: AnyBasePlugin,
  resolved: AnyBasePlugin
) => {
  if (resolved.name !== source.name) {
    throw new Error(
      `Plate plugin "${source.name}" cannot change its name while being configured.`
    );
  }

  const declared = getPluginDependencies(source);
  const configured = getPluginDependencies(resolved);

  if (
    declared.length !== configured.length ||
    declared.some((plugin, index) => plugin !== configured[index])
  ) {
    throw new Error(
      `Plate plugin "${source.name}" cannot change dependencies through configure or extend. Declare dependencies at plugin creation.`
    );
  }
};

const getPresentNames = (
  nodes: ReadonlyMap<string, PluginGraphNode>,
  rootOriginsByName: ReadonlyMap<string, readonly PluginRootOrigin[]>
) => {
  const present = new Set<string>();
  const queue = [...rootOriginsByName.keys()];

  for (const name of queue) {
    if (present.has(name)) continue;
    present.add(name);
    const owner = nodes.get(name);

    if (!owner?.resolved || owner.resolved.enabled === false) continue;

    for (const edge of owner.dependencyEdges) {
      if (!present.has(edge.targetName)) queue.push(edge.targetName);
    }
  }

  return present;
};

const weakPluginOverrideForbiddenKeys = new Set<PropertyKey>([
  'activate',
  'api',
  'dataTransferFormats',
  'formats',
  'commands',
  'conflicts',
  'configure',
  'contributions',
  'corrections',
  'dependencies',
  'effectTypes',
  'extend',
  'name',
  'override',
  'read',
  'readMiddleware',
  'schema',
  'stateFields',
  'update',
  'validate',
]);

const assertWeakPluginOverride = (
  contributorName: string,
  targetName: string,
  value: unknown
): Record<PropertyKey, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(
      `Plate plugin "${contributorName}" weak override for "${targetName}" must be an object.`
    );
  }

  for (const key of Reflect.ownKeys(value)) {
    if (weakPluginOverrideForbiddenKeys.has(key)) {
      throw new Error(
        `Plate plugin "${contributorName}" weak override for "${targetName}" cannot define "${String(
          key
        )}". Weak overrides cannot mutate plugin identity, topology, or authoring state.`
      );
    }
  }
  if (
    Object.hasOwn(value, 'enabled') &&
    typeof Reflect.get(value, 'enabled') !== 'boolean'
  ) {
    throw new Error(
      `Plate plugin "${contributorName}" weak override for "${targetName}" must define "enabled" as a boolean.`
    );
  }

  return value as Record<PropertyKey, unknown>;
};

const getWeakOverrideGraphSignature = (
  nodes: ReadonlyMap<string, PluginGraphNode>,
  present: ReadonlySet<string>
) =>
  [...nodes.entries()]
    .map(([name, node]) => {
      const plugin = node.resolved;

      return `${name}:${present.has(name) ? 1 : 0}:${
        plugin?.enabled === false ? 0 : 1
      }`;
    })
    .join('|');

const applyWeakPluginOverrides = (
  editor: Editor,
  nodes: ReadonlyMap<string, PluginGraphNode>,
  rootOriginsByName: ReadonlyMap<string, readonly PluginRootOrigin[]>
) => {
  let present = getPresentNames(nodes, rootOriginsByName);
  let signature = getWeakOverrideGraphSignature(nodes, present);
  const seen = new Set([signature]);
  const maxPasses = Math.max(4, nodes.size * 4);

  for (let pass = 0; pass < maxPasses; pass++) {
    const patchesByTarget = new Map<string, Record<PropertyKey, unknown>>();
    const contributors = [...nodes.values()]
      .filter(
        (
          node
        ): node is PluginGraphNode & {
          resolved: AnyBasePlugin;
        } =>
          !!node.resolved &&
          present.has(node.resolved.name) &&
          node.resolved.enabled !== false
      )
      // Merge later sources first so earlier application order remains
      // authoritative for overlapping weak fields.
      .sort((a, b) => b.origin.sourceIndex - a.origin.sourceIndex);

    for (const contributor of contributors) {
      const overrides = contributor.resolved.override;

      if (!overrides) continue;

      for (const targetName of Object.keys(overrides)) {
        if (targetName === contributor.resolved.name) {
          throw new Error(
            `Plate plugin "${contributor.resolved.name}" cannot weakly override itself. Configure the descriptor directly.`
          );
        }
        if (!present.has(targetName)) continue;
        const patch = assertWeakPluginOverride(
          contributor.resolved.name,
          targetName,
          overrides[targetName]
        );

        const previous = patchesByTarget.get(targetName);

        patchesByTarget.set(
          targetName,
          previous ? mergePlugins(previous, patch) : mergePlugins({}, patch)
        );
      }
    }

    nodes.forEach((node, name) => {
      if (!node.baseResolved) return;
      const patch = patchesByTarget.get(name);

      if (!patch) {
        node.resolved = node.baseResolved;
        return;
      }

      const patched = inheritResolvedPluginCapabilities(
        node.baseResolved,
        mergePlugins(node.baseResolved, patch)
      );

      node.resolved = reapplyResolvedPluginConfigurations(
        editor,
        patched,
        node.configurations
      );
      assertStaticPluginTopology(node.descriptor, node.resolved);
    });

    const nextPresent = getPresentNames(nodes, rootOriginsByName);
    const nextSignature = getWeakOverrideGraphSignature(nodes, nextPresent);

    if (nextSignature === signature) return;
    if (seen.has(nextSignature)) {
      throw new Error(
        'Plate weak plugin overrides contain cyclic enablement. Configure one target descriptor directly.'
      );
    }

    seen.add(nextSignature);
    present = nextPresent;
    signature = nextSignature;
  }

  throw new Error(
    'Plate weak plugin overrides did not reach a stable enablement graph.'
  );
};

const mergeDuplicateRootOrigins = (
  name: string,
  highestRoleOrigins: readonly PluginRootOrigin[]
): Readonly<{ descriptor: AnyBasePlugin; selected: PluginRootOrigin }> => {
  const orderedOrigins = [...highestRoleOrigins];
  const families = new Set(
    orderedOrigins.map((origin) => getPluginSchemaFamily(origin.descriptor))
  );
  const lineageOrigin = orderedOrigins.reduce((deepest, candidate) =>
    getPluginDescriptorMetadata(candidate.descriptor).stages.length >
    getPluginDescriptorMetadata(deepest.descriptor).stages.length
      ? candidate
      : deepest
  );
  const authoringStages = getPluginDescriptorMetadata(
    lineageOrigin.descriptor
  ).stages;
  const sharesAuthoringLineage = orderedOrigins.every(
    ({ descriptor: innerDescriptor }) =>
      getPluginDescriptorMetadata(innerDescriptor).stages.every(
        (stage, index) => stage === authoringStages[index]
      )
  );

  if (families.size > 1 || !sharesAuthoringLineage) {
    throw new Error(
      `Duplicate Plate plugin "${name}" in ${highestRoleOrigins[0].role}: "${highestRoleOrigins[0].path}" conflicts with "${highestRoleOrigins[1].path}".`
    );
  }

  const descriptor = mergePlugins(
    {},
    ...orderedOrigins.map((origin) => origin.descriptor)
  ) as AnyBasePlugin;
  const metadata = getPluginDescriptorMetadata(lineageOrigin.descriptor);

  const mergedConfigurationLayers = [];
  let hadPriorDisableOrDynamicEnabled = false;

  for (const origin of orderedOrigins) {
    const originLayers = getPluginDescriptorMetadata(
      origin.descriptor
    ).configurationLayers;

    if (
      hadPriorDisableOrDynamicEnabled &&
      origin.descriptor.enabled !== false
    ) {
      mergedConfigurationLayers.push(
        Object.freeze({
          kind: 'object' as const,
          value: Object.freeze({ enabled: true }),
        })
      );
    }

    mergedConfigurationLayers.push(...originLayers);

    hadPriorDisableOrDynamicEnabled =
      origin.descriptor.enabled === false ||
      originLayers.some(
        (layer) =>
          layer.kind === 'context' ||
          (Object.hasOwn(layer.value, 'enabled') &&
            Reflect.get(layer.value, 'enabled') === false)
      );
  }

  setPluginDescriptorMetadata(descriptor, {
    ...metadata,
    configurationLayers: Object.freeze(mergedConfigurationLayers),
  });

  return {
    descriptor,
    selected:
      orderedOrigins.at(-1) ?? failInvariant('Expected value to be defined'),
  };
};

const resolveAndSortPluginsCandidate = (
  editor: Editor,
  sourceInput: PlatePluginSourceInput
): BasePlugins => {
  const sources = normalizePlatePluginSources(sourceInput);
  const sourceIndexByDescriptor = new WeakMap<object, number>();
  const indexed = new WeakSet<object>();
  let nextSourceIndex = 0;
  const takeSourceIndex = () => {
    const sourceIndex = nextSourceIndex;

    nextSourceIndex += 1;
    return sourceIndex;
  };
  const indexDescriptor = (value: unknown) => {
    if (!value || typeof value !== 'object' || indexed.has(value)) return;

    indexed.add(value);
    sourceIndexByDescriptor.set(value, takeSourceIndex());
    if (!isNominalPluginDescriptor(value)) return;

    const plugin = value as AnyBasePlugin;

    getPluginDependencies(plugin).forEach(indexDescriptor);
  };
  const rootOriginsByName = new Map<string, PluginRootOrigin[]>();
  const addRoot = (
    descriptor: AnyBasePlugin,
    role: PluginRootRole,
    path: string
  ) => {
    if (!isNominalPluginDescriptor(descriptor) || !descriptor.name) {
      throw new Error(`Plate plugin at "${path}" must have a non-empty name.`);
    }

    const origins = rootOriginsByName.get(descriptor.name) ?? [];
    const existingIndex = origins.findIndex(
      (origin) => origin.role === role && origin.descriptor === descriptor
    );

    if (existingIndex !== -1) {
      origins.splice(existingIndex, 1);
    }

    origins.push({
      descriptor,
      path,
      role,
      sourceIndex:
        sourceIndexByDescriptor.get(descriptor) ??
        failInvariant('Expected value to be defined'),
    });
    rootOriginsByName.set(descriptor.name, origins);
  };
  const indexRoots = (
    plugins: readonly AnyBasePlugin[],
    role: PluginRootRole
  ) => {
    plugins.forEach((plugin, index) => {
      indexDescriptor(plugin);
      addRoot(plugin, role, `${role}[${index}].${plugin.name}`);
    });
  };

  indexRoots(sources.baseCore, 'baseCore');
  indexRoots(sources.user, 'user');

  const nodes = new Map<string, PluginGraphNode>();
  const resolvedByDescriptor = new WeakMap<
    object,
    Readonly<{
      configurations: readonly ResolvedPluginConfiguration[];
      plugin: AnyBasePlugin;
    }>
  >();
  const resolveDescriptor = (descriptor: AnyBasePlugin) => {
    let resolved = resolvedByDescriptor.get(descriptor);

    if (!resolved) {
      resolved = resolvePluginWithConfigurations(editor, descriptor);
      assertStaticPluginTopology(descriptor, resolved.plugin);
      resolvedByDescriptor.set(descriptor, resolved);
    }

    return resolved;
  };

  rootOriginsByName.forEach((origins, name) => {
    const highestPrecedence = Math.max(
      ...origins.map((origin) => rootRolePrecedence[origin.role])
    );
    const highestRoleOrigins = origins.filter(
      (origin) => rootRolePrecedence[origin.role] === highestPrecedence
    );
    const { descriptor, selected } =
      highestRoleOrigins.length > 1
        ? mergeDuplicateRootOrigins(name, highestRoleOrigins)
        : {
            descriptor: highestRoleOrigins[0].descriptor,
            selected: highestRoleOrigins[0],
          };

    const resolved = resolveDescriptor(descriptor);

    assertStaticPluginTopology(selected.descriptor, resolved.plugin);
    const winner = {
      ...selected,
      sourceIndex: Math.min(...origins.map((origin) => origin.sourceIndex)),
    };

    nodes.set(name, {
      baseResolved: resolved.plugin,
      configurations: resolved.configurations,
      dependencyEdges: [],
      descriptor: winner.descriptor,
      expanded: false,
      origin: winner,
      resolved: resolved.plugin,
    });
  });

  const hiddenByName = new Map<
    string,
    Readonly<{ descriptor: AnyBasePlugin; path: string }>
  >();
  const queue = [...nodes.values()];
  const addRelationship = (
    owner: PluginGraphNode,
    reference: unknown,
    index: number
  ) => {
    if (isRuntimePlugin(reference) && !isNominalPluginDescriptor(reference)) {
      return;
    }

    const ownerPlugin =
      owner.resolved ?? failInvariant('Expected value to be defined');
    const path = `${owner.origin.path}.dependencies[${index}]`;
    const descriptor = assertPluginReference(reference, ownerPlugin.name, path);
    const hidden = hiddenByName.get(descriptor.name);

    if (hidden && hidden.descriptor !== descriptor) {
      throw new Error(
        `Plate plugin "${descriptor.name}" has conflicting dependency descriptors at "${hidden.path}" and "${path}".`
      );
    }
    if (!hidden) {
      hiddenByName.set(descriptor.name, { descriptor, path });
    }

    let target = nodes.get(descriptor.name);

    if (!target) {
      target = {
        configurations: [],
        dependencyEdges: [],
        descriptor,
        expanded: false,
        origin: {
          path,
          sourceIndex:
            sourceIndexByDescriptor.get(descriptor) ?? takeSourceIndex(),
        },
      };
      nodes.set(descriptor.name, target);
      queue.push(target);
    } else if (
      target.origin.sourceIndex >
      (sourceIndexByDescriptor.get(descriptor) ?? Number.POSITIVE_INFINITY)
    ) {
      target.origin = {
        ...target.origin,
        sourceIndex:
          sourceIndexByDescriptor.get(descriptor) ??
          failInvariant('Expected value to be defined'),
      };
    }

    const edge: PluginRelationship = {
      ownerName: ownerPlugin.name,
      path,
      targetName: descriptor.name,
    };

    owner.dependencyEdges.push(edge);
  };

  for (const node of queue) {
    if (node.expanded) continue;
    node.expanded = true;

    const resolution = node.baseResolved
      ? {
          configurations: node.configurations,
          plugin: node.baseResolved,
        }
      : resolveDescriptor(node.descriptor);
    const resolved = resolution.plugin;

    node.baseResolved = resolved;
    node.configurations = resolution.configurations;
    node.resolved = resolved;
    setCompiledPlatePluginCandidate(editor, resolved);

    getPluginDependencies(resolved).forEach((dependency, dependencyIndex) => {
      addRelationship(node, dependency, dependencyIndex);
    });
  }

  applyWeakPluginOverrides(editor, nodes, rootOriginsByName);

  for (const requiredName of REQUIRED_CORE_PLUGIN_NAMES) {
    if (nodes.get(requiredName)?.resolved?.enabled === false) {
      throw new Error(
        `Core Plate plugin "${requiredName}" is required and cannot be disabled.`
      );
    }
  }

  const presentNames = getPresentNames(nodes, rootOriginsByName);
  const requiredByTarget = new Map<string, PluginRelationship[]>();

  nodes.forEach((owner, name) => {
    if (!presentNames.has(name) || owner.resolved?.enabled === false) {
      return;
    }

    owner.dependencyEdges.forEach((edge) => {
      const edges = requiredByTarget.get(edge.targetName) ?? [];

      edges.push(edge);
      requiredByTarget.set(edge.targetName, edges);
    });
  });

  requiredByTarget.forEach((edges, targetName) => {
    const target =
      nodes.get(targetName) ?? failInvariant('Expected value to be defined');

    if (target.resolved?.enabled === false) {
      const edge = edges[0];

      throw new Error(
        `Plate plugin "${edge.ownerName}" requires disabled plugin "${targetName}" at "${edge.path}".`
      );
    }
  });

  const enabledNodes = [...nodes.values()].filter(
    (node): node is PluginGraphNode & { resolved: AnyBasePlugin } =>
      !!node.resolved &&
      node.resolved.enabled !== false &&
      presentNames.has(node.resolved.name)
  );
  const enabledByName = new Map(
    enabledNodes.map((node) => [node.resolved.name, node])
  );
  const dependencyNamesByOwner = new Map<string, Set<string>>();
  const dependentsByDependency = new Map<string, Set<string>>();
  const indegree = new Map<string, number>();

  enabledNodes.forEach((node) => {
    indegree.set(node.resolved.name, 0);
  });
  enabledNodes.forEach((node) => {
    const ownerName = node.resolved.name;
    const dependencies = dependencyNamesByOwner.get(ownerName) ?? new Set();

    node.dependencyEdges.forEach((edge) => {
      if (
        !enabledByName.has(edge.targetName) ||
        dependencies.has(edge.targetName)
      ) {
        return;
      }
      dependencies.add(edge.targetName);
      indegree.set(ownerName, (indegree.get(ownerName) ?? 0) + 1);
      const dependents =
        dependentsByDependency.get(edge.targetName) ?? new Set<string>();

      dependents.add(ownerName);
      dependentsByDependency.set(edge.targetName, dependents);
    });
    dependencyNamesByOwner.set(ownerName, dependencies);
  });

  const compareReady = (
    a: PluginGraphNode & { resolved: AnyBasePlugin },
    b: PluginGraphNode & { resolved: AnyBasePlugin }
  ) => a.origin.sourceIndex - b.origin.sourceIndex;
  const ready = enabledNodes
    .filter((node) => indegree.get(node.resolved.name) === 0)
    .sort(compareReady);
  const ordered: AnyBasePlugin[] = [];

  while (ready.length > 0) {
    const node = ready.shift() ?? failInvariant('Expected value to be defined');
    const { name } = node.resolved;

    ordered.push(node.resolved);
    dependentsByDependency.get(name)?.forEach((dependentName) => {
      const next = (indegree.get(dependentName) ?? 0) - 1;

      indegree.set(dependentName, next);
      if (next === 0) {
        ready.push(
          enabledByName.get(dependentName) ??
            failInvariant('Expected value to be defined')
        );
        ready.sort(compareReady);
      }
    });
  }

  if (ordered.length !== enabledNodes.length) {
    const state = new Map<string, 'visited' | 'visiting'>();
    const stack: string[] = [];
    let cycle: string[] | undefined;
    const visit = (name: string) => {
      if (cycle || state.get(name) === 'visited') return;
      if (state.get(name) === 'visiting') {
        const start = stack.indexOf(name);

        cycle = [...stack.slice(start), name];
        return;
      }

      state.set(name, 'visiting');
      stack.push(name);
      dependencyNamesByOwner.get(name)?.forEach(visit);
      stack.pop();
      state.set(name, 'visited');
    };

    enabledNodes.forEach((node) => {
      visit(node.resolved.name);
    });

    throw new Error(
      `Circular plugin dependency: ${(cycle ?? []).join(' -> ')}`
    );
  }

  ordered.forEach((plugin) => {
    setCompiledPlatePluginCandidate(editor, plugin);
  });

  return ordered;
};

const STATIC_RESOLVED_GRAPHS = new WeakMap<object, BasePlugins>();
const STATIC_PLUGIN_LISTS = new WeakSet<object>();

export const isStaticResolvedPluginList = (value: object): boolean =>
  STATIC_PLUGIN_LISTS.has(value);

export const resolveAndSortPlugins = (
  editor: Editor,
  sources: PlatePluginSourceInput
): BasePlugins => {
  const cacheableSource =
    !Array.isArray(sources) && typeof sources === 'object' && sources !== null
      ? sources
      : null;

  if (cacheableSource) {
    const cached = STATIC_RESOLVED_GRAPHS.get(cacheableSource);

    if (cached) {
      for (const plugin of cached) {
        setCompiledPlatePluginCandidate(editor, plugin);
      }

      return cached;
    }
  }

  const candidates = collectPlatePluginSourceCandidates(sources);
  const allStatic =
    cacheableSource !== null &&
    candidates.every((candidate) => isStaticPluginDescriptor(candidate));

  const ordered = withCompiledPlatePluginCandidate(editor, candidates, () =>
    resolveAndSortPluginsCandidate(editor, sources)
  );

  if (allStatic && cacheableSource) {
    const frozen = Object.freeze(ordered) as BasePlugins;

    STATIC_PLUGIN_LISTS.add(frozen);
    STATIC_RESOLVED_GRAPHS.set(cacheableSource, frozen);

    return frozen;
  }

  return ordered;
};
