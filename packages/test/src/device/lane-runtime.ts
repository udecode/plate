import { expect } from '@playwright/test';

import type { BrowserRuntimeErrorRecorder } from '../playwright/runtime-errors';
import type { BrowserNativeEventTraceEntry } from '../playwright/types';
import type { DeviceLanguage } from './android';
import {
  measureQueryTapTarget,
  readCaretRect,
  readEditableDomSnapshot,
  readFocusSnapshot,
  readScrollSnapshot,
  readToolbarRect,
  readViewportMetrics,
  scrollDevicePage,
} from './lane-dom';
import {
  createDeviceEditorHarness,
  type DeviceEditorHarness,
  openDeviceEditor,
} from './lane-runtime-editor';
import {
  assertKnownDeviceFailure,
  createDeviceTraceSession,
} from './lane-runtime-witness';
import type {
  DeviceEditableDomSnapshot,
  DeviceFocusSnapshot,
  DeviceGesture,
  DeviceKnownFailure,
  DevicePage,
  DevicePhoneItem,
  DevicePoint,
  DeviceQuery,
  DeviceRectSnapshot,
  DeviceRunState,
  DeviceScreen,
  DeviceScrollSnapshot,
  DeviceToolbar,
  DeviceViewportSnapshot,
} from './lane-types';
import type { DeviceWitnessStep, DeviceWitnessViolation } from './witness';

export type { DeviceEditorHarness } from './lane-runtime-editor';

export type DeviceKeyboard = DeviceLane['keyboard'] & {
  forgetPage: () => void;
  strip: DeviceLane['tapStrip'];
};

export type DeviceDriver = {
  failureAttachments: () => Record<string, unknown>;
  errors: () => BrowserRuntimeErrorRecorder;
  keyboard: (lane: {
    gesture: DeviceGesture;
    steps: () => readonly DeviceWitnessStep[];
    trace: () => Promise<BrowserNativeEventTraceEntry[]>;
  }) => DeviceKeyboard;
  page: DevicePage;
  screen: DeviceScreen;
  system: {
    back: () => Promise<void>;
  };
};

const ANY_EDITOR_ROOT = '[data-editor="true"]';
const WWW_READY_TIMEOUT_MS = 60_000;

export type DeviceLane = {
  copy: (text: string) => Promise<void>;
  focusToolbarButton: (
    toolbar: DeviceToolbar,
    name: RegExp | string
  ) => Promise<void>;
  keyboard: {
    candidates: () => Promise<string[]>;
    readonly languages: readonly DeviceLanguage[];
    shown: () => Promise<boolean>;
    tap: (label: string) => Promise<void>;
    type: (text: string) => Promise<void>;
    use: (language: DeviceLanguage) => Promise<void>;
  };
  open: (url: string) => Promise<void>;
  openControl: () => Promise<{
    read: () => Promise<{
      anchorOffset: number | null;
      collapsed: boolean | null;
      focused: boolean;
      focusOffset: number | null;
      text: string;
    }>;
  }>;
  /** The page's editor root at `index`, in document order. */
  editorAt: (index: number) => DeviceEditorHarness;
  editorCount: () => Promise<number>;
  openExample: (example: string) => Promise<DeviceEditorHarness>;
  openWww: (path: string) => Promise<DeviceEditorHarness>;
  knownFailure: <T>(failure: DeviceKnownFailure<T>) => Promise<void>;
  platform: DeviceRunState['platform'];
  read: {
    caret: () => Promise<DeviceRectSnapshot | null>;
    editable: () => Promise<DeviceEditableDomSnapshot>;
    focus: () => Promise<DeviceFocusSnapshot>;
    phoneItems: () => Promise<DevicePhoneItem[]>;
    scroll: () => Promise<DeviceScrollSnapshot>;
    toolbar: (toolbar: DeviceToolbar) => Promise<DeviceRectSnapshot | null>;
    toScreen: (point: DevicePoint) => Promise<DevicePoint>;
    viewport: () => Promise<DeviceViewportSnapshot>;
  };
  scroll: (
    dy: number,
    target?: 'container' | 'page'
  ) => Promise<DeviceScrollSnapshot>;
  /** Steps on the current page. */
  steps: () => readonly DeviceWitnessStep[];
  system: {
    back: () => Promise<void>;
  };
  tapStrip: (candidate: RegExp | string) => Promise<string>;
  touch: {
    swipe: (from: DevicePoint, to: DevicePoint) => Promise<void>;
    tapButton: (name: RegExp | string) => Promise<void>;
    tapMenuItem: (name: RegExp | string) => Promise<void>;
    tapPhone: (name: RegExp | string) => Promise<string>;
    tapTestId: (testId: string) => Promise<void>;
    tapText: (text: string) => Promise<void>;
    tapTextEnd: (text: string) => Promise<void>;
    tapToolbarButton: (
      toolbar: DeviceToolbar,
      name: RegExp | string
    ) => Promise<void>;
  };
  /** The current page's trace. */
  trace: () => Promise<BrowserNativeEventTraceEntry[]>;
  /** The www server the run reverses to the phone, or null without one. */
  www: string | null;
  /** Every page this case opened, each judged against its own steps. */
  witness: () => Promise<{
    pages: Array<{
      events: BrowserNativeEventTraceEntry[];
      steps: DeviceWitnessStep[];
    }>;
    violations: DeviceWitnessViolation[];
  }>;
};

export const createDeviceLane = ({
  driver,
  state,
}: {
  driver: DeviceDriver;
  state: DeviceRunState;
}) => {
  const ios = state.platform === 'ios';
  const session = createDeviceTraceSession(state.platform);
  const keyboard = driver.keyboard({
    gesture: session.gesture,
    steps: session.steps,
    trace: session.trace,
  });

  const leavePage = async () => {
    await session.leavePage();
    keyboard.forgetPage();
  };

  const contentTouch = (
    label: string,
    css: DevicePoint,
    act: (point: DevicePoint) => Promise<void>
  ) => session.gesture({ kind: 'content', label, target: css }, () => act(css));

  const tapQuery = async (
    label: string,
    query: DeviceQuery,
    edge: 'center' | 'end' = 'center'
  ) => {
    await driver.screen.settle();

    const center = await measureQueryTapTarget(
      driver.page.find(query),
      edge,
      ios
    );

    if (!center.reachable) throw new Error(`No touch reaches ${label}.`);
    await contentTouch(label, center, driver.screen.tap);
  };

  const editorContext = {
    contentTouch,
    ios,
    page: driver.page,
    screen: driver.screen,
  };

  const openEditor = (url: string, timeout?: number) =>
    openDeviceEditor(
      { ...editorContext, leavePage, startTrace: session.startTrace },
      url,
      timeout
    );

  const bodyRoot = () => driver.page.find({ css: 'body' });

  const lane: DeviceLane = {
    copy: async (text) => {
      await bodyRoot().evaluate(
        (_, value) => navigator.clipboard.writeText(value),
        text
      );
    },
    focusToolbarButton: async (toolbar, name) => {
      const hadKeyboard = await keyboard.shown();
      const body = bodyRoot();

      await driver.page
        .find({ button: name, within: { toolbar } })
        .evaluate((element) => {
          if (!(element instanceof HTMLElement)) {
            throw new Error('Toolbar target is not focusable.');
          }
          element.focus();
        }, undefined);
      if (hadKeyboard) {
        await expect
          .poll(
            async () =>
              !(await keyboard.shown()) &&
              body.evaluate(
                () =>
                  (window.visualViewport?.height ?? innerHeight) >=
                  innerHeight - 50,
                undefined
              ),
            {
              message:
                'The keyboard did not dismiss after focusing the toolbar button.',
              timeout: 5000,
            }
          )
          .toBe(true);
      }
      await body.evaluate(
        () =>
          new Promise<void>((resolveFrame) => {
            requestAnimationFrame(() =>
              requestAnimationFrame(() => resolveFrame())
            );
          }),
        undefined
      );
    },
    keyboard: {
      candidates: keyboard.candidates,
      languages: keyboard.languages,
      shown: keyboard.shown,
      tap: keyboard.tap,
      type: keyboard.type,
      use: keyboard.use,
    },
    open: async (url) => {
      await leavePage();
      await driver.page.open(url);
      await driver.screen.afterLoad();
      await session.startTrace(bodyRoot());
    },
    openControl: async () => {
      await lane.open(`${state.appURL}/ime-control.html`);
      await lane.touch.tapTestId('ime-control');

      return {
        read: () =>
          driver.page.find({ testId: 'ime-control' }).evaluate((element) => {
            const selection = window.getSelection();

            return {
              anchorOffset: selection?.anchorOffset ?? null,
              collapsed: selection?.isCollapsed ?? null,
              focused: document.activeElement === element,
              focusOffset: selection?.focusOffset ?? null,
              text: element.textContent ?? '',
            };
          }, undefined),
      };
    },
    editorAt: (index) =>
      createDeviceEditorHarness(
        editorContext,
        { css: ANY_EDITOR_ROOT, index },
        `editor ${index + 1} `
      ),
    editorCount: () =>
      bodyRoot().evaluate(
        (element, selector) => element.querySelectorAll(selector).length,
        ANY_EDITOR_ROOT
      ),
    openExample: (example) =>
      openEditor(`${state.appURL}/examples/plite/${example}`),
    openWww: (path) => {
      if (!state.wwwURL) {
        throw new Error('Set PLATE_DEVICE_WWW_PORT to run www cases.');
      }
      return openEditor(`${state.wwwURL}${path}`, WWW_READY_TIMEOUT_MS);
    },
    knownFailure: assertKnownDeviceFailure,
    platform: state.platform,
    read: {
      caret: () => readCaretRect(bodyRoot()),
      editable: () => readEditableDomSnapshot(bodyRoot()),
      focus: () => readFocusSnapshot(bodyRoot()),
      phoneItems: () => driver.screen.phoneItems(),
      scroll: () => readScrollSnapshot(bodyRoot()),
      toolbar: (toolbar) => readToolbarRect(bodyRoot(), toolbar),
      toScreen: (point) => driver.screen.toScreen(point),
      viewport: async () => ({
        ...(await readViewportMetrics(bodyRoot())),
        keyboardShown: await keyboard.shown(),
      }),
    },
    scroll: (dy, target = 'page') => scrollDevicePage(bodyRoot(), dy, target),
    steps: session.steps,
    system: {
      back: () =>
        session.gesture({ kind: 'back', label: 'back' }, driver.system.back),
    },
    tapStrip: keyboard.strip,
    touch: {
      swipe: (from, to) =>
        session.gesture({ kind: 'content', label: 'swipe', target: from }, () =>
          driver.screen.swipe(from, to)
        ),
      tapButton: (name) => tapQuery(`tap button ${name}`, { button: name }),
      tapMenuItem: (name) =>
        tapQuery(`tap menu item ${name}`, { menuItem: name }),
      tapPhone: async (name) => {
        const items = await driver.screen.phoneItems();
        const match = items.find((item) =>
          typeof name === 'string' ? item.name === name : name.test(item.name)
        );

        if (!match) {
          throw new Error(
            `No phone control matches ${String(name)}; saw ${items.map((item) => item.name).join(', ') || 'none'}.`
          );
        }

        const point = {
          x: match.box[0] + match.box[2] / 2,
          y: match.box[1] + match.box[3] / 2,
        };

        await session.gesture(
          { kind: 'phone', label: `phone ${match.name}` },
          () => driver.screen.tapScreen(point)
        );

        return match.name;
      },
      tapTestId: (testId) => tapQuery(`tap ${testId}`, { testId }),
      tapText: (text) => tapQuery(`tap "${text}"`, { text }),
      tapTextEnd: (text) => tapQuery(`tap end of "${text}"`, { text }, 'end'),
      tapToolbarButton: (toolbar, name) =>
        tapQuery(`tap ${toolbar} toolbar button ${name}`, {
          button: name,
          within: { toolbar },
        }),
    },
    trace: session.trace,
    www: state.wwwURL,
    witness: session.witness,
  };

  return lane;
};
