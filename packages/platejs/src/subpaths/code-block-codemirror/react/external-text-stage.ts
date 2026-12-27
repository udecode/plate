import { subscribeEditableDomMutations } from '../../../dom/observer';
import type { ViewFeature } from '../../../react/view-features';
import { attachViewInteractions } from '../../../react/view-interactions';
import { externalTextHost } from './external-text-host';

/** Opt-in `ViewFeature` enabling foreign text surfaces (e.g. CodeMirror) and dynamic external-text registration. */
export function externalText(options?: {
  readonly selector?: string;
}): ViewFeature {
  const selector = options?.selector ?? '[data-editor-external-text]';
  return {
    mount: (view) => {
      const registered = new Map<HTMLElement, () => void>();
      let disposed = false;
      const sync = () => {
        if (disposed) return;
        const next = new Set(
          view.editable.querySelectorAll<HTMLElement>(selector)
        );
        for (const [el, unreg] of [...registered]) {
          if (!next.has(el)) {
            registered.delete(el);
            unreg();
          }
        }
        for (const el of next) {
          if (
            !registered.has(el) &&
            !el.hasAttribute('data-foreign-surface') &&
            !view.handle.foreignSurfaces.contains(el)
          ) {
            registered.set(
              el,
              view.handle.foreignSurfaces.register({
                element: el,
                kind: 'external-text',
              })
            );
          }
        }
      };
      sync();
      queueMicrotask(sync);
      const stopMutations = subscribeEditableDomMutations(view.editable, sync);
      const stopReveal = externalTextHost.attachReveal(view);
      return () => {
        disposed = true;
        stopReveal();
        stopMutations();
        for (const unreg of registered.values()) unreg();
        registered.clear();
      };
    },
    mountOptions: {
      externalTextHost,
      interactions: attachViewInteractions,
    },
    name: 'externalText',
    optionsKey: selector,
  };
}
