import * as React from 'react';

import { focusEditor } from '../../../core';
import { clearDOMSelection } from '../../../dom/selection-writes';
import {
  inkMark,
  type InkDigitizedMode,
  type InkTool,
} from '../../../features/ink';
import { readShownPreview } from '../../../features/ink/lib/inkCodec.internal';
import {
  useEditableRef,
  useEditor,
  useEditorSelector,
  useModelEditor,
  type WrapContentProps,
} from '../../../react/primitives';
import { requestMeasure } from '../../anchors/react/geometry';
import { useViewStore } from '../../store/react/hooks';
import { registerInkLayerHost } from './inkAnchor.internal';
import { InkHoverCard } from './InkHoverCard.internal';
import {
  afterDelay,
  clearActiveInkView,
  consumeInkExitFocus,
  focusInkView,
  handleInkKeyDown,
  INK_FINGER_TOUCH_ACTION,
  INK_TOUCH_ACTION,
  isForeignEditableTarget,
  listen,
  markActiveInkView,
  retainSharedInkFreezeStyles,
} from './inkInput.internal';
import {
  applyInkFreezeToEditable,
  subscribeInkViewState,
} from './inkLayerHost.internal';
import { createInkSurface } from './inkPaint.internal';
import { attachInkRouter } from './inkPick.internal';
import {
  createInkPlacer,
  type InkAudit,
  type InkPlaced,
  NOTHING_PLACED,
} from './inkPlacement.internal';
import {
  getInkViewStore,
  InkPlugin,
  inkSetPicked,
  inkSetTool,
} from './inkPlugin.internal';
import { attachInkPresence } from './inkPresence.internal';
import {
  createInkReplayController,
  registerInkReplayController,
} from './inkReplay.internal';
import { InkRuler } from './InkRuler.internal';
import { InkSelectionBox } from './InkSelectionBox.internal';
import { observeInkLayout } from './inkWatch.internal';

const clearEditableDOMSelection = (editable: HTMLElement | null): void => {
  if (!editable) return;
  const selection = editable.ownerDocument?.defaultView?.getSelection?.();

  if (!selection || selection.rangeCount === 0) return;
  if (selection.anchorNode && editable.contains(selection.anchorNode)) {
    clearDOMSelection(selection);
  }
};

const ARRIVE_MS = 50;
const SETTLE_MS = 250;
const SLICE_MS = 3;

const whenIdle = (run: () => void, timeoutMs?: number) => {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(
      run,
      timeoutMs === undefined ? undefined : { timeout: Math.max(1, timeoutMs) }
    );

    return () => cancelIdleCallback(id);
  }

  return afterDelay(run, 0);
};

const firstElementAfter = (element: Element) => {
  for (let at: Element | null = element; at; at = at.parentElement) {
    let next = at.nextElementSibling;
    while (next?.getAttribute('data-editor-overlay-host') === 'true') {
      next = next.nextElementSibling;
    }
    if (next) return next;
  }

  return null;
};

const SVG_LAYER_STYLE: React.CSSProperties = {
  height: '100%',
  left: 0,
  overflow: 'visible',
  pointerEvents: 'none',
  position: 'absolute',
  top: 0,
  width: '100%',
};

const HIGHLIGHTS_SVG_STYLE: React.CSSProperties = {
  ...SVG_LAYER_STYLE,
  mixBlendMode:
    'var(--ink-highlight-blend, multiply)' as React.CSSProperties['mixBlendMode'],
  zIndex: 49,
};

const STROKES_SVG_STYLE: React.CSSProperties = {
  ...SVG_LAYER_STYLE,
  zIndex: 50,
};

const SR_ONLY_STYLE: React.CSSProperties = {
  border: 0,
  clipPath: 'inset(50%)',
  height: 1,
  margin: -1,
  overflow: 'hidden',
  padding: 0,
  position: 'absolute',
  whiteSpace: 'nowrap',
  width: 1,
};

const describeTool = (tool: InkTool | null): string => {
  if (!tool) return '';
  if (tool.type === 'draw') {
    return tool.brush.opacity < 1 ? 'Ink highlighter active' : 'Ink pen active';
  }
  if (tool.type === 'erase') {
    return tool.only === 'highlighter'
      ? 'Ink highlighter eraser active'
      : 'Ink eraser active';
  }

  return tool.type === 'laser'
    ? 'Ink laser pointer active'
    : 'Ink lasso active';
};

function InkBrushCursorSvg({
  activeTool,
  cursorRef,
}: Readonly<{
  activeTool: InkTool | null;
  cursorRef: React.RefObject<SVGSVGElement | null>;
}>) {
  const kind = !activeTool
    ? null
    : activeTool.type === 'erase'
      ? 'eraser'
      : activeTool.type === 'laser'
        ? 'pen'
        : activeTool.type === 'draw'
          ? activeTool.brush.opacity < 1
            ? 'highlighter'
            : 'pen'
          : null;

  if (!kind || !activeTool) return null;

  const size =
    activeTool.type === 'erase'
      ? Math.max(activeTool.size, 12)
      : activeTool.type === 'laser'
        ? 10
        : activeTool.type === 'draw'
          ? Math.max(activeTool.brush.size, 7)
          : 0;
  const color =
    activeTool.type === 'draw'
      ? activeTool.brush.color
      : activeTool.type === 'laser'
        ? (activeTool.color ?? '#ef4444')
        : undefined;
  const r = size / 2;
  const box = Math.ceil(r + 5) * 2;
  const c = box / 2;
  const chiselW = Math.max(6, Math.round(size * 0.45));
  const cross = `M${c - 3} ${c}H${c + 3}M${c} ${c - 3}V${c + 3}`;
  const hiRect = {
    height: size,
    rx: 2,
    width: chiselW,
    x: c - chiselW / 2,
    y: c - r,
  };

  return (
    <svg
      aria-hidden
      data-ink-brush-cursor={kind}
      data-size={String(Math.round(size))}
      height={box}
      ref={cursorRef}
      style={{
        left: -c,
        opacity: 0,
        pointerEvents: 'none',
        position: 'absolute',
        top: -c,
        zIndex: 60,
      }}
      viewBox={`0 0 ${box} ${box}`}
      width={box}
    >
      {kind === 'highlighter' ? (
        <>
          <rect
            {...hiRect}
            fill={color ?? 'currentColor'}
            fillOpacity={
              activeTool.type === 'draw' ? activeTool.brush.opacity : 1
            }
            stroke="rgba(255,255,255,0.9)"
            strokeWidth={2.2}
          />
          <rect
            {...hiRect}
            fill="none"
            stroke="rgba(17,17,17,0.68)"
            strokeWidth={1}
          />
        </>
      ) : (
        <>
          <circle
            cx={c}
            cy={c}
            fill={kind === 'eraser' ? 'rgba(128,128,128,0.08)' : 'none'}
            r={r}
            stroke="rgba(255,255,255,0.92)"
            strokeWidth={2.5}
          />
          <circle
            cx={c}
            cy={c}
            fill="none"
            r={r}
            stroke="rgba(17,17,17,0.7)"
            strokeWidth={1}
          />
          {kind === 'pen' && color && color !== 'currentColor' && (
            <circle
              cx={c}
              cy={c}
              fill={color}
              r={Math.min(2.2, Math.max(1.2, r * 0.45))}
            />
          )}
          {kind === 'eraser' && (
            <>
              <path
                d={cross}
                stroke="rgba(255,255,255,0.92)"
                strokeLinecap="round"
                strokeWidth={2.2}
              />
              <path
                d={cross}
                stroke="rgba(17,17,17,0.7)"
                strokeLinecap="round"
                strokeWidth={1}
              />
            </>
          )}
        </>
      )}
    </svg>
  );
}

/** Props for the ink overlay wrapper component. */
export type InkContentProps = WrapContentProps & {
  readonly className?: string;
  readonly style?: React.CSSProperties;
};

const EMPTY_PICKED: readonly string[] = [];

/**
 * The ink plugin's `wrapContent` slot: the slot's content, then a layer with
 * the ink of its Editable, drawn over it and its margins. Pass the slot's
 * props on, as in `wrapContent: (props) => <InkContent {...props} />`, so the
 * layer comes right after the Editable and before every `afterEditable` slot.
 */
export function InkContent({ children, className, style }: InkContentProps) {
  const view = useEditor();
  const tool = useViewStore(InkPlugin, (s) => s.tool);
  const hidden = useViewStore(InkPlugin, (s) => s.hidden);
  const digitizedMode = useViewStore(InkPlugin, (s) => s.digitizedMode);
  const fingerDraws = useViewStore(InkPlugin, (s) => s.fingerDraws) ?? false;
  const picked = useViewStore(InkPlugin, (s) => s.picked) ?? EMPTY_PICKED;
  const printInk = useViewStore(InkPlugin, (s) => s.printInk) ?? true;
  const readOnly = useEditorSelector(
    view,
    (current) =>
      current.state.readOnly || readShownPreview(current) !== undefined,
    { dependsOn: ['readOnly', 'authored'] }
  );
  const activeTool = tool && !readOnly && !hidden ? tool : null;

  return (
    <>
      {children}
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
  const [announcement, setAnnouncement] = React.useState('');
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
  const brushCursorRef = React.useRef<SVGSVGElement>(null);
  const wasDrawingRef = React.useRef(false);
  const wasLassoRef = React.useRef(false);
  const routerCancelRef = React.useRef<(() => void) | null>(null);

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

  React.useLayoutEffect(() => {
    const node = layer ?? editableRef.current;
    const rawRoot = node?.getRootNode?.();
    const root: Document | ShadowRoot | null =
      rawRoot &&
      (rawRoot.nodeType === 9 ||
        (typeof ShadowRoot === 'function' && rawRoot instanceof ShadowRoot))
        ? (rawRoot as Document | ShadowRoot)
        : (node?.ownerDocument ??
          (typeof document === 'undefined' ? null : document));

    return root ? retainSharedInkFreezeStyles(root) : undefined;
  }, [editableRef, layer]);

  React.useLayoutEffect(() => {
    const editable = editableRef.current;
    const doc =
      layer?.ownerDocument ??
      editable?.ownerDocument ??
      (typeof document === 'undefined' ? null : document);
    const isDrawing = activeTool !== null;
    const isLasso = activeTool?.type === 'lasso';
    const wasDrawing = wasDrawingRef.current;
    const wasLasso = wasLassoRef.current;

    wasDrawingRef.current = isDrawing;
    wasLassoRef.current = isLasso && layer !== null;
    applyInkFreezeToEditable(editable, isDrawing, Boolean(view.state.readOnly));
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
        clearEditableDOMSelection(editable);
      }
      if (
        isLasso &&
        !wasLasso &&
        layer &&
        editable &&
        !isForeignEditableTarget(doc.activeElement, editable) &&
        !(
          doc.activeElement instanceof Element &&
          doc.activeElement.closest('[role="dialog"], [role="alertdialog"]')
        )
      ) {
        focusInkView(view, layer);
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
        focusEditor(view);
      }
    }
  }, [activeTool, editableRef, layer, view]);

  React.useEffect(
    () => () => {
      const editable = editableRef.current;

      if (editable) {
        applyInkFreezeToEditable(editable, false, Boolean(view.state.readOnly));
      }
      const doc =
        mountedLayerRef.current?.ownerDocument ??
        editable?.ownerDocument ??
        (typeof document === 'undefined' ? null : document);

      if (doc) clearActiveInkView(doc, view);
      consumeInkExitFocus(view);
    },
    [editableRef, view]
  );

  React.useEffect(() => {
    const editable = editableRef.current;

    if (!activeTool || !layer || !editable) return undefined;
    const inkViewStore = getInkViewStore(view);

    return listen(layer.ownerDocument, [
      [
        'keydown',
        (e) => {
          handleInkKeyDown({
            editable,
            editor,
            event: e as KeyboardEvent,
            getPainted: () => paintedRef.current.ink,
            getState: () => inkViewStore.get(),
            layer,
            onAnchorFlash: surface?.flashAnchors,
            onAnnounce: setAnnouncement,
            onCancelPicker: () => routerCancelRef.current?.(),
            setPicked: (ids) => inkSetPicked(view, ids),
            setTool: (tool) => inkSetTool(view, tool),
            view,
          });
        },
        { capture: true },
      ],
    ]);
  }, [activeTool, editableRef, editor, layer, surface, view]);

  React.useEffect(() => {
    if (readOnly) inkSetTool(view, null);
  }, [readOnly, view]);

  React.useEffect(() => {
    const editable = editableRef.current;
    const path = preview.current;

    if (!layer || !editable || !path || !surface) return undefined;
    if (
      typeof process !== 'undefined' &&
      process.env?.NODE_ENV !== 'production' &&
      firstElementAfter(editable) !== layer
    ) {
      throw new Error(
        'InkContent must be the `wrapContent` slot of its plugin, so its ink layer is the first element after the Editable. Mounted elsewhere, the layer can cover what comes after the Editable, such as a toolbar.'
      );
    }

    const tools = getInkViewStore(view);
    const presence = attachInkPresence({ editor, remoteGroup });
    const router = attachInkRouter({
      brushCursor: () => brushCursorRef.current,
      editor,
      eraserRing: eraserRing.current ?? undefined,
      highlightPreview: highlightPreview.current ?? undefined,
      laserGroup,
      layer,
      onGesture: (kind) =>
        setAnnouncement(
          kind === 'undo'
            ? 'Undid ink action'
            : kind === 'redo'
              ? 'Redid ink action'
              : 'Switched ink tool'
        ),
      presence,
      preview: path,
      surface,
      view,
    });

    routerCancelRef.current = router.cancel;
    const placer = createInkPlacer({ editable, layer, view });
    const page = layer.ownerDocument;
    const win = page.defaultView;
    const paintKey = {};
    const moveKey = {};
    let cancelPaint: (() => void) | undefined;
    let cancelMove: (() => void) | undefined;
    let stopSettle: (() => void) | undefined;
    let stopSlice: (() => void) | undefined;
    let stopArrival: (() => void) | undefined;
    let audit: InkAudit | undefined;
    let painted = NOTHING_PLACED;
    let printing = false;
    let scrollStartedAt: number | undefined;
    const replay = createInkReplayController({
      getPainted: () => painted.ink,
      onStateChange: (replaying) => {
        tools.set({ replaying });
      },
      paint: surface.paint,
      win,
    });
    const unregisterReplay = registerInkReplayController(view, replay);
    const placeNow = () =>
      printing
        ? tools.get('printInk')
          ? placer.placeEvery()
          : NOTHING_PLACED
        : placer.place();
    const samePlaced = (a: InkPlaced, b: InkPlaced) =>
      a.bottom === b.bottom &&
      a.ink.length === b.ink.length &&
      a.ink.every((item, i) => {
        const other = b.ink[i];

        return (
          item.mark === other.mark &&
          item.dx === other.dx &&
          item.dy === other.dy &&
          item.digitized === other.digitized &&
          item.drifted === other.drifted &&
          item.wrapSplit === other.wrapSplit &&
          (item.strokes?.length ?? 0) === (other.strokes?.length ?? 0)
        );
      });
    const show = (next: InkPlaced) => {
      if (replay.isReplaying()) {
        if (samePlaced(painted, next)) return;
        replay.stop();
      }
      painted = next;
      paintedRef.current = next;
      surface.paint(next.ink);
      router.onPainted();
      layer.style.setProperty('min-height', `${next.bottom}px`);
      if (tools.get('picked').length > 0) setSelectionPainted(next.ink);
    };
    const stopAudit = () => {
      stopSettle?.();
      stopSlice?.();
      stopSettle = undefined;
      stopSlice = undefined;
      audit = undefined;
    };
    const arrive = () => {
      const start = performance.now();
      const { placed: next, undecided } = placer.arrive(painted, (onScreen) => {
        const now = performance.now();

        return (
          now - start >= SLICE_MS &&
          !(
            onScreen &&
            scrollStartedAt !== undefined &&
            now >= scrollStartedAt + ARRIVE_MS
          )
        );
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
    const slice = () => {
      const start = performance.now();

      audit ??= placer.audit();
      if (audit(() => performance.now() - start >= SLICE_MS)) {
        stopSlice = whenIdle(slice);

        return;
      }
      stopAudit();
      show(placeNow());
    };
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
        read: placeNow,
        write: (next) => {
          cancelPaint = undefined;
          show(next);
        },
      });
      if (placer.hasMarks() || painted.ink.length > 0) settleLater();
    };
    const unsubscribe = editor.subscribeCommit((commit) => {
      if (
        commit.changed.hasAny('document', 'records') &&
        placer.commitAffectsInk(commit)
      ) {
        schedule();
      }
    });
    const stopLayout = observeInkLayout(
      editable,
      layer,
      (change, within, touched) => {
        const needsPlace = placer.layoutChanged(change, within, touched);

        router.layoutChanged(change === 'scroll' && within ? 'words' : change);
        if (needsPlace) schedule();
      }
    );
    const stopPage = listen(page, [
      [
        'scroll',
        ({ target }) => {
          if (
            target instanceof Element &&
            target !== editable &&
            !target.contains(editable)
          ) {
            return;
          }
          router.layoutChanged();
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
                  if (tools.get('picked').length > 0) setSelectionPainted(ink);
                }
              },
            });
          }
          settleLater();
        },
        { capture: true, passive: true },
      ],
    ]);
    const stopWin = listen(win, [
      [
        'resize',
        () => {
          router.layoutChanged();
          schedule();
        },
      ],
      [
        'beforeprint',
        () => {
          printing = true;
          cancelPaint?.();
          cancelMove?.();
          stopArrival?.();
          cancelPaint = undefined;
          cancelMove = undefined;
          stopArrival = undefined;
          scrollStartedAt = undefined;
          stopAudit();
          show(placeNow());
        },
      ],
      [
        'afterprint',
        () => {
          printing = false;
          schedule();
        },
      ],
    ]);
    const end = () => {
      router.cancel();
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
    const stopViewState = subscribeInkViewState(view, (change) => {
      if (
        (change === 'readOnly' && view.state.readOnly) ||
        (change === 'authored' && readShownPreview(view) !== undefined)
      ) {
        end();
        inkSetTool(view, null);
      }
    });

    schedule();

    return () => {
      routerCancelRef.current = null;
      cancelPaint?.();
      cancelMove?.();
      stopArrival?.();
      stopAudit();
      unsubscribe();
      stopTool();
      stopViewState();
      stopLayout();
      stopPage();
      stopWin();
      router.detach();
      replay.stop();
      unregisterReplay();
      presence.detach();
      surface.destroy();
    };
  }, [editableRef, editor, laserGroup, layer, remoteGroup, surface, view]);

  React.useLayoutEffect(() => {
    surface?.setLook(hidden, picked, digitizedMode);
  }, [digitizedMode, hidden, picked, surface]);

  const singleMark = picked.length === 1 ? inkMark(view, picked[0]) : undefined;
  const pickedStatus =
    picked.length === 1
      ? `Selected 1 ink mark${singleMark?.author ? ` by ${singleMark.author}` : ''}`
      : picked.length > 1
        ? `Selected ${picked.length} ink marks`
        : '';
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
      <svg aria-hidden data-ink-highlights="" style={HIGHLIGHTS_SVG_STYLE}>
        <g ref={setHighlightsGroup} />
        <path data-ink-highlight-stroke="" ref={highlightPreview} />
      </svg>
      <svg aria-hidden data-ink-strokes="" style={STROKES_SVG_STYLE}>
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
      <div
        aria-atomic="true"
        aria-live="polite"
        data-ink-announcer=""
        role="status"
        style={SR_ONLY_STYLE}
      >
        {announcement || pickedStatus || describeTool(activeTool)}
      </div>
      <InkBrushCursorSvg activeTool={activeTool} cursorRef={brushCursorRef} />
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
