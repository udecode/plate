type HubListener = (event: Event) => void;

type TargetHub = Map<string, Set<HubListener>>;

const TARGET_HUBS = new WeakMap<EventTarget, TargetHub>();

const getTargetHub = (target: EventTarget): TargetHub => {
  let hub = TARGET_HUBS.get(target);

  if (!hub) {
    hub = new Map();
    TARGET_HUBS.set(target, hub);
  }

  return hub;
};

/**
 * Subscribe to an EventTarget event through a single shared native listener per
 * `(target, type, capture)` tuple so mounting hundreds of editors does not
 * multiply global document/window/visualViewport listener registrations.
 */
export const subscribeSharedTargetEvent = <TEvent extends Event = Event>(
  target: EventTarget | null | undefined,
  type: string,
  listener: (event: TEvent) => void,
  capture = false
): (() => void) => {
  if (!target) return () => {};

  const key = `${type}:${capture ? '1' : '0'}`;
  const hub = getTargetHub(target);
  let listeners = hub.get(key);

  if (!listeners) {
    const nextListeners = new Set<HubListener>();
    const dispatch = (event: Event) => {
      if (nextListeners.size === 0) return;
      const snapshot = [...nextListeners];

      for (const fn of snapshot) {
        if (!nextListeners.has(fn)) continue;
        try {
          fn(event);
        } catch (error) {
          if (snapshot.length === 1) throw error;
          queueMicrotask(() => {
            throw error;
          });
        }
      }
    };

    Object.defineProperty(nextListeners, '__dispatch', { value: dispatch });
    target.addEventListener(type, dispatch, capture);
    hub.set(key, nextListeners);
    listeners = nextListeners;
  }

  const entry = listener as HubListener;

  listeners.add(entry);
  let active = true;

  return () => {
    if (!active) return;
    active = false;
    listeners.delete(entry);
    if (listeners.size === 0 && hub.get(key) === listeners) {
      const dispatch = Reflect.get(listeners, '__dispatch') as HubListener;

      target.removeEventListener(type, dispatch, capture);
      hub.delete(key);
    }
  };
};
