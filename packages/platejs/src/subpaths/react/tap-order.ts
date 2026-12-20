const TAP_ORDER_SYMBOL = Symbol.for('platejs.vnext.tapOrder');

interface TapOrderSharedState {
  readonly latePresses: WeakSet<Event>;
  readonly strayClicks: WeakSet<Event>;
  readonly unreleasedPresses: WeakMap<Event, { dragOrMenu: Event | null }>;
}

interface TapOrderRecorder {
  mounts: number;
  readonly stop: () => void;
}

const TAP_ORDER_RECORDERS = new WeakMap<Window, TapOrderRecorder>();

function getTapOrderSharedState(): TapOrderSharedState {
  const holder = globalThis as Record<symbol, TapOrderSharedState | undefined>;
  let shared = holder[TAP_ORDER_SYMBOL];
  if (!shared) {
    shared = {
      latePresses: new WeakSet<Event>(),
      strayClicks: new WeakSet<Event>(),
      unreleasedPresses: new WeakMap<Event, { dragOrMenu: Event | null }>(),
    };
    holder[TAP_ORDER_SYMBOL] = shared;
  }
  return shared;
}

export function mountTapOrder(
  view: Window | null | undefined
): (() => void) | undefined {
  if (!view) return undefined;
  let recorder = TAP_ORDER_RECORDERS.get(view);
  if (!recorder) {
    const { latePresses, strayClicks, unreleasedPresses } =
      getTapOrderSharedState();
    let held: Event | null = null;
    let last: { at: number; paired: boolean } | null = null;
    const isHeld = (press: Event) => {
      const state = unreleasedPresses.get(press);
      return (
        !!state && (!state.dragOrMenu || state.dragOrMenu.defaultPrevented)
      );
    };
    const release = () => {
      if (held) unreleasedPresses.delete(held);
      held = null;
    };
    const noteDragOrMenu: EventListener = (event) => {
      if (held && isHeld(held)) {
        unreleasedPresses.set(held, { dragOrMenu: event });
      }
    };
    const captured: ReadonlyArray<readonly [string, EventListener]> = [
      [
        'click',
        (ev) => {
          const event = ev as MouseEvent;
          if (event.detail === 0) return;
          if (event.isTrusted) release();
          if (last && !last.paired && event.timeStamp === last.at) {
            strayClicks.add(event);
          }
        },
      ],
      ['contextmenu', noteDragOrMenu],
      ['dragstart', noteDragOrMenu],
      [
        'mousedown',
        (ev) => {
          const event = ev as MouseEvent;
          if (event.button !== 0) return;
          release();
          if (
            last &&
            (event.timeStamp < last.at ||
              (!last.paired && event.timeStamp === last.at))
          ) {
            last.paired = true;
            latePresses.add(event);
          } else {
            held = event;
            unreleasedPresses.set(event, { dragOrMenu: null });
          }
        },
      ],
      [
        'mouseup',
        (ev) => {
          const event = ev as MouseEvent;
          if (event.button !== 0) return;
          last = { at: event.timeStamp, paired: !!held && isHeld(held) };
          release();
        },
      ],
    ];
    for (const [type, listener] of captured) {
      view.addEventListener(type, listener, { capture: true, passive: true });
    }
    view.addEventListener('blur', release);
    recorder = {
      mounts: 0,
      stop: () => {
        release();
        for (const [type, listener] of captured) {
          view.removeEventListener(type, listener, { capture: true });
        }
        view.removeEventListener('blur', release);
      },
    };
    TAP_ORDER_RECORDERS.set(view, recorder);
  }
  const activeRecorder = recorder;
  activeRecorder.mounts += 1;
  return () => {
    activeRecorder.mounts -= 1;
    queueMicrotask(() => {
      if (
        activeRecorder.mounts > 0 ||
        TAP_ORDER_RECORDERS.get(view) !== activeRecorder
      ) {
        return;
      }
      TAP_ORDER_RECORDERS.delete(view);
      activeRecorder.stop();
    });
  };
}
