import { expect, type Locator, type Page } from '@playwright/test';

import {
  BROWSER_HANDLE_KEY,
  FAST_POLL_OPTIONS,
  getFastPollIntervals,
} from './constants';
import { clickTextOffset } from './dom-text-actions';
import type { BrowserEditorHarness, BrowserScenarioStep } from './types';

export const formatThrownValue = (value: unknown): string => {
  if (value instanceof Error) return value.message;
  if (typeof value === 'string') return value;

  try {
    return JSON.stringify(value) ?? 'Unknown error';
  } catch {
    return 'Unserializable error';
  }
};

export const evaluateEditorHandle = <T>(
  root: Locator,
  method: string,
  args: readonly unknown[],
  options?: { optional?: boolean; returnLastCommit?: boolean }
): Promise<T> =>
  root.evaluate(
    (element, payload) => {
      const handle = (element as Record<string, any>)[payload.key];
      const fn = handle?.[payload.method];

      if (typeof fn !== 'function') {
        if (payload.optional) return null;
        throw new Error(
          `This editor surface does not expose ${payload.method}`
        );
      }

      const result = fn.apply(handle, payload.args);

      if (payload.returnLastCommit) {
        const commit = handle.getLastCommit?.() as {
          tags?: readonly string[];
          version?: number;
        } | null;

        return commit
          ? { tags: commit.tags, version: commit.version }
          : undefined;
      }

      return result;
    },
    {
      args,
      key: BROWSER_HANDLE_KEY,
      method,
      optional: options?.optional ?? false,
      returnLastCommit: options?.returnLastCommit ?? false,
    }
  ) as Promise<T>;

export const activateShellStep = async (
  page: Page,
  root: Locator,
  step: Extract<BrowserScenarioStep, { kind: 'activateShell' }>
) => {
  const shell = page.getByRole('button', { name: step.buttonName });

  await shell.focus();
  await expect(shell).toBeFocused();
  await shell.press('Enter');
  await expect(shell).toHaveCount(0);
  await expect
    .poll(
      () => evaluateEditorHandle(root, 'getSelection', [], { optional: true }),
      FAST_POLL_OPTIONS
    )
    .toEqual(step.expectedSelection);
};

export const captureNodeKeyStep = async (
  root: Locator,
  capturedNodeKeys: Map<string, string>,
  step: Extract<BrowserScenarioStep, { kind: 'captureNodeKey' }>
) => {
  const nodeKey = await evaluateEditorHandle<string | null>(
    root,
    'getNodeKey',
    [step.path]
  );

  if (!nodeKey) {
    throw new Error(`Could not capture node key for ${step.path.join('.')}`);
  }

  capturedNodeKeys.set(step.name, nodeKey);
};

export const executeDoubleClickTextOffset = async (
  page: Page,
  root: Locator,
  getHarness: () => BrowserEditorHarness,
  step: Extract<BrowserScenarioStep, { kind: 'doubleClickTextOffset' }>
) => {
  if (step.selectedText === undefined) {
    await clickTextOffset(root, step.path, step.offset, { clickCount: 2 });
    return;
  }

  const retryDelayMs = 650;
  let lastError: unknown = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    await clickTextOffset(root, step.path, step.offset, { clickCount: 2 });

    try {
      await expect
        .poll(() => getHarness().get.selectedText(), {
          intervals: getFastPollIntervals(),
          timeout: 1500,
        })
        .toBe(step.selectedText);
      lastError = null;
      break;
    } catch (error) {
      lastError = error;

      // Firefox can fold rapid repeated double-click attempts into one
      // multi-click gesture. Wait past that window before retrying.
      if (attempt < 2) {
        await root.page().waitForTimeout(retryDelayMs);
      }
    }
  }

  if (lastError) {
    const [
      displayedSelection,
      windowSelectionText,
      selectedText,
      selection,
      domSelection,
    ] = await Promise.all([
      getHarness().selection.displayed(),
      page.evaluate(() => window.getSelection()?.toString() ?? ''),
      getHarness().get.selectedText(),
      getHarness().selection.get(),
      getHarness().get.domSelection(),
    ]);

    throw new Error(
      `Double-click text selection did not settle on ${JSON.stringify(
        step.selectedText
      )}.\nSelected text: ${JSON.stringify(
        selectedText
      )}\nWindow selection text: ${JSON.stringify(
        windowSelectionText
      )}\nSelection: ${JSON.stringify(
        selection
      )}\nDOM selection: ${JSON.stringify(
        domSelection
      )}\nDisplayed selection: ${JSON.stringify(
        displayedSelection
      )}\n${formatThrownValue(lastError)}`
    );
  }
};
