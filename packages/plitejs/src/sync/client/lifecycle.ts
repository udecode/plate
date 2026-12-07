export type SyncBrowserLifecycleTarget = Readonly<{
  addEventListener: (type: string, listener: (event?: unknown) => void) => void;
  removeEventListener: (
    type: string,
    listener: (event?: unknown) => void
  ) => void;
}>;

export type SyncDocumentLifecycleTarget = SyncBrowserLifecycleTarget &
  Readonly<{
    visibilityState?: string;
  }>;

export type BrowserLifecycleController = Readonly<{
  dispose: () => void;
  syncBeforeUnload: () => void;
}>;

/**
 * Attaches browser lifecycle listeners for a sync client:
 * - `online`: wakes the client to reconnect or ping immediately.
 * - `visibilitychange`: sends a foreground `ping` when returning to `'visible'`.
 * - `beforeunload`: attached ONLY while `shouldWarnBeforeUnload()` is true
 *   (in-memory reconnect buffer holds unsent local edits), preserving bfcache
 *   whenever edits are synced.
 */
export const attachBrowserLifecycle = ({
  doc = typeof document === 'undefined' ? null : document,
  onForeground,
  onOnline,
  onPageHide,
  shouldWarnBeforeUnload,
  win = typeof window === 'undefined' ? null : window,
}: Readonly<{
  doc?: SyncDocumentLifecycleTarget | null;
  onForeground: () => void;
  onOnline: () => void;
  onPageHide?: () => void;
  shouldWarnBeforeUnload: () => boolean;
  win?: SyncBrowserLifecycleTarget | null;
}>): BrowserLifecycleController => {
  if (!win && !doc) {
    return {
      dispose: () => {},
      syncBeforeUnload: () => {},
    };
  }

  let beforeUnloadAttached = false;
  let disposed = false;

  const handleBeforeUnload = (event?: unknown) => {
    if (!shouldWarnBeforeUnload()) return;
    const e = event as
      | { preventDefault?: () => void; returnValue?: string }
      | undefined;

    // native-override: beforeunload requires preventDefault to trigger the browser's unsaved-changes prompt while unsent local edits remain buffered
    e?.preventDefault?.();
    if (e && 'returnValue' in e) {
      e.returnValue = '';
    }
  };

  const syncBeforeUnload = () => {
    if (disposed || !win) return;

    const shouldAttach = shouldWarnBeforeUnload();

    if (shouldAttach === beforeUnloadAttached) return;
    beforeUnloadAttached = shouldAttach;
    if (shouldAttach) {
      win.addEventListener('beforeunload', handleBeforeUnload);
    } else {
      win.removeEventListener('beforeunload', handleBeforeUnload);
    }
  };

  const handleOnline = () => {
    if (!disposed) onOnline();
  };

  const handlePageHide = () => {
    if (!disposed) onPageHide?.();
  };

  const handleVisibilityChange = () => {
    if (disposed) return;
    if (doc?.visibilityState === 'visible') {
      onForeground();
    } else if (doc?.visibilityState === 'hidden') {
      onPageHide?.();
    }
  };

  win?.addEventListener('online', handleOnline);
  win?.addEventListener('pagehide', handlePageHide);
  doc?.addEventListener('visibilitychange', handleVisibilityChange);
  syncBeforeUnload();

  return {
    dispose: () => {
      if (disposed) return;
      disposed = true;
      win?.removeEventListener('online', handleOnline);
      win?.removeEventListener('pagehide', handlePageHide);
      if (beforeUnloadAttached) {
        beforeUnloadAttached = false;
        win?.removeEventListener('beforeunload', handleBeforeUnload);
      }
      doc?.removeEventListener('visibilitychange', handleVisibilityChange);
    },
    syncBeforeUnload,
  };
};
