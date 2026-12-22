'use client';

import * as React from 'react';
import { toast } from 'sonner';

type RouteResetController = {
  dismissToasts: () => void;
  exampleId: string;
  isMounted: () => boolean;
  mount: (options?: { url?: string }) => Promise<void>;
  supportsExample: (id: string) => boolean;
  unmount: () => Promise<void>;
};

const currentRouteKey = () =>
  `${window.location.pathname}${window.location.search}${window.location.hash}`;

const nextFrame = () =>
  new Promise<void>((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });

export function BrowserRouteResetBoundary({
  children,
}: {
  children: React.ReactNode;
}) {
  const [state, setState] = React.useState({ key: 0, mounted: true });
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    const controller: RouteResetController = {
      dismissToasts: () => {
        toast.dismiss();
      },
      get exampleId() {
        return currentRouteKey();
      },
      isMounted: () => mountedRef.current,
      mount: async () => {
        mountedRef.current = true;
        setState((prev) => ({ key: prev.key + 1, mounted: true }));
        await nextFrame();
      },
      supportsExample: (id: string) => id === currentRouteKey(),
      unmount: async () => {
        mountedRef.current = false;
        setState((prev) => ({ ...prev, mounted: false }));
        toast.dismiss();
        for (const style of document.querySelectorAll(
          'style[data-browser-test-style]'
        )) {
          style.remove();
        }
        document.documentElement.classList.remove('dark', 'light');
        document.documentElement.removeAttribute('dir');
        document.documentElement.style.colorScheme = '';
        document.body.style.pointerEvents = '';
        document.body.style.overflow = '';
        window.getSelection()?.removeAllRanges();
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        window.scrollTo(0, 0);
        await nextFrame();
      },
    };

    const win = window as Window & {
      __EDITOR_EXAMPLE_RESET__?: RouteResetController;
    };
    win.__EDITOR_EXAMPLE_RESET__ = controller;

    return () => {
      if (win.__EDITOR_EXAMPLE_RESET__ === controller) {
        delete win.__EDITOR_EXAMPLE_RESET__;
      }
    };
  }, []);

  if (!state.mounted) return null;

  return <React.Fragment key={state.key}>{children}</React.Fragment>;
}
