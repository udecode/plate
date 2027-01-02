import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { GREEN_LANE_REFS, LEGACY_GREEN_REF } from './local-ci-lanes.mjs';
import { readRefFs, resolveGitCommonDirFs } from './private-files.mjs';

export const REPO = 'udecode/plate';
export const PACKAGE = 'platejs';
export const RELEASE_BRANCH = 'main';
export const RELEASE_CHANNEL = 'latest';
export const VERSION_BRANCH = `changeset-release/${RELEASE_BRANCH}`;
export const GREEN_REF = GREEN_LANE_REFS.packages;
export const PRO_GREEN_REF = GREEN_LANE_REFS.pro;
export { LEGACY_GREEN_REF };
export const BETA = /^\d+\.\d+\.\d+-beta\.\d+$/u;
export const STABLE = /^\d+\.\d+\.\d+$/u;
export const isChannelVersion = (version, channel = RELEASE_CHANNEL) =>
  typeof version === 'string' &&
  (channel === 'beta' ? BETA.test(version) : STABLE.test(version));
export const VERSION_AT_SHA_RE = /^[0-9a-f]{40}$/u;

const containsTrueCache = new Set();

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

export const fetchNext = (runner, branch = RELEASE_BRANCH) => {
  runner.git('fetch', '--quiet', 'origin', branch);
  return runner.git('rev-parse', `origin/${branch}`);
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
  {
    branch = RELEASE_BRANCH,
    channel = RELEASE_CHANNEL,
    includeVersionBranch = false,
    tagVersion = null,
    versionBranch = `changeset-release/${branch}`,
  } = {}
) {
  const branchHeadRef = `refs/heads/${branch}`;
  const branchRemoteRef = `refs/remotes/origin/${branch}`;
  const requireProGreen = channel === 'latest';
  const remoteRefs = [
    branchHeadRef,
    GREEN_REF,
    LEGACY_GREEN_REF,
    ...(requireProGreen ? [PRO_GREEN_REF] : []),
  ];
  const expectedTagRef = tagVersion ? tagRef(tagVersion) : null;
  if (expectedTagRef) remoteRefs.push(expectedTagRef);
  const versionBranchRef = `refs/heads/${versionBranch}`;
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
  const hasProGreen = requireProGreen && remote.has(PRO_GREEN_REF);

  const desired = [
    [branchHeadRef, branchRemoteRef],
    ...(chosenGreenRef ? [[chosenGreenRef, chosenGreenRef]] : []),
    ...(hasProGreen ? [[PRO_GREEN_REF, PRO_GREEN_REF]] : []),
    ...(expectedTagRef && remote.has(expectedTagRef)
      ? [[expectedTagRef, expectedTagRef]]
      : []),
    ...(includeVersionBranch && remote.has(versionBranchRef)
      ? [[versionBranchRef, `refs/remotes/origin/${versionBranch}`]]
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

  const nextOid = remote.get(branchHeadRef) ?? null;
  const nextSha =
    nextOid && VERSION_AT_SHA_RE.test(nextOid)
      ? nextOid
      : runner.git('rev-parse', `origin/${branch}`);

  let green = null;
  if (chosenGreenRef) {
    const greenOid = remote.get(chosenGreenRef);
    green =
      greenOid && VERSION_AT_SHA_RE.test(greenOid)
        ? greenOid
        : runner.revParseCommit(chosenGreenRef);
  }

  let proGreen = null;
  let missingProGreen = false;
  let proGreenDiverged = false;
  if (requireProGreen) {
    if (hasProGreen) {
      const proOid = remote.get(PRO_GREEN_REF);
      proGreen =
        proOid && VERSION_AT_SHA_RE.test(proOid)
          ? proOid
          : runner.revParseCommit(PRO_GREEN_REF);
    }
    if (!proGreen) {
      missingProGreen = true;
      green = null;
    } else if (green && green !== proGreen) {
      if (runner.contains(proGreen, green) === 0) {
        green = proGreen;
      } else if (runner.contains(green, proGreen) !== 0) {
        proGreenDiverged = true;
        green = null;
      }
    }
  }

  return {
    green,
    hasTag: Boolean(expectedTagRef && remote.has(expectedTagRef)),
    hasVersionBranch: includeVersionBranch
      ? remote.has(versionBranchRef)
      : undefined,
    missingProGreen,
    nextSha,
    proGreen,
    proGreenDiverged,
    tagSha: expectedTagRef ? (remote.get(expectedTagRef) ?? null) : null,
    tagVersion,
  };
}

export const commonDir = (runner) => {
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
