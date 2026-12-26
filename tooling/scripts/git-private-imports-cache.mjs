// Fail-closed cross-worktree snapshot and incremental planner for
// `node tooling/scripts/git-private.mjs imports` (`crossingImports`).
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import {
  entries,
  isSplit,
  mustAsync,
  PRIVATE_LIST,
  privateMustAsync,
  withList,
} from './private-files-git.mjs';
import { filterNewPrivateCandidates } from './private-files-worktree.mjs';

const SNAPSHOT_VERSION = 'v1';
const SNAPSHOT_FILENAME = 'crossing-snapshot.json';
const CODE_RE = /\.[cm]?[jt]sx?$/u;
const CONFIG_FILE_RE =
  /(?:^|\/)(?:tsconfig(?:\.[^/]+)?\.json|package\.json|pnpm-lock\.yaml)$/u;

const SCRIPT_FILES = [
  'git-private-checks.mjs',
  'git-private-imports-cache.mjs',
  'import-graph.mjs',
  'import-graph-store.mjs',
  'private-files-worktree.mjs',
];

export const isPrivateImportsCacheDisabled = (env = process.env) =>
  Boolean(env.STEP_READS_LOG) ||
  env.PLATE_PRIVATE_IMPORTS_CACHE === '0' ||
  env.TURBO_FORCE === 'true' ||
  env.TURBO_FORCE === '1';

const sha1Bytes = (buf) => createHash('sha1').update(buf).digest('hex');

const parseStagedBlobs = (stdout) => {
  const blobs = new Map();
  for (const entry of stdout.split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    if (tab === -1) continue;
    const filePath = entry.slice(tab + 1);
    const meta = entry.slice(0, tab).split(' ');
    const blobSha = meta[1];
    const stage = meta[2];
    blobs.set(filePath, stage === '0' && blobSha ? blobSha : null);
  }
  return blobs;
};

const splitTaggedFiles = (output) => {
  const cached = [];
  const others = [];
  for (const entry of entries(output)) {
    if (entry.startsWith('? ')) others.push(entry.slice(2));
    else cached.push(entry.slice(2));
  }
  return { cached, others };
};

const hashScriptFingerprints = (hash) => {
  for (const name of SCRIPT_FILES) {
    const abs = path.join(import.meta.dirname, name);
    try {
      const buf = readFileSync(abs);
      hash.update(`script:${name}:${sha1Bytes(buf)}\0`);
    } catch {
      hash.update(`script-missing:${name}\0`);
    }
  }
};

const hashPathContent = (hash, root, rel, prefix) => {
  const full = path.join(root, rel);
  try {
    const st = statSync(full);
    if (!st.isFile()) {
      hash.update(`${prefix}:nonfile:${rel}\0`);
      return;
    }
    hash.update(`${prefix}:${rel}:${sha1Bytes(readFileSync(full))}\0`);
  } catch {
    hash.update(`${prefix}:missing:${rel}\0`);
  }
};

export const collectImportsTreeState = async (root, real) => {
  if (!isSplit(root) || !existsSync(path.join(root, PRIVATE_LIST))) {
    return null;
  }

  const [stagedOut, dirtyOut, pubOthersOut, privTaggedOut] = await Promise.all([
    mustAsync(root, ['ls-files', '-s', '-z']),
    mustAsync(root, ['diff-files', '--name-only', '-z']),
    mustAsync(root, [
      ...withList(root),
      'ls-files',
      '-z',
      '--others',
      '--exclude-standard',
    ]),
    privateMustAsync(root, [
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '-t',
    ]),
  ]);

  const trackedBlobs = parseStagedBlobs(stagedOut);
  const dirtySet = new Set(entries(dirtyOut));
  const pubOthers = entries(pubOthersOut);
  const priv = splitTaggedFiles(privTaggedOut);
  const newPrivate = filterNewPrivateCandidates(
    root,
    priv.others,
    new Set(trackedBlobs.keys())
  );

  const privateFiles = [...priv.cached, ...newPrivate];
  const publicFiles = [...trackedBlobs.keys(), ...pubOthers];

  const configHash = createHash('sha256');
  configHash.update(`private-imports:${SNAPSHOT_VERSION}\0`);
  hashScriptFingerprints(configHash);
  hashPathContent(configHash, real, PRIVATE_LIST, 'cfg');
  hashPathContent(configHash, real, 'config/plite-source-aliases.ts', 'cfg');

  const configCandidates = [];
  for (const [rel, blobSha] of trackedBlobs) {
    if (!CONFIG_FILE_RE.test(rel)) continue;
    configCandidates.push([rel, blobSha]);
  }
  for (const rel of pubOthers) {
    if (!CONFIG_FILE_RE.test(rel)) continue;
    configCandidates.push([rel, null]);
  }
  configCandidates.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [rel, blobSha] of configCandidates) {
    if (blobSha !== null && !dirtySet.has(rel)) {
      configHash.update(`cfg-blob:${rel}:${blobSha}\0`);
    } else {
      hashPathContent(configHash, real, rel, 'cfg-dirty');
    }
  }

  const privateSetHash = createHash('sha256');
  const sortedPrivate = [...privateFiles].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0
  );
  for (const rel of sortedPrivate) {
    privateSetHash.update(`${rel}\0`);
  }

  const publicCodeHashes = {};
  for (const rel of publicFiles) {
    if (!CODE_RE.test(rel)) continue;
    const blobSha = trackedBlobs.get(rel);
    if (blobSha && !dirtySet.has(rel)) {
      publicCodeHashes[rel] = `b:${blobSha}`;
      continue;
    }
    try {
      const buf = readFileSync(path.join(real, rel));
      publicCodeHashes[rel] = `d:${sha1Bytes(buf)}`;
    } catch (error) {
      if (error?.code === 'ENOENT') continue;
      throw error;
    }
  }

  return {
    configHash: configHash.digest('hex'),
    files: { private: privateFiles, public: publicFiles },
    privateSetHash: privateSetHash.digest('hex'),
    publicCodeHashes,
  };
};

export const planCrossingImportsScan = (commonDir, state) => {
  const snapshotPath = path.join(commonDir, 'plate-imports', SNAPSHOT_FILENAME);
  if (!existsSync(snapshotPath)) {
    return { mode: 'full', scanFiles: null, snapshotPath };
  }
  let snapshot;
  try {
    snapshot = JSON.parse(readFileSync(snapshotPath, 'utf-8'));
  } catch {
    return { mode: 'full', scanFiles: null, snapshotPath };
  }
  if (
    snapshot?.version !== SNAPSHOT_VERSION ||
    snapshot.configHash !== state.configHash ||
    snapshot.privateSetHash !== state.privateSetHash ||
    !snapshot.publicCodeHashes ||
    typeof snapshot.publicCodeHashes !== 'object'
  ) {
    return { mode: 'full', scanFiles: null, snapshotPath };
  }

  const prevHashes = snapshot.publicCodeHashes;
  const curHashes = state.publicCodeHashes;
  for (const rel of Object.keys(prevHashes)) {
    if (!Object.hasOwn(curHashes, rel)) {
      return { mode: 'full', scanFiles: null, snapshotPath };
    }
  }

  const scanFiles = [];
  for (const [rel, hash] of Object.entries(curHashes)) {
    if (prevHashes[rel] !== hash) scanFiles.push(rel);
  }
  return { mode: 'incremental', scanFiles, snapshotPath };
};

export const writeCrossingImportsSnapshot = (snapshotPath, state) => {
  const tmpPath = `${snapshotPath}.${process.pid}.tmp`;
  try {
    mkdirSync(path.dirname(snapshotPath), { recursive: true });
    writeFileSync(
      tmpPath,
      JSON.stringify({
        configHash: state.configHash,
        privateSetHash: state.privateSetHash,
        publicCodeHashes: state.publicCodeHashes,
        version: SNAPSHOT_VERSION,
      })
    );
    renameSync(tmpPath, snapshotPath);
  } catch {
    rmSync(tmpPath, { force: true });
  }
};
