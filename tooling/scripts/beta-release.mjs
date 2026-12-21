#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { appendLocalCiEvent, readLocalCiEvents } from './local-ci-events.mjs';
import { GREEN_LANE_REFS, LEGACY_GREEN_REF } from './local-ci-lanes.mjs';

const USAGE = `Usage: node tooling/scripts/beta-release.mjs <command>
  due              print whether a beta is due and why, as JSON
  trigger [--manual | --auto | --sync | --sync-tags] [--dry]
                   dispatch release.yml for origin's refs/pstack/local-ci-green-packages
                   (--manual by default; --sync-tags repairs dist-tags, git tags,
                   and missing GitHub pre-release without requiring green ref)
  wake             trigger the hands-free beta workflow when green changesets
                   clear the cooldown, or sync the version PR to a newer green tip`;

export const REPO = 'udecode/plate';
export const PACKAGE = 'platejs';
export const VERSION_BRANCH = 'changeset-release/next';
export const GREEN_REF = GREEN_LANE_REFS.packages;
export { LEGACY_GREEN_REF };
export const BETA = /^\d+\.\d+\.\d+-beta\.\d+$/u;
const AUTO_RELEASE_COOLDOWN_MS = 60 * 60_000;
const PUBLISH_TAG_GRACE_MS = 30 * 60_000;
const BETA_RELEASE_AUTO_RE = /<!--\s*beta-release:auto\s*-->/u;
const BETA_RELEASE_MANUAL_RE = /<!--\s*beta-release:manual\s*-->/u;
const GREEN_TIP_MARKER_RE = /<!--\s*beta-green-tip:([0-9a-f]{40})\s*-->/u;

const WAKE_GAP_MS = 30 * 60_000;
const SYNC_GAP_MS = 30 * 60_000;

const resolveRoot = () =>
  spawnSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf-8',
  }).stdout.trim() || process.cwd();

export function makeRunner(cwd = resolveRoot()) {
  const sh = (command, args) =>
    spawnSync(command, args, {
      cwd,
      encoding: 'utf-8',
      env:
        command === 'npm'
          ? {
              ...process.env,
              NO_UPDATE_NOTIFIER: '1',
              npm_config_fund: 'false',
              npm_config_loglevel: 'error',
              npm_config_prefer_online: 'true',
            }
          : process.env,
      maxBuffer: 64 << 20,
    });
  const out = (command, args) => {
    const result = sh(command, args);
    if (result.status !== 0) {
      throw new Error(
        `${command} ${args.join(' ')}: ${(result.stderr || result.stdout).trim().split('\n')[0]}`
      );
    }
    return result.stdout.trim();
  };
  const git = (...args) => out('git', args);
  const contains = (commit, ref) =>
    sh('git', ['merge-base', '--is-ancestor', commit, ref]).status;
  const revParseCommit = (ref) => {
    if (!ref) return null;
    const result = sh('git', [
      'rev-parse',
      '--verify',
      '--quiet',
      `${ref}^{commit}`,
    ]);
    return result.status === 0 ? result.stdout.trim() : null;
  };
  return { contains, cwd, git, out, revParseCommit, sh };
}

export const tagOf = (version) => `${PACKAGE}@${version}`;
export const tagRef = (version) => `refs/tags/${tagOf(version)}`;
export const greenTipMarker = (sha) => `<!-- beta-green-tip:${sha} -->`;

export const fetchTag = (runner, version) =>
  runner.sh('git', [
    'fetch',
    '--quiet',
    'origin',
    `+${tagRef(version)}:${tagRef(version)}`,
  ]).status === 0;

export const fetchNext = (runner) => {
  runner.git('fetch', '--quiet', 'origin', 'next');
  return runner.git('rev-parse', 'origin/next');
};

export const fetchGreenRef = (runner) => {
  for (const ref of [GREEN_REF, LEGACY_GREEN_REF]) {
    const fetched = runner.sh('git', [
      'fetch',
      '--quiet',
      'origin',
      `+${ref}:${ref}`,
    ]);
    if (fetched.status !== 0) continue;
    const sha = runner.revParseCommit(ref);
    if (sha) return sha;
  }
  return null;
};

export const versionAt = (runner, ref) =>
  JSON.parse(runner.git('show', `${ref}:packages/${PACKAGE}/package.json`))
    .version;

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

export const published = (runner) => {
  const facts = publishedFacts(runner);
  const version = facts['dist-tags'].beta;
  return { version, at: facts.time?.[version] };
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

export const versionPr = (runner, repo = REPO) => {
  const [owner] = repo.split('/');
  const pulls = JSON.parse(
    runner.out('gh', [
      'api',
      `repos/${repo}/pulls?state=open&base=next&head=${encodeURIComponent(`${owner}:${VERSION_BRANCH}`)}`,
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

const findLatestBetaRelease = (releases) => {
  const betas = (Array.isArray(releases) ? releases : [])
    .filter((release) => {
      if (!release || release.draft || !release.prerelease) return false;
      const version = String(release.tag_name ?? '').replace(/^v/u, '');
      return BETA.test(version);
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
  return betas[0] ?? null;
};

const latestBetaRelease = (runner, repo = REPO) => {
  const releases = JSON.parse(
    runner.out('gh', ['api', `repos/${repo}/releases?per_page=100`])
  );
  return findLatestBetaRelease(releases);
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

const resolveGreenTip = (runner) => fetchGreenRef(runner);

const consumedChangesetsAt = (runner, ref) => {
  const result = runner.sh('git', ['show', `${ref}:.changeset/pre.json`]);
  if (result.status !== 0) return new Set();
  const pre = JSON.parse(result.stdout);
  return new Set(Array.isArray(pre?.changesets) ? pre.changesets : []);
};

export const unreleasedChangesetsAt = (runner, green, publishedVersion) => {
  if (runner.contains(green, tagRef(publishedVersion)) === 0) return [];
  const list = runner.sh('git', [
    'ls-tree',
    '--name-only',
    `${green}:.changeset`,
  ]);
  if (list.status !== 0) return [];
  const consumed = new Set([
    ...consumedChangesetsAt(runner, green),
    ...consumedChangesetsAt(runner, tagRef(publishedVersion)),
  ]);
  return list.stdout
    .split('\n')
    .map((name) => name.trim())
    .filter(
      (name) =>
        name.endsWith('.md') &&
        name !== 'README.md' &&
        !consumed.has(name.slice(0, -'.md'.length))
    )
    .toSorted();
};

export const hasCommitsAhead = (runner, ref, publishedVersion) => {
  const result = runner.sh('git', [
    'rev-list',
    '--count',
    `${tagRef(publishedVersion)}..${ref}`,
  ]);
  return result.status === 0 && Number(result.stdout.trim()) > 0;
};

export const isPrPinnedToGreen = (runner, pr, green) => {
  if (!pr?.headRefOid || !green) return false;
  const marker = GREEN_TIP_MARKER_RE.exec(pr.body ?? '');
  if (marker && marker[1] !== green) return false;
  runner.sh('git', ['fetch', '--quiet', 'origin', VERSION_BRANCH]);
  if (!runner.revParseCommit(pr.headRefOid)) return false;
  const parent = runner.revParseCommit(`${pr.headRefOid}^`);
  const secondParent = runner.revParseCommit(`${pr.headRefOid}^2`);
  return parent === green && secondParent === null;
};

export function releaseDue({
  now = new Date(),
  repo = REPO,
  runner = makeRunner(),
} = {}) {
  fetchNext(runner);
  const beta = published(runner);
  const pr = versionPr(runner, repo);
  const green = resolveGreenTip(runner);
  const lastRelease = resolveLastRelease(latestBetaRelease(runner, repo), beta);
  const prSummary = pr
    ? { headRefOid: pr.headRefOid, number: pr.number, url: pr.url }
    : null;
  const facts = {
    changesets: [],
    green,
    lastRelease,
    pr: prSummary,
    prPinnedToGreen: false,
    published: beta,
    stuck: false,
  };
  if (!fetchTag(runner, beta.version)) {
    const missing = missingTagStatus(beta, now);
    return {
      ...facts,
      due: false,
      stuck: missing.stuck,
      why: missing.why,
    };
  }
  const nextVersion = versionAt(runner, 'origin/next');
  if (nextVersion !== beta.version && !onNpm(runner, nextVersion)) {
    return {
      ...facts,
      due: false,
      why: `${tagOf(nextVersion)} is already on next and waiting for npm`,
    };
  }
  if (!green) {
    return {
      ...facts,
      due: false,
      why: 'Local CI has not recorded a green commit yet',
    };
  }
  if (runner.contains(green, 'origin/next') !== 0) {
    return {
      ...facts,
      due: false,
      why: `Local CI green commit ${green.slice(0, 10)} is not on next`,
    };
  }
  const greenVersion = versionAt(runner, green);
  if (greenVersion !== beta.version) {
    return {
      ...facts,
      due: false,
      why: `Local CI green commit ${green.slice(0, 10)} is at ${tagOf(greenVersion)}, not ${tagOf(beta.version)}`,
    };
  }
  const changesets = unreleasedChangesetsAt(runner, green, beta.version);
  const prPinnedToGreen = isPrPinnedToGreen(runner, pr, green);
  const detailed = { ...facts, changesets, prPinnedToGreen };
  if (changesets.length === 0) {
    return {
      ...detailed,
      due: false,
      why: `green tip ${green.slice(0, 10)} has no unreleased changesets ahead of ${tagOf(beta.version)}`,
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
      why: `last beta ${tagOf(lastRelease.version)} (${lastRelease.mode}) went out at ${lastRelease.at}, within ${cooldownMinutes}m cooldown`,
    };
  }
  return {
    ...detailed,
    due: true,
    reason: 'changesets',
    why: lastRelease
      ? `last beta ${tagOf(lastRelease.version)} (${lastRelease.mode}) went out at ${lastRelease.at}, and green tip ${green.slice(0, 10)} has ${changesets.length} unreleased changeset(s)`
      : `no prior beta recorded yet, and green tip ${green.slice(0, 10)} has ${changesets.length} unreleased changeset(s)`,
  };
}

const commonDir = (runner) =>
  runner.git('rev-parse', '--path-format=absolute', '--git-common-dir');

const usage = (message, error = console.error) => {
  error(`${message}\n${USAGE}`);
  return 2;
};

const dispatchReleaseWorkflow = (runner, mode) =>
  runner.out('gh', [
    'workflow',
    'run',
    'release.yml',
    '--repo',
    REPO,
    '--ref',
    'next',
    '-f',
    `mode=${mode}`,
  ]);

// Triggers the hands-free beta workflow when green changesets clear the
// cooldown (at most once per WAKE_GAP_MS), or keeps the open version PR
// synced to a newer green tip with pending changesets.
const wake = ({
  error = console.error,
  log = console.info,
  runner = makeRunner(),
} = {}) => {
  const common = commonDir(runner);
  const events = readLocalCiEvents(common);
  const decision = releaseDue({ runner });
  if (decision.stuck) {
    error(`Stuck beta release: ${decision.why}.`);
    return 1;
  }
  if (decision.due) {
    const since = Date.now() - WAKE_GAP_MS;
    if (
      events.some(
        (event) => event.kind === 'release' && Date.parse(event.at) > since
      )
    ) {
      log(
        `A release event came in the last ${Math.round(WAKE_GAP_MS / 60_000)} minutes.`
      );
      return 0;
    }
    dispatchReleaseWorkflow(runner, 'auto');
    appendLocalCiEvent(common, {
      kind: 'release',
      mode: 'auto',
      reason: decision.reason,
      tip: decision.green,
      wake: false,
      why: decision.why,
    });
    log(
      `Triggered beta auto-release for green tip ${decision.green.slice(0, 10)}: ${decision.why}.`
    );
    return 0;
  }
  if (
    decision.green &&
    decision.changesets.length > 0 &&
    !decision.prPinnedToGreen
  ) {
    const syncSince = Date.now() - SYNC_GAP_MS;
    const syncedRecently = events.some(
      (event) =>
        event.kind === 'release-sync' &&
        event.tip === decision.green &&
        Date.parse(event.at) > syncSince
    );
    if (!syncedRecently) {
      dispatchReleaseWorkflow(runner, 'sync');
      appendLocalCiEvent(common, {
        kind: 'release-sync',
        tip: decision.green,
        wake: false,
      });
      log(
        `No beta is due: ${decision.why}. Synced version PR to green tip ${decision.green.slice(0, 10)}.`
      );
      return 0;
    }
  }
  log(`No beta is due: ${decision.why}.`);
  return 0;
};

const due = ({ log = console.info, runner = makeRunner() } = {}) => {
  const result = releaseDue({ runner });
  log(JSON.stringify(result, null, 2));
  return 0;
};

const trigger = (
  args,
  { error = console.error, log = console.info, runner = makeRunner() } = {}
) => {
  const dry = args.includes('--dry');
  const auto = args.includes('--auto');
  const sync = args.includes('--sync');
  const syncTags = args.includes('--sync-tags');
  const explicitManual = args.includes('--manual');
  if (
    Number(auto) + Number(sync) + Number(syncTags) + Number(explicitManual) >
    1
  ) {
    return usage(
      'pass at most one of --manual, --auto, --sync, or --sync-tags',
      error
    );
  }
  const mode = auto
    ? 'auto'
    : sync
      ? 'sync'
      : syncTags
        ? 'sync-tags'
        : 'manual';
  if (syncTags) {
    if (dry) {
      log('Would dispatch release.yml mode=sync-tags.');
      return 0;
    }
    dispatchReleaseWorkflow(runner, 'sync-tags');
    log('Dispatched release.yml mode=sync-tags.');
    return 0;
  }
  fetchNext(runner);
  const green = fetchGreenRef(runner);
  if (!green || runner.contains(green, 'origin/next') !== 0) {
    error(`origin has no ${GREEN_REF} commit on next to release.`);
    return 1;
  }
  if (dry) {
    log(
      `Would dispatch release.yml mode=${mode} for green tip ${green.slice(0, 10)}.`
    );
    return 0;
  }
  dispatchReleaseWorkflow(runner, mode);
  log(
    `Dispatched release.yml mode=${mode} for green tip ${green.slice(0, 10)}.`
  );
  return 0;
};

export function runBetaRelease(
  argv,
  {
    error: writeError = console.error,
    log = console.info,
    runner = makeRunner(),
  } = {}
) {
  const [command, ...rest] = argv;
  try {
    if (command === 'due') return due({ log, runner });
    if (command === 'wake') return wake({ error: writeError, log, runner });
    if (command === 'trigger') {
      return trigger(rest, { error: writeError, log, runner });
    }
    return usage(
      command ? `unknown command ${command}` : 'name a command',
      writeError
    );
  } catch (error) {
    writeError(`beta-release ${command}: ${error.message}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = runBetaRelease(process.argv.slice(2));
}
