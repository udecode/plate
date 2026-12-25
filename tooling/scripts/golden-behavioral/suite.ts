import type { GoldenTestCase } from './helpers';
import { registerCollabReactGoldenCases } from './suite-collab-react';
import { registerCoreGoldenCases } from './suite-core';
import { registerHistoryAuthoredGoldenCases } from './suite-history-authored';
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
  registerHistoryAuthoredGoldenCases(add);
  registerPlatformGoldenCases(add);
  registerCollabReactGoldenCases(add);

  return cases;
}
