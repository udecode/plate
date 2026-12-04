import {
  type BlobStore,
  BlobStoreError,
  type BlobUri,
  type BlobUrlApiLike,
  type BlobUrlCache,
  type BlobUrlHandle,
} from './types';
import { isBlobUri, sniffSafeBlobMimeType } from './uri';

type CacheEntry = {
  byteLength: number;
  mimeType: string;
  refs: number;
  url: string;
};

type PendingEntry = {
  controller: AbortController;
  promise: Promise<Readonly<{
    byteLength: number;
    mimeType: string;
    bytes: Uint8Array;
  }> | null>;
  waiters: number;
};

const defaultUrlApi = (): BlobUrlApiLike => {
  const candidate = globalThis.URL as unknown as
    | Partial<BlobUrlApiLike>
    | undefined;
  const createObjectURL = candidate?.createObjectURL;
  const revokeObjectURL = candidate?.revokeObjectURL;

  if (
    typeof createObjectURL !== 'function' ||
    typeof revokeObjectURL !== 'function'
  ) {
    throw new BlobStoreError(
      'invalid-argument',
      'URL.createObjectURL/revokeObjectURL are unavailable in this runtime; pass options.urlApi.'
    );
  }

  return {
    createObjectURL: (blob) => createObjectURL.call(candidate, blob),
    revokeObjectURL: (url) => revokeObjectURL.call(candidate, url),
  };
};

/**
 * Creates a refcounted, promise-coalesced browser object-URL cache over a `BlobStore`.
 * Sniffs raw bytes against `sniffSafeBlobMimeType` (never minting `text/html` or `image/svg+xml` URLs),
 * coalesces concurrent loads for identical options, aborts promptly on cancellation without leaking
 * zero-ref URLs, and revokes each object URL once its refcount returns to zero or on `dispose()`.
 */
export const createBlobUrlCache = (
  store: BlobStore,
  options: Readonly<{
    maxBytes?: number;
    urlApi?: BlobUrlApiLike;
  }> = {}
): BlobUrlCache => {
  const urlApi = options.urlApi ?? defaultUrlApi();
  const entries = new Map<BlobUri, CacheEntry>();
  const pending = new Map<string, PendingEntry>();
  let disposed = false;

  const makeHandle = (uri: BlobUri, entry: CacheEntry): BlobUrlHandle => {
    let released = false;

    return Object.freeze({
      mimeType: entry.mimeType,
      release: () => {
        if (released) return;
        released = true;
        if (entries.get(uri) !== entry) return;
        entry.refs -= 1;
        if (entry.refs <= 0) {
          entries.delete(uri);
          urlApi.revokeObjectURL(entry.url);
        }
      },
      uri,
      url: entry.url,
    });
  };

  const acquire: BlobUrlCache['acquire'] = async (uri, acquireOptions) => {
    if (disposed) {
      throw new BlobStoreError('destroyed', 'BlobUrlCache has been disposed.');
    }
    if (!isBlobUri(uri)) {
      throw new BlobStoreError(
        'invalid-argument',
        `Expected canonical blob:<64-hex> URI; received ${JSON.stringify(uri)}.`
      );
    }

    const signal = acquireOptions?.signal;

    if (signal?.aborted) {
      throw new BlobStoreError('aborted', 'BlobUrlCache acquire was aborted.', {
        cause: signal.reason,
      });
    }

    const fetchRemote = acquireOptions?.fetchRemote ?? true;
    const effectiveMaxBytes = acquireOptions?.maxBytes ?? options.maxBytes;

    const existing = entries.get(uri);

    if (existing) {
      if (
        effectiveMaxBytes !== undefined &&
        existing.byteLength > effectiveMaxBytes
      ) {
        throw new BlobStoreError(
          'max-bytes-exceeded',
          `Cached blob (${existing.byteLength} bytes) exceeds maxBytes (${effectiveMaxBytes} bytes).`
        );
      }
      existing.refs += 1;

      return makeHandle(uri, existing);
    }

    const flightKey = `${uri}:${fetchRemote ? '1' : '0'}:${effectiveMaxBytes ?? 'none'}`;
    let flight = pending.get(flightKey);

    if (!flight) {
      const controller = new AbortController();
      const createdFlight: PendingEntry = {
        controller,
        promise: Promise.resolve(null),
        waiters: 0,
      };
      const promise = (async () => {
        try {
          const bytes = await store.read(uri, {
            fetchRemote,
            maxBytes: effectiveMaxBytes,
            signal: controller.signal,
          });

          if (!bytes || disposed || controller.signal.aborted) return null;

          return Object.freeze({
            byteLength: bytes.byteLength,
            bytes,
            mimeType: sniffSafeBlobMimeType(bytes),
          });
        } finally {
          if (pending.get(flightKey) === createdFlight) {
            pending.delete(flightKey);
          }
        }
      })();

      createdFlight.promise = promise;
      flight = createdFlight;
      pending.set(flightKey, flight);
    }

    const activeFlight = flight;

    activeFlight.waiters += 1;

    let abortedLocally = false;
    let rejectAbort: ((reason?: unknown) => void) | null = null;
    const abortPromise = signal
      ? new Promise<never>((_resolve, reject) => {
          rejectAbort = reject;
        })
      : null;

    const onAbort = () => {
      abortedLocally = true;
      activeFlight.waiters -= 1;
      if (activeFlight.waiters <= 0) {
        if (pending.get(flightKey) === activeFlight) {
          pending.delete(flightKey);
        }
        activeFlight.controller.abort(signal?.reason);
      }
      rejectAbort?.(
        new BlobStoreError('aborted', 'BlobUrlCache acquire was aborted.', {
          cause: signal?.reason,
        })
      );
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    try {
      const loaded = abortPromise
        ? await Promise.race([activeFlight.promise, abortPromise])
        : await activeFlight.promise;

      if (abortedLocally || signal?.aborted) {
        throw new BlobStoreError(
          'aborted',
          'BlobUrlCache acquire was aborted.',
          { cause: signal?.reason }
        );
      }
      if (!loaded || disposed) {
        return null;
      }

      // Attach synchronously on the surviving waiter so a zero-ref entry can never leak.
      let entry = entries.get(uri);

      if (!entry) {
        const owned = new Uint8Array(loaded.byteLength);

        owned.set(loaded.bytes);
        const blob = new Blob([owned], { type: loaded.mimeType });
        const url = urlApi.createObjectURL(blob);

        entry = {
          byteLength: loaded.byteLength,
          mimeType: loaded.mimeType,
          refs: 0,
          url,
        };
        entries.set(uri, entry);
      }
      entry.refs += 1;

      return makeHandle(uri, entry);
    } finally {
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      if (!abortedLocally) {
        activeFlight.waiters -= 1;
      }
    }
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    for (const flight of pending.values()) {
      flight.controller.abort();
    }
    pending.clear();
    for (const entry of entries.values()) {
      urlApi.revokeObjectURL(entry.url);
    }
    entries.clear();
  };

  return Object.freeze({
    acquire,
    dispose,
    size: () => entries.size,
  });
};
