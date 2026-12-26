import * as C from '../../core';
import * as SW from '../selection-writes';

type TreeSel = SW.DOMSelectionPoints | 'no-ranges' | 'no-selection';
export type ViewSelectionImportDecision =
  | Readonly<{ commit: () => void; selection?: C.Selection; verdict: 'claim' }>
  | Readonly<{ commit: () => void; verdict: 'sync' }>
  | Readonly<{ verdict: 'kept' | 'veto' }>;
type Gesture = {
  expClose: boolean;
  input: 'key' | 'press';
  r: number;
  rel: boolean;
  set: boolean;
  start: TreeSel;
};
type Obs = {
  pts: TreeSel | 'unread';
  r: number;
  t: readonly [string | null, string | null] | null;
};

const RELS =
  'dragend keyup mouseup pointercancel pointerup touchcancel touchend visibilitychange'.split(
    ' '
  );
const LONE: ViewSelectionImportDecision = { commit: () => {}, verdict: 'sync' };
const txt = (n: Node) => (n.nodeType === 3 ? (n as CharacterData).data : null);
const isPts = (v: TreeSel | 'unread'): v is SW.DOMSelectionPoints =>
  typeof v === 'object';
const eq = (a: TreeSel | 'unread', b: TreeSel | 'unread') =>
  isPts(a) && isPts(b) ? SW.sameDOMSelectionPoints(a, b) : a === b;
const eqRec = (s: TreeSel, r: ReturnType<typeof SW.readDOMSelectionRecord>) =>
  Boolean(
    r &&
    (isPts(s)
      ? r.points !== null && SW.sameDOMSelectionPoints(s, r.points)
      : s === 'no-ranges' && r.points === null)
  );
const mkObs = (pts: TreeSel, r: number): Obs => ({
  pts,
  r,
  t: isPts(pts) ? [txt(pts.anchor[0]), txt(pts.focus[0])] : null,
});

/** Echo-cached peer-view selection coordinator. */
export class ViewSelectionClaims {
  private readonly ed: C.Editor;
  private readonly el: HTMLElement;
  private readonly exp: () => void;
  private ac: AbortController | null = null;
  private cancel: (() => void) | null = null;
  private dead = false;
  private down = false;
  private g: Gesture | null = null;
  private obs: Obs | null = null;
  private ov: { r: number; s: C.Selection } | null = null;

  constructor(ed: C.Editor, el: HTMLElement, exp: () => void) {
    this.ed = ed;
    this.el = el;
    this.exp = exp;
  }

  destroy() {
    this.dead = true;
    this.detach();
    SW.forgetDOMSelectionRecordWithin(SW.getTreeForEditable(this.el), this.el);
  }

  ensureAttached() {
    if (this.dead) return;
    if (!C.hasPeerViews(this.ed)) {
      if (this.ac) this.detach();
      return;
    }
    if (this.ac) return;
    this.ac = new AbortController();
    const d = this.el.ownerDocument;
    const opts = { capture: true, signal: this.ac.signal };
    for (const t of RELS) d.addEventListener(t, this.onRel, opts);
    d.defaultView?.addEventListener('blur', this.onRel, opts);
  }

  isPointerPressed = () =>
    this.down || (this.g?.input === 'press' && !this.g.rel);
  openKeyGesture = () => {
    if (this.ready()) this.open('key');
  };
  onPointerDown = () => {
    if (!this.ready()) return;
    this.down = true;
    this.open('press');
  };
  onMouseDown = () => {
    if (!this.ready()) return;
    if (!this.down) {
      this.open('press');
      return;
    }
    this.down = false;
    if (this.g?.input !== 'press' || !C.holdsViewCaret(this.ed)) return;
    const r = C.getViewPlacementGeneration(this.ed);
    if (this.obs?.pts === 'unread' && this.obs.r === this.g.r) this.obs.r = r;
    this.g.r = r;
  };
  onOwnCaretPreserved = () => {
    if (!C.hasPeerViews(this.ed)) return;
    const r = C.getViewPlacementGeneration(this.ed);
    this.ov = null;
    if (this.g) {
      this.g.r = r;
      this.g.expClose = false;
    }
    if (this.obs?.pts === 'unread') this.obs.r = r;
  };
  observeSelection = () => {
    if (!this.ready()) return;
    const s = this.read();
    if (eqRec(s, SW.readDOMSelectionRecord(SW.getTreeForEditable(this.el)))) {
      return;
    }
    if (!this.obs || !eq(s, this.obs.pts)) {
      this.obs = mkObs(s, this.g?.r ?? C.getViewPlacementGeneration(this.ed));
    }
  };

  captureUnclaimedPress(
    resolve: (p: SW.DOMSelectionPoints) => C.Selection | null
  ) {
    const { ed, el, g, obs } = this;
    if (this.dead || !C.hasPeerViews(ed) || C.holdsViewCaret(ed)) return false;
    if (g?.input !== 'press' || g.rel || C.wasViewPlacedSince(ed, g.r)) {
      return false;
    }
    const live = this.read();
    const c = isPts(live) ? live : obs && isPts(obs.pts) ? obs.pts : null;
    const s = c && el.contains(c.anchor[0]) ? resolve(c) : null;
    if (!s) return false;
    this.ov = { r: g.r, s };
    return true;
  }

  decide(
    resolve: (p: SW.DOMSelectionPoints) => C.Selection | null
  ): ViewSelectionImportDecision {
    const { ed, el } = this;
    if (!this.ready()) return LONE;
    const shown = this.read();
    const rec = SW.readDOMSelectionRecord(SW.getTreeForEditable(el));
    const isRec = eqRec(shown, rec);
    if (!isRec && (!this.obs || this.obs.pts === 'unread')) {
      this.obs = mkObs(shown, this.g?.r ?? C.getViewPlacementGeneration(ed));
    }
    const cur = this.obs;
    const holder = C.holdsViewCaret(ed);
    const drop = (verdict: 'kept' | 'veto', rej = false) => {
      if (this.g && !rej && verdict === 'veto') this.g.expClose = true;
      this.consume(shown);
      return { verdict } as const;
    };
    const keep = (s: C.Selection, r: number) => {
      C.keepViewBookmark(ed, s, r);
      return drop('kept');
    };
    const done = (verdict: 'claim' | 'sync', selection?: C.Selection) => {
      const commit = () => this.commit(selection ? this.read() : shown);
      if (selection) return { commit, selection, verdict: 'claim' as const };
      return { commit, verdict };
    };
    if (isRec && !(holder && rec?.source === 'write')) {
      const { ov } = this;
      if (!holder && rec?.source === 'write' && ov) {
        this.ov = null;
        return C.wasViewPlacedSince(ed, ov.r)
          ? keep(ov.s, ov.r)
          : done('claim', ov.s);
      }
      return drop('veto', rec?.source === 'judged');
    }
    if (holder) {
      return cur && C.wasViewPlacedSince(ed, cur.r)
        ? drop('veto')
        : done('sync');
    }
    if (!cur || !isPts(shown) || !el.contains(shown.anchor[0])) {
      return { verdict: 'veto' };
    }
    const same = eq(shown, cur.pts);
    const placed = C.wasViewPlacedSince(ed, cur.r);
    if (same && !placed) return done('claim');
    if (placed) {
      const tgt = same ? shown : cur.pts;
      if (isPts(tgt)) {
        const ok =
          !cur.t ||
          (txt(tgt.anchor[0]) === cur.t[0] && txt(tgt.focus[0]) === cur.t[1]);
        const s = ok ? resolve(tgt) : null;
        if (s) return keep(s, cur.r);
      }
    }
    return drop('veto');
  }

  private ready() {
    if (!C.hasPeerViews(this.ed)) return false;
    this.ensureAttached();
    return true;
  }
  private read(): TreeSel {
    const s = SW.getSelectionForEditable(this.el);
    return s ? (SW.readDOMSelectionPoints(s) ?? 'no-ranges') : 'no-selection';
  }
  private consume(shown: TreeSel) {
    this.obs = null;
    if (isPts(shown) && this.el.contains(shown.anchor[0])) {
      SW.recordDOMSelection(SW.getTreeForEditable(this.el), shown, 'judged');
    }
    const { g } = this;
    if (!g?.set) return;
    this.g = null;
    this.ov = null;
    if (g.expClose) this.exp();
  }
  private commit(shown: TreeSel) {
    if (this.g) {
      this.g.r = C.getViewPlacementGeneration(this.ed);
      this.g.expClose = false;
    }
    this.consume(shown);
  }
  private open(input: 'key' | 'press') {
    const r = C.getViewPlacementGeneration(this.ed);
    this.cancel?.();
    this.cancel = null;
    this.ov = null;
    this.g = {
      expClose: false,
      input,
      r,
      rel: false,
      set: false,
      start: this.read(),
    };
    SW.forgetDOMSelectionRecord(SW.getTreeForEditable(this.el));
    this.obs = { pts: 'unread', r, t: null };
  }
  private readonly onRel = (ev: Event) => {
    const { g } = this;
    if (!g || g.rel) return;
    const t = ev.type;
    if (t === 'blur' && ev.target !== ev.currentTarget) return;
    if (t === 'keyup' && g.input !== 'key') return;
    if (t === 'visibilitychange') {
      if (this.el.ownerDocument.visibilityState !== 'hidden') return;
    } else if (t !== 'blur' && t !== 'keyup' && g.input !== 'press') return;
    g.rel = true;
    this.down = false;
    const settle = () => {
      this.cancel = null;
      if (this.g !== g || this.dead) return;
      g.set = true;
      const shown = this.read();
      const unjudged =
        isPts(shown) &&
        this.el.contains(shown.anchor[0]) &&
        !eqRec(
          shown,
          SW.readDOMSelectionRecord(SW.getTreeForEditable(this.el))
        ) &&
        !eq(shown, g.start);
      if (
        (this.obs && (this.obs.pts !== 'unread' || !eq(shown, g.start))) ||
        unjudged
      ) {
        if (!this.obs && unjudged) this.obs = mkObs(shown, g.r);
        return;
      }
      this.g = null;
      this.ov = null;
      if (this.obs?.pts === 'unread') this.obs = null;
      if (g.expClose) this.exp();
    };
    const w = this.el.ownerDocument.defaultView;
    const raf = w?.requestAnimationFrame;
    const id = raf ? raf.call(w, settle) : setTimeout(settle, 0);
    this.cancel = () =>
      raf ? w.cancelAnimationFrame(id as number) : clearTimeout(id);
  };
  private detach() {
    this.ac?.abort();
    this.cancel?.();
    this.ac = null;
    this.cancel = null;
    this.down = false;
    this.g = null;
    this.obs = null;
    this.ov = null;
  }
}
