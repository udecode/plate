import {
  PenEngine,
  type PenStroke,
  type PenStyleSample,
  type PenWord,
} from './pengpt-engine';

const CACHE_NAME = 'pengpt-hand-v1';

export type PenWorkerRequest =
  | Readonly<{ modelUrl: string; type: 'load' }>
  | Readonly<{
      promptText: string;
      requestId: number;
      strokes: readonly PenStroke[];
      type: 'clone';
    }>
  | Readonly<{
      requestId: number;
      sample: PenStyleSample | null;
      seed: number;
      temperature: number;
      text: string;
      type: 'write';
      writer: string;
    }>
  | Readonly<{ type: 'cancel' }>;

export type PenWorkerResponse =
  | Readonly<{ loaded: number; total: number; type: 'progress' }>
  | Readonly<{
      cached: boolean;
      fast: boolean;
      type: 'ready';
      writers: readonly string[];
    }>
  | Readonly<{
      requestId: number;
      sample: PenStyleSample | null;
      type: 'cloned';
    }>
  | Readonly<{ requestId: number; type: 'word'; word: PenWord }>
  | Readonly<{
      elapsedMs: number;
      requestId: number;
      type: 'done';
      wordCount: number;
    }>
  | Readonly<{ message: string; requestId?: number; type: 'error' }>;

let enginePromise: Promise<{ cached: boolean; engine: PenEngine }> | null =
  null;
let activeJobId = 0;

function emit(message: PenWorkerResponse): void {
  self.postMessage(message, []);
}

async function fetchModelBuffer(
  modelUrl: string
): Promise<{ buffer: ArrayBuffer; cached: boolean }> {
  const absoluteUrl = new URL(modelUrl, self.location.href).href;
  const cache = await caches.open(CACHE_NAME).catch(() => null);
  const hit = cache ? await cache.match(absoluteUrl) : null;

  if (hit) {
    return { buffer: await hit.arrayBuffer(), cached: true };
  }

  const response = await fetch(absoluteUrl);

  if (!response.ok) {
    throw new Error(`Could not download PenGPT weights (${response.status})`);
  }

  const total = Number(response.headers.get('content-length')) || 5_800_624;
  const reader = response.body?.getReader();

  if (!reader) {
    const buffer = await response.arrayBuffer();

    await cache
      ?.put(absoluteUrl, new Response(buffer.slice(0)))
      .catch(() => {});

    return { buffer, cached: false };
  }

  const chunks: Array<Uint8Array<ArrayBuffer>> = [];
  let loaded = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    emit({ loaded, total, type: 'progress' });
  }

  const blob = new Blob(chunks);
  const buffer = await blob.arrayBuffer();

  await cache?.put(absoluteUrl, new Response(buffer.slice(0))).catch(() => {});

  return { buffer, cached: false };
}

function loadEngine(modelUrl: string) {
  enginePromise ??= (async () => {
    const { buffer, cached } = await fetchModelBuffer(modelUrl);
    const engine = await PenEngine.fromBuffer(buffer);

    return { cached, engine };
  })().catch((error: unknown) => {
    enginePromise = null;
    throw error;
  });

  return enginePromise;
}

async function handleMessage(msg: PenWorkerRequest): Promise<void> {
  try {
    if (msg.type === 'cancel') {
      activeJobId += 1;

      return;
    }

    if (msg.type === 'load') {
      const { cached, engine } = await loadEngine(msg.modelUrl);

      emit({
        cached,
        fast: engine.fast,
        type: 'ready',
        writers: engine.writers.filter((name) => name.length > 0),
      });

      return;
    }

    if (!enginePromise) {
      throw new Error('PenGPT model has not been loaded yet');
    }

    const { engine } = await enginePromise;

    if (msg.type === 'clone') {
      const sample = engine.encodeSample(msg.strokes, msg.promptText);

      emit({
        requestId: msg.requestId,
        sample,
        type: 'cloned',
      });

      return;
    }

    if (msg.type === 'write') {
      activeJobId += 1;
      const myJob = activeJobId;
      const startedAt = performance.now();
      let wordCount = 0;

      for await (const word of engine.writeWords({
        sample: msg.sample,
        seed: msg.seed,
        temperature: msg.temperature,
        text: msg.text,
        writer: msg.writer,
      })) {
        if (myJob !== activeJobId) return;
        wordCount += 1;
        emit({ requestId: msg.requestId, type: 'word', word });
      }

      if (myJob !== activeJobId) return;
      emit({
        elapsedMs: performance.now() - startedAt,
        requestId: msg.requestId,
        type: 'done',
        wordCount,
      });
    }
  } catch (error) {
    emit({
      message:
        error instanceof Error ? error.message : 'PenGPT synthesis failed',
      requestId: 'requestId' in msg ? msg.requestId : undefined,
      type: 'error',
    });
  }
}

self.addEventListener('message', (event: MessageEvent<PenWorkerRequest>) => {
  void handleMessage(event.data);
});
