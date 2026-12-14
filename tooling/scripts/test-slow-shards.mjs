const TOOLING_OPS_CI_SCRIPTS = new Set([
  'beta-release.test.mjs',
  'dispatch.test.mjs',
  'local-ci.test.mjs',
  'template-deploy.test.mjs',
  'triage.test.mjs',
]);

const TOOLING_OPS_SCRIPTS = new Set([
  'notify.test.mjs',
  'prompt-ff.test.mjs',
  'proof-worktree.test.mjs',
  'red-recurrence.test.mjs',
  'relapse.test.mjs',
  'review-ledger.test.mjs',
  'sweep-pass.test.mjs',
]);

const isToolingOpsCiFile = (file) =>
  file.startsWith('tooling/scripts/') &&
  TOOLING_OPS_CI_SCRIPTS.has(file.slice('tooling/scripts/'.length));

const isToolingOpsFile = (file) =>
  file.startsWith('.agents/') ||
  file.startsWith('tooling/device/') ||
  (file.startsWith('tooling/scripts/') &&
    TOOLING_OPS_SCRIPTS.has(file.slice('tooling/scripts/'.length)));

export const TEST_SLOW_SHARDS = Object.freeze([
  Object.freeze({
    after: ['www'],
    areas: ['apps/www'],
    cores: 4,
    holds: ['apps/www/.source'],
    id: 'www',
    matches: (file) => file.startsWith('apps/www/'),
    name: 'test-slow-www',
  }),
  Object.freeze({
    areas: ['benchmarks'],
    cores: 4,
    holds: [],
    id: 'benchmarks',
    matches: (file) => file.startsWith('benchmarks/'),
    name: 'test-slow-benchmarks',
  }),
  Object.freeze({
    areas: ['tooling', '.agents'],
    cores: 4,
    holds: [],
    id: 'tooling-ops',
    matches: isToolingOpsFile,
    name: 'test-slow-tooling-ops',
  }),
  Object.freeze({
    areas: ['tooling', '.agents'],
    cores: 4,
    holds: [],
    id: 'tooling-ops-ci',
    matches: isToolingOpsCiFile,
    name: 'test-slow-tooling-ops-ci',
  }),
  Object.freeze({
    areas: ['tooling', 'apps/plite'],
    cores: 8,
    holds: [],
    id: 'tooling-core',
    matches: (file) =>
      !file.startsWith('apps/www/') &&
      !file.startsWith('benchmarks/') &&
      !isToolingOpsFile(file) &&
      !isToolingOpsCiFile(file),
    name: 'test-slow-tooling-core',
  }),
]);

export const TEST_SLOW_SHARD_NAMES = Object.freeze(
  TEST_SLOW_SHARDS.map((shard) => shard.name)
);

const shardsById = new Map(TEST_SLOW_SHARDS.map((shard) => [shard.id, shard]));
const shardsByName = new Map(
  TEST_SLOW_SHARDS.map((shard) => [shard.name, shard])
);

export const getTestSlowShard = (idOrName) =>
  shardsById.get(idOrName) ?? shardsByName.get(idOrName) ?? null;

export const isTestSlowStep = (name) =>
  name === 'test-slow' || shardsByName.has(name);

export const testSlowShardOf = (file) =>
  TEST_SLOW_SHARDS.find((shard) => shard.matches(file)) ?? null;
