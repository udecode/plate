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
  defaultViewport: { height: number; width: number } | null;
  hasPageRoutes: boolean;
  heldKeys: Set<string>;
  heldMouseButtons: Set<'left' | 'middle' | 'right'>;
  key: string;
  page: Page;
  pageListeners: Map<string | symbol, Set<ListenerCallback>>;
  resetViewportSize: Page['setViewportSize'];
  tainted: boolean;
  viewportDirty: boolean;
  visitedOrigins: Set<string>;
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
  'newCDPSession',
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
  'emulateMedia',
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
  markOnCall(entry.page, ['setViewportSize'], () => {
    entry.viewportDirty = true;
  });
  markOnCall(entry.page, ['route'], () => {
    entry.hasPageRoutes = true;
  });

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
      await current.cdpSession?.detach().catch(() => {});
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
    const context = await browser.newContext(options);
    if (actionTimeout) {
      context.setDefaultTimeout(actionTimeout);
    }
    if (navigationTimeout) {
      context.setDefaultNavigationTimeout(navigationTimeout);
    }
    const page = await context.newPage();
    const rawCdp = await context.newCDPSession(page).catch(() => null);
    const cdpSession =
      rawCdp && typeof rawCdp.send === 'function' ? rawCdp : null;
    const entry: WarmPageEntry = {
      cdpSession,
      context,
      contextListeners: new Map(),
      defaultViewport: options.viewport ?? null,
      hasPageRoutes: false,
      heldKeys: new Set(),
      heldMouseButtons: new Set(),
      key,
      page,
      pageListeners: new Map(),
      resetViewportSize: page.setViewportSize.bind(page),
      tainted: false,
      viewportDirty: false,
      visitedOrigins: new Set(),
    };
    context.on('serviceworker', () => {
      entry.tainted = true;
    });
    context.on('page', (opened) => {
      if (opened !== page) entry.tainted = true;
    });
    page.on('framenavigated', (frame) => {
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
  entry.hasPageRoutes = false;
  entry.heldKeys.clear();
  entry.heldMouseButtons.clear();
  entry.tainted = false;
  entry.viewportDirty = false;
  entry.visitedOrigins.clear();
  return entry;
};

const clearCurrentOriginStorage = (page: Page) =>
  page.evaluate(async () => {
    if (window.localStorage.length > 0) window.localStorage.clear();
    if (window.sessionStorage.length > 0) window.sessionStorage.clear();
    if (typeof caches !== 'undefined') {
      const cacheNames = await caches.keys();
      await Promise.all(cacheNames.map((name) => caches.delete(name)));
    }
    if (
      typeof indexedDB !== 'undefined' &&
      typeof indexedDB.databases === 'function'
    ) {
      const databases = await indexedDB.databases();
      const dbs = databases
        .map((db) => db.name)
        .filter((name): name is string => typeof name === 'string');
      await Promise.all(
        dbs.map(
          (name) =>
            new Promise<void>((resolve, reject) => {
              const req = indexedDB.deleteDatabase(name);
              req.addEventListener('success', () => resolve(), { once: true });
              req.addEventListener(
                'error',
                () =>
                  reject(
                    req.error ?? new Error(`IndexedDB ${name} delete failed`)
                  ),
                { once: true }
              );
              req.addEventListener(
                'blocked',
                () => reject(new Error(`IndexedDB ${name} delete blocked`)),
                { once: true }
              );
            })
        )
      );
    }
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((reg) => reg.unregister()));
    }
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
    await Promise.all([
      entry.viewportDirty && entry.defaultViewport
        ? entry.resetViewportSize(entry.defaultViewport)
        : Promise.resolve(),
      entry.hasPageRoutes
        ? entry.page.unrouteAll({ behavior: 'ignoreErrors' })
        : Promise.resolve(),
      soleOrigin ? clearCurrentOriginStorage(entry.page) : Promise.resolve(),
      entry.context.clearCookies(),
      entry.page.mouse.move(0, 0),
    ]);
    await entry.page.goto('about:blank', { waitUntil: 'commit' });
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
