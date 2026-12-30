import {
  contributionFacet,
  dataTransferFormatFacet,
  definePlugin,
  domElementSpecFacet,
  draw,
  type Editor,
  editorOf,
  hasPlugin,
  lifecycleFacet,
  type NodeJSON,
  nodeSchema,
  pluginStoreFacet,
  provide,
  recordDelete,
  recordSetSchema,
  renderStaticFacet,
  type Transaction,
} from '../core';
import {
  inkCopy,
  inkDigitized,
  inkDuplicateBlocks,
  inkMark,
  inkMarks,
  inkPassages,
  inkRenderPassageSvg,
  inkRound,
  inkSetDigitized,
  inkShownMarks,
} from './api';
import type { InkAgentRuntime } from './inkImageRendererPort.internal';
import {
  createBaseInkRead,
  type createBaseInkUpdate,
} from './lib/baseInkRuntime.internal';
import {
  buildInkClipboardPayloadFromBlocks,
  collectSelectedInkBlocks,
  INK_CLIPBOARD_MIME,
  serializeInkClipboardPayload,
} from './lib/inkClipboard.internal';
import {
  reconcileRemoteInk,
  reconcileVnextInkLifecycle,
} from './lib/inkLifecycle.internal';
import { advanceInkPlaces } from './lib/inkPlaces.internal';
import {
  COPIES,
  createInitialInkViewState,
  DIGITIZED,
  docValueOf,
  isSafeStructuredValue,
  MARKS,
  referencedCopyIds,
  ROUNDS,
} from './lib/inkRecords.internal';
import { INK_STROKE_TEXT_RECORD_SET } from './lib/inkStrokeText.internal';
import { renderInkDocumentSvgFor } from './lib/inkSvg.internal';
import type {
  InkDocumentSvgOptions,
  InkPassage,
  InkPassageSvg,
  InkPassageSvgOptions,
  InkPoint,
  InkStroke,
} from './types';

export type {
  InkBox,
  InkBrush,
  InkBrushStyle,
  InkCopy,
  InkCopyPlace,
  InkDigitizedMeta,
  InkDigitizedMode,
  InkDirection,
  InkDocumentSvgOptions,
  InkElement,
  InkLine,
  InkMargin,
  InkMark,
  InkMarkBlock,
  InkMarkInput,
  InkPassage,
  InkPassageCluster,
  InkPassageMark,
  InkPassageSvg,
  InkPassageSvgBlockLayout,
  InkPassageSvgLineBox,
  InkPassageSvgOptions,
  InkPassageSvgSuggestion,
  InkPassageWord,
  InkPlaybackStroke,
  InkPoint,
  InkRoundRecord,
  InkRoundStatus,
  InkRulerState,
  InkRun,
  InkSample,
  InkStroke,
  InkStrokePlaybackPayload,
  InkStrokeTextBinding,
  InkStrokeTextBindingInput,
  InkStrokeTextMode,
  InkSubmitRoundOptions,
  InkTool,
  InkViewState,
} from './types';

export { encodeInkStrokePayload } from './lib/inkStrokeText.internal';

/** Pure-JS zero-DOM SVG renderer for an `InkPassage`. */
export function renderInkPassageSvg(
  editor: Editor,
  passage: InkPassage,
  options?: InkPassageSvgOptions
): InkPassageSvg | null {
  return inkRenderPassageSvg(editor, passage, options);
}

/** Pure-JS zero-DOM HTML/SVG renderer for every live ink passage in `editor`. */
export function renderInkDocumentSvg(
  editor: Editor,
  options?: InkDocumentSvgOptions
): string | null {
  return renderInkDocumentSvgFor(editor, createBaseInkRead(editor), options);
}

/** Read methods for inspecting anchored ink marks and passages. */
export type BaseInkReadApi = ReturnType<typeof createBaseInkRead>;
/** Command methods for mutating anchored ink marks and strokes. */
export type BaseInkUpdateCommands = ReturnType<typeof createBaseInkUpdate>;
/** Full read API exposed by the headless ink plugin. */
export type BaseInkApi = BaseInkReadApi & {
  readonly listStrokes: (canvasId: string) => InkStroke[];
  readonly toSvgPath: (points: readonly InkPoint[]) => string;
};
/** Full command set exposed by the headless ink plugin. */
export type BaseInkCommands = BaseInkUpdateCommands & {
  readonly addStroke: (canvasId: string, stroke: InkStroke) => void;
  readonly removeStroke: (canvasId: string, strokeId: string) => void;
};

const INK_AGENT_RUNTIME: InkAgentRuntime =
  /*#__PURE__*/
  Object.freeze({
    copy: inkCopy,
    digitized: inkDigitized,
    mark: inkMark,
    marks: inkMarks,
    passages: inkPassages,
    renderPassageSvg: inkRenderPassageSvg,
    round: inkRound,
    setDigitized: inkSetDigitized,
    shownMarks: inkShownMarks,
  });

/** Headless plugin providing anchored document ink annotations and stroke commands. */
export const InkPlugin = definePlugin({
  build: () => [
    nodeSchema({ type: 'ink', void: true }, 'ink'),
    recordSetSchema(
      {
        names: [COPIES, DIGITIZED, MARKS, ROUNDS, INK_STROKE_TEXT_RECORD_SET],
        prefixes: ['ink:'],
      },
      'ink'
    ),
    provide(domElementSpecFacet, {
      renderer: () =>
        draw({
          attrs: {
            'data-foreign-surface': 'foreign-widget',
            'data-void': 'true',
          },
          tag: 'div',
        }),
      type: 'ink',
    }),
    provide(renderStaticFacet, {
      options: {},
      render: () => '<figure data-ink-canvas="true"></figure>',
      type: 'ink',
    }),
    provide(pluginStoreFacet, {
      initialState: createInitialInkViewState,
      initialViewState: createInitialInkViewState,
      key: 'ink',
    }),
    provide(dataTransferFormatFacet, {
      encode: (slice, state) => {
        const editor = editorOf(state);
        if (!editor) return null;
        const read = createBaseInkRead(editor);
        const marks = read.shownMarks();
        if (!marks.length) return null;
        const blocks = collectSelectedInkBlocks(state, slice.value.children);
        return serializeInkClipboardPayload(
          buildInkClipboardPayloadFromBlocks(marks, read.copy, blocks)
        );
      },
      type: INK_CLIPBOARD_MIME,
    }),
    provide(contributionFacet, {
      id: 'ink.agentRuntime',
      pluginKey: 'ink',
      value: INK_AGENT_RUNTIME,
    }),
    provide(contributionFacet, {
      id: 'ink.documentPassagesExport',
      pluginKey: 'ink',
      value: (editor: Editor, options?: InkDocumentSvgOptions) =>
        createBaseInkRead(editor).documentPassagesExport(options),
    }),
    provide(contributionFacet, {
      id: 'ink.overlayStaticHtml',
      pluginKey: 'ink',
      value: (editor: Editor, html: string, options?: InkDocumentSvgOptions) =>
        createBaseInkRead(editor).overlayStaticHtml(html, options),
    }),
    provide(contributionFacet, {
      id: 'slice.transform',
      pluginKey: 'ink',
      value: Object.freeze({
        afterDuplicate: ({
          cloned,
          editor,
          nodes,
          root,
          tx,
        }: {
          readonly cloned: readonly NodeJSON[];
          readonly editor: Editor;
          readonly nodes: readonly NodeJSON[];
          readonly root: string | undefined;
          readonly tx: Transaction;
        }) => {
          if (root) return;
          if (hasPlugin(editor, 'ink')) {
            inkDuplicateBlocks(tx, nodes, cloned);
          }
        },
      }),
    }),
    provide(lifecycleFacet, {
      key: 'ink',
      mount: ({ editor }) => {
        if (editor.readOnly) return;
        const doc = docValueOf(editor);
        const marks = doc.records?.[MARKS];
        const referenced = referencedCopyIds(marks);
        for (const id of referenced) {
          const copy = doc.records?.[COPIES]?.[id];
          if (
            !isSafeStructuredValue(copy, 64, 100_000, false) ||
            (copy &&
              typeof copy === 'object' &&
              'lines' in copy &&
              Array.isArray(copy.lines) &&
              copy.lines.includes(undefined))
          ) {
            throw new TypeError(
              'Document records must encode to JSON-compatible data.'
            );
          }
        }
        const unusedCopies = Object.keys(doc.records?.[COPIES] ?? {}).filter(
          (id) => !referenced.has(id)
        );
        const orphaned = Object.keys(doc.records?.[DIGITIZED] ?? {}).filter(
          (id) => !marks || !Object.hasOwn(marks, id)
        );
        if (!unusedCopies.length && !orphaned.length) {
          return;
        }
        editor.update(
          (tx) => {
            for (const id of unusedCopies) recordDelete(tx, COPIES, id);
            for (const id of orphaned) recordDelete(tx, DIGITIZED, id);
          },
          { save: false, tags: ['ink:init'] }
        );
      },
      onCommit: ({ editor, receipt }) => {
        advanceInkPlaces(editor, receipt);
        reconcileVnextInkLifecycle(editor, receipt);
        reconcileRemoteInk(editor, receipt);
      },
    }),
  ],
  key: 'ink',
});
export * from './api';
export * from '../timeline';
