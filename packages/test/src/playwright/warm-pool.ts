import type {
  Browser,
  BrowserContext,
  BrowserContextOptions,
  CDPSession,
  Page,
  TestInfo,
} from '@playwright/test';

type ListenerCallback = (...args: never[]) => unknown;
type EmitterLike = {
  eventNames(): Array<string | symbol>;
  listeners(event: string | symbol): ListenerCallback[];
  off(event: string | symbol, listener: ListenerCallback): unknown;
};

export type WarmPageEntry = {
  cdpSession: CDPSession | null;
  context: BrowserContext;
  contextListeners: Map<string | symbol, Set<ListenerCallback>>;
  currentUserAgent: string | null;
  defaultUserAgent: string | null;
  defaultViewport: { height: number; width: number } | null;
  hasDocumentPageRoutes: boolean;
  hasPageRoutes: boolean;
  heldKeys: Set<string>;
  heldMouseButtons: Set<'left' | 'middle' | 'right'>;
  key: string;
  mediaEmulated: boolean;
  openedCdpSessions: Set<CDPSession>;
  origEmulateMedia: Page['emulateMedia'];
  origGoto: Page['goto'];
  origReload?: Page['reload'];
  page: Page;
  pageListeners: Map<string | symbol, Set<ListenerCallback>>;
  pendingNewDocumentScripts: string[];
  resetPending: boolean;
  resetViewportSize: Page['setViewportSize'];
  tainted: boolean;
  transientNewDocumentScriptIds: string[];
  viewportDirty: boolean;
  visitedOrigins: Set<string>;
};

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

const flushPendingNewDocumentScripts = async (entry: WarmPageEntry) => {
  if (!entry.cdpSession || entry.pendingNewDocumentScripts.length === 0) return;
  const scripts = entry.pendingNewDocumentScripts.splice(0);
  await Promise.all(
    scripts.map(async (source) => {
      try {
        const result = (await entry.cdpSession!.send(
          'Page.addScriptToEvaluateOnNewDocument',
          { source }
        )) as { identifier?: string };
        if (typeof result?.identifier === 'string') {
          entry.transientNewDocumentScriptIds.push(result.identifier);
        }
      } catch {
        // Ignore detached sessions.
      }
    })
  );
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

const asEmitter = (target: unknown): EmitterLike | null => {
  const c = target as Partial<EmitterLike> | null;
  return c &&
    typeof c === 'object' &&
    typeof c.eventNames === 'function' &&
    typeof c.listeners === 'function' &&
    typeof c.off === 'function'
    ? (c as EmitterLike)
    : null;
};

const snapshotListeners = (target: unknown) => {
  const map = new Map<string | symbol, Set<ListenerCallback>>();
  const emitter = asEmitter(target);
  if (!emitter) return map;
  for (const event of emitter.eventNames()) {
    map.set(event, new Set(emitter.listeners(event)));
  }
  return map;
};

const restoreListeners = (
  target: unknown,
  snapshot: Map<string | symbol, Set<ListenerCallback>>
) => {
  const emitter = asEmitter(target);
  if (!emitter) return;
  for (const event of emitter.eventNames()) {
    const baseline = snapshot.get(event);
    for (const listener of emitter.listeners(event)) {
      if (!baseline?.has(listener)) emitter.off(event, listener);
    }
  }
};

const readOptionMode = (option: unknown): string => {
  if (typeof option === 'string') return option;
  if (option && typeof option === 'object' && 'mode' in option) {
    const { mode } = option as { mode?: unknown };
    if (typeof mode === 'string') return mode;
  }
  return 'off';
};

const readHttpOrigin = (url: string): string | null => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
};

const markOnCall = <T extends object>(
  target: T | undefined,
  methods: readonly PropertyKey[],
  onCall: () => void
) => {
  if (!target) return;
  const record = target as Record<PropertyKey, unknown>;
  for (const method of methods) {
    const original = record[method];
    if (typeof original !== 'function') continue;
    record[method] = function markAndInvoke(this: unknown, ...args: unknown[]) {
      onCall();
      return (original as (...inner: unknown[]) => unknown).apply(this, args);
    };
  }
};

const markAllOwnMethods = (target: unknown, onCall: () => void) => {
  if (!target || typeof target !== 'object') return;
  const proto = Object.getPrototypeOf(target) as object | null;
  const keys = new Set<PropertyKey>([
    ...Object.keys(target),
    ...(proto && proto !== Object.prototype
      ? Object.getOwnPropertyNames(proto).filter((k) => k !== 'constructor')
      : []),
  ]);
  markOnCall(target, [...keys], onCall);
};

const CONTEXT_TAINT_METHODS: readonly string[] = [
  'addCookies',
  'addInitScript',
  'clearPermissions',
  'exposeBinding',
  'exposeFunction',
  'grantPermissions',
  'newPage',
  'route',
  'routeFromHAR',
  'routeWebSocket',
  'setDefaultNavigationTimeout',
  'setDefaultTimeout',
  'setExtraHTTPHeaders',
  'setGeolocation',
  'setHTTPCredentials',
  'setOffline',
  'setStorageState',
];
const PAGE_TAINT_METHODS: ReadonlyArray<keyof Page> = [
  'addInitScript',
  'addLocatorHandler',
  'addScriptTag',
  'addStyleTag',
  'exposeBinding',
  'exposeFunction',
  'routeFromHAR',
  'routeWebSocket',
  'setDefaultNavigationTimeout',
  'setDefaultTimeout',
  'setExtraHTTPHeaders',
];
const CLOCK_TAINT_METHODS: ReadonlyArray<keyof Page['clock']> = [
  'fastForward',
  'install',
  'pauseAt',
  'resume',
  'runFor',
  'setFixedTime',
  'setSystemTime',
];
const TRACING_TAINT_METHODS: readonly string[] = ['start', 'startChunk'];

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

const isNonDocumentRoutePattern = (
  pattern: unknown,
  currentUrl: string
): boolean => {
  if (typeof pattern === 'function') {
    const pageOrigin = readHttpOrigin(currentUrl);
    if (!pageOrigin) return false;
    try {
      const matcher = pattern as (url: URL) => boolean;
      return (
        !matcher(new URL(currentUrl)) &&
        !matcher(new URL('/_next/static/chunk.js', pageOrigin))
      );
    } catch {
      return false;
    }
  }
  if (typeof pattern !== 'string') return false;
  if (pattern.startsWith('**/api/')) return true;
  if (pattern.startsWith('http://') || pattern.startsWith('https://')) {
    const patternOrigin = readHttpOrigin(pattern);
    const pageOrigin = readHttpOrigin(currentUrl);
    if (patternOrigin && (!pageOrigin || patternOrigin !== pageOrigin)) {
      return true;
    }
  }
  return false;
};

export const instrumentWarmEntry = (entry: WarmPageEntry) => {
  const taint = () => {
    entry.tainted = true;
  };
  markOnCall(entry.context, CONTEXT_TAINT_METHODS, taint);
  markOnCall(entry.context.clock, CLOCK_TAINT_METHODS, taint);
  markOnCall(entry.context.tracing, TRACING_TAINT_METHODS, taint);
  markAllOwnMethods(
    (entry.context as unknown as { credentials?: unknown }).credentials,
    taint
  );
  markOnCall(entry.page, PAGE_TAINT_METHODS, taint);
  markOnCall(entry.page.clock, CLOCK_TAINT_METHODS, taint);
  markOnCall(entry.page, ['emulateMedia'], () => {
    entry.mediaEmulated = true;
  });
  markOnCall(entry.page, ['setViewportSize'], () => {
    entry.viewportDirty = true;
  });
  const origRoute = entry.page.route.bind(entry.page);
  entry.page.route = ((...args: Parameters<Page['route']>) => {
    entry.hasPageRoutes = true;
    if (!isNonDocumentRoutePattern(args[0], entry.page.url())) {
      entry.hasDocumentPageRoutes = true;
    }
    return origRoute(...args);
  }) as Page['route'];

  const { origGoto, origReload } = entry;
  if (origReload) {
    entry.page.reload = async (options?: Parameters<Page['reload']>[0]) => {
      await flushPendingNewDocumentScripts(entry);
      try {
        return await origReload(options);
      } finally {
        entry.resetPending = false;
      }
    };
  }
  entry.page.goto = async (
    url: string,
    options?: Parameters<Page['goto']>[1]
  ) => {
    if (
      entry.resetPending &&
      !entry.tainted &&
      !entry.hasDocumentPageRoutes &&
      !options?.referer &&
      entry.context.pages().length === 1
    ) {
      const currentUrl = entry.page.url();
      let sameRoute = false;
      let crossExampleSlug: string | null = null;
      let targetHref = '';
      try {
        if (currentUrl && currentUrl !== 'about:blank') {
          const current = new URL(currentUrl);
          const target = new URL(url, current.origin);
          targetHref = target.href;
          sameRoute =
            target.origin === current.origin &&
            target.pathname === current.pathname &&
            target.search === current.search &&
            target.hash === current.hash;
          if (!sameRoute && target.origin === current.origin) {
            const currentDir = current.pathname.slice(
              0,
              current.pathname.lastIndexOf('/') + 1
            );
            const targetDir = target.pathname.slice(
              0,
              target.pathname.lastIndexOf('/') + 1
            );
            if (
              currentDir === targetDir &&
              currentDir.startsWith('/examples/') &&
              currentDir !== '/examples/'
            ) {
              const slug = target.pathname
                .slice(targetDir.length)
                .replace(/\/$/u, '');
              if (slug && !slug.includes('/')) {
                crossExampleSlug = slug;
              }
            }
          }
        }
      } catch {
        sameRoute = false;
        crossExampleSlug = null;
      }
      if (sameRoute || crossExampleSlug) {
        entry.resetPending = false;
        const remounted = await entry.page
          .evaluate(
            async ({
              exampleId,
              href,
            }: {
              exampleId: string | null;
              href: string;
            }) => {
              const controller = (
                window as {
                  __EDITOR_EXAMPLE_RESET__?: {
                    isMounted?: () => boolean;
                    mount?: (opts?: {
                      exampleId?: string;
                      url?: string;
                    }) => Promise<void> | void;
                    supportsExample?: (id: string) => boolean;
                  };
                }
              ).__EDITOR_EXAMPLE_RESET__;
              if (
                typeof controller?.mount !== 'function' ||
                controller.isMounted?.() === true
              ) {
                return false;
              }
              if (
                exampleId &&
                typeof controller.supportsExample === 'function' &&
                !controller.supportsExample(exampleId)
              ) {
                return false;
              }
              window.getSelection()?.removeAllRanges();
              await controller.mount({
                ...(exampleId ? { exampleId } : {}),
                url: href || window.location.href,
              });
              return true;
            },
            { exampleId: crossExampleSlug, href: targetHref }
          )
          .catch(() => false);
        if (remounted) {
          return {
            ok: () => true,
            status: () => 200,
            url: () => entry.page.url(),
          } as unknown as Awaited<ReturnType<Page['goto']>>;
        }
        entry.resetPending = true;
      }
    }
    await flushPendingNewDocumentScripts(entry);
    try {
      return await origGoto(url, options);
    } finally {
      entry.resetPending = false;
    }
  };

  const origNewCdpSession = entry.context.newCDPSession.bind(entry.context);
  entry.context.newCDPSession = async (target) => {
    if (target === entry.page && entry.cdpSession) {
      const base = entry.cdpSession;
      const addedListeners: Array<{
        event: string | symbol;
        listener: (...args: any[]) => void;
      }> = [];
      let detached = false;
      const cleanupListeners = () => {
        if (detached) return;
        detached = true;
        entry.openedCdpSessions.delete(proxy);
        if (typeof (base as { off?: unknown }).off === 'function') {
          for (const { event, listener } of addedListeners.splice(0)) {
            (base as unknown as EmitterLike).off(
              event,
              listener as ListenerCallback
            );
          }
        } else {
          addedListeners.length = 0;
        }
      };
      const proxy = new Proxy(base, {
        get(targetSession, prop, receiver) {
          if (prop === 'send') {
            return (...args: Parameters<CDPSession['send']>) => {
              if (
                typeof args[0] === 'string' &&
                !args[0].startsWith('Input.')
              ) {
                entry.tainted = true;
              }
              return Reflect.apply(targetSession.send, targetSession, args);
            };
          }
          if (prop === 'detach') {
            return async () => {
              cleanupListeners();
            };
          }
          if (
            prop === 'on' ||
            prop === 'addListener' ||
            prop === 'once' ||
            prop === 'prependListener'
          ) {
            return (
              event: string | symbol,
              listener: (...args: any[]) => void
            ) => {
              addedListeners.push({ event, listener });
              const fn = Reflect.get(targetSession, prop, receiver) as (
                ev: string | symbol,
                cb: (...args: any[]) => void
              ) => unknown;
              return fn.call(targetSession, event, listener);
            };
          }
          const value = Reflect.get(targetSession, prop, receiver);
          return typeof value === 'function'
            ? value.bind(targetSession)
            : value;
        },
      });
      entry.openedCdpSessions.add(proxy);
      return proxy;
    }

    const session = await origNewCdpSession(target);
    entry.openedCdpSessions.add(session);
    const origSend = session.send;
    const origDetach = session.detach.bind(session);
    session.send = ((...args: Parameters<CDPSession['send']>) => {
      if (typeof args[0] === 'string' && !args[0].startsWith('Input.')) {
        entry.tainted = true;
      }
      return Reflect.apply(origSend, session, args);
    }) as CDPSession['send'];
    session.detach = async () => {
      entry.openedCdpSessions.delete(session);
      return origDetach();
    };
    return session;
  };

  const origKeyDown = entry.page.keyboard.down.bind(entry.page.keyboard);
  const origKeyUp = entry.page.keyboard.up.bind(entry.page.keyboard);
  entry.page.keyboard.down = async (key: string) => {
    entry.heldKeys.add(key);
    return origKeyDown(key);
  };
  entry.page.keyboard.up = async (key: string) => {
    const result = await origKeyUp(key);
    entry.heldKeys.delete(key);
    return result;
  };

  const origMouseDown = entry.page.mouse.down.bind(entry.page.mouse);
  const origMouseUp = entry.page.mouse.up.bind(entry.page.mouse);
  entry.page.mouse.down = async (options?: {
    button?: 'left' | 'middle' | 'right';
    clickCount?: number;
  }) => {
    entry.heldMouseButtons.add(options?.button ?? 'left');
    return origMouseDown(options);
  };
  entry.page.mouse.up = async (options?: {
    button?: 'left' | 'middle' | 'right';
    clickCount?: number;
  }) => {
    const result = await origMouseUp(options);
    entry.heldMouseButtons.delete(options?.button ?? 'left');
    return result;
  };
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
    await page
      .addInitScript(() => {
        type WarmTrackingWindow = Window & {
          __EDITOR_CACHES_DIRTY__?: boolean;
          __EDITOR_IDB_DIRTY__?: boolean;
          __EDITOR_POINTER_DIRTY__?: boolean;
          __EDITOR_STORAGE_TRACKED__?: boolean;
          __EDITOR_SW_DIRTY__?: boolean;
        };
        let targetWin: WarmTrackingWindow;
        if (window === window.top) {
          targetWin = window;
          targetWin.__EDITOR_STORAGE_TRACKED__ = true;
        } else {
          try {
            if (
              !window.top ||
              window.origin === 'null' ||
              window.top.origin !== window.origin
            ) {
              return;
            }
            targetWin = window.top;
          } catch {
            return;
          }
        }
        window.addEventListener(
          'pointermove',
          (event) => {
            if (event.clientX !== 0 || event.clientY !== 0) {
              targetWin.__EDITOR_POINTER_DIRTY__ = true;
            }
          },
          { capture: true, passive: true }
        );
        let cacheStorage: CacheStorage | undefined;
        try {
          cacheStorage = window.caches;
        } catch {
          cacheStorage = undefined;
        }
        if (cacheStorage && typeof cacheStorage.open === 'function') {
          try {
            const origOpen = cacheStorage.open.bind(cacheStorage);
            cacheStorage.open = (...args) => {
              targetWin.__EDITOR_CACHES_DIRTY__ = true;
              return origOpen(...args);
            };
          } catch {
            targetWin.__EDITOR_CACHES_DIRTY__ = true;
          }
        }
        let idb: IDBFactory | undefined;
        try {
          idb = window.indexedDB;
        } catch {
          idb = undefined;
        }
        if (idb && typeof idb.open === 'function') {
          try {
            const origOpen = idb.open.bind(idb);
            idb.open = (...args) => {
              targetWin.__EDITOR_IDB_DIRTY__ = true;
              return origOpen(...args);
            };
          } catch {
            targetWin.__EDITOR_IDB_DIRTY__ = true;
          }
        }
        let serviceWorker: ServiceWorkerContainer | undefined;
        try {
          serviceWorker =
            'serviceWorker' in navigator ? navigator.serviceWorker : undefined;
        } catch {
          serviceWorker = undefined;
        }
        if (serviceWorker && typeof serviceWorker.register === 'function') {
          try {
            const origRegister = serviceWorker.register.bind(serviceWorker);
            serviceWorker.register = (...args) => {
              targetWin.__EDITOR_SW_DIRTY__ = true;
              return origRegister(...args);
            };
          } catch {
            targetWin.__EDITOR_SW_DIRTY__ = true;
          }
        }
      })
      .catch(() => {});
    const rawCdp = await context.newCDPSession(page).catch(() => null);
    const cdpSession =
      rawCdp && typeof rawCdp.send === 'function' ? rawCdp : null;
    const realDefaultUserAgent = await page
      .evaluate(() => navigator.userAgent)
      .catch(() => null);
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
  const uaPlatformSignature = (ua: string | null) => {
    if (!ua) return '';
    return [
      /Mac OS X|Macintosh|iPhone|iPad|iPod/i.test(ua) ? 'apple' : '',
      /Android/i.test(ua) ? 'android' : '',
      /iPhone|iPad|iPod/i.test(ua) ? 'ios' : '',
      /Firefox/i.test(ua) ? 'firefox' : '',
      /Safari/i.test(ua) && !/Chrome|Chromium|Edg/i.test(ua) ? 'safari' : '',
      /Windows/i.test(ua) ? 'win' : '',
      /Linux/i.test(ua) && !/Android/i.test(ua) ? 'linux' : '',
      /Mobile/i.test(ua) ? 'mobile' : '',
    ].join(':');
  };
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

type ClearOriginResult = {
  hasCookies: boolean;
  pointerDirty: boolean;
  reset: boolean;
};

const clearCurrentOriginStorage = (page: Page) =>
  page.evaluate(async (): Promise<ClearOriginResult> => {
    const win = window as {
      __EDITOR_CACHES_DIRTY__?: boolean;
      __EDITOR_EXAMPLE_RESET__?: { unmount?: () => Promise<void> | void };
      __EDITOR_IDB_DIRTY__?: boolean;
      __EDITOR_POINTER_DIRTY__?: boolean;
      __EDITOR_REACT_RENDER_PROFILER__?: unknown;
      __EDITOR_REACT_RENDER_PROFILER_RESET__?: unknown;
      __EDITOR_REACT_RENDER_PROFILER_SNAPSHOT__?: unknown;
      __EDITOR_STORAGE_TRACKED__?: boolean;
      __EDITOR_SW_DIRTY__?: boolean;
      __HUGE_DOCUMENT_KEYDOWN_PROFILER__?: unknown;
    };
    const pointerDirty = Boolean(win.__EDITOR_POINTER_DIRTY__);
    win.__EDITOR_POINTER_DIRTY__ = false;
    const tracked = Boolean(win.__EDITOR_STORAGE_TRACKED__);
    const cachesDirty = !tracked || Boolean(win.__EDITOR_CACHES_DIRTY__);
    const idbDirty = !tracked || Boolean(win.__EDITOR_IDB_DIRTY__);
    const swDirty = !tracked || Boolean(win.__EDITOR_SW_DIRTY__);
    win.__EDITOR_CACHES_DIRTY__ = false;
    win.__EDITOR_IDB_DIRTY__ = false;
    win.__EDITOR_SW_DIRTY__ = false;
    delete win.__EDITOR_REACT_RENDER_PROFILER__;
    delete win.__EDITOR_REACT_RENDER_PROFILER_RESET__;
    delete win.__EDITOR_REACT_RENDER_PROFILER_SNAPSHOT__;
    delete win.__HUGE_DOCUMENT_KEYDOWN_PROFILER__;
    document.getElementById('huge-document-refocus-sentinel')?.remove();
    const resetter = win.__EDITOR_EXAMPLE_RESET__;
    let reset = false;
    if (typeof resetter?.unmount === 'function') {
      await resetter.unmount();
      reset = true;
      const active = document.activeElement;
      if (active instanceof HTMLElement) active.blur();
      window.getSelection()?.removeAllRanges();
      if (window.scrollX !== 0 || window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
    }
    if (window.localStorage.length > 0) window.localStorage.clear();
    if (window.sessionStorage.length > 0) window.sessionStorage.clear();
    if (cachesDirty || idbDirty || swDirty) {
      await Promise.all([
        !cachesDirty || typeof caches === 'undefined'
          ? Promise.resolve()
          : caches
              .keys()
              .then((names) => Promise.all(names.map((n) => caches.delete(n)))),
        !idbDirty ||
        typeof indexedDB === 'undefined' ||
        typeof indexedDB.databases !== 'function'
          ? Promise.resolve()
          : indexedDB.databases().then((databases) => {
              const dbs = databases
                .map((db) => db.name)
                .filter((name): name is string => typeof name === 'string');
              return Promise.all(
                dbs.map(
                  (name) =>
                    new Promise<void>((resolve, reject) => {
                      const req = indexedDB.deleteDatabase(name);
                      req.addEventListener('success', () => resolve(), {
                        once: true,
                      });
                      req.addEventListener(
                        'error',
                        () =>
                          reject(
                            req.error ??
                              new Error(`IndexedDB ${name} delete failed`)
                          ),
                        { once: true }
                      );
                      req.addEventListener(
                        'blocked',
                        () =>
                          reject(new Error(`IndexedDB ${name} delete blocked`)),
                        { once: true }
                      );
                    })
                )
              );
            }),
        !swDirty || !('serviceWorker' in navigator)
          ? Promise.resolve()
          : navigator.serviceWorker
              .getRegistrations()
              .then((regs) => Promise.all(regs.map((reg) => reg.unregister()))),
      ]);
    }
    return {
      hasCookies: document.cookie.length > 0,
      pointerDirty,
      reset,
    };
  });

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
  const currentOrigin = entry.page.isClosed()
    ? null
    : readHttpOrigin(entry.page.url());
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
    await Promise.all([
      needsMouseReset ? entry.page.mouse.move(0, 0) : Promise.resolve(),
      entry.context.clearCookies(),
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
