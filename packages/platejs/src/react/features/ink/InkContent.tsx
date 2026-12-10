import * as React from 'react';

import { clearEditableDOMSelection } from '../../../dom/plite-dom.internal';
import { readShownPreview, subscribeEditorViewState } from '../../../facade';
import {
  BaseInkPlugin,
  type InkDigitizedMode,
  type InkTool,
} from '../../../features/ink/lib';
import {
  HistoryPlugin,
  isComposingKeyEvent,
  requestMeasure,
  useEditableRef,
  useEditor,
  useEditorSelector,
  useModelEditor,
  useViewStore,
  type WrapContentProps,
} from '../../core';
import { PlateDOMEditabilityFreezeContext } from '../../internal/plate-context';
import { registerInkLayerHost } from './inkAnchor.internal';
import { InkBrushCursor } from './InkBrushCursor.internal';
import { attachInkCapture } from './inkCapture.internal';
import { InkHoverCard } from './InkHoverCard.internal';
import {
  clearActiveInkView,
  consumeInkExitFocus,
  INK_FINGER_TOUCH_ACTION,
  INK_TOUCH_ACTION,
  isActiveInkView,
  markActiveInkView,
  requestInkExitFocus,
} from './inkInput.internal';
import { attachInkLaser } from './inkLaser.internal';
import { createInkSurface } from './inkPaint.internal';
import { attachInkPick } from './inkPick.internal';
import {
  createInkPlacer,
  type InkAudit,
  type InkPlaced,
  NOTHING_PLACED,
} from './inkPlacement.internal';
import { InkPlugin } from './InkPlugin';
import { attachInkPresence } from './inkPresence.internal';
import {
  createInkReplayController,
  registerInkReplayController,
} from './inkReplay.internal';
import { InkRuler } from './InkRuler.internal';
import { InkSelectionBox } from './InkSelectionBox.internal';
import { observeInkLayout } from './inkWatch.internal';

const ARRIVE_MS = 50;
const SETTLE_MS = 250;
const SLICE_MS = 3;

const INK_FREEZE_STYLES =
  '[data-ink-frozen="true"],[data-ink-frozen="true"] *{user-select:none!important;-webkit-user-select:none!important;-webkit-touch-callout:none!important;}@media print{[data-ink-layer][data-ink-print="hide"]{display:none!important;}}';

type SharedInkFreezeStyleEntry = {
  count: number;
  element: HTMLStyleElement;
};

const SHARED_INK_FREEZE_STYLES = new WeakMap<
  Document,
  SharedInkFreezeStyleEntry
>();

const retainSharedInkFreezeStyles = (doc: Document): (() => void) => {
  let entry = SHARED_INK_FREEZE_STYLES.get(doc);

  if (!entry) {
    const element = doc.createElement('style');

    element.setAttribute('data-ink-freeze-styles', '');
    element.textContent = INK_FREEZE_STYLES;
    (doc.head ?? doc.documentElement)?.append(element);
    entry = { count: 0, element };
    SHARED_INK_FREEZE_STYLES.set(doc, entry);
  }
  entry.count += 1;

  return () => {
    const active = SHARED_INK_FREEZE_STYLES.get(doc);

    if (!active) return;
    active.count -= 1;
    if (active.count <= 0) {
      active.element.remove();
      SHARED_INK_FREEZE_STYLES.delete(doc);
    }
  };
};

const isInkUndoKey = (event: KeyboardEvent): boolean =>
  typeof event.key === 'string' &&
  !event.altKey &&
  !event.shiftKey &&
  event.metaKey !== event.ctrlKey &&
  event.key.toLowerCase() === 'z';

const isInkRedoKey = (event: KeyboardEvent): boolean => {
  if (
    typeof event.key !== 'string' ||
    event.altKey ||
    event.metaKey === event.ctrlKey
  ) {
    return false;
  }
  const key = event.key.toLowerCase();

  if (key === 'z') return event.shiftKey;

  return event.ctrlKey && !event.shiftKey && key === 'y';
};

const TEXT_INPUT_TYPES = new Set([
  'email',
  'number',
  'password',
  'search',
  'tel',
  'text',
  'url',
]);

const isForeignEditableTarget = (
  target: EventTarget | null,
  editable: HTMLElement
): boolean => {
  if (!(target instanceof Element)) return false;
  if (target.localName === 'textarea' || target.localName === 'select') {
    return true;
  }
  if (target.localName === 'input') {
    const { type } = target as HTMLInputElement;

    return !type || TEXT_INPUT_TYPES.has(type);
  }
  if (editable.contains(target)) return false;

  const host = target.closest('[contenteditable]');

  if (!host) return false;
  const value = host.getAttribute('contenteditable');

  return value === '' || value === 'true' || value === 'plaintext-only';
};

const INK_HIGHLIGHTS_SVG_STYLE: React.CSSProperties = {
  height: '100%',
  left: 0,
  mixBlendMode:
    'var(--ink-highlight-blend, multiply)' as React.CSSProperties['mixBlendMode'],
  overflow: 'visible',
  pointerEvents: 'none',
  position: 'absolute',
  top: 0,
  width: '100%',
  zIndex: 49,
};

const INK_STROKES_SVG_STYLE: React.CSSProperties = {
  height: '100%',
  left: 0,
  overflow: 'visible',
  pointerEvents: 'none',
  position: 'absolute',
  top: 0,
  width: '100%',
  zIndex: 50,
};

const whenIdle = (run: () => void, timeoutMs?: number) => {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(
      run,
      // A timeout of 0 is no timeout.
      timeoutMs === undefined ? undefined : { timeout: Math.max(1, timeoutMs) }
    );

    return () => cancelIdleCallback(id);
  }

  const id = setTimeout(run, 0);

  return () => clearTimeout(id);
};

const afterDelay = (run: () => void, ms: number) => {
  const id = setTimeout(run, ms);

  return () => clearTimeout(id);
};

const firstElementAfter = (element: Element) => {
  for (let at: Element | null = element; at; at = at.parentElement) {
    if (at.nextElementSibling) return at.nextElementSibling;
  }

  return null;
};

/**
 * The ink plugin's `wrapContent` slot: the slot's content, then a layer with
 * the ink of its Editable, drawn over it and its margins. Each mark tracks its
 * words across edits and reflows across wraps by shape family, staying visible
 * on its block by default and clamping margin notes inside narrow viewports.
 * Deleting a marked block or emptying a marked text block removes its marks in
 * the same undo step. Pass the slot's props on, as in
 * `wrapContent: (props) => <InkContent {...props} />`, so the layer comes right
 * after the Editable and before every `afterEditable` slot.
 */
export function InkContent({
  children,
  className,
  style,
}: WrapContentProps & {
  className?: string;
  style?: React.CSSProperties;
}) {
  const view = useEditor();
  const tool = useViewStore(InkPlugin, (state) => state.tool);
  const hidden = useViewStore(InkPlugin, (state) => state.hidden);
  const digitizedMode = useViewStore(InkPlugin, (state) => state.digitizedMode);
  const fingerDraws = useViewStore(InkPlugin, (state) => state.fingerDraws);
  const picked = useViewStore(InkPlugin, (state) => state.picked);
  const printInk = useViewStore(InkPlugin, (state) => state.printInk);
  const readOnly = useEditorSelector(
    view,
    (current) =>
      current.read.view.isReadOnly() || readShownPreview(current) !== undefined,
    { dependsOn: ['readOnly', 'authored'] }
  );
  const activeTool = tool && !readOnly && !hidden ? tool : null;

  return (
    <>
      <PlateDOMEditabilityFreezeContext value={activeTool !== null}>
        {children}
      </PlateDOMEditabilityFreezeContext>
      <InkLayer
        activeTool={activeTool}
        className={className}
        digitizedMode={digitizedMode}
        fingerDraws={fingerDraws}
        hidden={hidden}
        picked={picked}
        printInk={printInk}
        readOnly={readOnly}
        style={style}
      />
    </>
  );
}

function InkLayer({
  activeTool,
  className,
  digitizedMode,
  fingerDraws,
  hidden,
  picked,
  printInk,
  readOnly,
  style,
}: {
  activeTool: InkTool | null;
  className?: string;
  digitizedMode: InkDigitizedMode;
  fingerDraws: boolean;
  hidden: boolean;
  picked: readonly string[];
  printInk: boolean;
  readOnly: boolean;
  style?: React.CSSProperties;
}) {
  const editableRef = useEditableRef();
  const view = useEditor();
  const editor = useModelEditor();
  const [layer, setLayerState] = React.useState<HTMLDivElement | null>(null);
  const mountedLayerRef = React.useRef<HTMLDivElement | null>(null);
  const setLayer = React.useCallback(
    (node: HTMLDivElement | null) => {
      const previous = mountedLayerRef.current;

      mountedLayerRef.current = node;
      if (node) {
        registerInkLayerHost(view, editor, {
          editable: editableRef.current,
          layer: node,
          view,
        });
      } else if (previous) {
        registerInkLayerHost(view, editor, null, previous);
      }
      setLayerState(node);
    },
    [editableRef, editor, view]
  );

  React.useLayoutEffect(() => {
    const { current } = mountedLayerRef;

    if (!current) return undefined;

    registerInkLayerHost(view, editor, {
      editable: editableRef.current,
      layer: current,
      view,
    });

    return () => {
      registerInkLayerHost(view, editor, null, current);
    };
  }, [editableRef, editor, layer, view]);
  const [highlightsGroup, setHighlightsGroup] =
    React.useState<SVGGElement | null>(null);
  const [strokesGroup, setStrokesGroup] = React.useState<SVGGElement | null>(
    null
  );
  const [remoteGroup, setRemoteGroup] = React.useState<SVGGElement | null>(
    null
  );
  const [laserGroup, setLaserGroup] = React.useState<SVGGElement | null>(null);
  const paintedRef = React.useRef<InkPlaced>(NOTHING_PLACED);
  const [selectionPainted, setSelectionPainted] = React.useState<
    InkPlaced['ink']
  >([]);
  const surface = React.useMemo(
    () =>
      highlightsGroup && strokesGroup
        ? createInkSurface(highlightsGroup, strokesGroup)
        : null,
    [highlightsGroup, strokesGroup]
  );
  const highlightPreview = React.useRef<SVGPathElement>(null);
  const preview = React.useRef<SVGPathElement>(null);
  const eraserRing = React.useRef<SVGCircleElement>(null);

  const wasDrawingRef = React.useRef(false);
  const pickerCancelRef = React.useRef<(() => void) | null>(null);

  React.useEffect(() => {
    const doc =
      layer?.ownerDocument ??
      editableRef.current?.ownerDocument ??
      (typeof document === 'undefined' ? null : document);

    if (!doc) return undefined;

    return retainSharedInkFreezeStyles(doc);
  }, [editableRef, layer]);

  React.useLayoutEffect(() => {
    const editable = editableRef.current;
    const doc =
      layer?.ownerDocument ??
      editable?.ownerDocument ??
      (typeof document === 'undefined' ? null : document);
    const isDrawing = activeTool !== null;
    const wasDrawing = wasDrawingRef.current;

    wasDrawingRef.current = isDrawing;
    if (!doc) return;

    if (isDrawing) {
      markActiveInkView(doc, view);
      if (!wasDrawing && editable) {
        if (
          doc.activeElement instanceof HTMLElement &&
          editable.contains(doc.activeElement)
        ) {
          doc.activeElement.blur();
        }
        clearEditableDOMSelection(editable, { policy: 'owned' });
      }

      return;
    }

    if (wasDrawing) {
      clearActiveInkView(doc, view);
      if (
        consumeInkExitFocus(view) &&
        editable?.isConnected &&
        !editable.contains(doc.activeElement)
      ) {
        editable.focus({ preventScroll: true });
      }
    }
  }, [activeTool, editableRef, layer, view]);

  React.useEffect(
    () => () => {
      const doc =
        mountedLayerRef.current?.ownerDocument ??
        editableRef.current?.ownerDocument ??
        (typeof document === 'undefined' ? null : document);

      if (doc) clearActiveInkView(doc, view);
      consumeInkExitFocus(view);
    },
    [editableRef, view]
  );

  React.useEffect(() => {
    if (!activeTool || !layer) return undefined;

    const editable = editableRef.current;

    if (!editable) return undefined;

    const doc = layer.ownerDocument;
    let heldKey: string | null = null;

    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.repeat) heldKey = null;
      if (event.defaultPrevented || isComposingKeyEvent(event, view)) return;
      if (isForeignEditableTarget(event.target, editable)) return;

      const { target } = event;
      const container =
        editable.closest('[data-slot="editor-container"]') ??
        editable.parentElement;
      const inOwnArea =
        target instanceof Node &&
        (layer.contains(target) ||
          editable.contains(target) ||
          Boolean(container?.contains(target)));
      const onBody = target === doc.body || target === doc.documentElement;

      if (!inOwnArea && !(onBody && isActiveInkView(doc, view))) return;

      const isUndo = isInkUndoKey(event);
      const isRedo = !isUndo && isInkRedoKey(event);

      if (isUndo || isRedo) {
        if (
          view.read.view.isReadOnly() ||
          readShownPreview(view) !== undefined ||
          !editor.plugin(HistoryPlugin).installed
        ) {
          return;
        }
        // native-override: route active Draw undo and redo to editor history while the editable is DOM-frozen
        event.preventDefault();
        event.stopPropagation();
        if (isUndo) editor.api.history.undo();
        else editor.api.history.redo();

        return;
      }

      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (heldKey === event.key) {
        // native-override: ignore repeated Escape or delete keys while an ink shortcut key is held down
        event.preventDefault();
        event.stopPropagation();

        return;
      }

      const removes = event.key === 'Backspace' || event.key === 'Delete';

      if (!removes && event.key !== 'Escape') return;
      if (
        removes &&
        (view.read.view.isReadOnly() || readShownPreview(view) !== undefined)
      ) {
        return;
      }

      const ink = view.plugin(InkPlugin);
      const {
        digitizedMode: mode,
        hidden: isHidden,
        picked: currentPicked,
        tool: currentTool,
      } = ink.viewStore.get();

      if (!currentTool || isHidden) return;

      const picks =
        currentTool.type === 'lasso' && currentPicked.length > 0
          ? (() => {
              const shown = new Set(
                ink.read.shownMarks().map((mark) => mark.id)
              );

              return currentPicked.filter((id) => {
                const mark = ink.read.mark(id);

                if (!mark) return false;
                if (removes) return shown.has(id) && ink.read.canRemoveMark(id);

                return shown.has(id) || mode !== 'hide';
              });
            })()
          : [];

      if (picks.length === 0) {
        if (!removes) {
          heldKey = event.key;
          // native-override: exit active Draw on Escape and restore editable focus from the frozen ink layer
          event.preventDefault();
          event.stopPropagation();
          requestInkExitFocus(view);
          ink.api.setTool(null);
        }

        return;
      }

      heldKey = event.key;
      // native-override: clear or remove lasso-picked ink marks instead of triggering browser navigation
      event.preventDefault();
      event.stopPropagation();
      if (!removes) {
        pickerCancelRef.current?.();
        ink.api.setPicked([]);

        return;
      }
      pickerCancelRef.current?.();
      editor.update((tx) => {
        tx.plugin(BaseInkPlugin).remove(picks);
      });
      ink.api.setPicked([]);
    };

    doc.addEventListener('keydown', onKeyDown);

    return () => {
      doc.removeEventListener('keydown', onKeyDown);
    };
  }, [activeTool, editableRef, editor, layer, view]);

  React.useEffect(() => {
    if (readOnly) view.plugin(InkPlugin).api.setTool(null);
  }, [readOnly, view]);

  React.useEffect(() => {
    const editable = editableRef.current;
    const path = preview.current;

    if (!layer || !editable || !path || !surface) return undefined;
    if (
      process.env.NODE_ENV !== 'production' &&
      firstElementAfter(editable) !== layer
    ) {
      throw new Error(
        'InkContent must be the `wrapContent` slot of its plugin, so its ink layer is the first element after the Editable. Mounted elsewhere, the layer can cover what comes after the Editable, such as a toolbar.'
      );
    }

    const tools = view.plugin(InkPlugin).viewStore;
    const live = () =>
      view.read.view.isReadOnly() ||
      readShownPreview(view) !== undefined ||
      tools.get('hidden')
        ? null
        : tools.get('tool');
    const readsFingerDraws = () => tools.get('fingerDraws');
    const presence = attachInkPresence({ editor, remoteGroup });
    let cancelPickTouch: (() => void) | undefined;
    const attached = attachInkCapture({
      editor,
      fingerDraws: readsFingerDraws,
      highlightPreview: highlightPreview.current ?? undefined,
      holdPreviewUntilPaint: true,
      layer,
      onAnchorFlash: surface.flashAnchors,
      onPenDown: () => {
        cancelPickTouch?.();
      },
      onStrokeEnd: presence.onStrokeEnd,
      onStrokePoint: presence.onStrokePoint,
      preview: path,
      ruler: () => tools.get('ruler'),
      tool: live,
      view,
    });
    let cachedShownList: ReadonlyArray<{ id: string }> | undefined;
    let cachedShownSet = new Set<object>();
    const isShownMark = (mark: { id: string }) => {
      const list = view.plugin(InkPlugin).read.shownMarks();

      if (list !== cachedShownList) {
        cachedShownList = list;
        cachedShownSet = new Set(list);
      }

      return cachedShownSet.has(mark);
    };
    const laser = attachInkLaser({
      fingerDraws: readsFingerDraws,
      laserGroup,
      layer,
      onPoint: presence.onLaserPoint,
      onStrokeEnd: presence.onStrokeEnd,
      tool: live,
    });
    const picker = attachInkPick({
      canErase: (mark) => {
        if (
          !isShownMark(mark) ||
          !view.plugin(InkPlugin).read.canRemoveMark(mark.id)
        ) {
          return false;
        }
        const active = live();

        return (
          active?.type !== 'erase' ||
          active.only !== 'highlighter' ||
          mark.brush.opacity < 1
        );
      },
      editor,
      eraserRing: eraserRing.current ?? undefined,
      fingerDraws: readsFingerDraws,
      holds: (mark) =>
        tools.get('digitizedMode') !== 'hide'
          ? view.plugin(InkPlugin).read.mark(mark.id) === mark
          : isShownMark(mark),
      layer,
      onAnchorFlash: surface.flashAnchors,
      onDragOffset: surface.setDragOffset,
      onErasingChange: surface.setErasing,
      onPenDown: () => {
        attached.cancelTouch();
      },
      painted: surface.painted,
      picked: () => tools.get('picked'),
      preview: path,
      tool: live,
      view,
    });
    cancelPickTouch = picker.cancelTouch;
    pickerCancelRef.current = picker.cancel;
    const placer = createInkPlacer({ editable, layer, view });
    const page = layer.ownerDocument;
    const win = page.defaultView;
    let cancelPaint: (() => void) | undefined;
    let cancelMove: (() => void) | undefined;
    const paintKey = {};
    const moveKey = {};
    let stopSettle: (() => void) | undefined;
    let stopSlice: (() => void) | undefined;
    let audit: InkAudit | undefined;
    let painted = NOTHING_PLACED;
    let printing = false;
    let scrollStartedAt: number | undefined;
    let stopArrival: (() => void) | undefined;
    const replay = createInkReplayController({
      getPainted: () => painted.ink,
      onStateChange: (replaying) => {
        tools.set((draft) => {
          draft.replaying = replaying;
        });
      },
      paint: (items) => {
        surface.paint(items);
      },
      win,
    });
    const unregisterReplay = registerInkReplayController(view, replay);
    const show = (next: InkPlaced) => {
      if (replay.isReplaying()) replay.stop();
      painted = next;
      paintedRef.current = next;
      surface.paint(next.ink);
      attached.onPainted();
      layer.style.setProperty('min-height', `${next.bottom}px`);
      if (tools.get('picked').length > 0) {
        setSelectionPainted(next.ink);
      }
    };
    const stopArriving = () => {
      stopArrival?.();
      stopArrival = undefined;
      scrollStartedAt = undefined;
    };
    const arrive = () => {
      const start = performance.now();
      const { placed: next, undecided } = placer.arrive(painted, (onScreen) => {
        const now = performance.now();
        const sliceSpent = now - start >= SLICE_MS;
        const screenOverdue =
          onScreen &&
          scrollStartedAt !== undefined &&
          now >= scrollStartedAt + ARRIVE_MS;

        return sliceSpent && !screenOverdue;
      });

      show(next);
      if (undecided !== 'screen') scrollStartedAt = undefined;
      stopArrival = undecided
        ? whenIdle(
            arrive,
            scrollStartedAt === undefined
              ? undefined
              : scrollStartedAt + ARRIVE_MS - performance.now()
          )
        : undefined;
    };
    const stopAudit = () => {
      stopSettle?.();
      stopSettle = undefined;
      stopSlice?.();
      stopSlice = undefined;
      audit = undefined;
    };
    const slice = () => {
      const start = performance.now();

      audit ??= placer.audit();
      const marksLeft = audit(() => performance.now() - start >= SLICE_MS);

      if (marksLeft) {
        stopSlice = whenIdle(slice);

        return;
      }
      stopAudit();
      show(
        printing
          ? tools.get('printInk')
            ? placer.placeEvery()
            : NOTHING_PLACED
          : placer.place()
      );
    };
    // A change that moves words and reports nothing, such as a style rule on
    // a neighbor, leaves a held decision stale, so the audit decides again
    // once the page has gone quiet.
    const settleLater = () => {
      stopAudit();
      stopSettle = afterDelay(() => {
        stopSlice = whenIdle(slice);
      }, SETTLE_MS);
    };
    const schedule = () => {
      cancelMove?.();
      cancelMove = undefined;
      cancelPaint ??= requestMeasure(view, {
        key: paintKey,
        read: () =>
          printing
            ? tools.get('printInk')
              ? placer.placeEvery()
              : NOTHING_PLACED
            : placer.place(),
        write: (next) => {
          cancelPaint = undefined;
          show(next);
        },
      });
      if (placer.hasMarks() || painted.ink.length > 0) {
        settleLater();
      }
    };
    const onScroll = ({ target }: Event) => {
      if (
        target instanceof Element &&
        target !== editable &&
        !target.contains(editable)
      ) {
        return;
      }
      picker.layoutChanged();
      if (!placer.hasMarks() && painted.ink.length === 0) return;
      if (scrollStartedAt === undefined) {
        scrollStartedAt = performance.now();
        stopArrival?.();
        stopArrival = whenIdle(arrive, ARRIVE_MS);
      }
      if (!cancelPaint) {
        cancelMove ??= requestMeasure(view, {
          key: moveKey,
          read: () => placer.follow(painted),
          write: (ink) => {
            cancelMove = undefined;
            if (ink !== surface.painted()) {
              surface.paint(ink);
            }
          },
        });
      }
      settleLater();
    };
    const onPrint = () => {
      printing = true;
      cancelPaint?.();
      cancelPaint = undefined;
      cancelMove?.();
      cancelMove = undefined;
      stopAudit();
      stopArriving();
      show(tools.get('printInk') ? placer.placeEvery() : NOTHING_PLACED);
    };
    const onAfterPrint = () => {
      printing = false;
      schedule();
    };
    const unsubscribe = editor.subscribeCommit((commit) => {
      if (!commit.changed.hasAny('document')) return;
      if (!placer.commitAffectsInk(commit)) return;
      schedule();
    });
    const stopLayout = observeInkLayout(
      editable,
      layer,
      (change, within, touched) => {
        const needsPlace = placer.layoutChanged(change, within, touched);

        attached.layoutChanged(
          change === 'scroll' && within ? 'words' : change
        );
        picker.layoutChanged();
        if (needsPlace) schedule();
      }
    );
    const onResize = () => {
      picker.layoutChanged();
      schedule();
    };

    page.addEventListener('scroll', onScroll, { capture: true, passive: true });
    win?.addEventListener('resize', onResize);
    win?.addEventListener('beforeprint', onPrint);
    win?.addEventListener('afterprint', onAfterPrint);
    const end = () => {
      attached.cancel();
      picker.cancel();
      laser.cancel();
      replay.stop();
    };
    const stopTool = tools.subscribe((state, previous) => {
      if (
        state.tool !== previous.tool ||
        state.hidden !== previous.hidden ||
        state.fingerDraws !== previous.fingerDraws
      ) {
        end();
      }
      if (
        state.digitizedMode !== previous.digitizedMode ||
        state.hiddenAuthors !== previous.hiddenAuthors
      ) {
        end();
        schedule();
      }
      if (state.picked !== previous.picked) {
        setSelectionPainted(state.picked.length > 0 ? painted.ink : []);
      }
    });
    const stopViewState = subscribeEditorViewState(view, (change) => {
      if (change !== 'readOnly' && change !== 'authored') return;
      if (change === 'readOnly' || readShownPreview(view) !== undefined) {
        end();
        view.plugin(InkPlugin).api.setTool(null);
      }
    });

    schedule();

    return () => {
      pickerCancelRef.current = null;
      cancelPaint?.();
      cancelPaint = undefined;
      cancelMove?.();
      cancelMove = undefined;
      stopAudit();
      stopArriving();
      unsubscribe();
      stopTool();
      stopViewState();
      stopLayout();
      page.removeEventListener('scroll', onScroll, { capture: true });
      win?.removeEventListener('resize', onResize);
      win?.removeEventListener('beforeprint', onPrint);
      win?.removeEventListener('afterprint', onAfterPrint);
      attached.detach();
      picker.detach();
      laser.detach();
      replay.stop();
      unregisterReplay();
      presence.detach();
      surface.destroy();
    };
  }, [editableRef, editor, laserGroup, layer, remoteGroup, surface, view]);

  React.useLayoutEffect(() => {
    surface?.setLook(hidden, picked, digitizedMode);
  }, [digitizedMode, hidden, picked, surface]);

  const touchAction = fingerDraws ? INK_FINGER_TOUCH_ACTION : INK_TOUCH_ACTION;
  const layerCursor = activeTool ? 'var(--ink-cursor, crosshair)' : undefined;
  const freezeSelectStyle: React.CSSProperties = activeTool
    ? {
        WebkitTouchCallout: 'none',
        WebkitUserSelect: 'none',
        userSelect: 'none',
      }
    : {};

  return (
    <div
      className={className}
      data-ink-layer=""
      data-ink-print={printInk ? undefined : 'hide'}
      data-ink-tool={activeTool?.type}
      ref={setLayer}
      style={{
        ...style,
        ...freezeSelectStyle,
        cursor: layerCursor,
        inset: 0,
        outline: activeTool ? 'none' : undefined,
        pointerEvents: activeTool ? 'auto' : 'none',
        position: 'absolute',
        touchAction,
      }}
      tabIndex={activeTool ? -1 : undefined}
    >
      <svg aria-hidden data-ink-highlights="" style={INK_HIGHLIGHTS_SVG_STYLE}>
        <g ref={setHighlightsGroup} />
        <path data-ink-highlight-stroke="" ref={highlightPreview} />
      </svg>
      <svg aria-hidden data-ink-strokes="" style={INK_STROKES_SVG_STYLE}>
        <g ref={setStrokesGroup} />
        <g data-ink-remote-live="" ref={setRemoteGroup} />
        <g data-ink-laser-layer="" ref={setLaserGroup} />
        <path data-ink-stroke="" ref={preview} />
        <circle
          data-ink-eraser-ring=""
          display="none"
          fill="rgba(255,255,255,0.35)"
          ref={eraserRing}
          stroke="currentColor"
          strokeDasharray="3 2"
          strokeWidth={1.5}
        />
      </svg>
      <InkBrushCursor activeTool={activeTool} layer={layer} />
      <InkRuler activeTool={activeTool} layer={layer} view={view} />
      <InkSelectionBox
        activeTool={activeTool?.type === 'lasso'}
        editor={editor}
        layer={layer}
        onAnchorFlash={surface?.flashAnchors}
        painted={selectionPainted}
        picked={picked}
        readOnly={readOnly}
        view={view}
      />
      <InkHoverCard
        activeTool={activeTool !== null}
        editableRef={editableRef}
        editor={editor}
        hidden={hidden}
        layer={layer}
        paintedRef={paintedRef}
        readOnly={readOnly}
        view={view}
      />
      <div
        data-ink-capture=""
        style={{
          ...freezeSelectStyle,
          cursor: layerCursor,
          inset: 0,
          pointerEvents: 'inherit',
          position: 'absolute',
          touchAction,
          zIndex: 50,
        }}
      />
    </div>
  );
}
