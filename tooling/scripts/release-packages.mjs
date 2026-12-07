#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  readBetaPreState,
  validateBetaPreState,
} from './guard-beta-pre-release.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..', '..');
const prePath = path.join(repoRoot, '.changeset/pre.json');
const hiddenPrePath = path.join(
  repoRoot,
  '.changeset/pre.json.beta-publish-backup'
);
const changesetConfigPath = path.join(repoRoot, '.changeset/config.json');
const PRERELEASE_RE = /-/u;

export function readFixedPackages(root = repoRoot) {
  const configPath = path.join(root, '.changeset/config.json');
  const config = JSON.parse(readFileSync(configPath, 'utf-8'));
  const fixedGroups = Array.isArray(config.fixed) ? config.fixed : [];
  const packages = fixedGroups
    .flat()
    .filter((name) => typeof name === 'string');

  if (packages.length === 0) {
    throw new Error(
      `No fixed release packages configured in ${changesetConfigPath}.`
    );
  }

  return [...new Set(packages)];
}

export function readPackageVersion(pkgName, root = repoRoot) {
  const folder = pkgName.startsWith('@platejs/')
    ? pkgName.slice('@platejs/'.length)
    : pkgName;
  const manifestPath = path.join(root, 'packages', folder, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));

  if (typeof manifest.version !== 'string' || !manifest.version) {
    throw new Error(`Missing version in ${manifestPath}.`);
  }

  return manifest.version;
}

export function resolveReleaseChannel({
  argv = process.argv.slice(2),
  env = process.env,
} = {}) {
  const channelIndex = argv.indexOf('--channel');

  if (channelIndex !== -1) {
    return argv[channelIndex + 1] ?? '';
  }

  const inlineChannel = argv.find((arg) => arg.startsWith('--channel='));

  if (inlineChannel) {
    return inlineChannel.slice('--channel='.length);
  }

  if (env.PLATE_RELEASE_CHANNEL) {
    return env.PLATE_RELEASE_CHANNEL;
  }

  if (env.GITHUB_REF_NAME === 'next') {
    return 'beta';
  }

  return 'latest';
}

export function getReleasePlan(channel) {
  if (channel === 'beta') {
    return {
      build: ['pnpm', ['build']],
      hidePreStateForPublish: true,
      packageProof: ['pnpm', ['plite:release:packages']],
      publish: ['pnpm', ['changeset', 'publish', '--tag', 'beta']],
    };
  }

  if (channel === 'latest' || channel === 'main' || channel === '') {
    return {
      release: ['pnpm', ['release']],
    };
  }

  throw new Error(`Unsupported release channel: ${channel}`);
}

function isPublishDisabled({ env = process.env } = {}) {
  return env.PLATE_DISABLE_PUBLISH === 'true';
}

export function isPrereleaseVersion(version) {
  return typeof version === 'string' && PRERELEASE_RE.test(version);
}

/**
 * Compute required `npm dist-tag add` updates and invariant failures across
 * every fixed release package (`platejs`, `plitejs`, `@platejs/cli`,
 * `@platejs/test`) so `@platejs/cli` and `platejs` dist-tags never drift on
 * beta or GA promotion.
 *
 * - On `beta`: every fixed package must publish `beta === expectedVersion`,
 *   packages with a non-prerelease `latest` (e.g. `platejs@53.x`, `plitejs`)
 *   must never have `latest` overwritten with a prerelease, and prerelease-only
 *   packages whose `latest` is already a prerelease (e.g. `@platejs/cli`,
 *   `@platejs/test`) advance `latest` to `expectedVersion` so `npx @platejs/cli`
 *   never stalls on an old beta.
 * - On `latest` (GA): every fixed package must have `latest === expectedVersion`
 *   (non-prerelease). Any lagging package is queued for `npm dist-tag add`.
 */
export function planDistTagSync({
  channel,
  distTagsByPackage,
  expectedVersion,
  packages,
  stableLatestPackages = new Set(['platejs', 'plitejs']),
}) {
  const normalizedChannel =
    channel === 'main' || channel === '' ? 'latest' : channel;
  if (normalizedChannel !== 'beta' && normalizedChannel !== 'latest') {
    throw new Error(`Unsupported release channel: ${channel}`);
  }
  if (!expectedVersion) {
    throw new Error(
      `Expected published version for channel "${normalizedChannel}".`
    );
  }

  const errors = [];
  const updates = [];

  if (normalizedChannel === 'beta') {
    if (!isPrereleaseVersion(expectedVersion)) {
      errors.push(
        `Beta channel expected a prerelease version, got "${expectedVersion}".`
      );
    }

    for (const pkg of packages) {
      const tags = distTagsByPackage[pkg];
      if (!tags || typeof tags !== 'object') {
        errors.push(`Missing npm dist-tags for ${pkg}.`);
        continue;
      }

      if (tags.beta !== expectedVersion) {
        errors.push(
          `${pkg} beta dist-tag is "${tags.beta ?? '<missing>'}", expected "${expectedVersion}".`
        );
      }

      if (stableLatestPackages.has(pkg)) {
        if (isPrereleaseVersion(tags.latest)) {
          errors.push(
            `${pkg} latest dist-tag was clobbered to prerelease "${tags.latest}" during a beta release.`
          );
        }
        continue;
      }

      if (isPrereleaseVersion(tags.latest) && tags.latest !== expectedVersion) {
        updates.push({
          from: tags.latest,
          pkg,
          tag: 'latest',
          version: expectedVersion,
        });
      }
    }

    return { errors, updates };
  }

  if (isPrereleaseVersion(expectedVersion)) {
    errors.push(
      `Latest (GA) channel cannot target prerelease version "${expectedVersion}".`
    );
  }

  for (const pkg of packages) {
    const tags = distTagsByPackage[pkg];
    if (!tags || typeof tags !== 'object') {
      errors.push(`Missing npm dist-tags for ${pkg}.`);
      continue;
    }

    if (tags.latest !== expectedVersion) {
      updates.push({
        from: tags.latest ?? '<missing>',
        pkg,
        tag: 'latest',
        version: expectedVersion,
      });
    }
  }

  return { errors, updates };
}

function readNpmDistTags(pkgName, env = process.env) {
  const result = spawnSync('npm', ['view', pkgName, 'dist-tags', '--json'], {
    cwd: repoRoot,
    encoding: 'utf-8',
    env: {
      ...env,
      NO_UPDATE_NOTIFIER: '1',
      npm_config_fund: 'false',
      npm_config_loglevel: 'error',
      npm_config_prefer_online: 'true',
    },
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(
      `npm view ${pkgName} dist-tags failed: ${(result.stderr || result.stdout).trim()}`
    );
  }

  return JSON.parse(result.stdout);
}

function ensureNpmAuth(env = process.env) {
  if (!env.NPM_TOKEN || !env.HOME) return;
  const npmrcPath = path.join(env.HOME, '.npmrc');
  const authLine = `//registry.npmjs.org/:_authToken=${env.NPM_TOKEN}\n`;
  if (existsSync(npmrcPath)) {
    const content = readFileSync(npmrcPath, 'utf-8');
    if (/^\s*\/\/registry\.npmjs\.org\/:[_-]authToken=/im.test(content)) return;
    appendFileSync(npmrcPath, `\n${authLine}`);
    return;
  }
  writeFileSync(npmrcPath, authLine, { mode: 0o600 });
}

function sleepSync(ms) {
  if (ms <= 0) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isRetryableInitialDistTagError(message) {
  return (
    message.startsWith('Missing npm dist-tags for ') ||
    message.includes(' beta dist-tag is "')
  );
}

export function syncAndVerifyDistTags({
  channel,
  dryRun = false,
  env = process.env,
  expectedVersion,
  packages = readFixedPackages(),
  readDistTags = (pkg) => readNpmDistTags(pkg, env),
  runDistTagAdd = (pkg, version, tag) =>
    runCommand('npm', ['dist-tag', 'add', `${pkg}@${version}`, tag], env),
  verifyAttempts = 40,
  verifyDelayMs = 15_000,
} = {}) {
  // npm staging and CDN propagation after publish can lag for several minutes.
  const initialAttempts =
    expectedVersion && !dryRun ? Math.max(1, verifyAttempts) : 1;
  let before;
  let targetVersion;
  let plan;

  for (let attempt = 1; attempt <= initialAttempts; attempt += 1) {
    try {
      before = Object.fromEntries(
        packages.map((pkg) => [pkg, readDistTags(pkg)])
      );
    } catch (error) {
      if (attempt < initialAttempts) {
        console.info(
          `Attempt ${attempt}/${initialAttempts}: npm dist-tag read failed (${error.message}); retrying...`
        );
        sleepSync(verifyDelayMs);
        continue;
      }
      throw error;
    }

    targetVersion =
      expectedVersion ||
      (channel === 'beta' ? before.platejs?.beta : before.platejs?.latest);

    plan = planDistTagSync({
      channel,
      distTagsByPackage: before,
      expectedVersion: targetVersion,
      packages,
    });

    if (
      plan.errors.length === 0 ||
      !plan.errors.every(isRetryableInitialDistTagError)
    ) {
      break;
    }

    if (attempt < initialAttempts) {
      console.info(
        `Attempt ${attempt}/${initialAttempts}: waiting for npm dist-tag propagation (${channel}=${targetVersion})...`
      );
      sleepSync(verifyDelayMs);
    }
  }

  if (plan.errors.length > 0) {
    throw new Error(
      `npm dist-tag invariant failed for channel "${channel}":\n- ${plan.errors.join('\n- ')}`
    );
  }

  if (plan.updates.length === 0) {
    console.info(
      `Verified npm dist-tags across ${packages.length} fixed packages (${channel}=${targetVersion}); no drift.`
    );
    return { targetVersion, updates: [] };
  }

  for (const update of plan.updates) {
    const action = dryRun ? 'Would update' : 'Updating';
    console.info(
      `${action} npm dist-tag ${update.pkg}@${update.version} -> ${update.tag} (was ${update.from}).`
    );
    if (!dryRun) {
      runDistTagAdd(update.pkg, update.version, update.tag);
    }
  }

  if (dryRun) {
    return { targetVersion, updates: plan.updates };
  }

  // npm view caches dist-tags briefly at CDN edges after dist-tag add.
  let remaining = [];
  const attempts = Math.max(1, verifyAttempts);
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    let after;
    try {
      after = Object.fromEntries(
        packages.map((pkg) => [pkg, readDistTags(pkg)])
      );
    } catch (error) {
      if (attempt < attempts) {
        console.info(
          `Attempt ${attempt}/${attempts}: post-sync npm dist-tag read failed (${error.message}); retrying...`
        );
        sleepSync(verifyDelayMs);
        continue;
      }
      throw error;
    }

    const postPlan = planDistTagSync({
      channel,
      distTagsByPackage: after,
      expectedVersion: targetVersion,
      packages,
    });

    remaining = [
      ...postPlan.errors,
      ...postPlan.updates.map(
        (u) => `${u.pkg} ${u.tag} is still ${u.from}, expected ${u.version}`
      ),
    ];

    if (remaining.length === 0) {
      console.info(
        `Synced and verified npm dist-tags across ${packages.length} fixed packages (${channel}=${targetVersion}).`
      );
      return { targetVersion, updates: plan.updates };
    }

    if (attempt < attempts) {
      sleepSync(verifyDelayMs);
    }
  }

  throw new Error(
    `Post-sync npm dist-tag verification failed:\n- ${remaining.join('\n- ')}`
  );
}

function runBetaRelease(verifyOptions = {}) {
  validateBetaPreState(readBetaPreState());

  runCommand('pnpm', ['build']);
  runCommand('pnpm', ['plite:release:packages']);

  // Changesets rejects --tag in pre mode, but without it only-pre packages
  // can publish prereleases to latest. Hide pre state only for publish.
  withHiddenPreState(() => {
    runCommand('pnpm', ['changeset', 'publish', '--tag', 'beta']);
  });

  syncAndVerifyDistTags({
    channel: 'beta',
    expectedVersion: readPackageVersion('platejs'),
    ...verifyOptions,
  });
}

function withHiddenPreState(callback) {
  if (existsSync(hiddenPrePath)) {
    throw new Error(
      `${hiddenPrePath} already exists. Remove the stale backup before publishing.`
    );
  }

  renameSync(prePath, hiddenPrePath);

  try {
    callback();
  } finally {
    if (existsSync(hiddenPrePath)) {
      renameSync(hiddenPrePath, prePath);
    }
  }
}

function runCommand(command, args, env = process.env) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    env,
    stdio: 'inherit',
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} exited with ${result.status}`
    );
  }
}

function isMainModule() {
  const entrypoint = process.argv[1];

  return (
    !!entrypoint && path.resolve(entrypoint) === fileURLToPath(import.meta.url)
  );
}

function parseFlagValue(argv, flag) {
  const index = argv.indexOf(flag);
  if (index !== -1) return argv[index + 1] ?? '';
  const prefix = `${flag}=`;
  const inline = argv.find((arg) => arg.startsWith(prefix));
  return inline ? inline.slice(prefix.length) : '';
}

function parseIntOption(raw, name, { min = 0 } = {}) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new Error(
      `Invalid ${name}: "${raw}". Expected an integer >= ${min}.`
    );
  }
  return value;
}

if (isMainModule()) {
  try {
    const argv = process.argv.slice(2);
    const dryRun = argv.includes('--dry-run');
    const syncOnly = argv.includes('--sync-dist-tags');
    const expectedVersion = parseFlagValue(argv, '--expected-version');
    const verifyAttempts = parseIntOption(
      parseFlagValue(argv, '--verify-attempts') ||
        process.env.NPM_DIST_TAG_VERIFY_ATTEMPTS,
      '--verify-attempts',
      { min: 1 }
    );
    const verifyDelayMs = parseIntOption(
      parseFlagValue(argv, '--verify-delay-ms') ||
        process.env.NPM_DIST_TAG_VERIFY_DELAY_MS,
      '--verify-delay-ms',
      { min: 0 }
    );
    const verifyOptions = {
      ...(verifyAttempts === undefined ? {} : { verifyAttempts }),
      ...(verifyDelayMs === undefined ? {} : { verifyDelayMs }),
    };

    if (isPublishDisabled() && !dryRun) {
      console.log(
        'Package publishing is disabled for this repository. Skipping npm publish for Version PR workflow testing.'
      );
      process.exit(0);
    }

    const channel = resolveReleaseChannel({ argv });

    if (syncOnly) {
      if (!dryRun) ensureNpmAuth();
      syncAndVerifyDistTags({
        channel,
        dryRun,
        expectedVersion: expectedVersion || undefined,
        ...verifyOptions,
      });
      process.exit(0);
    }

    getReleasePlan(channel);

    if (channel === 'beta') {
      runBetaRelease(verifyOptions);
    } else {
      runCommand('pnpm', ['release']);
      syncAndVerifyDistTags({
        channel: 'latest',
        expectedVersion: readPackageVersion('platejs'),
        ...verifyOptions,
      });
    }
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}
