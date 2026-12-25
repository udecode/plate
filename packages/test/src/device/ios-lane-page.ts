import { expect } from '@playwright/test';

import type { EditorRoot } from '../playwright/types';
import type { RunnerCommand, RunnerReply } from './ios';
import type { DevicePoint, DeviceQuery, DeviceToolbar } from './lane-types';
import type { InspectorPage } from './webkit';

type SerialPattern = string | { flags: string; source: string };

type SerialQuery =
  | { button: SerialPattern; within?: SerialQuery }
  | { css: string; index?: number; within?: SerialQuery }
  | { menuItem: SerialPattern }
  | { testId: string }
  | { text: string }
  | { toolbar: DeviceToolbar };

const serialPattern = (pattern: RegExp | string): SerialPattern =>
  typeof pattern === 'string'
    ? pattern
    : { flags: pattern.flags, source: pattern.source };

const serialQuery = (query: DeviceQuery): SerialQuery => {
  if ('toolbar' in query || 'testId' in query || 'text' in query) return query;
  if ('menuItem' in query) return { menuItem: serialPattern(query.menuItem) };

  const within = query.within && { within: serialQuery(query.within) };

  if ('button' in query) {
    return { button: serialPattern(query.button), ...within };
  }
  return { css: query.css, index: query.index, ...within };
};

// Runs in the page.
const findElement = async (query: SerialQuery): Promise<Element> => {
  const normalize = (text: string | null) =>
    (text ?? '').replaceAll('\uFEFF', '').replaceAll(/\s+/g, ' ').trim();
  const matchesPattern = (name: string, pattern: SerialPattern) =>
    typeof pattern === 'string'
      ? name.toLowerCase().includes(pattern.toLowerCase())
      : new RegExp(pattern.source, pattern.flags).test(name);
  const accessibleName = (element: Element) =>
    normalize(element.getAttribute('aria-label') ?? element.textContent);
  const openMenu = (element: Element) =>
    !element.hasAttribute('hidden') &&
    element.getAttribute('data-state') !== 'closed' &&
    !element.hasAttribute('data-closed') &&
    element.getClientRects().length > 0;
  const match = (current: SerialQuery, scope: ParentNode): Element | null => {
    if ('toolbar' in current) {
      return scope.querySelector(
        current.toolbar === 'keyboard'
          ? '[data-slot="keyboard-toolbar"]'
          : '[data-slot="fixed-toolbar"]'
      );
    }
    if ('menuItem' in current) {
      const menus = [...scope.querySelectorAll('[role="menu"]')].filter(
        openMenu
      );

      for (const menu of menus) {
        const found = [
          ...menu.querySelectorAll(
            '[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"],button,[role="button"]'
          ),
        ].find((element) =>
          matchesPattern(accessibleName(element), current.menuItem)
        );

        if (found) return found;
      }
      return null;
    }

    if ('testId' in current) {
      return scope.querySelector(
        `[data-test-id="${CSS.escape(current.testId)}"]`
      );
    }
    if ('text' in current) {
      const expected = normalize(current.text);
      const exact = (element: Element) =>
        normalize(element.textContent) === expected;

      return (
        [...scope.querySelectorAll('body *')].find(
          (element) => exact(element) && ![...element.children].some(exact)
        ) ?? null
      );
    }

    const inner = current.within ? match(current.within, scope) : scope;

    if (!inner) return null;
    if ('css' in current) {
      return inner.querySelectorAll(current.css)[current.index ?? 0] ?? null;
    }

    return (
      [...inner.querySelectorAll('button,[role="button"]')].find((element) =>
        matchesPattern(accessibleName(element), current.button)
      ) ?? null
    );
  };
  for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
    const element = match(query, document);

    if (element) return element;
    await new Promise((resolveWait) => {
      setTimeout(resolveWait, 50);
    });
  }
  throw new Error(`No element matches ${JSON.stringify(query)} within 30 s`);
};

// Runs in the page. Safari's client rects already follow the scroll that the
// keyboard makes, where the visual viewport's offset would count it again, so
// an unzoomed page's CSS point is its web view point below the inset.
const assertUnzoomed = () => {
  const scale = window.visualViewport?.scale ?? 1;

  if (scale !== 1) {
    throw new Error(
      `The iPhone lane touches only an unzoomed page; the scale is ${scale}.`
    );
  }
};

const CALIBRATION_LABEL = 'plate-device-calibration';

// Runs in the page.
const placeMarker = (label: string) => {
  let marker = document.getElementById(label);

  if (!marker) {
    marker = document.createElement('div');
    marker.id = label;
    marker.setAttribute('role', 'img');
    marker.setAttribute('aria-label', label);
    marker.style.cssText =
      'position:fixed;left:8px;top:8px;width:24px;height:24px;pointer-events:none';
    document.body.append(marker);
  }

  const rect = marker.getBoundingClientRect();

  return { x: rect.left, y: rect.top };
};

const argument = (value: unknown) => JSON.stringify(value) ?? 'undefined';

// A load would find the old document complete, so the old document carries a
// mark the new one lacks.
const loadedHttpPageHref = `!window.__plateDeviceLeft && document.readyState === 'complete' && /^https?:$/.test(location.protocol) ? location.href : ''`;

// Runs in the page.
const settleViewport = () =>
  new Promise<void>((resolve, reject) => {
    const read = () =>
      [
        window.scrollX,
        window.scrollY,
        window.visualViewport?.offsetTop,
        window.visualViewport?.height,
        window.visualViewport?.scale,
      ].join();
    let last = read();
    let stable = 0;
    let frame = 0;
    const timer = window.setTimeout(() => {
      window.cancelAnimationFrame(frame);
      reject(new Error('The viewport did not settle.'));
    }, 2000);
    const sample = () => {
      const next = read();

      stable = next === last ? stable + 1 : 0;
      last = next;
      if (stable < 3) {
        frame = window.requestAnimationFrame(sample);
        return;
      }
      window.clearTimeout(timer);
      resolve();
    };

    frame = window.requestAnimationFrame(sample);
  });

export const assertIosUnzoomed = (page: InspectorPage): Promise<void> =>
  page.evaluate(`(${assertUnzoomed.toString()})()`);

export const findIosElement = (
  inspector: InspectorPage,
  query: DeviceQuery
): EditorRoot => ({
  evaluate: (pageFunction, arg) =>
    inspector.evaluate(
      `(${findElement.toString()})(${argument(serialQuery(query))}).then((element) => (${pageFunction.toString()})(element, ${argument(arg)}))`
    ),
});

export const loadIosPage = async (
  page: InspectorPage,
  url: string
): Promise<string> => {
  const target = new URL(url).href;
  let landedHref = '';

  await page.evaluate('window.__plateDeviceLeft = true', 5000).catch(() => {});
  await page
    .evaluate(`location.assign(${argument(target)})`, 5000)
    .catch(() => {});
  await expect
    .poll(
      async () => {
        const href = await page
          .evaluate<string>(loadedHttpPageHref, 5000)
          .catch(() => '');

        landedHref = href;
        return Boolean(href);
      },
      { message: `Safari never loaded ${target}.`, timeout: 60_000 }
    )
    .toBe(true);
  return landedHref;
};

// The runner's frame of an element lags while the keyboard scrolls the page,
// so the inset is measured on a page with no editor, and only once the marker
// reads the same on both sides of the frame query.
export const measureIosInset = async (
  page: InspectorPage,
  send: (command: RunnerCommand) => Promise<RunnerReply>
): Promise<DevicePoint> => {
  const measure = () =>
    page.evaluate<DevicePoint>(
      `(${placeMarker.toString()})(${argument(CALIBRATION_LABEL)})`
    );

  await assertIosUnzoomed(page);
  for (let attempt = 0; attempt < 10; attempt++) {
    const before = await measure();
    const frame = await send({ action: 'frame', label: CALIBRATION_LABEL });
    const after = await measure();

    if (before.x === after.x && before.y === after.y) {
      await page.evaluate(
        `document.getElementById(${argument(CALIBRATION_LABEL)}).remove()`
      );
      return { x: (frame.x ?? 0) - after.x, y: (frame.y ?? 0) - after.y };
    }
  }
  throw new Error(
    'The visual viewport kept moving while the lane measured the page origin.'
  );
};

export const settleIosViewport = (page: InspectorPage): Promise<void> =>
  page.evaluate(`(${settleViewport.toString()})()`);
