import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { test as base, expect, type TestType } from '@playwright/test';

import { READY_TIMEOUT_MS } from '../playwright/constants';
import { createEditorGet, snapshotEditor } from '../playwright/editor-reads';
import { createEditorAssertions } from '../playwright/harness-assertions';
import {
  readBrowserNativeEventTraceSeq,
  startBrowserNativeEventTrace,
  takeBrowserNativeEventTrace,
} from '../playwright/native-event-trace';
import type { BrowserRuntimeErrorRecorder } from '../playwright/runtime-errors';
import { hasSelectionHandle } from '../playwright/selection-handle';
import { takeSelectionSnapshotForRoot } from '../playwright/selection-snapshots';
import type {
  BrowserEditorHarness,
  BrowserNativeEventTraceEntry,
  EditorRoot,
  SelectionPoint,
} from '../playwright/types';
import type { DeviceLanguage } from './android';
import {
  type AndroidConnection,
  connectAndroid,
  createAndroidDriver,
} from './android-lane';
import { connectIos, createIosDriver, type IosConnection } from './ios-lane';
import {
  measureQueryTapTarget,
  readCaretRect,
  readEditableDomSnapshot,
  readEditorPointRect,
  readFocusSnapshot,
  readScrollSnapshot,
  readToolbarRect,
  readViewportMetrics,
  resolveEditorTextPoint,
  scrollDevicePage,
} from './lane-dom';
import {
  DEVICE_STATE_PATH,
  type DeviceEditableDomSnapshot,
  type DeviceFocusSnapshot,
  type DeviceGesture,
  type DeviceKnownFailure,
  type DevicePage,
  type DevicePhoneItem,
  type DevicePoint,
  type DeviceQuery,
  type DeviceRectSnapshot,
  type DeviceRunState,
  type DeviceScreen,
  type DeviceScrollSnapshot,
  type DeviceToolbar,
  type DeviceViewportSnapshot,
} from './lane-types';
import { connectWebInspector, inspectorSocket } from './webkit';
import {
  type DeviceWitnessStep,
  type DeviceWitnessViolation,
  judgeDeviceWitness,
} from './witness';

export {
  type AndroidRunState,
  DEVICE_STATE_PATH,
  type DeviceEditableDomSelection,
  type DeviceEditableDomSnapshot,
  type DeviceFocusRegion,
  type DeviceFocusSnapshot,
  type DeviceGesture,
  type DeviceKnownFailure,
  type DevicePage,
  type DevicePhoneItem,
  type DeviceQuery,
  type DeviceRectSnapshot,
  type DeviceRunState,
  type DeviceScreen,
  type DeviceScrollSnapshot,
  type DeviceToolbar,
  type DeviceViewportSnapshot,
  type IosRunState,
  TOOLBAR_SELECTORS,
} from './lane-types';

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
const EDITOR_ROOT = `${ANY_EDITOR_ROOT}[contenteditable="true"]`;
const WWW_READY_TIMEOUT_MS = 60_000;

const TRACED_EVENTS = [
  'keydown',
  'pointerdown',
  'beforeinput',
  'input',
  'compositionstart',
  'compositionupdate',
  'compositionend',
] as const;

const sleep = (ms: number) =>
  new Promise((resolveSleep) => {
    setTimeout(resolveSleep, ms);
  });

const readDeviceRunState = (
  serial: string,
  configDir: string
): DeviceRunState => {
  const path = resolve(configDir, DEVICE_STATE_PATH);
  const states = existsSync(path)
    ? (JSON.parse(readFileSync(path, 'utf-8')) as Record<
        string,
        DeviceRunState
      >)
    : {};
  const state = states[serial];

  if (!state) {
    throw new Error(
      `No device run state for ${serial}; run cases through apps/plite/playwright.device.config.ts.`
    );
  }

  return state;
};

export type DeviceEditorHarness = Pick<
  BrowserEditorHarness,
  'assert' | 'get' | 'snapshot'
> & {
  childRoot: (key: string) => DeviceEditorHarness;
  rectAt: (point: SelectionPoint) => Promise<DeviceRectSnapshot | null>;
  selection: Pick<BrowserEditorHarness['selection'], 'get'>;
  touch: {
    doubleTap: (point: SelectionPoint) => Promise<void>;
    press: (point: SelectionPoint, ms?: number) => Promise<void>;
    pressPastEnd: (path: number[], ms?: number) => Promise<void>;
    tap: (point: SelectionPoint) => Promise<void>;
  };
};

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
  const pages: Array<{
    events: BrowserNativeEventTraceEntry[];
    steps: DeviceWitnessStep[];
  }> = [];
  let steps: DeviceWitnessStep[] = [];
  let root: EditorRoot | null = null;
  const ios = state.platform === 'ios';

  const lastSeq = async () => (root ? readBrowserNativeEventTraceSeq(root) : 0);

  const trace = async () => {
    if (!root) return [];

    const { entries } = await takeBrowserNativeEventTrace(root);

    return entries;
  };

  // Each gesture owns the sequence range from its first event until input
  // stays quiet, so a slow event cannot slip into the next step's window.
  const gesture: DeviceGesture = async (step, act) => {
    const seqStart = (await lastSeq()) + 1;
    const made = (await act()) ?? step;

    let last = seqStart - 1;
    let quietSince = Date.now();
    const deadline = Date.now() + 4000;

    while (Date.now() < deadline) {
      await sleep(100);

      const seq = await lastSeq();

      if (seq !== last) {
        last = seq;
        quietSince = Date.now();
      } else if (Date.now() - quietSince >= 400) {
        break;
      }
    }

    steps.push({ ...made, seqEnd: last + 1, seqStart });
  };

  const keyboard = driver.keyboard({ gesture, steps: () => steps, trace });

  // A new page restarts the trace's seq, so each page is judged on its own.
  const leavePage = async () => {
    if (root) pages.push({ events: await trace(), steps });
    steps = [];
    root = null;
    keyboard.forgetPage();
  };

  const startTrace = async (target: EditorRoot) => {
    root = target;
    await startBrowserNativeEventTrace(target, {
      events: TRACED_EVENTS,
      maxEntries: 10_000,
    });
  };

  const pointFor = async (
    editorRoot: EditorRoot,
    path: number[],
    target: number | 'past-end'
  ) => {
    await driver.screen.settle();

    return resolveEditorTextPoint(editorRoot, path, target, ios);
  };

  const contentTouch = (
    label: string,
    css: DevicePoint,
    act: (point: DevicePoint) => Promise<void>
  ) => gesture({ kind: 'content', label, target: css }, () => act(css));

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

  const editorFor = (query: DeviceQuery, name = ''): DeviceEditorHarness => {
    const editorRoot = driver.page.find(query);
    const get = createEditorGet(editorRoot);
    const touchText = async (
      verb: string,
      path: number[],
      target: number | 'past-end',
      act: (point: DevicePoint) => Promise<void>
    ) => {
      const at = `${name}${path.join(',')}`;
      const css = await pointFor(editorRoot, path, target);

      if (!css) throw new Error(`No rendered text at ${at}.`);
      await contentTouch(`${verb} ${at}:${target}`, css, act);
    };

    return {
      assert: {
        ...createEditorAssertions(editorRoot, get),
        placeholderVisible: async (visible = true) => {
          await expect
            .poll(() =>
              editorRoot.evaluate((element) => {
                const placeholder = element.querySelector(
                  '[data-editor-placeholder="true"]'
                );
                const rect = placeholder?.getBoundingClientRect();

                return (
                  !!rect &&
                  rect.width > 0 &&
                  rect.height > 0 &&
                  getComputedStyle(placeholder as Element).visibility !==
                    'hidden'
                );
              }, undefined)
            )
            .toBe(visible);
        },
        text: async (text) => {
          await expect
            .poll(() => get.text())
            .toEqual(
              typeof text === 'string'
                ? expect.stringContaining(text)
                : expect.stringMatching(text)
            );
        },
      },
      childRoot: (key) =>
        editorFor(
          {
            css: `[data-editor="true"][data-editor-root="${key}"]`,
            within: query,
          },
          `${key} `
        ),
      get,
      rectAt: (point) => readEditorPointRect(editorRoot, point),
      selection: { get: () => takeSelectionSnapshotForRoot(editorRoot) },
      snapshot: () => snapshotEditor(editorRoot),
      touch: {
        doubleTap: (point) =>
          touchText(
            'double-tap',
            point.path,
            point.offset,
            driver.screen.doubleTap
          ),
        press: (point, ms = 600) =>
          touchText('press', point.path, point.offset, (css) =>
            driver.screen.press(css, ms)
          ),
        pressPastEnd: (path, ms = 600) =>
          touchText('press', path, 'past-end', (css) =>
            driver.screen.press(css, ms)
          ),
        tap: (point) =>
          touchText('tap', point.path, point.offset, driver.screen.tap),
      },
    };
  };

  const openEditor = async (url: string, timeout = READY_TIMEOUT_MS) => {
    await leavePage();
    await driver.page.open(url);

    const query = { css: EDITOR_ROOT };
    const body = driver.page.find({ css: 'body' });
    const editorRoot = driver.page.find(query);

    await expect
      .poll(
        async () =>
          (await body.evaluate(
            (element, selector) =>
              (element.querySelector(selector)?.getClientRects().length ?? 0) >
              0,
            EDITOR_ROOT
          )) && (await hasSelectionHandle(editorRoot)),
        {
          message: 'The editor never showed with its browser handle installed.',
          timeout,
        }
      )
      .toBe(true);
    await driver.screen.afterLoad();
    await startTrace(editorRoot);
    return editorFor(query);
  };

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
      await startTrace(bodyRoot());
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
      editorFor({ css: ANY_EDITOR_ROOT, index }, `editor ${index + 1} `),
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
    knownFailure: async ({ desired, issue, name, observed, read }) => {
      const same = (left: unknown, right: unknown) =>
        JSON.stringify(left) === JSON.stringify(right);
      // The keyboard can still be committing when the last tap settles, and
      // the known value can pass through on the way to the desired one, so
      // classify only a value that held for 500 ms.
      let value = await read();
      let stableSince = Date.now();
      let settled = false;

      for (const deadline = Date.now() + 3000; Date.now() < deadline;) {
        await sleep(100);

        const next = await read();

        if (!same(next, value)) {
          value = next;
          stableSince = Date.now();
          settled = false;
        } else if (Date.now() - stableSince >= 500) {
          settled = true;
          if (same(value, desired) || same(value, observed)) break;
        }
      }

      if (!settled) {
        throw new Error(
          `"${name}" never held one value for 500 ms; last read ${JSON.stringify(value)}.`
        );
      }
      if (same(value, desired)) {
        throw new Error(
          `The known failure "${name}" no longer reproduces; close ${issue} and assert the desired behavior.`
        );
      }
      if (!same(value, observed)) {
        throw new Error(
          `"${name}" read ${JSON.stringify(value)}, neither the desired ${JSON.stringify(desired)} nor the known failure ${JSON.stringify(observed)}.`
        );
      }
      const description = `${name} (${issue}): read ${JSON.stringify(value)}, desired ${JSON.stringify(desired)}`;

      // The list reporter prints test output but not annotations.
      process.stdout.write(`known product failure: ${description}\n`);
      base.info().annotations.push({
        description,
        type: 'known-product-failure',
      });
    },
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
    steps: () => steps,
    system: {
      back: () => gesture({ kind: 'back', label: 'back' }, driver.system.back),
    },
    tapStrip: keyboard.strip,
    touch: {
      swipe: (from, to) =>
        gesture({ kind: 'content', label: 'swipe', target: from }, () =>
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

        await gesture({ kind: 'phone', label: `phone ${match.name}` }, () =>
          driver.screen.tapScreen(point)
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
    trace,
    www: state.wwwURL,
    witness: async () => {
      const all = [...pages, { events: await trace(), steps }];

      return {
        pages: all,
        violations: all.flatMap((judged) =>
          judgeDeviceWitness({ ...judged, platform: state.platform })
        ),
      };
    },
  };

  return lane;
};

const describeRun = (state: DeviceRunState) =>
  state.platform === 'android'
    ? `chrome ${state.chromePid}, target ${state.targetId}, build ${state.buildFingerprint ?? 'none'}`
    : `safari page ${state.pageId} on ${state.serial}, build ${state.buildFingerprint ?? 'none'}`;

// The built-in fixtures are typed never so a case cannot reach them.
type DeviceFixtures = {
  context: never;
  device: DeviceLane;
  page: never;
  request: never;
};
type DeviceWorkerFixtures = {
  browser: never;
  deviceConnection: AndroidConnection | IosConnection;
  deviceSerial: string;
  deviceSerials: string[];
};

/* oxlint-disable no-empty-pattern, react-hooks/rules-of-hooks -- [P0 framework-conflict] Playwright reads a fixture's dependencies from its destructured first parameter, so a fixture with none spells `{}`, and `use` is Playwright's fixture callback, not a React hook. */
const refusal =
  (name: string) =>
  ({}): never => {
    throw new Error(
      `Device cases cannot use ${name}; drive the phone through the device fixture.`
    );
  };

/** The lane with its raw connection, for lane-owned proofs such as the bypass test. */
export const deviceLaneTest = base.extend<DeviceFixtures, DeviceWorkerFixtures>(
  {
    browser: [refusal('browser'), { scope: 'worker' }],
    context: refusal('context'),
    device: async ({ deviceConnection }, use, testInfo) => {
      const driver =
        deviceConnection.platform === 'ios'
          ? createIosDriver(deviceConnection)
          : createAndroidDriver(deviceConnection);
      const lane = createDeviceLane({ driver, state: deviceConnection.state });
      const runtimeErrors = driver.errors();

      try {
        await use(lane);

        const witness = await lane.witness();
        const { violations } = witness;
        const witnessPath = testInfo.outputPath('device-witness.json');

        writeFileSync(witnessPath, JSON.stringify(witness, null, 2));
        await testInfo.attach('device-witness.json', {
          contentType: 'application/json',
          path: witnessPath,
        });
        testInfo.annotations.push({
          description: describeRun(deviceConnection.state),
          type: 'device-run',
        });

        if (violations.length > 0) {
          throw new Error(
            `The device witness rejected this trace:\n${violations
              .map(
                (violation) =>
                  `- ${violation.rule} at ${violation.step ?? 'no step'}: ${violation.detail}`
              )
              .join('\n')}`
          );
        }
      } finally {
        runtimeErrors.stop();
        await testInfo.attach('browser-runtime-errors.json', {
          body: JSON.stringify(runtimeErrors.errors, null, 2),
          contentType: 'application/json',
        });
        if (testInfo.status !== testInfo.expectedStatus) {
          for (const [name, body] of Object.entries(
            driver.failureAttachments()
          )) {
            await testInfo.attach(name, {
              body: JSON.stringify(body, null, 2),
              contentType: 'application/json',
            });
          }
        }
        runtimeErrors.assertNone();
      }
    },
    deviceConnection: [
      async ({ deviceSerial, deviceSerials }, use, workerInfo) => {
        const configDir = dirname(
          workerInfo.config.configFile ?? process.cwd()
        );
        const serial =
          deviceSerial || deviceSerials[workerInfo.parallelIndex] || '';

        if (!serial) {
          throw new Error(
            `Worker ${workerInfo.parallelIndex} has no device serial (${deviceSerials.length} configured).`
          );
        }

        const state = readDeviceRunState(serial, configDir);

        if (state.platform === 'android') {
          const connection = await connectAndroid(state);

          await use(connection);
          await connection.close();
          return;
        }

        const inspector = await connectWebInspector(
          inspectorSocket(state.serial)
        );

        try {
          const connection = await connectIos(state, inspector, {
            insetURL: `${state.appURL}/.editor-proof-build.json?inset=${Date.now()}`,
            runnerLog: resolve(
              configDir,
              `test-results/device/ios-runner-${workerInfo.workerIndex}.log`
            ),
          });

          await use(connection);
          await connection.close();
        } finally {
          inspector.close();
        }
      },
      { scope: 'worker' },
    ],
    deviceSerial: ['', { option: true, scope: 'worker' }],
    deviceSerials: [[], { option: true, scope: 'worker' }],
    page: refusal('page'),
    request: refusal('request'),
  }
);
/* oxlint-enable no-empty-pattern, react-hooks/rules-of-hooks */

type LaneArgs<T> =
  T extends TestType<infer Test, infer Worker>
    ? { test: Test; worker: Worker }
    : never;

/**
 * Device cases: real touches through `device`, with no raw page or connection.
 * Playwright's own fixtures need `playwright` at runtime, so only its type is
 * refused here; lint bans the imports a case could use instead.
 */
export const test = deviceLaneTest as unknown as TestType<
  LaneArgs<typeof deviceLaneTest>['test'],
  Omit<
    LaneArgs<typeof deviceLaneTest>['worker'],
    'deviceConnection' | 'playwright'
  > & { playwright: never }
>;

export { expect } from '@playwright/test';
