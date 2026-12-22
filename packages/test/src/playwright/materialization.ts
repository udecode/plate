import { expect, type Locator } from '@playwright/test';

import { evaluateBrowserOp } from './browser-ops';
import { getFastPollIntervals, READY_TIMEOUT_MS } from './constants';
import type { BrowserDOMPathOptions } from './types';

export const scrollTextPathIntoViewAndCheckMaterialized = (
  root: Locator,
  path: number[],
  options: BrowserDOMPathOptions = {}
) =>
  evaluateBrowserOp(root, {
    align: options.align,
    op: 'scrollAndCheckMaterialized',
    path,
  });

export const waitForTextPathMaterialized = async (
  root: Locator,
  path: number[],
  options: BrowserDOMPathOptions = {}
) => {
  await expect
    .poll(
      () => scrollTextPathIntoViewAndCheckMaterialized(root, path, options),
      {
        intervals: getFastPollIntervals(),
        timeout: options.timeoutMs ?? READY_TIMEOUT_MS,
      }
    )
    .toBe(true);
};
