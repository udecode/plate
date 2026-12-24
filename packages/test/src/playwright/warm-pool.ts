import type {
  Browser,
  BrowserContextOptions,
  CDPSession,
  Page,
  TestInfo,
} from '@playwright/test';

import {
  instrumentWarmEntry,
  readHttpOrigin,
  restoreListeners,
  snapshotListeners,
  type WarmOpSlot,
  type WarmPageEntry,
} from './warm-pool-instrument';
import {
  clearCurrentOriginStorage,
  installWarmStorageTracker,
  uaPlatformSignature,
} from './warm-pool-storage';

export { type WarmOpSlot, type WarmPageEntry } from './warm-pool-instrument';

const warmEntriesByPage = new WeakMap<Page, WarmPageEntry>();

export const isWarmPageTainted = (page: Page): boolean =>
  Boolean(warmEntriesByPage.get(page)?.tainted);

export const hasWarmDocumentRoutes = (page: Page): boolean =>
  Boolean(warmEntriesByPage.get(page)?.hasDocumentPageRoutes);

export const isWarmResetPending = (page: Page): boolean =>
  Boolean(warmEntriesByPage.get(page)?.resetPending);

export const markWarmResetPending = (page: Page): void => {
  const entry = warmEntriesByPage.get(page);
  if (entry) entry.resetPending = true;
};

export const clearWarmResetPending = (page: Page): void => {
  const entry = warmEntriesByPage.get(page);
  if (entry) entry.resetPending = false;
};

export const getWarmCdpSession = (page: Page): CDPSession | null =>
  warmEntriesByPage.get(page)?.cdpSession ?? null;

export const isWarmTrackedPage = (page: Page): boolean =>
  warmEntriesByPage.has(page);

export const isWarmOpInstalled = (page: Page, slot: WarmOpSlot): boolean =>
  Boolean(warmEntriesByPage.get(page)?.installedOpSlots.has(slot));

export const markWarmOpInstalled = (page: Page, slot: WarmOpSlot): void => {
  warmEntriesByPage.get(page)?.installedOpSlots.add(slot);
};

export const registerWarmNewDocumentScript = async (
  page: Page,
  source: string
): Promise<boolean> => {
  const entry = warmEntriesByPage.get(page);
  if (!entry?.cdpSession) return false;
  const currentUrl = page.url();
  if (currentUrl && currentUrl !== 'about:blank') {
    entry.pendingNewDocumentScripts.push(source);
    return true;
  }
  try {
    const result = (await entry.cdpSession.send(
      'Page.addScriptToEvaluateOnNewDocument',
      { source }
    )) as { identifier?: string };
    if (typeof result?.identifier === 'string') {
      entry.transientNewDocumentScriptIds.push(result.identifier);
      return true;
    }
  } catch {
    return false;
  }
  return false;
};

export type WarmPagePool = {
  discard: (options?: { closePagesFirst?: boolean }) => Promise<void>;
  entry: WarmPageEntry | null;
};

const readOptionMode = (option: unknown): string => {
  if (typeof option === 'string') return option;
  if (option && typeof option === 'object' && 'mode' in option) {
    const { mode } = option as { mode?: unknown };
    if (typeof mode === 'string') return mode;
  }
  return 'off';
};

export const serializeWarmPoolKey = (input: unknown): string | null => {
  if (input === null || input === undefined) return JSON.stringify(input);
  if (
    typeof input === 'boolean' ||
    typeof input === 'number' ||
    typeof input === 'string'
  ) {
    return JSON.stringify(input);
  }
  if (typeof input === 'function' || typeof input === 'symbol') return null;
  if (input instanceof Date) {
    return JSON.stringify({ $date: input.toISOString() });
  }
  if (input instanceof URL) {
    return JSON.stringify({ $url: input.href });
  }
  if (input instanceof RegExp) {
    return JSON.stringify({ $re: input.source, flags: input.flags });
  }
  if (input instanceof Uint8Array) {
    return JSON.stringify({ $bytes: Buffer.from(input).toString('base64') });
  }
  if (Array.isArray(input)) {
    const items: string[] = [];
    for (const item of input) {
      const encoded = serializeWarmPoolKey(item);
      if (encoded === null) return null;
      items.push(encoded);
    }
    return `[${items.join(',')}]`;
  }
  if (typeof input === 'object') {
    const proto = Object.getPrototypeOf(input);
    if (proto !== Object.prototype && proto !== null) return null;
    const entries: string[] = [];
    for (const key of Object.keys(input).sort()) {
      const field = (input as Record<string, unknown>)[key];
      if (field === undefined) continue;
      const encoded = serializeWarmPoolKey(field);
      if (encoded === null) return null;
      entries.push(`${JSON.stringify(key)}:${encoded}`);
    }
    return `{${entries.join(',')}}`;
  }
  return null;
};

export const canReuseWarmPage = ({
  annotations,
  browserName,
  contextOptions,
  reuseContext = false,
  screenshot,
  storageState,
  trace,
  video,
}: {
  annotations: ReadonlyArray<{ description?: string; type: string }>;
  browserName: string;
  contextOptions?: BrowserContextOptions;
  reuseContext?: boolean;
  screenshot: unknown;
  storageState: unknown;
  trace: unknown;
  video: unknown;
}) =>
  process.env.PLATE_BROWSER_REUSE_PAGE !== '0' &&
  !reuseContext &&
  browserName === 'chromium' &&
  storageState === undefined &&
  !contextOptions?.recordHar &&
  !contextOptions?.recordVideo &&
  readOptionMode(trace) === 'off' &&
  readOptionMode(video) === 'off' &&
  readOptionMode(screenshot) !== 'on' &&
  !annotations.some(
    (a) =>
      a.type.endsWith('-browser-profile') &&
      (a.description === 'heavy' ||
        a.description === 'serial' ||
        a.description === 'context-heavy')
  );

export const createWarmPagePool = (): WarmPagePool => {
  const pool: WarmPagePool = {
    entry: null,
    discard: async ({ closePagesFirst = false } = {}) => {
      const current = pool.entry;
      pool.entry = null;
      if (!current) return;
      warmEntriesByPage.delete(current.page);
      await Promise.all([
        current.cdpSession?.detach().catch(() => {}),
        ...[...current.openedCdpSessions].map((s) =>
          s.detach().catch(() => {})
        ),
      ]);
      current.openedCdpSessions.clear();
      if (closePagesFirst) {
        // Closing stale pages before context.close() stops _setupArtifacts from
        // capturing about:blank during a subsequent test's setup phase.
        await Promise.all(
          current.context.pages().map((p) => p.close().catch(() => {}))
        );
      }
      await current.context.close().catch(() => {});
    },
  };
  return pool;
};

export const acquireWarmPageEntry = async ({
  actionTimeout,
  browser,
  key,
  navigationTimeout,
  options,
  pool,
}: {
  actionTimeout: number;
  browser: Browser;
  key: string;
  navigationTimeout: number;
  options: BrowserContextOptions;
  pool: WarmPagePool;
}): Promise<WarmPageEntry> => {
  if (
    pool.entry &&
    (pool.entry.key !== key || pool.entry.tainted || pool.entry.page.isClosed())
  ) {
    await pool.discard({ closePagesFirst: true });
  }
  if (!pool.entry) {
    const { userAgent: _initialUserAgent, ...contextOptionsWithoutUa } =
      options;
    const context = await browser.newContext(contextOptionsWithoutUa);
    if (actionTimeout) {
      context.setDefaultTimeout(actionTimeout);
    }
    if (navigationTimeout) {
      context.setDefaultNavigationTimeout(navigationTimeout);
    }
    const page = await context.newPage();
    const [, rawCdp, realDefaultUserAgent] = await Promise.all([
      installWarmStorageTracker(page),
      context.newCDPSession(page).catch(() => null),
      page.evaluate(() => navigator.userAgent).catch(() => null),
    ]);
    const cdpSession =
      rawCdp && typeof rawCdp.send === 'function' ? rawCdp : null;
    const defaultUserAgent =
      typeof realDefaultUserAgent === 'string' &&
      realDefaultUserAgent.length > 0
        ? realDefaultUserAgent
        : null;
    const resolvedViewport =
      options.viewport === undefined
        ? { height: 720, width: 1280 }
        : options.viewport;
    const entry: WarmPageEntry = {
      cdpSession,
      context,
      contextListeners: new Map(),
      currentUserAgent: defaultUserAgent,
      defaultUserAgent,
      defaultViewport: resolvedViewport,
      hasDocumentPageRoutes: false,
      hasPageRoutes: false,
      heldKeys: new Set(),
      heldMouseButtons: new Set(),
      installedOpSlots: new Set(),
      key,
      mediaEmulated: false,
      openedCdpSessions: new Set(),
      origEmulateMedia: page.emulateMedia.bind(page),
      origGoto: page.goto.bind(page),
      origReload:
        typeof page.reload === 'function' ? page.reload.bind(page) : undefined,
      page,
      pageListeners: new Map(),
      pendingNewDocumentScripts: [],
      resetPending: false,
      resetViewportSize: page.setViewportSize.bind(page),
      tainted: false,
      transientNewDocumentScriptIds: [],
      viewportDirty: false,
      visitedOrigins: new Set(),
    };
    warmEntriesByPage.set(page, entry);
    context.on('serviceworker', () => {
      entry.tainted = true;
    });
    context.on('page', (opened) => {
      if (opened !== page) entry.tainted = true;
    });
    page.on('framenavigated', (frame) => {
      if (typeof page.mainFrame !== 'function' || frame === page.mainFrame()) {
        entry.resetPending = false;
        entry.installedOpSlots.clear();
      }
      const url = frame.url();
      if (
        !url ||
        url === 'about:blank' ||
        url === 'about:srcdoc' ||
        url.startsWith('data:') ||
        url.startsWith('blob:')
      ) {
        return;
      }
      const origin = readHttpOrigin(url);
      if (origin) entry.visitedOrigins.add(origin);
      else entry.tainted = true;
    });
    entry.contextListeners = snapshotListeners(context);
    entry.pageListeners = snapshotListeners(page);
    instrumentWarmEntry(entry);
    pool.entry = entry;
  }

  const { entry } = pool;
  const targetViewport =
    options.viewport === undefined
      ? { height: 720, width: 1280 }
      : options.viewport;
  const targetUserAgent =
    typeof options.userAgent === 'string'
      ? options.userAgent
      : entry.defaultUserAgent;
  if (targetUserAgent !== null && entry.currentUserAgent !== targetUserAgent) {
    if (entry.cdpSession) {
      try {
        const previousUa = entry.currentUserAgent;
        await entry.cdpSession.send('Emulation.setUserAgentOverride', {
          userAgent: targetUserAgent,
        });
        entry.currentUserAgent = targetUserAgent;
        // Module-level UA constants (e.g. IS_APPLE) cache navigator.userAgent
        // per document realm; reset to about:blank only when platform flags
        // change so same-OS version overrides keep the warm example document.
        if (
          entry.page.url() !== 'about:blank' &&
          uaPlatformSignature(previousUa) !==
            uaPlatformSignature(targetUserAgent)
        ) {
          entry.resetPending = false;
          await entry.origGoto('about:blank', { waitUntil: 'commit' });
        }
      } catch {
        await pool.discard({ closePagesFirst: true });
        return acquireWarmPageEntry({
          actionTimeout,
          browser,
          key,
          navigationTimeout,
          options,
          pool,
        });
      }
    } else {
      await pool.discard({ closePagesFirst: true });
      return acquireWarmPageEntry({
        actionTimeout,
        browser,
        key,
        navigationTimeout,
        options,
        pool,
      });
    }
  } else if (
    targetUserAgent === null &&
    entry.currentUserAgent !== null &&
    entry.cdpSession
  ) {
    await entry.cdpSession
      .send('Emulation.setUserAgentOverride', { userAgent: '' })
      .catch(() => {});
    entry.currentUserAgent = null;
    if (entry.page.url() !== 'about:blank') {
      entry.resetPending = false;
      await entry.origGoto('about:blank', { waitUntil: 'commit' });
    }
  }
  if (
    targetViewport &&
    (entry.defaultViewport?.width !== targetViewport.width ||
      entry.defaultViewport?.height !== targetViewport.height)
  ) {
    await entry.resetViewportSize(targetViewport);
    entry.defaultViewport = targetViewport;
  }
  entry.hasDocumentPageRoutes = false;
  entry.hasPageRoutes = false;
  entry.heldKeys.clear();
  entry.heldMouseButtons.clear();
  entry.mediaEmulated = false;
  entry.tainted = false;
  entry.viewportDirty = false;
  entry.visitedOrigins.clear();
  const initialOrigin = readHttpOrigin(entry.page.url());
  if (initialOrigin) entry.visitedOrigins.add(initialOrigin);
  return entry;
};

export const releaseWarmPageEntry = async ({
  entry,
  pool,
  testInfo,
}: {
  entry: WarmPageEntry;
  pool: WarmPagePool;
  testInfo: TestInfo;
}) => {
  const failed =
    testInfo.status !== testInfo.expectedStatus &&
    (testInfo.status === 'failed' || testInfo.status === 'timedOut');
  const currentUrl = entry.page.isClosed() ? '' : entry.page.url();
  const currentOrigin = currentUrl ? readHttpOrigin(currentUrl) : null;
  const soleOrigin =
    entry.visitedOrigins.size === 1
      ? entry.visitedOrigins.values().next().value
      : null;
  const originsReusable =
    entry.visitedOrigins.size === 0 ||
    (soleOrigin !== null && soleOrigin === currentOrigin);
  const reusable =
    !failed &&
    testInfo.status === 'passed' &&
    !entry.tainted &&
    originsReusable &&
    (!entry.viewportDirty || entry.defaultViewport !== null) &&
    entry.heldKeys.size === 0 &&
    entry.heldMouseButtons.size === 0 &&
    !entry.page.isClosed() &&
    entry.context.pages().length === 1;

  if (!reusable) {
    await pool.discard();
    return;
  }

  try {
    restoreListeners(entry.page, entry.pageListeners);
    restoreListeners(entry.context, entry.contextListeners);
    const lingeringSessions = [...entry.openedCdpSessions];
    entry.openedCdpSessions.clear();
    entry.pendingNewDocumentScripts.length = 0;
    const transientScripts = entry.transientNewDocumentScriptIds.splice(0);
    const [clearResult] = await Promise.all([
      soleOrigin
        ? clearCurrentOriginStorage(entry.page)
        : Promise.resolve(null),
      ...transientScripts.map((identifier) =>
        entry.cdpSession
          ?.send('Page.removeScriptToEvaluateOnNewDocument', { identifier })
          .catch(() => {})
      ),
      ...lingeringSessions.map((session) => session.detach().catch(() => {})),
      entry.viewportDirty && entry.defaultViewport
        ? entry.resetViewportSize(entry.defaultViewport)
        : Promise.resolve(),
      entry.mediaEmulated
        ? entry.origEmulateMedia({
            colorScheme: null,
            contrast: null,
            forcedColors: null,
            media: null,
            reducedMotion: null,
          })
        : Promise.resolve(),
      entry.hasPageRoutes
        ? entry.page.unrouteAll({ behavior: 'ignoreErrors' })
        : Promise.resolve(),
    ]);
    entry.mediaEmulated = false;
    const needsMouseReset = clearResult?.pointerDirty !== false;
    if (clearResult?.reset) {
      entry.resetPending = true;
      await Promise.all([
        needsMouseReset ? entry.page.mouse.move(0, 0) : Promise.resolve(),
        clearResult.hasCookies
          ? entry.context.clearCookies()
          : Promise.resolve(),
      ]);
      return;
    }
    entry.resetPending = false;
    if (!soleOrigin && currentUrl === 'about:blank') {
      return;
    }
    const clearCookiesPostGoto = Boolean(soleOrigin && entry.cdpSession);
    await Promise.all([
      needsMouseReset ? entry.page.mouse.move(0, 0) : Promise.resolve(),
      clearCookiesPostGoto ? Promise.resolve() : entry.context.clearCookies(),
    ]);
    await entry.origGoto('about:blank', { waitUntil: 'commit' });
    // Clear origin storage again after navigation so pagehide handlers cannot
    // persist data into the next same-origin test.
    if (soleOrigin && entry.cdpSession) {
      await entry.cdpSession.send('Storage.clearDataForOrigin', {
        origin: soleOrigin,
        storageTypes: 'local_storage,cookies',
      });
    }
  } catch {
    await pool.discard();
  }
};
