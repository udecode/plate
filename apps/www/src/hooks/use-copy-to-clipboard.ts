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

const legacyCopyToClipboard = (value: string): boolean => {
  if (typeof document === 'undefined' || !document.body) {
    return false;
  }

  const active =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  const textArea = document.createElement('textarea');
  textArea.value = value;
  textArea.setAttribute('readonly', '');
  textArea.style.position = 'fixed';
  textArea.style.top = '-9999px';
  textArea.style.opacity = '0';
  textArea.style.pointerEvents = 'none';

  document.body.append(textArea);
  textArea.focus();
  textArea.select();
  textArea.setSelectionRange(0, value.length);

  let hasCopied = false;

  try {
    // oxlint-disable-next-line typescript/no-deprecated -- [P1 local-invariant] Clipboard API rejection still needs this compatibility fallback for older or restricted browsers.
    hasCopied = document.execCommand('copy');
  } catch {
    hasCopied = false;
  } finally {
    textArea.remove();
    active?.focus({ preventScroll: true });
  }

  return hasCopied;
};

export async function writeTextToClipboard(value: string): Promise<boolean> {
  if (typeof window === 'undefined' || !value) {
    return false;
  }

  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      return legacyCopyToClipboard(value);
    }
  }

  return legacyCopyToClipboard(value);
}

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
      if (typeof window === 'undefined' || !value) {
        return;
      }

      copyIdRef.current += 1;
      const id = copyIdRef.current;

      void writeTextToClipboard(value).then((copied) => {
        if (!mountedRef.current || copyIdRef.current !== id) {
          return;
        }

        if (!copied) {
          toast.error('Failed to copy', data);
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
      });
    },
    [clearTimer, timeout]
  );

  return { copyToClipboard, isCopied, reset };
};
