const appleNavigatorCache =
  /*#__PURE__*/
  new WeakMap<Navigator, boolean>();

/** Returns true when running in an Apple platform environment (macOS/iOS/iPadOS). */
export function usesAppleDOMHotkeys(target?: unknown): boolean {
  let nav: Navigator | null = null;
  if (target && typeof target === 'object') {
    const rec = target as {
      readonly defaultView?: { readonly navigator?: Navigator } | null;
      readonly navigator?: Navigator;
      readonly ownerDocument?: {
        readonly defaultView?: { readonly navigator?: Navigator } | null;
      } | null;
      readonly view?: { readonly navigator?: Navigator } | null;
    };
    nav =
      rec.view?.navigator ??
      rec.defaultView?.navigator ??
      rec.ownerDocument?.defaultView?.navigator ??
      rec.navigator ??
      null;
  }
  if (!nav) {
    if (typeof window === 'undefined' || !window.navigator) return false;
    nav = window.navigator;
  }
  const cached = appleNavigatorCache.get(nav);
  if (cached !== undefined) return cached;
  const ua = typeof nav.userAgent === 'string' ? nav.userAgent : '';
  let result = false;
  if (!/android/i.test(ua)) {
    const navPlatform = typeof nav.platform === 'string' ? nav.platform : '';
    const platform = (
      navPlatform ||
      (nav as { userAgentData?: { platform?: string } }).userAgentData
        ?.platform ||
      ua
    ).toLowerCase();
    result = /mac|iphone|ipad|ipod/.test(platform);
  }
  appleNavigatorCache.set(nav, result);
  return result;
}

const closedShadowRoots =
  /*#__PURE__*/
  new WeakMap<Element, ShadowRoot>();

/** Registers a closed ShadowRoot for its host element so `getActiveElement` can pierce it. */
export function registerClosedShadowRoot(
  host: Element,
  shadowRoot: ShadowRoot
): void {
  closedShadowRoots.set(host, shadowRoot);
}

/** Returns the active element piercing open and registered closed Shadow DOM roots when present. */
export function getActiveElement(
  rootDocument: Document | null | undefined = typeof document !== 'undefined'
    ? document
    : null
): Element | null {
  if (!rootDocument) return null;
  let active: Element | null = rootDocument.activeElement;
  while (active) {
    const next = (active.shadowRoot ?? closedShadowRoots.get(active))
      ?.activeElement;
    if (!next || next === active) break;
    active = next;
  }
  return active;
}
