// Worktree file discovery and .gitprivate path classification across
// udecode/plate and udecode/plate-private.
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { devNull } from 'node:os';
import path from 'node:path';

import {
  byCodeUnit,
  entries,
  ignoredPaths,
  isSplit,
  must,
  mustAsync,
  PRIVATE_LIST,
  privateMust,
  privateMustAsync,
  withList,
} from './private-files-git.mjs';

const splitTaggedFiles = (output) => {
  const cached = [];
  const others = [];
  for (const entry of entries(output)) {
    if (entry.startsWith('? ')) others.push(entry.slice(2));
    else cached.push(entry.slice(2));
  }
  return { cached, others };
};

const hasActiveInfoExclude = (root) => {
  try {
    const dotGit = path.join(root, '.git');
    const st = lstatSync(dotGit);
    let gitDir = dotGit;
    if (st.isFile()) {
      const match = /^gitdir:\s*(.+)$/mu.exec(readFileSync(dotGit, 'utf-8'));
      if (!match) return true;
      gitDir = path.resolve(root, match[1].trim());
    } else if (!st.isDirectory()) {
      return true;
    }
    const commonFile = path.join(gitDir, 'commondir');
    const commonDir = existsSync(commonFile)
      ? path.resolve(gitDir, readFileSync(commonFile, 'utf-8').trim())
      : gitDir;
    const excludePath = path.join(commonDir, 'info', 'exclude');
    if (!existsSync(excludePath)) return false;
    const text = readFileSync(excludePath, 'utf-8');
    return text.split(/\r?\n/u).some((line) => {
      const trimmed = line.trim();
      return trimmed.length > 0 && !trimmed.startsWith('#');
    });
  } catch {
    return true;
  }
};

export const filterNewPrivateCandidates = (root, candidates, trackedPublic) => {
  const filtered = trackedPublic
    ? candidates.filter((file) => !trackedPublic.has(file))
    : candidates;
  if (filtered.length === 0) return [];
  const listed = ignoredPaths(root, path.join(root, PRIVATE_LIST), filtered);
  if (listed.length === 0) return [];
  if (!hasActiveInfoExclude(root)) return listed.sort(byCodeUnit);
  const ignoredHere = new Set(ignoredPaths(root, devNull, listed));
  return listed.filter((file) => !ignoredHere.has(file)).sort(byCodeUnit);
};

/** Private files on disk that neither repository tracks yet. */
export const newPrivateFiles = (
  root,
  pathspecs = [],
  { trackedPublic = null } = {}
) => {
  if (!existsSync(path.join(root, PRIVATE_LIST))) return [];
  // The private repository's own view skips what .gitignore and the user's
  // global excludes skip, and lists every public file as untracked, so those
  // go first. It does not read the public .git/info/exclude, which
  // check-ignore also matches, so a path the clone ignores there is dropped
  // rather than called private.
  const args = [
    'ls-files',
    '-z',
    '--others',
    '--exclude-standard',
    '--',
    ...pathspecs,
  ];
  const split = isSplit(root);
  const tracked =
    split &&
    (trackedPublic ??
      new Set(entries(must(root, ['ls-files', '-z', '--', ...pathspecs]))));
  const candidates = entries(
    split ? privateMust(root, args) : must(root, args)
  );
  return filterNewPrivateCandidates(root, candidates, tracked || null);
};

export const listedPublic = (root, pathspecs = []) =>
  entries(
    must(root, [
      ...withList(root),
      'ls-files',
      '-z',
      '--cached',
      '--ignored',
      '--exclude-standard',
      '--',
      ...pathspecs,
    ])
  );

const newPublicFiles = (root, pathspecs = []) =>
  entries(
    must(root, [
      ...withList(root),
      'ls-files',
      '-z',
      '--others',
      '--exclude-standard',
      '--',
      ...pathspecs,
    ])
  );

/** The files on disk that `pathspecs` match and neither repository tracks or ignores. */
export const untrackedFiles = (root, pathspecs = []) => [
  ...newPublicFiles(root, pathspecs),
  ...newPrivateFiles(root, pathspecs),
];

/** Tracked and untracked file lists in one pass per repository half. */
export const worktreeTrackedAndUntracked = (root, pathspecs = []) => {
  const scope = ['--', ...pathspecs];
  const hasList = existsSync(path.join(root, PRIVATE_LIST));
  const split = isSplit(root);
  const pub = splitTaggedFiles(
    must(root, [
      ...withList(root),
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '-t',
      ...scope,
    ])
  );
  if (split) {
    if (hasList) {
      const priv = splitTaggedFiles(
        privateMust(root, [
          'ls-files',
          '-z',
          '--cached',
          '--others',
          '--exclude-standard',
          '-t',
          ...scope,
        ])
      );
      const trackedPublic = new Set(pub.cached);
      const newPrivate = filterNewPrivateCandidates(
        root,
        priv.others,
        trackedPublic
      );
      return {
        newPrivate,
        publicUntracked: pub.others,
        tracked: [...pub.cached, ...priv.cached].sort(byCodeUnit),
        trackedPublic,
        untracked: [...pub.others, ...newPrivate],
      };
    }
    const privCached = entries(privateMust(root, ['ls-files', '-z', ...scope]));
    return {
      tracked: [...pub.cached, ...privCached].sort(byCodeUnit),
      untracked: pub.others,
    };
  }
  const newPrivate = hasList ? newPrivateFiles(root, pathspecs) : [];
  return {
    tracked: [...pub.cached].sort(byCodeUnit),
    untracked: [...pub.others, ...newPrivate],
  };
};

/**
 * The files each repository tracks, or would track once split, that
 * `pathspecs` match; with `untracked`, also the files on disk that neither
 * tracks yet and neither ignores.
 */
export const repoFiles = (root, { pathspecs = [], untracked = false } = {}) => {
  const scope = ['--', ...pathspecs];
  const hasList = existsSync(path.join(root, PRIVATE_LIST));
  const split = isSplit(root);
  let listed;
  let newPublic;
  if (untracked) {
    const pub = splitTaggedFiles(
      must(root, [
        ...withList(root),
        'ls-files',
        '-z',
        '--cached',
        '--others',
        '--exclude-standard',
        '-t',
        ...scope,
      ])
    );
    listed = pub.cached;
    newPublic = pub.others;
  } else {
    listed = entries(must(root, ['ls-files', '-z', ...scope]));
    newPublic = [];
  }
  if (split) {
    if (untracked && hasList) {
      const priv = splitTaggedFiles(
        privateMust(root, [
          'ls-files',
          '-z',
          '--cached',
          '--others',
          '--exclude-standard',
          '-t',
          ...scope,
        ])
      );
      const newPrivate = filterNewPrivateCandidates(
        root,
        priv.others,
        new Set(listed)
      );
      return {
        private: [...priv.cached, ...newPrivate],
        public: [...listed, ...newPublic],
      };
    }
    return {
      private: entries(privateMust(root, ['ls-files', '-z', ...scope])),
      public: [...listed, ...newPublic],
    };
  }
  const newPrivate = untracked ? newPrivateFiles(root, pathspecs) : [];
  if (!hasList) {
    return { private: newPrivate, public: [...listed, ...newPublic] };
  }
  const hidden = new Set(listedPublic(root, pathspecs));
  return {
    private: [...hidden, ...newPrivate],
    public: [...listed.filter((file) => !hidden.has(file)), ...newPublic],
  };
};

export const repoFilesAsync = async (
  root,
  { pathspecs = [], untracked = false } = {}
) => {
  const scope = ['--', ...pathspecs];
  const hasList = existsSync(path.join(root, PRIVATE_LIST));
  const split = isSplit(root);
  const pubPromise = untracked
    ? mustAsync(root, [
        ...withList(root),
        'ls-files',
        '-z',
        '--cached',
        '--others',
        '--exclude-standard',
        '-t',
        ...scope,
      ]).then(splitTaggedFiles)
    : mustAsync(root, ['ls-files', '-z', ...scope]).then((out) => ({
        cached: entries(out),
        others: [],
      }));

  if (split) {
    if (untracked && hasList) {
      const [pub, priv] = await Promise.all([
        pubPromise,
        privateMustAsync(root, [
          'ls-files',
          '-z',
          '--cached',
          '--others',
          '--exclude-standard',
          '-t',
          ...scope,
        ]).then(splitTaggedFiles),
      ]);
      const newPrivate = filterNewPrivateCandidates(
        root,
        priv.others,
        new Set(pub.cached)
      );
      return {
        private: [...priv.cached, ...newPrivate],
        public: [...pub.cached, ...pub.others],
      };
    }
    const [pub, privCached] = await Promise.all([
      pubPromise,
      privateMustAsync(root, ['ls-files', '-z', ...scope]).then(entries),
    ]);
    return {
      private: privCached,
      public: [...pub.cached, ...pub.others],
    };
  }

  const pub = await pubPromise;
  const newPrivate = untracked ? newPrivateFiles(root, pathspecs) : [];
  if (!hasList) {
    return { private: newPrivate, public: [...pub.cached, ...pub.others] };
  }
  const hidden = new Set(listedPublic(root, pathspecs));
  return {
    private: [...hidden, ...newPrivate],
    public: [...pub.cached.filter((file) => !hidden.has(file)), ...pub.others],
  };
};

export const trackedFiles = (root, options) => {
  const files = repoFiles(root, options);
  return [...files.public, ...files.private].sort(byCodeUnit);
};

/** Whether .gitprivate gives each path to plate-private. */
export const privatePaths = (root, files) => {
  if (files.length === 0 || !existsSync(path.join(root, PRIVATE_LIST))) {
    return new Set();
  }
  return new Set(
    ignoredPaths(root, path.join(root, PRIVATE_LIST), files, { index: false })
  );
};

/** Whether the private files are on disk, so `pnpm check` can run every step. */
export const hasPrivateHalf = (root) =>
  isSplit(root) ||
  !existsSync(path.join(root, PRIVATE_LIST)) ||
  listedPublic(root).length > 0;

/** 1-based line numbers present in `after` beyond a multiset of lines in `before`. */
export const linesBeyondBase = (before, after) => {
  const left = new Map();
  for (const line of before.split('\n')) {
    left.set(line, (left.get(line) ?? 0) + 1);
  }
  const lines = new Set();
  after.split('\n').forEach((line, index) => {
    const count = left.get(line) ?? 0;
    if (count > 0) left.set(line, count - 1);
    else lines.add(index + 1);
  });
  return lines;
};
