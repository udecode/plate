#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { appendLocalCiEvent, readLocalCiEvents } from './local-ci-events.mjs';
import { GREEN_LANE_REFS, LEGACY_GREEN_REF } from './local-ci-lanes.mjs';
import { readRefFs, resolveGitCommonDirFs } from './private-files.mjs';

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

const containsTrueCache = new Set();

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
  const contains = (commit, ref) => {
    if (commit && ref && commit === ref) return 0;
    let target = ref;
    if (typeof ref === 'string' && !VERSION_AT_SHA_RE.test(ref)) {
      const fast = readRefFs(cwd, ref);
      if (fast.ok && fast.sha) target = fast.sha;
    }
    if (commit && target && commit === target) return 0;
    const cacheable =
      VERSION_AT_SHA_RE.test(commit ?? '') &&
      VERSION_AT_SHA_RE.test(target ?? '');
    const key = cacheable ? `${cwd}\0${commit}\0${target}` : '';
    if (cacheable && containsTrueCache.has(key)) return 0;
    const { status } = sh('git', [
      'merge-base',
      '--is-ancestor',
      commit,
      target,
    ]);
    if (status === 0 && cacheable) {
      if (containsTrueCache.size >= 2000) containsTrueCache.clear();
      containsTrueCache.add(key);
    }
    return status;
  };
  const revParseCommit = (ref) => {
    if (!ref) return null;
    if (typeof ref === 'string' && !ref.includes('^') && !ref.includes('~')) {
      const fast = readRefFs(cwd, ref);
      if (fast.ok) return fast.sha || null;
    }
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

export function syncOriginRefs(
  runner,
  { includeVersionBranch = false, tagVersion = null } = {}
) {
  const remoteRefs = ['refs/heads/next', GREEN_REF, LEGACY_GREEN_REF];
  const expectedTagRef = tagVersion ? tagRef(tagVersion) : null;
  if (expectedTagRef) remoteRefs.push(expectedTagRef);
  const versionBranchRef = `refs/heads/${VERSION_BRANCH}`;
  if (includeVersionBranch) remoteRefs.push(versionBranchRef);

  const lsRes = runner.sh('git', ['ls-remote', 'origin', ...remoteRefs]);
  if (lsRes.status !== 0) {
    throw new Error(
      `git ls-remote origin: ${(lsRes.stderr || lsRes.stdout).trim().split('\n')[0]}`
    );
  }
  const remote = new Map();
  for (const line of lsRes.stdout.split('\n')) {
    if (!line) continue;
    const [oid, ref] = line.split('\t');
    if (oid && ref) remote.set(ref, oid);
  }

  const chosenGreenRef = remote.has(GREEN_REF)
    ? GREEN_REF
    : remote.has(LEGACY_GREEN_REF)
      ? LEGACY_GREEN_REF
      : null;

  const desired = [
    ['refs/heads/next', 'refs/remotes/origin/next'],
    ...(chosenGreenRef ? [[chosenGreenRef, chosenGreenRef]] : []),
    ...(expectedTagRef && remote.has(expectedTagRef)
      ? [[expectedTagRef, expectedTagRef]]
      : []),
    ...(includeVersionBranch && remote.has(versionBranchRef)
      ? [[versionBranchRef, `refs/remotes/origin/${VERSION_BRANCH}`]]
      : []),
  ];

  const local = new Map();
  if (desired.length > 0) {
    const unresolvedRefs = [];
    const commonGitDir = runner.cwd ? resolveGitCommonDirFs(runner.cwd) : null;
    for (const [, localRef] of desired) {
      const fast = runner.cwd ? readRefFs(runner.cwd, localRef) : { ok: false };
      if (fast.ok) {
        if (fast.sha) local.set(localRef, { oid: fast.sha, type: 'commit' });
        continue;
      }
      if (commonGitDir && localRef.startsWith('refs/tags/')) {
        const tagPath = join(commonGitDir, localRef);
        if (existsSync(tagPath) && statSync(tagPath).isFile()) {
          const val = readFileSync(tagPath, 'utf-8').trim();
          if (VERSION_AT_SHA_RE.test(val)) {
            local.set(localRef, { oid: val, type: 'tag-or-commit' });
            continue;
          }
        }
      }
      unresolvedRefs.push(localRef);
    }
    if (unresolvedRefs.length > 0) {
      const localRes = runner.sh('git', [
        'for-each-ref',
        '--format=%(objecttype) %(objectname) %(refname)',
        ...unresolvedRefs,
      ]);
      if (localRes.status === 0) {
        for (const line of localRes.stdout.split('\n')) {
          if (!line) continue;
          const [type, oid, ref] = line.split(' ');
          if (type && oid && ref) local.set(ref, { oid, type });
        }
      }
    }
  }

  const refspecs = [];
  for (const [remoteRef, localRef] of desired) {
    const remoteOid = remote.get(remoteRef);
    if (!remoteOid) continue;
    if (local.get(localRef)?.oid !== remoteOid) {
      refspecs.push(`+${remoteRef}:${localRef}`);
    }
  }
  if (refspecs.length > 0) {
    runner.git('fetch', '--quiet', 'origin', ...refspecs);
  }

  const nextOid = remote.get('refs/heads/next') ?? null;
  const nextSha =
    nextOid && VERSION_AT_SHA_RE.test(nextOid)
      ? nextOid
      : runner.git('rev-parse', 'origin/next');

  let green = null;
  if (chosenGreenRef) {
    const greenOid = remote.get(chosenGreenRef);
    green =
      greenOid && VERSION_AT_SHA_RE.test(greenOid)
        ? greenOid
        : runner.revParseCommit(chosenGreenRef);
  }

  return {
    green,
    hasTag: Boolean(expectedTagRef && remote.has(expectedTagRef)),
    hasVersionBranch: includeVersionBranch
      ? remote.has(versionBranchRef)
      : undefined,
    nextSha,
    tagSha: expectedTagRef ? (remote.get(expectedTagRef) ?? null) : null,
    tagVersion,
  };
}

const VERSION_AT_SHA_RE = /^[0-9a-f]{40}$/u;
const versionAtCache = new Map();

export const versionAt = (runner, ref) => {
  if (typeof ref === 'string' && VERSION_AT_SHA_RE.test(ref)) {
    const key = `${runner.cwd ?? ''}\0${ref}`;
    if (versionAtCache.has(key)) return versionAtCache.get(key);
    const ver = JSON.parse(
      runner.git('show', `${ref}:packages/${PACKAGE}/package.json`)
    ).version;
    if (versionAtCache.size >= 1000) versionAtCache.clear();
    versionAtCache.set(key, ver);
    return ver;
  }
  return JSON.parse(
    runner.git('show', `${ref}:packages/${PACKAGE}/package.json`)
  ).version;
};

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

const preJsonCache = new Map();

const consumedChangesetsAt = (runner, ref) => {
  const cacheable = typeof ref === 'string' && VERSION_AT_SHA_RE.test(ref);
  const key = cacheable ? `${runner.cwd ?? ''}\0${ref}` : '';
  if (cacheable && preJsonCache.has(key)) {
    return preJsonCache.get(key);
  }
  const result = runner.sh('git', ['show', `${ref}:.changeset/pre.json`]);
  let set;
  if (result.status !== 0) {
    set = new Set();
  } else {
    const pre = JSON.parse(result.stdout);
    set = new Set(Array.isArray(pre?.changesets) ? pre.changesets : []);
  }
  if (cacheable) {
    if (preJsonCache.size >= 1000) preJsonCache.clear();
    preJsonCache.set(key, set);
  }
  return set;
};

const BATCH_OBJECT_HEADER = /^[0-9a-f]{40,64} (\S+) (\d+)$/u;
const changesetTreeCache = new Map();

export const primeReleaseBlobs = (
  runner,
  { preJsonRefs = [], versionRefs = [] } = {}
) => {
  if (!runner.cwd) return;
  const queries = [];
  const seen = new Set();
  for (const ref of versionRefs) {
    if (typeof ref !== 'string' || !VERSION_AT_SHA_RE.test(ref)) continue;
    const key = `${runner.cwd}\0${ref}`;
    if (versionAtCache.has(key) || seen.has(`v:${ref}`)) continue;
    seen.add(`v:${ref}`);
    queries.push({
      key,
      kind: 'version',
      spec: `${ref}:packages/${PACKAGE}/package.json`,
    });
  }
  for (const ref of preJsonRefs) {
    if (typeof ref !== 'string' || !VERSION_AT_SHA_RE.test(ref)) continue;
    const key = `${runner.cwd}\0${ref}`;
    if (preJsonCache.has(key) || seen.has(`p:${ref}`)) continue;
    seen.add(`p:${ref}`);
    queries.push({
      key,
      kind: 'pre',
      spec: `${ref}:.changeset/pre.json`,
    });
  }
  if (queries.length < 2) return;
  const res = spawnSync('git', ['cat-file', '--batch'], {
    cwd: runner.cwd,
    encoding: null,
    input: `${queries.map((q) => q.spec).join('\n')}\n`,
    maxBuffer: 16 << 20,
  });
  if (res.status !== 0 || !Buffer.isBuffer(res.stdout)) return;
  const buf = res.stdout;
  let offset = 0;
  for (const query of queries) {
    const nl = buf.indexOf(0x0a, offset);
    if (nl === -1) break;
    const header = buf.subarray(offset, nl).toString('utf-8');
    offset = nl + 1;
    const match = BATCH_OBJECT_HEADER.exec(header);
    let text = null;
    if (match) {
      const size = Number(match[2]);
      if (match[1] === 'blob') {
        text = buf.subarray(offset, offset + size).toString('utf-8');
      }
      offset += size + 1;
    }
    if (query.kind === 'version' && text !== null) {
      try {
        const ver = JSON.parse(text).version;
        if (versionAtCache.size >= 1000) versionAtCache.clear();
        versionAtCache.set(query.key, ver);
      } catch {
        // Fall through to normal versionAt error handling.
      }
    } else if (query.kind === 'pre') {
      let set = new Set();
      if (text !== null) {
        try {
          const pre = JSON.parse(text);
          set = new Set(Array.isArray(pre?.changesets) ? pre.changesets : []);
        } catch {
          set = new Set();
        }
      }
      if (preJsonCache.size >= 1000) preJsonCache.clear();
      preJsonCache.set(query.key, set);
    }
  }
};

export const unreleasedChangesetsAt = (
  runner,
  green,
  publishedVersion,
  { tagSha = null } = {}
) => {
  const tagTarget =
    typeof tagSha === 'string' && VERSION_AT_SHA_RE.test(tagSha)
      ? tagSha
      : tagRef(publishedVersion);
  if (green === tagTarget || runner.contains(green, tagTarget) === 0) return [];
  const treeKey =
    runner.cwd && VERSION_AT_SHA_RE.test(green)
      ? `${runner.cwd}\0${green}`
      : '';
  let entries;
  if (treeKey && changesetTreeCache.has(treeKey)) {
    entries = changesetTreeCache.get(treeKey);
  } else {
    const list = runner.sh('git', [
      'ls-tree',
      '--name-only',
      `${green}:.changeset`,
    ]);
    if (list.status !== 0) return [];
    entries = list.stdout
      .split('\n')
      .map((name) => name.trim())
      .filter((name) => name.endsWith('.md') && name !== 'README.md');
    if (treeKey) {
      if (changesetTreeCache.size >= 1000) changesetTreeCache.clear();
      changesetTreeCache.set(treeKey, entries);
    }
  }
  primeReleaseBlobs(runner, { preJsonRefs: [green, tagTarget] });
  const consumed = new Set([
    ...consumedChangesetsAt(runner, green),
    ...consumedChangesetsAt(runner, tagTarget),
  ]);
  return entries
    .filter((name) => !consumed.has(name.slice(0, -'.md'.length)))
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

const singleParentOf = (runner, sha) => {
  const result = runner.sh('git', [
    'rev-list',
    '--parents',
    '-n',
    '1',
    `${sha}^{commit}`,
  ]);
  if (result.status !== 0) return { found: false, parent: null };
  const parts = result.stdout.trim().split(/\s+/u);
  return {
    found: true,
    parent: parts.length === 2 ? parts[1] : null,
  };
};

export const isPrPinnedToGreen = (
  runner,
  pr,
  green,
  { hasVersionBranch } = {}
) => {
  if (!pr?.headRefOid || !green) return false;
  const marker = GREEN_TIP_MARKER_RE.exec(pr.body ?? '');
  if (marker && marker[1] !== green) return false;
  let info = singleParentOf(runner, pr.headRefOid);
  if (!info.found && hasVersionBranch !== false) {
    runner.sh('git', ['fetch', '--quiet', 'origin', VERSION_BRANCH]);
    info = singleParentOf(runner, pr.headRefOid);
  }
  return info.found && info.parent === green;
};

export function releaseDue({
  beta: preBeta = null,
  changesets: preChangesets = null,
  nextVersion: preNextVersion = null,
  now = new Date(),
  pr: prePr = undefined,
  prPinnedToGreen: prePrPinnedToGreen = undefined,
  repo = REPO,
  runner = makeRunner(),
  synced: preSynced = null,
} = {}) {
  const beta = preBeta ?? published(runner);
  const pr = prePr !== undefined ? prePr : versionPr(runner, repo);
  const synced =
    preSynced && preSynced.tagVersion === beta.version
      ? preSynced
      : syncOriginRefs(runner, {
          includeVersionBranch: Boolean(pr?.headRefOid),
          tagVersion: beta.version,
        });
  const { green, hasTag, nextSha } = synced;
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
  if (green !== nextSha && runner.contains(green, nextSha) !== 0) {
    return {
      ...facts,
      due: false,
      why: `Local CI green commit ${green.slice(0, 10)} is not on next`,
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
        });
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

const commonDir = (runner) => {
  if (runner.cwd) {
    const fast = resolveGitCommonDirFs(runner.cwd);
    if (fast) {
      try {
        return realpathSync(fast);
      } catch {
        return fast;
      }
    }
  }
  return runner.git('rev-parse', '--path-format=absolute', '--git-common-dir');
};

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
  const { green, nextSha } = syncOriginRefs(runner);
  if (!green || (green !== nextSha && runner.contains(green, nextSha) !== 0)) {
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
