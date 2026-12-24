import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { test as base, type TestType } from '@playwright/test';

import {
  type AndroidConnection,
  connectAndroid,
  createAndroidDriver,
} from './android-lane';
import { connectIos, createIosDriver, type IosConnection } from './ios-lane';
import { createDeviceLane, type DeviceLane } from './lane-runtime';
import { DEVICE_STATE_PATH, type DeviceRunState } from './lane-types';
import { connectWebInspector, inspectorSocket } from './webkit';

export {
  createDeviceLane,
  type DeviceDriver,
  type DeviceEditorHarness,
  type DeviceKeyboard,
  type DeviceLane,
} from './lane-runtime';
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
