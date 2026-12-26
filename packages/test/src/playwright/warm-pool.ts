import type {
  Browser,
  BrowserContextOptions,
  CDPSession,
  TestInfo,
} from '@playwright/test';

import {
  instrumentWarmEntry,
  restoreListeners,
  snapshotListeners,
  type WarmPageEntry,
} from './warm-pool-instrument';
import { warmEntriesByPage } from './warm-pool-registry';
import { readHttpOrigin } from './warm-pool-remount';
import {
  clearCurrentOriginStorage,
  installWarmStorageTracker,
  uaPlatformSignature,
} from './warm-pool-storage';

export { type WarmOpSlot, type WarmPageEntry } from './warm-pool-instrument';
export { canReuseWarmPage, serializeWarmPoolKey } from './warm-pool-key';
export {
  clearWarmResetPending,
  getWarmCdpSession,
  hasWarmDocumentRoutes,
  isWarmOpInstalled,
  isWarmPageTainted,
  isWarmResetPending,
  isWarmTrackedPage,
  markWarmOpInstalled,
  markWarmResetPending,
  registerWarmNewDocumentScript,
} from './warm-pool-registry';

export type WarmPagePool = {
  discard: (options?: { closePagesFirst?: boolean }) => Promise<void>;
  entry: WarmPageEntry | null;
};

const detachSession = (session: CDPSession | null) =>
  session?.detach().catch(() => {});

const IMAGE_URL_RE = /\.(?:avif|gif|ico|jpe?g|png|svg|webp)(?:[?#]|$)/i;
const IMAGE_DIMENSIONS_RE = /\/(\d{1,4})\/(\d{1,4})(?:\.[a-z0-9]+)?(?:[?#]|$)/i;

const buildStubExternalImageSvgBase64 = (url: string) => {
  const match = IMAGE_DIMENSIONS_RE.exec(url);
  const width = match ? Number(match[1]) : 160;
  const height = match ? Number(match[2]) : 90;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"/>`
  ).toString('base64');
};

const installCdpHttpsStub = async (
  cdpSession: CDPSession,
  entry: WarmPageEntry
) => {
  cdpSession.on(
    'Fetch.requestPaused',
    ({
      request,
      requestId,
      resourceType,
    }: {
      request: { url: string };
      requestId: string;
      resourceType?: string;
    }) => {
      if (entry.hasPageRoutes) {
        void cdpSession
          .send('Fetch.continueRequest', { requestId })
          .catch(() => {});
        return;
      }
      if (resourceType === 'Image' || IMAGE_URL_RE.test(request.url)) {
        void cdpSession
          .send('Fetch.fulfillRequest', {
            body: buildStubExternalImageSvgBase64(request.url),
            requestId,
            responseCode: 200,
            responseHeaders: [
              { name: 'access-control-allow-origin', value: '*' },
              { name: 'content-type', value: 'image/svg+xml' },
            ],
          })
          .catch(() => {});
        return;
      }
      void cdpSession
        .send('Fetch.fulfillRequest', {
          body: '',
          requestId,
          responseCode: 204,
          responseHeaders: [],
        })
        .catch(() => {});
    }
  );
  await cdpSession
    .send('Fetch.enable', {
      patterns: [{ requestStage: 'Request', urlPattern: 'https://*' }],
    })
    .catch(() => {});
};

export const createWarmPagePool = (): WarmPagePool => {
  const pool: WarmPagePool = {
    entry: null,
    discard: async ({ closePagesFirst = false } = {}) => {
      const current = pool.entry;
      pool.entry = null;
      if (!current) return;
      warmEntriesByPage.delete(current.page);
      await Promise.all([
        detachSession(current.cdpSession),
        ...[...current.openedCdpSessions].map(detachSession),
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

export const acquireWarmPageEntry = async (params: {
  actionTimeout: number;
  browser: Browser;
  key: string;
  navigationTimeout: number;
  options: BrowserContextOptions;
  pool: WarmPagePool;
}): Promise<WarmPageEntry> => {
  const { actionTimeout, browser, key, navigationTimeout, options, pool } =
    params;
  if (
    pool.entry &&
    (pool.entry.key !== key || pool.entry.tainted || pool.entry.page.isClosed())
  ) {
    await pool.discard({ closePagesFirst: true });
  }
  const targetViewport =
    options.viewport === undefined
      ? { height: 720, width: 1280 }
      : options.viewport;

  if (!pool.entry) {
    const { userAgent: _initialUserAgent, ...contextOptionsWithoutUa } =
      options;
    const context = await browser.newContext(contextOptionsWithoutUa);
    if (actionTimeout) context.setDefaultTimeout(actionTimeout);
    if (navigationTimeout) {
      context.setDefaultNavigationTimeout(navigationTimeout);
    }
    const page = await context.newPage();
    const shouldStubHttps =
      process.env.PLATE_BROWSER_STUB_EXTERNAL_HTTPS === '1';
    const entry: WarmPageEntry = {
      cdpSession: null,
      context,
      contextListeners: new Map(),
      currentUserAgent: null,
      defaultUserAgent: null,
      defaultViewport: targetViewport,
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
    const [, rawCdp, realDefaultUserAgent] = await Promise.all([
      installWarmStorageTracker(page),
      context
        .newCDPSession(page)
        .then(async (session) => {
          if (
            shouldStubHttps &&
            session &&
            typeof session.send === 'function' &&
            typeof (session as { on?: unknown }).on === 'function'
          ) {
            await installCdpHttpsStub(session, entry);
          }
          return session;
        })
        .catch(() => null),
      page.evaluate(() => navigator.userAgent).catch(() => null),
    ]);
    const cdpSession =
      rawCdp && typeof rawCdp.send === 'function' ? rawCdp : null;
    const defaultUserAgent =
      typeof realDefaultUserAgent === 'string' &&
      realDefaultUserAgent.length > 0
        ? realDefaultUserAgent
        : null;
    entry.cdpSession = cdpSession;
    entry.currentUserAgent = defaultUserAgent;
    entry.defaultUserAgent = defaultUserAgent;
    warmEntriesByPage.set(page, entry);
    context.on('serviceworker', () => {
      entry.tainted = true;
    });
    context.on('page', (opened) => {
      if (opened !== page) entry.tainted = true;
    });
    page.on('framenavigated', (frame) => {
      const isMainFrame =
        typeof page.mainFrame !== 'function' || frame === page.mainFrame();
      if (isMainFrame) {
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
  const targetUserAgent =
    typeof options.userAgent === 'string'
      ? options.userAgent
      : entry.defaultUserAgent;
  const clearToBlank = async () => {
    if (entry.page.url() === 'about:blank') return;
    entry.resetPending = false;
    await entry.origGoto('about:blank', { waitUntil: 'commit' });
  };
  if (targetUserAgent !== null && entry.currentUserAgent !== targetUserAgent) {
    const retryFresh = async () => {
      await pool.discard({ closePagesFirst: true });
      return acquireWarmPageEntry(params);
    };
    if (!entry.cdpSession) return retryFresh();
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
        uaPlatformSignature(previousUa) !== uaPlatformSignature(targetUserAgent)
      ) {
        await clearToBlank();
      }
    } catch {
      return retryFresh();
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
    await clearToBlank();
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
      soleOrigin ? clearCurrentOriginStorage(entry.page) : null,
      ...transientScripts.map((identifier) =>
        entry.cdpSession
          ?.send('Page.removeScriptToEvaluateOnNewDocument', { identifier })
          .catch(() => {})
      ),
      ...lingeringSessions.map(detachSession),
      entry.viewportDirty &&
        entry.defaultViewport &&
        entry.resetViewportSize(entry.defaultViewport),
      entry.mediaEmulated &&
        entry.origEmulateMedia({
          colorScheme: null,
          contrast: null,
          forcedColors: null,
          media: null,
          reducedMotion: null,
        }),
      entry.hasPageRoutes &&
        entry.page.unrouteAll({ behavior: 'ignoreErrors' }),
    ]);
    entry.mediaEmulated = false;
    const needsMouseReset = clearResult?.pointerDirty !== false;
    if (clearResult?.reset) {
      entry.resetPending = true;
      await Promise.all([
        needsMouseReset && entry.page.mouse.move(0, 0),
        clearResult.hasCookies && entry.context.clearCookies(),
      ]);
      return;
    }
    entry.resetPending = false;
    if (!soleOrigin && currentUrl === 'about:blank') return;
    const clearCookiesPostGoto = Boolean(soleOrigin && entry.cdpSession);
    await Promise.all([
      needsMouseReset && entry.page.mouse.move(0, 0),
      !clearCookiesPostGoto && entry.context.clearCookies(),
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
