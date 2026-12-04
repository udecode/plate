export const PLITEJS_TEST_SHARDS = Object.freeze([
  Object.freeze({
    cores: 4,
    extraOwns: [
      '.changeset/',
      'apps/plite/tests/plite-browser/',
      'apps/www/src/app/(app)/examples/plite/',
      'content/docs/',
    ],
    name: 'plitejs-test-core',
    ownsPackageManifests: true,
    partitions: [
      'core',
      'diff',
      'dom',
      'pagination',
      'react-virtualized',
      'testing',
      'timeline',
      'workspace',
    ],
  }),
  Object.freeze({
    cores: 4,
    extraOwns: [],
    name: 'plitejs-test-authored',
    ownsPackageManifests: false,
    partitions: ['authored', 'history'],
  }),
  ...['1/3', '2/3', '3/3'].map((vitestShard, index) =>
    Object.freeze({
      cores: 4,
      extraOwns: [],
      name: `plitejs-test-react-${index + 1}`,
      ownsPackageManifests: false,
      partitions: ['react'],
      vitestShard,
    })
  ),
  Object.freeze({
    cores: 4,
    extraOwns: [],
    name: 'plitejs-test-sync',
    ownsPackageManifests: false,
    partitions: ['sync'],
  }),
]);

export const PLITEJS_TEST_SHARD_NAMES = Object.freeze(
  PLITEJS_TEST_SHARDS.map((shard) => shard.name)
);

const shardsByName = new Map(
  PLITEJS_TEST_SHARDS.map((shard) => [shard.name, shard])
);

export const isPlitejsTestStep = (name) =>
  name === 'plitejs-test' || shardsByName.has(name);
