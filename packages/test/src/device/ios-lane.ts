import { execFileSync, spawnSync } from 'node:child_process';

import { expect } from '@playwright/test';

import {
  type BrowserRuntimeErrorRecorder,
  DEFAULT_RUNTIME_ERROR_PATTERNS,
  isIgnoredRuntimeError,
} from '../playwright/runtime-errors';
import {
  type IosRunner,
  type RunnerCommand,
  type RunnerReply,
  startIosRunner,
} from './ios';
import { createIosKeyboard } from './ios-lane-keyboard';
import {
  assertIosUnzoomed,
  findIosElement,
  loadIosPage,
  measureIosInset,
  settleIosViewport,
} from './ios-lane-page';
import type { DeviceDriver } from './lane-runtime';
import type { DevicePoint, IosRunState } from './lane-types';
import type {
  connectWebInspector,
  InspectorPage,
  InspectorPageInfo,
} from './webkit';

export const isSimulatorUdid = (serial: string) =>
  /^[\dA-F]{8}(-[\dA-F]{4}){3}-[\dA-F]{12}$/.test(serial);

export type IosConnection = {
  close: () => Promise<void>;
  /** Where the page's origin sits in the web view, below Safari's status bar. */
  inset: DevicePoint;
  page: InspectorPage;
  platform: 'ios';
  runner: IosRunner;
  state: IosRunState;
};

type WebInspector = Awaited<ReturnType<typeof connectWebInspector>>;

const sleep = (ms: number) =>
  new Promise((resolveSleep) => {
    setTimeout(resolveSleep, ms);
  });

const checked = (reply: RunnerReply) => {
  if (!reply.ok) {
    throw new Error(
      `The iOS runner refused: ${reply.error ?? 'no reason'}${reply.keys ? `; the keyboard shows ${reply.keys.join(' ')}` : ''}.`
    );
  }
  return reply;
};

export const openSafariTab = async (
  inspector: WebInspector,
  udid: string,
  url: string
): Promise<InspectorPageInfo> => {
  // A Safari left from an earlier run can keep XCUITest waiting 60 s for it to
  // go idle before each action, so each run starts a fresh one.
  spawnSync('xcrun', ['simctl', 'terminate', udid, 'com.apple.mobilesafari'], {
    stdio: 'ignore',
  });
  // `simctl openurl` can go unanswered on a fresh boot, so it is sent again
  // every 10 s until Safari lists the page.
  for (const deadline = Date.now() + 60_000; Date.now() < deadline;) {
    execFileSync('xcrun', ['simctl', 'openurl', udid, url]);
    for (const resend = Date.now() + 10_000; Date.now() < resend;) {
      const listed = await inspector.safariPages();
      const page = listed.find((candidate) => candidate.url === url);

      if (page) return page;
      await sleep(500);
    }
  }
  throw new Error(`Safari on ${udid} never listed ${url}.`);
};

export const connectIos = async (
  state: IosRunState,
  inspector: WebInspector,
  { insetURL, runnerLog }: { insetURL: string; runnerLog: string }
): Promise<IosConnection> => {
  let info: InspectorPageInfo | undefined;

  for (const deadline = Date.now() + 10_000; Date.now() < deadline;) {
    const listed = await inspector.safariPages();

    info = listed.find((candidate) => candidate.id === state.pageId);
    if (info) break;
    await sleep(200);
  }

  if (!info) throw new Error(`Safari no longer lists page ${state.pageId}.`);

  const [page, runner] = await Promise.all([
    inspector.open(info),
    startIosRunner({
      log: runnerLog,
      udid: state.serial,
      xctestrun: state.xctestrun,
    }),
  ]);

  const send = async (command: RunnerCommand) =>
    checked(await runner.send(command));

  try {
    await send({ action: 'activate' });
    await loadIosPage(page, insetURL);

    const inset = await measureIosInset(page, send);

    return {
      close: async () => {
        await runner.stop();
        page.close();
      },
      inset,
      page,
      platform: 'ios',
      runner,
      state,
    };
  } catch (error) {
    await runner.stop();
    throw error;
  }
};

export const createIosDriver = (
  { inset, page: inspector, runner, state }: IosConnection,
  options?: { showSoftKeyboard?: () => Promise<void> }
): DeviceDriver => {
  const caseStart = inspector.log.length;
  let { origin } = new URL(state.appURL);

  const send = async (command: Parameters<IosRunner['send']>[0]) =>
    checked(await runner.send(command));

  const webPoint = async (css: DevicePoint) => {
    await assertIosUnzoomed(inspector);
    return { x: inset.x + css.x, y: inset.y + css.y };
  };

  const errors = (): BrowserRuntimeErrorRecorder => {
    let start = inspector.log.length;
    const recorded: string[] = [];

    return {
      assertNone: () => expect(recorded).toEqual([]),
      errors: recorded,
      reset: () => {
        start = inspector.log.length;
        recorded.length = 0;
      },
      // A page error reaches the inspector as a `javascript` console message.
      stop: () => {
        for (const { message, sent } of inspector.log.slice(start)) {
          const logged = message.params?.message as
            | { level?: string; source?: string; text?: string; url?: string }
            | undefined;

          if (sent || message.method !== 'Console.messageAdded') continue;
          if (logged?.level !== 'error') continue;

          const text = logged.text ?? '';
          const kept =
            logged.source === 'javascript'
              ? !isIgnoredRuntimeError(text, logged.url ?? '', origin)
              : logged.source === 'console-api' &&
                DEFAULT_RUNTIME_ERROR_PATTERNS.some((pattern) =>
                  text.includes(pattern)
                );

          if (kept) recorded.push(text);
        }
        start = inspector.log.length;
      },
    };
  };

  return {
    failureAttachments: () => ({
      'inspector-messages.json': inspector.log.slice(caseStart),
    }),
    errors,
    keyboard: createIosKeyboard({
      checkReply: checked,
      runner,
      showSoftKeyboard: options?.showSoftKeyboard,
    }),
    page: {
      find: (query) => findIosElement(inspector, query),
      open: async (url) => {
        ({ origin } = new URL(await loadIosPage(inspector, url)));
      },
    },
    screen: {
      doubleTap: async (css) => {
        await send({ action: 'doubleTap', ...(await webPoint(css)) });
      },
      phoneItems: async () => {
        const { items = [] } = await send({ action: 'snapshot' });

        return items;
      },
      press: async (css, ms) => {
        await send({ action: 'press', ms, ...(await webPoint(css)) });
      },
      afterLoad: async () => {
        await settleIosViewport(inspector);
      },
      settle: async () => {
        await send({ action: 'idle' });
      },
      swipe: async (from, to) => {
        const [pixelRatio, start, end] = await Promise.all([
          inspector.evaluate<number>('devicePixelRatio'),
          webPoint(from),
          webPoint(to),
        ]);

        await send({
          action: 'drag',
          holdMs: 0,
          x1: start.x * pixelRatio,
          x2: end.x * pixelRatio,
          y1: start.y * pixelRatio,
          y2: end.y * pixelRatio,
        });
      },
      tap: async (css) => {
        await send({ action: 'tap', ...(await webPoint(css)) });
      },
      tapScreen: async (point) => {
        await send({
          action: 'touch',
          double: false,
          holdMs: 0,
          x: point.x,
          y: point.y,
        });
      },
      toScreen: async (css) => {
        const [point, pixelRatio] = await Promise.all([
          webPoint(css),
          inspector.evaluate<number>('devicePixelRatio'),
        ]);

        return { x: point.x * pixelRatio, y: point.y * pixelRatio };
      },
    },
    system: {
      back: async () => {
        throw new Error('The iPhone simulator has no system Back button.');
      },
    },
  };
};
