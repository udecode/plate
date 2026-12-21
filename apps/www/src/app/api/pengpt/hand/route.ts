import { createReadStream, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

const HAND_MODEL_URL =
  'https://github.com/greydanus/pengpt/releases/download/models-2026-11-16/hand.npz';
const MODEL_ETAG = '"pengpt-hand-2026-11-16"';
const CACHE_FILE = path.join(os.tmpdir(), 'plate-pengpt-hand-2026-11-16.npz');
const IMMUTABLE_CACHE =
  'public, max-age=31536000, s-maxage=31536000, immutable';
const UPSTREAM_TIMEOUT_MS = 8000;

export const maxDuration = 10;

const isProductionRuntime = () =>
  Boolean(process.env.VERCEL) ||
  process.env.VERCEL_ENV === 'production' ||
  process.env.NODE_ENV === 'production';

const weightHeaders = (contentLength?: string | null): HeadersInit => ({
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': IMMUTABLE_CACHE,
  'CDN-Cache-Control': 'public, s-maxage=31536000, immutable',
  ...(contentLength ? { 'Content-Length': contentLength } : {}),
  'Content-Type': 'application/octet-stream',
  ETag: MODEL_ETAG,
  'X-Content-Type-Options': 'nosniff',
});

async function tryLocalCacheStream(): Promise<Response | null> {
  if (isProductionRuntime()) return null;

  try {
    const stat = await fs.stat(CACHE_FILE);

    if (stat.size > 1_000_000) {
      return new Response(
        Readable.toWeb(createReadStream(CACHE_FILE)) as unknown as BodyInit,
        {
          headers: weightHeaders(String(stat.size)),
          status: 200,
        }
      );
    }
  } catch {
    // Cache miss; stream from upstream release.
  }

  return null;
}

export async function GET(request?: Request) {
  const ifNoneMatch = request?.headers.get('if-none-match');
  const r2Url = process.env.PENGPT_HAND_R2_URL?.trim();

  if (r2Url) {
    return new Response(null, {
      headers: {
        'Cache-Control': 'public, max-age=3600, s-maxage=86400',
        Location: r2Url,
      },
      status: 302,
    });
  }

  if (ifNoneMatch === MODEL_ETAG) {
    return new Response(null, {
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': IMMUTABLE_CACHE,
        ETag: MODEL_ETAG,
      },
      status: 304,
    });
  }

  const cached = await tryLocalCacheStream();
  if (cached) return cached;

  try {
    const upstream = await fetch(HAND_MODEL_URL, {
      cache: 'no-store',
      redirect: 'follow',
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });

    if (!upstream.ok || !upstream.body) {
      throw new Error(
        `Failed to fetch PenGPT handwriting weights (${upstream.status})`
      );
    }

    const contentLength = upstream.headers.get('content-length');

    // Stream directly in production to avoid Vercel's 4.5 MB buffered response cap.
    if (isProductionRuntime()) {
      return new Response(upstream.body, {
        headers: weightHeaders(contentLength),
        status: 200,
      });
    }

    const [toClient, toDisk] = upstream.body.tee();
    void new Response(toDisk)
      .arrayBuffer()
      .then((buf) => fs.writeFile(CACHE_FILE, new Uint8Array(buf)))
      .catch(() => {});

    return new Response(toClient, {
      headers: weightHeaders(contentLength),
      status: 200,
    });
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof Error
            ? error.message
            : 'Unable to load PenGPT weights',
      },
      {
        headers: { 'Cache-Control': 'public, max-age=30, s-maxage=60' },
        status: 502,
      }
    );
  }
}
