export const entrypointRuntimes = Object.freeze(['headless', 'ssr', 'client']);

const withRuntime = (runtime) => (entrypoint) => ({
  ...entrypoint,
  runtime,
});

export const headless = withRuntime('headless');
export const ssr = withRuntime('ssr');
export const client = withRuntime('client');

export const directory = (
  source,
  dependencies = [],
  externalDependencies = [],
  options = {}
) => ({
  dependencies,
  externalDependencies,
  peerDependencies: [],
  public: true,
  source,
  sourceKind: 'directory',
  ...options,
});

export const file = (
  source,
  dependencies = [],
  externalDependencies = [],
  options = {}
) => ({
  dependencies,
  externalDependencies,
  peerDependencies: [],
  public: true,
  source,
  sourceKind: 'file',
  ...options,
});

export const root = (
  dependencies = [],
  externalDependencies = [],
  options = {}
) => ({
  dependencies,
  externalDependencies,
  peerDependencies: [],
  public: true,
  source: null,
  sourceKind: 'root',
  ...options,
});

export const privateDirectory = (
  source,
  dependencies = [],
  externalDependencies = [],
  options = {}
) =>
  directory(source, dependencies, externalDependencies, {
    public: false,
    ...options,
  });

export const privateRoot = (
  dependencies = [],
  externalDependencies = [],
  options = {}
) => root(dependencies, externalDependencies, { public: false, ...options });

export const singletonPartitions = (entrypointNames) =>
  Object.fromEntries(
    entrypointNames.map((entrypointName) => [
      entrypointName.replaceAll('/', '-'),
      [entrypointName],
    ])
  );
