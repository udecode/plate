import {
  type Browser,
  chromium,
  type Locator,
  type Page,
} from '@playwright/test';

import { recordBrowserRuntimeErrors } from '../playwright/runtime-errors';
import {
  chromeContentBounds,
  createDeviceTouch,
  pressBack,
  readKeyboard,
} from './android';
import { createAndroidKeyboard } from './android-lane-keyboard';
import type { DeviceDriver } from './lane-runtime';
import {
  type AndroidRunState,
  type DeviceQuery,
  TOOLBAR_SELECTORS,
} from './lane-types';

export type AndroidConnection = {
  browser: Browser;
  close: () => Promise<void>;
  page: Page;
  platform: 'android';
  state: AndroidRunState;
};

const sleep = (ms: number) =>
  new Promise((resolveSleep) => {
    setTimeout(resolveSleep, ms);
  });

/** Find the page for an owned DevTools target, waiting up to `attempts` polls. */
export const findOwnedPage = async (
  browser: Browser,
  targetId: string,
  attempts = 1
) => {
  for (let attempt = 0; attempt < attempts; attempt++) {
    for (const page of browser
      .contexts()
      .flatMap((context) => context.pages())) {
      const session = await page.context().newCDPSession(page);
      const { targetInfo } = (await session.send('Target.getTargetInfo')) as {
        targetInfo: { targetId: string };
      };

      await session.detach();
      if (targetInfo.targetId === targetId) return page;
    }
    await sleep(200);
  }

  throw new Error(`The owned DevTools target ${targetId} is gone.`);
};

export const connectAndroid = async (
  state: AndroidRunState
): Promise<AndroidConnection> => {
  const browser = await chromium.connectOverCDP(state.endpoint, {
    noDefaults: true,
  });
  const page = await findOwnedPage(browser, state.targetId);

  return {
    browser,
    close: () => browser.close(),
    page,
    platform: 'android',
    state,
  };
};

declare global {
  interface Window {
    __deviceCalibration?: {
      dpr: number;
      offsetLeft: number;
      offsetTop: number;
      scale: number;
      x: number;
      y: number;
    } | null;
  }
}

const OPEN_MENU =
  '[role="menu"]:not([hidden]):not([data-state="closed"]):not([data-closed]):visible';

const locate = (page: Page, query: DeviceQuery): Locator => {
  const scope = (within?: DeviceQuery): Locator | Page =>
    within ? locate(page, within) : page;

  if ('toolbar' in query) {
    return page.locator(TOOLBAR_SELECTORS[query.toolbar]).first();
  }
  if ('css' in query) {
    return scope(query.within)
      .locator(query.css)
      .nth(query.index ?? 0);
  }
  if ('testId' in query) return page.getByTestId(query.testId);
  if ('button' in query) {
    return scope(query.within)
      .getByRole('button', { name: query.button })
      .first();
  }
  if ('menuItem' in query) {
    const menu = page.locator(OPEN_MENU);

    return menu
      .getByRole('menuitem', { name: query.menuItem })
      .or(menu.getByRole('menuitemradio', { name: query.menuItem }))
      .or(menu.getByRole('menuitemcheckbox', { name: query.menuItem }))
      .or(menu.getByRole('button', { name: query.menuItem }))
      .first();
  }
  return page.getByText(query.text, { exact: true }).first();
};

export const createAndroidDriver = ({
  page,
  state,
}: {
  page: Page;
  state: AndroidRunState;
}): DeviceDriver => {
  const touch = createDeviceTouch(state.serial);
  let offset: { height: number; minY: number; x: number; y: number } | null =
    null;

  const toScreen = async (css: { x: number; y: number }) => {
    if (!offset) throw new Error('Open a page before touching its content.');

    const view = await page.evaluate(() => ({
      dpr: devicePixelRatio,
      height: visualViewport?.height ?? innerHeight,
      innerHeight,
      offsetLeft: visualViewport?.offsetLeft ?? 0,
      offsetTop: visualViewport?.offsetTop ?? 0,
      scale: visualViewport?.scale ?? 1,
    }));
    // Chrome's offline banner and hiding toolbar move the page top, while edge-to-edge bottom-bar retraction expands innerHeight without moving the top past compositor_view_holder.
    const top = Math.max(
      offset.minY,
      offset.y +
        (offset.height - Math.max(view.innerHeight, view.height)) * view.dpr
    );

    return {
      x: offset.x + (css.x - view.offsetLeft) * view.dpr * view.scale,
      y: top + (css.y - view.offsetTop) * view.dpr * view.scale,
    };
  };

  const calibrateContent = async () => {
    offset = null;

    const content = chromeContentBounds(state.serial);
    const calibration = await page.evaluate(async (bounds) => {
      const readViewport = () => ({
        dpr: devicePixelRatio,
        height: visualViewport?.height ?? innerHeight,
        offsetLeft: visualViewport?.offsetLeft ?? 0,
        offsetTop: visualViewport?.offsetTop ?? 0,
        scale: visualViewport?.scale ?? 1,
        width: visualViewport?.width ?? innerWidth,
      });
      let view = readViewport();
      let stableFrames = 0;
      let frame = 0;
      let timer = 0;

      try {
        await new Promise<void>((resolveReady, rejectReady) => {
          timer = window.setTimeout(() => {
            rejectReady(new Error('The calibration viewport did not settle.'));
          }, 2000);

          const sample = () => {
            const next = readViewport();

            stableFrames =
              document.visibilityState === 'visible' &&
              Object.values(next).every(Number.isFinite) &&
              next.dpr > 0 &&
              next.height > 0 &&
              next.scale > 0 &&
              next.width > 0 &&
              next.dpr === view.dpr &&
              next.height === view.height &&
              next.offsetLeft === view.offsetLeft &&
              next.offsetTop === view.offsetTop &&
              next.scale === view.scale &&
              next.width === view.width
                ? stableFrames + 1
                : 0;
            view = next;
            if (stableFrames === 3) {
              resolveReady();
              return;
            }
            frame = requestAnimationFrame(sample);
          };

          frame = requestAnimationFrame(sample);
        });
      } finally {
        window.clearTimeout(timer);
        cancelAnimationFrame(frame);
      }

      const nativeScale = view.dpr * view.scale;
      const height = Math.min(
        view.height,
        (bounds.bottom - bounds.top) / nativeScale
      );
      const width = Math.min(
        view.width,
        (bounds.right - bounds.left) / nativeScale
      );
      const overlay = document.createElement('div');
      const cancelTap = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
      };

      overlay.dataset.deviceCalibrationOverlay = 'true';
      Object.assign(overlay.style, {
        inset: '0',
        position: 'fixed',
        touchAction: 'none',
        zIndex: '2147483647',
      });
      overlay.addEventListener('touchstart', cancelTap, { passive: false });
      overlay.addEventListener('click', cancelTap);
      window.__deviceCalibration = null;
      overlay.addEventListener(
        'pointerdown',
        (event) => {
          cancelTap(event);
          const currentViewport = window.visualViewport;

          window.__deviceCalibration = {
            dpr: devicePixelRatio,
            offsetLeft: currentViewport?.offsetLeft ?? 0,
            offsetTop: currentViewport?.offsetTop ?? 0,
            scale: currentViewport?.scale ?? 1,
            x: event.clientX,
            y: event.clientY,
          };
        },
        { once: true }
      );
      document.body.append(overlay);
      return {
        point: {
          x: view.offsetLeft + width / 2,
          y: view.offsetTop + height / 2,
        },
        view,
      };
    }, content);

    const { point, view } = calibration;
    const guess = {
      x: content.left + (point.x - view.offsetLeft) * view.dpr * view.scale,
      y: content.top + (point.y - view.offsetTop) * view.dpr * view.scale,
    };

    try {
      touch.tap(guess.x, guess.y);

      const receipt = await page.waitForFunction(
        () => window.__deviceCalibration,
        undefined,
        { timeout: 2000 }
      );
      const seen = await receipt.jsonValue();

      await receipt.dispose();

      if (!seen) {
        throw new Error('The calibration touch never reached the page.');
      }
      const calibratedY =
        guess.y - (seen.y - seen.offsetTop) * seen.dpr * seen.scale;

      offset = {
        height: await page.evaluate(() =>
          Math.max(innerHeight, visualViewport?.height ?? innerHeight)
        ),
        minY: Math.min(calibratedY, content.minTop),
        x: guess.x - (seen.x - seen.offsetLeft) * seen.dpr * seen.scale,
        y: calibratedY,
      };
    } finally {
      await page
        .evaluate(() => {
          for (const node of document.querySelectorAll(
            '[data-device-calibration-overlay]'
          )) {
            node.remove();
          }
        })
        .catch(() => {});
    }
  };

  return {
    failureAttachments: () => ({}),
    errors: () => recordBrowserRuntimeErrors(page),
    keyboard: createAndroidKeyboard({ serial: state.serial, touch }),
    page: {
      find: (query) => locate(page, query),
      open: async (url) => {
        // Touches land on whichever tab Chrome shows, and foregrounding first
        // keeps Chrome from throttling the owned tab during a dev-server load.
        await page.bringToFront();
        await page.goto(url, { timeout: 60_000, waitUntil: 'load' });
      },
    },
    screen: {
      doubleTap: async (css) => {
        const point = await toScreen(css);

        touch.doubleTap(point.x, point.y);
      },
      phoneItems: async () =>
        Object.entries(readKeyboard(state.serial, { unclickable: true })).map(
          ([name, key]) => ({
            box: [
              key.bounds[0],
              key.bounds[1],
              key.bounds[2] - key.bounds[0],
              key.bounds[3] - key.bounds[1],
            ] as [number, number, number, number],
            name,
          })
        ),
      press: async (css, ms) => {
        const point = await toScreen(css);

        touch.press(point.x, point.y, ms);
      },
      afterLoad: calibrateContent,
      settle: async () => {},
      swipe: async (from, to) => {
        const [start, end] = await Promise.all([toScreen(from), toScreen(to)]);

        touch.move([start.x, start.y], [end.x, end.y], 300);
      },
      tap: async (css) => {
        const point = await toScreen(css);

        touch.tap(point.x, point.y);
      },
      tapScreen: async (point) => {
        touch.tap(point.x, point.y);
      },
      toScreen,
    },
    system: {
      back: async () => {
        pressBack(state.serial);
      },
    },
  };
};
