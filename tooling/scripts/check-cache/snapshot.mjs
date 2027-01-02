// Working-tree snapshotting, file stat stamping, state IDs, and merge-base resolution.
import { existsSync, lstatSync } from 'node:fs';
import path from 'node:path';

import {
  filterNewPrivateCandidates,
  isSplit,
  newPrivateFiles,
  pairedCommit,
  PRIVATE_LIST,
  worktreeTrackedAndUntracked,
} from '../private-files.mjs';
import {
  gitIn,
  headOf,
  indexedTree,
  must,
  readTrackedPublicCached,
  statusOf,
  UPSTREAM,
} from './git-fast.mjs';
import { byCodeUnit, sha256 } from './store.mjs';

const SNAPSHOT_RETRIES = 4;
const TRANSIENT_SNAPSHOT_ERR_RE =
  /did not match any files|unable to stat|No such file or directory/u;

const snapshotOnce = (
  root,
  listPrivateFiles = newPrivateFiles,
  precomputed = null
) => {
  const pub = gitIn(root, 'public');
  const publicHalf = headOf(pub, true, root, 'public');
  let publicStatus;
  if (precomputed && Array.isArray(precomputed.publicUntracked)) {
    const trackedStatus = statusOf(pub, 'no');
    const untrackedPaths = precomputed.publicUntracked.filter(
      (file) =>
        lstatSync(path.join(root, file), { throwIfNoEntry: false }) !==
        undefined
    );
    publicStatus = {
      clean: trackedStatus.clean && untrackedPaths.length === 0,
      index: [
        ...trackedStatus.index,
        ...untrackedPaths.map((file) => `?${file}`),
      ].sort(byCodeUnit),
      trackedClean: trackedStatus.trackedClean,
      untrackedPaths,
    };
  } else {
    publicStatus = statusOf(pub, 'all');
  }
  const work = {
    private: null,
    public: publicStatus.clean
      ? publicHalf.head
      : indexedTree(pub, publicHalf.index, [{ args: ['add', '-A'] }]),
  };
  const head = { private: null, public: publicHalf.head };
  const index = { private: null, public: publicStatus.index };
  if (!isSplit(root)) {
    return { commonDir: publicHalf.commonDir, head, index, work };
  }
  const side = gitIn(root, 'private');
  const privateHalf = headOf(side, false, root, 'private');
  let added;
  let privateStatus;
  if (
    precomputed &&
    listPrivateFiles === newPrivateFiles &&
    Array.isArray(precomputed.newPrivate)
  ) {
    added = precomputed.newPrivate.filter(
      (file) =>
        lstatSync(path.join(root, file), { throwIfNoEntry: false }) !==
        undefined
    );
    privateStatus = statusOf(side, 'no');
  } else if (
    listPrivateFiles === newPrivateFiles &&
    existsSync(path.join(root, PRIVATE_LIST))
  ) {
    const combined = statusOf(side, 'all');
    const trackedIndex = combined.index.filter(
      (entry) => !entry.startsWith('?')
    );
    privateStatus = { clean: combined.trackedClean, index: trackedIndex };
    let candidates = combined.untrackedPaths;
    if (candidates.length > 0 && publicStatus.untrackedPaths.length > 0) {
      const publicUntrackedSet = new Set(publicStatus.untrackedPaths);
      candidates = candidates.filter((file) => !publicUntrackedSet.has(file));
    }
    if (candidates.length > 0) {
      const trackedPublic =
        precomputed?.trackedPublic ??
        readTrackedPublicCached(root, publicHalf.index);
      candidates = filterNewPrivateCandidates(root, candidates, trackedPublic);
    }
    added = candidates.filter(
      (file) =>
        lstatSync(path.join(root, file), { throwIfNoEntry: false }) !==
        undefined
    );
  } else {
    // Filter transient files that vanished between listing and staging so a
    // concurrent test probe never aborts the snapshot.
    added = listPrivateFiles(root).filter(
      (file) =>
        lstatSync(path.join(root, file), { throwIfNoEntry: false }) !==
        undefined
    );
    privateStatus = statusOf(side, 'no');
  }
  work.private =
    added.length === 0 && privateStatus.clean
      ? privateHalf.head
      : indexedTree(side, privateHalf.index, [
          { args: ['add', '-u'] },
          ...(added.length === 0
            ? []
            : [
                {
                  args: [
                    '--literal-pathspecs',
                    'add',
                    '-f',
                    '--pathspec-from-file=-',
                    '--pathspec-file-nul',
                  ],
                  input: added.join('\0'),
                },
              ]),
        ]);
  head.private = privateHalf.head;
  index.private = [
    ...privateStatus.index,
    ...added.map((file) => `?${file}`),
  ].sort(byCodeUnit);
  return { commonDir: publicHalf.commonDir, head, index, work };
};

export const snapshot = (
  root,
  listPrivateFiles = newPrivateFiles,
  precomputed = null
) => {
  for (let attempt = 1; attempt <= SNAPSHOT_RETRIES; attempt += 1) {
    try {
      return snapshotOnce(
        root,
        listPrivateFiles,
        attempt === 1 ? precomputed : null
      );
    } catch (error) {
      if (
        attempt === SNAPSHOT_RETRIES ||
        !TRANSIENT_SNAPSHOT_ERR_RE.test(error?.message ?? '')
      ) {
        throw error;
      }
    }
  }
  return snapshotOnce(root, listPrivateFiles);
};

export const listUntrackedFiles = (
  root,
  listPrivateFiles = newPrivateFiles
) => {
  const files = new Set();
  const pub = gitIn(root, 'public');
  for (const entry of statusOf(pub, 'all').index) {
    if (entry.startsWith('?')) files.add(entry.slice(1));
  }
  if (isSplit(root)) {
    for (const file of listPrivateFiles(root)) {
      if (lstatSync(path.join(root, file), { throwIfNoEntry: false })) {
        files.add(file);
      }
    }
  }
  return files;
};

const statLine = (root, file) => {
  const stat = lstatSync(path.join(root, file), {
    bigint: true,
    throwIfNoEntry: false,
  });
  return stat
    ? `${stat.ino} ${stat.size} ${stat.mtimeNs} ${stat.ctimeNs}`
    : 'missing';
};

// A write moves a file's ctime even when it puts the same bytes back, which
// the trees cannot show.
export const stampWithPrecomputed = (root) => {
  const { newPrivate, publicUntracked, tracked, trackedPublic, untracked } =
    worktreeTrackedAndUntracked(root);
  const files = [...new Set([...tracked, ...untracked])].sort(byCodeUnit);
  return {
    map: new Map(files.map((file) => [file, statLine(root, file)])),
    precomputed: { newPrivate, publicUntracked, trackedPublic },
  };
};

export const stateId = ({ head, index, work }, filesOnly) =>
  sha256(
    JSON.stringify(
      filesOnly
        ? [work.public, work.private]
        : [work.public, work.private, head.public, head.private, index]
    )
  ).slice(0, 40);

/**
 * @param {string} root checkout root directory
 * @param {string | null} [baseRef] optional ancestor ref to compare against instead of origin/next
 */
export const mergeBaseState = (root, baseRef = null) => {
  const baseTree = (git, ref) => {
    const base = git(['merge-base', 'HEAD', ref]);
    if (base.status !== 0) return null;
    return must(git, ['rev-parse', `${base.stdout.trim()}^{tree}`]).trim();
  };
  const pubRef = baseRef ?? UPSTREAM;
  const trees = {
    private: null,
    public: baseTree(gitIn(root, 'public'), pubRef),
  };
  if (trees.public === null) {
    throw new Error(
      baseRef
        ? `no merge base with ${baseRef}.`
        : 'no merge base with origin/next; run git fetch origin next.'
    );
  }
  if (isSplit(root)) {
    const privRef = baseRef ? pairedCommit(root, baseRef) : UPSTREAM;
    trees.private = privRef ? baseTree(gitIn(root, 'private'), privRef) : null;
    if (trees.private === null) return null;
  }
  const index = { private: trees.private === null ? null : [], public: [] };
  return { head: trees, index, work: trees };
};
