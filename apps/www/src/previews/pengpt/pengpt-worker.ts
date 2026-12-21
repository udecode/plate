import {
  createPenEngine,
  type PenStroke,
  type PenStyleSample,
  type PenWord,
} from './pengpt-engine';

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
  | Readonly<{ type: 'ready'; writers: readonly string[] }>
  | Readonly<{
      requestId: number;
      sample: PenStyleSample | null;
      type: 'cloned';
    }>
  | Readonly<{ requestId: number; type: 'word'; word: PenWord }>
  | Readonly<{ requestId: number; type: 'done' }>
  | Readonly<{ message: string; requestId?: number; type: 'error' }>;

let enginePromise: ReturnType<typeof createPenEngine> | null = null;
let activeJobId = 0;

const emit = (message: PenWorkerResponse) => {
  self.postMessage(message, []);
};

async function loadEngine(modelUrl: string) {
  enginePromise ??= (async () => {
    const url = new URL(modelUrl, self.location.href).href;
    const cache = await caches.open('pengpt-hand-v1').catch(() => null);
    const hit = await cache?.match(url);
    let buffer: ArrayBuffer;
    if (hit) {
      buffer = await hit.arrayBuffer();
    } else {
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error(`Could not download PenGPT weights (${res.status})`);
      }
      buffer = await res.arrayBuffer();
      await cache?.put(url, new Response(buffer.slice(0))).catch(() => {});
    }
    return createPenEngine(buffer);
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
      const engine = await loadEngine(msg.modelUrl);
      emit({
        type: 'ready',
        writers: engine.writers.filter((name) => name.length > 0),
      });
      return;
    }
    if (!enginePromise) {
      throw new Error('PenGPT model has not been loaded yet');
    }
    const engine = await enginePromise;
    if (msg.type === 'clone') {
      emit({
        requestId: msg.requestId,
        sample: engine.encodeSample(msg.strokes, msg.promptText),
        type: 'cloned',
      });
      return;
    }
    activeJobId += 1;
    const myJob = activeJobId;
    for await (const word of engine.writeWords(msg)) {
      if (myJob !== activeJobId) return;
      emit({ requestId: msg.requestId, type: 'word', word });
    }
    if (myJob === activeJobId) {
      emit({ requestId: msg.requestId, type: 'done' });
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
