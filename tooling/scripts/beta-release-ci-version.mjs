// Beta release version-PR creation/update and npm publish commands.
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BOT_EMAIL,
  BOT_NAME,
  buildVersionPrBody,
  configureBotGitUser,
  extractChangelogSection,
  remoteUrl,
  runStreaming,
  setOutputs,
} from './beta-release-ci-plan.mjs';
import {
  fetchTag,
  hasCommitsAhead,
  makeRunner,
  PACKAGE,
  RELEASE_BRANCH,
  RELEASE_CHANNEL,
  REPO,
  tagOf,
  unreleasedChangesetsAt,
  VERSION_BRANCH,
  versionAt,
  versionPr,
} from './beta-release.mjs';

const NEW_TAG_RE = /New tag:\s+(@[^/]+\/[^@]+|[^/]+)@([^\s]+)/u;
const RELEASE_INDEX_PATH = 'apps/www/src/generated/release-index.json';
const SYNC_SCRIPT_REL = 'tooling/scripts/sync-version-package-releases.mjs';
const SYNC_RELEASE_INDEX_ATTEMPTS = 3;

const listWorkspacePackages = (cwd) => {
  const packagesDir = join(cwd, 'packages');
  const map = new Map();
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(packagesDir, entry.name);
    const pkgPath = join(dir, 'package.json');
    if (!existsSync(pkgPath)) continue;
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
    if (pkg.name) map.set(pkg.name, { dir, pkg });
  }
  return map;
};

const parsePublishedTags = (stdout) => {
  const packages = [];
  const seen = new Set();
  for (const line of stdout.split('\n')) {
    const match = NEW_TAG_RE.exec(line);
    if (!match) continue;
    const [, name, version] = match;
    const key = `${name}@${version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    packages.push({ name, version });
  }
  return packages;
};

const ensureNpmAuth = (env) => {
  if (!env.NPM_TOKEN || !env.HOME) return;
  const npmrcPath = join(env.HOME, '.npmrc');
  const authLine = `//registry.npmjs.org/:_authToken=${env.NPM_TOKEN}\n`;
  if (existsSync(npmrcPath)) {
    const content = readFileSync(npmrcPath, 'utf-8');
    if (/^\s*\/\/registry\.npmjs\.org\/:[_-]authToken=/im.test(content)) return;
    appendFileSync(npmrcPath, `\n${authLine}`);
    return;
  }
  writeFileSync(npmrcPath, authLine);
};

export function runBetaVersion({
  env = process.env,
  runner = makeRunner(),
} = {}) {
  const repo = env.GITHUB_REPOSITORY || REPO;
  const branch = env.GITHUB_REF_NAME || RELEASE_BRANCH;
  const channel =
    env.PLATE_RELEASE_CHANNEL ||
    (branch === 'main' ? 'latest' : RELEASE_CHANNEL);
  const versionBranch = `changeset-release/${branch}`;
  const token = env.GH_TOKEN || env.GITHUB_TOKEN || '';
  const currentHead =
    runner.revParseCommit('HEAD') ?? runner.git('rev-parse', 'HEAD');
  const targetSha = env.TARGET_SHA || currentHead;
  const publishedVersion =
    env.PUBLISHED_VERSION || versionAt(runner, targetSha);
  const allowSynthetic = env.ALLOW_SYNTHETIC === 'true';

  if (currentHead !== targetSha) {
    throw new Error(
      `Expected HEAD to be green tip ${targetSha}, found ${currentHead}.`
    );
  }

  fetchTag(runner, publishedVersion);
  const pendingChangesets = unreleasedChangesetsAt(
    runner,
    targetSha,
    publishedVersion
  );
  if (pendingChangesets.length === 0) {
    if (
      !allowSynthetic ||
      !hasCommitsAhead(runner, targetSha, publishedVersion)
    ) {
      console.info(
        `No pending changesets on green tip ${targetSha.slice(0, 10)}; skipping version PR.`
      );
      setOutputs({ headSha: '', pullRequestNumber: '' }, env.GITHUB_OUTPUT);
      return 0;
    }
    const syntheticPrefix = channel === 'beta' ? 'beta' : 'release';
    const syntheticPath = join(
      runner.cwd,
      '.changeset',
      `${syntheticPrefix}-${targetSha.slice(0, 10)}.md`
    );
    writeFileSync(
      syntheticPath,
      `---\n'${PACKAGE}': patch\n---\n\nShip [every change on \`${branch}\` since \`${publishedVersion}\`](https://github.com/${repo}/compare/${tagOf(publishedVersion)}...${targetSha}).\n`
    );
    console.info(
      `Added ${syntheticPath} for green tip ${targetSha.slice(0, 10)}.`
    );
  }

  if (
    !runner.revParseCommit('refs/heads/main') &&
    runner.revParseCommit('refs/remotes/origin/main')
  ) {
    runner.git('branch', 'main', 'origin/main');
  }
  const prepared = runStreaming(
    process.execPath,
    ['tooling/scripts/prepare-release-changesets.mjs'],
    { cwd: runner.cwd, env, runner }
  );
  if (prepared.status !== 0) return prepared.status ?? 1;

  const beforeVersions = new Map(
    [...listWorkspacePackages(runner.cwd)].map(([name, info]) => [
      name,
      info.pkg.version,
    ])
  );

  runner.git('checkout', '-B', versionBranch);
  const versionEnv =
    !env.GITHUB_TOKEN && token ? { ...env, GITHUB_TOKEN: token } : env;
  const versioned = runStreaming('pnpm', ['ci:version'], {
    cwd: runner.cwd,
    env: versionEnv,
    runner,
  });
  if (versioned.status !== 0) return versioned.status ?? 1;

  const afterPackages = listWorkspacePackages(runner.cwd);
  const changedPackages = [];
  for (const [name, info] of afterPackages) {
    if (info.pkg.version === beforeVersions.get(name)) continue;
    const changelogPath = join(info.dir, 'CHANGELOG.md');
    const changelog = existsSync(changelogPath)
      ? readFileSync(changelogPath, 'utf-8')
      : '';
    changedPackages.push({
      content: extractChangelogSection(changelog, info.pkg.version),
      name,
      private: Boolean(info.pkg.private),
      version: info.pkg.version,
    });
  }
  if (changedPackages.length === 0) {
    console.info('No package versions changed; skipping version PR.');
    setOutputs({ headSha: '', pullRequestNumber: '' }, env.GITHUB_OUTPUT);
    return 0;
  }
  changedPackages.sort((a, b) => a.name.localeCompare(b.name));
  const nextVersion =
    changedPackages.find((pkg) => pkg.name === PACKAGE)?.version ??
    changedPackages[0].version;

  const prTitle =
    channel === 'beta'
      ? '[Release] Version packages (beta)'
      : '[Release] Version packages';
  configureBotGitUser(runner);
  runner.git('add', '-A');
  runner.git('commit', '-m', prTitle, '-m', `Green-Tip: ${targetSha}`);
  runner.git(
    'push',
    '--force',
    remoteUrl(repo, token),
    `HEAD:${versionBranch}`
  );

  const prBody = buildVersionPrBody({
    branch,
    changedPackages: changedPackages.filter((pkg) => !pkg.private),
    channel,
    greenSha: targetSha,
    version: nextVersion,
  });
  const bodyFile = join(env.RUNNER_TEMP || '/tmp', 'beta-version-pr-body.md');
  writeFileSync(bodyFile, prBody);

  const existingPr = versionPr(runner, repo, { branch, versionBranch });
  let prNumber;
  if (existingPr) {
    prNumber = String(existingPr.number);
    runner.out('gh', [
      'api',
      '--method',
      'PATCH',
      `repos/${repo}/pulls/${prNumber}`,
      '-f',
      `title=${prTitle}`,
      '-F',
      `body=@${bodyFile}`,
    ]);
  } else {
    const created = JSON.parse(
      runner.out('gh', [
        'api',
        '--method',
        'POST',
        `repos/${repo}/pulls`,
        '-f',
        `base=${branch}`,
        '-f',
        `head=${versionBranch}`,
        '-f',
        `title=${prTitle}`,
        '-F',
        `body=@${bodyFile}`,
      ])
    );
    prNumber = String(created?.number ?? '');
    if (!/^\d+$/u.test(prNumber)) {
      throw new Error(
        `Could not parse PR number from: ${JSON.stringify(created)}`
      );
    }
  }

  const headSha =
    runner.revParseCommit('HEAD') ?? runner.git('rev-parse', 'HEAD');
  setOutputs({ headSha, pullRequestNumber: prNumber }, env.GITHUB_OUTPUT);
  console.info(
    `Updated Version Packages PR #${prNumber} at ${headSha.slice(0, 10)} (green tip ${targetSha.slice(0, 10)}).`
  );
  return 0;
}

const findMergedVersionPrNumber = (
  runner,
  { publishCommitSha, repo, versionBranch = VERSION_BRANCH }
) => {
  if (!publishCommitSha) return null;
  const result = runner.sh('gh', [
    'api',
    `repos/${repo}/commits/${publishCommitSha}/pulls`,
  ]);
  if (result.status !== 0) return null;
  try {
    const pulls = JSON.parse(result.stdout);
    const list = Array.isArray(pulls) ? pulls : [];
    const match =
      list.find(
        (pr) =>
          pr?.head?.ref === versionBranch &&
          pr?.merge_commit_sha === publishCommitSha
      ) ?? list.find((pr) => pr?.head?.ref === versionBranch);
    return Number.isInteger(match?.number) ? match.number : null;
  } catch {
    return null;
  }
};

export function runBetaSyncReleaseIndex({
  env = process.env,
  runner = makeRunner(),
} = {}) {
  const repo = env.GITHUB_REPOSITORY || REPO;
  const branch = env.GITHUB_REF_NAME || RELEASE_BRANCH;
  const versionBranch = `changeset-release/${branch}`;
  const token = env.GH_TOKEN || env.GITHUB_TOKEN || '';
  const remote = remoteUrl(repo, token);
  const publishCommitSha = env.PUBLISH_COMMIT_SHA || env.GITHUB_SHA || '';
  const version = (env.VERSION || '').trim();
  const prNumber = findMergedVersionPrNumber(runner, {
    publishCommitSha,
    repo,
    versionBranch,
  });
  const syncArgs = prNumber
    ? ['--pr', String(prNumber), '--from', 'v49']
    : ['--latest', '20', '--from', 'v49'];
  const syncEnv = token
    ? {
        ...env,
        GH_TOKEN: env.GH_TOKEN || token,
        GITHUB_TOKEN: env.GITHUB_TOKEN || token,
      }
    : env;
  const stagedSyncScript = join(
    dirname(fileURLToPath(import.meta.url)),
    'sync-version-package-releases.mjs'
  );
  const commitMessage = version
    ? `chore(www): sync release index for v${version} [skip ci] [skip release]`
    : 'chore(www): sync beta release index [skip ci] [skip release]';

  const worktreeBase = mkdtempSync(
    join(env.RUNNER_TEMP || tmpdir(), 'beta-release-index-')
  );
  const worktreeDir = join(worktreeBase, branch);
  const branchHeadRef = `refs/heads/${branch}`;
  const branchRemoteRef = `refs/remotes/origin/${branch}`;

  try {
    runner.git(
      'fetch',
      '--quiet',
      remote,
      `+${branchHeadRef}:${branchRemoteRef}`
    );
    runner.git(
      'worktree',
      'add',
      '--quiet',
      '--detach',
      worktreeDir,
      branchRemoteRef
    );

    let lastPushError = '';
    for (let attempt = 1; attempt <= SYNC_RELEASE_INDEX_ATTEMPTS; attempt++) {
      if (attempt > 1) {
        runner.git(
          'fetch',
          '--quiet',
          remote,
          `+${branchHeadRef}:${branchRemoteRef}`
        );
        runner.git(
          '-C',
          worktreeDir,
          'reset',
          '--hard',
          '--quiet',
          branchRemoteRef
        );
      }

      const worktreeSyncScript = join(worktreeDir, SYNC_SCRIPT_REL);
      const syncScript = existsSync(worktreeSyncScript)
        ? worktreeSyncScript
        : stagedSyncScript;
      if (!existsSync(syncScript)) {
        console.info('No sync-version-package-releases.mjs found; skipping.');
        return 0;
      }

      const synced = runStreaming(process.execPath, [syncScript, ...syncArgs], {
        cwd: worktreeDir,
        env: syncEnv,
        runner,
      });
      if (synced.status !== 0) return synced.status ?? 1;

      const dirty = runner.git(
        '-C',
        worktreeDir,
        'status',
        '--porcelain',
        '--untracked-files=all',
        '--',
        RELEASE_INDEX_PATH
      );
      if (!dirty) {
        console.info('Beta release index already up to date.');
        return 0;
      }

      runner.git('-C', worktreeDir, 'add', RELEASE_INDEX_PATH);
      runner.git(
        '-C',
        worktreeDir,
        '-c',
        `user.name=${BOT_NAME}`,
        '-c',
        `user.email=${BOT_EMAIL}`,
        'commit',
        '-m',
        commitMessage
      );

      const pushed = runner.sh('git', [
        '-C',
        worktreeDir,
        'push',
        remote,
        `HEAD:${branchHeadRef}`,
      ]);
      if (pushed.status === 0) {
        console.info(
          `Synced ${RELEASE_INDEX_PATH} on ${branch}${version ? ` for v${version}` : ''}.`
        );
        return 0;
      }
      lastPushError = (pushed.stderr || pushed.stdout || '').trim();
    }

    throw new Error(
      `Failed to push ${RELEASE_INDEX_PATH} to ${branch} after ${SYNC_RELEASE_INDEX_ATTEMPTS} attempts: ${lastPushError}`
    );
  } finally {
    runner.sh('git', ['worktree', 'remove', '--force', worktreeDir]);
    rmSync(worktreeBase, { force: true, recursive: true });
  }
}

export function runBetaPublish({
  env = process.env,
  runner = makeRunner(),
} = {}) {
  const branch = env.GITHUB_REF_NAME || RELEASE_BRANCH;
  const channel =
    env.PLATE_RELEASE_CHANNEL ||
    (branch === 'main' ? 'latest' : RELEASE_CHANNEL);
  configureBotGitUser(runner);
  ensureNpmAuth(env);
  const result = runStreaming('pnpm', ['ci:release'], {
    cwd: runner.cwd,
    env: {
      ...env,
      ...(channel === 'latest' ? { NPM_CONFIG_TAG: 'latest' } : {}),
      PLATE_RELEASE_CHANNEL: channel,
    },
    runner,
  });
  const packages = parsePublishedTags(result.stdout ?? '');
  const published = packages.length > 0;
  setOutputs(
    {
      published: published ? 'true' : 'false',
      publishedPackages: JSON.stringify(packages),
    },
    env.GITHUB_OUTPUT
  );
  if (result.status !== 0) return result.status ?? 1;
  return 0;
}
