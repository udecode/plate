import {
  expect as baseExpect,
  test as base,
  type PlaywrightTestArgs,
  type PlaywrightTestOptions,
  type PlaywrightWorkerArgs,
  type PlaywrightWorkerOptions,
  type TestType,
} from '@playwright/test';

import { getFastPollIntervals } from './constants';
import {
  notSavedEditorState,
  READ_DEADLINE_MS,
  saveEditorState,
  shouldCaptureEditorState,
  WRITE_DEADLINE_MS,
} from './editor-state-capture';

/**
 * Playwright's `test` for Plate editor specs. When a test fails or times out
 * and `test.fail()` did not expect that outcome, its output folder holds
 * `editor-state.json`: every editor on every page and frame of every context
 * of the test's browser, read before Playwright closes its context.
 */
export const test: TestType<
  PlaywrightTestArgs & PlaywrightTestOptions,
  PlaywrightWorkerArgs & PlaywrightWorkerOptions
> = base.extend<{
  _activeContextRef: { captured: boolean };
  _editorState: void;
}>({
  _activeContextRef: async ({ browserName: _browserName }, provide) => {
    await provide({ captured: false });
  },
  context: async ({ _activeContextRef, context }, provide, testInfo) => {
    try {
      await provide(context);
    } finally {
      if (!_activeContextRef.captured && shouldCaptureEditorState(testInfo)) {
        _activeContextRef.captured = true;
        await saveEditorState(context, [], testInfo).catch(notSavedEditorState);
      }
    }
  },
  _editorState: [
    async ({ _activeContextRef, browser }, provide, testInfo) => {
      await provide();

      if (!_activeContextRef.captured && shouldCaptureEditorState(testInfo)) {
        _activeContextRef.captured = true;
        await saveEditorState(null, browser.contexts(), testInfo).catch(
          notSavedEditorState
        );
      }
    },
    {
      auto: true,
      box: true,
      timeout: 2 * (READ_DEADLINE_MS + WRITE_DEADLINE_MS),
    },
  ],
});

const fastExpectPoll: typeof baseExpect.poll = (fn, options) => {
  if (options && typeof options === 'object') {
    return baseExpect.poll(fn, {
      ...options,
      intervals: options.intervals
        ? [...options.intervals]
        : getFastPollIntervals(),
    });
  }
  return baseExpect.poll(fn, { intervals: getFastPollIntervals() });
};

/** Playwright's `expect`, exported beside `test` so a spec imports both from here. */
export const expect: typeof baseExpect = new Proxy(baseExpect, {
  get(target, prop, receiver) {
    if (prop === 'poll') return fastExpectPoll;
    return Reflect.get(target, prop, receiver);
  },
});
