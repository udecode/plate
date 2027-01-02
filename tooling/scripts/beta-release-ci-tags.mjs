// Beta release tag reconciliation and GitHub pre-release finalization.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  extractChangelogSection,
  remoteUrl,
  resolvePublishTarget,
  resolveReleaseMode,
} from './beta-release-ci-plan.mjs';
import {
  checkNpmPackagePublished,
  checkNpmPublished,
  fetchNext,
  isChannelVersion,
  makeRunner,
  PACKAGE,
  publishedFacts,
  RELEASE_BRANCH,
  RELEASE_CHANNEL,
  REPO,
  tagOf,
  versionAt,
} from './beta-release.mjs';

const BATCH_OBJECT_HEADER = /^[0-9a-f]{40,64} (\S+) (\d+)$/u;

const resolveBetaVersionCommit = (
  runner,
  { branch = RELEASE_BRANCH, repo = REPO, version }
) => {
  const versionBranch = `changeset-release/${branch}`;
  const originRef = `origin/${branch}`;
  const versionAtSafe = (ref) => {
    try {
      return versionAt(runner, ref);
    } catch {
      return null;
    }
  };
  const searchLog = (args) => {
    const result = runner.sh('git', args);
    if (result.status !== 0) return null;
    for (const sha of result.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)) {
      if (
        versionAtSafe(sha) === version &&
        versionAtSafe(`${sha}^`) !== version
      ) {
        return sha;
      }
    }
    return null;
  };

  const introSha =
    searchLog([
      'log',
      '--first-parent',
      '-m',
      '--format=%H',
      '-S',
      version,
      originRef,
      '--',
      `packages/${PACKAGE}/package.json`,
    ]) ??
    searchLog([
      'log',
      '-m',
      '--format=%H',
      '-S',
      version,
      originRef,
      '--',
      `packages/${PACKAGE}/package.json`,
    ]);

  if (!introSha) {
    throw new Error(
      `Could not find commit introducing ${tagOf(version)} on ${originRef}.`
    );
  }

  return {
    introSha,
    releaseMode: resolveReleaseMode(runner, { headSha: introSha, version }),
    targetSha: resolvePublishTarget(runner, {
      headSha: introSha,
      repo,
      version,
      versionBranch,
    }),
  };
};

const readFixedPackagesAt = (runner, ref) => {
  const result = runner.sh('git', ['show', `${ref}:.changeset/config.json`]);
  if (result.status !== 0) return [PACKAGE];
  const config = JSON.parse(result.stdout);
  const fixedGroups = Array.isArray(config.fixed) ? config.fixed : [];
  const packages = fixedGroups
    .flat()
    .filter((name) => typeof name === 'string');
  return packages.length > 0 ? [...new Set(packages)] : [PACKAGE];
};

const readRemoteTags = (runner, tags) => {
  const refArgs = tags.flatMap((tag) => [
    `refs/tags/${tag}`,
    `refs/tags/${tag}^{}`,
  ]);
  const output = runner.git('ls-remote', '--tags', 'origin', ...refArgs);
  const resolved = new Map();
  for (const line of output.split('\n')) {
    if (!line.trim()) continue;
    const [sha, ref] = line.trim().split(/\s+/u);
    if (!sha || !ref?.startsWith('refs/tags/')) continue;
    const peeled = ref.endsWith('^{}');
    const tag = peeled
      ? ref.slice('refs/tags/'.length, -'^{}'.length)
      : ref.slice('refs/tags/'.length);
    if (peeled || !resolved.has(tag)) {
      resolved.set(tag, sha);
    }
  }
  return resolved;
};

const packageFolder = (pkgName) =>
  pkgName.startsWith('@platejs/') ? pkgName.slice('@platejs/'.length) : pkgName;

const readChangelogsBatch = (runner, targetSha, sortedPackages) => {
  const byPkg = new Map();
  if (runner.cwd && sortedPackages.length > 1) {
    const specs = sortedPackages.map(
      (pkg) => `${targetSha}:packages/${packageFolder(pkg)}/CHANGELOG.md`
    );
    const res = spawnSync('git', ['cat-file', '--batch'], {
      cwd: runner.cwd,
      encoding: null,
      input: `${specs.join('\n')}\n`,
      maxBuffer: 16 << 20,
    });
    if (res.status === 0 && Buffer.isBuffer(res.stdout)) {
      const buf = res.stdout;
      let offset = 0;
      for (const pkg of sortedPackages) {
        const nl = buf.indexOf(0x0a, offset);
        if (nl === -1) break;
        const header = buf.subarray(offset, nl).toString('utf-8');
        offset = nl + 1;
        const match = BATCH_OBJECT_HEADER.exec(header);
        if (!match) continue;
        const size = Number(match[2]);
        if (match[1] === 'blob') {
          byPkg.set(pkg, buf.subarray(offset, offset + size).toString('utf-8'));
        }
        offset += size + 1;
      }
      return byPkg;
    }
  }
  for (const pkg of sortedPackages) {
    const changelogRes = runner.sh('git', [
      'show',
      `${targetSha}:packages/${packageFolder(pkg)}/CHANGELOG.md`,
    ]);
    if (changelogRes.status === 0) byPkg.set(pkg, changelogRes.stdout);
  }
  return byPkg;
};

const buildFinalizeReleaseNotes = (
  runner,
  { channel = RELEASE_CHANNEL, packages, releaseMode, targetSha, version }
) => {
  const sortedPackages = [...packages].toSorted((a, b) => a.localeCompare(b));
  const changelogs = readChangelogsBatch(runner, targetSha, sortedPackages);
  const lines = [];
  for (const pkg of sortedPackages) {
    const changelog = changelogs.get(pkg);
    const section = changelog
      ? extractChangelogSection(changelog, version)
      : '';
    lines.push(`## \`${pkg}\``);
    lines.push('');
    lines.push(section || `Published \`${pkg}@${version}\`.`);
    lines.push('');
  }
  const marker = channel === 'beta' ? 'beta-release' : 'plate-release';
  lines.push(`<!-- ${marker}:${releaseMode} -->`);
  return `${lines.join('\n')}\n`;
};

export function finalizeBetaTags({
  branch = undefined,
  channel = undefined,
  dryRun = false,
  env = process.env,
  now = new Date(),
  repo = env.GITHUB_REPOSITORY || REPO,
  runner = makeRunner(),
  version: explicitVersion,
} = {}) {
  const resolvedBranch = branch || env.GITHUB_REF_NAME || RELEASE_BRANCH;
  const resolvedChannel =
    channel ||
    env.PLATE_RELEASE_CHANNEL ||
    (resolvedBranch === 'main' ? 'latest' : RELEASE_CHANNEL);
  fetchNext(runner, resolvedBranch);
  const facts = publishedFacts(runner);
  const version =
    explicitVersion || facts['dist-tags']?.[resolvedChannel] || '';
  if (!isChannelVersion(version, resolvedChannel)) {
    throw new Error(
      `Expected a ${resolvedChannel === 'beta' ? 'beta' : 'stable'} version to finalize, got "${version}".`
    );
  }
  if (explicitVersion && !checkNpmPublished(runner, version).published) {
    throw new Error(
      `${tagOf(version)} is not published on npm; refusing to create release tags.`
    );
  }
  const publishedAt = facts.time?.[version] ?? null;
  const { releaseMode, targetSha } = resolveBetaVersionCommit(runner, {
    branch: resolvedBranch,
    repo,
    version,
  });
  const fixedPackages = readFixedPackagesAt(runner, targetSha);
  const missingNpmPackages = fixedPackages.filter(
    (pkg) => !checkNpmPackagePublished(runner, pkg, version).published
  );
  if (missingNpmPackages.length > 0) {
    throw new Error(
      `Refusing to finalize ${tagOf(version)} tags because npm is missing: ${missingNpmPackages.map((pkg) => `${pkg}@${version}`).join(', ')}.`
    );
  }
  const expectedTags = [
    ...fixedPackages.map((pkg) => `${pkg}@${version}`),
    `v${version}`,
  ];
  const existingTags = readRemoteTags(runner, expectedTags);
  const missingTags = [];
  for (const tag of expectedTags) {
    const existingSha = existingTags.get(tag);
    if (!existingSha) {
      missingTags.push(tag);
      continue;
    }
    if (existingSha !== targetSha) {
      throw new Error(
        `Refusing to overwrite existing tag ${tag} pointing to ${existingSha}, expected ${targetSha}.`
      );
    }
  }

  const token = env.GH_TOKEN || env.GITHUB_TOKEN || '';
  if (missingTags.length > 0 && !dryRun) {
    runner.git(
      'push',
      remoteUrl(repo, token),
      ...missingTags.map((tag) => `${targetSha}:refs/tags/${tag}`)
    );
  }

  const releaseTag = `v${version}`;
  const releaseView = runner.sh('gh', [
    'release',
    'view',
    releaseTag,
    '--repo',
    repo,
  ]);
  const releaseExisted = releaseView.status === 0;
  let releaseCreated = false;
  if (!releaseExisted && !dryRun) {
    const releaseDate = (publishedAt || now.toISOString()).slice(0, 10);
    const title =
      resolvedChannel === 'beta'
        ? `${releaseTag} (${releaseDate})`
        : releaseTag;
    const notes = buildFinalizeReleaseNotes(runner, {
      channel: resolvedChannel,
      packages: fixedPackages,
      releaseMode,
      targetSha,
      version,
    });
    const notesFile = join(
      env.RUNNER_TEMP || tmpdir(),
      `beta-finalize-notes-${version}.md`
    );
    writeFileSync(notesFile, notes);
    const pageFlags =
      resolvedChannel === 'beta'
        ? ['--prerelease', '--latest=false']
        : ['--latest'];
    runner.out('gh', [
      'release',
      'create',
      releaseTag,
      '--repo',
      repo,
      '--title',
      title,
      '--notes-file',
      notesFile,
      '--target',
      targetSha,
      ...pageFlags,
    ]);
    releaseCreated = true;
  }

  return {
    dryRun,
    missingTags,
    pushedTags: dryRun ? [] : missingTags,
    releaseCreated,
    releaseExisted,
    releaseMode,
    targetSha,
    version,
  };
}

export const parseFinalizeArgs = (args) => {
  let version = '';
  const dryRun = args.includes('--dry-run') || args.includes('--dry');
  const versionIndex = args.indexOf('--version');
  if (versionIndex !== -1) {
    version = args[versionIndex + 1] ?? '';
  } else {
    const inline = args.find((arg) => arg.startsWith('--version='));
    if (inline) version = inline.slice('--version='.length);
  }
  return { dryRun, version };
};
