import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import {
  expect as baseExpect,
  test as base,
  type BrowserContext,
  type BrowserContextOptions,
  type Frame,
  type PlaywrightTestArgs,
  type PlaywrightTestOptions,
  type PlaywrightWorkerArgs,
  type PlaywrightWorkerOptions,
  type TestInfo,
  type TestType,
} from '@playwright/test';

import { getFastPollIntervals } from './constants';
import { type FrameRead, readFrame, readOptions } from './read-frame';
import {
  acquireWarmPageEntry,
  canReuseWarmPage,
  createWarmPagePool,
  releaseWarmPageEntry,
  serializeWarmPoolKey,
  type WarmPageEntry,
  type WarmPagePool,
} from './warm-pool';

const READ_DEADLINE_MS = 4000;
const WRITE_DEADLINE_MS = 1000;
const FILE_BYTES = 4 * 1024 * 1024;
const FILE_CUT_NOTES_BYTES = 16 * 1024;
const FILE_NAME = 'editor-state.json';
const ERRORS_KEPT = 20;
const ERROR_MAX_CHARS = 4000;
const URL_CHARS = 2000;
const NAME_CHARS = 200;
const TITLE_CHARS = 1000;
const HEAVY_FIELDS = [
  'value',
  'renderedBlocks',
  'lastCommit',
  'kernelTrace',
] as const;

type FrameField =
  | { state: 'read'; value: FrameRead }
  | {
      state: 'unread';
      reason: 'closed' | 'deadline' | 'over-budget' | 'threw';
      message?: string;
    };

const clip = (text: string, chars: number) =>
  text.length > chars
    ? `${text.slice(0, chars)}… (${text.length} characters)`
    : text;

const sizeOf = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

const deadlineAfter = (ms: number) => {
  let passed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      passed = true;
      resolve();
    }, ms);
  });

  return { cancel: () => clearTimeout(timer), done, passed: () => passed };
};

const readFrameBefore = (
  frame: Frame,
  deadline: Promise<void>
): Promise<FrameField> =>
  Promise.race([
    frame.evaluate(readFrame, readOptions).then(
      (text): FrameField => ({
        state: 'read',
        value: JSON.parse(text) as FrameRead,
      }),
      (error: unknown): FrameField => ({
        state: 'unread',
        reason: frame.isDetached() ? 'closed' : 'threw',
        message: clip(String((error as Error)?.message ?? error), 500),
      })
    ),
    deadline.then((): FrameField => ({
      state: 'unread',
      reason: 'deadline',
      message: `not read within ${READ_DEADLINE_MS} ms`,
    })),
  ]);

const readBrowser = async (
  activeContext: BrowserContext | null,
  fallbackContexts: readonly BrowserContext[] = []
) => {
  const reading = deadlineAfter(READ_DEADLINE_MS);
  const owners = activeContext
    ? [
        activeContext,
        ...(activeContext.browser()?.contexts() ?? []).filter(
          (owner) => owner !== activeContext
        ),
      ]
    : [...fallbackContexts];
  const primary = activeContext ?? owners[0] ?? null;
  const contexts = await Promise.all(
    owners.map(async (owner, contextIndex) => ({
      context: contextIndex,
      testContext: owner === primary,
      pages: await Promise.all(
        owner.pages().map(async (page, pageIndex) => {
          const frames = page.frames();

          return {
            page: pageIndex,
            url: clip(page.url(), URL_CHARS),
            frames: await Promise.all(
              frames.map(async (frame, frameIndex) => {
                const parent = frame.parentFrame();

                return {
                  frame: frameIndex,
                  parent: parent ? frames.indexOf(parent) : null,
                  name: clip(frame.name(), NAME_CHARS) || null,
                  url: clip(frame.url(), URL_CHARS),
                  ...(await readFrameBefore(frame, reading.done)),
                };
              })
            ),
          };
        })
      ),
    }))
  );

  reading.cancel();

  return { complete: !reading.passed(), contexts };
};

type EditorState = {
  [field: string]: unknown;
  capture: { [field: string]: unknown; fileCuts: string[] };
  contexts: Awaited<ReturnType<typeof readBrowser>>['contexts'];
  omitted?: { contexts: number; frames: number; pages: number };
};

const serializeWithin = (state: EditorState) => {
  const limit = FILE_BYTES - FILE_CUT_NOTES_BYTES;
  const leftOut = `left out to keep ${FILE_NAME} under ${FILE_BYTES} bytes`;
  const own = state.contexts.filter((owner) => owner.testContext);
  const others = state.contexts.filter((owner) => !owner.testContext);
  const omitted = { contexts: 0, frames: 0, pages: 0 };
  const omit = (owners: EditorState['contexts']) => {
    for (const owner of owners) {
      omitted.contexts += 1;
      omitted.pages += owner.pages.length;

      for (const page of owner.pages) omitted.frames += page.frames.length;
    }
  };
  const slots = (owners: EditorState['contexts']) =>
    owners.flatMap((owner) =>
      owner.pages.flatMap((page) =>
        page.frames.map((_, index) => ({ frames: page.frames, index }))
      )
    );
  let bytes = sizeOf(state);
  const dropHeavyFields = (owners: EditorState['contexts'], where: string) => {
    let count = 0;

    for (const { frames, index } of slots(owners)) {
      const frame = frames[index];

      if (bytes <= limit) break;
      if (frame.state !== 'read') continue;

      const before = sizeOf(frame);

      for (const editor of frame.value.editors) {
        for (const name of HEAVY_FIELDS) {
          editor[name] = {
            state: 'unread',
            reason: 'over-budget',
            message: leftOut,
          };
        }
      }

      bytes += sizeOf(frame) - before;
      count += 1;
    }

    if (count > 0) {
      state.capture.fileCuts.push(
        `value, rendered blocks, last commit and kernel trace left out of ${count} frames in ${where}`
      );
    }
  };

  dropHeavyFields(others, 'other contexts');

  if (bytes > limit && others.length > 0) {
    omit(others);
    state.contexts = own;
    state.omitted = omitted;
    state.capture.fileCuts.push(`${others.length} other contexts left out`);
    bytes = sizeOf(state);
  }

  dropHeavyFields(own, "the test's own context");

  let shrunk = 0;

  for (const { frames, index } of slots(own)) {
    if (bytes <= limit) break;

    const { frame, name, parent, url } = frames[index];
    const address = {
      frame,
      parent,
      name,
      url,
      state: 'unread' as const,
      reason: 'over-budget' as const,
      message: leftOut,
    };

    bytes += sizeOf(address) - sizeOf(frames[index]);
    frames[index] = address;
    shrunk += 1;
  }

  if (shrunk > 0) {
    state.capture.fileCuts.push(
      `${shrunk} frames in the test's own context shrunk to their address`
    );
  }
  if (bytes > limit) {
    const kept = new Set<unknown>();
    let room =
      limit -
      sizeOf({
        ...state,
        contexts: own.map((owner) => ({
          ...owner,
          pages: owner.pages.map((page) => ({ ...page, frames: [] })),
        })),
      });

    for (const { frames, index } of slots(own)) {
      const size = sizeOf(frames[index]) + 1;

      if (size > room) break;

      kept.add(frames[index]);
      room -= size;
    }

    let left = 0;

    for (const owner of own) {
      for (const page of owner.pages) {
        left += page.frames.length;
        page.frames = page.frames.filter((frame) => kept.has(frame));
        left -= page.frames.length;
      }
    }

    if (left > 0) {
      omitted.frames += left;
      state.omitted = omitted;
      state.capture.fileCuts.push(`${left} frames left out entirely`);
    }
  }

  const text = JSON.stringify(state);

  if (Buffer.byteLength(text) <= FILE_BYTES) return text;

  omit(own);
  state.contexts = [];
  state.omitted = omitted;
  state.capture.fileCuts.push('every context left out');

  return JSON.stringify(state);
};

const warn = (message: string) => {
  process.stderr.write(`${message}\n`);
};
const notSaved = (error: unknown) =>
  warn(
    `${FILE_NAME} was not saved: ${String((error as Error)?.message ?? error)}`
  );

const saveWithin = async (text: string, testInfo: TestInfo) => {
  const path = join(testInfo.outputDir, FILE_NAME);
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
      `${FILE_NAME} was not saved in time: writing it took longer than ${WRITE_DEADLINE_MS} ms, so it is not attached to the report. A copy that still lands in the test's output folder holds the whole capture`
    );
  }
};

const shouldCaptureEditorState = (testInfo: TestInfo) =>
  testInfo.status !== testInfo.expectedStatus &&
  (testInfo.status === 'failed' || testInfo.status === 'timedOut');

const saveEditorState = async (
  activeContext: BrowserContext | null,
  fallbackContexts: readonly BrowserContext[],
  testInfo: TestInfo
) => {
  const started = Date.now();
  const errors = testInfo.errors.map((error) =>
    clip(
      stripVTControlCharacters(error.message ?? error.value ?? ''),
      ERROR_MAX_CHARS
    )
  );
  const timeoutRecorded = testInfo.status === 'timedOut';
  const { complete, contexts } = await readBrowser(
    activeContext,
    fallbackContexts
  );
  const text = serializeWithin({
    version: 1,
    test: {
      expectedStatus: testInfo.expectedStatus,
      file: testInfo.file,
      line: testInfo.line,
      project: clip(testInfo.project.name, NAME_CHARS),
      retry: testInfo.retry,
      status: testInfo.status,
      title: clip(testInfo.titlePath.slice(1).join(' > '), TITLE_CHARS),
    },
    errors: errors.slice(0, ERRORS_KEPT),
    ...(errors.length > ERRORS_KEPT && {
      omittedErrors: errors.length - ERRORS_KEPT,
    }),
    capture: {
      readAfter:
        'the test body, its afterEach hooks and the teardown of every fixture torn down before this capture',
      timeoutRecorded,
      ...(timeoutRecorded && {
        note: 'A timeout was recorded, so the page may have kept changing while it was read.',
      }),
      complete,
      milliseconds: Date.now() - started,
      fileCuts: [],
    },
    contexts,
  });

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
