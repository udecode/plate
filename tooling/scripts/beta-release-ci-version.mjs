// Beta release version-PR creation/update and npm publish commands.
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import {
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
  REPO,
  tagOf,
  unreleasedChangesetsAt,
  VERSION_BRANCH,
  versionAt,
  versionPr,
} from './beta-release.mjs';

const NEW_TAG_RE = /New tag:\s+(@[^/]+\/[^@]+|[^/]+)@([^\s]+)/u;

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
    const syntheticPath = join(
      runner.cwd,
      '.changeset',
      `beta-${targetSha.slice(0, 10)}.md`
    );
    writeFileSync(
      syntheticPath,
      `---\n'${PACKAGE}': patch\n---\n\nShip [every change on \`next\` since \`${publishedVersion}\`](https://github.com/${repo}/compare/${tagOf(publishedVersion)}...${targetSha}).\n`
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

  runner.git('checkout', '-B', VERSION_BRANCH);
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

  configureBotGitUser(runner);
  runner.git('add', '-A');
  runner.git(
    'commit',
    '-m',
    '[Release] Version packages (beta)',
    '-m',
    `Green-Tip: ${targetSha}`
  );
  runner.git(
    'push',
    '--force',
    remoteUrl(repo, token),
    `HEAD:${VERSION_BRANCH}`
  );

  const prTitle = '[Release] Version packages (beta)';
  const prBody = buildVersionPrBody({
    changedPackages: changedPackages.filter((pkg) => !pkg.private),
    greenSha: targetSha,
    version: nextVersion,
  });
  const bodyFile = join(env.RUNNER_TEMP || '/tmp', 'beta-version-pr-body.md');
  writeFileSync(bodyFile, prBody);

  const existingPr = versionPr(runner, repo);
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
        'base=next',
        '-f',
        `head=${VERSION_BRANCH}`,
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

  const syncScript = join(
    runner.cwd,
    'tooling/scripts/sync-version-package-releases.mjs'
  );
  if (existsSync(syncScript)) {
    const synced = runStreaming(
      process.execPath,
      [syncScript, '--pr', prNumber, '--from', 'v49'],
      { cwd: runner.cwd, env, runner }
    );
    if (synced.status !== 0) return synced.status ?? 1;
    const releaseIndex = 'apps/www/src/generated/release-index.json';
    const dirty = runner.git(
      'status',
      '--porcelain',
      '--untracked-files=all',
      '--',
      releaseIndex
    );
    if (dirty) {
      runner.git('add', releaseIndex);
      runner.git('commit', '--amend', '--no-edit');
      runner.git(
        'push',
        '--force',
        remoteUrl(repo, token),
        `HEAD:${VERSION_BRANCH}`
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

export function runBetaPublish({
  env = process.env,
  runner = makeRunner(),
} = {}) {
  configureBotGitUser(runner);
  ensureNpmAuth(env);
  const result = runStreaming('pnpm', ['ci:release'], {
    cwd: runner.cwd,
    env: { ...env, PLATE_RELEASE_CHANNEL: 'beta' },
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
