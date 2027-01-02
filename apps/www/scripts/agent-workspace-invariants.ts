import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  AGENT_APP_SHELL_LAWS,
  recordAgentBehaviorChecks,
  runAgentAppStaticChecks,
  startAgentBehaviorProofs,
} from './agent-workspace-invariants/agent-app-checks';
import { createInvariantRunner } from './agent-workspace-invariants/harness';
import { runHydrationInvariants } from './agent-workspace-invariants/hydration-invariants';
import { runLightChromeBoundaryChecks } from './agent-workspace-invariants/import-graph';

const light = process.argv.includes('--light');
const caseArg = process.argv.find((arg) => arg.startsWith('--case='));
const caseFilter = caseArg ? caseArg.slice('--case='.length) : null;

const EDITOR_DIR = resolve(
  import.meta.dir,
  '../src/registry/components/editor'
);
const REPO_ROOT = resolve(import.meta.dir, '../../..');
const AGENT_APP_DIR = resolve(REPO_ROOT, 'private-apps/agent');
const AGENT_SRC_DIR = resolve(AGENT_APP_DIR, 'src');
const HAS_AGENT_APP = existsSync(AGENT_SRC_DIR);

const { check, lawCounts, violations } = createInvariantRunner(caseFilter);

const behaviorProofsPromise = HAS_AGENT_APP
  ? startAgentBehaviorProofs(REPO_ROOT, AGENT_APP_DIR, caseFilter)
  : null;

runLightChromeBoundaryChecks(check, EDITOR_DIR);
const hydrationPromise = runHydrationInvariants(check, { light });

const { runAgentSourceScannerCalibration, scanAgentSourceViolations } =
  await import('./agent-workspace-invariants/agent-source-scanner');

runAgentSourceScannerCalibration(check);

if (HAS_AGENT_APP) {
  runAgentAppStaticChecks(check, {
    agentSrcDir: AGENT_SRC_DIR,
    scanAgentSourceViolations,
  });
}

await hydrationPromise;

if (behaviorProofsPromise) {
  recordAgentBehaviorChecks(check, await behaviorProofsPromise);
}

const REQUIRED_LAWS = [
  'light-chrome-transitive-boundary',
  'calibration-transitive-import-walker',
  'calibration-hydration-oracle',
  'calibration-agent-app-shell-detectors',
  'cached-preview-never-confirmed',
  'monotonic-confirmed-version',
  'dirty-flag-monotonic',
  'dirty-document-never-overwritten',
  'lower-version-triggers-stale-write',
  'persist-queue-fifo-after-error',
  ...(HAS_AGENT_APP ? AGENT_APP_SHELL_LAWS : []),
] as const;

if (!caseFilter) {
  for (const law of REQUIRED_LAWS) {
    if ((lawCounts.get(law) ?? 0) === 0) {
      violations.push({
        caseId: `reachability:${law}`,
        detail: `Invariant law "${law}" executed 0 checks.`,
        fix: 'Ensure every declared law executes at least one witness.',
        law: 'reachability',
      });
    }
  }
}

if (violations.length > 0) {
  for (const v of violations.slice(0, 20)) {
    console.error(
      `[agent-workspace-invariants:${v.law}] (${v.caseId})\n  ${v.detail}\n  Fix: ${v.fix}`
    );
  }
  process.exit(1);
}

const totalChecks = [...lawCounts.values()].reduce((a, b) => a + b, 0);
console.log(
  `agent-workspace-invariants: ok (${totalChecks} checks across ${lawCounts.size} laws${light ? ', light' : ''})`
);
