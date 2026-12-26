import { getOrInit } from '../core/plugin-utils';

const appleNavigatorCache =
  /*#__PURE__*/
  new WeakMap<Navigator, boolean>();

const iosNavigatorCache =
  /*#__PURE__*/
  new WeakMap<Navigator, boolean>();

const IOS_CONTENT_RE = /^(?:column_group|[ou]l|table|t(?:body|foot|head|r))$/;
const IOS_PORTAL_ONLY_RE = /^(?:column|t[dh])$/;

function resolveNavigator(target?: unknown): Navigator | null {
  const rec =
    target && typeof target === 'object'
      ? (target as {
          readonly defaultView?: { readonly navigator?: Navigator } | null;
          readonly navigator?: Navigator;
          readonly ownerDocument?: {
            readonly defaultView?: { readonly navigator?: Navigator } | null;
          } | null;
          readonly view?: { readonly navigator?: Navigator } | null;
        })
      : null;
  return (
    rec?.view?.navigator ??
    rec?.defaultView?.navigator ??
    rec?.ownerDocument?.defaultView?.navigator ??
    rec?.navigator ??
    (typeof window !== 'undefined' ? window.navigator : null)
  );
}

const checkNonAndroidNav = (
  cache: WeakMap<Navigator, boolean>,
  target: unknown,
  match: (nav: Navigator, ua: string) => boolean
): boolean => {
  const nav = resolveNavigator(target);
  return nav
    ? getOrInit(cache, nav, () => {
        const ua = nav.userAgent || '';
        return !/android/i.test(ua) && match(nav, ua);
      })
    : false;
};

/** Returns true when running in an Apple platform environment (macOS/iOS/iPadOS). */
export function usesAppleDOMHotkeys(target?: unknown): boolean {
  return checkNonAndroidNav(appleNavigatorCache, target, (nav, ua) =>
    /mac|iphone|ipad|ipod/i.test(
      nav.platform ||
        (nav as { userAgentData?: { platform?: string } }).userAgentData
          ?.platform ||
        ua
    )
  );
}

/** Returns true when running in an iOS or iPadOS WebKit browser environment. */
export function isIOSBrowser(target?: unknown): boolean {
  return checkNonAndroidNav(
    iosNavigatorCache,
    target,
    (nav, ua) =>
      /iPad|iPhone|iPod/i.test(ua) ||
      (/mac/i.test(nav.platform || '') && nav.maxTouchPoints > 1)
  );
}

/** Returns whether an iOS widget slot must keep `display: contents` for table, list, or column layout. */
export function keepsIOSWidgetContents(
  nodeType: string | undefined,
  slot: 'content' | 'portal'
): boolean {
  return Boolean(
    nodeType &&
    (IOS_CONTENT_RE.test(nodeType) ||
      (slot === 'portal' && IOS_PORTAL_ONLY_RE.test(nodeType)))
  );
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
