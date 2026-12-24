// Pre-split branch migration: moves a worktree cut before the public/private
// split onto origin/next across both repositories without losing edits.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { mainCheckout } from './git-private-fs.mjs';
import { attach } from './git-private-lifecycle.mjs';
import {
  BRANCH,
  entries,
  ignoredPaths,
  inherited,
  isSplit,
  lacksList,
  must,
  PRIVATE_DIR,
  PRIVATE_LIST,
  privateGit,
  publicObjects,
  run,
  UPSTREAM,
} from './private-files.mjs';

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

/**
 * Moves a worktree whose branch predates the split onto both repositories:
 * its work becomes uncommitted changes on top of origin/next, public and
 * private. A ref and patches under the main checkout's run directory keep
 * every change first.
 */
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
