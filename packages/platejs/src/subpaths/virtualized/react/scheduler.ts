import type { CommitPhases } from '../../../dom/contracts';

type UpdateState = 'idle' | 'measuring' | 'updating';

interface MeasureRequest<T = unknown> {
  readonly key?: string;
  readonly read: () => T;
  readonly write?: (measured: T) => void;
}

export interface DomScheduler {
  readonly beginUpdate: () => void;
  readonly destroy: () => void;
  readonly endUpdate: () => void;
  readonly flushNow: () => void;
  readonly getState: () => UpdateState;
  readonly onFontsReady: (cb: () => void) => () => void;
  readonly phases: CommitPhases;
  readonly requestMeasure: <T>(request: MeasureRequest<T>) => void;
  readonly runUpdate: <T>(fn: () => T) => T;
}

function createMeasureQueue(
  doc: Document,
  onFlush?: (batch: MeasureRequest[]) => void
) {
  let frame = 0;
  const q = new Map<unknown, MeasureRequest>();
  const w = doc.defaultView;
  const raf = w?.requestAnimationFrame;
  const cancel = () => {
    if (!frame) return;
    if (raf && w) w.cancelAnimationFrame(frame);
    else clearTimeout(frame);
    frame = 0;
  };
  const flush = () => {
    cancel();
    if (!q.size) return;
    const batch = [...q.values()];
    q.clear();
    if (onFlush) {
      onFlush(batch);
      return;
    }
    const out = batch.map((r) => r.read());
    batch.forEach((r, i) => r.write?.(out[i]));
  };
  return [
    <T>(req: MeasureRequest<T>) => {
      q.set(req.key ?? req, req as MeasureRequest);
      frame ||= raf
        ? raf.call(w, flush)
        : (setTimeout(flush, 0) as unknown as number);
    },
    flush,
    () => {
      cancel();
      q.clear();
    },
  ] as const;
}

function createCommitPhases(
  doc: Document
): readonly [CommitPhases, () => void, () => void] {
  let state: UpdateState = 'idle';
  const run = <T>(next: UpdateState, fn: () => T): T => {
    const prev = state;
    state = next;
    try {
      return fn();
    } finally {
      state = prev;
    }
  };
  const write = <T>(fn: () => T): T => run('updating', fn);
  const [measure, flush, destroyQueue] = createMeasureQueue(doc, (batch) => {
    const out = run('measuring', () => batch.map((r) => r.read()));
    write(() => batch.forEach((r, i) => r.write?.(out[i])));
  });
  return [
    { getPhase: () => state, measure, write },
    flush,
    () => {
      destroyQueue();
      state = 'idle';
    },
  ];
}

export function createDomScheduler(doc: Document): DomScheduler {
  const [phases, flush, destroyPhases] = createCommitPhases(doc);
  let manualDepth = 0;
  let dead = false;
  let fontsBound = false;
  const fonts = new Set<() => void>();
  return {
    beginUpdate: () => {
      manualDepth += 1;
    },
    destroy() {
      dead = true;
      destroyPhases();
      fonts.clear();
      manualDepth = 0;
    },
    endUpdate: () => {
      if (manualDepth > 0) manualDepth -= 1;
    },
    flushNow: flush,
    getState: () => (manualDepth > 0 ? 'updating' : phases.getPhase()),
    onFontsReady(cb) {
      fonts.add(cb);
      if (!fontsBound) {
        fontsBound = true;
        (
          doc as Document & { fonts?: { ready?: Promise<unknown> } }
        ).fonts?.ready?.then?.(
          () => {
            if (!dead) for (const fn of fonts) fn();
          },
          () => {}
        );
      }
      return () => fonts.delete(cb);
    },
    phases,
    requestMeasure: phases.measure,
    runUpdate: phases.write,
  };
}
