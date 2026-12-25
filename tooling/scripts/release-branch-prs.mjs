#!/usr/bin/env node

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { requireRepository, runGh } from './release-branch-git.mjs';
import {
  createMainToNextBetaPreState,
  syncMainToNextDirect,
  verifyMainToNextSyncMergeCommit,
} from './release-branch-sync.mjs';

export { createMainToNextBetaPreState };

const stableVersionPattern = /^\d+\.\d+\.\d+$/;

function getStableVersion(version) {
  const stableVersion = String(version ?? '').split('-')[0];

  if (!stableVersionPattern.test(stableVersion)) {
    throw new Error(`Invalid package version: ${JSON.stringify(version)}`);
  }

  return stableVersion;
}

function buildPromotePullRequest({ version }) {
  const stableVersion = getStableVersion(version);

  return {
    base: 'main',
    body: [
      `Promotes v${stableVersion} from beta to stable.`,
      '',
      'Merging this PR publishes Plate packages to npm with the `latest` tag.',
      '',
      '**Merge with `Create a merge commit`**. Do not squash or rebase; this is required for branch ancestry, not a style preference. If GitHub shows multiple merge buttons, choose `Create a merge commit`.',
      '',
      'After this PR lands:',
      '',
      '1. Wait for `release.yml` on `main`.',
      '2. Run the `release-lanes` sync mode to sync `main` directly into `next`, re-enter beta when needed, and verify the beta lane.',
      '3. Do not wait for a generated `main -> next` sync PR; release-lanes owns that deterministic metadata repair loop.',
    ].join('\n'),
    head: 'next',
    title: `chore: promote v${stableVersion} to stable`,
  };
}

function createOrUpdatePromotePullRequest({
  dryRun = false,
  env = process.env,
  version,
} = {}) {
  const repository = requireRepository(env);
  const pullRequest = buildPromotePullRequest({ version });
  const existing = runGh(
    [
      'pr',
      'list',
      '--base',
      pullRequest.base,
      '--head',
      pullRequest.head,
      '--state',
      'open',
      '--repo',
      repository,
      '--json',
      'number',
      '--jq',
      '.[0].number // empty',
    ],
    { capture: true, dryRun }
  );

  if (existing) {
    runGh(
      [
        'pr',
        'edit',
        existing,
        '--repo',
        repository,
        '--title',
        pullRequest.title,
        '--body',
        pullRequest.body,
      ],
      { dryRun }
    );
    console.log(`Updated promote PR #${existing}.`);
    return { action: 'updated', number: existing };
  }

  runGh(
    [
      'pr',
      'create',
      '--base',
      pullRequest.base,
      '--head',
      pullRequest.head,
      '--repo',
      repository,
      '--title',
      pullRequest.title,
      '--body',
      pullRequest.body,
    ],
    { dryRun }
  );
  console.log('Created promote PR.');

  return { action: 'created' };
}

function readOption(args, name) {
  const index = args.indexOf(name);

  if (index === -1) {
    const inline = args.find((arg) => arg.startsWith(`${name}=`));

    return inline ? inline.slice(name.length + 1) : undefined;
  }

  return args[index + 1];
}

function isMainModule() {
  const entrypoint = process.argv[1];

  return (
    !!entrypoint && path.resolve(entrypoint) === fileURLToPath(import.meta.url)
  );
}

if (isMainModule()) {
  try {
    const [command, ...args] = process.argv.slice(2);
    const dryRun = args.includes('--dry-run');

    if (command === 'promote') {
      createOrUpdatePromotePullRequest({
        dryRun,
        version: readOption(args, '--version'),
      });
    } else if (command === 'sync-main-to-next') {
      syncMainToNextDirect({ dryRun, push: args.includes('--push') });
    } else if (command === 'verify-main-to-next-sync') {
      verifyMainToNextSyncMergeCommit({
        commit: readOption(args, '--commit') ?? 'HEAD',
      });
    } else {
      throw new Error(
        'Usage: release-branch-prs.mjs <promote --version x.y.z | sync-main-to-next [--push] | verify-main-to-next-sync> [--dry-run]'
      );
    }
  } catch (error) {
    console.error(`::error::${error.message}`);
    process.exit(1);
  }
}
