import {
  definePlugin,
  type Descendant,
  type Editor,
  type Path,
  type Transaction,
  isElementNode,
  childrenGet,
  recordsGet,
  valueGet,
  nodesSet,
} from '../../core';
import { localAnnotationChecks } from '../../core/commit-pipeline';
import { inkValidators, isInkWrite } from '../../core/ink-admission';
import { isSafeStructuredValue } from '../../core/step-validate';
import { inkDuplicateBlocks } from './api';
import {
  type InkSchemaLike,
  inkNanoid,
  readEditorAuthor,
  schemaIsInline,
} from './headlessCompat.internal';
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
  MARKS,
  referencedCopyIds,
} from './lib/inkCodec.internal';
import {
  reconcileRemoteInk,
  reconcileVnextInkLifecycle,
} from './lib/inkLifecycle.internal';
import { advanceInkPlaces } from './lib/inkPlaces.internal';
import { validateSuggestedInk } from './lib/inkSuggest.internal';
import {
  renderInkDocumentSvgFor,
  renderInkPassageSvgFor,
} from './lib/inkSvg.internal';
import type {
  InkDocumentSvgOptions,
  InkElement,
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

const inkTransfer = {
  dataTransferFormats: [
    {
      encode: ({
        editor,
        slice,
      }: {
        editor: Editor;
        slice:
          | {
              content?: readonly Descendant[];
              fragment?: readonly Descendant[];
            }
          | readonly Descendant[];
      }) => {
        const read = createBaseInkRead(editor);
        const marks = read.shownMarks();
        if (!marks.length) return null;
        const nodes =
          'content' in slice
            ? slice.content
            : 'fragment' in slice
              ? slice.fragment
              : Array.isArray(slice)
                ? slice
                : [];
        const blocks = collectSelectedInkBlocks(editor, nodes ?? []);
        return serializeInkClipboardPayload(
          buildInkClipboardPayloadFromBlocks(marks, read.copy, blocks)
        );
      },
      mimeType: INK_CLIPBOARD_MIME,
      scope: 'document',
    },
  ],
};

/** Headless plugin providing anchored document ink annotations and stroke commands. */
export const InkPlugin = definePlugin<
  'ink',
  Record<never, never>,
  InkElement,
  BaseInkCommands,
  BaseInkApi,
  InkViewState
>({
  activate: ({ editor }) => {
    const ed = editor as Editor;
    if (ed.state.readOnly) return;
    const doc = valueGet(ed);
    const schema = ed.state.schema as InkSchemaLike;
    inkValidators.set(ed.kit.schema, (value, writes, actor) =>
      validateSuggestedInk(schema, value, writes, actor)
    );
    localAnnotationChecks.set(
      ed,
      ({ before, steps, meta, replaced }) =>
        !replaced &&
        !meta.effects &&
        !meta.__hasFieldChanges &&
        !meta.__hasStoredMarksChange &&
        steps.every(isInkWrite) &&
        steps.every(
          (step) => addedInkSteps.has(step) && step.prev === undefined
        ) &&
        validateSuggestedInk(schema, before, steps, readEditorAuthor(ed))
    );
    const seen = new Set<string>();
    const missing: Path[] = [];

    collectMissingOrDuplicateBlockIds(doc.children, schema, seen, missing);
    if (doc.roots) {
      for (const rootNodes of Object.values(doc.roots)) {
        if (Array.isArray(rootNodes)) {
          collectMissingOrDuplicateBlockIds(rootNodes, schema, seen, missing);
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
    ed.tx(
      (tx: Transaction) => {
        tx.history.skip();
        if (missing.length) ensureInkBlockIdsInTx(tx, true);
        for (const id of unusedCopies) tx.records.drop(COPIES, id);
        for (const id of orphaned) tx.records.drop(DIGITIZED, id);
      },
      { origin: 'ink:init', save: false }
    );
  },
  commands: ({ editor }): BaseInkCommands => {
    const ed = editor;

    // Only legacy stroke-canvas commands are declared here; the ink-mark /
    // stroke-text / round methods come from `update` below so both
    // Standalone ink transaction and editor mutation helpers
    // run directly against the active transaction without nested `editor.tx`.
    return {
      addStroke: (canvasId: string, stroke: InkStroke) => {
        ed.tx((tx) => {
          tx.setRecord(`ink:${canvasId}`, stroke.id, stroke);
        });
      },
      removeStroke: (canvasId: string, strokeId: string) => {
        ed.tx((tx) => {
          tx.deleteRecord(`ink:${canvasId}`, strokeId);
        });
      },
    } as unknown as BaseInkCommands;
  },
  ...inkTransfer,
  contributions: [
    Object.freeze({
      point: Object.freeze({ id: 'slice.transform' }),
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
          if (editor.kit.pluginsByKey.has('ink')) {
            inkDuplicateBlocks(tx, nodes, cloned);
          }
        },
      }),
    }),
  ],
  dom: {
    element: () => ({
      foreignSurface: 'foreign-widget',
      tag: 'div',
      void: true,
      widget: true,
    }),
  },
  initialState: createInitialInkViewState,
  initialViewState: createInitialInkViewState,
  key: 'ink',
  node: { type: 'ink', void: true },
  normalize: ({ editor, tx }: { editor: any; tx: any }) => {
    if (!tx.tags?.has?.('historic') && !tx.tags?.has?.('collaboration')) {
      ensureInkBlockIdsInTx(tx as Transaction, false);
    }
    reconcileVnextInkLifecycle(editor, tx);
  },
  on: {
    commit: ({ commit, editor }: { commit: any; editor: any }) => {
      advanceInkPlaces(editor, commit);
      reconcileRemoteInk(editor, commit);
    },
  },
  reads: (ctx: Record<string, unknown>) =>
    createBaseInkRead(ctx.editor as Editor),
  renderStatic: () => '<figure data-ink-canvas="true"></figure>',
  stateFields: createInitialInkViewState,
  update: (ctx: Record<string, unknown>) => {
    const editor = ctx.editor as Editor;
    const tx = ctx.tx as Transaction;
    const update = createBaseInkUpdate(editor, tx);
    return {
      ...update,
      duplicateBlocks: (
        source: readonly Descendant[],
        destination: readonly Descendant[]
      ) => {
        const read = createBaseInkRead(editor);
        const payload = buildInkClipboardPayloadFromBlocks(
          read.shownMarks(),
          read.copy,
          collectLowestInkBlocks(source, tx.schema)
        );
        if (!payload) return;
        const targets = collectLowestInkBlocks(destination, tx.schema);
        rebindInkClipboardMarks(
          payload,
          targets.map((block) => block.id),
          update.add
        );
      },
    };
  },
}).extend(() => ({
  api: ({ editor }): BaseInkApi => {
    const ed = editor;
    const read = createBaseInkRead(ed);

    return {
      ...read,
      listStrokes: (canvasId: string): InkStroke[] => {
        const recs = recordsGet(ed);
        const key = `ink:${canvasId}`;
        const col = Object.hasOwn(recs, key) ? recs[key] : {};

        return Object.values(col) as unknown as InkStroke[];
      },
      toSvgPath: strokeToSvgPath,
    };
  },
  commands: ({ around }) => [
    around('insertData', ({ editor, input, next, state }) => {
      const raw = input?.getData?.(INK_CLIPBOARD_MIME);
      const payload = typeof raw === 'string' && parseInkClipboardPayload(raw);
      if (!payload) return next();

      const before = collectLowestInkBlocks(
        childrenGet(editor),
        editor.state.schema
      );
      const inserted = next();
      if (inserted === false) return inserted;

      const after = collectLowestInkBlocks(
        childrenGet(editor),
        editor.state.schema
      );
      const targets = resolveClipboardTargetBlocks(payload, after, before);
      if (targets.some(Boolean)) {
        state.transaction.extend(editor.lastCommit(), (tx) => {
          const ink = createBaseInkUpdate(editor, tx);
          rebindInkClipboardMarks(payload, targets, ink.add);
        });
      }
      return inserted;
    }),
  ],
}));

export { InkPlugin as BaseInkPlugin };
export * from './api';
export * from '../../timeline';
