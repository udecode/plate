import { isEditableFocusedElement } from './editing-host';
import { getCaretViewportRect } from './selection-writes';

export interface DrawCursorOptions {
  readonly className?: string;
  readonly widthPx?: number;
}

export interface DrawCursorHandle {
  readonly destroy: () => void;
  readonly ensureBlockSeparators: () => void;
  readonly update: () => void;
}

const STYLE_TAG_ID = 'platejs-drawcursor-style';

function ensureDrawCursorStyle(doc: Document): void {
  if (doc.getElementById(STYLE_TAG_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_TAG_ID;
  style.textContent =
    '[data-editor-drawcursor="true"]:focus{caret-color:transparent;}' +
    '[data-editor-drawcursor-caret="true"]{position:absolute;pointer-events:none;z-index:2;background:currentColor;will-change:transform,height;}' +
    'img[data-editor-block-separator="true"]{display:block;width:0;height:0;margin:0;padding:0;border:0;user-select:none;pointer-events:none;}';
  (doc.head ?? doc.documentElement)?.appendChild(style);
}

function readScale(el: HTMLElement): readonly [number, number] {
  const r = el.getBoundingClientRect?.();
  const norm = (v: number) => (Number.isFinite(v) && v > 0.01 ? v : 1);
  return [
    norm(el.offsetWidth > 0 && r?.width ? r.width / el.offsetWidth : 1),
    norm(el.offsetHeight > 0 && r?.height ? r.height / el.offsetHeight : 1),
  ];
}

function ensureBlockImgSeparators(editable: HTMLElement): void {
  const doc = editable.ownerDocument;
  const kids = Array.from(editable.children).filter(
    (el) => el.getAttribute('data-editor-root-chrome-ignore') !== 'true'
  );
  for (let i = 0; i < kids.length - 1; i += 1) {
    const next = kids[i + 1];
    if (
      kids[i].getAttribute('contenteditable') === 'false' &&
      next.getAttribute('contenteditable') === 'false' &&
      next.previousElementSibling?.getAttribute(
        'data-editor-block-separator'
      ) !== 'true'
    ) {
      const img = doc.createElement('img');
      img.alt = '';
      img.setAttribute('aria-hidden', 'true');
      img.setAttribute('data-editor-block-separator', 'true');
      img.setAttribute('data-editor-root-chrome-ignore', 'true');
      next.before(img);
    }
  }
}

/** Optional library-drawn cursor layer (`drawcursor`) with focus-scoped caret hide, zoom scaling, and blockImg separators. */
export function attachDrawCursorLayer(
  editable: HTMLElement,
  options?: DrawCursorOptions
): DrawCursorHandle {
  const doc = editable.ownerDocument;
  ensureDrawCursorStyle(doc);
  editable.setAttribute('data-editor-drawcursor', 'true');

  const layer = doc.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  layer.setAttribute('data-editor-root-chrome-ignore', 'true');
  layer.style.cssText =
    'position:absolute;inset:0;pointer-events:none;overflow:visible;';

  const caret = doc.createElement('div');
  caret.setAttribute('data-editor-drawcursor-caret', 'true');
  if (options?.className) caret.className = options.className;
  caret.style.cssText = `display:none;width:${options?.widthPx ?? 1.5}px`;
  layer.appendChild(caret);

  const parent = editable.parentElement;
  const host =
    parent && doc.defaultView?.getComputedStyle?.(parent)?.position !== 'static'
      ? parent
      : editable;
  host.appendChild(layer);

  const update = () => {
    const sel = doc.defaultView?.getSelection?.() ?? doc.getSelection?.();
    const caretRect =
      isEditableFocusedElement(editable) && sel?.rangeCount && sel.isCollapsed
        ? getCaretViewportRect(editable)
        : null;
    const hostRect = caretRect && host.getBoundingClientRect?.();
    if (!caretRect || !hostRect) {
      caret.style.display = 'none';
      return;
    }
    const [sx, sy] = readScale(host);
    caret.style.display = 'block';
    caret.style.height = `${Math.max(12, caretRect.height / sy)}px`;
    caret.style.transform = `translate3d(${(caretRect.left - hostRect.left) / sx + host.scrollLeft}px,${(caretRect.top - hostRect.top) / sy + host.scrollTop}px,0)`;
  };
  const ensureBlockSeparators = () => ensureBlockImgSeparators(editable);
  ensureBlockSeparators();

  return {
    destroy: () => {
      editable.removeAttribute('data-editor-drawcursor');
      layer.remove();
      editable
        .querySelectorAll('img[data-editor-block-separator="true"]')
        .forEach((sep) => sep.remove());
    },
    ensureBlockSeparators,
    update,
  };
}
