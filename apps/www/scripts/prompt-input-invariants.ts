import {
  runCalibrations,
  runRuntimeChecks,
} from './prompt-input-invariants/runtime-checks';
import {
  type CheckFn,
  runStaticChecks,
  type Violation,
} from './prompt-input-invariants/static-checks';

const light = process.argv.includes('--light');
const caseArg = process.argv.find((arg) => arg.startsWith('--case='));
const caseFilter = caseArg ? caseArg.slice('--case='.length) : null;

const violations: Violation[] = [];
const lawCounts = new Map<string, number>();

const check: CheckFn = (law, caseId, condition, detail, fix) => {
  if (caseFilter && !caseId.includes(caseFilter) && !law.includes(caseFilter)) {
    return;
  }
  lawCounts.set(law, (lawCounts.get(law) ?? 0) + 1);
  if (!condition) {
    violations.push({ caseId, detail, fix, law });
  }
};

runStaticChecks(check);
runRuntimeChecks(check);
const calibrationCount = runCalibrations();

const totalChecks = [...lawCounts.values()].reduce((a, b) => a + b, 0);
if (violations.length > 0) {
  for (const v of violations) {
    console.error(`[${v.law}] ${v.caseId}: ${v.detail}\n  fix: ${v.fix}`);
  }
  process.exit(1);
}

console.log(
  `prompt-input-invariants: ok (${totalChecks} checks across ${lawCounts.size} laws, ${calibrationCount}/${calibrationCount} calibrations passed, ${light ? 'light' : 'full'})`
);
