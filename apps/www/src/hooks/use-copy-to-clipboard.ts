'use client';

import * as React from 'react';
import { type ExternalToast, toast } from 'sonner';

export const useCopyPathnameToClipboard = () => {
  const { copyToClipboard } = useCopyToClipboard();

  return {
    copyPathnameToClipboard: (data?: ExternalToast) => {
      const currentUrl = window.location.href;
      copyToClipboard(currentUrl, { data, tooltip: 'Copied to clipboard' });
    },
  };
};

export const useCopyToClipboard = ({
  timeout = 2000,
}: {
  timeout?: number;
} = {}) => {
  const [isCopied, setIsCopied] = React.useState(false);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = React.useRef(true);
  const copyIdRef = React.useRef(0);

  const clearTimer = React.useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const reset = React.useCallback(() => {
    copyIdRef.current += 1;
    clearTimer();
    setIsCopied(false);
  }, [clearTimer]);

  React.useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
      copyIdRef.current += 1;
      clearTimer();
    };
  }, [clearTimer]);

  const copyToClipboard = React.useCallback(
    (
      value: string,
      { data, tooltip }: { data?: ExternalToast; tooltip?: string } = {}
    ) => {
      if (typeof window === 'undefined' || !navigator.clipboard?.writeText) {
        return;
      }
      if (!value) {
        return;
      }

      copyIdRef.current += 1;
      const id = copyIdRef.current;

      void navigator.clipboard
        .writeText(value)
        .then(() => {
          if (!mountedRef.current || copyIdRef.current !== id) {
            return;
          }

          clearTimer();
          setIsCopied(true);

          timerRef.current = setTimeout(() => {
            timerRef.current = null;
            if (mountedRef.current && copyIdRef.current === id) {
              setIsCopied(false);
            }
          }, timeout);

          if (tooltip) {
            toast.success(tooltip, data);
          }
        })
        .catch(() => {
          if (!mountedRef.current || copyIdRef.current !== id) {
            return;
          }

          if (tooltip) {
            toast.error('Failed to copy', data);
          }
        });
    },
    [clearTimer, timeout]
  );

  return { copyToClipboard, isCopied, reset };
};
