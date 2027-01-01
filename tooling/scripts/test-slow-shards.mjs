const TOOLING_OPS_CI_SCRIPTS = new Set([
  'beta-release.test.mjs',
  'check-ops-contracts.test.mjs',
  'dispatch.test.mjs',
  'local-ci.test.mjs',
  'template-deploy.test.mjs',
  'triage.test.mjs',
]);

const TOOLING_OPS_CI_PREFIXES = ['dispatch.', 'local-ci.', 'triage.'];

const TOOLING_OPS_SCRIPTS = new Set([
  'notify.test.mjs',
  'prompt-ff.test.mjs',
  'proof-worktree.test.mjs',
  'red-recurrence.test.mjs',
  'relapse.test.mjs',
  'review-ledger.test.mjs',
]);

const TOOLING_OPS_PREFIXES = ['notify.', 'review-ledger.'];

const isToolingOpsCiFile = (file) => {
  if (!file.startsWith('tooling/scripts/')) return false;
  const rel = file.slice('tooling/scripts/'.length);
  if (TOOLING_OPS_CI_SCRIPTS.has(rel)) return true;
  if (rel.startsWith('dispatch.loops.')) return false;
  return (
    rel.endsWith('.test.mjs') &&
    TOOLING_OPS_CI_PREFIXES.some((prefix) => rel.startsWith(prefix))
  );
};

const isToolingOpsFile = (file) => {
  if (file.startsWith('.agents/') || file.startsWith('tooling/device/')) {
    return true;
  }
  if (!file.startsWith('tooling/scripts/')) return false;
  const rel = file.slice('tooling/scripts/'.length);
  return (
    TOOLING_OPS_SCRIPTS.has(rel) ||
    (rel.endsWith('.test.mjs') &&
      TOOLING_OPS_PREFIXES.some((prefix) => rel.startsWith(prefix)))
  );
};

export const TEST_SLOW_SHARDS = Object.freeze([
  Object.freeze({
    after: ['www'],
    areas: ['apps/www'],
    cores: 6,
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
    cores: 8,
    holds: [],
    id: 'tooling-ops',
    matches: isToolingOpsFile,
    name: 'test-slow-tooling-ops',
  }),
  Object.freeze({
    areas: ['tooling', '.agents'],
    cores: 6,
    holds: [],
    id: 'tooling-ops-ci',
    matches: isToolingOpsCiFile,
    name: 'test-slow-tooling-ops-ci',
  }),
  Object.freeze({
    areas: ['tooling', 'apps/browser-harness'],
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
