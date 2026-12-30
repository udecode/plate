// Legacy apps/plite/tests/plite-browser shards have been retired in favor of
// tooling/gauntlet/kernel/browser/run.mjs. Empty exports remain for callers.
export const PLITE_BROWSER_SHARDS = Object.freeze([]);

export const PLITE_BROWSER_OPT_IN_SPECS = Object.freeze([]);

export const PLITE_BROWSER_SHARD_NAMES = Object.freeze([]);

export const getPliteBrowserShard = () => null;

export const getPliteBrowserShardRuns = () => [];

export const isPliteBrowserStep = (name) => name === 'plite-browser';

export const shardAffected = () => () => false;

export const listPliteBrowserSpecs = () => [];
