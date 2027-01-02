#!/usr/bin/env node
// CLI entrypoint and public barrel for beta release CI commands.
import { pathToFileURL } from 'node:url';

import {
  buildVersionPrBody,
  planBetaRelease,
  setOutputs,
} from './beta-release-ci-plan.mjs';
import {
  finalizeBetaTags,
  parseFinalizeArgs,
} from './beta-release-ci-tags.mjs';
import {
  runBetaPublish,
  runBetaSyncReleaseIndex,
  runBetaVersion,
} from './beta-release-ci-version.mjs';
import { makeRunner } from './beta-release.mjs';

export { buildVersionPrBody };

const USAGE = `Usage: node tooling/scripts/beta-release-ci.mjs <plan | version | publish | sync-release-index | finalize-tags>`;

export function runBetaReleaseCi(
  argv,
  {
    env = process.env,
    error: writeError = console.error,
    log = console.info,
    runner = makeRunner(),
  } = {}
) {
  const [command, ...rest] = argv;
  try {
    if (command === 'plan') {
      const plan = planBetaRelease({ env, runner });
      setOutputs(plan, env.GITHUB_OUTPUT);
      log(JSON.stringify(plan, null, 2));
      if (plan.stuck === 'true') {
        writeError(`::warning::${plan.reason}`);
      }
      return 0;
    }
    if (command === 'version') {
      return runBetaVersion({ env, runner });
    }
    if (command === 'publish') {
      return runBetaPublish({ env, runner });
    }
    if (command === 'sync-release-index') {
      return runBetaSyncReleaseIndex({ env, runner });
    }
    if (command === 'finalize-tags' || command === 'finalize-beta-tag') {
      const { dryRun, version } = parseFinalizeArgs(rest);
      const summary = finalizeBetaTags({
        dryRun,
        env,
        runner,
        version: version || undefined,
      });
      log(JSON.stringify(summary, null, 2));
      return 0;
    }
    writeError(USAGE);
    return 2;
  } catch (error) {
    writeError(`beta-release-ci ${command}: ${error.message}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = runBetaReleaseCi(process.argv.slice(2));
}
