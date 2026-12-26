import { registerFullPlateView } from '../../../react/view-facet-kind';
import type { ViewFeature } from '../../../react/view-features';
import { attachViewInteractions } from '../../../react/view-interactions';
import { externalTextHost } from './external-text-host';

/** Opt-in `ViewFeature` enabling foreign text surfaces (e.g. CodeMirror) and dynamic external-text registration. */
export function externalText(options?: {
  readonly selector?: string;
}): ViewFeature {
  registerFullPlateView();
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
      const win = view.editable.ownerDocument.defaultView;
      const MO =
        win?.MutationObserver ??
        (typeof MutationObserver !== 'undefined'
          ? MutationObserver
          : undefined);
      const observer = MO ? new MO(sync) : null;
      observer?.observe(view.editable, { childList: true, subtree: true });
      const stopReveal = externalTextHost.attachReveal(view);
      return () => {
        disposed = true;
        stopReveal();
        observer?.disconnect();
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
