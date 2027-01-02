export const MAX_DESCENDANTS = 800;
export const MIN_CONTROL_INSET = 3.5;
export const MIN_TEXT_INSET = 3.5;
export const MIN_SURFACE_SIZE = 32;

export const CONTROL_SELECTOR = [
  'button',
  'a[href]',
  'input:not([type="hidden"])',
  'textarea',
  'select',
  '[role="button"]',
  '[role="menuitem"]',
  '[role="menuitemcheckbox"]',
  '[role="menuitemradio"]',
  '[role="option"]',
  '[role="tab"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="combobox"]:not([contenteditable="true"])',
].join(', ');

export const EDGES = ['top', 'right', 'bottom', 'left'] as const;

export type Edge = (typeof EDGES)[number];
export type ClipBox = { element: Element; x: boolean; y: boolean };

export function px(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function isTransparent(color: string): boolean {
  if (!color || color === 'transparent' || color === 'none') return true;
  const compact = color.replaceAll(/\s+/g, '');
  return (
    /^rgba\(\d+,\d+,\d+,0(?:\.0+)?\)$/.test(compact) ||
    /\/0(?:\.0+)?%?\)$/.test(compact)
  );
}

export function hasFullBorder(style: CSSStyleDeclaration): boolean {
  return EDGES.every(
    (edge) =>
      px(style.getPropertyValue(`border-${edge}-width`)) > 0 &&
      style.getPropertyValue(`border-${edge}-style`) !== 'none' &&
      !isTransparent(style.getPropertyValue(`border-${edge}-color`))
  );
}

export function hasRadius(style: CSSStyleDeclaration): boolean {
  return (
    px(style.borderTopLeftRadius) > 0 ||
    px(style.borderTopRightRadius) > 0 ||
    px(style.borderBottomRightRadius) > 0 ||
    px(style.borderBottomLeftRadius) > 0
  );
}

export function hiddenByStyle(style: CSSStyleDeclaration): boolean {
  return (
    style.display === 'none' ||
    style.visibility === 'hidden' ||
    style.visibility === 'collapse' ||
    Number.parseFloat(style.opacity) === 0
  );
}

export function visuallyHidden(
  element: Element,
  style: CSSStyleDeclaration,
  rect: DOMRect
): boolean {
  return (
    element.classList.contains('sr-only') ||
    style.getPropertyValue('clip') === 'rect(0px, 0px, 0px, 0px)' ||
    style.clipPath === 'inset(50%)' ||
    style.clipPath === 'inset(100%)' ||
    (rect.width <= 1 && rect.height <= 1)
  );
}

export function isInClosedDetails(element: Element): boolean {
  for (
    let closedDetails = element.parentElement?.closest('details:not([open])');
    closedDetails;
    closedDetails = closedDetails.parentElement?.closest('details:not([open])')
  ) {
    const firstSummary = closedDetails.querySelector(':scope > summary');
    if (!firstSummary?.contains(element)) {
      return true;
    }
  }
  return false;
}

export function isVisibleElement(
  element: Element,
  getStyle: (el: Element) => CSSStyleDeclaration,
  win: Window
): boolean {
  if (element.closest('[hidden]') || isInClosedDetails(element)) return false;
  const style = getStyle(element);
  if (hiddenByStyle(style)) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  return (
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < win.innerHeight &&
    rect.left < win.innerWidth
  );
}

export function describe(element: Element): string {
  const tag = element.tagName.toLowerCase();
  const slot = element.getAttribute('data-slot');
  const role = element.getAttribute('role');
  const label = (
    element.getAttribute('aria-label') ||
    element.textContent ||
    ''
  )
    .replaceAll(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  const qualifier = slot ? `[${slot}]` : role ? `[role=${role}]` : '';
  return `${tag}${qualifier}${label ? ` "${label}"` : ''}`;
}
