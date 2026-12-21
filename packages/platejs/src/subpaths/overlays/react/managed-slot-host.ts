import { observeElementAncestorsResize } from '../../../dom/clip-rect';

/** Owns one overlay element and coalesces its geometry reads until the next paint. */
export class ManagedSlotHost {
  readonly element: HTMLSpanElement;

  private readonly editable: HTMLElement;

  constructor(editable: HTMLElement) {
    this.editable = editable;
    const element = editable.ownerDocument.createElement('span');
    element.setAttribute('aria-hidden', 'true');
    element.setAttribute('contenteditable', 'false');
    element.setAttribute('data-editor-inactive-selection-host', 'true');
    element.setAttribute('data-editor-root-chrome-ignore', 'true');
    element.style.display = 'contents';
    this.element = element;
  }

  mount(
    measure: () => void,
    subscribe: (refresh: () => void) => () => void
  ): () => void {
    const { editable, element } = this;
    const doc = editable.ownerDocument;
    const win = doc.defaultView;
    let frame: number | undefined;
    const refresh = () => {
      if (frame !== undefined) return;
      if (!win?.requestAnimationFrame) {
        measure();
        return;
      }
      frame = win.requestAnimationFrame(() => {
        frame = undefined;
        measure();
      });
    };
    editable.appendChild(element);
    measure();
    const unsubscribe = subscribe(refresh);
    const stopResize = observeElementAncestorsResize(editable, refresh);
    doc.addEventListener('scroll', refresh, { capture: true, passive: true });
    win?.addEventListener('resize', refresh, { passive: true });
    return () => {
      unsubscribe();
      stopResize();
      doc.removeEventListener('scroll', refresh, true);
      win?.removeEventListener('resize', refresh);
      if (frame !== undefined) win?.cancelAnimationFrame(frame);
      element.remove();
    };
  }
}
