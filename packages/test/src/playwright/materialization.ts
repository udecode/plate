import { expect, type Locator } from '@playwright/test';

import {
  BROWSER_HANDLE_KEY,
  FAST_POLL_INTERVALS,
  READY_TIMEOUT_MS,
} from './constants';
import type { BrowserDOMPathOptions } from './types';

export const scrollTextPathIntoViewAndCheckMaterialized = async (
  root: Locator,
  path: number[],
  options: BrowserDOMPathOptions = {}
) =>
  root.evaluate(
    (
      element: HTMLElement,
      {
        align,
        key,
        path: innerPath,
      }: {
        align: BrowserDOMPathOptions['align'];
        key: string;
        path: number[];
      }
    ) => {
      const handle = (element as Record<string, any>)[key];

      handle?.scrollPathIntoView?.(innerPath, align ?? 'center');

      const nodeKey = handle?.getNodeKey?.(innerPath);
      if (
        nodeKey &&
        element.querySelector(
          `[data-editor-node="text"][data-editor-node-key="${nodeKey}"]`
        )
      ) {
        return true;
      }

      return !!element.querySelector(
        `[data-editor-node="text"][data-editor-path="${innerPath.join(',')}"]`
      );
    },
    { align: options.align, key: BROWSER_HANDLE_KEY, path }
  );

export const waitForTextPathMaterialized = async (
  root: Locator,
  path: number[],
  options: BrowserDOMPathOptions = {}
) => {
  await expect
    .poll(
      () => scrollTextPathIntoViewAndCheckMaterialized(root, path, options),
      {
        intervals: FAST_POLL_INTERVALS,
        timeout: options.timeoutMs ?? READY_TIMEOUT_MS,
      }
    )
    .toBe(true);
};
