#!/usr/bin/env node
import { pathToFileURL } from 'node:url';

import {
  hasCommitsAhead,
  isPrPinnedToGreen,
  majorChangesetsAt,
  primeReleaseBlobs,
  unreleasedChangesetsAt,
  versionAt,
} from './beta-release-blobs.mjs';
import {
  checkNpmPackagePublished,
  checkNpmPublished,
  missingTagStatus,
  published,
  publishedFacts,
  releaseDue,
  versionPr,
} from './beta-release-due.mjs';
import {
  BETA,
  commonDir,
  fetchGreenRef,
  fetchNext,
  fetchTag,
  GREEN_REF,
  greenTipMarker,
  isChannelVersion,
  LEGACY_GREEN_REF,
  makeRunner,
  PACKAGE,
  PRO_GREEN_REF,
  RELEASE_BRANCH,
  RELEASE_CHANNEL,
  REPO,
  STABLE,
  syncOriginRefs,
  tagOf,
  tagRef,
  VERSION_BRANCH,
} from './beta-release-git.mjs';
import { appendLocalCiEvent, readLocalCiEvents } from './local-ci-store.mjs';

export {
  BETA,
  checkNpmPackagePublished,
  checkNpmPublished,
  fetchGreenRef,
  fetchNext,
  fetchTag,
  GREEN_REF,
  greenTipMarker,
  hasCommitsAhead,
  isChannelVersion,
  isPrPinnedToGreen,
  LEGACY_GREEN_REF,
  majorChangesetsAt,
  makeRunner,
  missingTagStatus,
  PACKAGE,
  primeReleaseBlobs,
  PRO_GREEN_REF,
  published,
  publishedFacts,
  RELEASE_BRANCH,
  RELEASE_CHANNEL,
  releaseDue,
  REPO,
  STABLE,
  syncOriginRefs,
  tagOf,
  tagRef,
  unreleasedChangesetsAt,
  VERSION_BRANCH,
  versionAt,
  versionPr,
};

const USAGE = `Usage: node tooling/scripts/beta-release.mjs <command>
  due              print whether a beta is due and why, as JSON
  trigger [--manual | --auto | --sync | --sync-tags] [--dry]
                   dispatch release.yml for origin's refs/pstack/local-ci-green-packages
                   (--manual by default; --sync-tags repairs dist-tags, git tags,
                   and missing GitHub pre-release without requiring green ref)
  wake             trigger the hands-free beta workflow when green changesets
                   clear the cooldown, or sync the version PR to a newer green tip`;

const WAKE_GAP_MS = 30 * 60_000;
const SYNC_GAP_MS = 30 * 60_000;

const usage = (message, error = console.error) => {
  error(`${message}\n${USAGE}`);
  return 2;
};

const dispatchReleaseWorkflow = (runner, mode, branch = RELEASE_BRANCH) =>
  runner.out('gh', [
    'workflow',
    'run',
    'release.yml',
    '--repo',
    REPO,
    '--ref',
    branch,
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
    error(`origin has no ${GREEN_REF} commit on ${RELEASE_BRANCH} to release.`);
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
