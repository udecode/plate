import { expect } from '@playwright/test';

import { FAST_POLL_OPTIONS } from './constants';
import type {
  BrowserEditorHarness,
  BrowserSelectionContractExpectation,
} from './types';

/** Assert model, DOM, native, and visual selection expectations. */
export const assertBrowserSelectionContract = async (
  harness: BrowserEditorHarness,
  expected: BrowserSelectionContractExpectation
) => {
  if (expected.selection) {
    await harness.assert.selection(expected.selection);
  }

  if (expected.selectedText !== undefined) {
    await expect
      .poll(() => harness.get.selectedText(), FAST_POLL_OPTIONS)
      .toBe(expected.selectedText);
  }

  if (expected.domSelection) {
    await harness.assert.domSelection(expected.domSelection);
  }

  if (expected.domSelectionTarget) {
    await harness.assert.domSelectionTarget(expected.domSelectionTarget);
  }

  if (expected.hasVisibleSelection !== undefined) {
    await expect
      .poll(async () => {
        const selection = await harness.selection.displayed();

        return selection.hasVisibleSelection;
      }, FAST_POLL_OPTIONS)
      .toBe(expected.hasVisibleSelection);
  }

  if (expected.hasVisibleEditorSelection !== undefined) {
    await expect
      .poll(async () => {
        const selection = await harness.selection.displayed();

        return selection.hasVisibleEditorSelection;
      }, FAST_POLL_OPTIONS)
      .toBe(expected.hasVisibleEditorSelection);
  }

  if (expected.noDoubleSelectionHighlight) {
    await harness.assert.noDoubleSelectionHighlight();
  }
};
