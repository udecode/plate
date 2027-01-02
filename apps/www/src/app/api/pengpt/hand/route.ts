import { createReadStream, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import {
  consumePenGptOriginQuota,
  FORBIDDEN_CACHE_BYPASS_HEADERS,
} from '@/lib/ai-route-guard';

const HAND_MODEL_URL =
  'https://github.com/greydanus/pengpt/releases/download/models-2026-11-16/hand.npz';
const MODEL_ETAG = '"pengpt-hand-2026-11-16"';
const CACHE_FILE = path.join(os.tmpdir(), 'plate-pengpt-hand-2026-11-16.npz');
const IMMUTABLE_CACHE =
  'public, max-age=31536000, s-maxage=31536000, immutable';
const UPSTREAM_TIMEOUT_MS = 8000;
const QUOTA_RETRY_AFTER_SECONDS = '3700';

export const maxDuration = 10;

const isProductionRuntime = () =>
  Boolean(process.env.VERCEL) ||
  process.env.VERCEL_ENV === 'production' ||
  process.env.NODE_ENV === 'production';

const weightHeaders = (contentLength?: string | null): HeadersInit => ({
  'Cache-Control': IMMUTABLE_CACHE,
  'CDN-Cache-Control': 'public, s-maxage=31536000, immutable',
  ...(contentLength ? { 'Content-Length': contentLength } : {}),
  'Content-Type': 'application/octet-stream',
  ETag: MODEL_ETAG,
  'X-Content-Type-Options': 'nosniff',
});

const matchesModelEtag = (ifNoneMatch: string | null | undefined): boolean => {
  if (!ifNoneMatch) return false;
  return ifNoneMatch.split(',').some((tag) => {
    const normalized = tag.trim();
    return normalized === MODEL_ETAG || normalized === `W/${MODEL_ETAG}`;
  });
};

const badRequestResponse = (error: string) =>
  Response.json(
    { error },
    {
      headers: { 'Cache-Control': 'no-store' },
      status: 400,
    }
  );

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
  if (request) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(request.url);
    } catch {
      return badRequestResponse('Invalid request URL');
    }

    if (parsedUrl.search.length > 0) {
      return badRequestResponse('Query parameters are not supported');
    }

    for (const header of FORBIDDEN_CACHE_BYPASS_HEADERS) {
      if (request.headers.has(header)) {
        return badRequestResponse('Unsupported request header');
      }
    }

    const secFetchSite = request.headers.get('sec-fetch-site')?.trim();
    if (
      secFetchSite &&
      secFetchSite !== 'same-origin' &&
      secFetchSite !== 'none'
    ) {
      return Response.json(
        { error: 'Cross-origin requests are not allowed' },
        { headers: { 'Cache-Control': 'no-store' }, status: 403 }
      );
    }

    const origin = request.headers.get('origin')?.trim();
    if (origin) {
      let originUrl: URL;
      try {
        originUrl = new URL(origin);
      } catch {
        return Response.json(
          { error: 'Invalid origin header' },
          { headers: { 'Cache-Control': 'no-store' }, status: 403 }
        );
      }
      if (originUrl.origin !== parsedUrl.origin) {
        return Response.json(
          { error: 'Cross-origin requests are not allowed' },
          { headers: { 'Cache-Control': 'no-store' }, status: 403 }
        );
      }
    }
  }

  const ifNoneMatch = request?.headers.get('if-none-match');
  const r2Url = process.env.PENGPT_HAND_R2_URL?.trim();

  if (r2Url && r2Url.startsWith('https://')) {
    return new Response(null, {
      headers: {
        'Cache-Control': 'public, max-age=3600, s-maxage=86400',
        Location: r2Url,
      },
      status: 302,
    });
  }

  if (matchesModelEtag(ifNoneMatch)) {
    return new Response(null, {
      headers: {
        'Cache-Control': IMMUTABLE_CACHE,
        'CDN-Cache-Control': 'public, s-maxage=31536000, immutable',
        ETag: MODEL_ETAG,
      },
      status: 304,
    });
  }

  const cached = await tryLocalCacheStream();
  if (cached) return cached;

  if (isProductionRuntime()) {
    const quota = await consumePenGptOriginQuota(request);
    if (quota === 'ip') {
      return Response.json(
        { error: 'Too many requests. Please try again later.' },
        {
          headers: {
            'Cache-Control': 'no-store',
            'Retry-After': QUOTA_RETRY_AFTER_SECONDS,
          },
          status: 429,
        }
      );
    }
    if (quota === 'global') {
      return Response.json(
        { error: 'PenGPT weights temporarily unavailable' },
        {
          headers: {
            'Cache-Control': 'no-store',
            'Retry-After': QUOTA_RETRY_AFTER_SECONDS,
          },
          status: 503,
        }
      );
    }
  }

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
    const tmpFile = `${CACHE_FILE}.${process.pid}.${Date.now()}.tmp`;
    void new Response(toDisk)
      .arrayBuffer()
      .then(async (buf) => {
        await fs.writeFile(tmpFile, new Uint8Array(buf));
        await fs.rename(tmpFile, CACHE_FILE);
      })
      .catch(async () => {
        await fs.rm(tmpFile, { force: true }).catch(() => {});
      });

    return new Response(toClient, {
      headers: weightHeaders(contentLength),
      status: 200,
    });
  } catch {
    return Response.json(
      { error: 'Unable to load PenGPT weights' },
      {
        headers: {
          'Cache-Control': 'public, max-age=30, s-maxage=60',
          'CDN-Cache-Control': 'public, s-maxage=60',
        },
        status: 502,
      }
    );
  }
}
