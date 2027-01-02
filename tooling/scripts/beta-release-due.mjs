import {
  isPrPinnedToGreen,
  majorChangesetsAt,
  primeReleaseBlobs,
  unreleasedChangesetsAt,
  versionAt,
} from './beta-release-blobs.mjs';
import {
  isChannelVersion,
  makeRunner,
  PACKAGE,
  RELEASE_BRANCH,
  RELEASE_CHANNEL,
  REPO,
  syncOriginRefs,
  tagOf,
} from './beta-release-git.mjs';

const AUTO_RELEASE_COOLDOWN_MS = 60 * 60_000;
const PUBLISH_TAG_GRACE_MS = 30 * 60_000;
const BETA_RELEASE_AUTO_RE = /<!--\s*(?:beta|plate)-release:auto\s*-->/u;
const BETA_RELEASE_MANUAL_RE = /<!--\s*(?:beta|plate)-release:manual\s*-->/u;

const onNpm = (runner, version) =>
  runner.sh('npm', ['view', tagOf(version), 'version']).stdout.trim() ===
  version;

export const checkNpmPackagePublished = (runner, pkgName, version) => {
  const spec = `${pkgName}@${version}`;
  const result = runner.sh('npm', ['view', spec, 'version', '--json']);
  if (result.status === 0) return { published: true };
  let errorCode = '';
  try {
    errorCode = JSON.parse(result.stdout || result.stderr)?.error?.code ?? '';
  } catch {
    errorCode = '';
  }
  if (errorCode === 'E404') return { published: false };
  throw new Error(
    `npm could not say whether ${spec} is published: ${(result.stderr || result.stdout).trim().split('\n')[0]}`
  );
};

export const checkNpmPublished = (runner, version) =>
  checkNpmPackagePublished(runner, PACKAGE, version);

export const publishedFacts = (runner) =>
  JSON.parse(
    runner.out('npm', ['view', PACKAGE, 'dist-tags', 'time', '--json'])
  );

export const published = (runner, channel = RELEASE_CHANNEL) => {
  const facts = publishedFacts(runner);
  const version = facts['dist-tags'][channel];
  return { at: facts.time?.[version], version };
};

export const missingTagStatus = (beta, now = new Date()) => {
  const version = beta?.version ?? '';
  const publishedAt = beta?.at ?? null;
  const publishedAtMs = publishedAt ? Date.parse(publishedAt) : Number.NaN;
  const ageMs = Number.isFinite(publishedAtMs)
    ? Math.max(0, now.getTime() - publishedAtMs)
    : Number.NaN;
  const ageMinutes = Number.isFinite(ageMs) ? Math.round(ageMs / 60_000) : null;
  const stuck = Number.isFinite(ageMs) && ageMs > PUBLISH_TAG_GRACE_MS;

  if (stuck) {
    return {
      ageMinutes,
      stuck: true,
      why: `${tagOf(version)} was published ${ageMinutes}m ago (${publishedAt}) and still has no git tag; release is stuck (reconcile via release.yml mode=sync-tags or finalize-beta-tag)`,
    };
  }

  return {
    ageMinutes,
    stuck: false,
    why:
      ageMinutes === null
        ? `${tagOf(version)} has no tag yet, so its release is still running`
        : `${tagOf(version)} was published ${ageMinutes}m ago and has no tag yet, so its release is still running`,
  };
};

export const versionPr = (
  runner,
  repo = REPO,
  {
    branch = RELEASE_BRANCH,
    versionBranch = `changeset-release/${branch}`,
  } = {}
) => {
  const [owner] = repo.split('/');
  const pulls = JSON.parse(
    runner.out('gh', [
      'api',
      `repos/${repo}/pulls?state=open&base=${branch}&head=${encodeURIComponent(`${owner}:${versionBranch}`)}`,
    ])
  );
  const pr = Array.isArray(pulls) ? pulls[0] : null;
  if (!pr) return null;
  return {
    body: pr.body ?? '',
    headRefOid: pr.head?.sha ?? '',
    number: pr.number,
    url: pr.html_url ?? '',
  };
};

const findLatestBetaRelease = (releases, channel = RELEASE_CHANNEL) => {
  const isBeta = channel === 'beta';
  const matched = (Array.isArray(releases) ? releases : [])
    .filter((release) => {
      if (!release || release.draft) return false;
      if (isBeta ? !release.prerelease : release.prerelease) return false;
      const version = String(release.tag_name ?? '').replace(/^v/u, '');
      return isChannelVersion(version, channel);
    })
    .map((release) => {
      const body = release.body ?? '';
      const mode = BETA_RELEASE_AUTO_RE.test(body)
        ? 'auto'
        : BETA_RELEASE_MANUAL_RE.test(body)
          ? 'manual'
          : 'unknown';
      return {
        at: release.published_at || release.created_at || null,
        mode,
        version: String(release.tag_name).replace(/^v/u, ''),
      };
    })
    .filter((release) => Number.isFinite(Date.parse(release.at ?? '')))
    .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return matched[0] ?? null;
};

const latestBetaRelease = (runner, repo = REPO, channel = RELEASE_CHANNEL) => {
  const releases = JSON.parse(
    runner.out('gh', ['api', `repos/${repo}/releases?per_page=100`])
  );
  return findLatestBetaRelease(releases, channel);
};

const resolveLastRelease = (ghRelease, npmBeta) => {
  const ghAt = ghRelease ? Date.parse(ghRelease.at ?? '') : Number.NaN;
  const npmAt = npmBeta ? Date.parse(npmBeta.at ?? '') : Number.NaN;
  if (Number.isFinite(ghAt) && Number.isFinite(npmAt)) {
    return npmAt > ghAt
      ? { at: npmBeta.at, mode: 'npm', version: npmBeta.version }
      : ghRelease;
  }
  if (Number.isFinite(ghAt)) return ghRelease;
  if (Number.isFinite(npmAt)) {
    return { at: npmBeta.at, mode: 'npm', version: npmBeta.version };
  }
  return null;
};

export function releaseDue({
  beta: preBeta = null,
  branch = RELEASE_BRANCH,
  changesets: preChangesets = null,
  channel = RELEASE_CHANNEL,
  nextVersion: preNextVersion = null,
  now = new Date(),
  pr: prePr = undefined,
  prPinnedToGreen: prePrPinnedToGreen = undefined,
  repo = REPO,
  runner = makeRunner(),
  synced: preSynced = null,
} = {}) {
  const versionBranch = `changeset-release/${branch}`;
  const label = channel === 'beta' ? 'beta' : 'stable release';
  const beta = preBeta ?? published(runner, channel);
  const pr =
    prePr !== undefined
      ? prePr
      : versionPr(runner, repo, { branch, versionBranch });
  const synced =
    preSynced && preSynced.tagVersion === beta.version
      ? preSynced
      : syncOriginRefs(runner, {
          branch,
          channel,
          includeVersionBranch: Boolean(pr?.headRefOid),
          tagVersion: beta.version,
          versionBranch,
        });
  const { green, hasTag, nextSha } = synced;
  const lastRelease = resolveLastRelease(
    latestBetaRelease(runner, repo, channel),
    beta
  );
  const prSummary = pr
    ? { headRefOid: pr.headRefOid, number: pr.number, url: pr.url }
    : null;
  const facts = {
    changesets: [],
    green,
    lastRelease,
    majorChangesets: [],
    pr: prSummary,
    prPinnedToGreen: false,
    published: beta,
    stuck: false,
  };
  if (!hasTag) {
    const missing = missingTagStatus(beta, now);
    return {
      ...facts,
      due: false,
      stuck: missing.stuck,
      why: missing.why,
    };
  }
  primeReleaseBlobs(runner, {
    preJsonRefs: green && synced.tagSha ? [green, synced.tagSha] : [],
    versionRefs: [
      ...(preNextVersion ? [] : [nextSha]),
      ...(green && green !== nextSha ? [green] : []),
    ],
  });
  const nextVersion = preNextVersion ?? versionAt(runner, nextSha);
  if (nextVersion !== beta.version && !onNpm(runner, nextVersion)) {
    return {
      ...facts,
      due: false,
      why: `${tagOf(nextVersion)} is already on ${branch} and waiting for npm`,
    };
  }
  if (synced.missingProGreen) {
    return {
      ...facts,
      due: false,
      why: 'Local CI has not recorded a green pro/template commit yet',
    };
  }
  if (synced.proGreenDiverged) {
    return {
      ...facts,
      due: false,
      why: 'Local CI packages and pro green commits diverged; waiting for aligned green run',
    };
  }
  if (!green) {
    return {
      ...facts,
      due: false,
      why: 'Local CI has not recorded a green commit yet',
    };
  }
  if (green !== nextSha && runner.contains(green, nextSha) !== 0) {
    return {
      ...facts,
      due: false,
      why: `Local CI green commit ${green.slice(0, 10)} is not on ${branch}`,
    };
  }
  const greenVersion =
    green === nextSha ? nextVersion : versionAt(runner, green);
  if (greenVersion !== beta.version) {
    return {
      ...facts,
      due: false,
      why: `Local CI green commit ${green.slice(0, 10)} is at ${tagOf(greenVersion)}, not ${tagOf(beta.version)}`,
    };
  }
  const changesets =
    preChangesets ??
    unreleasedChangesetsAt(runner, green, beta.version, {
      tagSha: synced.tagSha,
    });
  const prPinnedToGreen =
    prePrPinnedToGreen !== undefined
      ? prePrPinnedToGreen
      : isPrPinnedToGreen(runner, pr, green, {
          hasVersionBranch: synced.hasVersionBranch,
          versionBranch,
        });
  const majorChangesets =
    channel === 'latest' ? majorChangesetsAt(runner, green, changesets) : [];
  const detailed = { ...facts, changesets, majorChangesets, prPinnedToGreen };
  if (changesets.length === 0) {
    return {
      ...detailed,
      due: false,
      why: `green tip ${green.slice(0, 10)} has no unreleased changesets ahead of ${tagOf(beta.version)}`,
    };
  }
  if (majorChangesets.length > 0) {
    return {
      ...detailed,
      due: false,
      why: `green tip ${green.slice(0, 10)} contains major changeset(s) (${majorChangesets.join(', ')}); auto-release skips major bumps (release manually)`,
    };
  }
  const cooldownMinutes = Math.round(AUTO_RELEASE_COOLDOWN_MS / 60_000);
  if (
    lastRelease &&
    now.getTime() - Date.parse(lastRelease.at) <= AUTO_RELEASE_COOLDOWN_MS
  ) {
    return {
      ...detailed,
      due: false,
      why: `last ${label} ${tagOf(lastRelease.version)} (${lastRelease.mode}) went out at ${lastRelease.at}, within ${cooldownMinutes}m cooldown`,
    };
  }
  return {
    ...detailed,
    due: true,
    reason: 'changesets',
    why: lastRelease
      ? `last ${label} ${tagOf(lastRelease.version)} (${lastRelease.mode}) went out at ${lastRelease.at}, and green tip ${green.slice(0, 10)} has ${changesets.length} unreleased changeset(s)`
      : `no prior ${label} recorded yet, and green tip ${green.slice(0, 10)} has ${changesets.length} unreleased changeset(s)`,
  };
}
