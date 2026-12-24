import type { Page } from '@playwright/test';

export type ClearOriginResult = {
  hasCookies: boolean;
  pointerDirty: boolean;
  reset: boolean;
};

export const uaPlatformSignature = (ua: string | null) => {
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

export const installWarmStorageTracker = (page: Page) =>
  page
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

export const clearCurrentOriginStorage = (page: Page) =>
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
