import type { AnyPlugin, Editor } from '../../packages/platejs/src/core';

export interface LazyChromeDelegatorOptions {
  readonly editor: Editor;
  readonly load: () => Promise<readonly AnyPlugin[]>;
  readonly onLoaded?: (wakeMs: number) => void;
}

export interface LazyChromeDelegator {
  readonly attachToHost: (host: HTMLElement) => () => void;
  readonly isLoaded: () => boolean;
  readonly lastWakeMs: () => number;
  readonly wake: () => Promise<number>;
}

/**
 * Event-delegated lazy chrome loader mined from donor bed1d70c11.
 * Keeps heavy toolbar, table, slash, AI, comments, and math chrome out of the
 * initial bundle and attaches plugins lazily via `editor.attach(lazyPlugins)`.
 */
export function createLazyChromeDelegator(
  options: LazyChromeDelegatorOptions
): LazyChromeDelegator {
  let loaded = false;
  let pending: Promise<number> | null = null;
  let wakeMs = 0;

  const wake = async (): Promise<number> => {
    if (loaded) return 0;
    if (pending) return pending;
    const t0 = performance.now();
    pending = options
      .load()
      .then((plugins) => {
        if (!loaded) {
          options.editor.attach(plugins);
          loaded = true;
          wakeMs = Number((performance.now() - t0).toFixed(3));
          options.onLoaded?.(wakeMs);
        }
        return wakeMs;
      })
      .catch((error: unknown) => {
        pending = null;
        throw error;
      });
    return pending;
  };

  return {
    attachToHost: (host) => {
      const trigger = () => {
        void wake();
      };
      host.addEventListener('pointerdown', trigger, {
        once: true,
        passive: true,
      });
      host.addEventListener('keydown', trigger, { once: true, passive: true });
      return () => {
        host.removeEventListener('pointerdown', trigger);
        host.removeEventListener('keydown', trigger);
      };
    },
    isLoaded: () => loaded,
    lastWakeMs: () => wakeMs,
    wake,
  };
}
