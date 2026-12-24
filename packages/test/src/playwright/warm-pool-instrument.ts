import type { BrowserContext, CDPSession, Page } from '@playwright/test';

export type ListenerCallback = (...args: never[]) => unknown;

type EmitterLike = {
  eventNames(): Array<string | symbol>;
  listeners(event: string | symbol): ListenerCallback[];
  off(event: string | symbol, listener: ListenerCallback): unknown;
};

export type WarmOpSlot = 'core' | 'inspect';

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
  installedOpSlots: Set<WarmOpSlot>;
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

export const snapshotListeners = (target: unknown) => {
  const map = new Map<string | symbol, Set<ListenerCallback>>();
  const emitter = asEmitter(target);
  if (!emitter) return map;
  for (const event of emitter.eventNames()) {
    map.set(event, new Set(emitter.listeners(event)));
  }
  return map;
};

export const restoreListeners = (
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

export const readHttpOrigin = (url: string): string | null => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
};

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

const tryRemountInPlace = async (entry: WarmPageEntry, url: string) => {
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

  if (!sameRoute && !crossExampleSlug) return null;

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
  return null;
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
      const remountedResponse = await tryRemountInPlace(entry, url);
      if (remountedResponse) return remountedResponse;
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
