import {
  definePlugin,
  type Descendant,
  type Editor,
  type Path,
  type Transaction,
} from '../../core';
import {
  ElementApi,
  type InkSchemaLike,
  inkNanoid,
  schemaIsInline,
} from './headlessCompat.internal';
import {
  createBaseInkRead,
  createBaseInkUpdate,
} from './lib/baseInkRuntime.internal';
import { reconcileVnextInkLifecycle } from './lib/inkLifecycle.internal';
import { advanceInkPlaces } from './lib/inkPlaces.internal';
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
  InkStrokePlaybackPayload,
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

const UTF8_ENCODER = new TextEncoder();

/** Encode an `InkStrokePlaybackPayload` into deterministic UTF-8 bytes for `BlobStore`. */
export function encodeInkStrokePayload(
  payload: InkStrokePlaybackPayload
): Uint8Array {
  return UTF8_ENCODER.encode(JSON.stringify(payload));
}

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
    if (!ElementApi.isElement(node)) continue;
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
  const doc = tx.value();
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
    tx.nodes.set({ id: allocate('el_') }, { at: path });
  }
  for (const [rootName, paths] of missingRoots) {
    const prefix = `el_${rootName.replace(/[^a-zA-Z0-9_-]/g, '_')}_`;

    for (const path of paths) {
      tx.nodes.set({ id: allocate(prefix) }, { at: path, root: rootName });
    }
  }
}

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
    if (ed.read.view.isReadOnly()) return;
    const doc = ed.read.value();
    const schema = ed.read.schema as InkSchemaLike;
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
    if (missing.length === 0) return;
    ed.tx(
      (tx: Transaction) => {
        tx.history.skip();
        ensureInkBlockIdsInTx(tx, true);
      },
      { origin: 'ink:init-ids', save: false }
    );
  },
  api: ({ editor }): BaseInkApi => {
    const ed = editor;
    const read = createBaseInkRead(ed);

    return {
      ...read,
      listStrokes: (canvasId: string): InkStroke[] => {
        const recs = ed.read.records();
        const key = `ink:${canvasId}`;
        const col = Object.hasOwn(recs, key) ? recs[key] : {};

        return Object.values(col) as unknown as InkStroke[];
      },
      toSvgPath: strokeToSvgPath,
    };
  },
  commands: ({ editor }): BaseInkCommands => {
    const ed = editor;

    // Only legacy stroke-canvas commands are declared here; the ink-mark /
    // stroke-text / round methods come from `update` below so both
    // `tx.plugin(BaseInkPlugin).*` and `editor.plugin(BaseInkPlugin).update.*`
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
    },
  },
  reads: (ctx: Record<string, unknown>) =>
    createBaseInkRead(ctx.editor as Editor),
  renderStatic: () => '<figure data-ink-canvas="true"></figure>',
  stateFields: createInitialInkViewState,
  update: (ctx: Record<string, unknown>) =>
    createBaseInkUpdate(ctx.editor as Editor, ctx.tx as Transaction),
});

export { InkPlugin as BaseInkPlugin };
