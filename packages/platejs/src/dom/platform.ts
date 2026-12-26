import { getOrInit, isObj } from '../core/plugin-utils';

const navFlags =
  /*#__PURE__*/
  new WeakMap<Navigator, number>();
const closedShadowRoots =
  /*#__PURE__*/
  new WeakMap<Element, ShadowRoot>();

const IOS_CONTENT_RE = /^(?:column_group|[ou]l|table|t(?:body|foot|head|r))$/;
const IOS_PORTAL_ONLY_RE = /^(?:column|t[dh])$/;

interface NavigatorHolder {
  readonly defaultView?: { readonly navigator?: Navigator } | null;
  readonly navigator?: Navigator;
  readonly ownerDocument?: {
    readonly defaultView?: { readonly navigator?: Navigator } | null;
  } | null;
  readonly view?: { readonly navigator?: Navigator } | null;
}

function readNavFlags(target?: unknown): number {
  const r = isObj(target) ? (target as NavigatorHolder) : null;
  const win =
    r?.view ??
    r?.defaultView ??
    r?.ownerDocument?.defaultView ??
    (typeof window !== 'undefined' ? window : null);
  const nav = r?.navigator ?? win?.navigator;
  if (!nav) return 0;
  return getOrInit(navFlags, nav, () => {
    const ua = nav.userAgent || '';
    if (/android/i.test(ua)) return 0;
    const plat =
      nav.platform ||
      (nav as { userAgentData?: { platform?: string } }).userAgentData
        ?.platform ||
      '';
    const ip = /ip(?:ad|hone|od)/i;
    const ios =
      ip.test(ua) ||
      (/mac/i.test(nav.platform || '') && nav.maxTouchPoints > 1);
    return (
      (ios || /mac/i.test(plat || ua) || ip.test(plat) ? 1 : 0) | (ios ? 2 : 0)
    );
  });
}

/** Returns true when running in an Apple platform environment (macOS/iOS/iPadOS). */
export const usesAppleDOMHotkeys = (target?: unknown): boolean =>
  Boolean(readNavFlags(target) & 1);

export const isIOSBrowser = (target?: unknown): boolean =>
  Boolean(readNavFlags(target) & 2);

export const keepsIOSWidgetContents = (
  nodeType: string | undefined,
  slot: 'content' | 'portal'
): boolean =>
  Boolean(
    nodeType &&
    (IOS_CONTENT_RE.test(nodeType) ||
      (slot === 'portal' && IOS_PORTAL_ONLY_RE.test(nodeType)))
  );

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
  let active: Element | null = rootDocument?.activeElement ?? null;
  while (active) {
    const next = (active.shadowRoot ?? closedShadowRoots.get(active))
      ?.activeElement;
    if (!next || next === active) break;
    active = next;
  }
  return active;
}
