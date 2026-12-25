import { expect, type Page } from '@playwright/test';

import { FAST_POLL_OPTIONS } from './constants';
import type { BrowserNumberBudget, BrowserScenarioStep } from './types';

export const assertNumberBudget = (
  actual: number,
  expected:
    | BrowserNumberBudget
    | { exact?: number; max?: number; min?: number },
  label: string
) => {
  if (typeof expected === 'number') {
    expect(actual, label).toBe(expected);
    return;
  }

  if (
    expected.exact === undefined &&
    expected.min === undefined &&
    expected.max === undefined
  ) {
    throw new TypeError(`${label} budget must contain an expectation.`);
  }

  if (expected.exact !== undefined) {
    expect(actual, label).toBe(expected.exact);
  }
  if (expected.min !== undefined) {
    expect(actual, label).toBeGreaterThanOrEqual(expected.min);
  }
  if (expected.max !== undefined) {
    expect(actual, label).toBeLessThanOrEqual(expected.max);
  }
};

const measureVerticalDelta = (
  page: Page,
  baseSelector: string,
  targetSelector: string,
  mode: 'gap' | 'offset'
) =>
  page
    .locator(baseSelector)
    .first()
    .evaluate(
      (base, { mode: innerMode, targetSelector: selector }) => {
        const target = (innerMode === 'gap' ? base.ownerDocument : base)
          .querySelector(selector)
          ?.getBoundingClientRect();

        if (!target) {
          throw new Error(
            `Missing ${innerMode === 'gap' ? 'after' : 'inner'} element: ${selector}`
          );
        }

        const baseRect = base.getBoundingClientRect();

        return (
          target.top - (innerMode === 'gap' ? baseRect.bottom : baseRect.top)
        );
      },
      { mode, targetSelector }
    );

export const assertLocatorCount = async (
  page: Page,
  step: Extract<BrowserScenarioStep, { kind: 'assertLocatorCount' }>
) => {
  const locator = page.locator(step.selector);

  if (step.count !== undefined) {
    await expect(locator).toHaveCount(step.count);
    return;
  }

  await expect
    .poll(async () => {
      const count = await locator.count();

      if (step.min !== undefined && count < step.min) return false;
      if (step.max !== undefined && count > step.max) return false;

      return true;
    }, FAST_POLL_OPTIONS)
    .toBe(true);
};

export const assertLocatorCss = async (
  page: Page,
  step: Extract<BrowserScenarioStep, { kind: 'assertLocatorCss' }>
) => {
  const locator = page.locator(step.selector).nth(step.index ?? 0);

  if (step.value !== undefined) {
    await expect(locator).toHaveCSS(step.property, step.value);
  }
  if (step.notValue !== undefined) {
    await expect(locator).not.toHaveCSS(step.property, step.notValue);
  }
};

export const assertLocatorVerticalGap = async (
  page: Page,
  step: Extract<BrowserScenarioStep, { kind: 'assertLocatorVerticalGap' }>
) => {
  const gap = await measureVerticalDelta(
    page,
    step.beforeSelector,
    step.afterSelector,
    'gap'
  );
  assertNumberBudget(gap, step, 'locator vertical gap');
};

export const assertLocatorVerticalOffset = async (
  page: Page,
  step: Extract<BrowserScenarioStep, { kind: 'assertLocatorVerticalOffset' }>
) => {
  const offset = await measureVerticalDelta(
    page,
    step.selector,
    step.innerSelector,
    'offset'
  );
  assertNumberBudget(offset, step, 'locator vertical offset');
};

export const assertLocatorText = async (
  page: Page,
  step: Extract<BrowserScenarioStep, { kind: 'assertLocatorText' }>
) => {
  const locator = page.locator(step.selector).first();
  const getText = async () =>
    ((await locator.textContent()) ?? '').replace(/\uFEFF/g, '');

  if (step.text !== undefined) {
    await expect.poll(getText, FAST_POLL_OPTIONS).toBe(step.text);
  }
  if (step.contains !== undefined) {
    await expect.poll(getText, FAST_POLL_OPTIONS).toContain(step.contains);
  }
};

export const assertWindowSelectionText = async (
  page: Page,
  step: Extract<BrowserScenarioStep, { kind: 'assertWindowSelectionText' }>
) => {
  const text = await page.evaluate(
    () => window.getSelection()?.toString() ?? ''
  );

  if (step.notEmpty) {
    expect(text).not.toBe('');
  }
  if (step.text !== undefined) {
    expect(text).toBe(step.text);
  }
  if (step.contains !== undefined) {
    expect(text).toContain(step.contains);
  }
};
