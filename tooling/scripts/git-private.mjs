// CLI entrypoint, git hook router, and public API barrel for companion
// plate-private management.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  checkPreCommit,
  checkPrePush,
  crossingImports,
  isTeamClone,
  privateStatus,
  problems,
  status,
  unsaved,
} from './git-private-checks.mjs';
import { AUTOSAVE, BLOCKING_HOOKS, checkoutRoot } from './git-private-fs.mjs';
import {
  attach,
  autosave,
  detach,
  init,
  restore,
  start,
  sync,
} from './git-private-lifecycle.mjs';
import { migrate } from './git-private-migrate.mjs';
import {
  BRANCH,
  inherited,
  isSplit,
  lacksList,
  NULL_COMMIT,
  PRIVATE_DIR,
  run,
  withRunEnv,
} from './private-files.mjs';

export {
  attach,
  autosave,
  detach,
  init,
  migrate,
  problems,
  restore,
  start,
  sync,
  unsaved,
};

// A merge deletes or outdates the templates' generated registry copies.
const refreshTemplateRegistry = (root) => {
  const script = path.join(
    root,
    'tooling/scripts/ensure-template-registry.mjs'
  );
  if (!existsSync(script)) return null;
  const result = spawnSync(process.execPath, [script], {
    cwd: root,
    encoding: 'utf-8',
  });
  return result.status === 0 ? null : result.stderr.trim();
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
      return attach(root) ?? refreshTemplateRegistry(root);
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
  const stale = refreshTemplateRegistry(root);
  return [note, stale].filter(Boolean).join('\n') || null;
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
