import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  expect as baseExpect,
  test as base,
  type BrowserContext,
  type BrowserContextOptions,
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
import {
  acquireWarmPageEntry,
  canReuseWarmPage,
  createWarmPagePool,
  releaseWarmPageEntry,
  serializeWarmPoolKey,
  type WarmPageEntry,
  type WarmPagePool,
} from './warm-pool';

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

// Playwright's internal context fixtures preserve video recording,
// _setupArtifacts, and full option merging when warm reuse is inactive.
type ContextFactoryResult =
  | BrowserContext
  | { close: () => Promise<void>; context: BrowserContext };

type PlaywrightInternalTestFixtures = {
  _combinedContextOptions: BrowserContextOptions;
  _contextFactory: (
    options?: BrowserContextOptions
  ) => Promise<ContextFactoryResult>;
};

type PlaywrightInternalWorkerFixtures = {
  _reuseContext: boolean;
};

type ReusableBrowser = {
  _disconnectFromReusedContext?: (reason: string) => Promise<void>;
  _newContextForReuse?: () => Promise<BrowserContext>;
};

const baseWithInternals = base as TestType<
  PlaywrightTestArgs & PlaywrightTestOptions & PlaywrightInternalTestFixtures,
  PlaywrightWorkerArgs &
    PlaywrightWorkerOptions &
    PlaywrightInternalWorkerFixtures
>;

/**
 * Playwright's `test` for editor specs. Reuses one warm Chromium renderer per
 * worker across clean passing tests with matching context options (navigating
 * through `about:blank` and clearing routes, cookies, storage, and listeners
 * between tests) so each test gets a fresh document/JS realm without paying
 * a fresh Chromium renderer boot. When a test fails or times out and
 * `test.fail()` did not expect that outcome, its output folder also holds
 * `editor-state.json`: every editor on every page and frame of every context
 * of the test's browser, read after the test's afterEach hooks and before
 * Playwright closes its context.
 */
export const test: TestType<
  PlaywrightTestArgs & PlaywrightTestOptions,
  PlaywrightWorkerArgs & PlaywrightWorkerOptions
> = baseWithInternals.extend<
  {
    _activeContextRef: { captured: boolean };
    _editorState: void;
    _warmContextLease: WarmPageEntry | null;
  },
  { _warmPagePool: WarmPagePool }
>({
  _activeContextRef: async ({ browserName: _browserName }, provide) => {
    await provide({ captured: false });
  },
  _warmPagePool: [
    async ({ browserName: _browserName }, provide) => {
      const pool = createWarmPagePool();
      try {
        await provide(pool);
      } finally {
        await pool.discard();
      }
    },
    { scope: 'worker' },
  ],
  _warmContextLease: async (
    {
      _combinedContextOptions,
      _reuseContext,
      _warmPagePool,
      actionTimeout,
      browser,
      browserName,
      navigationTimeout,
      screenshot,
      storageState,
      trace,
      video,
    },
    provide,
    testInfo
  ) => {
    if (
      !canReuseWarmPage({
        annotations: testInfo.annotations,
        browserName,
        contextOptions: _combinedContextOptions,
        reuseContext: _reuseContext,
        screenshot,
        storageState,
        trace,
        video,
      })
    ) {
      await _warmPagePool.discard({ closePagesFirst: true });
      await provide(null);
      return;
    }

    const {
      userAgent: _requestedUserAgent,
      viewport: requestedViewport,
      ...warmKeyOptions
    } = _combinedContextOptions;
    const key = serializeWarmPoolKey({
      actionTimeout,
      hasViewport: requestedViewport !== null,
      navigationTimeout,
      options: warmKeyOptions,
    });

    if (key === null) {
      await _warmPagePool.discard({ closePagesFirst: true });
      await provide(null);
      return;
    }

    const entry = await acquireWarmPageEntry({
      actionTimeout,
      browser,
      key,
      navigationTimeout,
      options: _combinedContextOptions,
      pool: _warmPagePool,
    });

    try {
      await provide(entry);
    } finally {
      await releaseWarmPageEntry({
        entry,
        pool: _warmPagePool,
        testInfo,
      });
    }
  },
  context: async (
    {
      _activeContextRef,
      _contextFactory,
      _reuseContext,
      _warmContextLease,
      browser,
    },
    provide,
    testInfo
  ) => {
    const captureOnFailure = async (activeContext: BrowserContext) => {
      if (_activeContextRef.captured || !shouldCaptureEditorState(testInfo)) {
        return;
      }
      _activeContextRef.captured = true;
      await saveEditorState(activeContext, [], testInfo).catch(notSaved);
    };

    if (_warmContextLease) {
      try {
        await provide(_warmContextLease.context);
      } finally {
        await captureOnFailure(_warmContextLease.context);
      }
      return;
    }
    const reusableBrowser = browser as unknown as ReusableBrowser;
    if (
      _reuseContext &&
      typeof reusableBrowser._newContextForReuse === 'function' &&
      typeof reusableBrowser._disconnectFromReusedContext === 'function'
    ) {
      const context = await reusableBrowser._newContextForReuse();
      try {
        await provide(context);
      } finally {
        await captureOnFailure(context);
        const reason =
          testInfo.status === 'timedOut'
            ? `Test timeout of ${testInfo.timeout}ms exceeded.`
            : 'Test ended.';
        await reusableBrowser._disconnectFromReusedContext(reason);
      }
      return;
    }
    const created = await _contextFactory();
    const context = 'context' in created ? created.context : created;
    const close =
      'close' in created && typeof created.close === 'function'
        ? created.close
        : async () => {
            await context.close().catch(() => {});
          };
    try {
      await provide(context);
    } finally {
      await captureOnFailure(context);
      await close();
    }
  },
  page: async ({ _reuseContext, _warmContextLease, context }, provide) => {
    if (_warmContextLease) {
      await provide(_warmContextLease.page);
      return;
    }
    if (_reuseContext) {
      const existing = context.pages()[0];
      await provide(existing ?? (await context.newPage()));
      return;
    }
    await provide(await context.newPage());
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
    // Its own time, so a slow capture never spends the time Playwright gives
    // the test's other teardown, and that teardown never cuts the capture short.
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
