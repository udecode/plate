import type { Commit, Editor } from '../core';
import { getOrInit } from '../core/plugin-utils';
import { normalizeRoot } from '../core/step-validate';
import { elOf, isIdleEl } from './dom-tree';
import { isInsideNonEditableDescendant } from './editing-host';
import {
  type DispatcherTarget,
  getDocumentHostDispatcher,
  listen,
} from './host/dispatcher';
import { mapCompositionCommit, syncCompositionPin } from './ime-runtime';
import { isInsideNestedEditorRoot } from './input-helpers';
import { historyKey, watchKeyboard } from './input/android';
import * as H from './input/host-accessors';
import { finishComp, startComp } from './input/host-delete-comp';
import { getCtx } from './input/host-edit-ops';
import { onBeforeInput, onInput } from './input/host-input-events';
import { onKeyDown, onKeyUp } from './input/host-key-events';
import * as PC from './input/host-pointer-clipboard';
import * as HS from './input/host-selection';
import type { DOMObserver } from './observer';
import { getActiveElement } from './platform';
import * as SW from './selection-writes';
import { bindEditorStages, type Listener } from './stages';
import type * as T from './types';

export type {
  ControllerOptions,
  InputControllerHandle,
} from './input/host-accessors';

const toggleMap = (h: InputHost, map: Record<string, H.EvFn>, on: boolean) => {
  for (const key of Object.keys(map)) listen(h.e, key, h, on);
};

const WAKE_MAP: Record<string, H.EvFn> = {
  beforeinput: onBeforeInput,
  click: PC.onClick,
  compositionend: finishComp,
  compositionstart: startComp,
  copy: PC.onCopyCut,
  cut: PC.onCopyCut,
  dragover: PC.onDragOver,
  dragstart: PC.onDragStart,
  drop: PC.onDrop,
  focus: PC.onFocus,
  input: onInput,
  keydown: onKeyDown,
  mousedown: PC.onMouseDown,
  paste: PC.onPaste,
  pointerdown: PC.onPointerDown,
};

const ACTIVE_MAP: Record<string, H.EvFn> = {
  blur: PC.onBlur,
  compositionupdate: (h, ev) => {
    if (h.cj) HS.noteRejected(h);
    else h.cb = (ev as CompositionEvent).data;
  },
  dragend: (h) => {
    h.dr = undefined;
  },
  keyup: onKeyUp,
};

const syncStages = (h: InputHost): void => {
  const s1 = h.o.stages;
  if (s1?.length || H.feats(h).stages.length) {
    if (!h.sb) {
      if (h.z & 64) {
        toggleMap(h, WAKE_MAP, false);
        if (h.z & 2) toggleMap(h, ACTIVE_MAP, false);
        h.z &= ~64;
      }
      const run: EventListener = (ev) => {
        h.dispatch(ev);
      };
      h.sb = bindEditorStages(
        h.u,
        h.e,
        () =>
          [...Object.keys(WAKE_MAP), ...Object.keys(ACTIVE_MAP)].map(
            (ev): Listener => [h.e, ev, run]
          ),
        h.s,
        s1 ?? []
      );
    } else h.sb.update(s1 ?? []);
    return;
  }
  if (h.sb) {
    h.sb.destroy();
    h.sb = undefined;
  }
  if (!(h.z & 64) && !(h.z & 1)) {
    toggleMap(h, WAKE_MAP, true);
    if (h.z & 2) toggleMap(h, ACTIVE_MAP, true);
    h.z |= 64;
  }
};

const unmountTransfer = (h: InputHost) => {
  for (const off of h.to ?? []) off();
  h.to = undefined;
  h.te = undefined;
  h.tr?.destroy();
  h.tr = undefined;
};

const wakeFor = (h: InputHost, ev: Event) => {
  if (!(h.z & 2)) {
    const isDown = ev.type === 'pointerdown';
    if (h.wake(isDown) && isDown) PC.onWinPtr(h, ev, true);
  }
};

const runCap = (h: InputHost, ev: Event) => {
  if (h.z & 1) return;
  wakeFor(h, ev);
  for (const fn of h.te?.get(`+${ev.type}`) ?? []) fn(ev);
};

const mountTransfer = (h: InputHost) => {
  unmountTransfer(h);
  const cb = H.feats(h).mountClipboard;
  if (!cb) return;
  const tr = cb(getCtx(h));
  h.tr = tr;
  const offs: Array<() => void> = [];
  for (const [target, event, fn, cap] of tr.listeners) {
    if (target === h.e) {
      getOrInit((h.te ??= new Map()), cap ? `+${event}` : event, () => []).push(
        fn
      );
      if (cap) {
        if (event !== 'pointerdown') {
          h.cap ??= { handleEvent: (ev) => runCap(h, ev) };
          const capL = h.cap;
          listen(h.e, event, capL, true, true);
          offs.push(() => listen(h.e, event, capL, false, true));
        }
      } else if (!(event in WAKE_MAP) && !(event in ACTIVE_MAP)) {
        listen(h.e, event, h, true);
        offs.push(() => listen(h.e, event, h, false));
      }
    } else if (target === h.d && !cap) offs.push(h.w.on(event, fn));
    else {
      listen(target, event, fn, true, Boolean(cap));
      offs.push(() => listen(target, event, fn, false, Boolean(cap)));
    }
  }
  if (offs.length) h.to = offs;
};

const syncPtrCap = (h: InputHost) => {
  const need = Boolean(H.feats(h).mountPointer);
  if (need === Boolean(h.z & 32)) return;
  const cap = need ? (h.cap ??= { handleEvent: (ev) => runCap(h, ev) }) : h.cap;
  if (cap) listen(h.e, 'pointerdown', cap, need, true);
  h.z = need ? h.z | 32 : h.z & ~32;
};

/** Compact class-based input host with shared prototype methods and lazy first-event wake. */
export class InputHost
  extends H.Host
  implements DispatcherTarget, H.InputControllerHandle, EventListenerObject
{
  constructor(
    editable: HTMLElement,
    editor: Editor,
    slotView: T.MountedBlockSlotView,
    foreignSurfaces: T.ForeignSurfaceRegistry,
    options: H.ControllerOptions
  ) {
    super();
    const doc = editable.ownerDocument;
    this.e = editable;
    this.u = editor;
    this.v = slotView;
    this.s = foreignSurfaces;
    this.d = doc;
    this.r = normalizeRoot(options.root ?? editor?.state.root);
    this.o = options;
    this.ro = options.readOnly === true;
    this.z = H.uaFlags(doc);
    this.isComposing = () => Boolean(this.ls?.active);
    this.deferComp = (i) => {
      if (this.ls?.active) (this.cf ??= new Set()).add(i);
    };
    this.syncSelectionToDOM = (_t, f, o) => HS.syncSel(this, f, o);
    if (options.peerViews) {
      this.p = options.peerViews.createController({
        editable,
        editor,
        isExternalPointerPressed: () => H.ptrPressed(this),
        readSelection: () => H.readSelection(this),
        selection: () => H.selOf(this),
        sync: this.syncSelectionToDOM,
      });
    }
    this.w = getDocumentHostDispatcher(doc);
    this.w.add(this, Boolean(this.p));
    syncStages(this);
    syncPtrCap(this);
    const sel = editor.state.selection;
    if (sel?.kind === 'node' || sel?.kind === 'grid') this.wake();
  }

  get editable(): HTMLElement {
    return this.e;
  }
  _ptr(ev: Event, hit: boolean): void {
    PC.onWinPtr(this, ev, hit);
  }
  isReadOnly(): boolean {
    return this.ro;
  }
  focus(): void {
    this.e.focus();
  }

  wake(asPtr?: boolean): boolean {
    if (this.z & 3) return false;
    this.z |= 2;
    if (this.z & 64) toggleMap(this, ACTIVE_MAP, true);
    if (!this.kb) this.kb = watchKeyboard(this.e, this.o.scrollContainer);
    const firstWin = this.w.wp(asPtr ? this : undefined);
    mountTransfer(this);
    return firstWin;
  }

  dispatch(ev: Event): boolean {
    if (this.z & 1) return false;
    wakeFor(this, ev);
    const trFns = this.te?.get(ev.type);
    if (trFns) {
      for (const fn of trFns) fn(ev);
      return true;
    }
    const fn = WAKE_MAP[ev.type] ?? ACTIVE_MAP[ev.type];
    if (!fn) return false;
    fn(this, ev);
    return true;
  }

  handleEvent(ev: Event): boolean {
    if (this.z & 1) return false;
    const { type } = ev;
    if (ev.target !== this.e) {
      if (isInsideNestedEditorRoot(this.e, ev.target)) return false;
      const isKey = type === 'keydown';
      if (isKey || type.startsWith('composition')) {
        const el = elOf(ev.target);
        const foreign = this.s.contains(ev.target);
        const source =
          el === this.d.activeElement ? getActiveElement(this.d) : el;
        if (
          (foreign && foreign.kind !== 'foreign-widget') ||
          source?.closest('input,textarea,select') ||
          ((foreign ||
            source?.closest('button') ||
            (isKey && el && isInsideNonEditableDescendant(this.e, el))) &&
            (!isKey ||
              historyKey(ev as KeyboardEvent) === undefined ||
              (source as HTMLElement | null)?.isContentEditable))
        ) {
          return false;
        }
      }
    }
    return this.dispatch(ev);
  }

  destroy(): void {
    if (this.z & 1) return;
    this.z |= 1;
    if (this.sb) {
      this.sb.destroy();
      this.sb = undefined;
    }
    if (this.z & 64) {
      toggleMap(this, WAKE_MAP, false);
      if (this.z & 2) toggleMap(this, ACTIVE_MAP, false);
      this.z &= ~64;
    }
    if (this.z & 2) {
      PC.clearPtrOp(this);
      unmountTransfer(this);
      HS.resetAll(this);
    }
    this.kb?.destroy();
    this.kb = undefined;
    this.ob?.disconnect();
    if (this.z & 32 && this.cap) {
      listen(this.e, 'pointerdown', this.cap, false, true);
      this.z &= ~32;
    }
    this.w.del(this);
    this.p?.destroy();
    SW.forgetDOMSelectionRecordWithin(SW.getTreeForEditable(this.e), this.e);
  }

  _doc(ev: Event): void {
    if (ev.type === 'keydown') {
      this.pf = 0;
      if (
        this.ro &&
        (ev.target === this.d || isIdleEl(ev.target, this.d)) &&
        H.readSelection(this)
      ) {
        this.wake();
        onKeyDown(this, ev);
      }
    } else HS.importSel(this, ev);
  }

  get observer(): DOMObserver {
    return H.getObs(this);
  }

  beforeCommit(): T.DOMSyncTrack {
    this.ni = null;
    this.nd = undefined;
    if (!this.cm) this.wn = null;
    this.p?.beforeCommit();
    return { node: this.an ?? null, structural: false, written: false };
  }

  afterCommit(
    commit: Commit,
    track: T.DOMSyncTrack,
    structureChanged: boolean,
    isLocal: boolean,
    focusedNow: boolean
  ): boolean {
    if (commit.kitChanged) {
      syncStages(this);
      syncPtrCap(this);
      if (this.z & 2) mountTransfer(this);
    }
    if (this.ls?.active) {
      this.cp = mapCompositionCommit(
        this.ls,
        this.cp ?? null,
        commit,
        this.r,
        (a, f) => H.rng(this, a, f)
      );
      const target = this.ls.blockIndex;
      this.cf?.delete(target);
      const stale = this.cf?.size ? [...this.cf] : null;
      this.cf?.clear();
      if (target < 0 || !this.v.isPinned?.(target, 'composition') || stale) {
        syncCompositionPin(this.v, target);
      }
      if (stale) for (const i of stale) H.repair(this, i);
    }
    const origin = commit.meta.origin ?? '';
    if (origin !== 'dom:selection' && this.z & 2) {
      H.pinEdge(this, H.selOf(this));
    }
    const baseShouldSync =
      (commit.selectionChanged || structureChanged) &&
      origin !== 'dom:selection' &&
      origin !== 'footnote:focus-definition' &&
      (isLocal || structureChanged || !SW.isVirtualHideSuppressed(this.e));
    const nativeNoSync =
      Boolean(this.cm) &&
      !commit.sessionSwapped &&
      !commit.kitChanged &&
      commit.docChanged &&
      commit.steps.length > 0 &&
      commit.steps.every(
        (s) => s.kind === 'spliceText' || s.kind === 'setSelection'
      ) &&
      !track.written &&
      !track.structural;
    if (this.p) {
      this.ds = true;
      return this.p.afterCommit(
        commit,
        track,
        structureChanged,
        baseShouldSync,
        nativeNoSync,
        focusedNow
      );
    }
    if (!baseShouldSync) return false;
    this.ds = true;
    if (!nativeNoSync) HS.syncSel(this, false);
    return true;
  }

  onFocusIn(): void {
    const woke = !(this.z & 2);
    this.wake();
    if (woke) {
      const fns = this.te?.get('focusin');
      if (fns) {
        const ev = new (this.d.defaultView?.Event ?? Event)('focusin');
        for (const fn of fns) fn(ev);
      }
    }
    H.scrollVv(this);
    if (!H.ptrPressed(this) && this.p?.claim(false)) HS.syncSel(this, true);
  }

  onSessionSwapped(): void {
    HS.resetAll(this);
    this.tr?.onSessionSwapped();
  }

  syncView(focusedNow: boolean): boolean {
    return this.p ? this.p.sync(focusedNow) : (HS.syncSel(this), true);
  }

  updateHandlers(patch: Partial<T.MountOptions>): void {
    this.o = { ...this.o, ...patch };
    if ('stages' in patch) syncStages(this);
  }

  updateReadOnly(next: boolean): void {
    this.ro = next;
    if (next) {
      this.rc?.();
      this.rc = undefined;
      HS.resetAll(this);
    }
  }
}
