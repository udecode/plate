import type { GoldenTestCase } from './helpers';
import { registerCoreGoldenCases } from './suite-core';
import { registerPlatformGoldenCases } from './suite-platform';
import { registerStateGoldenCases } from './suite-state';
import type { GoldenDriver } from './types';

export type { GoldenTestCase } from './helpers';

export function buildGoldenSuite(): GoldenTestCase[] {
  const cases: GoldenTestCase[] = [];
  const add = (
    group: string,
    name: string,
    run: (driver: GoldenDriver) => Promise<void> | void
  ) => {
    cases.push({ group, name, run });
  };

  registerCoreGoldenCases(add);
  registerStateGoldenCases(add);
  registerPlatformGoldenCases(add);

  return cases;
}
