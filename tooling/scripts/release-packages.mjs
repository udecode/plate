#!/usr/bin/env node

import { existsSync, renameSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  readBetaPreState,
  validateBetaPreState,
} from './guard-beta-pre-release.mjs';
import {
  isPrereleaseVersion,
  planDistTagSync,
  syncAndVerifyDistTags,
} from './release-packages-dist-tags.mjs';
import {
  ensureNpmAuth,
  readPackageVersion,
  repoRoot,
  runCommand,
} from './release-packages-npm.mjs';

export { isPrereleaseVersion, planDistTagSync, syncAndVerifyDistTags };

const prePath = path.join(repoRoot, '.changeset/pre.json');
const hiddenPrePath = path.join(
  repoRoot,
  '.changeset/pre.json.beta-publish-backup'
);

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

function getReleasePlan(channel) {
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
