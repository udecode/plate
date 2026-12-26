// Paired commit resolution and historical blob/diff/grep readers across
// udecode/plate and udecode/plate-private.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

import {
  byCodeUnit,
  entries,
  inherited,
  isSplit,
  lacksList,
  objectIds,
  PRIVATE_DIR,
  privateGit,
  publicObjects,
  run,
} from './private-files-git.mjs';
import {
  landingPair,
  pairedCommit,
  pairedCommits,
} from './private-files-pairs.mjs';
import { newPrivateFiles, privatePaths } from './private-files-worktree.mjs';

export { landingPair, pairedCommit };

/** `git show <rev>:<file>` from whichever repository tracks the file. */
export const showAt = (root, rev, file, { pair = pairedCommit } = {}) => {
  if (!privatePaths(root, [file]).has(file)) {
    return run(root, ['show', `${rev}:${file}`]);
  }
  const paired = pair(root, rev);
  if (!paired) return run(root, ['show', `${rev}:${file}`]);
  return privateGit(root, ['show', `${paired}:${file}`]);
};

const BATCH_OBJECT = /^[0-9a-f]{40,64} (\S+) (\d+)$/u;

const batchBlobs = (root, rev, files, { side = false } = {}) => {
  const contents = new Map();
  if (files.length === 0) return contents;
  const args = side
    ? [
        `--git-dir=${path.join(root, PRIVATE_DIR)}`,
        `--work-tree=${root}`,
        'cat-file',
        '--batch',
      ]
    : ['cat-file', '--batch'];
  const result = spawnSync('git', args, {
    cwd: root,
    env: inherited,
    input: `${files.map((file) => `${rev}:${file}`).join('\n')}\n`,
    maxBuffer: 1024 * 1024 * 256,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `git cat-file --batch failed: ${result.stderr.toString('utf-8').trim()}`
    );
  }
  const buf = result.stdout;
  let offset = 0;
  for (const file of files) {
    const nl = buf.indexOf(0x0a, offset);
    if (nl === -1) break;
    const header = buf.subarray(offset, nl).toString('utf-8');
    offset = nl + 1;
    const match = BATCH_OBJECT.exec(header);
    if (!match) continue;
    const size = Number(match[2]);
    if (match[1] === 'blob') {
      contents.set(file, buf.subarray(offset, offset + size).toString('utf-8'));
    }
    offset += size + 1;
  }
  return contents;
};

/** UTF-8 contents of each file that exists as a blob at `rev`, read from whichever repository tracks it. */
export const readFilesAt = (root, rev, files, { pair = pairedCommit } = {}) => {
  const unique = [...new Set(files)];
  if (unique.length === 0) return new Map();
  const paired = isSplit(root) ? pair(root, rev) : null;
  if (!paired) return batchBlobs(root, rev, unique);
  const hidden = privatePaths(root, unique);
  const own = unique.filter((file) => !hidden.has(file));
  const side = unique.filter((file) => hidden.has(file));
  return new Map([
    ...batchBlobs(root, rev, own),
    ...batchBlobs(root, paired, side, { side: true }),
  ]);
};

/**
 * The `{ rev, file }` pairs whose file exists at rev, each read from
 * whichever repository tracks the file, as `${rev}:${file}` keys.
 */
export const existingAt = (root, pairs, { pair } = {}) => {
  const hidden = privatePaths(root, [
    ...new Set(pairs.map(({ file }) => file)),
  ]);
  const revs = pairs
    .filter(({ file }) => hidden.has(file))
    .map(({ rev }) => rev);
  const paired = pair
    ? new Map([...new Set(revs)].map((rev) => [rev, pair(root, rev)]))
    : pairedCommits(root, revs);
  const own = [];
  const side = [];
  for (const { rev, file } of pairs) {
    const commit = hidden.has(file) ? paired.get(rev) : null;
    (commit ? side : own).push([`${rev}:${file}`, `${commit ?? rev}:${file}`]);
  }
  const found = new Set();
  for (const [queries, options] of [
    [own, {}],
    [side, { side: true }],
  ]) {
    const ids = objectIds(
      root,
      queries.map(([, name]) => name),
      options
    );
    for (const [key, name] of queries) if (ids.has(name)) found.add(key);
  }
  return found;
};

export const existsAt = (root, rev, file, options) =>
  existingAt(root, [{ rev, file }], options).has(`${rev}:${file}`);

/**
 * Paths whose content differs between a udecode/plate rev and this checkout,
 * in both repositories. A rev from before the split still tracks the private
 * files, so plate-private compares them against its tree through this
 * repository's objects.
 */
export const changedSince = (root, rev, { pair = pairedCommit } = {}) => {
  const diff = ['diff', '--name-only', '--no-renames', rev, '--'];
  const listed = run(root, diff);
  if (listed.status !== 0) return null;
  let files = listed.stdout.split('\n').filter(Boolean);
  if (!isSplit(root)) return files;
  const presplit = lacksList(root, rev);
  if (presplit) {
    const hidden = privatePaths(root, files);
    files = files.filter((file) => !hidden.has(file));
  }
  const paired = presplit ? rev : pair(root, rev);
  if (!paired) return files;
  const side = privateGit(root, [...diff.slice(0, -2), paired, '--'], {
    env: presplit
      ? { GIT_ALTERNATE_OBJECT_DIRECTORIES: publicObjects(root) }
      : undefined,
  });
  const changed = side.stdout.split('\n').filter(Boolean);
  const own = presplit ? privatePaths(root, changed) : null;
  return [
    ...new Set([...files, ...changed.filter((file) => !own || own.has(file))]),
  ];
};

const logged = (root, file) =>
  Boolean(
    run(root, ['log', '--all', '-1', '--format=%H', '--', file]).stdout.trim()
  ) ||
  (isSplit(root) &&
    Boolean(
      privateGit(root, [
        'log',
        '--all',
        '-1',
        '--format=%H',
        '--',
        file,
      ]).stdout.trim()
    ));

const histories = new Map();

// One walk per repository lists every path its history touched, where a walk
// per missing path costs as much each.
const historyOf = (root) => {
  if (!histories.has(root)) {
    const paths = new Set();
    const log = [
      'log',
      '--all',
      '--format=',
      '--name-only',
      '--no-renames',
      '-z',
    ];
    for (const result of [
      run(root, log),
      ...(isSplit(root) ? [privateGit(root, log)] : []),
    ]) {
      for (const file of entries(result.stdout)) {
        for (
          let end = file.length;
          end > 0;
          end = file.lastIndexOf('/', end - 1)
        ) {
          paths.add(file.slice(0, end));
        }
      }
    }
    histories.set(root, paths);
  }
  return histories.get(root);
};

/** Whether either repository's history holds a path. */
export const inHistory = (root, file) =>
  /[*?[]/u.test(file)
    ? logged(root, file)
    : historyOf(root).has(file.replace(/\/+$/u, ''));

/** The files both repositories track at a udecode/plate rev, sorted. */
export const filesAt = (
  root,
  rev,
  pathspecs = [],
  { pair = pairedCommit } = {}
) => {
  const list = (result) => entries(result.stdout);
  const files = list(
    run(root, ['ls-tree', '-r', '-z', '--name-only', rev, '--', ...pathspecs])
  );
  const paired = pair(root, rev);
  if (paired) {
    files.push(
      ...list(
        privateGit(root, [
          'ls-tree',
          '-r',
          '-z',
          '--name-only',
          paired,
          '--',
          ...pathspecs,
        ])
      )
    );
  }
  return [...new Set(files)].sort(byCodeUnit);
};

/**
 * `git grep` with `args`, its options and patterns, over the files both
 * repositories hold that `pathspecs` match: at a udecode/plate rev and its
 * paired plate-private commit, or else in the working tree, untracked files
 * included. Each output line loses its `<rev>:` prefix, so both halves print
 * alike. No match prints nothing.
 */
export const grepFiles = (root, args, pathspecs = [], { rev } = {}) => {
  const grep = (git, options, at, specs) => {
    const result = git([
      '-c',
      'core.quotePath=false',
      'grep',
      ...options,
      ...args,
      ...(at ? [at] : []),
      '--',
      ...specs,
    ]);
    if (result.error) throw result.error;
    if (result.status !== 0 && result.status !== 1) {
      throw new Error(
        result.stderr.trim() || `git grep exited ${result.status}`
      );
    }
    if (!at) return result.stdout;
    const prefix = `${at}:`;
    return result.stdout
      .split('\n')
      .map((line) =>
        line.startsWith(prefix) ? line.slice(prefix.length) : line
      )
      .join('\n');
  };
  const own = (gitArgs) => run(root, gitArgs);
  const side = (gitArgs) => privateGit(root, gitArgs);
  if (rev) {
    const paired = pairedCommit(root, rev);
    return [
      grep(own, [], rev, pathspecs),
      paired ? grep(side, [], paired, pathspecs) : '',
    ].join('');
  }
  if (!isSplit(root)) return grep(own, ['--untracked'], null, pathspecs);
  // plate-private's own --untracked would search every public file too, so it
  // searches its new files by name.
  const added = newPrivateFiles(root, pathspecs);
  return [
    grep(own, ['--untracked'], null, pathspecs),
    grep(side, [], null, pathspecs),
    added.length > 0
      ? grep(
          side,
          ['--untracked'],
          null,
          added.map((file) => `:(literal)${file}`)
        )
      : '',
  ].join('');
};
