import { GlobalRegistrator } from '@happy-dom/global-registrator';

import { runVnextP0Regressions } from './p0-regressions';
import { buildGoldenSuite } from './suite';
import { createVnextDriver } from './vnext-driver';

GlobalRegistrator.register();

const targetArg =
  process.argv
    .find((a) => a.startsWith('--target='))
    ?.slice('--target='.length) ?? 'auto';

const VALID_TARGETS = new Set(['auto', 'vnext']);
if (!VALID_TARGETS.has(targetArg)) {
  console.error(
    `[golden-behavioral] Unknown --target=${targetArg} (expected one of: auto, vnext)`
  );
  process.exit(1);
}

const drivers = [createVnextDriver()];

const suite = buildGoldenSuite();
let totalPassed = 0;
let totalFailed = 0;
const failures: string[] = [];

const startMs = performance.now();

for (const driver of drivers) {
  let driverPassed = 0;
  let driverFailed = 0;

  for (const tc of suite) {
    try {
      await tc.run(driver);
      driverPassed += 1;
      totalPassed += 1;
    } catch (error) {
      driverFailed += 1;
      totalFailed += 1;
      const msg = error instanceof Error ? error.message : String(error);
      failures.push(`[${driver.name}] ${tc.group} :: ${tc.name} -> ${msg}`);
    }
  }

  console.log(
    `[golden-behavioral] driver=${driver.name} passed=${driverPassed}/${suite.length} failed=${driverFailed}`
  );
}

// Run dedicated vNext P0 security/core/DOM/React regression suite (all 23 third-eye audit invariants)
const p0 = await runVnextP0Regressions();
totalPassed += p0.passed;
totalFailed += p0.failed.length;
for (const f of p0.failed) failures.push(f);
console.log(
  `[golden-behavioral] p0-regressions passed=${p0.passed}/${p0.passed + p0.failed.length} failed=${p0.failed.length}`
);

const elapsedMs = Math.round(performance.now() - startMs);
console.log(
  `[golden-behavioral] total=${totalPassed}/${totalPassed + totalFailed} elapsed=${elapsedMs}ms`
);

if (failures.length > 0) {
  console.error('\nGolden Behavioral Suite failures:');
  for (const f of failures.slice(0, 30)) {
    console.error(`  - ${f}`);
  }
  process.exit(1);
}
process.exit(0);
