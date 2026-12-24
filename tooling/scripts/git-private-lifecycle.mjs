// Companion plate-private lifecycle commands: init, start, attach, detach,
// sync, restore, and autosave.
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { isTeamClone, missingFilesNote } from './git-private-checks.mjs';
import {
  AUTOSAVE,
  DAY,
  fetchPrivate,
  HOOK_MARK,
  installHooks,
  mainCheckout,
  pointAtOwnList,
  PROBED,
  readable,
  readConfigValueFast,
  readHeadInfoFast,
  readRefShaFast,
  REMOTE,
  resolveGitMetaFast,
  STALL_LIMITED_FETCH,
} from './git-private-fs.mjs';
import {
  BRANCH,
  copyIndex,
  entries,
  isSplit,
  must,
  newPrivateFiles,
  pairedCommit,
  PRIVATE_DIR,
  PRIVATE_LIST,
  privateGit,
  privateMust,
  run,
  UPSTREAM,
} from './private-files.mjs';

export const restore = (root) => {
  if (!isSplit(root)) return 0;
  const missing = privateMust(root, ['ls-files', '-z', '--deleted']);
  if (!missing) return 0;
  privateMust(root, ['checkout-index', '-f', '-u', '-z', '--stdin'], {
    input: missing,
  });
  return entries(missing).length;
};

const autosaveRef = (root) => {
  const meta = resolveGitMetaFast(root, PRIVATE_DIR);
  if (meta) {
    try {
      const head = readFileSync(path.join(meta.gitDir, 'HEAD'), 'utf-8').trim();
      const match = /^ref:\s*refs\/heads\/(.+)$/u.exec(head);
      if (match) return AUTOSAVE + match[1];
      if (/^[0-9a-f]{40,64}$/u.test(head)) return `${AUTOSAVE}detached`;
    } catch {
      // Fall back to git symbolic-ref.
    }
  }
  return (
    AUTOSAVE +
    (privateGit(root, [
      'symbolic-ref',
      '--quiet',
      '--short',
      'HEAD',
    ]).stdout.trim() || 'detached')
  );
};

// A save never records a deletion, and while HEAD stays put each save starts
// from the last one, so git commands that removed private files from disk
// cannot replace the save of their edits.
export const autosave = (root) => {
  if (!isSplit(root)) return null;
  const scratch = mkdtempSync(path.join(tmpdir(), 'git-private-'));
  try {
    const resolve = (rev) =>
      privateGit(root, ['rev-parse', '--verify', '--quiet', rev]).stdout.trim();
    const ref = autosaveRef(root);
    const head = resolve('HEAD');
    const last = resolve(ref);
    const current = { GIT_INDEX_FILE: path.join(scratch, 'current') };
    const live = privateMust(root, ['rev-parse', '--git-path', 'index']).trim();
    if (existsSync(live)) copyIndex(live, current.GIT_INDEX_FILE);
    else privateMust(root, ['read-tree', 'HEAD'], { env: current });
    const changed = (command, ...rest) =>
      entries(
        privateMust(
          root,
          [command, '-z', '--name-only', '--diff-filter=d', ...rest],
          { env: current }
        )
      );
    const staged = head ? changed('diff-index', '--cached', head) : [];
    const files = [
      ...new Set([
        ...changed('diff-files'),
        ...staged.filter((file) => existsSync(path.join(root, file))),
        ...newPrivateFiles(root),
      ]),
    ];
    if (files.length === 0) return null;
    let env = current;
    if (last && resolve(`${last}^1`) === head) {
      env = { GIT_INDEX_FILE: path.join(scratch, 'save') };
      privateMust(root, ['read-tree', last], { env });
    }
    privateMust(
      root,
      [
        '--literal-pathspecs',
        'add',
        '-f',
        '--pathspec-from-file=-',
        '--pathspec-file-nul',
      ],
      {
        env,
        input: files.join('\0'),
      }
    );
    const tree = privateMust(root, ['write-tree'], { env }).trim();
    if (last && resolve(`${last}^{tree}`) === tree) return null;
    const parents = [head, last].filter(Boolean);
    const commit = privateMust(root, [
      'commit-tree',
      tree,
      ...parents.flatMap((parent) => ['-p', parent]),
      '-m',
      `autosave ${files.length} files`,
    ]).trim();
    privateMust(root, ['update-ref', ref, commit]);
    return { commit, files, ref };
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
};

/** Merges plate-private's next into the private branch after a public pull. */
export const sync = (root) => {
  if (!isSplit(root)) return 'no private repository here';
  fetchPrivate(root);
  const merged = privateGit(root, [
    'merge',
    '--ff',
    '--quiet',
    '--no-edit',
    UPSTREAM,
  ]);
  if (merged.status !== 0) {
    privateGit(root, ['merge', '--abort']);
    return `could not merge plate-private's ${BRANCH} into this private branch; the next landing rebases onto it, or run node tooling/scripts/git-private.mjs merge origin/${BRANCH}`;
  }
  restore(root);
  return null;
};

/** Gives a worktree its private half, a linked worktree of the clone's. */
export const attach = (root) => {
  // A missing file can be a deletion the task made or a work tree that lost
  // its files, and only the session knows which, so it is named, not restored.
  if (isSplit(root)) return missingFilesNote(root);
  const main = mainCheckout(root);
  const folder = path.join(main, PRIVATE_DIR);
  if (main === root || !existsSync(folder)) {
    return 'the main checkout has no private repository; run node tooling/scripts/git-private.mjs init there';
  }
  const shared = (args, options) =>
    run(main, [`--git-dir=${folder}`, ...args], options);
  shared(STALL_LIMITED_FETCH);
  const pubHead = readHeadInfoFast(root, '.git');
  const headSha = pubHead?.sha ?? must(root, ['rev-parse', 'HEAD']).trim();
  const hasUpstream =
    Boolean(readRefShaFast(folder, folder, UPSTREAM)) ||
    shared(['rev-parse', '--verify', '--quiet', UPSTREAM]).status === 0;
  const base = pairedCommit(main, headSha) ?? (hasUpstream ? UPSTREAM : BRANCH);
  const branch = pubHead
    ? pubHead.branch
    : must(root, ['branch', '--show-current']).trim();
  const scratch = mkdtempSync(path.join(tmpdir(), 'git-private-'));
  try {
    const target = path.join(scratch, path.basename(root));
    const known =
      branch &&
      (Boolean(readRefShaFast(folder, folder, `refs/heads/${branch}`)) ||
        shared(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
          .status === 0);
    // Public git keeps one worktree per branch, so a linked private record that
    // holds the branch is stale: its worktree went without detach. The main
    // checkout's private branch does not follow its public one, so it still
    // refuses.
    const mainPrivHead = readHeadInfoFast(main, PRIVATE_DIR);
    const mainBranch = mainPrivHead
      ? mainPrivHead.branch
      : shared(['symbolic-ref', '--quiet', '--short', 'HEAD']).stdout.trim();
    const added = shared([
      'worktree',
      'add',
      ...(branch === mainBranch ? [] : ['--force']),
      '--quiet',
      '--no-checkout',
      ...(!branch
        ? ['--detach', target, base]
        : known
          ? [target, branch]
          : ['-b', branch, target, base]),
    ]);
    if (added.status !== 0) throw new Error(added.stderr.trim());
    const link = readFileSync(path.join(target, '.git'), 'utf-8');
    const record = link.replace(/^gitdir: /u, '').trim();
    writeFileSync(path.join(root, PRIVATE_DIR), link);
    writeFileSync(
      path.join(record, 'gitdir'),
      `${path.join(root, PRIVATE_DIR)}\n`
    );
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
  privateMust(root, ['reset', '--quiet', '--mixed']);
  restore(root);
  return null;
};

/** Removes a worktree's private record; its commits and autosave stay. */
export const detach = (root) => {
  const link = path.join(root, PRIVATE_DIR);
  if (!existsSync(link) || !statSync(link).isFile()) {
    return 'this checkout has no linked private worktree';
  }
  autosave(root);
  const record = readFileSync(link, 'utf-8')
    .replace(/^gitdir: /u, '')
    .trim();
  rmSync(record, { force: true, recursive: true });
  unlinkSync(link);
  return null;
};

/** Sets up a team clone's private half. */
export const init = (root, { remote = REMOTE } = {}) => {
  if (mainCheckout(root) !== root) return attach(root);
  if (!existsSync(path.join(root, PRIVATE_LIST))) {
    return `${PRIVATE_LIST} is missing, so this checkout is not split yet`;
  }
  if (!isSplit(root)) {
    if (!readable(root, remote)) {
      return `${remote} has no ${BRANCH} you can read`;
    }
    must(root, ['init', '--quiet', '--bare', PRIVATE_DIR]);
    // isSplit means set up, so a failed setup leaves no folder and the next
    // start retries it.
    try {
      for (const [key, value] of [
        ['core.bare', 'false'],
        ['status.showUntrackedFiles', 'no'],
      ]) {
        privateMust(root, ['config', key, value]);
      }
      privateMust(root, ['remote', 'add', 'origin', remote]);
      privateMust(root, ['fetch', '--quiet', 'origin']);
      privateMust(root, ['update-ref', `refs/heads/${BRANCH}`, UPSTREAM]);
      privateMust(root, ['symbolic-ref', 'HEAD', `refs/heads/${BRANCH}`]);
      privateMust(root, [
        'branch',
        '--quiet',
        `--set-upstream-to=origin/${BRANCH}`,
      ]);
      // Index only: a teammate's clone can hold unsaved edits to these files.
      privateMust(root, ['reset', '--quiet', '--mixed']);
    } catch (error) {
      rmSync(path.join(root, PRIVATE_DIR), { force: true, recursive: true });
      throw error;
    }
  }
  pointAtOwnList(root);
  const skipped = installHooks(root);
  restore(root);
  return skipped.length > 0
    ? `left these hooks alone; call node ${HOOK_MARK} <name> "$@" from each: ${skipped.join(', ')}`
    : null;
};

// The desktop app adds a worktree ahead of time on a branch of its own, which
// attach gives the private half too, then moves the worktree onto the
// session's branch at a newer next and leaves the private half behind.
const followBranch = (root) => {
  const pubHead = readHeadInfoFast(root, '.git');
  const privHead = readHeadInfoFast(root, PRIVATE_DIR);
  const branch = pubHead
    ? pubHead.branch
    : must(root, ['branch', '--show-current']).trim();
  const held = privHead
    ? privHead.branch
    : privateGit(root, [
        'symbolic-ref',
        '--quiet',
        '--short',
        'HEAD',
      ]).stdout.trim();
  if (!branch || !held || branch === held) return;
  fetchPrivate(root);
  const ownCommit = privateGit(root, [
    'rev-list',
    '--max-count=1',
    'HEAD',
    `^${UPSTREAM}`,
  ]).stdout.trim();
  const unchanged = (...args) =>
    privateGit(root, ['diff', '--quiet', ...args]).status === 0;
  if (ownCommit || !unchanged('--cached') || !unchanged('--diff-filter=d')) {
    return;
  }
  const headSha = pubHead?.sha ?? must(root, ['rev-parse', 'HEAD']).trim();
  const base = pairedCommit(mainCheckout(root), headSha) ?? UPSTREAM;
  privateMust(root, [
    'checkout',
    '--quiet',
    '--force',
    '--ignore-other-worktrees',
    '-B',
    branch,
    base,
  ]);
};

/**
 * The session hook's step: sets up the clone once it can read plate-private,
 * then gives this worktree its private half. A contributor's clone stays as it
 * is.
 */
export const start = (root, { remote = REMOTE } = {}) => {
  if (!existsSync(path.join(root, PRIVATE_LIST))) return null;
  const main = mainCheckout(root);
  if (!isSplit(main)) {
    if (!existsSync(path.join(main, PRIVATE_LIST))) {
      return `${main} predates the split; fast-forward its ${BRANCH}, then start a session again`;
    }
    // A contributor's clone never reads plate-private, so it probes once a day.
    const probed = Date.parse(
      run(main, ['config', '--get', PROBED]).stdout.trim()
    );
    if (Date.now() - probed < DAY) return null;
    if (!readable(main, remote)) {
      must(main, ['config', PROBED, new Date().toISOString()]);
      return null;
    }
    const note = init(main, { remote });
    if (note) return note;
  } else if (isTeamClone(main)) {
    pointAtOwnList(main);
    installHooks(main);
  }
  const mainSyncDriver = 'node tooling/scripts/main-sync.mjs --merge %O %A %B';
  const privMeta = resolveGitMetaFast(main, PRIVATE_DIR);
  if (
    !privMeta ||
    readConfigValueFast(
      path.join(privMeta.commonDir, 'config'),
      'merge "main-sync"',
      'driver'
    ) !== mainSyncDriver
  ) {
    privateMust(main, ['config', 'merge.main-sync.driver', mainSyncDriver]);
  }
  if (main === root) return null;
  if (isSplit(root)) followBranch(root);
  return attach(root);
};
