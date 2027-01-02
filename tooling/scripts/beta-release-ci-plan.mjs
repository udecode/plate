// Beta release CI planning, PR body formatting, publish-target resolution,
// and shared streaming/output helpers.
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

import {
  checkNpmPublished,
  GREEN_REF,
  greenTipMarker,
  hasCommitsAhead,
  isPrPinnedToGreen,
  makeRunner,
  missingTagStatus,
  PACKAGE,
  primeReleaseBlobs,
  publishedFacts,
  RELEASE_BRANCH,
  RELEASE_CHANNEL,
  releaseDue,
  REPO,
  syncOriginRefs,
  tagOf,
  unreleasedChangesetsAt,
  VERSION_BRANCH,
  versionAt,
  versionPr,
} from './beta-release.mjs';

const BETA_RELEASE_TRAILER_RE =
  /^(?:Beta-Release|Release-Mode):\s*(auto|manual)\s*$/imu;
const RELEASE_TYPE_HEADING_RE =
  /^###\s+(Major|Minor|Patch) Changes[^\S\r\n]*$/gm;
const NEXT_VERSION_HEADING_RE = /^##\s+/m;
const RELEASE_TYPES = ['major', 'minor', 'patch'];
const RELEASE_TYPE_LABELS = { major: 'Major', minor: 'Minor', patch: 'Patch' };
export const BOT_NAME = 'github-actions[bot]';
export const BOT_EMAIL =
  '41898282+github-actions[bot]@users.noreply.github.com';
const MAX_PR_BODY_LENGTH = 65_536;

export const setOutputs = (outputs, outputFile = process.env.GITHUB_OUTPUT) => {
  if (!outputFile) return;
  const lines = Object.entries(outputs).map(
    ([key, value]) => `${key}=${value ?? ''}`
  );
  appendFileSync(outputFile, `${lines.join('\n')}\n`);
};

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function extractChangelogSection(changelog, version) {
  const versionHeading = new RegExp(
    `^##\\s+${escapeRegExp(version)}(?:\\s|$).*`,
    'm'
  );
  const match = versionHeading.exec(changelog);
  if (!match) return '';
  const bodyStart = match.index + match[0].length;
  const rest = changelog.slice(bodyStart);
  const nextMatch = NEXT_VERSION_HEADING_RE.exec(rest);
  const section =
    nextMatch?.index === undefined ? rest : rest.slice(0, nextMatch.index);
  const matches = [...section.matchAll(RELEASE_TYPE_HEADING_RE)];
  const parts = matches
    .map((heading, index) => {
      const start = heading.index + heading[0].length;
      const end = matches[index + 1]?.index ?? section.length;
      const body = section.slice(start, end).trim();
      if (!body) return null;
      return { body, type: heading[1].toLowerCase() };
    })
    .filter(Boolean)
    .toSorted(
      (a, b) => RELEASE_TYPES.indexOf(a.type) - RELEASE_TYPES.indexOf(b.type)
    );
  return parts
    .map(
      (part) => `### ${RELEASE_TYPE_LABELS[part.type]} Changes\n\n${part.body}`
    )
    .join('\n\n');
}

export function buildVersionPrBody({
  branch = RELEASE_BRANCH,
  changedPackages,
  channel = RELEASE_CHANNEL,
  greenSha,
  version,
}) {
  const sections = changedPackages
    .map((pkg) => {
      const header = `## ${pkg.name}@${pkg.version}`;
      return pkg.content ? `${header}\n\n${pkg.content}` : header;
    })
    .join('\n\n');
  const preamble =
    channel === 'beta'
      ? [
          `This PR was opened by the beta release workflow pinned to Local CI green commit \`${greenSha}\`. Merging this PR publishes \`${tagOf(version)}\` from that green commit so newer commits on \`${branch}\` never sneak in untested.`,
          '',
          '⚠️⚠️⚠️⚠️⚠️⚠️',
          '',
          `\`${branch}\` is currently in **pre mode** so this branch has prereleases rather than normal releases. If you want to exit prereleases, run \`changeset pre exit\` on \`${branch}\`.`,
          '',
          '⚠️⚠️⚠️⚠️⚠️⚠️',
          '',
          greenTipMarker(greenSha),
          '',
          '# Releases',
        ].join('\n')
      : [
          `This PR was opened by the release workflow pinned to Local CI green commit \`${greenSha}\`. Merging this PR publishes \`${tagOf(version)}\` from that green commit so newer commits on \`${branch}\` never sneak in untested.`,
          '',
          greenTipMarker(greenSha),
          '',
          '# Releases',
        ].join('\n');
  const fullBody = `${preamble}\n${sections}\n`;

  if (fullBody.length <= MAX_PR_BODY_LENGTH) return fullBody;

  const packagesSummary = changedPackages
    .map((pkg) => `- \`${pkg.name}@${pkg.version}\``)
    .join('\n');
  const suffix = `\n\n---\n\n> Changelog truncated to fit GitHub's ${MAX_PR_BODY_LENGTH.toLocaleString('en-US')}-character PR body limit. See the \`CHANGELOG.md\` files in this PR diff for the full release notes.\n\n### Packages in this release\n\n${packagesSummary}\n`;
  const prefix = `${preamble}\n`;
  const available = MAX_PR_BODY_LENGTH - prefix.length - suffix.length;

  if (available <= 0) {
    return `${prefix}${suffix}`.slice(0, MAX_PR_BODY_LENGTH);
  }

  let truncated = sections.slice(0, available);
  const lastNewline = truncated.lastIndexOf('\n');

  if (lastNewline > 0) {
    truncated = truncated.slice(0, lastNewline);
  }

  return `${prefix}${truncated}${suffix}`;
}

export const configureBotGitUser = (runner) => {
  runner.git('config', 'user.name', BOT_NAME);
  runner.git('config', 'user.email', BOT_EMAIL);
};

export const remoteUrl = (repo, token) =>
  token ? `https://x-access-token:${token}@github.com/${repo}.git` : 'origin';

export const runStreaming = (command, args, { cwd, env, runner = null }) => {
  if (runner?.stream) {
    return runner.stream(command, args, { cwd, env });
  }
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf-8',
    env,
    maxBuffer: 64 << 20,
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  return result;
};

const parseReleaseModeFromMessage = (message) => {
  const match = BETA_RELEASE_TRAILER_RE.exec(message ?? '');
  return match ? match[1].toLowerCase() : null;
};

export function resolvePublishTarget(
  runner,
  { headSha, repo = REPO, version, versionBranch = VERSION_BRANCH }
) {
  const secondParent = runner.revParseCommit(`${headSha}^2`);
  if (secondParent && versionAt(runner, secondParent) === version) {
    return secondParent;
  }
  const pullsResult = runner.sh('gh', [
    'api',
    `repos/${repo}/commits/${headSha}/pulls`,
  ]);
  if (pullsResult.status === 0) {
    try {
      const pulls = JSON.parse(pullsResult.stdout);
      const releasePr = (Array.isArray(pulls) ? pulls : []).find(
        (pr) => pr?.head?.ref === versionBranch && pr?.head?.sha
      );
      if (releasePr) {
        const ref = `refs/remotes/origin/pr-${releasePr.number}`;
        runner.sh('git', [
          'fetch',
          '--quiet',
          'origin',
          `+refs/pull/${releasePr.number}/head:${ref}`,
        ]);
        const prHead = runner.revParseCommit(releasePr.head.sha);
        if (prHead && versionAt(runner, prHead) === version) {
          return prHead;
        }
      }
    } catch {
      // Fall back to headSha when associated PR metadata is unavailable.
    }
  }
  return headSha;
}

export function resolveReleaseMode(runner, { headSha, version }) {
  const direct = parseReleaseModeFromMessage(
    runner.git('log', '-1', '--format=%B', headSha)
  );
  if (direct) return direct;
  const introducing = runner.sh('git', [
    'log',
    '-n',
    '1',
    '--format=%B',
    '-S',
    `"version": "${version}"`,
    headSha,
    '--',
    `packages/${PACKAGE}/package.json`,
  ]);
  if (introducing.status === 0) {
    const found = parseReleaseModeFromMessage(introducing.stdout);
    if (found) return found;
  }
  return 'manual';
}

export function planBetaRelease({
  env = process.env,
  now = new Date(),
  runner = makeRunner(),
} = {}) {
  const eventName = env.GITHUB_EVENT_NAME || 'push';
  const inputMode = env.INPUT_MODE || '';
  const repo = env.GITHUB_REPOSITORY || REPO;
  const branch = env.GITHUB_REF_NAME || RELEASE_BRANCH;
  const channel =
    env.PLATE_RELEASE_CHANNEL ||
    (branch === 'main' ? 'latest' : RELEASE_CHANNEL);
  const versionBranch = `changeset-release/${branch}`;
  const headSha = env.GITHUB_SHA || runner.git('rev-parse', 'HEAD');
  const nextVersion = versionAt(runner, headSha);
  const npmState = checkNpmPublished(runner, nextVersion);

  if (!npmState.published) {
    if (eventName !== 'push') {
      return {
        action: 'noop',
        auto_merge: 'false',
        published_version: '',
        reason: `${tagOf(nextVersion)} is already on ${branch} and waiting for npm`,
        release_mode: 'manual',
        target_sha: '',
      };
    }
    const targetSha = resolvePublishTarget(runner, {
      headSha,
      repo,
      version: nextVersion,
      versionBranch,
    });
    const releaseMode = resolveReleaseMode(runner, {
      headSha,
      version: nextVersion,
    });
    return {
      action: 'publish',
      auto_merge: 'false',
      published_version: '',
      reason: `publishing ${tagOf(nextVersion)} from ${targetSha.slice(0, 10)} (${releaseMode})`,
      release_mode: releaseMode,
      target_sha: targetSha,
      version: nextVersion,
    };
  }

  const publishedVersion = nextVersion;
  const pr = versionPr(runner, repo, { branch, versionBranch });
  const synced = syncOriginRefs(runner, {
    branch,
    channel,
    includeVersionBranch: Boolean(pr?.headRefOid),
    tagVersion: publishedVersion,
    versionBranch,
  });
  if (!synced.hasTag) {
    let publishedAt = null;
    try {
      const facts = publishedFacts(runner);
      publishedAt = facts.time?.[publishedVersion] ?? null;
    } catch {
      publishedAt = null;
    }
    const missing = missingTagStatus(
      { at: publishedAt, version: publishedVersion },
      now
    );
    const reason = missing.stuck
      ? `${missing.why}; auto-finalizing tags`
      : `${tagOf(publishedVersion)} is published on npm${missing.ageMinutes === null ? '' : ` (${missing.ageMinutes}m ago)`} without a git tag; auto-finalizing tags`;
    return {
      action: 'finalize-tags',
      auto_merge: 'false',
      published_version: publishedVersion,
      reason,
      release_mode: 'manual',
      stuck: missing.stuck ? 'true' : 'false',
      target_sha: '',
    };
  }

  const { green, nextSha } = synced;
  if (synced.missingProGreen) {
    return {
      action: 'noop',
      auto_merge: 'false',
      published_version: publishedVersion,
      reason: 'Local CI has not recorded a green pro/template commit yet',
      release_mode: 'manual',
      target_sha: '',
    };
  }
  if (synced.proGreenDiverged) {
    return {
      action: 'noop',
      auto_merge: 'false',
      published_version: publishedVersion,
      reason:
        'Local CI packages and pro green commits diverged; waiting for aligned green run',
      release_mode: 'manual',
      target_sha: '',
    };
  }
  if (!green) {
    return {
      action: 'noop',
      auto_merge: 'false',
      published_version: publishedVersion,
      reason: `${GREEN_REF} does not exist on origin yet`,
      release_mode: 'manual',
      target_sha: '',
    };
  }
  if (green !== nextSha && runner.contains(green, nextSha) !== 0) {
    return {
      action: 'noop',
      auto_merge: 'false',
      published_version: publishedVersion,
      reason: `green commit ${green.slice(0, 10)} is not an ancestor of ${branch}`,
      release_mode: 'manual',
      target_sha: '',
    };
  }
  primeReleaseBlobs(runner, {
    preJsonRefs: synced.tagSha ? [green, synced.tagSha] : [],
    versionRefs: green === headSha ? [] : [green],
  });
  const greenVersion =
    green === headSha ? nextVersion : versionAt(runner, green);
  if (greenVersion !== publishedVersion) {
    return {
      action: 'noop',
      auto_merge: 'false',
      published_version: publishedVersion,
      reason: `green commit ${green.slice(0, 10)} is at ${tagOf(greenVersion)}, not ${tagOf(publishedVersion)}`,
      release_mode: 'manual',
      target_sha: '',
    };
  }

  const requestedMode =
    eventName === 'schedule'
      ? 'auto'
      : eventName === 'workflow_dispatch'
        ? inputMode || 'sync'
        : 'sync';
  const prPinned = isPrPinnedToGreen(runner, pr, green, {
    hasVersionBranch: synced.hasVersionBranch,
    versionBranch,
  });
  const changesets = unreleasedChangesetsAt(runner, green, publishedVersion, {
    tagSha: synced.tagSha,
  });
  let cachedCommitsAhead;
  const commitsAhead = () =>
    (cachedCommitsAhead ??=
      changesets.length > 0 ||
      hasCommitsAhead(runner, green, publishedVersion));

  if (requestedMode === 'auto') {
    const decision = releaseDue({
      branch,
      changesets,
      channel,
      nextVersion,
      now,
      pr,
      prPinnedToGreen: prPinned,
      repo,
      runner,
      synced,
    });
    if (decision.due) {
      return {
        action: 'version',
        allow_synthetic: 'false',
        auto_merge: 'true',
        published_version: publishedVersion,
        reason: decision.why,
        release_mode: 'auto',
        target_sha: green,
      };
    }
    if (changesets.length > 0 && !prPinned) {
      return {
        action: 'version',
        allow_synthetic: 'false',
        auto_merge: 'false',
        published_version: publishedVersion,
        reason: `not due (${decision.why}); syncing version PR to green tip ${green.slice(0, 10)}`,
        release_mode: 'manual',
        target_sha: green,
      };
    }
    return {
      action: 'noop',
      auto_merge: 'false',
      published_version: publishedVersion,
      reason: decision.why,
      release_mode: 'manual',
      target_sha: '',
    };
  }

  if (requestedMode === 'manual') {
    if (changesets.length === 0 && !commitsAhead()) {
      return {
        action: 'noop',
        auto_merge: 'false',
        published_version: publishedVersion,
        reason: `green tip ${green.slice(0, 10)} has no commits ahead of ${tagOf(publishedVersion)}`,
        release_mode: 'manual',
        target_sha: '',
      };
    }
    return {
      action: 'version',
      allow_synthetic: 'true',
      auto_merge: 'true',
      published_version: publishedVersion,
      reason: `manual ${channel === 'beta' ? 'beta' : 'stable'} release from green tip ${green.slice(0, 10)}`,
      release_mode: 'manual',
      target_sha: green,
    };
  }

  if (prPinned) {
    return {
      action: 'noop',
      auto_merge: 'false',
      published_version: publishedVersion,
      reason: `version PR is already pinned to green tip ${green.slice(0, 10)}`,
      release_mode: 'manual',
      target_sha: '',
    };
  }
  if (changesets.length === 0 && !commitsAhead()) {
    return {
      action: 'noop',
      auto_merge: 'false',
      published_version: publishedVersion,
      reason: `green tip ${green.slice(0, 10)} has no commits ahead of ${tagOf(publishedVersion)}`,
      release_mode: 'manual',
      target_sha: '',
    };
  }
  return {
    action: 'version',
    allow_synthetic: 'true',
    auto_merge: 'false',
    published_version: publishedVersion,
    reason: `syncing version PR to green tip ${green.slice(0, 10)}`,
    release_mode: 'manual',
    target_sha: green,
  };
}
