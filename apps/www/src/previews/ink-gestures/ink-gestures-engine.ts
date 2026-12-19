import {
  type Editor,
  type Element,
  ElementApi,
  HistoryPlugin,
  NodeApi,
  type Path,
  PathApi,
  type Point,
  TextApi,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { History } from 'platejs/history';
import { BaseInkPlugin } from 'platejs/ink';

import type { InkGestureMatch } from './ink-gestures-geometry';

export {
  classifyInkGesture,
  pickDominantInkBlock,
} from './ink-gestures-classify';
export {
  type ClassifyInkGestureInput,
  extractInkWords,
  type InkGestureBox,
  type InkGestureKind,
  type InkGestureMatch,
  type InkGestureWord,
} from './ink-gestures-geometry';
export {
  type InkInlineSuggestion,
  suggestInlineEdits,
} from './ink-gestures-rewrites';

const isInsideVoidDescendant = (
  editor: Editor,
  rootNode: Element,
  relativePath: Path
): boolean => {
  let current: Element = rootNode;

  for (let i = 0; i < relativePath.length - 1; i += 1) {
    const child = current.children[relativePath[i]];

    if (!child || !ElementApi.isElement(child)) break;
    if (editor.read.schema.isVoid(child)) return true;

    current = child;
  }

  return false;
};

/**
 * Resolve a block-local character offset into a Slate leaf `Point`, skipping
 * inline void descendants so offsets stay aligned with `InkCopy.text`.
 */
export const resolveInkOffsetToPoint = (
  editor: Editor,
  node: Element,
  blockPath: Path,
  charOffset: number,
  affinity: 'end' | 'start' = 'start'
): Point | null => {
  const texts = [...NodeApi.texts(node)].filter(
    ([, relativePath]) => !isInsideVoidDescendant(editor, node, relativePath)
  );
  let remaining = charOffset;

  for (let i = 0; i < texts.length; i += 1) {
    const [textNode, relativePath] = texts[i];
    const isLast = i === texts.length - 1;
    const matches =
      affinity === 'end'
        ? remaining <= textNode.text.length
        : remaining < textNode.text.length ||
          (isLast && remaining <= textNode.text.length);

    if (matches) {
      return {
        offset: Math.max(0, Math.min(remaining, textNode.text.length)),
        path: [...blockPath, ...relativePath],
      };
    }

    remaining -= textNode.text.length;
  }

  return null;
};

/**
 * Remove a transient gesture stroke cleanly from both the document and the undo
 * stack so a single Cmd+Z undoes the resulting suggestion without reviving ink.
 */
export const consumeGestureMark = (editor: Editor, markId: string): void => {
  const ink = editor.plugin(BaseInkPlugin);

  if (!ink.read.mark(markId)) return;

  const history = editor.plugin(HistoryPlugin);

  if (history.installed && editor.read.history().undos.length > 0) {
    const prevRedoCount = editor.read.history().redos.length;

    history.api.undo();

    const after = editor.read.history();

    if (after.redos.length > prevRedoCount) {
      const snapshot = History.toJSON(editor);
      const trimmed = History.fromJSON(editor, {
        ...snapshot,
        redos: snapshot.redos.slice(0, prevRedoCount),
      });

      editor.update((tx) => {
        tx.history.restore(trimmed);
      });
    }
  }

  if (ink.read.mark(markId)) {
    editor.update((tx) => {
      tx.history.skip();
      tx.plugin(BaseInkPlugin).remove([markId]);
    });
  }
};

/**
 * Apply a `scratch-out` gesture as a tracked `AuthoredPlugin` deletion after
 * removing the transient stroke so one Cmd+Z restores the original draft.
 */
export const applyScratchOutGesture = (
  editor: Editor,
  match: Extract<InkGestureMatch, { kind: 'scratch-out' }>
): boolean => {
  consumeGestureMark(editor, match.markId);

  let applied = false;

  editor.update((tx) => {
    const entry = tx.nodes.byId(match.blockId);

    if (!entry || !ElementApi.isElement(entry.node)) return;

    const start = resolveInkOffsetToPoint(
      editor,
      entry.node,
      entry.path,
      match.start,
      'start'
    );
    const end = resolveInkOffsetToPoint(
      editor,
      entry.node,
      entry.path,
      match.end,
      'end'
    );

    if (!start || !end) return;

    tx.plugin(AuthoredPlugin).propose({
      data: { reason: 'Scratched out with ink gesture' },
    });
    tx.text.delete({ at: { anchor: start, focus: end } });
    applied = true;
  });

  return applied;
};

/**
 * Apply a vertical-line `split` gesture as a tracked `AuthoredPlugin`
 * paragraph split after removing the transient stroke.
 */
export const applySplitGesture = (
  editor: Editor,
  match: Extract<InkGestureMatch, { kind: 'split' }>
): boolean => {
  consumeGestureMark(editor, match.markId);

  let applied = false;

  editor.update((tx) => {
    const entry = tx.nodes.byId(match.blockId);

    if (!entry || !ElementApi.isElement(entry.node)) return;

    tx.plugin(AuthoredPlugin).propose({
      data: { reason: 'Sliced with ink gesture' },
    });

    const splitPoint = resolveInkOffsetToPoint(
      editor,
      entry.node,
      entry.path,
      match.offset,
      'start'
    );

    if (!splitPoint) return;

    tx.nodes.split({
      always: true,
      at: splitPoint,
      match: (_node: unknown, path: Path) => PathApi.equals(path, entry.path),
    });
    applied = true;
  });

  return applied;
};

/** Propose a tracked text replacement for a circled span. */
export const applyCircleReplace = (
  editor: Editor,
  target: Readonly<{ blockId: string; end: number; start: number }>,
  replacement: string,
  reason: string
): boolean => {
  let applied = false;

  editor.update((tx) => {
    const entry = tx.nodes.byId(target.blockId);

    if (!entry || !ElementApi.isElement(entry.node)) return;

    const start = resolveInkOffsetToPoint(
      editor,
      entry.node,
      entry.path,
      target.start,
      'start'
    );
    const end = resolveInkOffsetToPoint(
      editor,
      entry.node,
      entry.path,
      target.end,
      'end'
    );

    if (!start || !end) return;

    tx.plugin(AuthoredPlugin).propose({ data: { reason } });
    tx.text.delete({ at: { anchor: start, focus: end } });

    const afterDelete = tx.nodes.byId(target.blockId);

    if (!afterDelete || !ElementApi.isElement(afterDelete.node)) return;

    const insertAt = resolveInkOffsetToPoint(
      editor,
      afterDelete.node,
      afterDelete.path,
      target.start,
      'start'
    );

    if (!insertAt) return;

    tx.text.insert(replacement, { at: insertAt });
    applied = true;
  });

  return applied;
};

/** Propose tracked bold formatting for a circled span. */
export const applyCircleBold = (
  editor: Editor,
  target: Readonly<{ blockId: string; end: number; start: number }>
): boolean => {
  let applied = false;

  editor.update((tx) => {
    const entry = tx.nodes.byId(target.blockId);

    if (!entry || !ElementApi.isElement(entry.node)) return;

    const start = resolveInkOffsetToPoint(
      editor,
      entry.node,
      entry.path,
      target.start,
      'start'
    );
    const end = resolveInkOffsetToPoint(
      editor,
      entry.node,
      entry.path,
      target.end,
      'end'
    );

    if (!start || !end) return;

    tx.plugin(AuthoredPlugin).propose({
      data: { reason: 'Bolded circled span with ink gesture' },
    });
    tx.nodes.set(
      { bold: true },
      {
        at: { anchor: start, focus: end },
        match: TextApi.isText,
        split: true,
      }
    );
    applied = true;
  });

  return applied;
};

/** Propose a tracked deletion for a circled span. */
export const applyCircleDelete = (
  editor: Editor,
  target: Readonly<{ blockId: string; end: number; start: number }>
): boolean => {
  let applied = false;

  editor.update((tx) => {
    const entry = tx.nodes.byId(target.blockId);

    if (!entry || !ElementApi.isElement(entry.node)) return;

    const start = resolveInkOffsetToPoint(
      editor,
      entry.node,
      entry.path,
      target.start,
      'start'
    );
    const end = resolveInkOffsetToPoint(
      editor,
      entry.node,
      entry.path,
      target.end,
      'end'
    );

    if (!start || !end) return;

    tx.plugin(AuthoredPlugin).propose({
      data: { reason: 'Deleted circled span with ink gesture' },
    });
    tx.text.delete({ at: { anchor: start, focus: end } });
    applied = true;
  });

  return applied;
};
