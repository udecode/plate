import {
  InkPlugin as CoreInkPlugin,
  inkMark,
  inkShownMarks,
  type InkDigitizedMode,
  type InkPassage,
  type InkRulerState,
  type InkStrokePlaybackPayload,
  type InkTool,
  type InkViewState,
} from '..';
import {
  decorationFacet,
  domEventFacet,
  type Editor,
  getPluginViewStore,
  type InternalSession,
  lifecycleFacet,
  pluginStoreFacet,
  provide,
  type StateStore,
} from '../../core';
import { getRawSession } from '../../core/commit-pipeline';
import { withReactExtensions } from '../../react/react-facets';
import {
  INK_IMAGE_RENDERER_PORT,
  type InkImageRenderer,
  type InkImagesOptions,
  type InkPassageImages,
} from '../inkImageRendererPort.internal';
import { isValidInkBrush } from '../lib/inkCodec.internal';
import {
  createInitialInkViewState,
  readShownPreview,
} from '../lib/inkRecords.internal';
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
import {
  setInkDrawOverlayActive,
  subscribeInkViewState,
} from './inkLayerHost.internal';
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

const previousTools =
  /*#__PURE__*/
  new WeakMap<object, InkTool>();
const pendingToolClearUnsubs =
  /*#__PURE__*/
  new WeakMap<object, () => void>();
const DEFAULT_TOGGLE_PEN: InkTool = {
  brush: { color: 'currentColor', opacity: 1, size: 2.5 },
  type: 'draw',
};
const DEFAULT_TOGGLE_ERASER: InkTool = { size: 12, type: 'erase' };

export const getInkViewStore = (editor: Editor): StateStore<InkViewState> => {
  const store = getPluginViewStore<InkViewState>(editor, 'ink');
  if (!('tool' in store.snapshot())) store.set(createInitialInkViewState());
  return store;
};

const syncOverlay = (editor: Editor, { tool, hidden }: InkViewState) =>
  setInkDrawOverlayActive(editor, tool !== null && !hidden);

const applyTool = (ed: Editor, tool: InkTool | null) => {
  const store = getInkViewStore(ed);
  const clearPendingToolReset = () => {
    const unsub = pendingToolClearUnsubs.get(ed);

    if (unsub) {
      pendingToolClearUnsubs.delete(ed);
      unsub();
    }
  };

  const current = store.get();

  clearPendingToolReset();
  store.set({
    ...(tool?.type !== 'lasso' && current.picked.length > 0
      ? { picked: [] }
      : {}),
    tool,
  });
  const next = store.get();

  if (tool === null && next.tool !== null) {
    setInkDrawOverlayActive(ed, false);
    const unsub = subscribeInkViewState(ed, () => {
      if (ed.state.readOnly || readShownPreview(ed) !== undefined) {
        return;
      }
      clearPendingToolReset();
      const latest = store.get();
      store.set({
        ...(latest.picked.length > 0 ? { picked: [] } : {}),
        tool: null,
      });
      syncOverlay(ed, store.get());
    });

    pendingToolClearUnsubs.set(ed, unsub);

    return;
  }

  syncOverlay(ed, next);
};

/** React plugin for rendering and editing freehand ink overlays on a document. */
export const InkPlugin =
  /*#__PURE__*/
  withReactExtensions(CoreInkPlugin, () => [
    provide(
      pluginStoreFacet,
      {
        initialState: createInitialInkViewState,
        initialViewState: createInitialInkViewState,
        key: CoreInkPlugin.key,
      },
      { precedence: 'high' }
    ),
    provide(decorationFacet, {
      decorate: createInkStrokeTextDecoration(),
      pluginKey: CoreInkPlugin.key,
    }),
    provide(lifecycleFacet, {
      key: CoreInkPlugin.key,
      mount: ({ editor }) => {
        const ed = editor;
        const rawSession = getRawSession(ed) as InternalSession | undefined;
        if (!rawSession) return undefined;
        const renderer: InkImageRenderer = (passages, options) =>
          renderInkPassageImages(ed, passages, options);
        rawSession.registerPort(INK_IMAGE_RENDERER_PORT, renderer);
        return () => {
          rawSession.unregisterPort(INK_IMAGE_RENDERER_PORT, renderer);
        };
      },
    }),
    provide(domEventFacet, {
      on: {
        keyDown: ({ editor, event }: any) => {
          const ed = editor as Editor;

          return handleInkKeyDown({
            editor: ed,
            event,
            getState: () => getInkViewStore(ed).get(),
            setPicked: (ids) => inkSetPicked(ed, ids),
            setTool: (tool) => inkSetTool(ed, tool),
            swallowEmptyRemoves: true,
            view: ed,
          })
            ? true
            : undefined;
        },
      },
      pluginKey: CoreInkPlugin.key,
    }),
  ]);

/** Adds a DOM-measured anchored ink mark onto `editor` and returns its mark ID or `null`. */
export const inkAddAnchoredMark = (
  editor: Editor,
  input: InkAnchoredMarkInput
): string | null => addAnchoredInkMark(editor, input);

/** Renders PNG data URL snapshots (`inkAlone` and `inkOnText`) for `passages` on `editor`. */
export const inkImages = (
  editor: Editor,
  passages: readonly InkPassage[],
  options: InkImagesOptions
): Promise<ReadonlyArray<InkPassageImages | null>> =>
  renderInkPassageImages(editor, passages, options);

/** Measures the DOM layout geometry of an ink anchor `target` on `editor`. */
export const inkMeasureAnchor = (
  editor: Editor,
  target: InkAnchorTarget,
  options?: InkAnchorMeasureOptions
): InkAnchorLayout | null => measureInkAnchor(editor, target, options);

/** Registers an in-memory stroke playback payload for `blobUri` on `editor`. */
export const inkRegisterStrokePayload = (
  editor: Editor,
  blobUri: string,
  payload: InkStrokePlaybackPayload
): void => {
  registerInkStrokePayload(editor, blobUri, payload);
};

/** Replays visible ink strokes in `editor` with optional timing controls. */
export const inkReplayMarks = (
  editor: Editor,
  options?: InkReplayOptions
): boolean => startInkReplay(editor, options);

/** Resolves the live screen anchor of the active stroke tip in `blockId` at `timeMs`. */
export const inkResolveStrokeTipAnchor = (
  editor: Editor,
  blockId: string,
  timeMs?: number,
  container?: HTMLElement | null
): InkStrokeTipAnchor | null =>
  resolveInkStrokeTipAnchor(editor, blockId, timeMs, container);

/** Sets how digitized ink marks are displayed (`hide` or `ghost`) in `editor`'s view state. */
export const inkSetDigitizedMode = (
  editor: Editor,
  digitizedMode: InkDigitizedMode
): void => {
  const store = getInkViewStore(editor);
  const { picked } = store.get();
  if (digitizedMode === 'hide' && picked.length) {
    const shown = new Set(inkShownMarks(editor).map((mark) => mark.id));
    const kept = picked.filter((id) => shown.has(id));
    if (kept.length !== picked.length) {
      store.set({ digitizedMode, picked: kept });
      return;
    }
  }
  store.set({ digitizedMode });
};

/** Sets whether finger touch input draws ink strokes in `editor`'s view state. */
export const inkSetFingerDraws = (
  editor: Editor,
  fingerDraws: boolean
): void => {
  getInkViewStore(editor).set({ fingerDraws });
};

/** Hides or shows the ink overlay layer in `editor`'s view state. */
export const inkSetHidden = (editor: Editor, hidden: boolean): void => {
  const store = getInkViewStore(editor);
  store.set(
    hidden && store.get().picked.length ? { hidden, picked: [] } : { hidden }
  );
  syncOverlay(editor, store.get());
};

/** Sets the list of ink authors whose marks are hidden in `editor`'s view state. */
export const inkSetHiddenAuthors = (
  editor: Editor,
  authors: readonly string[]
): void => {
  const store = getInkViewStore(editor);
  const hidden = new Set(authors);
  const hiddenAuthors = [...hidden];
  const { picked } = store.get();
  if (hidden.size && picked.length) {
    const kept = picked.filter((id) => {
      const mark = inkMark(editor, id);
      return mark !== undefined && !hidden.has(mark.author);
    });
    if (kept.length !== picked.length) {
      store.set({ hiddenAuthors, picked: kept });
      return;
    }
  }
  store.set({ hiddenAuthors });
};

/** Sets the lasso-picked ink mark IDs in `editor`'s view state. */
export const inkSetPicked = (editor: Editor, ids: readonly string[]): void => {
  getInkViewStore(editor).set({ picked: [...ids] });
};

/** Sets whether ink annotations are included when printing `editor`. */
export const inkSetPrintInk = (editor: Editor, printInk: boolean): void => {
  getInkViewStore(editor).set({ printInk });
};

/** Patches the on-screen ink ruler position, angle, or visibility in `editor`'s view state. */
export const inkSetRuler = (
  editor: Editor,
  patch: Partial<InkRulerState>
): void => {
  const store = getInkViewStore(editor);
  const prev = store.get().ruler;

  store.set({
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
};

/** Binds or clears the blob store used to load stroke-text payloads on `editor`. */
export const inkSetStrokeBlobStore = (
  editor: Editor,
  blobStore: InkStrokeBlobStore | null
): void => {
  setInkStrokeBlobStore(editor, blobStore);
};

/** Sets the current playback timestamp in milliseconds for stroke-text overlays on `editor`. */
export const inkSetStrokePlaybackTime = (
  editor: Editor,
  timeMs: number | null
): void => {
  setInkStrokePlaybackTime(editor, timeMs);
};

/** Attaches or clears an external playback timeline driving stroke-text overlays on `editor`. */
export const inkSetStrokePlaybackTimeline = (
  editor: Editor,
  timeline: InkStrokeTimeline | null,
  options?: InkStrokePlaybackOptions
): void => {
  setInkStrokePlaybackTimeline(editor, timeline, options);
};

/** Activates an ink drawing/erasing/lasso/laser tool (or `null` to exit) in `editor`'s view state. */
export const inkSetTool = (editor: Editor, tool: InkTool | null): boolean => {
  if (
    tool !== null &&
    (editor.state.readOnly ||
      readShownPreview(editor) !== undefined ||
      (tool.type === 'draw' && !isValidInkBrush(tool.brush, true)) ||
      (tool.type === 'erase' &&
        (!Number.isFinite(tool.size) || tool.size <= 0)) ||
      (tool.type === 'laser' &&
        tool.color !== undefined &&
        (typeof tool.color !== 'string' || tool.color.length === 0)))
  ) {
    return false;
  }
  const prior = getInkViewStore(editor).get().tool;

  if (prior !== null && tool !== null && prior.type !== tool.type) {
    previousTools.set(editor, prior);
  }
  applyTool(editor, tool);

  return true;
};

/** Stops any active ink stroke replay animation on `editor`. */
export const inkStopReplay = (editor: Editor): void => {
  stopInkReplay(editor);
};

/** Stores a stroke playback payload into `blobStore`, registers it on `editor`, and returns its blob URI. */
export const inkStoreStrokePayload = (
  editor: Editor,
  blobStore: InkStrokeBlobStore,
  payload: InkStrokePlaybackPayload
): Promise<string> => storeInkStrokePayload(editor, blobStore, payload);

/** Toggles visibility of ink marks authored by `author` in `editor`'s view state. */
export const inkToggleAuthor = (editor: Editor, author: string): void => {
  const current = getInkViewStore(editor).get().hiddenAuthors;

  inkSetHiddenAuthors(
    editor,
    current.includes(author)
      ? current.filter((item) => item !== author)
      : [...current, author]
  );
};

/** Toggles between the current ink tool and the previously active tool in `editor`'s view state. */
export const inkToggleLastTool = (editor: Editor): boolean => {
  const current = getInkViewStore(editor).get().tool;

  if (
    current === null ||
    editor.state.readOnly ||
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
  applyTool(editor, target);

  return true;
};
