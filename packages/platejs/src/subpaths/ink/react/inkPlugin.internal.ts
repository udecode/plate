import type { StateStore } from '../../../core';
import { runtimeDecoratorOps } from '../../../dom/mount-decorators';
import {
  BaseInkPlugin,
  type InkDigitizedMode,
  type InkPassage,
  type InkRulerState,
  type InkStrokePlaybackPayload,
  type InkTool,
  type InkViewState,
} from '../../../features/ink';
import { isValidInkBrush } from '../../../features/ink/lib/inkCodec.internal';
import { toReactPlugin } from '../../react';
import {
  addAnchoredInkMark,
  type InkAnchoredMarkInput,
  type InkAnchorLayout,
  type InkAnchorMeasureOptions,
  type InkAnchorTarget,
  measureInkAnchor,
} from './inkAnchor.internal';
import { renderInkPassageImages } from './inkImages.internal';
import { handleInkKeyDown } from './inkInput.internal';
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
  type InkStrokeTimeline,
  type InkStrokeTipAnchor,
  registerInkStrokePayload,
  resolveInkStrokeTipAnchor,
  setInkStrokeBlobStore,
  setInkStrokePlaybackTime,
  setInkStrokePlaybackTimeline,
  storeInkStrokePayload,
} from './inkStrokeText.internal';
import {
  type Editor,
  readShownPreview,
  setInkDrawOverlayActive,
  subscribeEditorViewState,
} from './vnextCompat.internal';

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

type InkReactApi = {
  readonly addAnchoredMark: (input: InkAnchoredMarkInput) => string | null;
  readonly images: (
    passages: readonly InkPassage[],
    options: InkImagesOptions
  ) => Promise<ReadonlyArray<InkPassageImages | null>>;
  readonly measureAnchor: (
    target: InkAnchorTarget,
    options?: InkAnchorMeasureOptions
  ) => InkAnchorLayout | null;
  readonly registerStrokePayload: (
    blobUri: string,
    payload: InkStrokePlaybackPayload
  ) => void;
  readonly replayMarks: (options?: InkReplayOptions) => boolean;
  readonly resolveStrokeTipAnchor: (
    blockId: string,
    timeMs?: number,
    container?: HTMLElement | null
  ) => InkStrokeTipAnchor | null;
  readonly setDigitizedMode: (digitizedMode: InkDigitizedMode) => void;
  readonly setFingerDraws: (fingerDraws: boolean) => void;
  readonly setHidden: (hidden: boolean) => void;
  readonly setHiddenAuthors: (authors: readonly string[]) => void;
  readonly setPicked: (ids: readonly string[]) => void;
  readonly setPrintInk: (printInk: boolean) => void;
  readonly setRuler: (patch: Partial<InkRulerState>) => void;
  readonly setStrokeBlobStore: (blobStore: InkStrokeBlobStore | null) => void;
  readonly setStrokePlaybackTime: (timeMs: number | null) => void;
  readonly setStrokePlaybackTimeline: (
    timeline: InkStrokeTimeline | null,
    options?: InkStrokePlaybackOptions
  ) => void;
  readonly setTool: (tool: InkTool | null) => boolean;
  readonly stopReplay: () => void;
  readonly storeStrokePayload: (
    blobStore: InkStrokeBlobStore,
    payload: InkStrokePlaybackPayload
  ) => Promise<string>;
  readonly toggleAuthor: (author: string) => void;
  readonly toggleLastTool: () => boolean;
};

const previousTools = new WeakMap<object, InkTool>();
const pendingToolClearUnsubs = new WeakMap<object, () => void>();
const DEFAULT_TOGGLE_PEN: InkTool = {
  brush: { color: 'currentColor', opacity: 1, size: 2.5 },
  type: 'draw',
};
const DEFAULT_TOGGLE_ERASER: InkTool = { size: 12, type: 'erase' };

const createDefaultInkViewState = (): InkViewState => ({
  digitizedMode: 'hide',
  fingerDraws: false,
  hidden: false,
  hiddenAuthors: [],
  picked: [],
  printInk: true,
  replaying: false,
  ruler: { angle: 0, visible: false, x: 260, y: 180 },
  tool: null,
});

const buildInkReactApi = (
  ed: Editor,
  vs: StateStore<Record<string, unknown>>
): InkReactApi => {
  const getViewState = (): InkViewState => vs.get() as InkViewState;
  const patchViewState = (patch: Partial<InkViewState>): void => {
    vs.set(patch as Record<string, unknown>);
  };

  const applyHiddenAuthors = (authors: readonly string[]) => {
    const nextHidden = [...new Set(authors)];
    const hiddenSet = new Set(nextHidden);
    const current = getViewState();

    if (hiddenSet.size > 0 && current.picked.length > 0) {
      const readInk = ed.plugin(BaseInkPlugin).read;
      const kept = current.picked.filter((id) => {
        const mark = readInk.mark(id);

        return mark !== undefined && !hiddenSet.has(mark.author);
      });

      patchViewState({
        hiddenAuthors: nextHidden,
        ...(kept.length !== current.picked.length ? { picked: kept } : {}),
      });
    } else {
      patchViewState({ hiddenAuthors: nextHidden });
    }
  };

  const clearPendingToolReset = () => {
    const unsub = pendingToolClearUnsubs.get(ed);

    if (unsub) {
      pendingToolClearUnsubs.delete(ed);
      unsub();
    }
  };

  const applyTool = (tool: InkTool | null) => {
    const current = getViewState();

    clearPendingToolReset();
    patchViewState({
      ...(tool?.type !== 'lasso' && current.picked.length > 0
        ? { picked: [] }
        : {}),
      tool,
    });
    const next = getViewState();

    if (tool === null && next.tool !== null) {
      setInkDrawOverlayActive(ed, false);
      const unsub = subscribeEditorViewState(ed, () => {
        if (ed.read.view.isReadOnly() || readShownPreview(ed) !== undefined) {
          return;
        }
        clearPendingToolReset();
        const latest = getViewState();
        patchViewState({
          ...(latest.picked.length > 0 ? { picked: [] } : {}),
          tool: null,
        });
        const flushed = getViewState();
        setInkDrawOverlayActive(ed, flushed.tool !== null && !flushed.hidden);
      });

      pendingToolClearUnsubs.set(ed, unsub);

      return;
    }

    setInkDrawOverlayActive(ed, next.tool !== null && !next.hidden);
  };

  return {
    addAnchoredMark: (input: InkAnchoredMarkInput): string | null =>
      addAnchoredInkMark(ed, input),
    images: (
      passages: readonly InkPassage[],
      options: InkImagesOptions
    ): Promise<ReadonlyArray<InkPassageImages | null>> =>
      renderInkPassageImages(ed, passages, options),
    measureAnchor: (
      target: InkAnchorTarget,
      options?: InkAnchorMeasureOptions
    ): InkAnchorLayout | null => measureInkAnchor(ed, target, options),
    registerStrokePayload: (
      blobUri: string,
      payload: InkStrokePlaybackPayload
    ): void => registerInkStrokePayload(ed, blobUri, payload),
    replayMarks: (options?: InkReplayOptions): boolean =>
      startInkReplay(ed, options),
    resolveStrokeTipAnchor: (
      blockId: string,
      timeMs?: number,
      container?: HTMLElement | null
    ): InkStrokeTipAnchor | null =>
      resolveInkStrokeTipAnchor(ed, blockId, timeMs, container),
    setDigitizedMode: (digitizedMode: InkDigitizedMode): void => {
      const current = getViewState();

      if (digitizedMode === 'hide' && current.picked.length > 0) {
        const shown = new Set(
          ed
            .plugin(BaseInkPlugin)
            .read.shownMarks()
            .map((mark) => mark.id)
        );
        const kept = current.picked.filter((id) => shown.has(id));

        patchViewState({
          digitizedMode,
          ...(kept.length !== current.picked.length ? { picked: kept } : {}),
        });
      } else {
        patchViewState({ digitizedMode });
      }
    },
    setFingerDraws: (fingerDraws: boolean): void => {
      patchViewState({ fingerDraws });
    },
    setHidden: (hidden: boolean): void => {
      const current = getViewState();

      patchViewState({
        hidden,
        ...(hidden && current.picked.length > 0 ? { picked: [] } : {}),
      });
      const next = getViewState();

      setInkDrawOverlayActive(ed, next.tool !== null && !next.hidden);
    },
    setHiddenAuthors: applyHiddenAuthors,
    setPicked: (ids: readonly string[]): void => {
      patchViewState({ picked: [...ids] });
    },
    setPrintInk: (printInk: boolean): void => {
      patchViewState({ printInk });
    },
    setRuler: (patch: Partial<InkRulerState>): void => {
      const prev = getViewState().ruler;

      patchViewState({
        ruler: {
          angle:
            patch.angle !== undefined
              ? normalizeRulerAngle(patch.angle)
              : prev.angle,
          visible: patch.visible ?? prev.visible,
          x:
            typeof patch.x === 'number' && Number.isFinite(patch.x)
              ? patch.x
              : prev.x,
          y:
            typeof patch.y === 'number' && Number.isFinite(patch.y)
              ? patch.y
              : prev.y,
        },
      });
    },
    setStrokeBlobStore: (blobStore: InkStrokeBlobStore | null): void =>
      setInkStrokeBlobStore(ed, blobStore),
    setStrokePlaybackTime: (timeMs: number | null): void =>
      setInkStrokePlaybackTime(ed, timeMs),
    setStrokePlaybackTimeline: (
      timeline: InkStrokeTimeline | null,
      options?: InkStrokePlaybackOptions
    ): void => setInkStrokePlaybackTimeline(ed, timeline, options),
    setTool: (tool: InkTool | null): boolean => {
      if (
        tool !== null &&
        (ed.read.view.isReadOnly() ||
          readShownPreview(ed) !== undefined ||
          (tool.type === 'draw' && !isValidInkBrush(tool.brush, true)) ||
          (tool.type === 'erase' &&
            (!Number.isFinite(tool.size) || tool.size <= 0)) ||
          (tool.type === 'laser' &&
            tool.color !== undefined &&
            (typeof tool.color !== 'string' || tool.color.length === 0)))
      ) {
        return false;
      }
      const prior = getViewState().tool;

      if (prior !== null && tool !== null && prior.type !== tool.type) {
        previousTools.set(ed, prior);
      }
      applyTool(tool);

      return true;
    },
    stopReplay: (): void => {
      stopInkReplay(ed);
    },
    storeStrokePayload: (
      blobStore: InkStrokeBlobStore,
      payload: InkStrokePlaybackPayload
    ): Promise<string> => storeInkStrokePayload(ed, blobStore, payload),
    toggleAuthor: (author: string): void => {
      const current = getViewState().hiddenAuthors;

      applyHiddenAuthors(
        current.includes(author)
          ? current.filter((item) => item !== author)
          : [...current, author]
      );
    },
    toggleLastTool: (): boolean => {
      const current = getViewState().tool;

      if (
        current === null ||
        ed.read.view.isReadOnly() ||
        readShownPreview(ed) !== undefined
      ) {
        return false;
      }

      const saved = previousTools.get(ed);
      const target =
        saved && saved.type !== current.type
          ? saved
          : current.type === 'erase'
            ? DEFAULT_TOGGLE_PEN
            : DEFAULT_TOGGLE_ERASER;

      previousTools.set(ed, current);
      applyTool(target);

      return true;
    },
  };
};

// Use function-form `.extend(...)` so `evaluatePluginSpec` runs `api` with
// `fullCtx` (which carries the per-view `viewStore`), rather than `isBase` `ctx`
// (which only carries shared `state`).
const ReactInkTyped = BaseInkPlugin.extend<
  Record<never, never>,
  Record<never, never>,
  InkReactApi,
  InkViewState
>({
  slots: { runtimeDecorators: runtimeDecoratorOps },
  decorate: createInkStrokeTextDecoration(),
  initialState: createDefaultInkViewState,
  initialViewState: createDefaultInkViewState,
  stateFields: createDefaultInkViewState,
});

const ReactInkBase = (
  ReactInkTyped.extend as (
    ext: (ctx: any) => Record<string, unknown>
  ) => typeof ReactInkTyped
)((extCtx: any) => ({
  api: (apiCtx: any): InkReactApi => {
    const ed = (apiCtx.editor ?? extCtx.editor) as Editor;
    const vs = (apiCtx.viewStore ??
      extCtx.viewStore ??
      apiCtx.state) as StateStore<Record<string, unknown>>;

    return buildInkReactApi(ed, vs);
  },
  on: {
    keyDown: ({ api, editor, event }: any) => {
      const ed = editor as Editor;

      return handleInkKeyDown({
        editor: ed,
        event,
        getState: () => ed.plugin(InkPlugin).viewStore.get(),
        setPicked: api.setPicked,
        setTool: api.setTool,
        swallowEmptyRemoves: true,
        view: ed,
      })
        ? true
        : undefined;
    },
  },
}));

/** React plugin for rendering and editing freehand ink overlays on a document. */
export const InkPlugin = toReactPlugin(ReactInkBase);
