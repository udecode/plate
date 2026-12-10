import { domCommands } from '../../../dom/plite-dom.internal';
import { ElementApi, RangeApi, readShownPreview } from '../../../facade';
import {
  BaseInkPlugin,
  type InkDigitizedMode,
  type InkPassage,
  type InkRulerState,
  type InkStrokePlaybackPayload,
  type InkTool,
} from '../../../features/ink/lib';
import { isInkBrushStyle } from '../../../features/ink/lib/inkBrushStyle.internal';
import {
  collectLowestInkBlocks,
  INK_CLIPBOARD_MIME,
  parseInkClipboardPayload,
  rebindInkClipboardMarks,
  resolveClipboardTargetBlocks,
} from '../../../features/ink/lib/inkClipboard.internal';
import { setInkDrawOverlayActive } from '../../../internal/plugin/domFreeze.internal';
import { isComposingKeyEvent, toReactPlugin } from '../../core';
import {
  addAnchoredInkMark,
  type InkAnchoredMarkInput,
  type InkAnchoredSample,
  type InkAnchorLayout,
  type InkAnchorMeasureOptions,
  type InkAnchorTarget,
  measureInkAnchor,
} from './inkAnchor.internal';
import { renderInkPassageImages } from './inkImages.internal';
import { requestInkExitFocus } from './inkInput.internal';
import { normalizeRulerAngle } from './inkMeasure.internal';
import {
  type InkReplayOptions,
  startInkReplay,
  stopInkReplay,
} from './inkReplay.internal';
import {
  createInkStrokeTextDecoration,
  type InkStrokeBlobStore,
  type InkStrokePlaybackOptions,
  type InkStrokeTextPaintContext,
  type InkStrokeTextPainter,
  type InkStrokeTimeline,
  type InkStrokeTimelineSnapshot,
  type InkStrokeTipAnchor,
  registerInkStrokePayload,
  resolveInkStrokeTipAnchor,
  setInkStrokeBlobStore,
  setInkStrokePlaybackTime,
  setInkStrokePlaybackTimeline,
  storeInkStrokePayload,
} from './inkStrokeText.internal';

export type {
  InkAnchoredMarkInput,
  InkAnchoredSample,
  InkAnchorLayout,
  InkAnchorMeasureOptions,
  InkAnchorTarget,
  InkReplayOptions,
  InkStrokeBlobStore,
  InkStrokePlaybackOptions,
  InkStrokeTextPaintContext,
  InkStrokeTextPainter,
  InkStrokeTimeline,
  InkStrokeTimelineSnapshot,
  InkStrokeTipAnchor,
};

/** Options for `InkPlugin`'s `api.images(passages, options)`. */
export type InkImagesOptions = Readonly<{
  maxSide: number;
  priorMarkIds?: readonly string[];
}>;

/**
 * Two PNG data URLs for one passage (`inkAlone` and `inkOnText`), each mark's
 * bounding box in picture pixels (`[left, top, right, bottom]`), and each
 * inline void's visible text keyed by its character offset in the saved copy.
 */
export type InkPassageImages = Readonly<{
  boxes: Readonly<
    Record<
      string,
      readonly [left: number, top: number, right: number, bottom: number]
    >
  >;
  inkAlone: string;
  inkOnText: string;
  voids: Readonly<Record<number, string>>;
}>;

const heldKeys = new WeakMap<object, string>();
const previousTools = new WeakMap<object, InkTool>();
const DEFAULT_TOGGLE_PEN: InkTool = {
  brush: { color: 'currentColor', opacity: 1, size: 2.5 },
  type: 'draw',
};
const DEFAULT_TOGGLE_ERASER: InkTool = { size: 12, type: 'erase' };

/**
 * Pen markup on a document's text, with each view's Draw tool. A view keeps
 * its own tool, whether it hides ink, whether digitized marks show faded, and
 * which marks are picked.
 * While the lasso is on, Backspace or Delete removes the picked marks that
 * are still shown (not digitized) in one undo step, and Escape clears the
 * pick, before the editor handles the key. When Draw is active with no lasso
 * pick, Escape exits Draw (`setTool(null)`). A key with Alt, Control or Meta,
 * an input method's key, a key another handler took and the repeats of a key
 * held after the press that acted stay out of the handler.
 */
export const InkPlugin = toReactPlugin(BaseInkPlugin, {
  decorate: createInkStrokeTextDecoration(),
  api: ({ editor, viewStore }) => ({
    /**
     * Add an ink mark authored in layout-relative `(u, v)` coordinates against
     * a live block, `[data-ink-box]` void, text span, `TextQuoteSelector`, or
     * `RelativeAnchorOffset` measured via `#22` `LineBoxAnchors` and
     * `RangeAnchorGeometry`. Returns the new mark id, or `null` when refused.
     */
    addAnchoredMark: (input: InkAnchoredMarkInput): string | null =>
      addAnchoredInkMark(editor, input),
    /**
     * Draw two PNG pictures (`inkAlone` and `inkOnText`) for each passage in
     * Canvas 2D from the live view, reading every input synchronously before
     * returning. Returns `null` for a passage whose block is not live or whose
     * cropped long side passes `maxSide`.
     */
    images: (
      passages: readonly InkPassage[],
      options: InkImagesOptions
    ): Promise<ReadonlyArray<InkPassageImages | null>> =>
      renderInkPassageImages(editor, passages, options),
    /**
     * Measure container-relative layout geometry for a block, `[data-ink-box]`
     * void, text span, `TextQuoteSelector`, or `RelativeAnchorOffset` on top of
     * `#22` `LineBoxAnchors` and `RangeAnchorGeometry`.
     */
    measureAnchor: (
      target: InkAnchorTarget,
      options?: InkAnchorMeasureOptions
    ): InkAnchorLayout | null => measureInkAnchor(editor, target, options),
    /** Synchronously register a decoded stroke-playback payload under its `blob:` URI. */
    registerStrokePayload: (
      blobUri: string,
      payload: InkStrokePlaybackPayload
    ): void => registerInkStrokePayload(editor, blobUri, payload),
    /** Resolve the active nib tip for a bound text block from its live DOM anchor geometry. */
    resolveStrokeTipAnchor: (
      blockId: string,
      timeMs?: number,
      container?: HTMLElement | null
    ): InkStrokeTipAnchor | null =>
      resolveInkStrokeTipAnchor(editor, blockId, timeMs, container),
    /** Attach a `BlobStore` (`platejs/workspace/blobs`) for resolving stroke payloads by URI. */
    setStrokeBlobStore: (blobStore: InkStrokeBlobStore | null): void =>
      setInkStrokeBlobStore(editor, blobStore),
    /** Set a static stroke-playback timestamp in ms, or `null` for settled strokes. */
    setStrokePlaybackTime: (timeMs: number | null): void =>
      setInkStrokePlaybackTime(editor, timeMs),
    /** Bind a deterministic `platejs/timeline` clock and optional custom painter. */
    setStrokePlaybackTimeline: (
      timeline: InkStrokeTimeline | null,
      options?: InkStrokePlaybackOptions
    ): void => setInkStrokePlaybackTimeline(editor, timeline, options),
    /** Store `payload` in `blobStore` and warm `editor`'s synchronous playback cache. */
    storeStrokePayload: (
      blobStore: InkStrokeBlobStore,
      payload: InkStrokePlaybackPayload
    ): Promise<string> => storeInkStrokePayload(editor, blobStore, payload),
    /** Pick the marks `ids` names, which the layer paints distinctly. */
    setPicked: (ids: readonly string[]) => {
      viewStore.set((draft) => {
        draft.picked = [...ids];
      });
    },
    /** Hide or show this view's ink. Hiding clears the pick. */
    setHidden: (hidden: boolean) => {
      viewStore.set((draft) => {
        draft.hidden = hidden;
        if (hidden && draft.picked.length > 0) draft.picked = [];
      });
      const next = viewStore.get();

      setInkDrawOverlayActive(editor, next.tool !== null && !next.hidden);
    },
    /** Hide ink drawn by the named authors in this view. */
    setHiddenAuthors: (authors: readonly string[]) => {
      const nextHidden = [...new Set(authors)];
      const hiddenSet = new Set(nextHidden);

      viewStore.set((draft) => {
        draft.hiddenAuthors = nextHidden;
        if (hiddenSet.size > 0 && draft.picked.length > 0) {
          const readInk = editor.plugin(BaseInkPlugin).read;
          const kept = draft.picked.filter((id) => {
            const mark = readInk.mark(id);

            return mark !== undefined && !hiddenSet.has(mark.author);
          });

          if (kept.length !== draft.picked.length) draft.picked = kept;
        }
      });
    },
    /** Toggle visibility for one ink author in this view. */
    toggleAuthor: (author: string) => {
      const current = viewStore.get('hiddenAuthors');
      const nextHidden = current.includes(author)
        ? current.filter((item) => item !== author)
        : [...current, author];
      const hiddenSet = new Set(nextHidden);

      viewStore.set((draft) => {
        draft.hiddenAuthors = nextHidden;
        if (hiddenSet.size > 0 && draft.picked.length > 0) {
          const readInk = editor.plugin(BaseInkPlugin).read;
          const kept = draft.picked.filter((id) => {
            const mark = readInk.mark(id);

            return mark !== undefined && !hiddenSet.has(mark.author);
          });

          if (kept.length !== draft.picked.length) draft.picked = kept;
        }
      });
    },
    /**
     * Control how digitized marks render: `'hide'` omits them, `'dim'` draws
     * them at 30% opacity, and `'show'` draws them at full opacity. Both
     * `'dim'` and `'show'` let the lasso pick them; switching to `'hide'`
     * drops digitized marks from the pick.
     */
    setDigitizedMode: (digitizedMode: InkDigitizedMode) => {
      viewStore.set((draft) => {
        draft.digitizedMode = digitizedMode;
        if (digitizedMode === 'hide' && draft.picked.length > 0) {
          const shown = new Set(
            editor
              .plugin(BaseInkPlugin)
              .read.shownMarks()
              .map((mark) => mark.id)
          );
          const kept = draft.picked.filter((id) => shown.has(id));

          if (kept.length !== draft.picked.length) draft.picked = kept;
        }
      });
    },
    /**
     * Allow finger touches to draw, erase, and lasso instead of panning the
     * page while an ink tool is active.
     */
    setFingerDraws: (fingerDraws: boolean) => {
      viewStore.set((draft) => {
        draft.fingerDraws = fingerDraws;
      });
    },
    /** Control whether ink marks appear when printing this view. */
    setPrintInk: (printInk: boolean) => {
      viewStore.set((draft) => {
        draft.printInk = printInk;
      });
    },
    /** Play back placed freehand ink marks chronologically in this view. */
    replayMarks: (options?: InkReplayOptions): boolean =>
      startInkReplay(editor, options),
    /** Stop any active ink replay in this view and restore all marks immediately. */
    stopReplay: (): void => {
      stopInkReplay(editor);
    },
    /** Show, hide, move, or rotate the on-screen straightedge ruler for this view. */
    setRuler: (patch: Partial<InkRulerState>) => {
      viewStore.set((draft) => {
        const next = draft.ruler;

        draft.ruler = {
          angle:
            patch.angle !== undefined
              ? normalizeRulerAngle(patch.angle)
              : next.angle,
          visible: patch.visible ?? next.visible,
          x:
            typeof patch.x === 'number' && Number.isFinite(patch.x)
              ? patch.x
              : next.x,
          y:
            typeof patch.y === 'number' && Number.isFinite(patch.y)
              ? patch.y
              : next.y,
        };
      });
    },
    /**
     * Turn the Draw tool on with `tool`, or off with `null`. Returns false and
     * changes nothing when it would turn the tool on in a read-only view, or
     * with an eraser or brush `size` that is not a finite number above 0, a
     * brush `opacity` that is not a number above 0 and at most 1, or a brush
     * `color` that is not a non-empty string.
     * Any tool but the lasso clears the pick.
     */
    setTool: (tool: InkTool | null) => {
      if (tool !== null) {
        const size =
          tool.type === 'draw'
            ? tool.brush.size
            : tool.type === 'erase'
              ? tool.size
              : 1;
        const within = (value: number, max: number) =>
          Number.isFinite(value) && value > 0 && value <= max;

        if (
          editor.read.view.isReadOnly() ||
          readShownPreview(editor) !== undefined ||
          !within(size, Number.POSITIVE_INFINITY) ||
          (tool.type === 'draw' &&
            (!within(tool.brush.opacity, 1) ||
              typeof tool.brush.color !== 'string' ||
              tool.brush.color.length === 0 ||
              (tool.brush.style !== undefined &&
                !isInkBrushStyle(tool.brush.style)))) ||
          (tool.type === 'laser' &&
            tool.color !== undefined &&
            (typeof tool.color !== 'string' || tool.color.length === 0))
        ) {
          return false;
        }
      }
      const prior = viewStore.get('tool');

      if (prior !== null && tool !== null && prior.type !== tool.type) {
        previousTools.set(editor, prior);
      }
      viewStore.set((draft) => {
        draft.tool = tool;
        if (tool?.type !== 'lasso' && draft.picked.length) draft.picked = [];
      });
      const next = viewStore.get();

      setInkDrawOverlayActive(editor, next.tool !== null && !next.hidden);

      return true;
    },
    /**
     * Toggle between the current ink tool and the previously active tool (or
     * between pen and eraser when no previous tool was recorded). Designed for
     * stylus double-tap, barrel-button switches, and host shortcuts.
     */
    toggleLastTool: (): boolean => {
      const current = viewStore.get('tool');

      if (
        current === null ||
        editor.read.view.isReadOnly() ||
        readShownPreview(editor) !== undefined
      ) {
        return false;
      }

      const saved = previousTools.get(editor);
      const target =
        saved && saved.type !== current.type
          ? saved
          : current.type === 'erase'
            ? DEFAULT_TOGGLE_PEN
            : DEFAULT_TOGGLE_ERASER;

      previousTools.set(editor, current);
      viewStore.set((draft) => {
        draft.tool = target;
        if (target.type !== 'lasso' && draft.picked.length) draft.picked = [];
      });
      const next = viewStore.get();

      setInkDrawOverlayActive(editor, next.tool !== null && !next.hidden);

      return true;
    },
  }),
}).extend(({ viewStoreOf }) => ({
  on: {
    keyDown: ({ api, editor, event, read }) => {
      if (!event.repeat) heldKeys.delete(editor);
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        isComposingKeyEvent(event, editor)
      ) {
        return undefined;
      }
      if (heldKeys.get(editor) === event.key) return true;

      const removes = event.key === 'Backspace' || event.key === 'Delete';

      if (!removes && event.key !== 'Escape') return undefined;
      if (
        removes &&
        (editor.read.view.isReadOnly() ||
          readShownPreview(editor) !== undefined)
      ) {
        return undefined;
      }

      const { hasActiveTool, picks } = editor.read((state) => {
        const { digitizedMode, hidden, picked, tool } =
          viewStoreOf(state).get();
        const active = tool !== null && !hidden;

        if (tool?.type !== 'lasso' || picked.length === 0) {
          return { hasActiveTool: active, picks: [] as string[] };
        }

        const shown = new Set(read.shownMarks().map((mark) => mark.id));

        return {
          hasActiveTool: active,
          picks: picked.filter((id) => {
            const mark = read.mark(id);

            if (!mark) return false;
            if (removes) return shown.has(id) && read.canRemoveMark(id);

            return shown.has(id) || digitizedMode !== 'hide';
          }),
        };
      });

      if (picks.length === 0) {
        if (hasActiveTool) {
          if (!removes) {
            heldKeys.set(editor, event.key);
            requestInkExitFocus(editor);
            api.setTool(null);

            return true;
          }

          return true;
        }

        return undefined;
      }
      heldKeys.set(editor, event.key);
      if (!removes) {
        api.setPicked([]);

        return true;
      }
      editor.update((tx) => {
        tx.plugin(BaseInkPlugin).remove(picks);
        viewStoreOf(tx).set((draft) => {
          draft.picked = [];
        });
      });

      return true;
    },
  },
  commands: ({ around }) => [
    around(domCommands.insertData, ({ input, next, state }) => {
      const raw = input.getData(INK_CLIPBOARD_MIME);
      const payload = raw ? parseInkClipboardPayload(raw) : null;

      if (!payload) return next();

      const beforeBlocks = collectLowestInkBlocks(
        state.nodes.children(),
        state.schema
      );
      const result = next();

      if (result === false) return false;

      return state.transaction.extend(result, (tx) => {
        const afterBlocks = collectLowestInkBlocks(
          tx.nodes.children(),
          tx.schema
        );
        const sel = tx.selection.value();
        let fallbackTargetBlockId: string | undefined;

        if (sel && RangeApi.isRange(sel)) {
          const entry = tx.nodes.above({
            at: sel.anchor.path,
            match: (node) =>
              ElementApi.isElement(node) && typeof node.id === 'string',
          });

          if (
            entry &&
            ElementApi.isElement(entry[0]) &&
            typeof entry[0].id === 'string'
          ) {
            fallbackTargetBlockId = entry[0].id;
          }
        }

        const targetIds = resolveClipboardTargetBlocks(
          payload,
          afterBlocks,
          beforeBlocks,
          fallbackTargetBlockId
        );

        rebindInkClipboardMarks(payload, targetIds, (markInput) =>
          tx.plugin(BaseInkPlugin).add(markInput)
        );
      });
    }),
  ],
}));
