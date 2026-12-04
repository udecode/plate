import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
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
  BRANCH,
  copyIndex,
  entries,
  ignoredPaths,
  inherited,
  isSplit,
  lacksList,
  listedPublic,
  must,
  newPrivateFiles,
  NULL_COMMIT,
  pairedCommit,
  PRIVATE_DIR,
  PRIVATE_LIST,
  privateGit,
  privateMust,
  privatePaths,
  publicObjects,
  repoFiles,
  run,
  UPSTREAM,
} from './private-files.mjs';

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
const SECRET_FILE_RE =
  /(?:^|\/)(?:\.env(?:\.[^/]+)?|\.dev\.vars(?:\.[^/]+)?|[^/]+\.(?:pem|key))$/u;
const ALLOWED_SECRET_TEMPLATE_RE = /\.(?:example|sample|template)$/u;

const isSecretFile = (file) =>
  SECRET_FILE_RE.test(file) && !ALLOWED_SECRET_TEMPLATE_RE.test(file);

const publicLeakErrors = (root, files, context) => {
  if (files.length === 0) return [];
  const hidden = privatePaths(root, files);
  const errors = [];
  for (const file of files) {
    if (hidden.has(file)) {
      errors.push(
        `${file} is ${context}, but ${PRIVATE_LIST} makes it private; run git rm --cached -- "${file}" and commit it through ${PRIVATE_DIR} / land.mjs`
      );
    } else if (isSecretFile(file)) {
      errors.push(
        `${file} is ${context} and matches a secret file pattern; run git rm --cached -- "${file}"`
      );
    }
  }
  return errors;
};

const checkoutRoot = (cwd = process.cwd()) =>
  must(cwd, ['rev-parse', '--show-toplevel']).trim();
const mainCheckout = (root) =>
  path.dirname(
    must(root, [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
    ]).trim()
  );
// init points core.excludesFile at .gitprivate only once .git-private exists,
// so the setting marks a team clone.
const isTeamClone = (root) => {
  const list = run(root, [
    'config',
    '--get',
    'core.excludesFile',
  ]).stdout.trim();
  return list === PRIVATE_LIST || list.endsWith(`/${PRIVATE_LIST}`);
};

// Git reads a relative path from each worktree's root, so a branch that adds a
// private entry ignores its file before the entry reaches the main checkout.
const pointAtOwnList = (root) =>
  must(root, ['config', 'core.excludesFile', PRIVATE_LIST]);

export const restore = (root) => {
  if (!isSplit(root)) return 0;
  const missing = privateMust(root, ['ls-files', '-z', '--deleted']);
  if (!missing) return 0;
  privateMust(root, ['checkout-index', '-f', '-u', '-z', '--stdin'], {
    input: missing,
  });
  return entries(missing).length;
};

const autosaveRef = (root) =>
  AUTOSAVE +
  (privateGit(root, [
    'symbolic-ref',
    '--quiet',
    '--short',
    'HEAD',
  ]).stdout.trim() || 'detached');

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

// Subpackages such as private-apps/{paper,potion} ship lefthook for standalone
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
  const folder = must(root, [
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
  privateMust(main, [
    'config',
    'merge.main-sync.driver',
    'node tooling/scripts/main-sync.mjs --merge %O %A %B',
  ]);
  if (main === root) return null;
  if (isSplit(root)) followBranch(root);
  return attach(root);
};

const missingFilesNote = (root) => {
  const missing = entries(privateMust(root, ['ls-files', '-z', '--deleted']));
  return missing.length > 0
    ? `${missing.length} private files are missing from disk, such as ${missing[0]}; run node tooling/scripts/git-private.mjs restore, or stage each deletion the task makes with node tooling/scripts/git-private.mjs rm --cached -- <path>`
    : null;
};

// The desktop app adds a worktree ahead of time on a branch of its own, which
// attach gives the private half too, then moves the worktree onto the
// session's branch at a newer next and leaves the private half behind.
const followBranch = (root) => {
  const branch = must(root, ['branch', '--show-current']).trim();
  const held = privateGit(root, [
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
  const base =
    pairedCommit(
      mainCheckout(root),
      must(root, ['rev-parse', 'HEAD']).trim()
    ) ?? UPSTREAM;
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
  const base =
    pairedCommit(main, must(root, ['rev-parse', 'HEAD']).trim()) ??
    (shared(['rev-parse', '--verify', '--quiet', UPSTREAM]).status === 0
      ? UPSTREAM
      : BRANCH);
  const branch = must(root, ['branch', '--show-current']).trim();
  const scratch = mkdtempSync(path.join(tmpdir(), 'git-private-'));
  try {
    const target = path.join(scratch, path.basename(root));
    const known =
      branch &&
      shared(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
        .status === 0;
    // Public git keeps one worktree per branch, so a linked private record that
    // holds the branch is stale: its worktree went without detach. The main
    // checkout's private branch does not follow its public one, so it still
    // refuses.
    const mainBranch = shared([
      'symbolic-ref',
      '--quiet',
      '--short',
      'HEAD',
    ]).stdout.trim();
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

/** Private work that only this folder holds: unsaved edits, new files and unpushed commits. */
export const unsaved = (root) => {
  if (!isSplit(root)) return null;
  const edited = entries(
    privateMust(root, ['diff', '-z', '--name-only', 'HEAD'])
  );
  const added = newPrivateFiles(root);
  const ahead = privateGit(root, ['rev-list', '--count', `${UPSTREAM}..HEAD`]);
  return {
    added,
    edited,
    unpushed: ahead.status === 0 ? Number(ahead.stdout.trim()) : 0,
  };
};

const CODE = /\.[cm]?[jt]sx?$/u;
const UNIT_TEST_RUNNER =
  /^(?:bun:test|node:test|vitest(?:\/.*)?|@vitest\/.+)$/u;
const AGENT_TOOLING = /^\.(?:agents|claude)\//u;

/**
 * Public code files, all or those in `only`, that import a private file or a
 * test runner. A scan of all of them keeps what it learned in the clone's git
 * directory, so the next one parses and resolves only what changed.
 */
export const crossingImports = async (root, only) => {
  if (!existsSync(path.join(root, PRIVATE_LIST))) return [];
  const graph = await import('./import-graph.mjs');
  const files = repoFiles(root, { untracked: true });
  const hidden = new Set(files.private);
  const real = realpathSync(root);
  const { moduleSpecifiers, resolveImport, save } = only
    ? { ...graph, save: () => {} }
    : graph.storedGraph(
        path.join(
          must(root, [
            'rev-parse',
            '--path-format=absolute',
            '--git-common-dir',
          ]).trim(),
          'plate-imports'
        ),
        real
      );
  const crossings = [];
  for (const file of files.public) {
    if (only && !only.has(file)) continue;
    if (!CODE.test(file) || !existsSync(path.join(real, file))) continue;
    const absolute = path.join(real, file);
    for (const specifier of moduleSpecifiers(absolute)) {
      if (UNIT_TEST_RUNNER.test(specifier) && !AGENT_TOOLING.test(file)) {
        crossings.push(`${file} imports the test runner ${specifier}`);
        continue;
      }
      const hit = resolveImport(absolute, specifier);
      const target = hit && path.relative(real, hit);
      if (target && hidden.has(target)) {
        crossings.push(`${file} imports ${target}`);
      }
    }
  }
  save();
  return crossings;
};

// A landing's `git add --all` commits such a file to udecode/plate too, and
// each later rebase of the private half then refuses to write over it.
const unlistedPrivate = (root) => {
  const tracked = entries(privateMust(root, ['ls-files', '-z']));
  const listed = privatePaths(root, tracked);
  return tracked.filter((file) => !listed.has(file));
};

/** What `pnpm check`'s private step refuses; its private-imports step runs crossingImports. */
export const problems = (root) => {
  if (!existsSync(path.join(root, PRIVATE_LIST))) return [];
  const found = [
    ...listedPublic(root).map(
      (file) =>
        `${file} is tracked by udecode/plate, but ${PRIVATE_LIST} makes it private; run git rm --cached on it`
    ),
    ...entries(must(root, ['ls-files', '-z']))
      .filter(isSecretFile)
      .map(
        (file) =>
          `${file} is tracked by udecode/plate and matches a secret file pattern; run git rm --cached on it`
      ),
  ];
  if (isSplit(root)) {
    found.push(
      ...unlistedPrivate(root).map(
        (file) =>
          `${file} is tracked by udecode/plate-private, but ${PRIVATE_LIST} leaves it to udecode/plate; list it in ${PRIVATE_LIST}, or run node tooling/scripts/git-private.mjs rm --cached on it`
      )
    );
    const note = missingFilesNote(root);
    if (note) found.push(note);
  } else if (isTeamClone(root)) {
    found.push(
      `this team checkout has no ${PRIVATE_DIR}, so its tests are not on disk; run node tooling/scripts/git-private.mjs attach`
    );
  }
  return found;
};

const checkPreCommit = (root) => {
  if (!existsSync(path.join(root, PRIVATE_LIST))) return [];
  const staged = entries(
    must(root, ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR'])
  );
  return publicLeakErrors(root, staged, 'staged for public udecode/plate');
};

const checkPrePush = (root, stdinText) => {
  if (!existsSync(path.join(root, PRIVATE_LIST))) return [];
  const lines = stdinText
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    const tracked = entries(must(root, ['ls-files', '-z']));
    return publicLeakErrors(root, tracked, 'tracked in public udecode/plate');
  }
  const errors = [];
  const checkedShas = new Set();
  for (const line of lines) {
    const [, localSha] = line.split(/\s+/u);
    if (!localSha || NULL_COMMIT.test(localSha) || checkedShas.has(localSha)) {
      continue;
    }
    checkedShas.add(localSha);
    if (lacksList(root, localSha)) continue;
    const files = entries(
      must(root, ['ls-tree', '-r', '-z', '--name-only', localSha])
    );
    errors.push(
      ...publicLeakErrors(
        root,
        files,
        `in commit ${localSha.slice(0, 10)} pushed to public udecode/plate`
      )
    );
  }
  return errors;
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

const privateStatus = (root) => {
  const work = unsaved(root);
  if (!work) return [];
  const lines = [
    ...privateMust(root, ['status', '--short'])
      .split('\n')
      .filter(Boolean)
      .map((line) => `private ${line}`),
    ...work.added.map((file) => `private ?? ${file}`),
  ];
  if (work.unpushed > 0) {
    lines.push(
      `private: ${work.unpushed} commits not on plate-private's ${BRANCH}`
    );
  }
  return lines;
};

const status = (root) =>
  [
    ...must(root, ['status', '--short'])
      .split('\n')
      .filter(Boolean)
      .map((line) => `public  ${line}`),
    ...privateStatus(root),
  ].join('\n');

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

const main = async (argv) => {
  const [command, ...rest] = argv;
  if (!command || command === '--help') {
    console.info(USAGE);
    return command ? 0 : 1;
  }
  const root = checkoutRoot();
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
    console.error(
      `[git-private] ${command} takes no arguments and works on the checkout it runs in, ${root}; run it from inside the checkout you mean`
    );
    return 1;
  }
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
  switch (command) {
    case 'init': {
      return report(
        init(root, rest[0] === '--remote' ? { remote: rest[1] } : undefined)
      );
    }
    case 'start': {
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
      const saved = autosave(await sessionRoot());
      return report(
        saved && `saved ${saved.files.length} files to ${saved.ref}`
      );
    }
    case 'status': {
      const lines = status(root);
      if (lines) console.info(lines);
      return 0;
    }
    case 'hook': {
      const hookName = rest[0];
      try {
        const result = hook(root, hookName, rest.slice(1));
        if (result && typeof result === 'object' && result.blocking) {
          for (const line of result.errors) {
            console.error(`[git-private] ${line}`);
          }
          return result.errors.length > 0 ? 1 : 0;
        }
        return report(result);
      } catch (error) {
        if (BLOCKING_HOOKS.has(hookName)) {
          console.error(`[git-private] ${error.message}`);
          return 1;
        }
        return report(error.message);
      }
    }
    case 'check':
    case 'imports': {
      const found =
        command === 'check'
          ? problems(root)
          : await crossingImports(
              root,
              rest.length > 0 ? new Set(rest) : undefined
            );
      for (const line of found) console.error(line);
      if (command === 'imports' && found.length > 0) {
        console.error(
          '[git-private] Invariant: public files never import plate-private files or unit test runners.'
        );
        console.error(
          '[git-private] Fix: remove the private/test-runner import from public source, or move the importing file under a .gitprivate path and rerun node tooling/scripts/git-private.mjs imports.'
        );
      }
      return found.length > 0 ? 1 : 0;
    }
    default: {
      if (!isSplit(root)) {
        console.error(`[git-private] ${root} has no ${PRIVATE_DIR}`);
        return 1;
      }
      if (command === 'clean') {
        console.error(
          `[git-private] git clean through ${PRIVATE_DIR} deletes every public file, which plate-private does not track`
        );
        return 1;
      }
      if (
        command === 'add' &&
        rest.some((arg) => ['-A', '--all', '.'].includes(arg))
      ) {
        console.error(
          `[git-private] git add of the whole tree through ${PRIVATE_DIR} stages every public file; name the private files to add`
        );
        return 1;
      }
      const result = spawnSync(
        'git',
        [
          `--git-dir=${path.join(root, PRIVATE_DIR)}`,
          `--work-tree=${root}`,
          command,
          ...rest,
        ],
        { stdio: 'inherit' }
      );
      return result.status ?? 1;
    }
  }
};

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exit(await main(process.argv.slice(2)));
}
