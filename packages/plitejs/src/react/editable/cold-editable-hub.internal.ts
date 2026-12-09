import { registerSelectionChangeWake } from './selection-change-listener';

const WAKE_EVENTS = [
  'focusin',
  'pointerdown',
  'keydown',
  'beforeinput',
  'input',
  'compositionstart',
] as const;

type ColdDocumentHub = {
  count: number;
  detach: () => void;
  roots: WeakMap<HTMLElement, (event: Event) => void>;
};

const COLD_HUBS_BY_DOCUMENT = new WeakMap<Document, ColdDocumentHub>();

const wakeAncestorsFromNode = (
  hub: ColdDocumentHub,
  node: Node | null,
  event: Event
) => {
  let current: Node | null = node;

  while (current) {
    if (current.nodeType === 1) {
      const el = current as HTMLElement;
      const wake = hub.roots.get(el);

      if (wake) {
        hub.roots.delete(el);
        wake(event);
      }
    }
    current =
      current.parentNode ??
      (current instanceof ShadowRoot ? current.host : null);
  }
};

const getOrCreateColdDocumentHub = (doc: Document): ColdDocumentHub => {
  const existing = COLD_HUBS_BY_DOCUMENT.get(doc);

  if (existing) return existing;

  const handleCaptureEvent = (event: Event) => {
    if (hub.count === 0) return;

    if (typeof event.composedPath === 'function') {
      const path = event.composedPath();

      for (const entry of path) {
        if (entry && typeof entry === 'object' && 'nodeType' in entry) {
          const node = entry as Node;

          if (node.nodeType === 1) {
            const el = node as HTMLElement;
            const wake = hub.roots.get(el);

            if (wake) {
              hub.roots.delete(el);
              wake(event);
            }
          }
        }
      }
      return;
    }

    wakeAncestorsFromNode(hub, event.target as Node | null, event);
  };

  for (const type of WAKE_EVENTS) {
    doc.addEventListener(type, handleCaptureEvent, true);
  }

  const hub: ColdDocumentHub = {
    count: 0,
    detach: () => {
      for (const type of WAKE_EVENTS) {
        doc.removeEventListener(type, handleCaptureEvent, true);
      }
      COLD_HUBS_BY_DOCUMENT.delete(doc);
    },
    roots: new WeakMap(),
  };

  COLD_HUBS_BY_DOCUMENT.set(doc, hub);

  return hub;
};

export const registerColdEditableRoot = (
  root: HTMLElement,
  wake: (event?: Event) => void
): (() => void) => {
  const doc = root.ownerDocument;
  const rootNode =
    typeof root.getRootNode === 'function' ? root.getRootNode() : doc;

  if (!doc || rootNode !== doc) {
    wake();
    return () => {};
  }

  const hub = getOrCreateColdDocumentHub(doc);
  let active = true;
  let detachSelectionWake: (() => void) | null = null;

  const cleanup = () => {
    if (!active) return;
    active = false;
    detachSelectionWake?.();
    detachSelectionWake = null;
    hub.roots.delete(root);
    hub.count -= 1;
    if (hub.count <= 0) {
      hub.detach();
    }
  };

  hub.count += 1;
  hub.roots.set(root, (event) => {
    cleanup();
    wake(event);
  });
  detachSelectionWake = registerSelectionChangeWake(root, (event) => {
    cleanup();
    wake(event);
  });

  return cleanup;
};
