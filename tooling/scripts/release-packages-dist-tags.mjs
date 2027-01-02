import {
  readFixedPackages,
  readNpmDistTags,
  runCommand,
} from './release-packages-npm.mjs';

const PRERELEASE_RE = /-/u;

export function isPrereleaseVersion(version) {
  return typeof version === 'string' && PRERELEASE_RE.test(version);
}

/**
 * Compute required `npm dist-tag add` updates and invariant failures across
 * every fixed release package (`platejs`, `plitejs`, `@platejs/cli`,
 * `@platejs/playwright`) so `@platejs/cli` and `platejs` dist-tags never drift on
 * beta or GA promotion.
 *
 * - On `beta`: every fixed package must publish `beta === expectedVersion`,
 *   packages with a non-prerelease `latest` (e.g. `platejs@53.x`, `plitejs`)
 *   must never have `latest` overwritten with a prerelease, and prerelease-only
 *   packages whose `latest` is already a prerelease (e.g. `@platejs/cli`,
 *   `@platejs/playwright`) advance `latest` to `expectedVersion` so `npx @platejs/cli`
 *   never stalls on an old beta.
 * - On `latest` (GA): every fixed package must have `latest === expectedVersion`
 *   (non-prerelease). Any lagging package is queued for `npm dist-tag add`.
 */
export function planDistTagSync({
  channel,
  distTagsByPackage,
  expectedVersion,
  packages,
  stableLatestPackages = new Set(['platejs']),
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
