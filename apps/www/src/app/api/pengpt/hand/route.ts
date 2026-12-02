import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HAND_MODEL_URL =
  'https://github.com/greydanus/pengpt/releases/download/models-2026-11-16/hand.npz';
const CACHE_FILE = path.join(os.tmpdir(), 'plate-pengpt-hand-2026-11-16.npz');

let cachedBytes: Uint8Array<ArrayBuffer> | null = null;
let inflight: Promise<Uint8Array<ArrayBuffer>> | null = null;

async function loadHandModel(): Promise<Uint8Array<ArrayBuffer>> {
  if (cachedBytes) return cachedBytes;
  if (inflight) return inflight;

  inflight = (async () => {
    try {
      const disk = await fs.readFile(CACHE_FILE);

      if (disk.byteLength > 1_000_000) {
        const copy = new Uint8Array(
          disk.buffer,
          disk.byteOffset,
          disk.byteLength
        ).slice();

        cachedBytes = copy;

        return copy;
      }
    } catch {
      // Cache miss; fetch from upstream release.
    }

    const upstream = await fetch(HAND_MODEL_URL, {
      next: { revalidate: 86_400 },
      redirect: 'follow',
    });

    if (!upstream.ok) {
      throw new Error(
        `Failed to fetch PenGPT handwriting weights (${upstream.status})`
      );
    }

    const bytes = new Uint8Array(await upstream.arrayBuffer());

    cachedBytes = bytes;
    void fs.writeFile(CACHE_FILE, bytes).catch(() => {});

    return bytes;
  })().finally(() => {
    inflight = null;
  });

  return inflight;
}

export async function GET() {
  try {
    const bytes = await loadHandModel();

    return new Response(bytes, {
      headers: {
        'Cache-Control': 'public, max-age=31536000, immutable',
        'Content-Length': String(bytes.byteLength),
        'Content-Type': 'application/octet-stream',
      },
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
      { status: 502 }
    );
  }
}
