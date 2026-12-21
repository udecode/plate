/** CM6-style 3-state read/write scheduler state. */
export type UpdateState = 'idle' | 'measuring' | 'updating';

/** Keyed or unkeyed DOM read/write measurement callback pair for DomScheduler. */
export interface MeasureRequest<T = unknown> {
  readonly key?: string;
  readonly read: () => T;
  readonly write?: (measured: T) => void;
}

/** Frame-batched read/write scheduler preventing layout reads during DOM updates. */
export interface DomScheduler {
  readonly beginUpdate: () => void;
  readonly destroy: () => void;
  readonly endUpdate: () => void;
  readonly flushNow: () => void;
  readonly getState: () => UpdateState;
  readonly onFontsReady: (cb: () => void) => () => void;
  readonly requestMeasure: <T>(request: MeasureRequest<T>) => void;
  readonly runUpdate: <T>(fn: () => T) => T;
}

/** Creates a CM6-style 3-state UpdateState scheduler for one document/view. */
export function createDomScheduler(doc: Document): DomScheduler {
  let state: UpdateState = 'idle';
  let depth = 0;
  let frame = 0;
  let destroyed = false;
  let fontsBound = false;
  const keyed = new Map<string, MeasureRequest>();
  const unkeyed: MeasureRequest[] = [];
  const fonts = new Set<() => void>();
  const cancel = () => {
    if (!frame) return;
    const w = doc.defaultView;
    if (w?.cancelAnimationFrame) w.cancelAnimationFrame(frame);
    else clearTimeout(frame);
    frame = 0;
  };
  const flush = () => {
    frame = 0;
    if (destroyed || (!keyed.size && !unkeyed.length)) return;
    const batch = [...keyed.values(), ...unkeyed];
    keyed.clear();
    unkeyed.length = 0;
    const prev = state;
    state = 'measuring';
    const out = batch.map((r) => r.read());
    state = prev;
    if (destroyed) return;
    runUpdate(() => {
      for (let i = 0; i < batch.length; i += 1) batch[i].write?.(out[i]);
    });
  };
  const runUpdate = <T>(fn: () => T): T => {
    depth += 1;
    const prev = state;
    state = 'updating';
    try {
      return fn();
    } finally {
      depth -= 1;
      state = depth > 0 ? 'updating' : prev === 'measuring' ? prev : 'idle';
    }
  };
  return {
    beginUpdate: () => {
      depth += 1;
      state = 'updating';
    },
    destroy() {
      destroyed = true;
      cancel();
      keyed.clear();
      unkeyed.length = 0;
      fonts.clear();
      depth = 0;
      state = 'idle';
    },
    endUpdate() {
      if (depth > 0) depth -= 1;
      if (!depth && state === 'updating') state = 'idle';
    },
    flushNow() {
      cancel();
      flush();
    },
    getState: () => state,
    onFontsReady(cb) {
      fonts.add(cb);
      if (!fontsBound) {
        fontsBound = true;
        (
          doc as Document & { fonts?: { ready?: Promise<unknown> } }
        ).fonts?.ready?.then?.(
          () => {
            if (!destroyed) for (const fn of fonts) fn();
          },
          () => {}
        );
      }
      return () => {
        fonts.delete(cb);
      };
    },
    requestMeasure(req) {
      if (destroyed) return;
      if (req.key !== undefined) keyed.set(req.key, req as MeasureRequest);
      else unkeyed.push(req as MeasureRequest);
      if (!frame) {
        const w = doc.defaultView;
        frame = w?.requestAnimationFrame
          ? w.requestAnimationFrame(flush)
          : (setTimeout(flush, 0) as unknown as number);
      }
    },
    runUpdate,
  };
}
