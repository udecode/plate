import {
  type Descendant,
  type Editor,
  recordsGet,
  type Transaction,
} from '../../core';
import { getTxScope } from '../../core/scope-coords';
import { getTxDraft, TX_SURFACE_EDITOR } from '../../core/tx-internal';
import {
  createBaseInkRead,
  createBaseInkUpdate,
} from './lib/baseInkRuntime.internal';
import {
  buildInkClipboardPayloadFromBlocks,
  collectLowestInkBlocks,
  rebindInkClipboardMarks,
} from './lib/inkClipboard.internal';
import {
  type renderInkDocumentPassagesFor,
  renderInkPassageSvgFor,
} from './lib/inkSvg.internal';
import type {
  InkBrush,
  InkCopy,
  InkCopyPlace,
  InkDigitizedMeta,
  InkDocumentSvgOptions,
  InkMark,
  InkMarkInput,
  InkPassage,
  InkPassageSvg,
  InkPassageSvgOptions,
  InkPoint,
  InkRoundRecord,
  InkStroke,
  InkStrokeTextBinding,
  InkStrokeTextBindingInput,
  InkStrokeTextMode,
  InkSubmitRoundOptions,
} from './types';

const isInkEditor = (target: Editor | Transaction): target is Editor =>
  'tx' in target && typeof target.tx === 'function';

const resolveInkTarget = (
  target: Editor | Transaction
): { readonly editor: Editor; readonly tx?: Transaction } => {
  if (isInkEditor(target)) {
    return { editor: target };
  }
  const editor =
    getTxScope(target)?.txEditor ??
    (target as unknown as Record<symbol, Editor | undefined>)[
      TX_SURFACE_EDITOR
    ] ??
    (getTxDraft(target)?.params.editor as Editor | undefined);
  if (!editor) {
    throw new Error('Transaction is not bound to an editor.');
  }
  return { editor, tx: target };
};

const runInkTx = <T>(
  target: Editor | Transaction,
  fn: (editor: Editor, tx: Transaction) => T
): T => {
  const { editor, tx } = resolveInkTarget(target);
  if (tx) return fn(editor, tx);
  let out!: T;
  editor.tx((innerTx) => {
    out = fn(editor, innerTx);
  });
  return out;
};

/** Returns whether the current author can remove ink mark `id` on `editor`. */
export const inkCanRemoveMark = (editor: Editor, id: string): boolean =>
  createBaseInkRead(editor).canRemoveMark(id);

/** Reads the saved anchor text copy `id` on `editor`, if present. */
export const inkCopy = (editor: Editor, id: string): InkCopy | undefined =>
  createBaseInkRead(editor).copy(id);

/** Returns digitization metadata for ink mark `id` on `editor`, if digitized. */
export const inkDigitized = (
  editor: Editor,
  id: string
): InkDigitizedMeta | undefined => createBaseInkRead(editor).digitized(id);

/** Exports all live ink passages in `editor` as SVG document passage bundles. */
export const inkDocumentPassagesExport = (
  editor: Editor,
  options?: InkDocumentSvgOptions
): ReturnType<typeof renderInkDocumentPassagesFor> =>
  createBaseInkRead(editor).documentPassagesExport(options);

/** Renders every live ink passage in `editor` into a standalone HTML/SVG document string. */
export const inkDocumentSvg = (
  editor: Editor,
  options?: InkDocumentSvgOptions
): string | null => createBaseInkRead(editor).documentSvg(options);

/** Lists all stored legacy ink strokes for `canvasId` on `editor`. */
export const inkListStrokes = (
  editor: Editor,
  canvasId: string
): InkStroke[] => {
  const recs = recordsGet(editor);
  const key = `ink:${canvasId}`;
  const col = Object.hasOwn(recs, key) ? recs[key] : {};
  return Object.values(col) as unknown as InkStroke[];
};

/** Returns currently live (aligned and shown) ink marks on `editor`. */
export const inkLiveMarks = (editor: Editor): readonly InkMark[] =>
  createBaseInkRead(editor).liveMarks();

/** Looks up a decoded ink mark by `id` on `editor`. */
export const inkMark = (editor: Editor, id: string): InkMark | undefined =>
  createBaseInkRead(editor).mark(id);

/** Returns all stored ink marks on `editor`. */
export const inkMarks = (editor: Editor): readonly InkMark[] =>
  createBaseInkRead(editor).marks();

/** Overlays live ink SVG annotations onto static HTML rendered from `editor`. */
export const inkOverlayStaticHtml = (
  editor: Editor,
  html: string,
  options?: InkDocumentSvgOptions
): string => createBaseInkRead(editor).overlayStaticHtml(html, options);

/** Groups ink marks `ids` into ordered anchored text passages on `editor`. */
export const inkPassages = (
  editor: Editor,
  ids: readonly string[]
): readonly InkPassage[] => createBaseInkRead(editor).passages(ids);

/** Resolves the live document placement of saved ink copy `copyId` on `editor`. */
export const inkPlace = (
  editor: Editor,
  copyId: string
): InkCopyPlace | undefined => createBaseInkRead(editor).place(copyId);

/** Renders a single `InkPassage` into a pure-JS zero-DOM SVG payload on `editor`. */
export const inkRenderPassageSvg = (
  editor: Editor,
  passage: InkPassage,
  options?: InkPassageSvgOptions
): InkPassageSvg | null =>
  renderInkPassageSvgFor(editor, createBaseInkRead(editor), passage, options);

/** Looks up a submitted ink digitization round record by `id` on `editor`. */
export const inkRound = (
  editor: Editor,
  id: string
): InkRoundRecord | undefined => createBaseInkRead(editor).round(id);

/** Lists all ink digitization round records on `editor` in chronological order. */
export const inkRounds = (editor: Editor): readonly InkRoundRecord[] =>
  createBaseInkRead(editor).rounds();

/** Returns ink marks currently visible (excluding hidden/digitized marks) on `editor`. */
export const inkShownMarks = (editor: Editor): readonly InkMark[] =>
  createBaseInkRead(editor).shownMarks();

/** Reads the stroke-text playback binding for `blockId` on `editor`, or `null`. */
export const inkStrokeText = (
  editor: Editor,
  blockId: string
): InkStrokeTextBinding | null => createBaseInkRead(editor).strokeText(blockId);

/** Lists all stroke-text playback bindings on `editor`. */
export const inkStrokeTexts = (
  editor: Editor
): readonly InkStrokeTextBinding[] => createBaseInkRead(editor).strokeTexts();

/** Serializes an array of ink stroke points into a zero-DOM SVG path string. */
export const inkToSvgPath = (
  _editor: Editor,
  points: readonly InkPoint[]
): string => {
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
};

/** Adds an anchored ink mark to `target` (editor or active transaction) and returns its ID. */
export const inkAdd = (
  target: Editor | Transaction,
  input: InkMarkInput
): string =>
  runInkTx(target, (ed, tx) => createBaseInkUpdate(ed, tx).add(input));

/** Stores a legacy canvas stroke record on `canvasId` in `target`. */
export const inkAddStroke = (
  target: Editor | Transaction,
  canvasId: string,
  stroke: InkStroke
): void => {
  runInkTx(target, (_ed, tx) => {
    tx.setRecord(`ink:${canvasId}`, stroke.id, stroke);
  });
};

/** Binds a stroke-text playback payload to a document block in `target` and returns its record ID. */
export const inkBindStrokeText = (
  target: Editor | Transaction,
  input: InkStrokeTextBindingInput
): string =>
  runInkTx(target, (ed, tx) =>
    createBaseInkUpdate(ed, tx).bindStrokeText(input)
  );

/** Drops digitized ink marks (all or matching `ids`) and prunes unreferenced copies/rounds in `target`. */
export const inkDropDigitized = (
  target: Editor | Transaction,
  ids?: readonly string[]
): string[] =>
  runInkTx(target, (ed, tx) => createBaseInkUpdate(ed, tx).dropDigitized(ids));

/** Clones and rebinds shown ink marks from `source` blocks onto `destination` blocks in `target`. */
export const inkDuplicateBlocks = (
  target: Editor | Transaction,
  source: readonly Descendant[],
  destination: readonly Descendant[]
): void => {
  runInkTx(target, (ed, tx) => {
    const read = createBaseInkRead(ed);
    const payload = buildInkClipboardPayloadFromBlocks(
      read.shownMarks(),
      read.copy,
      collectLowestInkBlocks(source, tx.schema)
    );
    if (!payload) return;
    const targets = collectLowestInkBlocks(destination, tx.schema);
    const update = createBaseInkUpdate(ed, tx);
    rebindInkClipboardMarks(
      payload,
      targets.map((block) => block.id),
      update.add
    );
  });
};

/** Duplicates live ink marks `ids` shifted by `offset` in `target` and returns the new mark IDs. */
export const inkDuplicateMarks = (
  target: Editor | Transaction,
  ids: readonly string[],
  offset?: Readonly<{ dx?: number; dy?: number }>
): string[] =>
  runInkTx(target, (ed, tx) =>
    createBaseInkUpdate(ed, tx).duplicateMarks(ids, offset)
  );

/** Reanchors existing live ink marks to new block inputs in `target` and returns updated IDs. */
export const inkReanchor = (
  target: Editor | Transaction,
  entries: ReadonlyArray<Readonly<{ id: string; input: InkMarkInput }>>
): string[] =>
  runInkTx(target, (ed, tx) => createBaseInkUpdate(ed, tx).reanchor(entries));

/** Removes ink marks identified by `ids` (when removable by the current author) in `target`. */
export const inkRemove = (
  target: Editor | Transaction,
  ids: readonly string[]
): void => {
  runInkTx(target, (ed, tx) => {
    createBaseInkUpdate(ed, tx).remove(ids);
  });
};

/** Deletes a legacy canvas stroke record `strokeId` from `canvasId` in `target`. */
export const inkRemoveStroke = (
  target: Editor | Transaction,
  canvasId: string,
  strokeId: string
): void => {
  runInkTx(target, (_ed, tx) => {
    tx.deleteRecord(`ink:${canvasId}`, strokeId);
  });
};

/** Marks or unmarks ink marks `ids` as digitized in `target`. */
export const inkSetDigitized = (
  target: Editor | Transaction,
  ids: readonly string[],
  value: boolean | InkDigitizedMeta
): void => {
  runInkTx(target, (ed, tx) => {
    createBaseInkUpdate(ed, tx).setDigitized(ids, value);
  });
};

/** Switches the display mode (`stroke` or `text`) of a bound stroke-text block in `target`. */
export const inkSetStrokeTextMode = (
  target: Editor | Transaction,
  blockId: string,
  mode: InkStrokeTextMode
): boolean =>
  runInkTx(target, (ed, tx) =>
    createBaseInkUpdate(ed, tx).setStrokeTextMode(blockId, mode)
  );

/** Records a digitization submission round for `markIds` in `target`. */
export const inkSubmitRound = (
  target: Editor | Transaction,
  markIds?: readonly string[],
  options?: InkSubmitRoundOptions
): InkRoundRecord | null =>
  runInkTx(target, (ed, tx) =>
    createBaseInkUpdate(ed, tx).submitRound(markIds, options)
  );

/** Removes all stroke-text playback bindings for `blockId` in `target`. */
export const inkUnbindStrokeText = (
  target: Editor | Transaction,
  blockId: string
): boolean =>
  runInkTx(target, (ed, tx) =>
    createBaseInkUpdate(ed, tx).unbindStrokeText(blockId)
  );

/** Updates brush properties on live ink marks `ids` in `target` and returns updated IDs. */
export const inkUpdateMarks = (
  target: Editor | Transaction,
  ids: readonly string[],
  patch: Readonly<{ brush: Partial<InkBrush> }>
): string[] =>
  runInkTx(target, (ed, tx) =>
    createBaseInkUpdate(ed, tx).updateMarks(ids, patch)
  );
