const OPEN_OVERLAY_SELECTOR = [
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  '[data-slot="dialog-content"]',
  '[role="menu"][data-state="open"]',
  '[role="menu"][data-enter]',
].join(', ');
const OVERLAY_ANCESTOR_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[data-radix-popper-content-wrapper]',
].join(', ');
const asTarget = (
  t: unknown
): {
  closest?: (s: string) => unknown;
  getAttribute?: (k: string) => string | null;
  ownerDocument?: { querySelector?: (s: string) => unknown } | null;
} | null => (t && typeof t === 'object' && 'closest' in t ? (t as any) : null);

/** Returns whether an event target sits inside a form input or editable element. */
export const isTypingTarget = (target: unknown): boolean => {
  const el = asTarget(target);
  if (!el?.closest) return false;
  if (el.closest('input, textarea, select')) return true;
  const editable = el.closest('[contenteditable]') as {
    getAttribute?: (k: string) => string | null;
  } | null;
  return editable?.getAttribute?.('contenteditable') === 'true';
};

/** Returns whether an open modal, dialog, or menu overlay should block shortcuts. */
export const hasOpenBlockingOverlay = (
  target: unknown,
  rootDocument?: { querySelector?: (s: string) => unknown } | null
): boolean => {
  const el = asTarget(target);
  if (el?.closest?.(OVERLAY_ANCESTOR_SELECTOR)) return true;
  const q =
    rootDocument ??
    el?.ownerDocument ??
    (typeof document !== 'undefined' ? document : null);
  return Boolean(q?.querySelector?.(OPEN_OVERLAY_SELECTOR));
};
