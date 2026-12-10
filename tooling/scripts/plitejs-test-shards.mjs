import { statSync } from 'node:fs';
import path from 'node:path';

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
      'calc',
      'context',
      'core',
      'diagnostics',
      'diff',
      'dom',
      'interchange',
      'outline',
      'search',
      'spatial',
      'telemetry',
      'template',
      'pagination',
      'pagination-react',
      'react-virtualized',
      'testing',
      'testing-sim',
      'timeline',
      'worker',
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
  ...['1/4', '2/4', '3/4', '4/4'].map((vitestShard, index) =>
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

// Heavy jsdom/scale suites whose runtime exceeds byte length; keeps the four
// heaviest suites on distinct shards without reading mutable plate-test-times.json.
const VITEST_SHARD_WEIGHT_OVERRIDES = Object.freeze({
  'test/react/android-editable.test.tsx': 300_000,
  'test/react/composition-lease.test.tsx': 300_000,
  'test/react/content-root-node-selection-focus.test.tsx': 120_000,
  'test/react/external-text-contract.test.tsx': 200_000,
  'test/react/use-plite-history-scale.test.tsx': 120_000,
  'test/react/view-carets-native-input.test.tsx': 240_000,
  'test/react/view-carets.test.tsx': 240_000,
});

export const vitestShardFileWeight = (packageRoot, relativeFile) =>
  VITEST_SHARD_WEIGHT_OVERRIDES[relativeFile] ??
  statSync(path.join(packageRoot, relativeFile), { throwIfNoEntry: false })
    ?.size ??
  0;

/**
 * Deterministically assigns sorted test files across `total` shards via
 * longest-processing-time-first (LPT) bin packing and returns shard `index`
 * (1-based) ordered heaviest-first.
 */
export const partitionVitestShard = (files, index, total, weightOf) => {
  const weighted = files
    .map((file) => ({ file, weight: weightOf(file) }))
    .sort((a, b) => b.weight - a.weight || a.file.localeCompare(b.file));
  const buckets = Array.from({ length: total }, () => ({
    files: [],
    weight: 0,
  }));
  for (const item of weighted) {
    let lightest = buckets[0];
    for (let i = 1; i < buckets.length; i += 1) {
      if (buckets[i].weight < lightest.weight) lightest = buckets[i];
    }
    lightest.weight += item.weight;
    lightest.files.push(item.file);
  }
  return buckets[index - 1]?.files ?? [];
};
