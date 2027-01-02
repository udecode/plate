import { readFileSync } from 'node:fs';

import { writeFileAtomic } from '../shared/safe-path';
import { isRegularNonSymlinkFile } from './cache';

export type VerifyFetch = (
  input: string | URL,
  init?: RequestInit
) => Promise<Response>;

export const MAX_RELEASE_BYTES = 16 * 1024 * 1024;
export const MAX_METADATA_BYTES = 64 * 1024;

const RELEASE_FETCH_TIMEOUT_MS = 30_000;
const decoder = new TextDecoder();

export const decodeUtf8 = (bytes: Uint8Array): string => decoder.decode(bytes);

export const readCappedBytes = async (
  response: Response,
  maxBytes: number,
  label: string
): Promise<Uint8Array> => {
  const contentLength = response.headers.get('content-length');

  if (contentLength) {
    const declared = Number(contentLength);

    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(
        `Unexpected ${label} size (${declared} bytes exceeds ${maxBytes}-byte limit).`
      );
    }
  }

  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());

    if (bytes.byteLength > maxBytes) {
      throw new Error(
        `Unexpected ${label} size (${bytes.byteLength} bytes exceeds ${maxBytes}-byte limit).`
      );
    }

    return bytes;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();

      if (done) break;
      if (!value) continue;

      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(
          `Unexpected ${label} size (exceeds ${maxBytes}-byte limit).`
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return combined;
};

export const scrubSecret = (message: string, secret?: string): string =>
  secret ? message.replaceAll(secret, '[REDACTED]') : message;

export const formatHttpError = async (
  response: Response,
  label: string,
  apiKey: string
): Promise<string> => {
  let detail = '';

  try {
    const rawBytes = await readCappedBytes(
      response,
      MAX_METADATA_BYTES,
      'error response'
    );
    const text = decodeUtf8(rawBytes).trim();

    if (text) {
      try {
        const parsed = JSON.parse(text) as { error?: unknown };

        if (typeof parsed.error === 'string' && parsed.error.trim()) {
          detail = parsed.error.trim();
        }
      } catch {
        detail = text;
      }
    }
  } catch {
    // Ignore unreadable or oversized error response bodies.
  }

  const sanitized = scrubSecret(detail, apiKey)
    .replaceAll(/[\r\n\t]+/g, ' ')
    .slice(0, 200);
  const hint =
    response.status === 401
      ? 'Check PLATE_VERIFY_KEY.'
      : response.status === 403
        ? 'An active Plate Business or Enterprise key is required.'
        : '';

  return `Failed to ${label} (HTTP ${response.status})${sanitized ? `: ${sanitized}` : ''}.${hint ? ` ${hint}` : ''}`;
};

export const fetchAuthed = async (
  url: string,
  apiKey: string,
  fetchImpl: VerifyFetch,
  accept?: string
): Promise<Response> =>
  fetchImpl(url, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(accept ? { Accept: accept } : {}),
    },
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(RELEASE_FETCH_TIMEOUT_MS),
  });

export const writeCacheTextIfChanged = async (
  filePath: string,
  expected: string
): Promise<void> => {
  if (isRegularNonSymlinkFile(filePath)) {
    try {
      if (readFileSync(filePath, 'utf-8') === expected) return;
    } catch {
      // Rewrite unreadable cache metadata best-effort.
    }
  }

  await writeFileAtomic(filePath, expected, { mode: 0o600 }).catch(
    () => undefined
  );
};

export const isTransientManifestStatus = (status: number): boolean =>
  status >= 500 || status === 429 || status === 408;
