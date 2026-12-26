import {
  capabilityFacet,
  childrenGet,
  commitListener,
  contributionFacet,
  correctionFacet,
  dataTransferFormatFacet,
  definePlugin,
  type Descendant,
  domElementSpecFacet,
  type Editor,
  hasPlugin,
  InsertData,
  isElementNode,
  lifecycleFacet,
  nodeSchema,
  nodesSet,
  override,
  type Path,
  pluginStoreFacet,
  provide,
  readStateOf,
  recordDelete,
  recordSetSchema,
  renderStaticFacet,
  slotFacet,
  type Transaction,
  valueGet,
  writeClipboardSelection,
} from '../../core';
import { localAnnotationChecks } from '../../core/commit-pipeline';
import { inkValidators, isInkWrite } from '../../core/ink-admission';
import { nanoid as inkNanoid } from '../../core/nanoid';
import { isSafeStructuredValue } from '../../core/step-validate';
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
import {
  INK_AGENT_PORT,
  type InkAgentRuntime,
} from './inkImageRendererPort.internal';
import {
  addedInkSteps,
  createBaseInkRead,
  createBaseInkUpdate,
} from './lib/baseInkRuntime.internal';
import {
  collectLowestInkBlocks,
  parseInkClipboardPayload,
  rebindInkClipboardMarks,
  resolveClipboardTargetBlocks,
  buildInkClipboardPayloadFromBlocks,
  collectSelectedInkBlocks,
  INK_CLIPBOARD_MIME,
  serializeInkClipboardPayload,
} from './lib/inkClipboard.internal';
import {
  COPIES,
  DIGITIZED,
  type InkSchemaLike,
  MARKS,
  readEditorAuthor,
  referencedCopyIds,
  ROUNDS,
  schemaIsInline,
} from './lib/inkCodec.internal';
import {
  reconcileRemoteInk,
  reconcileVnextInkLifecycle,
} from './lib/inkLifecycle.internal';
import { advanceInkPlaces } from './lib/inkPlaces.internal';
import { INK_STROKE_TEXT_RECORD_SET } from './lib/inkStrokeText.internal';
import { validateSuggestedInk } from './lib/inkSuggest.internal';
import {
  renderInkDocumentSvgFor,
  renderInkPassageSvgFor,
} from './lib/inkSvg.internal';
import type {
  InkDocumentSvgOptions,
  InkPassage,
  InkPassageSvg,
  InkPassageSvgOptions,
  InkPoint,
  InkStroke,
  InkViewState,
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

/**
 * Zero-DOM SVG path serializer for ink strokes.
 */
export function strokeToSvgPath(points: readonly InkPoint[]): string {
  const valid: InkPoint[] = [];

  for (const pt of points) {
    if (
      pt &&
      typeof pt.x === 'number' &&
      typeof pt.y === 'number' &&
      Number.isFinite(pt.x) &&
      Number.isFinite(pt.y)
    ) {
      valid.push(pt);
    }
  }
  if (valid.length === 0) return '';
  let d = `M ${valid[0].x} ${valid[0].y}`;

  for (let i = 1; i < valid.length; i += 1) {
    d += ` L ${valid[i].x} ${valid[i].y}`;
  }

  return d;
}

export { encodeInkStrokePayload } from './lib/inkStrokeText.internal';

/** Pure-JS zero-DOM SVG renderer for an `InkPassage`. */
export function renderInkPassageSvg(
  editor: Editor,
  passage: InkPassage,
  options?: InkPassageSvgOptions
): InkPassageSvg | null {
  return renderInkPassageSvgFor(
    editor,
    createBaseInkRead(editor),
    passage,
    options
  );
}

/** Pure-JS zero-DOM HTML/SVG renderer for every live ink passage in `editor`. */
export function renderInkDocumentSvg(
  editor: Editor,
  options?: InkDocumentSvgOptions
): string | null {
  return renderInkDocumentSvgFor(editor, createBaseInkRead(editor), options);
}

function createInitialInkViewState(): InkViewState {
  return {
    digitizedMode: 'hide',
    fingerDraws: false,
    hidden: false,
    hiddenAuthors: [],
    picked: [],
    printInk: true,
    replaying: false,
    ruler: { angle: 0, visible: false, x: 260, y: 180 },
    tool: null,
  };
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

function collectMissingOrDuplicateBlockIds(
  nodes: readonly Descendant[],
  schema: InkSchemaLike,
  seen: Set<string>,
  missing: Path[],
  prefix: Path = []
): void {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    if (schemaIsInline(schema, node)) continue;
    const path = [...prefix, i];
    const { id } = node as { readonly id?: unknown };
    if (typeof id === 'string' && id.length > 0 && !seen.has(id)) {
      seen.add(id);
    } else {
      missing.push(path);
    }
    if (node.children.length > 0) {
      collectMissingOrDuplicateBlockIds(
        node.children,
        schema,
        seen,
        missing,
        path
      );
    }
  }
}

function ensureInkBlockIdsInTx(tx: Transaction, deterministic: boolean): void {
  const schema = tx.schema as InkSchemaLike;
  const doc = tx.getValue();
  const seen = new Set<string>();
  const missingMain: Path[] = [];

  collectMissingOrDuplicateBlockIds(doc.children, schema, seen, missingMain);

  const missingRoots: Array<readonly [root: string, paths: Path[]]> = [];

  if (doc.roots) {
    for (const [rootName, rootNodes] of Object.entries(doc.roots)) {
      if (!Array.isArray(rootNodes)) continue;
      const paths: Path[] = [];

      collectMissingOrDuplicateBlockIds(rootNodes, schema, seen, paths);
      if (paths.length > 0) missingRoots.push([rootName, paths]);
    }
  }

  if (missingMain.length === 0 && missingRoots.length === 0) return;

  let seq = 1;
  const allocate = (prefix: string): string => {
    if (deterministic) {
      while (seen.has(`${prefix}${seq.toString(36)}`)) seq += 1;
      const next = `${prefix}${seq.toString(36)}`;

      seen.add(next);
      seq += 1;

      return next;
    }
    let next = `${prefix}${inkNanoid(8)}`;

    while (seen.has(next)) next = `${prefix}${inkNanoid(8)}`;
    seen.add(next);

    return next;
  };

  for (const path of missingMain) {
    nodesSet(tx, { id: allocate('el_') }, { at: path });
  }
  for (const [rootName, paths] of missingRoots) {
    const prefix = `el_${rootName.replace(/[^a-zA-Z0-9_-]/g, '_')}_`;

    for (const path of paths) {
      nodesSet(tx, { id: allocate(prefix) }, { at: path, root: rootName });
    }
  }
}

const inkCorrectionLastStepCount = new WeakMap<Transaction, number>();

const INK_AGENT_CAP_ID =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.ink.agentRuntime');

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
    recordSetSchema({
      names: [COPIES, DIGITIZED, MARKS, ROUNDS, INK_STROKE_TEXT_RECORD_SET],
      pluginKey: 'ink',
      prefixes: ['ink:'],
    }),
    provide(domElementSpecFacet, {
      renderer: () => ({
        foreignSurface: 'foreign-widget',
        tag: 'div',
        void: true,
        widget: true,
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
    provide(slotFacet, {
      component: [
        { feature: 'writeClipboardSelection', intent: writeClipboardSelection },
      ],
      name: 'inputStages',
      pluginKey: 'ink',
    }),
    provide(dataTransferFormatFacet, {
      encode: ({ editor, slice }) => {
        const read = createBaseInkRead(editor);
        const marks = read.shownMarks();
        if (!marks.length) return null;
        const rawSlice = slice as
          | {
              content?: readonly Descendant[];
              fragment?: readonly Descendant[];
            }
          | readonly Descendant[]
          | undefined;
        const nodes =
          rawSlice && typeof rawSlice === 'object' && 'content' in rawSlice
            ? rawSlice.content
            : rawSlice && typeof rawSlice === 'object' && 'fragment' in rawSlice
              ? rawSlice.fragment
              : Array.isArray(rawSlice)
                ? rawSlice
                : [];
        const blocks = collectSelectedInkBlocks(editor, nodes ?? []);
        return serializeInkClipboardPayload(
          buildInkClipboardPayloadFromBlocks(marks, read.copy, blocks)
        );
      },
      mimeType: INK_CLIPBOARD_MIME,
      scope: 'document',
    }),
    provide(capabilityFacet, {
      createSessionState: (host) => {
        host.registerPort(INK_AGENT_PORT, INK_AGENT_RUNTIME);
        return { api: undefined, state: undefined };
      },
      hookMask: 0,
      id: INK_AGENT_CAP_ID,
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
          readonly cloned: readonly Descendant[];
          readonly editor: Editor;
          readonly nodes: readonly Descendant[];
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
        if (editor.state.readOnly) return;
        const doc = valueGet(editor);
        const schema = editor.state.schema as InkSchemaLike;
        inkValidators.set(editor.state.schema, (value, writes, actor) =>
          validateSuggestedInk(schema, value, writes, actor)
        );
        localAnnotationChecks.set(
          editor,
          ({ before, steps, meta, replaced }) =>
            !replaced &&
            !meta.effects &&
            !meta.__hasFieldChanges &&
            !meta.__hasStoredMarksChange &&
            steps.every(isInkWrite) &&
            steps.every(
              (step) => addedInkSteps.has(step) && step.prev === undefined
            ) &&
            validateSuggestedInk(
              schema,
              before,
              steps,
              readEditorAuthor(editor)
            )
        );
        const seen = new Set<string>();
        const missing: Path[] = [];

        collectMissingOrDuplicateBlockIds(doc.children, schema, seen, missing);
        if (doc.roots) {
          for (const rootNodes of Object.values(doc.roots)) {
            if (Array.isArray(rootNodes)) {
              collectMissingOrDuplicateBlockIds(
                rootNodes,
                schema,
                seen,
                missing
              );
            }
          }
        }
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
        if (missing.length === 0 && !unusedCopies.length && !orphaned.length) {
          return;
        }
        editor.tx(
          (tx: Transaction) => {
            tx.history.skip();
            if (missing.length) ensureInkBlockIdsInTx(tx, true);
            for (const id of unusedCopies) recordDelete(tx, COPIES, id);
            for (const id of orphaned) recordDelete(tx, DIGITIZED, id);
          },
          { origin: 'ink:init', save: false }
        );
      },
    }),
    provide(correctionFacet, {
      correct: ({ editor, tx }) => {
        if (inkCorrectionLastStepCount.get(tx) === tx.steps.length) return;
        if (!tx.tags?.has?.('historic') && !tx.tags?.has?.('collaboration')) {
          ensureInkBlockIdsInTx(tx, false);
        }
        reconcileVnextInkLifecycle(editor, tx);
        inkCorrectionLastStepCount.set(tx, tx.steps.length);
      },
      pluginKey: 'ink',
    }),
    provide(commitListener, ({ commit, editor }) => {
      advanceInkPlaces(editor, commit);
      reconcileRemoteInk(editor, commit);
    }),
    override(InsertData, ({ input, next, tx }) => {
      const raw = input?.getData?.(INK_CLIPBOARD_MIME);
      const payload = typeof raw === 'string' && parseInkClipboardPayload(raw);
      if (!payload) return next();

      const before = collectLowestInkBlocks(childrenGet(tx), tx.schema);
      const inserted = next();
      if (!inserted) return inserted;

      ensureInkBlockIdsInTx(tx, false);
      const after = collectLowestInkBlocks(childrenGet(tx), tx.schema);
      const targets = resolveClipboardTargetBlocks(payload, after, before);
      const { editor } = readStateOf(tx);
      if (editor && targets.some(Boolean)) {
        const ink = createBaseInkUpdate(editor, tx);
        rebindInkClipboardMarks(payload, targets, ink.add);
      }
      return inserted;
    }),
  ],
  key: 'ink',
});
export * from './api';
export * from '../../timeline';
