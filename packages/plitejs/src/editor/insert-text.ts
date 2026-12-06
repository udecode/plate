import { dispatchCommand } from '../core/command-registry';
import {
  landTextWrite,
  landTextWriteOutsideStruck,
} from '../core/content-landing';
import { editorCommands } from '../core/editor-commands';
import { limitTextInsert } from '../core/insert-limit';
import {
  getChildList,
  getCurrentMarks,
  getCurrentSelection,
  getCurrentSelectionRoot,
  getEditorStateView,
  runEditorTransaction,
  setCurrentMarks,
  withEditorUpdateRoot,
  withEditorUpdateRootChildren,
} from '../core/public-state';
import { draftCreditsOwner } from '../core/view-carets';
import {
  LocationApi,
  PointApi,
  RangeApi,
  SelectionApi,
  type Location as PliteLocation,
  type Range,
} from '../interfaces';
import type { EditorStaticApi } from '../interfaces/editor';
import {
  getChildren as editorGetChildren,
  void as editorVoid,
} from '../interfaces/editor';
import type { TextInsertTextOptions } from '../interfaces/transforms/text';
import {
  applyInsertText,
  copyExplicitReplacementMarks,
} from '../transforms-text/insert-text';
import { getDefaultInsertLocation } from '../utils';
import { refusesReadOnlyWrite } from './element-read-only';
import { startEmptyRoot } from './insert-default-child';

const shouldIgnoreTarget = (
  editor: Parameters<EditorStaticApi['insertText']>[0],
  at: PliteLocation | null | undefined,
  options: TextInsertTextOptions | undefined
) => {
  const voids = options?.voids ?? false;
  const target = (() => {
    if (!at) return null;
    if (LocationApi.isPoint(at)) return at;
    if (LocationApi.isRange(at) && RangeApi.isCollapsed(at)) return at.anchor;
    return null;
  })();

  return (
    (target != null && !voids && editorVoid(editor, { at: target })) ||
    (!!at &&
      (LocationApi.isPoint(at) || LocationApi.isRange(at)) &&
      refusesReadOnlyWrite(editor, at))
  );
};

const getExplicitRangeRoot = (range: Range) => {
  const anchorRoot = range.anchor.root;
  const focusRoot = range.focus.root;

  if (anchorRoot && focusRoot && anchorRoot !== focusRoot) {
    return undefined;
  }

  return anchorRoot ?? focusRoot;
};

const getExplicitLocationRoot = (
  at: TextInsertTextOptions['at']
): string | undefined => {
  if (!at || LocationApi.isPath(at)) {
    return undefined;
  }

  if (LocationApi.isPoint(at)) {
    return at.root;
  }

  return getExplicitRangeRoot(at);
};

const getImplicitSelectionRoot = (
  editor: Parameters<EditorStaticApi['insertText']>[0]
) =>
  getCurrentSelection(editor) ? getCurrentSelectionRoot(editor) : undefined;

export const applyInsertTextCommand: EditorStaticApi['insertText'] = (
  editor,
  text,
  options = {}
) => {
  const explicitRoot = getExplicitLocationRoot(options.at);
  const transactionRoot =
    explicitRoot ??
    (options.at === undefined ? getImplicitSelectionRoot(editor) : undefined);
  const run = () => {
    runEditorTransaction(editor, (tx) => {
      const hasExplicitAt = options.at !== undefined;
      const pendingMarks =
        !hasExplicitAt && options.marks !== false
          ? getCurrentMarks(editor)
          : null;
      let target = tx.resolveTarget({ at: options.at });
      if (!target && !hasExplicitAt && tx.getModelSelection() == null) {
        if (
          editorGetChildren(editor).length === 0 &&
          (!text || !startEmptyRoot(editor))
        ) {
          return;
        }

        const fallback = getDefaultInsertLocation(editor);

        target = PointApi.isPoint(fallback)
          ? landTextWrite(editor, fallback, getChildList(editor))
          : fallback;
      }
      if (PointApi.isPoint(target) || RangeApi.isRange(target)) {
        target = landTextWriteOutsideStruck(
          editor,
          target,
          getChildList(editor)
        );
      }

      if (!hasExplicitAt && SelectionApi.isMultiRange(target)) {
        const { primaryIndex } = target;
        const count = target.ranges.length;

        tx.setSelection(target);
        for (let i = count - 1; i >= 0; i -= 1) {
          const live = tx.getModelSelection();
          const currentRange =
            live && SelectionApi.isMultiRange(live)
              ? live.ranges[i]
              : live && SelectionApi.isText(live) && i === 0
                ? live
                : undefined;

          if (
            !currentRange ||
            shouldIgnoreTarget(editor, currentRange, options)
          ) {
            continue;
          }

          const limited = limitTextInsert(getEditorStateView(editor), text, {
            at: currentRange,
          });

          if (limited.length === 0 && text.length > 0) continue;

          const nextOptions = {
            ...options,
            at: currentRange,
          };

          copyExplicitReplacementMarks(options, nextOptions);
          applyInsertText(editor, limited, nextOptions);

          const after = tx.getModelSelection();

          if (after && SelectionApi.isMultiRange(after) && after.ranges[i]) {
            const end = RangeApi.end(after.ranges[i]);
            const nextRanges = after.ranges.map((r, idx) =>
              idx === i ? { anchor: end, focus: end } : r
            ) as [Range, ...Range[]];

            tx.setSelection(
              SelectionApi.multiRange(nextRanges, {
                primaryIndex: Math.min(primaryIndex, nextRanges.length - 1),
              })
            );
          } else if (after && SelectionApi.isText(after)) {
            const end = RangeApi.end(after);

            tx.setSelection(SelectionApi.text({ anchor: end, focus: end }));
          }
        }
        return;
      }

      if (
        !target ||
        !LocationApi.isLocation(target) ||
        shouldIgnoreTarget(editor, target, options)
      ) {
        return;
      }

      const limited = limitTextInsert(getEditorStateView(editor), text, {
        at: target,
      });

      if (limited.length === 0 && text.length > 0) return;

      if (!hasExplicitAt) {
        const caret = LocationApi.isPoint(target)
          ? SelectionApi.text({ anchor: target, focus: target })
          : LocationApi.isRange(target)
            ? SelectionApi.isText(target)
              ? target
              : SelectionApi.text(target)
            : null;

        // Restating the caret the crediting view holds would count as a
        // placement on every keystroke.
        if (
          caret &&
          !(
            draftCreditsOwner(editor) &&
            SelectionApi.equals(tx.getModelSelection(), caret)
          )
        ) {
          tx.setSelection(caret);
        }

        const selection = tx.getModelSelection();

        if (
          pendingMarks &&
          SelectionApi.isText(selection) &&
          RangeApi.isCollapsed(selection)
        ) {
          tx.setMarks(pendingMarks);
        }
      }

      const nextOptions = {
        ...options,
        at: hasExplicitAt ? target : undefined,
      };
      copyExplicitReplacementMarks(options, nextOptions);

      applyInsertText(editor, limited, nextOptions);

      if (!hasExplicitAt && options.marks !== false) {
        setCurrentMarks(editor, null);
      }
    });
  };

  if (transactionRoot) {
    withEditorUpdateRoot(editor, transactionRoot, () => {
      withEditorUpdateRootChildren(editor, transactionRoot, run);
    });
  } else {
    run();
  }
};

export const insertText: EditorStaticApi['insertText'] = (
  editor,
  text,
  options = {}
) => {
  dispatchCommand(editor, editorCommands.insertText, {
    options,
    text,
  });
};
