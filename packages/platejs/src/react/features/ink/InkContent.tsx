import * as React from 'react';

import { readShownPreview, subscribeEditorViewState } from '../../../facade';
import {
  requestMeasure,
  useEditableRef,
  useEditor,
  useEditorSelector,
  useModelEditor,
  useViewStore,
  type WrapContentProps,
} from '../../core';
import { registerInkLayerHost } from './inkAnchor.internal';
import { attachInkCapture } from './inkCapture.internal';
import { INK_FINGER_TOUCH_ACTION, INK_TOUCH_ACTION } from './inkInput.internal';
import { createInkSurface } from './inkPaint.internal';
import { attachInkPick } from './inkPick.internal';
import {
  createInkPlacer,
  type InkAudit,
  type InkPlaced,
  NOTHING_PLACED,
} from './inkPlacement.internal';
import { InkPlugin } from './InkPlugin';
import { observeInkLayout } from './inkWatch.internal';

const ARRIVE_MS = 50;
const SETTLE_MS = 250;
const SLICE_MS = 3;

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
  return (
    <>
      {children}
      <InkLayer className={className} style={style} />
    </>
  );
}

function InkLayer({
  className,
  style,
}: {
  className?: string;
  style?: React.CSSProperties;
}) {
  const editableRef = useEditableRef();
  const view = useEditor();
  const editor = useModelEditor();
  const tool = useViewStore(InkPlugin, (state) => state.tool);
  const hidden = useViewStore(InkPlugin, (state) => state.hidden);
  const digitizedMode = useViewStore(InkPlugin, (state) => state.digitizedMode);
  const fingerDraws = useViewStore(InkPlugin, (state) => state.fingerDraws);
  const picked = useViewStore(InkPlugin, (state) => state.picked);
  const readOnly = useEditorSelector(
    view,
    (current) =>
      current.read.view.isReadOnly() || readShownPreview(current) !== undefined,
    { dependsOn: ['readOnly', 'authored'] }
  );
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
    let cancelPickTouch: (() => void) | undefined;
    const attached = attachInkCapture({
      editor,
      fingerDraws: readsFingerDraws,
      highlightPreview: highlightPreview.current ?? undefined,
      layer,
      onPenDown: () => {
        cancelPickTouch?.();
      },
      preview: path,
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
    const picker = attachInkPick({
      canErase: (mark) =>
        isShownMark(mark) && view.plugin(InkPlugin).read.canRemoveMark(mark.id),
      editor,
      eraserRing: eraserRing.current ?? undefined,
      fingerDraws: readsFingerDraws,
      holds: (mark) =>
        tools.get('digitizedMode') !== 'hide'
          ? view.plugin(InkPlugin).read.mark(mark.id) === mark
          : isShownMark(mark),
      layer,
      onErasingChange: surface.setErasing,
      onPenDown: () => {
        attached.cancelTouch();
      },
      painted: surface.painted,
      preview: path,
      tool: live,
      view,
    });
    cancelPickTouch = picker.cancelTouch;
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
    const show = (next: InkPlaced) => {
      painted = next;
      surface.paint(next.ink);
      layer.style.setProperty('min-height', `${next.bottom}px`);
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
      show(printing ? placer.placeEvery() : placer.place());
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
      cancelPaint ??= requestMeasure(view, {
        key: paintKey,
        read: () => (printing ? placer.placeEvery() : placer.place()),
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
        editable.contains(target)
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
      cancelMove ??= requestMeasure(view, {
        key: moveKey,
        read: () => placer.follow(painted),
        write: (ink) => {
          cancelMove = undefined;
          if (ink !== painted.ink) {
            surface.paint(ink);
          }
        },
      });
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
      show(placer.placeEvery());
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
    const stopLayout = observeInkLayout(editable, layer, (change, within) => {
      const needsPlace = placer.layoutChanged(change, within);

      attached.layoutChanged(change);
      picker.layoutChanged();
      if (needsPlace) schedule();
    });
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
    };
    const stopTool = tools.subscribe((state, previous) => {
      if (
        state.tool !== previous.tool ||
        state.hidden !== previous.hidden ||
        state.fingerDraws !== previous.fingerDraws
      ) {
        end();
      }
      if (state.digitizedMode !== previous.digitizedMode) {
        end();
        schedule();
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
    };
  }, [editableRef, editor, layer, surface, view]);

  React.useLayoutEffect(() => {
    surface?.setLook(hidden, picked, digitizedMode);
  }, [digitizedMode, hidden, picked, surface]);

  const activeTool = tool && !readOnly && !hidden ? tool : null;
  const touchAction = fingerDraws ? INK_FINGER_TOUCH_ACTION : INK_TOUCH_ACTION;

  return (
    <div
      className={className}
      data-ink-layer=""
      data-ink-tool={activeTool?.type}
      ref={setLayer}
      style={{
        ...style,
        cursor: activeTool ? 'var(--ink-cursor, crosshair)' : undefined,
        inset: 0,
        pointerEvents: activeTool ? 'auto' : 'none',
        position: 'absolute',
        touchAction,
      }}
    >
      <svg aria-hidden data-ink-highlights="" style={INK_HIGHLIGHTS_SVG_STYLE}>
        <g ref={setHighlightsGroup} />
        <path data-ink-highlight-stroke="" ref={highlightPreview} />
      </svg>
      <svg aria-hidden data-ink-strokes="" style={INK_STROKES_SVG_STYLE}>
        <g ref={setStrokesGroup} />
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
        data-ink-capture=""
        style={{
          cursor: activeTool ? 'var(--ink-cursor, crosshair)' : undefined,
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
