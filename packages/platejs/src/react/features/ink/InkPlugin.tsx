import { txLocate } from '../../../core';
import { NodeApi, readShownPreview } from '../../../facade';
import {
  BaseInkPlugin,
  type InkDigitizedMode,
  type InkPassage,
  type InkTool,
} from '../../../features/ink/lib';
import { toReactPlugin } from '../../core';
import { isImeConfirmKeyEvent } from '../../utils/dispatchPlateShortcut.internal';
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
import {
  createInkStrokeTextDecoration,
  type InkStrokeBlobStore,
  type InkStrokePlaybackOptions,
  type InkStrokePlaybackPayload,
  type InkStrokeTextBinding,
  type InkStrokeTextBindingInput,
  type InkStrokeTextMode,
  type InkStrokeTimeline,
  type InkStrokeTipAnchor,
  inkStrokeTextBindingIndex,
  inkStrokeTextBindingsIndex,
  inkStrokeTextByBlockIndex,
  inkStrokeTextRecordSet,
  inkStrokeTextRecords,
  isInkStrokeBlobUri,
  registerInkStrokePayload,
  resolveInkStrokeTipAnchor,
  setInkStrokeBlobStore,
  setInkStrokePlaybackTime,
  setInkStrokePlaybackTimeline,
  storeInkStrokePayload,
} from './InkStrokeText';

export type {
  InkAnchoredMarkInput,
  InkAnchoredSample,
  InkAnchorLayout,
  InkAnchorMeasureOptions,
  InkAnchorTarget,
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
  dependencies: [inkStrokeTextRecords],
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
              tool.brush.color.length === 0))
        ) {
          return false;
        }
      }
      viewStore.set((draft) => {
        draft.tool = tool;
        if (tool?.type !== 'lasso' && draft.picked.length) draft.picked = [];
      });

      return true;
    },
  }),
  read: ({ state }) => ({
    /** Resolved stroke-backed editable text binding for `blockId`, or `null`. */
    strokeText: (blockId: string): InkStrokeTextBinding | null =>
      state.index(inkStrokeTextBindingIndex, blockId),
    /** Every active stroke-backed editable text binding in the document. */
    strokeTexts: (): readonly InkStrokeTextBinding[] =>
      state.index(inkStrokeTextBindingsIndex),
  }),
  update: ({ tx }) => ({
    /** Bind content-addressed stroke-playback geometry to an editable text block. */
    bindStrokeText: txLocate(
      false,
      (input: InkStrokeTextBindingInput): string => {
        if (!isInkStrokeBlobUri(input.blobUri)) {
          throw new TypeError(
            `bindStrokeText expected a blob:<64-hex> URI, received "${input.blobUri}".`
          );
        }
        if (!Number.isFinite(input.startMs) || !Number.isFinite(input.endMs)) {
          throw new RangeError(
            'bindStrokeText requires finite startMs and endMs.'
          );
        }

        const entry = tx.nodes.byId(input.blockId);

        if (!entry) {
          throw new Error(
            `bindStrokeText could not find block "${input.blockId}".`
          );
        }

        const textSnapshot = input.textSnapshot ?? NodeApi.string(entry.node);
        const id = input.id ?? input.blockId;

        tx.records.put(inkStrokeTextRecordSet, id, {
          blockId: input.blockId,
          blobUri: input.blobUri,
          endMs: input.endMs,
          mode: input.mode ?? 'stroke',
          startMs: input.startMs,
          textSnapshot,
        });

        return id;
      }
    ),
    /** Switch a bound text block between `'stroke'` and `'text'` display modes. */
    setStrokeTextMode: txLocate(
      false,
      (blockId: string, mode: InkStrokeTextMode): boolean => {
        const ids = tx.index(inkStrokeTextByBlockIndex, blockId);
        const recordId = ids[0];

        if (!recordId) return false;

        tx.records.patch(inkStrokeTextRecordSet, recordId, {
          set: { mode },
        });

        return true;
      }
    ),
    /** Remove every stroke-backed text binding attached to `blockId`. */
    unbindStrokeText: txLocate(false, (blockId: string): boolean => {
      const ids = tx.index(inkStrokeTextByBlockIndex, blockId);

      if (ids.length === 0) return false;
      for (const id of ids) tx.records.drop(inkStrokeTextRecordSet, id);

      return true;
    }),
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
        isImeConfirmKeyEvent(event.nativeEvent)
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
        if (!removes && hasActiveTool) {
          heldKeys.set(editor, event.key);
          api.setTool(null);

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
}));
