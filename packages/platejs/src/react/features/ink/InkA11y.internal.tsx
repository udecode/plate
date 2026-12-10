import * as React from 'react';

import {
  BaseInkPlugin,
  type InkBox,
  type InkSample,
  type InkTool,
} from '../../../features/ink/lib';
import { roundSample } from '../../../features/ink/lib/inkCodec.internal';
import { type Editor, isComposingKeyEvent } from '../../core';
import { createDocumentAnchorResolver } from './inkAnchorCapture.internal';
import { isActiveInkView } from './inkInput.internal';
import { inkLayerOriginOf } from './inkMeasure.internal';
import type { InkPlaced } from './inkPlacement.internal';
import { InkPlugin } from './InkPlugin';
import { attachInkTouchGestures } from './inkTouchGestures.internal';

const NUDGE_STEP_PX = 4;
const NUDGE_SHIFT_STEP_PX = 16;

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

type InkA11yProps = Readonly<{
  activeTool: InkTool | null;
  cancelTouchRef: React.RefObject<(() => void) | null>;
  editor: Editor;
  hidden: boolean;
  layer: HTMLDivElement | null;
  onAnchorFlash?: (rects: readonly InkBox[]) => void;
  paintedRef: React.RefObject<InkPlaced>;
  picked: readonly string[];
  readOnly: boolean;
  view: Editor;
}>;

const itemOrigin = (item: InkPlaced['ink'][number]) => {
  const first = item.strokes?.[0]?.[0] ?? item.mark.samples[0];

  return first ? [first[0] + item.dx, first[1] + item.dy] : [0, 0];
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
  if (tool.type === 'laser') return 'Ink laser pointer active';

  return 'Ink lasso active';
};

export function InkA11y({
  activeTool,
  cancelTouchRef,
  editor,
  hidden,
  layer,
  onAnchorFlash,
  paintedRef,
  picked,
  readOnly,
  view,
}: InkA11yProps) {
  const [eventMessage, setEventMessage] = React.useState('');
  const activeToolRef = React.useRef<InkTool | null>(activeTool);
  const readOnlyRef = React.useRef(readOnly);

  React.useEffect(() => {
    activeToolRef.current = activeTool;
    readOnlyRef.current = readOnly;
  }, [activeTool, readOnly]);

  React.useEffect(() => {
    if (!layer) return undefined;

    const gestures = attachInkTouchGestures({
      editor,
      layer,
      onGesture: (kind) => {
        if (kind === 'undo') setEventMessage('Undid ink action');
        else if (kind === 'redo') setEventMessage('Redid ink action');
        else setEventMessage('Switched ink tool');
      },
      onMultiTouchCancel: () => {
        cancelTouchRef.current?.();
      },
      readOnly: () => readOnlyRef.current,
      tool: () => activeToolRef.current,
      view,
    });

    return () => {
      gestures.detach();
    };
  }, [cancelTouchRef, editor, layer, view]);

  React.useEffect(() => {
    if (activeTool?.type !== 'lasso' || hidden || !layer) return undefined;

    const doc = layer.ownerDocument;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        isComposingKeyEvent(event, view)
      ) {
        return;
      }

      const activeEl = doc.activeElement;
      const scoped =
        activeEl === layer ||
        (activeEl instanceof Node && layer.contains(activeEl)) ||
        isActiveInkView(doc, view);

      if (!scoped) return;

      if (event.key === 'Tab') {
        const ordered = [...paintedRef.current.ink].sort((a, b) => {
          const [ax, ay] = itemOrigin(a);
          const [bx, by] = itemOrigin(b);

          return Math.abs(ay - by) > 6 ? ay - by : ax - bx;
        });

        if (ordered.length === 0) return;

        // native-override: cycle selected ink marks with Tab while Lasso mode owns focus
        event.preventDefault();
        const currentId = picked[0];
        const currentIndex = currentId
          ? ordered.findIndex((item) => item.mark.id === currentId)
          : -1;
        const delta = event.shiftKey ? -1 : 1;
        const nextIndex =
          currentIndex < 0
            ? event.shiftKey
              ? ordered.length - 1
              : 0
            : (currentIndex + delta + ordered.length) % ordered.length;
        const nextItem = ordered[nextIndex];

        if (!nextItem) return;
        view.plugin(InkPlugin).api.setPicked([nextItem.mark.id]);
        const author = nextItem.mark.author
          ? ` by ${nextItem.mark.author}`
          : '';

        setEventMessage(
          `Ink mark ${nextIndex + 1} of ${ordered.length}${author}`
        );

        return;
      }

      if (readOnly || picked.length === 0) return;

      const step = event.shiftKey ? NUDGE_SHIFT_STEP_PX : NUDGE_STEP_PX;
      let dx = 0;
      let dy = 0;

      if (event.key === 'ArrowLeft') dx = -step;
      else if (event.key === 'ArrowRight') dx = step;
      else if (event.key === 'ArrowUp') dy = -step;
      else if (event.key === 'ArrowDown') dy = step;
      else return;

      // native-override: nudge selected ink marks with arrow keys instead of scrolling the page
      event.preventDefault();

      const origin = inkLayerOriginOf(layer);

      if (!origin) return;

      const pickedSet = new Set(picked);
      const resolver = createDocumentAnchorResolver(view, origin);
      const readInk = view.plugin(InkPlugin).read;
      const anchored: Array<
        Readonly<{
          flashRects: readonly InkBox[];
          id: string;
          input: NonNullable<ReturnType<typeof resolver.anchor>>['input'];
        }>
      > = [];

      for (const item of paintedRef.current.ink) {
        if (
          !pickedSet.has(item.mark.id) ||
          !readInk.canRemoveMark(item.mark.id)
        ) {
          continue;
        }

        const source: readonly InkSample[] =
          item.strokes?.length === 1 ? item.strokes[0] : item.mark.samples;
        const shifted = source.map(([x, y, p, t]) =>
          roundSample([x + item.dx + dx, y + item.dy + dy, p, t])
        );
        const result = resolver.anchor({
          at: item.mark.at,
          brush: item.mark.brush,
          samples: shifted,
        });

        if (result) {
          anchored.push({
            flashRects: result.flashRects,
            id: item.mark.id,
            input: result.input,
          });
        }
      }

      if (anchored.length === 0) return;

      let reanchored: string[] = [];

      editor.update((tx) => {
        reanchored = tx
          .plugin(BaseInkPlugin)
          .reanchor(anchored.map(({ id, input }) => ({ id, input })));
      });

      if (reanchored.length > 0) {
        view.plugin(InkPlugin).api.setPicked(reanchored);
        if (onAnchorFlash) {
          const rects = anchored.flatMap((entry) => entry.flashRects);

          if (rects.length > 0) onAnchorFlash(rects);
        }
        setEventMessage(
          `Moved ${reanchored.length} ink ${reanchored.length === 1 ? 'mark' : 'marks'}`
        );
      }
    };

    doc.addEventListener('keydown', onKeyDown, true);

    return () => {
      doc.removeEventListener('keydown', onKeyDown, true);
    };
  }, [
    activeTool?.type,
    editor,
    hidden,
    layer,
    onAnchorFlash,
    paintedRef,
    picked,
    readOnly,
    view,
  ]);

  let pickedStatus = '';

  if (picked.length === 1) {
    const mark = view.plugin(InkPlugin).read.mark(picked[0]);
    const author = mark?.author ? ` by ${mark.author}` : '';

    pickedStatus = `Selected 1 ink mark${author}`;
  } else if (picked.length > 1) {
    pickedStatus = `Selected ${picked.length} ink marks`;
  }

  const liveMessage = eventMessage || pickedStatus || describeTool(activeTool);

  return (
    <div
      aria-atomic="true"
      aria-live="polite"
      data-ink-announcer=""
      role="status"
      style={SR_ONLY_STYLE}
    >
      {liveMessage}
    </div>
  );
}
