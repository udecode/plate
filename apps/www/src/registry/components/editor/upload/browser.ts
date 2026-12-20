import { isUrl } from 'platejs';
import {
  AudioPlugin,
  FilePlugin,
  ImagePlugin,
  VideoPlugin,
} from 'platejs/media';
import { toReactPlugin } from 'platejs/react';
import { type UploadHandler, UploadPlugin } from 'platejs/upload';

export const createBrowserUploadKit = () => {
  let delayMs = 0;
  let disposal = new AbortController();
  const objectUrls = new Set<string>();
  const isAllowedUrl = (url: string) => objectUrls.has(url) || isUrl(url);
  const upload: UploadHandler = async (file, options) => {
    const signal = AbortSignal.any([options.signal, disposal.signal]);
    signal.throwIfAborted();

    const reportProgress = (fraction: number) => {
      options.onProgress({
        fraction,
        loaded: Math.round(file.size * fraction),
        total: file.size,
      });
    };
    const uploadDelayMs = delayMs;

    if (uploadDelayMs > 0) {
      reportProgress(0);
      await new Promise<void>((resolve, reject) => {
        const startedAt = performance.now();
        const interval = window.setInterval(() => {
          reportProgress(
            Math.min((performance.now() - startedAt) / uploadDelayMs, 0.99)
          );
        }, 100);
        const timeout = window.setTimeout(() => {
          cleanup();
          resolve();
        }, uploadDelayMs);
        const abort = () => {
          cleanup();
          // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- Reject with the caller's AbortSignal.reason, as fetch does.
          reject(signal.reason);
        };
        const cleanup = () => {
          window.clearInterval(interval);
          window.clearTimeout(timeout);
          signal.removeEventListener('abort', abort);
        };

        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      });
    }

    signal.throwIfAborted();
    const url = URL.createObjectURL(file);
    objectUrls.add(url);
    reportProgress(1);

    return url;
  };

  return {
    dispose: () => {
      disposal.abort();
      // React StrictMode disposes and then reuses the same kit.
      disposal = new AbortController();
      for (const url of objectUrls) URL.revokeObjectURL(url);
      objectUrls.clear();
    },
    setSimulatedDelayMs: (value: number) => {
      delayMs = value;
    },
    plugins: [
      toReactPlugin(ImagePlugin).configure({
        initialState: { isUrl: isAllowedUrl },
      }),
      toReactPlugin(VideoPlugin).configure({
        initialState: { isUrl: isAllowedUrl },
      }),
      toReactPlugin(AudioPlugin).configure({
        initialState: { isUrl: isAllowedUrl },
      }),
      toReactPlugin(FilePlugin).configure({
        initialState: { isUrl: isAllowedUrl },
      }),
      toReactPlugin(UploadPlugin).configure({
        initialState: {
          upload,
        },
      }),
    ],
  };
};
