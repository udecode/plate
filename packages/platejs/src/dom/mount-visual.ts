import * as C from '../core';
import * as RS from '../core/render-spec';
import { docsWithForeignAttr } from './create-dom';
import * as DT from './dom-tree';
import type { DragRuntimeHandle } from './drag-registry';
import { classifyEditableTarget } from './editing-host';
import { comparePoints } from './input-helpers';
import type { InputControllerHandle } from './input/engine';
import { ensureSelectionVisible } from './mount-scroll';
import * as T from './types';

export interface MountCtx {
  autoForeign?: Map<HTMLElement, () => void>;
  readonly blockAt: (index: number) => C.Descendant | null;
  destroyed: boolean;
  dragHandle?: DragRuntimeHandle;
  readonly editable: HTMLElement;
  readonly editor: C.Editor;
  readonly foreignSurfaces: T.ForeignSurfaceRegistry;
  readonly getKids: () => readonly C.Descendant[];
  readonly getScrollTarget: () => HTMLElement | null;
  readonly host: HTMLElement;
  inputController: InputControllerHandle;
  liveViewport: T.MountOptions['viewport'];
  mountReadOnly: boolean | undefined;
  readonly options: T.MountOptions;
  readonly parentEditor: C.Editor | undefined;
  pendingRefresh: number[] | true | null;
  reconciling: boolean;
  refresh: (opts?: {
    readonly blockIndices?: readonly number[];
    readonly filter?: (index: number, block: C.Descendant) => boolean;
    readonly remount?: boolean;
  }) => void;
  repairTextHosts?: (() => void) | null;
  readonly resolveDomPoint: (
    point: C.Point,
    preferAfter?: boolean
  ) => readonly [Node, number] | null;
  readonly resolveKey: (node: C.Descendant) => C.NodeKey;
  ro: boolean;
  readonly root: string | undefined;
  readonly selfFocused: () => boolean;
  slotView: T.MountedBlockSlotView;
  syncAfterDom: (
    forceRo?: boolean,
    withDeco?: boolean,
    init?: boolean,
    dirty?: Iterable<number> | readonly C.ChunkDiffSpan[] | null
  ) => void;
  syncedDocVersion: number;
  syncWidgets: () => void;
  readonly textSel: () => C.TextSelection | null;
}

export function createMountVisualPatcher(
  editable: HTMLElement,
  adopt: boolean
) {
  let appliedAttrs: Set<string> | undefined;
  const setEdAttr = (k: string, v: string | null) =>
    DT.syncAttr(editable, k, v);

  return (
    p: Pick<
      T.MountOptions,
      'attributes' | 'className' | 'placeholder' | 'spellCheck'
    >,
    init: boolean
  ) => {
    if (adopt) {
      if (init) editable.className = DT.withEditorClass(editable.className);
    } else if (init || 'className' in p) {
      editable.className = DT.withEditorClass(p.className);
    }
    if ('placeholder' in p && (!init || p.placeholder)) {
      setEdAttr('data-placeholder', p.placeholder || null);
    }
    if ('spellCheck' in p && (!init || p.spellCheck !== undefined)) {
      setEdAttr(
        'spellcheck',
        p.spellCheck === undefined
          ? null
          : String((editable.spellcheck = p.spellCheck))
      );
    }
    if (!init && !('attributes' in p)) return;
    const attrs = p.attributes;
    for (const k of appliedAttrs ?? []) {
      if (attrs?.[k] !== undefined) continue;
      setEdAttr(
        k,
        k === 'role'
          ? 'textbox'
          : k === 'aria-multiline' && !(attrs && k in attrs)
            ? 'true'
            : null
      );
      appliedAttrs?.delete(k);
    }
    for (const [k, v] of Object.entries(attrs ?? {})) {
      if (!RS.SAFE_ATTR_NAME_RE.test(k) || RS.isUnsafeReactAttr(k)) continue;
      const val =
        v == null
          ? null
          : k.toLowerCase() === 'style'
            ? RS.sanitizeStyleString(v) || null
            : RS.sanitizeUrlAttrValue(k, v);
      setEdAttr(k, val);
      if (val === null) appliedAttrs?.delete(k);
      else (appliedAttrs ??= new Set()).add(k);
    }
  };
}

export function syncAutoForeignSurfaces(
  m: MountCtx,
  hasActiveSpec: boolean,
  init: boolean
): void {
  const { editable, foreignSurfaces } = m;
  const doc = editable.ownerDocument;
  const adopted = Boolean(m.options.adoptDom);
  let tracked = m.autoForeign;
  if (tracked) {
    for (const [el, dispose] of tracked) {
      if (!el.isConnected || !editable.contains(el)) {
        dispose();
        tracked.delete(el);
      }
    }
  }
  if (
    (docsWithForeignAttr.has(doc) || (init && adopted) || tracked?.size) &&
    hasActiveSpec
  ) {
    for (const el of editable.querySelectorAll<HTMLElement>(
      `[${DT.ATTR_FOREIGN}]`
    )) {
      if (foreignSurfaces.contains(el)?.element === el) continue;
      const k = DT.getAttr(el, DT.ATTR_FOREIGN);
      (tracked ??= new Map()).set(
        el,
        foreignSurfaces.register({
          element: el,
          kind:
            k === 'external-text' || k === 'nested-editor'
              ? k
              : 'foreign-widget',
        })
      );
    }
  }
  m.autoForeign = tracked;
}

export function createMountRefresh(m: MountCtx) {
  const { blockAt, editor, getKids, resolveKey, root, slotView } = m;
  const isVirt = Boolean(slotView.isVirtualized);
  const { getBlockElement, getMountedCount, patchBlock } = slotView;
  type RefreshOpts = Parameters<MountCtx['refresh']>[0];
  let queued: RefreshOpts[] | null = null;
  const defer = (rawIdx?: readonly number[], all?: boolean) => {
    m.pendingRefresh =
      all || !rawIdx || m.pendingRefresh === true
        ? true
        : [...(m.pendingRefresh ?? []), ...rawIdx];
  };

  const runRefresh = (opts?: RefreshOpts) => {
    m.inputController.observer.ignore(() => {
      const remount = () => {
        slotView.mountAll(getKids(), resolveKey, C.chunksGet(editor, root));
        m.syncedDocVersion = editor.state.docVersion;
        m.pendingRefresh = null;
      };
      if (opts?.remount) {
        remount();
        m.syncAfterDom();
        m.repairTextHosts?.();
        m.inputController.syncView(m.selfFocused());
        return;
      }
      const { blockIndices: rawIdx, filter: pred } = opts ?? {};
      if (rawIdx && !rawIdx.length) return;
      if (!pred && m.syncedDocVersion !== editor.state.docVersion) {
        defer(rawIdx);
        return;
      }
      const idxSet = rawIdx ? new Set(rawIdx) : null;
      let patched = false;
      const children = idxSet ? null : getKids();
      const mismatch =
        !isVirt && getMountedCount() !== C.blockCount(editor, root);
      if (!mismatch) {
        for (const i of idxSet ??
          (isVirt ? slotView.getMountedBlockIndices?.() : undefined) ??
          children?.keys() ??
          []) {
          const b = idxSet ? blockAt(i) : children?.[i];
          if (b && (!idxSet || getBlockElement(i)) && (!pred || pred(i, b))) {
            if (slotView.isPinned?.(i, 'composition')) {
              m.inputController.deferComp(i);
            } else {
              patchBlock(i, b, T.SLOT_DIRTY_ALL, resolveKey);
              patched = true;
            }
          }
        }
      }
      if (pred) return;
      if (mismatch) {
        if (m.inputController.isComposing()) {
          const s = m.textSel();
          if (s) m.inputController.deferComp(s.anchor.path[0] ?? 0);
          return;
        }
        remount();
        patched = true;
      }
      if (!patched) return;
      m.syncWidgets();
      m.syncAfterDom(m.ro, true, false, idxSet);
      if (!m.inputController.isComposing()) {
        m.repairTextHosts?.();
        const s = m.textSel();
        m.inputController.syncSelectionToDOM(
          undefined,
          m.selfFocused() && s && comparePoints(s.anchor, s.focus) !== 0
            ? 'repaint'
            : false
        );
      }
    });
  };

  return (opts?: RefreshOpts) => {
    if (m.destroyed) return;
    if (m.reconciling) {
      if (queued) queued.push(opts);
      else if (!opts?.blockIndices || opts.blockIndices.length) {
        defer(opts?.blockIndices, opts?.remount);
      }
      return;
    }
    const q: RefreshOpts[] = [];
    queued = q;
    m.reconciling = true;
    try {
      runRefresh(opts);
      while (!m.destroyed && q.length) runRefresh(q.shift());
    } finally {
      queued = null;
      m.reconciling = false;
    }
  };
}

export function createMountRevealScheduler(m: MountCtx) {
  let revealRaf: number | null = null;
  let revealMicroQueued = false;
  return {
    destroy: () => {
      revealMicroQueued = false;
      if (revealRaf !== null) {
        m.editable.ownerDocument.defaultView?.cancelAnimationFrame?.(revealRaf);
        revealRaf = null;
      }
    },
    schedule: () => {
      if (m.destroyed || revealRaf !== null || revealMicroQueued) return;
      const run = () => {
        revealRaf = null;
        revealMicroQueued = false;
        if (
          !m.destroyed &&
          m.selfFocused() &&
          !m.inputController.isComposing()
        ) {
          ensureSelectionVisible(m.editable, m.options.scrollContainer);
        }
      };
      const win = m.editable.ownerDocument.defaultView;
      if (typeof win?.requestAnimationFrame === 'function') {
        revealRaf = win.requestAnimationFrame(run);
      } else {
        revealMicroQueued = true;
        queueMicrotask(run);
      }
    },
  };
}

export function attachMountFocusListeners(
  m: MountCtx,
  onBeforeFocus: () => void,
  onFocusIn: () => void
) {
  const isTargetWithinEditable = (target: EventTarget | null) =>
    classifyEditableTarget(m.editable, target, m.foreignSurfaces) ===
    'editable';
  const setFocusState = (focused: boolean) => {
    C.setEditorViewState(m.editor, { focused });
    if (m.destroyed || !C.facet(m.editor, C.injectFacet).length) return;
    const s = m.textSel();
    const p = s && !comparePoints(s.anchor, s.focus) ? s.anchor.path : null;
    m.refresh({
      filter: (i, b) => {
        const el = m.slotView.getBlockElement(i);
        const n = (
          p?.[0] === i ? C.nodeGet(m.editor, p.slice(0, -1), m.root) : b
        ) as {
          readonly children?: ReadonlyArray<{ readonly text?: string }>;
        } | null;
        return Boolean(
          el &&
          !DT.hasAttr(el, DT.ATTR_WIDGET_KEY) &&
          (DT.hasAttr(el, 'placeholder') ||
            el.querySelector('[placeholder]') ||
            (n?.children?.length === 1 && n.children[0].text === ''))
        );
      },
    });
  };
  const onFocus = (ev: Event) => {
    if (!isTargetWithinEditable(ev.target)) return;
    onBeforeFocus();
    setFocusState(true);
    onFocusIn();
  };
  const onBlur = (ev: Event) => {
    if (!isTargetWithinEditable((ev as FocusEvent).relatedTarget)) {
      setFocusState(false);
    }
  };
  m.editable.addEventListener('focusin', onFocus);
  m.editable.addEventListener('focusout', onBlur);
  return {
    detach: () => {
      m.editable.removeEventListener('focusin', onFocus);
      m.editable.removeEventListener('focusout', onBlur);
    },
    isTargetWithinEditable,
  };
}
