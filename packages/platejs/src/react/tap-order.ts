const TAP_ORDER_SYMBOL = Symbol.for('platejs.vnext.tapOrder');
const TAP_ORDER_MOUNT_SYMBOL = Symbol.for('platejs.vnext.tapOrderMount');

interface TapOrderSharedState {
  readonly latePresses: WeakSet<Event>;
  readonly strayClicks: WeakSet<Event>;
  readonly unreleasedPresses: WeakMap<Event, { dragOrMenu: Event | null }>;
}

const holder = globalThis as Record<symbol, any>;
const getTapOrderState = (): TapOrderSharedState | undefined =>
  holder[TAP_ORDER_SYMBOL];

const isHeldIn = (shared: TapOrderSharedState, press: Event): boolean => {
  const state = shared.unreleasedPresses.get(press);
  return Boolean(
    state && (!state.dragOrMenu || state.dragOrMenu.defaultPrevented)
  );
};

export const isHeldPress = (press: Event, buttons: number): boolean => {
  const shared = getTapOrderState();
  return shared ? isHeldIn(shared, press) : (buttons & 1) !== 0;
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
    if (!holder[TAP_ORDER_SYMBOL]) {
      holder[TAP_ORDER_SYMBOL] = {
        latePresses: new WeakSet<Event>(),
        strayClicks: new WeakSet<Event>(),
        unreleasedPresses: new WeakMap(),
      };
    }
    const shared: TapOrderSharedState = holder[TAP_ORDER_SYMBOL];
    let held: Event | null = null;
    let last: { at: number; paired: boolean } | null = null;
    const release = () => {
      if (held) shared.unreleasedPresses.delete(held);
      held = null;
    };
    const noteDrag: EventListener = (ev) => {
      if (held && isHeldIn(shared, held)) {
        shared.unreleasedPresses.set(held, { dragOrMenu: ev });
      }
    };
    const ac = new AbortController();
    const cap = { capture: true, passive: true, signal: ac.signal };
    const on = (t: string, fn: EventListener, opts = cap) =>
      view.addEventListener(t, fn, opts);
    on('click', (ev) => {
      const m = ev as MouseEvent;
      if (!m.detail) return;
      if (m.isTrusted) release();
      if (last && !last.paired && m.timeStamp === last.at) {
        shared.strayClicks.add(m);
      }
    });
    on('contextmenu', noteDrag);
    on('dragstart', noteDrag);
    on('mousedown', (ev) => {
      if ((ev as MouseEvent).button !== 0) return;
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
    });
    on('mouseup', (ev) => {
      if ((ev as MouseEvent).button !== 0) return;
      last = {
        at: ev.timeStamp,
        paired: Boolean(held && isHeldIn(shared, held)),
      };
      release();
    });
    on('blur', release, { signal: ac.signal } as any);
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
  holder[TAP_ORDER_MOUNT_SYMBOL] = mountTapOrder;
}
