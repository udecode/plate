const TAP_ORDER_SYMBOL = Symbol.for('platejs.vnext.tapOrder');
const TAP_ORDER_MOUNT_SYMBOL = Symbol.for('platejs.vnext.tapOrderMount');

interface TapOrderSharedState {
  readonly latePresses: WeakSet<Event>;
  readonly strayClicks: WeakSet<Event>;
  readonly unreleasedPresses: WeakMap<Event, { dragOrMenu: Event | null }>;
}

const getTapOrderState = (): TapOrderSharedState | undefined =>
  (globalThis as Record<symbol, TapOrderSharedState | undefined>)[
    TAP_ORDER_SYMBOL
  ];

export const isHeldPress = (press: Event, buttons: number): boolean => {
  const shared = getTapOrderState();
  if (!shared) return (buttons & 1) !== 0;
  const state = shared.unreleasedPresses.get(press);
  return !!state && (!state.dragOrMenu || state.dragOrMenu.defaultPrevented);
};

export const isLatePress = (event: Event): boolean =>
  Boolean(getTapOrderState()?.latePresses.has(event));

export const isStrayClick = (event: Event): boolean =>
  Boolean(getTapOrderState()?.strayClicks.has(event));

const RECORDERS =
  /*#__PURE__*/
  new WeakMap<Window, { mounts: number; readonly stop: () => void }>();

function mountTapOrder(
  view: Window | null | undefined
): (() => void) | undefined {
  if (!view) return undefined;
  let rec = RECORDERS.get(view);
  if (!rec) {
    const holder = globalThis as Record<
      symbol,
      TapOrderSharedState | undefined
    >;
    let shared = holder[TAP_ORDER_SYMBOL];
    if (!shared) {
      shared = {
        latePresses: new WeakSet<Event>(),
        strayClicks: new WeakSet<Event>(),
        unreleasedPresses: new WeakMap(),
      };
      holder[TAP_ORDER_SYMBOL] = shared;
    }
    let held: Event | null = null;
    let last: { at: number; paired: boolean } | null = null;
    const isHeld = (press: Event) => {
      const s = shared.unreleasedPresses.get(press);
      return Boolean(s && (!s.dragOrMenu || s.dragOrMenu.defaultPrevented));
    };
    const release = () => {
      if (held) shared.unreleasedPresses.delete(held);
      held = null;
    };
    const noteDrag: EventListener = (ev) => {
      if (held && isHeld(held)) {
        shared.unreleasedPresses.set(held, { dragOrMenu: ev });
      }
    };
    const ac = new AbortController();
    const cap = { capture: true, passive: true, signal: ac.signal };
    view.addEventListener(
      'click',
      (ev) => {
        const m = ev as MouseEvent;
        if (!m.detail) return;
        if (m.isTrusted) release();
        if (last && !last.paired && m.timeStamp === last.at) {
          shared.strayClicks.add(m);
        }
      },
      cap
    );
    view.addEventListener('contextmenu', noteDrag, cap);
    view.addEventListener('dragstart', noteDrag, cap);
    view.addEventListener(
      'mousedown',
      (ev) => {
        if (ev.button !== 0) return;
        release();
        if (
          last &&
          (ev.timeStamp < last.at || (!last.paired && ev.timeStamp === last.at))
        ) {
          last.paired = true;
          shared.latePresses.add(ev);
        } else {
          held = ev;
          shared.unreleasedPresses.set(ev, { dragOrMenu: null });
        }
      },
      cap
    );
    view.addEventListener(
      'mouseup',
      (ev) => {
        if (ev.button !== 0) return;
        last = { at: ev.timeStamp, paired: Boolean(held && isHeld(held)) };
        release();
      },
      cap
    );
    view.addEventListener('blur', release, { signal: ac.signal });
    RECORDERS.set(
      view,
      (rec = {
        mounts: 0,
        stop: () => {
          release();
          ac.abort();
        },
      })
    );
  }
  const active = rec;
  active.mounts += 1;
  return () => {
    active.mounts -= 1;
    queueMicrotask(() => {
      if (active.mounts <= 0 && RECORDERS.get(view) === active) {
        RECORDERS.delete(view);
        active.stop();
      }
    });
  };
}

export function registerTapOrder(): void {
  (
    globalThis as Record<
      symbol,
      | ((view: Window | null | undefined) => (() => void) | undefined)
      | undefined
    >
  )[TAP_ORDER_MOUNT_SYMBOL] = mountTapOrder;
}
