import { type Mounted, viewFacet } from '../../../../dom';

/** Opt-in plugin registering `[data-editor-external-text]` surfaces with the mounted view's foreign registry. */
export function externalText(options?: { readonly selector?: string }) {
  const selector = options?.selector ?? '[data-editor-external-text]';
  return {
    facet: viewFacet,
    kind: 'facet' as const,
    precedence: 'default' as const,
    value: (mounted: Mounted) => {
      const registered = new Map<HTMLElement, () => void>();
      const sync = () => {
        const next = new Set(
          mounted.host.querySelectorAll<HTMLElement>(selector)
        );
        for (const [el, unreg] of [...registered]) {
          if (!next.has(el)) {
            registered.delete(el);
            unreg();
          }
        }
        for (const el of next) {
          if (registered.has(el)) continue;
          const owner = mounted.closest(el)?.[0];
          if (owner) {
            registered.set(el, mounted.foreign.register(el, owner));
          }
        }
      };
      sync();
      const observer =
        typeof MutationObserver !== 'undefined'
          ? new MutationObserver(sync)
          : null;
      observer?.observe(mounted.host, { childList: true, subtree: true });
      return () => {
        observer?.disconnect();
        for (const unreg of registered.values()) unreg();
        registered.clear();
      };
    },
  };
}
