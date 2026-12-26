// Paired commit resolution between udecode/plate and udecode/plate-private.
import {
  BRANCH,
  isSplit,
  objectIds,
  privateGit,
  readRefFs,
  run,
  UPSTREAM,
} from './private-files-git.mjs';

const PAIRED_DEPTH = 500;
const knownPairs = new Map();

const firstParents = (root, tips) => {
  const parents = new Map();
  for (const line of run(
    root,
    ['rev-list', '--first-parent', '--parents', '--stdin'],
    { input: `${tips.join('\n')}\n` }
  ).stdout.split('\n')) {
    const [commit, parent] = line.split(' ');
    if (commit) parents.set(commit, parent);
  }
  return parents;
};

const privateHalfLags = (root, commit, landedWith) =>
  Boolean(landedWith) &&
  commit !== landedWith &&
  privateGit(root, ['merge-base', '--is-ancestor', commit, landedWith])
    .status === 0;

const resolveRefFast = (root, ref, { side = false } = {}) => {
  const fast = readRefFs(root, ref, { side });
  if (fast.ok) return fast.sha;
  const res = side
    ? privateGit(root, ['rev-parse', '--verify', '--quiet', ref])
    : run(root, ['rev-parse', '--verify', '--quiet', ref]);
  return res.stdout.trim();
};

const findPairs = (root, shas) => {
  const found = new Map();
  if (shas.length === 0) return found;
  const pending = new Set(shas);
  // Only landed history: a commit whose push failed, which an autosave ref
  // keeps reachable, names a public commit it never landed with.
  const privateUpstream = resolveRefFast(root, UPSTREAM, { side: true });
  const landedRef = privateUpstream ? UPSTREAM : `refs/heads/${BRANCH}`;
  const publicUpstream = resolveRefFast(root, UPSTREAM);
  const publicHead = resolveRefFast(root, 'HEAD');
  const publicRef =
    publicUpstream ||
    resolveRefFast(root, `refs/heads/${BRANCH}`) ||
    publicHead;
  const publicHistory = publicRef
    ? run(root, ['rev-list', '--first-parent', publicRef])
        .stdout.split('\n')
        .filter(Boolean)
    : [];
  const publicRank = new Map(
    publicHistory.map((sha, index) => [sha, publicHistory.length - index])
  );
  // Walk landed history oldest-to-newest so an inverted Lands-With on a
  // private-only retry cannot pair a descendant of a newer public half back
  // onto an older public commit.
  const landed = new Map();
  const commitRequiresRank = new Map();
  const logLines = privateGit(root, [
    'log',
    '--first-parent',
    landedRef,
    '--format=%H %(trailers:key=Lands-With,valueonly,separator=%x20)',
  ])
    .stdout.split('\n')
    .filter(Boolean);
  let highWater = null;
  let highRank = -1;
  for (let i = logLines.length - 1; i >= 0; i -= 1) {
    const [commit, publicSha] = logLines[i].split(' ');
    if (publicSha) {
      const rank = publicRank.get(publicSha) ?? Number.POSITIVE_INFINITY;
      if (rank >= highRank) {
        highRank = rank;
        highWater = publicSha;
      }
      landed.set(highWater, commit);
    }
    if (highRank >= 0) commitRequiresRank.set(commit, highRank);
  }
  const latestLandedPublic = highWater;
  // Private origin/next pairs with public origin/next unless private fetched a
  // commit that explicitly landed with a newer public commit not in public yet.
  const upstreamMatchesPublic =
    Boolean(publicUpstream && privateUpstream) &&
    (!latestLandedPublic ||
      latestLandedPublic === publicUpstream ||
      (publicRef === publicUpstream && publicRank.has(latestLandedPublic)) ||
      run(root, [
        'merge-base',
        '--is-ancestor',
        latestLandedPublic,
        publicUpstream,
      ]).status === 0);
  let firstParent = null;
  const nearestLanded = (sha) => {
    if (landed.has(sha)) return landed.get(sha);
    const rank = publicRank.get(sha);
    if (rank !== undefined) {
      const startIndex = publicHistory.length - rank;
      for (
        let depth = 1;
        depth < PAIRED_DEPTH && startIndex + depth < publicHistory.length;
        depth += 1
      ) {
        const ancestor = publicHistory[startIndex + depth];
        if (landed.has(ancestor)) return landed.get(ancestor);
      }
      return undefined;
    }
    firstParent ??= firstParents(root, [...pending]);
    let ancestor = firstParent.get(sha);
    for (let depth = 1; ancestor && depth < PAIRED_DEPTH; depth += 1) {
      if (landed.has(ancestor)) return landed.get(ancestor);
      ancestor = firstParent.get(ancestor);
    }
    return undefined;
  };
  let privateHead;
  const getPrivateHead = () =>
    (privateHead ??= resolveRefFast(root, 'HEAD', { side: true }));
  const tryMatch = (sha, getPrivateCommit) => {
    if (pending.size === 0 || !sha || !pending.has(sha)) return;
    const commit = getPrivateCommit();
    if (!commit) return;
    const expected =
      upstreamMatchesPublic && sha === publicUpstream
        ? privateUpstream
        : nearestLanded(sha);
    if (privateHalfLags(root, commit, expected)) return;
    const requiredRank = commitRequiresRank.get(commit);
    const shaRank = publicRank.get(sha);
    if (
      requiredRank !== undefined &&
      shaRank !== undefined &&
      requiredRank > shaRank
    ) {
      return;
    }
    pending.delete(sha);
    found.set(sha, commit);
  };
  tryMatch(publicHead, getPrivateHead);
  if (pending.size > 0) {
    const publicMeet =
      publicHead && publicUpstream && publicHead === publicUpstream
        ? publicHead
        : run(root, ['merge-base', 'HEAD', UPSTREAM]).stdout.trim();
    tryMatch(publicMeet, () => {
      const pHead = getPrivateHead();
      if (pHead && privateUpstream && pHead === privateUpstream) return pHead;
      return privateGit(root, ['merge-base', 'HEAD', UPSTREAM]).stdout.trim();
    });
  }
  if (pending.size > 0 && upstreamMatchesPublic) {
    tryMatch(publicUpstream, () => privateUpstream);
  }
  if (pending.size === 0) return found;
  for (const sha of pending) {
    const commit = nearestLanded(sha);
    if (commit) found.set(sha, commit);
  }
  return found;
};

/**
 * The plate-private commit that matches each udecode/plate rev: the private
 * counterpart when the rev is this checkout's HEAD, merge base or
 * origin/next and does not lag behind the private commit landed for it
 * (plate-private's origin/next when the rev is origin/next, else the commit
 * whose Lands-With line names the rev or its nearest first-parent ancestor),
 * otherwise that landed commit. A rev with no match is absent from the map.
 */
export const pairedCommits = (root, revs, { fresh = false } = {}) => {
  const paired = new Map();
  if (!isSplit(root)) return paired;
  const shas = objectIds(
    root,
    revs.map((rev) => `${rev}^{commit}`)
  );
  const key = (sha) => `${root}\0${sha}`;
  const unknown = [...new Set(shas.values())].filter(
    (sha) => fresh || !knownPairs.has(key(sha))
  );
  const found = findPairs(root, unknown);
  for (const sha of unknown) knownPairs.set(key(sha), found.get(sha) ?? null);
  for (const rev of new Set(revs)) {
    const sha = shas.get(`${rev}^{commit}`);
    const commit = sha && knownPairs.get(key(sha));
    if (commit) paired.set(rev, commit);
  }
  return paired;
};

export const pairedCommit = (root, rev, options) =>
  pairedCommits(root, [rev], options).get(rev) ?? null;

/**
 * The plate-private commit that a landing onto `base`, a udecode/plate rev,
 * compares against.
 */
export const landingPair = (root, base) => {
  const meets = ['merge-base', 'HEAD', UPSTREAM];
  const name = `${base}^{commit}`;
  const landed =
    isSplit(root) &&
    objectIds(root, [name]).get(name) === run(root, meets).stdout.trim() &&
    privateGit(root, meets).stdout.trim();
  return landed || pairedCommit(root, base);
};
