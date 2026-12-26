import { throwIfDocxAborted } from '../../internal/abort';
import {
  executeNodePinnedHop,
  resolveNodeImageRuntime,
} from './remoteImageNode.internal';
import {
  exceedsMaxBytes,
  type HopOutcome,
  MAX_REMOTE_IMAGE_BYTES,
  mergeChunks,
  REDIRECT_STATUS_CODES,
  resolveRedirectHop,
  type ValidatedRemoteUrl,
  validateRemoteImageUrl,
} from './remoteImageUrl.internal';

const MAX_REMOTE_IMAGE_REDIRECTS = 3;
const REMOTE_IMAGE_TIMEOUT_MS = 15_000;

const raceAbort = <T>(
  promise: Promise<T>,
  hopSignal: AbortSignal
): Promise<T> => {
  if (hopSignal.aborted) {
    return Promise.reject(new Error('Aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error('Aborted'));
    hopSignal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        hopSignal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        hopSignal.removeEventListener('abort', onAbort);
        reject(error instanceof Error ? error : new Error('Request failed'));
      }
    );
  });
};

const readBoundedFetchBytes = async (
  response: Response,
  hopSignal: AbortSignal
): Promise<Uint8Array | null> => {
  if (exceedsMaxBytes(response.headers.get('content-length'))) {
    await response.body?.cancel().catch(() => {});
    return null;
  }

  if (!response.body) {
    const contentLength = response.headers.get('content-length');
    if (contentLength === null || !/^\d+$/.test(contentLength.trim())) {
      return null;
    }
    const declared = Number(contentLength.trim());
    if (!Number.isSafeInteger(declared) || declared > MAX_REMOTE_IMAGE_BYTES) {
      return null;
    }
    const bytes = new Uint8Array(
      await raceAbort(response.arrayBuffer(), hopSignal)
    );
    return bytes.byteLength <= MAX_REMOTE_IMAGE_BYTES ? bytes : null;
  }

  const reader = response.body.getReader();
  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  hopSignal.addEventListener('abort', onAbort, { once: true });

  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await raceAbort(reader.read(), hopSignal);
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_REMOTE_IMAGE_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    hopSignal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }

  return mergeChunks(chunks, total);
};

const executeWebFetchHop = async (
  current: Extract<ValidatedRemoteUrl, { ok: true }>,
  deadline: number,
  signal?: AbortSignal
): Promise<HopOutcome> => {
  if (signal?.aborted) return { kind: 'aborted' };
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) return { kind: 'error' };

  const hopController = new AbortController();
  const onAbort = () => hopController.abort();
  const timer = setTimeout(() => hopController.abort(), remainingMs);
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const response = await fetch(current.url.toString(), {
      redirect: 'manual',
      signal: hopController.signal,
    });

    if (response.type === 'opaqueredirect') {
      await response.body?.cancel().catch(() => {});
      return { kind: 'error' };
    }

    if (REDIRECT_STATUS_CODES.has(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      return location ? { kind: 'redirect', location } : { kind: 'error' };
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return { kind: 'error' };
    }

    const bytes = await readBoundedFetchBytes(response, hopController.signal);
    return bytes ? { bytes, kind: 'ok' } : { kind: 'error' };
  } catch {
    return signal?.aborted ? { kind: 'aborted' } : { kind: 'error' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
};

/**
 * Fetch a remote HTTP(S) image for DOCX export while enforcing public-host
 * destination checks, standard ports, bounded redirect-hop validation, DNS IP
 * pinning in Node runtimes, timeouts, and size limits.
 */
export const fetchSafeRemoteDocxImage = async (
  rawUrl: string,
  signal?: AbortSignal
): Promise<Uint8Array | null> => {
  throwIfDocxAborted(signal);

  const initial = validateRemoteImageUrl(rawUrl);
  if (!initial.ok) return null;

  const runtime = resolveNodeImageRuntime();
  if (runtime.kind === 'unsupported-node') return null;

  const deadline = Date.now() + REMOTE_IMAGE_TIMEOUT_MS;
  let current = initial;

  for (let hop = 0; hop <= MAX_REMOTE_IMAGE_REDIRECTS; hop += 1) {
    throwIfDocxAborted(signal);
    if (deadline - Date.now() <= 0) return null;

    const outcome =
      runtime.kind === 'node'
        ? await executeNodePinnedHop(current, deadline, runtime.runtime, signal)
        : await executeWebFetchHop(current, deadline, signal);

    if (outcome.kind === 'aborted') {
      throwIfDocxAborted(signal);
      return null;
    }
    if (outcome.kind === 'ok') return outcome.bytes;
    if (outcome.kind !== 'redirect' || hop === MAX_REMOTE_IMAGE_REDIRECTS) {
      return null;
    }

    const next = resolveRedirectHop(current.url, outcome.location);
    if (!next.ok) return null;
    current = next;
  }

  return null;
};
