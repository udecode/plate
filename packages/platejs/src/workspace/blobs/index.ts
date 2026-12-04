import type { BlobStore, BlobUri } from 'plitejs/workspace/blobs';

import type { UploadHandler } from '../../features/upload';

export * from 'plitejs/workspace/blobs';

/** Options for `createBlobUploadHandler()`. */
export type BlobUploadHandlerOptions = Readonly<{
  /** Optional per-file byte limit enforced during streaming write. */
  maxBytes?: number;
  /** Eagerly push each committed blob to the store's `BlobRemote` before resolving. */
  push?: boolean;
}>;

/**
 * Adapts a `BlobStore` into a Plate `UploadHandler` returning canonical `blob:<sha256>` URIs.
 * Streams browser `File` bytes incrementally with real byte progress and `AbortSignal` support.
 */
export const createBlobUploadHandler =
  (store: BlobStore, options: BlobUploadHandlerOptions = {}): UploadHandler =>
  async (file, uploadOptions): Promise<BlobUri> => {
    const { onProgress, signal } = uploadOptions;
    const total = file.size;

    const emitProgress = (loaded: number): void => {
      const clamped = total > 0 ? Math.min(loaded, total) : 0;
      const fraction = total > 0 ? Math.min(clamped / total, 1) : 1;

      onProgress({ fraction, loaded: clamped, total });
    };

    emitProgress(0);

    const source: ReadableStream<Uint8Array> | Uint8Array =
      typeof file.stream === 'function'
        ? file.stream()
        : new Uint8Array(await file.arrayBuffer());

    const manifest = await store.put(source, {
      maxBytes: options.maxBytes,
      onProgress: ({ bytesWritten }) => {
        emitProgress(bytesWritten);
      },
      signal,
    });

    if (options.push) {
      await store.push(manifest.uri, { signal });
    }

    emitProgress(total);

    return manifest.uri;
  };
