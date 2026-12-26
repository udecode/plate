import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  expect as baseExpect,
  test as base,
  type BrowserContext,
  type PlaywrightTestArgs,
  type PlaywrightTestOptions,
  type PlaywrightWorkerArgs,
  type PlaywrightWorkerOptions,
  type TestInfo,
  type TestType,
} from '@playwright/test';

import { getFastPollIntervals } from './constants';
import {
  captureSerializedEditorState,
  deadlineAfter,
  EDITOR_STATE_FILE_NAME,
  READ_DEADLINE_MS,
  shouldCaptureEditorState,
  WRITE_DEADLINE_MS,
} from './editor-state-capture';

const warn = (message: string) => {
  process.stderr.write(`${message}\n`);
};

const notSaved = (error: unknown) =>
  warn(
    `${EDITOR_STATE_FILE_NAME} was not saved: ${String((error as Error)?.message ?? error)}`
  );

const saveWithin = async (text: string, testInfo: TestInfo) => {
  const path = join(testInfo.outputDir, EDITOR_STATE_FILE_NAME);
  const partial = `${path}.partial`;
  const writing = deadlineAfter(WRITE_DEADLINE_MS);
  const write = async () => {
    await mkdir(testInfo.outputDir, { recursive: true });
    await writeFile(partial, text);

    if (writing.passed()) {
      await rm(partial, { force: true });
      return;
    }

    await rename(partial, path);

    if (writing.passed()) {
      await rm(path, { force: true });
      return;
    }

    testInfo.attachments.push({
      name: 'editor-state',
      contentType: 'application/json',
      path,
    });
  };
  const late = await Promise.race([
    write().then(
      () => false,
      (error: unknown) => {
        notSaved(error);
        return false;
      }
    ),
    writing.done.then(() => true),
  ]);

  writing.cancel();

  if (late) {
    warn(
      `${EDITOR_STATE_FILE_NAME} was not saved in time: writing it took longer than ${WRITE_DEADLINE_MS} ms, so it is not attached to the report. A copy that still lands in the test's output folder holds the whole capture`
    );
  }
};

const saveEditorState = async (
  activeContext: BrowserContext | null,
  fallbackContexts: readonly BrowserContext[],
  testInfo: TestInfo
) => {
  const text = await captureSerializedEditorState(
    activeContext,
    fallbackContexts,
    testInfo
  );

  await saveWithin(text, testInfo);
};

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
        await saveEditorState(context, [], testInfo).catch(notSaved);
      }
    }
  },
  _editorState: [
    async ({ _activeContextRef, browser }, provide, testInfo) => {
      await provide();

      if (!_activeContextRef.captured && shouldCaptureEditorState(testInfo)) {
        _activeContextRef.captured = true;
        await saveEditorState(null, browser.contexts(), testInfo).catch(
          notSaved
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
