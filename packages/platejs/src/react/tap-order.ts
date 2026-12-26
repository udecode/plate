const TAP_SYM = Symbol.for('platejs.vnext.tapOrder');
const TAP_MOUNT_SYM = Symbol.for('platejs.vnext.tapOrderMount');
type State = {
  readonly late: WeakSet<Event>;
  readonly stray: WeakSet<Event>;
  readonly unreleased: WeakMap<Event, Event | null>;
};
const holder = globalThis as Record<symbol, any>;
const getState = (): State | undefined => holder[TAP_SYM];
const isHeldIn = (s: State, p: Event) => {
  const m = s.unreleased.get(p);
  return s.unreleased.has(p) && (!m || m.defaultPrevented);
};
export const isHeldPress = (press: Event, buttons: number): boolean => {
  const s = getState();
  return s ? isHeldIn(s, press) : (buttons & 1) !== 0;
};
export const isLatePress = (ev: Event): boolean =>
  Boolean(getState()?.late.has(ev));
export const isStrayClick = (ev: Event): boolean =>
  Boolean(getState()?.stray.has(ev));

const RECORDERS =
  /*#__PURE__*/
  new WeakMap<Window, { mounts: number; readonly stop: () => void }>();

function mountTapOrder(
  view: Window | null | undefined
): (() => void) | undefined {
  if (!view) return undefined;
  let rec = RECORDERS.get(view);
  if (!rec) {
    if (!holder[TAP_SYM]) {
      holder[TAP_SYM] = {
        late: new WeakSet(),
        stray: new WeakSet(),
        unreleased: new WeakMap(),
      };
    }
    const s: State = holder[TAP_SYM];
    let held: Event | null = null;
    let last: { at: number; paired: boolean } | null = null;
    const rel = () => {
      if (held) s.unreleased.delete(held);
      held = null;
    };
    const markDrag: EventListener = (ev) => {
      if (held && isHeldIn(s, held)) s.unreleased.set(held, ev);
    };
    const ac = new AbortController();
    const cap = { capture: true, passive: true, signal: ac.signal };
    const on = (t: string, fn: EventListener, opts = cap) =>
      view.addEventListener(t, fn, opts);
    on('click', (ev) => {
      const m = ev as MouseEvent;
      if (!m.detail) return;
      if (m.isTrusted) rel();
      if (last && !last.paired && m.timeStamp === last.at) s.stray.add(m);
    });
    on('contextmenu', markDrag);
    on('dragstart', markDrag);
    on('mousedown', (ev) => {
      if ((ev as MouseEvent).button !== 0) return;
      rel();
      if (
        last &&
        (ev.timeStamp < last.at || (!last.paired && ev.timeStamp === last.at))
      ) {
        last.paired = true;
        s.late.add(ev);
      } else {
        held = ev;
        s.unreleased.set(ev, null);
      }
    });
    on('mouseup', (ev) => {
      if ((ev as MouseEvent).button !== 0) return;
      last = { at: ev.timeStamp, paired: Boolean(held && isHeldIn(s, held)) };
      rel();
    });
    on('blur', rel, { signal: ac.signal } as any);
    RECORDERS.set(
      view,
      (rec = {
        mounts: 0,
        stop: () => {
          rel();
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

export const registerTapOrder = (): void => {
  holder[TAP_MOUNT_SYM] = mountTapOrder;
};
