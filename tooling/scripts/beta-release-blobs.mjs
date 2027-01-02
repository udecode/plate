import { spawnSync } from 'node:child_process';

import {
  PACKAGE,
  tagRef,
  VERSION_AT_SHA_RE,
  VERSION_BRANCH,
} from './beta-release-git.mjs';

const GREEN_TIP_MARKER_RE = /<!--\s*beta-green-tip:([0-9a-f]{40})\s*-->/u;
const BATCH_OBJECT_HEADER = /^[0-9a-f]{40,64} (\S+) (\d+)$/u;

const versionAtCache = new Map();
const preJsonCache = new Map();
const changesetTreeCache = new Map();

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

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u;
const MAJOR_BUMP_LINE_RE =
  /^\s*['"]?[^:'"\s][^:'"]*['"]?\s*:\s*major\s*(?:#.*)?$/imu;

const hasMajorBumpFrontmatter = (text) => {
  const match = FRONTMATTER_RE.exec(String(text ?? ''));
  return Boolean(match && MAJOR_BUMP_LINE_RE.test(match[1]));
};

export const majorChangesetsAt = (runner, ref, changesets) => {
  if (!ref || !Array.isArray(changesets) || changesets.length === 0) return [];
  const majors = [];
  if (runner.cwd && changesets.length > 1) {
    const specs = changesets.map((name) => `${ref}:.changeset/${name}`);
    const res = spawnSync('git', ['cat-file', '--batch'], {
      cwd: runner.cwd,
      encoding: null,
      input: `${specs.join('\n')}\n`,
      maxBuffer: 16 << 20,
    });
    if (res.status === 0 && Buffer.isBuffer(res.stdout)) {
      const buf = res.stdout;
      let offset = 0;
      for (const name of changesets) {
        const nl = buf.indexOf(0x0a, offset);
        if (nl === -1) break;
        const header = buf.subarray(offset, nl).toString('utf-8');
        offset = nl + 1;
        const match = BATCH_OBJECT_HEADER.exec(header);
        if (!match) continue;
        const size = Number(match[2]);
        if (match[1] === 'blob') {
          const text = buf.subarray(offset, offset + size).toString('utf-8');
          if (hasMajorBumpFrontmatter(text)) majors.push(name);
        }
        offset += size + 1;
      }
      return majors.toSorted((a, b) => a.localeCompare(b));
    }
  }
  for (const name of changesets) {
    const show = runner.sh('git', ['show', `${ref}:.changeset/${name}`]);
    if (show.status === 0 && hasMajorBumpFrontmatter(show.stdout)) {
      majors.push(name);
    }
  }
  return majors.toSorted((a, b) => a.localeCompare(b));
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
  { hasVersionBranch, versionBranch = VERSION_BRANCH } = {}
) => {
  if (!pr?.headRefOid || !green) return false;
  const marker = GREEN_TIP_MARKER_RE.exec(pr.body ?? '');
  if (marker && marker[1] !== green) return false;
  let info = singleParentOf(runner, pr.headRefOid);
  if (!info.found && hasVersionBranch !== false) {
    runner.sh('git', ['fetch', '--quiet', 'origin', versionBranch]);
    info = singleParentOf(runner, pr.headRefOid);
  }
  return info.found && info.parent === green;
};
