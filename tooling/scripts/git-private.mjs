import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  checkPreCommit,
  checkPrePush,
  crossingImports,
  isTeamClone,
  missingFilesNote,
  privateStatus,
  problems,
  status,
  unsaved,
} from './git-private-checks.mjs';
import {
  BRANCH,
  copyIndex,
  entries,
  ignoredPaths,
  inherited,
  isSplit,
  lacksList,
  must,
  newPrivateFiles,
  NULL_COMMIT,
  pairedCommit,
  PRIVATE_DIR,
  PRIVATE_LIST,
  privateGit,
  privateMust,
  publicObjects,
  run,
  UPSTREAM,
  withRunEnv,
} from './private-files.mjs';

export { problems, unsaved };

const REMOTE = 'https://github.com/udecode/plate-private.git';
const AUTOSAVE = 'refs/git-private/autosave/';
const HOOKS = [
  'post-checkout',
  'post-merge',
  'post-rewrite',
  'pre-commit',
  'pre-push',
];
const BLOCKING_HOOKS = new Set(['pre-commit', 'pre-push']);
const HOOK_MARK = 'tooling/scripts/git-private.mjs hook';
const PROBED = 'git-private.unreadable';
const DAY = 24 * 60 * 60 * 1000;

const resolveGitMetaFast = (root, entryName = '.git') => {
  const entry = path.join(root, entryName);
  try {
    const st = lstatSync(entry);
    let gitDir = entry;
    if (st.isFile()) {
      const match = /^gitdir:\s*(.+)$/mu.exec(readFileSync(entry, 'utf-8'));
      if (!match) return null;
      gitDir = path.resolve(path.dirname(entry), match[1].trim());
    } else if (!st.isDirectory()) {
      return null;
    }
    const commonFile = path.join(gitDir, 'commondir');
    const commonDir = existsSync(commonFile)
      ? path.resolve(gitDir, readFileSync(commonFile, 'utf-8').trim())
      : gitDir;
    return { commonDir, gitDir };
  } catch {
    return null;
  }
};

const checkoutRoot = (cwd = process.cwd()) => {
  if (existsSync(path.join(cwd, '.git'))) {
    try {
      return realpathSync(cwd);
    } catch {
      return path.resolve(cwd);
    }
  }
  return must(cwd, ['rev-parse', '--show-toplevel']).trim();
};
const mainCheckout = (root) => {
  const meta = resolveGitMetaFast(root, '.git');
  if (meta) return path.dirname(meta.commonDir);
  return path.dirname(
    must(root, [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ]).trim()
  );
};

const readConfigValueFast = (configPath, section, key) => {
  const text = readOptionalText(configPath);
  if (text === null || /^\s*\[include/imu.test(text)) return undefined;
  let currentSection = '';
  let found = null;
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.replace(/[;#].*$/u, '').trim();
    if (!line) continue;
    const secMatch = /^\[([^\]]+)\]$/u.exec(line);
    if (secMatch) {
      currentSection = secMatch[1].trim().toLowerCase();
      continue;
    }
    if (currentSection !== section.toLowerCase()) continue;
    const kv = /^([a-z0-9-]+)\s*=\s*(.*)$/iu.exec(line);
    if (kv && kv[1].toLowerCase() === key.toLowerCase()) {
      found = kv[2].trim().replace(/^"(.*)"$/u, '$1');
    }
  }
  return found;
};

const readHeadInfoFast = (root, entryName = '.git') => {
  const meta = resolveGitMetaFast(root, entryName);
  if (!meta) return null;
  try {
    const head = readFileSync(path.join(meta.gitDir, 'HEAD'), 'utf-8').trim();
    const refMatch = /^ref:\s*(.+)$/u.exec(head);
    if (refMatch) {
      const ref = refMatch[1].trim();
      const branch = ref.startsWith('refs/heads/')
        ? ref.slice('refs/heads/'.length)
        : '';
      const sha = readRefShaFast(meta.gitDir, meta.commonDir, ref);
      return { branch, commonDir: meta.commonDir, gitDir: meta.gitDir, sha };
    }
    if (/^[0-9a-f]{40,64}$/u.test(head)) {
      return {
        branch: '',
        commonDir: meta.commonDir,
        gitDir: meta.gitDir,
        sha: head,
      };
    }
  } catch {
    // Fall back to git.
  }
  return null;
};

const readRefShaFast = (gitDir, commonDir, fullRef) => {
  for (const base of [gitDir, commonDir]) {
    const p = path.join(base, fullRef);
    if (existsSync(p)) {
      const sha = readOptionalText(p)?.trim();
      if (sha && /^[0-9a-f]{40,64}$/u.test(sha)) return sha;
    }
  }
  const packed = readOptionalText(path.join(commonDir, 'packed-refs'));
  if (packed) {
    for (const line of packed.split('\n')) {
      if (!line || line.startsWith('#') || line.startsWith('^')) continue;
      const space = line.indexOf(' ');
      if (space !== -1 && line.slice(space + 1).trim() === fullRef) {
        const sha = line.slice(0, space).trim();
        if (/^[0-9a-f]{40,64}$/u.test(sha)) return sha;
      }
    }
  }
  return null;
};

// Git reads a relative path from each worktree's root, so a branch that adds a
// private entry ignores its file before the entry reaches the main checkout.
const pointAtOwnList = (root) => {
  const meta = resolveGitMetaFast(root, '.git');
  if (
    meta &&
    readConfigValueFast(
      path.join(meta.commonDir, 'config'),
      'core',
      'excludesFile'
    ) === PRIVATE_LIST
  ) {
    return;
  }
  must(root, ['config', 'core.excludesFile', PRIVATE_LIST]);
};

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

// Hooks run these fetches while the git command that fired them waits, so a
// remote that stops sending bytes fails the fetch and the hook goes on with
// the refs it already has.
const STALL_LIMITED_FETCH = [
  '-c',
  'http.lowSpeedLimit=1000',
  '-c',
  'http.lowSpeedTime=20',
  'fetch',
  '--quiet',
  'origin',
];
const fetchPrivate = (root) =>
  privateGit(root, STALL_LIMITED_FETCH).status === 0;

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

const readOptionalText = (file) => {
  try {
    return readFileSync(file, 'utf-8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
};

const hasActiveLefthookConfig = (root) => {
  const config = readOptionalText(path.join(root, 'lefthook.yml'));
  if (!config) return false;
  return config.split(/\r?\n/u).some((line) => {
    const trimmed = line.trim();
    return trimmed.length > 0 && !trimmed.startsWith('#');
  });
};

const writeHookAtomically = (file, content) => {
  try {
    if (
      readFileSync(file, 'utf-8') === content &&
      (statSync(file).mode & 0o777) === 0o755
    ) {
      return;
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    writeFileSync(temp, content, { mode: 0o755 });
    chmodSync(temp, 0o755);
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
};

// Subpackages such as private-apps/{paper,space} ship lefthook for standalone
// buyer repos; if lefthook install runs inside Plate's monorepo, it writes a
// shared prepare-commit-msg hook that races across worktrees and breaks commits.
const removeStrayLefthookPrepareCommitMsg = (root, folder) => {
  const file = path.join(folder, 'prepare-commit-msg');
  const content = readOptionalText(file);
  if (!content?.includes('call_lefthook')) return;
  if (content.includes('private-apps/') || !hasActiveLefthookConfig(root)) {
    rmSync(file, { force: true });
  }
};

const installHooks = (root) => {
  const meta = resolveGitMetaFast(root, '.git');
  const configText = meta
    ? readOptionalText(path.join(meta.commonDir, 'config'))
    : null;
  const folder =
    meta && configText !== null && !/\bhooksPath\b/iu.test(configText)
      ? path.join(meta.commonDir, 'hooks')
      : must(root, [
          'rev-parse',
          '--path-format=absolute',
          '--git-path',
          'hooks',
        ]).trim();
  const skipped = [];
  for (const name of HOOKS) {
    const file = path.join(folder, name);
    const existing = readOptionalText(file);
    if (existing !== null && !existing.includes(HOOK_MARK)) {
      skipped.push(file);
      continue;
    }
    writeHookAtomically(
      file,
      `#!/bin/sh\n[ -f tooling/scripts/git-private.mjs ] || exit 0\nexec node ${HOOK_MARK} ${name} "$@"\n`
    );
  }
  removeStrayLefthookPrepareCommitMsg(root, folder);
  return skipped;
};

// A session hook runs this in contributors' clones too, so a missing grant
// must fail fast instead of prompting for credentials.
const readable = (root, remote) =>
  run(root, ['ls-remote', '--exit-code', remote, BRANCH], {
    env: { GCM_INTERACTIVE: 'never', GIT_TERMINAL_PROMPT: '0' },
  }).status === 0;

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

/**
 * Moves a worktree whose branch predates the split onto both repositories:
 * its work becomes uncommitted changes on top of origin/next, public and
 * private. A ref and patches under the main checkout's run directory keep
 * every change first.
 */
// git apply records a blob it finds through the public objects without copying
// it, so the private commit would name an object plate-private lacks.
const copyBorrowedBlobs = (root, paths) => {
  if (paths.length === 0) return;
  const gitDir = `--git-dir=${path.join(root, PRIVATE_DIR)}`;
  const staged = entries(
    must(root, [
      gitDir,
      'ls-files',
      '-z',
      '--stage',
      '--',
      ...paths.map((file) => `:(literal)${file}`),
    ])
  ).map((entry) => entry.split(' ')[1]);
  const borrowed = [...new Set(staged)].filter(
    (sha) => privateGit(root, ['cat-file', '-e', sha]).status !== 0
  );
  if (borrowed.length === 0) return;
  const pack = spawnSync('git', [gitDir, 'pack-objects', '--stdout'], {
    cwd: root,
    env: {
      ...inherited,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: publicObjects(root),
    },
    input: `${borrowed.join('\n')}\n`,
    maxBuffer: 1024 * 1024 * 256,
  });
  if (pack.status !== 0) {
    throw new Error(
      `git pack-objects failed: ${pack.stderr.toString().trim()}`
    );
  }
  must(root, [gitDir, 'unpack-objects', '-q'], { input: pack.stdout });
};

export const migrate = (root) => {
  const main = mainCheckout(root);
  if (main === root) {
    return 'run migrate in the worktree whose branch predates the split';
  }
  if (!isSplit(main)) {
    return `the main checkout has no ${PRIVATE_DIR}; run node tooling/scripts/git-private.mjs init there`;
  }
  if (isSplit(root)) return `this worktree already has its private half`;
  must(root, [
    'fetch',
    '--quiet',
    'origin',
    `+refs/heads/${BRANCH}:${UPSTREAM}`,
  ]);
  if (!lacksList(root, 'HEAD')) {
    return `this branch already has ${PRIVATE_LIST}`;
  }
  const base = must(root, ['merge-base', 'HEAD', UPSTREAM]).trim();
  const branch = must(root, ['branch', '--show-current']).trim() || 'detached';
  const scratch = mkdtempSync(path.join(tmpdir(), 'git-private-'));
  try {
    const env = { GIT_INDEX_FILE: path.join(scratch, 'index') };
    must(root, ['read-tree', 'HEAD'], { env });
    must(root, ['add', '-A'], { env });
    const tree = must(root, ['write-tree'], { env }).trim();
    const snapshot = must(root, [
      'commit-tree',
      tree,
      '-p',
      'HEAD',
      '-m',
      `${branch} before the split`,
    ]).trim();
    const ref = `refs/git-private/migrate/${branch}`;
    must(root, ['update-ref', ref, snapshot]);
    const dir = path.join(main, 'docs/plans/artifacts/git-private-migrate');
    mkdirSync(dir, { recursive: true });
    const name = path.join(
      dir,
      `${branch.replaceAll('/', '-')}-${Date.now().toString(36)}`
    );
    writeFileSync(
      `${name}.patch`,
      must(root, ['diff', '--binary', base, snapshot])
    );

    // Untracked files stay on disk through the reset, so only tracked changes move.
    const list = path.join(scratch, 'list');
    writeFileSync(list, must(root, ['show', `${UPSTREAM}:${PRIVATE_LIST}`]));
    const files = entries(must(root, ['diff', '-z', '--name-only', base]));
    const hidden = new Set(ignoredPaths(root, list, files, { index: false }));
    const halves = [
      ['public', files.filter((file) => !hidden.has(file))],
      ['private', [...hidden]],
    ].map(([half, paths]) => {
      const patch = `${name}.${half}.patch`;
      writeFileSync(
        patch,
        paths.length > 0
          ? must(root, [
              'diff',
              '--binary',
              base,
              '--',
              ...paths.map((file) => `:(literal)${file}`),
            ])
          : ''
      );
      return [half, patch, paths.length];
    });

    must(root, ['reset', '--quiet', '--hard', UPSTREAM]);
    const note = attach(root);
    if (note) return `${note}; the work is in ${ref} and ${name}.patch`;
    const failed = [];
    for (const [half, patch, count] of halves) {
      if (count === 0) continue;
      const args = ['apply', '--3way', '--index', patch];
      // The private patch's old blobs live in this repository's objects.
      const applied =
        half === 'public'
          ? run(root, args)
          : privateGit(root, args, {
              env: { GIT_ALTERNATE_OBJECT_DIRECTORIES: publicObjects(root) },
            });
      if (applied.status !== 0) {
        failed.push(`${half}: ${applied.stderr.trim()}`);
      }
    }
    copyBorrowedBlobs(root, [...hidden]);
    const kept = `every change is also in ${ref} and ${name}.patch`;
    return failed.length > 0
      ? `moved onto origin/${BRANCH} with conflicts to resolve; ${kept}\n${failed.join('\n')}`
      : `moved onto origin/${BRANCH} as uncommitted changes; land them with --message. ${kept}`;
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
};

const hook = (root, name, args) => {
  if (name === 'pre-commit') {
    return { blocking: true, errors: checkPreCommit(root) };
  }
  if (name === 'pre-push') {
    const stdinText = readFileSync(0, 'utf-8');
    return { blocking: true, errors: checkPrePush(root, stdinText) };
  }
  if (name === 'post-checkout') {
    const [previous] = args;
    if (
      NULL_COMMIT.test(previous ?? '') &&
      !isSplit(root) &&
      isTeamClone(root) &&
      !lacksList(root, 'HEAD')
    ) {
      return attach(root);
    }
    if (isSplit(root) && lacksList(root, previous)) restore(root);
    return null;
  }
  if (!isSplit(root)) return null;
  const original = run(root, [
    'rev-parse',
    '--verify',
    '--quiet',
    'ORIG_HEAD',
  ]).stdout.trim();
  const note = name === 'post-merge' ? sync(root) : null;
  if (lacksList(root, original)) restore(root);
  return note;
};

const USAGE = `Usage: node tooling/scripts/git-private.mjs <command>
  init      set up this team clone's private half and its git hooks
            (--remote <url> reads another plate-private)
  start     the session hook's step: init where plate-private is readable,
            then attach this worktree (--remote as for init; --hook works
            on the checkout the hook payload's cwd names)
  attach   give this worktree its private half
  detach    remove this worktree's private record; its commits stay
  migrate   move a worktree cut before the split onto both repositories
  sync      merge plate-private's ${BRANCH} into the private branch
  restore   put back private files missing from disk
  autosave  save unsaved private work to ${AUTOSAVE}<branch>
            (--hook as for start)
  status    both repositories' changes and new private files
  check     what pnpm check refuses, apart from imports
  imports   public code files that import a private file or a test runner
            (names files to scan only those)
  <git>     any other git command, run against ${PRIVATE_DIR}`;

const runSyncCommand = (command, rest, { cwd, env, io }) => {
  const root = checkoutRoot(cwd);
  if (
    [
      'attach',
      'check',
      'detach',
      'migrate',
      'restore',
      'status',
      'sync',
    ].includes(command) &&
    rest.length > 0
  ) {
    io.error(
      `[git-private] ${command} takes no arguments and works on the checkout it runs in, ${root}; run it from inside the checkout you mean`
    );
    return 1;
  }
  const report = (note) => {
    if (note) io.info(`[git-private] ${note}`);
    return 0;
  };
  switch (command) {
    case 'init': {
      return report(
        init(root, rest[0] === '--remote' ? { remote: rest[1] } : undefined)
      );
    }
    case 'start': {
      const at = rest.indexOf('--remote');
      report(start(root, at === -1 ? undefined : { remote: rest[at + 1] }));
      const work = privateStatus(root);
      if (work.length > 0) {
        io.info(
          `[git-private] udecode/plate-private's changes in ${root}:\n${work.join('\n')}`
        );
      }
      return 0;
    }
    case 'attach': {
      return report(attach(root));
    }
    case 'detach': {
      return report(detach(root));
    }
    case 'migrate': {
      const note = migrate(root);
      report(note);
      return note.includes('with conflicts to resolve') ? 1 : 0;
    }
    case 'sync': {
      return report(sync(root));
    }
    case 'restore': {
      return report(`restored ${restore(root)} files`);
    }
    case 'autosave': {
      const saved = autosave(root);
      return report(
        saved && `saved ${saved.files.length} files to ${saved.ref}`
      );
    }
    case 'status': {
      const lines = status(root);
      if (lines) io.info(lines);
      return 0;
    }
    case 'hook': {
      const hookName = rest[0];
      try {
        const result = hook(root, hookName, rest.slice(1));
        if (result && typeof result === 'object' && result.blocking) {
          for (const line of result.errors) {
            io.error(`[git-private] ${line}`);
          }
          return result.errors.length > 0 ? 1 : 0;
        }
        return report(result);
      } catch (error) {
        if (BLOCKING_HOOKS.has(hookName)) {
          io.error(`[git-private] ${error.message}`);
          return 1;
        }
        return report(error.message);
      }
    }
    case 'check': {
      const found = problems(root);
      for (const line of found) io.error(line);
      return found.length > 0 ? 1 : 0;
    }
    default: {
      if (!isSplit(root)) {
        io.error(`[git-private] ${root} has no ${PRIVATE_DIR}`);
        return 1;
      }
      if (command === 'clean') {
        io.error(
          `[git-private] git clean through ${PRIVATE_DIR} deletes every public file, which plate-private does not track`
        );
        return 1;
      }
      if (
        command === 'add' &&
        rest.some((arg) => ['-A', '--all', '.'].includes(arg))
      ) {
        io.error(
          `[git-private] git add of the whole tree through ${PRIVATE_DIR} stages every public file; name the private files to add`
        );
        return 1;
      }
      const passthroughEnv = env ? { ...inherited, ...env } : inherited;
      const result = spawnSync(
        'git',
        [
          `--git-dir=${path.join(root, PRIVATE_DIR)}`,
          `--work-tree=${root}`,
          command,
          ...rest,
        ],
        io.capture
          ? { encoding: 'utf-8', env: passthroughEnv }
          : { env: passthroughEnv, stdio: 'inherit' }
      );
      if (io.capture) {
        if (result.stdout) io.writeStdout(result.stdout);
        if (result.stderr) io.writeStderr(result.stderr);
      }
      return result.status ?? 1;
    }
  }
};

export const runGitPrivateSync = (
  argv,
  { cwd = process.cwd(), env = null } = {}
) => {
  const [command, ...rest] = argv;
  if (command === 'imports' || rest.includes('--hook')) {
    throw new Error(
      `runGitPrivateSync does not support async command ${command}`
    );
  }
  let stdout = '';
  let stderr = '';
  const io = {
    capture: true,
    error: (line) => {
      stderr += `${line}\n`;
    },
    info: (line) => {
      stdout += `${line}\n`;
    },
    writeStderr: (chunk) => {
      stderr += chunk;
    },
    writeStdout: (chunk) => {
      stdout += chunk;
    },
  };
  if (!command || command === '--help') {
    io.info(USAGE);
    return { status: command ? 0 : 1, stderr, stdout };
  }
  try {
    const statusCode = withRunEnv(env, () =>
      runSyncCommand(command, rest, { cwd, env, io })
    );
    return { status: statusCode, stderr, stdout };
  } catch (error) {
    stderr += `${error?.stack ?? error?.message ?? String(error)}\n`;
    return { status: 1, stderr, stdout };
  }
};

export const runGitPrivateImports = async (
  files = [],
  { cwd = process.cwd(), env = null } = {}
) => {
  let stderr = '';
  const root = withRunEnv(env, () => checkoutRoot(cwd));
  const found = await withRunEnv(env, () =>
    crossingImports(root, files.length > 0 ? new Set(files) : undefined)
  );
  for (const line of found) stderr += `${line}\n`;
  if (found.length > 0) {
    stderr +=
      '[git-private] Invariant: public files never import plate-private files or unit test runners.\n';
    stderr +=
      '[git-private] Fix: remove the private/test-runner import from public source, or move the importing file under a .gitprivate path and rerun node tooling/scripts/git-private.mjs imports.\n';
  }
  return { status: found.length > 0 ? 1 : 0, stderr, stdout: '' };
};

const main = async (argv) => {
  const [command, ...rest] = argv;
  if (!command || command === '--help') {
    console.info(USAGE);
    return command ? 0 : 1;
  }
  const io = {
    capture: false,
    error: (line) => console.error(line),
    info: (line) => console.info(line),
  };
  if (command !== 'imports' && !rest.includes('--hook')) {
    return runSyncCommand(command, rest, { cwd: process.cwd(), env: null, io });
  }
  const root = checkoutRoot();
  const sessionRoot = async () => {
    if (!rest.includes('--hook')) return root;
    const checkoutPath = path.join(root, '.agents', 'pstack', 'checkout.mjs');
    if (!existsSync(checkoutPath)) return root;
    const { hookPayload, sessionCheckout } = await import(
      pathToFileURL(checkoutPath).href
    );
    return sessionCheckout(hookPayload().cwd).root;
  };
  const report = (note) => {
    if (note) console.info(`[git-private] ${note}`);
    return 0;
  };
  if (command === 'start') {
    const at = rest.indexOf('--remote');
    const session = await sessionRoot();
    report(start(session, at === -1 ? undefined : { remote: rest[at + 1] }));
    const work = privateStatus(session);
    if (work.length > 0) {
      console.info(
        `[git-private] udecode/plate-private's changes in ${session}:\n${work.join('\n')}`
      );
    }
    return 0;
  }
  if (command === 'autosave') {
    const saved = autosave(await sessionRoot());
    return report(saved && `saved ${saved.files.length} files to ${saved.ref}`);
  }
  const found = await crossingImports(
    root,
    rest.length > 0 ? new Set(rest) : undefined
  );
  for (const line of found) console.error(line);
  if (found.length > 0) {
    console.error(
      '[git-private] Invariant: public files never import plate-private files or unit test runners.'
    );
    console.error(
      '[git-private] Fix: remove the private/test-runner import from public source, or move the importing file under a .gitprivate path and rerun node tooling/scripts/git-private.mjs imports.'
    );
  }
  return found.length > 0 ? 1 : 0;
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(await main(process.argv.slice(2)));
}
